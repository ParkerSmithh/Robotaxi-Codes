// Robotaxi Codes Worker (API_URL, https://robotaxi-codes.contactjoeclos.workers.dev):
//   /*                the site itself, from Workers Static Assets (dist-worker/,
//                     built by scripts/build.mjs --target worker). Signed-in pages
//                     live here, same-origin with the API (HttpOnly session cookie).
//   /api/*            JSON API. The public GitHub Pages copy of the site
//                     (FRONTEND_URL) may READ public data cross-origin (CORS, GET
//                     only, ALLOWED_ORIGINS); every write must come from this origin.
//   /oauth/google/*   Google sign-in (see auth.js)
//   /go/:id           302 to a listing's link
//   cron "0 * * * *"  the monthly reset (worker/reset.js)
// Only /api/*, /oauth/* and /go/* run this code (wrangler.jsonc
// assets.run_worker_first); everything else is served as static files.
//
// Bindings (wrangler.jsonc): robotaxi_codes_db (D1 robotaxi-codes-db),
// robotaxi_codes_sessions (KV robotaxi-codes-sessions), ASSETS (static files).

import { fail, allowedWrite, corsHeaders, originAllowed } from './http.js';
import { startOAuth, handleCallback, signOut, signOutEverywhere, sessionInfo } from './auth.js';
import {
  apiProgram, apiListReferrals, apiRandomReferral, apiGetReferral, goToReferral, apiMe, apiUpdateProfile, apiDeleteAccount,
  apiCreateListing, apiEditListing, apiReplaceListing, apiListingAction, apiUpdateRewards, apiReportReferral
} from './referrals.js';
import { monthlyReset } from './reset.js';
import { apiOverview, apiAdminListings, apiAdminListingAction, apiAdminUsers, apiAdminUserAction, apiDuplicates, apiAdminSettings, apiAudit } from './admin.js';

// Responses are JSON or redirects, never pages: nothing here may be framed or run.
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-site',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains'
};
function finish(response, env, request, api) {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!r.headers.has(k)) r.headers.set(k, v);
  if (api) {
    // Public GETs are readable by the GitHub Pages site (CORS), never with credentials.
    const cors = corsHeaders(env, request);
    if (cors['Access-Control-Allow-Origin']) r.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
  }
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

  if (!path.startsWith('/api/')) return fail('not_found', 404);

  // CORS preflight: the Pages site only ever makes simple GETs, so only those are allowed.
  if (m === 'OPTIONS') {
    const method = request.headers.get('Access-Control-Request-Method');
    if (!originAllowed(env, request.headers.get('Origin')) || !['GET', 'HEAD'].includes(method)) return new Response(null, { status: 403 });
    return new Response(null, { status: 204 });
  }
  if (!allowedWrite(env, request)) return fail('cross_site_request', 403);

  if (path === '/api/auth/session' && m === 'GET') return sessionInfo(request, env);
  if (path === '/api/auth/signout' && m === 'POST') return signOut(request, env);
  if (path === '/api/auth/signout-all' && m === 'POST') return signOutEverywhere(request, env);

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
    const pathname = new URL(request.url).pathname;
    // Static files (only reached here when run_worker_first doesn't match, e.g. tests).
    if (env.ASSETS && !/^\/(api|oauth|go)(\/|$)/.test(pathname)) return env.ASSETS.fetch(request);
    const api = pathname.startsWith('/api/');
    try {
      return finish(await route(request, env, ctx), env, request, api);
    } catch (e) {
      console.error(JSON.stringify({ event: 'unhandled', message: String(e && e.message), path: new URL(request.url).pathname }));
      return finish(fail('server_error', 500), env, request, api);
    }
  },

  // Cron "0 * * * *": delete last month's listings once 12:00 AM Central passes.
  async scheduled(controller, env, ctx) {
    const result = await monthlyReset(env, controller.scheduledTime || Date.now());
    console.log(JSON.stringify({ event: 'monthly_reset', cron: controller.cron, ...result }));
    return result;
  }
};
