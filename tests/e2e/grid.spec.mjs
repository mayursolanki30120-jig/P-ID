// Edit table (ROADMAP I1): typing, filling, clipboard, sheets, undo, locks, showing items.
import { test, expect } from '@playwright/test';
import { openApp, collectErrors } from './app.mjs';

const openTable = (page, view) => page.evaluate(v => { PID.Grid.open(v ? { view: v } : {}); }, view);
const cell = (page, key, r = 0) => page.locator(`.grid-td[data-col="${key}"][data-r="${r}"]`);
const steps = page => page.evaluate(() => PID.History.entries().length);
const status = page => page.locator('.grid-status');
/** What Ctrl+V / Ctrl+C do, without the clipboard of the computer (tests run side by side). */
const clip = (page, type, text = '') => page.evaluate(([type, text]) => {
  const data = { 'text/plain': text }, e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: { getData: t => data[t] || '', setData: (t, v) => { data[t] = v; } } });
  document.activeElement.dispatchEvent(e);
  return data['text/plain'];
}, [type, text]);

test('typing changes a whole line, one undo step each; bad values are refused', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  await page.evaluate(() => PID.Commands.run('edit.table'));
  const no = await cell(page, 'lineNo').textContent(), n = await steps(page);
  const sizes = () => page.evaluate(x => Array.from(new Set(PID.app.doc.pipes().filter(p => p.lineNo === x).map(p => p.props.size))), no);
  await cell(page, 'size').click();
  await page.keyboard.type('40');
  await page.keyboard.press('Enter');
  expect(await sizes()).toEqual(['40']);
  expect(await steps(page)).toBe(n + 1);
  await expect(cell(page, 'size', 1)).toHaveClass(/cur/);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('F2');
  await page.keyboard.type('99');
  await page.keyboard.press('Escape'); // leaves the cell, not the table
  await expect(cell(page, 'size')).toHaveText('40');
  await cell(page, 'designP').dblclick();
  await page.keyboard.type('150 psig');
  await page.keyboard.press('Tab');
  await expect(cell(page, 'designP')).toHaveText('10.342');
  await expect(cell(page, 'designT')).toHaveClass(/cur/);
  await page.keyboard.type('hot');
  await page.keyboard.press('Enter');
  await expect(cell(page, 'designT')).toHaveClass(/bad/);
  await expect(status(page)).toContainText('“hot” is not a number in °C');
  expect(await steps(page)).toBe(n + 2);
  // a new line number: the row keeps its place
  await cell(page, 'lineNo').click();
  await page.keyboard.type('ZZ-1');
  await page.keyboard.press('Enter');
  await expect(cell(page, 'lineNo')).toHaveText('ZZ-1');
  await page.keyboard.press('Control+z');
  await expect(cell(page, 'lineNo')).toHaveText(no);
  await page.keyboard.press('Control+y');
  await expect(cell(page, 'lineNo')).toHaveText('ZZ-1');
  await page.keyboard.press('Escape');
  await expect(page.locator('.grid-modal')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('filling, clearing, copying and pasting', async ({ page }) => {
  await openApp(page);
  await openTable(page, 'lines');
  const n = await steps(page), col = async (key, count) => { const out = []; for (let r = 0; r < count; r++) out.push(await cell(page, key, r).textContent()); return out; };
  await cell(page, 'fluid').hover(); await page.mouse.down(); await cell(page, 'fluid', 2).hover(); await page.mouse.up();
  await page.keyboard.type('WATER');
  await page.keyboard.press('Control+Enter');
  expect(await col('fluid', 4)).toEqual(['WATER', 'WATER', 'WATER', expect.not.stringMatching('WATER')]);
  await cell(page, 'insulation').click();
  await page.keyboard.type('H');
  await page.keyboard.press('Enter');
  await cell(page, 'insulation').click();
  await cell(page, 'insulation', 3).click({ modifiers: ['Shift'] });
  await page.keyboard.press('Control+d');
  expect(await col('insulation', 5)).toEqual(['H', 'H', 'H', 'H', '']);
  expect(await steps(page)).toBe(n + 3);
  await cell(page, 'fluid').click();
  await cell(page, 'insulation', 1).click({ modifiers: ['Shift'] });
  expect(await clip(page, 'copy')).toBe('WATER\tH\r\nWATER\tH');
  await cell(page, 'size', 5).click();
  await clip(page, 'paste', '65\tB2\r\n80\tB3\r\n');
  expect([await col('size', 7), await col('spec', 7)].map(x => x.slice(5))).toEqual([['65', '80'], ['B2', 'B3']]);
  await clip(page, 'paste', '15'); // one value into the 2 × 2 cells that are selected now
  expect([await col('size', 7), await col('spec', 7)].map(x => x.slice(5))).toEqual([['15', '15'], ['15', '15']]);
  await page.keyboard.press('Delete');
  expect((await col('size', 7)).slice(5)).toEqual(['', '']);
  expect(await steps(page)).toBe(n + 6);
  await cell(page, '_ends').click();
  await clip(page, 'paste', 'x\ty\tz');
  await expect(status(page)).toContainText('1 value did not fit');
  expect(await steps(page)).toBe(n + 6);
});

test('items on closed sheets, locks, double tags, and showing an item', async ({ page }) => {
  await openApp(page);
  const ids = await page.evaluate(() => {
    const d = PID.app.doc, fic = d.components().find(c => d.symbolDef(c).instrument), pump = d.components().find(c => c.symbol.startsWith('pump.'));
    PID.Sheets.add({ name: 'Two', quiet: true });
    const p2 = d.add({ type: 'component', symbol: pump.symbol, x: 200, y: 200, tag: 'P-900', locked: true }); d.commit('pump');
    return { fic: fic.id, ficTag: fic.tag, pump: pump.id, p2: p2.id, sheet: PID.Sheets.activeId(d) };
  });
  const closed = id => page.evaluate(i => PID.Sheets.list(PID.app.doc)[0].items.find(x => x.id === i), id);
  const listed = tag => page.evaluate(t => PID.DocsGen.generate('instruments', PID.DocsGen.context(PID.app.doc)).rows.some(r => r.auto.tag === t), tag);
  expect(await listed(ids.ficTag)).toBe(true); // the list is remembered from here on
  await openTable(page, 'instruments');
  await page.getByLabel('Filter rows').fill(ids.ficTag);
  await expect(page.locator('.grid-row')).toHaveCount(1);
  await cell(page, 'tag').click();
  await page.keyboard.type('TIC-777');
  await page.keyboard.press('Enter');
  expect(await closed(ids.fic)).toMatchObject({ tag: 'TIC-777', props: { fn: 'TIC', loop: '777' } }); // the model's own rules
  expect(await page.evaluate(() => PID.Sheets.activeId(PID.app.doc))).toBe(ids.sheet);
  expect(await listed('TIC-777')).toBe(true);
  await page.getByRole('tab', { name: 'Equipment' }).click();
  await page.getByLabel('Filter rows').fill('');
  const locked = page.locator('.grid-row', { hasText: 'P-900' }), first = page.locator(`.grid-row[data-row="${ids.pump}"]`);
  await locked.locator('[data-col=desc]').click();
  await page.keyboard.type('x');
  await expect(status(page)).toContainText('locked');
  await first.locator('[data-col=tag]').click();
  await page.keyboard.type('P-900');
  await page.keyboard.press('Enter');
  await expect(locked.locator('.dup')).toHaveCount(2);
  await page.evaluate(() => PID.History.undo());
  expect((await closed(ids.pump) || await page.evaluate(i => PID.app.doc.get(i), ids.pump)).tag).not.toBe('P-900');
  await first.locator('[data-col=tag]').click();
  await page.getByRole('button', { name: 'Show on drawing' }).click();
  await expect(page.locator('.grid-modal')).toHaveCount(0);
  expect(await page.evaluate(() => PID.Editor.selection)).toEqual([ids.pump]);
  // opened again, the table starts on the selected item
  await openTable(page);
  await expect(first.locator('.cur')).toHaveCount(1);
});

test('choices, sorting, and a large table that only draws the rows in view', async ({ page }) => {
  test.slow(); // 1500 lines; recording the trace makes every step several times slower
  await openApp(page);
  await page.evaluate(() => { const d = PID.app.doc; d.add(Array.from({ length: 1500 }, (x, i) => ({ type: 'pipe', lineType: 'process', lineNo: `A-${i}`, points: [[0, i], [9, i]], props: { size: String(1500 - i) } }))); d.commit('many'); });
  await openTable(page, 'lines');
  expect(await page.locator('.grid-row').count()).toBeLessThan(80);
  await page.getByRole('button', { name: 'Sort by Size' }).click();
  await expect(cell(page, 'lineNo')).toHaveText('A-1499');
  await cell(page, 'tracing').click();
  await page.keyboard.press('Enter');
  await page.locator('.grid-input').selectOption({ label: 'Electric' });
  await page.keyboard.press('Enter');
  await expect(cell(page, 'tracing')).toHaveText('Electric');
  await page.keyboard.press('Control+End');
  await expect(page.locator('.grid-td.cur')).toBeInViewport();
  await page.locator('.grid-th[data-col=insThk]').click();
  await page.keyboard.type('50');
  await page.keyboard.press('Control+Enter');
  expect(await page.evaluate(() => PID.app.doc.pipes().filter(p => /^A-/.test(p.lineNo) && p.props.insThk === 50).length)).toBe(1500);
});
