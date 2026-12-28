import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

let counter = 0;
async function setup() {
  const storage = new Map();
  globalThis.sessionStorage = {
    getItem: k => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
  };
  globalThis.window = {
    location: { origin: 'https://sistrum-music-platform.vercel.app', pathname: '/', search: '', assign(url) { this.assigned = url; } },
    history: { replaceState(_a, _b, url) { window.location.pathname = url; window.location.search = ''; } },
  };
  const auth = {
    session: null,
    saved: null,
    async getSession() { return { data: { session: this.session }, error: null }; },
    async setSession(s) { this.saved = s; return { error: null }; },
  };
  globalThis.__amazonTestSupabase = auth;
  const { outputFiles } = await build({
    entryPoints: ['src/services/amazon.ts'], bundle: true, write: false, format: 'esm', platform: 'browser',
    define: { 'import.meta.env': JSON.stringify({
      VITE_SUPABASE_URL: 'https://project.supabase.test',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'public-key',
      VITE_AMAZON_CLIENT_ID: 'amazon-client',
    }) },
    plugins: [{
      name: 'mock-supabase',
      setup(b) {
        b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supabase', namespace: 'mock' }));
        b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents: 'export const isSupabaseConfigured=true; export const supabase={auth:globalThis.__amazonTestSupabase};',
        }));
      },
    }],
  });
  const client = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text + '\n//' + counter++).toString('base64'));
  const requests = [];
  let response = null;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body, headers: init.headers });
    if (response) return response();
    if (body.action === 'start') {
      const u = new URL('https://www.amazon.com/ap/oa');
      u.searchParams.set('state', 'server-state');
      u.searchParams.set('client_id', 'amazon-client');
      return Response.json({ url: u.href, state: 'server-state' });
    }
    return Response.json({ session: { access_token: 'access', refresh_token: 'refresh' } });
  };
  const callback = query => {
    window.location.pathname = '/auth/amazon/callback';
    window.location.search = query;
  };
  return { client, auth, storage, requests, callback, setResponse: fn => { response = fn; } };
}

test('Amazon client starts login and completes callback once', async () => {
  const t = await setup();
  await t.client.startAmazonLogin({ termsAccepted: true });
  assert.match(window.location.assigned, /^https:\/\/www\.amazon\.com\/ap\/oa/);
  assert.equal(t.requests[0].url, 'https://project.supabase.test/functions/v1/amazon-auth');
  assert.equal(t.requests[0].body.terms_accepted, true);
  t.callback('?code=abc&state=server-state');
  const results = await Promise.all([t.client.finishAmazonLogin(), t.client.finishAmazonLogin()]);
  assert.deepEqual(results, [{ linked: false }, { linked: false }]);
  assert.equal(t.requests.length, 2);
  assert.equal(t.requests[1].body.code, 'abc');
  assert.equal(window.location.search, '');
  assert.equal(t.storage.size, 0);
  assert.deepEqual(t.auth.saved, { access_token: 'access', refresh_token: 'refresh' });
});

test('Amazon client rejects a mismatched callback state', async () => {
  const t = await setup();
  await t.client.startAmazonLogin();
  t.callback('?code=abc&state=wrong');
  await assert.rejects(t.client.finishAmazonLogin(), /could not be verified/);
  assert.equal(t.requests.length, 1);
  assert.equal(t.auth.saved, null);
  assert.equal(window.location.search, '');
});

test('Amazon client surfaces server errors and rejects mismatched client IDs', async () => {
  const t = await setup();
  await t.client.startAmazonLogin();
  t.callback('?code=abc&state=server-state');
  t.setResponse(() => Response.json({ error: 'A Sistrum account already uses this email address.' }, { status: 409 }));
  await assert.rejects(t.client.finishAmazonLogin(), /already uses this email/);
  assert.equal(t.auth.saved, null);

  t.setResponse(() => Response.json({
    url: 'https://www.amazon.com/ap/oa?state=s&client_id=different', state: 's',
  }));
  await assert.rejects(t.client.startAmazonLogin(), /configuration mismatch/);
});

test('Amazon client sends the current session only when connecting an account', async () => {
  const t = await setup();
  await assert.rejects(t.client.startAmazonLogin({ link: true }), /Sign in to Sistrum/);
  t.auth.session = { access_token: 'current-session' };
  await t.client.startAmazonLogin({ link: true });
  assert.equal(t.requests[0].body.link, true);
  assert.equal(t.requests[0].body.access_token, 'current-session');
  t.callback('?code=abc&state=server-state');
  t.setResponse(() => Response.json({ linked: true }));
  assert.deepEqual(await t.client.finishAmazonLogin(), { linked: true });
  assert.equal(t.auth.saved, null);
});
