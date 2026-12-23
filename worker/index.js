// Robotaxi Codes Worker: the BACKEND only. The pages are static files on GitHub
// Pages (FRONTEND_URL, https://parkersmithh.github.io/RobotaxiCodes/); this
// Worker (API_URL, https://robotaxi-codes.contactjoeclos.workers.dev) serves:
//   /api/*            JSON API, called cross-origin from the pages (CORS, allowlist only)
//   /oauth/google/*   Google sign-in (top-level navigations, see auth.js)
//   /go/:id           302 to a listing's link (top-level navigation)
//   cron "0 * * * *"  the monthly reset (worker/reset.js)
//
// Bindings (wrangler.jsonc): robotaxi_codes_db (D1 robotaxi-codes-db),
// robotaxi_codes_sessions (KV robotaxi-codes-sessions).

import { fail, allowedWrite, corsHeaders, originAllowed, frontendUrl } from './http.js';
import { startOAuth, handleCallback, exchangeHandoff, signOut, sessionInfo } from './auth.js';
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
    // Readable from the allowed frontend origins only; CORP must allow that.
    r.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    for (const [k, v] of Object.entries(corsHeaders(env, request))) r.headers.set(k, v);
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

  if (!path.startsWith('/api/')) {
    // The Worker has no pages: send people to the site.
    if (path === '/' && m === 'GET') return Response.redirect(frontendUrl(env, '/'), 302);
    // The legal pages live on the site too; these addresses just forward there.
    if ((path === '/privacy' || path === '/terms') && m === 'GET') return Response.redirect(frontendUrl(env, path), 302);
    return fail('not_found', 404);
  }

  // CORS preflight: only for allowed origins, only the methods and headers we use.
  if (m === 'OPTIONS') {
    if (!originAllowed(env, request.headers.get('Origin'))) return new Response(null, { status: 403 });
    return new Response(null, { status: 204 });
  }
  if (!allowedWrite(env, request)) return fail('cross_site_request', 403);

  if (path === '/api/auth/session' && m === 'GET') return sessionInfo(request, env);
  if (path === '/api/auth/exchange' && m === 'POST') return exchangeHandoff(request, env);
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
    const api = new URL(request.url).pathname.startsWith('/api/');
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
