// Editing around hidden and locked layers: canvas, commands, AI edits, templates, drawing check (ROADMAP B4).
import { test, expect } from '@playwright/test';
import { openApp, collectErrors } from './app.mjs';
import { open, flag, undo, set, drawn, items, toast, clear, drag, frame } from './layers.mjs';

const at = (page, id) => page.evaluate(i => { const c = PID.app.doc.get(i); return c && [c.x, c.y, c.rot || 0]; }, id);
const select = (page, ids) => page.evaluate(i => { PID.Editor.select(i); PID.Editor.focus(); }, ids);
const selection = page => page.evaluate(() => PID.Editor.selection);
const pipes = page => page.evaluate(() => PID.app.doc.pipes().map(p => ({ points: p.points, from: p.from, to: p.to, layer: p.layer || null })));
/** An empty drawing with two gate valves: a, and b on a layer of its own. */
async function two(page) {
  await openApp(page);
  await clear(page);
  return page.evaluate(() => {
    const d = PID.app.doc, M = PID.Model, lid = PID.Layers.addLayer('Own');
    const a = d.add(M.component('valve.gate', 400, 300, { tag: 'HV-1' })), b = d.add(M.component('valve.gate', 703, 503, { tag: 'HV-2', layer: lid }));
    d.commit('two');
    PID.Editor.clearSelection();
    return { a: a.id, b: b.id, lid };
  });
}

test('hidden items take no part in aligning, box selection, snapping, find and zoom to fit', async ({ page }) => {
  const t = await two(page);
  await page.evaluate(l => { PID.app.doc.add(PID.Model.pipe([[200, 600], [600, 600]], 'process', { layer: l })); PID.app.doc.commit('line'); }, t.lid);
  const look = async () => {
    const r = {};
    await drag(page, [400, 300], [560, 501]);
    r.y = (await at(page, t.a))[1]; // level with the other valve, or on the grid
    await undo(page);
    await drag(page, [150, 200], [900, 700], 'hold');
    r.boxed = await page.evaluate(() => document.querySelectorAll('.ov-marquee > *').length - 1);
    await page.mouse.up();
    r.snap = await page.evaluate(i => {
      const d = PID.app.doc, b = d.get(i), q = PID.Symbols.portsWorld(b, d.symbolDef(b))[0];
      return [!!PID.Editor.snap({ x: q.x + 2, y: q.y + 2 }, { ports: true }).port, !!PID.Editor.snap({ x: 333, y: 602 }, { pipes: true }).pipe];
    }, t.b);
    return r;
  };
  expect(await look()).toEqual({ y: 503, boxed: 3, snap: [true, true] });
  await page.evaluate(() => PID.Commands.run('edit.find'));
  const found = page.locator('.pid-find-count');
  await page.locator('.pid-findbar input').fill('HV-2');
  await expect(found).toContainText('1');
  await set(page, t.lid, { visible: false });
  await expect(found).toHaveText('No matches'); // also when the bar is already open
  await page.locator('.pid-findbar input').fill('HV-1');
  await expect(found).toContainText('1');
  const put = layer => page.evaluate(([i, l]) => { PID.app.doc.update(i, { layer: l }); PID.app.doc.commit('layer'); }, [t.a, layer]);
  await put(t.lid);
  await expect(found).toHaveText('No matches');
  await put(null);
  await expect(found).toContainText('1');
  await page.evaluate(() => PID.Editor.closeFind());
  expect(await look()).toEqual({ y: 500, boxed: 1, snap: [false, false] });
  const zoom = () => page.evaluate(() => { PID.Editor.zoomFit(); return PID.Editor.view.zoom; });
  const near = await zoom();
  await page.evaluate(l => { PID.app.doc.add(PID.Model.text(-4000, -3000, 'far', { layer: l })); PID.app.doc.commit('far'); }, t.lid);
  expect(await zoom()).toBe(near);
  await set(page, t.lid, { visible: true });
  expect(await zoom()).toBeLessThan(near);
});

test('what gets hidden is let go: under the pointer, when it is put on a hidden layer, when its symbol changes', async ({ page }) => {
  const errors = collectErrors(page);
  await open(page);
  const hover = () => page.evaluate(() => document.querySelectorAll('.ov-hover > *').length), n = () => page.evaluate(() => PID.app.doc.items.length);
  const pump = await page.evaluate(() => {
    const d = PID.app.doc, p = d.components().find(i => i.tag === 'P-100'), out = PID.Symbols.portsWorld(p, d.symbolDef(p)).find(q => q.id === 'out');
    PID.Layers.close();
    const s = PID.Editor.worldToScreen(p.x, p.y);
    return { x: s.x, y: s.y, out: [out.x, out.y] };
  });
  await page.mouse.move(pump.x - 4, pump.y);
  await page.mouse.move(pump.x, pump.y);
  await expect.poll(hover).toBeGreaterThan(0);
  const all = await n();
  await set(page, 'process', { visible: false }); // the pointer rests where the pump was
  await expect.poll(hover).toBe(0);
  await drag(page, pump.out, [pump.out[0] + 60, pump.out[1] + 60]);
  expect(await n()).toBe(all); // no line from its outlet
  await undo(page);

  const id = await page.evaluate(() => {
    const lid = PID.Layers.addLayer('Own'), c = PID.app.doc.components().find(i => i.tag === 'P-101');
    PID.Layers.set(lid, { visible: false }, 'hide');
    PID.Editor.select([c.id]);
    return c.id;
  });
  await page.locator('#props').getByLabel('Layer', { exact: true }).selectOption({ label: 'Own' });
  await expect.poll(() => selection(page)).toEqual([]);
  expect(await page.evaluate(i => getComputedStyle(PID.Render.elementFor(i)).display, id)).toBe('none');

  // a custom symbol becomes an instrument: its items move to the hidden instrument layer
  await page.evaluate(() => PID.Layers.open());
  await set(page, 'instrument', { visible: false });
  const was = (await drawn(page, 'instrument')).n;
  const symbol = category => page.evaluate(c => PID.Symbols.registerCustom(Object.assign(PID.clone(PID.Symbols.get('pump.centrifugal')), { id: 'custom.probe', name: 'Probe', custom: true, category: c, equipment: false, instrument: false })), category);
  await symbol('Pumps');
  const probe = await page.evaluate(() => { const c = PID.app.doc.add(PID.Model.component('custom.probe', 900, 100, {})); PID.app.doc.commit('add'); PID.Editor.select([c.id]); return c.id; });
  expect(await selection(page)).toEqual([probe]);
  await symbol('Instruments');
  expect(await drawn(page, 'instrument')).toEqual({ n: was + 1, shown: 0 });
  expect(await selection(page)).toEqual([]);
  await expect(flag(page, 'instrument', 'count')).toHaveText(String(was + 1));
  expect(errors).toEqual([]);
});

test('of a mixed selection only what is not locked is moved, turned, deleted or gets another line type', async ({ page }) => {
  const t = await two(page), a = await at(page, t.a), b = await at(page, t.b);
  await set(page, t.lid, { locked: true });
  for (const key of ['ArrowRight', 'r', 'Delete']) {
    await select(page, [t.a, t.b]);
    await page.keyboard.press(key);
    await expect.poll(() => at(page, t.a), key).not.toEqual(a);
    expect(await at(page, t.b), key).toEqual(b);
    await page.evaluate(() => PID.app.doc.commit(''));
    await undo(page);
    await expect.poll(() => at(page, t.a), key).toEqual(a);
  }
  const lines = await page.evaluate(l => {
    const d = PID.app.doc, M = PID.Model, ids = [null, l].map((layer, i) => d.add(M.pipe([[200, 600 + 40 * i], [600, 600 + 40 * i]], 'process', { layer })).id);
    d.commit('lines');
    PID.Editor.setLineType(ids, 'utility');
    return ids;
  }, t.lid);
  expect(await page.evaluate(ids => ids.map(i => PID.app.doc.get(i).lineType), lines)).toEqual(['utility', 'process']);
  // a double click adds a bend to a line that is not locked only
  const twice = async y => { const s = await page.evaluate(v => PID.Editor.worldToScreen(400, v), y); await page.mouse.dblclick(s.x, s.y); await frame(page); };
  const bends = () => page.evaluate(ids => ids.map(i => PID.app.doc.get(i).points.length), lines);
  await page.evaluate(() => PID.Editor.clearSelection());
  await twice(640);
  expect(await bends()).toEqual([2, 2]);
  await twice(600);
  expect(await bends()).toEqual([3, 2]);
});

test('lines drawn by hand go on the layer for new items and do not connect to hidden ones; a fitting does not cut a locked line', async ({ page }) => {
  const t = await two(page);
  const port = (id, side) => page.evaluate(([i, s]) => { const d = PID.app.doc, c = d.get(i), q = PID.Symbols.portsWorld(c, d.symbolDef(c)).find(p => p.id === s); return [q.x, q.y]; }, [id, side]);
  const line = async () => {
    const [from, to] = [await port(t.a, 'out'), await port(t.b, 'in')];
    await page.evaluate(() => PID.Commands.run('tool.pipe'));
    const ps = await page.evaluate(q => q.map(p => PID.Editor.worldToScreen(p[0], p[1])), [from, to]);
    await page.mouse.click(ps[0].x, ps[0].y);
    await page.mouse.move(ps[1].x - 30, ps[1].y);
    await page.mouse.move(ps[1].x, ps[1].y);
    await frame(page);
    const marks = await page.evaluate(([x, y]) => Array.from(document.querySelectorAll('.pp-port')).filter(c => Math.hypot(c.getAttribute('cx') - x, c.getAttribute('cy') - y) < 1).length > 0, to);
    await page.mouse.dblclick(ps[1].x, ps[1].y);
    await page.keyboard.press('Escape');
    const [p] = await pipes(page);
    await page.evaluate(() => { PID.Editor.setTool('select'); const d = PID.app.doc; d.remove(d.pipes().map(q => q.id)); d.commit('remove'); });
    return p && [p.from && p.from.item, p.to && p.to.item, p.layer, marks];
  };
  await page.evaluate(l => { PID.LayerLib.active = l; }, t.lid);
  expect(await line()).toEqual([t.a, t.b, t.lid, true]);
  await set(page, t.lid, { visible: false });
  expect(await line()).toEqual([t.a, null, null, false]); // a hidden layer takes no new items either

  await page.evaluate(l => {
    PID.app.doc.add(PID.Model.pipe([[200, 700], [600, 700]], 'process', { layer: l }));
    PID.app.doc.commit('line');
    PID.Layers.set(l, { visible: true, locked: true }, 'lock');
  }, t.lid);
  const place = async () => {
    await page.evaluate(() => PID.Editor.startPlacing('valve.gate'));
    const s = await page.evaluate(() => PID.Editor.worldToScreen(400, 700));
    await page.mouse.move(s.x - 5, s.y);
    await page.mouse.move(s.x, s.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.press('Escape');
    return [await page.evaluate(() => PID.app.doc.components().length), (await pipes(page)).length];
  };
  expect(await place()).toEqual([3, 1]); // placed on top of it
  await undo(page);
  await set(page, t.lid, { locked: false, visible: false });
  expect(await place()).toEqual([3, 1]);
  await undo(page);
  await set(page, t.lid, { visible: true });
  expect(await place()).toEqual([3, 2]);
});

test('everything new goes on the layer for new items; the rest of a line that is cut stays on the layer of the line', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, lid = PID.Layers.addLayer('Phase 2'), out = {};
    PID.LayerLib.active = lid;
    const run = (name, command) => {
      const had = new Set(d.items.map(i => i.id));
      command();
      const list = d.items.filter(i => !had.has(i.id));
      out[name] = [list.some(i => i.layer === lid), list.filter(i => i.layer !== lid).map(i => i.type).join()]; // the second: what is not on it
    };
    run('template', () => PID.Templates.insert('cvStation', { target: '25-GL-102-S1' }));
    run('AI edit', () => PID.AIEdit.apply([{ op: 'relief', on: 'R-100', to: 'ATMOSPHERE' }]));
    run('AI bypass', () => PID.AIEdit.apply([{ op: 'bypass', around: 'FV-101', kind: 'globeValve' }])); // round a bend
    run('AI drawing', () => PID.AutoDraw.apply({ edits: [{ on: 'P-100', side: 'out', inline: [{ kind: 'gateValve' }] }] }, { mode: 'append' }));
    run('check', () => PID.Lint.fix(PID.Lint.run(d).filter(i => i.rule === 'cv.bypass' && d.get(i.items[0]).tag === 'PV-102').slice(0, 1)));
    run('stream table', () => PID.ProcData.insertStreamTable());
    run('stream numbers', () => { PID.ProcData.renumber({}); PID.ProcData.showFlags(true); });
    // both follow the colour of the layer on the screen as well
    PID.Layers.set(lid, { color: '#ff0000' }, 'red');
    out.colours = Array.from(document.querySelectorAll('#layer-items .block-streamtable, #layer-items .block-streamflag'), e => getComputedStyle(e).color).filter((c, i, a) => a.indexOf(c) === i);
    // the partner of a connector, on another sheet
    const c = d.addNew(PID.Model.component('conn.offpage.to', 1400, 1000)), here = d.data.sheets && d.data.sheets.active;
    d.commit('connector');
    PID.Commands.run('sheets.add');
    const other = d.data.sheets.active, first = d.data.sheets.list.find(s => s.id !== other).id;
    PID.Sheets.switchTo(here || first);
    const partner = PID.Sheets.createPartner(c.id, other);
    out.partner = d.data.sheets.list.find(s => s.id === other).items.find(i => i.id === partner).layer === lid;
    return out;
  });
  expect(r).toEqual({ template: [true, 'pipe,pipe,pipe'], 'AI edit': [true, ''], 'AI bypass': [true, ''], 'AI drawing': [true, 'pipe'], check: [true, 'pipe,pipe'],
    'stream table': [true, ''], 'stream numbers': [true, ''], colours: ['rgb(255, 0, 0)'], partner: true });
});

test('Esc and dragging back put the branches of a line back as well', async ({ page }) => {
  await openApp(page);
  await clear(page);
  const id = await page.evaluate(() => {
    const d = PID.app.doc, M = PID.Model, a = d.add(M.component('valve.gate', 300, 300, {})).id;
    const main = d.add(M.pipe([[320, 300], [600, 300], [600, 500]], 'process', { from: { item: a, port: 'out' } })).id;
    d.add(M.pipe([[600, 340], [800, 340]], 'process', { from: { item: main, port: 'tee' } })); // pushed down when the main line comes below it
    d.commit('test');
    PID.Editor.clearSelection();
    return main;
  });
  const was = await items(page), branch = async () => (await pipes(page))[1].points[0], undos = () => page.evaluate(() => PID.History.entries().length);
  const n = await undos();
  await drag(page, [300, 300], [300, 400], 'hold');
  expect(await branch()).toEqual([600, 400]);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await items(page)).toBe(was);
  await select(page, [id]);
  await frame(page);
  const handle = [460, 300]; // in the middle of the upper part
  expect(await page.evaluate(([x, y]) => Array.from(document.querySelectorAll('[data-handle^="s:"]')).filter(h => { const b = h.getBBox(); return Math.hypot(b.x + b.width / 2 - x, b.y + b.height / 2 - y) < 1; }).length, handle)).toBe(1);
  await drag(page, handle, [460, 400], 'hold');
  expect(await branch()).toEqual([600, 400]);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await items(page)).toBe(was);
  await select(page, [id]);
  await frame(page);
  await drag(page, handle, [460, 400], handle);
  expect(await items(page)).toBe(was);
  expect(await undos()).toBe(n); // nothing to undo
});

test('a command finishes what it draws on a locked layer, and says what the lock did not allow', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, base = PID.clone(d.toJSON()), out = {};
    for (const locked of [false, true]) {
      const run = (name, act) => {
        d.load(PID.clone(base), 'undo');
        PID.Layers.set('process', { locked }, 'lock');
        const old = new Map(d.items.map(i => [i.id, JSON.stringify([i.x, i.y, i.rot, i.from, i.to])])), text = act();
        const fresh = d.items.filter(i => !old.has(i.id)), kept = Array.from(old).every(([id, s]) => { const i = d.get(id); return i && JSON.stringify([i.x, i.y, i.rot, i.from, i.to]) === s; });
        (out[name] = out[name] || []).push({ made: fresh.map(i => i.symbol || i.type).sort().join(), held: fresh.filter(i => PID.isLocked(i, d)).length, n: fresh.length, kept, text });
      };
      const ai = op => () => { const x = PID.AIEdit.apply([op]); return x.errors.concat(x.warnings).join(' '); };
      run('bypass', ai({ op: 'bypass', around: 'PV-102', kind: 'globeValve' }));
      run('parallel', ai({ op: 'replaceWithParallel', tag: 'P-101', count: 2 }));
      run('fix', () => { PID.Lint.fix(PID.Lint.run(d, { rules: ['cv.bypass'] }).filter(i => i.items[0] === 'PV102')); return ''; });
    }
    return out;
  });
  const [bypass, parallel, fix] = [r.bypass, r.parallel, r.fix].map(x => x[1]);
  expect(r.bypass[0]).toMatchObject({ made: 'pipe,pipe,pipe,pipe,valve.gate,valve.gate,valve.globe', held: 0, text: '' });
  expect(bypass).toMatchObject({ made: 'pipe,pipe,valve.globe', kept: true, text: 'No upstream block valve at PV-102: the line is locked. No downstream block valve at PV-102: the line is locked.' });
  expect(fix).toMatchObject({ made: 'pipe,pipe,valve.globe', kept: true });
  expect(parallel).toMatchObject({ made: r.parallel[0].made, kept: true });
  expect(parallel.made).toContain('valve.check,valve.gate,valve.gate');
  for (const x of [bypass, parallel, fix]) expect(x.held).toBe(x.n); // the lock holds them from now on
});

test('a fix of the drawing check does not turn, push or move what is locked', async ({ page }) => {
  await openApp(page);
  const turned = await page.evaluate(() => {
    const d = PID.app.doc, lid = PID.Layers.addLayer('Existing'), lines = ['pO1', 'pO2'], look = () => JSON.stringify(lines.map(i => { const p = d.get(i); return [p.from, p.to, p.points]; }));
    PID.Pipes.reverse('pO2'); // drawn against the flow
    d.updateMany(lines.map(id => ({ id, patch: { layer: lid } })));
    d.commit('test');
    PID.Layers.set(lid, { locked: true }, 'lock');
    const was = look(), n = PID.Lint.fix(PID.Lint.run(d, { rules: ['cv.bypass'] }).filter(i => i.items[0] === 'PV102'));
    return { n, same: look() === was };
  });
  expect(turned).toEqual({ n: 1, same: true });

  // suction line - pump - short line - control valve - long line: a check valve fits only when the control valve moves on
  const checkValve = (what, locked) => page.evaluate(([w, l]) => {
    const d = PID.app.doc, M = PID.Model, W = (c, id) => PID.Symbols.portsWorld(c, d.symbolDef(c)).find(p => p.id === id);
    d.remove(d.items.map(i => i.id));
    const lid = PID.Layers.addLayer('Own'), on = k => (w === k ? lid : null);
    const pump = d.add(M.component('pump.centrifugal', 500, 500, { tag: 'P-1', layer: on('pump') })), out = W(pump, 'out'), inn = W(pump, 'in');
    const cv = d.add(M.component('valve.control', out.x + 40, out.y - 10, { tag: 'FV-1', locked: w === 'pump' })), i = W(cv, 'in'), o = W(cv, 'out');
    d.add(M.pipe([[inn.x - 260, inn.y], [inn.x, inn.y]], 'process', { to: { item: pump.id, port: 'in' } }));
    d.add(M.pipe([[out.x, out.y], [i.x, i.y]], 'process', { from: { item: pump.id, port: 'out' }, to: { item: cv.id, port: 'in' }, layer: on('line') }));
    d.add(M.pipe([[o.x, o.y], [o.x + 500, o.y]], 'process', { from: { item: cv.id, port: 'out' } }));
    d.commit('test');
    if (l) PID.Layers.set(lid, { locked: true }, 'lock');
    PID.Lint.fix(PID.Lint.run(d).filter(x => x.rule === 'pump.checkValve'));
    return [d.get(pump.id).x, d.get(cv.id).x];
  }, [what, locked]);
  for (const what of ['line', 'pump']) {
    expect(await checkValve(what, false), what).not.toEqual([500, 570]);
    expect(await checkValve(what, true), what).toEqual([500, 570]);
  }

  const outside = locked => page.evaluate(l => {
    const d = PID.app.doc, lid = PID.Layers.addLayer('Far');
    d.remove(d.items.map(i => i.id));
    const id = d.add(PID.Model.text(-300, 200, 'OUTSIDE', { layer: lid })).id;
    d.commit('test');
    PID.Layers.set(lid, { locked: l }, 'lock');
    PID.Lint.fix(PID.Lint.run(d, { rules: ['sheet.bounds'] }));
    return d.get(id).x;
  }, locked);
  expect(await outside(true)).toBe(-300);
  expect(await outside(false)).toBeGreaterThan(0);
});

test('a template says what it could not do and is not dropped into a hidden line', async ({ page }) => {
  await openApp(page);
  const line = await page.evaluate(() => {
    PID.Layers.set('process', { locked: true }, 'lock');
    const p = PID.app.doc.get('pG6'), was = JSON.stringify(p);
    PID.Templates.insert('feedback', { target: p.lineNo });
    return JSON.stringify(PID.app.doc.get('pG6')) === was;
  });
  expect(line).toBe(true);
  await expect(toast(page, 'inserted — No straight run of about')).toContainText('(locked pieces are not cut) — placed beside the line instead; connect it by hand. Undo with');
  // through an AI edit the same text arrives with the answer
  expect(await page.evaluate(() => PID.AIEdit.apply([{ op: 'template', id: 'feedback', target: '25-GL-102-S1' }]).warnings.join(' '))).toContain('(locked pieces are not cut)');

  const drop = visible => page.evaluate(async v => {
    const d = PID.app.doc;
    d.remove(d.items.map(i => i.id));
    const p = d.add(PID.Model.pipe([[200, 400], [900, 400]], 'process', { lineNo: 'L-1' }));
    d.commit('test');
    PID.Layers.set('process', { locked: false, visible: v }, 'show');
    PID.Editor.zoomFit();
    const tile = document.querySelector('[data-tpl="feedback"]'), svg = PID.Editor.svg, s = PID.Editor.worldToScreen(550, 402), dt = new DataTransfer();
    const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: s.x, clientY: s.y }));
    fire(tile, 'dragstart'); fire(svg, 'dragover'); fire(svg, 'drop'); fire(tile, 'dragend');
    await new Promise(r => setTimeout(r, 50));
    return [d.items.length > 1, d.get(p.id) ? d.get(p.id).points : 'cut'];
  }, visible);
  expect(await drop(false)).toEqual([true, [[200, 400], [900, 400]]]);
  const cut = await drop(true);
  expect(cut[0]).toBe(true);
  expect(cut[1]).not.toEqual([[200, 400], [900, 400]]);
});

test('Tidy up layout refuses when a line with its own lock would be left behind', async ({ page }) => {
  test.slow(); // the layout engine runs several times
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc;
    PID.AIEdit.apply([{ op: 'relief', on: 'R-100', to: 'ATMOSPHERE' }]);
    const lines = d.connectedPipes(d.items.find(i => i.tag === 'PSV-101').id).map(p => p.id), lock = locked => { d.updateMany(lines.map(id => ({ id, patch: { locked } }))); d.commit('lock'); };
    lock(true);
    const was = JSON.stringify(d.items), plan = PID.Tidy.plan(d), same = JSON.stringify(d.items) === was;
    lock(false);
    return { ok: plan.ok, errors: plan.errors.join(), same, free: PID.Tidy.plan(d).ok };
  });
  expect(r).toEqual({ ok: false, errors: expect.stringContaining('Locked items cannot be moved'), same: true, free: true });
});

test('Tidy up layout keeps stream data and numbers, and is one saved step also when a bypass stays as drawn', async ({ page }) => {
  test.slow(); // the layout engine runs several times
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, P = PID.ProcData, out = {}, start = d.toJSON();
    const flags = () => d.items.filter(i => i.kind === 'streamFlag'), runs = () => P.analyze(d, { fresh: true }).runs;
    const streams = () => JSON.stringify(runs().map(x => [x.no, d.get(x.pieces[0]).props.proc]).sort((a, b) => a[0] - b[0]));
    const onLine = () => flags().map(f => (P.analyze(d).runByPipe.get(f.props.pipe) || {}).no + (f.locked ? ' locked' : '')).sort();
    const loose = () => d.pipes().filter(p => [p.from, p.to].some((e, i) => {
      const c = e && e.port !== 'tee' && d.get(e.item), q = p.points[i ? p.points.length - 1 : 0], at = c && PID.Symbols.portsWorld(c, d.symbolDef(c)).find(x => x.id === e.port);
      return at && Math.hypot(at.x - q[0], at.y - q[1]) > 1;
    })).length;
    const tidy = around => {
      PID.AIEdit.apply([{ op: 'bypass', around, kind: 'globeValve' }]);
      const n = PID.History.entries().length, was = JSON.stringify(d.items), done = PID.Tidy.apply(PID.Tidy.plan(d)), r = { kept: done.bypassKept.length, steps: PID.History.entries().length - n, moved: JSON.stringify(d.items) !== was, loose: loose() };
      PID.Commands.run('edit.undo');
      return Object.assign(r, { undone: JSON.stringify(d.items) === was });
    };
    out.stays = tidy('AV-104B'); // no room to draw this bypass again
    d.load(start, 'open');
    out.redrawn = tidy('AV-104A'); // two of its bubbles move one after the other
    d.load(start, 'open');
    PID.AIEdit.apply([{ op: 'bypass', around: 'AV-104B', kind: 'globeValve' }]);
    P.renumber({});
    P.showFlags(true);
    P.setStream(runs()[0].pieces[0], { flow: 1234, T: 45 });
    d.update(flags()[0].id, { locked: true });
    d.commit('lock');
    PID.Layers.set('annotation', { locked: true }, 'lock');
    const was = [streams(), onLine()], ids = flags().map(f => f.id).sort();
    const real = PID.UI.toast;
    out.said = [];
    PID.UI.toast = m => { out.said.push(m); };
    const kept = PID.Tidy.apply(PID.Tidy.plan(d)).bypassKept.length;
    PID.UI.toast = real;
    out.streams = [kept, streams() === was[0], onLine().join() === was[1].join(), flags().map(f => f.id).sort().join() === ids.join(), ids.length, was[0].includes('1234'), was[1].filter(x => /locked/.test(x)).length];
    return out;
  });
  expect(r).toEqual({
    stays: { kept: 1, steps: 1, moved: true, loose: 0, undone: true }, redrawn: { kept: 0, steps: 1, moved: true, loose: 0, undone: true },
    streams: [1, true, true, true, 14, true, 1], said: [], // the numbers are not new items on a locked layer
  });
});

test('what a lock keeps from being done is said', async ({ page }) => {
  await openApp(page);
  // the drawing check: one of three loose ends can be joined, then none
  await page.evaluate(() => {
    const d = PID.app.doc;
    d.update('pH2', { to: null });
    d.update('pS6', { to: null });
    d.commit('loose');
    PID.Layers.set('process', { locked: true }, 'lock');
    PID.Lint.open();
  });
  const all = page.locator('#check-panel .lint-fixall');
  await all.click();
  await expect(toast(page, 'Fixed 1 issue — one undo step (Ctrl+Z). 2 left: there is no room, or a line or item is locked.')).toBeVisible();
  await all.click();
  await expect(toast(page, '2 issues could not be fixed: there is no room, or a line or item is locked.')).toBeVisible();
  // a valve placed on a locked line, and one deleted out of it
  await page.evaluate(() => { PID.Editor.fitBox({ x: 480, y: 80, w: 400, h: 200 }); PID.Editor.setTool('place', { symbol: 'valve.gate' }); });
  const p = await page.evaluate(() => { const pts = PID.app.doc.get('pG6').points, s = PID.Editor.worldToScreen((pts[0][0] + pts[1][0]) / 2, pts[0][1]); return [s.x, s.y]; });
  await page.mouse.move(...p);
  await page.mouse.click(...p);
  await expect(toast(page, /The line here is locked, so HV-\d+ is not connected to it/)).toBeVisible();
  await page.evaluate(() => { PID.Layers.set('process', { locked: false }, 'unlock'); const d = PID.app.doc; d.updateMany(['pG5', 'pG6'].map(id => ({ id, patch: { locked: true } }))); d.commit('lock'); PID.Editor.select(['HV104']); PID.Commands.run('edit.delete'); });
  await expect(toast(page, 'The line of HV-104 is locked: its two ends stay open.')).toBeVisible();
  // templates and AI edits
  const r = await page.evaluate(() => {
    const said = [], real = PID.UI.toast;
    PID.UI.toast = (m, o) => { said.push(m); return real(m, o); };
    PID.Templates.insert('pumpStation', { target: 'P-100' });
    PID.UI.toast = real;
    const ai = PID.AIEdit.apply([{ op: 'checkFix', rule: 'cv.bypass', items: ['FV-101'] }]);
    PID.Layers.set('process', { locked: true }, 'lock');
    const beside = PID.Templates.insert('feedback', { target: 'R-100', quiet: true });
    return { pump: said.join(' '), ai: ai.warnings.join(' '), beside: beside.warnings.join(' ') };
  });
  expect(r.pump).toMatch(/inserted — 2 of 3 parts left out: No free straight run for a y-strainer/); // its discharge line is locked as well
  expect(r.ai).toContain('Only partly fixed: FV-101 has no block valves. Add the rest by hand.');
  expect(r.beside).toContain('(locked pieces are not cut) — placed beside R-100 instead; connect it by hand.');
});

test('locked stream numbers stay where they are', async ({ page }) => {
  await openApp(page);
  const flags = () => page.evaluate(() => PID.app.doc.items.filter(i => i.kind === 'streamFlag').map(i => [i.id, i.x, i.y]));
  const id = await page.evaluate(() => {
    const d = PID.app.doc;
    PID.ProcData.renumber({});
    PID.ProcData.showFlags(true);
    const f = d.items.find(i => i.kind === 'streamFlag').id;
    d.update(f, { x: 25, y: -30 });
    d.commit('move');
    PID.Layers.set('annotation', { locked: true }, 'lock');
    PID.Editor.select([f]);
    return f;
  });
  const was = await flags(), reset = page.locator('#props').getByRole('button', { name: 'Reset position' });
  expect(was).toContainEqual([id, 25, -30]);
  await reset.click();
  await expect(toast(page, 'The flag is locked')).toBeVisible();
  await page.evaluate(() => PID.Commands.run('proc.streamFlags'));
  await expect(toast(page, 'The stream numbers are locked')).toBeVisible();
  expect(await flags()).toEqual(was);
  await set(page, 'annotation', { locked: false });
  await reset.click();
  expect(await flags()).toContainEqual([id, 0, 0]);
  await page.evaluate(() => PID.Commands.run('proc.streamFlags'));
  expect(await flags()).toEqual([]);
});
