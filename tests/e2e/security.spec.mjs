// Content-Security-Policy (ROADMAP K9): the policy is active and no feature trips it.
import { test, expect } from '@playwright/test';
import { openApp, collectErrors } from './app.mjs';

async function watchCSP(page) {
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
}
const violations = page => page.evaluate(() => window.__csp || []);

test('the policy is in force: inline scripts and outside hosts are blocked', async ({ page }) => {
  await watchCSP(page);
  await openApp(page);
  const res = await page.evaluate(async () => {
    window.__inline = false;
    const s = document.createElement('script');
    s.textContent = 'window.__inline = true';
    document.head.appendChild(s);
    let fetched = 'blocked';
    try { await fetch('https://example.com/'); fetched = 'allowed'; } catch (e) { fetched = 'blocked'; }
    return { inline: window.__inline, fetched };
  });
  expect(res.inline).toBe(false);
  expect(res.fetched).toBe('blocked');
  await expect.poll(() => violations(page)).toHaveLength(2);
});

test('feature tour runs with no policy violations and no console errors', async ({ page }) => {
  await watchCSP(page);
  const errors = collectErrors(page);
  await openApp(page);
  const run = (name, args) => page.evaluate(([n, a]) => PID.Commands.run(n, a), [name, args]);
  const settle = () => page.waitForTimeout(1200);

  await run('view.toggle3d'); await settle();                     // WebGL 3D view
  await run('view.toggle3d'); await settle();
  await run('view.simulate'); await settle();                     // simulation overlay
  await run('view.simulate'); await settle();
  await run('view.toggleTheme'); await settle();
  await run('view.toggleTheme');
  await run('docs.open'); await settle();                          // document center (srcdoc frames)
  await page.keyboard.press('Escape'); await settle();
  await run('tools.check'); await settle();
  await run('file.reports'); await settle();
  await page.keyboard.press('Escape');
  const built = await page.evaluate(() => {
    const json = PID.app.doc.toJSON();
    return {
      dxf: PID.Exchange.DXF.build(json).text.length,
      dexpi: PID.Exchange.DEXPI.build(PID.app.doc).xml.length,
      svg: PID.Export.svgString(json, {}).length,
    };
  });
  expect(built.dxf).toBeGreaterThan(1000);
  expect(built.dexpi).toBeGreaterThan(1000);
  // PNG export draws the SVG through an <img> (data: / blob: URL) onto a canvas
  const png = await page.evaluate(async () => (await PID.Export.pngBlob(PID.app.doc.toJSON(), { scale: 1 })).size);
  expect(png).toBeGreaterThan(1000);

  expect(await violations(page)).toEqual([]);
  expect(errors.filter(e => /Content Security Policy|Refused to/i.test(e))).toEqual([]);
});

test('text from an imported drawing is never turned into markup', async ({ page }) => {
  await watchCSP(page);
  await openApp(page);
  await page.evaluate(() => {
    const X = n => `<img src="x" class="pwn" data-n="${n}"><b class="pwn">${n}</b>`;
    const tb = { project: X('project'), title: X('title'), subtitle: X('subtitle'), drawingNo: X('dwg'), company: X('company') };
    const doc = PID.Model.defaultDoc();
    Object.assign(doc.sheet.titleBlock, tb);
    doc.sheet.showLegend = true; doc.sheet.showEquipmentHeader = true;
    doc.sheet.notes = [X('note')];
    doc.sheet.revisions = [{ rev: 'A', date: '2026-01-01', description: X('rev'), by: '', checked: '', approved: '' }];
    doc.items = [
      { id: 'c1', type: 'component', symbol: 'vessel.vertical', x: 300, y: 300, tag: 'T-1' + X('tag'), desc: X('desc'), showDesc: true, props: { data: X('data') } },
      { id: 'c2', type: 'component', symbol: 'pump.centrifugal', x: 600, y: 500, tag: 'P-1', desc: X('desc2') },
      { id: 'c3', type: 'component', symbol: 'inst.field', x: 450, y: 200, props: { fn: 'LT', loop: X('loop') } },
      { id: 'p1', type: 'pipe', points: [[320, 420], [600, 420], [600, 500]], from: { item: 'c1', port: 's' }, to: { item: 'c2', port: 'in' }, lineNo: X('line'), props: { size: X('size'), fluid: X('fluid'), spec: '', insulation: '' } },
      { id: 't1', type: 'text', x: 100, y: 700, text: X('text') },
      { id: 'b1', type: 'block', kind: 'note', x: 900, y: 600, title: X('blocktitle'), text: X('blocktext') },
    ];
    PID.app.doc.load(doc, 'import');
    PID.app.doc.commit('Test: hostile import');
  });
  const run = n => page.evaluate(c => PID.Commands.run(c), n);
  const settle = () => page.waitForTimeout(1000);
  await settle();
  await page.evaluate(() => PID.Editor && PID.Editor.select && PID.Editor.select(['c1']));
  await settle();
  await run('tools.check'); await settle();
  await run('file.reports'); await settle(); await page.keyboard.press('Escape');
  await run('docs.open'); await settle();
  for (const d of ['docs.equipment', 'docs.instruments', 'docs.lines', 'docs.hazop', 'docs.register']) { await run(d); await settle(); }
  await page.keyboard.press('Escape');
  await page.evaluate(() => PID.Explain && PID.Explain.drawing && PID.Explain.drawing(PID.app.doc));
  const svg = await page.evaluate(() => PID.Export.svgString(PID.app.doc.toJSON(), {}));

  // count injected elements in the page and in every same-origin frame
  const injected = await page.evaluate(() => {
    const docs = [document, ...Array.from(document.querySelectorAll('iframe')).map(f => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
    const found = [];
    for (const d of docs) d.querySelectorAll('.pwn').forEach(n => found.push(`${n.tagName} ${n.getAttribute('data-n') || n.textContent}`));
    return found;
  });
  expect(injected).toEqual([]);
  // and the payload really was rendered — as harmless text
  const shownAsText = await page.evaluate(() => {
    const docs = [document, ...Array.from(document.querySelectorAll('iframe')).map(f => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
    return docs.reduce((n, d) => n + ((d.body && d.body.textContent) || '').split('class="pwn"').length - 1, 0);
  });
  expect(shownAsText).toBeGreaterThan(5);
  expect(svg).not.toContain('<img src="x"');
  const parsed = await page.evaluate(s => !new DOMParser().parseFromString(s, 'image/svg+xml').querySelector('parsererror'), svg);
  expect(parsed, 'exported SVG stays well-formed with hostile text').toBe(true);
  expect(await violations(page)).toEqual([]);
});
