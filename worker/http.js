// Shared HTTP helpers: JSON responses, cookies, request checks, ids and time.

export const NO_STORE = { 'Cache-Control': 'private, no-store' };

export const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

export const fail = (error, status = 400, extra = {}) => json({ success: false, error, ...extra }, status);

export const sqlNow = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

// ---- Monthly cycle ----
// Listings, the "monthly limit reached" mark and self-reported rewards all run
// on calendar months in America/Chicago: a month starts at 12:00 AM Central on
// the 1st (05:00 or 06:00 UTC depending on daylight saving time). The hourly
// cron (worker/reset.js) deletes the previous month's listings shortly after.
export const RESET_TIME_ZONE = 'America/Chicago';
const MONTH_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: RESET_TIME_ZONE, year: 'numeric', month: '2-digit' });
export function monthOf(ms = Date.now()) {
  const p = Object.fromEntries(MONTH_FMT.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}`;
}
// When the month after `ms` starts (12:00 AM America/Chicago on the 1st), in ms.
export function nextMonthStart(ms = Date.now()) {
  const [y, m] = monthOf(ms).split('-').map(Number);
  const next = monthOf(Date.UTC(y, m, 1, 12));
  for (let h = 0; h <= 14; h++) {
    const t = Date.UTC(y, m, 1, h);
    if (monthOf(t) === next && monthOf(t - 1) !== next) return t;
  }
  throw new Error('no month start found');
}
export const newId = () => crypto.randomUUID();
export const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function randomToken(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function readJson(request, max = 16384) {
  const type = request.headers.get('Content-Type') || '';
  if (!/^application\/json\b/i.test(type)) return null;
  const text = await request.text();
  if (text.length > max) return null;
  try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
}

// ---- Split hosting: the frontend and the API are on different sites ----
// FRONTEND_URL  the GitHub Pages site, with its base path:
//               https://parkersmithh.github.io/RobotaxiCodes/
// API_URL       this Worker's public origin (OAuth redirect URI, /go links):
//               https://robotaxi-codes.contactjoeclos.workers.dev
// ALLOWED_ORIGINS  comma-separated origins allowed to call the API from a
//               browser (CORS). Exact matches only, never '*'.
export function frontendBase(env) {
  try { const u = new URL(env.FRONTEND_URL); return u.origin + u.pathname.replace(/\/?$/, '/'); } catch (e) { return null; }
}
// A page on the frontend: frontendUrl(env, '/dashboard') -> https://…/RobotaxiCodes/dashboard
export function frontendUrl(env, path = '/') {
  const base = frontendBase(env) || '/';
  return base + String(path || '/').replace(/^\/+/, '');
}
export function apiOrigin(env, request) {
  try { return new URL(env.API_URL).origin; } catch (e) { return new URL(request.url).origin; }
}
export const allowedOrigins = env => String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(o => /^https?:\/\/[^/*]+$/.test(o));
export const originAllowed = (env, origin) => !!origin && allowedOrigins(env).includes(origin);

// CORS for browser calls from the frontend. Credentials (cookies) are never
// used across sites, so there is no Access-Control-Allow-Credentials; the
// session travels in the Authorization header, which a page can only send
// after a successful preflight from an allowed origin.
export function corsHeaders(env, request) {
  const origin = request.headers.get('Origin');
  const h = { Vary: 'Origin' };
  if (!originAllowed(env, origin)) return h;
  return {
    ...h,
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600'
  };
}

// The session token, from "Authorization: Bearer <token>".
export function bearerToken(request) {
  const m = (request.headers.get('Authorization') || '').match(/^Bearer ([A-Za-z0-9_-]{20,100})$/);
  return m ? m[1] : null;
}

// ---- Cookies (only the short-lived OAuth state cookie, on the Worker's own site) ----
// HTTPS sites use the __Host- prefix (Secure, Path=/, no Domain). A plain-http
// local origin (wrangler dev on http://localhost) can't, so it gets the bare name.
export function cookieName(env, base) {
  return secureSite(env) ? `__Host-${base}` : base;
}
export const secureSite = env => !String(env.API_URL || 'https://').startsWith('http://');

export function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

export function setCookie(env, base, value, { maxAge } = {}) {
  const parts = [`${cookieName(env, base)}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (secureSite(env)) parts.push('Secure');
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  return parts.join('; ');
}
export const clearCookie = (env, base) => setCookie(env, base, '', { maxAge: 0 });

// ---- Write protection ----
// Sessions are bearer tokens, not cookies, so a cross-site page can't ride on
// them (no CSRF). As defense in depth, every state-changing API call must also
// come from an allowed origin and send JSON, which forces a CORS preflight.
export function allowedWrite(env, request) {
  if (request.method === 'GET' || request.method === 'HEAD') return true;
  if (!originAllowed(env, request.headers.get('Origin'))) return false;
  if (request.method === 'DELETE') return true;
  return /^application\/json\b/i.test(request.headers.get('Content-Type') || '');
}
