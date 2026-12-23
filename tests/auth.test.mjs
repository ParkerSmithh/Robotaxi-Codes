// Google sign-in with same-origin HttpOnly cookie sessions on the Worker, with
// Google's endpoints faked (no network). Run: node tests/auth.test.mjs
import { makeEnv, makeCheck, ORIGIN, FRONT_ORIGIN } from './helpers/env.mjs';
import { startOAuth, handleCallback, SCOPES, SESSION_TTL } from '../worker/auth.js';
import worker from '../worker/index.js';

const t = makeCheck();
const { check } = t;
const { env, d1 } = await makeEnv();
Object.assign(env, { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', ADMIN_EMAILS: 'Owner@Example.com' });

async function begin(returnTo = '/submit') {
  const r = await startOAuth(new Request(`${ORIGIN}/oauth/google/start?${new URLSearchParams({ returnTo })}`), env);
  const loc = new URL(r.headers.get('Location'));
  const cookie = r.headers.get('Set-Cookie') || '';
  return { r, loc, state: loc.searchParams.get('state'), cookie: cookie.split(';')[0] };
}
function google(profile, seen) {
  return async (url, init) => {
    if (String(url).includes('/token')) { seen.token = Object.fromEntries(new URLSearchParams(init.body)); return Response.json({ access_token: 'at' }); }
    return Response.json(profile);
  };
}
const callback = (q, cookie, fetcher) => handleCallback(new Request(`${ORIGIN}/oauth/google/callback?${q}`, { headers: cookie ? { Cookie: cookie } : {} }), env, { fetcher });
const errorOf = r => { const l = r.headers.get('Location') || ''; return l.startsWith(`${ORIGIN}/signin?error=`) ? new URL(l).searchParams.get('error') : null; };
const setCookies = r => (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('Set-Cookie') || '']);
const sessionFrom = r => { const c = setCookies(r).find(x => x.startsWith('__Host-rc_session=') && !/Max-Age=0/.test(x)); return c ? c.split(';')[0].split('=')[1] : null; };
const api = (method, path, { body, session, origin = ORIGIN } = {}) => worker.fetch(new Request(ORIGIN + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { ...(origin ? { Origin: origin } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(session ? { Cookie: `__Host-rc_session=${session}` } : {}) }
}), env, { waitUntil() {} });

const P = { sub: 'g-1', email: 'rider@example.com', email_verified: true, name: 'Jane Rider', picture: 'https://lh3.googleusercontent.com/a/x' };

console.log('1. Start');
{
  const { r, loc, cookie } = await begin();
  check('redirects to Google', r.status === 302 && loc.origin === 'https://accounts.google.com');
  check('basic scopes only', loc.searchParams.get('scope') === SCOPES && SCOPES === 'openid email profile');
  check('PKCE S256 with Google', loc.searchParams.get('code_challenge_method') === 'S256' && loc.searchParams.get('code_challenge').length >= 43);
  check('redirect URI is the Worker callback', loc.searchParams.get('redirect_uri') === `${ORIGIN}/oauth/google/callback`);
  check('state bound to an HttpOnly, Secure, SameSite=Lax __Host- cookie', /^__Host-rc_oauth=/.test(cookie) && /HttpOnly/.test(r.headers.get('Set-Cookie')) && /Secure/.test(r.headers.get('Set-Cookie')) && /SameSite=Lax/.test(r.headers.get('Set-Cookie')));
  check('no Referer leaks from the redirect', r.headers.get('Referrer-Policy') === 'no-referrer');
  const off = await startOAuth(new Request(`${ORIGIN}/oauth/google/start`), { ...env, GOOGLE_CLIENT_ID: '' });
  check('not configured -> the sign-in page says so', off.headers.get('Location') === `${ORIGIN}/signin?error=not_configured`);
}

console.log('2. Callback checks and the session cookie');
{
  const seen = {};
  const a = await begin();
  check('state without its browser cookie refused (login CSRF)', errorOf(await callback(`code=c&state=${a.state}`, null, google(P, seen))) === 'invalid_state');
  const b = await begin();
  check('state from another browser refused', errorOf(await callback(`code=c&state=${b.state}`, a.cookie, google(P, seen))) === 'invalid_state');
  const c = await begin();
  check('unverified email refused', errorOf(await callback(`code=c&state=${c.state}`, c.cookie, google({ ...P, email_verified: false }, seen))) === 'unverified_email');
  check('state is single use', errorOf(await callback(`code=c&state=${c.state}`, c.cookie, google(P, seen))) === 'invalid_state');
  check('Google error -> cancelled', errorOf(await callback(`error=access_denied`, null, google(P, seen))) === 'cancelled');
  const failing = await begin();
  check('token exchange failure -> clear error', errorOf(await callback(`code=c&state=${failing.state}`, failing.cookie, async () => new Response('no', { status: 400 }))) === 'token_exchange_failed');
  const ok = await begin('/submit');
  const res = await callback(`code=abc&state=${ok.state}`, ok.cookie, google(P, seen));
  check('success returns to the requested page on this origin', res.status === 302 && res.headers.get('Location') === `${ORIGIN}/submit`);
  const cookieLine = setCookies(res).find(x => x.startsWith('__Host-rc_session='));
  check('session cookie: __Host-, HttpOnly, Secure, SameSite=Lax, Path=/, 14 days', !!cookieLine && /HttpOnly/.test(cookieLine) && /Secure/.test(cookieLine) && /SameSite=Lax/.test(cookieLine) && /Path=\//.test(cookieLine) && cookieLine.includes(`Max-Age=${SESSION_TTL}`) && !/Domain=/i.test(cookieLine));
  check('the OAuth state cookie is cleared', setCookies(res).some(x => /^__Host-rc_oauth=;.*Max-Age=0/.test(x)));
  check('nothing secret in the redirect URL', !/[?#]/.test(res.headers.get('Location')));
  check('PKCE verifier sent to Google on exchange', seen.token && seen.token.code_verifier && seen.token.code_verifier.length >= 43);
  const token = sessionFrom(res);
  check('session token is not stored raw in KV', !!token && ![...env.robotaxi_codes_sessions._store.keys()].some(k => k.includes(token)));
  const me = await api('GET', '/api/me', { session: token });
  const meJson = await me.json();
  check('the cookie is the session for the API', me.status === 200 && meJson.user.email === 'rider@example.com' && meJson.user.role === 'user');
  check('signed-in API responses are never readable cross-origin', !(await api('GET', '/api/me', { session: token, origin: FRONT_ORIGIN })).headers.get('Access-Control-Allow-Credentials'));
  const out = await api('POST', '/api/auth/signout', { session: token, body: {} });
  check('sign-out clears the cookie', /^__Host-rc_session=;.*Max-Age=0/.test(out.headers.get('Set-Cookie') || ''));
  check('…and deletes the server session (a copied cookie stops working)', (await api('GET', '/api/me', { session: token })).status === 401);
  const ok2 = await begin('');
  const r2 = await callback(`code=abc&state=${ok2.state}`, ok2.cookie, google(P, seen));
  check('default return is the dashboard', r2.headers.get('Location') === `${ORIGIN}/dashboard`);
  check('returning user reuses the account', d1.query(`SELECT COUNT(*) AS n FROM users`)[0].n === 1);
}

console.log('3. Admin bootstrap, suspension, revocation and return paths');
{
  const seen = {};
  const s = await begin('/admin');
  const r0 = await callback(`code=x&state=${s.state}`, s.cookie, google({ sub: 'g-owner', email: 'owner@example.com', email_verified: true, name: 'Owner' }, seen));
  check('ADMIN_EMAILS grants admin (case-insensitive)', d1.query(`SELECT role FROM users WHERE google_sub = 'g-owner'`)[0].role === 'admin' && r0.headers.get('Location') === `${ORIGIN}/admin`);
  const adminToken = sessionFrom(r0);
  check('the admin session works for the admin API', (await api('GET', '/api/admin/overview', { session: adminToken })).status === 200);

  const s1 = await begin();
  const riderToken = sessionFrom(await callback(`code=x&state=${s1.state}`, s1.cookie, google(P, seen)));
  const riderId = d1.query(`SELECT id FROM users WHERE google_sub = 'g-1'`)[0].id;
  await new Promise(r => setTimeout(r, 3));
  check('admin suspends the rider', (await api('POST', `/api/admin/users/${riderId}`, { session: adminToken, body: { action: 'suspend', reason: 'Spam' } })).status === 200);
  check('suspension ends the rider\'s existing sessions', (await api('GET', '/api/me', { session: riderToken })).status === 401);
  const s2 = await begin();
  check('a suspended account cannot sign in again', errorOf(await callback(`code=x&state=${s2.state}`, s2.cookie, google(P, seen))) === 'suspended');
  for (const bad of ['https://evil.test/', '//evil.test/x', '/\\evil.test', '/api/me', '/signin', '/oauth/google/start']) {
    const b = await begin(bad);
    const r = await callback(`code=x&state=${b.state}`, b.cookie, google({ sub: 'g-2', email: 'x@example.com', email_verified: true }, seen));
    check(`returnTo ${bad} falls back to the dashboard on this origin`, r.headers.get('Location') === `${ORIGIN}/dashboard`);
  }
}

console.log('4. Local development (plain http): no __Host- prefix, no Secure');
{
  const local = { ...env, API_URL: 'http://localhost:8787' };
  const r = await startOAuth(new Request('http://localhost:8787/oauth/google/start'), local);
  const c = r.headers.get('Set-Cookie') || '';
  check('http localhost uses bare cookie names without Secure', c.startsWith('rc_oauth=') && !/Secure/.test(c));
}
t.finish();
