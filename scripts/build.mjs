// Builds the static site for GitHub Pages into dist/:
//   site/pages/*.html + site/partials/*  -> dist/*.html
//   public/*                             -> dist/* (copied as is)
//   data/program.json + referrals.json   -> dist/data/directory.json (validated)
//   Tailwind + site/css/*                -> dist/css/tw.css, dist/css/site.css
//   plus sitemap.xml, robots.txt and .nojekyll.
//
// Options: --out <dir>  --data <dir>  --site <url>  --no-css
// Page metadata is a leading comment:
//   <!--
//   title: Page title
//   description: Meta description
//   path: /faq            (canonical path, without the base path)
//   nav: faq              (highlighted tab)
//   index: false          (noindex; default true)
//   faq: true             (emit FAQPage JSON-LD from the page's <details>)
//   scripts: directory.js (page scripts after js/site.js)
//   -->
// The site origin + base path come from site.config.json (siteUrl), e.g.
// https://parkersmithh.github.io/Robotaxi-Codes; every root-relative URL in the
// pages is prefixed with its path (/Robotaxi-Codes).

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, rmSync, cpSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readProgram, publicProgram, buildDirectory } from './lib/program.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : fallback; };
const OUT = resolve(ROOT, arg('out', 'dist'));
const DATA = resolve(ROOT, arg('data', 'data'));
const config = JSON.parse(readFileSync(join(ROOT, 'site.config.json'), 'utf8'));
const SITE = String(arg('site', config.siteUrl)).replace(/\/$/, '');
const BASE = new URL(SITE).pathname.replace(/\/$/, '');
const REPO = `https://github.com/${config.repo}`;
const GH = {
  gh_repo: REPO,
  gh_referral: `${REPO}/issues/new?template=referral.yml`,
  gh_change: `${REPO}/issues/new?template=change.yml`,
  gh_report: `${REPO}/issues/new?template=report.yml`,
  gh_data: `${REPO}/blob/HEAD/data/referrals.json`
};
const CONTACT = config.contactEmail ? `<a href="mailto:${config.contactEmail}">${config.contactEmail}</a>` : `a <a href="${GH.gh_change}">GitHub issue</a>`;
const read = p => readFileSync(join(ROOT, p), 'utf8');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// 1. Data: validate first, so a bad entry stops the build before anything is written.
const program = readProgram(JSON.parse(readFileSync(join(DATA, 'program.json'), 'utf8')));
const directory = buildDirectory(program.settings, JSON.parse(readFileSync(join(DATA, 'referrals.json'), 'utf8')));
const problems = [...program.errors, ...directory.errors];
if (problems.length) {
  console.error(`\nThe site data has ${problems.length} problem${problems.length > 1 ? 's' : ''}:\n${problems.map(p => `  - ${p}`).join('\n')}\n`);
  process.exit(1);
}

// 2. Static files.
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync(join(ROOT, 'public'), OUT, { recursive: true });
mkdirSync(join(OUT, 'css'), { recursive: true });
mkdirSync(join(OUT, 'data'), { recursive: true });
writeFileSync(join(OUT, '.nojekyll'), '');

writeFileSync(join(OUT, 'data', 'directory.json'), JSON.stringify({
  program: publicProgram(program.settings),
  stats: { listed: directory.listings.length, contributors: directory.contributors },
  forms: { referral: GH.gh_referral, change: GH.gh_change, report: GH.gh_report },
  referrals: directory.listings
}));

// 3. CSS: Tailwind (content: templates and scripts) and the site stylesheet.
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
const text = html => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").trim();
const faqLd = html => JSON.stringify({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [...html.matchAll(/<details><summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g)].map(m => ({ '@type': 'Question', name: text(m[1]), acceptedAnswer: { '@type': 'Answer', text: text(m[2]) } })) }).replace(/</g, '\\u003c');

// Every browser tab reads "Robotaxi Codes"; each page's own title is used for link previews (og/twitter).
// No inline scripts anywhere; JSON-LD is data, not script.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'none'; object-src 'none'";

function head(m) {
  const url = `${SITE}${m.path === '/' ? '/' : m.path}`;
  const index = m.index !== 'false';
  return `<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>Robotaxi Codes</title>
<meta name="description" content="${esc(m.description)}">
${index ? `<link rel="canonical" href="${url}">` : '<meta name="robots" content="noindex">'}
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

// Root-relative URLs ("/x") get the base path ("/Robotaxi-Codes/x").
const withBase = html => html
  .replace(/(\s(?:href|src|action)=")\/(?!\/)/g, `$1${BASE}/`)
  .replace(/srcset="([^"]*)"/g, (m, v) => `srcset="${v.replace(/(^|,\s*)\/(?!\/)/g, `$1${BASE}/`)}"`);

const pages = readdirSync(join(ROOT, 'site', 'pages')).filter(f => f.endsWith('.html')).sort();
const sitemap = [];
for (const file of pages) {
  const { meta: m, body } = meta(read(`site/pages/${file}`));
  if (!m.title || !m.description || !m.path) throw new Error(`${file}: title, description and path are required`);
  const scripts = ['/js/site.js', ...(m.scripts ? m.scripts.split(/\s*,\s*/).map(s => `/js/${s}`) : [])];
  const vars = { ...GH, site: SITE, contact: CONTACT };
  let html = body.replace(/\{\{(\w+)\}\}/g, (all, name) => (partials[name] !== undefined ? partials[name] : all));
  html = html.replace(/\{\{(\w+)\}\}/g, (all, name) => (vars[name] !== undefined ? vars[name] : all));
  if (/\{\{\w+\}\}/.test(html)) throw new Error(`${file}: unknown placeholder ${html.match(/\{\{\w+\}\}/)[0]}`);
  html = `<!DOCTYPE html>
<html lang="en" data-nav="${esc(m.nav || '')}" data-base="${esc(BASE)}">
<head>
${head(m)}${m.faq === 'true' ? `\n<script type="application/ld+json">${faqLd(html)}</script>` : ''}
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

writeFileSync(join(OUT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemap.map(p => `  <url><loc>${SITE}${p === '/' ? '/' : p}</loc></url>`).join('\n')}
</urlset>
`);
// Only effective at a domain's root (custom domain); harmless under a project path.
writeFileSync(join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
writeFileSync(join(OUT, 'site.webmanifest'), readFileSync(join(ROOT, 'public', 'site.webmanifest'), 'utf8').replace(/"(\/[^"]*)"/g, (m, p) => `"${BASE}${p}"`));

const p = publicProgram(program.settings);
console.log(`Built ${pages.length} pages into ${OUT} for ${SITE}`);
console.log(`Directory: ${directory.listings.length} active listings from ${directory.contributors} contributors; posting ${p.submissions_open ? 'OPEN' : `closed (${p.closed_because.join(', ')})`}.`);
