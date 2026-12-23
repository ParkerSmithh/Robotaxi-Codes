import { allowedOrigins } from './http.js';

// Cloudflare Turnstile (widget "robotaxi-codes") on publishing, replacing and
// reporting. The widget runs on the GitHub Pages frontend, so its tokens carry
// that hostname (parkersmithh.github.io); in production a token issued for any
// hostname outside ALLOWED_ORIGINS is refused.
// With no TURNSTILE_SECRET_KEY (local development) the check passes; in
// production a missing secret keeps public submissions closed instead
// (settings.js submissionGates), so it can't be silently skipped there.

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export async function verifyTurnstile(env, token, request, { fetcher = fetch } = {}) {
  if (!env.TURNSTILE_SECRET_KEY) return env.ENVIRONMENT !== 'production';
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token });
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) body.set('remoteip', ip);
  try {
    const r = await fetcher(VERIFY_URL, { method: 'POST', body });
    const out = await r.json();
    if (!out || out.success !== true) return false;
    if (env.ENVIRONMENT === 'production' && !allowedOrigins(env).some(o => new URL(o).hostname === out.hostname)) return false;
    return true;
  } catch (e) { return false; }
}
