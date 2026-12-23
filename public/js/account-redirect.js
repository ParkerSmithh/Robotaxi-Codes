/* On the public GitHub Pages copy, account pages (sign-in, dashboard, post,
   admin) only forward to the same page on the Robotaxi Codes Worker, where
   sessions are HttpOnly cookies. Keeps the query string (?returnTo=…). */
(() => {
  const m = document.querySelector('meta[name="rc-account-target"]');
  if (!m) return;
  let target;
  try { target = new URL(m.getAttribute('content')); } catch (e) { return; }
  if (target.protocol !== 'https:' && target.hostname !== 'localhost') return;
  location.replace(target.origin + target.pathname + location.search);
})();
