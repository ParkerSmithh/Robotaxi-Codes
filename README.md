# Robotaxi Codes

A community directory of Tesla Robotaxi referral links. Riders can browse links, copy them, open them or pick one at random without an account. Signed-in users (Google) can post one link a month, live right away, and manage it. Listings reset every month (America/Chicago). Admins moderate listings and edit the program settings.

Robotaxi Codes is an independent community site. It is not affiliated with, endorsed by or sponsored by Tesla, Inc.

- **Public website (GitHub Pages):** https://parkersmithh.github.io/RobotaxiCodes/ from the repository `ParkerSmithh/RobotaxiCodes`. Signed-out browsing, FAQ, Privacy and Terms.
- **Account site and API (Cloudflare Worker):** https://robotaxi-codes.contactjoeclos.workers.dev serves the full site (Workers Static Assets) plus the JSON API, Google sign-in, `/go/:id` and the monthly reset cron. Sign-in, the dashboard, posting, reporting and admin happen here.
- **Stack:** static HTML, Tailwind CSS 3 and vanilla JavaScript; one Cloudflare Worker with D1 (data), KV (sessions) and Turnstile (bot checks). There is no front-end framework.
- **Security:** [SECURITY.md](SECURITY.md) reviews the hosting, sessions and sign-in. The current deployment is for private testing only.
- **Plan and design:** [PLAN.md](PLAN.md) covers the migration, the security review, the rules and the gates. [DESIGN.md](DESIGN.md) covers tokens and components.

## Layout

| Path | What it is |
| --- | --- |
| `site/pages/*.html`, `site/partials/*.html` | Page sources. `npm run build` turns them into `dist/*.html`. |
| `site/css/*.css`, `site/tailwind.css` | Styles. These compile to `dist/css/site.css`. |
| `public/` | Static files copied into the build: JS, images, fonts, favicons. |
| `dist/` | The GitHub Pages build (not committed). The Pages workflow builds it and deploys it. |
| `dist-worker/` | The Worker's copy of the site (not committed). `wrangler deploy` builds it (`build.command` in `wrangler.jsonc`) and uploads it as static assets. |
| `worker/` | The Worker: router and CORS, Google OAuth and sessions, referrals, admin, settings, Turnstile, and the monthly reset cron (`reset.js`). |
| `migrations/` | The D1 schema: `0001_initial.sql` (with the seeded program settings) and `0002_sessions_and_blocked_links.sql` (session revocation and the blocked-link list). |
| `tests/` | API, auth, reset and site tests, plus `tests/e2e` (local split-hosting server and browser tests). |
| `scripts/` | `build.mjs`, `check-config.mjs` (isolation check) and `make-brand-assets.mjs`. |

`npm run build` makes both copies of the site from the same sources:

- `node scripts/build.mjs` → `dist/`, the Pages copy, under the base path from `site.config.json` → `siteUrl` (`/RobotaxiCodes`). Account pages become redirect pages to the Worker, and every link to them points at the Worker.
- `node scripts/build.mjs --target worker` → `dist-worker/`, the Worker copy, at the root, calling the API on its own origin, with a `_headers` file (CSP with `frame-ancestors 'none'`, HSTS and other security headers).

Canonical URLs always point at the Pages copy. URLs can be overridden: `--site <url> --api <url> --out <dir>`.

## Hybrid hosting and sign-in

No custom domain is needed. The public pages stay on GitHub Pages; everything that needs an account runs on the Worker's own `workers.dev` hostname, where the session is a first-party cookie:

1. **Sign in** sends the browser to `{Worker}/oauth/google/start?returnTo=/dashboard`. The Worker keeps the OAuth state and PKCE verifier in KV (10 minutes), binds the state to a `__Host-rc_oauth` cookie and redirects to Google (scopes `openid email profile`).
2. Google returns to `{Worker}/oauth/google/callback`. The Worker checks the state and cookie, exchanges the code with the verifier and requires a verified email. It sets `__Host-rc_session` (HttpOnly, Secure, SameSite=Lax, Path=/, 14 days) and redirects to the `returnTo` page on the Worker. KV stores only the token's SHA-256 hash.
3. Pages on the Worker call the API same-origin with the cookie. Page scripts can't read it.
4. **Sign out** clears the cookie and the KV session. **Sign out everywhere** (dashboard) ends every session of the account; an admin suspension does the same.

The GitHub Pages copy holds no session at all. It may only make credential-less `GET` requests to the API (CORS for the exact origins in `ALLOWED_ORIGINS`). Writes must come from the Worker's own origin (`Origin` and `Sec-Fetch-Site` checks, JSON bodies).

## Local development

You need Node 22.5 or later. Browser tests also need Microsoft Edge or Google Chrome installed.

```sh
npm install
npm test                 # build, then the API, auth, monthly-reset and static-site tests
npm run test:browser     # Pages copy on :8790/RobotaxiCodes, Worker (site + API) on :8791, in Edge; screenshots in test-results/screenshots
npm run preview          # the same two local servers, with seeded demo data
```

The browser tests use fake data in a local SQLite database: sign-in persistence, sign out everywhere, posting, duplicates, the one-a-month limit, edit/replace/delete, reports, admin moderation and suspension, account deletion, error states, Turnstile (Cloudflare's test keys; skipped without network access) and closed submissions, on desktop and mobile.

`npm run preview` needs no Cloudflare account and no Google credentials. It prints test-only links that sign you in as the seeded admin, owner or new user.

To run the Worker in the real Workers runtime with local-only storage (under `.wrangler/`):

```sh
cp .dev.vars.example .dev.vars   # fill in the OAuth client to test Google sign-in
npm run db:migrate:local
npm run dev                      # Worker copy of the site + API on http://localhost:8787
npm run dev:site                 # optional: the Pages copy on http://localhost:8790/RobotaxiCodes/
```

On plain-http localhost the cookies drop the `__Host-` prefix and `Secure`, since browsers require https for those.

To make yourself an admin locally, put your Google email in `ADMIN_EMAILS` in `.dev.vars`, then sign in.

## Monthly cycle

- Each account can publish **one listing per calendar month**, in **America/Chicago** time. A month starts at 12:00 AM Central on the 1st.
- A listing goes live as soon as it passes the automatic checks. Nobody approves it by hand. The checks are: signed in, not suspended, Turnstile passed, the link matches the official format, it isn't a Tesla vehicle referral link, it isn't already listed this month, and it was never removed by moderation.
- During the month the owner can edit the link, pause, resume, replace or delete the listing. Replacing swaps in a new link (with a fresh Turnstile check) and keeps the month's single listing. Deleting still uses up that month.
- At 12:00 AM Central on the 1st, last month's listings disappear from the site at once. The hourly Cron Trigger (`0 * * * *`, `worker/reset.js`) then deletes them, along with their reports and last month's self-reported reward counts. It keeps listings that admins **removed**, so those links can't be relisted. The cron runs hourly because Central midnight is 05:00 UTC in summer and 06:00 UTC in winter. Runs that find nothing to delete do nothing.

### Referral link format

The format comes from **Admin → Program settings → Referral URL template**. The seeded value is the temporary `https://tesla.com/robotaxi/{code}`. Contributors can paste either the full link or just the code. The stored link is always the template with the code filled in. Codes can use 3–64 letters, digits, `-` and `_`. To change the format, edit the template in Admin. No deploy is needed. Links that no longer match stop opening, because `/go/:id` re-checks every link against the current rules.

## Configuration

### Cloudflare resources (`wrangler.jsonc`)

| Resource | Name | Binding |
| --- | --- | --- |
| Worker | `robotaxi-codes` | — |
| D1 (WNAM) | `robotaxi-codes-db` (`0018c924-cf24-4866-80d7-4d7e083aa494`) | `robotaxi_codes_db` |
| KV | `robotaxi-codes-sessions` (`12c361a1773845fdb8ac5d71045cc61b`) | `robotaxi_codes_sessions` |
| Cron Trigger | `0 * * * *` | `scheduled()` in `worker/index.js` |

These resources belong to Robotaxi Codes only. Run `npm run check:config` before any deploy. It fails if the config has any other binding, ID, route, environment or Cybercab Hunter reference, or if the Worker reads a binding that isn't configured.

### Worker variables (`wrangler.jsonc` → `vars`)

| Name | Value | Purpose |
| --- | --- | --- |
| `ENVIRONMENT` | `production` | In production, publishing stays closed until `TURNSTILE_SECRET_KEY` is set, and Turnstile tokens must be issued for the Worker's hostname. |
| `FRONTEND_URL` | `https://parkersmithh.github.io/RobotaxiCodes/` | The public Pages copy (canonical links, links back from the Worker copy). |
| `API_URL` | `https://robotaxi-codes.contactjoeclos.workers.dev` | The Worker's own origin: the OAuth redirect URI, the only origin allowed to write, and the Turnstile hostname. |
| `ALLOWED_ORIGINS` | `https://parkersmithh.github.io` | Comma-separated exact origins allowed to **read** the public API (GET/HEAD, no credentials). No wildcards. |
| `TURNSTILE_SITE_KEY` | `0x4AAAAAAG-tvshHEE3CHstO` | The public site key of the `robotaxi-codes` Turnstile widget. |
| `GOOGLE_CLIENT_ID` | `661535997167-sjnkse72lj4hunf3vrl9triulnulrfd9.apps.googleusercontent.com` | The OAuth client ID. Public: it appears in every sign-in URL. |

### Secrets (`wrangler secret put NAME`, or `.dev.vars` locally)

| Name | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_SECRET` | The OAuth client secret. |
| `ADMIN_EMAILS` | A comma-separated list of Google account emails that become admins when they sign in. |
| `TURNSTILE_SECRET_KEY` | The Turnstile secret. It is checked on the server when someone publishes, replaces or reports a listing. |

The site and API URLs, repository and contact email used in the built pages are set in `site.config.json` (`siteUrl`, `apiUrl`, `repo`, `contactEmail`). With no `contactEmail`, the Privacy Policy and Terms point to a GitHub issue on the repository.

### Google OAuth client

In Google Cloud Console, go to **APIs & Services → Credentials** and use a **Web application** client for Robotaxi Codes only.

- **Authorized JavaScript origins:** `https://parkersmithh.github.io`, `https://robotaxi-codes.contactjoeclos.workers.dev`, `http://localhost:8787`.
- **Authorized redirect URIs:** `https://robotaxi-codes.contactjoeclos.workers.dev/oauth/google/callback` and `http://localhost:8787/oauth/google/callback`.
- **Scopes:** `openid`, `email` and `profile` only (non-sensitive).
- **Branding:** home page `https://parkersmithh.github.io/RobotaxiCodes/`, privacy policy `https://parkersmithh.github.io/RobotaxiCodes/privacy`, terms `https://parkersmithh.github.io/RobotaxiCodes/terms`.

### Turnstile

In the Cloudflare dashboard, go to **Turnstile** and use the `robotaxi-codes` widget (**Managed** mode). Its hostnames must include `robotaxi-codes.contactjoeclos.workers.dev`: the widget is shown only on the Worker copy, and in production the Worker rejects tokens issued for any other hostname. `parkersmithh.github.io` is no longer needed there. Put the site key in `TURNSTILE_SITE_KEY` and the secret key in the `TURNSTILE_SECRET_KEY` secret.

## Deploying

Deploy only after the owner approves it. The commands below are for Windows PowerShell.

**Website.** `.github/workflows/pages.yml` runs the tests and the isolation check, builds `dist/`, and deploys it to GitHub Pages on every push to `main` or `restart/robotaxi-codes-v2`. In the repository settings, **Pages → Source** must be **GitHub Actions**.

**API.**

```powershell
npm.cmd install
npm.cmd test                      # API, auth, monthly reset and site tests
npm.cmd run check:config          # isolation check
npx.cmd wrangler deploy --dry-run # builds dist-worker/ and bundles; nothing uploaded

# Schema on the real D1 database (applies only migrations not yet applied), then the Worker and its site copy
npx.cmd wrangler d1 migrations apply robotaxi-codes-db --remote
npx.cmd wrangler deploy

# Secrets (each one prompts for its value)
npx.cmd wrangler secret put GOOGLE_CLIENT_SECRET
npx.cmd wrangler secret put ADMIN_EMAILS
npx.cmd wrangler secret put TURNSTILE_SECRET_KEY
```

Until `TURNSTILE_SECRET_KEY` is set, publishing stays closed. It also stays closed while the seeded settings keep `submissions_enabled` and `terms_verified` false; an admin opens it in **Admin → Program settings** once Tesla's terms are confirmed.

CI (`.github/workflows/test.yml`) only runs tests. Neither workflow has Cloudflare credentials, so neither can deploy the Worker.

## Program details shown on the site

The program details come from the Robotaxi app: $10 in ride credits for every friend who takes a ride, up to 15 per month ($150). All of these are editable in Admin → Program settings. The site doesn't show a new-rider reward unless one is entered there.
