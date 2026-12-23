# Security notes: hybrid hosting and cookie sessions

Status, December 23, 2026: **private testing only.** Public referral submissions are closed (`submissions_enabled` and `terms_verified` are false). No custom domain is used.

## Hosting

| Address | Serves | Sessions |
| --- | --- | --- |
| `https://parkersmithh.github.io/RobotaxiCodes/` (GitHub Pages) | The public, signed-out copy: home, referrals, how it works, FAQ, Privacy, Terms. Its sign-in, dashboard, posting, admin and Report links all go to the Worker. Old links to `/signin`, `/dashboard`, `/submit` and `/admin` there are small redirect pages. | None. It stores nothing in the browser, sends no credentials and may only make `GET` requests to the API. |
| `https://robotaxi-codes.contactjoeclos.workers.dev` (Cloudflare Worker) | The full site (Workers Static Assets, built into `dist-worker/`) plus the API, Google sign-in, `/go/:id` and the monthly reset cron. | `__Host-rc_session`: HttpOnly, Secure, SameSite=Lax, Path=/, 14 days. |

`workers.dev` is on the Public Suffix List, so `robotaxi-codes.contactjoeclos.workers.dev` is its own site: no other Worker, GitHub Pages project or website can read or set its cookies, read its storage or pass its same-origin checks. This removes the shared `parkersmithh.github.io` origin risk of the earlier design, in which the session token sat in `localStorage` on an origin shared by every Pages project on the account.

How sign-in works is described at the top of `worker/auth.js`.

## Review

| Area | What the code does | Residual risk |
| --- | --- | --- |
| **Session theft** | Session tokens are random (32 bytes), stored in KV only as SHA-256 hashes and kept in an HttpOnly cookie, so page scripts can't read them. They never appear in URLs, `localStorage`, `sessionStorage` or response bodies. The Worker sends a CSP (scripts only from the site and Cloudflare Turnstile, no inline scripts), HSTS, `nosniff`, `Referrer-Policy` and COOP. Account pages are `Cache-Control: private, no-store`. | `style-src 'unsafe-inline'` is allowed (styles only). |
| **CSRF** | Every POST/PUT/PATCH/DELETE must carry `Origin` equal to the Worker's own origin, a `Sec-Fetch-Site` of `same-origin` when the browser sends one, and (except DELETE) a JSON body. The cookie is `SameSite=Lax`. | None known. |
| **Cross-origin reads** | CORS allows only the exact origins in `ALLOWED_ORIGINS` (the Pages origin), only for `GET`/`HEAD`, without `Allow-Credentials` (`Vary: Origin`). The Pages copy uses `credentials: 'omit'`, so it can read only public data. | None known. |
| **Clickjacking** | Worker pages send `frame-ancestors 'none'` and `X-Frame-Options: DENY`. | GitHub Pages can't send headers, so the public signed-out copy can be framed. It has no account actions. |
| **OAuth state** | Random (24 bytes), single use (deleted from KV before the code exchange), 10 minutes, bound to a `__Host-rc_oauth` cookie (HttpOnly, Secure, SameSite=Lax). The code is exchanged with PKCE (S256). Google must report the email as verified. | None known. |
| **Open redirects** | `returnTo` must be a path on the Worker (starts with one `/`, no backslashes, `#`, spaces or control characters, at most 200 characters, nothing under `/api`, `/oauth`, `/go` or `/signin`). `/go/:id` only redirects to stored links that still match the current link rules. | None known. |
| **Cross-site scripting** | User text is escaped before it goes into HTML (`RC.esc`). Avatars are accepted only from `*.googleusercontent.com` over https. Links are validated against the referral rules. | — |
| **Session revocation** | Sign-out deletes the session from KV and clears the cookie. **Sign out everywhere** (dashboard) and an admin **suspension** set `users.sessions_after`; every session created before it is refused. Each request re-reads the account from D1, so role changes, suspensions and deletions apply at once. | KV deletes can take up to about 60 seconds to reach other Cloudflare locations; `sessions_after` (D1) doesn't depend on that. Removing an email from `ADMIN_EMAILS` doesn't remove an existing admin role; revoke it in Admin. |
| **Account deletion** | Deletes the account and, by cascade, its listings, reports and reward counts, plus the activity-log entries about it; one anonymous `account_deleted` entry is kept. The cookie and current session are cleared. A SHA-256 hash of any link that moderators removed is kept in `blocked_links`, so deleting the account doesn't free that link for relisting. | Old session hashes stay in KV until their TTL; they point at nothing. A suspended user can't sign in, so they can't delete their own account; they contact the operator (Privacy Policy). |
| **Administrator authorization** | Every `/api/admin/*` route calls `requireAdmin`, which re-reads the role and status from D1. Admins can't suspend or demote themselves. Admin actions are recorded in the activity log. | None known. |
| **Bots** | Publishing, replacing and reporting need a Turnstile token, verified on the server. In production the token's hostname must be the Worker's hostname. | — |

### Tokens never leave the places they belong

- **Logs.** The Worker logs only unhandled errors (event name, message, path without query) and cron results (counts). Automatic per-request logs are off (`observability.logs.invocation_logs: false`), because they would record full request URLs, including Google's `?code=…&state=…` on the OAuth callback. `npm run check:config` enforces this.
- **Query strings.** Session tokens never appear in a URL. Google's own `code` and `state` are in the callback's query string, as OAuth requires; the code is single use, short-lived and useless without the client secret and the PKCE verifier. Redirects carry `Referrer-Policy: no-referrer`.
- **Analytics.** The site has no analytics or tracking scripts.
- **Error messages.** API errors are short fixed codes; they never echo tokens, codes or request bodies.

## What a custom domain would still add

Not needed for the security model above. A domain would give a shorter, brandable address, let the public pages send security headers too (if they moved to the Worker or behind Cloudflare), and make the address independent of the Cloudflare account's `workers.dev` subdomain. If one is added later: point it at the Worker (Workers custom domain), update `API_URL`, `site.config.json`, the Google OAuth origin, redirect URI and branding, and the Turnstile hostname. Existing sessions end when the hostname changes, because cookies belong to a hostname.

## Reporting a problem

Please don't post security problems in a public issue. Contact the site operator privately (see the Privacy Policy, "Contact").
