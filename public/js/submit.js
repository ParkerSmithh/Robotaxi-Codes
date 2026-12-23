/* Submit page: posting happens through a GitHub issue form and a review, so
   this page only shows whether new listings are being accepted. */
(() => {
  'use strict';
  const { $, esc, GATES } = window.RC;
  async function init() {
    const body = $('submitBody');
    const data = await RC.directory();
    if (!data) { body.innerHTML = '<p class="ref-muted">Couldn\'t load the program details. Reload the page to try again.</p>'; return; }
    const p = data.program;
    if (!p.submissions_open) {
      body.innerHTML = `<p class="ref-muted">Tesla's Robotaxi referral program is live in the app, but new listings aren't being accepted here yet:</p>
        <ul class="gates">${p.closed_because.map(g => `<li>${esc(GATES[g] || g)}</li>`).join('')}</ul>
        <p class="ref-panel-foot">Check back soon, or read the <a href="${RC.url('/faq')}">FAQ</a>.</p>`;
      return;
    }
    body.innerHTML = `<p class="ref-muted">Share your Robotaxi referral link with riders looking for one. Tesla gives ${esc(RC.money(p.reward_amount))} in ride credits for each friend who takes a ride, up to ${esc(String(p.monthly_limit))} a month.</p>`;
    $('submitOpen').classList.remove('hidden');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
