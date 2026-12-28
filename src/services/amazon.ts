import { isSupabaseConfigured, supabase } from '../lib/supabase';

export const AMAZON_CALLBACK_PATH = '/auth/amazon/callback';
const PENDING_KEY = 'sistrum.amazon.pending.v1';
const TTL = 10 * 60_000;

type Pending = { state: string; browserSecret: string; created: number };
export type AmazonResult = { linked: boolean };

let capturedCallback: URLSearchParams | null = null;
let callbackPromise: Promise<AmazonResult> | undefined;

export function isAmazonCallback(): boolean {
  return typeof window !== 'undefined' &&
    (window.location.pathname === AMAZON_CALLBACK_PATH || window.location.pathname === AMAZON_CALLBACK_PATH + '/');
}

// Remove the authorization code from the address bar before analytics starts.
export function captureAmazonCallback() {
  if (!isAmazonCallback() || capturedCallback) return;
  capturedCallback = new URLSearchParams(window.location.search);
  window.history.replaceState(null, '', AMAZON_CALLBACK_PATH);
}

function randomSecret(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
}

async function callServer(payload: Record<string, unknown>): Promise<any> {
  if (!isSupabaseConfigured) {
    throw new Error('Login with Amazon requires VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.');
  }
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;
  const endpoint = (import.meta.env.VITE_SUPABASE_URL as string).replace(/\/+$/, '') + '/functions/v1/amazon-auth';
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key },
      body: JSON.stringify(payload),
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch {
    throw new Error('Could not reach the Login with Amazon server. Check that the amazon-auth Edge Function is deployed and allows this website origin.');
  }
  const text = await response.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!response.ok) {
    const message = data?.error || data?.message || data?.msg;
    throw new Error(typeof message === 'string' && message
      ? message
      : 'Login with Amazon server returned HTTP ' + response.status + '.');
  }
  if (!data || typeof data !== 'object') throw new Error('Login with Amazon server returned an invalid response.');
  return data;
}

async function currentAccessToken(): Promise<string | undefined> {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session?.access_token;
}

export async function startAmazonLogin(options: { termsAccepted?: boolean; link?: boolean } = {}) {
  const publicClientId = (import.meta.env.VITE_AMAZON_CLIENT_ID as string | undefined)?.trim();
  const browserSecret = randomSecret();
  const accessToken = options.link ? await currentAccessToken() : undefined;
  if (options.link && !accessToken) throw new Error('Sign in to Sistrum before connecting Amazon.');
  if (!options.link && isSupabaseConfigured && await currentAccessToken()) {
    throw new Error('You are already signed in. Use "Connect Amazon" from your account menu.');
  }
  const data = await callServer({
    action: 'start',
    browser_secret: browserSecret,
    terms_accepted: options.termsAccepted === true,
    link: options.link === true,
    ...(accessToken ? { access_token: accessToken } : {}),
  });
  const url = new URL(data.url);
  if (url.origin !== 'https://www.amazon.com' || url.pathname !== '/ap/oa' ||
      typeof data.state !== 'string' || url.searchParams.get('state') !== data.state) {
    throw new Error('Login with Amazon server returned an invalid authorization URL.');
  }
  if (publicClientId && url.searchParams.get('client_id') !== publicClientId) {
    throw new Error('Login with Amazon configuration mismatch: VITE_AMAZON_CLIENT_ID does not match the server AMAZON_CLIENT_ID.');
  }
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({
      state: data.state, browserSecret, created: Date.now(),
    } satisfies Pending));
  } catch {
    throw new Error('Your browser blocked session storage, which is required for Login with Amazon.');
  }
  window.location.assign(url.href);
}

export function finishAmazonLogin(): Promise<AmazonResult> {
  if (callbackPromise) return callbackPromise;
  callbackPromise = (async () => {
    captureAmazonCallback();
    const params = capturedCallback || new URLSearchParams();
    let pending: Pending | null = null;
    try {
      pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
      sessionStorage.removeItem(PENDING_KEY);
    } catch {
      pending = null;
    }
    const state = params.get('state');
    if (!pending || !state || pending.state !== state) {
      throw new Error('This Amazon login could not be verified. Start a new login from this browser tab.');
    }
    if (Date.now() - pending.created > TTL || Date.now() < pending.created) {
      throw new Error('This Amazon login expired. Start again.');
    }
    const accessToken = await currentAccessToken();
    const data = await callServer({
      action: 'callback',
      state,
      browser_secret: pending.browserSecret,
      ...(params.has('error')
        ? { error: params.get('error') || 'unknown_error', error_description: params.get('error_description') || '' }
        : { code: params.get('code') || '' }),
      ...(accessToken ? { access_token: accessToken } : {}),
    });
    if (data.linked === true) return { linked: true };
    if (typeof data.session?.access_token !== 'string' || typeof data.session?.refresh_token !== 'string') {
      throw new Error('Login with Amazon server returned no Sistrum session.');
    }
    const { error } = await supabase.auth.setSession({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    });
    if (error) throw new Error('Could not save your Sistrum session: ' + error.message);
    return { linked: false };
  })();
  return callbackPromise;
}
