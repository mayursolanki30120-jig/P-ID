/* P&ID Designer — boot-theme.js: applies the saved (or system) theme before the first paint.
 * Loaded synchronously in <head> (a separate file so the Content-Security-Policy needs no inline script). */
(function () {
  var t = null;
  try { t = localStorage.getItem('pid.theme'); } catch (e) { /* storage unavailable */ }
  if (t !== 'light' && t !== 'dark') {
    t = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', t);
})();
