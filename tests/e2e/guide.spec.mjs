// Guided tour (js/guide.js): every step finds its part of the screen, and nothing of the user's is changed.
import { test, expect } from '@playwright/test';
import { openApp, collectErrors } from './app.mjs';

const start = page => page.evaluate(() => PID.Commands.run('help.tour'));
const step = page => page.evaluate(() => PID.Guide.step);
const prefs = page => page.evaluate(() => JSON.stringify(Object.entries(localStorage)
  .filter(([k]) => /^pid\.(rightTab|leftW|rightW|leftCollapsed|rightCollapsed)$/.test(k)).sort()));
const panels = page => page.evaluate(() => ['left', 'right'].map(s => PID.App.isPanelCollapsed(s)));

for (const [width, height] of [[1600, 900], [1280, 720], [1024, 700], [700, 600]]) {
  test(`every step rings something and its card fits at ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const errors = collectErrors(page);
    await openApp(page);
    const before = [await prefs(page), await panels(page)];
    await start(page);
    const ids = await page.evaluate(() => PID.Guide.steps());
    expect(ids.length).toBe(13);
    for (const id of ids) {
      expect(await step(page)).toBe(id);
      await page.waitForTimeout(260); // ring and panel transitions
      const g = await page.evaluate(() => {
        const box = s => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
        return { none: document.querySelector('#guide').classList.contains('no-target'), card: box('.guide-card'), ring: box('.guide-ring'), text: document.querySelector('.guide-text').textContent };
      });
      expect(g.none, `${id} has a target`).toBe(id === 'welcome');
      for (const b of g.none ? [g.card] : [g.card, g.ring]) {
        expect(b.l, id).toBeGreaterThanOrEqual(0);
        expect(b.t, id).toBeGreaterThanOrEqual(0);
        expect(b.r, id).toBeLessThanOrEqual(width);
        expect(b.b, id).toBeLessThanOrEqual(height);
      }
      expect(g.text, `${id}: every command named in the text exists`).not.toMatch(/the menu(?!s)|[{}]/);
      await page.locator('.guide-foot .btn-primary').click();
    }
    await expect(page.locator('#guide')).toHaveCount(0);
    expect([await prefs(page), await panels(page)], 'panels and preferences as before').toEqual(before);
    expect(errors).toEqual([]);
  });
}

test('the welcome guide offers the tour', async ({ page }) => {
  await openApp(page, { quickstart: true });
  await page.getByRole('button', { name: 'Take the tour' }).click();
  await expect(page.locator('.modal-quickstart')).toHaveCount(0);
  await expect(page.locator('.guide-card')).toContainText('Welcome to P&ID Designer');
  await expect(page.locator('.guide-foot .btn-primary')).toBeFocused();
});

test('the Help menu starts the tour', async ({ page }) => {
  await openApp(page);
  await page.locator('#menubar .menubar-item', { hasText: 'Help' }).click();
  await page.locator('#menu-root').getByText('Guided tour').click();
  await expect(page.locator('.guide-card')).toBeVisible();
});

test('keys drive the tour and nothing reaches the app behind it', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => { PID.App.switchTab('versions'); PID.Editor.selectAll(); });
  const items = await page.evaluate(() => PID.app.doc.items.length);
  await start(page);
  await page.keyboard.press('ArrowRight');
  expect(await step(page)).toBe('components');
  await page.keyboard.press('Enter');
  expect(await step(page)).toBe('sheet');
  await page.keyboard.press('ArrowLeft');
  expect(await step(page)).toBe('components');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+k');
  await page.mouse.click(700, 450); // beside the card
  await expect(page.locator('.cmdk-modal')).toHaveCount(0);
  await expect(page.locator('.guide-foot .btn-primary')).toBeFocused();
  for (let i = 0; i < 4; i++) { // Tab stays in the card
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement.closest('.guide-card'))).toBe(true);
  }
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => PID.App.tab)).toBe('props');
  await page.keyboard.press('Escape');
  await expect(page.locator('#guide')).toHaveCount(0);
  expect(await page.evaluate(() => [PID.App.tab, PID.app.doc.items.length])).toEqual(['versions', items]);
  await page.keyboard.press('Control+k'); // shortcuts work again
  await expect(page.locator('.cmdk-modal')).toBeVisible();
});

test('a panel the user has hidden is shown for its step only', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => { PID.App.setPanelCollapsed('left', true); PID.App.setPanelCollapsed('right', true); });
  const before = await prefs(page);
  await start(page);
  await page.keyboard.press('ArrowRight');
  expect(await panels(page)).toEqual([false, true]);
  await page.keyboard.press('ArrowRight');
  expect(await panels(page)).toEqual([true, true]);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  expect(await panels(page)).toEqual([true, false]);
  await page.keyboard.press('Escape');
  expect(await panels(page)).toEqual([true, true]);
  expect(await prefs(page)).toBe(before);
});
