// Smoke tests: the app boots cleanly and the core edit → check → save → undo loop works (ROADMAP K4).
import { test, expect } from '@playwright/test';
import { openApp, collectErrors, waitSaved } from './app.mjs';

for (const width of [1600, 1280, 1024]) {
  test(`boots with no console errors at ${width} px and opens the sample project`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const errors = collectErrors(page);
    await openApp(page);
    const info = await page.evaluate(() => ({
      failures: PID.App.failures || [],
      items: PID.app.doc.items.length,
      project: PID.app.project && PID.app.project.name,
    }));
    expect(info.items, 'the first start opens a sample drawing').toBeGreaterThan(10);
    expect(info.project).toBeTruthy();
    await page.waitForTimeout(500); // late errors from deferred start-up work
    expect(errors).toEqual([]);
  });
}

test('the welcome guide shows on the first start only', async ({ page }) => {
  await openApp(page, { quickstart: true });
  await expect(page.locator('.modal-quickstart')).toBeVisible();
  await page.getByRole('button', { name: 'Get started' }).click();
  await expect(page.locator('.modal-quickstart')).toHaveCount(0);
  await page.reload();
  await page.waitForFunction(() => window.PID && PID.App && PID.App.ready);
  await page.waitForTimeout(600);
  await expect(page.locator('.modal-quickstart')).toHaveCount(0);
});

test('every module loaded: no missing features', async ({ page }) => {
  await openApp(page);
  const missing = await page.evaluate(() => PID.App.missing || []);
  expect(missing).toEqual([]);
  const apis = await page.evaluate(() => ['Model', 'Doc', 'Lint', 'Export', 'ProcCalc', 'Sim', 'Docs', 'Diff', 'View3D', 'CommandPalette', 'Exchange']
    .filter(k => !PID[k]));
  expect(apis).toEqual([]);
});

test('edit, undo and redo through the keyboard', async ({ page }) => {
  await openApp(page);
  const before = await page.evaluate(() => PID.app.doc.items.length);
  await page.evaluate(() => {
    const d = PID.app.doc;
    d.add(PID.Model.component('pump.centrifugal', 1200, 300));
    d.commit('Test: add pump');
  });
  expect(await page.evaluate(() => PID.app.doc.items.length)).toBe(before + 1);
  await page.locator('#canvas, .canvas, svg').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => PID.app.doc.items.length)).toBe(before);
  await page.keyboard.press('Control+y');
  await expect.poll(() => page.evaluate(() => PID.app.doc.items.length)).toBe(before + 1);
});

test('changes are saved automatically and survive a reload', async ({ page }) => {
  await openApp(page);
  const tag = await page.evaluate(() => {
    const d = PID.app.doc;
    const it = d.add(PID.Model.component('vessel.vertical', 1300, 400, { tag: 'V-E2E' }));
    d.commit('Test: add vessel');
    return it.tag;
  });
  expect(tag).toBe('V-E2E');
  await page.waitForTimeout(1500);
  await waitSaved(page);
  await page.reload();
  await page.waitForFunction(() => window.PID && PID.App && PID.App.ready);
  expect(await page.evaluate(() => !!PID.app.doc.findByTag('V-E2E'))).toBe(true);
});

test('restoring a version brings back the sheets that are not open as well', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(async () => {
    const d = PID.app.doc, kept = () => PID.Sheets.list(d).map(s => s.items.filter(i => i.text === 'KEEP').length);
    PID.Commands.run('sheets.add');
    d.add(PID.Model.text(300, 300, 'KEEP'));
    d.commit('text');
    const [a, b] = PID.Sheets.list(d).map(s => s.id);
    PID.Sheets.switchTo(a);
    const v = await PID.History.saveVersion('v1', '', { silent: true }), restore = () => PID.History.restoreVersion(v.id, { confirm: false, toast: false });
    const same = await restore();
    PID.Sheets.switchTo(b);
    d.remove(d.items.map(i => i.id));
    d.commit('empty');
    PID.Sheets.switchTo(a);
    return { same, lost: kept(), restored: await restore(), now: kept() };
  });
  expect(r).toEqual({ same: false, lost: [0, 0], restored: true, now: [0, 1] });
});

test('the drawing check runs and finds a loose line end', async ({ page }) => {
  await openApp(page);
  const res = await page.evaluate(() => {
    const d = new PID.Doc(PID.Model.defaultDoc(), { silent: true });
    d.add(PID.Model.pipe([[100, 100], [300, 100]], 'process'));
    const issues = PID.Lint.run(d);
    return { s: PID.Lint.summary(issues), rules: issues.map(i => i.rule) };
  });
  expect(res.s.error).toBeGreaterThan(0);
});

test('command palette opens with Ctrl+K and finds commands', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('Control+k');
  const modal = page.locator('.cmdk-modal');
  await expect(modal).toBeVisible();
  await page.keyboard.type('dxf');
  await expect(modal).toContainText(/DXF/i);
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
});

test('SVG export of the sample drawing is well-formed', async ({ page }) => {
  await openApp(page);
  const svg = await page.evaluate(() => PID.Export.svgString(PID.app.doc.toJSON(), {}));
  expect(svg).toContain('<svg');
  const ok = await page.evaluate(s => !new DOMParser().parseFromString(s, 'image/svg+xml').querySelector('parsererror'), svg);
  expect(ok).toBe(true);
});

test('a project file from a newer version imports with a warning', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const doc = PID.app.doc.toJSON();
    doc.schema = PID.Model.SCHEMA + 1;
    return PID.Export.parseImport({ format: 'pid-designer-project', version: 1, doc }, 'future.pid.json');
  });
  expect(r.error).toBeUndefined();
  expect(r.warning).toMatch(/newer version/);
});

test('no two commands share a keyboard shortcut', async ({ page }) => {
  await openApp(page);
  const dupes = await page.evaluate(() => {
    const seen = new Map(), out = [];
    for (const c of PID.Commands.all()) for (const s of c.shortcut || []) {
      const k = PID.Commands.format(s).toLowerCase();
      if (seen.has(k)) out.push(`${k}: ${seen.get(k)} / ${c.name}`); else seen.set(k, c.name);
    }
    return out;
  });
  expect(dupes).toEqual([]);
});
