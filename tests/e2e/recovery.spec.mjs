// A damaged drawing is recognised and recovered. It never opens as an emptier one that autosave then writes over what is
// left of it (ROADMAP K8).
import { test, expect } from '@playwright/test';
import { openApp } from './app.mjs';

const DAMAGED = 'Damaged drawing, as found';
const reload = async page => { await page.reload(); await page.waitForFunction(() => window.PID && PID.App && PID.App.ready); };
const toast = (page, text) => page.locator('.toast', { hasText: text });
/** What is open and stored: the project's name, its items on the sheet, its versions, and whether the stored drawing is fine. */
const look = page => page.evaluate(async () => {
  const p = PID.app.project, rec = await PID.Store.getProject(p.id);
  return { id: p.id, name: p.name, items: PID.app.doc.items.length, stored: PID.Model.inspect(rec.doc, rec.stats.items).problems.join('; ') || 'fine', versions: (await PID.Store.listVersions(p.id)).map(v => v.name) };
});
/** Damage the stored drawing of a project (or a version) behind the app's back, in the database itself. */
const damage = (page, how, store, id) => page.evaluate(([how, store, id]) => new Promise((resolve, reject) => {
  const open = indexedDB.open(PID.Store.DB_NAME);
  open.onsuccess = () => {
    const tx = open.result.transaction(store, 'readwrite'), os = tx.objectStore(store);
    os.get(id).onsuccess = e => {
      const rec = e.target.result;
      if (how === 'no items') delete rec.doc.items;
      if (how === 'cut off') rec.doc = JSON.stringify(rec.doc).slice(0, 500);
      if (how === 'no format') delete rec.doc.sheet;
      if (how === 'closed sheet') rec.doc.sheets.list.find(s => s.items).items[1] = null;
      if (how === 'two items') { rec.doc.items[2] = null; rec.doc.items.find(i => i && i.type === 'pipe').points = [[10, 10]]; }
      os.put(rec);
    };
    tx.oncomplete = () => { open.result.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  };
}), [how, store, id]);

/** Reading the record localStorage['test.bad'] ('projects:<id>' or 'versions:<id>') fails, and so does reading all of its
 *  kind at once, until it is written again or, when 'test.badTimes' is set, that many tries later. */
const unreadable = page => page.addInitScript(() => {
  const O = IDBObjectStore.prototype, I = IDBIndex.prototype, { get, getAll, put } = O, some = I.getAll, KEY = 'test.bad';
  const bad = (os, id) => { const b = localStorage.getItem(KEY); return !!b && (id === undefined ? b.startsWith(os.name + ':') : b === os.name + ':' + id); };
  const fail = () => {
    const n = localStorage.getItem('test.badTimes');
    if (n === '1') localStorage.removeItem(KEY);
    if (n) localStorage.setItem('test.badTimes', n - 1);
    throw new DOMException('Failed to read large IndexedDB value', 'UnknownError');
  };
  O.get = function (k) { return bad(this, k) ? fail() : get.apply(this, arguments); };
  O.getAll = function () { return bad(this) ? fail() : getAll.apply(this, arguments); };
  I.getAll = function () { return bad(this.objectStore) ? fail() : some.apply(this, arguments); };
  O.put = function (rec) { if (bad(this, rec.id)) localStorage.removeItem(KEY); return put.apply(this, arguments); };
});

test('the last version without damage comes back, and what was found is kept', async ({ page }) => {
  await openApp(page);
  const id = await page.evaluate(async () => {
    const id = PID.app.project.id;
    await PID.History.saveVersion('Good');
    await PID.Store.putVersion({ id: 'v-newer', projectId: id, name: 'Newer', createdAt: Date.now() + 5000, doc: PID.app.doc.toJSON() });
    await PID.History.flush();
    return id;
  });
  const was = await look(page);
  await damage(page, 'cut off', 'versions', 'v-newer');
  await damage(page, 'no items', 'projects', id);
  await reload(page);
  await expect(toast(page, `The drawing of "${was.name}" was damaged: the items of the sheet are missing; ${was.items} of ${was.items} items cannot be read. Its last version without damage is open instead: "Good"`)).toBeVisible();
  expect(await look(page)).toEqual({ id, name: was.name, items: was.items, stored: 'fine', versions: expect.arrayContaining([DAMAGED, 'Newer', 'Good']) });
  expect(await page.evaluate(async id => { const v = (await PID.Store.listVersions(id)).find(x => x.damaged); return Object.keys((await PID.Store.getVersion(v.id)).doc).includes('items'); }, id)).toBe(false); // untouched
  expect(await page.evaluate(async () => (await PID.Health.checkAll()).damaged.map(d => d.version))).toEqual(['Newer']); // the one kept on purpose is no news
  // there is nothing to restore from it
  await page.evaluate(async id => { PID.History.restoreVersion((await PID.Store.listVersions(id)).find(v => v.damaged).id); }, id);
  await expect(toast(page, `“${DAMAGED}” cannot be restored: the items of the sheet are missing`)).toBeVisible();
  // the next start is an ordinary one
  await reload(page);
  expect((await look(page)).versions.filter(n => n === DAMAGED).length).toBe(1);
  await expect(toast(page, 'was damaged')).toHaveCount(0);
});

test('a drawing of which only some items cannot be read opens without them', async ({ page }) => {
  await openApp(page);
  await page.evaluate(async () => { await PID.History.saveVersion('Older'); await PID.History.flush(); });
  const was = await look(page);
  await damage(page, 'two items', 'projects', was.id);
  await reload(page);
  await expect(toast(page, `2 items of "${was.name}" could not be read and were left out. What was found is kept as the version "${DAMAGED}".`)).toBeVisible();
  expect(await look(page)).toEqual({ id: was.id, name: was.name, items: was.items - 2, stored: 'fine', versions: expect.arrayContaining([DAMAGED]) });
  // restoring what was found says that it is damaged
  await page.evaluate(async id => { const d = PID.app.doc; d.remove([d.items[0].id]); d.commit('Delete'); PID.History.restoreVersion((await PID.Store.listVersions(id)).find(v => v.damaged).id); }, was.id);
  await expect(page.locator('.modal', { hasText: `This version is damaged: 2 of ${was.items} items cannot be read. You get what can be read.` })).toBeVisible();
});

test('damage on a closed sheet or in the format is recovered once', async ({ page }) => {
  await openApp(page);
  await page.evaluate(async () => { await PID.Sheets.add({ name: 'Two', prompt: false }); await PID.History.flush(); });
  const { id, name } = await look(page);
  for (const [how, text] of [['closed sheet', `1 item of "${name}" could not be read and was left out.`],
    ['no format', `The drawing of "${name}" was damaged: the format and title block of sheet "Two" are missing. It has no saved version without damage, so what can be read is open.`]]) {
    await damage(page, how, 'projects', id);
    await reload(page);
    await expect(toast(page, text)).toBeVisible();
    await reload(page);
    expect(await look(page)).toMatchObject({ id, stored: 'fine' });
    await expect(toast(page, name)).toHaveCount(0);
  }
  expect((await look(page)).versions).toEqual([DAMAGED, DAMAGED]);
});

test('a drawing that cannot be opened at all leaves the open project alone', async ({ page }) => {
  await openApp(page);
  const was = await look(page);
  const bad = await page.evaluate(async () => (await PID.Projects.create({ name: 'Broken', open: false, template: 'bioreactor' })).id);
  await damage(page, 'cut off', 'projects', bad);
  const text = await page.evaluate(async id => (await PID.Store.getProject(id)).doc, bad);
  expect(await page.evaluate(id => PID.Projects.open(id), bad)).toBeNull();
  await expect(toast(page, '"Broken" cannot be opened: there is no drawing in it. It has no saved version without damage either.')).toBeVisible();
  // an edit after that belongs to the project that is still open
  await page.evaluate(() => { const d = PID.app.doc; d.update(d.items[0].id, { desc: 'EDITED' }); d.commit('Edit'); return PID.History.flush(); });
  expect(await look(page)).toMatchObject({ id: was.id, name: was.name, items: was.items, stored: 'fine' });
  expect(await page.evaluate(async id => (await PID.Store.getProject(id)).doc, bad)).toBe(text);
  // the app starts with another project when the last one cannot be opened
  await page.evaluate(id => { sessionStorage.setItem('pid.tabProject', id); return PID.Store.setMeta('lastProjectId', id); }, bad);
  await reload(page);
  expect((await look(page)).id).toBe(was.id);
  await expect(toast(page, '"Broken" cannot be opened')).toHaveCount(1);
});

test('nothing changes when there is no room to keep what was found, or when a drawing cannot be loaded', async ({ page }) => {
  await openApp(page);
  const was = await look(page);
  const [bad, fine] = await page.evaluate(async () => {
    const make = async name => (await PID.Projects.create({ name, open: false, template: 'bioreactor' })).id, bad = await make('Broken');
    await PID.Store.putVersion({ projectId: bad, name: 'Good', createdAt: Date.now(), doc: (await PID.Store.getProject(bad)).doc });
    return [bad, await make('Fine')];
  });
  await damage(page, 'no items', 'projects', bad);
  expect(await page.evaluate(async id => {
    const S = PID.Store, put = S.putVersion;
    S.putVersion = async () => null;
    const r = await PID.Projects.open(id);
    S.putVersion = put;
    return [r, 'items' in (await S.getProject(id)).doc];
  }, bad)).toEqual([null, false]);
  await expect(toast(page, `"Broken" cannot be opened: the items of the sheet are missing; ${was.items} of ${was.items} items cannot be read. There is no room to keep what was found, so nothing was changed.`)).toBeVisible();
  expect(await page.evaluate(async id => {
    const d = PID.app.doc;
    d.load = () => { throw new Error('test'); };
    const r = await PID.Projects.open(id);
    delete d.load;
    d.update(d.items[0].id, { desc: 'EDITED' });
    d.commit('Edit');
    await PID.History.flush();
    return [r, (await PID.Store.getProject(id)).doc.items.some(i => i.desc === 'EDITED')];
  }, fine)).toEqual([null, false]);
  await expect(toast(page, '"Fine" could not be opened. Nothing was changed.')).toBeVisible();
  expect(await look(page)).toMatchObject({ id: was.id, name: was.name, items: was.items });
});

test('one version that cannot be read does not hide the others', async ({ page }) => {
  await unreadable(page);
  await openApp(page);
  expect(await page.evaluate(async () => {
    const id = PID.app.project.id, names = async () => (await PID.Store.listVersions(id)).map(v => v.name);
    for (const n of ['One', 'Two', 'Three']) await PID.History.saveVersion(n);
    localStorage.setItem('test.bad', 'versions:' + (await PID.Store.listVersions(id)).find(v => v.name === 'Two').id);
    return [(await names()).sort(), PID.Store.backend];
  })).toEqual([['One', 'Three'], 'indexeddb']);
});

test('files: what is damaged in one is counted, and no drawing goes out under the name of another', async ({ page }) => {
  await openApp(page);
  expect(await page.evaluate(() => {
    const doc = PID.app.doc.toJSON(), [a, b] = doc.items;
    doc.items = [a, null, b];
    doc.sheets = { v: 1, active: 'a', list: [{ id: 'a', name: 'One', sheet: null, items: null }, { id: 'b', name: 'Two', sheet: PID.clone(doc.sheet), items: [null, PID.clone(a), { type: 'x' }] }] };
    const r = PID.Export.parseImport({ format: 'pid-designer', doc, versions: [{ name: 'Empty', doc: {} }, { name: 'Whole', doc }] }, 'a.json');
    return [r.dropped, r.versions.map(v => v.name)];
  })).toEqual([3, ['Whole']]);
  expect(await page.evaluate(() => PID.Export.exportProject({ projectId: 'not-there' }))).toBe(false);
  await expect(toast(page, 'There is no drawing to export.')).toBeVisible();
});

test('a broken entry stays in local storage when the rest moves into the database', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('pid:projects:bad', '{"id":"bad","na');
    localStorage.setItem('pid:projects:good', JSON.stringify({ id: 'good', name: 'Moved', updatedAt: 1, createdAt: 1 }));
  });
  await openApp(page);
  expect(await page.evaluate(async () => [(await PID.Store.getProject('good')).name, localStorage.getItem('pid:projects:good'), localStorage.getItem('pid:projects:bad')])).toEqual(['Moved', null, '{"id":"bad","na']);
});

test('one project that the browser cannot read does not hide the others, and comes back from its version', async ({ page }) => {
  await unreadable(page);
  await openApp(page);
  const was = await look(page);
  const other = await page.evaluate(async () => {
    await PID.History.saveVersion('Good');
    await PID.History.flush();
    const o = await PID.Projects.create({ name: 'Other' }); // the damaged one is not the open one
    localStorage.setItem('test.bad', 'projects:' + (await PID.Store.listProjects()).find(p => p.id !== o.id).id);
    return o.id;
  });
  await reload(page);
  expect(await page.evaluate(async () => [PID.Store.backend, PID.app.project.id, (await PID.Store.listProjects()).map(p => p.name).sort()])).toEqual(['indexeddb', other, ['Other', 'Project that cannot be read']]);
  expect(await page.evaluate(async () => (await PID.Exchange.collectBackup()).missing)).toEqual(['Project that cannot be read']);
  await page.evaluate(() => PID.Projects.showManager());
  const card = page.locator('.pm-card', { hasText: 'It is damaged. Open it to get its last saved version back.' });
  await card.getByRole('button', { name: 'Open' }).click();
  await expect(toast(page, 'was damaged: this browser cannot read it any more. Its last version without damage is open instead: "Good"')).toBeVisible();
  expect(await look(page)).toMatchObject({ id: was.id, items: was.items, stored: 'fine', versions: ['Good'] });
});

test('a project that cannot be read for a moment is not taken for a damaged one', async ({ page }) => {
  await unreadable(page);
  await openApp(page);
  const was = await page.evaluate(async () => {
    await PID.History.saveVersion('Older');
    const d = PID.app.doc;
    d.remove([d.items[0].id]);
    d.commit('Delete');
    await PID.History.flush();
    localStorage.setItem('test.bad', 'projects:' + PID.app.project.id);
    localStorage.setItem('test.badTimes', 9);
    return [PID.app.project.id, d.items.length, 1];
  });
  await reload(page);
  expect(await page.evaluate(async () => [PID.app.project.id, PID.app.doc.items.length, (await PID.Store.listVersions(PID.app.project.id)).length])).toEqual(was);
  expect(await page.evaluate(() => localStorage.getItem('test.badTimes'))).toBe('0');
  await expect(toast(page, 'was damaged')).toHaveCount(0);
});

test('what another tab does to a broken entry in local storage is noticed', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }));
  await openApp(page);
  const seen = await page.evaluate(async () => {
    const id = (await PID.Projects.create({ name: 'Other', open: false })).id, k = 'pid:projects:' + id, good = localStorage.getItem(k), seen = [];
    const look = async () => seen.push([(await PID.Store.listProjects()).filter(p => p.id === id).map(p => p.name).join(), await PID.Store.projectState(id)]);
    for (const v of [good.slice(0, 200), good, good.slice(0, 200), null, good.slice(0, 200)]) {
      if (v) localStorage.setItem(k, v); else localStorage.removeItem(k);
      window.dispatchEvent(new StorageEvent('storage', { key: k, newValue: v, storageArea: localStorage }));
      await look();
    }
    await PID.Store.deleteProject(id);
    await look();
    return seen;
  });
  const broken = ['Project that cannot be read', 'unreadable'], gone = ['', 'missing'];
  expect(seen).toEqual([broken, ['Other', 'ok'], broken, gone, broken, gone]);
});

test('a broken entry in local storage is not dropped without a word', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }));
  await openApp(page);
  const was = await page.evaluate(async () => {
    await PID.History.saveVersion('Good');
    await PID.History.flush();
    const k = 'pid:projects:' + PID.app.project.id;
    localStorage.setItem(k, localStorage.getItem(k).slice(0, 2000));
    return [PID.app.project.id, PID.app.doc.items.length];
  });
  await reload(page);
  await expect(toast(page, 'Its last version without damage is open instead: "Good"')).toBeVisible();
  expect(await page.evaluate(() => [PID.app.project.id, PID.app.doc.items.length])).toEqual(was);
  expect(await page.evaluate(async () => (await PID.Store.listProjects()).length)).toBe(1);
});

test('the storage status looks for damage in all drawings and versions', async ({ page }) => {
  await openApp(page);
  await page.evaluate(async () => { await PID.History.saveVersion('First'); await PID.Commands.run('help.storage'); });
  const row = page.locator('.health-check');
  await row.getByRole('button', { name: 'Look for damage' }).click();
  await expect(row).toHaveText('1 project and 1 version checked: no damage');
  const v = await page.evaluate(async () => { document.querySelector('.health-modal .modal-close, .health-modal [aria-label="Close"]').click(); return (await PID.Store.listVersions(PID.app.project.id))[0].id; });
  await damage(page, 'no items', 'versions', v);
  await page.evaluate(() => PID.Commands.run('help.storage'));
  await row.last().getByRole('button', { name: 'Look for damage' }).click();
  await expect(row.last()).toContainText('1 project and 1 version checked, 1 damaged:');
  await expect(row.last().locator('li')).toContainText(', version "First": the items of the sheet are missing');
});
