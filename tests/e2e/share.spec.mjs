// One project on several computers (ROADMAP F6). Two browser contexts are two computers; the file they share is kept by the test.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { makeDisk, computer, add, sync, tags, first, resize, file } from './computers.mjs';

test('two computers work on one file: both changes stay, undo takes back only the own one', async ({ browser }) => {
  const disk = makeDisk(), a = await computer(browser, disk, 'Asha'), b = await computer(browser, disk, 'Ben');
  await a.evaluate(() => PID.FileLink.saveToFile());
  expect(file(disk).sync.by).toBe('Asha');
  await b.evaluate(() => PID.FileLink.openFile());
  expect(await b.evaluate(() => PID.app.doc.items.length)).toBe(file(disk).doc.items.length);
  expect(disk.writes).toBe(1); // opening writes nothing

  await add(b, 'X-B1'); await sync(b);
  await add(a, 'X-A1'); await sync(a); // A has not seen the change of B yet
  expect(await tags(a)).toEqual(['X-A1', 'X-B1']);
  await expect(a.locator('.toast', { hasText: '1 added by Ben' })).toBeVisible();
  await sync(b);
  expect(await tags(b)).toEqual(['X-A1', 'X-B1']);

  expect(await a.evaluate(() => PID.History.undo())).toBe(true);
  expect(await tags(a)).toEqual(['X-B1']);
  await expect.poll(() => file(disk).doc.items.filter(i => /^X-/.test(i.tag || '')).map(i => i.tag)).toEqual(['X-B1']); // undo is written too
  await expect.poll(() => tags(b), { timeout: 12_000 }).toEqual(['X-B1']); // B looks at the file by itself
  await a.evaluate(() => PID.History.redo()); await sync(a); await sync(b);
  expect(await tags(b)).toEqual(['X-A1', 'X-B1']);
  const n = disk.writes; // and then there is peace
  await sync(a); await sync(b); await sync(a); await sync(b);
  expect(disk.writes).toBe(n);

  // after a restart: the same project, not another copy
  const count = () => b.evaluate(async () => (await PID.Store.listProjects()).length), projects = await count();
  await b.reload(); await b.waitForFunction(() => window.PID && PID.App && PID.App.ready);
  await b.evaluate(() => PID.FileLink.openFile());
  expect(await count()).toBe(projects);
  expect(a.errors.concat(b.errors)).toEqual([]);
});

test('both change the same value: nothing is written until it is decided', async ({ browser }) => {
  const disk = makeDisk(), a = await computer(browser, disk, 'Asha'), b = await computer(browser, disk, '');
  await a.evaluate(() => PID.FileLink.saveToFile());
  await b.evaluate(() => PID.FileLink.openFile());
  await resize(a, '80'); await sync(a);
  const n = disk.writes;
  await resize(b, '100'); await add(b, 'X-B2');
  const dlg = b.locator('.share-modal');
  await expect(dlg.locator('tbody tr')).toHaveCount(1);
  await expect(dlg).toContainText('Asha');
  await dlg.getByRole('button', { name: 'Decide later' }).click();
  await expect(b.locator('.toast', { hasText: 'until you have chosen what to keep' })).toBeVisible();
  await add(b, 'X-B3');
  await b.waitForTimeout(1600);
  expect(disk.writes).toBe(n);
  await b.getByRole('button', { name: 'Choose now' }).click();
  await dlg.getByRole('button', { name: 'All from Asha' }).click();
  await dlg.getByRole('button', { name: 'Combine' }).click();
  await expect.poll(() => disk.writes).toBeGreaterThan(n);
  expect((await first(b))[1]).toBe('80');
  await sync(a);
  expect([(await first(a))[1], await tags(a)]).toEqual(['80', ['X-B2', 'X-B3']]);
});

test('somebody else writes in the last moment; an older or damaged file is not written over', async ({ browser }) => {
  const disk = makeDisk(), a = await computer(browser, disk, 'A'), b = await computer(browser, disk, 'B');
  await a.evaluate(() => PID.FileLink.saveToFile());
  await b.evaluate(() => PID.FileLink.openFile());
  const old = disk.text;
  await add(a, 'X-A1');
  disk.before = async () => { await add(b, 'X-B1'); disk.before = null; await sync(b); };
  await sync(a);
  await expect.poll(() => file(disk).doc.items.filter(i => /^X-/.test(i.tag || '')).length, { timeout: 10_000 }).toBe(2);
  expect(await tags(a)).toEqual(['X-A1', 'X-B1']);

  disk.text = old; disk.time++; // somebody restores the file of yesterday
  const p = sync(a), dlg = a.locator('.share-modal');
  await expect(dlg).toContainText('holds an earlier state');
  await dlg.getByRole('button', { name: 'Use the file' }).click();
  await p;
  expect(await tags(a)).toEqual([]);
  expect(await a.evaluate(async () => (await PID.Store.listVersions(PID.app.project.id)).map(v => v.name))).toContain('Before loading plant.pid.json');

  disk.text = disk.text.slice(0, 500); disk.time++;
  const n = disk.writes;
  await add(a, 'X-A2');
  await expect(a.locator('.toast', { hasText: 'cannot be read' })).toBeVisible({ timeout: 15_000 });
  expect(disk.writes).toBe(n);
  disk.gone = true;
  await a.getByRole('button', { name: 'Reconnect' }).click();
  await expect(a.locator('.toast', { hasText: 'no longer there' })).toBeVisible();
  expect(disk.writes).toBe(n);
});

test('without a shared folder: export, change the copy elsewhere, bring it back', async ({ browser }) => {
  const a = await computer(browser, makeDisk(), 'A'), b = await computer(browser, makeDisk(), 'B');
  const exported = async page => { const [d] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => { PID.Export.exportProject({ silent: true, activity: true }); })]); return readFileSync(await d.path(), 'utf8'); };
  const importing = (page, text, fn) => page.evaluate(([t, f]) => (f === 'merge' ? PID.Share.mergeFile(new File([t], 'copy.pid.json')) : PID.Export.importProject(new File([t], 'copy.pid.json')).then(r => !!r)), [text, fn]);
  await a.evaluate(() => PID.Underlay.setProjectData(PID.app.project.id, { sheets: { _: { kind: 'svg', name: 'u', text: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>', w: 10, h: 10 } } }));
  const text = await exported(a);
  expect(await importing(b, text, 'import')).toBe(true);
  await add(b, 'X-B1');
  for (let i = 0; i < 9; i++) await add(a, `X-A${i}`);
  const back = await exported(b);
  expect(await importing(a, back, 'merge')).toBe('merged');
  expect(await tags(a)).toHaveLength(10);
  expect(await importing(a, back, 'merge')).toBe('same'); // twice does no harm
  expect(await tags(a)).toHaveLength(10);
  // a file of another project is refused
  const other = shareId => b.evaluate(id => JSON.stringify({ format: 'pid-designer-project', version: 1, project: { name: 'Other', shareId: id }, doc: PID.Model.defaultDoc() }), shareId);
  expect(await importing(a, await other('share_other'), 'merge')).toBe('foreign');
  expect(await importing(a, await other(undefined), 'merge')).toBe('lost'); // from before files had an identity
  expect(await tags(a)).toHaveLength(10);
});

test('a backup takes the title block templates along; the window shows the state', async ({ browser }) => {
  const disk = makeDisk(), a = await computer(browser, disk, 'A'), b = await computer(browser, makeDisk(), '');
  const zip = await a.evaluate(async () => { await PID.TitleBlocks.store(Object.assign({}, PID.TitleBlockLib.STARTERS[0], { id: 'tb_mine', name: 'ACME' })); return Array.from(new Uint8Array(await (await PID.Exchange.buildBackup({})).blob.arrayBuffer())); });
  expect(await b.evaluate(async z => { const r = await PID.Exchange.applyRestore(await PID.Exchange.readBackup(new Blob([new Uint8Array(z)])), { mode: 'copy' }); return [r.titleBlocks, (await PID.TitleBlocks.library()).templates.map(t => t.name)]; }, zip)).toEqual([1, ['ACME']]);
  await a.evaluate(() => PID.FileLink.saveToFile());
  await a.evaluate(() => { PID.Commands.run('file.share'); });
  await expect(a.locator('.share-modal')).toContainText('"plant.pid.json" — up to date with this drawing');
  await a.getByLabel('Your name').fill('Asha');
  await a.locator('.share-modal').getByRole('button', { name: 'Close' }).last().click();
  expect(await a.evaluate(() => PID.Share.userName())).toBe('Asha');
});
