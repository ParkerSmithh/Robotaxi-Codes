/* Robotaxi Codes shared runtime (every page): nav indicator, header menu,
   toasts, avatars, copy, dialogs, and the directory data (data/directory.json,
   built from data/*.json and validated at build time). No accounts, cookies,
   analytics or third-party scripts. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // The site may live under a sub-path (GitHub Pages project site): <html data-base="/Robotaxi-Codes">.
  const BASE = document.documentElement.dataset.base || '';
  const url = p => BASE + p;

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

  /* ---- Avatars: initials ("?" when anonymous) ---- */
  const initials = name => (String(name || '').trim().split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('') || '?').toUpperCase();
  const avatarHtml = person => `<span aria-hidden="true">${!person || person.anonymous ? '?' : esc(initials(person.name))}</span>`;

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

  /* ---- Directory data ---- */
  let dataPromise = null;
  const DAY = 86400000;
  // A listing not confirmed within stale_after_days steps aside (checked here too,
  // since the site is only rebuilt when the data changes).
  function fresh(r, p, now = Date.now()) {
    return !p.stale_after_days || Date.parse(r.confirmed_on + 'T00:00:00Z') >= now - (p.stale_after_days + 1) * DAY;
  }
  function directory() {
    dataPromise = dataPromise || fetch(url('/data/directory.json'), { cache: 'no-cache' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (!d) return null;
        d.referrals = d.program.status === 'ended' ? [] : d.referrals.filter(r => fresh(r, d.program));
        d.stats.active = d.referrals.length;
        return d;
      })
      .catch(() => null);
    return dataPromise;
  }

  /* ---- Program values ([data-prog] spans keep their built-in text until loaded) ---- */
  const money = n => (Number(n) % 1 === 0 ? `$${Number(n)}` : `$${Number(n).toFixed(2)}`);
  function hydrateProgram(data) {
    if (!data) return;
    const p = data.program;
    const values = { reward_amount: money(p.reward_amount), monthly_limit: String(p.monthly_limit), monthly_max: money(p.monthly_max), active: String(data.stats.active), contributors: String(data.stats.contributors), stale: String(p.stale_after_days) };
    document.querySelectorAll('[data-prog]').forEach(el => { if (values[el.dataset.prog] !== undefined) el.textContent = values[el.dataset.prog]; });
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
    submissions_disabled: "New listings aren't being accepted yet.",
    terms_not_verified: "Tesla's Robotaxi referral terms are still being checked.",
    link_format_not_confirmed: "Tesla's official Robotaxi referral link format isn't confirmed yet."
  };

  window.RC = { GATES, $, esc, url, toast, copy, avatarHtml, initials, directory, money, initDialogs, hydrateProgram };

  function init() {
    initNav();
    initDialogs();
    if (document.querySelector('[data-prog]')) directory().then(hydrateProgram);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
