// Local, isolated server for browser tests and previews: the real Worker
// (worker/index.js) over node:sqlite D1 (the real migrations) and an in-memory
// KV, with ./public served like Workers Static Assets (auto-trailing-slash,
// 404-page, public/_headers). Nothing touches any Cloudflare resource.
//
//   node tests/e2e/server.mjs [port]      (default 8790; prints seeded accounts)
//
// Test-only route (this server, never the Worker): GET /__test/login?as=<user id>
// sets that account's session cookie.

import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestD1, fakeKV } from '../helpers/d1-sqlite.mjs';
import { createSession, rankFor } from '../../worker/auth.js';
import worker from '../../worker/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUB = join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };

// public/_headers: "/*" rules plus simple "/prefix/*" rules.
function parseHeaders() {
  const rules = [];
  let cur = null;
  for (const line of readFileSync(join(PUB, '_headers'), 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) { cur = { pattern: line.trim(), headers: {} }; rules.push(cur); continue; }
    const i = line.indexOf(':');
    cur.headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return rules;
}
const HEADER_RULES = parseHeaders();
const ruleHeaders = path => Object.assign({}, ...HEADER_RULES.filter(r => r.pattern === '/*' || (r.pattern.endsWith('/*') && path.startsWith(r.pattern.slice(0, -1)))).map(r => r.headers));

const file = p => { const f = join(PUB, p); return existsSync(f) && statSync(f).isFile() ? f : null; };
function serveAsset(request) {
  const url = new URL(request.url);
  let p = decodeURIComponent(url.pathname);
  if (p.includes('..')) return new Response('Bad path', { status: 400 });
  // auto-trailing-slash: /x.html -> /x, /x serves x.html, / serves index.html.
  if (p.endsWith('.html') && p !== '/404.html') return new Response(null, { status: 307, headers: { Location: p.replace(/(index)?\.html$/, '') || '/' } });
  const f = p === '/' ? file('index.html') : (file(p.slice(1)) || (!extname(p) && file(p.slice(1).replace(/\/$/, '') + '.html')));
  const headers = ruleHeaders(p);
  if (!f) return new Response(readFileSync(join(PUB, '404.html')), { status: 404, headers: { ...headers, 'Content-Type': TYPES['.html'] } });
  return new Response(readFileSync(f), { status: 200, headers: { ...headers, 'Content-Type': TYPES[extname(f)] || 'application/octet-stream' } });
}

export const TEST_RULE = 'ride.example-robotaxi.test/r';
export const IDS = {
  admin: '00000000-0000-4000-8000-000000000001',
  owner: '00000000-0000-4000-8000-000000000002',
  fresh: '00000000-0000-4000-8000-000000000003'
};
const NAMES = ['Maya R.', 'Devon K.', 'Priya S.', 'Luis M.', 'Ava T.', 'Noah B.', 'Grace L.', 'Omar H.', 'Ivy C.', 'Ethan P.', 'Zoe W.', 'Sam D.', 'Ruth A.', 'Kai N.'];

export async function startServer({ port = 8790, listings = 14, open = true } = {}) {
  const origin = `http://localhost:${port}`;
  const DB = createTestD1();
  const env = { DB, SESSIONS: fakeKV(), SITE_URL: origin, ENVIRONMENT: 'development', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', ASSETS: { fetch: async req => serveAsset(req instanceof Request ? req : new Request(req)) } };
  const run = (sql, ...a) => DB.prepare(sql).bind(...a)._exec();
  const addUser = async (id, name, role = 'user', email = `${id.slice(-4)}@example.com`) =>
    run(`INSERT INTO users (id, google_sub, email, google_name, display_name, role, rank_key) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, 'sub-' + id, email, name, name, role, await rankFor(id));
  await addUser(IDS.admin, 'Admin A.', 'admin', 'admin@example.com');
  await addUser(IDS.owner, 'Jordan P.', 'user', 'owner@example.com');
  await addUser(IDS.fresh, 'New R.', 'user', 'fresh@example.com');
  if (open) {
    const s = JSON.parse((await DB.prepare(`SELECT value FROM settings WHERE key = 'program'`).first()).value);
    Object.assign(s, { submissions_enabled: true, terms_verified: true, allowed_link_rules: [TEST_RULE] });
    run(`UPDATE settings SET value = ? WHERE key = 'program'`, JSON.stringify(s));
  }
  const listing = (id, userId, code, daysAgo, anon = 0) => {
    const link = `https://${TEST_RULE}/${code}`;
    run(`INSERT INTO referral_listings (id, user_id, link, link_norm, status, rank_key, since_at, confirmed_at, created_at, updated_at)
         SELECT ?, id, ?, ?, 'active', rank_key, datetime('now', ?), datetime('now', ?), datetime('now', ?), datetime('now', ?) FROM users WHERE id = ?`,
      id, link, link.toLowerCase(), `-${daysAgo} days`, `-${Math.min(daysAgo, 3)} days`, `-${daysAgo} days`, `-${daysAgo} days`, userId);
    run(`UPDATE users SET first_listed_at = COALESCE(first_listed_at, datetime('now', ?)), anonymous = ? WHERE id = ?`, `-${daysAgo} days`, anon, userId);
  };
  listing('10000000-0000-4000-8000-000000000002', IDS.owner, 'JORDAN42', 9);
  for (let i = 0; i < listings; i++) {
    const id = `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
    await addUser(id, NAMES[i % NAMES.length]);
    listing(`10000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, id, `RIDER${100 + i}`, i * 2 + 1, i % 5 === 3 ? 1 : 0);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      if (url.pathname === '/__test/login') {
        const token = await createSession(env, url.searchParams.get('as'));
        res.writeHead(302, { 'Set-Cookie': `rc_session=${token}; Path=/; HttpOnly; SameSite=Lax`, Location: url.searchParams.get('to') || '/dashboard' });
        return res.end();
      }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length && !['GET', 'HEAD'].includes(req.method) ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
      const response = await worker.fetch(new Request(url, { method: req.method, headers, body, redirect: 'manual' }), env, { waitUntil() {}, passThroughOnException() {} });
      const out = {};
      response.headers.forEach((v, k) => { out[k] = v; });
      const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
      if (setCookies.length) out['set-cookie'] = setCookies;
      res.writeHead(response.status, out);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      console.error(e);
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('server error');
    }
  });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return { origin, env, DB, close: () => new Promise(r => server.close(r)) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.argv[2]) || 8790;
  const { origin } = await startServer({ port });
  console.log(`Robotaxi Codes test server: ${origin}`);
  console.log(`Sign in as admin: ${origin}/__test/login?as=${IDS.admin}`);
  console.log(`Sign in as owner: ${origin}/__test/login?as=${IDS.owner}`);
  console.log(`Sign in as new user: ${origin}/__test/login?as=${IDS.fresh}`);
}
