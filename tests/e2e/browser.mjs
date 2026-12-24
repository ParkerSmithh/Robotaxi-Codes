// Functional browser tests against the local copy of the production setup
// (tests/e2e/server.mjs): the public GitHub Pages copy under /RobotaxiCodes on
// one port, and the Worker (full site + API, HttpOnly cookie sessions) on the
// next, over node:sqlite D1 and an in-memory KV. All data is fake and local.
// Uses an installed Chromium browser through playwright-core (Edge by default;
// BROWSER_CHANNEL=chrome to switch). Screenshots: test-results/screenshots/.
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
const P = srv.origin;          // public Pages copy: http://localhost:8790/RobotaxiCodes
const W = srv.workerOrigin;    // Worker copy:       http://localhost:8791
const browser = await chromium.launch(process.env.BROWSER_EXECUTABLE
  ? { executablePath: process.env.BROWSER_EXECUTABLE }
  : { channel: process.env.BROWSER_CHANNEL || 'msedge' });
const extra = [];              // other servers to close

const problems = [];
// Console errors tests cause on purpose: refused links (400 invalid, 409 duplicate).
// Fault injection adds its own below.
const expected = [/status of 400 \(Bad Request\)/, /status of 409 \(Conflict\)/];
async function newPage(viewport, { as, mobile = false, to = '/' } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') problems.push(`${page.url()} :: ${m.text()}`); });
  page.on('pageerror', e => problems.push(`${page.url()} :: ${e.message}`));
  if (as) await page.goto(`${W}/__test/login?as=${as}&to=${encodeURIComponent(to)}`);
  return { ctx, page };
}
const settle = page => page.waitForLoadState('networkidle').catch(() => {});
async function shot(page, name, fullPage = true) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(900); // entrance animations
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage });
}
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const db = (sql, ...a) => srv.DB.prepare(sql).bind(...a).first();
const text = (page, sel) => page.locator(sel).innerText();
// Poll a condition (page or database) instead of sleeping a fixed time; slow CI runners need it.
async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise(r => setTimeout(r, 100)); }
  return false;
}

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const PUBLIC_PAGES = [['home', '/'], ['referrals', '/referrals'], ['how-it-works', '/how-it-works'], ['faq', '/faq'], ['privacy', '/privacy'], ['terms', '/terms'], ['404', '/no-such-page']];

try {
  console.log('\n# Public copy (GitHub Pages): browsing, signed out');
  {
    const { ctx, page } = await newPage(DESKTOP);
    const res = await page.goto(P + '/');
    await page.waitForSelector('#refCards .ref-card');
    await settle(page);
    check('home: 200 with a CSP meta tag', res.status() === 200 && /script-src 'self'/.test(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content') || ''));
    check('home: headline', /ROBOTAXI\s*REFERRALS/i.test(await text(page, 'h1')));
    const body = await text(page, 'body');
    check('home: program numbers ($10, 15, $150)', body.includes('$10') && body.includes('15') && body.includes('$150'));
    check('home: real listing count from the API', await page.locator('[data-prog="active"]').first().innerText() === '15');
    check('home: first page shows 12 cards, links masked', await page.locator('#refCards .ref-card').count() === 12 && !(await text(page, '#refCards')).includes(`${TEST_RULE}/RIDER`));
    check('home: anonymous contributors shown as Anonymous', (await text(page, '#refCards')).includes('Anonymous'));
    check('home: Post and Sign In go to the Worker', (await page.locator('.header-post').getAttribute('href')) === `${W}/submit` && (await page.locator('#headerSignIn').getAttribute('href')).startsWith(`${W}/signin`));
    await shot(page, 'desktop-home');
    await shot(page, 'desktop-home-fold', false);

    const first = page.locator('#refCards .ref-card').first();
    await first.locator('[data-copy]').click();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check('copy: clipboard holds the full referral link', clip.startsWith(`https://${TEST_RULE}/`), clip);
    check('copy: button shows Copied and a toast appears', /Copied/.test(await first.locator('[data-copy]').innerText()) && await page.locator('.toast').count() > 0);
    const href = await first.locator(`a[href^="${W}/go/"]`).getAttribute('href');
    const go = await ctx.request.get(href, { maxRedirects: 0 });
    check('open: /go/:id on the Worker is a 302 to the referral link', go.status() === 302 && go.headers().location === clip, [go.status(), go.headers().location]);

    await page.locator('#refMore').click();
    await page.waitForFunction(() => document.querySelectorAll('#refCards .ref-card').length > 12);
    check('load more: remaining cards appended', await page.locator('#refCards .ref-card').count() === 15);
    await page.locator('[data-sort="newest"]').click();
    await page.waitForFunction(() => (document.querySelector('#refCards .ref-card') || {}).innerText?.includes('Maya R.'), null, { timeout: 10000 }).catch(() => {});
    check('sort newest: newest contributor first', (await first.innerText()).includes('Maya R.'));
    await page.locator('#refRandom').click();
    await page.waitForSelector('.ref-card.is-picked');
    check('random pick: one highlighted card', await page.locator('.ref-card.is-picked').count() === 1);

    const reportId = await first.getAttribute('data-id') || (href.split('/go/')[1]);
    await first.locator('[data-report]').click();
    await page.waitForURL(u => u.origin === W && u.pathname === '/signin');
    check('report on the public copy: goes to the Worker to sign in, returning to the report', page.url().startsWith(`${W}/signin?returnTo=`) && decodeURIComponent(page.url()).includes('/referrals?report='), page.url());
    check('the public copy stores nothing in the browser', await (async () => { const p2 = await ctx.newPage(); await p2.goto(P + '/faq'); const r = await p2.evaluate(() => localStorage.length + sessionStorage.length + document.cookie.length); await p2.close(); return r === 0; })());
    check('…and has no cookies', (await ctx.cookies(P)).length === 0);

    for (const name of ['dashboard', 'submit', 'admin', 'signin']) {
      await page.goto(`${P}/${name}?returnTo=%2Ffaq`);
      await page.waitForURL(u => u.origin === W, { timeout: 5000 }).catch(() => {});
      const u = new URL(page.url());
      check(`old public-copy link /${name} forwards to the Worker`, u.origin === W && (u.pathname === `/${name}` || u.pathname === '/signin'), page.url());
    }
    void reportId;
    await ctx.close();
  }

  console.log('\n# Public pages: desktop and mobile, both copies');
  for (const [vp, label, mobile] of [[DESKTOP, 'desktop', false], [MOBILE, 'mobile', true]]) {
    const { ctx, page } = await newPage(vp, { mobile });
    for (const [name, path] of PUBLIC_PAGES) {
      if (label === 'desktop' && name === 'home') continue;
      const res = await page.goto(P + path);
      await settle(page);
      check(`${label} ${name}: status ${name === '404' ? 404 : 200}`, res.status() === (name === '404' ? 404 : 200));
      check(`${label} ${name}: no horizontal overflow`, await noOverflow(page));
      await shot(page, `${label}-${name}`);
    }
    for (const path of ['/', '/signin', '/submit']) {
      const res = await page.goto(W + path);
      await settle(page);
      check(`${label} Worker copy ${path}: 200, no overflow`, res.status() === 200 && await noOverflow(page));
      await shot(page, `${label}-worker${path === '/' ? '-home' : path.replace('/', '-')}`);
    }
    if (mobile) {
      await page.goto(P + '/');
      await settle(page);
      check('mobile: bottom tab bar visible', await page.locator('#mobileBottomNav').isVisible());
      const menuBtn = page.locator('#siteMenuButton');
      if (await menuBtn.isVisible()) { await menuBtn.click(); await page.waitForTimeout(300); check('mobile: menu opens', await page.locator('#siteMenu.is-open').count() === 1); await shot(page, 'mobile-menu-open', false); await page.keyboard.press('Escape'); }
    }
    await ctx.close();
  }

  console.log('\n# Responsive directory controls and mobile reachability');
  for (const width of [320, 375, 390, 430, 639, 768, 1024, 1440]) {
    const { ctx, page } = await newPage({ width, height: 844 }, { mobile: width < 640 });
    await page.goto(P + '/');
    await page.waitForSelector('#refCards .ref-card');
    check(`responsive ${width}px: no overflow`, await noOverflow(page));
    const layout = await page.evaluate(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect();
      const card = box('#refCards .ref-card');
      const controls = box('.ref-controls');
      const heading = box('#refDirectory');
      const rows = [...document.querySelectorAll('.ref-seg button, #refRandom')].map(e => e.getBoundingClientRect());
      return {
        fits: card.left >= 0 && card.right <= innerWidth + 1 && controls.right <= innerWidth + 1,
        touchTargets: rows.every(b => b.height >= 44),
        directoryTop: heading.top,
        mobileNav: getComputedStyle(document.querySelector('#mobileBottomNav')).display !== 'none'
      };
    });
    check(`responsive ${width}px: directory fits viewport and controls are at least 44px tall`, layout.fits && layout.touchTargets, layout);
    if (width < 640) {
      check(`responsive ${width}px: mobile navigation and directory reachable near first viewport`, layout.mobileNav && layout.directoryTop < 950, layout);
    }
    await ctx.close();
  }

  console.log('\n# Worker copy: security headers and signed-out redirects');
  {
    const { ctx, page } = await newPage(DESKTOP);
    const res = await page.goto(W + '/');
    const h = res.headers();
    check('Worker pages send CSP with frame-ancestors none', /frame-ancestors 'none'/.test(h['content-security-policy'] || '') && h['x-frame-options'] === 'DENY');
    check('Worker account pages are never cached', /no-store/.test((await ctx.request.get(W + '/dashboard')).headers()['cache-control'] || ''));
    await page.goto(W + '/dashboard');
    await page.waitForURL(u => u.pathname === '/signin');
    check('dashboard signed out: sent to sign-in, returning to /dashboard', page.url() === `${W}/signin?returnTo=%2Fdashboard`, page.url());
    await page.goto(W + '/admin');
    await page.waitForURL(u => u.pathname === '/signin');
    check('admin signed out: sent to sign-in', page.url().startsWith(`${W}/signin`));
    await page.goto(W + '/signin?error=suspended');
    check('sign-in errors are explained, and removed from the address bar', /suspended/i.test(await text(page, '#signinError')) && !page.url().includes('error='));
    await shot(page, 'desktop-signin-error', false);
    await ctx.close();
  }

  console.log('\n# Session: HttpOnly cookie, persistence, sign-out, sign-out everywhere');
  {
    const { ctx, page } = await newPage(DESKTOP, { as: IDS.owner, to: '/dashboard' });
    await page.waitForSelector('#dashListing [data-act]');
    const cookie = (await ctx.cookies(W)).find(c => c.name === 'rc_session');
    check('session is an HttpOnly, SameSite=Lax cookie', !!cookie && cookie.httpOnly && cookie.sameSite === 'Lax');
    check('scripts cannot read the session', !(await page.evaluate(() => document.cookie)).includes('rc_session') && await page.evaluate(() => localStorage.length + sessionStorage.length) === 0);
    await page.reload();
    await page.waitForSelector('#dashListing [data-act]');
    check('session persists across reloads', (await text(page, '#dashEmail')).includes('owner@example.com'));
    const tab2 = await ctx.newPage();
    await tab2.goto(W + '/');
    await tab2.waitForSelector('#headerAccount:not(.hidden)');
    check('…and across tabs (header shows the account)', (await text(tab2, '#accountName')).includes('Jordan P.'));
    await tab2.close();
    const other = await newPage(DESKTOP, { as: IDS.owner, to: '/dashboard' });
    await other.page.waitForSelector('#dashListing [data-act]');
    await page.locator('#dashSignOutAll').click();
    await page.locator('#confirmGo').click();
    await page.waitForURL(u => u.pathname === '/');
    check('sign out everywhere: this browser is signed out', !(await ctx.cookies(W)).some(c => c.name === 'rc_session'));
    await other.page.goto(W + '/dashboard');
    await other.page.waitForURL(u => u.pathname === '/signin');
    check('sign out everywhere: the other device is signed out too', other.page.url().startsWith(`${W}/signin`));
    await other.ctx.close();
    const again = await newPage(DESKTOP, { as: IDS.owner, to: '/' });
    await again.page.waitForSelector('#headerAccount:not(.hidden)');
    await again.page.locator('#accountBtn').click();
    await again.page.locator('#accountSignOut').click();
    await again.page.waitForURL(u => u.pathname === '/');
    await again.page.waitForSelector('#headerSignIn:not(.hidden)');
    check('sign out from the account menu', !(await again.ctx.cookies(W)).some(c => c.name === 'rc_session'));
    await again.ctx.close();
    await ctx.close();
  }

  console.log('\n# Owner dashboard: edit, pause, limit, rewards, replace, delete');
  {
    const { ctx, page } = await newPage(DESKTOP, { as: IDS.owner, to: '/dashboard' });
    await page.waitForSelector('#dashListing [data-act]');
    await settle(page);
    check('dashboard: shows own listing', (await text(page, '#dashListing')).includes('ride.example-robotaxi.test'));
    await shot(page, 'desktop-dashboard');
    await page.locator('[data-act="pause"]').click();
    await page.waitForSelector('[data-act="resume"]');
    check('pause works', (await text(page, '#dashChip')).toLowerCase().includes('paused'));
    await page.locator('[data-act="resume"]').click();
    await page.waitForSelector('[data-act="pause"]');
    check('resume works', !(await text(page, '#dashChip')).toLowerCase().includes('paused'));
    await page.locator('[data-act="limit"]').click();
    await page.waitForFunction(() => document.querySelector('[data-act="limit"]').getAttribute('aria-checked') === 'true');
    await page.locator('[data-act="limit"]').click();
    await page.waitForFunction(() => document.querySelector('[data-act="limit"]').getAttribute('aria-checked') === 'false');
    check('monthly limit toggles on and off', true);
    await page.locator('#rewardsPlus').click();
    await page.waitForFunction(() => document.querySelector('#rewardsCount').innerText.trim().startsWith('1 /'), null, { timeout: 10000 }).catch(() => {});
    check('self-reported rewards counter', (await text(page, '#rewardsCount')).trim().startsWith('1 /'));

    await page.locator('[data-act="edit"]').click();
    await page.waitForSelector('#linkDialog[open]');
    await page.fill('#linkInput', 'javascript:alert(1)');
    await page.locator('#linkSubmit').click();
    await page.waitForSelector('#linkError:not(.hidden)');
    check('edit: an invalid link is refused with a message', (await text(page, '#linkError')).length > 5);
    await page.fill('#linkInput', `https://${TEST_RULE}/RIDER100`);
    await page.locator('#linkSubmit').click();
    // The previous error is still on screen; wait for the new one.
    await page.waitForFunction(() => /already|listed|duplicate/i.test(document.querySelector('#linkError').innerText), null, { timeout: 10000 }).catch(() => {});
    check('edit: another account\'s link is refused as a duplicate', /already|listed|duplicate/i.test(await text(page, '#linkError')), await text(page, '#linkError'));
    await page.fill('#linkInput', `https://${TEST_RULE}/JORDAN43`);
    await page.locator('#linkSubmit').click();
    await page.waitForSelector('#linkDialog', { state: 'hidden' });
    check('edit: the link changes on the same listing', (await db(`SELECT link FROM referral_listings WHERE user_id = ? AND status = 'active'`, IDS.owner)).link.endsWith('/JORDAN43'));

    await page.locator('[data-act="replace"]').click();
    await page.waitForSelector('#linkDialog[open]');
    check('replace: dialog explains it', /REPLACE/.test(await text(page, '#linkDialogTitle')));
    await page.fill('#linkInput', `https://${TEST_RULE}/JORDAN44`);
    await page.locator('#linkSubmit').click();
    await page.waitForSelector('#linkDialog', { state: 'hidden' });
    const rows = await srv.DB.prepare(`SELECT link, status FROM referral_listings WHERE user_id = ? ORDER BY created_at`).bind(IDS.owner).all();
    check('replace: old listing ends, new one is live', rows.results.some(r => r.status === 'replaced') && rows.results.some(r => r.status === 'active' && r.link.endsWith('/JORDAN44')), rows.results);

    await page.locator('[data-act="delete"]').click();
    await page.waitForSelector('#confirmDialog[open]');
    check('delete: confirm says it still uses up the month', /counts as this month/i.test(await text(page, '#confirmBody')));
    await page.locator('#confirmGo').click();
    await until(async () => !(await db(`SELECT 1 AS x FROM referral_listings WHERE user_id = ? AND status = 'active'`, IDS.owner)));
    check('delete: listing leaves the directory', !(await db(`SELECT 1 AS x FROM referral_listings WHERE user_id = ? AND status = 'active'`, IDS.owner)));
    await page.goto(W + '/submit');
    await page.waitForFunction(() => /already posted|one listing a month/i.test(document.querySelector('#submitBody').innerText), null, { timeout: 10000 }).catch(() => {});
    check('one listing per month: posting again is explained, not allowed', /already posted|one listing a month/i.test(await text(page, '#submitBody')), await text(page, '#submitBody'));

    await page.goto(W + '/admin');
    await page.waitForURL(u => u.pathname === '/dashboard');
    check('admin as non-admin: redirected to the dashboard', true);
    const mob = await newPage(MOBILE, { as: IDS.owner, mobile: true, to: '/dashboard' });
    await mob.page.waitForSelector('#dashListing');
    await settle(mob.page);
    check('mobile dashboard: no horizontal overflow', await noOverflow(mob.page));
    await shot(mob.page, 'mobile-dashboard');
    await mob.ctx.close();
    await ctx.close();
  }

  console.log('\n# New user posts (automatic publishing, validation, duplicates), then reports');
  {
    const { ctx, page } = await newPage(DESKTOP, { as: IDS.fresh, to: '/submit' });
    await page.waitForSelector('#submitForm:not(.hidden)');
    await shot(page, 'desktop-submit-signed-in');
    await page.fill('#submitLink', 'https://tesla.com/referral/someone');
    await page.locator('#submitConfirm').check();
    await page.locator('#submitBtn').click();
    await page.waitForSelector('#submitError:not(.hidden)');
    check('Tesla vehicle referral link refused', /vehicle/i.test(await text(page, '#submitError')));
    await page.fill('#submitLink', 'http://ride.example-robotaxi.test/r/PLAIN');
    await page.locator('#submitBtn').click();
    await page.waitForFunction(() => !/vehicle/i.test(document.querySelector('#submitError').innerText));
    check('plain http refused', !(await text(page, '#submitError')).match(/vehicle/i) && (await text(page, '#submitError')).length > 5);
    await page.fill('#submitLink', `https://${TEST_RULE}/RIDER101`);
    await page.locator('#submitBtn').click();
    await page.waitForFunction(() => /already/i.test(document.querySelector('#submitError').innerText), null, { timeout: 4000 }).catch(() => {});
    check('duplicate of a listed link refused', /already/i.test(await text(page, '#submitError')), await text(page, '#submitError'));
    await page.fill('#submitLink', `https://${TEST_RULE}/NEWRIDER?utm_source=x&ref=keep`);
    await page.locator('#submitBtn').click();
    await page.waitForFunction(() => document.querySelector('#submitForm').classList.contains('hidden'), null, { timeout: 5000 }).catch(() => {});
    const row = await db(`SELECT link, status FROM referral_listings WHERE user_id = ?`, IDS.fresh);
    check('published at once (no approval), tracking tags dropped, parameters kept', row && row.status === 'active' && row.link === `https://${TEST_RULE}/NEWRIDER?ref=keep`, row);
    await shot(page, 'desktop-submit-success');
    await page.goto(W + '/referrals');
    await page.waitForSelector('#refCards .ref-card');
    check('the new listing is in the public directory', (await (await ctx.request.get(`${W}/api/referrals?sort=newest`)).json()).referrals.some(r => r.link === row.link));

    const target = (await db(`SELECT id FROM referral_listings WHERE link LIKE '%RIDER102'`)).id;
    await page.goto(`${W}/referrals?report=${target}`);
    await page.waitForSelector('#refReportDialog[open]');
    check('arriving with ?report= opens the report dialog (the public copy\'s Report path)', !page.url().includes('report='));
    await shot(page, 'desktop-report-dialog', false);
    await page.locator('#refReportSubmit').click();
    check('report: a reason is required', /reason/i.test(await text(page, '#refReportError')));
    await page.locator('input[name="reason"][value="not_working"]').check();
    await page.locator('#refReportSubmit').click();
    await page.waitForSelector('#refReportDialog', { state: 'hidden' });
    check('report: submitted', (await db(`SELECT COUNT(*) AS n FROM referral_reports WHERE listing_id = ?`, target)).n === 1);
    await ctx.close();
  }

  console.log('\n# Admin moderation');
  {
    const { ctx, page } = await newPage(DESKTOP, { as: IDS.admin, to: '/admin' });
    await page.waitForSelector('#ovStats *');
    await settle(page);
    check('overview loads', (await text(page, '#ovStats')).length > 0);
    await shot(page, 'desktop-admin-overview');
    await page.locator('#t-reports').click();
    await page.waitForSelector('#reportsList [data-a="remove"]');
    check('reported listing is in the queue', (await text(page, '#reportsList')).toLowerCase().includes('not working'));
    await shot(page, 'desktop-admin-reports');
    await page.locator('#reportsList [data-a="remove"]').first().click();
    await page.waitForSelector('#reasonDialog[open]');
    await page.locator('#reasonGo').click();
    check('remove needs a reason', !(await page.locator('#reasonError').isHidden()));
    await page.fill('#reasonInput', 'Link does not work');
    await page.locator('#reasonGo').click();
    await page.waitForSelector('#reasonDialog', { state: 'hidden' });
    check('removed: gone from the directory', (await db(`SELECT status FROM referral_listings WHERE link LIKE '%RIDER102'`)).status === 'removed');

    const victim = await newPage(DESKTOP, { as: IDS.fresh, to: '/dashboard' });
    await victim.page.waitForSelector('#dashListing');
    await page.locator('#t-users').click();
    await page.waitForSelector('#usersList [data-a="suspend"]');
    await page.fill('#userSearch', 'fresh@');
    await page.waitForFunction(() => { const t = document.querySelector('#usersList').innerText; return t.includes('fresh@example.com') && !t.includes('owner@example.com'); }, null, { timeout: 10000 });
    await page.locator('#usersList [data-a="suspend"]').first().click();
    await page.fill('#reasonInput', 'Testing suspension');
    await page.locator('#reasonGo').click();
    await page.waitForSelector('#reasonDialog', { state: 'hidden' });
    check('suspend: account marked suspended', (await db(`SELECT status FROM users WHERE id = ?`, IDS.fresh)).status === 'suspended');
    await victim.page.reload();
    await victim.page.waitForURL(u => u.pathname === '/signin');
    check('suspend: the suspended user is signed out everywhere', victim.page.url().startsWith(`${W}/signin`));
    await victim.ctx.close();

    await page.locator('#t-settings').click();
    await page.waitForSelector('#settingsForm input');
    await page.waitForTimeout(400);
    await shot(page, 'desktop-admin-settings');
    await page.locator('#t-audit').click();
    await page.waitForFunction(() => /removed|suspended/i.test(document.querySelector('#auditList').innerText), null, { timeout: 10000 }).catch(() => {});
    check('audit log records the moderation', /removed|suspended/i.test(await text(page, '#auditList')));
    const mob = await newPage(MOBILE, { as: IDS.admin, mobile: true, to: '/admin' });
    await mob.page.waitForSelector('#ovStats *');
    check('mobile admin: no horizontal overflow', await noOverflow(mob.page));
    await shot(mob.page, 'mobile-admin');
    await mob.ctx.close();
    await ctx.close();
  }

  console.log('\n# Account deletion');
  {
    const { ctx, page } = await newPage(DESKTOP, { as: IDS.spare, to: '/dashboard' });
    await page.waitForSelector('#dashDeleteAccount');
    await settle(page);
    await page.locator('#dashDeleteAccount').click();
    await page.waitForSelector('#confirmDialog[open]');
    await page.locator('#confirmGo').click();
    await page.waitForURL(u => u.pathname === '/' && u.search.includes('account=deleted'));
    check('delete account: the account is gone', !(await db(`SELECT 1 AS x FROM users WHERE id = ?`, IDS.spare)));
    check('delete account: the session cookie is cleared', !(await ctx.cookies(W)).some(c => c.name === 'rc_session'));
    await ctx.close();
  }

  console.log('\n# Error and loading states');
  {
    const { ctx, page } = await newPage(DESKTOP, { as: IDS.admin, to: '/' });
    srv.faults.push({ path: /^\/api\/referrals$/, status: 500 });
    await page.goto(W + '/referrals');
    await page.waitForSelector('#refRetry');
    check('directory: a server error shows a message and a retry button', /Couldn.t load referrals/.test(await text(page, '#refEmpty')));
    await shot(page, 'desktop-directory-error', false);
    srv.faults.length = 0;
    await page.locator('#refRetry').click();
    await page.waitForSelector('#refCards .ref-card');
    check('directory: retry recovers', await page.locator('#refCards .ref-card').count() > 0);
    srv.faults.push({ path: /^\/api\/me$/, status: 503 });
    await page.goto(W + '/dashboard');
    await page.waitForSelector('#dashRetry');
    check('dashboard: a server error shows a message and a retry button', (await text(page, '.dash-error')).length > 10);
    await shot(page, 'desktop-dashboard-error', false);
    srv.faults.length = 0;
    await page.locator('#dashRetry').click();
    await page.waitForSelector('#dashListing [data-act], #dashListing a');
    check('dashboard: retry recovers', !(await page.locator('.dash-error').count()));
    await ctx.route('**/api/**', r => r.abort());
    await page.goto(W + '/referrals');
    await page.waitForSelector('#refRetry');
    check('offline: the directory says so instead of spinning', true);
    await ctx.unroute('**/api/**');
    expected.push(/status of 50[03]/, /ERR_FAILED/);
    await ctx.close();
  }

  console.log('\n# Turnstile with Cloudflare\'s test keys (needs network access to challenges.cloudflare.com)');
  for (const mode of ['pass', 'fail']) {
    const ts = await startServer({ port: mode === 'pass' ? 8794 : 8796, listings: 0, turnstile: mode });
    extra.push(ts);
    const ctx = await browser.newContext({ viewport: DESKTOP });
    const page = await ctx.newPage();
    await page.goto(`${ts.workerOrigin}/__test/login?as=${IDS.fresh}&to=%2Fsubmit`);
    await page.waitForSelector('#submitForm:not(.hidden)');
    // The widget's iframe sits in a closed shadow root; its response field shows it solved.
    const loaded = await page.waitForFunction(() => (document.querySelector('#submitTurnstile input[name="cf-turnstile-response"]') || {}).value, null, { timeout: 15000 }).then(() => true).catch(() => false);
    if (!loaded) { check(`turnstile ${mode}: widget could not load (no network?) — skipped`, true); await ctx.close(); continue; }
    await page.fill('#submitLink', `https://${TEST_RULE}/TSCHECK${mode}`);
    await page.locator('#submitConfirm').check();
    await page.locator('#submitBtn').click();
    if (mode === 'pass') await until(() => ts.DB.prepare(`SELECT 1 FROM referral_listings WHERE user_id = ?`).bind(IDS.fresh).first());
    else await page.waitForFunction(() => document.querySelector('#submitError').innerText.trim().length > 0, null, { timeout: 10000 }).catch(() => {});
    const listed = await ts.DB.prepare(`SELECT status FROM referral_listings WHERE user_id = ?`).bind(IDS.fresh).first();
    if (mode === 'pass') check('turnstile pass: the widget renders and the server verifies it', listed && listed.status === 'active');
    else check('turnstile fail: the server refuses the post with a clear message', !listed && /verification|robot|human|again/i.test(await text(page, '#submitError')), await text(page, '#submitError'));
    if (mode === 'pass') await shot(page, 'desktop-submit-turnstile', false);
    await ctx.close();
  }

  console.log('\n# Closed submissions (the production setting)');
  {
    const closed = await startServer({ port: 8792, open: false, listings: 0 });
    extra.push(closed);
    const ctx = await browser.newContext({ viewport: DESKTOP });
    const page = await ctx.newPage();
    page.on('pageerror', e => problems.push(`${page.url()} :: ${e.message}`));
    await page.goto(closed.origin + '/');
    await settle(page);
    check('closed: empty directory message, no fake listings', !(await page.locator('#refEmpty').isHidden()));
    check('closed: homepage accurately labels community posting status', (await text(page, '#refStatusLabel')) === 'SUBMISSIONS NOT OPEN YET');
    check('closed: directory shows a server-provided reset date', /Directory resets .+12:00 AM CT/.test(await text(page, '#refCycle')));
    check('closed: no launch-pending wording', !/awaiting official launch|coming soon|TBD/i.test(await text(page, 'body')));
    await shot(page, 'desktop-home-empty-closed');
    await page.goto(`${closed.workerOrigin}/__test/login?as=${IDS.fresh}&to=%2Fsubmit`);
    await page.waitForFunction(() => /isn't open yet/.test(document.querySelector('#submitBody').innerText), null, { timeout: 10000 }).catch(() => {});
    check('closed: submit page explains posting is not open yet', /isn't open yet/.test(await text(page, '#submitBody')));
    await shot(page, 'desktop-submit-closed');
    const api = await ctx.request.post(`${closed.workerOrigin}/api/me/listing`, { headers: { Origin: closed.workerOrigin, 'Content-Type': 'application/json' }, data: { link: `https://${TEST_RULE}/SNEAKY` } });
    check('closed: the API refuses a post even if the page is bypassed', api.status() === 403 && (await api.json()).error === 'submissions_closed');
    await ctx.close();
  }

  console.log('\n# Buttons keep their own styles everywhere');
  {
    const { ctx, page } = await newPage(DESKTOP);
    for (const path of ['', 'how-it-works', 'faq', 'no-such-page']) {
      await page.goto(P + '/' + path);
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
  // Expected noise: the 404 page's own status, the fake referral host not
  // resolving, and errors the fault-injection tests cause on purpose.
  const relevant = problems.filter(p => !(/status of 404/.test(p) && p.includes('no-such-page')) && !/ERR_NAME_NOT_RESOLVED|chrome-error/.test(p) && !expected.some(r => r.test(p)) && !/challenges\.cloudflare\.com|turnstile|Private Access Token/i.test(p));
  check('no console errors, page errors or CSP violations', relevant.length === 0, relevant.slice(0, 8));
  await browser.close();
  await srv.close();
  for (const s of extra) await s.close();
  console.log(`\nScreenshots: ${SHOTS}`);
  t.finish();
}
