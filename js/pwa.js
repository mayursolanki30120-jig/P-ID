/* P&ID Designer — pwa.js: installable app (ROADMAP F7).
 *
 * Only when the app is served over http(s) — e.g. GitHub Pages or an intranet server — this adds the web app manifest
 * (so Chrome / Edge offer "Install") and registers the service worker sw.js (so it keeps working offline). Opened
 * from disk (file://) it does nothing: service workers and manifests are not available there, and the app already
 * works offline.
 * The installed app opens .pid.json files from the desktop (manifest file_handlers): each one is imported as a new
 * project and linked, so changes are written back to that file (js/filelink.js).
 */
(function (PID) {
  'use strict';

  const served = /^https?:$/.test(location.protocol);
  const PWA = { served, registration: null };

  if (served) {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = 'manifest.webmanifest';
    document.head.appendChild(link);
    const theme = document.createElement('meta');
    theme.name = 'theme-color';
    theme.content = '#2563eb';
    document.head.appendChild(theme);

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('sw.js').then(r => { PWA.registration = r; })
          .catch(e => console.warn('[PID.PWA] offline support is not available:', e && e.message));
      });
    }

    if ('launchQueue' in window && typeof window.launchQueue.setConsumer === 'function') {
      window.launchQueue.setConsumer(params => {
        const files = (params && params.files) || [];
        if (!files.length) return;
        const open = async () => {
          for (const h of files) {
            // eslint-disable-next-line no-await-in-loop
            if (PID.FileLink && PID.FileLink.openHandle) await PID.FileLink.openHandle(h);
          }
        };
        if (PID.App && PID.App.ready) open(); else PID.bus.on('app:ready', open);
      });
    }
  }

  PID.PWA = PWA;
})(window.PID);
