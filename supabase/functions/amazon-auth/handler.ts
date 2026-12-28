// Server-side Login with Amazon bridge. Uses only standard Web APIs.
type Env = (name: string) => string | undefined;
type Json = Record<string, any>;

class AuthError extends Error {
  constructor(message: string, public status = 400, public code = 'amazon_auth_error') {
    super(message);
  }
}

const CALLBACK_PATH = '/auth/amazon/callback';
const enc = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function random(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}
async function hash(value: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value))));
}
function validOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    if (u.origin !== origin) return false;
    return u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname));
  } catch {
    return false;
  }
}
const isToken = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(v);

export function createAmazonAuthHandler(env: Env, fetchImpl: typeof fetch = fetch) {
  return async function handle(request: Request): Promise<Response> {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env('AMAZON_ALLOWED_ORIGINS') || 'https://sistrum-music-platform.vercel.app')
      .split(',').map(s => s.trim()).filter(Boolean);
    const originAllowed = allowed.includes(origin) && validOrigin(origin);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Vary': 'Origin',
    };
    if (originAllowed) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'authorization, apikey, content-type, x-client-info';
      headers['Access-Control-Max-Age'] = '600';
    }
    const reply = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers });

    const secrets: string[] = [];
    const clean = (value: unknown): string => {
      let text = typeof value === 'string' ? value : '';
      for (const secret of secrets) {
        if (secret && secret.length >= 4) text = text.split(secret).join('[redacted]');
      }
      return text.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300);
    };

    try {
      if (!originAllowed) throw new AuthError('This website origin is not allowed to use Login with Amazon.', 403, 'origin_not_allowed');
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (request.method !== 'POST') throw new AuthError('Method not allowed. Use POST.', 405, 'method_not_allowed');
      if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) {
        throw new AuthError('Expected an application/json request.', 415);
      }

      const clientId = env('AMAZON_CLIENT_ID')?.trim();
      const clientSecret = env('AMAZON_CLIENT_SECRET')?.trim();
      const supabaseUrl = env('SUPABASE_URL')?.replace(/\/+$/, '');
      const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
      const missing = Object.entries({
        AMAZON_CLIENT_ID: clientId,
        AMAZON_CLIENT_SECRET: clientSecret,
        SUPABASE_URL: supabaseUrl,
        SUPABASE_SERVICE_ROLE_KEY: serviceKey,
      }).filter(([, v]) => !v).map(([k]) => k);
      if (missing.length) {
        throw new AuthError('Login with Amazon is not configured on the server. Missing: ' + missing.join(', ') + '.', 503, 'not_configured');
      }
      secrets.push(clientSecret!, serviceKey!);

      const raw = await request.text();
      if (raw.length > 16384) throw new AuthError('Request is too large.', 413);
      let body: Json;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new AuthError('Request body is not valid JSON.');
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AuthError('Request body must be a JSON object.');

      async function call(url: string, init: RequestInit, label: string): Promise<{ ok: boolean; status: number; data: any }> {
        let response: Response;
        try {
          response = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10000) });
        } catch {
          throw new AuthError('Could not reach ' + label + '. Please try again.', 502, 'upstream_unavailable');
        }
        const text = await response.text();
        let data: any = null;
        if (text) {
          try { data = JSON.parse(text); } catch {
            if (response.ok) throw new AuthError(label + ' returned an invalid response.', 502);
          }
        }
        return { ok: response.ok, status: response.status, data };
      }

      function detail(r: { status: number; data: any }): string {
        const d = r.data;
        const parts = d && typeof d === 'object'
          ? [d.error_description, d.msg, d.message, d.error_code, d.error, d.code].filter(x => typeof x === 'string' && x)
          : [];
        const unique = [...new Set(parts.map(clean))].slice(0, 2);
        return 'HTTP ' + r.status + (unique.length ? ': ' + unique.join(' — ') : '');
      }

      async function sb(path: string, method = 'GET', payload?: unknown, extra: Record<string, string> = {}, tolerate = false) {
        const r = await call(supabaseUrl + path, {
          method,
          headers: {
            apikey: serviceKey!,
            Authorization: 'Bearer ' + serviceKey!,
            'Content-Type': 'application/json',
            ...extra,
          },
          ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        }, 'Supabase');
        if (!r.ok && !tolerate) {
          if (r.data?.code === 'PGRST202' || r.data?.code === 'PGRST205' || r.data?.code === '42P01') {
            throw new AuthError('Login with Amazon database setup is missing. Apply the amazon_login migration. Supabase: ' + detail(r), 503, 'migration_missing');
          }
          throw new AuthError('Supabase could not complete Login with Amazon (' + detail(r) + ').', 502, 'supabase_error');
        }
        return r;
      }
      const rpc = async (name: string, args: Json) => (await sb('/rest/v1/rpc/' + name, 'POST', args)).data;
      const q = encodeURIComponent;

      async function currentUser(): Promise<Json | null> {
        const token = body.access_token;
        if (token === undefined || token === null || token === '') return null;
        if (typeof token !== 'string' || token.length > 8192) throw new AuthError('Invalid Sistrum session.', 401);
        secrets.push(token);
        const r = await call(supabaseUrl + '/auth/v1/user', {
          headers: { apikey: serviceKey!, Authorization: 'Bearer ' + token },
        }, 'Supabase');
        if (!r.ok || !r.data?.id) throw new AuthError('Your Sistrum session is invalid or expired. Sign in again.', 401, 'invalid_session');
        return r.data;
      }

      function assertUsable(user: Json) {
        if (!user?.id || !user.email) throw new AuthError('The Sistrum account has no email address.', 409);
        if (user.banned_until && Date.parse(user.banned_until) > Date.now()) {
          throw new AuthError('This Sistrum account is disabled.', 403, 'account_disabled');
        }
        if (Array.isArray(user.factors) && user.factors.some((f: Json) => f.status === 'verified')) {
          throw new AuthError('This Sistrum account uses multi-factor authentication. Sign in with your existing method.', 403, 'mfa_required');
        }
      }

      const getUser = async (id: string): Promise<Json> => (await sb('/auth/v1/admin/users/' + q(id))).data;
      const findIdentity = async (amazonId: string): Promise<Json | null> => {
        const rows = (await sb('/rest/v1/amazon_identities?select=amazon_user_id,user_id&amazon_user_id=eq.' + q(amazonId))).data;
        return Array.isArray(rows) && rows.length ? rows[0] : null;
      };
      const existingAccount = () => new AuthError(
        'A Sistrum account already uses this email address. Sign in with your existing method, then choose "Connect Amazon" from your account menu.',
        409, 'existing_account');

      const redirectUri = origin + CALLBACK_PATH;

      if (body.action === 'start') {
        if (!isToken(body.browser_secret)) throw new AuthError('Invalid login request. Start Login with Amazon again.');
        let linkUser: string | null = null;
        if (body.link === true) {
          const user = await currentUser();
          if (!user) throw new AuthError('Sign in to Sistrum before connecting Amazon.', 401);
          if (user.is_anonymous) throw new AuthError('Create a permanent Sistrum account before connecting Amazon.', 403);
          assertUsable(await getUser(user.id));
          linkUser = user.id;
        }
        const state = random();
        const verifier = random();
        const ip = request.headers.get('cf-connecting-ip') ||
          request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
        const created = await rpc('amazon_begin_login', {
          p_state_hash: await hash(state),
          p_browser_hash: await hash(body.browser_secret),
          p_code_verifier: verifier,
          p_origin: origin,
          p_terms_accepted: body.terms_accepted === true,
          p_link_user_id: linkUser,
          p_client_hash: await hash(serviceKey + ':' + ip),
        });
        if (created !== true) throw new AuthError('Too many Login with Amazon attempts. Wait 10 minutes and try again.', 429, 'rate_limited');
        const url = new URL('https://www.amazon.com/ap/oa');
        url.search = new URLSearchParams({
          client_id: clientId!,
          scope: 'profile',
          response_type: 'code',
          redirect_uri: redirectUri,
          state,
          code_challenge: await hash(verifier),
          code_challenge_method: 'S256',
        }).toString();
        return reply(200, { url: url.href, state });
      }

      if (body.action !== 'callback') throw new AuthError('Unknown Login with Amazon action.');
      if (!isToken(body.state) || !isToken(body.browser_secret)) {
        throw new AuthError('This Amazon login could not be verified. Start again from this browser tab.', 400, 'invalid_state');
      }
      secrets.push(body.state, body.browser_secret);
      const consumed = await rpc('amazon_consume_login', {
        p_state_hash: await hash(body.state),
        p_browser_hash: await hash(body.browser_secret),
        p_origin: origin,
      });
      const pending = Array.isArray(consumed) ? consumed[0] : null;
      if (!pending) throw new AuthError('This Amazon login is invalid, was already used, or belongs to another browser. Start again.', 400, 'invalid_state');
      if (pending.expired) throw new AuthError('This Amazon login expired. Start again.', 400, 'expired_state');

      if (body.error) {
        if (body.error === 'access_denied') throw new AuthError('Login with Amazon was cancelled. You can try again or sign in with email.', 400, 'access_denied');
        const description = clean(body.error_description);
        throw new AuthError('Amazon rejected the login: ' + clean(body.error) + (description ? ' — ' + description : ''), 400, 'amazon_denied');
      }
      if (typeof body.code !== 'string' || !body.code || body.code.length > 4096) {
        throw new AuthError('Amazon did not return an authorization code. Start again.');
      }
      secrets.push(body.code, pending.code_verifier);

      const signedIn = await currentUser();
      if (pending.link_user_id) {
        if (!signedIn || signedIn.id !== pending.link_user_id) {
          throw new AuthError('Your Sistrum session changed. Sign in again before connecting Amazon.', 401, 'session_changed');
        }
      } else if (signedIn) {
        throw new AuthError('You are already signed in to Sistrum. Use "Connect Amazon" from your account menu to link Amazon.', 409, 'already_signed_in');
      }

      const tokenResult = await call('https://api.amazon.com/auth/o2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: body.code,
          redirect_uri: redirectUri,
          client_id: clientId!,
          client_secret: clientSecret!,
          code_verifier: pending.code_verifier,
        }).toString(),
      }, 'Amazon');
      if (!tokenResult.ok) throw new AuthError('Amazon token exchange failed (' + detail(tokenResult) + ').', 502, 'token_exchange_failed');
      const amazonToken = tokenResult.data?.access_token;
      if (typeof amazonToken !== 'string' || !amazonToken) throw new AuthError('Amazon returned no access token.', 502);
      secrets.push(amazonToken);
      if (typeof tokenResult.data?.refresh_token === 'string') secrets.push(tokenResult.data.refresh_token);

      const profileResult = await call('https://api.amazon.com/user/profile', {
        headers: { Authorization: 'Bearer ' + amazonToken, Accept: 'application/json' },
      }, 'Amazon');
      if (!profileResult.ok) throw new AuthError('Amazon profile request failed (' + detail(profileResult) + ').', 502, 'profile_failed');
      const profile = profileResult.data;
      const amazonId = typeof profile?.user_id === 'string' ? profile.user_id.trim() : '';
      if (!amazonId || amazonId.length > 255) throw new AuthError('Amazon returned no user ID.', 502);
      const email = typeof profile?.email === 'string' ? profile.email.trim().toLowerCase() : '';
      const name = typeof profile?.name === 'string' ? profile.name.trim().slice(0, 80) : '';
      const displayName = name || (email ? email.split('@')[0].slice(0, 80) : '') || 'Sistrum artist';

      let identity = await findIdentity(amazonId);
      let user: Json;

      if (pending.link_user_id) {
        user = await getUser(pending.link_user_id);
        assertUsable(user);
        if (identity && identity.user_id !== user.id) {
          throw new AuthError('This Amazon account is already connected to a different Sistrum account.', 409, 'identity_in_use');
        }
        if (!identity) {
          const inserted = await sb('/rest/v1/amazon_identities', 'POST',
            { amazon_user_id: amazonId, user_id: user.id }, { Prefer: 'return=minimal' }, true);
          if (!inserted.ok) {
            if (inserted.status === 409) throw new AuthError('This Sistrum account or Amazon account already has an Amazon connection.', 409, 'identity_in_use');
            throw new AuthError('Could not connect Amazon to your Sistrum account (' + detail(inserted) + ').', 502);
          }
        }
        await rpc('amazon_ensure_profile', { p_user_id: user.id, p_display_name: displayName, p_terms_accepted: false });
        return reply(200, { linked: true });
      }

      if (identity) {
        user = await getUser(identity.user_id);
      } else {
        if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          throw new AuthError('Amazon did not provide an email address. Allow access to your Amazon profile and try again.', 400, 'email_required');
        }
        const existingId = await rpc('amazon_find_user_by_email', { p_email: email });
        if (existingId) {
          // Recover only an account that this bridge created for the same Amazon ID
          // but failed to map. app_metadata cannot be written by browser clients.
          const existing = await getUser(existingId);
          if (existing?.app_metadata?.amazon_user_id !== amazonId) throw existingAccount();
          const recovered = await sb('/rest/v1/amazon_identities', 'POST',
            { amazon_user_id: amazonId, user_id: existing.id }, { Prefer: 'return=minimal' }, true);
          identity = await findIdentity(amazonId);
          if (!identity || identity.user_id !== existing.id) {
            if (!recovered.ok && recovered.status !== 409) throw new AuthError('Could not save the Amazon connection (' + detail(recovered) + ').', 502);
            throw existingAccount();
          }
          user = existing;
        } else {
          if (env('AMAZON_DISABLE_SIGNUP') === 'true') {
            throw new AuthError('New Sistrum accounts cannot currently be created with Amazon.', 403, 'signup_disabled');
          }
          if (!pending.terms_accepted) {
            throw new AuthError('Accept the Terms and Privacy Policy next to the Login with Amazon button to create a new account.', 400, 'terms_required');
          }
          const created = await sb('/auth/v1/admin/users', 'POST', {
            email,
            email_confirm: true,
            user_metadata: { display_name: displayName, terms_accepted_at: new Date().toISOString() },
            app_metadata: { amazon_user_id: amazonId },
          }, {}, true);
          if (!created.ok) {
            const code = created.data?.error_code || created.data?.code;
            if (created.status === 409 || created.status === 422 && (code === 'email_exists' || /already.*registered|already exists/i.test(String(created.data?.msg || created.data?.message || '')))) {
              identity = await findIdentity(amazonId);
              if (!identity) throw existingAccount();
              user = await getUser(identity.user_id);
            } else {
              throw new AuthError('Supabase could not create your Sistrum account (' + detail(created) + ').', 502);
            }
          } else {
            user = created.data;
            if (!user?.id) throw new AuthError('Supabase returned no account for the new user.', 502);
            const inserted = await sb('/rest/v1/amazon_identities', 'POST',
              { amazon_user_id: amazonId, user_id: user.id }, { Prefer: 'return=minimal' }, true);
            if (!inserted.ok) {
              identity = await findIdentity(amazonId);
              if (!identity || identity.user_id !== user.id) {
                // Leave the trusted app_metadata marker so the same Amazon user can recover on retry.
                throw new AuthError('Could not save the Amazon connection (' + detail(inserted) + '). Try Login with Amazon again.', 502);
              }
            }
          }
        }
      }

      assertUsable(user!);
      await rpc('amazon_ensure_profile', {
        p_user_id: user!.id,
        p_display_name: displayName,
        p_terms_accepted: pending.terms_accepted === true,
      });

      const link = (await sb('/auth/v1/admin/generate_link', 'POST', { type: 'magiclink', email: user!.email })).data;
      if (typeof link?.hashed_token === 'string') secrets.push(link.hashed_token);
      if (!link?.hashed_token || link.id !== user!.id) {
        throw new AuthError('Supabase did not create a sign-in token for the expected account.', 502);
      }
      const session = (await sb('/auth/v1/verify', 'POST', { type: 'magiclink', token_hash: link.hashed_token })).data;
      if (!session?.access_token || !session?.refresh_token || session?.user?.id !== user!.id) {
        throw new AuthError('Supabase did not create a valid session for the expected account.', 502);
      }
      return reply(200, {
        session: { access_token: session.access_token, refresh_token: session.refresh_token },
      });
    } catch (error) {
      if (error instanceof AuthError) {
        return reply(error.status, { error: clean(error.message), code: error.code });
      }
      console.error('Login with Amazon failed unexpectedly.');
      return reply(500, { error: 'Unexpected server error during Login with Amazon. Please try again.', code: 'internal_error' });
    }
  };
}
