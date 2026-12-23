import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = stripTypeScriptTypes(readFileSync('src/services/auth.ts', 'utf8'))
  .replace(/import { googleCallbackUrl, isSupabaseConfigured, supabase } from '..\/lib\/supabase';/, 
    'const { googleCallbackUrl, isSupabaseConfigured, supabase } = globalThis.googleAuthMock;');
let run = 0;
async function setup({ url = 'https://sistrum.test/', configured = true, oauthError = null, profileError = null } = {}) {
  const calls = [];
  const values = new Map();
  const location = new URL(url);
  globalThis.window = { location, history: { replaceState: (_state, _title, path) => calls.push(['replace', path]) } };
  globalThis.sessionStorage = { setItem: (k,v) => values.set(k,v), getItem: k => values.get(k) ?? null, removeItem: k => values.delete(k) };
  globalThis.googleAuthMock = {
    googleCallbackUrl: location,
    isSupabaseConfigured: configured,
    supabase: {
      auth: {
        signInWithOAuth: async args => { calls.push(['oauth', args]); return { error: oauthError }; },
        getUser: async () => ({ data: { user: { id: 'user-1', app_metadata: { providers: ['google'] } } }, error: null }),
        signInWithPassword: async args => { calls.push(['password', args]); return { data: {}, error: null }; },
      },
      from: table => ({ update: values => ({ eq: (key, value) => ({ is: async (column, expected) => {
        calls.push(['update', table, values, key, value, column, expected]); return { error: profileError };
      } }) }) }),
    },
  };
  const client = await import('data:text/javascript;base64,' + Buffer.from(source + '\n// ' + run++).toString('base64'));
  return { client, calls, values };
}
test('Google login requires consent and uses exact same-origin redirect', async () => {
  const { client, calls, values } = await setup();
  await assert.rejects(client.signInWithGoogle(false), /Accept the Terms/);
  await client.signInWithGoogle(true);
  assert.deepEqual(calls, [['oauth', { provider: 'google', options: { redirectTo: 'https://sistrum.test/?auth=google' } }]]);
  assert.ok(values.get('sistrum.google.consent.v1'));
});
test('missing configuration fails before invoking auth', async () => {
  const { client, calls } = await setup({ configured: false });
  await assert.rejects(client.signInWithGoogle(true), /unavailable/);
  await assert.rejects(client.signIn('user@example.com', 'test'), /unavailable/);
  assert.deepEqual(calls, []);
});
test('provider failure clears pending consent', async () => {
  const { client, values } = await setup({ oauthError: new Error('provider disabled') });
  await assert.rejects(client.signInWithGoogle(true), /provider disabled/);
  assert.equal(values.size, 0);
});
test('callback records consent only for the signed-in user and clears code', async () => {
  const { client, calls, values } = await setup({ url: 'https://sistrum.test/?auth=google&code=example' });
  const date = new Date().toISOString();
  values.set('sistrum.google.consent.v1', date);
  await client.completeGoogleSignIn();
  assert.deepEqual(calls, [['update', 'profiles', { terms_accepted_at: date }, 'id', 'user-1', 'terms_accepted_at', null], ['replace', '/']]);
  assert.equal(values.size, 0);
});
test('cancelled, unverified and expired callbacks do not write profiles', async () => {
  for (const [url, expected] of [
    ['https://sistrum.test/?auth=google&error=access_denied', /cancelled/],
    ['https://sistrum.test/?auth=google', /verified/],
    ['https://sistrum.test/?auth=google&code=example', /expired/],
  ]) {
    const { client, calls } = await setup({ url });
    await assert.rejects(client.completeGoogleSignIn(), expected);
    assert.deepEqual(calls, [['replace', '/']]);
  }
});
test('Spotify callbacks are not consumed; existing password login works', async () => {
  const { client, calls } = await setup({ url: 'https://sistrum.test/?state=spotify&code=example' });
  await client.completeGoogleSignIn();
  await client.signIn('user@example.com', 'password');
  assert.deepEqual(calls, [['password', { email: 'user@example.com', password: 'password' }]]);
});
