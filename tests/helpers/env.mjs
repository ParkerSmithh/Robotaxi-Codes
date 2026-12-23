// A fully wired, isolated test environment: real-SQL D1 (node:sqlite with the
// project's migrations), fake KV and ASSETS. Nothing touches any real resource.
import { createTestD1, fakeKV } from './d1-sqlite.mjs';
import { createSession, rankFor } from '../../worker/auth.js';
import worker from '../../worker/index.js';

export const ORIGIN = 'https://robotaxi-codes.test';

export async function makeEnv({ users = [], admins = [] } = {}) {
  const d1 = createTestD1();
  const env = { DB: d1, SESSIONS: fakeKV(), SITE_URL: ORIGIN, ENVIRONMENT: 'test', ASSETS: { fetch: async () => new Response('<html>page</html>', { headers: { 'Content-Type': 'text/html' } }) } };
  const cookies = {};
  for (const id of [...users, ...admins]) {
    d1.prepare(`INSERT INTO users (id, google_sub, email, google_name, display_name, role, rank_key) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, 'sub-' + id, id.slice(0, 8) + '@example.com', 'Name ' + id.slice(0, 4), 'Rider ' + id.slice(0, 4), admins.includes(id) ? 'admin' : 'user', await rankFor(id))._exec();
    cookies[id] = `__Host-rc_session=${await createSession(env, id)}`;
  }
  async function call(method, path, { as, body, origin = ORIGIN, headers = {} } = {}) {
    const h = { ...headers };
    if (as) h.Cookie = cookies[as];
    if (method !== 'GET' && origin) h.Origin = origin;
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
    else { t.fail++; console.log(`  FAIL - ${label}${extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''}`); }
  };
  t.finish = () => { console.log(`\n${t.pass} passed, ${t.fail} failed`); if (t.fail) process.exit(1); };
  return t;
}

// Test-only uuids.
export const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
