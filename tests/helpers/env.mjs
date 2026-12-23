// A fully wired, isolated test environment: real-SQL D1 (node:sqlite with the
// project's migrations), fake KV and ASSETS. Nothing touches any real resource.
import { createTestD1, fakeKV } from './d1-sqlite.mjs';
import { createSession, rankFor } from '../../worker/auth.js';
import worker from '../../worker/index.js';

// The Worker serves the signed-in site and the API (same origin, cookie
// sessions); the public GitHub Pages copy is another site, as in production.
export const ORIGIN = 'https://robotaxi-codes.test';
export const FRONTEND = 'https://pages.test/RobotaxiCodes/';
export const FRONT_ORIGIN = 'https://pages.test';

export async function makeEnv({ users = [], admins = [] } = {}) {
  const d1 = createTestD1();
  const env = { robotaxi_codes_db: d1, robotaxi_codes_sessions: fakeKV(), API_URL: ORIGIN, FRONTEND_URL: FRONTEND, ALLOWED_ORIGINS: FRONT_ORIGIN, ENVIRONMENT: 'test' };
  const cookies = {};
  for (const id of [...users, ...admins]) {
    d1.prepare(`INSERT INTO users (id, google_sub, email, google_name, display_name, role, rank_key) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, 'sub-' + id, id.slice(0, 8) + '@example.com', 'Name ' + id.slice(0, 4), 'Rider ' + id.slice(0, 4), admins.includes(id) ? 'admin' : 'user', await rankFor(id))._exec();
    cookies[id] = await createSession(env, id);
  }
  // A browser call from the Worker's own pages: same Origin, session cookie.
  async function call(method, path, { as, body, origin = ORIGIN, headers = {} } = {}) {
    const h = { ...headers };
    if (as) h.Cookie = `__Host-rc_session=${cookies[as]}`;
    if (origin) h.Origin = origin;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const r = await worker.fetch(new Request(ORIGIN + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' }), env, { waitUntil() {} });
    let json = null;
    const text = await r.text();
    try { json = JSON.parse(text); } catch (e) { json = null; }
    return { status: r.status, json, text, headers: r.headers };
  }
  return { env, d1, cookies, call };
}

export function makeCheck() {
  const t = { pass: 0, fail: 0 };
  t.check = (label, ok, extra) => {
    if (ok) { t.pass++; console.log(`  ok - ${label}`); }
    else {
      t.fail++;
      const line = `${label}${extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''}`;
      console.log(`  FAIL - ${line}`);
      // On GitHub Actions, also as an annotation, so failures show on the run's summary page.
      // Test data is fake; this never prints secrets.
      if (process.env.GITHUB_ACTIONS) console.log(`::error title=Test failed::${line.slice(0, 900).replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}`);
    }
  };
  t.finish = () => { console.log(`\n${t.pass} passed, ${t.fail} failed`); if (t.fail) process.exit(1); };
  return t;
}

// Test-only uuids.
export const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
