// Checks the built site in dist/ (npm test builds it first).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeCheck } from './helpers/check.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = p => join(ROOT, 'dist', p);
const t = makeCheck();
const { check } = t;
const config = JSON.parse(readFileSync(join(ROOT, 'site.config.json'), 'utf8'));
const SITE = config.siteUrl.replace(/\/$/, '');
const BASE = new URL(SITE).pathname.replace(/\/$/, '');
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const pages = readdirSync(join(ROOT, 'site', 'pages')).filter(f => f.endsWith('.html'));
const html = Object.fromEntries(pages.map(f => [f, readFileSync(dist(f), 'utf8')]));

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
  check(`${f}: lang, viewport and CSP`, h.includes('<html lang="en"') && h.includes('name="viewport"') && h.includes(`http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self';`));
  check(`${f}: no unresolved placeholders`, !/\{\{\w+\}\}/.test(h));
  check(`${f}: no inline scripts or handlers`, !/<script(?![^>]*\bsrc=)(?![^>]*application\/ld\+json)[^>]*>/i.test(h) && !/\son[a-z]+=/i.test(h));
  check(`${f}: skip link and main landmark`, h.includes('href="#main"') && /<main[^>]*id="main"/.test(h));
  check(`${f}: every root-relative URL carries the base path`, !/\s(?:href|src)="\/(?!\/)/.test(h.replace(new RegExp(`(href|src)="${reEsc(BASE)}/`, 'g'), '')), [...h.matchAll(/\s(?:href|src)="(\/[^"]*)"/g)].map(m => m[1]).filter(u => !u.startsWith(BASE + '/')).slice(0, 3));
  check(`${f}: assets are cache-busted`, new RegExp(`${reEsc(BASE)}/css/site\\.css\\?v=[0-9a-f]{10}`).test(h) && new RegExp(`${reEsc(BASE)}/js/site\\.js\\?v=[0-9a-f]{10}`).test(h));
  check(`${f}: OG and Twitter tags`, h.includes(`property="og:image" content="${SITE}/images/og-image.jpg"`) && h.includes('name="twitter:card"'));
  if (f === '404.html') check(`${f}: noindex, no canonical`, h.includes('content="noindex') && !h.includes('rel="canonical"'));
  else check(`${f}: canonical on the site URL`, new RegExp(`<link rel="canonical" href="${reEsc(SITE)}/`).test(h));
  check(`${f}: non-affiliation disclaimer`, /not affiliated with[^<]*Tesla/i.test(h));
  check(`${f}: no sign-in, accounts or server routes`, !/\/signin|\/dashboard|\/admin|\/api\/|\/oauth\/|\/go\/|Sign In|sign in with google/i.test(h));
}

console.log('\n# Content rules');
const all = Object.values(html).join('\n');
const js = readdirSync(dist('js')).map(f => readFileSync(dist(`js/${f}`), 'utf8')).join('\n');
const css = readFileSync(dist('css/site.css'), 'utf8');
check('no Cybercab Hunter references in pages, scripts or styles', !/cybercab\s*hunter|cybercabhunter/i.test(all + js + css));
check('no launch-pending wording', !/awaiting official launch|coming soon|\bTBD\b/i.test(all + js));
check('program copy uses the in-app text', all.includes('Take a Ride to Share a Ride') && all.includes('for every friend who takes a ride'));
check('homepage hero description', html['index.html'].includes('Find Tesla Robotaxi referral links shared by riders, share your own referral, and earn ride credits through the community.'));
check('homepage headline', /ROBOTAXI[\s\S]{0,80}REFERRALS/.test(html['index.html']));
check('homepage has Browse, Post and How It Works actions', ['href="#refDirectory"', `href="${BASE}/submit"`, `href="${BASE}/how-it-works"`].every(s => html['index.html'].includes(s)));
check('nav: Home, Referrals, How It Works, FAQ, Post Referral', ['>Home<', '>Referrals<', '>How It Works<', '>FAQ<', '>Post Referral<'].every(s => html['index.html'].includes(s)));
check('no fake verification badges', !/tesla[- ]verified|verified badge|is-verified|>\s*verified\s*</i.test(all + js));
check('GitHub forms linked for posting and changes', html['submit.html'].includes(`https://github.com/${config.repo}/issues/new?template=referral.yml`) && all.includes('template=change.yml'));
check('public GitHub issues are disclosed', /GitHub issues are public/.test(html['submit.html']) && /public/.test(html['privacy.html']));
const faqLd = (html['faq.html'].match(/<script type="application\/ld\+json">(\{"@context":"https:\/\/schema.org","@type":"FAQPage"[\s\S]*?)<\/script>/) || [])[1];
const faqCount = (html['faq.html'].match(/<details>/g) || []).length;
check('FAQ JSON-LD matches the questions on the page', faqLd && JSON.parse(faqLd).mainEntity.length === faqCount && faqCount >= 10, faqCount);
check('no JS uses server routes or cookies', !/fetch\(['"`]\/api|document\.cookie|\/oauth\//.test(js));

console.log('\n# Data');
const data = JSON.parse(readFileSync(dist('data/directory.json'), 'utf8'));
check('directory.json has program, stats, forms and referrals', data.program && data.stats && data.forms && Array.isArray(data.referrals));
check('program figures', data.program.reward_amount === 10 && data.program.monthly_limit === 15 && data.program.monthly_max === 150);
check('posting closed with reasons', data.program.submissions_open === false && data.program.closed_because.length > 0);

console.log('\n# Sitemap, robots, Pages');
const sitemap = readFileSync(dist('sitemap.xml'), 'utf8');
for (const p of ['/', '/referrals', '/submit', '/how-it-works', '/faq', '/privacy', '/terms']) check(`sitemap has ${p}`, sitemap.includes(`<loc>${SITE}${p}</loc>`));
check('sitemap omits 404', !sitemap.includes('/404'));
check('robots lists the sitemap', readFileSync(dist('robots.txt'), 'utf8').includes(`Sitemap: ${SITE}/sitemap.xml`));
check('.nojekyll present (no Jekyll processing)', existsSync(dist('.nojekyll')));
const manifest = JSON.parse(readFileSync(dist('site.webmanifest'), 'utf8'));
check('manifest paths carry the base path', manifest.start_url === `${BASE}/` && manifest.icons.every(i => i.src.startsWith(BASE + '/')));
check('font URL is relative in CSS (works under any base path)', css.includes('url(../fonts/inter-latin-wght.woff2)') && !/url\(\/(?!\/)/.test(css));

console.log('\n# Assets and repo');
for (const f of ['favicon.ico', 'favicon.svg', 'site.webmanifest', 'images/og-image.jpg', 'images/brand/logo.svg', 'images/brand/logo-512.png', 'images/brand/logo-192.png', 'images/brand/apple-touch-icon.png', 'fonts/inter-latin-wght.woff2', 'js/directory.js', 'js/submit.js']) check(`dist/${f} exists`, existsSync(dist(f)));
const referenced = [...all.matchAll(/(?:src|href)="([^"?#]*\.(?:webp|png|jpg|svg|ico|woff2|webmanifest|css|js))/g)].map(m => m[1]).filter(p => p.startsWith(BASE + '/'));
const missing = referenced.filter(p => !existsSync(dist(p.slice(BASE.length + 1))));
check('every local asset referenced by the pages exists', missing.length === 0, missing);
for (const f of ['referral.yml', 'change.yml', 'report.yml']) check(`issue form ${f} exists`, existsSync(join(ROOT, '.github', 'ISSUE_TEMPLATE', f)));
const pagesWf = readFileSync(join(ROOT, '.github', 'workflows', 'pages.yml'), 'utf8');
check('Pages workflow tests before deploying dist/', pagesWf.includes('npm test') && pagesWf.includes('path: dist') && pagesWf.includes('actions/deploy-pages'));
check('no Cloudflare or server config left', !['wrangler.jsonc', 'worker', 'migrations', '.dev.vars.example'].some(f => existsSync(join(ROOT, f))));

t.finish();
