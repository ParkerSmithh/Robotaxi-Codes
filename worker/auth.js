// Google Sign-In and sessions for SPLIT HOSTING: the pages are on GitHub Pages
// (https://parkersmithh.github.io/RobotaxiCodes/) and this Worker is on
// workers.dev. github.io and workers.dev are separate sites (both are on the
// Public Suffix List), so a cookie set by the Worker would be a THIRD-PARTY
// cookie on the pages, and Safari, Firefox and (increasingly) Chrome block
// those. The session therefore never relies on a cross-site cookie:
//
//  1. The page creates a random one-time `verifier`, keeps it in sessionStorage
//     and opens  GET /oauth/google/start?returnTo=/x&challenge=SHA256(verifier).
//  2. The Worker stores {challenge, returnTo, PKCE verifier} in KV under a random
//     state, binds the state to a short-lived first-party cookie on the
//     Worker's own site (a top-level visit, so SameSite=Lax works), and sends
//     the browser to Google (authorization code + PKCE S256).
//  3. Google returns to GET /oauth/google/callback on the Worker. The Worker
//     checks the state (single use, same browser), exchanges the code, requires
//     a verified email, and creates a ONE-TIME handoff code (KV, 2 minutes).
//  4. The Worker redirects to the frontend with the handoff code in the URL
//     FRAGMENT (#rc_auth=…): fragments are never sent to GitHub's servers or
//     in Referer headers, and the page strips it from the address bar at once.
//  5. The page POSTs {code, verifier} to /api/auth/exchange. The Worker checks
//     SHA256(verifier) == challenge, deletes the code, and returns a session
//     token. A stolen handoff code is useless without the verifier, which never
//     left the page that started the sign-in, so a login can't be completed in
//     (or forced onto) another browser.
//  6. The page stores the token and sends it as "Authorization: Bearer …".
//     KV keeps only its SHA-256. Sign-out deletes it server-side.
//
// Scopes: openid email profile. No Google API is called after sign-in.

import { json, fail, sqlNow, newId, sha256Hex, randomToken, readCookie, readJson, cookieName, setCookie, clearCookie, apiOrigin, frontendUrl, bearerToken } from './http.js';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
export const SCOPES = 'openid email profile';
const STATE_TTL = 600;
const HANDOFF_TTL = 120;
export const SESSION_TTL = 60 * 60 * 24 * 14;   // 14 days
const OAUTH = 'rc_oauth';
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;      // base64url SHA-256

export const googleConfigured = env => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
export const redirectUri = (env, request) => `${apiOrigin(env, request)}/oauth/google/callback`;

// A path on the FRONTEND (relative to its base path), never an absolute URL,
// an API/OAuth route or the sign-in page itself.
export function sanitizeReturnPath(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 200) return null;
  if (raw[0] !== '/' || raw[1] === '/' || /[\u0000- \u007f\\#]/.test(raw)) return null;
  let parsed;
  try { parsed = new URL(raw, 'https://internal.invalid'); } catch (e) { return null; }
  if (parsed.origin !== 'https://internal.invalid') return null;
  const path = parsed.pathname + parsed.search;
  if (path.startsWith('//') || /^\/(api|oauth|go)(\/|$)/.test(path) || /^\/signin(\.html)?$/.test(parsed.pathname)) return null;
  return path;
}

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const challengeFor = async verifier => b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
const redirect = (location, cookies = []) => {
  const h = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers: h });
};
// Back to the frontend sign-in page with an error code (in the fragment).
const signinError = (env, code, cookies = []) => redirect(`${frontendUrl(env, '/signin')}#rc_error=${encodeURIComponent(code)}`, cookies);

export async function startOAuth(request, env) {
  if (!googleConfigured(env)) return signinError(env, 'not_configured');
  const params = new URL(request.url).searchParams;
  const challenge = params.get('challenge') || '';
  if (!CHALLENGE_RE.test(challenge)) return signinError(env, 'invalid_state');
  const returnTo = sanitizeReturnPath(params.get('returnTo')) || '/';
  const state = randomToken(24);
  const verifier = randomToken(48);
  await env.robotaxi_codes_sessions.put(`oauth:${state}`, JSON.stringify({ verifier, returnTo, challenge }), { expirationTtl: STATE_TTL });
  const u = new URL(AUTHORIZE_URL);
  u.search = new URLSearchParams({
    response_type: 'code', client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(env, request),
    scope: SCOPES, state, code_challenge: await challengeFor(verifier), code_challenge_method: 'S256',
    access_type: 'online', prompt: 'select_account', include_granted_scopes: 'false'
  }).toString();
  return redirect(u.toString(), [setCookie(env, OAUTH, state, { maxAge: STATE_TTL })]);
}

// Default public name: first name and last initial ("Joe C."), never the email.
export function defaultDisplayName(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return 'Rider';
  const first = words[0].slice(0, 30);
  return words.length > 1 ? `${first} ${words[words.length - 1][0].toUpperCase()}.` : first;
}
export const adminEmails = env => String(env.ADMIN_EMAILS || '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
export async function rankFor(userId) {
  return parseInt((await sha256Hex('rank:' + userId)).slice(0, 8), 16) >>> 1;
}

// Creates or updates the account for a verified Google identity; returns the row.
export async function upsertGoogleUser(sql, env, profile) {
  const email = String(profile.email).toLowerCase();
  const picture = typeof profile.picture === 'string' && /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//.test(profile.picture) ? profile.picture.slice(0, 500) : null;
  const name = typeof profile.name === 'string' ? profile.name.trim().slice(0, 80) : null;
  const makeAdmin = adminEmails(env).includes(email);
  const now = sqlNow();
  const existing = await sql.prepare(`SELECT id, role FROM users WHERE google_sub = ?`).bind(profile.sub).first();
  if (existing) {
    await sql.prepare(`UPDATE users SET email = ?, google_name = ?, avatar_url = ?, last_login_at = ?, updated_at = ?${makeAdmin ? `, role = 'admin'` : ''} WHERE id = ?`)
      .bind(email, name, picture, now, now, existing.id).run();
    if (makeAdmin && existing.role !== 'admin') await audit(sql, { actor: null, subject: existing.id, action: 'admin_granted', detail: { via: 'ADMIN_EMAILS' } });
    return sql.prepare(`SELECT * FROM users WHERE id = ?`).bind(existing.id).first();
  }
  const id = newId();
  await sql.prepare(`INSERT INTO users (id, google_sub, email, google_name, display_name, avatar_url, role, rank_key, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, profile.sub, email, name, defaultDisplayName(name), picture, makeAdmin ? 'admin' : 'user', await rankFor(id), now).run();
  await audit(sql, { actor: id, subject: id, action: 'account_created', detail: makeAdmin ? { admin: 'ADMIN_EMAILS' } : null });
  return sql.prepare(`SELECT * FROM users WHERE id = ?`).bind(id).first();
}

export async function createSession(env, userId) {
  const token = randomToken(32);
  await env.robotaxi_codes_sessions.put(`session:${await sha256Hex(token)}`, JSON.stringify({ user_id: userId, created_at: Date.now() }), { expirationTtl: SESSION_TTL });
  return token;
}

export async function handleCallback(request, env, { fetcher = fetch } = {}) {
  const url = new URL(request.url);
  const clear = [clearCookie(env, OAUTH)];
  const back = code => signinError(env, code, clear);
  if (!googleConfigured(env)) return back('not_configured');
  if (url.searchParams.get('error')) return back('cancelled');
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const bound = readCookie(request, cookieName(env, OAUTH));
  if (!code || !state || !bound || bound !== state) return back('invalid_state');
  const key = `oauth:${state}`;
  const stored = await env.robotaxi_codes_sessions.get(key);
  if (!stored) return back('invalid_state');
  await env.robotaxi_codes_sessions.delete(key);   // single use
  let flow;
  try { flow = JSON.parse(stored); } catch (e) { return back('invalid_state'); }
  if (!flow || !CHALLENGE_RE.test(flow.challenge || '')) return back('invalid_state');

  let profile;
  try {
    const tok = await fetcher(TOKEN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri(env, request), code_verifier: flow.verifier })
    });
    if (!tok.ok) return back('token_exchange_failed');
    const tokens = await tok.json();
    const info = await fetcher(USERINFO_URL, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    if (!info.ok) return back('failed');
    profile = await info.json();
  } catch (e) { return back('failed'); }
  if (!profile || typeof profile.sub !== 'string' || !profile.sub) return back('failed');
  if (!profile.email || profile.email_verified !== true) return back('unverified_email');

  const user = await upsertGoogleUser(env.robotaxi_codes_db, env, profile);
  if (user.status === 'suspended') return back('suspended');
  const handoff = randomToken(32);
  await env.robotaxi_codes_sessions.put(`handoff:${await sha256Hex(handoff)}`, JSON.stringify({ user_id: user.id, challenge: flow.challenge }), { expirationTtl: HANDOFF_TTL });
  const page = sanitizeReturnPath(flow.returnTo) || '/';
  return redirect(`${frontendUrl(env, page)}#rc_auth=${handoff}`, clear);
}

// POST /api/auth/exchange { code, verifier } -> { token, expires_in, user }
export async function exchangeHandoff(request, env) {
  const p = await readJson(request);
  const code = p && typeof p.code === 'string' ? p.code : '';
  const verifier = p && typeof p.verifier === 'string' ? p.verifier : '';
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(code) || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) return fail('invalid_handoff', 400);
  const key = `handoff:${await sha256Hex(code)}`;
  const raw = await env.robotaxi_codes_sessions.get(key);
  if (!raw) return fail('invalid_handoff', 400);
  await env.robotaxi_codes_sessions.delete(key);   // single use, even when the verifier is wrong
  let h;
  try { h = JSON.parse(raw); } catch (e) { return fail('invalid_handoff', 400); }
  if (!h || h.challenge !== await challengeFor(verifier)) return fail('invalid_handoff', 400);
  const user = await env.robotaxi_codes_db.prepare(`SELECT * FROM users WHERE id = ?`).bind(h.user_id).first();
  if (!user) return fail('invalid_handoff', 400);
  if (user.status !== 'active') return fail('account_suspended', 403);
  const token = await createSession(env, user.id);
  return json({ token, expires_in: SESSION_TTL, user: publicUser(user) });
}

// The signed-in account for this request, or null. Re-read from D1 every time,
// so suspensions, role changes and deletions apply immediately.
export async function viewer(request, env) {
  const token = bearerToken(request);
  if (!token) return null;
  const raw = await env.robotaxi_codes_sessions.get(`session:${await sha256Hex(token)}`);
  if (!raw) return null;
  let s;
  try { s = JSON.parse(raw); } catch (e) { return null; }
  if (!s || !s.user_id) return null;
  return env.robotaxi_codes_db.prepare(`SELECT * FROM users WHERE id = ?`).bind(s.user_id).first();
}

// For writes: signed in AND not suspended.
export async function requireUser(request, env) {
  const user = await viewer(request, env);
  if (!user) return { error: fail('sign_in_required', 401) };
  if (user.status !== 'active') return { error: fail('account_suspended', 403) };
  return { user };
}
export async function requireAdmin(request, env) {
  const { user, error } = await requireUser(request, env);
  if (error) return { error };
  if (user.role !== 'admin') return { error: fail('forbidden', 403) };
  return { user };
}

export async function signOut(request, env) {
  const token = bearerToken(request);
  if (token) await env.robotaxi_codes_sessions.delete(`session:${await sha256Hex(token)}`);
  return json({ success: true });
}

const publicUser = user => ({ display_name: user.display_name, avatar_url: user.avatar_url, anonymous: user.anonymous === 1, role: user.role, status: user.status });

export async function sessionInfo(request, env) {
  const user = await viewer(request, env);
  const turnstile = env.TURNSTILE_SITE_KEY || null;
  if (!user) return json({ signed_in: false, google: googleConfigured(env), turnstile_site_key: turnstile });
  return json({ signed_in: true, google: true, turnstile_site_key: turnstile, user: publicUser(user) });
}

export const audit = (sql, o) => sql.prepare(`INSERT INTO audit_log (id, actor_user_id, subject_user_id, listing_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  .bind(newId(), o.actor || null, o.subject || null, o.listing || null, o.action, o.detail ? JSON.stringify(o.detail).slice(0, 2000) : null, o.at || sqlNow()).run();
export const auditStmt = (sql, o) => sql.prepare(`INSERT INTO audit_log (id, actor_user_id, subject_user_id, listing_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  .bind(newId(), o.actor || null, o.subject || null, o.listing || null, o.action, o.detail ? JSON.stringify(o.detail).slice(0, 2000) : null, o.at || sqlNow());
