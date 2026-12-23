/* Referral directory (Home and /referrals). Adapted from the source project's
   js/referrals.js, running entirely in the browser over data/directory.json
   (every link was validated against the official format at build time).
   Copies and opens are not tracked.

   Fair order, the same rules as before:
   - Recommended: every contributor has a fixed place in a ring (rank_key);
     the starting point moves every 6 hours, so everyone takes turns on top.
   - Newest: by the date a contributor first listed.
   - Random: the ring from one of 16 random starting points.
   - Get random referral: equal odds for every available listing. */
(() => {
  'use strict';
  const { $, esc, url, toast, copy, avatarHtml } = window.RC;
  const PAGE = 12, ROTATION_HOURS = 6, RANDOM_SEEDS = 16;
  const STATUS = { live: 'REFERRAL PROGRAM LIVE', paused: 'REFERRAL PROGRAM PAUSED', ended: 'REFERRAL PROGRAM ENDED' };
  const state = { sort: 'recommended', seed: Math.floor(Math.random() * RANDOM_SEEDS), order: [], shown: 0, data: null, reporting: null };
  const fmtDate = d => { try { return new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch (e) { return d; } };
  const ICON_LINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 15l6 -6"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/></svg>';
  const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z"/><path d="M4.012 16.737a2 2 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1"/></svg>';
  const ICON_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6h-6a2 2 0 0 0 -2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-6"/><path d="M11 13l9 -9"/><path d="M15 4h5v5"/></svg>';
  const EMPTY_ART = () => `<div class="ref-empty-art" aria-hidden="true"><span class="ref-empty-road"></span><img src="${url('/images/referrals/cybercab-flipped-300.webp')}" srcset="${url('/images/referrals/cybercab-flipped-300.webp')} 300w, ${url('/images/referrals/cybercab-flipped-525.webp')} 525w" sizes="(max-width:374px) 80vw, 300px" width="525" height="248" alt="" loading="lazy" decoding="async"></div>`;

  // ---- Ordering ----
  // A 31-bit starting point for the ring (SHA-256 where available, FNV-1a otherwise).
  async function hash31(label) {
    try {
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(label)));
      return ((d[0] << 24) | (d[1] << 16) | (d[2] << 8) | d[3]) >>> 1;
    } catch (e) {
      let h = 0x811c9dc5;
      for (const c of label) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
      return (h >>> 0) >>> 1;
    }
  }
  async function ordered(list, sort, seed) {
    if (sort === 'newest') return [...list].sort((a, b) => (b.listed_on > a.listed_on ? 1 : b.listed_on < a.listed_on ? -1 : a.id < b.id ? 1 : -1));
    const label = sort === 'random' ? `seed-${seed % RANDOM_SEEDS}` : `window-${Math.floor(Date.now() / (ROTATION_HOURS * 3600000))}`;
    const start = await hash31('rotation:' + label);
    const ring = [...list].sort((a, b) => a.rank_key - b.rank_key || (a.id < b.id ? -1 : 1));
    const i = ring.findIndex(r => r.rank_key >= start);
    return i <= 0 ? ring : [...ring.slice(i), ...ring.slice(0, i)];
  }

  // ---- Cards ----
  function card(r, { picked = false } = {}) {
    return `<article class="ref-card ref-card-enter${picked ? ' is-picked' : ''}" data-id="${esc(r.id)}">
      <div class="ref-who"><span class="ref-avatar">${avatarHtml(r)}</span><div class="min-w-0"><div class="ref-name">${esc(r.anonymous ? 'Anonymous' : r.name)}</div><span class="ref-chip is-available">Available</span></div></div>
      <button type="button" class="ref-report" data-report aria-label="Report this referral">Report</button>
      <div class="ref-preview" title="Referral link (shortened)">${ICON_LINK}<span>${esc(r.preview)}</span></div>
      <div class="ref-dates"><span>Posted ${esc(fmtDate(r.listed_on))}</span><span>Last confirmed ${esc(fmtDate(r.confirmed_on))}</span></div>
      <div class="ref-actions">
        <button type="button" class="ref-btn ref-btn-gold ref-btn-sm" data-copy>${ICON_COPY}<span data-label>Copy Link</span></button>
        <a class="ref-btn ref-btn-ghost ref-btn-sm" href="${esc(r.link)}" target="_blank" rel="noopener noreferrer nofollow">${ICON_OPEN}<span>Open Link</span></a>
      </div>
    </article>`;
  }
  function append(target, list, opts) {
    const tmp = document.createElement('div');
    tmp.innerHTML = list.map(r => card(r, opts)).join('');
    tmp.querySelectorAll('.ref-card').forEach(el => {
      const r = list.find(x => x.id === el.dataset.id);
      el.querySelector('[data-copy]').addEventListener('click', e => copy(r.link, e.currentTarget));
      el.querySelector('[data-report]').addEventListener('click', () => openReport(r));
    });
    while (tmp.firstChild) target.appendChild(tmp.firstChild);
  }

  // ---- Program ----
  function renderProgram(p) {
    const status = $('refStatus');
    if (status) { status.dataset.status = p.status; $('refStatusLabel').textContent = STATUS[p.status] || STATUS.live; }
    const ann = $('refAnnouncement');
    if (ann) { ann.textContent = p.announcement || ''; ann.classList.toggle('hidden', !p.announcement); }
    if (!p.submissions_open && $('refMineBody')) {
      $('refMineBody').insertAdjacentHTML('beforeend', '<p class="ref-panel-foot">New listings open once Tesla\'s official Robotaxi referral link format and terms are confirmed. Tesla\'s referral program itself is live in the Robotaxi app.</p>');
    }
  }

  // ---- Directory ----
  function emptyState() {
    const p = state.data ? state.data.program : {};
    const e = $('refEmpty');
    if (!state.data) e.innerHTML = '<h3>Couldn\'t load referrals</h3><p>Check your connection and reload the page.</p>';
    else if (p.status === 'ended') e.innerHTML = EMPTY_ART() + '<h3>Tesla\'s Robotaxi referral program has ended</h3><p>Referral listings are closed.</p>';
    else if (!p.submissions_open) e.innerHTML = EMPTY_ART() + '<h3>COMMUNITY LISTINGS OPEN SOON</h3><p>Tesla\'s Robotaxi referral program is live in the Robotaxi app. Riders can share their links here as soon as Tesla\'s official referral link format is confirmed.</p>';
    else e.innerHTML = EMPTY_ART() + `<h3>No referrals listed yet</h3><p>Be the first to share your Robotaxi referral link.</p><div class="ref-actions" style="justify-content:center"><a class="ref-btn ref-btn-gold" href="${url('/submit')}">Post your referral</a></div>`;
    e.classList.remove('hidden');
  }
  function showMore() {
    const next = state.order.slice(state.shown, state.shown + PAGE);
    append($('refCards'), next);
    state.shown += next.length;
    $('refMore').classList.toggle('hidden', state.shown >= state.order.length);
  }
  async function render() {
    $('refCards').innerHTML = '';
    $('refEmpty').classList.add('hidden');
    state.order = state.data ? await ordered(state.data.referrals, state.sort, state.seed) : [];
    state.shown = 0;
    if (!state.order.length) { emptyState(); $('refMore').classList.add('hidden'); return; }
    showMore();
  }

  // A highlighted listing above the directory (Get random referral, or ?r=<id>).
  function showPicked(r, heading) {
    const box = $('refNotice');
    box.innerHTML = `<p class="ref-notice"><strong>${esc(heading)}</strong></p><div class="ref-cards" style="grid-template-columns:minmax(0,1fr)"></div>`;
    append(box.querySelector('.ref-cards'), [r], { picked: true });
    box.querySelector('.ref-card').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  }
  function randomPick() {
    const list = state.data ? state.data.referrals : [];
    if (!list.length) { toast('No referrals are listed yet.', 'info'); return; }
    const pick = new Uint32Array(1);
    crypto.getRandomValues(pick);
    showPicked(list[pick[0] % list.length], 'Your random referral, picked evenly from every available listing:');
  }
  function fromUrl() {
    const id = new URLSearchParams(location.search).get('r');
    if (!id || !/^[0-9a-f]{12}$/.test(id)) return;
    const r = state.data && state.data.referrals.find(x => x.id === id);
    if (r) showPicked(r, 'Shared referral:');
    else $('refNotice').innerHTML = '<p class="ref-notice"><strong>That referral is no longer available.</strong> Browse the community referrals below.</p>';
  }

  // ---- Reporting: a prefilled GitHub issue ----
  function openReport(r) {
    state.reporting = r;
    $('refReportForm').reset();
    $('refReportError').classList.add('hidden');
    $('refReportDialog').showModal();
  }
  function submitReport(e) {
    e.preventDefault();
    const reason = ($('refReportForm').querySelector('input[name="reason"]:checked') || {}).value;
    const err = $('refReportError');
    if (!reason) { err.textContent = 'Choose a reason.'; err.classList.remove('hidden'); return; }
    const r = state.reporting;
    const q = new URLSearchParams({ title: `Report: ${r.anonymous ? 'Anonymous' : r.name} (${r.id})`, listing: r.id, reason });
    window.open(`${state.data.forms.report}&${q}`, '_blank', 'noopener');
    $('refReportDialog').close();
    toast('Finish your report on GitHub. Thanks for helping keep the directory clean.', 'success');
  }

  async function init() {
    if (!$('refCards')) return;
    $('refCards').innerHTML = '<div class="ref-skel"></div><div class="ref-skel"></div>';
    $('refReportForm').addEventListener('submit', submitReport);
    $('refMore').addEventListener('click', showMore);
    $('refRandom').addEventListener('click', randomPick);
    document.querySelectorAll('.ref-seg [data-sort]').forEach(b => b.addEventListener('click', () => {
      state.sort = b.dataset.sort;
      if (state.sort === 'random') state.seed = Math.floor(Math.random() * RANDOM_SEEDS);
      document.querySelectorAll('.ref-seg [data-sort]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      render();
    }));
    state.data = await RC.directory();
    if (state.data) renderProgram(state.data.program);
    await render();
    fromUrl();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
