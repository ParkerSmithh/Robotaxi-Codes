// Referral directory and each contributor's own listing. Adapted from Cybercab
// Hunter's worker/referrals.js; the rules are enforced here and in the schema,
// the pages only mirror them.
//
// Public (no account):
//   GET  /api/program                    program + real counts (edge-cached)
//   GET  /api/referrals?sort=&seed=&cursor=  one page of eligible listings (edge-cached)
//   GET  /api/referrals/random           one eligible listing, chosen uniformly
//   GET  /api/referrals/:id              one listing (410 when not available)
//   GET  /go/:id                         302 to the listing's link after re-validating it
// Signed in:
//   GET    /api/me                       my account, listing, flags, self-reported rewards
//   PATCH  /api/me/profile               { display_name?, anonymous? }
//   DELETE /api/me                       delete my account and everything it owns
//   POST   /api/me/listing               publish { link (or bare code), turnstile }: live at once
//   PUT    /api/me/listing               edit the link on this month's listing { link }
//   POST   /api/me/listing/replace       swap this month's listing for another link { link, turnstile }
//   POST   /api/me/listing/{pause|resume|confirm}
//   POST   /api/me/listing/limit         { reached: bool } monthly reward limit reached
//   DELETE /api/me/listing
//   PUT    /api/me/rewards               { rewards } self-reported count, this month
//   POST   /api/referrals/:id/report     { reason, details?, turnstile }
//
// MONTHLY CYCLE (America/Chicago, see http.js): an account publishes at most ONE
// listing per calendar month (users can edit or replace its link, pause or delete it;
// a deleted listing still uses up the month). Only the current month's listings
// are shown; worker/reset.js deletes older ones every hour. Publishing needs no
// manual approval: a link that passes the automatic checks goes live at once.
//
// FAIRNESS: every account has a fixed rotation slot (users.rank_key, a hash of
// its id). Editing, pausing or reposting never moves it, and "Newest" orders by
// when the ACCOUNT first listed, so churn can't buy placement. Recommended walks
// the slots from a point that moves every 6 hours; Random from one of 16 seeds;
// no ORDER BY RANDOM(), no popularity score, no paid or owner priority.
// PRIVACY: public responses never carry user ids or emails. Nothing here records
// copies, opens or redemptions.

import { json, fail, sqlNow, monthOf, nextMonthStart, RESET_TIME_ZONE, newId, ID_RE, readJson, sha256Hex, frontendUrl } from './http.js';
import { requireUser, viewer, auditStmt, sessionToken, clearSessionCookie } from './auth.js';
import { readSettings, normalizeLink, linkStillAllowed, publicProgram, submissionGates } from './settings.js';
import { verifyTurnstile } from './turnstile.js';
import { purgeExpiredListings } from './reset.js';

export const PAGE = 12;
export const ROTATION_HOURS = 6;
export const RANDOM_SEEDS = 16;
export const LIMITS = { createsPerDay: 10, editsPerHour: 20, reportsPerDay: 20 };
export const REPORT_REASONS = ['not_working', 'not_robotaxi', 'suspicious', 'spam', 'duplicate', 'other'];
const CACHE_TTL = 900;
const EPOCH_KEY = 'cache_epoch';

// ---- Edge cache keyed by an epoch every write bumps ----

async function cacheEpoch(env) {
  try { const v = await env.robotaxi_codes_sessions.get(EPOCH_KEY); return v && /^[0-9a-z]{1,40}$/.test(v) ? v : '0'; } catch (e) { return null; }
}
export async function bumpEpoch(env) {
  const next = Date.now().toString(36) + [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, '0')).join('');
  try { await env.robotaxi_codes_sessions.put(EPOCH_KEY, next); return true; } catch (e) { return false; }
}
async function publicCached(env, ctx, name, params, build) {
  const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const send = (r, body) => new Response(body, { status: r.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=30' } });
  const epoch = await cacheEpoch(env);
  if (!cache || epoch === null) { const r = await build(); return send(r, await r.text()); }
  const key = new Request(`https://cache.robotaxi-codes.internal/${name}?${new URLSearchParams({ ...params, e: epoch })}`);
  const hit = await cache.match(key).catch(() => null);
  if (hit) return send(hit, await hit.text());
  const r = await build();
  const body = await r.text();
  if (r.status === 200 || r.status === 410) {
    const put = cache.put(key, new Response(body, { status: r.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${CACHE_TTL}` } })).catch(() => {});
    if (ctx && ctx.waitUntil) ctx.waitUntil(put);
  }
  return send(r, body);
}

// ---- Shared ----

const LISTING_SELECT = `SELECT l.id, l.user_id, l.link, l.status, l.cycle_month, l.rank_key, l.since_at, l.created_at, l.updated_at, l.confirmed_at, l.limit_month,
  u.display_name, u.avatar_url, u.anonymous
  FROM referral_listings l JOIN users u ON u.id = l.user_id`;

// What makes a listing show in the directory right now. Published this month
// (so last month's listings vanish at midnight Central, before the cron runs).
export function eligibility(settings, now = Date.now()) {
  const month = monthOf(now);
  const binds = [month, month];
  let clause = `l.status = 'active' AND u.status = 'active' AND l.cycle_month = ? AND (l.limit_month IS NULL OR l.limit_month <> ?)`;
  if (settings.stale_after_days > 0) { clause += ' AND l.confirmed_at >= ?'; binds.push(sqlNow(now - settings.stale_after_days * 86400000)); }
  return { clause, binds };
}

// A readable preview that doesn't spell out the code: host, path, and the last
// path segment and every query value shortened ("tesla.com/r/AB•••92").
export function maskLink(link) {
  try {
    const u = new URL(link);
    const mask = s => (s.length > 6 ? `${s.slice(0, 2)}•••${s.slice(-2)}` : s.length > 2 ? `${s[0]}•••` : s);
    const segs = u.pathname.split('/').filter(Boolean);
    if (segs.length) segs[segs.length - 1] = mask(decodeURIComponent(segs[segs.length - 1]));
    const q = [...u.searchParams.entries()].map(([k, v]) => `${k}=${mask(v)}`).join('&');
    return u.hostname.replace(/^www\./, '') + (segs.length ? '/' + segs.join('/') : '') + (q ? '?' + q : '');
  } catch (e) { return ''; }
}

// The cycle as the pages show it: this month, and when the next one starts.
export const cycleJson = (now = Date.now()) => ({ month: monthOf(now), resets_at: new Date(nextMonthStart(now)).toISOString(), time_zone: RESET_TIME_ZONE, listings_per_month: 1 });

export const publicPerson = row => (Number(row.anonymous) === 1
  ? { name: 'Anonymous', avatar_url: null, anonymous: true }
  : { name: row.display_name || 'Rider', avatar_url: row.avatar_url || null, anonymous: false });

const day = s => (s ? String(s).slice(0, 10) : null);
export function listingJson(row) {
  return { id: row.id, link: row.link, preview: maskLink(row.link), listed_on: day(row.created_at), confirmed_on: day(row.confirmed_at), status: 'available', contributor: publicPerson(row) };
}

async function countAudit(sql, userId, action, sinceMs) {
  const r = await sql.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE actor_user_id = ? AND action = ? AND created_at >= ?`).bind(userId, action, sqlNow(sinceMs)).first();
  return Number(r ? r.n : 0);
}
function uniqueError(e) {
  const m = String((e && e.message) || e);
  if (!/UNIQUE/i.test(m)) return null;
  if (/link_norm/.test(m)) return 'duplicate_link';
  if (/user_id/.test(m)) return 'monthly_listing_used';
  return 'conflict';
}

// ---- Public reads ----

export async function apiProgram(request, env, ctx) {
  return publicCached(env, ctx, 'program', { m: monthOf() }, async () => {
    const sql = env.robotaxi_codes_db;
    const settings = await readSettings(sql);
    const e = eligibility(settings);
    const [active, contributors] = await Promise.all([
      sql.prepare(`SELECT COUNT(*) AS n FROM referral_listings l JOIN users u ON u.id = l.user_id WHERE ${e.clause}`).bind(...e.binds).first(),
      sql.prepare(`SELECT COUNT(*) AS n FROM users WHERE first_listed_at IS NOT NULL AND status = 'active'`).first()
    ]);
    return Response.json({ program: publicProgram(settings, env), cycle: cycleJson(), stats: { active: settings.status === 'ended' ? 0 : Number(active.n), contributors: Number(contributors.n) } });
  });
}

// One page. Recommended/Random walk rank slots from a start and wrap once; Newest
// pages by when accounts first listed.
export async function referralPage(sql, settings, { sort = 'recommended', seed = 0, cursor = null, now = Date.now(), limit = PAGE } = {}) {
  if (settings.status === 'ended') return { rows: [], next: null };
  const e = eligibility(settings, now);
  if (sort === 'newest') {
    let after = '';
    const binds = [...e.binds];
    const [since, id] = String(cursor || '').split('|');
    if (since && id) { after = ' AND (l.since_at < ? OR (l.since_at = ? AND l.id < ?))'; binds.push(since, since, id); }
    const rows = (await sql.prepare(`${LISTING_SELECT} WHERE ${e.clause}${after} ORDER BY l.since_at DESC, l.id DESC LIMIT ${limit + 1}`).bind(...binds).all()).results || [];
    const page = rows.slice(0, limit);
    return { rows: page, next: rows.length > limit ? `${page.at(-1).since_at}|${page.at(-1).id}` : null };
  }
  let start, phase = 0, last = -1;
  if (cursor && /^\d+\.[01]\.-?\d+$/.test(String(cursor))) [start, phase, last] = String(cursor).split('.').map(Number);
  else {
    const label = sort === 'random' ? `seed-${Math.abs(Number(seed) || 0) % RANDOM_SEEDS}` : `window-${Math.floor(now / (ROTATION_HOURS * 3600000))}`;
    start = parseInt((await sha256Hex('rotation:' + label)).slice(0, 8), 16) >>> 1;
  }
  const out = [];
  while (out.length <= limit && phase < 2) {
    const range = phase === 0 ? 'l.rank_key >= ? AND l.rank_key > ?' : 'l.rank_key < ? AND l.rank_key > ?';
    const need = limit + 1 - out.length;
    const rows = (await sql.prepare(`${LISTING_SELECT} WHERE ${e.clause} AND ${range} ORDER BY l.rank_key, l.id LIMIT ${need}`).bind(...e.binds, start, last).all()).results || [];
    out.push(...rows);
    if (rows.length < need) { phase += 1; last = -1; } else last = rows.at(-1).rank_key;
  }
  const page = out.slice(0, limit);
  if (out.length <= limit) return { rows: page, next: null };
  const tail = page.at(-1);
  return { rows: page, next: `${start}.${tail.rank_key >= start ? 0 : 1}.${tail.rank_key}` };
}

export async function apiListReferrals(request, env, ctx) {
  const url = new URL(request.url);
  const sort = ['recommended', 'newest', 'random'].includes(url.searchParams.get('sort')) ? url.searchParams.get('sort') : 'recommended';
  const seed = sort === 'random' ? String(Math.abs(parseInt(url.searchParams.get('seed'), 10) || 0) % RANDOM_SEEDS) : '0';
  const cursor = (url.searchParams.get('cursor') || '').slice(0, 120);
  const w = sort === 'recommended' && !cursor ? String(Math.floor(Date.now() / (ROTATION_HOURS * 3600000))) : '';
  return publicCached(env, ctx, 'list', { sort, seed, cursor, w, m: monthOf() }, async () => {
    const settings = await readSettings(env.robotaxi_codes_db);
    const { rows, next } = await referralPage(env.robotaxi_codes_db, settings, { sort, seed, cursor: cursor || null });
    return Response.json({ sort, referrals: rows.map(listingJson), next_cursor: next });
  });
}

// Uniform over every eligible listing (count, then a random offset): no slot gaps,
// no weighting, never cached.
export async function apiRandomReferral(request, env) {
  const settings = await readSettings(env.robotaxi_codes_db);
  if (settings.status === 'ended') return json({ referral: null });
  const e = eligibility(settings);
  const n = Number((await env.robotaxi_codes_db.prepare(`SELECT COUNT(*) AS n FROM referral_listings l JOIN users u ON u.id = l.user_id WHERE ${e.clause}`).bind(...e.binds).first()).n);
  if (!n) return json({ referral: null });
  const offset = crypto.getRandomValues(new Uint32Array(1))[0] % n;
  const row = await env.robotaxi_codes_db.prepare(`${LISTING_SELECT} WHERE ${e.clause} ORDER BY l.rank_key, l.id LIMIT 1 OFFSET ?`).bind(...e.binds, offset).first();
  return json({ referral: row ? listingJson(row) : null });
}

async function eligibleById(env, id) {
  const settings = await readSettings(env.robotaxi_codes_db);
  if (settings.status === 'ended') return { settings, row: null };
  const e = eligibility(settings);
  const row = await env.robotaxi_codes_db.prepare(`${LISTING_SELECT} WHERE l.id = ? AND ${e.clause}`).bind(id, ...e.binds).first();
  return { settings, row };
}

export async function apiGetReferral(request, env, ctx, id) {
  if (!ID_RE.test(id)) return fail('not_found', 404);
  return publicCached(env, ctx, 'one', { id, m: monthOf() }, async () => {
    const { row } = await eligibleById(env, id);
    if (!row) return Response.json({ available: false, error: 'unavailable' }, { status: 410 });
    return Response.json({ available: true, referral: listingJson(row) });
  });
}

// Opens a listing: only a currently eligible listing whose stored link still
// passes the CURRENT rules (official domain, not a vehicle-referral format). The
// link is sent as stored, every referral parameter intact. Nothing is logged.
export async function goToReferral(request, env, id) {
  const away = () => new Response(null, { status: 302, headers: { Location: frontendUrl(env, '/referrals?unavailable=1'), 'Cache-Control': 'no-store' } });
  if (!ID_RE.test(id)) return away();
  const { settings, row } = await eligibleById(env, id);
  if (!row || !linkStillAllowed(row.link, settings)) return away();
  return new Response(null, { status: 302, headers: { Location: row.link, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' } });
}

// ---- My account and listing ----

// This month's live (active or paused) listing.
async function myListing(sql, userId, now = Date.now()) {
  return sql.prepare(`${LISTING_SELECT} WHERE l.user_id = ? AND l.cycle_month = ? AND l.status IN ('active', 'paused')`).bind(userId, monthOf(now)).first();
}
// Has this account already published this month (in any state, deleted included)?
async function monthUsed(sql, userId, now = Date.now()) {
  return sql.prepare(`SELECT status FROM referral_listings WHERE user_id = ? AND cycle_month = ? AND status <> 'replaced'`).bind(userId, monthOf(now)).first();
}

export function ownListingJson(row, settings, now = Date.now()) {
  if (!row) return null;
  const limitReached = row.limit_month === monthOf(now);
  const stale = settings.stale_after_days > 0 && row.confirmed_at < sqlNow(now - settings.stale_after_days * 86400000);
  const visible = row.status === 'active' && !limitReached && !stale && settings.status !== 'ended';
  return { ...listingJson(row), status: row.status, limit_reached: limitReached, stale, visible, updated_on: day(row.updated_at) };
}

export async function apiMe(request, env, { now = Date.now() } = {}) {
  const user = await viewer(request, env);
  if (!user) return fail('sign_in_required', 401);
  const sql = env.robotaxi_codes_db;
  const [settings, row, used, progress] = await Promise.all([
    readSettings(sql), myListing(sql, user.id, now), monthUsed(sql, user.id, now),
    sql.prepare(`SELECT rewards FROM reward_progress WHERE user_id = ? AND month = ?`).bind(user.id, monthOf(now)).first()
  ]);
  const gates = submissionGates(settings, env);
  return json({
    user: { display_name: user.display_name, google_name: user.google_name, email: user.email, avatar_url: user.avatar_url, anonymous: user.anonymous === 1, role: user.role, status: user.status, created_on: day(user.created_at) },
    listing: ownListingJson(row, settings, now),
    submissions: { open: gates.length === 0, closed_because: gates },
    can_publish: user.status === 'active' && gates.length === 0 && !used,
    cycle: { ...cycleJson(now), published_this_month: !!used, this_month_status: used ? used.status : null },
    rewards: { month: monthOf(now), rewards: progress ? Number(progress.rewards) : 0, monthly_limit: settings.monthly_limit, reward_amount: settings.reward_amount, self_reported: true },
    program: publicProgram(settings, env)
  });
}

const NAME_BAD = /(https?:|www\.|@|\.com\b|\.net\b|\.org\b|\.io\b|<|>)/i;
export async function apiUpdateProfile(request, env) {
  const { user, error } = await requireUser(request, env);
  if (error) return error;
  const p = await readJson(request);
  if (!p) return fail('invalid_request');
  let name = user.display_name;
  if (p.display_name !== undefined) {
    name = String(p.display_name || '').replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > 40 || NAME_BAD.test(name)) return fail('invalid_display_name');
  }
  let anon = user.anonymous;
  if (p.anonymous !== undefined) {
    if (typeof p.anonymous !== 'boolean') return fail('invalid_request');
    anon = p.anonymous ? 1 : 0;
  }
  await env.robotaxi_codes_db.batch([
    env.robotaxi_codes_db.prepare(`UPDATE users SET display_name = ?, anonymous = ?, updated_at = ? WHERE id = ?`).bind(name, anon, sqlNow(), user.id),
    auditStmt(env.robotaxi_codes_db, { actor: user.id, subject: user.id, action: 'profile_updated', detail: { display_name: name, anonymous: anon === 1 } })
  ]);
  await bumpEpoch(env);
  return json({ success: true, display_name: name, anonymous: anon === 1 });
}

export async function apiDeleteAccount(request, env) {
  const { user, error } = await requireUser(request, env);
  if (error) return error;
  const sql = env.robotaxi_codes_db;
  // Keep links removed by moderation blocked once their rows cascade away (hash only).
  const removed = (await sql.prepare(`SELECT DISTINCT link_norm FROM referral_listings WHERE user_id = ? AND status = 'removed'`).bind(user.id).all()).results || [];
  const blocks = await Promise.all(removed.map(async r => sql.prepare(`INSERT OR IGNORE INTO blocked_links (link_hash) VALUES (?)`).bind(await sha256Hex('link:' + r.link_norm))));
  await env.robotaxi_codes_db.batch([
    ...blocks,
    env.robotaxi_codes_db.prepare(`DELETE FROM users WHERE id = ?`).bind(user.id),
    // The activity record would otherwise keep this account's id, links and names.
    env.robotaxi_codes_db.prepare(`DELETE FROM audit_log WHERE actor_user_id = ? OR subject_user_id = ?`).bind(user.id, user.id),
    auditStmt(env.robotaxi_codes_db, { actor: null, action: 'account_deleted', detail: { id_hash: (await sha256Hex(user.id)).slice(0, 16) } })
  ]);
  const token = sessionToken(request, env);
  if (token) await env.robotaxi_codes_sessions.delete(`session:${await sha256Hex(token)}`);
  await bumpEpoch(env);
  return json({ success: true }, 200, { 'Set-Cookie': clearSessionCookie(env) });
}

// A link an admin removed stays blocked: by its removed listing row while the
// account exists, and by a hash in blocked_links after the account is deleted.
async function removedByModeration(env, norm) {
  const sql = env.robotaxi_codes_db;
  if (await sql.prepare(`SELECT 1 FROM referral_listings WHERE link_norm = ? AND status = 'removed' LIMIT 1`).bind(norm).first()) return true;
  return !!(await sql.prepare(`SELECT 1 FROM blocked_links WHERE link_hash = ?`).bind(await sha256Hex('link:' + norm)).first());
}

// Shared checks for anything that puts a link into the directory.
async function checkNewLink(request, env, user, p, settings, { now, turnstile }) {
  const gates = submissionGates(settings, env);
  if (gates.length) return { error: fail('submissions_closed', 403, { closed_because: gates }) };
  if (turnstile && !(await verifyTurnstile(env, p.turnstile, request))) return { error: fail('turnstile_failed', 403) };
  const link = normalizeLink(p.link, settings);
  if (link.error) return { error: fail(link.error) };
  if (await countAudit(env.robotaxi_codes_db, user.id, 'listing_created', now - 86400000) >= LIMITS.createsPerDay) return { error: fail('rate_limited', 429) };
  // A link an admin removed can't come back, from any account.
  const removed = await removedByModeration(env, link.norm);
  if (removed) return { error: fail('link_removed_by_moderation', 409) };
  return { link };
}

// Goes live immediately ('active'): the automatic checks are the only gate.
const insertListing = (sql, id, user, link, at, month) => [
  sql.prepare(`UPDATE users SET first_listed_at = COALESCE(first_listed_at, ?) WHERE id = ?`).bind(at, user.id),
  sql.prepare(`INSERT INTO referral_listings (id, user_id, link, link_norm, cycle_month, status, rank_key, since_at, created_at, confirmed_at)
    SELECT ?, u.id, ?, ?, ?, 'active', u.rank_key, u.first_listed_at, ?, ? FROM users u WHERE u.id = ?`).bind(id, link.value, link.norm, month, at, at, user.id)
];

async function runWrite(env, statements) {
  try { await env.robotaxi_codes_db.batch(statements); return null; } catch (e) {
    const u = uniqueError(e);
    if (u) return fail(u, 409);
    throw e;
  }
}

export async function apiCreateListing(request, env, { now = Date.now() } = {}) {
  const { user, error } = await requireUser(request, env);
  if (error) return error;
  const p = await readJson(request);
  if (!p) return fail('invalid_request');
  const settings = await readSettings(env.robotaxi_codes_db);
  // Clear last month's listings first if the hourly cron hasn't yet (just after midnight).
  await purgeExpiredListings(env, now);
  const used = await monthUsed(env.robotaxi_codes_db, user.id, now);
  if (used) return fail('monthly_listing_used', 409, { status: used.status, resets_at: cycleJson(now).resets_at });
  const chk = await checkNewLink(request, env, user, p, settings, { now, turnstile: true });
  if (chk.error) return chk.error;
  const id = newId(), at = sqlNow(now);
  const bad = await runWrite(env, [...insertListing(env.robotaxi_codes_db, id, user, chk.link, at, monthOf(now)),
    auditStmt(env.robotaxi_codes_db, { actor: user.id, subject: user.id, listing: id, action: 'listing_created', detail: { link: chk.link.value }, at })]);
  if (bad) return bad;
  await bumpEpoch(env);
  return json({ success: true, listing: ownListingJson(await myListing(env.robotaxi_codes_db, user.id, now), settings, now) }, 201);
}

// Replace: swap this month's listing for a different link. The old row becomes
// 'replaced' and a new listing starts today, in the same monthly slot: it is
// still the account's one listing for the month, and the same checks apply as
// for publishing (Turnstile included). Keeps the account's rotation slot.
export async function apiReplaceListing(request, env, { now = Date.now() } = {}) {
  const { user, error } = await requireUser(request, env);
  if (error) return error;
  const p = await readJson(request);
  if (!p) return fail('invalid_request');
  const sql = env.robotaxi_codes_db;
  const settings = await readSettings(sql);
  const current = await myListing(sql, user.id, now);
  if (!current) return fail('no_listing', 404);
  const chk = await checkNewLink(request, env, user, p, settings, { now, turnstile: true });
  if (chk.error) return chk.error;
  const id = newId(), at = sqlNow(now);
  const bad = await runWrite(env, [
    sql.prepare(`UPDATE referral_listings SET status = 'replaced', ended_at = ?, ended_reason = 'replaced' WHERE id = ? AND status IN ('active', 'paused')`).bind(at, current.id),
    ...insertListing(sql, id, user, chk.link, at, monthOf(now)),
    auditStmt(sql, { actor: user.id, subject: user.id, listing: id, action: 'listing_replaced', detail: { link: chk.link.value, replaced: current.id }, at })
  ]);
  if (bad) return bad;
  await bumpEpoch(env);
  return json({ success: true, listing: ownListingJson(await myListing(sql, user.id, now), settings, now) }, 201);
}

// Edit: a corrected link on this month's listing (same listed date and slot).
// It doesn't count as a new listing, so it doesn't use up the month.
export async function apiEditListing(request, env, { now = Date.now() } = {}) {
  const { user, error } = await requireUser(request, env);
  if (error) return error;
  const p = await readJson(request);
  if (!p) return fail('invalid_request');
  const settings = await readSettings(env.robotaxi_codes_db);
  const current = await myListing(env.robotaxi_codes_db, user.id, now);
  if (!current) return fail('no_listing', 404);
  const gates = submissionGates(settings, env);
  if (gates.length) return fail('submissions_closed', 403, { closed_because: gates });
  const link = normalizeLink(p.link, settings);
  if (link.error) return fail(link.error);
  if (await countAudit(env.robotaxi_codes_db, user.id, 'listing_edited', now - 3600000) >= LIMITS.editsPerHour) return fail('rate_limited', 429);
  const removed = await removedByModeration(env, link.norm);
  if (removed) return fail('link_removed_by_moderation', 409);
  const at = sqlNow(now);
  const bad = await runWrite(env, [
    env.robotaxi_codes_db.prepare(`UPDATE referral_listings SET link = ?, link_norm = ?, updated_at = ?, confirmed_at = ? WHERE id = ? AND user_id = ? AND status IN ('active', 'paused')`).bind(link.value, link.norm, at, at, current.id, user.id),
    auditStmt(env.robotaxi_codes_db, { actor: user.id, subject: user.id, listing: current.id, action: 'listing_edited', detail: { from: current.link, to: link.value }, at })
  ]);
  if (bad) return bad;
  await bumpEpoch(env);
  return json({ success: true, listing: ownListingJson(await myListing(env.robotaxi_codes_db, user.id, now), settings, now) });
}

export async function apiListingAction(request, env, action, { now = Date.now() } = {}) {
  const { user, error } = await requireUser(request, env);
  if (error) return error;
  const sql = env.robotaxi_codes_db;
  const settings = await readSettings(sql);
  const current = await myListing(sql, user.id, now);
  if (!current) return fail('no_listing', 404);
  const at = sqlNow(now);
  const log = (a, detail) => auditStmt(sql, { actor: user.id, subject: user.id, listing: current.id, action: a, detail, at });
  let stmts;
  if (action === 'pause') {
    if (current.status !== 'active') return fail('not_active', 409);
    stmts = [sql.prepare(`UPDATE referral_listings SET status = 'paused', updated_at = ? WHERE id = ?`).bind(at, current.id), log('listing_paused')];
  } else if (action === 'resume') {
    if (current.status !== 'paused') return fail('not_paused', 409);
    // Resuming re-checks the link against today's rules.
    if (!linkStillAllowed(current.link, settings)) return fail('link_not_official');
    stmts = [sql.prepare(`UPDATE referral_listings SET status = 'active', updated_at = ?, confirmed_at = ? WHERE id = ?`).bind(at, at, current.id), log('listing_resumed')];
  } else if (action === 'confirm') {
    stmts = [sql.prepare(`UPDATE referral_listings SET confirmed_at = ? WHERE id = ?`).bind(at, current.id), log('listing_confirmed')];
  } else if (action === 'limit') {
    const p = await readJson(request);
    if (!p || typeof p.reached !== 'boolean') return fail('invalid_request');
    stmts = [sql.prepare(`UPDATE referral_listings SET limit_month = ?, updated_at = ? WHERE id = ?`).bind(p.reached ? monthOf(now) : null, at, current.id), log(p.reached ? 'limit_marked' : 'limit_cleared', { month: monthOf(now) })];
  } else if (action === 'delete') {
    stmts = [sql.prepare(`UPDATE referral_listings SET status = 'deleted', ended_at = ?, ended_reason = 'owner' WHERE id = ? AND status IN ('active', 'paused')`).bind(at, current.id), log('listing_deleted')];
  } else return fail('not_found', 404);
  await sql.batch(stmts);
  await bumpEpoch(env);
  const after = await myListing(sql, user.id, now);
  return json({ success: true, listing: ownListingJson(after, settings, now) });
}

export async function apiUpdateRewards(request, env, { now = Date.now() } = {}) {
  const { user, error } = await requireUser(request, env);
  if (error) return error;
  const p = await readJson(request);
  const n = p ? Number(p.rewards) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > 1000) return fail('invalid_rewards');
  await env.robotaxi_codes_db.prepare(`INSERT INTO reward_progress (user_id, month, rewards, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, month) DO UPDATE SET rewards = excluded.rewards, updated_at = excluded.updated_at`).bind(user.id, monthOf(now), n, sqlNow(now)).run();
  return json({ success: true, month: monthOf(now), rewards: n, self_reported: true });
}

export async function apiReportReferral(request, env, id, { now = Date.now() } = {}) {
  const { user, error } = await requireUser(request, env);
  if (error) return error;
  if (!ID_RE.test(id)) return fail('not_found', 404);
  const p = await readJson(request);
  if (!p || !REPORT_REASONS.includes(p.reason)) return fail('invalid_reason');
  if (!(await verifyTurnstile(env, p.turnstile, request))) return fail('turnstile_failed', 403);
  const details = typeof p.details === 'string' ? p.details.trim().slice(0, 500) : '';
  const listing = await env.robotaxi_codes_db.prepare(`SELECT id, user_id, status FROM referral_listings WHERE id = ?`).bind(id).first();
  if (!listing || !['active', 'paused'].includes(listing.status)) return fail('not_found', 404);
  if (listing.user_id === user.id) return fail('cannot_report_own');
  const n = await env.robotaxi_codes_db.prepare(`SELECT COUNT(*) AS n FROM referral_reports WHERE reporter_user_id = ? AND created_at >= ?`).bind(user.id, sqlNow(now - 86400000)).first();
  if (Number(n.n) >= LIMITS.reportsPerDay) return fail('rate_limited', 429);
  const res = await env.robotaxi_codes_db.prepare(`INSERT INTO referral_reports (id, listing_id, reporter_user_id, reason, details, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(listing_id, reporter_user_id) DO NOTHING`)
    .bind(newId(), id, user.id, p.reason, details || null, sqlNow(now)).run();
  if (!res || !res.meta || !res.meta.changes) return fail('already_reported', 409);
  return json({ success: true }, 201);
}
