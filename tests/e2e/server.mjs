// Local, isolated split-hosting setup for browser tests and previews, shaped
// like production:
//   * a static server playing GitHub Pages, serving a fresh build of the site
//     under /RobotaxiCodes/ (extensionless pages, 404.html), on port N; and
//   * the real Worker (worker/index.js) as the API on port N+1, over
//     node:sqlite D1 (the real migrations) and an in-memory KV.
// The two are different origins, so CORS and bearer-token sign-in are exercised
// for real. Nothing touches any Cloudflare resource.
//
//   node tests/e2e/server.mjs [port]      (default 8790; prints seeded accounts)
//
// Test-only route (the static server, never the Worker):
//   GET /RobotaxiCodes/__test/login?as=<user id>&to=<path>
// stores a session token for that account in the page's localStorage, as the
// real sign-in handoff does, then goes to <path>.

import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdtempSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createTestD1, fakeKV } from '../helpers/d1-sqlite.mjs';
import { createSession, rankFor } from '../../worker/auth.js';
import worker from '../../worker/index.js';
import { monthOf } from '../../worker/http.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASE = '/RobotaxiCodes';
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };

// Build the site for this pair of local origins (reusing dist/'s compiled CSS).
function buildSite(site, api) {
  const out = mkdtempSync(join(tmpdir(), 'rc-site-'));
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs'), '--out', out, '--site', site, '--api', api, '--no-css'], { cwd: ROOT, stdio: 'ignore' });
  const css = join(ROOT, 'dist', 'css');
  const files = ['site.css', 'tw.css'];
  if (!files.every(n => existsSync(join(css, n)))) throw new Error('Run npm run build first: the browser tests reuse the compiled CSS in dist/css/.');
  mkdirSync(join(out, 'css'), { recursive: true });
  for (const n of files) copyFileSync(join(css, n), join(out, 'css', n));
  return out;
}

// GitHub Pages behaviour: /x serves x.html, /dir/ serves dir/index.html,
// anything else gets 404.html with status 404.
function staticHandler(dir) {
  const file = p => { const f = join(dir, p); return existsSync(f) && statSync(f).isFile() ? f : null; };
  return p => {
    if (p.includes('..')) return { status: 400, body: 'Bad path', type: 'text/plain' };
    if (p === BASE) return { status: 301, location: BASE + '/' };
    if (!p.startsWith(BASE + '/')) return { status: 404, body: readFileSync(join(dir, '404.html')), type: TYPES['.html'] };
    const rel = p.slice(BASE.length + 1);
    const f = rel === '' ? file('index.html') : (file(rel) || (!extname(rel) && file(rel.replace(/\/$/, '') + '.html')) || (rel.endsWith('/') && file(rel + 'index.html')));
    if (!f) return { status: 404, body: readFileSync(join(dir, '404.html')), type: TYPES['.html'] };
    return { status: 200, body: readFileSync(f), type: TYPES[extname(f)] || 'application/octet-stream' };
  };
}

export const TEST_RULE = 'ride.example-robotaxi.test/r';
export const IDS = {
  admin: '00000000-0000-4000-8000-000000000001',
  owner: '00000000-0000-4000-8000-000000000002',
  fresh: '00000000-0000-4000-8000-000000000003'
};
const NAMES = ['Maya R.', 'Devon K.', 'Priya S.', 'Luis M.', 'Ava T.', 'Noah B.', 'Grace L.', 'Omar H.', 'Ivy C.', 'Ethan P.', 'Zoe W.', 'Sam D.', 'Ruth A.', 'Kai N.'];

export async function startServer({ port = 8790, listings = 14, open = true } = {}) {
  const siteOrigin = `http://localhost:${port}`;
  const apiOrigin = `http://localhost:${port + 1}`;
  const origin = siteOrigin + BASE;            // the site's base URL, like https://parkersmithh.github.io/RobotaxiCodes
  const dir = buildSite(origin, apiOrigin);
  const serveStatic = staticHandler(dir);
  const DB = createTestD1();
  const env = { robotaxi_codes_db: DB, robotaxi_codes_sessions: fakeKV(), ENVIRONMENT: 'development', FRONTEND_URL: origin + '/', API_URL: apiOrigin, ALLOWED_ORIGINS: siteOrigin, GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret' };
  const run = (sql, ...a) => DB.prepare(sql).bind(...a)._exec();
  const addUser = async (id, name, role = 'user', email = `${id.slice(-4)}@example.com`) =>
    run(`INSERT INTO users (id, google_sub, email, google_name, display_name, role, rank_key) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, 'sub-' + id, email, name, name, role, await rankFor(id));
  await addUser(IDS.admin, 'Admin A.', 'admin', 'admin@example.com');
  await addUser(IDS.owner, 'Jordan P.', 'user', 'owner@example.com');
  await addUser(IDS.fresh, 'New R.', 'user', 'fresh@example.com');
  {
    const s = JSON.parse((await DB.prepare(`SELECT value FROM settings WHERE key = 'program'`).first()).value);
    Object.assign(s, open ? { submissions_enabled: true, terms_verified: true, referral_url_template: '', allowed_link_rules: [TEST_RULE] } : { submissions_enabled: false, terms_verified: false, referral_url_template: '', allowed_link_rules: [] });
    run(`UPDATE settings SET value = ? WHERE key = 'program'`, JSON.stringify(s));
  }
  const listing = (id, userId, code, daysAgo, anon = 0) => {
    const link = `https://${TEST_RULE}/${code}`;
    run(`INSERT INTO referral_listings (id, user_id, link, link_norm, cycle_month, status, rank_key, since_at, confirmed_at, created_at, updated_at)
         SELECT ?, id, ?, ?, ?, 'active', rank_key, datetime('now', ?), datetime('now', ?), datetime('now', ?), datetime('now', ?) FROM users WHERE id = ?`,
      id, link, link.toLowerCase(), monthOf(), `-${daysAgo} days`, `-${Math.min(daysAgo, 3)} days`, `-${daysAgo} days`, `-${daysAgo} days`, userId);
    run(`UPDATE users SET first_listed_at = COALESCE(first_listed_at, datetime('now', ?)), anonymous = ? WHERE id = ?`, `-${daysAgo} days`, anon, userId);
  };
  listing('10000000-0000-4000-8000-000000000002', IDS.owner, 'JORDAN42', 9);
  for (let i = 0; i < listings; i++) {
    const id = `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
    await addUser(id, NAMES[i % NAMES.length]);
    listing(`10000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, id, `RIDER${100 + i}`, i * 2 + 1, i % 5 === 3 ? 1 : 0);
  }

  const site = http.createServer(async (req, res) => {
    const url = new URL(req.url, siteOrigin);
    if (url.pathname === BASE + '/__test/login') {
      const token = await createSession(env, url.searchParams.get('as'));
      const to = BASE + (url.searchParams.get('to') || '/dashboard');
      res.writeHead(200, { 'Content-Type': TYPES['.html'] });
      return res.end(`<!DOCTYPE html><script>localStorage.setItem('rc_session', ${JSON.stringify(token)}); location.replace(${JSON.stringify(to)});</script>`);
    }
    const r = serveStatic(decodeURIComponent(url.pathname));
    res.writeHead(r.status, r.location ? { Location: r.location } : { 'Content-Type': r.type });
    res.end(r.body);
  });
  const api = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, apiOrigin);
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
  await new Promise(r => site.listen(port, '127.0.0.1', r));
  await new Promise(r => api.listen(port + 1, '127.0.0.1', r));
  const close = async () => {
    await Promise.all([new Promise(r => site.close(r)), new Promise(r => api.close(r))]);
    rmSync(dir, { recursive: true, force: true });
  };
  return { origin, siteOrigin, apiOrigin, env, DB, close };
}

// Site only, for `npm run dev`: serve a build of the site that talks to an
// API elsewhere (the wrangler dev Worker), with no fake data and no test routes.
export async function startSiteOnly({ port = 8790, api = 'http://localhost:8787' } = {}) {
  const siteOrigin = `http://localhost:${port}`;
  const dir = buildSite(siteOrigin + BASE, api);
  const serveStatic = staticHandler(dir);
  const site = http.createServer((req, res) => {
    const r = serveStatic(decodeURIComponent(new URL(req.url, siteOrigin).pathname));
    res.writeHead(r.status, r.location ? { Location: r.location } : { 'Content-Type': r.type });
    res.end(r.body);
  });
  await new Promise(r => site.listen(port, '127.0.0.1', r));
  return { origin: siteOrigin + BASE, close: () => new Promise(r => site.close(() => { rmSync(dir, { recursive: true, force: true }); r(); })) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes('--site-only')) {
  const a = process.argv.indexOf('--api');
  const { origin } = await startSiteOnly({ api: a > 0 ? process.argv[a + 1] : undefined });
  console.log(`Robotaxi Codes site: ${origin}/  (API ${a > 0 ? process.argv[a + 1] : 'http://localhost:8787'})`);
} else if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.argv[2]) || 8790;
  const { origin, apiOrigin } = await startServer({ port });
  console.log(`Robotaxi Codes test site: ${origin}/  (API ${apiOrigin})`);
  console.log(`Sign in as admin: ${origin}/__test/login?as=${IDS.admin}`);
  console.log(`Sign in as owner: ${origin}/__test/login?as=${IDS.owner}`);
  console.log(`Sign in as new user: ${origin}/__test/login?as=${IDS.fresh}`);
}
