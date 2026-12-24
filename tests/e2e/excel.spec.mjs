// Excel round trip (ROADMAP G1): export, a changed workbook, review, one undo step; files that are damaged or not ours.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp, collectErrors } from './app.mjs';

const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Export, change cells [[sheet, row, heading, value]] of the workbook, and give back the new file. */
const changed = (page, edits) => page.evaluate(async edits => {
  const spec = PID.Excel.build();
  for (const [sheet, r, head, v] of edits) {
    const rows = spec.sheets.find(s => s.name === sheet).rows, c = rows[0].cells.findIndex(x => x.v === head);
    rows[r][c] = { v, s: 'text' };
  }
  return Array.from(PID.XLSX.bytes(spec));
}, edits);
const importing = (page, bytes, name = 'a.xlsx') => page.evaluate(([b, n]) => { PID.Excel.importFile(new File([new Uint8Array(b)], n)); }, [bytes, name]);

test('export from the menu, import unchanged and changed, review, undo', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  const [file] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => PID.Commands.run('excel.export'))]);
  expect(file.suggestedFilename()).toMatch(/-table\.xlsx$/);
  const bytes = Array.from(readFileSync(await file.path()));
  const [choose] = await Promise.all([page.waitForEvent('filechooser'), page.evaluate(() => { PID.Commands.run('excel.import'); })]);
  await choose.setFiles({ name: 'same.xlsx', mimeType: TYPE, buffer: Buffer.from(bytes) });
  await expect(page.locator('.toast', { hasText: 'The workbook has no changes' })).toBeVisible();

  const first = await page.evaluate(() => PID.GridLib.table(PID.Grid.context(PID.app.doc), 'lines').rows[0].cells.lineNo.text);
  const get = () => page.evaluate(no => { const p = PID.app.doc.pipes().filter(x => x.lineNo === no); return [new Set(p.map(x => x.props.size)).size, p[0].props.size, p[0].props.fluid, p[0].props.designP]; }, first);
  const before = await get(), n = await page.evaluate(() => PID.History.entries().length);
  const next = await changed(page, [['Lines', 1, 'Size', '65'], ['Lines', 1, 'Fluid', 'BRINE & <b>'], ['Lines', 1, 'Design P (barg)', '150 psig'], ['Lines', 2, 'Oper. T (°C)', 'hot']]);
  await page.evaluate(no => { const d = PID.app.doc; d.updateMany(d.pipes().filter(x => x.lineNo === no).map(p => ({ id: p.id, patch: { props: { fluid: 'OTHER' } } }))); d.commit('meanwhile'); }, first);
  await importing(page, next);
  const dlg = page.locator('.xl-modal');
  await expect(dlg.locator('tbody tr')).toHaveCount(4);
  await expect(dlg.locator('tr.conflict')).toContainText('Changed on the drawing since the export');
  await expect(dlg.locator('tr.err')).toContainText('is not a number');
  await expect(dlg.locator('tr.err input')).toBeDisabled();
  await expect(dlg.getByRole('button', { name: 'Apply 2 changes' })).toBeEnabled();
  await dlg.getByLabel('All changes').check();
  await dlg.getByLabel(`${first}, Size`).uncheck();
  await dlg.getByRole('button', { name: 'Apply 2 changes' }).click();
  expect(await get()).toEqual([1, before[1], 'BRINE & <b>', 10.342]);
  expect(await page.evaluate(() => PID.History.entries().length)).toBe(n + 2);
  await page.evaluate(() => PID.History.undo());
  expect((await get())[2]).toBe('OTHER');
  expect(errors).toEqual([]);
});

test('a workbook as Excel writes it: shared strings, rich text, compression, other places', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(async () => {
    const N = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const make = files => PID.Exchange.Zip.create(Object.entries(files).map(([name, data]) => ({ name, data })));
    const files = {
      'xl/workbook.xml': `<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:q="${rel}"><x:sheets><x:sheet name="A &amp; B" sheetId="4" q:id="r7"/><x:sheet name="Gone" sheetId="5" q:id="r8"/></x:sheets></x:workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r7" Type="t" Target="/xl/worksheets/sheet9.xml"/></Relationships>`,
      'xl/sharedStrings.xml': `<sst ${N}><si><t>one</t></si><si><r><t>ri</t></r><r><t xml:space="preserve">ch </t></r><rPh sb="0" eb="1"><t>no</t></rPh></si><si><t>a_x000D_b</t></si></sst>`,
      'xl/worksheets/sheet9.xml': `<worksheet ${N}><sheetData><row r="2"><c r="B2" t="s"><v>1</v></c><c r="D2"><f>1+1</f><v>2</v></c><c r="E2" t="b"><v>1</v></c><c r="F2" t="e"><v>#N/A</v></c><c r="G2" t="str"><v>t</v></c><c r="H2" s="3"/></row><row><c t="s"><v>0</v></c><c t="s"><v>2</v></c></row></sheetData></worksheet>`,
      'xl/media/image1.png': 'x'.repeat(5000),
    };
    const read = async b => { try { return await PID.Excel.readWorkbook(new File([b], 'a.xlsx')); } catch (e) { return e.message; } };
    const good = await make(files), cut = new Uint8Array(await good.arrayBuffer()).slice(0, -40);
    const bomb = new Uint8Array(await (await make(Object.assign({}, files, { 'xl/worksheets/sheet9.xml': ' '.repeat(3e6) }))).arrayBuffer());
    const dv = new DataView(bomb.buffer); // the directory says 10 bytes
    for (let i = 0; i < bomb.length - 46; i++) if (dv.getUint32(i, true) === 0x02014b50 && dv.getUint32(i + 24, true) === 3e6) dv.setUint32(i + 24, 10, true);
    return { good: await read(good), cut: await read(cut), bomb: await read(bomb), text: await read('hello'), old: await read(new Uint8Array([0xD0, 0xCF, 0x11, 0xE0])),
      dtd: await read(await make(Object.assign({}, files, { 'xl/sharedStrings.xml': '<!DOCTYPE sst [<!ENTITY a "b">]><sst/>' }))), none: await read(await make({ 'a.txt': 'x' })) };
  });
  expect(r.good).toEqual([{ name: 'A & B', rows: [[], [null, { t: 's', v: 'rich ' }, null, { t: 'n', v: 2 }, { t: 'b', v: true }, { t: 'e', v: '#N/A' }, { t: 's', v: 't' }, null], [{ t: 's', v: 'one' }, { t: 's', v: 'a\rb' }]] }]);
  for (const k of ['cut', 'bomb', 'text']) expect(r[k], k).toMatch(/not a readable \.xlsx workbook/);
  expect(r.bomb).toMatch(/checksum error/); // stopped at the declared size
  expect([r.old, r.dtd, r.none]).toEqual([expect.stringMatching(/password/), expect.stringMatching(/does not have/), 'This is not an .xlsx workbook.']);
});

test('a foreign workbook changes nothing; the edit table offers both ways', async ({ page }) => {
  await openApp(page);
  const foreign = await page.evaluate(() => Array.from(PID.XLSX.bytes({ sheets: [{ name: 'x', rows: [['Line no.', 'Size'], ['L-1', '50']] }] })));
  await importing(page, foreign);
  await expect(page.locator('.toast', { hasText: 'does not come from' })).toBeVisible();
  await page.evaluate(() => { PID.Grid.open({ view: 'lines' }); });
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export to Excel' }).click()]);
  expect(file.suggestedFilename()).toMatch(/xlsx$/);
  await importing(page, await changed(page, [['Lines', 1, 'Size', '77']]));
  await page.getByRole('button', { name: 'Apply 1 change' }).click();
  await expect(page.locator('.grid-td[data-col=size][data-r="0"]')).toHaveText('77'); // the open table follows
});
