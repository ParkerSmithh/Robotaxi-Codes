// Browser tests of the built static site, served like GitHub Pages (under the
// /Robotaxi-Codes base path). Uses an installed Chromium browser through
// playwright-core: Edge by default, BROWSER_CHANNEL=chrome to switch.
//
// Two builds: one from sample data with posting open (test-results/site-open),
// and one from the real data/ files (test-results/site-real, posting closed).
// Screenshots: test-results/screenshots/{desktop,mobile}-*.png
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, basePath } from './serve.mjs';
import { makeCheck } from '../helpers/check.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'test-results');
const SHOTS = join(OUT, 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const t = makeCheck();
const { check } = t;
const BASE = basePath();
const RULE = 'ride.example-robotaxi.test/r';
const REPO = JSON.parse(readFileSync(join(ROOT, 'site.config.json'), 'utf8')).repo;

// ---- Sample data: 15 active listings, 1 paused, 1 stale ----
const day = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const NAMES = ['Maya R.', 'Devon K.', 'Priya S.', 'Luis M.', 'Ava T.', 'Noah B.', 'Grace L.', 'Omar H.', 'Ivy C.', 'Ethan P.', 'Zoe W.', 'Sam D.', 'Ruth A.', 'Kai N.', 'Jordan P.'];
const referrals = NAMES.map((name, i) => ({ link: `https://${RULE}/RIDER${100 + i}${i === 4 ? '?ref=keep' : ''}`, ...(i % 5 === 3 ? { anonymous: true } : { name }), contributor: `rider-${i}`, listed: day(i * 2 + 1), confirmed: day(Math.min(i * 2 + 1, 3)) }));
referrals.push({ link: `https://${RULE}/PAUSED1`, name: 'Paused P.', contributor: 'paused-1', listed: day(5), confirmed: day(5), status: 'paused' });
referrals.push({ link: `https://${RULE}/STALE1`, name: 'Stale S.', contributor: 'stale-1', listed: day(120), confirmed: day(100) });
const program = JSON.parse(readFileSync(join(ROOT, 'data', 'program.json'), 'utf8'));
Object.assign(program, { submissions_enabled: true, terms_verified: true, allowed_link_rules: [RULE] });
const FIX = join(OUT, 'fixture-data');
mkdirSync(FIX, { recursive: true });
writeFileSync(join(FIX, 'program.json'), JSON.stringify(program));
writeFileSync(join(FIX, 'referrals.json'), JSON.stringify({ referrals }));
const build = (out, data) => execFileSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs'), '--out', out, '--data', data], { stdio: ['ignore', 'ignore', 'inherit'] });
build(join(OUT, 'site-open'), FIX);
build(join(OUT, 'site-real'), join(ROOT, 'data'));

const openSite = await serve({ port: 8791, dir: join(OUT, 'site-open') });
const realSite = await serve({ port: 8792, dir: join(OUT, 'site-real') });
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });

const problems = [];
async function newPage(viewport, { mobile = false } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, permissions: ['clipboard-read', 'clipboard-write'] });
  // Never leave the machine: GitHub and the fake referral host are answered locally.
  await ctx.route(/^https:\/\/(github\.com|ride\.example-robotaxi\.test)\//, r => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>external</title>external' }));
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') problems.push(`${page.url()} :: ${m.text()}`); });
  page.on('pageerror', e => problems.push(`${page.url()} :: ${e.message}`));
  return { ctx, page };
}
const settle = page => page.waitForLoadState('networkidle').catch(() => {});
async function shot(page, name, fullPage = true) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(900); // entrance animations
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage });
}
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const PAGES = [['home', ''], ['referrals', 'referrals'], ['how-it-works', 'how-it-works'], ['faq', 'faq'], ['submit', 'submit'], ['privacy', 'privacy'], ['terms', 'terms'], ['404', 'no-such-page']];

try {
  console.log('\n# Homepage with listings (desktop)');
  {
    const { ctx, page } = await newPage(DESKTOP);
    const res = await page.goto(openSite.url);
    await page.waitForSelector('#refCards .ref-card');
    await settle(page);
    const body = await page.locator('body').innerText();
    check('home: 200', res.status() === 200);
    check('home: headline', /ROBOTAXI\s*REFERRALS/i.test(await page.locator('h1').innerText()));
    check('home: Referral Program Live indicator', /referral program live/i.test(body));
    check('home: program numbers ($10, 15, $150)', ['$10', '15', '$150'].every(s => body.includes(s)));
    check('home: active count excludes paused and stale', await page.locator('[data-prog="active"]').first().innerText() === '15');
    check('home: contributor count', await page.locator('[data-prog="contributors"]').first().innerText() === '17');
    check('home: nav and Post Referral, no Sign In', ['Home', 'Referrals', 'How It Works', 'FAQ', 'Post Referral'].every(s => body.includes(s)) && !/sign in/i.test(body));
    check('home: first page shows 12 cards', await page.locator('#refCards .ref-card').count() === 12);
    const cardsText = await page.locator('#refCards').innerText();
    check('home: links are masked on cards', !cardsText.includes(`${RULE}/RIDER`) && cardsText.includes('•••'));
    check('home: anonymous listings show Anonymous', cardsText.includes('Anonymous'));
    check('home: paused and stale listings hidden', !cardsText.includes('Paused P.') && !cardsText.includes('Stale S.'));
    await shot(page, 'desktop-home');
    await shot(page, 'desktop-home-fold', false);

    const first = page.locator('#refCards .ref-card').first();
    await first.locator('[data-copy]').click();
    await page.waitForTimeout(150);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check('copy: clipboard holds the full referral link', clip.startsWith(`https://${RULE}/RIDER`), clip);
    check('copy: button shows Copied', /Copied/.test(await first.locator('[data-copy]').innerText()));
    check('copy: toast shown', await page.locator('#toastRoot .toast').count() > 0);
    const open = first.locator('a', { hasText: 'Open Link' });
    check('open: goes straight to the referral link in a new tab', await open.getAttribute('href') === clip && await open.getAttribute('target') === '_blank' && /noopener/.test(await open.getAttribute('rel')));
    const [popup] = await Promise.all([page.waitForEvent('popup'), open.click()]);
    await popup.waitForLoadState();
    check('open: new tab lands on the link', popup.url() === clip, popup.url());
    await popup.close();
    await page.locator('#refMore').click();
    await page.waitForFunction(() => document.querySelectorAll('#refCards .ref-card').length > 12);
    check('load more: the remaining 3 cards', await page.locator('#refCards .ref-card').count() === 15);
    const allLinks = await page.evaluate(() => [...document.querySelectorAll('#refCards a')].map(a => a.getAttribute('href')));
    check('open: referral parameters kept', allLinks.includes(`https://${RULE}/RIDER104?ref=keep`));
    check('every listing appears exactly once', new Set(allLinks).size === 15);

    await page.locator('[data-sort="newest"]').click();
    await page.waitForTimeout(300);
    check('sort newest: newest listing first', (await page.locator('#refCards .ref-card').first().innerText()).includes('Maya R.'));
    await page.locator('[data-sort="random"]').click();
    await page.waitForTimeout(300);
    check('sort random: 12 cards, pressed state', await page.locator('#refCards .ref-card').count() === 12 && await page.locator('[data-sort="random"]').getAttribute('aria-pressed') === 'true');
    await page.locator('[data-sort="recommended"]').click();
    await page.waitForTimeout(300);
    const rec1 = await page.locator('#refCards .ref-card').first().getAttribute('data-id');
    await page.reload(); await page.waitForSelector('#refCards .ref-card');
    check('recommended: same order on reload (within the 6-hour window)', await page.locator('#refCards .ref-card').first().getAttribute('data-id') === rec1);

    await page.locator('#refRandom').click();
    await page.waitForSelector('#refNotice .ref-card.is-picked');
    check('random pick: one highlighted card', await page.locator('.ref-card.is-picked').count() === 1);
    await shot(page, 'desktop-random-pick', false);

    await page.locator('#refCards .ref-card [data-report]').first().click();
    await page.waitForSelector('#refReportDialog[open]');
    await shot(page, 'desktop-report-dialog', false);
    await page.locator('#refReportSubmit').click();
    check('report: reason required', await page.locator('#refReportError').isVisible());
    await page.locator('input[name="reason"]').first().check();
    const [gh] = await Promise.all([ctx.waitForEvent('page'), page.locator('#refReportSubmit').click()]);
    await gh.waitForLoadState().catch(() => {});
    const ghUrl = new URL(gh.url());
    check('report: opens the prefilled GitHub report form', ghUrl.origin + ghUrl.pathname === `https://github.com/${REPO}/issues/new` && ghUrl.searchParams.get('template') === 'report.yml' && /^[0-9a-f]{12}$/.test(ghUrl.searchParams.get('listing')) && ghUrl.searchParams.get('reason') === "Link doesn't work", gh.url());
    await gh.close();

    const id = await page.locator('#refCards .ref-card').nth(2).getAttribute('data-id');
    await page.goto(`${openSite.url}referrals?r=${id}`);
    await page.waitForSelector('#refNotice .ref-card');
    check('share link ?r=<id> highlights that listing', await page.locator('#refNotice .ref-card').getAttribute('data-id') === id);
    await page.goto(`${openSite.url}referrals?r=000000000000`);
    await page.waitForSelector('#refNotice .ref-notice');
    check('unknown ?r= says it is no longer available', /no longer available/.test(await page.locator('#refNotice').innerText()));

    await page.goto(openSite.url + 'submit');
    await page.waitForSelector('#submitOpen:not(.hidden)');
    check('submit (open): links to the GitHub referral form', (await page.locator('#submitGo').getAttribute('href')) === `https://github.com/${REPO}/issues/new?template=referral.yml`);
    await shot(page, 'desktop-submit-open');
    await ctx.close();
  }

  console.log('\n# Real data: posting closed, empty directory');
  {
    const { ctx, page } = await newPage(DESKTOP);
    await page.goto(realSite.url);
    await page.waitForSelector('#refEmpty:not(.hidden)');
    const txt = await page.locator('body').innerText();
    check('closed: empty state explains listings open soon', /COMMUNITY LISTINGS OPEN SOON/.test(txt));
    check('closed: no launch-pending wording', !/awaiting official launch|coming soon|TBD/i.test(txt));
    check('closed: post panel notes new listings aren\'t open yet', /New listings open once/.test(await page.locator('#refMine').innerText()));
    await shot(page, 'desktop-home-closed');
    await page.goto(realSite.url + 'submit');
    await page.waitForSelector('#submitBody .gates');
    check('closed: submit page lists what is missing', (await page.locator('#submitBody .gates li').count()) >= 2 && await page.locator('#submitOpen').isHidden());
    await shot(page, 'desktop-submit-closed');
    await ctx.close();
  }

  console.log('\n# Every page: desktop and mobile');
  for (const [vp, label, mobile] of [[DESKTOP, 'desktop', false], [MOBILE, 'mobile', true]]) {
    const { ctx, page } = await newPage(vp, { mobile });
    for (const [name, path] of PAGES) {
      const res = await page.goto(openSite.url + path);
      await settle(page);
      check(`${label} ${name}: status ${name === '404' ? 404 : 200}`, res.status() === (name === '404' ? 404 : 200));
      check(`${label} ${name}: no horizontal overflow`, await noOverflow(page));
      check(`${label} ${name}: styles loaded`, await page.evaluate(() => getComputedStyle(document.body).backgroundColor === 'rgb(8, 9, 10)'));
      if (!(label === 'desktop' && name === 'home')) await shot(page, `${label}-${name}`);
    }
    if (mobile) {
      await page.goto(openSite.url);
      await page.waitForSelector('#refCards .ref-card');
      check('mobile: bottom tab bar visible', await page.locator('#mobileBottomNav').isVisible());
      await shot(page, 'mobile-home-fold', false);
    }
    await ctx.close();
  }
  console.log('\n# Buttons keep their own styles everywhere');
  {
    const { ctx, page } = await newPage(DESKTOP);
    for (const path of ['', 'how-it-works', 'submit', 'faq', 'no-such-page']) {
      await page.goto(openSite.url + path);
      await settle(page);
      const bad = await page.evaluate(() => [...document.querySelectorAll('a.ref-btn, button.ref-btn')].filter(b => b.offsetParent).map(b => {
        const s = getComputedStyle(b);
        return { text: b.textContent.trim(), gold: b.classList.contains('ref-btn-gold'), color: s.color, underline: s.textDecorationLine };
      }).filter(b => b.underline.includes('underline') || (b.gold && b.color !== 'rgb(26, 18, 4)')));
      check(`buttons readable, not underlined: /${path}`, bad.length === 0, bad);
    }
    await ctx.close();
  }
  const bare = await fetch(`${openSite.origin}${BASE}`, { redirect: 'manual' });
  check('base path without slash redirects', bare.status === 301);
} catch (e) {
  check(`unexpected error: ${e.message.split('\n')[0]}`, false);
  console.error(e);
} finally {
  const relevant = problems.filter(p => !(/status of 404/.test(p) && p.includes('no-such-page')));
  check('no console errors, page errors or CSP violations', relevant.length === 0, relevant.slice(0, 8));
  await browser.close();
  await openSite.close();
  await realSite.close();
  console.log(`\nScreenshots: ${SHOTS}`);
  t.finish();
}
