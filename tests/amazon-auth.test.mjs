import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { PGlite } from '@electric-sql/pglite';

const ORIGIN = 'https://sistrum-music-platform.vercel.app';
const SUPA = 'https://project.supabase.test';
const { outputFiles } = await build({
  entryPoints: ['supabase/functions/amazon-auth/handler.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral',
});
const { createAmazonAuthHandler } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));

let db;
before(async () => {
  db = new PGlite();
  await db.exec([
    'create role anon; create role authenticated; create role service_role bypassrls;',
    'create schema auth;',
    'create table auth.users(id uuid primary key, email text unique);',
    'create table public.profiles(id uuid primary key references auth.users(id) on delete cascade, display_name text, terms_accepted_at timestamptz);',
    'grant usage on schema public to anon, authenticated, service_role;',
  ].join('\n'));
  await db.exec(readFileSync('supabase/migrations/20261228090000_amazon_login.sql', 'utf8'));
});
after(async () => { await db?.close(); });

const json = (data, status = 200) => new Response(data === null ? null : JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
});

async function setup(overrides = {}) {
  await db.exec('delete from public.amazon_oauth_states; delete from public.amazon_identities; delete from public.profiles; delete from auth.users;');
  const env = {
    AMAZON_CLIENT_ID: 'amazon-client',
    AMAZON_CLIENT_SECRET: 'amazon-secret-value',
    SUPABASE_URL: SUPA,
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret',
    ...overrides,
  };
  const users = new Map();
  const calls = [];
  const state = {
    profile: { user_id: 'amzn1.account.ONE', name: 'Amazon Artist', email: 'Artist@Example.com' },
    challenge: null,
    tokenError: null,
    failMapping: false,
    magic: null,
  };

  async function addUser(email, extra = {}) {
    const user = { id: randomUUID(), email: email.toLowerCase(), app_metadata: {}, user_metadata: {}, factors: [], ...extra };
    users.set(user.id, user);
    await db.query('insert into auth.users(id,email) values($1,$2)', [user.id, user.email]);
    return user;
  }

  async function fakeFetch(input, init = {}) {
    const url = new URL(String(input));
    const method = init.method || 'GET';
    calls.push({ url: url.href, method });
    const body = typeof init.body === 'string' && init.headers?.['Content-Type'] === 'application/json'
      ? JSON.parse(init.body) : null;

    if (url.href === 'https://api.amazon.com/auth/o2/token') {
      const form = new URLSearchParams(init.body);
      assert.equal(form.get('client_secret'), env.AMAZON_CLIENT_SECRET);
      assert.equal(form.get('client_id'), env.AMAZON_CLIENT_ID);
      assert.equal(form.get('grant_type'), 'authorization_code');
      assert.equal(form.get('redirect_uri'), ORIGIN + '/auth/amazon/callback');
      assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), state.challenge);
      if (state.tokenError) return json(state.tokenError, 400);
      return json({ access_token: 'amazon-access-token', refresh_token: 'amazon-refresh-token', token_type: 'bearer' });
    }
    if (url.href === 'https://api.amazon.com/user/profile') {
      assert.equal(init.headers.Authorization, 'Bearer amazon-access-token');
      return json(state.profile);
    }
    assert.equal(url.origin, SUPA);

    if (url.pathname === '/auth/v1/user') {
      const token = init.headers.Authorization.replace('Bearer ', '');
      const user = users.get(token.replace('session-', ''));
      return user && token.startsWith('session-') ? json(user) : json({ msg: 'bad jwt' }, 401);
    }
    assert.equal(init.headers.apikey, env.SUPABASE_SERVICE_ROLE_KEY);

    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const name = url.pathname.split('/').pop();
      const keys = Object.keys(body);
      const args = keys.map((k, i) => k + ' => $' + (i + 1)).join(', ');
      await db.exec('set role service_role');
      try {
        const result = await db.query('select * from public.' + name + '(' + args + ')', keys.map(k => body[k]));
        if (name === 'amazon_consume_login') return json(result.rows);
        if (name === 'amazon_ensure_profile') return new Response(null, { status: 204 });
        return json(Object.values(result.rows[0])[0]);
      } finally {
        await db.exec('reset role');
      }
    }
    if (url.pathname === '/rest/v1/amazon_identities') {
      if (method === 'GET') {
        const id = url.searchParams.get('amazon_user_id').slice(3);
        return json((await db.query('select amazon_user_id,user_id from public.amazon_identities where amazon_user_id=$1', [id])).rows);
      }
      if (state.failMapping) return json({ message: 'mapping unavailable' }, 500);
      try {
        await db.query('insert into public.amazon_identities(amazon_user_id,user_id) values($1,$2)', [body.amazon_user_id, body.user_id]);
        return new Response(null, { status: 201 });
      } catch (e) {
        if (e.code === '23505') return json({ code: e.code, message: 'duplicate' }, 409);
        throw e;
      }
    }
    if (url.pathname === '/auth/v1/admin/users' && method === 'POST') {
      if ([...users.values()].some(u => u.email === body.email)) return json({ error_code: 'email_exists', msg: 'Email already registered' }, 422);
      const user = await addUser(body.email, { app_metadata: body.app_metadata, user_metadata: body.user_metadata });
      await db.query('insert into public.profiles(id,display_name,terms_accepted_at) values($1,$2,$3)',
        [user.id, body.user_metadata.display_name, body.user_metadata.terms_accepted_at]);
      return json(user);
    }
    if (url.pathname.startsWith('/auth/v1/admin/users/')) {
      const user = users.get(decodeURIComponent(url.pathname.split('/').pop()));
      return user ? json(user) : json({ msg: 'not found' }, 404);
    }
    if (url.pathname === '/auth/v1/admin/generate_link') {
      const user = [...users.values()].find(u => u.email === body.email);
      state.magic = user.id;
      return json({ ...user, hashed_token: 'one-time-hash' });
    }
    if (url.pathname === '/auth/v1/verify') {
      assert.equal(body.token_hash, 'one-time-hash');
      assert.equal(body.type, 'magiclink');
      const user = users.get(state.magic);
      state.magic = null;
      return json({ access_token: 'session-' + user.id, refresh_token: 'supabase-refresh', user });
    }
    throw new Error('Unexpected request: ' + method + ' ' + url.href);
  }

  const handler = createAmazonAuthHandler(name => env[name], fakeFetch);
  async function request(payload, { origin = ORIGIN, method = 'POST' } = {}) {
    const response = await handler(new Request(SUPA + '/functions/v1/amazon-auth', {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify(payload) } : {}),
    }));
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null, headers: response.headers };
  }
  async function start(options = {}) {
    const browser_secret = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    const r = await request({ action: 'start', browser_secret, terms_accepted: true, ...options });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const url = new URL(r.data.url);
    state.challenge = url.searchParams.get('code_challenge');
    return { url, state: r.data.state, browser_secret };
  }
  async function finish(flow, extra = {}) {
    return request({ action: 'callback', state: flow.state, browser_secret: flow.browser_secret, code: 'amazon-code', ...extra });
  }
  async function login(options = {}, extra = {}) {
    return finish(await start(options), extra);
  }
  return { env, users, calls, state, addUser, request, start, finish, login };
}

test('starts an Amazon authorization-code flow with state and S256 PKCE', async () => {
  const t = await setup();
  const f = await t.start();
  assert.equal(f.url.origin + f.url.pathname, 'https://www.amazon.com/ap/oa');
  assert.equal(f.url.searchParams.get('response_type'), 'code');
  assert.equal(f.url.searchParams.get('scope'), 'profile');
  assert.equal(f.url.searchParams.get('client_id'), 'amazon-client');
  assert.equal(f.url.searchParams.get('redirect_uri'), ORIGIN + '/auth/amazon/callback');
  assert.equal(f.url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(f.url.href.includes('amazon-secret-value'), false);
  const rows = (await db.query('select * from public.amazon_oauth_states')).rows;
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].state_hash, f.state);
});

test('creates a new user and profile, then signs in the same Amazon identity', async () => {
  const t = await setup();
  const first = await t.login();
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const user = [...t.users.values()][0];
  assert.equal(user.email, 'artist@example.com');
  assert.equal(first.data.session.access_token, 'session-' + user.id);
  assert.equal(JSON.stringify(first.data).includes('amazon-access-token'), false);
  assert.equal(JSON.stringify(first.data).includes('amazon-secret-value'), false);
  const profile = (await db.query('select * from public.profiles where id=$1', [user.id])).rows[0];
  assert.equal(profile.display_name, 'Amazon Artist');
  assert.ok(profile.terms_accepted_at);

  await db.query("update public.profiles set display_name='Edited name' where id=$1", [user.id]);
  t.state.profile.email = 'changed@example.com';
  const second = await t.login({ terms_accepted: false });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(second.data.session.access_token, 'session-' + user.id);
  assert.equal(t.users.size, 1);
  assert.equal((await db.query('select display_name from public.profiles where id=$1', [user.id])).rows[0].display_name, 'Edited name');
});

test('rejects mismatched, replayed, and expired state before contacting Amazon', async () => {
  const t = await setup();
  const f = await t.start();
  const wrong = await t.finish(f, { browser_secret: 'x'.repeat(64) });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.data.code, 'invalid_state');
  assert.equal(t.calls.some(c => c.url.includes('amazon.com')), false);

  assert.equal((await t.finish(f)).status, 200);
  const replay = await t.finish(f);
  assert.equal(replay.data.code, 'invalid_state');

  const g = await t.start();
  await db.exec("update public.amazon_oauth_states set expires_at=now()-interval '1 minute'");
  const expired = await t.finish(g);
  assert.equal(expired.data.code, 'expired_state');
});

test('never links an existing account by email; requires explicit authenticated linking', async () => {
  const t = await setup();
  const existing = await t.addUser('artist@example.com', {
    user_metadata: { amazon_user_id: 'amzn1.account.ONE' },
  });
  const denied = await t.login();
  assert.equal(denied.status, 409);
  assert.equal(denied.data.code, 'existing_account');
  assert.equal(denied.data.session, undefined);
  assert.equal((await db.query('select * from public.amazon_identities')).rows.length, 0);

  const unauth = await t.request({ action: 'start', browser_secret: 'a'.repeat(64), link: true });
  assert.equal(unauth.status, 401);

  const token = 'session-' + existing.id;
  const f = await t.start({ link: true, access_token: token });
  const other = await t.addUser('other@example.com');
  const switched = await t.finish(f, { access_token: 'session-' + other.id });
  assert.equal(switched.data.code, 'session_changed');

  const linked = await t.login({ link: true, access_token: token }, { access_token: token });
  assert.equal(linked.status, 200, JSON.stringify(linked.data));
  assert.deepEqual(linked.data, { linked: true });

  const signed = await t.login({ terms_accepted: false });
  assert.equal(signed.data.session.access_token, token);

  const conflict = await t.login(
    { link: true, access_token: 'session-' + other.id },
    { access_token: 'session-' + other.id });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.code, 'identity_in_use');
});

test('requires terms for new users and respects disabled signup', async () => {
  const t = await setup();
  const noTerms = await t.login({ terms_accepted: false });
  assert.equal(noTerms.data.code, 'terms_required');
  assert.equal(t.users.size, 0);
  t.env.AMAZON_DISABLE_SIGNUP = 'true';
  const disabled = await t.login();
  assert.equal(disabled.data.code, 'signup_disabled');
  assert.equal(t.users.size, 0);
});

test('reports Amazon cancellation and errors without exposing secrets', async () => {
  const t = await setup();
  const cancelled = await t.login({}, { error: 'access_denied' });
  assert.equal(cancelled.data.code, 'access_denied');
  assert.equal(t.calls.some(c => c.url.includes('api.amazon.com')), false);

  t.state.tokenError = { error: 'invalid_client', error_description: 'Bad client secret amazon-secret-value' };
  const failed = await t.login();
  assert.equal(failed.status, 502);
  assert.match(failed.data.error, /invalid_client|Bad client secret/);
  assert.equal(failed.data.error.includes('amazon-secret-value'), false);
  assert.equal(t.users.size, 0);
});

test('recovers a partially created account only for the same Amazon identity', async () => {
  const t = await setup();
  t.state.failMapping = true;
  const failed = await t.login();
  assert.equal(failed.status, 502);
  assert.match(failed.data.error, /mapping unavailable/);
  t.state.failMapping = false;
  const retry = await t.login();
  assert.equal(retry.status, 200, JSON.stringify(retry.data));
  assert.equal(t.users.size, 1);
});

test('blocks banned and multi-factor accounts', async () => {
  const t = await setup();
  assert.equal((await t.login()).status, 200);
  const user = [...t.users.values()][0];
  user.banned_until = new Date(Date.now() + 60000).toISOString();
  assert.equal((await t.login()).data.code, 'account_disabled');
  delete user.banned_until;
  user.factors = [{ status: 'verified' }];
  assert.equal((await t.login()).data.code, 'mfa_required');
});

test('enforces origins, configuration, and rate limits', async () => {
  const t = await setup();
  const bad = await t.request({ action: 'start', browser_secret: 'a'.repeat(64) }, { origin: 'https://evil.example' });
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get('Access-Control-Allow-Origin'), null);
  const preflight = await t.request(null, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);

  for (let i = 0; i < 20; i++) await t.start();
  const limited = await t.request({ action: 'start', browser_secret: 'a'.repeat(64) });
  assert.equal(limited.status, 429);

  delete t.env.AMAZON_CLIENT_SECRET;
  const missing = await t.request({ action: 'start', browser_secret: 'a'.repeat(64) });
  assert.equal(missing.status, 503);
  assert.match(missing.data.error, /AMAZON_CLIENT_SECRET/);
});

test('browser roles cannot read Amazon identities or call privileged functions', async () => {
  await setup();
  for (const role of ['anon', 'authenticated']) {
    await db.exec('set role ' + role);
    try {
      await assert.rejects(db.query('select * from public.amazon_identities'), /permission denied/);
      await assert.rejects(db.query('select * from public.amazon_oauth_states'), /permission denied/);
      await assert.rejects(db.query("select public.amazon_find_user_by_email('a@example.com')"), /permission denied/);
      await assert.rejects(db.query("select public.amazon_consume_login('a','b','c')"), /permission denied/);
    } finally {
      await db.exec('reset role');
    }
  }
});
