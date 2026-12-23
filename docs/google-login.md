# Sistrum Google login rollout

This branch adds Google sign-in through the existing Supabase Auth client using PKCE. No Google secret belongs in Vite or GitHub. The app returns to `/?auth=google`; Supabase's SDK exchanges the code and manages the session. Spotify's independent OAuth callback remains separate. Google sign-in requires acknowledgement of the Terms and Privacy Policy, and records the first acceptance date after sign-in.

## Before testing
- The production Vercel `VITE_SUPABASE_URL` was verified as `https://kpnhqnbjkfxamdwvfwyg.supabase.co` on 2026-12-23. Supabase reported that project INACTIVE. Restore the existing project only with owner approval and review any charges. Do not switch to the unrelated active project without verifying identity, data, schema, and RLS.
- Preview Vercel had no `VITE_SUPABASE_URL` or `VITE_SUPABASE_PUBLISHABLE_KEY`; existing similarly named variables are not read by Vite. Set the two exact names to an approved test project's URL and public key; never use a service role.
- In [Google Auth Platform](https://console.cloud.google.com/auth/clients), select the existing Sistrum web OAuth client or create a web client in the approved project. Configure branding, test users if in testing, and basic identity scopes only (openid, email, profile).
- Add the exact test origin as authorized JavaScript origin. Add the Supabase callback URI (not the app callback) to Google. For the existing Sistrum project the callback is `https://kpnhqnbjkfxamdwvfwyg.supabase.co/auth/v1/callback`. For a distinct approved test project use its callback instead.
- In Supabase Authentication > Providers > Google, enable Google and enter the Google client ID and secret securely. Follow [Supabase Google sign-in](https://supabase.com/docs/guides/auth/social-sign-in/auth-google). Do not change private-beta signup policy.
- In Supabase Authentication > URL Configuration add the exact approved origin + `/?auth=google` to Redirect URLs and keep existing email/password reset redirects. Production example: `https://sistrum-music-platform.vercel.app/?auth=google`. Add the approved preview origin separately; avoid broad wildcard redirects.
- Run `npm ci && npm run check`. Do not merge or promote until the end-to-end cases pass.

## Acceptance checks
1. Google account chooser, consent, return to Sistrum, current signed-in user, persisted session on reload, and sign-out.
2. Cancelled consent, provider disabled, unconfigured preview, and stale callback show understandable errors.
3. Returning Google account retains the same profile; new-user profile creation and terms acceptance are verified when beta policy permits registration.
4. Verify email/password sign-in, signup confirmation and password reset flows with PKCE (including same-browser requirements); verify Spotify OAuth callback remains isolated.
5. Verify private track and profile RLS boundaries using two approved accounts. No production changes or paid provisioning are authorized by this branch.
