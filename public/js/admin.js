/* Admin dashboard. The page is served only to admins (worker/index.js) and every
   call is authorized again by the Worker (role read from D1 on each request). */
(() => {
  'use strict';
  const { $, esc, api, toast, errorText, GATES } = window.RC;
  let view = 'active', reasonJob = null;
  const when = s => (s ? esc(String(s).replace('T', ' ').slice(0, 16)) + ' UTC' : '—');
  const table = (head, rows, empty) => `<div class="table-wrap"><table class="table"><thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.join('') : `<tr><td colspan="${head.length}" class="empty-row">${empty}</td></tr>`}</tbody></table></div>`;
  const who = r => `${esc(r.display_name || '—')}${r.anonymous ? ' <span class="ref-chip">anon</span>' : ''}<br><span class="muted">${esc(r.email || '')}</span>`;

  // ---- Tabs ----
  const loaders = {};
  function show(tab) {
    document.querySelectorAll('[role="tab"]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    document.querySelectorAll('[role="tabpanel"]').forEach(p => { p.hidden = p.id !== 'tab-' + tab; });
    history.replaceState(null, '', '#' + tab);
    loaders[tab]();
  }

  // ---- Overview ----
  loaders.overview = async () => {
    const [o, a] = await Promise.all([api('/api/admin/overview'), api('/api/admin/audit?limit=12')]);
    if (!o.ok) return toast(errorText(o.json), 'error');
    const c = o.json.counts;
    $('ovStats').innerHTML = [['Active listings', c.active], ['Paused', c.paused], ['Open reports', c.open_reports], ['Users', c.users], ['Suspended', c.suspended]]
      .map(([l, v]) => `<div class="ref-stat"><span class="ref-stat-label">${l}</span><span class="ref-stat-value">${v}</span></div>`).join('');
    badge(c.open_reports);
    const s = o.json.submissions;
    $('ovGates').innerHTML = s.open ? '<p class="ref-muted">Open: signed-in users can publish referral links.</p>'
      : `<p class="ref-muted">Closed. To open, all of these must be resolved (Program settings):</p><ul class="gates">${s.closed_because.map(g => `<li>${esc(GATES[g] || g)}</li>`).join('')}</ul>`;
    $('ovAudit').innerHTML = a.ok ? auditTable(a.json.entries) : '';
  };
  function badge(n) { const b = $('reportsBadge'); b.textContent = n; b.classList.toggle('hidden', !n); }

  // ---- Listings and reports ----
  function listingRow(r, { reports = false } = {}) {
    const listed = ['active', 'paused'].includes(r.status);
    const acts = [
      listed ? `<button class="ref-btn ref-btn-ghost ref-btn-sm" data-l="${r.id}" data-a="disable">Disable</button><button class="ref-btn ref-btn-danger ref-btn-sm" data-l="${r.id}" data-a="remove">Remove</button>` : '',
      ['removed', 'disabled'].includes(r.status) ? `<button class="ref-btn ref-btn-ghost ref-btn-sm" data-l="${r.id}" data-a="restore">Restore</button>` : '',
      r.open_reports ? `<button class="ref-btn ref-btn-ghost ref-btn-sm" data-l="${r.id}" data-a="dismiss">Dismiss reports</button>` : '',
      `<button class="ref-btn ref-btn-ghost ref-btn-sm" data-history="${r.user_id}">History</button>`
    ].join('');
    const rep = reports && r.reports ? `<ul class="ref-list" style="margin-top:6px">${r.reports.map(x => `<li><strong>${esc(x.reason.replace(/_/g, ' '))}</strong>${x.details ? `: ${esc(x.details)}` : ''} <span class="muted">${when(x.created_at)}</span></li>`).join('')}</ul>` : '';
    return `<tr><td>${who(r)}</td><td class="mono">${esc(r.link)}${r.link_passes_rules ? '' : '<br><span class="ref-chip is-warn">fails current rules</span>'}${rep}</td>
      <td><span class="ref-chip ${r.status === 'active' ? 'is-available' : 'is-warn'}">${esc(r.status)}</span>${r.limit_month ? `<br><span class="muted">limit ${esc(r.limit_month)}</span>` : ''}${r.ended_reason ? `<br><span class="muted">${esc(r.ended_reason)}</span>` : ''}${r.user_status === 'suspended' ? '<br><span class="ref-chip is-warn">user suspended</span>' : ''}</td>
      <td>${when(r.created_at)}<br><span class="muted">confirmed ${when(r.confirmed_at)}</span></td><td>${r.open_reports || 0}</td><td><div class="actions">${acts}</div></td></tr>`;
  }
  const LISTING_HEAD = ['Contributor', 'Link', 'Status', 'Posted', 'Reports', 'Actions'];
  function wireListingActions(root, reload) {
    root.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', () => listingAction(b.dataset.l, b.dataset.a, reload)));
    root.querySelectorAll('[data-history]').forEach(b => b.addEventListener('click', () => { show('audit'); loaders.audit(b.dataset.history); }));
  }
  loaders.reports = async () => {
    const r = await api('/api/admin/listings?view=reported');
    if (!r.ok) return toast(errorText(r.json), 'error');
    badge(r.json.listings.length);
    $('reportsList').innerHTML = table(LISTING_HEAD, r.json.listings.map(x => listingRow(x, { reports: true })), 'No open reports.');
    wireListingActions($('reportsList'), loaders.reports);
  };
  loaders.listings = async () => {
    const q = $('listingSearch').value.trim();
    const r = await api(`/api/admin/listings?view=${view}${q ? '&q=' + encodeURIComponent(q) : ''}`);
    if (!r.ok) return toast(errorText(r.json), 'error');
    $('listingsList').innerHTML = table(LISTING_HEAD, r.json.listings.map(x => listingRow(x)), 'No listings.');
    wireListingActions($('listingsList'), loaders.listings);
  };
  function listingAction(id, action, reload) {
    const run = async reason => {
      const r = await api(`/api/admin/listings/${id}`, { method: 'POST', body: { action, reason } });
      if (!r.ok) return errorText(r.json);
      toast({ remove: 'Listing removed. Its link can\'t be relisted.', disable: 'Listing disabled.', restore: 'Listing restored.', dismiss: 'Reports dismissed.' }[action], 'success');
      reload();
      return null;
    };
    if (action === 'remove' || action === 'disable') {
      return askReason(action === 'remove' ? 'REMOVE LISTING' : 'DISABLE LISTING', action === 'remove' ? 'The listing leaves the directory, open reports are resolved, and the same link can\'t be listed again by anyone. You can restore it later.' : 'The listing leaves the directory (for example, the link stopped working). The owner can post again.', true, run);
    }
    run('');
  }

  // ---- Users ----
  loaders.users = async () => {
    const q = $('userSearch').value.trim();
    const r = await api('/api/admin/users' + (q ? '?q=' + encodeURIComponent(q) : ''));
    if (!r.ok) return toast(errorText(r.json), 'error');
    $('usersList').innerHTML = table(['User', 'Role', 'Status', 'Listing', 'Joined', 'Actions'], r.json.users.map(u => `<tr><td>${who(u)}</td><td>${esc(u.role)}</td>
      <td><span class="ref-chip ${u.status === 'active' ? 'is-available' : 'is-warn'}">${esc(u.status)}</span>${u.suspended_reason ? `<br><span class="muted">${esc(u.suspended_reason)}</span>` : ''}</td>
      <td>${esc(u.listing_status || '—')}</td><td>${when(u.created_at)}<br><span class="muted">last sign-in ${when(u.last_login_at)}</span></td>
      <td><div class="actions">${u.status === 'active' ? `<button class="ref-btn ref-btn-danger ref-btn-sm" data-u="${u.id}" data-a="suspend">Suspend</button>` : `<button class="ref-btn ref-btn-ghost ref-btn-sm" data-u="${u.id}" data-a="unsuspend">Unsuspend</button>`}
        ${u.role === 'admin' ? `<button class="ref-btn ref-btn-ghost ref-btn-sm" data-u="${u.id}" data-a="revoke_admin">Revoke admin</button>` : `<button class="ref-btn ref-btn-ghost ref-btn-sm" data-u="${u.id}" data-a="grant_admin">Make admin</button>`}
        <button class="ref-btn ref-btn-ghost ref-btn-sm" data-history="${u.id}">History</button></div></td></tr>`), 'No users found.');
    $('usersList').querySelectorAll('[data-u]').forEach(b => b.addEventListener('click', () => userAction(b.dataset.u, b.dataset.a)));
    $('usersList').querySelectorAll('[data-history]').forEach(b => b.addEventListener('click', () => { show('audit'); loaders.audit(b.dataset.history); }));
  };
  function userAction(id, action) {
    const run = async reason => {
      const r = await api(`/api/admin/users/${id}`, { method: 'POST', body: { action, reason } });
      if (!r.ok) return errorText(r.json);
      toast('Done.', 'success');
      loaders.users();
      return null;
    };
    if (action === 'suspend') return askReason('SUSPEND ACCOUNT', 'The account is signed out of every action at once, and its listing leaves the directory.', true, run);
    if (action === 'grant_admin' || action === 'revoke_admin') return askReason(action === 'grant_admin' ? 'MAKE ADMIN' : 'REVOKE ADMIN', action === 'grant_admin' ? 'This account gets full admin access, including these settings.' : 'This account loses admin access.', false, run);
    run('');
  }

  // ---- Duplicates ----
  loaders.duplicates = async () => {
    const r = await api('/api/admin/duplicates');
    if (!r.ok) return toast(errorText(r.json), 'error');
    $('dupList').innerHTML = `<h2 class="ref-h2" style="margin-top:20px">SAME LINK, DIFFERENT PARAMETERS</h2>` +
      table(['Address', 'Listings'], r.json.same_base.map(g => `<tr><td class="mono">${esc(g.base)}</td><td>${g.listings.map(l => `${esc(l.display_name || '')} <span class="muted">${esc(l.email)}</span><br><span class="mono">${esc(l.link)}</span>`).join('<br>')}</td></tr>`), 'None found.') +
      `<h2 class="ref-h2" style="margin-top:28px">REPEATED POSTING (30 DAYS)</h2>` +
      table(['Account', 'Posted', 'Deleted', 'Last'], r.json.churn.map(c => `<tr><td>${who(c)}</td><td>${c.created}</td><td>${c.deleted}</td><td>${when(c.last_at)}</td></tr>`), 'None found.');
  };

  // ---- Settings ----
  const F = () => $('settingsForm').elements;
  loaders.settings = async () => {
    const r = await api('/api/admin/settings');
    if (!r.ok) return toast(errorText(r.json), 'error');
    const s = r.json.settings, f = F();
    for (const k of ['status', 'reward_amount', 'monthly_limit', 'monthly_max', 'new_rider_reward', 'offer_text', 'where_to_find', 'terms_url', 'announcement', 'stale_after_days']) f[k].value = s[k] ?? '';
    f.last_verified.value = s.last_verified || '';
    f.sources.value = s.sources.map(x => `${x.label} | ${x.url}`).join('\n');
    f.referral_url_template.value = s.referral_url_template || '';
    f.allowed_link_rules.value = s.allowed_link_rules.join('\n');
    f.blocked_link_rules.value = s.blocked_link_rules.join('\n');
    f.terms_verified.checked = s.terms_verified;
    f.submissions_enabled.checked = s.submissions_enabled;
    gates(r.json.closed_because);
    $('settingsMeta').textContent = r.json.updated_at ? `Last saved ${r.json.updated_at} UTC` : '';
  };
  function gates(list) {
    $('settingsGates').innerHTML = list.length ? `<p class="ref-muted" style="margin-top:14px">Public submissions are <strong>closed</strong>:</p><ul class="gates">${list.map(g => `<li>${esc(GATES[g] || g)}</li>`).join('')}</ul>` : '<p class="ref-notice"><strong>Public submissions are open.</strong></p>';
  }
  async function saveSettings(e) {
    e.preventDefault();
    const f = F(), err = $('settingsError');
    err.classList.add('hidden');
    const lines = v => v.split('\n').map(x => x.trim()).filter(Boolean);
    const body = {
      status: f.status.value, reward_amount: Number(f.reward_amount.value), monthly_limit: Number(f.monthly_limit.value), monthly_max: Number(f.monthly_max.value),
      new_rider_reward: f.new_rider_reward.value, offer_text: f.offer_text.value, where_to_find: f.where_to_find.value, terms_url: f.terms_url.value.trim(),
      announcement: f.announcement.value, stale_after_days: Number(f.stale_after_days.value), last_verified: f.last_verified.value || null,
      sources: lines(f.sources.value).map(l => { const i = l.lastIndexOf('|'); return { label: l.slice(0, i).trim(), url: l.slice(i + 1).trim() }; }),
      referral_url_template: f.referral_url_template.value.trim(),
      allowed_link_rules: lines(f.allowed_link_rules.value), blocked_link_rules: lines(f.blocked_link_rules.value),
      terms_verified: f.terms_verified.checked, submissions_enabled: f.submissions_enabled.checked
    };
    const r = await api('/api/admin/settings', { method: 'PUT', body });
    if (!r.ok) { err.textContent = `Not saved: ${(r.json && r.json.error || 'error').replace(/_/g, ' ')}.`; err.classList.remove('hidden'); return; }
    toast('Settings saved.', 'success');
    gates(r.json.closed_because);
  }

  // ---- Audit ----
  function auditTable(entries) {
    return table(['When', 'Action', 'By', 'Account', 'Detail'], entries.map(e => `<tr><td>${when(e.created_at)}</td><td><strong>${esc(e.action.replace(/_/g, ' '))}</strong></td>
      <td>${esc(e.actor_email || (e.actor_user_id ? e.actor_user_id.slice(0, 8) : 'system'))}</td><td>${esc(e.subject_email || '—')}</td>
      <td class="mono">${e.detail ? esc(JSON.stringify(e.detail)).slice(0, 400) : ''}</td></tr>`), 'Nothing yet.');
  }
  loaders.audit = async (user) => {
    const r = await api('/api/admin/audit?limit=200' + (typeof user === 'string' ? '&user=' + encodeURIComponent(user) : ''));
    if (!r.ok) return toast(errorText(r.json), 'error');
    $('auditList').innerHTML = (typeof user === 'string' ? '<p class="ref-notice">Showing one account\'s history. <a href="#audit" class="ref-link-inline" id="auditAll">Show everything</a></p>' : '') + auditTable(r.json.entries);
    const all = $('auditAll');
    if (all) all.addEventListener('click', e => { e.preventDefault(); loaders.audit(); });
  };

  // ---- Reason dialog ----
  function askReason(title, help, required, fn) {
    reasonJob = { fn, required };
    $('reasonTitle').textContent = title;
    $('reasonHelp').textContent = help;
    $('reasonInput').value = '';
    $('reasonError').classList.add('hidden');
    $('reasonDialog').showModal();
    $('reasonInput').focus();
  }
  async function submitReason(e) {
    e.preventDefault();
    const reason = $('reasonInput').value.trim();
    if (reasonJob.required && !reason) { $('reasonError').textContent = 'Give a reason.'; $('reasonError').classList.remove('hidden'); return; }
    const problem = await reasonJob.fn(reason);
    if (problem) { $('reasonError').textContent = problem; $('reasonError').classList.remove('hidden'); return; }
    $('reasonDialog').close();
  }

  function init() {
    document.querySelectorAll('[role="tab"]').forEach(b => b.addEventListener('click', () => show(b.dataset.tab)));
    document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
      view = b.dataset.view;
      document.querySelectorAll('[data-view]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      loaders.listings();
    }));
    let t1, t2;
    $('listingSearch').addEventListener('input', () => { clearTimeout(t1); t1 = setTimeout(loaders.listings, 300); });
    $('userSearch').addEventListener('input', () => { clearTimeout(t2); t2 = setTimeout(loaders.users, 300); });
    $('settingsForm').addEventListener('submit', saveSettings);
    $('reasonForm').addEventListener('submit', submitReason);
    // The page itself is public static HTML; the data comes only from the
    // admin API, which checks the role on every request. Send others away.
    RC.session().then(s => {
      if (!s.signed_in) { location.replace(RC.signInHref('/admin')); return; }
      if (s.user.role !== 'admin' || s.user.status !== 'active') { location.replace(RC.url('/dashboard')); return; }
      const start = location.hash.slice(1);
      show(loaders[start] ? start : 'overview');
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
