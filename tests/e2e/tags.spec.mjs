// Tag registry and naming rules (ROADMAP A4).
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp, collectErrors } from './app.mjs';

const nextP = page => page.evaluate(() => PID.app.doc.nextTag('P'));
const setRules = (page, r) => page.evaluate(x => { PID.app.doc.setSettings({ tags: x }); PID.app.doc.commit('rules'); }, r);
/** A tagged pump of the sample. */
const pump = page => page.evaluate(() => { const c = PID.app.doc.components().find(i => /^P-\d+$/.test(i.tag)); return { id: c.id, tag: c.tag }; });
const issues = (page, rule) => page.evaluate(r => PID.Lint.run(PID.app.doc).filter(i => i.rule === r).map(i => i.message), rule);

test('the dialog lists tags, sets the format and reserves numbers', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  const before = await nextP(page);
  const p = await pump(page);
  expect(await issues(page, 'tag.format')).toEqual([]);
  await page.evaluate(() => PID.Commands.run('edit.tagRegistry'));
  const dlg = page.locator('.tags-modal');
  await expect(dlg.locator(`tr[data-tag="${p.tag}"]`)).toHaveAttribute('data-state', 'used');
  await dlg.locator('[data-field="search"]').fill(p.tag);
  await expect(dlg.locator('[data-count]')).toContainText(/^1 of \d+ tags/);
  await expect(dlg.locator('[data-example]')).toHaveText(`Next pump: ${before}`);
  await dlg.locator('[data-field="format"]').fill('{area}-{type}-{seq}{suffix}');
  await expect(dlg.locator('.spec-err[role="alert"]')).toContainText('enter the area code');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toBeVisible(); // not saved
  await dlg.locator('[data-field="area"]').fill('10');
  await dlg.locator('[data-field="digits"]').fill('4');
  await dlg.locator('[data-field="reserved"]').fill('10-P-0101..10-P-0109  future');
  await expect(dlg.locator('[data-example]')).toHaveText('Next pump: 10-P-0110');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toBeHidden();
  expect(await nextP(page)).toBe('10-P-0110');
  expect((await issues(page, 'tag.format')).join()).toContain(`Tag ${p.tag} does not follow the format`);
  await page.evaluate(() => PID.Commands.run('edit.undo'));
  expect(await nextP(page)).toBe(before);
  expect(errors).toEqual([]);
});

test('deleted tags are retired in the same undo step and can be released', async ({ page }) => {
  await openApp(page);
  await setRules(page, { keepDeleted: true });
  const p = await pump(page);
  const retired = () => page.evaluate(() => PID.Tags.rules(PID.app.doc).retired.map(r => r.tag));
  const del = () => page.evaluate(id => { PID.app.doc.remove([id]); PID.app.doc.commit('Delete'); }, p.id);
  await del();
  expect(await retired()).toEqual([p.tag]);
  await page.evaluate(() => PID.Commands.run('edit.undo'));
  expect(await retired()).toEqual([]);
  expect((await pump(page)).tag).toBe(p.tag);
  await del();
  expect(await retired()).toEqual([p.tag]);
  // typing the old tag on another item is reported
  await page.evaluate(t => { const d = PID.app.doc; const c = d.components().find(i => i.tag && !d.symbolDef(i).instrument); d.update(c.id, { tag: t }); d.commit('retag'); }, p.tag);
  expect((await issues(page, 'tag.blocked')).join()).toContain(`Tag ${p.tag} is retired`);
  await page.evaluate(() => PID.Commands.run('edit.tagRegistry'));
  await page.getByRole('button', { name: `Release ${p.tag}` }).click();
  await page.locator('.tags-modal').getByRole('button', { name: 'Save' }).click();
  expect(await retired()).toEqual([]);
  expect(await issues(page, 'tag.blocked')).toEqual([]);
});

test('a changed tag is not retired, and nothing is kept unless asked', async ({ page }) => {
  await openApp(page);
  const p = await pump(page);
  await page.evaluate(id => { PID.app.doc.update(id, { tag: 'P-950' }); PID.app.doc.commit('retag'); }, p.id);
  await setRules(page, { keepDeleted: true });
  await page.evaluate(id => { PID.app.doc.update(id, { tag: 'P-951' }); PID.app.doc.commit('retag'); }, p.id);
  expect(await page.evaluate(() => PID.Tags.rules(PID.app.doc).retired)).toEqual([]);
});

test('renumbering skips reserved and retired numbers', async ({ page }) => {
  await openApp(page);
  await setRules(page, { reserved: [{ from: 'P-101', to: 'P-102' }], retired: [{ tag: 'P-103' }] });
  await page.evaluate(() => PID.Commands.run('edit.selectNone'));
  await page.evaluate(() => { PID.Commands.run('edit.renumber'); });
  await page.getByRole('button', { name: 'Renumber', exact: true }).click();
  const nums = await page.evaluate(() => PID.app.doc.components().map(c => /^P-(\d+)/.exec(c.tag || '')).filter(Boolean).map(m => +m[1]));
  expect(nums.length).toBeGreaterThan(0);
  expect(Math.min(...nums)).toBe(104);
});

test('tags of other sheets count, are listed and can be shown', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  const p = await pump(page);
  const before = await nextP(page);
  await page.evaluate(() => PID.Commands.run('sheets.add'));
  await expect.poll(() => page.evaluate(() => PID.Sheets.count())).toBe(2);
  expect(await page.evaluate(() => PID.app.doc.components().length)).toBe(0);
  expect(await nextP(page)).toBe(before);
  await page.evaluate(() => PID.Commands.run('edit.tagRegistry'));
  await page.getByRole('button', { name: `Show ${p.tag}`, exact: true }).click();
  expect(await page.evaluate(() => PID.app.doc.components().length)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('CSV export lists every tag and defuses formulas', async ({ page }) => {
  await openApp(page);
  const p = await pump(page);
  await page.evaluate(id => { PID.app.doc.update(id, { desc: '=HYPERLINK("x")' }); PID.app.doc.commit('d'); }, p.id);
  await page.evaluate(() => PID.Commands.run('edit.tagRegistry'));
  const dl = page.waitForEvent('download');
  await page.locator('.tags-modal').getByRole('button', { name: 'Export CSV' }).click();
  const text = readFileSync(await (await dl).path(), 'utf8');
  expect(text).toContain('"Tag","State","Item"');
  expect(text).toContain(`"${p.tag}","used"`);
  expect(text).toContain('"\'=HYPERLINK(""x"")"');
});
