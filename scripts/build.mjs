// Builds the static site: site/pages/*.html + site/partials/* -> public/*.html,
// plus public/sitemap.xml and the compiled Tailwind CSS (public/css/tw.css).
//
// Each page starts with a metadata comment:
//   <!--
//   title: Page title
//   description: Meta description
//   path: /faq            (canonical path)
//   nav: faq              (highlighted tab)
//   index: false          (noindex; default true)
//   scripts: directory.js (page scripts after js/site.js)
//   -->
// The canonical origin comes from site.config.json (siteUrl).

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'site.config.json'), 'utf8'));
const SITE = config.siteUrl.replace(/\/$/, '');
const CONTACT = config.contactEmail ? `<a href="mailto:${config.contactEmail}">${config.contactEmail}</a>` : '[contact email not set: site.config.json contactEmail]';
if (!config.contactEmail) console.warn('WARNING: site.config.json contactEmail is empty; set it before deploying.');
const read = p => readFileSync(join(ROOT, p), 'utf8');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// 1. Tailwind (content: the templates and the scripts).
if (!process.argv.includes('--no-css')) {
  const cli = join(ROOT, 'node_modules', 'tailwindcss', 'lib', 'cli.js');
  execFileSync(process.execPath, [cli, '-c', join(ROOT, 'tailwind.config.cjs'), '-i', join(ROOT, 'site', 'tailwind.css'), '-o', join(ROOT, 'public', 'css', 'tw.css'), '--minify'], { stdio: 'inherit' });
}

// 2. The site stylesheet: tokens/shell + carried-over referral styles + additions.
writeFileSync(join(ROOT, 'public', 'css', 'site.css'), ['base.css', 'referrals.css', 'pages.css'].map(f => read(`site/css/${f}`)).join('\n'));

// Cache-busting: ?v=<content hash> on every local CSS and JS reference.
const version = p => {
  const f = join(ROOT, 'public', p.replace(/^\//, ''));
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

function head(m) {
  const url = `${SITE}${m.path === '/' ? '/' : m.path}`;
  const title = m.title;
  const index = m.index !== 'false';
  return `<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(m.description)}">
${index ? `<link rel="canonical" href="${url}">` : '<meta name="robots" content="noindex, nofollow">'}
<meta name="theme-color" content="#08090A">
<meta name="color-scheme" content="dark">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Robotaxi Codes">
<meta property="og:title" content="${esc(m.ogTitle || title)}">
<meta property="og:description" content="${esc(m.description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}/images/og-image.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Robotaxi Codes: community Tesla Robotaxi referral links">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(m.ogTitle || title)}">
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

const pages = readdirSync(join(ROOT, 'site', 'pages')).filter(f => f.endsWith('.html')).sort();
const sitemap = [];
for (const file of pages) {
  const { meta: m, body } = meta(read(`site/pages/${file}`));
  if (!m.title || !m.description || !m.path) throw new Error(`${file}: title, description and path are required`);
  const scripts = ['/js/site.js', ...(m.scripts ? m.scripts.split(/\s*,\s*/).map(s => `/js/${s}`) : [])];
  let html = body.replace(/\{\{(\w+)\}\}/g, (all, name) => (name === 'site' ? SITE : name === 'contact' ? CONTACT : partials[name] !== undefined ? partials[name] : all));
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
  writeFileSync(join(ROOT, 'public', file), html);
  if (m.index !== 'false') sitemap.push(m.path);
}

writeFileSync(join(ROOT, 'public', 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemap.map(p => `  <url><loc>${SITE}${p === '/' ? '/' : p}</loc></url>`).join('\n')}
</urlset>
`);
writeFileSync(join(ROOT, 'public', 'robots.txt'), `User-agent: *
Allow: /
Disallow: /api/
Disallow: /go/
Disallow: /dashboard
Disallow: /admin
Disallow: /signin

Sitemap: ${SITE}/sitemap.xml
`);
console.log(`Built ${pages.length} pages, sitemap with ${sitemap.length} URLs (${SITE}).`);
