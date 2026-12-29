// 3D tour (js/tour3d.js): the Tour tab beside P&ID | 3D, its controls and the movie; and the equipment nozzle headers.
import { test, expect } from '@playwright/test';
import { openApp, collectErrors, waitSaved } from './app.mjs';

const state = page => page.evaluate(() => PID.Tour3D.state);
/** Firefox has no WebGL on a computer without graphics: nothing to fly through there. Chromium always has it. */
async function needs3D(page, browserName) {
  const webgl = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
  test.skip(browserName === 'firefox' && !webgl, 'no WebGL in this Firefox');
  expect(webgl, 'WebGL').toBe(true);
}
const mode = page => page.evaluate(() => document.querySelector('.v3d-toggle [aria-selected="true"]').dataset.mode);

test('the Tour tab flies through the plant; P&ID and 3D lead out of it', async ({ page, browserName }) => {
  const errors = collectErrors(page);
  await openApp(page);
  await needs3D(page, browserName);
  const tabs = page.locator('.v3d-toggle button');
  await expect(tabs).toHaveText(['P&ID', '3D', 'Tour']);
  await tabs.nth(2).click();
  await expect.poll(async () => (await state(page)).t, { timeout: 30_000 }).toBeGreaterThan(0.2);
  const s = await state(page);
  expect(s.playing).toBe(true);
  expect(s.stops).toBeGreaterThan(1);
  expect(await mode(page)).toBe('tour');
  await expect(page.locator('.tour-bar')).toBeVisible();
  await page.keyboard.press('Space');
  expect((await state(page)).playing).toBe(false);
  await tabs.nth(1).click();
  expect(await mode(page)).toBe('3d');
  await expect(page.locator('.tour-bar')).toBeHidden();
  await tabs.nth(2).click();
  await tabs.nth(0).click();
  expect(await mode(page)).toBe('pid');
  expect((await state(page)).touring).toBe(false);
  expect(errors).toEqual([]);
});

test('a tour movie is recorded and downloaded', async ({ page, browserName }) => {
  test.setTimeout(150_000); // 3D and video are both made in software here, slow beside other tests
  await page.setViewportSize({ width: 800, height: 500 });
  await openApp(page);
  await needs3D(page, browserName);
  await page.locator('.v3d-toggle button').nth(2).click();
  await expect.poll(async () => (await state(page)).dur, { timeout: 30_000 }).toBeGreaterThan(1);
  const download = page.waitForEvent('download', { timeout: 100_000 });
  await page.locator('.tour-rec').click();
  await expect.poll(async () => (await state(page)).recording).toBe(true);
  await page.waitForTimeout(1500);
  await page.evaluate(() => PID.Tour3D.seek(PID.Tour3D.state.dur - 0.3)); // skip to the end
  expect((await download).suggestedFilename()).toMatch(/3D tour\.(mp4|webm)$/);
});

test('an encoder that gives no pictures is reported, and the next movie is WebM', async ({ page, browserName }) => {
  await page.addInitScript(() => {
    window.recorders = [];
    window.MediaRecorder = class {
      static isTypeSupported() { return true; }
      constructor(stream, o) { this.mimeType = o.mimeType; this.state = 'inactive'; recorders.push(this); }
      start() { this.state = 'recording'; setTimeout(() => this.ondataavailable({ data: new Blob(['x'.repeat(36)]) }), 50); }
      stop() { this.state = 'inactive'; setTimeout(() => this.onstop(), 0); }
    };
  });
  await openApp(page);
  await needs3D(page, browserName);
  await page.evaluate(() => PID.Commands.run('view.recordTour3d'));
  await page.evaluate(() => PID.Tour3D.seek(PID.Tour3D.state.dur));
  await expect(page.locator('.tour-rec-label')).toContainText('Saving movie');
  await expect(page.locator('#toast-root')).toContainText('could not be saved', { timeout: 25_000 });
  expect((await state(page)).recording).toBe(false);
  await page.evaluate(() => PID.Commands.run('view.recordTour3d'));
  expect(await page.evaluate(() => recorders.map(r => r.mimeType.split(';')[0]))).toEqual(['video/mp4', 'video/webm']);
});

test('without WebGL, Tour says so and the drawing stays usable', async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...a) { return /webgl/.test(type) ? null : get.call(this, type, ...a); };
  });
  await openApp(page);
  const tabs = page.locator('.v3d-toggle button');
  await tabs.nth(2).click();
  await expect(page.locator('.v3d-empty')).toContainText('WebGL is not available');
  expect((await state(page)).touring).toBe(false);
  await page.evaluate(() => PID.Commands.run('view.recordTour3d'));
  expect((await state(page)).recording).toBe(false);
  await tabs.nth(0).click();
  expect(await mode(page)).toBe('pid');
  await expect(page.locator('#canvas-wrap')).toBeVisible();
});

test('the guided tour explains the drawing, not the 3D view, and brings the view back', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => PID.View3D.show());
  await page.evaluate(() => PID.Commands.run('help.tour'));
  expect(await page.evaluate(() => PID.View3D.isActive())).toBe(false);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => PID.View3D.isActive())).toBe(true);
});

test('a header on a nozzle is a connection, is saved and is locked with its layer', async ({ page }) => {
  await openApp(page);
  const id = await page.evaluate(() => {
    const d = PID.app.doc;
    const v = d.add(PID.Model.component('vessel.vertical', 1300, 400, { tag: 'V-HDR' }));
    const port = d.symbolDef(v).ports.find(p => p.dir === 'N').id;
    d.update(v.id, { nozzles: [{ id: `p:${port}`, port, size: '100NB', flange: true, header: { height: 20, spacing: 24, branches: [{ id: 'B1', size: '25NB' }, { id: 'B2', size: '25NB' }] } }] });
    d.commit('Test: header');
    PID.Editor.select([v.id]);
    PID.App.switchTab('props');
    return v.id;
  });
  const ports = () => page.evaluate(i => ['B1', 'B2'].map(b => !!PID.Symbols.port(PID.app.doc.get(i), b, PID.app.doc.symbolDef(PID.app.doc.get(i)))), id);
  expect(await ports()).toEqual([true, true]);
  await page.waitForTimeout(1500);
  await waitSaved(page);
  await page.reload();
  await page.waitForFunction(() => window.PID && PID.App && PID.App.ready);
  expect(await ports()).toEqual([true, true]);
  // locked: its nozzle fields cannot be changed
  const enabled = () => page.evaluate(i => {
    PID.Editor.select([i]);
    PID.App.switchTab('props');
    return new Promise(r => setTimeout(() => r([...document.querySelectorAll('.pp-nz-size')].map(x => !x.disabled)), 400));
  }, id);
  const open = await enabled();
  expect(open.length).toBeGreaterThan(0);
  expect(open.every(Boolean)).toBe(true);
  await page.evaluate(i => { PID.app.doc.update(i, { locked: true }); PID.app.doc.commit('lock'); }, id);
  expect((await enabled()).some(Boolean)).toBe(false);
});

test('ball valves have sizing data', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const def = PID.Symbols.all().find(s => PID.ValveData.isBall(s));
    const it = PID.app.doc.add(PID.Model.component(def.id, 1300, 400, { props: { size: '50' } }));
    PID.app.doc.commit('Test: ball valve');
    PID.Editor.select([it.id]);
    PID.App.switchTab('props');
    return new Promise(done => setTimeout(() => done({ summary: PID.ValveData.summary(it), text: document.querySelector('#props').textContent }), 400));
  });
  expect(typeof r.summary).toBe('string');
  expect(r.text).toMatch(/ball valve|bore/i);
});
