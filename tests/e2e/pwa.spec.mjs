// Installable app (ROADMAP F7): manifest + service worker over http, offline reload; nothing of it on file://.
import { test, expect } from '@playwright/test';
import { openApp, collectErrors } from './app.mjs';

const URL = 'http://127.0.0.1:4173/index.html';
const ready = page => page.waitForFunction(() => window.PID && PID.App && PID.App.ready, null, { timeout: 30_000 });

test('served over http: manifest, service worker, and the app reloads offline', async ({ page, context }) => {
  const errors = collectErrors(page);
  await page.addInitScript(() => { try { localStorage.setItem('pid.quickstartSeen', '1'); } catch (e) { /* ignore */ } });
  await page.goto(URL);
  await ready(page);
  expect(await page.evaluate(() => !!document.querySelector('link[rel="manifest"]'))).toBe(true);
  await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => true), null, { timeout: 30_000 });
  // everything precached?
  const cached = await page.evaluate(async () => (await (await caches.open('pid-designer-v1')).keys()).length);
  expect(cached).toBeGreaterThan(80);
  const items = await page.evaluate(() => PID.app.doc.items.length);

  await context.setOffline(true);
  await page.reload();
  await ready(page);
  expect(await page.evaluate(() => PID.app.doc.items.length)).toBe(items);
  await context.setOffline(false);
  expect(errors.filter(e => !/net::ERR_INTERNET_DISCONNECTED/.test(e))).toEqual([]);
});

test('opened from disk: no manifest and no service worker', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => ({ manifest: !!document.querySelector('link[rel="manifest"]'), served: PID.PWA.served }));
  expect(r).toEqual({ manifest: false, served: false });
});
