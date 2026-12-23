// Robotaxi Codes API, end to end through the Worker over the real migration
// (node:sqlite). Fictional links on a test domain only. Run: node tests/api.test.mjs
import { makeEnv, makeCheck, uid, ORIGIN, FRONTEND, FRONT_ORIGIN } from './helpers/env.mjs';
import { normalizeLink, normalizeSettings, validateSettings, ruleMatches, DEFAULT_BLOCKED, submissionGates } from '../worker/settings.js';
import { monthOf } from '../worker/http.js';
import { referralPage, PAGE, maskLink } from '../worker/referrals.js';
import { sanitizeReturnPath, defaultDisplayName, rankFor, createSession } from '../worker/auth.js';

const t = makeCheck();
const { check } = t;
const [A, B, C, D, ADMIN] = [uid(1), uid(2), uid(3), uid(4), uid(9)];
const { env, d1, call, cookies } = await makeEnv({ users: [A, B, C, D], admins: [ADMIN] });
const L = s => `https://ride.example-robotaxi.test/r/${s}`;
const OPEN = { status: 'live', reward_amount: 10, monthly_limit: 15, monthly_max: 150, submissions_enabled: true, terms_verified: true,
  allowed_link_rules: ['ride.example-robotaxi.test/r'], blocked_link_rules: DEFAULT_BLOCKED, stale_after_days: 60 };
const setSettings = s => call('PUT', '/api/admin/settings', { as: ADMIN, body: s });
const count = (q, ...a) => d1.query(q, ...a)[0].n;

console.log('1. Seeded program: open, temporary link template, $10 / 15 / $150');
{
  const p = await call('GET', '/api/program');
  const pr = p.json.program;
  check('status live with $10 / 15 / $150', p.status === 200 && pr.status === 'live' && pr.reward_amount === 10 && pr.monthly_limit === 15 && pr.monthly_max === 150);
  check('no invented new-rider reward', pr.new_rider_reward === null);
  check('public publishing closed in the seed (owner decision)', pr.submissions_open === false);
  check('seeded link format is the temporary template', pr.link_format === 'https://tesla.com/robotaxi/{code}' && pr.link_example === 'https://tesla.com/robotaxi/YOURCODE');
  check('cycle: America/Chicago month and next reset', p.json.cycle.time_zone === 'America/Chicago' && p.json.cycle.month === monthOf() && Date.parse(p.json.cycle.resets_at) > Date.now());
  check('real counts, zero to start', p.json.stats.active === 0 && p.json.stats.contributors === 0);
  check('publicly cacheable', /public/.test(p.headers.get('Cache-Control')));
  const raw = JSON.parse(d1.query(`SELECT value FROM settings WHERE key='program'`)[0].value);
  const s = normalizeSettings(raw);
  check('seed: submissions off, Tesla terms not verified, template set', s.submissions_enabled === false && s.terms_verified === false && JSON.stringify(submissionGates(s, { ENVIRONMENT: 'production' })) === '["submissions_disabled","terms_not_verified","turnstile_not_configured"]');
  check('production also needs the Turnstile secret once opened', JSON.stringify(submissionGates({ ...s, submissions_enabled: true, terms_verified: true }, { ENVIRONMENT: 'production' })) === '["turnstile_not_configured"]');
  check('template: a bare code becomes the full link', normalizeLink('JOE123', s).value === 'https://tesla.com/robotaxi/JOE123');
  check('template: a pasted link is normalized (www, tracking, case of the path)', normalizeLink('https://www.tesla.com/Robotaxi/JOE123/?utm_source=x', s).value === 'https://tesla.com/robotaxi/JOE123');
  check('template: other shapes refused', normalizeLink('https://tesla.com/robotaxi/a/b', s).error === 'link_not_official' && normalizeLink('https://evil.test/robotaxi/JOE123', s).error === 'link_not_official');
  check('template: bad codes refused', normalizeLink('x', s).error === 'invalid_code' && normalizeLink('https://tesla.com/robotaxi/a', s).error === 'invalid_code');
  check('template: vehicle referral links still refused', normalizeLink('https://tesla.com/referral/JOE123', s).error === 'vehicle_referral_link' && normalizeLink('https://tesla.com/robotaxi/referral', s).error === 'vehicle_referral_link');
  check('template must keep {code} in one whole path segment', !validateSettings({ referral_url_template: 'https://{code}.tesla.com/' }).settings && !validateSettings({ referral_url_template: 'https://tesla.com/r?c={code}' }).settings && !!validateSettings({ referral_url_template: 'https://tesla.com/robotaxi/{code}' }).settings);
  d1.exec(`UPDATE settings SET value = '${JSON.stringify({ ...raw, submissions_enabled: false }).replace(/'/g, "''")}' WHERE key = 'program'`);
  const r = await call('POST', '/api/me/listing', { as: A, body: { link: 'ALICE1' } });
  check('publishing refused while closed', r.status === 403 && r.json.error === 'submissions_closed');
}

console.log('2. Link validation');
{
  const s = normalizeSettings(OPEN);
  const v = x => normalizeLink(x, s);
  check('Tesla vehicle referral (tesla.com/referral?code=) refused', v('https://www.tesla.com/referral?code=jane12345').error === 'vehicle_referral_link');
  check('Tesla vehicle referral (tesla.com/referral/name) refused', v('https://tesla.com/referral/jane12345').error === 'vehicle_referral_link');
  check('localized vehicle referral refused', v('https://www.tesla.com/en_au/referral/jane1').error === 'vehicle_referral_link');
  check('ts.la short referral refused', v('https://ts.la/jane12345').error === 'vehicle_referral_link');
  check('vehicle formats refused even before any allow rule', normalizeLink('https://ts.la/x1', normalizeSettings({})).error === 'vehicle_referral_link');
  check('nothing accepted until a format is confirmed', normalizeLink(L('X1'), normalizeSettings({})).error === 'link_format_not_confirmed');
  check('http refused', v('http://ride.example-robotaxi.test/r/A1').error === 'invalid_link');
  check('credentials refused', v('https://u:p@ride.example-robotaxi.test/r/A1').error === 'invalid_link');
  check('other port refused', v('https://ride.example-robotaxi.test:8443/r/A1').error === 'invalid_link');
  check('javascript: refused', v('javascript:alert(1)').error === 'invalid_link');
  check('lookalike domain refused', v('https://ride.example-robotaxi.test.evil.test/r/A1').error === 'link_not_official');
  check('right domain, wrong path refused', v('https://ride.example-robotaxi.test/login?next=/r/A1').error === 'link_not_official');
  const ok = v(L('A1?ref=xyz&utm_source=tw'));
  check('official link accepted, tracking dropped, referral params kept', ok.value === L('A1') + '?ref=xyz', ok);
  check('subdomain of an allowed host accepted', !v('https://www.ride.example-robotaxi.test/r/A1').error);
  check('rule matcher: * is one segment', ruleMatches('tesla.com/*/referral', 'www.tesla.com', '/en_us/referral/x') && !ruleMatches('tesla.com/*/referral', 'tesla.com', '/referral'));
  check('masked preview hides the code', maskLink(L('ALICE12345')) === 'ride.example-robotaxi.test/r/AL•••45');
}

console.log('3. Admin opens submissions (staging-style)');
{
  const no = await call('PUT', '/api/admin/settings', { as: A, body: OPEN });
  check('non-admin cannot change settings', no.status === 403);
  const badRule = await setSettings({ ...OPEN, allowed_link_rules: ['not a domain'] });
  check('invalid rule rejected, not dropped', badRule.status === 400 && badRule.json.error === 'invalid_allowed_link_rules');
  const r = await setSettings(OPEN);
  check('settings saved, gates clear', r.status === 200 && r.json.closed_because.length === 0);
  check('settings change audited', count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'settings_updated'`) === 1);
  check('program now open', (await call('GET', '/api/program')).json.program.submissions_open === true);
}

console.log('4. Publishing');
{
  const anon = await call('POST', '/api/me/listing', { body: { link: L('NOPE1') } });
  check('signed-out publish refused', anon.status === 401);
  const veh = await call('POST', '/api/me/listing', { as: A, body: { link: 'https://www.tesla.com/referral/alice1' } });
  check('vehicle link refused with a clear error', veh.status === 400 && veh.json.error === 'vehicle_referral_link');
  const r = await call('POST', '/api/me/listing', { as: A, body: { link: L('ALICE1') } });
  check('published', r.status === 201 && r.json.listing.status === 'active' && r.json.listing.visible === true, r.json);
  const again = await call('POST', '/api/me/listing', { as: A, body: { link: L('ALICE2') } });
  check('one listing per account per month', again.status === 409 && again.json.error === 'monthly_listing_used');
  const dup = await call('POST', '/api/me/listing', { as: B, body: { link: L('ALICE1') + '?utm_medium=x' } });
  check('duplicate link refused across accounts (after normalizing)', dup.status === 409 && dup.json.error === 'duplicate_link');
  const dupCase = await call('POST', '/api/me/listing', { as: B, body: { link: 'https://RIDE.example-robotaxi.test/r/alice1' } });
  check('case variant is a duplicate too', dupCase.status === 409);
  check('B publishes its own', (await call('POST', '/api/me/listing', { as: B, body: { link: L('BOB1') } })).status === 201);
  check('C publishes its own', (await call('POST', '/api/me/listing', { as: C, body: { link: L('CAROL1') } })).status === 201);
  const cross = await call('POST', '/api/me/listing', { as: A, body: { link: L('X9') }, origin: 'https://evil.test' });
  check('cross-site write refused (CSRF)', cross.status === 403 && cross.json.error === 'cross_site_request');
  const noOrigin = await call('POST', '/api/me/listing', { as: A, body: { link: L('X9') }, origin: null });
  check('write without Origin refused', noOrigin.status === 403);
  check('DB enforces one listing per user per month', (() => { try { d1.exec(`INSERT INTO referral_listings (id, user_id, link, link_norm, cycle_month, status, rank_key, since_at) VALUES ('${uid(100)}', '${A}', 'x', 'x', '${monthOf()}', 'deleted', 1, 'x')`); return false; } catch (e) { return /UNIQUE/.test(e.message); } })());
  check('listings go live with no approval step', d1.query(`SELECT COUNT(*) AS n FROM referral_listings WHERE status = 'active' AND cycle_month = ?`, monthOf())[0].n === 3);
}

console.log('5. Directory, privacy and opening');
{
  const list = await call('GET', '/api/referrals');
  const refs = list.json.referrals;
  check('three listings, publicly cacheable', refs.length === 3 && /public/.test(list.headers.get('Cache-Control')));
  check('no user ids or emails in public output', !/@example\.com/.test(list.text) && !list.text.includes(A) && !list.text.includes('user_id'));
  check('card fields: name, link, preview, dates, status', refs.every(r => r.contributor.name && r.link && r.preview && r.listed_on && r.confirmed_on && r.status === 'available'));
  await call('PATCH', '/api/me/profile', { as: A, body: { anonymous: true } });
  const anonList = await call('GET', '/api/referrals');
  const a = anonList.json.referrals.find(r => r.link === L('ALICE1'));
  check('anonymous posting hides name and picture', a.contributor.anonymous === true && a.contributor.name === 'Anonymous' && a.contributor.avatar_url === null);
  check('display name refuses URLs', (await call('PATCH', '/api/me/profile', { as: B, body: { display_name: 'visit www.spam.com' } })).json.error === 'invalid_display_name');
  const go = await call('GET', `/go/${a.id}`);
  check('/go redirects to the exact stored link', go.status === 302 && go.headers.get('Location') === L('ALICE1'));
  const one = await call('GET', `/api/referrals/${a.id}`);
  check('single listing readable', one.status === 200 && one.json.referral.link === L('ALICE1'));
  const rnd = await call('GET', '/api/referrals/random');
  check('random returns an eligible listing', rnd.status === 200 && refs.some(r => r.id === rnd.json.referral.id));
  const seen = new Set();
  for (let i = 0; i < 60; i++) seen.add((await call('GET', '/api/referrals/random')).json.referral.id);
  check('random reaches every listing', seen.size === 3);
}

console.log('6. Owner controls: edit, pause, limit, confirm, delete');
{
  const before = d1.query(`SELECT id, rank_key, since_at, created_at FROM referral_listings WHERE user_id = ? AND status = 'active'`, B)[0];
  const e = await call('PUT', '/api/me/listing', { as: B, body: { link: L('BOB2') } });
  const afterEdit = d1.query(`SELECT id, rank_key, since_at, link FROM referral_listings WHERE user_id = ? AND status = 'active'`, B)[0];
  check('edit changes the link on the same listing', e.status === 200 && afterEdit.id === before.id && afterEdit.link === L('BOB2'));
  check('edit never moves rotation slot or Newest position', afterEdit.rank_key === before.rank_key && afterEdit.since_at === before.since_at);
  const p = await call('POST', '/api/me/listing/pause', { as: B, body: {} });
  check('pause hides it', p.json.listing.status === 'paused' && p.json.listing.visible === false && !(await call('GET', '/api/referrals')).json.referrals.some(r => r.link === L('BOB2')));
  const go = await call('GET', `/go/${before.id}`);
  check('/go refuses a paused listing', go.status === 302 && go.headers.get('Location') === FRONTEND + 'referrals?unavailable=1');
  const dupWhilePaused = await call('POST', '/api/me/listing', { as: D, body: { link: L('BOB2') } });
  check('a paused link still blocks duplicates', dupWhilePaused.status === 409);
  check('resume shows it again', (await call('POST', '/api/me/listing/resume', { as: B, body: {} })).json.listing.visible === true);
  const lim = await call('POST', '/api/me/listing/limit', { as: B, body: { reached: true } });
  check('monthly limit reached hides it this month', lim.json.listing.limit_reached === true && lim.json.listing.visible === false);
  check('…and clears', (await call('POST', '/api/me/listing/limit', { as: B, body: { reached: false } })).json.listing.visible === true);
  d1.exec(`UPDATE referral_listings SET confirmed_at = '2020-01-01 00:00:00' WHERE user_id = '${B}' AND status = 'active'`);
  const me = await call('GET', '/api/me', { as: B });
  check('a listing not confirmed in 60 days leaves the directory', me.json.listing.stale === true && me.json.listing.visible === false);
  const conf = await call('POST', '/api/me/listing/confirm', { as: B, body: {} });
  check('confirming brings it back', conf.json.listing.stale === false && conf.json.listing.visible === true);
  const rep = await call('POST', '/api/me/listing/replace', { as: B, body: { link: L('BOB3') } });
  const bRows = d1.query(`SELECT status, ended_reason, rank_key, since_at, cycle_month FROM referral_listings WHERE user_id = ? ORDER BY created_at`, B);
  check('replace ends the old listing and publishes a new one, live at once', rep.status === 201 && rep.json.listing.link === L('BOB3') && rep.json.listing.visible === true && bRows.some(r => r.status === 'replaced'), rep.json);
  check('replacement keeps the account\'s slot, Newest position and month', bRows.every(r => r.rank_key === before.rank_key && r.since_at === before.since_at && r.cycle_month === monthOf()));
  check('after replacing, it is still the one listing this month', (await call('POST', '/api/me/listing', { as: B, body: { link: L('BOB9') } })).json.error === 'monthly_listing_used');
  check('replace without a listing refused', (await call('POST', '/api/me/listing/replace', { as: D, body: { link: L('DAN1') } })).status === 404);
  const del = await call('DELETE', '/api/me/listing', { as: B });
  check('delete ends the listing', del.status === 200 && del.json.listing === null);
  const again = await call('POST', '/api/me/listing', { as: B, body: { link: L('BOB4') } });
  check('a deleted listing still uses up the month', again.status === 409 && again.json.error === 'monthly_listing_used' && !!again.json.resets_at);
  const meDel = await call('GET', '/api/me', { as: B });
  check('/api/me explains it', meDel.json.can_publish === false && meDel.json.cycle.published_this_month === true && meDel.json.cycle.this_month_status === 'deleted');
  const rw = await call('PUT', '/api/me/rewards', { as: B, body: { rewards: 4 } });
  const me2 = await call('GET', '/api/me', { as: B });
  check('self-reported rewards saved and labelled', rw.json.self_reported === true && me2.json.rewards.rewards === 4 && me2.json.rewards.self_reported === true);
  check('rewards out of range refused', (await call('PUT', '/api/me/rewards', { as: B, body: { rewards: -1 } })).status === 400);
}

console.log('7. Reports and moderation');
{
  const listing = d1.query(`SELECT id FROM referral_listings WHERE user_id = ? AND status = 'active'`, C)[0].id;
  check('signed-out report refused', (await call('POST', `/api/referrals/${listing}/report`, { body: { reason: 'spam' } })).status === 401);
  check('bad reason refused', (await call('POST', `/api/referrals/${listing}/report`, { as: A, body: { reason: 'meh' } })).status === 400);
  check('report accepted', (await call('POST', `/api/referrals/${listing}/report`, { as: A, body: { reason: 'not_working', details: 'Expired' } })).status === 201);
  check('one report per person', (await call('POST', `/api/referrals/${listing}/report`, { as: A, body: { reason: 'spam' } })).status === 409);
  check('cannot report own', (await call('POST', `/api/referrals/${listing}/report`, { as: C, body: { reason: 'spam' } })).json.error === 'cannot_report_own');
  check('non-admin blocked from admin API', (await call('GET', '/api/admin/listings', { as: A })).status === 403);
  const q = await call('GET', '/api/admin/listings?view=reported', { as: ADMIN });
  check('report appears in the queue', q.json.listings.length === 1 && q.json.listings[0].reports[0].reason === 'not_working');
  check('remove needs a reason', (await call('POST', `/api/admin/listings/${listing}`, { as: ADMIN, body: { action: 'remove' } })).json.error === 'reason_required');
  check('admin removes', (await call('POST', `/api/admin/listings/${listing}`, { as: ADMIN, body: { action: 'remove', reason: 'Not working' } })).status === 200);
  check('report resolved', count(`SELECT COUNT(*) AS n FROM referral_reports WHERE status = 'open'`) === 0);
  const repost = await call('POST', '/api/me/listing', { as: D, body: { link: L('CAROL1') } });
  check('a removed link cannot be relisted by anyone', repost.status === 409 && repost.json.error === 'link_removed_by_moderation');
  check('admin restores', (await call('POST', `/api/admin/listings/${listing}`, { as: ADMIN, body: { action: 'restore' } })).status === 200);
  const dis = await call('POST', `/api/admin/listings/${listing}`, { as: ADMIN, body: { action: 'disable', reason: 'Link stopped working' } });
  check('admin disables', dis.status === 200 && d1.query(`SELECT status FROM referral_listings WHERE id = ?`, listing)[0].status === 'disabled');
  d1.exec(`UPDATE referral_listings SET cycle_month = '2020-01' WHERE id = '${listing}'`);
  check('a past month\'s listing cannot be restored', (await call('POST', `/api/admin/listings/${listing}`, { as: ADMIN, body: { action: 'restore' } })).status === 409);
  check('moderation is audited', count(`SELECT COUNT(*) AS n FROM audit_log WHERE action IN ('listing_removed','listing_restored','listing_disabled')`) === 3);
}

console.log('8. Users: suspension and roles');
{
  check('admin cannot suspend self', (await call('POST', `/api/admin/users/${ADMIN}`, { as: ADMIN, body: { action: 'suspend', reason: 'x' } })).json.error === 'cannot_target_self');
  check('suspend needs a reason', (await call('POST', `/api/admin/users/${A}`, { as: ADMIN, body: { action: 'suspend' } })).status === 400);
  check('admin suspends A', (await call('POST', `/api/admin/users/${A}`, { as: ADMIN, body: { action: 'suspend', reason: 'Spam' } })).status === 200);
  check('suspended account\'s listing leaves the directory at once', !(await call('GET', '/api/referrals')).json.referrals.some(r => r.link === L('ALICE1')));
  check('suspension signs the account out everywhere', (await call('PATCH', '/api/me/profile', { as: A, body: { anonymous: false } })).status === 401);
  await new Promise(r => setTimeout(r, 3));
  cookies[A] = await createSession(env, A);   // a fresh session (sign-in itself is refused while suspended: auth.test)
  check('suspended account cannot write', (await call('PATCH', '/api/me/profile', { as: A, body: { anonymous: false } })).json.error === 'account_suspended');
  check('unsuspend', (await call('POST', `/api/admin/users/${A}`, { as: ADMIN, body: { action: 'unsuspend' } })).status === 200);
  check('grant admin', (await call('POST', `/api/admin/users/${D}`, { as: ADMIN, body: { action: 'grant_admin' } })).status === 200 && (await call('GET', '/api/admin/overview', { as: D })).status === 200);
  check('revoke admin', (await call('POST', `/api/admin/users/${D}`, { as: ADMIN, body: { action: 'revoke_admin' } })).status === 200 && (await call('GET', '/api/admin/overview', { as: D })).status === 403);
  const users = await call('GET', '/api/admin/users?q=example', { as: ADMIN });
  check('user search', users.status === 200 && users.json.users.length >= 4);
  const audit = await call('GET', `/api/admin/audit?user=${A}`, { as: ADMIN });
  check('audit history per user', audit.json.entries.some(e => e.action === 'user_suspended'));
  check('duplicates endpoint', (await call('GET', '/api/admin/duplicates', { as: ADMIN })).status === 200);
}

console.log('9. Hosting: same-origin writes, read-only CORS for the Pages copy, cookie sessions');
{
  const pre = await call('OPTIONS', '/api/program', { origin: FRONT_ORIGIN, headers: { 'Access-Control-Request-Method': 'GET' } });
  check('preflight from the Pages origin allowed for GET', pre.status === 204 && pre.headers.get('Access-Control-Allow-Origin') === FRONT_ORIGIN && pre.headers.get('Access-Control-Allow-Methods') === 'GET, HEAD');
  const prePost = await call('OPTIONS', '/api/me/listing', { origin: FRONT_ORIGIN, headers: { 'Access-Control-Request-Method': 'POST' } });
  check('preflight for a write is refused, even from the Pages origin', prePost.status === 403 && !prePost.headers.get('Access-Control-Allow-Origin'));
  const evilPre = await call('OPTIONS', '/api/program', { origin: 'https://evil.test', headers: { 'Access-Control-Request-Method': 'GET' } });
  check('preflight from any other origin refused', evilPre.status === 403 && !evilPre.headers.get('Access-Control-Allow-Origin'));
  const read = await call('GET', '/api/program', { origin: FRONT_ORIGIN });
  check('public reads name the Pages origin exactly (never *)', read.headers.get('Access-Control-Allow-Origin') === FRONT_ORIGIN && read.headers.get('Vary') === 'Origin');
  check('no credentialed CORS, ever', !read.headers.get('Access-Control-Allow-Credentials'));
  const evilRead = await call('GET', '/api/program', { origin: 'https://evil.test' });
  check('other origins get no CORS headers, so browsers block reading', !evilRead.headers.get('Access-Control-Allow-Origin'));
  const meFromPages = await call('GET', '/api/me', { as: A, origin: FRONT_ORIGIN });
  check('a signed-in response is never readable cross-origin', !meFromPages.headers.get('Access-Control-Allow-Origin') || meFromPages.status === 401 || !meFromPages.headers.get('Access-Control-Allow-Credentials'));
  check('a write from the Pages origin is refused', (await call('POST', '/api/me/listing/confirm', { as: A, body: {}, origin: FRONT_ORIGIN })).json.error === 'cross_site_request');
  check('a write from another origin is refused, even with a valid cookie', (await call('POST', '/api/me/listing/confirm', { as: A, body: {}, origin: 'https://evil.test' })).status === 403);
  check('a write without Origin is refused', (await call('POST', '/api/me/listing/confirm', { as: A, body: {}, origin: null })).status === 403);
  check('Sec-Fetch-Site cross-site is refused even with a matching Origin', (await call('POST', '/api/me/listing/confirm', { as: A, body: {}, headers: { 'Sec-Fetch-Site': 'same-site' } })).status === 403);
  check('a same-origin write with Sec-Fetch-Site works', (await call('POST', '/api/me/listing/confirm', { as: A, body: {}, headers: { 'Sec-Fetch-Site': 'same-origin' } })).status === 200);
  check('a form-encoded write is refused (JSON only)', (await call('POST', '/api/me/listing/confirm', { as: A, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status === 403);
  check('a bearer token is not a session (cookies only)', (await call('GET', '/api/me', { headers: { Authorization: `Bearer ${cookies[A]}` } })).status === 401);
  check('a session cookie without the __Host- prefix is ignored', (await call('GET', '/api/me', { headers: { Cookie: `rc_session=${cookies[A]}` } })).status === 401);
  check('a malformed session cookie is ignored', (await call('GET', '/api/me', { headers: { Cookie: '__Host-rc_session=%E0%A4%A' } })).status === 401);
  check('non-API paths are not handled by the Worker code (static assets serve them)', (await call('GET', '/dashboard')).status === 404);
  check('admin API still requires the admin role', (await call('GET', '/api/admin/overview', { as: A })).status === 403 && (await call('GET', '/api/admin/overview')).status === 401);
  const id = d1.query(`SELECT id FROM referral_listings WHERE user_id = ? AND status = 'active'`, A)[0].id;
  await setSettings({ ...OPEN, allowed_link_rules: ['other.example-robotaxi.test'] });
  const go = await call('GET', `/go/${id}`);
  check('/go re-checks the link against current rules, back to the site', go.headers.get('Location') === FRONTEND + 'referrals?unavailable=1');
  await setSettings({ ...OPEN, status: 'ended' });
  check('ended program: directory empty, counts zero', (await call('GET', '/api/referrals')).json.referrals.length === 0 && (await call('GET', '/api/program')).json.stats.active === 0);
  await setSettings(OPEN);
}

console.log('10. Fair rotation');
{
  const s = normalizeSettings(OPEN);
  const T = Date.UTC(2026, 11, 22, 12);
  d1.exec(`DELETE FROM referral_listings`);
  for (let i = 0; i < 30; i++) {
    const id = uid(200 + i);
    d1.prepare(`INSERT INTO users (id, google_sub, email, rank_key, first_listed_at) VALUES (?, ?, ?, ?, ?)`).bind(id, 's' + i, `u${i}@x.test`, await rankFor(id), `2026-12-${String(1 + (i % 20)).padStart(2, '0')} 00:00:00`)._exec();
    d1.prepare(`INSERT INTO referral_listings (id, user_id, link, link_norm, cycle_month, rank_key, since_at) SELECT ?, id, ?, ?, ?, rank_key, first_listed_at FROM users WHERE id = ?`).bind(uid(500 + i), L('F' + i), 'n' + i, monthOf(T), id)._exec();
  }
  for (const sort of ['recommended', 'random', 'newest']) {
    const ids = [];
    let cursor = null;
    do { const pg = await referralPage(d1, s, { sort, seed: 5, cursor, now: T }); ids.push(...pg.rows.map(r => r.id)); cursor = pg.next; } while (cursor);
    check(`${sort}: every listing exactly once across pages`, ids.length === 30 && new Set(ids).size === 30);
  }
  const firsts = new Set();
  for (let w = 0; w < 12; w++) firsts.add((await referralPage(d1, s, { now: Date.UTC(2026, 11, 20) + w * 6 * 3600000 })).rows[0].id);
  check('recommended front page rotates across windows', firsts.size >= 4);
  check(`pages are ${PAGE} long`, (await referralPage(d1, s, { now: T })).rows.length === PAGE);
}

console.log('11. Auth helpers');
{
  check('return path: same-site only', sanitizeReturnPath('/dashboard') === '/dashboard' && sanitizeReturnPath('//evil.test') === null && sanitizeReturnPath('https://evil.test') === null && sanitizeReturnPath('/\\evil') === null && sanitizeReturnPath('/api/me') === null);
  check('default display name: first name + initial', defaultDisplayName('Jane Q Rider') === 'Jane R.' && defaultDisplayName('') === 'Rider');
  const sess = await call('GET', '/api/auth/session', { as: A });
  check('session info, no email exposed', sess.json.signed_in === true && !('email' in sess.json.user));
  const out = await call('POST', '/api/auth/signout', { as: A, body: {} });
  check('sign-out succeeds and clears the cookie', out.status === 200 && out.json.success === true && (out.headers.get('Set-Cookie') || '') === '__Host-rc_session=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0');
  check('…and the server session', (await call('GET', '/api/me', { as: A })).status === 401);
  // Sign out everywhere: every session of the account stops working, other accounts don't.
  const otherB = await createSession(env, B);
  const all = await call('POST', '/api/auth/signout-all', { as: B, body: {} });
  check('sign out everywhere succeeds and clears this cookie', all.status === 200 && /Max-Age=0/.test(all.headers.get('Set-Cookie') || ''));
  check('…and ends the account\'s other sessions too', (await call('GET', '/api/me', { headers: { Cookie: `__Host-rc_session=${otherB}` } })).status === 401);
  check('…but not other accounts\' sessions', (await call('GET', '/api/me', { as: D })).status === 200);
  check('…and is audited', count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'signed_out_everywhere' AND subject_user_id = ?`, B) === 1);
  await new Promise(r => setTimeout(r, 3));
  cookies[B] = await createSession(env, B);
  check('signing in again afterwards works', (await call('GET', '/api/me', { as: B })).status === 200);
  check('sign out everywhere needs a session', (await call('POST', '/api/auth/signout-all', { body: {} })).status === 401);

  // A link removed by moderation stays blocked after its account is deleted.
  const blockedNorm = normalizeLink(L('CBLOCKED'), normalizeSettings(OPEN)).norm;
  d1.prepare(`INSERT INTO referral_listings (id, user_id, link, link_norm, cycle_month, status, rank_key, since_at) VALUES (?, ?, ?, ?, '2026-11', 'removed', 1, '2026-11-02 00:00:00')`).bind(uid(900), C, L('CBLOCKED'), blockedNorm)._exec();
  const delC = await call('DELETE', '/api/me', { as: C });
  check('account deletion removes the user and their listings', delC.status === 200 && count(`SELECT COUNT(*) AS n FROM users WHERE id = ?`, C) === 0 && count(`SELECT COUNT(*) AS n FROM referral_listings WHERE user_id = ?`, C) === 0);
  check('account deletion leaves only an anonymous audit entry', count(`SELECT COUNT(*) AS n FROM audit_log WHERE actor_user_id = ? OR subject_user_id = ?`, C, C) === 0 && count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'account_deleted' AND actor_user_id IS NULL`) >= 1);
  check('account deletion clears the session cookie', /^__Host-rc_session=; .*Max-Age=0/.test(delC.headers.get('Set-Cookie') || ''));
  check('a removed link stays blocked after its account is deleted (hash only)', count(`SELECT COUNT(*) AS n FROM blocked_links`) === 1 && !d1.query(`SELECT link_hash FROM blocked_links`)[0].link_hash.includes('cblocked'));
  const E = uid(901);
  d1.prepare(`INSERT INTO users (id, google_sub, email, google_name, display_name, rank_key) VALUES (?, 'sub-e', 'e@example.com', 'E', 'E', 5)`).bind(E)._exec();
  cookies[E] = await createSession(env, E);
  const relist = await call('POST', '/api/me/listing', { as: E, body: { link: L('CBLOCKED') } });
  check('…so nobody can relist it', relist.status === 409 && relist.json.error === 'link_removed_by_moderation');
  check('deleted account session no longer works', (await call('GET', '/api/me', { as: C })).status === 401);
}

check('origin constant sane', ORIGIN.startsWith('https://'));
t.finish();
