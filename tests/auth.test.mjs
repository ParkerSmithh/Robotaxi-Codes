// Google sign-in flow with Google's endpoints faked (no network). Run: node tests/auth.test.mjs
import { makeEnv, makeCheck, ORIGIN } from './helpers/env.mjs';
import { startOAuth, handleCallback, viewer, SCOPES } from '../worker/auth.js';

const t = makeCheck();
const { check } = t;
const { env, d1 } = await makeEnv();
Object.assign(env, { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', ADMIN_EMAILS: 'Owner@Example.com' });

async function begin(returnTo = '/submit') {
  const r = await startOAuth(new Request(`${ORIGIN}/oauth/google/start?returnTo=${encodeURIComponent(returnTo)}`), env);
  const loc = new URL(r.headers.get('Location'));
  const cookie = r.headers.get('Set-Cookie');
  return { r, loc, state: loc.searchParams.get('state'), cookie: cookie.split(';')[0] };
}
function google(profile, seen) {
  return async (url, init) => {
    if (String(url).includes('/token')) { seen.token = Object.fromEntries(new URLSearchParams(init.body)); return Response.json({ access_token: 'at' }); }
    return Response.json(profile);
  };
}
const callback = (q, cookie, fetcher) => handleCallback(new Request(`${ORIGIN}/oauth/google/callback?${q}`, { headers: cookie ? { Cookie: cookie } : {} }), env, { fetcher });

console.log('1. Start');
{
  const { r, loc, cookie } = await begin();
  check('redirects to Google', r.status === 302 && loc.origin === 'https://accounts.google.com');
  check('basic scopes only', loc.searchParams.get('scope') === SCOPES && SCOPES === 'openid email profile');
  check('PKCE S256', loc.searchParams.get('code_challenge_method') === 'S256' && loc.searchParams.get('code_challenge').length >= 43);
  check('exact redirect URI', loc.searchParams.get('redirect_uri') === `${ORIGIN}/oauth/google/callback`);
  check('state bound to an HttpOnly __Host- cookie', /^__Host-rc_oauth=/.test(cookie) && /HttpOnly/.test(r.headers.get('Set-Cookie')) && /Secure/.test(r.headers.get('Set-Cookie')));
  const off = await startOAuth(new Request(`${ORIGIN}/oauth/google/start`), { ...env, GOOGLE_CLIENT_ID: '' });
  check('not configured -> friendly sign-in error', off.headers.get('Location') === '/signin?error=not_configured');
}

console.log('2. Callback checks');
{
  const seen = {};
  const p = { sub: 'g-1', email: 'rider@example.com', email_verified: true, name: 'Jane Rider', picture: 'https://lh3.googleusercontent.com/a/x' };
  const a = await begin();
  check('state without its browser cookie refused (login CSRF)', (await callback(`code=c&state=${a.state}`, null, google(p, seen))).headers.get('Location') === '/signin?error=invalid_state');
  const b = await begin();
  check('state from another browser refused', (await callback(`code=c&state=${b.state}`, a.cookie, google(p, seen))).headers.get('Location') === '/signin?error=invalid_state');
  const c = await begin();
  const unv = await callback(`code=c&state=${c.state}`, c.cookie, google({ ...p, email_verified: false }, seen));
  check('unverified email refused', unv.headers.get('Location') === '/signin?error=unverified_email');
  check('state is single use', (await callback(`code=c&state=${c.state}`, c.cookie, google(p, seen))).headers.get('Location') === '/signin?error=invalid_state');
  const ok = await begin('/submit');
  const res = await callback(`code=abc&state=${ok.state}`, ok.cookie, google(p, seen));
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('Set-Cookie')];
  const session = setCookies.find(x => x.startsWith('__Host-rc_session='));
  check('success returns to the requested page', res.status === 302 && res.headers.get('Location') === '/submit');
  check('session cookie: HttpOnly, Secure, SameSite=Lax', session && /HttpOnly/.test(session) && /Secure/.test(session) && /SameSite=Lax/.test(session));
  check('PKCE verifier sent on exchange', seen.token && seen.token.code_verifier && seen.token.code_verifier.length >= 43);
  const token = session.split(';')[0].split('=')[1];
  check('session token is not stored raw in KV', ![...env.SESSIONS._store.keys()].some(k => k.includes(token)));
  const me = await viewer(new Request(ORIGIN, { headers: { Cookie: session.split(';')[0] } }), env);
  check('new account created with privacy-friendly name', me && me.display_name === 'Jane R.' && me.role === 'user' && me.email === 'rider@example.com');
  const again = await begin();
  await callback(`code=x&state=${again.state}`, again.cookie, google(p, seen));
  check('returning user reuses the account', d1.query(`SELECT COUNT(*) AS n FROM users`)[0].n === 1);
}

console.log('3. Admin bootstrap and suspension');
{
  const seen = {};
  const s = await begin('/admin');
  await callback(`code=x&state=${s.state}`, s.cookie, google({ sub: 'g-owner', email: 'owner@example.com', email_verified: true, name: 'Owner' }, seen));
  check('ADMIN_EMAILS grants admin (case-insensitive)', d1.query(`SELECT role FROM users WHERE google_sub = 'g-owner'`)[0].role === 'admin');
  d1.exec(`UPDATE users SET status = 'suspended' WHERE google_sub = 'g-1'`);
  const s2 = await begin();
  const r = await callback(`code=x&state=${s2.state}`, s2.cookie, google({ sub: 'g-1', email: 'rider@example.com', email_verified: true }, seen));
  check('suspended account cannot sign in', r.headers.get('Location') === '/signin?error=suspended');
  const bad = await begin('https://evil.test/');
  const r2 = await callback(`code=x&state=${bad.state}`, bad.cookie, google({ sub: 'g-2', email: 'x@example.com', email_verified: true }, seen));
  check('off-site returnTo falls back to the dashboard', r2.headers.get('Location') === '/dashboard');
}
t.finish();
