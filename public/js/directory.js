/* Referral directory (Home and /referrals). Adapted from the source project's
   js/referrals.js. The Worker is the authority on every rule; this page only
   shows what it says. Requests on load: the program (edge-cached), one page of
   listings (edge-cached) and, when signed in, my account (private). Copies and
   opens are not tracked. */
(() => {
  'use strict';
  const { $, esc, api, toast, copy, avatarHtml, errorText } = window.RC;
  const STATUS = { live: 'COMMUNITY POSTING OPEN', paused: 'REFERRAL PROGRAM PAUSED', ended: 'REFERRAL PROGRAM ENDED' };
  const state = { sort: 'recommended', seed: Math.floor(Math.random() * 16), cursor: null, loading: false, program: null, reporting: null, ts: null, signedIn: false };
  const listings = new Map();
  const fmtDate = d => { try { return new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch (e) { return d; } };
  const ICON_LINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 15l6 -6"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/></svg>';
  const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z"/><path d="M4.012 16.737a2 2 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1"/></svg>';
  const ICON_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6h-6a2 2 0 0 0 -2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-6"/><path d="M11 13l9 -9"/><path d="M15 4h5v5"/></svg>';
  const EMPTY_ART = '<div class="ref-empty-art" aria-hidden="true"><span class="ref-empty-road"></span><img src="/images/referrals/cybercab-flipped-300.webp" srcset="/images/referrals/cybercab-flipped-300.webp 300w, /images/referrals/cybercab-flipped-525.webp 525w" sizes="(max-width:374px) 80vw, 300px" width="525" height="248" alt="" loading="lazy" decoding="async"></div>';

  // ---- Cards ----
  function card(r, { picked = false } = {}) {
    const p = r.contributor || {};
    return `<article class="ref-card ref-card-enter${picked ? ' is-picked' : ''}" data-id="${esc(r.id)}">
      <div class="ref-who"><span class="ref-avatar">${avatarHtml(p)}</span><div class="min-w-0"><div class="ref-name">${esc(p.anonymous ? 'Anonymous' : p.name)}</div><span class="ref-chip is-available">Available</span></div></div>
      <button type="button" class="ref-report" data-report aria-label="Report this referral">Report</button>
      <div class="ref-preview" title="Referral link (shortened)">${ICON_LINK}<span>${esc(r.preview)}</span></div>
      <div class="ref-dates"><span>Posted ${esc(fmtDate(r.listed_on))}</span><span>Last confirmed ${esc(fmtDate(r.confirmed_on))}</span></div>
      <div class="ref-actions">
        <button type="button" class="ref-btn ref-btn-gold ref-btn-sm" data-copy>${ICON_COPY}<span data-label>Copy Link</span></button>
        <a class="ref-btn ref-btn-ghost ref-btn-sm" href="${esc(RC.apiUrl('/go/' + encodeURIComponent(r.id)))}" target="_blank" rel="noopener noreferrer nofollow">${ICON_OPEN}<span>Open Link</span></a>
      </div>
    </article>`;
  }
  function wire(root, list) {
    root.querySelectorAll('.ref-card').forEach(el => {
      const r = list.find(x => x.id === el.dataset.id);
      if (!r) return;
      listings.set(r.id, r);
      el.querySelector('[data-copy]').addEventListener('click', e => copy(r.link, e.currentTarget));
      el.querySelector('[data-report]').addEventListener('click', () => openReport(r.id));
    });
  }
  function append(target, list, opts) {
    const tmp = document.createElement('div');
    tmp.innerHTML = list.map(r => card(r, opts)).join('');
    wire(tmp, list);
    while (tmp.firstChild) target.appendChild(tmp.firstChild);
  }

  // ---- Program ----
  function renderProgram(data) {
    if (!data) return;
    const p = state.program = data.program;
    const status = $('refStatus');
    if (status) {
      const closed = p.status === 'live' && !p.submissions_open;
      status.dataset.status = closed ? 'closed' : p.status;
      $('refStatusLabel').textContent = closed ? 'SUBMISSIONS NOT OPEN YET' : STATUS[p.status] || 'CHECKING PROGRAM STATUS';
    }
    const random = $('refRandom');
    if (random) random.disabled = !data.stats || data.stats.active === 0;
    const cycle = $('refCycle');
    if (cycle && data.cycle && data.cycle.resets_at) {
      cycle.textContent = 'Directory resets ' + RC.resetText(data.cycle);
      cycle.classList.remove('hidden');
    }
    const ann = $('refAnnouncement');
    if (ann) { ann.textContent = p.announcement || ''; ann.classList.toggle('hidden', !p.announcement); }
  }

  // ---- Post Your Referral panel ----
  async function renderMine() {
    const body = $('refMineBody'), title = $('refMineTitle'), chip = $('refMineStatus');
    if (!body) return;
    const s = await RC.session();
    state.signedIn = !!s.signed_in;
    const p = state.program || {};
    const rules = `<ul class="ref-list"><li>One listing per account each month; edit, pause, replace or remove it anytime.</li><li>Post under your name or anonymously.</li><li>Only official Robotaxi ride referral links, not vehicle referrals.</li></ul>`;
    const closedNote = '<p class="ref-panel-foot">Posting opens once Tesla\'s official Robotaxi referral link format and terms are confirmed.</p>';
    if (!s.signed_in) {
      body.innerHTML = `<p class="ref-muted">Share your link with riders looking for a referral.</p>${rules}
        <div class="ref-actions"><a class="ref-btn ref-btn-gold" href="${esc(RC.signInHref('/submit'))}">Sign in to post</a></div>${p.submissions_open === false ? closedNote : ''}`;
      return;
    }
    const r = await api('/api/me');
    if (!r.ok) return;
    const me = r.json, L = me.listing;
    if (L) {
      title.textContent = 'MY REFERRAL';
      const label = L.visible ? 'Listed' : L.status === 'paused' ? 'Paused' : L.limit_reached ? 'Limit reached' : L.stale ? 'Needs confirming' : 'Hidden';
      chip.textContent = label;
      chip.className = 'ref-chip ' + (L.visible ? 'is-available' : 'is-warn');
      body.innerHTML = `<div class="ref-preview">${ICON_LINK}<span>${esc(L.preview)}</span></div>
        <div class="ref-dates"><span>Posted ${esc(fmtDate(L.listed_on))}</span><span>Last confirmed ${esc(fmtDate(L.confirmed_on))}</span></div>
        <div class="ref-actions"><button type="button" class="ref-btn ref-btn-gold ref-btn-sm" id="refMineCopy">${ICON_COPY}<span data-label>Copy my link</span></button><a class="ref-btn ref-btn-ghost ref-btn-sm" href="/dashboard">Manage referral</a></div>`;
      $('refMineCopy').addEventListener('click', e => copy(L.link, e.currentTarget));
      return;
    }
    if (me.user.status !== 'active') { body.innerHTML = '<p class="ref-muted">This account is suspended and can\'t post referrals.</p>'; return; }
    body.innerHTML = `<p class="ref-muted">Share your Tesla Robotaxi referral link. Tesla gives ${esc(RC.money(p.reward_amount || 10))} in ride credits for each friend who takes a ride, up to ${esc(String(p.monthly_limit || 15))} a month.</p>${rules}
      <div class="ref-actions"><a class="ref-btn ref-btn-gold" href="/submit"${me.can_publish ? '' : ' aria-disabled="true"'}>Post your referral</a></div>${me.submissions.open ? '' : closedNote}`;
  }

  // ---- Directory ----
  function emptyState() {
    const p = state.program || {};
    const e = $('refEmpty');
    if (p.status === 'ended') e.innerHTML = EMPTY_ART + '<h3>Tesla\'s Robotaxi referral program has ended</h3><p>Referral listings are closed.</p>';
    else if (!p.submissions_open) e.innerHTML = EMPTY_ART + '<h3>NO REFERRAL LINKS AVAILABLE</h3><p>There are no available links yet. Posting will open once the official referral link format and terms are confirmed.</p>';
    else e.innerHTML = EMPTY_ART + '<h3>No referrals listed yet</h3><p>Be the first to share your Robotaxi referral link.</p><div class="ref-actions" style="justify-content:center"><a class="ref-btn ref-btn-gold" href="/submit">Post your referral</a></div>';
    e.classList.remove('hidden');
  }
  async function loadPage(reset) {
    if (state.loading) return;
    state.loading = true;
    const cards = $('refCards');
    if (reset) { state.cursor = null; cards.innerHTML = '<div class="ref-skel"></div><div class="ref-skel"></div>'; $('refEmpty').classList.add('hidden'); }
    const q = new URLSearchParams({ sort: state.sort });
    if (state.sort === 'random') q.set('seed', state.seed);
    if (state.cursor) q.set('cursor', state.cursor);
    const r = await api('/api/referrals?' + q);
    state.loading = false;
    if (reset) cards.innerHTML = '';
    if (!r.ok) {
      if (reset) {
        $('refEmpty').innerHTML = '<h3>Couldn\'t load referrals</h3><p>Check your connection and try again.</p><div class="ref-actions" style="justify-content:center"><button type="button" class="ref-btn ref-btn-ghost ref-btn-sm" id="refRetry">Try again</button></div>';
        $('refEmpty').classList.remove('hidden');
        $('refRetry').addEventListener('click', () => loadPage(true));
      } else toast(errorText(r.json), 'error');
      $('refMore').classList.add('hidden');
      return;
    }
    const page = r.json.referrals || [];
    if (reset && !page.length) emptyState();
    append(cards, page);
    state.cursor = r.json.next_cursor;
    $('refMore').classList.toggle('hidden', !state.cursor);
  }

  // A highlighted listing above the directory (Get random referral, or ?r=<id>).
  function showPicked(r, heading) {
    const box = $('refNotice');
    box.innerHTML = `<p class="ref-notice"><strong>${esc(heading)}</strong></p><div class="ref-cards" style="grid-template-columns:minmax(0,1fr)"></div>`;
    append(box.querySelector('.ref-cards'), [r], { picked: true });
    box.querySelector('.ref-card').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  }
  async function randomPick() {
    const btn = $('refRandom');
    btn.disabled = true;
    const r = await api('/api/referrals/random', {});
    btn.disabled = false;
    if (!r.ok) { toast(errorText(r.json), 'error'); return; }
    if (!r.json.referral) { toast('No referrals are listed yet.', 'info'); return; }
    showPicked(r.json.referral, 'Your random referral, picked evenly from every available listing:');
  }
  async function fromUrl() {
    const params = new URLSearchParams(location.search);
    if (params.get('unavailable')) {
      $('refNotice').innerHTML = '<p class="ref-notice"><strong>That referral is no longer available.</strong> It was paused, removed or no longer matches the official link format. Pick another below.</p>';
      return;
    }
    // Arrived to report a listing (from the Pages copy or after signing in).
    const reportId = params.get('report');
    if (reportId && /^[0-9a-f-]{36}$/.test(reportId) && RC.ACCOUNT_HOST) {
      params.delete('report');
      history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : ''));
      state.signedIn = !!(await RC.session()).signed_in;
      openReport(reportId);
      return;
    }
    const id = params.get('r');
    if (!id || !/^[0-9a-f-]{36}$/.test(id)) return;
    const r = await api('/api/referrals/' + id);
    if (r.ok && r.json.available) showPicked(r.json.referral, 'Shared referral:');
    else $('refNotice').innerHTML = '<p class="ref-notice"><strong>That referral is no longer available.</strong> Browse the community referrals below.</p>';
  }

  // ---- Reporting (signed in) ----
  async function openReport(id) {
    // Reporting needs an account, which lives on the Worker copy of the site.
    const back = '/referrals?report=' + encodeURIComponent(id);
    if (!RC.ACCOUNT_HOST) { location.href = RC.accountUrl(back); return; }
    if (!state.signedIn) { location.href = RC.signInHref(back); return; }
    state.reporting = id;
    $('refReportForm').reset();
    $('refReportError').classList.add('hidden');
    $('refReportDialog').showModal();
    if (!state.ts) state.ts = await RC.turnstile($('refReportTurnstile'));
  }
  async function submitReport(e) {
    e.preventDefault();
    const reason = ($('refReportForm').querySelector('input[name="reason"]:checked') || {}).value;
    const err = $('refReportError');
    if (!reason) { err.textContent = 'Choose a reason.'; err.classList.remove('hidden'); return; }
    const btn = $('refReportSubmit');
    btn.disabled = true;
    const r = await api(`/api/referrals/${state.reporting}/report`, { method: 'POST', body: { reason, details: $('refReportDetails').value.trim() || undefined, turnstile: state.ts && state.ts.token() } });
    btn.disabled = false;
    if (state.ts) state.ts.reset();
    if (!r.ok) { err.textContent = errorText(r.json); err.classList.remove('hidden'); return; }
    $('refReportDialog').close();
    toast('Thanks. A moderator will review it.', 'success');
  }

  function init() {
    if (!$('refCards')) return;
    $('refReportForm').addEventListener('submit', submitReport);
    $('refMore').addEventListener('click', () => loadPage(false));
    $('refRandom').addEventListener('click', randomPick);
    document.querySelectorAll('.ref-seg [data-sort]').forEach(b => b.addEventListener('click', () => {
      state.sort = b.dataset.sort;
      if (state.sort === 'random') state.seed = Math.floor(Math.random() * 16);
      document.querySelectorAll('.ref-seg [data-sort]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      loadPage(true);
    }));
    RC.program().then(data => { renderProgram(data); renderMine(); return Promise.all([loadPage(true), fromUrl()]); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
