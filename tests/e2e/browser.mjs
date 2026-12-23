// Browser tests against the local isolated split-hosting setup
// (tests/e2e/server.mjs): the built site under /RobotaxiCodes/ on one origin and
// the real Worker API on another, over node:sqlite D1 and an in-memory KV. Uses an installed Chromium browser
// through playwright-core (Edge by default; BROWSER_CHANNEL=chrome to switch).
// Screenshots go to test-results/screenshots/{desktop,mobile}-*.png.
//
//   npm run build && npm run test:browser
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, IDS, TEST_RULE } from './server.mjs';
import { makeCheck } from '../helpers/env.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = join(ROOT, 'test-results', 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const t = makeCheck();
const { check } = t;

const srv = await startServer({ port: 8790 });
const O = srv.origin;
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });

const problems = [];
async function newPage(viewport, { as, mobile = false } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') problems.push(`${page.url()} :: ${m.text()}`); });
  page.on('pageerror', e => problems.push(`${page.url()} :: ${e.message}`));
  if (as) await page.goto(`${O}/__test/login?as=${as}&to=/`);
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
const PUBLIC_PAGES = [['home', '/'], ['referrals', '/referrals'], ['how-it-works', '/how-it-works'], ['faq', '/faq'], ['submit', '/submit'], ['signin', '/signin'], ['privacy', '/privacy'], ['terms', '/terms'], ['404', '/no-such-page']];

try {
  console.log('\n# Signed-out homepage (desktop)');
  {
    const { ctx, page } = await newPage(DESKTOP);
    const res = await page.goto(O + '/');
    await page.waitForSelector('#refCards .ref-card');
    await settle(page);
    check('home: 200 with a CSP meta tag (GitHub Pages sets no headers)', res.status() === 200 && /script-src 'self'/.test(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content') || ''));
    check('home: headline', /ROBOTAXI\s*REFERRALS/i.test(await page.locator('h1').innerText()));
    check('home: Referral Program Live indicator', /referral program live/i.test(await page.locator('body').innerText()));
    const body = await page.locator('body').innerText();
    check('home: program numbers ($10, 15, $150)', body.includes('$10') && body.includes('15') && body.includes('$150'));
    check('home: real listing count', await page.locator('[data-prog="active"]').first().innerText() === '15');
    check('home: nav has Home, Referrals, How It Works, FAQ, Sign In and Post Referral', ['Home', 'Referrals', 'How It Works', 'FAQ', 'Sign In', 'Post Referral'].every(s => body.includes(s)));
    check('home: first page shows 12 cards', await page.locator('#refCards .ref-card').count() === 12);
    check('home: cards mask the link', !(await page.locator('#refCards').innerText()).includes(`${TEST_RULE}/RIDER`));
    check('home: anonymous contributors shown as Anonymous', (await page.locator('#refCards').innerText()).includes('Anonymous'));
    await shot(page, 'desktop-home');
    await shot(page, 'desktop-home-fold', false);

    // Copy Link: clipboard gets the full link, button shows Copied, a toast appears.
    const first = page.locator('#refCards .ref-card').first();
    await first.locator('[data-copy]').click();
    await page.waitForTimeout(150);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check('copy: clipboard holds the full referral link', clip.startsWith(`https://${TEST_RULE}/`), clip);
    check('copy: button shows Copied', /Copied/.test(await first.locator('[data-copy]').innerText()));
    check('copy: toast shown', await page.locator('.toast, [role="status"]').filter({ hasText: /cop/i }).count() > 0);

    // Open Link: /go/:id redirects to the stored link, parameters intact.
    const href = await first.locator(`a[href^="${srv.apiOrigin}/go/"]`).getAttribute('href');
    const go = await ctx.request.get(href, { maxRedirects: 0 });
    check('open: /go/:id is a 302 to the referral link', go.status() === 302 && go.headers().location === clip, [go.status(), go.headers().location]);
    // Playwright can't intercept redirect targets, so watch the request the new tab makes.
    const dest = ctx.waitForEvent('request', r => r.url().startsWith(`https://${TEST_RULE.split('/')[0]}/`));
    const [popup] = await Promise.all([page.waitForEvent('popup'), first.locator(`a[href^="${srv.apiOrigin}/go/"]`).click()]);
    check('open: new tab navigates to the referral destination', (await dest).url() === clip, (await dest).url());
    await popup.close();

    // Load more, sorting, random pick.
    await page.locator('#refMore button, #refMore').first().click();
    await page.waitForFunction(() => document.querySelectorAll('#refCards .ref-card').length > 12);
    check('load more: remaining cards appended', await page.locator('#refCards .ref-card').count() === 15);
    await page.locator('[data-sort="newest"]').click();
    await page.waitForFunction(() => document.querySelector('[data-sort="newest"]').getAttribute('aria-pressed') === 'true');
    await page.waitForTimeout(400);
    check('sort newest: newest contributor first', (await page.locator('#refCards .ref-card').first().innerText()).includes('Maya R.'));
    await page.locator('[data-sort="random"]').click();
    await page.waitForTimeout(400);
    check('sort random: cards still render', await page.locator('#refCards .ref-card').count() === 12);
    await page.locator('#refRandom').click();
    await page.waitForSelector('.ref-card.is-picked');
    check('random pick: one highlighted card', await page.locator('.ref-card.is-picked').count() === 1);

    // Report while signed out sends to sign-in.
    await page.locator('#refCards .ref-card [data-report]').first().click();
    await page.waitForURL(/\/signin/);
    check('report signed out: goes to sign in', page.url().includes('/signin'));

    // Private pages need sign-in.
    await page.goto(O + '/dashboard');
    await page.waitForURL(u => u.pathname.endsWith('/signin'));
    check('dashboard signed out: sent to sign-in, returning to /dashboard', page.url() === O + '/signin?returnTo=%2Fdashboard', page.url());
    await page.goto(O + '/admin');
    await page.waitForURL(u => u.pathname.endsWith('/signin'));
    check('admin signed out: sent to sign-in', page.url().startsWith(O + '/signin'), page.url());
    await ctx.close();
  }

  console.log('\n# Public pages: desktop and mobile screenshots, overflow');
  for (const [vp, label, mobile] of [[DESKTOP, 'desktop', false], [MOBILE, 'mobile', true]]) {
    const { ctx, page } = await newPage(vp, { mobile });
    for (const [name, path] of PUBLIC_PAGES) {
      if (label === 'desktop' && name === 'home') continue;
      const res = await page.goto(O + path);
      await settle(page);
      check(`${label} ${name}: status ${name === '404' ? 404 : 200}`, res.status() === (name === '404' ? 404 : 200));
      check(`${label} ${name}: no horizontal overflow`, await noOverflow(page));
      await shot(page, `${label}-${name}`);
    }
    if (mobile) {
      await page.goto(O + '/');
      await settle(page);
      check('mobile: bottom tab bar visible', await page.locator('#mobileBottomNav').isVisible());
      await shot(page, 'mobile-home-fold', false);
      const menuBtn = page.locator('[aria-controls="siteMenu"], .menu-btn').first();
      if (await menuBtn.isVisible()) { await menuBtn.click(); await page.waitForTimeout(300); await shot(page, 'mobile-menu-open', false); await page.keyboard.press('Escape'); }
    }
    await ctx.close();
  }

  console.log('\n# Owner dashboard');
  {
    const { ctx, page } = await newPage(DESKTOP, { as: IDS.owner });
    await page.goto(O + '/dashboard');
    await page.waitForSelector('#dashListing [data-act]');
    await settle(page);
    check('dashboard: shows own listing', (await page.locator('#dashListing').innerText()).includes('JORDAN42') || (await page.locator('#dashListing').innerText()).includes(TEST_RULE.split('/')[0]));
    check('dashboard: session token kept in localStorage, sent as a bearer token', await page.evaluate(() => /^[A-Za-z0-9_-]{20,}$/.test(localStorage.getItem('rc_session') || '')) && (await ctx.cookies()).every(c => c.name !== 'rc_session'));
    await shot(page, 'desktop-dashboard');
    await page.locator('[data-act="pause"]').click();
    await page.waitForSelector('[data-act="resume"]');
    check('dashboard: pause works', (await page.locator('#dashChip').innerText()).toLowerCase().includes('paused'));
    await page.locator('[data-act="resume"]').click();
    await page.waitForSelector('[data-act="pause"]');
    check('dashboard: resume works', !(await page.locator('#dashChip').innerText()).toLowerCase().includes('paused'));
    await page.locator('[data-act="limit"]').click();
    await page.waitForFunction(() => document.querySelector('[data-act="limit"]').getAttribute('aria-checked') === 'true');
    check('dashboard: monthly limit toggle works', true);
    await page.locator('[data-act="limit"]').click();
    await page.waitForFunction(() => document.querySelector('[data-act="limit"]').getAttribute('aria-checked') === 'false');
    await page.locator('#rewardsPlus').click();
    await page.waitForTimeout(300);
    check('dashboard: self-reported rewards counter', (await page.locator('#rewardsCount').innerText()).trim().startsWith('1 /'));
    await page.goto(O + '/admin');
    await page.waitForURL(u => u.pathname.endsWith('/dashboard'));
    check('admin as non-admin: redirected to dashboard', page.url() === O + '/dashboard', page.url());
    const mob = await newPage(MOBILE, { as: IDS.owner, mobile: true });
    await mob.page.goto(O + '/dashboard');
    await mob.page.waitForSelector('#dashListing [data-act]');
    check('mobile dashboard: no horizontal overflow', await noOverflow(mob.page));
    await shot(mob.page, 'mobile-dashboard');
    await mob.ctx.close();
    await ctx.close();
  }

  console.log('\n# New user posts a referral, then reports another');
  {
    const { ctx, page } = await newPage(DESKTOP, { as: IDS.fresh });
    await page.goto(O + '/submit');
    await page.waitForSelector('#submitForm:not(.hidden)');
    await shot(page, 'desktop-submit-signed-in');
    await page.fill('#submitLink', 'https://tesla.com/referral/someone');
    await page.locator('#submitConfirm').check();
    await page.locator('#submitBtn').click();
    await page.waitForSelector('#submitError:not(.hidden)');
    check('submit: Tesla vehicle referral link refused', /vehicle|car/i.test(await page.locator('#submitError').innerText()), await page.locator('#submitError').innerText());
    await page.fill('#submitLink', `https://${TEST_RULE}/NEWRIDER?utm_source=x&ref=keep`);
    await page.locator('#submitBtn').click();
    await page.waitForFunction(() => /live/i.test(document.body.innerText) && document.querySelector('#submitForm').classList.contains('hidden'), null, { timeout: 5000 }).catch(() => {});
    const row = await srv.DB.prepare(`SELECT link FROM referral_listings WHERE user_id = ? AND status = 'active'`).bind(IDS.fresh).first();
    check('submit: listing stored without tracking tags, parameters kept', row && row.link === `https://${TEST_RULE}/NEWRIDER?ref=keep`, row);
    await shot(page, 'desktop-submit-success');

    await page.goto(O + '/referrals');
    await page.waitForSelector('#refCards .ref-card');
    await page.locator('#refCards .ref-card [data-report]').first().click();
    await page.waitForSelector('#refReportDialog[open]');
    await shot(page, 'desktop-report-dialog', false);
    await page.locator('input[name="reason"][value="not_working"]').check();
    await page.locator('#refReportSubmit').click();
    await page.waitForSelector('#refReportDialog', { state: 'hidden' });
    check('report: submitted', (await srv.DB.prepare(`SELECT COUNT(*) AS n FROM referral_reports`).first()).n === 1);
    await ctx.close();
  }

  console.log('\n# Admin');
  {
    const { ctx, page } = await newPage(DESKTOP, { as: IDS.admin });
    await page.goto(O + '/admin');
    await page.waitForSelector('#ovStats *');
    await settle(page);
    check('admin: overview loads', (await page.locator('#ovStats').innerText()).length > 0);
    await shot(page, 'desktop-admin-overview');
    await page.locator('#t-reports').click();
    await page.waitForTimeout(500);
    check('admin: report listed', (await page.locator('#reportsList').innerText()).toLowerCase().includes('work'));
    await shot(page, 'desktop-admin-reports');
    await page.locator('#t-settings').click();
    await page.waitForSelector('#settingsForm input');
    await page.waitForTimeout(400);
    await shot(page, 'desktop-admin-settings');
    await page.locator('#t-users').click();
    await page.waitForTimeout(500);
    check('admin: users listed', (await page.locator('#usersList').innerText()).includes('Jordan P.'));
    await page.locator('#t-audit').click();
    await page.waitForTimeout(500);
    check('admin: audit log has entries', (await page.locator('#auditList').innerText()).length > 20);
    const mob = await newPage(MOBILE, { as: IDS.admin, mobile: true });
    await mob.page.goto(O + '/admin');
    await mob.page.waitForSelector('#ovStats *');
    check('mobile admin: no horizontal overflow', await noOverflow(mob.page));
    await shot(mob.page, 'mobile-admin');
    await mob.ctx.close();
    await ctx.close();
  }

  console.log('\n# Closed submissions (production default)');
  {
    const closed = await startServer({ port: 8792, open: false, listings: 0 });
    const ctx = await browser.newContext({ viewport: DESKTOP });
    const page = await ctx.newPage();
    page.on('pageerror', e => problems.push(`${page.url()} :: ${e.message}`));
    await page.goto(closed.origin + '/');
    await settle(page);
    await page.waitForTimeout(500);
    const txt = await page.locator('body').innerText();
    check('closed: empty directory message, no fake listings', await page.locator('#refCards .ref-card').count() === 1 || !(await page.locator('#refEmpty').isHidden()));
    check('closed: no launch-pending wording', !/awaiting official launch|coming soon|TBD/i.test(txt));
    await shot(page, 'desktop-home-empty-closed');
    await page.goto(`${closed.origin}/__test/login?as=${IDS.fresh}&to=/submit`);
    await settle(page);
    await page.waitForTimeout(400);
    check('closed: submit page explains posting is not open yet', /isn't open yet/.test(await page.locator('#submitBody').innerText()));
    await shot(page, 'desktop-submit-closed');
    await ctx.close();
    await closed.close();
  }

  console.log('\n# Buttons keep their own styles everywhere');
  {
    const { ctx, page } = await newPage(DESKTOP);
    for (const path of ['', 'how-it-works', 'submit', 'faq', 'no-such-page']) {
      await page.goto(O + '/' + path);
      await settle(page);
      const bad = await page.evaluate(() => [...document.querySelectorAll('a.ref-btn, button.ref-btn')].filter(b => b.offsetParent).map(b => {
        const s = getComputedStyle(b);
        return { text: b.textContent.trim(), gold: b.classList.contains('ref-btn-gold'), color: s.color, underline: s.textDecorationLine };
      }).filter(b => b.underline.includes('underline') || (b.gold && b.color !== 'rgb(26, 18, 4)')));
      check(`buttons readable, not underlined: /${path}`, bad.length === 0, bad);
    }
    await ctx.close();
  }
} catch (e) {
  check(`unexpected error: ${e.message.split('\n')[0]}`, false);
  console.error(e);
} finally {
  // Expected noise: the 404 page's own status, and the fake referral host not resolving.
  const relevant = problems.filter(p => !(/status of 404/.test(p) && p.includes('no-such-page')) && !/ERR_NAME_NOT_RESOLVED|chrome-error/.test(p));
  check('no console errors, page errors or CSP violations', relevant.length === 0, relevant.slice(0, 8));
  await browser.close();
  await srv.close();
  console.log(`\nScreenshots: ${SHOTS}`);
  t.finish();
}
