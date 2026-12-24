// Line data (ROADMAP A3): Properties, checks, line list and the assistant.
import { test, expect } from '@playwright/test';
import { openApp, collectErrors } from './app.mjs';

/** Select the first numbered process line of the sample and give it data. */
const setup = (page, props) => page.evaluate(props => {
  const d = PID.app.doc, p = d.pipes().find(x => x.lineType === 'process' && x.lineNo);
  d.update(p.id, { props }); d.commit('test'); PID.Editor.select([p.id]);
  return { id: p.id, no: p.lineNo };
}, props);
const propsOf = (page, id) => page.evaluate(i => PID.app.doc.get(i).props, id);
const issues = page => page.evaluate(() => PID.Lint.run(PID.app.doc).filter(i => /^line\./.test(i.rule)).map(i => `${i.rule} ${i.severity} ${i.message}`));
const lineRow = (page, no) => page.evaluate(n => PID.DocsGen.generate('lines', PID.DocsGen.context(PID.app.doc)).rows.map(r => r.auto).find(r => r.lineNo === n), no);

test('entering line data in Properties, with hints, checks and undo', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  expect(await issues(page)).toEqual([]);
  const { id, no } = await setup(page, { designP: 10, designT: 100 });
  const box = name => page.getByLabel(name, { exact: true });
  await expect(box('Test pressure')).toHaveAttribute('placeholder', 'min. 15');
  await box('Operating pressure').fill('12');
  await box('Operating pressure').press('Enter');
  await expect(page.locator('[data-linedata=status]')).toBeVisible();
  await expect(page.locator('[data-linedata=status]')).toContainText('Operating pressure 12 barg is above the design pressure 10 barg');
  expect(await issues(page)).toEqual([`line.design error Line ${no}: Operating pressure 12 barg is above the design pressure 10 barg`]);
  await page.evaluate(() => PID.Commands.run('edit.undo'));
  await expect(page.locator('[data-linedata=status]')).toBeHidden();
  await box('Heat tracing').selectOption({ label: 'Steam' });
  await box('Full vacuum').evaluate(n => n.click());
  await expect(box('Minimum design pressure')).toHaveValue('-1.013');
  expect(await propsOf(page, id)).toMatchObject({ tracing: 'ST', designPmin: -1.013 });
  expect((await issues(page)).join()).toContain('heat traced but has no insulation');
  await box('Full vacuum').evaluate(n => n.click());
  expect((await propsOf(page, id)).designPmin).toBe(null);
  // US units: shown in psig, stored in barg
  await page.evaluate(() => { PID.ProcData.setCfg({ units: 'US' }); PID.Editor.select([]); });
  await page.evaluate(i => PID.Editor.select([i]), id);
  await box('Test pressure').fill('290');
  await box('Test pressure').press('Enter');
  expect((await propsOf(page, id)).testP).toBeCloseTo(19.995, 2);
  expect(errors).toEqual([]);
});

test('the line list shows the data, taken from all pieces of the line', async ({ page }) => {
  await openApp(page);
  const { no } = await setup(page, { designP: 10, designT: 100 });
  expect(await lineRow(page, no)).toMatchObject({ desP: '10 barg', testP: 'min. 15 barg', testMedium: '', tracing: '', pwht: '' });
  await page.evaluate(n => { // another piece of the same line, somewhere else
    const d = PID.app.doc;
    d.add({ type: 'pipe', lineType: 'process', lineNo: n, points: [[60, 900], [160, 900]], props: { opP: 6, opT: 70, designPmin: -1.013, testP: 16, testMedium: 'H', insulation: 'H', insThk: 50, tracing: 'ST', traceT: 60, pwht: 'Y' } });
    d.commit('piece');
  }, no);
  expect(await lineRow(page, no)).toMatchObject({ opP: '6', opT: '70', desP: '10 barg', desMin: 'FV', testP: '16 barg', testMedium: 'Hydro', insulation: 'H 50 mm', tracing: 'Steam 60 °C', pwht: 'Yes' });
  await expect(page.getByLabel('Operating pressure', { exact: true })).toHaveAttribute('placeholder', '6 (line)');
});

test('the assistant sets line data; units are converted and nonsense is refused', async ({ page }) => {
  await openApp(page);
  const { id, no } = await setup(page, {});
  const say = text => page.evaluate(t => { const r = PID.AIRules.parseEdit(t, PID.app.doc); return PID.AIEdit.apply((r && r.ops) || []).errors; }, text);
  for (const t of [`set the design pressure of line ${no} to 150 psig`, `set the minimum design temperature of line ${no} to -20`, `set test medium of line ${no} to water`, `set tracing of line ${no} to steam`,
    `set insulation thickness of line ${no} to 50 mm`, `set the operating temperature of line ${no} to 80 °C`]) await say(t);
  expect((await say(`set the test pressure of line ${no} to lots`)).length).toBe(1);
  const p = await propsOf(page, id);
  expect('testP' in p).toBe(false);
  expect(p).toMatchObject({ designTmin: -20, testMedium: 'H', tracing: 'ST', insThk: 50, opT: 80 });
  expect(p.designP).toBeCloseTo(10.342, 2);
  expect(p.size).not.toBe('DN50');
  expect(p.insulation || '').toBe('');
});
