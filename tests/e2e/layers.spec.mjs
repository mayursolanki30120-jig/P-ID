// Layers: panel, canvas, pictures and overlays, export and DXF (ROADMAP B4, I2). Editing: layers-edit.spec.mjs.
import { test, expect } from '@playwright/test';
import { openApp, collectErrors } from './app.mjs';
import { panel, flag, open, undo, set, drawn, exported, pump, has, toast, clear, drag, frame } from './layers.mjs';

test('hiding a layer hides, unselects and leaves out its items; undo brings them back', async ({ page }) => {
  const errors = collectErrors(page);
  await open(page);
  const all = await drawn(page, 'instrument');
  expect(all.n).toBeGreaterThan(3);
  await flag(page, 'instrument', 'count').click();
  expect(await page.evaluate(() => PID.Editor.selection.length)).toBe(all.n);
  await flag(page, 'instrument', 'visible').click();
  expect(await drawn(page, 'instrument')).toEqual({ n: all.n, shown: 0 });
  expect(await page.evaluate(() => PID.Editor.selection.length)).toBe(0);
  await page.evaluate(() => PID.Editor.selectAll());
  expect(await page.evaluate(() => PID.Editor.selection.length)).toBe(await page.evaluate(n => PID.app.doc.items.length - n, all.n));
  expect(await exported(page, 'instrument')).toBe(0);
  expect(await exported(page, 'process')).toBeGreaterThan(0);
  expect(await page.evaluate(() => PID.Lint.run(PID.app.doc).filter(i => i.rule === 'layer.output').map(i => i.message))).toEqual([expect.stringContaining('“Instruments” is hidden')]);
  await undo(page);
  expect((await drawn(page, 'instrument')).shown).toBe(all.n);
  await expect(flag(page, 'instrument', 'visible')).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('a layer that does not print stays on the sheet', async ({ page }) => {
  await open(page);
  const { n } = await drawn(page, 'instrument');
  expect(await exported(page, 'instrument')).toBe(n);
  await flag(page, 'instrument', 'print').click();
  expect((await drawn(page, 'instrument')).shown).toBe(n);
  expect(await exported(page, 'instrument')).toBe(0);
  const html = await page.evaluate(() => PID.Export.printHTML(PID.app.doc));
  expect(html).not.toContain('item-pipe lt-electric');
  await panel(page).locator('[data-key="all"]').click();
  expect(await exported(page, 'instrument')).toBe(n);
});

test('a locked layer cannot be deleted or dragged, and lines still follow', async ({ page }) => {
  await open(page);
  const id = await pump(page);
  await flag(page, 'process', 'locked').click();
  await page.evaluate(() => PID.Layers.close());
  await page.evaluate(i => { PID.Editor.select([i]); PID.Commands.run('edit.delete'); }, id);
  expect(await page.evaluate(i => PID.app.doc.has(i), id)).toBe(true);
  const pos = () => page.evaluate(i => { const p = PID.app.doc.get(i); return [p.x, p.y]; }, id);
  const p0 = await pos();
  await drag(page, p0, [p0[0] + 60, p0[1] + 60]);
  expect(await pos()).toEqual(p0);
  // the pump is free again, its lines are on a locked layer of their own
  const lines = await page.evaluate(i => {
    const d = PID.app.doc, lid = PID.Layers.addLayer('Lines'), ids = d.connectedPipes(i).map(p => p.id);
    PID.Layers.set('process', { locked: false }, 'unlock');
    d.updateMany(ids.map(id => ({ id, patch: { layer: lid } })));
    PID.Layers.set(lid, { locked: true }, 'lock');
    return ids.filter(id => PID.isLocked(d.get(id), d)).length;
  }, id);
  expect(lines).toBeGreaterThan(1);
  await drag(page, p0, [p0[0] + 60, p0[1] + 60]);
  expect(await pos()).not.toEqual(p0);
  expect(await page.evaluate(i => { // every line end is still on its port
    const d = PID.app.doc, c = d.get(i), ports = PID.Symbols.portsWorld(c, d.symbolDef(c));
    return d.connectedPipes(i).filter(p => {
      const start = p.from && p.from.item === i, at = p.points[start ? 0 : p.points.length - 1], port = ports.find(q => q.id === (start ? p.from.port : p.to.port));
      return port && Math.hypot(port.x - at[0], port.y - at[1]) < 1;
    }).length;
  }, id)).toBe(lines);
});

test('Properties does not move or delete what its layer locks', async ({ page }) => {
  await open(page);
  const id = await pump(page), props = page.locator('#props'), x = props.getByLabel('X position');
  await flag(page, 'process', 'locked').click();
  await page.evaluate(i => PID.Editor.select([i]), id);
  await expect(x).toBeDisabled();
  await expect(props.getByText('Its layer is locked')).toBeVisible();
  await props.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(toast(page, 'Locked items cannot be deleted')).toBeVisible();
  expect(await has(page, id)).toBe(true);
  await flag(page, 'process', 'locked').click();
  await expect(x).toBeEnabled();
  await expect(props.getByText('Its layer is locked')).toBeHidden();
});

test('deleting a valve leaves lines on a locked layer as they are', async ({ page }) => {
  await openApp(page);
  await clear(page);
  const run = locked => page.evaluate(lock => {
    const d = PID.app.doc, M = PID.Model;
    d.remove(d.items.map(i => i.id));
    const p = d.add(M.pipe([[200, 300], [600, 300]], 'process', {})), v = d.add(M.component('valve.gate', 400, 300, { tag: 'HV-1' }));
    const cut = PID.Pipes.insertInline(v.id, { pipeId: p.id, seg: 0, x: 400, y: 300 }), lid = PID.Layers.addLayer('Existing');
    d.updateMany([cut.pipe1, cut.pipe2].map(id => ({ id, patch: { layer: lid } })));
    PID.Layers.set(lid, { locked: lock }, 'lock');
    PID.Editor.select([v.id]);
    PID.Commands.run('edit.delete');
    return { valve: d.has(v.id), lines: d.pipes().map(q => q.points.map(pt => pt[0])) };
  }, locked);
  expect(await run(false)).toEqual({ valve: false, lines: [[200, 600]] }); // the line is joined again
  const kept = await run(true);
  expect(kept.valve).toBe(false);
  expect(kept.lines.length).toBe(2);
  expect(kept.lines[0][0]).toBe(200);
  expect(kept.lines[1][1]).toBe(600);
});

test('nothing snaps or connects to a line on a hidden layer', async ({ page }) => {
  await openApp(page);
  await clear(page);
  const ids = await page.evaluate(() => {
    const d = PID.app.doc, M = PID.Model;
    const v = d.add(M.component('valve.gate', 400, 300, { tag: 'HV-1' })), u = d.add(M.pipe([[600, 303], [760, 303]], 'utility', {}));
    d.commit('test');
    PID.Editor.clearSelection();
    PID.Editor.zoomFit();
    return { v: v.id, u: u.id };
  });
  const after = () => page.evaluate(i => { const d = PID.app.doc, v = d.get(i.v), u = d.get(i.u); return { y: v.y, end: u.from && u.from.item === i.v }; }, ids);
  await drag(page, [400, 300], [579, 302]);
  expect(await after()).toEqual({ y: 303, end: true }); // shown: snaps to the line end and is connected
  await undo(page);
  await page.evaluate(() => PID.Layers.set('utility', { visible: false }, 'hide'));
  await drag(page, [400, 300], [579, 302]);
  expect(await after()).toEqual({ y: 300, end: null });
});

test('Tidy up layout refuses locked items and keeps every layer and signal type', async ({ page }) => {
  test.slow(); // the layout engine runs several times
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, lid = PID.Layers.addLayer('Plant'), at = () => d.items.map(i => [i.id, i.x, i.y, i.points]), air = () => d.pipes().filter(p => p.lineType === 'pneumatic').length, was = air();
    d.updateMany(d.items.map(i => ({ id: i.id, patch: { layer: lid } })));
    PID.Layers.set(lid, { locked: true }, 'lock');
    const before = JSON.stringify(at()), refused = PID.Tidy.plan(d), same = JSON.stringify(at()) === before;
    PID.Layers.set(lid, { locked: false }, 'unlock');
    const plan = PID.Tidy.plan(d), done = PID.Tidy.apply(plan);
    return { refused: refused.ok, errors: refused.errors, same, done: plan.ok && done.ok, moved: JSON.stringify(at()) !== before, off: d.items.filter(i => i.layer !== lid).map(i => i.symbol || i.lineType || i.type), was, air: air() };
  });
  expect(r.air).toBe(r.was);
  expect(r.refused).toBe(false);
  expect(r.errors.join()).toContain('Locked items cannot be moved');
  expect(r.same).toBe(true);
  expect([r.done, r.moved]).toEqual([true, true]);
  expect(r.off).toEqual([]);
});

test('AI edits do not touch locked items; a line that is cut keeps its layer', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, out = {};
    const run = (name, op) => { const was = JSON.stringify(d.items), res = PID.AIEdit.apply([op]); out[name] = { ok: !!res.applied, same: JSON.stringify(d.items) === was, text: res.errors.concat(res.warnings).join(' ') }; };
    const line = '25-GL-102-S1';
    PID.Layers.set('process', { locked: true }, 'lock');
    run('line', { op: 'remove', lineNo: line });
    run('pump', { op: 'remove', tag: 'P-100' });
    run('insert', { op: 'insertInline', on: line, kind: 'gateValve' });
    run('rename', { op: 'rename', tag: 'P-100', to: 'P-109' }); // data can be edited
    PID.Layers.set('process', { locked: false }, 'unlock');
    // the target line of a move, on an own locked layer
    const lid = PID.Layers.addLayer('Existing');
    d.updateMany(d.pipes().map(p => ({ id: p.id, patch: { layer: lid } })));
    PID.Layers.set(lid, { locked: true }, 'lock');
    run('target', { op: 'reconnect', tag: 'P-101', after: 'R-100' });
    PID.Layers.set(lid, { locked: false }, 'unlock');
    const had = new Set(d.items.map(i => i.id));
    run('move', { op: 'reconnect', tag: 'P-101', after: 'R-100' });
    out.added = d.items.filter(i => !had.has(i.id)).map(i => [i.type, i.layer === lid]);
    return out;
  });
  for (const k of ['line', 'pump', 'insert', 'target']) expect(r[k], k).toMatchObject({ ok: false, same: true, text: expect.stringContaining('locked') });
  expect(r.rename).toMatchObject({ ok: true, same: false });
  expect(r.move).toMatchObject({ ok: true, same: false });
  expect(r.added).toEqual([['pipe', true]]);
});

test('AutoDraw and the drawing check do not reshape a locked line', async ({ page }) => {
  await openApp(page);
  await clear(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, M = PID.Model, out = {};
    const t = d.add(M.component('valve.gate', 200, 300, { tag: 'HV-1' })), v = d.add(M.component('valve.gate', 700, 300, { tag: 'HV-2' }));
    const right = c => PID.Symbols.portsWorld(c, d.symbolDef(c)).reduce((a, b) => (b.x > a.x ? b : a)), left = c => PID.Symbols.portsWorld(c, d.symbolDef(c)).reduce((a, b) => (b.x < a.x ? b : a));
    const a = right(t), b = left(v);
    const p = d.add(M.pipe([[a.x, a.y], [b.x, b.y]], 'process', { lineNo: 'L-1', from: { item: t.id, port: a.id }, to: null }));
    d.commit('test');
    const lid = PID.Layers.addLayer('Existing');
    d.update(p.id, { layer: lid });
    const issue = () => PID.Lint.run(d).filter(i => i.rule === 'pipe.dangling' && i.fixable);
    for (const locked of [true, false]) {
      PID.Layers.set(lid, { locked }, 'lock');
      const was = JSON.stringify(d.items), k = locked ? 'locked' : 'free', n = issue().length;
      PID.Lint.fix(issue());
      const end = JSON.stringify(d.items) !== was;
      const res = PID.AutoDraw.apply({ edits: [{ on: 'HV-1', side: 'out', inline: [{ kind: 'gateValve' }] }] }, { mode: 'append' });
      out[k] = { n, end, lines: d.pipes().map(q => q.layer === lid), text: (res.warnings || []).concat(res.errors || []).join(' ') };
    }
    return out;
  });
  expect(r.locked).toMatchObject({ n: 1, end: false, lines: [true], text: expect.stringContaining('it is locked') });
  expect(r.free).toMatchObject({ n: 1, end: true, lines: [true, true] });
});

test('deleting a library symbol keeps the locked components that use it', async ({ page }) => {
  await openApp(page);
  await clear(page);
  const ids = await page.evaluate(() => {
    const d = PID.app.doc, M = PID.Model;
    PID.Symbols.registerCustom(Object.assign(PID.clone(PID.Symbols.get('valve.gate')), { id: 'custom.mine', name: 'My valve', custom: true }));
    const [a, b] = [200, 400].map(x => d.add(M.component('custom.mine', x, 300, {})).id);
    d.update(a, { locked: true });
    d.commit('test');
    return { a, b };
  });
  await page.locator('.pal-tile[data-sym="custom.mine"]').first().focus();
  await page.keyboard.press('Delete');
  await page.getByText('Also remove the component from this drawing (1 locked stays)').click();
  await page.locator('.modal').getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => has(page, ids.b)).toBe(false);
  expect(await page.evaluate(i => { const d = PID.app.doc, c = d.get(i); return c && [d.symbolDef(c).name, !!PID.Symbols.get('custom.mine')]; }, ids.a)).toEqual(['My valve', false]);
});

test('a copy from a locked layer of your own can be edited; new items on a locked or hidden layer are announced once', async ({ page }) => {
  await openApp(page);
  await clear(page);
  const copy = await page.evaluate(() => {
    const d = PID.app.doc, lid = PID.Layers.addLayer('Existing');
    const v = d.add(PID.Model.component('valve.gate', 400, 300, { layer: lid }));
    PID.Layers.set(lid, { locked: true }, 'lock');
    PID.Editor.select([v.id]);
    PID.Commands.run('edit.duplicate');
    const c = d.get(PID.Editor.selection[0]);
    return { other: c.id !== v.id, layer: c.layer || null, locked: PID.isLocked(c, d) };
  });
  expect(copy).toEqual({ other: true, layer: null, locked: false });
  // pasted into another project it goes on the layer with the same name there, if there is one
  const pasted = await page.evaluate(() => {
    const d = PID.app.doc, old = PID.LayerLib.rules(d).list[0].id, paste = () => { PID.Commands.run('edit.paste'); return d.get(PID.Editor.selection[0]).layer || null; };
    PID.Layers.set(old, { locked: false }, 'unlock');
    PID.Editor.select([d.items.find(i => i.layer === old).id]);
    PID.Commands.run('edit.copy');
    PID.Layers.removeLayer(old);
    const lid = PID.Layers.addLayer('Existing'), named = paste() === lid;
    PID.Layers.removeLayer(lid);
    return [named, paste()];
  });
  expect(pasted).toEqual([true, null]);
  // the automatic layer is locked: said once, not once per item
  await page.evaluate(() => { PID.Layers.set('process', { locked: true }, 'lock'); for (let i = 0; i < 8; i++) { PID.app.doc.add(PID.Model.component('valve.gate', 200 + 60 * i, 500, {})); PID.app.doc.commit('add'); } });
  await expect(toast(page, 'on a locked layer and cannot be moved')).toHaveCount(1);
  await toast(page, 'on a locked layer').getByRole('button', { name: 'Layers…' }).click();
  await expect(panel(page)).toBeVisible();
});

test('a flow element placed in a line is on the layer of the line: no message with hidden instruments', async ({ page }) => {
  await openApp(page);
  await clear(page);
  await page.evaluate(() => {
    const d = PID.app.doc;
    d.add(PID.Model.pipe([[200, 300], [600, 300]], 'process', {})); d.commit('test');
    PID.Layers.set('instrument', { visible: false }, 'hide');
    PID.Editor.zoomFit();
    PID.Editor.startPlacing('elem.orifice');
  });
  const at = await page.evaluate(() => PID.Editor.worldToScreen(400, 300));
  await page.mouse.move(at.x - 5, at.y); await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.up();
  await expect.poll(() => page.evaluate(() => PID.app.doc.pipes().length)).toBe(2);
  expect((await drawn(page, 'instrument')).n).toBe(0);
  expect(await toast(page, 'hidden layer').count()).toBe(0);
  // a bubble does land on the hidden layer, and a jump to it says so
  const id = await page.evaluate(() => { const b = PID.app.doc.add(PID.Model.component('inst.field', 400, 450, { props: { fn: 'PI', loop: '9' } })); PID.app.doc.commit('add'); return b.id; });
  const told = async () => {
    await expect(toast(page, 'Some of the new items are on a hidden layer')).toHaveCount(1);
    await toast(page, 'Some of the new items').locator('.toast-close').click();
    await expect(toast(page, 'Some of the new items')).toHaveCount(0);
  };
  await told();
  // also when a later part of the step is taken back
  await page.evaluate(() => {
    const d = PID.app.doc;
    d.add(PID.Model.component('inst.field', 500, 450, { props: { fn: 'PI', loop: '10' } }));
    const back = d.mark();
    d.add(PID.Model.text(300, 450, 'try'));
    back();
    d.commit('add');
  });
  await told();
  await page.evaluate(i => PID.Editor.select([i]), id);
  await expect(toast(page, 'That is on a hidden layer')).toHaveCount(1);
  expect(await page.evaluate(() => PID.Editor.selection)).toEqual([]);
});

test('Properties names the automatic layer of the selected item', async ({ page }) => {
  await openApp(page);
  const auto = page.locator('#props').getByLabel('Layer', { exact: true }).locator('option').first();
  const id = await page.evaluate(() => { const p = PID.app.doc.pipes().find(q => q.lineType === 'process'); PID.Editor.select([p.id]); return p.id; });
  await expect(auto).toHaveText('Automatic (Process)');
  await page.evaluate(i => { PID.app.doc.update(i, { lineType: 'electric' }); PID.app.doc.commit('type'); }, id);
  await expect(auto).toHaveText('Automatic (Instruments)');
  await page.evaluate(() => PID.Editor.select([PID.app.doc.components().find(c => /^P-/.test(c.tag)).id]));
  await expect(auto).toHaveText('Automatic (Process)');
  // the stream table has a layer too
  await page.evaluate(() => PID.Commands.run('proc.streamTable'));
  await expect(auto).toHaveText('Automatic (Annotation)');
});

test('a click right after typing a layer name is not lost', async ({ page }) => {
  await open(page);
  await panel(page).locator('[data-key="add"]').click();
  await page.keyboard.type('Phase 2');
  const lid = await page.evaluate(() => PID.LayerLib.rules(PID.app.doc).list[0].id);
  const b = await flag(page, lid, 'locked').boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
  expect(await page.evaluate(() => { const l = PID.LayerLib.rules(PID.app.doc).list[0]; return [l.name, l.locked]; })).toEqual(['Phase 2', true]);
  // a name that is being typed stays when the drawing changes, and the focus goes on when its button goes
  await flag(page, lid, 'name').fill('Phase 3');
  await set(page, lid, { color: '#ff0000' });
  await expect(flag(page, lid, 'nocolor')).toBeVisible();
  await expect(flag(page, lid, 'name')).toHaveValue('Phase 3');
  await flag(page, lid, 'nocolor').press('Enter');
  await expect(flag(page, lid, 'nocolor')).toBeHidden();
  await expect(flag(page, lid, 'color')).toBeFocused();
  // the layer is deleted while its row has the focus: the panel keeps it
  await flag(page, lid, 'del').click();
  await expect(panel(page).locator('[data-key="add"]')).toBeFocused();
});

test('a double click on a bin deletes one layer, "Show all" needs something to show, arrow keys in the panel move nothing', async ({ page }) => {
  await open(page);
  const names = () => page.evaluate(() => PID.LayerLib.rules(PID.app.doc).list.map(l => l.name));
  const can = name => page.evaluate(n => PID.Commands.isEnabled(n), name);
  const lids = await page.evaluate(() => ['A', 'B'].map(n => PID.Layers.addLayer(n)));
  const bin = flag(page, lids[0], 'del');
  await expect(flag(page, lids[1], 'del')).toBeVisible();
  const b = await bin.boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(bin).toHaveCount(0); // the bin of B is under the pointer now
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  expect(await names()).toEqual(['B']);

  await undo(page);
  expect(await names()).toEqual(['A', 'B']);
  expect(await can('view.showAllLayers')).toBe(false);
  expect(await page.evaluate(() => PID.Layers.showAll())).toBe(false);
  expect(await can('edit.redo')).toBe(true); // no empty step took it away
  await flag(page, 'process', 'print').click();
  await page.evaluate(() => PID.Commands.run('view.showAllLayers'));
  await expect(flag(page, 'process', 'print')).toHaveAttribute('aria-pressed', 'true');

  const id = await pump(page), x = () => page.evaluate(i => PID.app.doc.get(i).x, id), was = await x();
  await page.evaluate(i => PID.Editor.select([i]), id);
  await panel(page).locator('[data-key="add"]').press('ArrowRight');
  expect(await x()).toBe(was);
  await page.evaluate(() => PID.Editor.focus());
  await page.keyboard.press('ArrowRight');
  await expect.poll(x).toBeGreaterThan(was);
});

test('from the 3D view the message about a hidden layer and Alt+L lead back to the drawing; the simulation keeps its place', async ({ page }) => {
  await openApp(page);
  await set(page, 'process', { visible: false });
  const in3D = on => page.evaluate(v => { if (v) PID.View3D.show(); return PID.View3D.isActive(); }, on);
  expect(await in3D(true)).toBe(true);
  await page.evaluate(() => PID.Editor.select([PID.app.doc.components().find(c => c.tag === 'R-100').id])); // what a click there does
  await toast(page, 'Show the layer to select it').getByRole('button', { name: 'Layers…' }).click();
  await expect(panel(page)).toBeVisible();
  expect(await in3D(false)).toBe(false);
  await in3D(true);
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press('Alt+l');
  await expect(panel(page)).toBeVisible();
  expect(await in3D(false)).toBe(false);
  await page.evaluate(() => { PID.Sim.start(); PID.Sim.pause(); });
  expect(await page.evaluate(() => PID.Commands.isEnabled('view.layers'))).toBe(false);
  await page.evaluate(() => PID.Editor.select([PID.app.doc.components().find(c => c.tag === 'R-100').id]));
  await expect(toast(page, 'Show the layer to see it')).toBeVisible();
  await expect(toast(page, 'Show the layer to see it').getByRole('button', { name: 'Layers…' })).toHaveCount(0);
});

test('what is left out of the output is said, not measured and not explained in the legend', async ({ page }) => {
  await open(page);
  const cards = () => page.locator('.sht-card-pic').first().locator('.item').count();
  const nav = async () => { await page.evaluate(() => PID.Commands.run('sheets.navigator')); await expect(page.locator('.sht-card-pic').first()).toBeVisible(); const n = await cards(); await page.keyboard.press('Escape'); await expect(page.locator('.sht-card-pic')).toHaveCount(0); return n; };
  const crop = () => page.evaluate(() => { const a = PID.Export.buildSVG(PID.app.doc, { area: 'drawing' }).area; return [a.x, a.y, a.w, a.h].map(Math.round); });
  const sheet = page.locator('#layer-sheet');
  await expect(sheet).toContainText('ELECTRIC SIGNAL');
  await expect(sheet).toContainText('F-100');
  const all = await nav(), area = await crop(), hidden = (await drawn(page, 'instrument')).n;
  await flag(page, 'instrument', 'visible').click();
  expect(await nav()).toBe(all - hidden);
  const lid = await page.evaluate(() => {
    const d = PID.app.doc, id = PID.Layers.addLayer('Phase 2');
    d.add(PID.Model.text(-1500, -900, 'far away', { layer: id }));
    d.update(d.components().find(c => c.tag === 'F-100').id, { layer: id });
    d.commit('test');
    return id;
  });
  expect((await crop())[0]).toBeLessThan(-1400);
  await flag(page, lid, 'print').click();
  await expect(sheet).not.toContainText('ELECTRIC SIGNAL');
  await expect(sheet).not.toContainText('F-100');
  expect(await nav()).toBe(all - hidden + 1); // pictures inside the app: what the screen shows, printed or not
  const cut = await crop();
  expect(cut[0]).toBeGreaterThanOrEqual(area[0]);
  await page.evaluate(() => { PID.Commands.run('file.exportPNG'); });
  await page.locator('.modal-export').getByText('Drawing only').click();
  await expect(page.locator('.xp-dim').first()).toHaveText(`${cut[2]} × ${cut[3]}`);
  await page.locator('.modal-export').getByRole('button', { name: 'Cancel' }).click();
  await page.evaluate(() => { PID.Commands.run('exchange.exportDXF'); });
  await expect(page.locator('.xch-modal .xch-notes-warn')).toContainText(`${hidden + 2} item(s) on layers that are hidden or do not print were left out`);
  for (const command of ['exchange.exportDEXPI', 'exchange.export3D']) { // these files hold everything
    await page.keyboard.press('Escape');
    await expect(page.locator('.xch-modal')).toHaveCount(0);
    await page.evaluate(c => { PID.Commands.run(c); }, command);
    await expect(page.locator('.xch-modal')).toContainText('Layers that are hidden or do not print are exported like all others');
  }
  await page.keyboard.press('Escape');
  await page.evaluate(() => { PID.Commands.run('view.showAllLayers'); PID.Commands.run('exchange.exportDEXPI'); });
  await expect(page.locator('.xch-modal')).toContainText('DEXPI');
  await expect(page.locator('.xch-modal')).not.toContainText('exported like all others');
});

test('line numbers keep their place on paper, and hidden texts do not push them away', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, lines = d.pipes().filter(p => p.lineNo && p.showLabel !== false).map(p => p.id);
    const read = root => lines.map(id => { const t = root(id).querySelector('text.label'); return t && [t.getAttribute('x'), t.getAttribute('y'), t.getAttribute('transform')].join(); });
    const screen = () => read(id => PID.Render.elementFor(id));
    const paper = () => { const svg = PID.Export.buildSVG(d).svg; return read(id => svg.querySelector(`.item[data-id="${id}"]`)); };
    const free = screen(), lid = PID.Layers.addLayer('Notes');
    d.add(lines.map(id => { const t = PID.Render.elementFor(id).querySelector('text.label').getBBox(); return PID.Model.text(t.x, t.y + t.height, 'IN THE WAY', { layer: lid }); }));
    d.commit('test');
    const pushed = screen();
    PID.Layers.set(lid, { print: false }, 'no print');
    const print = [screen(), paper()];
    PID.Layers.set(lid, { visible: false }, 'hide');
    return { n: lines.length, free, pushed, print, hidden: [screen(), paper()] };
  });
  expect(r.n).toBeGreaterThan(3);
  expect(r.free).not.toContain(null);
  expect(r.pushed).not.toEqual(r.free); // the texts are in the way
  expect(r.print).toEqual([r.pushed, r.pushed]);
  expect(r.hidden).toEqual([r.free, r.free]);
  await clear(page);
  const two = await page.evaluate(() => {
    const d = PID.app.doc, lid = PID.Layers.addLayer('Own'), [a, b] = [lid, null].map((layer, i) => d.add(PID.Model.pipe([[300, 400], [700, 400]], 'process', { lineNo: `LINE-${i}`, layer })).id);
    d.commit('test');
    const at = () => PID.Render.elementFor(b).querySelector('text.label').outerHTML, both = at();
    PID.Layers.set(lid, { visible: false }, 'hide');
    const hidden = at();
    d.remove([a]);
    d.commit('alone');
    return { both, hidden, alone: at() };
  });
  expect(two.both).not.toBe(two.alone);
  expect(two.hidden).toBe(two.alone);
});

test('pictures inside the app show what the screen shows, the output only what prints', async ({ page }) => {
  test.slow(); // the layout engine runs several times
  await openApp(page);
  const all = await page.evaluate(() => PID.app.doc.items.length), { n } = await drawn(page, 'instrument');
  const picture = selector => expect.poll(() => page.evaluate(s => { const p = Array.from(document.querySelectorAll(s)).pop(); return p ? p.querySelectorAll('.item').length : null; }, selector), selector);
  for (const [patch, left] of [[{ print: false }, all], [{ visible: false }, all - n]]) {
    await set(page, 'instrument', patch);
    expect(await exported(page, 'instrument')).toBe(0);
    await expect(async () => { // the assistant's card; at the start its messages are still loading
      await page.evaluate(() => PID.Chat.proposeEdit([{ op: 'set', tag: 'P-100', props: { desc: 'FEED' } }], { title: 'Test' }));
      await expect(page.locator('.chat-edit-card .chat-thumb svg').last()).toBeVisible({ timeout: 2000 });
    }).toPass();
    await picture('.chat-edit-card .chat-thumb svg').toBe(left);
    await page.evaluate(() => { PID.Tidy.open(); });
    await picture('.tidy-thumb svg').toBe(left);
    await page.keyboard.press('Escape');
    await page.evaluate(async () => { const v = await PID.History.saveVersion('v', '', { silent: true }); PID.History.previewVersion(v.id); });
    await picture('.hx-viewer svg').toBe(left);
    await page.keyboard.press('Escape');
    await expect(page.locator('.hx-viewer')).toHaveCount(0);
  }
  // the same for the area of the picture (a text far to the left) and for revision clouds
  const look = await page.evaluate(() => {
    const d = PID.app.doc, lid = PID.Layers.addLayer('Notes');
    d.add(PID.Model.text(-1500, -900, 'far away', { layer: lid }));
    d.setSheet({ revClouds: [{ id: 'c1', rev: 'A', x: 200, y: 200, w: 120, h: 80 }] });
    d.commit('test');
    const far = o => PID.Export.buildSVG(d, Object.assign({ area: 'drawing' }, o)).area.x < -1000, clouds = o => PID.Export.buildSVG(d, o).svg.querySelectorAll('.rev-cloud').length;
    return [{ print: false }, { visible: false }].map(p => {
      for (const id of [lid, 'revision']) PID.Layers.set(id, p, 'test');
      return { app: [far({ screen: true }), PID.History.renderDocSVG(d).box.x < -1000, clouds({ screen: true })], output: [far({}), clouds({})] };
    });
  });
  expect(look).toEqual([{ app: [true, true, 1], output: [false, 0] }, { app: [false, false, 0], output: [false, 0] }]);
});

test('the hydraulic overlay and the simulation draw nothing over hidden lines', async ({ page }) => {
  await openApp(page);
  const n = selector => expect.poll(() => page.evaluate(s => document.querySelectorAll(s).length, selector), selector);
  const hyd = '.ov-proc .pd-ov-line', flow = '.ov-sim .sim-l-flow > *', items = '.ov-sim .sim-l-items > *', trace = '.ov-sim .sim-l-trace > *';
  await page.evaluate(() => { PID.ProcData.setStream('pG6', { q: 5000, t: 20, p: 3 }); PID.Commands.run('proc.overlay'); });
  await n(hyd).toBeGreaterThan(0);
  await set(page, 'process', { visible: false });
  await n(hyd).toBe(0);
  await undo(page);
  await n(hyd).toBeGreaterThan(0);
  await page.evaluate(() => { PID.Commands.run('proc.overlay'); PID.Sim.start(); PID.Sim.pause(); });
  for (const s of [flow, items]) await n(s).toBeGreaterThan(0);
  await set(page, 'process', { visible: false });
  for (const s of [flow, items, trace]) await n(s).toBe(0);
  await page.evaluate(() => { PID.Sim.trace('P100', 'down'); }); // what is asked for is shown completely
  await n(trace).toBeGreaterThan(0);
});

test('Compare versions leaves hidden layers out, not those that only do not print', async ({ page }) => {
  await openApp(page);
  const { n } = await drawn(page, 'instrument');
  const r = await page.evaluate(async () => {
    const d = PID.app.doc;
    PID.Layers.set('instrument', { visible: false }, 'hide');
    const lid = PID.Layers.addLayer('Phase 2');
    d.update('P101', { layer: lid });
    PID.Layers.set(lid, { print: false }, 'no print');
    const a = await PID.History.saveVersion('a', '', { silent: true });
    d.update(d.components()[0].id, { desc: 'CHANGED' }); d.commit('change');
    const b = await PID.History.saveVersion('b', '', { silent: true });
    await PID.Diff.start({ base: { kind: 'version', id: a.id }, target: { kind: 'version', id: b.id } });
    return { all: d.items.length, shown: document.querySelectorAll('#layer-diff-static .item').length };
  });
  expect(n).toBeGreaterThan(3);
  expect(r.shown).toBe(r.all - n);
});

test('no revision cloud goes around a change that does not print, and a new sheet starts without clouds', async ({ page }) => {
  await openApp(page);
  await page.evaluate(async () => {
    const d = PID.app.doc, a = await PID.History.saveVersion('a', '', { silent: true });
    d.updateMany(['FT101', 'P100'].map(id => ({ id, patch: { desc: 'CHANGED' } })));
    d.update('P101', { layer: PID.Layers.addLayer('Phase 2') }); // not a change of the drawing
    d.commit('change');
    PID.Layers.set('instrument', { print: false }, 'no print');
    await PID.Diff.start({ base: { kind: 'version', id: a.id } });
  });
  const { n } = await drawn(page, 'instrument');
  await expect(page.locator('.df-row.sheet', { hasText: 'Layers · no longer printed' })).toContainText(`${n} items (Instruments)`);
  const note = page.locator('.df-dlg-note'), clouds = () => page.evaluate(() => (PID.app.doc.sheet.revClouds || []).length);
  await page.getByRole('button', { name: 'Cloud changes…' }).click();
  await expect(note).toHaveText('1 cloud around 1 change. 1 change on layers that are hidden or do not print: no cloud.');
  await page.getByRole('button', { name: 'Draw clouds' }).click();
  await expect.poll(clouds).toBe(1);
  await page.evaluate(() => { PID.Diff.stop(); PID.Commands.run('diff.issueRevision'); });
  await expect(note).toHaveText('1 cloud will be drawn. 1 change on layers that are hidden or do not print: no cloud.');
  await page.keyboard.press('Escape');

  // the clouds themselves are on a layer that does not print
  const said = () => page.evaluate(() => [PID.Lint.run(PID.app.doc).filter(i => i.rule === 'layer.output').map(i => i.message).join(), PID.Exchange.DXF.build(PID.app.doc, {}).warnings.join()]);
  expect((await said()).join()).not.toContain('loud');
  await set(page, 'revision', { print: false });
  expect(await said()).toEqual([expect.stringContaining('Layer “Revision clouds” does not print: 1 cloud is left out'), expect.stringContaining('The revision clouds were left out')]);
  await page.evaluate(() => PID.Lint.focus(PID.Lint.run(PID.app.doc).find(i => i.rule === 'layer.output' && !i.items.length))); // nothing to select: the panel
  await expect(panel(page)).toBeVisible();
  await page.evaluate(() => PID.Commands.run('diff.issueRevision'));
  await expect(note).toContainText('no cloud. The layer “Revision clouds” does not print: they will not be on the issued drawing.');
  await page.keyboard.press('Escape');
  await set(page, 'revision', { print: true });

  // what prints now and did not in the last version is new on paper: it gets a cloud although nothing was changed
  await page.evaluate(async () => {
    const b = await PID.History.saveVersion('b', '', { silent: true });
    PID.Layers.set('instrument', { print: true }, 'print');
    await PID.Diff.start({ base: { kind: 'version', id: b.id } });
  });
  await expect(page.locator('.df-row')).toHaveCount(1);
  await expect(page.locator('.df-row.sheet')).toContainText(`Layers · printed now${n} items (Instruments)`);
  await page.getByRole('button', { name: 'Cloud changes…' }).click();
  await expect(note).toHaveText(new RegExp(`^\\d+ clouds around ${n} changes\\. ${n} items print now and did not before: clouded as changes\\.$`));
  await page.keyboard.press('Escape');
  await page.evaluate(() => PID.Diff.stop());
  await page.evaluate(() => PID.Commands.run('sheets.add'));
  await expect.poll(() => page.evaluate(() => PID.app.doc.items.length)).toBe(0);
  expect(await clouds()).toBe(0);
});

test('own layers: add, name, colour, assign in Properties, draw on, DXF, delete', async ({ page }) => {
  const errors = collectErrors(page);
  await open(page);
  await panel(page).locator('[data-key="add"]').click();
  await page.keyboard.type('Phase 2');
  await page.keyboard.press('Enter');
  const lid = await page.evaluate(() => PID.LayerLib.rules(PID.app.doc).list[0].id);
  expect(await page.evaluate(() => PID.LayerLib.rules(PID.app.doc).list[0].name)).toBe('Phase 2');
  await flag(page, lid, 'color').evaluate(e => { e.value = '#0000ff'; e.dispatchEvent(new Event('change')); });
  const id = await pump(page);
  await page.evaluate(i => PID.Editor.select([i]), id);
  await page.locator('#props').getByLabel('Layer', { exact: true }).selectOption({ label: 'Phase 2' });
  expect(await page.evaluate(i => PID.app.doc.get(i).layer, id)).toBe(lid);
  await expect(flag(page, lid, 'count')).toHaveText('1');
  expect(await page.evaluate(i => [PID.Render.elementFor(i), PID.Export.buildSVG(PID.app.doc).svg.querySelector(`.item[data-id="${i}"]`)].map(e => e.getAttribute('color')), id)).toEqual(['#0000ff', '#0000ff']);
  await expect(page.locator('#props').getByRole('button', { name: 'Colour of the layer' })).toHaveAttribute('aria-pressed', 'true');
  const chosen = page.locator('#props').getByLabel('Layer', { exact: true }).locator('option:checked');
  await flag(page, lid, 'name').fill('Phase 3');
  await flag(page, lid, 'name').press('Enter');
  await expect(chosen).toHaveText('Phase 3');
  await undo(page);
  await expect(chosen).toHaveText('Phase 2');
  // new items go on the chosen layer
  await panel(page).locator('[data-key="active"]').selectOption(lid);
  await page.evaluate(() => PID.Commands.run('insert.note'));
  expect(await page.evaluate(() => PID.app.doc.items.find(i => i.type === 'block' && i.layer))).toMatchObject({ layer: lid });
  // DXF: a layer of its own, valid file; hidden: left out with a note
  const dxf = () => page.evaluate(() => { const r = PID.Exchange.DXF.build(PID.app.doc, { colors: true }); return { layers: r.layers, warnings: r.warnings, ok: PID.Exchange.DXF.validate(r.text).ok, locked: (/\nPID-U-PHASE-2\r?\n *70\r?\n *(\d+)/.exec(r.text) || [])[1] }; });
  let r = await dxf();
  expect(r.ok).toBe(true);
  expect(r.layers.find(l => l.name === 'PID-U-PHASE-2')).toMatchObject({ color: 5 });
  expect(r.locked).toBe('0');
  await flag(page, lid, 'locked').click();
  await expect(toast(page, '“Phase 2” takes no new items now')).toBeVisible();
  expect((await dxf()).locked).toBe('4'); // locked in the CAD program as well
  await flag(page, lid, 'locked').click();
  await flag(page, lid, 'visible').click();
  await expect(panel(page).locator('[data-key="active"]')).toHaveValue(''); // a hidden layer takes no new items
  r = await dxf();
  expect(r.layers.some(l => l.name === 'PID-U-PHASE-2')).toBe(false);
  expect(r.warnings.join()).toContain('2 item(s) on layers');
  await flag(page, lid, 'del').click();
  await expect(panel(page).locator('.ly-row')).toHaveCount(6);
  expect((await page.evaluate(i => getComputedStyle(PID.Render.elementFor(i)).display, id))).not.toBe('none');
  await undo(page); // the layer is back, but new items do not go on it by themselves
  await flag(page, lid, 'visible').click();
  await expect(panel(page).locator(`[data-key="active"] option[value="${lid}"]`)).toBeEnabled();
  await expect(panel(page).locator('[data-key="active"]')).toHaveValue('');
  expect(errors).toEqual([]);
});

test('revision clouds follow their layer on the sheet and in exports', async ({ page }) => {
  await open(page);
  const n = () => page.evaluate(() => [document.querySelectorAll('#layer-sheet .rev-cloud').length, PID.Export.buildSVG(PID.app.doc).svg.querySelectorAll('.rev-cloud').length,
    PID.Exchange.DXF.build(PID.app.doc, {}).layers.filter(l => l.name === 'PID-REVISION').length]);
  await page.evaluate(() => { PID.app.doc.setSheet({ revClouds: [{ id: 'c1', rev: 'A', x: 200, y: 200, w: 120, h: 80 }] }); PID.app.doc.commit('cloud'); });
  await expect.poll(n).toEqual([1, 1, 1]);
  await flag(page, 'revision', 'print').click();
  await expect.poll(n).toEqual([1, 0, 0]);
  await flag(page, 'revision', 'visible').click();
  await expect.poll(n).toEqual([0, 0, 0]);
  await undo(page);
  await expect.poll(n).toEqual([1, 0, 0]); // shown again, still not printed
  await expect(flag(page, 'underlay', 'visible')).toBeDisabled(); // no underlay on this sheet
});

test('a line does not hop over a line on a hidden layer', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, M = PID.Model;
    const a = d.add(M.pipe([[40, 60], [240, 60]], 'process', {})), b = d.add(M.pipe([[140, 20], [140, 100]], 'electric', {}));
    const html = () => PID.Render.elementFor(a.id).innerHTML + PID.Render.elementFor(b.id).innerHTML;
    const crossed = html();
    PID.Layers.set('instrument', { visible: false }, 'hide');
    const hidden = html();
    PID.Layers.set('instrument', { visible: true }, 'show');
    const again = html();
    d.update(b.id, { points: [[140, 20], [140, 40]] });
    return { crossed, hidden, again, apart: PID.Render.elementFor(a.id).innerHTML };
  });
  expect(r.hidden).not.toBe(r.crossed);
  expect(r.again).toBe(r.crossed);
  expect(r.hidden.startsWith(r.apart)).toBe(true);
});
