# Login with Amazon

Sistrum's website supports Login with Amazon (LWA) using the OAuth 2.0 authorization code grant with PKCE (S256). The official Amazon button appears on both the sign-in and sign-up tabs of the existing authentication dialog.

## How it works

1. The browser asks the Supabase Edge Function \`amazon-auth\` to start a login.
2. The function stores a single-use state and PKCE verifier, valid for 10 minutes, and returns the Amazon authorization URL. The browser keeps a separate secret in that tab's session storage.
3. Amazon redirects to \`/auth/amazon/callback\` on the same Sistrum origin.
4. The callback page sends the code, state, and browser secret to the Edge Function. The function consumes the state, exchanges the code with Amazon using the client secret, and reads \`https://api.amazon.com/user/profile\`.
5. Amazon's \`user_id\` is mapped to a Supabase user. The existing database trigger creates the \`public.profiles\` row, using Amazon's name as the display name and recording acceptance of the Terms and Privacy Policy. Existing profile edits are preserved.
6. The function creates a Supabase session with an admin-generated one-time token and returns only the Supabase session to the browser. No email is sent. Amazon access and refresh tokens are discarded.

Sistrum is a website. There is no Android or Fire OS app in this repository, and none is needed. Mobile browsers, including those on Android and Fire devices, use the same web flow. No Android package name, signing certificate, or mobile API key is required.

### Why a bridge instead of a Supabase custom provider

Supabase supports [custom OAuth2 and OIDC providers](https://supabase.com/docs/guides/auth/custom-oauth-providers). Its generic OAuth2 provider identifies users by the standard \`sub\` claim. Amazon's profile endpoint returns \`user_id\`, \`name\`, and \`email\`, with no \`sub\` or \`email_verified\` claim. The generic provider's attribute mapping operates on the already parsed standard claims. A dedicated bridge maps Amazon's fields directly and lets Sistrum enforce its terms requirement and account-linking policy.

The bridge is a Supabase Edge Function because Sistrum's frontend can be served by both Vercel and the static Nginx container on Cloud Run. Supabase also provides the function with \`SUPABASE_URL\` and \`SUPABASE_SERVICE_ROLE_KEY\`, so the service-role key does not need to be added to Vercel. The separate \`kick-server\` has its own KICK login and is unchanged.

## Account linking and security

- Accounts are identified only by the stable Amazon \`user_id\`.
- Sistrum never automatically links an Amazon login to an existing Sistrum account because their email addresses match. Amazon does not return an email-verification claim, and an existing Sistrum account may itself be unconfirmed.
- If the email is already in use, the user is told to sign in with their existing method and choose **Connect Amazon** from the account menu. Linking requires the same authenticated Sistrum user at the start and end of the flow.
- New accounts require acceptance of the Terms and Privacy Policy. The new Supabase user is created with a confirmed email so the user can sign in immediately.
- Accounts that are banned, or that have verified multi-factor authentication, cannot sign in through this bridge.
- Amazon credentials and the Supabase service-role key stay on the server. The new database tables and functions are accessible only to the service role.
- Login attempts are limited to 20 per client address per 10 minutes.
- Creating users through the admin API bypasses Supabase's general signup toggle. Set \`AMAZON_DISABLE_SIGNUP=true\` to stop new Amazon registrations while allowing existing Amazon users to sign in.

## Environment variables

| Variable | Where to set it | Purpose |
| --- | --- | --- |
| \`VITE_AMAZON_CLIENT_ID\` | Vercel frontend environment, or local \`.env.local\`; optional | Public Amazon client ID. If set, the browser checks that it matches the server's client ID. If blank, the server-provided authorization URL is used. |
| \`AMAZON_CLIENT_ID\` | Supabase Edge Function secrets | Amazon client ID used by the server. |
| \`AMAZON_CLIENT_SECRET\` | Supabase Edge Function secrets | Amazon client secret. Never use a \`VITE_\` prefix. |
| \`AMAZON_ALLOWED_ORIGINS\` | Supabase Edge Function secrets | Comma-separated exact website origins, without paths or trailing slashes. Defaults to \`https://sistrum-music-platform.vercel.app\`. |
| \`AMAZON_DISABLE_SIGNUP\` | Supabase Edge Function secrets; optional | \`true\` disables creation of new accounts through Amazon. |
| \`SUPABASE_URL\`, \`SUPABASE_SERVICE_ROLE_KEY\` | Automatically provided to hosted Supabase Edge Functions | Server-side access to Supabase. Do not copy the service-role key into Vercel or any \`VITE_\` variable. |
| \`VITE_SUPABASE_URL\`, \`VITE_SUPABASE_PUBLISHABLE_KEY\` | Existing frontend environment | Existing public Supabase configuration. |

## Manual setup

### 1. Amazon Developer Console

1. Open the [Login with Amazon console](https://developer.amazon.com/loginwithamazon/console/site/lwa/overview.html).
2. Select **Create a New Security Profile**, or select an existing profile and confirm it to enable Login with Amazon.
3. Enter a name such as **Sistrum**, a description, and the Consent Privacy Notice URL: \`https://sistrum-music-platform.vercel.app/privacy.html\`. Optionally upload a consent logo. Save.
4. In Security Profile Management, open the profile's **Manage** menu and choose **Web Settings**.
5. Copy the **Client ID**. Reveal and copy the **Client Secret** and store it securely.
6. Edit Web Settings and add **Allowed Origins**:
   - \`https://sistrum-music-platform.vercel.app\`
   - \`http://localhost:5173\` (local development only)
   - \`http://localhost:3000\` (local development only; this is Sistrum's default \`npm run dev\` port)
7. Add **Allowed Return URLs**:
   - \`https://sistrum-music-platform.vercel.app/auth/amazon/callback\`
   - \`http://localhost:5173/auth/amazon/callback\`
   - \`http://localhost:3000/auth/amazon/callback\`
8. Save. Add any custom domain or Cloud Run origin, and its corresponding callback, if those sites should offer Amazon sign-in.

This integration uses full-page redirects, so Allowed Return URLs are the required entries. Allowed Origins are used by Amazon's JavaScript SDK. Amazon documents HTTPS for return URLs; if the console rejects an HTTP localhost entry, use an HTTPS development URL or test on an approved HTTPS deployment. Vercel preview URLs work only if each exact preview origin is added to both Amazon and \`AMAZON_ALLOWED_ORIGINS\`.

### 2. Supabase

The following changes affect the live project. Run them only when you are ready to enable the feature.

1. Apply \`supabase/migrations/20261228090000_amazon_login.sql\` to project \`kpnhqnbjkfxamdwvfwyg\`. Several earlier migrations may still be pending, so review the pending list before running \`supabase db push\`. To apply only this migration, run this one file in the Supabase SQL Editor and record it according to your migration process.
2. Confirm that the existing \`private.handle_new_user()\` profile trigger from \`supabase/003_private_beta_launch.sql\` is installed.
3. Ensure the Supabase Email auth provider remains enabled, because the bridge creates email-based users and sessions.
4. Set the Edge Function secrets with the Supabase CLI. Use a local, untracked env file and delete it afterwards:

   \`\`\`bash
   supabase secrets set --project-ref kpnhqnbjkfxamdwvfwyg --env-file ./amazon-secrets.env
   \`\`\`

   The file contains \`AMAZON_CLIENT_ID\`, \`AMAZON_CLIENT_SECRET\`, and \`AMAZON_ALLOWED_ORIGINS\`. You can also add these under **Edge Functions → Secrets** in the Supabase dashboard.

5. Deploy the function:

   \`\`\`bash
   supabase functions deploy amazon-auth --project-ref kpnhqnbjkfxamdwvfwyg --no-verify-jwt
   \`\`\`

   \`--no-verify-jwt\` allows signed-out visitors to start login. The function itself enforces allowed origins, single-use browser-bound state, and authenticated account linking. If you deploy through the dashboard, disable **Verify JWT** for this function.

### 3. Frontend

1. Set \`VITE_AMAZON_CLIENT_ID\` on Vercel for the environments that should use Amazon sign-in. For Cloud Run, set the \`_AMAZON_CLIENT_ID\` Cloud Build substitution.
2. Rebuild and deploy the frontend through the normal release process.
3. Test a new account, a returning Amazon user, cancellation, and connecting Amazon to an existing account.

### Local development

Create an ignored \`.env.local\` with the public Supabase variables and \`VITE_AMAZON_CLIENT_ID\`. Then run either:

\`\`\`bash
npx vite --port 5173 --strictPort --host localhost
npm run dev   # http://localhost:3000
\`\`\`

The local frontend calls the Supabase project named by \`VITE_SUPABASE_URL\`. That project's Edge Function must include the local origin in \`AMAZON_ALLOWED_ORIGINS\`. Prefer a separate development Supabase project.

To serve the Edge Function locally, put the Amazon variables in the ignored \`supabase/functions/.env\` and run:

\`\`\`bash
supabase functions serve amazon-auth --no-verify-jwt --env-file supabase/functions/.env
\`\`\`

## References

- [Register for Login with Amazon](https://developer.amazon.com/docs/login-with-amazon/register-web.html)
- [Authorization Code Grant](https://developer.amazon.com/docs/login-with-amazon/authorization-code-grant.html)
- [Customer Profile](https://developer.amazon.com/docs/login-with-amazon/obtain-customer-profile.html)
- [Button Guidelines](https://developer.amazon.com/docs/login-with-amazon/button.html)
- [Style Guidelines](https://developer.amazon.com/docs/login-with-amazon/brand.html)
