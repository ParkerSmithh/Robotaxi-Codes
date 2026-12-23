// Serves a built site the way GitHub Pages does: under the base path from
// site.config.json (/Robotaxi-Codes), "/x" -> x.html, "/" -> index.html, and
// the custom 404.html for anything missing.
//
//   node tests/e2e/serve.mjs [port] [dir]     (default 8790, dist)
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, dirname, resolve, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };

export function basePath() {
  const config = JSON.parse(readFileSync(join(ROOT, 'site.config.json'), 'utf8'));
  return new URL(config.siteUrl).pathname.replace(/\/$/, '');
}

export function serve({ port = 8790, dir = join(ROOT, 'dist'), base = basePath() } = {}) {
  const DIR = resolve(dir);
  const file = p => { const f = normalize(join(DIR, p)); return f.startsWith(DIR) && existsSync(f) && statSync(f).isFile() ? f : null; };
  const server = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const send = (status, f) => { res.writeHead(status, { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); res.end(readFileSync(f)); };
    if (path === base) { res.writeHead(301, { Location: base + '/' }); return res.end(); }
    if (!path.startsWith(base + '/')) return send(404, join(DIR, '404.html'));
    const p = path.slice(base.length + 1);
    const f = p === '' ? file('index.html') : file(p) || (!extname(p) && (file(p + '.html') || file(join(p, 'index.html'))));
    return f ? send(200, f) : send(404, join(DIR, '404.html'));
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r({ origin: `http://localhost:${port}`, url: `http://localhost:${port}${base}/`, close: () => new Promise(c => server.close(c)) })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const s = await serve({ port: Number(process.argv[2]) || 8790, dir: process.argv[3] ? resolve(process.argv[3]) : undefined });
  console.log(`Robotaxi Codes preview: ${s.url}`);
}
