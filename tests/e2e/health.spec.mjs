// Storage health and backup reminder (ROADMAP K8).
import { test, expect } from '@playwright/test';
import { openApp } from './app.mjs';

test('storage status reports the store, the projects and no backup yet', async ({ page }) => {
  await openApp(page);
  const st = await page.evaluate(() => PID.Health.status());
  expect(st.backend).toBe('indexeddb');
  expect(st.projects).toBeGreaterThan(0);
  expect(st.lastBackup).toBe(0);
  expect(st.backupDue).toBe(false); // first use: the 14 days start now
});

test('backup reminder appears when changes are older than the last backup by 14 days, and a backup clears it', async ({ page }) => {
  await openApp(page);
  const DAY = 864e5;
  await page.evaluate(async d => {
    await PID.Store.setMeta(PID.Health.KEYS.firstSeen, Date.now() - 30 * d);
    await PID.Store.setMeta(PID.Health.KEYS.lastBackup, Date.now() - 20 * d);
  }, DAY);
  // the open project counts as changed after the old backup
  expect((await page.evaluate(() => PID.Health.status())).backupDue).toBe(true);
  await page.evaluate(() => PID.Health.check({ force: true }));
  const toast = page.locator('.toast', { hasText: 'Your last backup was 20 days ago' }).first(); // the app's own check, 3 s after the start, may show it too
  await expect(toast).toBeVisible();
  await expect(toast.getByRole('button', { name: 'Back up now' })).toBeVisible();
  // dismissing snoozes it for 3 days
  await toast.locator('.toast-close').click();
  await expect.poll(() => page.evaluate(k => PID.Store.getMeta(k), 'health.snoozeUntil')).toBeGreaterThan(Date.now() + 2 * DAY);
  // a backup resets the clock
  await page.evaluate(() => PID.bus.emit('backup:done', {}));
  await expect.poll(async () => (await page.evaluate(() => PID.Health.status())).backupDue).toBe(false);
});

test('the status dialog opens from the Help menu command', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => PID.Commands.run('help.storage'));
  const dlg = page.locator('.health-modal');
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText('IndexedDB');
  await expect(dlg).toContainText('Last backup');
});

test('a real backup download records the backup time', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => PID.Commands.run('exchange.backup'));
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download backup' }).click();
  expect((await download).suggestedFilename()).toMatch(/^pid-designer-backup-.*\.zip$/);
  await expect.poll(() => page.evaluate(() => PID.Store.getMeta('health.lastBackup'))).toBeGreaterThan(Date.now() - 60_000);
});
