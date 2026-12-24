// Piping classes (ROADMAP A1–A3): project classes, rating check, spec breaks, valve codes, panel and manager.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp, collectErrors } from './app.mjs';

/** The sample drawing's first process line, with class A1 and design conditions. */
async function setup(page, design) {
  return page.evaluate(des => {
    const d = PID.app.doc;
    const pipe = d.pipes().find(p => p.lineType === 'process' && p.lineNo);
    PID.Specs.setLineSpec([pipe.id], 'A1');
    d.update(pipe.id, { props: des });
    d.commit('test design');
    return pipe.id;
  }, design);
}
const specIssues = page => page.evaluate(() => PID.Lint.run(PID.app.doc).filter(i => /^spec\./.test(i.rule)).map(i => ({ rule: i.rule, sev: i.severity, msg: i.message, items: i.items, fix: i.fixLabel })));

test('picking a starter class copies it into the project, and undo removes it again', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  expect(await page.evaluate(() => PID.Specs.classes(PID.app.doc).length)).toBe(0);
  await setup(page, {});
  expect(await page.evaluate(() => PID.Specs.classes(PID.app.doc).map(c => c.code))).toEqual(['A1']);
  await page.evaluate(() => { PID.Commands.run('edit.undo'); }); // the design commit
  await page.evaluate(() => { PID.Commands.run('edit.undo'); }); // the class commit
  expect(await page.evaluate(() => PID.Specs.classes(PID.app.doc).length)).toBe(0);
  expect(errors).toEqual([]);
});

test('design pressure above the class rating is an error, and within it is fine', async ({ page }) => {
  await openApp(page);
  const id = await setup(page, { designP: 25, designT: 200 });
  let rating = (await specIssues(page)).filter(i => i.rule === 'spec.rating');
  expect(rating).toHaveLength(1);
  expect(rating[0].sev).toBe('error');
  expect(rating[0].msg).toContain('exceeds the 13.8 barg allowed by class A1 at 200 °C');
  expect(rating[0].items).toEqual([id]);
  await page.evaluate(i => { PID.app.doc.update(i, { props: { designP: 13 } }); PID.app.doc.commit('lower'); }, id);
  rating = (await specIssues(page)).filter(i => i.rule === 'spec.rating');
  expect(rating).toEqual([]);
  // above the class's maximum temperature
  await page.evaluate(i => { PID.app.doc.update(i, { props: { designT: 450 } }); PID.app.doc.commit('hot'); }, id);
  rating = (await specIssues(page)).filter(i => i.rule === 'spec.rating');
  expect(rating.map(r => r.msg).join()).toContain('above the 425 °C limit');
});

test('a class change at a branch needs a spec break; the unknown class can be added from Check', async ({ page }) => {
  await openApp(page);
  await setup(page, {});
  let issues = await specIssues(page);
  const brk = issues.find(i => i.rule === 'spec.break');
  expect(brk && brk.msg).toMatch(/Class changes from A1 to S1/);
  const unknown = issues.find(i => i.rule === 'spec.unknown' && /Class S1/.test(i.msg));
  expect(unknown.fix).toBe('Add starter class S1');
  // fix it through the drawing checker
  await page.evaluate(() => {
    const is = PID.Lint.run(PID.app.doc).find(i => i.rule === 'spec.unknown' && /Class S1/.test(i.message));
    PID.Lint.fix([is]);
  });
  expect(await page.evaluate(() => PID.Specs.classes(PID.app.doc).map(c => c.code).sort())).toEqual(['A1', 'S1']);
  issues = await specIssues(page);
  expect(issues.some(i => i.rule === 'spec.unknown' && /Class S1/.test(i.msg))).toBe(false);
  // same class on both sides: no spec break any more
  await page.evaluate(() => {
    const d = PID.app.doc;
    PID.Specs.setLineSpec(d.pipes().filter(p => (p.props || {}).spec === 'S1').map(p => p.id), 'A1');
  });
  issues = await specIssues(page);
  expect(issues.some(i => i.rule === 'spec.break' && /S1/.test(i.msg))).toBe(false);
});

test('a valve type the class does not list is reported, with the valve code shown for listed ones', async ({ page }) => {
  await openApp(page);
  const info = await page.evaluate(() => {
    const d = PID.app.doc;
    const ctx = PID.Lint._ctx(d);
    const v = ctx.comps.find(c => c.it.symbol === 'valve.gate' && (ctx.attached(c.it.id, 'in')[0] || ctx.attached(c.it.id, c.ports[0].id)[0]));
    const att = ctx.attached(v.it.id, v.ports[0].id).concat(ctx.attached(v.it.id, v.ports[1].id)).map(a => a.pipe.id);
    PID.Specs.setLineSpec(att, 'H1'); // hygienic class: no gate valves
    return { id: v.it.id, tag: v.it.tag };
  });
  const issue = (await specIssues(page)).find(i => i.rule === 'spec.valve' && i.items[0] === info.id);
  expect(issue.msg).toContain('class H1 has no gate valve');
  // the valve's properties show the class
  await page.evaluate(id => PID.Editor.select([id]), info.id);
  const sec = page.locator('section.pp-sec[data-sec="spec"]');
  await expect(sec).toContainText('Class H1');
  await expect(sec).toContainText('has no gate valve');
});

test('line panel: design fields, rating status and spec suggestions', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  const id = await setup(page, { designP: 25, designT: 200 });
  await page.evaluate(i => PID.Editor.select([i]), id);
  const sec = page.locator('section.pp-sec[data-sec="spec"]');
  await expect(sec).toContainText('A1 · Carbon steel 150# · max 19.6 barg @ 38 °C');
  await expect(sec.locator('.spec-err')).toContainText('exceeds the 13.8 barg');
  const p = sec.locator('input[data-pkey="prop:designP"]');
  await p.fill('12');
  await p.press('Enter');
  await expect(sec.locator('.spec-ok', { hasText: 'within the class limits' })).toBeVisible();
  expect(await page.evaluate(i => PID.app.doc.get(i).props.designP, id)).toBe(12);
  // the Spec field offers the class codes
  const spec = page.locator('input[data-pkey="prop:spec"]');
  const list = await spec.getAttribute('list');
  const opts = await page.locator(`datalist#${list} option`).evaluateAll(o => o.map(x => x.value));
  expect(opts).toEqual(expect.arrayContaining(['A1', 'B1', 'S1', 'H1']));
  expect(errors).toEqual([]);
});

test('the line list takes the line\'s own design conditions', async ({ page }) => {
  await openApp(page);
  const id = await setup(page, { designP: 16, designT: 120 });
  const row = await page.evaluate(i => {
    const out = PID.DocsGen.build('lines', PID.app.doc);
    const r = out.rows.find(x => (x.ids || []).includes(i));
    return r && r.cells;
  }, id);
  expect(row.desP).toBe('16 barg');
  expect(row.desT).toBe('120 °C');
  expect(row.testP).toContain('24'); // hydro test 1.5 × design
});

test('class manager: add a starter, edit, rename (lines follow), export and import', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  await setup(page, {});
  await page.evaluate(() => PID.Commands.run('proc.specs'));
  const dlg = page.locator('.spec-modal');
  await expect(dlg.locator('.spec-row[data-code="A1"]')).toContainText('1 line piece');
  await dlg.locator('[data-starter="B1"]').click();
  await expect(dlg.locator('.spec-row[data-code="B1"]')).toBeVisible();
  // rename A1 -> A1X with a new P–T table; the line follows
  await dlg.locator('.spec-row[data-code="A1"] [data-act="edit"]').click();
  const ed = page.locator('.spec-edit-modal');
  await ed.locator('[data-field="code"]').fill('A1X');
  await ed.locator('[data-field="pt"]').fill('nonsense');
  await ed.getByRole('button', { name: 'Save' }).click();
  await expect(ed.locator('.spec-err')).toContainText('Cannot read');
  await ed.locator('[data-field="pt"]').fill('-29, 20\n200, 14');
  await ed.locator('[data-valve="gate"]').fill('GV-100');
  await ed.getByRole('button', { name: 'Save' }).click();
  await expect(ed).toBeHidden();
  await expect(dlg.locator('.spec-row[data-code="A1X"]')).toContainText('1 line piece');
  const st = await page.evaluate(() => ({
    cls: PID.Specs.get(PID.app.doc, 'A1X'),
    lines: PID.app.doc.pipes().filter(p => (p.props || {}).spec === 'A1X').length,
  }));
  expect(st.cls.pt).toEqual([[-29, 20], [200, 14]]);
  expect(st.cls.valves.gate).toBe('GV-100');
  expect(st.cls.starter).toBe(false);
  expect(st.lines).toBe(1);
  // export
  const dl = page.waitForEvent('download');
  await dlg.getByRole('button', { name: 'Export…' }).click();
  const file = await (await dl).path();
  const data = JSON.parse(readFileSync(file, 'utf8'));
  expect(data.format).toBe('pid-designer.piping-classes');
  expect(data.classes.map(c => c.code)).toEqual(['A1X', 'B1']);
  // import: one replaced, one new
  const chooser = page.waitForEvent('filechooser');
  await dlg.getByRole('button', { name: 'Import…' }).click();
  await (await chooser).setFiles({ name: 'classes.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ classes: [{ code: 'B1', name: 'Company B1', pt: [[38, 40]] }, { code: 'D9', name: 'Duplex 600#', pt: [[38, 100]] }] })) });
  await expect(dlg.locator('.spec-row[data-code="D9"]')).toBeVisible();
  await expect(dlg.locator('.spec-row[data-code="B1"]')).toContainText('Company B1');
  expect(errors).toEqual([]);
});

test('wall thickness: the panel shows the check, a too-thin schedule is an error in Check', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  const id = await setup(page, { designP: 19, designT: 38 });
  await page.evaluate(i => { PID.app.doc.update(i, { props: { size: '24"' } }); PID.app.doc.commit('size'); }, id);
  await page.evaluate(i => PID.Editor.select([i]), id);
  const sec = page.locator('section.pp-sec[data-sec="spec"]');
  await expect(sec.locator('[data-wall="ok"]')).toContainText('Sch 40 = 17.48 mm');
  // a class with a thin schedule and 3 mm corrosion allowance
  await page.evaluate(i => {
    const d = PID.app.doc;
    PID.Specs.saveClasses(d, PID.Specs.classes(d).concat([{ code: 'X1', sch: '10S', ca: 3, stress: PID.SpecLib.STRESS_CS, pt: [[38, 20]] }]));
    d.update(i, { props: { spec: 'X1' } });
    d.commit('thin class');
  }, id);
  await expect(sec.locator('[data-wall="thin"]')).toContainText('8.20 mm needed');
  const wall = (await specIssues(page)).filter(i => i.rule === 'spec.wall');
  expect(wall).toHaveLength(1);
  expect(wall[0].sev).toBe('error');
  expect(wall[0].msg).toContain('24" Sch 10S (6.35 mm) is thinner than the 8.20 mm needed in class X1');
  // the editor keeps the stress table and rejects a broken one
  await page.evaluate(() => PID.Commands.run('proc.specs'));
  await page.locator('.spec-row[data-code="X1"] [data-act="edit"]').click();
  const ed = page.locator('.spec-edit-modal');
  await expect(ed.locator('[data-field="stress"]')).toHaveValue(/^-29, 137.9\n/);
  await ed.locator('[data-field="stress"]').fill('38 x');
  await ed.getByRole('button', { name: 'Save' }).click();
  await expect(ed.locator('.spec-err')).toContainText('Cannot read');
  await ed.locator('[data-field="stress"]').fill('');
  await ed.getByRole('button', { name: 'Save' }).click();
  await expect(ed).toBeHidden();
  expect((await specIssues(page)).filter(i => i.rule === 'spec.wall')).toEqual([]);
  expect(errors).toEqual([]);
});

test('flange rating: a class above its B16.5 rating is reported in Check and in the manager', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  await setup(page, {});
  const flange = async () => (await specIssues(page)).filter(i => i.rule === 'spec.flange');
  expect(await flange()).toEqual([]);
  await page.evaluate(() => PID.Commands.run('proc.specs'));
  const row = page.locator('.spec-row[data-code="A1"]');
  const ed = page.locator('.spec-edit-modal');
  await row.locator('[data-act="edit"]').click();
  await ed.locator('[data-field="group"]').fill('9.9');
  await ed.getByRole('button', { name: 'Save' }).click();
  await expect(ed.locator('.spec-err')).toContainText('must be 1.1, 2.2, 2.3 or empty');
  await ed.locator('[data-field="group"]').fill('2.3'); // 316L flanges: 15.9 barg, the class says 19.6
  await ed.getByRole('button', { name: 'Save' }).click();
  await expect(row.locator('.spec-err')).toContainText('above the 15.9 barg B16.5 rating (class 150, group 2.3)');
  const is = await flange();
  expect(is).toHaveLength(1);
  expect(is[0].sev).toBe('error');
  expect(errors).toEqual([]);
});
