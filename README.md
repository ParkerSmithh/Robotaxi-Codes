# Robotaxi Codes

A community directory of Tesla Robotaxi referral links. Riders can browse links, copy them, open them or pick one at random without an account. Signed-in users (Google) can post one link each and manage it. Admins moderate listings and edit the program settings.

Robotaxi Codes is an independent community site. It is not affiliated with, endorsed by or sponsored by Tesla, Inc.

- **Stack:** static HTML, Tailwind CSS 3 and vanilla JavaScript, served by one Cloudflare Worker with Workers Static Assets, D1 and KV. There is no front-end framework.
- **Plan and design:** [PLAN.md](PLAN.md) covers the migration, the security review, the rules and the gates. [DESIGN.md](DESIGN.md) covers tokens and components.

## Layout

| Path | What it is |
| --- | --- |
| `site/pages/*.html`, `site/partials/*.html` | Page sources. `npm run build` turns them into `public/*.html`. |
| `site/css/*.css`, `site/tailwind.css` | Styles. These compile to `public/css/site.css` and `public/css/tw.css`. |
| `public/` | The deployed static files: built pages, JS, images, fonts, `_headers`, sitemap and robots. |
| `worker/` | The Worker: router, Google OAuth and sessions, referrals, admin, settings, Turnstile. |
| `migrations/` | The D1 schema (`0001_initial.sql`), including the seeded program settings. |
| `tests/` | API, auth and site tests, plus `tests/e2e` (local server and browser tests). |
| `scripts/` | `build.mjs` and `make-brand-assets.mjs` (icons and OG image). |

Built files in `public/` are committed, so the deployed site always matches the sources. Run `npm run build` after editing anything under `site/`.

## Local development

You need Node 22.5 or later. Browser tests also need Microsoft Edge or Google Chrome installed.

```sh
npm install
npm test                 # build, then the API, auth and static-site tests
npm run test:browser     # real Worker + local SQLite in Edge; screenshots in test-results/screenshots
npm run preview          # same local server at http://localhost:8790, with seeded demo data
```

`npm run preview` needs no Cloudflare account and no Google credentials. It prints test-only links that sign you in as the seeded admin, owner or new user.

To run the Worker in the real Workers runtime with local-only storage (under `.wrangler/`):

```sh
cp .dev.vars.example .dev.vars   # fill in a Robotaxi Codes OAuth client to test Google sign-in
npm run db:migrate:local
npm run dev                      # http://localhost:8787
```

To make yourself an admin locally, put your Google email in `ADMIN_EMAILS` in `.dev.vars`, then sign in.

## Configuration

### Worker variables (`wrangler.jsonc` → `vars`)

| Name | Purpose |
| --- | --- |
| `ENVIRONMENT` | Set to `production`, `staging` or `development`. In production, Turnstile is required before submissions can open. |
| `SITE_URL` | The public origin, e.g. `https://robotaxicodes.com`. Used for the OAuth redirect URI and for cookie security: `__Host-` cookies on https. |
| `TURNSTILE_SITE_KEY` | The public site key of the `robotaxi-codes` Turnstile widget. |

### Secrets (`wrangler secret put NAME`, or `.dev.vars` locally)

| Name | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_ID` | The OAuth client ID. It must be a new client created for Robotaxi Codes. |
| `GOOGLE_CLIENT_SECRET` | The OAuth client secret. |
| `ADMIN_EMAILS` | A comma-separated list of Google account emails that get the admin role when they sign in. |
| `TURNSTILE_SECRET_KEY` | The Turnstile secret, checked server-side on posting, replacing and reporting. |

The site's canonical URL and contact email for the built pages are in `site.config.json` (`siteUrl`, `contactEmail`). Both are placeholders until the owner confirms them.

### Google OAuth client

In Google Cloud Console, go to APIs & Services, then Credentials, and create an OAuth client ID of type **Web application**. Use a new client for Robotaxi Codes; never reuse another site's client.

- **Authorized JavaScript origins:** `https://<your-domain>`, plus `http://localhost:8787` for local dev and the staging origin if you use one.
- **Authorized redirect URIs:** `https://<your-domain>/oauth/google/callback`, `http://localhost:8787/oauth/google/callback`, and `https://robotaxi-codes-staging.<account>.workers.dev/oauth/google/callback` for staging.
- **Scopes:** `openid`, `email` and `profile` only. These are non-sensitive scopes, so they need no Google verification.
- **OAuth consent screen:** app name "Robotaxi Codes", with your support email and links to `/privacy` and `/terms`.

Sign-in uses the server-side authorization code flow with PKCE (S256). The state is single-use and bound to a cookie, and the account's email must be verified. Sessions are random tokens. They are stored only as SHA-256 hashes in KV, with a 30-day lifetime, in an HttpOnly, Secure, SameSite=Lax cookie.

## Deploying

**Nothing has been deployed.** Deploy only after the owner approves the configuration. Every Cloudflare resource below is new and belongs to Robotaxi Codes only.

1. Create the resources and copy their IDs into `wrangler.jsonc`, replacing the `REPLACE_WITH_*` placeholders:
   ```sh
   npx wrangler d1 create robotaxi-codes-db
   npx wrangler kv namespace create robotaxi-codes-sessions
   ```
   Create a Turnstile widget named `robotaxi-codes` in the Cloudflare dashboard, for your domain, and put its site key in `TURNSTILE_SITE_KEY`.
2. Set `SITE_URL` in `wrangler.jsonc`, and set `siteUrl` and `contactEmail` in `site.config.json`. Then run `npm run build`.
3. Set the secrets:
   ```sh
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put ADMIN_EMAILS
   npx wrangler secret put TURNSTILE_SECRET_KEY
   ```
4. Apply the schema to the new database: `npx wrangler d1 migrations apply robotaxi-codes-db --remote --env=""`.
5. Check the deploy without sending it: `npx wrangler deploy --dry-run --env=""`.
6. Deploy with `npx wrangler deploy --env=""`, then add the custom domain. Use the commented `routes` entry in `wrangler.jsonc` or the dashboard.

For staging, repeat the same steps with the `staging` environment (`--env staging`) and its own D1, KV and OAuth redirect URI.

CI (`.github/workflows/test.yml`) only runs tests. It holds no Cloudflare credentials and cannot deploy.

## Opening public submissions

Submissions stay closed until an admin opens them in **Admin → Program settings**. Opening them needs all of the following, and the admin page lists whichever are still missing:

1. The program status is **Live**.
2. Someone has checked Tesla's official Robotaxi referral terms, and public sharing is allowed. Tick the box and add the terms URL and sources.
3. At least one **allowed link rule** matches the official Robotaxi ride-referral link format, e.g. `host/path-prefix`. Don't guess the format; copy it from a real link the app shares.
4. **Allow signed-in users to publish** is on.
5. In production, `TURNSTILE_SECRET_KEY` is set.

Tesla vehicle referral links (`tesla.com/referral…`, `ts.la/…`) are always refused by the blocked rules.

## Program details shown on the site

The program details come from the Robotaxi app: $10 in ride credits for every friend who takes a ride, up to 15 per month ($150). All of these are editable in Admin → Program settings. The site doesn't show a new-rider reward unless one is entered there.
