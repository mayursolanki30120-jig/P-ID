// One project on several computers (ROADMAP F6): what can come in between.
import { test, expect } from '@playwright/test';
import { collectErrors } from './app.mjs';
import { makeDisk, computer, add, sync, tags, file } from './computers.mjs';

const items = disk => file(disk).doc.items.map(i => i.tag).filter(t => /^X-/.test(t || '')).sort();
const zipOf = page => page.evaluate(async () => Array.from(new Uint8Array(await (await PID.Exchange.buildBackup({})).blob.arrayBuffer())));
const restore = (page, zip, mode) => page.evaluate(async ([z, m]) => PID.Exchange.applyRestore(await PID.Exchange.readBackup(new Blob([new Uint8Array(z)])), { mode: m }), [zip, mode]);
const versions = page => page.evaluate(async () => (await PID.Store.listVersions(PID.app.project.id)).filter(v => !v.auto).map(v => v.name).sort());

test('two tabs of one browser: both work on the file, and what one does is in the other', async ({ context }) => {
  const tab = async () => {
    const page = await context.newPage();
    page.errors = collectErrors(page);
    await page.addInitScript(() => {
      localStorage.setItem('pid.quickstartSeen', '1');
      const handle = async () => (await navigator.storage.getDirectory()).getFileHandle('plant.pid.json', { create: true });
      window.showSaveFilePicker = handle; window.showOpenFilePicker = async () => [await handle()];
    });
    await page.goto('http://127.0.0.1:4173/index.html');
    await page.waitForFunction(() => window.PID && PID.App && PID.App.ready);
    return page;
  };
  const a = await tab();
  await a.evaluate(() => PID.FileLink.saveToFile());
  const b = await tab();
  await expect.poll(() => b.evaluate(() => PID.FileLink.status().state)).toBe('active'); // the link is known to the browser
  expect(await b.evaluate(() => PID.app.project.id)).toBe(await a.evaluate(() => PID.app.project.id));
  await Promise.all([add(a, 'X-A1'), add(b, 'X-B1')]);
  await expect.poll(() => tags(a), { timeout: 25_000 }).toEqual(['X-A1', 'X-B1']);
  await expect.poll(() => tags(b), { timeout: 25_000 }).toEqual(['X-A1', 'X-B1']);
  await a.close();
  await add(b, 'X-B2');
  await expect.poll(() => b.evaluate(() => PID.FileLink.pending())).toBe(false);
  await b.reload(); await b.waitForFunction(() => window.PID && PID.App && PID.App.ready);
  expect(await tags(b)).toEqual(['X-A1', 'X-B1', 'X-B2']);
  await expect(b.locator('.share-modal')).toHaveCount(0);
  expect(b.errors).toEqual([]);
});

test('a line that is just being drawn, and a value that is just being typed, are not lost', async ({ browser }) => {
  const disk = makeDisk(), a = await computer(browser, disk, 'A'), b = await computer(browser, disk, 'B');
  await a.evaluate(() => PID.FileLink.saveToFile());
  await b.evaluate(() => PID.FileLink.openFile());
  const n = await b.evaluate(() => PID.app.doc.pipes().length), ps = await b.evaluate(() => { PID.Commands.run('tool.pipe'); return [[300, 60], [700, 60]].map(p => PID.Editor.worldToScreen(p[0], p[1])); });
  await b.mouse.click(ps[0].x, ps[0].y);
  await b.mouse.move(ps[1].x - 40, ps[1].y);
  await add(a, 'X-A1'); await sync(a);
  await sync(b);
  expect(await tags(b)).toEqual(['X-A1']); // it comes in, and the line goes on
  expect(await b.evaluate(() => PID.Pipes.drawing)).toBeTruthy();
  await b.mouse.move(ps[1].x, ps[1].y);
  await b.mouse.dblclick(ps[1].x, ps[1].y);
  await b.keyboard.press('Escape');
  await expect.poll(() => tags(b), { timeout: 15_000 }).toEqual(['X-A1']);
  expect(await b.evaluate(() => PID.app.doc.pipes().length)).toBe(n + 1);
  await expect.poll(() => file(disk).doc.items.filter(i => i.type === 'pipe').length).toBe(n + 1);

  // the tag of a pump is being typed while a change comes in
  await b.evaluate(() => { PID.Editor.setTool('select'); PID.Editor.select([PID.app.doc.items.find(i => i.tag === 'X-A1').id]); });
  const field = b.locator('#props').getByLabel('Tag', { exact: true });
  await field.click(); await field.fill('X-NEW');
  await add(a, 'X-A2'); await sync(a); await sync(b);
  expect(await tags(b)).toEqual(['X-NEW']); // X-A2 waits until the field is left
  await field.press('Tab');
  await expect.poll(() => tags(b), { timeout: 15_000 }).toEqual(['X-A2', 'X-NEW']);
  await expect.poll(() => tags(a), { timeout: 15_000 }).toEqual(['X-A2', 'X-NEW']);
  expect(a.errors.concat(b.errors)).toEqual([]);
});

test('versions go along: saved, renamed and deleted ones, also with an import', async ({ browser }) => {
  const disk = makeDisk(), a = await computer(browser, disk, 'Asha'), b = await computer(browser, disk, 'Ben'), c = await computer(browser, makeDisk(), 'C');
  await a.evaluate(() => PID.FileLink.saveToFile());
  await add(a, 'X-A1');
  await a.evaluate(() => PID.History.saveVersion('First', 'for the client'));
  await add(a, 'X-A2');
  await a.evaluate(() => PID.History.saveVersion('Second', ''));
  await expect.poll(() => (file(disk).versions || []).map(v => v.name)).toEqual(['Second', 'First']); // without another change of the drawing
  await b.evaluate(() => PID.FileLink.openFile());
  await expect.poll(() => versions(b)).toEqual(['First', 'Second']);
  const drawing = page => page.evaluate(async () => { const v = (await PID.Store.listVersions(PID.app.project.id)).find(x => x.name === 'First'), full = await PID.Store.getVersion(v.id); return [v.by, v.note, full.doc.items.map(i => i.tag).filter(t => /^X-/.test(t || ''))]; });
  expect(await drawing(b)).toEqual(['Asha', 'for the client', ['X-A1']]);
  await b.evaluate(async () => { const v = (await PID.Store.listVersions(PID.app.project.id)).find(x => x.name === 'Second'); await PID.History.renameVersion(v.id, 'Second, checked', ''); });
  await expect.poll(() => versions(a), { timeout: 20_000 }).toEqual(['First', 'Second, checked']);
  // a copy of the shared file, imported on a computer that cannot reach it
  await c.evaluate(t => PID.Export.importProject(new File([t], 'copy.pid.json')), disk.text);
  expect([await versions(c), await drawing(c)]).toEqual([['First', 'Second, checked'], ['Asha', 'for the client', ['X-A1']]]);
  await a.evaluate(async () => { const v = (await PID.Store.listVersions(PID.app.project.id)).find(x => x.name === 'First'); await PID.History.deleteVersion(v.id, { confirm: false }); });
  await expect.poll(() => versions(b), { timeout: 20_000 }).toEqual(['Second, checked']);
  expect(a.errors.concat(b.errors, c.errors)).toEqual([]);
});

test('a backup on a new computer goes on with the shared file; one put back over the open project asks', async ({ browser }) => {
  const disk = makeDisk(), a = await computer(browser, disk, 'A'), b = await computer(browser, disk, 'B'), c = await computer(browser, disk, 'C');
  await a.evaluate(() => PID.FileLink.saveToFile());
  await add(a, 'X-A1'); await sync(a);
  const zip = await zipOf(a);
  await add(a, 'X-A2'); await sync(a);
  await b.evaluate(() => PID.FileLink.openFile());

  // the new computer: restored, then the file is opened, and there is nothing to ask
  const r = await restore(c, zip, 'copy');
  expect(r.projects).toBe(1);
  await c.evaluate(id => PID.Projects.open(id), r.openId);
  await add(c, 'X-C1');
  await c.evaluate(() => PID.FileLink.openFile());
  await expect.poll(() => tags(c)).toEqual(['X-A1', 'X-A2', 'X-C1']);
  expect(await c.evaluate(() => PID.app.project.id)).toBe(r.openId); // it is that project, not another one
  await expect(c.locator('.share-modal')).toHaveCount(0);
  await expect.poll(() => items(disk)).toEqual(['X-A1', 'X-A2', 'X-C1']);
  await expect.poll(() => tags(b), { timeout: 20_000 }).toEqual(['X-A1', 'X-A2', 'X-C1']);
  await expect.poll(() => tags(a), { timeout: 20_000 }).toEqual(['X-A1', 'X-A2', 'X-C1']);

  // the same backup on the first computer, in place of the open project
  expect((await restore(a, zip, 'replace')).replaced).toBe(1);
  expect(await tags(a)).toEqual(['X-A1']);
  expect(await a.evaluate(async () => (await PID.Store.getProject(PID.app.project.id)).doc.items.map(i => i.tag).filter(t => /^X-/.test(t || '')))).toEqual(['X-A1']); // stored as it is shown
  await expect(a.locator('.share-modal')).toContainText('Two different drawings');
  await a.locator('.share-modal').getByRole('button', { name: 'Keep my drawing' }).click();
  await expect.poll(() => items(disk)).toEqual(['X-A1']);
  await expect.poll(() => tags(b), { timeout: 20_000 }).toEqual(['X-A1']); // for the others it is a change like any other
  expect(a.errors.concat(b.errors, c.errors)).toEqual([]);
});

test('undo takes back the own steps only, also after a question and after a sheet has gone', async ({ browser }) => {
  const disk = makeDisk(), a = await computer(browser, disk, 'A'), b = await computer(browser, disk, 'B');
  const size = page => page.evaluate(() => PID.app.doc.pipes().find(x => x.lineNo).props.size), set = (page, v) => page.evaluate(s => { const d = PID.app.doc, p = d.pipes().find(x => x.lineNo); d.update(p.id, { props: { size: s } }); d.commit('Size'); }, v);
  await a.evaluate(() => PID.FileLink.saveToFile());
  await b.evaluate(() => PID.FileLink.openFile());
  await add(b, 'X-B1');
  await set(b, '100');
  await add(b, 'X-B2');
  await set(a, '80'); await sync(a);
  const p = sync(b);
  await b.locator('.share-modal').getByRole('button', { name: 'All from A' }).click();
  await b.locator('.share-modal').getByRole('button', { name: 'Combine' }).click();
  await p;
  expect([await size(b), await tags(b)]).toEqual(['80', ['X-B1', 'X-B2']]);
  const step = page => page.evaluate(() => PID.History.undo());
  await step(b); expect([await size(b), await tags(b)]).toEqual(['80', ['X-B1']]);
  await step(b); expect(await size(b)).toBe('80');                             // the size is decided: taking back the own one changes nothing
  await step(b); expect([await size(b), await tags(b)]).toEqual(['80', []]);
  await b.evaluate(() => { PID.History.redo(); PID.History.redo(); PID.History.redo(); });
  expect([await size(b), await tags(b)]).toEqual(['80', ['X-B1', 'X-B2']]);
  await sync(b); await sync(a);

  // B works on a second sheet, A deletes it
  await b.evaluate(() => PID.Sheets.add({ name: 'Second' }));
  await sync(b); await sync(a);
  expect(await a.evaluate(() => PID.Sheets.list().map(s => s.name))).toHaveLength(2);
  await a.evaluate(() => { const s = PID.Sheets.list()[1]; return PID.Sheets.remove(s.id, { force: true }); });
  await sync(a); await sync(b);
  await expect.poll(() => b.evaluate(() => PID.Sheets.count())).toBe(1);
  expect(await tags(b)).toEqual(['X-B1', 'X-B2']);
  const n = await b.evaluate(() => PID.app.doc.items.length);
  await step(b);
  expect(await b.evaluate(() => PID.app.doc.items.length)).toBeGreaterThan(n - 3); // never an empty sheet
  expect(a.errors.concat(b.errors)).toEqual([]);
});

test('another project is opened right after a change: the file has it, and what needs an answer waits', async ({ browser }) => {
  const disk = makeDisk(), a = await computer(browser, disk, 'Asha'), b = await computer(browser, disk, 'Ben');
  await a.evaluate(() => PID.FileLink.saveToFile());
  await b.evaluate(() => PID.FileLink.openFile());
  const [id, other] = await a.evaluate(async () => { const at = PID.app.project.id, p = await PID.Projects.duplicate(at, { quiet: true }); await PID.Projects.open(at); return [at, p.id]; });
  const go = to => a.evaluate(i => PID.Projects.open(i).then(() => PID.app.project.id), to);
  const type = async (now, next) => { // typed, not entered yet: what comes in now has to wait
    await a.evaluate(t => PID.Editor.select([PID.app.doc.items.find(i => i.tag === t).id]), now);
    const f = a.locator('#props').getByLabel('Tag', { exact: true }); await f.click(); await f.fill(next); return f;
  };
  let f = await type('P-101', 'X-901');
  await add(b, 'X-B1'); await sync(b);
  await f.press('Enter');
  expect(await go(other)).toBe(other);
  expect(items(disk)).toEqual(['X-901', 'X-B1']);
  await sync(b);
  expect(await tags(b)).toEqual(['X-901', 'X-B1']);

  // both change the same: nobody is asked while the project is being left
  await go(id);
  await a.evaluate(() => PID.FileLink.openFile()); // the test's file handle does not survive
  f = await type('X-901', 'X-902');
  await b.evaluate(() => { const d = PID.app.doc; d.update(d.items.find(i => i.tag === 'X-901').id, { tag: 'X-903' }); d.commit('Tag'); }); await sync(b);
  await f.press('Enter');
  expect(await go(other)).toBe(other);
  await expect(a.locator('.toast', { hasText: 'are not in its file yet' })).toBeVisible();
  await expect(a.locator('.share-modal')).toHaveCount(0);
  expect(items(disk)).toEqual(['X-903', 'X-B1']);
  await go(id);
  expect(await tags(a)).toEqual(['X-902', 'X-B1']); // as it was left
  const open = a.evaluate(() => PID.FileLink.openFile());
  await a.locator('.share-modal').getByRole('button', { name: 'Combine' }).click();
  await open;
  await expect.poll(() => items(disk)).toEqual(['X-902', 'X-B1']);
  expect(a.errors.concat(b.errors)).toEqual([]);
});

test('undo of a line into which somebody else has put a valve: it stays, and undo says why', async ({ browser }) => {
  const disk = makeDisk(), a = await computer(browser, disk, 'A'), b = await computer(browser, disk, 'B');
  await a.evaluate(() => PID.FileLink.saveToFile());
  await a.evaluate(() => { const d = PID.app.doc, M = PID.Model; d.add(M.component('pump.centrifugal', 1100, 60, { tag: 'X-1' })); d.add(M.component('pump.centrifugal', 1500, 60, { tag: 'X-2' })); d.commit('Pumps'); });
  await sync(a); await b.evaluate(() => PID.FileLink.openFile());
  const lines = page => page.evaluate(() => PID.app.doc.pipes().filter(p => p.lineNo === '50-XX-9').length);
  await a.evaluate(() => {
    const d = PID.app.doc, [p, q] = ['X-1', 'X-2'].map(t => d.items.find(i => i.tag === t)), port = (it, i) => PID.Symbols.portsWorld(it, d.symbolDef(it))[i], s = port(p, 1), e = port(q, 0);
    d.addNew(PID.Model.pipe(PID.Route.ortho([s.x, s.y], s.dir, [e.x, e.y], e.dir, {}), 'process', { lineNo: '50-XX-9', from: { item: p.id, port: s.id }, to: { item: q.id, port: e.id } }));
    d.commit('Draw 50-XX-9');
  });
  await sync(a); await sync(b);
  await b.evaluate(() => {
    const d = PID.app.doc, m = d.pipes().find(p => p.lineNo === '50-XX-9'), at = m.points.slice(1).map((q, i) => [m.points[i], q]).sort((x, y) => Math.hypot(y[1][0] - y[0][0], y[1][1] - y[0][1]) - Math.hypot(x[1][0] - x[0][0], x[1][1] - x[0][1]))[0];
    const v = d.addNew(PID.Model.component('valve.gate', (at[0][0] + at[1][0]) / 2, (at[0][1] + at[1][1]) / 2, { tag: 'X-V' }));
    if (!PID.Pipes.insertInline(v.id, PID.Pipes.findInlineTarget(v))) throw new Error('no place for the valve');
    d.commit('Insert X-V');
  });
  await sync(b); await sync(a);
  expect([await lines(a), await tags(a)]).toEqual([2, ['X-1', 'X-2', 'X-V']]);
  await a.evaluate(() => PID.History.undo());
  expect([await lines(a), await tags(a)]).toEqual([2, ['X-1', 'X-2', 'X-V']]); // whole, not one piece of it
  await expect(a.locator('.toast', { hasText: '50-XX-9 stays: somebody else has worked on it since then.' })).toBeVisible();
  await a.evaluate(() => PID.History.redo());
  expect(await lines(a)).toBe(2);
  await sync(a); await sync(b);
  expect(await lines(b)).toBe(2);
  expect(a.errors.concat(b.errors)).toEqual([]);
});

test('a backup for which there is no room leaves the project that is here', async ({ browser }) => {
  const a = await computer(browser, makeDisk(), 'A');
  await add(a, 'X-A1'); await a.evaluate(() => PID.History.saveVersion('First', ''));
  const zip = await zipOf(a);
  await add(a, 'X-A2'); await a.evaluate(() => PID.History.saveVersion('Second', ''));
  await a.evaluate(() => PID.History.flush());
  await a.evaluate(() => { // the disk is full: small records still fit in
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (v, k) { if (JSON.stringify(v).length > 3000) throw new DOMException('full', 'QuotaExceededError'); return k === undefined ? put.call(this, v) : put.call(this, v, k); };
  });
  const r = await restore(a, zip, 'replace');
  expect([r.projects, r.replaced, r.failed]).toEqual([0, 0, 1]);
  expect(await versions(a)).toEqual(['First', 'Second']);
  expect(await a.evaluate(async () => (await PID.Store.getProject(PID.app.project.id)).doc.items.map(i => i.tag).filter(t => /^X-/.test(t || '')))).toEqual(['X-A1', 'X-A2']);
});
