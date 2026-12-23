/* Robotaxi Codes shared runtime (every page). From the source project's js/main.js:
   nav indicator, header menu, toasts, avatars, sign-in return links; plus the
   account menu, program values and Turnstile.

   Split hosting: these pages are on GitHub Pages under a base path
   (<meta name="rc-base">, "/RobotaxiCodes"), and the API is a Cloudflare Worker
   on another site (<meta name="rc-api">). Cross-site cookies are unreliable
   (Safari, Firefox and Chrome restrict third-party cookies), so the session is
   a bearer token kept in this site's localStorage and sent only to the API, in
   the Authorization header. It is obtained through a one-time handoff code and
   a verifier that never leaves this browser tab (see worker/auth.js). */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const metaContent = n => { const m = document.querySelector(`meta[name="${n}"]`); return m ? m.getAttribute('content') : ''; };
  const BASE = (metaContent('rc-base') || '').replace(/\/$/, '');
  const API = (metaContent('rc-api') || location.origin).replace(/\/$/, '');
  // A page on this site: url('/submit') -> /RobotaxiCodes/submit
  const url = p => BASE + (p && p[0] === '/' ? p : '/' + (p || ''));
  // A Worker address that the browser opens directly (top-level), e.g. /go/:id.
  const apiUrl = p => API + p;
  // The current page relative to the base path ("/submit?x=1").
  const pagePath = () => { const p = location.pathname; return (p.startsWith(BASE + '/') ? p.slice(BASE.length) : p) + location.search; };

  /* ---- Session token ---- */
  const TOKEN_KEY = 'rc_session';
  const VERIFIER_KEY = 'rc_login_verifier';
  const store = {
    get() { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } },
    set(v) { try { localStorage.setItem(TOKEN_KEY, v); } catch (e) { /* storage blocked: signed out */ } },
    clear() { try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ } }
  };
  const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const randomVerifier = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
  const sha256b64url = async s => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));

  const ERRORS = {
    network: 'Couldn\'t reach Robotaxi Codes. Check your connection and try again.',
    sign_in_required: 'Sign in to continue.',
    account_suspended: 'This account is suspended.',
    submissions_closed: 'Publishing referrals isn\'t open yet.',
    link_required: 'Paste your Robotaxi referral link.',
    invalid_link: 'Use the full https:// referral link exactly as the Robotaxi app shares it, or just your referral code.',
    invalid_code: 'Referral codes are 3–64 letters, numbers, dashes or underscores.',
    vehicle_referral_link: 'That\'s a Tesla vehicle referral link (tesla.com/referral or ts.la). Only Robotaxi ride referral links can be listed.',
    link_format_not_confirmed: 'Tesla\'s official Robotaxi referral link format hasn\'t been confirmed yet, so links can\'t be accepted.',
    link_not_official: 'That doesn\'t match the official Tesla Robotaxi referral link format.',
    already_listed: 'You already have a referral listed. Edit it from your dashboard.',
    monthly_listing_used: 'You\'ve already posted your referral for this month. You can post again when the new month starts (12:00 AM Central on the 1st).',
    duplicate_link: 'That referral link is already listed.',
    link_removed_by_moderation: 'That link was removed by moderation and can\'t be listed again.',
    rate_limited: 'Too many changes in a short time. Try again later.',
    turnstile_failed: 'The security check didn\'t pass. Please try again.',
    no_listing: 'You don\'t have a referral listed.',
    not_active: 'Your referral isn\'t active.', not_paused: 'Your referral isn\'t paused.',
    invalid_display_name: 'Use 2–40 characters, without links or email addresses.',
    invalid_rewards: 'Enter a whole number from 0 to 1000.',
    invalid_reason: 'Choose a reason.', already_reported: 'You\'ve already reported this referral.', cannot_report_own: 'You can\'t report your own referral.',
    not_found: 'That referral is no longer available.', forbidden: 'Admins only.', reason_required: 'Give a reason.',
    cannot_target_self: 'You can\'t do that to your own account.', cross_site_request: 'Request blocked. Reload the page and try again.',
    invalid_referral_url_template: 'Use an https:// address with {code} as one whole path segment, e.g. https://tesla.com/robotaxi/{code}.',
    not_restorable: 'That listing can\'t be restored (it isn\'t from this month, or isn\'t taken down).',
    server_error: 'Something went wrong on our side. Please try again.'
  };
  const errorText = (j, fallback) => (j && ERRORS[j.error]) || fallback || 'Something went wrong. Please try again.';

  // Calls the Worker API ("/api/..."). No cookies are sent (credentials: omit);
  // the session token, when there is one, goes in the Authorization header.
  async function rawApi(path, { method = 'GET', body } = {}) {
    const init = { method, mode: 'cors', credentials: 'omit', headers: {}, cache: 'no-store', referrerPolicy: 'strict-origin-when-cross-origin' };
    const token = store.get();
    if (token) init.headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    let r;
    try { r = await fetch(API + path, init); } catch (e) { return { ok: false, status: 0, json: { error: 'network' } }; }
    let json = null;
    try { json = await r.json(); } catch (e) { json = null; }
    if (r.status === 401 && token) store.clear();   // expired or signed out elsewhere
    return { ok: r.ok, status: r.status, json };
  }

  /* ---- Finishing a sign-in: the Worker sent us back with #rc_auth=<one-time code> ---- */
  async function finishSignIn() {
    const m = location.hash.match(/(?:^#|&)rc_auth=([A-Za-z0-9_-]{20,100})(?:&|$)/);
    if (!m) return;
    // Remove the code from the address bar and history before anything else.
    history.replaceState(null, '', location.pathname + location.search);
    let verifier = null;
    try { verifier = sessionStorage.getItem(VERIFIER_KEY); sessionStorage.removeItem(VERIFIER_KEY); } catch (e) { verifier = null; }
    if (!verifier) { location.replace(url('/signin') + '#rc_error=invalid_state'); return new Promise(() => {}); }
    const r = await rawApi('/api/auth/exchange', { method: 'POST', body: { code: m[1], verifier } });
    if (!r.ok || !r.json || !r.json.token) {
      location.replace(url('/signin') + '#rc_error=' + encodeURIComponent((r.json && r.json.error === 'account_suspended') ? 'suspended' : 'invalid_state'));
      return new Promise(() => {});
    }
    store.set(r.json.token);
  }
  const authReady = finishSignIn();

  const api = async (path, opts) => { await authReady; return rawApi(path, opts); };

  // Starts Google sign-in on the Worker, coming back to `returnTo` on this site.
  async function startSignIn(returnTo) {
    const verifier = randomVerifier();
    try { sessionStorage.setItem(VERIFIER_KEY, verifier); } catch (e) { toast('Sign-in needs browser storage. Allow it for this site and try again.', 'error'); return; }
    const q = new URLSearchParams({ returnTo: returnTo || '/', challenge: await sha256b64url(verifier) });
    location.assign(`${API}/oauth/google/start?${q}`);
  }

  /* ---- Toasts (aria-live) ---- */
  function toast(message, type = 'info') {
    let root = $('toastRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'toastRoot';
      root.setAttribute('role', 'status');
      root.setAttribute('aria-live', 'polite');
      document.body.appendChild(root);
    }
    const el = document.createElement('div');
    el.className = `toast glass toast-${type}`;
    el.textContent = message;
    root.appendChild(el);
    requestAnimationFrame(() => el.classList.add('is-visible'));
    setTimeout(() => { el.classList.remove('is-visible'); setTimeout(() => el.remove(), 350); }, 3200);
  }

  /* ---- Avatars: Google picture or initials ---- */
  const initials = name => (String(name || '').trim().split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('') || '?').toUpperCase();
  const safePic = u => (typeof u === 'string' && /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//.test(u) ? u : null);
  function avatarHtml(person) {
    if (!person || person.anonymous) return '<span aria-hidden="true">?</span>';
    const pic = safePic(person.avatar_url);
    return pic ? `<img src="${esc(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-initials="${esc(initials(person.name || person.display_name))}">`
      : `<span aria-hidden="true">${esc(initials(person.name || person.display_name))}</span>`;
  }

  /* ---- Copy, with a temporary "Copied" state on the button ---- */
  async function copy(text, btn, done = 'Link copied') {
    if (!text) return false;
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const t = document.createElement('textarea');
      t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(t); t.select();
      try { ok = document.execCommand('copy'); } catch (x) { ok = false; }
      t.remove();
    }
    toast(ok ? done : 'Copy failed. Select the link and copy it manually.', ok ? 'success' : 'error');
    if (ok && btn) {
      const label = btn.querySelector('[data-label]') || btn;
      const before = label.textContent;
      btn.classList.add('is-copied');
      label.textContent = 'Copied';
      clearTimeout(btn._copiedTimer);
      btn._copiedTimer = setTimeout(() => { btn.classList.remove('is-copied'); label.textContent = before; }, 2000);
    }
    return ok;
  }

  /* ---- Navigation ---- */
  function initNav() {
    const current = document.documentElement.dataset.nav;
    document.querySelectorAll('[data-nav]').forEach(a => {
      if (a.tagName !== 'A') return;
      if (a.dataset.nav === current) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    const ind = $('navIndicator');
    const active = document.querySelector('.site-nav a[aria-current="page"]');
    if (ind && active) {
      const place = () => {
        const w = active.offsetWidth;
        ind.classList.toggle('is-active', w > 0);
        ind.style.width = w + 'px';
        ind.style.transform = `translateX(${active.offsetLeft}px)`;
      };
      place();
      window.addEventListener('resize', place);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(place).catch(() => {});
    }
    const btn = $('siteMenuButton'), menu = $('siteMenu');
    if (!btn || !menu) return;
    const set = (open, refocus) => {
      menu.classList.toggle('is-open', open);
      btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-label', open ? 'Close menu' : 'Menu');
      if (!open && refocus) btn.focus();
    };
    btn.addEventListener('click', () => set(!menu.classList.contains('is-open')));
    document.addEventListener('click', e => { if (menu.classList.contains('is-open') && !menu.contains(e.target) && !btn.contains(e.target)) set(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && menu.classList.contains('is-open')) set(false, true); });
  }

  /* ---- Sign-in links come back to this page ---- */
  function signInHref(target) {
    const path = target || pagePath();
    if (!/^\/(?!\/)/.test(path) || /^\/(signin|api\/|oauth\/|go\/)/.test(path)) return url('/signin');
    return url('/signin') + '?returnTo=' + encodeURIComponent(path);
  }
  function initSignInLinks() { document.querySelectorAll('a[data-signin]').forEach(a => a.setAttribute('href', signInHref())); }

  /* ---- Session and the account menu ---- */
  let sessionPromise = null;
  const session = () => (sessionPromise = sessionPromise || api('/api/auth/session').then(r => (r.ok ? r.json : { signed_in: false })));
  function initAccount() {
    session().then(s => {
      if (!s.signed_in) return;
      $('headerSignIn') && $('headerSignIn').classList.add('hidden');
      const wrap = $('headerAccount');
      if (!wrap) return;
      wrap.classList.remove('hidden');
      $('accountAvatar').innerHTML = avatarHtml({ name: s.user.display_name, avatar_url: s.user.avatar_url });
      $('accountName').textContent = s.user.display_name || 'Signed in';
      $('accountAdmin').hidden = s.user.role !== 'admin';
      const btn = $('accountBtn'), menu = $('accountMenu');
      const set = open => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); if (open) menu.querySelector('[role="menuitem"]:not([hidden])').focus(); };
      btn.addEventListener('click', () => set(menu.hidden));
      document.addEventListener('click', e => { if (!menu.hidden && !wrap.contains(e.target)) set(false); });
      menu.addEventListener('keydown', e => {
        const items = [...menu.querySelectorAll('[role="menuitem"]:not([hidden])')];
        const i = items.indexOf(document.activeElement);
        if (e.key === 'Escape') { set(false); btn.focus(); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); }
      });
      $('accountSignOut').addEventListener('click', signOut);
    });
  }
  async function signOut() {
    await api('/api/auth/signout', { method: 'POST', body: {} });
    store.clear();
    location.href = url('/');
  }

  /* ---- Program values ([data-prog] spans keep their built-in text until loaded) ---- */
  let programPromise = null;
  const program = () => (programPromise = programPromise || api('/api/program').then(r => (r.ok ? r.json : null)));
  // When the next monthly cycle starts, in Central time: "February 1 at 12:00 AM CT".
  const resetText = cycle => {
    try { return new Date(cycle.resets_at).toLocaleString('en-US', { timeZone: cycle.time_zone || 'America/Chicago', month: 'long', day: 'numeric' }) + ' at 12:00 AM CT'; } catch (e) { return 'the 1st of next month'; }
  };
  const money = n => (Number(n) % 1 === 0 ? `$${Number(n)}` : `$${Number(n).toFixed(2)}`);
  function hydrateProgram(data) {
    if (!data) return;
    const p = data.program;
    const values = { reward_amount: money(p.reward_amount), monthly_limit: String(p.monthly_limit), monthly_max: money(p.monthly_max), active: String(data.stats.active), contributors: String(data.stats.contributors), stale: String(p.stale_after_days) };
    document.querySelectorAll('[data-prog]').forEach(el => { if (values[el.dataset.prog] !== undefined) el.textContent = values[el.dataset.prog]; });
  }

  /* ---- Turnstile: a widget in `box` when a site key is configured ---- */
  let tsLoading = null;
  async function turnstile(box) {
    const s = await session();
    const key = s && s.turnstile_site_key;
    if (!key || !box) return { token: () => undefined, reset() {} };
    tsLoading = tsLoading || new Promise((res, rej) => {
      const sc = document.createElement('script');
      sc.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      sc.async = true; sc.onload = res; sc.onerror = rej;
      document.head.appendChild(sc);
    });
    try { await tsLoading; } catch (e) { return { token: () => undefined, reset() {} }; }
    let value;
    const id = window.turnstile.render(box, { sitekey: key, theme: 'dark', callback: t => { value = t; }, 'expired-callback': () => { value = undefined; } });
    return { token: () => value, reset: () => { value = undefined; window.turnstile.reset(id); } };
  }

  /* ---- Dialogs: [data-close] buttons and a click on the backdrop ---- */
  function initDialogs(root = document) {
    root.querySelectorAll('dialog').forEach(d => {
      if (d._wired) return;
      d._wired = true;
      d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => d.close()));
      d.addEventListener('click', e => { if (e.target === d) d.close(); });
    });
  }

  const GATES = {
    program_not_live: "Tesla's referral program isn't marked live right now.",
    submissions_disabled: "Posting hasn't been switched on yet.",
    terms_not_verified: "Tesla's Robotaxi referral terms are still being checked.",
    link_format_not_confirmed: "Tesla's official Robotaxi referral link format isn't confirmed yet.",
    turnstile_not_configured: "Spam protection isn't set up yet."
  };

  window.RC = { GATES, $, esc, api, url, apiUrl, toast, copy, avatarHtml, initials, errorText, ERRORS, session, program, money, resetText, signInHref, startSignIn, signOut, clearSession: () => store.clear(), hasToken: async () => { await authReady; return !!store.get(); }, turnstile, initDialogs, hydrateProgram };

  // A picture that fails to load becomes the initials (no inline handlers: CSP).
  document.addEventListener('error', e => { const t = e.target; if (t && t.tagName === 'IMG' && t.dataset.initials) t.replaceWith(document.createTextNode(t.dataset.initials)); }, true);

  function init() {
    initNav();
    initSignInLinks();
    initAccount();
    initDialogs();
    if (document.querySelector('[data-prog]')) program().then(hydrateProgram);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
