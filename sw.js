/* P&ID Designer — service worker (ROADMAP F7). Only registered when the app is served over http(s) (js/pwa.js);
 * opening index.html from disk does not use it.
 *
 * Network first: when online every file comes from the server (so an update shows up on the next reload) and the copy
 * in the cache is refreshed; offline, the cached copy is used. Everything the app needs is cached at install time, so
 * it works offline from the first visit on. The app never calls other hosts except the optional Claude API, which is
 * not cached. PRECACHE must list every file index.html loads — tests/unit/pwa.test.mjs checks it.
 */
'use strict';

const CACHE = 'pid-designer-v1';
const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'js/boot-theme.js',
  'css/base.css',
  'css/editor.css',
  'css/pipes.css',
  'css/palette.css',
  'css/properties.css',
  'css/history.css',
  'css/designer.css',
  'css/app.css',
  'css/view3d.css',
  'css/chat.css',
  'css/lint.css',
  'css/quality.css',
  'css/sim.css',
  'css/sheets.css',
  'css/procdata.css',
  'css/docs.css',
  'css/exchange.css',
  'css/aiplus.css',
  'css/diff.css',
  'css/walk3d.css',
  'css/integ.css',
  'css/guide.css',
  'js/core.js',
  'js/tags-lib.js', 'js/layers-lib.js', 'js/titleblock-lib.js', 'js/linedata-lib.js', 'js/model.js',
  'js/render.js',
  'js/symbols/valves.js',
  'js/symbols/equipment.js',
  'js/symbols/vessels.js',
  'js/symbols/instruments.js',
  'js/symbols/piping.js',
  'js/sheet.js',
  'js/store.js',
  'js/history.js',
  'js/projects.js',
  'js/editor.js',
  'js/pipes.js',
  'js/palette.js',
  'js/valvedata.js', 'js/headerlayout.js', 'js/properties.js',
  'js/designer.js',
  'js/export.js',
  'js/sample.js',
  'vendor/three.min.js',
  'js/view3d.js',
  'js/ai/autodraw.js',
  'js/ai/rules.js',
  'js/ai/claude.js',
  'js/ai/edit.js',
  'js/ai/review.js',
  'js/chat.js',
  'js/lint.js',
  'js/quality.js',
  'js/tidy.js',
  'js/sim-model.js',
  'js/sim.js',
  'js/sheets.js',
  'js/procdata-lib.js',
  'js/procdata.js',
  'js/procdata-ui.js', 'js/specs-lib.js', 'js/specs.js', 'js/linedata.js', 'js/grid-lib.js', 'js/grid.js', 'js/excel-lib.js', 'js/excel.js', 'js/tags.js', 'js/layers.js', 'js/titleblock.js',
  'js/sheets-tools.js',
  'js/docs-gen.js',
  'js/docs-xlsx.js',
  'js/docs.js',
  'js/exchange-dexpi.js',
  'js/exchange-dxf.js',
  'js/exchange-3d.js',
  'js/exchange-underlay.js',
  'js/exchange.js',
  'js/diff.js',
  'js/walk3d.js',
  'js/tour3d.js',
  'js/merge-lines.js', 'js/merge-lib.js', 'js/share-lib.js', 'js/share.js', 'js/filelink.js', 'js/folder.js',
  'js/health.js',
  'js/pwa.js',
  'js/ai/templates.js',
  'js/ai/explain.js',
  'js/ai/vision.js',
  'js/ai/voice.js',
  'js/command-palette.js',
  'js/guide.js',
  'js/app.js',
  'js/boot-watchdog.js',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('pid-designer-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(fetch(req).then(res => {
    if (res && res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy));
    }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true })
    .then(hit => hit || (req.mode === 'navigate' ? caches.match('index.html') : undefined))
    .then(hit => hit || Response.error())));
});
