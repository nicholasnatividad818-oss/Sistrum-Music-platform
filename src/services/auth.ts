import { googleCallbackUrl, isSupabaseConfigured, supabase } from '../lib/supabase';

const GOOGLE_CALLBACK = 'google';
const GOOGLE_CONSENT = 'sistrum.google.consent.v1';

function requireAuthConfiguration() {
  if (!isSupabaseConfigured) {
    throw new Error('Sign-in is unavailable in this environment. Please contact Sistrum support.');
  }
}

export async function signInWithGoogle(accepted: boolean) {
  requireAuthConfiguration();
  if (!accepted) throw new Error('Accept the Terms and Privacy Policy to continue with Google.');
  const redirectTo = new URL('/?auth=google', window.location.origin).href;
  sessionStorage.setItem(GOOGLE_CONSENT, new Date().toISOString());
  try {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo },
    });
    if (error) throw error;
  } catch (error) {
    sessionStorage.removeItem(GOOGLE_CONSENT);
    throw error;
  }
}

// The SDK owns session detection/exchange. Do not exchange a Spotify code here.
let googleCallback: Promise<void> | undefined;
export function completeGoogleSignIn(): Promise<void> {
  const url = googleCallbackUrl;
  if (!url || url.searchParams.get('auth') !== GOOGLE_CALLBACK) return Promise.resolve();
  if (googleCallback) return googleCallback;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const failed = url.searchParams.has('error') || fragment.has('error');
  const hasResponse = url.searchParams.has('code') || fragment.has('access_token');
  googleCallback = (async () => {
    try {
      requireAuthConfiguration();
      if (failed) throw new Error('Google sign-in was cancelled or failed. Please try again.');
      if (!url.searchParams.has('code')) throw new Error('Google sign-in could not be verified. Please try again.');
      const acceptedAt = sessionStorage.getItem(GOOGLE_CONSENT);
      if (!acceptedAt || !Number.isFinite(Date.parse(acceptedAt)) ||
          Date.now() - Date.parse(acceptedAt) > 60 * 60 * 1000 ||
          Date.parse(acceptedAt) > Date.now()) {
        throw new Error('Google sign-in expired. Please start again.');
      }
      const { data: { user }, error } = await supabase.auth.getUser();
      if (error || !user || !user.app_metadata.providers?.includes('google')) {
        throw new Error('Google sign-in could not be completed. Please try again.');
      }
      // Never overwrite an existing acceptance date.
      const { error: profileError } = await supabase.from('profiles')
        .update({ terms_accepted_at: acceptedAt })
        .eq('id', user.id).is('terms_accepted_at', null);
      if (profileError) throw new Error('Signed in, but could not record your terms acceptance. Please contact Sistrum support.');
    } finally {
      sessionStorage.removeItem(GOOGLE_CONSENT);
      const clean = new URL(window.location.href);
      for (const key of ['auth', 'code', 'state', 'error', 'error_code', 'error_description']) clean.searchParams.delete(key);
      if (hasResponse || failed) clean.hash = '';
      window.history.replaceState(null, '', clean.pathname + clean.search + clean.hash);
    }
  })();
  return googleCallback;
}

export async function signUp(
  email: string,
  password: string,
  displayName: string
) {
  requireAuthConfiguration();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        display_name: displayName,
        terms_accepted_at: new Date().toISOString(),
      },
    },
  });

  if (error) throw error;

  return data;
}

export async function signIn(
  email: string,
  password: string
) {
  requireAuthConfiguration();
  const { data, error } =
    await supabase.auth.signInWithPassword({
      email,
      password,
    });

  if (error) throw error;

  return data;
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();

  if (error) throw error;
}

export async function getCurrentUser() {
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error) throw error;

  return user;
}

export async function getCurrentSession() {
  const {
    data: { session },
    error,
  } = await supabase.auth.getSession();

  if (error) throw error;

  return session;
}

export async function sendPasswordReset(email: string) {
  requireAuthConfiguration();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin,
  });
  if (error) throw error;
}
