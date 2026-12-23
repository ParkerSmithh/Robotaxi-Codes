// Admin dashboard API (role 'admin', checked against D1 on every request).
// Patterns from Cybercab Hunter's referral moderation; every action is written
// to audit_log in the same batch as the change it records.
//
//   GET  /api/admin/overview
//   GET  /api/admin/listings?view=reported|active|paused|ended&q=
//   POST /api/admin/listings/:id   { action: remove|disable|restore|dismiss, reason? }
//   GET  /api/admin/users?q=
//   POST /api/admin/users/:id      { action: suspend|unsuspend|grant_admin|revoke_admin, reason? }
//   GET  /api/admin/duplicates
//   GET  /api/admin/settings       PUT /api/admin/settings
//   GET  /api/admin/audit?user=&limit=

import { json, fail, sqlNow, monthOf, ID_RE, readJson } from './http.js';
import { requireAdmin, auditStmt } from './auth.js';
import { readSettings, validateSettings, submissionGates, linkStillAllowed } from './settings.js';
import { bumpEpoch } from './referrals.js';

const all = async (sql, q, ...b) => (await sql.prepare(q).bind(...b).all()).results || [];
const parse = s => { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } };

export async function apiOverview(request, env) {
  const { error } = await requireAdmin(request, env);
  if (error) return error;
  const sql = env.robotaxi_codes_db;
  const one = async q => Number((await sql.prepare(q).first()).n);
  const settings = await readSettings(sql);
  const [users, suspended, active, paused, reports] = await Promise.all([
    one(`SELECT COUNT(*) AS n FROM users`), one(`SELECT COUNT(*) AS n FROM users WHERE status = 'suspended'`),
    one(`SELECT COUNT(*) AS n FROM referral_listings WHERE status = 'active' AND cycle_month = '${monthOf()}'`), one(`SELECT COUNT(*) AS n FROM referral_listings WHERE status = 'paused' AND cycle_month = '${monthOf()}'`),
    one(`SELECT COUNT(*) AS n FROM referral_reports WHERE status = 'open'`)
  ]);
  return json({ counts: { users, suspended, active, paused, open_reports: reports }, submissions: { open: !submissionGates(settings, env).length, closed_because: submissionGates(settings, env) } });
}

const MOD_SELECT = `SELECT l.id, l.user_id, l.link, l.status, l.cycle_month, l.created_at, l.updated_at, l.confirmed_at, l.limit_month, l.ended_at, l.ended_reason,
  u.display_name, u.email, u.anonymous, u.status AS user_status,
  (SELECT COUNT(*) FROM referral_reports r WHERE r.listing_id = l.id AND r.status = 'open') AS open_reports
  FROM referral_listings l JOIN users u ON u.id = l.user_id`;
const modJson = (r, settings) => ({ ...r, anonymous: r.anonymous === 1, open_reports: Number(r.open_reports) || 0, link_passes_rules: linkStillAllowed(r.link, settings) });

export async function apiAdminListings(request, env) {
  const { error } = await requireAdmin(request, env);
  if (error) return error;
  const sql = env.robotaxi_codes_db;
  const settings = await readSettings(sql);
  const url = new URL(request.url);
  const view = url.searchParams.get('view') || 'reported';
  const q = (url.searchParams.get('q') || '').trim().slice(0, 300);
  let rows;
  if (q) {
    const like = `%${q.toLowerCase().replace(/[%_]/g, '')}%`;
    rows = await all(sql, `${MOD_SELECT} WHERE lower(l.link) LIKE ? OR lower(u.email) LIKE ? OR lower(u.display_name) LIKE ? ORDER BY l.created_at DESC LIMIT 100`, like, like, like);
  } else if (view === 'active' || view === 'paused') rows = await all(sql, `${MOD_SELECT} WHERE l.status = ? ORDER BY l.created_at DESC LIMIT 200`, view);
  else if (view === 'ended') rows = await all(sql, `${MOD_SELECT} WHERE l.status NOT IN ('active', 'paused') ORDER BY COALESCE(l.ended_at, l.created_at) DESC LIMIT 200`);
  else {
    rows = await all(sql, `${MOD_SELECT} WHERE l.id IN (SELECT listing_id FROM referral_reports WHERE status = 'open') ORDER BY l.created_at DESC LIMIT 200`);
    const reports = rows.length ? await all(sql, `SELECT listing_id, reason, details, created_at FROM referral_reports WHERE status = 'open' AND listing_id IN (${rows.map(() => '?').join(',')}) ORDER BY created_at DESC`, ...rows.map(r => r.id)) : [];
    return json({ view: 'reported', listings: rows.map(r => ({ ...modJson(r, settings), reports: reports.filter(x => x.listing_id === r.id) })) });
  }
  return json({ view: q ? 'search' : view, listings: rows.map(r => modJson(r, settings)) });
}

const ENDING = { remove: 'removed', disable: 'disabled' };
export async function apiAdminListingAction(request, env, id, { now = Date.now() } = {}) {
  const { user: admin, error } = await requireAdmin(request, env);
  if (error) return error;
  if (!ID_RE.test(id)) return fail('not_found', 404);
  const sql = env.robotaxi_codes_db;
  const p = await readJson(request);
  if (!p) return fail('invalid_request');
  const reason = typeof p.reason === 'string' ? p.reason.trim().slice(0, 300) : '';
  const listing = await sql.prepare(`SELECT id, user_id, status, link, cycle_month FROM referral_listings WHERE id = ?`).bind(id).first();
  if (!listing) return fail('not_found', 404);
  const at = sqlNow(now);
  const log = (action, detail) => auditStmt(sql, { actor: admin.id, subject: listing.user_id, listing: id, action, detail, at });
  let stmts;
  if (ENDING[p.action]) {
    if (!['active', 'paused'].includes(listing.status)) return fail('not_listed', 409);
    if (!reason) return fail('reason_required');
    stmts = [
      sql.prepare(`UPDATE referral_listings SET status = ?, ended_at = ?, ended_reason = ? WHERE id = ?`).bind(ENDING[p.action], at, reason, id),
      sql.prepare(`UPDATE referral_reports SET status = 'resolved' WHERE listing_id = ? AND status = 'open'`).bind(id),
      log(`listing_${ENDING[p.action]}`, { reason, link: listing.link })
    ];
  } else if (p.action === 'restore') {
    if (!['removed', 'disabled'].includes(listing.status)) return fail('not_restorable', 409);
    // Only this month's listings can come back; older ones belong to a past cycle.
    if (listing.cycle_month !== monthOf(now)) return fail('not_restorable', 409, { reason: 'past_month' });
    stmts = [sql.prepare(`UPDATE referral_listings SET status = 'active', ended_at = NULL, ended_reason = NULL, updated_at = ?, confirmed_at = ? WHERE id = ?`).bind(at, at, id), log('listing_restored', { reason })];
  } else if (p.action === 'dismiss') {
    stmts = [sql.prepare(`UPDATE referral_reports SET status = 'dismissed' WHERE listing_id = ? AND status = 'open'`).bind(id), log('reports_dismissed', { reason })];
  } else return fail('invalid_action');
  try { await sql.batch(stmts); } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) return fail('owner_or_link_already_listed', 409);
    throw e;
  }
  await bumpEpoch(env);
  return json({ success: true });
}

export async function apiAdminUsers(request, env) {
  const { error } = await requireAdmin(request, env);
  if (error) return error;
  const q = (new URL(request.url).searchParams.get('q') || '').trim().toLowerCase().replace(/[%_]/g, '').slice(0, 200);
  const base = `SELECT u.id, u.email, u.display_name, u.google_name, u.anonymous, u.role, u.status, u.suspended_reason, u.created_at, u.last_login_at,
    (SELECT status FROM referral_listings l WHERE l.user_id = u.id AND l.status IN ('active','paused')) AS listing_status FROM users u`;
  const rows = q ? await all(env.robotaxi_codes_db, `${base} WHERE lower(u.email) LIKE ? OR lower(u.display_name) LIKE ? OR u.id = ? ORDER BY u.created_at DESC LIMIT 100`, `%${q}%`, `%${q}%`, q)
    : await all(env.robotaxi_codes_db, `${base} ORDER BY u.created_at DESC LIMIT 100`);
  return json({ users: rows.map(r => ({ ...r, anonymous: r.anonymous === 1 })) });
}

export async function apiAdminUserAction(request, env, id, { now = Date.now() } = {}) {
  const { user: admin, error } = await requireAdmin(request, env);
  if (error) return error;
  if (!ID_RE.test(id)) return fail('not_found', 404);
  const sql = env.robotaxi_codes_db;
  const p = await readJson(request);
  if (!p) return fail('invalid_request');
  const reason = typeof p.reason === 'string' ? p.reason.trim().slice(0, 300) : '';
  const target = await sql.prepare(`SELECT id, role, status FROM users WHERE id = ?`).bind(id).first();
  if (!target) return fail('not_found', 404);
  // No self-lockout: an admin can't suspend or demote their own account.
  if (target.id === admin.id && ['suspend', 'revoke_admin'].includes(p.action)) return fail('cannot_target_self');
  const at = sqlNow(now);
  const log = (action, detail) => auditStmt(sql, { actor: admin.id, subject: id, action, detail, at });
  let stmts;
  if (p.action === 'suspend') {
    if (!reason) return fail('reason_required');
    // Suspension also ends every session the account has (users.sessions_after).
    stmts = [sql.prepare(`UPDATE users SET status = 'suspended', suspended_reason = ?, sessions_after = ?, updated_at = ? WHERE id = ?`).bind(reason, now, at, id), log('user_suspended', { reason })];
  } else if (p.action === 'unsuspend') {
    stmts = [sql.prepare(`UPDATE users SET status = 'active', suspended_reason = NULL, updated_at = ? WHERE id = ?`).bind(at, id), log('user_unsuspended', { reason })];
  } else if (p.action === 'grant_admin') {
    stmts = [sql.prepare(`UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?`).bind(at, id), log('admin_granted', { reason })];
  } else if (p.action === 'revoke_admin') {
    stmts = [sql.prepare(`UPDATE users SET role = 'user', updated_at = ? WHERE id = ?`).bind(at, id), log('admin_revoked', { reason })];
  } else return fail('invalid_action');
  await sql.batch(stmts);
  await bumpEpoch(env);
  return json({ success: true });
}

// Possible duplicates the unique index can't catch: listed links that share a
// host and path but differ in parameters, and accounts that publish and delete
// repeatedly (30 days).
export async function apiDuplicates(request, env) {
  const { error } = await requireAdmin(request, env);
  if (error) return error;
  const sql = env.robotaxi_codes_db;
  const listed = await all(sql, `SELECT l.id, l.link, l.user_id, u.email, u.display_name FROM referral_listings l JOIN users u ON u.id = l.user_id WHERE l.status IN ('active', 'paused')`);
  const groups = new Map();
  for (const r of listed) {
    let key;
    try { const u = new URL(r.link); key = (u.hostname.replace(/^www\./, '') + u.pathname).toLowerCase(); } catch (e) { continue; }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const sameBase = [...groups.entries()].filter(([, v]) => v.length > 1).map(([base, listings]) => ({ base, listings }));
  const churn = await all(sql, `SELECT a.subject_user_id AS user_id, u.email, u.display_name,
      SUM(a.action = 'listing_created') AS created, SUM(a.action = 'listing_deleted') AS deleted, MAX(a.created_at) AS last_at
    FROM audit_log a JOIN users u ON u.id = a.subject_user_id
    WHERE a.created_at >= ? AND a.action IN ('listing_created', 'listing_deleted')
    GROUP BY a.subject_user_id HAVING COUNT(*) >= 4 ORDER BY COUNT(*) DESC LIMIT 50`, sqlNow(Date.now() - 30 * 86400000));
  return json({ same_base: sameBase, churn });
}

export async function apiAdminSettings(request, env) {
  const { user: admin, error } = await requireAdmin(request, env);
  if (error) return error;
  const sql = env.robotaxi_codes_db;
  if (request.method === 'GET') {
    const meta = await sql.prepare(`SELECT updated_at, updated_by FROM settings WHERE key = 'program'`).first();
    const settings = await readSettings(sql);
    return json({ settings, updated_at: meta ? meta.updated_at : null, closed_because: submissionGates(settings, env) });
  }
  const before = await readSettings(sql);
  const { settings, error: bad } = validateSettings(await readJson(request));
  if (bad) return fail(bad);
  const changed = Object.keys(settings).filter(k => JSON.stringify(settings[k]) !== JSON.stringify(before[k]));
  await sql.batch([
    sql.prepare(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('program', ?, datetime('now'), ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`).bind(JSON.stringify(settings), admin.id),
    auditStmt(sql, { actor: admin.id, action: 'settings_updated', detail: { changed, after: Object.fromEntries(changed.map(k => [k, settings[k]])) } })
  ]);
  await bumpEpoch(env);
  return json({ success: true, settings, closed_because: submissionGates(settings, env) });
}

export async function apiAudit(request, env) {
  const { error } = await requireAdmin(request, env);
  if (error) return error;
  const url = new URL(request.url);
  const user = url.searchParams.get('user');
  const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit'), 10) || 100));
  const base = `SELECT a.id, a.action, a.detail, a.created_at, a.listing_id, a.actor_user_id, a.subject_user_id,
    act.email AS actor_email, sub.email AS subject_email FROM audit_log a
    LEFT JOIN users act ON act.id = a.actor_user_id LEFT JOIN users sub ON sub.id = a.subject_user_id`;
  const rows = user && ID_RE.test(user)
    ? await all(env.robotaxi_codes_db, `${base} WHERE a.subject_user_id = ? OR a.actor_user_id = ? ORDER BY a.created_at DESC LIMIT ${limit}`, user, user)
    : await all(env.robotaxi_codes_db, `${base} ORDER BY a.created_at DESC LIMIT ${limit}`);
  return json({ entries: rows.map(r => ({ ...r, detail: parse(r.detail) })) });
}
