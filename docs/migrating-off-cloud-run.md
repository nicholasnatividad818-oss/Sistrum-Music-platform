# Moving Sistrum off Google Cloud Run

Status: **prep only.** Nothing on Google Cloud is changed by this PR. Cloud Run keeps serving until the Vercel setup is verified and the owner approves the switch.

## What runs on Google Cloud (from this repo)

`Dockerfile` builds the Vite app and serves the static `dist/` with nginx on port 8080. `cloudbuild.yaml` builds it, runs `scripts/deploy-review.mjs`, pushes the image to Artifact Registry and deploys it to Cloud Run (service reportedly `nrn`). The container has **no API, no database and no storage**: `/api/*` returns 404 in nginx. The only other GCP touchpoint is Secret Manager `xai-api-key`, used by the optional release-review step.

Everything dynamic already lives elsewhere: Supabase (database/auth/edge function `delete-account`), `api/generate.js` (Vercel function, `GEMINI_API_KEY`), and public `VITE_*` values compiled at build time.

## Target

| Piece | Target | Cost |
| --- | --- | --- |
| Frontend (static Vite SPA) | Vercel (GitHub-connected project `sistrum-music-platform`) | $0 on Hobby (non-commercial only) |
| `api/generate.js` | Vercel function (same project) | $0 within Hobby limits |
| Database, auth, edge function | Supabase (existing project) | $0 on free tier |
| Release review | GitHub Actions (`XAI_API_KEY` repo secret), already wired in `ci.yml` | $0 |

Vercel Hobby is for non-commercial use. When Sistrum sells licenses or takes money, use Vercel Pro ($20/month) or Cloudflare Pages (free, commercial use allowed).

## Cutover checklist

1. Confirm Vercel production env vars exist (names only): `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_POSTHOG_KEY`, `VITE_POSTHOG_HOST`, `VITE_SPOTIFY_CLIENT_ID`, `VITE_SPOTIFY_REDIRECT_URI`, `GEMINI_API_KEY`, `APP_URL`, and the Feed.fm values if used.
2. Open this PR's Vercel preview and smoke test: `/`, `/catalog`, a deep link refresh, `/assets/<hash>.js` (200, immutable), `/api/generate` (not the SPA page), sign-in via Supabase, Spotify connect.
3. Add the Vercel URL and any custom domain to Supabase Auth redirect URLs and the Spotify dashboard.
4. Merge this PR.
5. If a custom domain points at Cloud Run (domain mapping or load balancer), repoint its DNS to Vercel. Lower the TTL first. **Rollback:** set DNS back to the Cloud Run target.
6. Watch 3 to 7 days with Cloud Run still deployed.
7. Then, and only then: delete the Cloud Run service, Artifact Registry repo, Cloud Build trigger and Secret Manager secret, and remove `Dockerfile`, `nginx.conf`, `cloudbuild.yaml`, `.gcloudignore`, `docs/deployment.md` and the container tests in a follow-up PR.
8. Pay any past-due Google balance, then close the billing account.
