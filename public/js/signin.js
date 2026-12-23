/* Sign-in page: hands the requested page to the Worker's sign-in start (it
   validates it again), shows callback errors, and says so when sign-in isn't
   configured on this server yet. */
(() => {
  'use strict';
  const { $, api } = window.RC;
  const MESSAGES = {
    cancelled: 'Sign-in was cancelled.',
    invalid_state: 'That sign-in link expired or came from another browser. Please try again.',
    token_exchange_failed: 'Google sign-in failed. Please try again.',
    failed: 'Google sign-in failed. Please try again.',
    unverified_email: 'Your Google account email isn\'t verified yet. Verify it with Google, then try again.',
    suspended: 'This account is suspended.',
    not_configured: 'Sign-in isn\'t available yet. Please check back soon.'
  };
  const ok = p => typeof p === 'string' && /^\/(?![/\\])/.test(p) && !/^\/(signin|api\/|oauth\/|go\/)/.test(p);
  function init() {
    const params = new URLSearchParams(location.search);
    const link = $('signinGoogle');
    const back = ok(params.get('returnTo')) ? params.get('returnTo') : '/dashboard';
    link.href = '/oauth/google/start?returnTo=' + encodeURIComponent(back);
    const err = params.get('error');
    if (err) { $('signinError').textContent = MESSAGES[err] || MESSAGES.failed; $('signinError').classList.remove('hidden'); }
    api('/api/auth/session').then(r => {
      if (r.ok && r.json.signed_in) { location.replace(back); return; }
      if (r.ok && r.json.google === false) {
        link.setAttribute('aria-disabled', 'true');
        link.removeAttribute('href');
        $('signinError').textContent = MESSAGES.not_configured;
        $('signinError').classList.remove('hidden');
      }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
