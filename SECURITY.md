# Security notes: split-hosting sign-in

Status, December 23, 2026: **private testing only.** The site is split between GitHub Pages (`https://parkersmithh.github.io/RobotaxiCodes/`) and a Cloudflare Worker (`https://robotaxi-codes.contactjoeclos.workers.dev`). Public referral submissions are closed (`submissions_enabled` and `terms_verified` are false). Before a public launch, the site moves to a dedicated domain (see the migration plan below).

How sign-in works is described in README.md, "Split hosting and sign-in", and at the top of `worker/auth.js`.

## Review

| Area | What the code does | Residual risk |
| --- | --- | --- |
| **One-time code replay** | The handoff code is random (32 bytes), stored in KV only as a SHA-256 hash, lives 2 minutes, and is deleted on the first exchange attempt, even a failed one. Redeeming it also needs the PKCE-style verifier, which stays in the starting tab's `sessionStorage`; the Worker checks `SHA256(verifier)` against the challenge sent at the start. | KV deletes can take up to about 60 seconds to reach other Cloudflare locations, so a code copied within that window could in theory be tried twice from far apart. Without the verifier it is useless, so this is accepted. |
| **OAuth state** | The state is random (24 bytes), single-use (deleted from KV before the code exchange), expires in 10 minutes, and must match a `__Host-` cookie (Secure, HttpOnly, SameSite=Lax, Path=/) set on the Worker's own domain when sign-in started. Google's code is exchanged with PKCE (S256). The email must be verified by Google. | None known. |
| **Open redirects** | `returnTo` must be a same-site path (no scheme, no `//`, no backslashes, no control characters or `#`, nothing under `/api`, `/oauth`, `/go` or `/signin`) and is resolved only against `FRONTEND_URL`. The page checks it again. `/go/:id` only redirects to stored links that still match the current link rules. | None known. |
| **Session token theft** | Tokens are random (32 bytes), stored server-side only as SHA-256 hashes, sent only in the `Authorization` header to the API (never cookies or URLs), and expire after 14 days. The page CSP (meta tag) allows scripts only from the site and Cloudflare Turnstile; there are no inline scripts or event handlers. | **The shared origin (below).** Also, the token is in `localStorage`, so any script injection on the site could read it; a dedicated domain with HttpOnly cookies removes that. GitHub Pages can't send `frame-ancestors` or other security headers, so the pages can be framed. |
| **Cross-origin requests** | CORS answers only the exact origins in `ALLOWED_ORIGINS` (no wildcard, `Vary: Origin`, no `Allow-Credentials`). Every POST/PATCH/PUT/DELETE must carry an allowed `Origin` and (except DELETE) a JSON content type, or it is refused before any handler runs. | Non-browser clients can send any `Origin`, but they still need a valid token. |
| **Cross-site scripting** | All user-provided text is escaped before it goes into HTML (`RC.esc`). Avatars are accepted only from `*.googleusercontent.com` over https. Links are validated against the referral URL template. The CSP blocks inline and third-party scripts. | `style-src 'unsafe-inline'` is allowed (styles only). |
| **Session revocation** | Sign-out deletes the session from KV. Each request re-reads the account from D1, so a suspension blocks all writes and a deleted account's tokens stop working at once. Removing someone's admin role in Admin takes effect on their next request. | There is no "sign out everywhere"; other sessions expire within 14 days. Removing an email from `ADMIN_EMAILS` doesn't remove an existing admin role; revoke it in Admin. |
| **Account deletion** | Deletes the account and, by cascade, its listings, reports and reward counts, plus the activity-log entries about it; one anonymous `account_deleted` entry is kept. Existing tokens stop working because the account no longer exists. | Expired session hashes stay in KV until their TTL; they point at nothing. |
| **Administrator authorization** | Every `/api/admin/*` route calls `requireAdmin`, which re-reads the role and status from D1 on each request. Admins can't suspend or demote themselves. Admin actions are recorded in the activity log. | None known. |

### Tokens never leave the places they belong

- **Logs.** The Worker logs only unhandled errors (event name, message, path without query) and cron results (counts). Automatic per-request logs are off (`observability.logs.invocation_logs: false` in `wrangler.jsonc`), because they would record full request URLs, including Google's `?code=…&state=…` on the OAuth callback. `npm run check:config` enforces this.
- **Query strings.** Session tokens and handoff codes never appear in a query string. The handoff code travels in the URL fragment, which browsers never send to servers or in `Referer`, and the page removes it from the address bar and history straight away. Google's own `code` and `state` are in the callback's query string, as the OAuth standard requires; the code is single-use, short-lived and useless without the client secret and the PKCE verifier. Redirects carry `Referrer-Policy: no-referrer`.
- **Analytics.** The site has no analytics or tracking scripts.
- **Error messages.** API errors are short fixed codes (for example `invalid_handoff`); they never echo tokens, codes or request bodies.

## The shared GitHub Pages origin

Browser storage and CORS work per *origin*, and every GitHub Pages project site of the `parkersmithh` account is served from the same origin, `https://parkersmithh.github.io`. That means:

- any other page published under `https://parkersmithh.github.io/…` can read the Robotaxi Codes session token from `localStorage`; and
- the API's CORS allowlist can't tell those pages apart from Robotaxi Codes, because an `Origin` has no path.

A single malicious or compromised Pages project on that account could therefore act as any signed-in Robotaxi Codes user who visits it, including admins.

**Until the move:** keep testing private, publish no other Pages projects on the `parkersmithh` account (or only fully trusted ones), and keep admin accounts to the people testing.

## Migration plan: a dedicated domain

Goal: the site and the API on one registrable domain, with sessions in Secure, HttpOnly, SameSite cookies that scripts can't read.

1. **Pick the domain** (for example `robotaxicodes.com`; buying one is a separate decision). Add it to the Cloudflare account as a zone.
2. **Choose the hosting layout.** Either:
   - **One origin (recommended):** serve the pages from the Worker with Workers Static Assets at `https://robotaxicodes.com`, so the site and the API share an origin; or
   - **Same site, two origins:** keep the pages on GitHub Pages with a custom domain `https://robotaxicodes.com` (CNAME) and put the Worker on `https://api.robotaxicodes.com` (Workers custom domain). Both are on the same site, so a `SameSite=Lax` cookie set by the API is first-party.
3. **Switch sessions to cookies.** On the callback, set the session cookie directly (`__Host-rc_session`, Secure, HttpOnly, SameSite=Lax, Path=/; with the two-origin layout, `Domain=robotaxicodes.com` and the `__Secure-` prefix instead) and drop the fragment handoff, `/api/auth/exchange` and the `localStorage` token. API calls use `credentials: 'include'` (two origins) or plain same-origin requests. Keep the Origin check on writes as CSRF protection; with two origins, CORS needs `Access-Control-Allow-Credentials: true` for the one exact origin.
4. **Update configuration:** `FRONTEND_URL`, `API_URL`, `ALLOWED_ORIGINS`, `site.config.json` (`siteUrl`, `apiUrl`), Google OAuth (JavaScript origin and redirect URI on the new domain, authorized domain, branding links), and Turnstile hostnames.
5. **Add real security headers** (CSP with `frame-ancestors 'none'`, HSTS, `X-Content-Type-Options`), which GitHub Pages can't send, either from the Worker or with Cloudflare response header rules.
6. **Cut over:** deploy, test sign-in, then redirect `parkersmithh.github.io/RobotaxiCodes/*` to the new domain (a small redirect page per path), and remove `https://parkersmithh.github.io` from `ALLOWED_ORIGINS` so old tokens stop working.

## Reporting a problem

Please don't post security problems in a public issue. Contact the site operator privately (see the Privacy Policy, "Contact").
