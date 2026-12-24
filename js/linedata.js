/* P&ID Designer — linedata.js: PID.LineData (operating, vacuum, test, insulation, tracing and heat-treatment data of lines;
 * ROADMAP A3). Rules and field list: linedata-lib.js. Here: the "Line data" section in Properties and the checks
 * line.design, line.test and line.heat. The line list (docs-gen.js) reads the same fields.
 */
(function (PID) {
  'use strict';

  const L = PID.LineDataLib, UI = PID.UI;
  const el = (...a) => UI.el(...a);
  const norm = no => String(no || '').trim().toUpperCase();

  /** All pieces of the line that a pipe belongs to (same line number on this sheet). */
  function pieces(d, pipe, list) {
    const no = norm(pipe.lineNo);
    return no ? (list || d.pipes()).filter(p => norm(p.lineNo) === no) : [pipe];
  }
  const classOf = (d, pipe) => (PID.Specs ? PID.Specs.get(d, String((pipe.props || {}).spec || '').trim()) : null);

  /* ---------------------------------------------- checks --------------------------------------------------- */

  const TITLES = {
    design: ['line.design', 'Operating conditions outside design', 'error', 'Lines whose operating pressure or temperature is outside their design conditions, or that run under vacuum without a minimum design pressure.'],
    test: ['line.test', 'Test pressure', 'warning', 'Lines whose test pressure is lower than ASME B31.3 §345 asks for, or higher than allowed for the test medium or the flanges.'],
    heat: ['line.heat', 'Tracing and insulation', 'warning', 'Heat-traced lines without insulation, or with a tracing temperature above the design temperature.'],
  };
  const RULES = Object.entries(TITLES).map(([group, [id, title, severity, description]]) => ({
    id, title, severity, description,
    check(ctx, add) {
      const lines = new Map(), found = new Map();
      for (const p of ctx.pipes) if (norm(p.lineNo)) lines.set(norm(p.lineNo), (lines.get(norm(p.lineNo)) || []).concat(p));
      for (const p of ctx.pipes) {
        if (!PID.Specs || !PID.Specs.isProcPipe(p)) continue;
        for (const r of L.check(L.effective(p, lines.get(norm(p.lineNo))), classOf(ctx.doc, p))) {
          if (r.group !== group) continue;
          const k = `${norm(p.lineNo) || p.id}|${r.key}|${r.text}`;
          if (!found.has(k)) found.set(k, { r, p, ids: [] });
          found.get(k).ids.push(p.id);
        }
      }
      for (const { r, p, ids } of found.values()) add({ items: ids, key: r.key, severity: r.sev, message: `${p.lineNo ? `Line ${p.lineNo}: ` : ''}${r.text}` });
    },
  }));

  function init() {
    const Lint = PID.Lint, info = PID.AIReview && PID.AIReview.LINT_INFO;
    if (Lint && Array.isArray(Lint.RULES) && !Lint.RULES.some(r => r.id === 'line.design')) Lint.RULES.push(...RULES);
    if (info) Object.assign(info, {
      'line.design': { cat: 'safety', sev: 'high', why: 'A line that runs outside its design conditions has no proven strength.', fix: 'Correct the operating data or raise the design conditions.' },
      'line.test': { cat: 'standards', sev: 'medium', why: 'A test that is too low does not prove the line; one that is too high can damage it.', fix: 'Use the test pressure from ASME B31.3 §345.' },
      'line.heat': { cat: 'operability', sev: 'low', why: 'Tracing without insulation cannot hold the temperature.', fix: 'Add insulation or correct the tracing data.' },
    });
  }

  /* ---------------------------------------------- properties panel ------------------------------------------ */

  /** "Line data" section for a process line. h = {section, row, trow, numberInput, selectInput, toggle, bind}. */
  function propsSection(d, item, h) {
    if (item.type !== 'pipe' || !PID.Specs || !PID.Specs.isProcPipe(item)) return null;
    const U = PID.ProcCalc.Units, sys = PID.ProcData && PID.ProcData.cfg ? PID.ProcData.cfg(d).units : 'SI';
    const cur = () => d.get(item.id) || item;
    const show = (q, v) => PID.fmt(U.to(q, v, sys), 2);
    const others = () => L.merge(pieces(d, cur()).filter(p => p.id !== item.id));
    const calculated = () => { const m = PID.ProcData && PID.ProcData.analyze ? PID.ProcData.analyze(d) : null; return m && m.runByPipe ? m.runByPipe.get(item.id) : null; };
    const set = (k, v) => d.update(item.id, { props: { [k]: v } });
    /** Grey text in an empty field: what applies without it. */
    const hint = (k, q) => {
      const o = others()[k];
      if (o !== null && o !== undefined) return `${show(q, o)} (line)`;
      if (k === 'testP') { const r = L.requiredTest(L.effective(cur(), pieces(d, cur())), classOf(d, cur())); return r ? `min. ${show(q, Math.ceil(r.P * 10 - 1e-6) / 10)}` : ''; }
      const run = k === 'opP' || k === 'opT' ? calculated() : null, v = run ? run[k === 'opP' ? 'P' : 'T'] : null;
      return typeof v === 'number' && isFinite(v) ? `${show(q, v)} (calc.)` : '';
    };
    const number = (k, o) => {
      const f = L.BY_KEY[k];
      return h.numberInput(Object.assign({
        key: `prop:${k}`, label: `Edit ${f.label.toLowerCase()}`, aria: f.label, unit: U.unit(f.q, sys), decimals: 3, step: f.q === 'pressure' ? 0.5 : 5, allowEmpty: true,
        placeholderFn: () => hint(k, f.q), get: () => U.to(f.q, L.read(cur())[k], sys),
        set: v => set(k, v === null ? null : Math.round(U.from(f.q, v, sys) * 1000) / 1000),
      }, o));
    };
    const select = (k, none) => h.selectInput({
      key: `prop:${k}`, label: `Edit ${L.LABELS[k].toLowerCase()}`, aria: L.LABELS[k], options: [{ value: '', label: none }].concat(L.BY_KEY[k].options.map(([value, label]) => ({ value, label }))),
      get: () => L.read(cur())[k], set: v => set(k, v),
    });
    const box = el('div', { class: 'spec-status', 'data-linedata': 'status' });
    const sync = () => {
      const found = L.check(L.effective(cur(), pieces(d, cur())), classOf(d, cur()));
      box.replaceChildren(...found.map(r => el('div', { class: r.sev === 'error' ? 'spec-err' : r.sev === 'info' ? 'dim' : 'spec-warn' }, r.text)));
      box.hidden = !found.length;
    };
    h.bind({ sync });
    sync();
    return h.section('linedata', 'Line data', [
      h.row('Operating P', number('opP')), h.row('Operating T', number('opT')),
      h.row('Min. design P', number('designPmin', { min: U.to('pressure', -1.01325, sys) }), { tip: 'Lowest design pressure; below 0 for vacuum' }),
      h.trow('Full vacuum', h.toggle({ key: 'linedata.fv', label: 'Set full vacuum', aria: 'Full vacuum', get: () => { const v = L.read(cur()).designPmin; return v !== null && v <= -1; }, set: v => set('designPmin', v ? L.FULL_VACUUM : null) })),
      h.row('Test P', number('testP', { min: 0 }), { tip: 'Grey: the least test pressure after ASME B31.3 §345' }), h.row('Test medium', select('testMedium', 'Not stated')),
      h.row('Insul. thickness', number('insThk', { min: 0, step: sys === 'US' ? 0.5 : 10 }), { tip: 'Insulation thickness; the insulation code is under Line' }),
      h.row('Tracing', select('tracing', 'None')), h.row('Tracing T', number('traceT'), { tip: 'Temperature that the tracing holds' }),
      h.row('PWHT', select('pwht', 'Not stated'), { tip: 'Heat treatment after welding. The app does not work out if it is needed.' }),
      box,
    ]);
  }

  PID.LineData = { init, propsSection, pieces, RULES };
})(window.PID);
