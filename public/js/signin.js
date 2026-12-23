/* Sign-in page (Worker copy only; the Pages copy forwards here). The button
   starts Google sign-in, which ends with an HttpOnly session cookie and a
   return to ?returnTo (default: the dashboard). The page shows any error the
   Worker sent back (?error=...), and says so when sign-in isn't configured. */
(() => {
  'use strict';
  const { $, api, url } = window.RC;
  const MESSAGES = {
    cancelled: 'Sign-in was cancelled.',
    invalid_state: 'That sign-in link expired or came from another browser tab. Please try again.',
    token_exchange_failed: 'Google sign-in failed. Please try again.',
    failed: 'Google sign-in failed. Please try again.',
    unverified_email: 'Your Google account email isn\'t verified yet. Verify it with Google, then try again.',
    suspended: 'This account is suspended.',
    not_configured: 'Sign-in isn\'t available yet. Please check back soon.'
  };
  const ok = p => typeof p === 'string' && /^\/(?![/\\])/.test(p) && !/^\/(signin|api\/|oauth\/|go\/)/.test(p);
  function showError(code) {
    $('signinError').textContent = MESSAGES[code] || MESSAGES.failed;
    $('signinError').classList.remove('hidden');
  }
  function init() {
    const params = new URLSearchParams(location.search);
    const link = $('signinGoogle');
    const back = ok(params.get('returnTo')) ? params.get('returnTo') : '/dashboard';
    const err = (location.hash.match(/(?:^#|&)rc_error=([a-z_]{1,40})/) || [])[1] || params.get('error');
    if (err) {
      showError(err);
      params.delete('error');
      history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : ''));
    }
    link.addEventListener('click', e => { e.preventDefault(); if (link.getAttribute('aria-disabled') !== 'true') RC.startSignIn(back); });
    api('/api/auth/session').then(r => {
      if (r.ok && r.json.signed_in) { location.replace(url(back)); return; }
      if (!r.ok || r.json.google === false) {
        link.setAttribute('aria-disabled', 'true');
        showError(r.ok ? 'not_configured' : 'failed');
      }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
