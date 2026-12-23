// Program settings (data/program.json), referral link validation and the
// directory data (data/referrals.json). The build fails on any invalid entry,
// so a mistake in the data files never reaches the live site.
//
// Posting is open only when ALL gates pass: status 'live', submissions_enabled,
// terms_verified and at least one allowed link rule.

import { createHash } from 'node:crypto';

export const STATUSES = ['live', 'paused', 'ended'];
export const DEFAULT_BLOCKED = ['tesla.com/referral', 'tesla.com/*/referral', 'ts.la'];

export const DEFAULT_SETTINGS = Object.freeze({
  status: 'live',
  reward_amount: 10,
  monthly_limit: 15,
  monthly_max: 150,
  new_rider_reward: '',
  offer_text: '',
  where_to_find: '',
  submissions_enabled: false,
  terms_verified: false,
  terms_url: '',
  sources: [],
  allowed_link_rules: [],
  blocked_link_rules: DEFAULT_BLOCKED,
  stale_after_days: 60,
  announcement: '',
  last_verified: null
});

const TEXT = { new_rider_reward: 80, offer_text: 300, where_to_find: 120, announcement: 400 };
const RULE_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(\/[a-z0-9_.~*-]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function safeHttps(u) {
  try { const x = new URL(String(u)); return x.protocol === 'https:' && !x.username && !x.password ? x.toString() : null; } catch (e) { return null; }
}
const money = (v, max) => (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= max ? Math.round(Number(v) * 100) / 100 : null);
const normRule = r => String(r || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
export const validRule = r => RULE_RE.test(normRule(r));

// data/program.json: every problem is reported, never silently dropped.
export function readProgram(raw) {
  const errors = [];
  const r = raw && typeof raw === 'object' ? raw : (errors.push('program.json must be a JSON object'), {});
  const known = new Set([...Object.keys(DEFAULT_SETTINGS), '_comment']);
  for (const k of Object.keys(r)) if (!known.has(k)) errors.push(`program.json: unknown setting "${k}"`);
  const s = { ...DEFAULT_SETTINGS };
  if (r.status !== undefined) { if (STATUSES.includes(r.status)) s.status = r.status; else errors.push(`program.json: status must be one of ${STATUSES.join(', ')}`); }
  for (const k of ['reward_amount', 'monthly_max']) if (r[k] !== undefined) { const v = money(r[k], 100000); if (v === null) errors.push(`program.json: ${k} must be a number`); else s[k] = v; }
  if (r.monthly_limit !== undefined) { if (Number.isInteger(r.monthly_limit) && r.monthly_limit >= 0) s.monthly_limit = r.monthly_limit; else errors.push('program.json: monthly_limit must be a whole number'); }
  for (const [k, max] of Object.entries(TEXT)) if (r[k] !== undefined) { if (typeof r[k] === 'string' && r[k].length <= max) s[k] = r[k].trim(); else errors.push(`program.json: ${k} must be text up to ${max} characters`); }
  for (const k of ['submissions_enabled', 'terms_verified']) if (r[k] !== undefined) { if (typeof r[k] === 'boolean') s[k] = r[k]; else errors.push(`program.json: ${k} must be true or false`); }
  if (r.terms_url) { if (safeHttps(r.terms_url)) s.terms_url = safeHttps(r.terms_url); else errors.push('program.json: terms_url must be an https:// link'); }
  if (r.sources !== undefined) {
    if (Array.isArray(r.sources) && r.sources.every(x => x && String(x.label || '').trim() && safeHttps(x.url))) s.sources = r.sources.map(x => ({ label: String(x.label).trim(), url: safeHttps(x.url) }));
    else errors.push('program.json: sources must be a list of { "label": "...", "url": "https://..." }');
  }
  for (const k of ['allowed_link_rules', 'blocked_link_rules']) if (r[k] !== undefined) {
    if (Array.isArray(r[k]) && r[k].every(validRule)) s[k] = [...new Set(r[k].map(normRule))];
    else errors.push(`program.json: ${k} must be a list like "host" or "host/path-prefix" (* = one path segment)`);
  }
  if (r.stale_after_days !== undefined) { if (Number.isInteger(r.stale_after_days) && r.stale_after_days >= 0) s.stale_after_days = r.stale_after_days; else errors.push('program.json: stale_after_days must be a whole number (0 = never)'); }
  if (r.last_verified) { if (DATE_RE.test(r.last_verified)) s.last_verified = r.last_verified; else errors.push('program.json: last_verified must be YYYY-MM-DD'); }
  return { settings: s, errors };
}

// Why posting is closed (empty = open).
export function submissionGates(s) {
  const closed = [];
  if (s.status !== 'live') closed.push('program_not_live');
  if (!s.submissions_enabled) closed.push('submissions_disabled');
  if (!s.terms_verified) closed.push('terms_not_verified');
  if (!s.allowed_link_rules.length) closed.push('link_format_not_confirmed');
  return closed;
}

// The public view published to the site.
export function publicProgram(s) {
  const closed = submissionGates(s);
  return {
    status: s.status,
    reward_amount: s.reward_amount,
    monthly_limit: s.monthly_limit,
    monthly_max: s.monthly_max,
    new_rider_reward: s.new_rider_reward || null,
    offer_text: s.offer_text || null,
    where_to_find: s.where_to_find || null,
    terms_url: s.terms_url || null,
    sources: s.sources,
    announcement: s.announcement || null,
    last_verified: s.last_verified,
    stale_after_days: s.stale_after_days,
    accepted_links: s.allowed_link_rules,
    submissions_open: closed.length === 0,
    closed_because: closed
  };
}

// ---- Links ----

const TRACKING_PARAM = /^(utm_[a-z]+|fbclid|gclid|mc_eid|igshid|si)$/i;

// Does a rule ("host" or "host/seg/…", '*' = any one segment) match this link?
// A host rule also covers its subdomains (www.tesla.com matches tesla.com).
export function ruleMatches(rule, host, path) {
  const r = normRule(rule);
  const slash = r.indexOf('/');
  const rHost = slash === -1 ? r : r.slice(0, slash);
  if (!(host === rHost || host.endsWith('.' + rHost))) return false;
  if (slash === -1) return true;
  const want = r.slice(slash + 1).split('/');
  const have = path.toLowerCase().split('/').filter(Boolean);
  if (have.length < want.length) return false;
  return want.every((seg, i) => seg === '*' || seg === have[i]);
}

export const LINK_ERRORS = {
  link_required: 'the link is missing',
  invalid_link: 'use the full https:// link exactly as the Robotaxi app shares it',
  vehicle_referral_link: 'that is a Tesla vehicle referral link (tesla.com/referral or ts.la), not a Robotaxi ride referral',
  link_format_not_confirmed: 'no allowed_link_rules are set in program.json yet, so no link can be listed',
  link_not_official: 'it does not match any allowed_link_rules in program.json'
};

// Validates and cleans a referral link against the rules. Never builds a URL;
// only cleans the one given (tracking parameters dropped, every other
// parameter kept in order).
export function normalizeLink(raw, settings) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { error: 'link_required' };
  const text = String(raw).trim();
  if (text.length > 500 || /[\s\u0000-\u001f\u007f<>"'`\\]/.test(text)) return { error: 'invalid_link' };
  let u;
  try { u = new URL(text); } catch (e) { return { error: 'invalid_link' }; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return { error: 'invalid_link' };
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('xn--') || host.includes('.xn--')) return { error: 'invalid_link' };
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : '';
  // Blocked first: Tesla VEHICLE referral formats are never a Robotaxi ride referral.
  if (settings.blocked_link_rules.some(r => ruleMatches(r, host, path))) return { error: 'vehicle_referral_link' };
  if (!settings.allowed_link_rules.length) return { error: 'link_format_not_confirmed' };
  if (!settings.allowed_link_rules.some(r => ruleMatches(r, host, path))) return { error: 'link_not_official' };
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k));
  const query = params.length ? '?' + new URLSearchParams(params).toString() : '';
  const sorted = params.length ? '?' + new URLSearchParams([...params].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))).toString() : '';
  return {
    value: `https://${host}${path}${query}`,
    norm: `${host.replace(/^www\./, '')}${path}${sorted}`.toLowerCase(),
    base: `${host.replace(/^www\./, '')}${path}`.toLowerCase()
  };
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

const hex = s => createHash('sha256').update(s).digest('hex');
// Each contributor's fixed place in the rotation (31-bit, same scheme as the client's window start).
export const rankFor = key => parseInt(hex('rank:' + key).slice(0, 8), 16) >>> 1;

// ---- Directory data ----

const LISTING_KEYS = new Set(['link', 'name', 'anonymous', 'contributor', 'listed', 'confirmed', 'status', 'issue', 'note']);
const NAME_RE = /^[\p{L}\p{M}\p{N} .'’-]{2,40}$/u;
const today = now => new Date(now).toISOString().slice(0, 10);

// data/referrals.json -> the published listings. Errors name the entry.
export function buildDirectory(settings, raw, now = Date.now()) {
  const errors = [];
  const list = raw && Array.isArray(raw.referrals) ? raw.referrals : (errors.push('referrals.json must look like { "referrals": [ ... ] }'), []);
  const seenLink = new Map(), seenContributor = new Map();
  const listings = [];
  const day = today(now);
  list.forEach((e, i) => {
    const where = `referrals.json entry ${i + 1}${e && e.contributor ? ` (${e.contributor})` : ''}`;
    const bad = m => errors.push(`${where}: ${m}`);
    if (!e || typeof e !== 'object') return bad('must be an object');
    for (const k of Object.keys(e)) if (!LISTING_KEYS.has(k)) bad(`unknown field "${k}"`);
    const link = normalizeLink(e.link, settings);
    if (link.error) bad(`link refused: ${LINK_ERRORS[link.error]}`);
    else if (link.value !== String(e.link).trim()) bad(`store the cleaned link "${link.value}" (tracking tags removed)`);
    const contributor = typeof e.contributor === 'string' ? e.contributor.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9-]{0,38}$/.test(contributor)) bad('contributor must be the submitter\'s GitHub username');
    if (e.anonymous !== undefined && typeof e.anonymous !== 'boolean') bad('anonymous must be true or false');
    const anonymous = e.anonymous === true;
    if (!anonymous && !(typeof e.name === 'string' && NAME_RE.test(e.name.trim()))) bad('name must be 2–40 letters (or set "anonymous": true)');
    if (typeof e.name === 'string' && /https?:|www\.|@/.test(e.name)) bad('name can\'t contain links or email addresses');
    for (const k of ['listed', 'confirmed']) if (!(typeof e[k] === 'string' && DATE_RE.test(e[k]) && !Number.isNaN(Date.parse(e[k])))) bad(`${k} must be a date like ${day}`);
    if (typeof e.listed === 'string' && e.listed > day) bad('listed is in the future');
    if (typeof e.confirmed === 'string' && e.confirmed > day) bad('confirmed is in the future');
    if (typeof e.listed === 'string' && typeof e.confirmed === 'string' && e.confirmed < e.listed) bad('confirmed is before listed');
    const status = e.status === undefined ? 'active' : e.status;
    if (!['active', 'paused'].includes(status)) bad('status must be "active" or "paused" (delete the entry to remove it)');
    if (e.issue !== undefined && !(Number.isInteger(e.issue) && e.issue > 0)) bad('issue must be the GitHub issue number');
    if (contributor) { if (seenContributor.has(contributor)) bad(`one listing per contributor: already listed in entry ${seenContributor.get(contributor)}`); else seenContributor.set(contributor, i + 1); }
    if (!link.error) { if (seenLink.has(link.norm)) bad(`duplicate link: same as entry ${seenLink.get(link.norm)}`); else seenLink.set(link.norm, i + 1); }
    if (link.error || status !== 'active') return;
    listings.push({
      id: hex('listing:' + link.norm).slice(0, 12),
      name: anonymous ? 'Anonymous' : e.name.trim(),
      anonymous,
      link: link.value,
      preview: maskLink(link.value),
      listed_on: e.listed,
      confirmed_on: e.confirmed,
      rank_key: rankFor(contributor)
    });
  });
  if (settings.status === 'ended') listings.length = 0;
  return { listings, contributors: seenContributor.size, errors };
}
