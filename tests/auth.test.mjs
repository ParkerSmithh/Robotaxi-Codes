// Google sign-in for split hosting (pages on GitHub Pages, API on the Worker),
// with Google's endpoints faked (no network). Run: node tests/auth.test.mjs
import { makeEnv, makeCheck, ORIGIN, FRONTEND, FRONT_ORIGIN } from './helpers/env.mjs';
import { startOAuth, handleCallback, challengeFor, SCOPES, SESSION_TTL } from '../worker/auth.js';
import worker from '../worker/index.js';

const t = makeCheck();
const { check } = t;
const { env, d1 } = await makeEnv();
Object.assign(env, { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', ADMIN_EMAILS: 'Owner@Example.com' });

const VERIFIER = 'v'.repeat(20) + 'erifier-for-this-tab-only-0123456789';
const CHALLENGE = await challengeFor(VERIFIER);
async function begin(returnTo = '/submit', challenge = CHALLENGE) {
  const r = await startOAuth(new Request(`${ORIGIN}/oauth/google/start?${new URLSearchParams({ returnTo, challenge })}`), env);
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
const errorOf = r => (r.headers.get('Location').match(/#rc_error=([a-z_]+)/) || [])[1];
const handoffOf = r => (r.headers.get('Location').match(/#rc_auth=([A-Za-z0-9_-]+)$/) || [])[1];
const api = (method, path, { body, token, origin = FRONT_ORIGIN } = {}) => worker.fetch(new Request(ORIGIN + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { ...(origin ? { Origin: origin } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }
}), env, { waitUntil() {} });
const exchange = async (code, verifier = VERIFIER, origin) => { const r = await api('POST', '/api/auth/exchange', { body: { code, verifier }, origin }); return { status: r.status, json: await r.json() }; };

const P = { sub: 'g-1', email: 'rider@example.com', email_verified: true, name: 'Jane Rider', picture: 'https://lh3.googleusercontent.com/a/x' };

console.log('1. Start (a top-level visit to the Worker)');
{
  const { r, loc, cookie } = await begin();
  check('redirects to Google', r.status === 302 && loc.origin === 'https://accounts.google.com');
  check('basic scopes only', loc.searchParams.get('scope') === SCOPES && SCOPES === 'openid email profile');
  check('PKCE S256 with Google', loc.searchParams.get('code_challenge_method') === 'S256' && loc.searchParams.get('code_challenge').length >= 43);
  check('redirect URI is the Worker callback', loc.searchParams.get('redirect_uri') === `${ORIGIN}/oauth/google/callback`);
  check('state bound to a first-party HttpOnly __Host- cookie on the Worker', /^__Host-rc_oauth=/.test(cookie) && /HttpOnly/.test(r.headers.get('Set-Cookie')) && /Secure/.test(r.headers.get('Set-Cookie')) && /SameSite=Lax/.test(r.headers.get('Set-Cookie')));
  check('no Referer leaks from the redirect', r.headers.get('Referrer-Policy') === 'no-referrer');
  const noChallenge = await begin('/submit', '');
  check('a start without the page\'s challenge is refused', noChallenge.loc.href.startsWith(`${FRONTEND}signin#rc_error=invalid_state`));
  const off = await startOAuth(new Request(`${ORIGIN}/oauth/google/start?challenge=${CHALLENGE}`), { ...env, GOOGLE_CLIENT_ID: '' });
  check('not configured -> back to the site\'s sign-in page', off.headers.get('Location') === `${FRONTEND}signin#rc_error=not_configured`);
}

console.log('2. Callback checks');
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
  const ok = await begin('/submit');
  const res = await callback(`code=abc&state=${ok.state}`, ok.cookie, google(P, seen));
  const loc = res.headers.get('Location');
  check('success returns to the requested page on GitHub Pages', res.status === 302 && loc.startsWith(`${FRONTEND}submit#rc_auth=`));
  check('the handoff is in the fragment (never sent to GitHub), not the query', !new URL(loc).search && new URL(loc).hash.startsWith('#rc_auth='));
  check('no session cookie is set (cross-site cookies are not used)', !(res.headers.getSetCookie ? res.headers.getSetCookie() : []).some(x => /rc_session/.test(x)));
  check('PKCE verifier sent to Google on exchange', seen.token && seen.token.code_verifier && seen.token.code_verifier.length >= 43);
  const code = handoffOf(res);
  check('handoff code not stored raw in KV', ![...env.robotaxi_codes_sessions._store.keys()].some(k => k.includes(code)));

  const wrong = await exchange(code, 'x'.repeat(43));
  check('handoff with the wrong verifier refused (a stolen code is useless)', wrong.status === 400 && wrong.json.error === 'invalid_handoff');
  check('…and that attempt burned the code', (await exchange(code)).status === 400);

  const ok2 = await begin('/');
  const code2 = handoffOf(await callback(`code=abc&state=${ok2.state}`, ok2.cookie, google(P, seen)));
  check('default return is the site root', !!code2);
  const ex = await exchange(code2);
  check('handoff + verifier -> session token', ex.status === 200 && typeof ex.json.token === 'string' && ex.json.expires_in === SESSION_TTL && ex.json.user.display_name === 'Jane R.');
  check('handoff is single use', (await exchange(code2)).status === 400);
  check('exchange only from the allowed origin', (await exchange('a'.repeat(43), VERIFIER, 'https://evil.test')).status === 403);
  check('session token is not stored raw in KV', ![...env.robotaxi_codes_sessions._store.keys()].some(k => k.includes(ex.json.token)));
  const me = await api('GET', '/api/me', { token: ex.json.token });
  const meJson = await me.json();
  check('the bearer token works for the API', me.status === 200 && meJson.user.email === 'rider@example.com' && meJson.user.role === 'user');
  check('…with CORS for the Pages origin only', me.headers.get('Access-Control-Allow-Origin') === FRONT_ORIGIN);
  await api('POST', '/api/auth/signout', { token: ex.json.token, body: {} });
  check('sign-out deletes the server session', (await api('GET', '/api/me', { token: ex.json.token })).status === 401);
  const again = await begin();
  await callback(`code=x&state=${again.state}`, again.cookie, google(P, seen));
  check('returning user reuses the account', d1.query(`SELECT COUNT(*) AS n FROM users`)[0].n === 1);
}

console.log('3. Admin bootstrap, suspension and return paths');
{
  const seen = {};
  const s = await begin('/admin');
  const r0 = await callback(`code=x&state=${s.state}`, s.cookie, google({ sub: 'g-owner', email: 'owner@example.com', email_verified: true, name: 'Owner' }, seen));
  check('ADMIN_EMAILS grants admin (case-insensitive)', d1.query(`SELECT role FROM users WHERE google_sub = 'g-owner'`)[0].role === 'admin' && r0.headers.get('Location').startsWith(`${FRONTEND}admin#rc_auth=`));
  d1.exec(`UPDATE users SET status = 'suspended' WHERE google_sub = 'g-1'`);
  const s2 = await begin();
  check('suspended account cannot sign in', errorOf(await callback(`code=x&state=${s2.state}`, s2.cookie, google(P, seen))) === 'suspended');
  for (const bad of ['https://evil.test/', '//evil.test/x', '/\\evil.test', '/api/me', '/signin']) {
    const b = await begin(bad);
    const r = await callback(`code=x&state=${b.state}`, b.cookie, google({ sub: 'g-2', email: 'x@example.com', email_verified: true }, seen));
    check(`returnTo ${bad} falls back to the site root`, r.headers.get('Location').startsWith(`${FRONTEND}#rc_auth=`));
  }
}
t.finish();
