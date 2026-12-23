# Robotaxi Codes

A community directory of Tesla Robotaxi referral links. Riders can browse links, copy them, open them or pick one at random without an account. Signed-in users (Google) can post one link a month, live right away, and manage it. Listings reset every month (America/Chicago). Admins moderate listings and edit the program settings.

Robotaxi Codes is an independent community site. It is not affiliated with, endorsed by or sponsored by Tesla, Inc.

- **Website (GitHub Pages):** https://parkersmithh.github.io/RobotaxiCodes/ from the repository `ParkerSmithh/RobotaxiCodes`.
- **API (Cloudflare Worker):** https://robotaxi-codes.contactjoeclos.workers.dev serves the JSON API, Google sign-in, `/go/:id` and the monthly reset cron. It serves no pages.
- **Stack:** static HTML, Tailwind CSS 3 and vanilla JavaScript on GitHub Pages; one Cloudflare Worker with D1 (data), KV (sessions) and Turnstile (bot checks). There is no front-end framework.
- **Security:** [SECURITY.md](SECURITY.md) reviews the sign-in design, the shared GitHub Pages origin risk and the plan for a dedicated domain. The current deployment is for private testing only.
- **Plan and design:** [PLAN.md](PLAN.md) covers the migration, the security review, the rules and the gates. [DESIGN.md](DESIGN.md) covers tokens and components.

## Layout

| Path | What it is |
| --- | --- |
| `site/pages/*.html`, `site/partials/*.html` | Page sources. `npm run build` turns them into `dist/*.html`. |
| `site/css/*.css`, `site/tailwind.css` | Styles. These compile to `dist/css/site.css`. |
| `public/` | Static files copied into the build: JS, images, fonts, favicons. |
| `dist/` | The build (not committed). The Pages workflow builds it and deploys it. |
| `worker/` | The Worker: router and CORS, Google OAuth and sessions, referrals, admin, settings, Turnstile, and the monthly reset cron (`reset.js`). |
| `migrations/` | The D1 schema (`0001_initial.sql`), including the seeded program settings. |
| `tests/` | API, auth, reset and site tests, plus `tests/e2e` (local split-hosting server and browser tests). |
| `scripts/` | `build.mjs`, `check-config.mjs` (isolation check) and `make-brand-assets.mjs`. |

The build puts every link, script and asset under the base path taken from `site.config.json` → `siteUrl` (`/RobotaxiCodes`), and points the pages at `apiUrl`. Both URLs can be overridden: `node scripts/build.mjs --site <url> --api <url> --out <dir>`.

## Split hosting and sign-in

`parkersmithh.github.io` and `robotaxi-codes.contactjoeclos.workers.dev` are different *sites* (both `github.io` and `workers.dev` are public suffixes), so a Worker cookie would be a third-party cookie on the website, and browsers increasingly block those. Sign-in therefore uses no cross-site cookies:

1. The sign-in page makes a random verifier, keeps it in `sessionStorage`, and sends the browser to `GET {API}/oauth/google/start?returnTo=…&challenge=SHA256(verifier)`.
2. The Worker stores the OAuth state in KV (10 minutes), binds it to a first-party `__Host-rc_oauth` cookie on the Worker's own domain, and redirects to Google (authorization code flow with PKCE S256, scopes `openid email profile`).
3. Google returns to `{API}/oauth/google/callback`. The Worker checks the state and cookie, exchanges the code, requires a verified email, and creates a **single-use handoff code** (KV, 2 minutes) tied to the page's challenge. It redirects to `https://parkersmithh.github.io/RobotaxiCodes/<page>#rc_auth=<code>`. The code is in the fragment, so it never reaches GitHub's servers or `Referer` headers.
4. The page removes the fragment and POSTs `{code, verifier}` to `{API}/api/auth/exchange`. The Worker deletes the code, checks `SHA256(verifier)`, and returns a random session token (14 days). KV stores only the token's SHA-256 hash.
5. The page keeps the token in `localStorage` (`rc_session`) and sends it as `Authorization: Bearer …` on API calls. Signing out deletes it locally and in KV.

CORS: the Worker answers only origins listed in `ALLOWED_ORIGINS` (exact match, no wildcard, `Vary: Origin`), never sends `Access-Control-Allow-Credentials`, and rejects writes (POST/PATCH/DELETE) whose `Origin` isn't allowed or whose body isn't JSON. Preflights from other origins get no CORS headers.

**Known limit.** Browser storage and CORS work per *origin*, and every GitHub Pages project site of this account shares the origin `https://parkersmithh.github.io`. Any other page published under `parkersmithh.github.io/…` could read the session token and call the API. Until the site moves to a dedicated domain (plan in [SECURITY.md](SECURITY.md)), keep testing private and publish no other untrusted Pages projects on this account. The page CSP (meta tag) only allows scripts from the site itself and Turnstile, which limits token theft through injected scripts.

## Local development

You need Node 22.5 or later. Browser tests also need Microsoft Edge or Google Chrome installed.

```sh
npm install
npm test                 # build, then the API, auth, monthly-reset and static-site tests
npm run test:browser     # site on :8790/RobotaxiCodes, real Worker API on :8791, in Edge; screenshots in test-results/screenshots
npm run preview          # the same two local servers, with seeded demo data
```

`npm run preview` needs no Cloudflare account and no Google credentials. It prints test-only links that sign you in as the seeded admin, owner or new user.

To run the Worker in the real Workers runtime with local-only storage (under `.wrangler/`):

```sh
cp .dev.vars.example .dev.vars   # fill in the OAuth client to test Google sign-in
npm run db:migrate:local
npm run dev                      # Worker API on http://localhost:8787
npm run dev:site                 # site on http://localhost:8790/RobotaxiCodes/, calling :8787
```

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
| `ENVIRONMENT` | `production` | In production, publishing stays closed until `TURNSTILE_SECRET_KEY` is set, and Turnstile tokens must come from an allowed hostname. |
| `FRONTEND_URL` | `https://parkersmithh.github.io/RobotaxiCodes/` | Where sign-in, sign-out and `/go/:id` send people back to. |
| `API_URL` | `https://robotaxi-codes.contactjoeclos.workers.dev` | The Worker's own origin. Used for the OAuth redirect URI. |
| `ALLOWED_ORIGINS` | `https://parkersmithh.github.io` | Comma-separated exact origins allowed to call the API (CORS and write checks). No wildcards. |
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

In the Cloudflare dashboard, go to **Turnstile** and use the `robotaxi-codes` widget (**Managed** mode) with the hostname `parkersmithh.github.io` (the widget is only shown on the Pages site; `robotaxi-codes.contactjoeclos.workers.dev` is harmless to keep). Put the site key in `TURNSTILE_SITE_KEY` and the secret key in the `TURNSTILE_SECRET_KEY` secret. In production the Worker rejects tokens issued for any hostname that isn't in `ALLOWED_ORIGINS`.

## Deploying

Nothing has been deployed. Deploy only after the owner approves it. The commands below are for Windows PowerShell.

**Website.** `.github/workflows/pages.yml` runs the tests and the isolation check, builds `dist/`, and deploys it to GitHub Pages on every push to `main` or `restart/robotaxi-codes-v2`. In the repository settings, **Pages → Source** must be **GitHub Actions**.

**API.**

```powershell
npm.cmd install
npm.cmd test                      # API, auth, monthly reset and site tests
npm.cmd run check:config          # isolation check
npx.cmd wrangler deploy --dry-run # bundle only, nothing uploaded

# Schema on the real D1 database, then the Worker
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
