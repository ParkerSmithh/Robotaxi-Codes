# Robotaxi Codes V2: migration plan

Robotaxi Codes is a standalone community directory of Tesla Robotaxi ride-referral
links. It is rebuilt from the Cybercab Hunter referral page (source repository
`ParkerSmithh/CybercabHunter`, commit `bd62156`). It reuses that code and its
architecture, but none of Cybercab Hunter's infrastructure, credentials or data.

> **Update, December 23, 2026: hybrid hosting.** The Worker now also serves the full site
> (Workers Static Assets). Sign-in, the dashboard, posting, reporting and admin run there,
> with an HttpOnly `__Host-rc_session` cookie, "sign out everywhere" and revocation on
> suspension. The GitHub Pages copy is public and signed-out only, holds no session and may
> only read the public API. The bearer token, `localStorage` and the code handoff described
> below are gone. See README.md and SECURITY.md.
>
> **Update, December 23, 2026 (branch `cloudflare-worker`).** The site is split-hosted:
> the pages stay on GitHub Pages at `https://parkersmithh.github.io/RobotaxiCodes/`, and the
> Worker `robotaxi-codes` (on workers.dev) serves only the API, Google sign-in, `/go/:id` and
> the cron, using the owner's real resources (`robotaxi-codes-db`, `robotaxi-codes-sessions`).
> Sections 5 and 6 below are superseded where they differ:
>
> - sign-in hands a one-time code back to the page, which swaps it for a bearer token kept in
>   localStorage; there are no cross-site cookies, and CORS is an exact allowlist;
> - one listing per account per America/Chicago month, live as soon as it passes the
>   automatic checks (no manual approval); the owner can edit or replace it during the month;
> - an hourly cron deletes last month's listings (`worker/reset.js`);
> - the link format is the admin-editable template `https://tesla.com/robotaxi/{code}`
>   (temporary); publishing stays closed in the seed (`submissions_enabled` and
>   `terms_verified` false).
>
> See README.md, "Split hosting and sign-in", "Monthly cycle" and "Deploying".

## 1. What was inspected in Cybercab Hunter

| Area | Source location | Decision |
|---|---|---|
| Referral page | `public/referrals.html` | **Reused** as the homepage layout (hero, stats band, directory and Post panel, How It Works, FAQ). |
| Referral CSS | `public/css/referrals.css` | **Reused** as `public/css/site.css`, with the light theme dropped (dark only). |
| Referral JS | `public/js/referrals.js` | **Adapted** into `public/js/directory.js` (now link-only, with Open/Copy and the Copied state). |
| Moderation JS | `public/js/moderation-referrals.js` | Patterns reused in `public/js/admin.js`. |
| Referral API | `worker/referrals.js` (683 lines) | **Adapted** into `worker/referrals.js`. Kept: one active listing per account (partial unique index), duplicate prevention, fixed per-account rotation slot, 6-hour Recommended window, 16-seed Random, the Newest cursor, edge cache with epoch keys, reports, moderation actions, audit history. |
| Referral schema | `migrations/0062_referrals.sql` | **Adapted** into the new `migrations/0001_initial.sql`. |
| Feature flags | `referral_settings.program` (`status`, `submissions_enabled`, `allowed_domains`) | **Reused and extended.** What blocked submissions before: `status = 'awaiting_launch'`, `submissions_enabled = false` and an empty `allowed_domains`. |
| Google auth | `worker/google-auth.js` | **Adapted** into `worker/auth.js` (see section 4 for the security changes). |
| Sessions | `worker/tesla.js requireUserId`, KV `session:<token>` | **Replaced** with HttpOnly cookie sessions in a new KV namespace, with tokens hashed at rest. |
| Roles | `users.role = 'moderator'` | **Replaced** with `users.role IN ('user','admin')`, bootstrapped from the `ADMIN_EMAILS` secret. No Cybercab Hunter admin carries over. |
| Profiles / avatars | `worker/profile.js`, `worker/avatars.js` (R2 uploads) | Simplified: Google picture or initials. No R2 uploads. |
| Nav, footer, brand | `site-nav.css`, `brand-type.css`, `main.js initNav/initSiteMenu/toast/avatar` | **Reused** as `public/js/site.js` (about 10% of `main.js`). |
| Tests | `tests/helpers/d1-sqlite.mjs` (D1 over `node:sqlite` with the real migrations), `tests/e2e/harness.mjs` | **Reused.** |
| Cloudflare | `wrangler.jsonc` (production KV/D1/R2 ids, the `cybercabhunter.com` route, 4 crons, AI, rate limiters) | **Replaced** with a new config that uses placeholder ids. |
| GitHub Actions | `.github/workflows/pages.yml` (publishes a cybercabhunter.com redirect to GitHub Pages) | **Removed.** Replaced by a test-only CI workflow with no deploy step. |

## 2. Removed (not carried into this branch)

Vehicle registry, cars and vehicle pages, sightings and camera detection, zones/maps
(MapLibre), replay, fleet ROI/ETA simulator, DMV tracking, receipt ingestion and
Gmail import, Tesla Fleet API and account linking, Muse connector, push/APNs, social
feed, reviews, follows, XP/ranks/streaks, leaderboards, news (with Workers AI), the iOS
app (`app/`, `ios-native/`), the Pages redirect, all 64 migrations, all crons, the R2
buckets, the rate-limit bindings, and every non-referral test and doc. The referral
system had three dependencies on these features: `publicPerson()` from `reviews.js`,
`profileEpoch()` from `profile-cache.js`, and `requireUserId()` from `tesla.js`. All
three were reimplemented inside the new modules.

## 3. Architecture (unchanged stack)

- Static HTML with Tailwind CSS. Tailwind is now compiled at build time (`npm run build`)
  instead of the 400 KB in-browser CDN runtime, which makes pages load faster. Plus
  vanilla JS and the existing CSS.
- One Cloudflare Worker (`robotaxi-codes`) serves the static assets and the API from the
  same origin. That allows first-party cookies and removes the need for CORS.
- D1 (`robotaxi-codes-db`) holds users, listings, reports, settings, audit and reward
  progress.
- KV (`robotaxi-codes-sessions`) holds sessions, OAuth state and the cache epoch.
- Turnstile (`robotaxi-codes`) protects publishing and reporting once its keys are set.
- Pages come from `site/pages/*.html` plus `site/partials/*`. `scripts/build.mjs`
  expands the shared header and footer into `public/`.

## 4. Authentication: security review of the inherited code

The inherited Google flow is sound in its core: a server-side code exchange, a
single-use KV state, `email_verified` required, and a sanitized `returnTo`. These
issues were found and fixed:

1. **Session token in `localStorage`, handed over in the URL fragment.** Any XSS could
   steal it. This was needed only because the old frontend and Worker ran on different
   sites. **Fix:** same-origin `__Host-rc_session` cookie (HttpOnly, Secure,
   SameSite=Lax).
2. **Session tokens stored raw in KV.** **Fix:** the KV key is the SHA-256 of the token.
3. **No login-CSRF binding.** The OAuth state lived only in KV, so an attacker could
   complete their own login in a victim's browser. **Fix:** the state is also bound to a
   short-lived `__Host-rc_oauth` cookie and compared at callback. PKCE (S256) was added.
4. **Cookie auth needs CSRF protection on writes.** **Fix:** every non-GET API request
   must carry `Origin` equal to the site origin and use a JSON content type.
5. **Sign-out only deleted the browser copy** (it called the Tesla disconnect route).
   **Fix:** `POST /api/auth/signout` deletes the server session.
6. **Suspension:** every authenticated request re-reads `users.status`, so a suspended
   account loses access immediately.
7. **Scopes:** `openid email profile` only. Gmail, Tesla and the iOS app code exchange
   were removed.

## 5. Referral rules (enforced on the server)

- Google sign-in is required to publish. Browsing, copying and opening need no account.
- One listing per account (`active` or `paused`), enforced by a partial unique index.
- One listing per normalized link across accounts, enforced by a partial unique index.
- A link that was removed by an admin can't be relisted.
- **Link validation:** https only, no credentials, no IP hosts, no ports. The link must
  match an admin-configured **allow rule** (`host` or `host/path-prefix`, empty by
  default, so nothing is accepted until Tesla's format is confirmed). It must not match
  a **block rule**. Block rules ship with the Tesla vehicle-referral formats
  (`tesla.com/referral`, `tesla.com/*/referral`, `ts.la`). Tracking parameters are
  dropped; all other parameters are kept. No URL is ever constructed by the site.
- **Fair order:** each account has a fixed rotation slot (a hash of its id). Editing,
  pausing or reposting never moves it. Recommended rotates every 6 hours. Random uses a
  per-visitor seed. Newest sorts by when the account first listed, so reposting doesn't
  bump a listing to the top. There is no paid or owner priority, and no click/copy
  scoring.
- **Get random referral:** the server picks uniformly among eligible listings
  (count + offset).
- Eligible means `active`, not marked "monthly limit reached" for the current UTC month,
  and confirmed within `stale_after_days`. That limit is a site rule, admin-configurable
  and disclosed.
- `/go/:id` re-validates the stored link against the *current* rules before it
  redirects (302, nothing logged). If the rules tighten, old links stop opening.
- Nothing tracks copies, clicks or redemptions.

## 6. Program information

The seeded settings come from the Robotaxi app screenshot: $10 ride credit per
qualifying referred friend who takes a ride, 15 rewards per month max, $150 per month
max. Status is `live`. The new-rider reward is left empty, so it is omitted rather than
shown as TBD. Every value can be edited in Admin, Program settings.

**Public submissions open only when all of these are true:** status is `live`,
`submissions_enabled` is on, `terms_verified` is on (an admin has checked Tesla's
Robotaxi-specific terms), at least one link allow rule exists, and (in production) `TURNSTILE_SECRET_KEY`
is set. The settings gates are off in the migration. Admins can switch them on in local or staging databases to
test.

## 7. Phases

1. ✅ Inspect the source; write PLAN.md and DESIGN.md.
2. ✅ Orphan branch `restart/robotaxi-codes-v2`; disable push to CybercabHunter; remove
   the inherited workflow.
3. ✅ New schema and Worker (auth, referrals, me, admin, settings, Turnstile).
4. ✅ Pages: Home, Referrals, Submit, How It Works, FAQ, Sign In, Dashboard, Admin,
   Privacy, Terms, 404.
5. ✅ Brand: logo, favicons, OG image. SEO: titles, canonicals, sitemap, robots, JSON-LD.
6. ✅ Tests: API and auth (node:sqlite over the real migrations), static site checks,
   and browser tests (the real Worker behind a local server, Playwright + Edge, desktop
   and mobile screenshots). Also smoke-tested in real workerd with `wrangler dev --local`.
   CI (`.github/workflows/test.yml`) runs tests only; it cannot deploy.
7. ⏳ **Waiting on the owner:** create the Cloudflare resources and Google OAuth client,
   confirm the official link format and terms, approve deployment, and approve pushing
   the branch.
