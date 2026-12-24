// Floors, capacity, MOC, the ANFD symbol and press-and-hold panning.
import { test, expect } from '@playwright/test';
import { openApp, collectErrors } from './app.mjs';

test('deleting a floor keeps the equipment of every sheet on its floor', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  // sheet 1: a tank on the second floor; sheet 2 (open): one on the first and one on the second floor
  await page.evaluate(() => {
    const put = floor => {
      const it = PID.app.doc.add({ type: 'component', symbol: 'vessel.vertical', x: 300, y: 300, props: { floor } });
      PID.app.doc.commit('Add');
      return it.id;
    };
    window.t = { a: put('2') };
    PID.Sheets.add({ name: 'Two', quiet: true });
    window.t.b = put('1');
    window.t.c = put('2');
    PID.Editor.clearSelection();
  });
  const floors = () => page.evaluate(() => {
    const d = PID.app.doc, all = [].concat(...PID.Sheets.list(d).map(s => s.items));
    return ['a', 'b', 'c'].map(k => {
      const f = PID.Model.floorOf(all.find(i => i.id === window.t[k]), d.settings);
      return f.set ? f.name : null;
    });
  });
  expect(await floors()).toEqual(['Second floor', 'First floor', 'Second floor']);
  const row = page.locator('.pp-floor[data-index="1"]');
  if (!await row.isVisible()) await page.locator('.pp').getByText('Floors', { exact: true }).click();
  await row.getByRole('button', { name: 'Delete floor' }).click();
  expect(await floors()).toEqual(['Second floor', null, 'Second floor']);
  await page.evaluate(() => PID.Commands.run('edit.undo'));
  expect(await floors()).toEqual(['Second floor', 'First floor', 'Second floor']);
  expect(errors).toEqual([]);
});

test('floor, capacity and MOC show under the tag; a floor list without usable entries falls back', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const it = PID.app.doc.add({ type: 'component', symbol: 'filter.anfd', x: 300, y: 300, tag: 'F-901', showMoc: true,
      props: { floor: '1', capacity: 2500, material: 'SS316L', lining: 'PTFE lined' } });
    return { lines: PID.Model.componentLabel(it).lines, floors: PID.Model.normFloors([null]).length };
  });
  expect(r.lines).toEqual(['F-901', 'CAP. 2,500 L', 'MOC: SS316L + PTFE LINED', 'FIRST FLOOR EL +5.000']);
  expect(r.floors).toBeGreaterThan(0);
});

test('press and hold switches to the hand; a click goes back to Select', async ({ page }) => {
  await openApp(page, { hold: 450 });
  await page.evaluate(() => PID.Editor.clearSelection());
  const box = await page.locator('#canvas-wrap').boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.locator('.hand-badge')).toHaveClass(/\bon\b/);
  await page.mouse.move(x + 60, y + 40, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.hand-badge')).toHaveClass(/\bon\b/); // stays on
  await page.mouse.click(x, y);
  await expect(page.locator('.hand-badge')).not.toHaveClass(/\bon\b/);
});

test('a drag while the page is busy moves the item instead of the sheet', async ({ page }) => {
  await openApp(page, { hold: 4000 }); // long enough for a slow test computer; the page is busy for longer still
  const at = await page.evaluate(() => {
    const c = PID.app.doc.components().find(i => /^P-\d+$/.test(i.tag));
    window.t = { id: c.id, x: c.x, y: c.y };
    return PID.Editor.worldToScreen(c.x, c.y);
  });
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.evaluate(() => { const end = performance.now() + 4500; while (performance.now() < end) { /* busy */ } });
  await page.mouse.move(at.x + 80, at.y + 80, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.hand-badge.on')).toHaveCount(0);
  expect(await page.evaluate(() => { const c = PID.app.doc.get(window.t.id); return c.x !== window.t.x || c.y !== window.t.y; })).toBe(true);
});
