// Shared helpers for the end-to-end tests.
import { pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const APP_URL = pathToFileURL(join(ROOT, 'index.html')).href;

/** Console errors and uncaught exceptions of a page, collected from the moment it opens. */
export function collectErrors(page) {
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e && e.stack || e)));
  return errors;
}

/** Open the app with the welcome guide already dismissed and wait until it has booted. hold: ms of press-and-hold for
 *  the Hand tool. Off by default: on a loaded computer the next mouse move can come so late that a drag is a real hold. */
export async function openApp(page, { quickstart = false, hold = Infinity } = {}) {
  if (!quickstart) await page.addInitScript(() => { try { localStorage.setItem('pid.quickstartSeen', '1'); } catch (e) { /* ignore */ } });
  await page.goto(APP_URL);
  await page.waitForFunction(() => window.PID && PID.App && (PID.App.ready || PID.App.failed), null, { timeout: 30_000 });
  const state = await page.evaluate(() => ({ ready: PID.App.ready, failed: PID.App.failed }));
  expect(state.failed, 'app start-up failed').toBe(false);
  await page.evaluate(ms => { PID.Editor.holdMs = ms; }, hold);
}

/** Wait until the autosave of the current project has reached the browser store. */
export async function waitSaved(page) {
  await expect(page.locator('body')).not.toContainText('Saving…', { timeout: 15_000 });
}
