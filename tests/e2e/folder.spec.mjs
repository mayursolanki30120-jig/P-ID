// All projects in one folder (ROADMAP F6). A folder that two computers share is kept by the test; the browser's own file
// system (OPFS) gives real handles, which survive a reload.
import { test, expect } from '@playwright/test';
import { openApp, collectErrors } from './app.mjs';

const makeFolder = () => ({ files: new Map(), time: 1, allowed: true });
/** A "computer" whose folder dialog gives `folder`: a map from "sub/name" to its text. */
async function computer(browser, folder, name) {
  const page = await (await browser.newContext()).newPage();
  page.errors = collectErrors(page);
  await page.exposeFunction('__names', () => Array.from(folder.files.keys()));
  await page.exposeFunction('__file', p => folder.files.get(p) || null);
  await page.exposeFunction('__put', (p, text) => { folder.files.set(p, { text, time: ++folder.time }); });
  await page.exposeFunction('__remove', p => { folder.files.delete(p); });
  await page.exposeFunction('__allowed', ask => { if (ask) folder.allowed = true; return folder.allowed ? 'granted' : 'prompt'; });
  await page.addInitScript(n => {
    if (n) localStorage.setItem('pid.userName', n);
    const gone = () => Object.assign(new Error('gone'), { name: 'NotFoundError' });
    const perm = { queryPermission: () => window.__allowed(false), requestPermission: () => window.__allowed(true) };
    const file = path => Object.assign({
      kind: 'file', name: path.split('/').pop(), path,
      isSameEntry: async h => h.path === path,
      getFile: async () => { const f = await window.__file(path); if (!f) throw gone(); return Object.defineProperties(new File([f.text], path), { lastModified: { value: f.time } }); },
      createWritable: async () => { let buf = ''; return { write: async t => { buf += t; }, abort: async () => {}, close: () => window.__put(path, buf) }; },
    }, perm);
    const dir = path => Object.assign({
      kind: 'directory', name: path ? path.split('/').pop() : 'P&ID projects',
      async* entries() {
        const at = path ? `${path}/` : '', seen = new Set();
        for (const p of (await window.__names()).filter(x => x.startsWith(at)).map(x => x.slice(at.length))) {
          const [first, ...rest] = p.split('/');
          if (!seen.has(first)) { seen.add(first); yield [first, rest.length ? dir(at + first) : file(at + first)]; }
        }
      },
      getFileHandle: async (n, o) => { const p = path ? `${path}/${n}` : n; if (!await window.__file(p)) { if (!o || !o.create) throw gone(); await window.__put(p, ''); } return file(p); },
      getDirectoryHandle: async n => dir(path ? `${path}/${n}` : n),
      removeEntry: n => window.__remove(path ? `${path}/${n}` : n),
      resolve: async h => (h.path && (!path || h.path.startsWith(`${path}/`)) ? h.path.slice(path ? path.length + 1 : 0).split('/') : null),
    }, perm);
    window.showDirectoryPicker = async () => dir('');
    window.showSaveFilePicker = window.showOpenFilePicker = async () => { throw Object.assign(new Error('no'), { name: 'AbortError' }); };
  }, name);
  await openApp(page);
  return page;
}
const add = (page, tag) => page.evaluate(t => { PID.app.doc.add(PID.Model.component('pump.centrifugal', 1200, 300, { tag: t })); PID.app.doc.commit(`Add ${t}`); }, tag);
const tags = page => page.evaluate(() => PID.app.doc.items.map(i => i.tag).filter(t => /^X-/.test(t || '')).sort());
const names = folder => Array.from(folder.files.keys()).sort();
const inFile = (folder, name) => { const f = folder.files.get(name); return f && f.text ? JSON.parse(f.text) : null; };
const manager = async page => { await page.evaluate(() => { PID.Commands.run('file.open'); }); return page.locator('.pm-modal'); };

test('a changed project gets a file in the folder, and the other computer has it', async ({ browser }) => {
  const folder = makeFolder(), a = await computer(browser, folder, 'Asha'), b = await computer(browser, folder, 'Ben');
  expect(await a.evaluate(() => PID.Folder.choose())).toBe(true);
  await a.waitForTimeout(1500);
  expect(names(folder)).toEqual([]); // looking at a project writes nothing
  const name = await a.evaluate(() => PID.app.project.name), file = `${name}.pid.json`;
  await add(a, 'X-A1');
  await expect.poll(() => (inFile(folder, file) || { doc: { items: [] } }).doc.items.some(i => i.tag === 'X-A1')).toBe(true);
  expect(names(folder)).toEqual([file]);

  // the other computer has a project of the same name, and the one in the folder is offered besides it
  expect(await b.evaluate(() => PID.Folder.choose())).toBe(true);
  const m = await manager(b);
  await expect(m.locator('.folder-row')).toHaveCount(1);
  await expect(m.locator('.folder-row')).toContainText('Asha');
  await m.getByRole('button', { name: `Open ${name}` }).click();
  await expect.poll(() => tags(b)).toEqual(['X-A1']);
  expect(await b.evaluate(() => PID.app.project.name)).toBe(name);
  await expect.poll(() => b.evaluate(() => PID.FileLink.status().state)).toBe('active');
  await add(b, 'X-B1');
  await expect.poll(() => tags(a), { timeout: 20_000 }).toEqual(['X-A1', 'X-B1']);

  // its own project of the same name gets another file
  await b.evaluate(async () => { const p = (await PID.Store.listProjects()).find(x => x.id !== PID.app.project.id); await PID.Projects.open(p.id); });
  await add(b, 'X-B2');
  await expect.poll(() => names(folder)).toEqual([`${name} (2).pid.json`, file].sort());
  await expect.poll(() => (inFile(folder, `${name} (2).pid.json`) || { doc: { items: [] } }).doc.items.some(i => i.tag === 'X-B2')).toBe(true);
  expect(inFile(folder, `${name} (2).pid.json`).project.shareId).not.toBe(inFile(folder, file).project.shareId);
  expect(a.errors.concat(b.errors)).toEqual([]);
});

test('a renamed file is found again; a copy made by the cloud folder is offered to be combined', async ({ browser }) => {
  const folder = makeFolder(), a = await computer(browser, folder, 'Asha');
  await a.evaluate(() => PID.Folder.choose());
  await add(a, 'X-A1');
  await expect.poll(() => names(folder).length).toBe(1);
  const [file] = names(folder);
  await expect.poll(() => (inFile(folder, file) || {}).format).toBe('pid-designer-project');
  await expect.poll(() => a.evaluate(() => PID.FileLink.pending())).toBe(false);

  // the same file changed on a computer without connection: the cloud keeps both
  const other = inFile(folder, file);
  other.sync = { v: 1, id: 'sotherpc.1', seen: Object.assign({}, other.sync.seen, { [other.sync.id.split('.')[0]]: +other.sync.id.split('.')[1] }), by: 'Ben', at: new Date().toISOString() };
  other.doc.items.push(Object.assign({}, other.doc.items.find(i => i.tag === 'X-A1'), { id: 'c_other', tag: 'X-B1', x: 1400 }));
  folder.files.set('Old/plant-LAPTOP.pid.json', { text: JSON.stringify(other), time: ++folder.time });

  // and the first one gets another name
  folder.files.set('Plant 12.pid.json', folder.files.get(file)); folder.files.delete(file);
  await add(a, 'X-A2');
  await expect.poll(() => a.evaluate(() => PID.FileLink.status().fileName), { timeout: 20_000 }).toBe('Plant 12.pid.json');
  await expect.poll(() => (inFile(folder, 'Plant 12.pid.json') || { doc: { items: [] } }).doc.items.some(i => i.tag === 'X-A2'), { timeout: 20_000 }).toBe(true);
  expect(names(folder)).toEqual(['Old/plant-LAPTOP.pid.json', 'Plant 12.pid.json']);

  const m = await manager(a);
  await expect(m.locator('.folder-row')).toHaveCount(1);
  await expect(m.locator('.folder-row')).toContainText('other changes than in');
  await m.getByRole('button', { name: /^Combine/ }).click();
  await a.locator('.share-modal').getByRole('button', { name: 'Combine' }).click();
  await expect.poll(() => tags(a)).toEqual(['X-A1', 'X-A2', 'X-B1']);
  expect((await a.evaluate(() => PID.Folder.list())).list).toEqual([]); // nothing more to get from it
  expect(a.errors).toEqual([]);
});

test('without permission the project waits and says so; a project that shall have no file gets none', async ({ browser }) => {
  const folder = makeFolder(), a = await computer(browser, folder, 'Asha');
  await a.evaluate(() => PID.Folder.choose());
  folder.allowed = false;
  await add(a, 'X-A1');
  await expect(a.locator('.toast', { hasText: 'not being saved in the folder "P&ID projects"' })).toBeVisible();
  await expect(a.locator('#save-status')).toHaveText('File not up to date');
  expect(names(folder)).toEqual([]);
  await a.locator('.toast').getByRole('button', { name: 'Reconnect' }).click();
  await expect.poll(() => names(folder).length).toBe(1);
  await expect(a.locator('#save-status')).toHaveText('Saved');

  const [file] = names(folder);
  await a.evaluate(() => PID.FileLink.unlink());
  const was = folder.files.get(file).text;
  await add(a, 'X-A2');
  await a.waitForTimeout(2000);
  expect([names(folder), folder.files.get(file).text === was]).toEqual([[file], true]);
  await a.evaluate(() => PID.Folder.stop());
  expect(await a.evaluate(() => PID.Folder.dir)).toBe(null);
  expect(a.errors).toEqual([]);
});

test('with real handles: folder and file are there again after a reload; all projects can be put there at once', async ({ page }) => {
  const errors = collectErrors(page);
  await page.addInitScript(() => {
    try { localStorage.setItem('pid.quickstartSeen', '1'); } catch (e) { return; } // a frame without storage
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Projects', { create: true });
    window.showSaveFilePicker = window.showOpenFilePicker = async () => { throw Object.assign(new Error('no'), { name: 'AbortError' }); };
  });
  const open = async () => { await page.goto('http://127.0.0.1:4173/index.html'); await page.waitForFunction(() => window.PID && PID.App && PID.App.ready); await page.evaluate(() => PID.UI.closeAllModals && PID.UI.closeAllModals()); };
  await open();
  await page.evaluate(() => PID.Folder.choose());
  await add(page, 'X-1');
  const text = () => page.evaluate(async () => { try { const s = PID.FileLink.status(), d = await window.showDirectoryPicker(); return await (await (await d.getFileHandle(s.fileName)).getFile()).text(); } catch (e) { return ''; } });
  await expect.poll(async () => (await text()).includes('"X-1"')).toBe(true);
  await page.goto('about:blank');
  await open();
  await expect.poll(() => page.evaluate(() => PID.FileLink.status().state)).toBe('active');
  await add(page, 'X-2');
  await expect.poll(async () => (await text()).includes('"X-2"')).toBe(true);
  const inside = () => page.evaluate(async () => { const out = []; for await (const [n] of (await window.showDirectoryPicker()).entries()) out.push(n); return out.sort(); });
  expect(await inside()).toHaveLength(1);

  await page.evaluate(async () => { for (const n of ['Cooling', 'Dosing']) await PID.Projects.create({ name: n, open: false }); PID.Folder.show(); });
  await page.locator('.folder-modal').getByRole('button', { name: 'Save all there now' }).click();
  await expect(page.locator('.toast', { hasText: '2 projects saved in "Projects"' })).toBeVisible();
  await expect(page.locator('.folder-modal')).toContainText('3 projects');
  await expect(page.locator('.folder-modal')).not.toContainText('of this browser');
  expect(await inside()).toHaveLength(3);
  // opened later, they go on with their files, and nothing is asked
  await page.locator('.folder-modal').getByRole('button', { name: 'Close' }).last().click();
  await page.evaluate(async () => { const p = (await PID.Store.listProjects()).find(x => x.name === 'Dosing'); await PID.Projects.open(p.id); });
  await add(page, 'X-3');
  await expect.poll(async () => (await text()).includes('"X-3"')).toBe(true);
  expect(await page.evaluate(() => PID.FileLink.status().fileName)).toBe('Dosing.pid.json');
  await expect(page.locator('.share-modal')).toHaveCount(0);
  // renamed on the disk while it is closed: found again by what is in it
  await page.evaluate(async () => { const d = await window.showDirectoryPicker(), t = await (await (await d.getFileHandle('Cooling.pid.json')).getFile()).text(), w = await (await d.getFileHandle('Cooling water.pid.json', { create: true })).createWritable(); await w.write(t); await w.close(); await d.removeEntry('Cooling.pid.json'); });
  await page.evaluate(async () => { const p = (await PID.Store.listProjects()).find(x => x.name === 'Cooling'); await PID.Projects.open(p.id); });
  await expect.poll(() => page.evaluate(() => PID.FileLink.status().fileName), { timeout: 20_000 }).toBe('Cooling water.pid.json');
  expect(await inside()).toHaveLength(3);
  expect(errors).toEqual([]);
});

test('a project made from a colleague\'s file becomes a project of its own in the folder', async ({ browser }) => {
  const folder = makeFolder(), a = await computer(browser, folder, 'Asha'), b = await computer(browser, folder, 'Ben');
  await a.evaluate(() => PID.Folder.choose());
  await add(a, 'X-A1');
  const name = await a.evaluate(() => PID.app.project.name), file = `${name}.pid.json`, has = f => ((inFile(folder, f) || { doc: { items: [] } }).doc.items.map(i => i.tag).filter(t => /^X-/.test(t || '')).sort());
  await expect.poll(() => has(file)).toEqual(['X-A1']);
  await b.evaluate(t => PID.Export.importProject(new File([t], 'basis.pid.json')), folder.files.get(file).text);
  await b.evaluate(() => PID.Projects.rename(PID.app.project.id, 'Plant Goa'));
  await add(b, 'X-B1');
  const chosen = b.evaluate(() => PID.Folder.choose()), dlg = b.locator('.share-modal');
  await expect(dlg).toContainText(`"${file}" in the projects folder`);
  await dlg.getByRole('button', { name: 'Separate project' }).click();
  await chosen;
  await expect.poll(() => has('Plant Goa.pid.json')).toEqual(['X-A1', 'X-B1']);
  await add(a, 'X-A2');
  await expect.poll(() => has(file)).toEqual(['X-A1', 'X-A2']);
  expect(has('Plant Goa.pid.json')).toEqual(['X-A1', 'X-B1']);
  expect(inFile(folder, 'Plant Goa.pid.json').project.shareId).not.toBe(inFile(folder, file).project.shareId);
  expect(a.errors.concat(b.errors)).toEqual([]);
});
