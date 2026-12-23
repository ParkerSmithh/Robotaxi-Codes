/* Dashboard: this month's listing (edit, pause/resume, confirm, monthly limit,
   delete), public profile, self-reported rewards, account. Every action is a
   call to the Worker, which re-checks it. */
(() => {
  'use strict';
  const { $, esc, api, toast, copy, avatarHtml, errorText, GATES } = window.RC;
  let me = null, anon = false, ts = null, linkMode = 'edit', confirmAction = null;
  const fmt = d => { try { return new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch (e) { return d; } };

  // The page can't load the account (offline, server error): say so, offer a retry.
  // Profile and rewards need the account data; hide them rather than show empty forms.
  const dataPanels = () => document.querySelectorAll('[aria-labelledby="dashProfileTitle"], [aria-labelledby="dashRewardsTitle"]');
  function showLoadError(j) {
    dataPanels().forEach(p => p.classList.add('hidden'));
    const box = $('dashListing');
    if (box) box.innerHTML = `<div class="dash-error" role="alert"><p>${RC.esc(errorText(j, 'Your dashboard couldn’t load.'))}</p><button type="button" class="ref-btn ref-btn-ghost ref-btn-sm" id="dashRetry">Try again</button></div>`;
    const btn = $('dashRetry');
    if (btn) btn.addEventListener('click', () => { box.innerHTML = '<p class="ref-muted">Loading…</p>'; load(); });
  }

  async function load() {
    const sess = await RC.session();
    if (!sess.signed_in && !sess.error) { location.replace(RC.signInHref('/dashboard')); return; }
    const r = await api('/api/me');
    if (r.status === 401) { location.replace(RC.signInHref('/dashboard')); return; }
    if (!r.ok) { showLoadError(r.json); return; }
    dataPanels().forEach(p => p.classList.remove('hidden'));
    me = r.json;
    render();
  }

  function render() {
    const u = me.user;
    $('dashAvatar').innerHTML = avatarHtml({ name: u.display_name, avatar_url: u.avatar_url });
    $('dashEmail').textContent = `Signed in with Google as ${u.email}. Member since ${fmt(u.created_on)}.`;
    if (u.status !== 'active') { $('dashSuspended').textContent = 'This account is suspended. Your listing is hidden and changes are disabled.'; $('dashSuspended').classList.remove('hidden'); }
    if (document.activeElement !== $('profileName')) $('profileName').value = u.display_name || '';
    setAnon(u.anonymous);
    renderListing();
    renderRewards();
  }

  function setAnon(v) { anon = v; $('profileAnon').setAttribute('aria-checked', String(v)); }

  function renderListing() {
    const box = $('dashListing'), chip = $('dashChip');
    const L = me.listing;
    if (!L) {
      chip.classList.add('hidden');
      if (me.cycle.published_this_month) {
        const st = me.cycle.this_month_status;
        const how = st === 'deleted' ? ' (you deleted it)' : st === 'removed' || st === 'disabled' ? ' (it was taken down by moderation)' : '';
        box.innerHTML = `<p class="ref-muted">You've used this month's listing${how}. Each account gets one listing a month; you can post again on ${esc(RC.resetText(me.cycle))}.</p>`;
        return;
      }
      box.innerHTML = me.submissions.open
        ? `<p class="ref-muted">You haven't posted a referral yet. Share the link from your Robotaxi app and earn ${esc(RC.money(me.program.reward_amount))} in ride credits for each friend who takes a ride.</p><div class="ref-actions"><a class="ref-btn ref-btn-gold" href="/submit">Post your referral</a></div>`
        : `<p class="ref-muted">You haven't posted a referral. Posting isn't open yet:</p><ul class="gates">${me.submissions.closed_because.map(g => `<li>${esc(GATES[g] || g)}</li>`).join('')}</ul>`;
      return;
    }
    const why = L.visible ? `Listed in the directory now, in the fair rotation, until the month ends (${RC.resetText(me.cycle)}).`
      : L.status === 'paused' ? 'Paused: hidden from the directory until you resume it.'
      : L.limit_reached ? 'Monthly limit reached: hidden until next month, or until you clear it.'
      : L.stale ? `Not confirmed in ${me.program.stale_after_days} days: hidden until you confirm it's still active.`
      : 'Hidden from the directory.';
    chip.textContent = L.visible ? 'Listed' : L.status === 'paused' ? 'Paused' : L.limit_reached ? 'Limit reached' : 'Needs confirming';
    chip.className = 'ref-chip ' + (L.visible ? 'is-available' : 'is-warn');
    const disabled = me.user.status !== 'active' ? ' disabled' : '';
    box.innerHTML = `<p class="ref-muted">${esc(why)}</p>
      <div class="ref-preview"><span style="white-space:normal;word-break:break-all">${esc(L.link)}</span></div>
      <div class="ref-dates"><span>Posted ${esc(fmt(L.listed_on))}</span><span>Last confirmed ${esc(fmt(L.confirmed_on))}</span>${L.updated_on ? `<span>Updated ${esc(fmt(L.updated_on))}</span>` : ''}</div>
      <div class="ref-actions">
        <button type="button" class="ref-btn ref-btn-gold ref-btn-sm" data-act="confirm"${disabled}>Confirm it's still active</button>
        <button type="button" class="ref-btn ref-btn-ghost ref-btn-sm" data-act="copy"><span data-label>Copy link</span></button>
        <a class="ref-btn ref-btn-ghost ref-btn-sm" href="/referrals?r=${encodeURIComponent(L.id)}">View listing</a>
      </div>
      <div class="toggle-row">
        <div><strong>Monthly limit reached</strong><span>Tesla pays up to ${esc(String(me.program.monthly_limit))} rewards a month. Turn this on and your listing steps aside until next month.</span></div>
        <button type="button" class="switch" role="switch" aria-checked="${L.limit_reached}" data-act="limit" aria-label="Monthly limit reached"${disabled}></button>
      </div>
      <div class="ref-actions">
        ${L.status === 'paused' ? `<button type="button" class="ref-btn ref-btn-ghost ref-btn-sm" data-act="resume"${disabled}>Resume listing</button>` : `<button type="button" class="ref-btn ref-btn-ghost ref-btn-sm" data-act="pause"${disabled}>Pause listing</button>`}
        <button type="button" class="ref-btn ref-btn-ghost ref-btn-sm" data-act="edit"${disabled}>Edit link</button>
        <button type="button" class="ref-btn ref-btn-ghost ref-btn-sm" data-act="replace"${disabled}>Replace referral</button>
        <button type="button" class="ref-btn ref-btn-ghost ref-btn-sm" data-act="delete" style="color:rgb(var(--danger-ink))"${disabled}>Delete</button>
      </div>`;
    box.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', e => act(b.dataset.act, e.currentTarget)));
  }

  async function act(what, btn) {
    const L = me.listing;
    if (what === 'copy') return copy(L.link, btn);
    if (what === 'edit' || what === 'replace') return openLink(what);
    if (what === 'delete') return openConfirm('DELETE YOUR REFERRAL?', ['It leaves the public directory right away.', `It still counts as this month's listing, so you can post again on ${RC.resetText(me.cycle)}. To fix the link, use Edit link instead.`, 'Your actual Tesla referral link keeps working in the Robotaxi app.'], 'Delete referral', async () => {
      const r = await api('/api/me/listing', { method: 'DELETE' });
      if (!r.ok) return toast(errorText(r.json), 'error');
      toast('Your referral was removed from the directory.', 'success');
      load();
    });
    const body = what === 'limit' ? { reached: !L.limit_reached } : {};
    btn.disabled = true;
    const r = await api(`/api/me/listing/${what}`, { method: 'POST', body });
    btn.disabled = false;
    if (!r.ok) return toast(errorText(r.json), 'error');
    toast({ confirm: 'Thanks! Your link is confirmed as active.', pause: 'Listing paused.', resume: 'Listing resumed.', limit: body.reached ? 'Marked as reached. Your listing steps aside until next month.' : 'Limit cleared. Your listing is back.' }[what], 'success');
    me.listing = r.json.listing;
    renderListing();
  }

  async function openLink(mode) {
    linkMode = mode;
    $('linkDialogTitle').textContent = mode === 'edit' ? 'EDIT YOUR LINK' : 'REPLACE YOUR REFERRAL';
    $('linkDialogHelp').textContent = mode === 'edit'
      ? 'Correct the link on this month\'s listing. It keeps its posted date and its place in the rotation.'
      : 'Post a different referral link. Your current listing ends and the new one starts today. It is still this month\'s one listing, and your place in the rotation stays the same.';
    $('linkSubmit').textContent = mode === 'edit' ? 'Save link' : 'Replace referral';
    $('linkInput').value = mode === 'edit' ? me.listing.link : '';
    $('linkError').classList.add('hidden');
    $('linkDialog').showModal();
    $('linkInput').focus();
    if (mode === 'replace' && !ts) ts = await RC.turnstile($('linkTurnstile'));
  }
  async function submitLink(e) {
    e.preventDefault();
    const link = $('linkInput').value.trim();
    const btn = $('linkSubmit');
    btn.disabled = true;
    const r = linkMode === 'edit'
      ? await api('/api/me/listing', { method: 'PUT', body: { link } })
      : await api('/api/me/listing/replace', { method: 'POST', body: { link, turnstile: ts && ts.token() } });
    btn.disabled = false;
    if (ts) ts.reset();
    if (!r.ok) { $('linkError').textContent = errorText(r.json); $('linkError').classList.remove('hidden'); return; }
    $('linkDialog').close();
    toast(linkMode === 'edit' ? 'Your link was updated.' : 'Your referral was replaced.', 'success');
    load();
  }

  function openConfirm(title, lines, go, fn) {
    $('confirmTitle').textContent = title;
    $('confirmBody').innerHTML = lines.map(l => `<li>${esc(l)}</li>`).join('');
    $('confirmGo').textContent = go;
    confirmAction = fn;
    $('confirmDialog').showModal();
  }

  function renderRewards() {
    const rw = me.rewards;
    $('rewardsCount').textContent = `${rw.rewards} / ${rw.monthly_limit}`;
    $('rewardsBar').style.width = Math.min(100, rw.monthly_limit ? (rw.rewards / rw.monthly_limit) * 100 : 0) + '%';
    const month = new Date(rw.month + '-01T12:00:00Z').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    let note = `${month}: about ${RC.money(rw.rewards * rw.reward_amount)} in ride credits, by your own count.`;
    if (rw.rewards >= rw.monthly_limit && me.listing && !me.listing.limit_reached) note += ' You\'ve reached the monthly limit: turn on "Monthly limit reached" so riders go to someone who can still earn.';
    $('rewardsNote').textContent = note;
  }
  async function stepRewards(d) {
    const n = Math.max(0, Math.min(1000, me.rewards.rewards + d));
    if (n === me.rewards.rewards) return;
    me.rewards.rewards = n;
    renderRewards();
    const r = await api('/api/me/rewards', { method: 'PUT', body: { rewards: n } });
    if (!r.ok) toast(errorText(r.json), 'error');
  }

  async function saveProfile(e) {
    e.preventDefault();
    const err = $('profileError');
    err.classList.add('hidden');
    const r = await api('/api/me/profile', { method: 'PATCH', body: { display_name: $('profileName').value, anonymous: anon } });
    if (!r.ok) { err.textContent = errorText(r.json); err.classList.remove('hidden'); return; }
    me.user.display_name = r.json.display_name;
    me.user.anonymous = r.json.anonymous;
    toast('Profile saved.', 'success');
  }

  function init() {
    $('profileForm').addEventListener('submit', saveProfile);
    $('profileAnon').addEventListener('click', () => setAnon(!anon));
    $('rewardsMinus').addEventListener('click', () => stepRewards(-1));
    $('rewardsPlus').addEventListener('click', () => stepRewards(1));
    $('linkForm').addEventListener('submit', submitLink);
    $('confirmGo').addEventListener('click', async () => { $('confirmDialog').close(); if (confirmAction) await confirmAction(); });
    $('dashSignOut').addEventListener('click', () => RC.signOut());
    $('dashSignOutAll').addEventListener('click', () => openConfirm('SIGN OUT EVERYWHERE?', ['Every browser and device signed in to this account is signed out, including this one.', 'Your listing stays as it is.'], 'Sign out everywhere', async () => {
      const r = await api('/api/auth/signout-all', { method: 'POST', body: {} });
      if (!r.ok) return toast(errorText(r.json), 'error');
      location.href = RC.url('/');
    }));
    $('dashDeleteAccount').addEventListener('click', () => openConfirm('DELETE YOUR ACCOUNT?', ['Your account, listing, reports and reward notes are deleted.', 'This can\'t be undone.', 'You can sign up again later with Google.'], 'Delete account', async () => {
      const r = await api('/api/me', { method: 'DELETE' });
      if (!r.ok) return toast(errorText(r.json), 'error');
      location.href = RC.url('/?account=deleted');
    }));
    load();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
