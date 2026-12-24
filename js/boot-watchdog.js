/* P&ID Designer — boot-watchdog.js: if app.js never finishes booting, say so instead of spinning forever.
 * Loaded last in index.html (a separate file so the Content-Security-Policy needs no inline script). */
// Watchdog: if app.js never finishes booting (missing or broken file), say so instead of spinning forever.
setTimeout(function () {
  if (window.PID && PID.App && (PID.App.ready || PID.App.failed)) return;
  var s = document.getElementById('splash');
  if (!s) return;
  s.classList.add('slow');
  var m = s.querySelector('.splash-msg');
  if (m) m.textContent = 'This is taking longer than expected. If nothing happens, reload the page or check the browser console.';
}, 15000);
