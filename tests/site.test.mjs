// Static output checks on the GitHub Pages build in dist/: run `npm run build` first (npm test does).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeCheck } from './helpers/env.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = p => join(ROOT, 'dist', p);
const t = makeCheck();
const { check } = t;
const config = JSON.parse(readFileSync(join(ROOT, 'site.config.json'), 'utf8'));
const SITE = config.siteUrl.replace(/\/$/, '');
const API = config.apiUrl.replace(/\/$/, '');
const BASE = new URL(SITE).pathname.replace(/\/$/, '');   // '/RobotaxiCodes'

const pages = readdirSync(join(ROOT, 'site', 'pages')).filter(f => f.endsWith('.html'));
const html = Object.fromEntries(pages.map(f => [f, readFileSync(pub(f), 'utf8')]));
const PRIVATE = ['dashboard.html', 'admin.html', 'signin.html', '404.html'];

console.log('\n# Pages');
const titles = new Set(), descs = new Set();
for (const [f, h] of Object.entries(html)) {
  const title = (h.match(/<meta property="og:title" content="([^"]*)"/) || [])[1];
  const desc = (h.match(/<meta name="description" content="([^"]*)"/) || [])[1];
  check(`${f}: has a title and description`, !!title && !!desc);
  check(`${f}: tab title is Robotaxi Codes`, h.includes('<title>Robotaxi Codes</title>'));
  check(`${f}: share title is unique`, !titles.has(title)); titles.add(title);
  check(`${f}: description is unique`, !descs.has(desc)); descs.add(desc);
  check(`${f}: one h1`, (h.match(/<h1[\s>]/g) || []).length === 1);
  check(`${f}: lang and viewport`, h.includes('<html lang="en"') && h.includes('name="viewport"'));
  check(`${f}: no unresolved partials`, !/\{\{\w+\}\}/.test(h));
  check(`${f}: no inline scripts or handlers`, !/<script(?![^>]*\bsrc=)(?![^>]*application\/ld\+json)[^>]*>/i.test(h) && !/\son[a-z]+=/i.test(h));
  check(`${f}: skip link and main landmark`, h.includes('href="#main"') && /<main[^>]*id="main"/.test(h));
  check(`${f}: assets are cache-busted under the base path`, h.includes(`${BASE}/css/site.css?v=`) && h.includes(`${BASE}/js/site.js?v=`));
  check(`${f}: every root-relative link is under the base path`, [...h.matchAll(/\s(?:href|src|action)="(\/[^"]*)"/g)].every(m => m[1].startsWith(BASE + '/') || m[1] === BASE), [...h.matchAll(/\s(?:href|src|action)="(\/[^"]*)"/g)].map(m => m[1]).filter(p => !p.startsWith(BASE + '/') && p !== BASE));
  check(`${f}: base and API meta tags`, h.includes(`<meta name="rc-base" content="${BASE}">`) && h.includes(`<meta name="rc-api" content="${API}">`));
  check(`${f}: CSP meta allows only the API and Turnstile`, /<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' https:\/\/challenges\.cloudflare\.com;/.test(h) && h.includes(`connect-src 'self' ${API};`) && !/script-src[^;]*unsafe/.test(h));
  check(`${f}: footer links to Privacy and Terms`, h.includes(`href="${BASE}/privacy"`) && h.includes(`href="${BASE}/terms"`));
  check(`${f}: OG and Twitter tags`, h.includes('property="og:image"') && h.includes('name="twitter:card"'));
  if (PRIVATE.includes(f)) check(`${f}: noindex, no canonical`, h.includes('content="noindex') && !h.includes('rel="canonical"'));
  else check(`${f}: canonical on the site origin`, new RegExp(`<link rel="canonical" href="${SITE.replace(/[.]/g, '\\.')}/`).test(h));
  check(`${f}: non-affiliation disclaimer in the footer`, /not affiliated with[^<]*Tesla/i.test(h));
}

console.log('\n# Content rules');
const all = Object.values(html).join('\n');
const js = readdirSync(pub('js')).map(f => readFileSync(pub(`js/${f}`), 'utf8')).join('\n');
const css = readFileSync(pub('css/site.css'), 'utf8');
check('no Cybercab Hunter references in pages, scripts or styles', !/cybercab\s*hunter|cybercabhunter/i.test(all + js + css));
check('no launch-pending wording', !/awaiting official launch|coming soon|\bTBD\b/i.test(all + js));
check('program copy uses the in-app text', all.includes('Take a Ride to Share a Ride') && all.includes("for every friend who takes a ride"));
check('homepage hero description', html['index.html'].includes('Find Tesla Robotaxi referral links shared by riders, share your own referral, and earn ride credits through the community.'));
check('homepage headline', /ROBOTAXI[\s\S]{0,80}REFERRALS/.test(html['index.html']));
check('homepage has Browse, Post and How It Works actions', [`href="${BASE}/referrals"`, `href="${BASE}/submit"`, `href="${BASE}/how-it-works"`].every(s => html['index.html'].includes(s)));
check('no fake verification badges', !/tesla[- ]verified|verified badge|is-verified|>\s*verified\s*</i.test(all + js));
check('FAQ has FAQPage JSON-LD', html['faq.html'].includes('"FAQPage"'));
check('sign-in button starts OAuth on the Worker', html['signin.html'].includes(`href="${API}/oauth/google/start"`));
check('privacy policy covers the required topics', ['Google Sign-In', 'Cloudflare Workers', 'D1', 'KV', 'Turnstile', 'local storage', '__Host-rc_oauth', 'Monthly listing deletion', 'Delete account', 'Moderation', 'GitHub Pages', 'not affiliated with', 'Contact'].every(k => html['privacy.html'].includes(k)));
check('privacy policy makes no claims the code does not support', !/30 days|never stored|GDPR|CCPA|certif/i.test(html['privacy.html']));
check('terms cover auto-publishing, monthly reset and Tesla independence', ['published automatically', 'America/Chicago', 'not affiliated with'].every(k => html['terms.html'].includes(k)));
check('no unexpanded legacy links to the old repo name', !/Robotaxi-Codes\//.test(all));
check('every page loads the shared header', Object.values(html).every(h => h.includes('class="ref-brand') || h.includes('rc-brand') || h.includes('/images/brand/logo.svg') || h.includes('/favicon.svg')));

console.log('\n# Sitemap and robots');
const sitemap = readFileSync(pub('sitemap.xml'), 'utf8');
const robots = readFileSync(pub('robots.txt'), 'utf8');
for (const p of ['/', '/referrals', '/submit', '/how-it-works', '/faq', '/privacy', '/terms']) check(`sitemap has ${p}`, sitemap.includes(`<loc>${SITE}${p}</loc>`));
for (const p of ['/dashboard', '/admin', '/signin']) check(`sitemap omits ${p}`, !sitemap.includes(`${SITE}${p}<`));
check('robots blocks private paths and lists the sitemap', ['/dashboard', '/admin', '/signin'].every(p => robots.includes(`Disallow: ${BASE}${p}`)) && robots.includes(`Sitemap: ${SITE}/sitemap.xml`));
const manifest = JSON.parse(readFileSync(pub('site.webmanifest'), 'utf8'));
check('web manifest is scoped to the base path', manifest.start_url === BASE + '/' && manifest.icons.every(i => i.src.startsWith(BASE + '/')));
check('.nojekyll is present', existsSync(pub('.nojekyll')));

console.log('\n# Assets and config');
for (const f of ['favicon.ico', 'favicon.svg', 'site.webmanifest', 'images/og-image.jpg', 'images/brand/logo.svg', 'images/brand/logo-512.png', 'images/brand/logo-192.png', 'images/brand/apple-touch-icon.png', 'fonts/inter-latin-wght.woff2']) check(`dist/${f} exists`, existsSync(pub(f)));
const referenced = [...all.matchAll(/(?:src|href)="(\/[^"?#]*\.(?:webp|png|jpg|svg|ico|woff2|webmanifest|css|js))/g)].map(m => m[1].slice(BASE.length + 1));
check('every local asset referenced by the pages exists', referenced.every(p => existsSync(pub(p))), referenced.filter(p => !existsSync(pub(p))));
check('CSS has no root-relative url() (would skip the base path)', !/url\(\s*['"]?\/(?!\/)/.test(readFileSync(pub('css/site.css'), 'utf8')));
check('no Cloudflare _headers file (GitHub Pages ignores it)', !existsSync(pub('_headers')));
const wrangler = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8');
check('wrangler: Robotaxi Codes names only', wrangler.includes('"name": "robotaxi-codes"') && wrangler.includes('robotaxi-codes-db') && !/cybercab/i.test(wrangler.replace(/^\s*\/\/.*$/gm, '')));
check('wrangler: no Cybercab Hunter resource ids', !/bb0b0085795043b09645a4a61931c375|e8575cff-6962-4c1a-ad49-2ba04d357aa7/.test(wrangler));
check('wrangler: no active routes or custom domain', !/^\s*"routes"/m.test(wrangler));
check('wrangler: backend only (no static assets)', !/^\s*"assets"/m.test(wrangler));
check('wrangler: CORS allowlist has no wildcard', /"ALLOWED_ORIGINS": "https:\/\/parkersmithh\.github\.io"/.test(wrangler) && !/"ALLOWED_ORIGINS": "[^"]*\*/.test(wrangler));
check('Pages workflow deploys dist', /path: \.?\/?dist/.test(readFileSync(join(ROOT, '.github', 'workflows', 'pages.yml'), 'utf8')));
const entry = readFileSync(join(ROOT, 'worker', 'index.js'), 'utf8');
check('worker entry has only a default export (workerd rejects other exports)', (entry.match(/^export /gm) || []).length === 1 && /^export default {/m.test(entry));
check('.dev.vars is ignored by git', readFileSync(join(ROOT, '.gitignore'), 'utf8').includes('.dev.vars'));

t.finish();
