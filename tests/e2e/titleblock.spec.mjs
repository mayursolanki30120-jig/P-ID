// Title block and border templates (ROADMAP B2): choose one, draw your own, logos, own fields, library, new projects.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp, collectErrors } from './app.mjs';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const openList = async page => { await page.evaluate(() => PID.Commands.run('sheets.titleBlocks')); await expect(page.locator('.tbt-card').first()).toBeVisible(); };
const card = (page, name) => page.locator('.tbt-card', { has: page.locator('b', { hasText: name }) });
const blockText = page => page.evaluate(() => [...document.querySelectorAll('#center .sheet-titleblock text')].map(t => t.textContent));

test('choose a template for one sheet or all, take it back, and find it again after a restart', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  await page.evaluate(() => { PID.app.doc.setSheet({ titleBlock: { contractNo: 'C-77' } }); PID.Sheets.add({ name: 'Two', quiet: true }); });
  await openList(page);
  await card(page, 'Client and contractor').getByRole('button', { name: 'Use here' }).click();
  await expect(card(page, 'Client and contractor')).toContainText('on this sheet');
  await expect(page.getByLabel('Contract no.')).toHaveCount(1);
  const names = () => page.evaluate(() => PID.app.doc.toJSON().sheets.list.map(e => ((e.sheet || PID.app.doc.sheet).tbTemplate || { name: 'Standard' }).name));
  expect(await names()).toEqual(['Standard', 'Client and contractor, with approval note']);
  await card(page, 'ISO style').getByRole('button', { name: 'Use on all sheets' }).click();
  expect(await names()).toEqual(['ISO style, 180 mm wide', 'ISO style, 180 mm wide']);
  await page.evaluate(() => PID.History.undo());
  expect(await names()).toEqual(['Standard', 'Client and contractor, with approval note']);
  await page.getByRole('button', { name: 'Close', exact: true }).last().click();
  // own fields: in Properties, and shared with the other sheets like the company
  await page.getByLabel('Contract no.').fill('C-88');
  await page.getByLabel('Contract no.').press('Enter');
  await expect.poll(() => blockText(page)).toContain('C-88');
  await page.evaluate(() => { PID.Sheets.prev(); PID.TitleBlocks.apply(PID.app.doc.data.sheets.list[1].sheet.tbTemplate); return PID.History.flush(); });
  expect(await blockText(page)).toContain('C-88');
  await page.reload();
  await page.waitForFunction(() => window.PID && PID.App && PID.App.ready);
  expect(await blockText(page)).toContain('C-88');
  expect(errors).toEqual([]);
});

test('the designer: cells, fields, logo, lines dragged with the mouse, own field, revision table', async ({ page }) => {
  await openApp(page);
  await openList(page);
  await page.getByRole('button', { name: 'New template…' }).click();
  const dlg = page.locator('.tbt-designer');
  const [choose] = await Promise.all([page.waitForEvent('filechooser'), dlg.getByRole('button', { name: 'Logo…' }).click()]);
  await choose.setFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') });
  await expect(dlg.locator('.tbt-stage image')).toHaveCount(1);
  // the line right of the logo, 20 mm to the right
  const line = dlg.locator('[data-line="cell.0.0"]'), width = () => dlg.locator('[data-cell="0.0"]').evaluate(n => Math.round(n.width.baseVal.value / PID.MM));
  expect(await width()).toBe(45);
  const b = await line.boundingBox(), mm = await dlg.locator('.tbt-stage svg').evaluate(n => n.getBoundingClientRect().width / (n.viewBox.baseVal.width / PID.MM));
  await page.mouse.move(b.x + b.width / 2, b.y + 20);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 20 * mm, b.y + 25, { steps: 5 });
  await page.mouse.up();
  expect(await width()).toBe(65);
  // a new cell with an own field
  await dlg.locator('[data-cell="1.0"]').click();
  await dlg.getByRole('button', { name: 'Add cell' }).click();
  await dlg.getByRole('button', { name: 'Add field…' }).click();
  await page.locator('.modal').last().getByRole('textbox').fill('Contract no.');
  await page.locator('.modal').last().getByRole('button', { name: 'OK' }).click();
  await dlg.getByLabel('Text', { exact: true }).fill('No. ');
  await dlg.getByLabel('Text', { exact: true }).press('End');
  await dlg.getByLabel('Insert a field').selectOption('contractNo');
  await dlg.getByLabel('Caption').fill('CONTRACT');
  await dlg.getByLabel('Show checked').uncheck();
  await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
  await dlg.getByRole('button', { name: 'Undo' }).click();
  await dlg.getByLabel('Name', { exact: true }).fill('Client X');
  await dlg.getByRole('button', { name: 'Save and use here' }).click();
  await expect(card(page, 'Client X')).toContainText('on this sheet');
  await page.evaluate(() => { PID.app.doc.setSheet({ titleBlock: { contractNo: '4711' } }); PID.app.doc.commit('x'); });
  await expect.poll(() => blockText(page)).toEqual(expect.arrayContaining(['CONTRACT', 'No. 4711']));
  const t = await page.evaluate(async () => {
    const d = PID.app.doc.toJSON(), svg = PID.Export.svgString(d), dxf = PID.Exchange.DXF.build(PID.app.doc, {});
    const png = await PID.Export.pngBlob(d, {});
    return { cols: d.sheet.tbTemplate.rev.cols.map(c => c.key), image: (svg.match(/<image[^>]*data:image\/png/g) || []).length, png: png.size > 10000, dxf: [dxf.warnings.some(w => /image/i.test(w)), JSON.stringify(dxf).includes('No. 4711')] };
  });
  expect(t).toMatchObject({ cols: ['rev', 'date', 'description', 'by', 'approved'], image: 1, png: true, dxf: [true, true] });
});

test('a library: template for new projects, export, import, and nothing foreign gets in', async ({ page }) => {
  await openApp(page);
  await openList(page);
  await page.evaluate(() => PID.TitleBlocks.store(Object.assign(PID.clone(PID.TitleBlockLib.STARTERS[2]), { id: 'mine', name: 'Mine' })));
  await page.getByRole('button', { name: 'Close', exact: true }).last().click();
  await openList(page);
  await card(page, 'Mine').getByRole('button', { name: 'For new projects' }).click();
  await expect(card(page, 'Mine')).toContainText('for new projects');
  const [file] = await Promise.all([page.waitForEvent('download'), card(page, 'Mine').getByRole('button', { name: 'Export' }).click()]);
  const data = JSON.parse(readFileSync(await file.path(), 'utf8'));
  await card(page, 'Mine').getByRole('button', { name: 'Delete' }).click();
  await page.locator('.modal-confirm').getByRole('button', { name: 'Delete' }).click();
  await expect(card(page, 'Mine')).toHaveCount(0);
  data.templates[0].rows[0].cells[0].image = 'https://example.com/x.png';
  data.templates[0].rows[0].cells[1].text = '<img src=x onerror=alert(1)>';
  const [choose] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Import…' }).click()]);
  await choose.setFiles({ name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
  await expect(card(page, 'Mine')).toBeVisible();
  await card(page, 'Mine').getByRole('button', { name: 'For new projects' }).click();
  await expect(card(page, 'Mine')).toContainText('for new projects');
  await page.evaluate(() => PID.Projects.create({ name: 'New one' }));
  expect(await page.evaluate(() => [PID.app.doc.sheet.tbTemplate.name, PID.app.doc.sheet.tbTemplate.rows[0].cells[0].image, document.querySelectorAll('img[src="x"]').length])).toEqual(['Mine', '', 0]);
  expect((await blockText(page)).some(t => t.startsWith('<img'))).toBe(true);
});

test('the drawing area follows the block: warning, zones, regions for the assistant', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => PID.TitleBlocks.apply(PID.TitleBlockLib.STARTERS[1]));
  await expect(page.locator('.toast', { hasText: 'on the title block or outside the border now' })).toBeVisible();
  const r = await page.evaluate(() => PID.TitleBlockLib.STARTERS.concat([null]).map(t => {
    PID.app.doc.setSheet({ tbTemplate: t, size: 'A3', orientation: 'landscape', showLegend: true });
    PID.AutoDraw.apply({ equipment: [{ ref: 'T', kind: 'tank', tag: 'T-1' }, { ref: 'P', kind: 'pump', tag: 'P-1' }], lines: [{ from: 'T', to: 'P' }] }, { mode: 'replace' });
    const d = PID.app.doc, l = PID.Sheet.layout(d), zones = [l.titleBlock, l.revisions, l.legend].filter(Boolean);
    const inside = z => z.x >= l.frame.x - 0.01 && z.y >= l.frame.y - 0.01 && z.x + z.w <= l.frame.x + l.frame.w + 0.01 && z.y + z.h <= l.frame.y + l.frame.h + 0.01;
    return [d.sheet.tbTemplate ? 1 : 0, d.sheet.size, zones.every(inside), d.items.filter(i => zones.some(z => PID.Geom.boxesIntersect(d.itemBounds(i, { label: false }), z))).length];
  }));
  const area = await page.evaluate(() => { // beside the legend, above a strip that runs under it
    PID.app.doc.setSheet({ tbTemplate: PID.TitleBlockLib.STARTERS[2], size: 'A3', showLegend: true });
    const l = PID.Sheet.layout(PID.app.doc), a = PID.AutoDraw.regionsOf(PID.app.doc.sheet)[0];
    return !!a && a.w > 900 && a.x + a.w < l.legend.x && a.y + a.h < l.titleBlock.y;
  });
  expect(area).toBe(true);
  expect(r).toEqual([[1, 'A3', true, 0], [1, 'A3', true, 0], [1, 'A3', true, 0], [0, 'A3', true, 0]]);
});
