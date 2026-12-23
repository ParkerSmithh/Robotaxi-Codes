// Builds the site twice from the same sources:
//
//   --target pages (default) -> dist/         GitHub Pages, the public signed-out copy
//       https://parkersmithh.github.io/RobotaxiCodes/ (base path /RobotaxiCodes).
//       Reads public data from the Worker API cross-origin. The account pages
//       (sign-in, dashboard, post, admin) are only small redirects to the Worker,
//       and every link to them points at the Worker.
//   --target worker          -> dist-worker/  Workers Static Assets for the Worker
//       https://robotaxi-codes.contactjoeclos.workers.dev (base path "/"). The
//       full site, same-origin with the API, so sessions are HttpOnly cookies.
//       Security headers come from _headers.
//
//   site/pages/*.html + site/partials/*  -> *.html
//   public/*                             -> * (JS gets the base path too)
//   Tailwind + site/css/*                -> css/tw.css, css/site.css
//   plus sitemap.xml, robots.txt, site.webmanifest (and .nojekyll or _headers).
//
// Pages read the base path, the API origin and the account origin from
// <meta name="rc-base">, "rc-api" and "rc-account" (empty = this origin).
// Canonical and share URLs always point at the public Pages site.
//
// Options (tests and local previews):  --target pages|worker  --out <dir>
//   --site <url> (public site)  --api <url> (Worker origin)  --no-css
// Page metadata is a leading comment:
//   <!--
//   title: Page title
//   description: Meta description
//   path: /faq            (canonical path, without the base path)
//   nav: faq              (highlighted tab)
//   index: false          (noindex; default true)
//   scripts: directory.js (page scripts after js/site.js)
//   -->
// Every root-relative URL ("/x") in pages and scripts gets the base path
// ("/RobotaxiCodes/x"), so the site works under the GitHub Pages project path.

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, rmSync, cpSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : fallback; };
const config = JSON.parse(readFileSync(join(ROOT, 'site.config.json'), 'utf8'));
const TARGET = arg('target', 'pages');
if (!['pages', 'worker'].includes(TARGET)) throw new Error(`--target must be pages or worker, not ${TARGET}`);
const WORKER = TARGET === 'worker';
const OUT = resolve(ROOT, arg('out', WORKER ? 'dist-worker' : 'dist'));
const SITE = String(arg('site', config.siteUrl)).replace(/\/$/, '');       // public site, for canonical/share URLs
const WORKER_ORIGIN = new URL(String(arg('api', config.apiUrl))).origin;   // the Worker: API, sign-in, account pages
const BASE = WORKER ? '' : new URL(SITE).pathname.replace(/\/$/, '');
const API = WORKER ? '' : WORKER_ORIGIN;           // '' = same origin
const ACCOUNT = WORKER ? '' : WORKER_ORIGIN;       // where account pages live; '' = here
const ACCOUNT_PAGES = ['signin', 'dashboard', 'admin', 'submit'];
const REPO = `https://github.com/${config.repo}`;
const CONTACT = config.contactEmail
  ? `at <a href="mailto:${config.contactEmail}">${config.contactEmail}</a>`
  : `through a <a href="${REPO}/issues/new">GitHub issue on the Robotaxi Codes repository</a> (don't include personal details in a public issue; ask for a private contact instead)`;
const read = p => readFileSync(join(ROOT, p), 'utf8');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// 1. Static files (scripts get the base path below).
rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'css'), { recursive: true });
cpSync(join(ROOT, 'public'), OUT, { recursive: true });
if (!WORKER) writeFileSync(join(OUT, '.nojekyll'), '');

// Links to account pages ("/submit", "/signin?returnTo=…") go to the Worker on
// the Pages build. Other root-relative URLs ("/x") get the base path
// ("/RobotaxiCodes/x"). Applies to href/src/action attributes and srcset
// lists, in pages and in scripts.
const ACCOUNT_LINK = new RegExp(`(\\s(?:href|action)=")\\/(${ACCOUNT_PAGES.join('|')})(?=[?#"])`, 'g');
const withBase = text => text
  .replace(ACCOUNT_LINK, ACCOUNT ? `$1${ACCOUNT}/$2` : '$1/$2')
  .replace(/(\s(?:href|src|action)=")\/(?!\/)/g, `$1${BASE}/`)
  .replace(/srcset="([^"]*)"/g, (m, v) => `srcset="${v.replace(/(^|,\s*)\/(?!\/)/g, `$1${BASE}/`)}"`);
for (const f of readdirSync(join(OUT, 'js'))) writeFileSync(join(OUT, 'js', f), withBase(readFileSync(join(OUT, 'js', f), 'utf8')));

const manifest = JSON.parse(readFileSync(join(ROOT, 'public', 'site.webmanifest'), 'utf8'));
manifest.start_url = `${BASE}/`;
manifest.scope = `${BASE}/`;
manifest.icons = (manifest.icons || []).map(i => ({ ...i, src: i.src.startsWith('/') ? BASE + i.src : i.src }));
writeFileSync(join(OUT, 'site.webmanifest'), JSON.stringify(manifest, null, 2));

// 2. CSS: Tailwind (content: templates and scripts) and the site stylesheet.
if (!process.argv.includes('--no-css')) {
  const cli = join(ROOT, 'node_modules', 'tailwindcss', 'lib', 'cli.js');
  try {
    execFileSync(process.execPath, [cli, '-c', join(ROOT, 'tailwind.config.cjs'), '-i', join(ROOT, 'site', 'tailwind.css'), '-o', join(OUT, 'css', 'tw.css'), '--minify'], { stdio: 'pipe', env: { ...process.env, BROWSERSLIST_IGNORE_OLD_DATA: '1' } });
  } catch (e) { process.stderr.write(String(e.stderr || e.message)); process.exit(1); }
} else writeFileSync(join(OUT, 'css', 'tw.css'), '');
writeFileSync(join(OUT, 'css', 'site.css'), ['base.css', 'referrals.css', 'pages.css'].map(f => read(`site/css/${f}`)).join('\n'));

// Cache-busting: ?v=<content hash> on every local CSS and JS reference.
const version = p => {
  const f = join(OUT, p.replace(/^\//, ''));
  return existsSync(f) ? createHash('sha256').update(readFileSync(f)).digest('hex').slice(0, 10) : '0';
};
const asset = p => `${p}?v=${version(p)}`;

const partials = Object.fromEntries(readdirSync(join(ROOT, 'site', 'partials')).map(f => [f.replace(/\.html$/, ''), read(`site/partials/${f}`)]));

function meta(src) {
  const m = src.match(/^<!--([\s\S]*?)-->\s*/);
  const out = {};
  if (m) for (const line of m[1].split('\n')) { const i = line.indexOf(':'); if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return { meta: out, body: m ? src.slice(m[0].length) : src };
}

const ORG_LD = JSON.stringify({ '@context': 'https://schema.org', '@graph': [
  { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'Robotaxi Codes', url: `${SITE}/`, logo: `${SITE}/images/brand/logo-512.png` },
  { '@type': 'WebSite', '@id': `${SITE}/#site`, name: 'Robotaxi Codes', url: `${SITE}/`, publisher: { '@id': `${SITE}/#org` } }
] });

// No inline scripts anywhere (JSON-LD is data, not script). The only other
// origins are the Worker (API, on the Pages build) and Cloudflare Turnstile.
// GitHub Pages can't send headers, so there the policy is a <meta> tag; the
// Worker build also sends it (plus frame-ancestors) as a header via _headers.
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://*.googleusercontent.com",
  "font-src 'self'",
  `connect-src 'self'${API ? ' ' + API : ''}`,
  'frame-src https://challenges.cloudflare.com',
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'"
].join('; ');

// Every browser tab reads "Robotaxi Codes"; each page's own title is used for link previews (og/twitter).
function head(m) {
  const url = `${SITE}${m.path === '/' ? '/' : m.path}`;
  const index = m.index !== 'false';
  return `<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta name="rc-base" content="${esc(BASE)}">
<meta name="rc-api" content="${esc(API)}">
<meta name="rc-account" content="${esc(ACCOUNT)}">
<title>Robotaxi Codes</title>
<meta name="description" content="${esc(m.description)}">
${index ? `<link rel="canonical" href="${url}">` : '<meta name="robots" content="noindex, nofollow">'}
<meta name="theme-color" content="#08090A">
<meta name="color-scheme" content="dark">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Robotaxi Codes">
<meta property="og:title" content="${esc(m.ogTitle || m.title)}">
<meta property="og:description" content="${esc(m.description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}/images/og-image.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Robotaxi Codes: community Tesla Robotaxi referral links">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(m.ogTitle || m.title)}">
<meta name="twitter:description" content="${esc(m.description)}">
<meta name="twitter:image" content="${SITE}/images/og-image.jpg">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/images/brand/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<link rel="preload" href="/fonts/inter-latin-wght.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset('/css/tw.css')}">
<link rel="stylesheet" href="${asset('/css/site.css')}">
<script type="application/ld+json">${ORG_LD}</script>`;
}

const VARS = { site: SITE, contact: CONTACT, repo: REPO, api: WORKER_ORIGIN };
const pages = readdirSync(join(ROOT, 'site', 'pages')).filter(f => f.endsWith('.html')).sort();
const sitemap = [];

// On the Pages build, an account page is only a pointer to the Worker, which
// keeps the query string (?returnTo=…) through js/account-redirect.js. Old
// links and bookmarks to parkersmithh.github.io/RobotaxiCodes/signin keep working.
function accountStub(name, m) {
  const target = `${ACCOUNT}/${name}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'self'; object-src 'none'">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta name="rc-account-target" content="${esc(target)}">
<meta http-equiv="refresh" content="2; url=${esc(target)}">
<title>Robotaxi Codes</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${asset('/css/tw.css')}">
<link rel="stylesheet" href="${asset('/css/site.css')}">
</head>
<body>
<main id="main" class="ref-page"><div class="ref-wrap" style="padding:96px 20px;text-align:center">
<p class="ref-eyebrow">Robotaxi Codes account</p>
<h1 class="dash-title" style="margin-top:12px">${esc(m.title.replace(/ \|.*$/, ''))}</h1>
<p class="ref-muted">Accounts live on the Robotaxi Codes app. Taking you there now…</p>
<p style="margin-top:20px"><a class="ref-btn ref-btn-gold" href="${esc(target)}">Continue</a></p>
</div></main>
<script src="${asset('/js/account-redirect.js')}" defer></script>
</body>
</html>
`;
}

for (const file of pages) {
  const { meta: m, body } = meta(read(`site/pages/${file}`));
  if (!m.title || !m.description || !m.path) throw new Error(`${file}: title, description and path are required`);
  const name = file.replace(/\.html$/, '');
  if (!WORKER && ACCOUNT_PAGES.includes(name)) { writeFileSync(join(OUT, file), withBase(accountStub(name, m))); continue; }
  const scripts = ['/js/site.js', ...(m.scripts ? m.scripts.split(/\s*,\s*/).map(s => `/js/${s}`) : [])];
  let html = body.replace(/\{\{(\w+)\}\}/g, (all, key) => (VARS[key] !== undefined ? VARS[key] : partials[key] !== undefined ? partials[key] : all));
  if (/\{\{\w+\}\}/.test(html)) throw new Error(`${file}: unknown partial ${html.match(/\{\{\w+\}\}/)[0]}`);
  html = `<!DOCTYPE html>
<html lang="en" data-nav="${esc(m.nav || '')}">
<head>
${head(m)}
</head>
<body class="${esc(m.bodyClass || '')}">
<a href="#main" class="skip-link">Skip to content</a>
${html.trim()}
${scripts.map(s => `<script src="${asset(s)}" defer></script>`).join('\n')}
</body>
</html>
`;
  writeFileSync(join(OUT, file), withBase(html));
  if (m.index !== 'false') sitemap.push(m.path);
}

if (!WORKER) {
  writeFileSync(join(OUT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemap.map(p => `  <url><loc>${SITE}${p === '/' ? '/' : p}</loc></url>`).join('\n')}
</urlset>
`);
  // A project site's robots.txt isn't read by crawlers (only the user site's is),
  // so the private pages also carry noindex. This copy documents the intent.
  writeFileSync(join(OUT, 'robots.txt'), `User-agent: *
Allow: ${BASE}/
Disallow: ${BASE}/dashboard
Disallow: ${BASE}/admin
Disallow: ${BASE}/signin

Sitemap: ${SITE}/sitemap.xml
`);
} else {
  // The Worker copy is for signed-in use; the public, indexed copy is on Pages
  // (every page's canonical URL points there).
  writeFileSync(join(OUT, 'robots.txt'), `User-agent: *
Disallow: /api/
Disallow: /go/
Disallow: /oauth/
Disallow: /dashboard
Disallow: /admin
Disallow: /signin

Sitemap: ${SITE}/sitemap.xml
`);
  // Workers Static Assets headers. Pages are never framed; account pages and
  // HTML are never cached by shared caches.
  writeFileSync(join(OUT, '_headers'), `/*
  Content-Security-Policy: ${CSP}; frame-ancestors 'none'
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Cross-Origin-Opener-Policy: same-origin
/dashboard
  Cache-Control: private, no-store
/admin
  Cache-Control: private, no-store
/signin
  Cache-Control: private, no-store
/submit
  Cache-Control: private, no-store
`);
}
console.log(`Built ${pages.length} pages for ${TARGET} into ${OUT} (public site ${SITE}, Worker ${WORKER_ORIGIN}).`);
