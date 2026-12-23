// Robotaxi Codes Worker: one origin for the static site (./public via the ASSETS
// binding) and the API. The Worker runs first only for /api/*, /oauth/*, /go/*,
// /dashboard and /admin (wrangler.jsonc assets.run_worker_first); every other
// path is a static file with the headers in public/_headers.

import { fail, sameOriginWrite } from './http.js';
import { startOAuth, handleCallback, signOut, sessionInfo, viewer } from './auth.js';
import {
  apiProgram, apiListReferrals, apiRandomReferral, apiGetReferral, goToReferral, apiMe, apiUpdateProfile, apiDeleteAccount,
  apiCreateListing, apiEditListing, apiReplaceListing, apiListingAction, apiUpdateRewards, apiReportReferral
} from './referrals.js';
import { apiOverview, apiAdminListings, apiAdminListingAction, apiAdminUsers, apiAdminUserAction, apiDuplicates, apiAdminSettings, apiAudit } from './admin.js';

// Same policy as public/_headers (style attributes allowed; scripts only from self and Turnstile).
const CSP = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.googleusercontent.com; font-src 'self'; connect-src 'self'; frame-src https://challenges.cloudflare.com; form-action 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'";
const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()'
};
function secure(response) {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!r.headers.has(k)) r.headers.set(k, v);
  if (!r.headers.has('Strict-Transport-Security')) r.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  return r;
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const m = request.method;

  if (path === '/oauth/google/start' && m === 'GET') return startOAuth(request, env);
  if (path === '/oauth/google/callback' && m === 'GET') return handleCallback(request, env);
  const go = path.match(/^\/go\/([^/]+)$/);
  if (go && m === 'GET') return goToReferral(request, env, go[1]);

  // Server-side gate for the private pages (the APIs check again on every call).
  const priv = path.match(/^\/(dashboard|admin)(\.html)?$/);
  if (priv) {
    const page = `/${priv[1]}`;
    const user = await viewer(request, env);
    if (!user) return Response.redirect(new URL(`/signin?returnTo=${encodeURIComponent(page)}`, url).toString(), 302);
    if (page === '/admin' && (user.role !== 'admin' || user.status !== 'active')) return Response.redirect(new URL('/dashboard', url).toString(), 302);
    if (priv[2]) return Response.redirect(new URL(page, url).toString(), 302);
    // The extensionless path: assets' auto-trailing-slash serves dashboard.html for it.
    const asset = await env.ASSETS.fetch(new Request(new URL(page, url), request));
    const r = new Response(asset.body, asset);
    r.headers.set('Cache-Control', 'private, no-store');
    r.headers.set('X-Robots-Tag', 'noindex');
    return r;
  }

  if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
  if (!sameOriginWrite(request)) return fail('cross_site_request', 403);

  if (path === '/api/auth/session' && m === 'GET') return sessionInfo(request, env);
  if (path === '/api/auth/signout' && m === 'POST') return signOut(request, env);

  if (path === '/api/program' && m === 'GET') return apiProgram(request, env, ctx);
  if (path === '/api/referrals' && m === 'GET') return apiListReferrals(request, env, ctx);
  if (path === '/api/referrals/random' && m === 'GET') return apiRandomReferral(request, env);
  const report = path.match(/^\/api\/referrals\/([^/]+)\/report$/);
  if (report && m === 'POST') return apiReportReferral(request, env, report[1]);
  const one = path.match(/^\/api\/referrals\/([^/]+)$/);
  if (one && m === 'GET') return apiGetReferral(request, env, ctx, one[1]);

  if (path === '/api/me' && m === 'GET') return apiMe(request, env);
  if (path === '/api/me' && m === 'DELETE') return apiDeleteAccount(request, env);
  if (path === '/api/me/profile' && m === 'PATCH') return apiUpdateProfile(request, env);
  if (path === '/api/me/rewards' && m === 'PUT') return apiUpdateRewards(request, env);
  if (path === '/api/me/listing' && m === 'POST') return apiCreateListing(request, env);
  if (path === '/api/me/listing' && m === 'PUT') return apiEditListing(request, env);
  if (path === '/api/me/listing' && m === 'DELETE') return apiListingAction(request, env, 'delete');
  if (path === '/api/me/listing/replace' && m === 'POST') return apiReplaceListing(request, env);
  const act = path.match(/^\/api\/me\/listing\/(pause|resume|confirm|limit)$/);
  if (act && m === 'POST') return apiListingAction(request, env, act[1]);

  if (path === '/api/admin/overview' && m === 'GET') return apiOverview(request, env);
  if (path === '/api/admin/listings' && m === 'GET') return apiAdminListings(request, env);
  const al = path.match(/^\/api\/admin\/listings\/([^/]+)$/);
  if (al && m === 'POST') return apiAdminListingAction(request, env, al[1]);
  if (path === '/api/admin/users' && m === 'GET') return apiAdminUsers(request, env);
  const au = path.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (au && m === 'POST') return apiAdminUserAction(request, env, au[1]);
  if (path === '/api/admin/duplicates' && m === 'GET') return apiDuplicates(request, env);
  if (path === '/api/admin/settings' && (m === 'GET' || m === 'PUT')) return apiAdminSettings(request, env);
  if (path === '/api/admin/audit' && m === 'GET') return apiAudit(request, env);

  return fail('not_found', 404);
}

export default {
  async fetch(request, env, ctx) {
    try {
      return secure(await route(request, env, ctx));
    } catch (e) {
      console.error(JSON.stringify({ event: 'unhandled', message: String(e && e.message), path: new URL(request.url).pathname }));
      return secure(fail('server_error', 500));
    }
  }
};
