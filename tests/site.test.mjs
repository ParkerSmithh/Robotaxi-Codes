// Static output checks on both builds: run `npm run build` first (npm test does).
//   dist/         GitHub Pages: the public, signed-out copy under /RobotaxiCodes;
//                 account pages are redirects to the Worker.
//   dist-worker/  Workers Static Assets: the full site at the Worker's root,
//                 same-origin with the API, headers from _headers.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeCheck } from './helpers/env.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const t = makeCheck();
const { check } = t;
const config = JSON.parse(readFileSync(join(ROOT, 'site.config.json'), 'utf8'));
const SITE = config.siteUrl.replace(/\/$/, '');
const WORKER = config.apiUrl.replace(/\/$/, '');
const PAGES_BASE = new URL(SITE).pathname.replace(/\/$/, '');   // '/RobotaxiCodes'
const ACCOUNT_PAGES = ['signin.html', 'dashboard.html', 'admin.html', 'submit.html'];
const PRIVATE = ['dashboard.html', 'admin.html', 'signin.html', 'submit.html', '404.html'];
const pages = readdirSync(join(ROOT, 'site', 'pages')).filter(f => f.endsWith('.html'));
const rootLinks = h => [...h.matchAll(/\s(?:href|src|action)="(\/[^"]*)"/g)].map(m => m[1]);

function checkFullPages(label, dir, { base, api, account, pagesList }) {
  const pub = p => join(dir, p);
  const html = Object.fromEntries(pagesList.map(f => [f, readFileSync(pub(f), 'utf8')]));
  const titles = new Set(), descs = new Set();
  for (const [f, h] of Object.entries(html)) {
    const n = `${label} ${f}`;
    const title = (h.match(/<meta property="og:title" content="([^"]*)"/) || [])[1];
    const desc = (h.match(/<meta name="description" content="([^"]*)"/) || [])[1];
    check(`${n}: has a title and description`, !!title && !!desc);
    check(`${n}: tab title is Robotaxi Codes`, h.includes('<title>Robotaxi Codes</title>'));
    check(`${n}: share title is unique`, !titles.has(title)); titles.add(title);
    check(`${n}: description is unique`, !descs.has(desc)); descs.add(desc);
    check(`${n}: one h1`, (h.match(/<h1[\s>]/g) || []).length === 1);
    check(`${n}: lang and viewport`, h.includes('<html lang="en"') && h.includes('name="viewport"'));
    check(`${n}: no unresolved partials`, !/\{\{\w+\}\}/.test(h));
    check(`${n}: no inline scripts or handlers`, !/<script(?![^>]*\bsrc=)(?![^>]*application\/ld\+json)[^>]*>/i.test(h) && !/\son[a-z]+=/i.test(h));
    check(`${n}: skip link and main landmark`, h.includes('href="#main"') && /<main[^>]*id="main"/.test(h));
    check(`${n}: assets are cache-busted`, h.includes(`${base}/css/site.css?v=`) && h.includes(`${base}/js/site.js?v=`));
    if (base) check(`${n}: every root-relative link is under the base path`, rootLinks(h).every(p => p.startsWith(base + '/')), rootLinks(h).filter(p => !p.startsWith(base + '/')));
    check(`${n}: base, API and account meta tags`, h.includes(`<meta name="rc-base" content="${base}">`) && h.includes(`<meta name="rc-api" content="${api}">`) && h.includes(`<meta name="rc-account" content="${account}">`));
    check(`${n}: CSP allows only this site${api ? ', the API' : ''} and Turnstile`, /<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' https:\/\/challenges\.cloudflare\.com;/.test(h) && h.includes(`connect-src 'self'${api ? ' ' + api : ''};`) && !/script-src[^;]*unsafe/.test(h));
    check(`${n}: footer links to Privacy and Terms`, h.includes(`href="${base}/privacy"`) && h.includes(`href="${base}/terms"`));
    check(`${n}: OG and Twitter tags`, h.includes('property="og:image"') && h.includes('name="twitter:card"'));
    if (PRIVATE.includes(f)) check(`${n}: noindex, no canonical`, h.includes('content="noindex') && !h.includes('rel="canonical"'));
    else check(`${n}: canonical points at the public Pages site`, new RegExp(`<link rel="canonical" href="${SITE.replace(/[.]/g, '\\.')}/`).test(h));
    check(`${n}: non-affiliation disclaimer`, /not affiliated with[^<]*Tesla/i.test(h));
    const accountLinks = [...h.matchAll(/\s(?:href|action)="([^"]*\/(?:signin|dashboard|admin|submit)(?:[?#][^"]*)?)"/g)].map(m => m[1]);
    if (account) check(`${n}: links to account pages go to the Worker`, accountLinks.every(l => l.startsWith(account + '/')), accountLinks.filter(l => !l.startsWith(account + '/')));
    else check(`${n}: links to account pages stay on this origin`, accountLinks.every(l => l.startsWith('/') || l.startsWith(WORKER + '/')), accountLinks);
  }
  return html;
}

console.log('\n# GitHub Pages copy (dist/)');
const P = p => join(ROOT, 'dist', p);
const publicPages = pages.filter(f => !ACCOUNT_PAGES.includes(f));
const pagesHtml = checkFullPages('pages', join(ROOT, 'dist'), { base: PAGES_BASE, api: WORKER, account: WORKER, pagesList: publicPages });
for (const f of ACCOUNT_PAGES) {
  const h = readFileSync(P(f), 'utf8');
  const target = `${WORKER}/${f.replace('.html', '')}`;
  check(`pages ${f}: only a redirect to the Worker`, h.includes(`<meta name="rc-account-target" content="${target}">`) && h.includes(`url=${target}`) && h.includes('/js/account-redirect.js?v=') && !h.includes('/js/site.js'));
  check(`pages ${f}: noindex`, h.includes('content="noindex'));
}
const pagesJs = readdirSync(P('js')).map(f => readFileSync(P(`js/${f}`), 'utf8')).join('\n');
check('pages: no session storage in any script (no tokens on the shared github.io origin)', !/localStorage|sessionStorage|Authorization|Bearer/.test(pagesJs));

console.log('\n# Worker copy (dist-worker/)');
const W = p => join(ROOT, 'dist-worker', p);
const workerHtml = checkFullPages('worker', join(ROOT, 'dist-worker'), { base: '', api: '', account: '', pagesList: pages });
const headers = readFileSync(W('_headers'), 'utf8');
check('worker: CSP header with frame-ancestors none', /^\s+Content-Security-Policy: default-src 'self'; script-src 'self' https:\/\/challenges\.cloudflare\.com;.*frame-ancestors 'none'$/m.test(headers));
check('worker: HSTS, nosniff, no framing, referrer policy', ['Strict-Transport-Security: max-age=31536000', 'X-Content-Type-Options: nosniff', 'X-Frame-Options: DENY', 'Referrer-Policy: strict-origin-when-cross-origin'].every(x => headers.includes(x)));
check('worker: account pages are never cached', ['/dashboard', '/admin', '/signin', '/submit'].every(p => new RegExp(`^${p}\\n\\s+Cache-Control: private, no-store`, 'm').test(headers)));
check('worker: sign-in button starts OAuth on this Worker', workerHtml['signin.html'].includes(`href="${WORKER}/oauth/google/start"`));
check('worker: robots keeps private paths out', ['/api/', '/go/', '/oauth/', '/dashboard', '/admin', '/signin'].every(p => readFileSync(W('robots.txt'), 'utf8').includes(`Disallow: ${p}`)));
check('worker: no .nojekyll or sitemap (Pages only)', !existsSync(W('.nojekyll')) && !existsSync(W('sitemap.xml')));
const workerJs = readdirSync(W('js')).map(f => readFileSync(W(`js/${f}`), 'utf8')).join('\n');
check('worker: no session token handling in scripts (HttpOnly cookie)', !/localStorage|sessionStorage|Authorization|Bearer/.test(workerJs));

console.log('\n# Content rules');
const all = Object.values(pagesHtml).join('\n') + Object.values(workerHtml).join('\n');
const css = readFileSync(P('css/site.css'), 'utf8');
check('no Cybercab Hunter references in pages, scripts or styles', !/cybercab\s*hunter|cybercabhunter/i.test(all + pagesJs + css));
check('no launch-pending wording', !/awaiting official launch|coming soon|\bTBD\b/i.test(all + pagesJs));
check('program copy uses the in-app text', all.includes('Take a Ride to Share a Ride') && all.includes('for every friend who takes a ride'));
check('homepage hero description', pagesHtml['index.html'].includes('Find Tesla Robotaxi referral links shared by riders, or share your own. No account needed to browse.'));
check('homepage defaults to closed community submissions until API confirms otherwise', pagesHtml['index.html'].includes('data-status="closed"') && pagesHtml['index.html'].includes('SUBMISSIONS NOT OPEN YET'));
check('both directory pages expose a reset label and random action within the directory', ['index.html','referrals.html'].every(f => {
  const html = pagesHtml[f]; return html.includes('id="refCycle"') && html.indexOf('id="refRandom"') < html.indexOf('id="refMine"');
}));
check('homepage headline', /ROBOTAXI[\s\S]{0,80}REFERRALS/.test(pagesHtml['index.html']));
check('homepage has Browse, Post and How It Works actions', [`href="${PAGES_BASE}/referrals"`, `href="${WORKER}/submit"`, `href="${PAGES_BASE}/how-it-works"`].every(s => pagesHtml['index.html'].includes(s)));
check('no fake verification badges', !/tesla[- ]verified|verified badge|is-verified|>\s*verified\s*</i.test(all + pagesJs));
check('FAQ has FAQPage JSON-LD', pagesHtml['faq.html'].includes('"FAQPage"'));
const privacy = pagesHtml['privacy.html'];
check('privacy policy covers the required topics', ['Google Sign-In', 'Cloudflare Workers', 'D1', 'KV', 'Turnstile', '__Host-rc_session', '__Host-rc_oauth', 'HttpOnly', 'Monthly listing deletion', 'Delete account', 'Sign out everywhere', 'Moderation', 'GitHub Pages', 'not affiliated with', 'Contact'].every(k => privacy.includes(k)), ['Google Sign-In', 'Cloudflare Workers', 'D1', 'KV', 'Turnstile', '__Host-rc_session', '__Host-rc_oauth', 'HttpOnly', 'Monthly listing deletion', 'Delete account', 'Sign out everywhere', 'Moderation', 'GitHub Pages', 'not affiliated with', 'Contact'].filter(k => !privacy.includes(k)));
check('privacy policy no longer describes browser-storage tokens', !/local storage|session storage/i.test(privacy));
check('privacy policy makes no claims the code does not support', !/30 days|never stored|GDPR|CCPA|certif/i.test(privacy));
check('terms cover auto-publishing, monthly reset and Tesla independence', ['published automatically', 'America/Chicago', 'not affiliated with'].every(k => pagesHtml['terms.html'].includes(k)));
check('no unexpanded legacy links to the old repo name', !/Robotaxi-Codes\//.test(all));
// Contact: the configured email (or the GitHub-issue fallback) on both copies.
for (const [label, dir] of [['pages', P], ['worker', W]]) for (const f of ['privacy.html', 'terms.html']) {
  const h = readFileSync(dir(f), 'utf8');
  const want = config.contactEmail ? `contact us at <a href="mailto:${config.contactEmail}">${config.contactEmail}</a>` : `contact us through a <a href="https://github.com/${config.repo}/issues/new">`;
  check(`${label} ${f}: contact line`, h.includes(want) && !h.includes('{{contact}}'));
}

console.log('\n# Sitemap, robots and manifest (Pages)');
const sitemap = readFileSync(P('sitemap.xml'), 'utf8');
const robots = readFileSync(P('robots.txt'), 'utf8');
for (const p of ['/', '/referrals', '/how-it-works', '/faq', '/privacy', '/terms']) check(`sitemap has ${p}`, sitemap.includes(`<loc>${SITE}${p}</loc>`));
for (const p of ['/dashboard', '/admin', '/signin', '/submit']) check(`sitemap omits ${p}`, !sitemap.includes(`${SITE}${p}<`));
check('robots blocks private paths and lists the sitemap', ['/dashboard', '/admin', '/signin'].every(p => robots.includes(`Disallow: ${PAGES_BASE}${p}`)) && robots.includes(`Sitemap: ${SITE}/sitemap.xml`));
const manifest = JSON.parse(readFileSync(P('site.webmanifest'), 'utf8'));
check('web manifest is scoped to the base path', manifest.start_url === PAGES_BASE + '/' && manifest.icons.every(i => i.src.startsWith(PAGES_BASE + '/')));
check('.nojekyll is present', existsSync(P('.nojekyll')));

console.log('\n# Assets and config');
for (const [label, base, F] of [['pages', PAGES_BASE, P], ['worker', '', W]]) {
  for (const f of ['favicon.ico', 'favicon.svg', 'site.webmanifest', 'images/og-image.jpg', 'images/brand/logo.svg', 'images/brand/logo-512.png', 'images/brand/apple-touch-icon.png', 'fonts/inter-latin-wght.woff2', 'css/tw.css', 'css/site.css']) check(`${label}: ${f} exists`, existsSync(F(f)));
  const html = label === 'pages' ? Object.values(pagesHtml).join('\n') : Object.values(workerHtml).join('\n');
  const referenced = [...html.matchAll(/(?:src|href)="(\/[^"?#]*\.(?:webp|png|jpg|svg|ico|woff2|webmanifest|css|js))/g)].map(m => m[1].slice(base.length + 1));
  check(`${label}: every local asset referenced by the pages exists`, referenced.every(p => existsSync(F(p))), referenced.filter(p => !existsSync(F(p))));
}
check('CSS has no root-relative url() (would skip the base path)', !/url\(\s*['"]?\/(?!\/)/.test(css));
check('pages: no _headers file (GitHub Pages ignores it)', !existsSync(P('_headers')));
const wrangler = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8');
check('wrangler: Robotaxi Codes names only', wrangler.includes('"name": "robotaxi-codes"') && wrangler.includes('robotaxi-codes-db') && !/cybercab/i.test(wrangler.replace(/^\s*\/\/.*$/gm, '')));
check('wrangler: no Cybercab Hunter resource ids', !/bb0b0085795043b09645a4a61931c375|e8575cff-6962-4c1a-ad49-2ba04d357aa7/.test(wrangler));
check('wrangler: no active routes or custom domain', !/^\s*"routes"/m.test(wrangler));
check('wrangler: static assets from dist-worker, Worker first only for API/OAuth/go', wrangler.includes('"directory": "./dist-worker"') && wrangler.includes('"run_worker_first": ["/api/*", "/oauth/*", "/go/*"]'));
check('wrangler: CORS allowlist has no wildcard', /"ALLOWED_ORIGINS": "https:\/\/parkersmithh\.github\.io"/.test(wrangler) && !/"ALLOWED_ORIGINS": "[^"]*\*/.test(wrangler));
check('Pages workflow deploys dist', /path: \.?\/?dist\s*$/m.test(readFileSync(join(ROOT, '.github', 'workflows', 'pages.yml'), 'utf8')));
const entry = readFileSync(join(ROOT, 'worker', 'index.js'), 'utf8');
check('worker entry has only a default export (workerd rejects other exports)', (entry.match(/^export /gm) || []).length === 1 && /^export default {/m.test(entry));
const ignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
check('.dev.vars and build output are ignored by git', ['.dev.vars', 'dist/', 'dist-worker/'].every(x => ignore.includes(x)));

t.finish();
