// Local, isolated copy of the production setup for browser tests and previews:
//   * port N    a static server playing GitHub Pages, serving the Pages build
//               (public, signed-out copy) under /RobotaxiCodes/; and
//   * port N+1  the Worker: the Worker build of the site as static assets (with
//               its _headers), plus the real Worker code (worker/index.js) for
//               /api, /oauth and /go, over node:sqlite D1 (the real migrations)
//               and an in-memory KV. Same-origin, HttpOnly cookie sessions.
// Nothing touches any Cloudflare resource.
//
//   node tests/e2e/server.mjs [port]      (default 8790; prints seeded accounts)
//   node tests/e2e/server.mjs --site-only --api http://localhost:8787
//         just the Pages copy, pointing at `wrangler dev` (which serves the Worker copy itself)
//
// Test-only route (this server, never the Worker):
//   GET http://localhost:N+1/__test/login?as=<user id>&to=<path>
// sets that account's session cookie, as a real sign-in does, then goes to <path>.

import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdtempSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createTestD1, fakeKV } from '../helpers/d1-sqlite.mjs';
import { createSession, rankFor, sessionCookie } from '../../worker/auth.js';
import worker from '../../worker/index.js';
import { monthOf } from '../../worker/http.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASE = '/RobotaxiCodes';
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
// Cloudflare's documented Turnstile test keys: always pass / always fail.
export const TURNSTILE_TEST = { siteKey: '1x00000000000000000000AA', passSecret: '1x0000000000000000000000000000000AA', failSecret: '2x0000000000000000000000000000000AA' };

// Build one copy of the site (reusing dist/'s compiled CSS).
function buildSite(target, site, api) {
  const out = mkdtempSync(join(tmpdir(), `rc-${target}-`));
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs'), '--target', target, '--out', out, '--site', site, '--api', api, '--no-css'], { cwd: ROOT, stdio: 'ignore' });
  const css = join(ROOT, 'dist', 'css');
  const files = ['site.css', 'tw.css'];
  if (!files.every(n => existsSync(join(css, n)))) throw new Error('Run npm run build first: the browser tests reuse the compiled CSS in dist/css/.');
  mkdirSync(join(out, 'css'), { recursive: true });
  for (const n of files) copyFileSync(join(css, n), join(out, 'css', n));
  return out;
}

// _headers: "/*" rules plus exact-path rules.
function parseHeaders(dir) {
  const f = join(dir, '_headers');
  if (!existsSync(f)) return () => ({});
  const rules = [];
  let cur = null;
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) { cur = { pattern: line.trim(), headers: {} }; rules.push(cur); continue; }
    const i = line.indexOf(':');
    cur.headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return path => Object.assign({}, ...rules.filter(r => r.pattern === '/*' || r.pattern === path).map(r => r.headers));
}

// GitHub Pages / Workers Static Assets behaviour: /x serves x.html, / serves
// index.html, anything else gets 404.html with status 404.
function staticHandler(dir, base) {
  const file = p => { const f = join(dir, p); return existsSync(f) && statSync(f).isFile() ? f : null; };
  const headersFor = parseHeaders(dir);
  return p => {
    if (p.includes('..')) return { status: 400, body: 'Bad path', headers: { 'Content-Type': 'text/plain' } };
    if (base && p === base) return { status: 301, headers: { Location: base + '/' } };
    const notFound = () => ({ status: 404, body: readFileSync(join(dir, '404.html')), headers: { ...headersFor(p), 'Content-Type': TYPES['.html'] } });
    if (base && !p.startsWith(base + '/')) return notFound();
    const rel = p.slice(base.length + 1);
    if (rel === '_headers') return notFound();
    const f = rel === '' ? file('index.html') : (file(rel) || (!extname(rel) && file(rel.replace(/\/$/, '') + '.html')));
    if (!f) return notFound();
    return { status: 200, body: readFileSync(f), headers: { ...headersFor(p.replace(/\.html$/, '')), 'Content-Type': TYPES[extname(f)] || 'application/octet-stream' } };
  };
}
const send = (res, r) => { res.writeHead(r.status, r.headers || {}); res.end(r.body); };

export const TEST_RULE = 'ride.example-robotaxi.test/r';
export const IDS = {
  admin: '00000000-0000-4000-8000-000000000001',
  owner: '00000000-0000-4000-8000-000000000002',
  fresh: '00000000-0000-4000-8000-000000000003',
  spare: '00000000-0000-4000-8000-000000000004'
};
const NAMES = ['Maya R.', 'Devon K.', 'Priya S.', 'Luis M.', 'Ava T.', 'Noah B.', 'Grace L.', 'Omar H.', 'Ivy C.', 'Ethan P.', 'Zoe W.', 'Sam D.', 'Ruth A.', 'Kai N.'];

export async function startServer({ port = 8790, listings = 14, open = true, turnstile = null } = {}) {
  const pagesOrigin = `http://localhost:${port}`;
  const workerOrigin = `http://localhost:${port + 1}`;
  const origin = pagesOrigin + BASE;            // the public copy, like https://parkersmithh.github.io/RobotaxiCodes
  const pagesDir = buildSite('pages', origin, workerOrigin);
  const workerDir = buildSite('worker', origin, workerOrigin);
  const servePages = staticHandler(pagesDir, BASE);
  const serveWorker = staticHandler(workerDir, '');
  const DB = createTestD1();
  const env = {
    robotaxi_codes_db: DB, robotaxi_codes_sessions: fakeKV(), ENVIRONMENT: 'development',
    FRONTEND_URL: origin + '/', API_URL: workerOrigin, ALLOWED_ORIGINS: pagesOrigin,
    GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret',
    ...(turnstile ? { TURNSTILE_SITE_KEY: TURNSTILE_TEST.siteKey, TURNSTILE_SECRET_KEY: turnstile === 'fail' ? TURNSTILE_TEST.failSecret : TURNSTILE_TEST.passSecret } : {})
  };
  const run = (sql, ...a) => DB.prepare(sql).bind(...a)._exec();
  const addUser = async (id, name, role = 'user', email = `${id.slice(-4)}@example.com`) =>
    run(`INSERT INTO users (id, google_sub, email, google_name, display_name, role, rank_key) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, 'sub-' + id, email, name, name, role, await rankFor(id));
  await addUser(IDS.admin, 'Admin A.', 'admin', 'admin@example.com');
  await addUser(IDS.owner, 'Jordan P.', 'user', 'owner@example.com');
  await addUser(IDS.fresh, 'New R.', 'user', 'fresh@example.com');
  await addUser(IDS.spare, 'Spare S.', 'user', 'spare@example.com');
  {
    const s = JSON.parse((await DB.prepare(`SELECT value FROM settings WHERE key = 'program'`).first()).value);
    Object.assign(s, open ? { submissions_enabled: true, terms_verified: true, referral_url_template: '', allowed_link_rules: [TEST_RULE] } : { submissions_enabled: false, terms_verified: false, referral_url_template: '', allowed_link_rules: [] });
    run(`UPDATE settings SET value = ? WHERE key = 'program'`, JSON.stringify(s));
  }
  const listing = (id, userId, code, daysAgo, anon = 0) => {
    const link = `https://${TEST_RULE}/${code}`;
    run(`INSERT INTO referral_listings (id, user_id, link, link_norm, cycle_month, status, rank_key, since_at, confirmed_at, created_at, updated_at)
         SELECT ?, id, ?, ?, ?, 'active', rank_key, datetime('now', ?), datetime('now', ?), datetime('now', ?), datetime('now', ?) FROM users WHERE id = ?`,
      id, link, `${TEST_RULE}/${code}`.toLowerCase() /* normalizeLink's norm */, monthOf(), `-${daysAgo} days`, `-${Math.min(daysAgo, 3)} days`, `-${daysAgo} days`, `-${daysAgo} days`, userId);
    run(`UPDATE users SET first_listed_at = COALESCE(first_listed_at, datetime('now', ?)), anonymous = ? WHERE id = ?`, `-${daysAgo} days`, anon, userId);
  };
  if (listings > 0) listing('10000000-0000-4000-8000-000000000002', IDS.owner, 'JORDAN42', 9);
  for (let i = 0; i < listings; i++) {
    const id = `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
    await addUser(id, NAMES[i % NAMES.length]);
    listing(`10000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, id, `RIDER${100 + i}`, i * 2 + 1, i % 5 === 3 ? 1 : 0);
  }

  // Failure injection for error-state tests: { path: RegExp, status }.
  const faults = [];

  const pages = http.createServer((req, res) => send(res, servePages(decodeURIComponent(new URL(req.url, pagesOrigin).pathname))));
  const api = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, workerOrigin);
      if (url.pathname === '/__test/login') {
        const token = await createSession(env, url.searchParams.get('as'));
        res.writeHead(302, { 'Set-Cookie': sessionCookie(env, token), Location: url.searchParams.get('to') || '/dashboard' });
        return res.end();
      }
      const fault = faults.find(f => f.path.test(url.pathname));
      if (fault) { res.writeHead(fault.status, { 'Content-Type': 'text/plain' }); return res.end('fault'); }
      // Workers Static Assets: only /api, /oauth and /go run the Worker code.
      if (!/^\/(api|oauth|go)(\/|$)/.test(url.pathname)) return send(res, serveWorker(decodeURIComponent(url.pathname)));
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
  await new Promise(r => pages.listen(port, '127.0.0.1', r));
  await new Promise(r => api.listen(port + 1, '127.0.0.1', r));
  const close = async () => {
    await Promise.all([new Promise(r => pages.close(r)), new Promise(r => api.close(r))]);
    rmSync(pagesDir, { recursive: true, force: true });
    rmSync(workerDir, { recursive: true, force: true });
  };
  return { origin, pagesOrigin, workerOrigin, apiOrigin: workerOrigin, env, DB, faults, close };
}

// Site only, for `npm run dev:site`: the Worker build of the site on its own,
// talking to an API elsewhere (wrangler dev), with no fake data and no test routes.
export async function startSiteOnly({ port = 8790, api = 'http://localhost:8787' } = {}) {
  const siteOrigin = `http://localhost:${port}`;
  const dir = buildSite('pages', siteOrigin + BASE, api);
  const serveStatic = staticHandler(dir, BASE);
  const site = http.createServer((req, res) => send(res, serveStatic(decodeURIComponent(new URL(req.url, siteOrigin).pathname))));
  await new Promise(r => site.listen(port, '127.0.0.1', r));
  return { origin: siteOrigin + BASE, close: () => new Promise(r => site.close(() => { rmSync(dir, { recursive: true, force: true }); r(); })) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes('--site-only')) {
  const a = process.argv.indexOf('--api');
  const { origin } = await startSiteOnly({ api: a > 0 ? process.argv[a + 1] : undefined });
  console.log(`Robotaxi Codes public copy: ${origin}/  (Worker ${a > 0 ? process.argv[a + 1] : 'http://localhost:8787'})`);
} else if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.argv[2]) || 8790;
  const { origin, workerOrigin } = await startServer({ port });
  console.log(`Public copy (GitHub Pages): ${origin}/`);
  console.log(`Worker copy (sign in here): ${workerOrigin}/`);
  console.log(`Sign in as admin: ${workerOrigin}/__test/login?as=${IDS.admin}`);
  console.log(`Sign in as owner: ${workerOrigin}/__test/login?as=${IDS.owner}`);
  console.log(`Sign in as new user: ${workerOrigin}/__test/login?as=${IDS.fresh}`);
}
