// Monthly cycle and the hourly reset cron (America/Chicago months), through the
// Worker's real scheduled() handler over the real migration (node:sqlite).
// Run: node tests/reset.test.mjs
import { makeEnv, makeCheck, uid, FRONTEND } from './helpers/env.mjs';
import { monthOf, nextMonthStart } from '../worker/http.js';
import worker from '../worker/index.js';

const t = makeCheck();
const { check } = t;
const H = 3600000;
const cron = (env, ms) => worker.scheduled({ cron: '0 * * * *', scheduledTime: ms }, env, { waitUntil() {} });

console.log('1. Months follow America/Chicago, across daylight saving time');
{
  check('Jan 1 00:00 CST is 06:00 UTC: 05:59 UTC is still December', monthOf(Date.UTC(2027, 0, 1, 5, 59)) === '2026-12' && monthOf(Date.UTC(2027, 0, 1, 6, 0)) === '2027-01');
  check('Jul 1 00:00 CDT is 05:00 UTC: 04:59 UTC is still June', monthOf(Date.UTC(2027, 6, 1, 4, 59)) === '2027-06' && monthOf(Date.UTC(2027, 6, 1, 5, 0)) === '2027-07');
  check('a UTC date that is already the 1st can still be last month in Chicago', monthOf(Date.UTC(2027, 2, 1, 3)) === '2027-02');
  check('next reset from Dec 23, 2026: Jan 1, 2027 06:00 UTC', nextMonthStart(Date.UTC(2026, 11, 23)) === Date.UTC(2027, 0, 1, 6));
  check('next reset from mid-June: Jul 1 05:00 UTC (CDT)', nextMonthStart(Date.UTC(2027, 5, 15)) === Date.UTC(2027, 6, 1, 5));
  check('next reset into November (DST ends later, on Nov 7): 05:00 UTC', nextMonthStart(Date.UTC(2027, 9, 20)) === Date.UTC(2027, 10, 1, 5));
  check('next reset into March (DST starts later, on Mar 14): 06:00 UTC', nextMonthStart(Date.UTC(2027, 1, 10)) === Date.UTC(2027, 2, 1, 6));
  let hourly = 0;
  for (let ms = Date.UTC(2027, 0, 1); ms < Date.UTC(2028, 0, 1); ms += H) if (monthOf(ms) !== monthOf(ms - H)) hourly++;
  check('an hourly cron sees every month change in a year, each exactly once', hourly === 12);
}

console.log('2. The cron deletes last month\'s listings once midnight Central passes');
{
  const [A, B, C, R, ADMIN] = [uid(1), uid(2), uid(3), uid(4), uid(9)];
  const { env, d1 } = await makeEnv({ users: [A, B, C, R], admins: [ADMIN] });
  const add = (id, user, month, status = 'active', code = id.slice(-4)) => d1.exec(`INSERT INTO referral_listings (id, user_id, link, link_norm, cycle_month, status, rank_key, since_at)
    VALUES ('${id}', '${user}', 'https://tesla.com/robotaxi/C${code}', 'tesla.com/robotaxi/c${code}', '${month}', '${status}', 1, '2027-01-02 00:00:00')`);
  add(uid(101), A, '2027-01');
  add(uid(102), B, '2027-01', 'paused');
  add(uid(103), C, '2027-01', 'deleted');
  add(uid(104), R, '2027-01', 'removed');   // admin removal: must survive, to block relisting
  d1.exec(`INSERT INTO referral_reports (id, listing_id, reporter_user_id, reason) VALUES ('${uid(201)}', '${uid(101)}', '${B}', 'spam')`);
  d1.exec(`INSERT INTO reward_progress (user_id, month, rewards) VALUES ('${A}', '2026-12', 3), ('${A}', '2027-01', 5)`);
  const n = q => d1.query(q)[0].n;

  const early = await cron(env, Date.UTC(2027, 1, 1, 5, 0));   // Jan 31, 11:00 PM CST
  check('11 PM Central on the last day: nothing deleted', early.listings_deleted === 0 && n(`SELECT COUNT(*) AS n FROM referral_listings`) === 4);
  check('…but last year\'s reward counts are cleared', early.reward_rows_deleted === 1);

  const run = await cron(env, Date.UTC(2027, 1, 1, 6, 0));     // Feb 1, 12:00 AM CST
  check('12 AM Central on the 1st: active, paused and deleted listings removed', run.month === '2027-02' && run.listings_deleted === 3);
  check('admin-removed listing kept so the link stays blocked', n(`SELECT COUNT(*) AS n FROM referral_listings WHERE status = 'removed'`) === 1);
  check('reports on deleted listings go with them', n(`SELECT COUNT(*) AS n FROM referral_reports`) === 0);
  check('last month\'s self-reported rewards cleared', n(`SELECT COUNT(*) AS n FROM reward_progress`) === 0);
  check('reset written to the audit log', n(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'monthly_reset'`) === 2);
  check('cache epoch bumped so pages refresh', !!(await env.robotaxi_codes_sessions.get('cache_epoch')));

  const again = await cron(env, Date.UTC(2027, 1, 1, 7, 0));
  check('the next hourly run is a no-op (idempotent)', again.listings_deleted === 0 && again.reward_rows_deleted === 0 && n(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'monthly_reset'`) === 2);
}

console.log('3. Real-time behaviour: last month disappears at once, and everyone can post again');
{
  const [A, B, ADMIN] = [uid(11), uid(12), uid(19)];
  const { env, d1, call } = await makeEnv({ users: [A, B], admins: [ADMIN] });
  // The seed keeps public publishing closed; an admin would open it like this.
  const raw = JSON.parse(d1.query(`SELECT value FROM settings WHERE key = 'program'`)[0].value);
  d1.prepare(`UPDATE settings SET value = ? WHERE key = 'program'`).bind(JSON.stringify({ ...raw, submissions_enabled: true, terms_verified: true }))._exec();
  const last = monthOf(Date.now() - 40 * 24 * H);
  d1.exec(`INSERT INTO referral_listings (id, user_id, link, link_norm, cycle_month, status, rank_key, since_at)
    VALUES ('${uid(301)}', '${A}', 'https://tesla.com/robotaxi/OLDCODE', 'tesla.com/robotaxi/oldcode', '${last}', 'active', 1, '2020-01-01 00:00:00')`);
  check('a listing from last month is not shown, even before the cron runs', (await call('GET', '/api/referrals')).json.referrals.length === 0 && (await call('GET', '/api/program')).json.stats.active === 0);
  check('/go refuses it', (await call('GET', `/go/${uid(301)}`)).headers.get('Location') === FRONTEND + 'referrals?unavailable=1');
  const me = await call('GET', '/api/me', { as: A });
  check('the owner sees no listing this month and can publish', me.json.listing === null && me.json.can_publish === true && me.json.cycle.published_this_month === false);
  const post = await call('POST', '/api/me/listing', { as: A, body: { link: 'OLDCODE' } });
  check('the same link can be posted again in the new month, live at once', post.status === 201 && post.json.listing.status === 'active' && post.json.listing.visible === true, post.json);
  check('publishing cleared the expired row first', d1.query(`SELECT COUNT(*) AS n FROM referral_listings WHERE cycle_month < ?`, monthOf())[0].n === 0);
  check('stored link uses the template', d1.query(`SELECT link, cycle_month FROM referral_listings WHERE user_id = ?`, A)[0].link === 'https://tesla.com/robotaxi/OLDCODE');
  const second = await call('POST', '/api/me/listing', { as: A, body: { link: 'NEWCODE' } });
  check('a second listing this month is refused', second.status === 409 && second.json.error === 'monthly_listing_used');
  const dup = await call('POST', '/api/me/listing', { as: B, body: { link: 'https://tesla.com/robotaxi/oldcode' } });
  check('another account can\'t list the same code this month', dup.status === 409 && dup.json.error === 'duplicate_link');
  check('B lists its own code', (await call('POST', '/api/me/listing', { as: B, body: { link: 'https://www.tesla.com/robotaxi/BCODE123' } })).status === 201);
  check('both visible in the directory', (await call('GET', '/api/referrals')).json.referrals.length === 2);
  const ms = Date.parse((await call('GET', '/api/program')).json.cycle.resets_at);
  check('resets_at is the next midnight Central', ms === nextMonthStart(Date.now()) && monthOf(ms) !== monthOf() && monthOf(ms - 1) === monthOf());
}

t.finish();
