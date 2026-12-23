// Shared HTTP helpers: JSON responses, cookies, request checks, ids and time.

export const NO_STORE = { 'Cache-Control': 'private, no-store' };

export const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

export const fail = (error, status = 400, extra = {}) => json({ success: false, error, ...extra }, status);

export const sqlNow = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
export const monthOf = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 7);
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

// ---- Cookies ----
// HTTPS sites use the __Host- prefix (Secure, Path=/, no Domain). A plain-http
// local origin (wrangler dev on http://localhost) can't, so it gets the bare name.
export function cookieName(env, base) {
  return secureSite(env) ? `__Host-${base}` : base;
}
export const secureSite = env => !String(env.SITE_URL || 'https://').startsWith('http://');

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

// ---- CSRF ----
// Session cookies are SameSite=Lax; in addition, every state-changing API call
// must come from this site's own pages (Origin header equal to the origin the
// request reached) and send JSON (a cross-site HTML form can't).
export function sameOriginWrite(request) {
  if (request.method === 'GET' || request.method === 'HEAD') return true;
  const origin = request.headers.get('Origin');
  if (!origin || origin !== new URL(request.url).origin) return false;
  if (request.method === 'DELETE') return true;
  return /^application\/json\b/i.test(request.headers.get('Content-Type') || '');
}

export function siteOrigin(env, request) {
  try { return new URL(env.SITE_URL).origin; } catch (e) { return new URL(request.url).origin; }
}
