// Program settings (settings.program) and referral link validation.
//
// Everything about Tesla's program shown on the site comes from here, and every
// value is editable in Admin. Public submissions open only when ALL gates pass:
// status 'live', submissions_enabled, terms_verified, a link format (the
// referral URL template or an allow rule), and (in production) Turnstile.
//
// referral_url_template is the TEMPORARY official format, e.g.
// "https://tesla.com/robotaxi/{code}". A contributor can paste the full link or
// just the code; either way the stored link is the template with the code filled
// in, so every listing has exactly the same shape.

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
  referral_url_template: '',
  allowed_link_rules: [],
  blocked_link_rules: DEFAULT_BLOCKED,
  stale_after_days: 60,
  announcement: '',
  last_verified: null
});

const TEXT = { new_rider_reward: 80, offer_text: 300, where_to_find: 120, announcement: 400 };
const RULE_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(\/[a-z0-9_.~*-]+)*$/;

export function safeHttps(u) {
  try { const x = new URL(String(u)); return x.protocol === 'https:' && !x.username && !x.password ? x.toString() : null; } catch (e) { return null; }
}
const money = (v, max) => (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= max ? Math.round(Number(v) * 100) / 100 : null);
// A referral code: letters, digits, '-' and '_', 3–64 characters.
export const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const CODE_TOKEN = '{code}';

// A usable template: https, no credentials/port/query/fragment, exactly one
// {code}, and it fills a whole path segment (never the host).
export function parseTemplate(t) {
  if (typeof t !== 'string' || !t.trim()) return null;
  t = t.trim();
  const at = t.indexOf(CODE_TOKEN);
  if (at === -1 || t.indexOf(CODE_TOKEN, at + 1) !== -1 || t.length > 200) return null;
  let u;
  try { u = new URL(t.replace(CODE_TOKEN, 'CODE')); } catch (e) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash) return null;
  const host = u.hostname.toLowerCase();
  if (!RULE_RE.test(host)) return null;
  const segs = u.pathname.split('/').filter(Boolean);
  const i = segs.indexOf('CODE');
  if (i === -1 || segs.lastIndexOf('CODE') !== i || !segs.every(x => /^[A-Za-z0-9_.~-]+$/.test(x))) return null;
  return { template: `https://${host}/${segs.map(x => (x === 'CODE' ? CODE_TOKEN : x)).join('/')}`, host, segs, index: i };
}
const fillTemplate = (tp, code) => tp.template.replace(CODE_TOKEN, code);

const normRule = r => String(r || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
export const validRule = r => RULE_RE.test(normRule(r));

export function normalizeSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const s = { ...DEFAULT_SETTINGS };
  if (STATUSES.includes(r.status)) s.status = r.status;
  for (const k of ['reward_amount', 'monthly_max']) { const v = money(r[k], 100000); if (v !== null) s[k] = v; }
  if (Number.isInteger(Number(r.monthly_limit)) && Number(r.monthly_limit) >= 0 && Number(r.monthly_limit) <= 10000) s.monthly_limit = Number(r.monthly_limit);
  for (const [k, max] of Object.entries(TEXT)) s[k] = typeof r[k] === 'string' ? r[k].trim().slice(0, max) : '';
  s.submissions_enabled = r.submissions_enabled === true;
  s.terms_verified = r.terms_verified === true;
  s.terms_url = safeHttps(r.terms_url) || '';
  s.sources = Array.isArray(r.sources) ? r.sources.map(x => ({ label: String((x && x.label) || '').trim().slice(0, 120), url: safeHttps(x && x.url) })).filter(x => x.label && x.url).slice(0, 10) : [];
  const rules = (v, fallback) => (Array.isArray(v) ? [...new Set(v.map(normRule).filter(x => RULE_RE.test(x)))].slice(0, 20) : fallback);
  const tp = parseTemplate(r.referral_url_template);
  s.referral_url_template = tp ? tp.template : '';
  s.allowed_link_rules = rules(r.allowed_link_rules, []);
  s.blocked_link_rules = rules(r.blocked_link_rules, [...DEFAULT_BLOCKED]);
  if (Number.isInteger(Number(r.stale_after_days)) && Number(r.stale_after_days) >= 0 && Number(r.stale_after_days) <= 3650) s.stale_after_days = Number(r.stale_after_days);
  s.last_verified = typeof r.last_verified === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.last_verified) ? r.last_verified : null;
  return s;
}

// An admin's update: a wrong field is an error, never silently dropped.
export function validateSettings(input) {
  if (!input || typeof input !== 'object') return { error: 'invalid_settings' };
  if (input.status !== undefined && !STATUSES.includes(input.status)) return { error: 'invalid_status' };
  for (const k of ['submissions_enabled', 'terms_verified']) if (input[k] !== undefined && typeof input[k] !== 'boolean') return { error: `invalid_${k}` };
  for (const k of ['reward_amount', 'monthly_max']) if (input[k] !== undefined && money(input[k], 100000) === null) return { error: `invalid_${k}` };
  if (input.monthly_limit !== undefined && !(Number.isInteger(Number(input.monthly_limit)) && Number(input.monthly_limit) >= 0)) return { error: 'invalid_monthly_limit' };
  if (input.referral_url_template !== undefined && input.referral_url_template !== '' && !parseTemplate(input.referral_url_template)) return { error: 'invalid_referral_url_template' };
  for (const k of ['allowed_link_rules', 'blocked_link_rules']) {
    if (input[k] !== undefined && (!Array.isArray(input[k]) || !input[k].every(validRule))) return { error: `invalid_${k}` };
  }
  if (input.terms_url && !safeHttps(input.terms_url)) return { error: 'invalid_terms_url' };
  if (input.sources !== undefined && (!Array.isArray(input.sources) || !input.sources.every(x => x && String(x.label || '').trim() && safeHttps(x.url)))) return { error: 'invalid_sources' };
  if (input.last_verified && !/^\d{4}-\d{2}-\d{2}$/.test(input.last_verified)) return { error: 'invalid_date' };
  return { settings: normalizeSettings(input) };
}

export async function readSettings(sql) {
  const row = await sql.prepare(`SELECT value, updated_at FROM settings WHERE key = 'program'`).first();
  let raw = null;
  try { raw = row ? JSON.parse(row.value) : null; } catch (e) { raw = null; }
  return normalizeSettings(raw);
}

// Why public submissions are closed (empty = open).
export function submissionGates(s, env = {}) {
  const closed = [];
  if (s.status !== 'live') closed.push('program_not_live');
  if (!s.submissions_enabled) closed.push('submissions_disabled');
  if (!s.terms_verified) closed.push('terms_not_verified');
  if (!s.referral_url_template && !s.allowed_link_rules.length) closed.push('link_format_not_confirmed');
  if (env.ENVIRONMENT === 'production' && !env.TURNSTILE_SECRET_KEY) closed.push('turnstile_not_configured');
  return closed;
}
export const submissionsOpen = (s, env) => submissionGates(s, env).length === 0;

// The public view: no internal rules beyond what helps a contributor.
export function publicProgram(s, env) {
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
    link_format: s.referral_url_template || null,
    link_example: s.referral_url_template ? s.referral_url_template.replace(CODE_TOKEN, 'YOURCODE') : null,
    submissions_open: submissionsOpen(s, env)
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

// Validates and normalizes a submitted referral link against the CURRENT rules.
// With a referral URL template, the result is always the template filled with
// the code (from a bare code or a matching link; any query string is dropped).
// Links matching an allow rule are only cleaned (tracking parameters dropped,
// every other parameter kept in order).
export function normalizeLink(raw, settings) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { error: 'link_required' };
  let text = String(raw).trim();
  if (text.length > 500 || /[\s\u0000-\u001f\u007f<>"'`\\]/.test(text)) return { error: 'invalid_link' };
  const tp = parseTemplate(settings.referral_url_template);
  // A bare code (no scheme, no slash) only makes sense with a template.
  if (!/[/:.]/.test(text)) {
    if (!tp) return { error: settings.allowed_link_rules.length ? 'invalid_link' : 'link_format_not_confirmed' };
    if (!CODE_RE.test(text)) return { error: 'invalid_code' };
    text = fillTemplate(tp, text);
  }
  let u;
  try { u = new URL(text); } catch (e) { return { error: 'invalid_link' }; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return { error: 'invalid_link' };
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('xn--') || host.includes('.xn--')) return { error: 'invalid_link' };
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : '';
  // Blocked first: Tesla VEHICLE referral formats are never a Robotaxi ride referral.
  if (settings.blocked_link_rules.some(r => ruleMatches(r, host, path))) return { error: 'vehicle_referral_link' };
  if (tp) {
    const segs = path.split('/').filter(Boolean);
    const want = tp.segs;
    const sameHost = host.replace(/^www\./, '') === tp.host.replace(/^www\./, '');
    const shape = segs.length === want.length && want.every((w, i) => i === tp.index || w.toLowerCase() === segs[i].toLowerCase());
    if (sameHost && shape) {
      let code;
      try { code = decodeURIComponent(segs[tp.index]); } catch (e) { return { error: 'invalid_code' }; }
      if (!CODE_RE.test(code)) return { error: 'invalid_code' };
      const value = fillTemplate(tp, code);
      const norm = value.replace(/^https:\/\/(www\.)?/, '').toLowerCase();
      return { value, norm, base: norm };
    }
  }
  if (!tp && !settings.allowed_link_rules.length) return { error: 'link_format_not_confirmed' };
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

// Is a STORED link still acceptable under the current rules? (/go/:id re-checks.)
export function linkStillAllowed(link, settings) {
  const r = normalizeLink(link, settings);
  return !r.error && r.value === link;
}
