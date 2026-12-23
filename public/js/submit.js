/* Submit page: publish a referral link (POST /api/me/listing). The Worker checks
   everything again; the checks here are for fast, friendly feedback only. */
(() => {
  'use strict';
  const { $, esc, api, toast, copy, errorText, GATES } = window.RC;
  let me = null, ts = null, anon = false;

  const quickCheck = v => {
    if (!v) return 'link_required';
    if (!/[/:.]/.test(v)) return /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/.test(v) ? null : 'invalid_code';   // a bare code
    let u;
    try { u = new URL(v); } catch (e) { return 'invalid_link'; }
    if (u.protocol !== 'https:') return 'invalid_link';
    const host = u.hostname.toLowerCase();
    if (host === 'ts.la' || host.endsWith('.ts.la') || ((host === 'tesla.com' || host.endsWith('.tesla.com')) && /^\/([a-z]{2}_[a-z]{2}\/)?referral(\/|$)/i.test(u.pathname))) return 'vehicle_referral_link';
    return null;
  };

  function setAnon(v) {
    anon = v;
    $('submitAnon').setAttribute('aria-checked', String(v));
    $('submitNameHint').textContent = v ? 'Your listing shows "Anonymous" with no picture.' : `Your listing shows "${me.user.display_name}" and your Google picture.`;
  }

  function showError(code) {
    const err = $('submitError');
    err.textContent = errorText({ error: code });
    err.classList.remove('hidden');
  }

  function success(listing) {
    $('submitForm').classList.add('hidden');
    $('submitTitle').textContent = 'YOU\'RE LISTED';
    $('submitBody').innerHTML = `<div class="ref-success">
        <div class="ref-success-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5l10 -10"/></svg></div>
        <h3 class="ref-h2">YOUR REFERRAL IS LIVE</h3>
        <p class="ref-muted">It's in the directory now, in a fair rotation with everyone else's. It stays listed until the month ends (${esc(RC.resetText(me.cycle))}), unless you pause or remove it.</p>
      </div>
      <div class="ref-preview"><span>${esc(listing.preview)}</span></div>
      <div class="ref-actions">
        <a class="ref-btn ref-btn-gold" href="/referrals?r=${encodeURIComponent(listing.id)}">See it in the directory</a>
        <a class="ref-btn ref-btn-ghost" href="/dashboard">Manage in dashboard</a>
        <button type="button" class="ref-btn ref-btn-ghost" id="submitCopy"><span data-label>Copy my link</span></button>
      </div>`;
    $('submitCopy').addEventListener('click', e => copy(listing.link, e.currentTarget));
    $('submitBody').querySelector('h3').setAttribute('tabindex', '-1');
    $('submitBody').querySelector('h3').focus();
  }

  async function submit(e) {
    e.preventDefault();
    $('submitError').classList.add('hidden');
    const link = $('submitLink').value.trim();
    const bad = quickCheck(link);
    if (bad) { $('submitLink').setAttribute('aria-invalid', 'true'); showError(bad); $('submitLink').focus(); return; }
    $('submitLink').removeAttribute('aria-invalid');
    if (!$('submitConfirm').checked) { $('submitError').textContent = 'Confirm that this is your own Robotaxi referral link.'; $('submitError').classList.remove('hidden'); return; }
    const btn = $('submitBtn');
    btn.disabled = true;
    btn.textContent = 'Posting…';
    if (anon !== me.user.anonymous) {
      const p = await api('/api/me/profile', { method: 'PATCH', body: { anonymous: anon } });
      if (!p.ok) { btn.disabled = false; btn.textContent = 'Post referral'; showError(p.json && p.json.error); return; }
      me.user.anonymous = anon;
    }
    const r = await api('/api/me/listing', { method: 'POST', body: { link, turnstile: ts && ts.token() } });
    btn.disabled = false;
    btn.textContent = 'Post referral';
    if (ts) ts.reset();
    if (!r.ok) { showError(r.json && r.json.error); return; }
    toast('Your referral is live.', 'success');
    success(r.json.listing);
  }

  async function init() {
    const body = $('submitBody');
    const s = await RC.session();
    if (!s.signed_in) {
      body.innerHTML = `<p class="ref-muted">Sign in with Google to post your referral. We only use your Google name, email and picture; you can post anonymously.</p>
        <div class="ref-actions"><a class="ref-btn ref-btn-gold" href="${esc(RC.signInHref('/submit'))}">Sign in with Google</a></div>`;
      return;
    }
    const r = await api('/api/me');
    if (!r.ok) { body.innerHTML = `<p class="ref-muted">${esc(errorText(r.json))}</p>`; return; }
    me = r.json;
    if (me.user.status !== 'active') { body.innerHTML = '<p class="ref-muted">This account is suspended and can\'t post referrals.</p>'; return; }
    if (me.listing) {
      body.innerHTML = `<p class="ref-muted">You already have a referral listed this month (${esc(me.listing.preview)}). Each account gets one listing a month; you can edit, pause or remove it from your dashboard.</p>
        <div class="ref-actions"><a class="ref-btn ref-btn-gold" href="/dashboard">Go to my dashboard</a></div>`;
      return;
    }
    if (me.cycle.published_this_month) {
      body.innerHTML = `<p class="ref-muted">You've already posted your referral for this month. Each account gets one listing a month; you can post again on ${esc(RC.resetText(me.cycle))}.</p>
        <div class="ref-actions"><a class="ref-btn ref-btn-gold" href="/dashboard">Go to my dashboard</a></div>`;
      return;
    }
    if (!me.submissions.open) {
      body.innerHTML = `<p class="ref-muted">Tesla's Robotaxi referral program is live in the app, but posting links here isn't open yet:</p>
        <ul class="gates">${me.submissions.closed_because.map(g => `<li>${esc(GATES[g] || g)}</li>`).join('')}</ul>
        <p class="ref-panel-foot">Your account is ready. Come back once posting opens, or check the <a href="/faq">FAQ</a>.</p>`;
      return;
    }
    const format = me.program.link_example
      ? ` Links look like <strong>${esc(me.program.link_example)}</strong>: paste the whole link or just your code.`
      : ' We keep every referral parameter and only remove tracking tags.';
    body.innerHTML = `<p class="ref-muted">Paste the referral link exactly as your Robotaxi app shares it.${format} It goes live as soon as it passes our automatic checks and stays up until the month ends (${esc(RC.resetText(me.cycle))}). One listing per account per month.</p>`;
    if (me.program.link_example) $('submitLink').placeholder = `${me.program.link_example} or YOURCODE`;
    $('submitForm').classList.remove('hidden');
    setAnon(me.user.anonymous);
    $('submitAnon').addEventListener('click', () => setAnon(!anon));
    $('submitForm').addEventListener('submit', submit);
    ts = await RC.turnstile($('submitTurnstile'));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
