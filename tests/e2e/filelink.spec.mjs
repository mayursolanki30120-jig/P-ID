// Save to file (ROADMAP F6). The browser's file picker cannot be automated, so a stand-in file handle records writes.
import { test, expect } from '@playwright/test';
import { openApp } from './app.mjs';

async function fakePicker(page) {
  await page.addInitScript(() => {
    window.__writes = [];
    window.__perm = 'granted';
    const handle = {
      kind: 'file', name: 'plant.pid.json',
      queryPermission: async () => window.__perm,
      requestPermission: async () => { window.__perm = 'granted'; return 'granted'; },
      createWritable: async () => {
        if (window.__perm !== 'granted') { const e = new Error('no permission'); e.name = 'NotAllowedError'; throw e; }
        let buf = '';
        return { write: async t => { buf += t; }, close: async () => { window.__writes.push(buf); } };
      },
    };
    window.showSaveFilePicker = async () => handle;
    window.showOpenFilePicker = async () => [handle];
  });
}
const writes = page => page.evaluate(() => window.__writes.map(t => JSON.parse(t)));
const commitPump = (page, tag) => page.evaluate(t => {
  PID.app.doc.add(PID.Model.component('pump.centrifugal', 1200, 300, { tag: t }));
  PID.app.doc.commit('Test: add pump');
}, tag);

test('Save to file writes a project file, then every change, and pauses without permission', async ({ page }) => {
  await fakePicker(page);
  await openApp(page);
  await page.evaluate(() => PID.Commands.run('file.saveToFile'));
  await expect.poll(async () => (await writes(page)).length).toBe(1);
  const first = (await writes(page))[0];
  expect(first.format).toBe('pid-designer-project');
  expect(first.doc.items.length).toBeGreaterThan(10);
  await expect(page.locator('.toast', { hasText: 'Saving to "plant.pid.json"' })).toBeVisible();
  // re-importable with the normal importer
  expect(await page.evaluate(d => !PID.Export.parseImport(d, 'plant.pid.json').error, first)).toBe(true);

  await commitPump(page, 'P-FILE1');
  await expect.poll(async () => (await writes(page)).some(w => w.doc.items.some(i => i.tag === 'P-FILE1'))).toBe(true);

  // permission withdrawn (e.g. after a browser restart): writing pauses, Reconnect resumes and catches up
  await page.evaluate(() => { window.__perm = 'prompt'; });
  await commitPump(page, 'P-FILE2');
  const toast = page.locator('.toast', { hasText: 'not being written' });
  await expect(toast).toBeVisible();
  expect(await page.evaluate(() => PID.FileLink.status().state)).toBe('paused');
  await toast.getByRole('button', { name: 'Reconnect' }).click();
  await expect.poll(async () => (await writes(page)).some(w => w.doc.items.some(i => i.tag === 'P-FILE2'))).toBe(true);
  expect(await page.evaluate(() => PID.FileLink.status().state)).toBe('active');

  // stop saving: further changes stay in the browser only
  const n = (await writes(page)).length;
  await page.evaluate(() => PID.Commands.run('file.unlinkFile'));
  await commitPump(page, 'P-FILE3');
  await page.waitForTimeout(2000);
  expect((await writes(page)).length).toBe(n);
});

test('File menu offers Save to file and Open file', async ({ page }) => {
  await openApp(page);
  await page.getByRole('menuitem', { name: 'File' }).or(page.locator('.menubar-item', { hasText: 'File' })).first().click();
  await expect(page.getByText('Save to file…')).toBeVisible();
  await expect(page.getByText('Open file…')).toBeVisible();
});

test('without the File System Access API, Save to file downloads the project instead', async ({ page }) => {
  await page.addInitScript(() => { delete window.showSaveFilePicker; delete window.showOpenFilePicker; });
  await openApp(page);
  const download = page.waitForEvent('download');
  await page.evaluate(() => PID.Commands.run('file.saveToFile'));
  expect((await download).suggestedFilename()).toMatch(/\.pid\.json$/);
});

test('a file linked while the stored link is still being looked up stays linked', async ({ page }) => {
  await fakePicker(page);
  // hold back the look-up that starts with the project, so that it answers "no file" after the user has chosen one
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open, held = [];
    window.__hold = true;
    window.__release = () => held.splice(0).forEach(f => f());
    IDBFactory.prototype.open = function (name, ...rest) {
      if (name !== 'pid-filelinks' || !window.__hold) return open.call(this, name, ...rest);
      const late = {};
      held.push(() => {
        const rq = open.call(this, name, ...rest);
        rq.onupgradeneeded = () => { late.result = rq.result; late.onupgradeneeded(); };
        rq.onsuccess = () => { late.result = rq.result; late.onsuccess(); };
      });
      window.__heldCount = held.length;
      return late;
    };
  });
  await openApp(page);
  expect(await page.evaluate(() => window.__heldCount)).toBeGreaterThan(0);
  // the browser store must answer the look-up as it was before the file was chosen
  await page.evaluate(() => { window.__hold = false; const get = IDBObjectStore.prototype.get; IDBObjectStore.prototype.get = function (k) { return this.name === 'handles' ? get.call(this, 'none') : get.call(this, k); }; });
  await page.evaluate(() => PID.Commands.run('file.saveToFile'));
  await expect.poll(async () => (await writes(page)).length).toBe(1);
  await page.evaluate(() => window.__release());
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => PID.FileLink.status().state)).toBe('active');
  await commitPump(page, 'P-LATE');
  await expect.poll(async () => (await writes(page)).some(w => w.doc.items.some(i => i.tag === 'P-LATE'))).toBe(true);
});
