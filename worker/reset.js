// Monthly reset. Runs from the hourly Cron Trigger ("0 * * * *", wrangler.jsonc)
// and before every publish. Each listing belongs to the America/Chicago month it
// was published in (referral_listings.cycle_month). Once a new month starts, this:
//   - deletes every listing from an earlier month, with its reports (ON DELETE
//     CASCADE), except 'removed' rows: those are kept so a link taken down by an
//     admin can never be relisted;
//   - deletes self-reported reward counts from earlier months.
// Why hourly: 12:00 AM Central is 05:00 UTC in summer and 06:00 UTC in winter,
// and a single UTC cron can't follow that. Running every hour also makes it
// self-healing: a missed run is caught up by the next one, and a run with nothing
// to delete does nothing. Pages stop showing last month's listings at midnight
// anyway (referrals.js eligibility), so the cron only has to clean up.

import { monthOf, sqlNow } from './http.js';
import { auditStmt } from './auth.js';
import { bumpEpoch } from './referrals.js';

export async function purgeExpiredListings(env, now = Date.now()) {
  const sql = env.robotaxi_codes_db;
  const month = monthOf(now);
  const res = await sql.prepare(`DELETE FROM referral_listings WHERE cycle_month < ? AND status <> 'removed'`).bind(month).run();
  return { month, deleted: Number((res && res.meta && res.meta.changes) || 0) };
}

export async function monthlyReset(env, now = Date.now()) {
  const sql = env.robotaxi_codes_db;
  const { month, deleted } = await purgeExpiredListings(env, now);
  const rewards = await sql.prepare(`DELETE FROM reward_progress WHERE month < ?`).bind(month).run();
  const rewardRows = Number((rewards && rewards.meta && rewards.meta.changes) || 0);
  if (deleted || rewardRows) {
    await sql.batch([auditStmt(sql, { actor: null, action: 'monthly_reset', detail: { month, listings_deleted: deleted, reward_rows_deleted: rewardRows }, at: sqlNow(now) })]);
    await bumpEpoch(env);
  }
  return { month, listings_deleted: deleted, reward_rows_deleted: rewardRows };
}
