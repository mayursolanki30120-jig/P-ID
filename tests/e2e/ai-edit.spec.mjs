// AI edits on lines and vessels that are drawn already (js/ai/edit.js, js/ai/autodraw.js): what Claude asks for, without Claude.
import { test, expect } from '@playwright/test';
import { openApp } from './app.mjs';
import { clear } from './layers.mjs';

test('a drain, vent, gauge or relief valve goes on a short branch off a drawn line', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, start = d.toJSON(), out = {};
    // the new items; is each branch attached to the line at one end and to its item at the other?
    const run = (name, op) => {
      const had = new Set(d.items.map(i => i.id)), n = PID.History.entries().length, res = PID.AIEdit.apply([op]);
      const added = d.items.filter(i => !had.has(i.id)), near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5;
      const branches = added.filter(i => i.type === 'pipe' && i.from && i.from.port === 'tee');
      const attached = branches.every(b => {
        const host = d.get(b.from.item), c = d.get(b.to.item), port = PID.Symbols.portsWorld(c, d.symbolDef(c)).find(x => x.id === b.to.port);
        const onHost = host.points.some((q, i) => i && PID.Geom.distToSegment(b.points[0], host.points[i - 1], q).d < 0.5);
        return onHost && near(b.points[b.points.length - 1], [port.x, port.y]);
      });
      if (name === 'utility outlet last') out.host = d.get(branches[0].from.item).lineNo;
      out[name] = { new: added.filter(i => i.type === 'component').map(i => i.symbol).sort().join(), branches: branches.length, attached, steps: PID.History.entries().length - n, said: (res.errors[0] || res.changes[0].text).replace(/^.*?: (?=[A-Z])/, '') };
      d.load(start, 'open');
    };
    run('side', { op: 'insertInline', on: 'P-100 discharge', kind: 'drain' });
    run('number', { op: 'insertInline', on: '25-GL-102-S1', kind: 'vent' });
    run('ends', { op: 'insertInline', on: { from: 'P-100', to: 'R-100' }, kind: 'pressureGauge' });
    run('relief', { op: 'relief', on: '25-GL-102-S1', tag: 'PSV-900' });
    run('with a valve', { op: 'connect', from: 'P-100', to: 'R-100', inline: ['drain', 'gateValve'] }); // the valve cuts the line
    run('edits only', { op: 'add', topology: { edits: [{ on: 'P-100', side: 'out', inline: [{ kind: 'drain' }] }] } });
    run('short piece', { op: 'insertInline', on: 'P-101 discharge', kind: 'drain' });
    run('utility outlet last', { op: 'insertInline', on: 'R-100 outlet', kind: 'drain' });
    run('no line', { op: 'insertInline', on: 'M-100 outlet', kind: 'drain' });
    return out;
  });
  const one = (symbol, said) => ({ new: symbol, branches: 1, attached: true, steps: 1, said }), none = said => ({ new: '', branches: 0, attached: true, steps: 0, said });
  expect(r).toEqual({
    host: '50-DR-109-S1', // the product line, not the condensate of the jacket
    side: one('pipe.drain', 'Drain Funnel on the discharge of P-100'),
    number: one('pipe.vent', 'Vent on line 25-GL-102-S1'),
    ends: one('elem.gauge.pressure', expect.stringMatching(/^Pressure Gauge PI-\d+ between P-100 and R-100$/)),
    relief: one('relief.psv', 'Pressure Safety Valve PSV-900 on line 25-GL-102-S1'),
    'with a valve': one('pipe.drain,valve.gate', 'On the line P-100 → R-100: drain, gateValve'),
    'edits only': one('pipe.drain', 'Add 1 drain funnel'),
    'short piece': one('pipe.drain', 'Drain Funnel on the discharge of P-101'),
    'utility outlet last': one('pipe.drain', 'Drain Funnel on the outlet of R-100'),
    'no line': none(expect.stringContaining('M-100')),
  });
});

test('"TAG side" is the right line of an item, and a relief valve stays open to what it protects', async ({ page }) => {
  await openApp(page);
  await clear(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, draw = ops => PID.AIEdit.apply(ops), connect = (from, to) => ({ op: 'connect', from, to });
    d.setSheet({ showLegend: false }); // room for the drawing
    for (const [kind, tag, x, y] of [['tank', 'T-1', 250, 500], ['pump', 'P-1', 560, 560], ['vessel', 'V-1', 980, 540], ['vessel', 'V-2', 1380, 540]]) d.add(PID.Model.component(PID.AutoDraw.resolveSymbol(kind), x, y, { tag }));
    draw([connect('T-1', 'P-1'), connect('P-1', 'V-1'), { op: 'relief', on: 'V-1', tag: 'PSV-1' }, connect('V-1', 'V-2')]); // the line to PSV-1 comes first
    const start = d.toJSON(), out = {}, name = e => { const c = d.get(e.item); return c.tag ? `${c.tag}.${e.port}` : c.type === 'pipe' ? 'line' : c.symbol; };
    const run = (key, ...ops) => {
      const had = new Set(d.items.map(i => i.id)), res = draw(ops), last = d.items.filter(i => i.type === 'component' && (!had.has(i.id) || i.tag === 'HV-9'));
      out[key] = [...(res.errors.length ? res.errors.map(e => e.replace(/^.*?: /, '')) : res.changes.slice(-1).map(c => c.text.replace(/ \(line .*/, ''))), ...res.warnings,
        ...last.flatMap(i => d.connectedPipes(i.id)).filter((p, i, all) => all.indexOf(p) === i).map(p => `${name(p.from)} > ${name(p.to)}`)];
      d.load(start, 'open');
    };
    const valve = (on, kind = 'gateValve') => ({ op: 'insertInline', on, kind, tag: 'HV-9' }), relief = o => Object.assign({ op: 'relief', tag: 'PSV-9' }, o);
    run('bottom', valve('T-1 bottom'));
    run('top', valve('T-1 top'));
    run('vent', { op: 'insertInline', on: 'T-1 top', kind: 'vent' });
    run('vacuum', relief({ on: 'T-1', kind: 'vacuumReliefValve' }));
    run('flare', relief({ on: 'P-1 discharge', set: '10 BARG', to: 'FLARE' }));
    run('outlet', valve('V-1 outlet'));
    run('outlet, edits', { op: 'add', topology: { edits: [{ on: 'V-1', side: 'out', inline: [{ kind: 'gateValve', tag: 'HV-9' }] }] } });
    run('moved', valve('P-1 discharge'), { op: 'reconnect', tag: 'HV-9', after: 'V-1' });
    run('only a relief line', relief({ on: 'V-2' }), valve('V-2 outlet'));
    run('moved there', valve('P-1 discharge'), relief({ on: 'V-2' }), { op: 'reconnect', tag: 'HV-9', after: 'V-2' });
    run('valve after', relief({ on: 'P-1 discharge' }), valve('P-1 discharge'));
    run('relief after', valve('P-1 discharge'), relief({ on: 'P-1 discharge' }));
    run('check valve after', relief({ on: 'P-1 discharge' }), valve('P-1 discharge', 'checkValve'));
    return out;
  });
  const shut = 'HV-9 can shut PSV-9 off from P-1. Move it behind PSV-9, or keep it locked open.';
  expect(r).toEqual({
    bottom: ['Gate Valve HV-9 on the outlet of T-1', 'T-1.bottom > HV-9.in', 'HV-9.out > P-1.in'],
    top: ['T-1 has no line at its top.'],
    vent: ['Vent on T-1', 'T-1.top > pipe.vent'],
    vacuum: ['Vacuum Relief Valve PSV-9 on T-1', 'T-1.top > PSV-9.in'],
    flare: ['Pressure Safety Valve PSV-9 on the discharge of P-1 set at 10 BARG discharging to flare', 'line > PSV-9.in', expect.stringMatching(/^PSV-9.out > conn\.flag\./)],
    outlet: ['Gate Valve HV-9 on the outlet of V-1', expect.stringMatching(/^V-1\.out. > HV-9.in$/), expect.stringMatching(/^HV-9.out > V-2\.in.$/)],
    'outlet, edits': ['Add 1 in-line item: HV-9', expect.stringMatching(/^V-1\.out. > HV-9.in$/), expect.stringMatching(/^HV-9.out > V-2\.in.$/)],
    moved: ['Move HV-9 (gate valve) from P-1 → V-1 to the line after V-1', expect.stringMatching(/^V-1\.out. > HV-9.in$/), expect.stringMatching(/^HV-9.out > V-2\.in.$/)],
    'moved there': ['V-2 has no outlet line.', 'P-1.out > HV-9.in', expect.stringMatching(/^HV-9.out > V-1\.in.$/), expect.stringMatching(/^V-2\.top.* > PSV-9.in$/)],
    'only a relief line': ['V-2 has no outlet line.', expect.stringMatching(/^V-2\.top.* > PSV-9.in$/)],
    'valve after': ['Gate Valve HV-9 on the discharge of P-1', shut, 'line > PSV-9.in', 'P-1.out > HV-9.in', expect.stringMatching(/^HV-9.out > V-1\.in.$/)],
    'relief after': ['Pressure Safety Valve PSV-9 on the discharge of P-1', shut, 'P-1.out > HV-9.in', expect.stringMatching(/^HV-9.out > V-1\.in.$/), 'line > PSV-9.in'],
    'check valve after': ['Check Valve HV-9 on the discharge of P-1', 'line > PSV-9.in', 'P-1.out > HV-9.in', expect.stringMatching(/^HV-9.out > V-1\.in.$/)],
  });
});

test('the built-in assistant does everything a sentence asks for, or says that it did not understand it', async ({ page }) => {
  await openApp(page);
  const said = await page.evaluate(() => {
    const d = PID.app.doc, start = d.toJSON(), out = {};
    for (const text of ['add a drain on line 25-GL-102-S1 and a vent on R-100', 'add a pressure gauge on line 25-GL-102-S1', 'add a sample point between P-100 and R-100', 'add a gate valve on lines 25-GL-102-S1, 25-GL-102-S1', 'add a PSV on R-100 at 3 barg', 'add a gate valve on the inlet and outlet of R-100',
      'add a pressure gauge on the P-100 suction and discharge', 'add a 2 inch drain on line 25-GL-102-S1', 'connect P-100 to R-100 with a drain and a vent',
      'add a PSV on the P-100 discharge to flare, set at 10 barg', 'add a PRV on R-100', 'add a vent on the suction of P-100', 'add a vent on R-100 and R-999']) {
      const p = PID.AIRules.parse(text), r = p.ops && PID.AIEdit.apply(p.ops);
      out[text] = !p.ops ? { notUnderstood: p.unrecognised } : !p.ops.length ? { missing: p.missing } : [...r.errors, ...r.changes.map(c => c.text), ...(p.unrecognised || []).map(u => 'not understood: ' + u)];
      if (/gauge on the P-100/.test(text)) out[text].push(...d.pipes().filter(q => q.from && /^PI-/.test((d.get(q.from.item) || {}).tag)).map(q => d.get(q.to.item).lineNo));
      d.load(start, 'open');
    }
    return out;
  });
  const like = re => expect.stringMatching(re);
  expect(said).toEqual({
    'add a drain on line 25-GL-102-S1 and a vent on R-100': ['Drain Funnel on line 25-GL-102-S1', 'Vent on R-100'],
    'add a pressure gauge on line 25-GL-102-S1': [like(/^Pressure Gauge PI-\d+ on line 25-GL-102-S1$/)],
    'add a sample point between P-100 and R-100': [like(/^Sample Point SC-\d+ between P-100 and R-100$/)],
    'add a gate valve on lines 25-GL-102-S1, 25-GL-102-S1': [like(/^Gate Valve HV-\d+ on line 25-GL-102-S1$/), like(/^Gate Valve HV-\d+ on line 25-GL-102-S1$/)],
    'add a PSV on R-100 at 3 barg': [like(/^Pressure Safety Valve PSV-\d+ on R-100 set at 3 BARG$/)],
    'add a gate valve on the inlet and outlet of R-100': [like(/^Add 2 in-line items: HV-\d+, HV-\d+$/)],
    'add a pressure gauge on the P-100 suction and discharge': [like(/^Add 2 instruments: PI-\d+, PI-\d+$/), '25-GL-101-S1', '25-GL-102-S1'],
    'add a 2 inch drain on line 25-GL-102-S1': ['Drain Funnel on line 25-GL-102-S1', 'not understood: 2 inch'],
    'connect P-100 to R-100 with a drain and a vent': { notUnderstood: ['connect P-100 to R-100 with a drain and a vent'] },
    'add a PSV on the P-100 discharge to flare, set at 10 barg': [like(/^Pressure Safety Valve PSV-\d+ on the discharge of P-100 set at 10 BARG discharging to flare$/)],
    'add a PRV on R-100': [like(/^Pressure Relief Valve PRV-\d+ on R-100$/)],
    'add a vent on the suction of P-100': ['Vent on the suction of P-100'],
    'add a vent on R-100 and R-999': { missing: ['R-999'] },
  });
});

test('a locked piece of the line is named as the reason why a valve does not fit', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const d = PID.app.doc, valve = on => PID.AIEdit.apply([{ op: 'insertInline', on, kind: 'controlValve' }]).errors.join();
    d.update('pG6', { locked: true }); // the only piece with room
    d.commit('lock');
    return [valve('25-GL-102-S1'), valve({ from: 'P-100', to: 'R-100' })];
  });
  expect(r).toEqual([
    'Control Valve on 25-GL-102-S1: Line 25-GL-102-S1 is locked. Unlock it or its layer first.',
    'Control Valve on P-100 → R-100: No free straight run for a control valve between P-100 and R-100 (locked pieces are not cut).',
  ]);
});
