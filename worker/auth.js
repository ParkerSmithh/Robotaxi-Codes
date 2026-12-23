// Google Sign-In and sessions. Adapted from Cybercab Hunter's worker/google-auth.js
// (server-side authorization-code flow, single-use state, verified email only,
// sanitized return path), with these changes from its security review:
//   - the session is an HttpOnly, Secure, SameSite=Lax first-party cookie, not a
//     token in localStorage handed over in the URL fragment;
//   - session tokens are stored in KV only as their SHA-256;
//   - the OAuth state is also bound to the browser (a short-lived cookie), so a
//     login can't be completed in someone else's browser (login CSRF);
//   - PKCE (S256) on the code exchange;
//   - sign-out deletes the server-side session;
//   - a suspended or deleted account loses access on its next request.
// Scopes: openid email profile. No Google API is called after sign-in.

import { json, fail, sqlNow, newId, sha256Hex, randomToken, readCookie, cookieName, setCookie, clearCookie, siteOrigin } from './http.js';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
export const SCOPES = 'openid email profile';
const STATE_TTL = 600;
export const SESSION_TTL = 60 * 60 * 24 * 30;
const SESSION = 'rc_session';
const OAUTH = 'rc_oauth';

export const googleConfigured = env => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
export const redirectUri = (env, request) => `${siteOrigin(env, request)}/oauth/google/callback`;

// Only a same-site path, never an API/OAuth route or another origin.
export function sanitizeReturnPath(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 200) return null;
  if (raw[0] !== '/' || raw[1] === '/' || /[\u0000- \u007f\\]/.test(raw)) return null;
  let parsed;
  try { parsed = new URL(raw, 'https://internal.invalid'); } catch (e) { return null; }
  if (parsed.origin !== 'https://internal.invalid') return null;
  const path = parsed.pathname + parsed.search;
  if (path.startsWith('//') || /^\/(api|oauth|go)(\/|$)/.test(path) || /^\/signin(\.html)?$/.test(parsed.pathname)) return null;
  return path;
}

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const challengeFor = async verifier => b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
const redirect = (location, cookies = []) => {
  const h = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers: h });
};

export async function startOAuth(request, env) {
  if (!googleConfigured(env)) return redirect('/signin?error=not_configured');
  const returnTo = sanitizeReturnPath(new URL(request.url).searchParams.get('returnTo')) || '/dashboard';
  const state = randomToken(24);
  const verifier = randomToken(48);
  await env.SESSIONS.put(`oauth:${state}`, JSON.stringify({ verifier, returnTo }), { expirationTtl: STATE_TTL });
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
  await env.SESSIONS.put(`session:${await sha256Hex(token)}`, JSON.stringify({ user_id: userId, created_at: Date.now() }), { expirationTtl: SESSION_TTL });
  return token;
}

export async function handleCallback(request, env, { fetcher = fetch } = {}) {
  const url = new URL(request.url);
  const back = (q, cookies = []) => redirect(`/signin?${q}`, [clearCookie(env, OAUTH), ...cookies]);
  if (!googleConfigured(env)) return back('error=not_configured');
  if (url.searchParams.get('error')) return back('error=cancelled');
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const bound = readCookie(request, cookieName(env, OAUTH));
  if (!code || !state || !bound || bound !== state) return back('error=invalid_state');
  const key = `oauth:${state}`;
  const stored = await env.SESSIONS.get(key);
  if (!stored) return back('error=invalid_state');
  await env.SESSIONS.delete(key);   // single use
  let flow;
  try { flow = JSON.parse(stored); } catch (e) { return back('error=invalid_state'); }

  let profile;
  try {
    const tok = await fetcher(TOKEN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri(env, request), code_verifier: flow.verifier })
    });
    if (!tok.ok) return back('error=token_exchange_failed');
    const tokens = await tok.json();
    const info = await fetcher(USERINFO_URL, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    if (!info.ok) return back('error=failed');
    profile = await info.json();
  } catch (e) { return back('error=failed'); }
  if (!profile || typeof profile.sub !== 'string' || !profile.sub) return back('error=failed');
  if (!profile.email || profile.email_verified !== true) return back('error=unverified_email');

  const user = await upsertGoogleUser(env.DB, env, profile);
  if (user.status === 'suspended') return back('error=suspended');
  const token = await createSession(env, user.id);
  return redirect(`${sanitizeReturnPath(flow.returnTo) || '/dashboard'}`, [clearCookie(env, OAUTH), setCookie(env, SESSION, token, { maxAge: SESSION_TTL })]);
}

// The signed-in account for this request, or null. Re-read from D1 every time,
// so suspensions, role changes and deletions apply immediately.
export async function viewer(request, env) {
  const token = readCookie(request, cookieName(env, SESSION));
  if (!token || token.length > 100) return null;
  const raw = await env.SESSIONS.get(`session:${await sha256Hex(token)}`);
  if (!raw) return null;
  let s;
  try { s = JSON.parse(raw); } catch (e) { return null; }
  if (!s || !s.user_id) return null;
  return env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(s.user_id).first();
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
  const token = readCookie(request, cookieName(env, SESSION));
  if (token && token.length <= 100) await env.SESSIONS.delete(`session:${await sha256Hex(token)}`);
  return json({ success: true }, 200, { 'Set-Cookie': clearCookie(env, SESSION) });
}

export async function sessionInfo(request, env) {
  const user = await viewer(request, env);
  const turnstile = env.TURNSTILE_SITE_KEY || null;
  if (!user) return json({ signed_in: false, google: googleConfigured(env), turnstile_site_key: turnstile });
  return json({
    signed_in: true, google: true, turnstile_site_key: turnstile,
    user: { display_name: user.display_name, avatar_url: user.avatar_url, anonymous: user.anonymous === 1, role: user.role, status: user.status }
  });
}

export const audit = (sql, o) => sql.prepare(`INSERT INTO audit_log (id, actor_user_id, subject_user_id, listing_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  .bind(newId(), o.actor || null, o.subject || null, o.listing || null, o.action, o.detail ? JSON.stringify(o.detail).slice(0, 2000) : null, o.at || sqlNow()).run();
export const auditStmt = (sql, o) => sql.prepare(`INSERT INTO audit_log (id, actor_user_id, subject_user_id, listing_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  .bind(newId(), o.actor || null, o.subject || null, o.listing || null, o.action, o.detail ? JSON.stringify(o.detail).slice(0, 2000) : null, o.at || sqlNow());
