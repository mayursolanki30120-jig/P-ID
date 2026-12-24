/* P&ID Designer — specs.js: PID.Specs (piping classes in a project; ROADMAP A1, A2, A3)
 *
 * - The project's piping classes: doc.settings.specs = {v: 1, classes}. Picking a starter class copies it in.
 * - Line data: pipe.props.spec (class code, as before) and the line's design conditions
 *   pipe.props.designP (barg), designT (°C), designTmin (°C).
 * - Drawing-check rules: spec.unknown, spec.rating, spec.break, spec.valve.
 * - Properties panel: a "Piping class" section for lines and valves (PID.Properties calls propsSection).
 * - Process ▸ Piping classes…: list, add starters, edit, P–T limits, import / export (.json).
 * Pure class logic lives in specs-lib.js (PID.SpecLib).
 */
(function (PID) {
  'use strict';

  const L = PID.SpecLib;
  const UI = PID.UI;
  const el = (...a) => UI.el(...a);
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const isNum = v => typeof v === 'number' && isFinite(v);
  const num = v => (v === null || v === undefined || v === '' ? null : isFinite(+v) ? +v : null);
  const str = v => (v === null || v === undefined ? '' : String(v));
  const safe = (fn, dflt) => { try { return fn(); } catch (e) { console.error('[PID.Specs]', e); return dflt; } };
  const appDoc = () => PID.app && PID.app.doc;
  const DESIGN_KEYS = ['designP', 'designT', 'designTmin'];

  /* ---------------------------------------------- project classes ------------------------------------------- */

  function settings(doc) { return L.normalizeSettings(doc && doc.settings && doc.settings.specs); }
  const classes = doc => settings(doc).classes;
  const get = (doc, code) => L.find(classes(doc), code);
  /** Project class, else starter class (not yet in the project), else null. */
  function resolve(doc, code) {
    const p = get(doc, code);
    if (p) return { cls: p, source: 'project' };
    const s = L.starter(code);
    return s ? { cls: s, source: 'starter' } : { cls: null, source: null };
  }
  /** Replace the project's classes (no commit). */
  function saveClasses(doc, list) { doc.setSettings({ specs: L.normalizeSettings({ classes: list }) }); }
  /** Copy a starter class into the project if it is not there yet (no commit). Returns true when added. */
  function adopt(doc, code) {
    if (!doc || get(doc, code)) return false;
    const s = L.starter(code);
    if (!s) return false;
    saveClasses(doc, classes(doc).concat([PID.clone(s)]));
    return true;
  }

  /* ---------------------------------------------- lines ----------------------------------------------------- */

  const propsOf = it => (it && isObj(it.props) ? it.props : {});
  const specOf = it => str(propsOf(it).spec).trim();
  function designOf(pipe) {
    const p = propsOf(pipe);
    return { P: num(p.designP), T: num(p.designT), Tmin: num(p.designTmin) };
  }
  const hasDesign = d => isNum(d.P) || isNum(d.T) || isNum(d.Tmin);

  /** Set the class of lines (and copy a starter class into the project). One commit. */
  function setLineSpec(ids, code, doc) {
    doc = doc || appDoc();
    if (!doc) return false;
    code = str(code).trim();
    const pipes = (ids || []).map(id => doc.get(id)).filter(p => p && p.type === 'pipe');
    if (!pipes.length) return false;
    const known = resolve(doc, code).cls;
    const stored = known ? known.code : code; // keep the class's own spelling
    adopt(doc, stored);
    doc.updateMany(pipes.map(p => ({ id: p.id, patch: { props: { spec: stored } } })));
    return doc.commit(stored ? `Piping class ${stored}` : 'Clear piping class');
  }

  /* ---------------------------------------------- drawing-check rules --------------------------------------- */

  const isProcPipe = p => p && p.type === 'pipe' && !['connection', 'mechanical'].includes(p.lineType) &&
    !(PID.LineTypes && PID.LineTypes[p.lineType] && PID.LineTypes[p.lineType].group === 'signal');
  const lineName = p => (p.lineNo ? `line ${p.lineNo}` : 'a line');
  const processPorts = c => c.ports.filter(q => q.kind !== 'signal' && q.id !== 'power' && !/^shaft/.test(q.id));

  const RULES = [
    {
      id: 'spec.unknown', title: 'Piping class not defined', severity: 'info',
      description: 'Lines whose spec / class code is not one of the project\'s piping classes (Process ▸ Piping classes…). A matching starter class can be added in one click.',
      check(ctx, add) {
        const doc = ctx.doc;
        const by = new Map();
        for (const p of ctx.pipes) {
          const code = specOf(p);
          if (!code || !isProcPipe(p) || get(doc, code)) continue;
          const k = L.norm(code);
          if (!by.has(k)) by.set(k, { code, ids: [] });
          by.get(k).ids.push(p.id);
        }
        for (const { code, ids } of by.values()) {
          const st = L.starter(code);
          add({
            items: ids, key: L.norm(code), data: { code },
            message: `Class ${code} is used on ${ids.length} line piece${ids.length === 1 ? '' : 's'} but is not defined in this project${st ? ` (a starter class “${st.name}” exists)` : ''}`,
            fixable: !!st, fixLabel: st ? `Add starter class ${st.code}` : null,
          });
        }
      },
      fix(doc, issue) { return adopt(doc, issue.data && issue.data.code); },
    },
    {
      id: 'spec.rating', title: 'Design conditions above class rating', severity: 'error',
      description: 'Lines whose design pressure or temperature is outside the pressure–temperature limits of their piping class.',
      check(ctx, add) {
        const doc = ctx.doc;
        const groups = new Map();
        for (const p of ctx.pipes) {
          if (!isProcPipe(p)) continue;
          const code = specOf(p), d = designOf(p);
          if (!code || !hasDesign(d)) continue;
          const cls = get(doc, code);
          if (!cls) continue;
          for (const r of L.checkDesign(cls, d)) {
            const k = `${p.lineNo || p.id}|${L.norm(code)}|${r.key}|${r.text}`;
            if (!groups.has(k)) groups.set(k, { r, ids: [], p });
            groups.get(k).ids.push(p.id);
          }
        }
        for (const { r, ids, p } of groups.values()) {
          add({ items: ids, key: r.key, severity: r.sev, message: `${p.lineNo ? `Line ${p.lineNo}: ` : ''}${r.text}`, data: { allow: r.allow } });
        }
      },
    },
    {
      id: 'spec.break', title: 'Spec break not shown', severity: 'warning',
      description: 'Two line pieces of different piping classes meet at a valve, fitting or branch without a spec break symbol between them.',
      check(ctx, add) {
        const seen = new Set();
        const report = (a, b, where) => {
          const k = [a.id, b.id].sort().join('|');
          if (seen.has(k)) return;
          seen.add(k);
          add({ items: [a.id, b.id], key: k, message: `Class changes from ${specOf(a)} to ${specOf(b)} ${where} without a spec break` });
        };
        for (const c of ctx.comps) {
          if (!c.def.inline || c.def.equipment || c.def.instrument || /specbreak/.test(c.def.id)) continue;
          const att = [];
          for (const q of processPorts(c)) for (const a of ctx.attached(c.it.id, q.id)) if (isProcPipe(a.pipe) && specOf(a.pipe)) att.push(a.pipe);
          for (let i = 1; i < att.length; i++) {
            if (L.norm(specOf(att[i])) !== L.norm(specOf(att[0]))) report(att[0], att[i], `at ${c.it.tag || c.def.name}`);
          }
        }
        for (const [hostId, list] of ctx.teesOn) {
          const host = ctx.doc.get(hostId);
          if (!isProcPipe(host) || !specOf(host)) continue;
          for (const { pipe } of list) {
            if (isProcPipe(pipe) && specOf(pipe) && L.norm(specOf(pipe)) !== L.norm(specOf(host))) report(host, pipe, `at the branch from ${lineName(host)}`);
          }
        }
      },
    },
    {
      id: 'spec.flange', title: 'Class limits above flange rating', severity: 'error',
      description: 'Piping classes in use whose pressure–temperature limits are higher than the ASME B16.5 rating of their flange class and material group.',
      check(ctx, add) {
        for (const cls of classes(ctx.doc)) {
          const bad = L.flangeExcess(cls);
          if (!bad.length) continue;
          const ids = ctx.pipes.filter(p => isProcPipe(p) && L.norm(specOf(p)) === L.norm(cls.code)).map(p => p.id);
          if (ids.length) add({ items: ids, key: L.norm(cls.code), message: `Class ${cls.code}: ${excessText(cls, bad)}` });
        }
      },
    },
    {
      id: 'spec.wall', title: 'Pipe wall too thin', severity: 'error',
      description: 'Lines whose class schedule is thinner than the wall needed for the design pressure (ASME B31.3 §304.1.2, with corrosion allowance and mill tolerance).',
      check(ctx, add) {
        const doc = ctx.doc;
        const groups = new Map();
        for (const p of ctx.pipes) {
          if (!isProcPipe(p)) continue;
          const cls = get(doc, specOf(p));
          const w = cls && wallFor(doc, p, cls);
          if (!w || w.ok !== false) continue;
          const k = `${p.lineNo || p.id}|${L.norm(cls.code)}|${w.nps}|${designOf(p).P}|${designOf(p).T}`;
          if (!groups.has(k)) groups.set(k, { p, w, cls, ids: [] });
          groups.get(k).ids.push(p.id);
        }
        for (const { p, w, cls, ids } of groups.values()) {
          add({ items: ids, key: `${L.norm(cls.code)}|${w.nps}`, data: { tNom: w.tNom },
            message: `${p.lineNo ? `Line ${p.lineNo}: ` : ''}${w.nps}" Sch ${w.sch} (${fmt2(w.have)} mm) is thinner than the ${fmt2(w.tNom)} mm needed in class ${cls.code}` });
        }
      },
    },
    {
      id: 'spec.valve', title: 'Valve type not in piping class', severity: 'info',
      description: 'Valves whose type (gate, ball, diaphragm …) has no valve code in the piping class of their line.',
      check(ctx, add) {
        const doc = ctx.doc;
        for (const c of ctx.comps) {
          const type = L.valveType(c.def.id || c.it.symbol);
          if (!type) continue;
          const cls = classOfComp(ctx, c, doc);
          if (!cls || !cls.valves || !Object.keys(cls.valves).length || cls.valves[type]) continue;
          add({ items: [c.it.id], key: `${L.norm(cls.code)}|${type}`, message: `${c.it.tag || c.def.name}: class ${cls.code} has no ${L.VALVE_TYPES[type].name.toLowerCase()} valve` });
        }
      },
    },
  ];

  const excessText = (cls, bad) => `${bad[0].p} barg at ${bad[0].t} °C is above the ${bad[0].allow.toFixed(1)} barg B16.5 rating (class ${L.flangeClass(cls.rating)}, group ${cls.group})${bad.length > 1 ? `, and ${bad.length - 1} more row${bad.length > 2 ? 's' : ''}` : ''}`;
  const fmt2 = v => (Math.round(v * 100) / 100).toFixed(2);
  /** Wall check of a line in a class (null when the line has no parsable size). */
  function wallFor(doc, pipe, cls) {
    const C = PID.ProcCalc;
    const size = C && C.parseSize ? C.parseSize(str(propsOf(pipe).size), units(doc)) : null;
    if (!size) return null;
    return L.wallCheck(cls, size, designOf(pipe));
  }

  /** Project class of the line an in-line component sits in (first attached process line with a known class). */
  function classOfComp(ctx, c, doc) {
    for (const q of processPorts(c)) {
      for (const a of ctx.attached(c.it.id, q.id)) {
        const cls = isProcPipe(a.pipe) && get(doc, specOf(a.pipe));
        if (cls) return cls;
      }
    }
    return null;
  }

  function registerLint() {
    const Lint = PID.Lint;
    if (!Lint || !Array.isArray(Lint.RULES) || Lint.RULES.some(r => r.id === 'spec.rating')) return;
    for (const r of RULES) Lint.RULES.push(r);
    const R = PID.AIReview && PID.AIReview.LINT_INFO;
    if (R) {
      Object.assign(R, {
        'spec.unknown': { cat: 'standards', sev: 'low', why: 'A class code that is not defined cannot be checked and will not reach the material take-off.', fix: 'Define the class or correct the code.' },
        'spec.rating': { cat: 'safety', sev: 'high', why: 'Piping used above its class rating can leak or rupture.', fix: 'Choose a higher-rated class or lower the design conditions.' },
        'spec.break': { cat: 'standards', sev: 'medium', why: 'Without a spec break the boundary between two piping classes is unclear to construction and inspection.', fix: 'Insert a Spec Break symbol where the class changes.' },
        'spec.flange': { cat: 'safety', sev: 'high', why: 'Limits above the flange rating let lines be designed past what their flanges can hold.', fix: 'Correct the class limits, its rating or its material group.' },
        'spec.wall': { cat: 'safety', sev: 'high', why: 'A pipe wall thinner than the pressure design thickness can burst.', fix: 'Use a heavier schedule (or a class that specifies one) or lower the design pressure.' },
        'spec.valve': { cat: 'standards', sev: 'low', why: 'A valve type the class does not list has no approved valve code to buy.', fix: 'Use a valve type from the class or add the valve to the class.' },
      });
    }
  }

  /* ---------------------------------------------- properties panel ------------------------------------------ */

  const units = doc => (PID.ProcData && PID.ProcData.cfg ? PID.ProcData.cfg(doc).units : 'SI');
  const U = () => PID.ProcCalc && PID.ProcCalc.Units;
  const toDisp = (q, v, sys) => (v === null ? null : U() ? U().to(q, v, sys) : v);
  const fromDisp = (q, v, sys) => (v === null ? null : U() ? U().from(q, v, sys) : v);
  const unitOf = (q, sys) => (U() ? U().unit(q, sys) : q === 'temp' ? '°C' : 'barg');

  /** Datalist of class codes for the line's Spec field (project classes, then starters). */
  function datalistId() {
    const id = 'pid-spec-codes';
    let dl = document.getElementById(id);
    if (!dl) { dl = el('datalist', { id }); document.body.appendChild(dl); }
    const d = appDoc();
    const proj = d ? classes(d) : [];
    const opts = proj.map(c => [c.code, c.name]);
    for (const s of L.STARTERS) if (!proj.some(c => L.norm(c.code) === L.norm(s.code))) opts.push([s.code, `${s.name} (starter)`]);
    dl.replaceChildren(...opts.map(([v, t]) => el('option', { value: v }, t)));
    return id;
  }

  /**
   * Properties-panel section for a pipe or a valve. h = {section, row, numberInput, bind, act}.
   * Returns a section element or null.
   */
  function propsSection(d, item, h) {
    if (!h || !h.section || !item) return null;
    if (item.type === 'pipe' && isProcPipe(item)) return pipeSection(d, item, h);
    if (item.type === 'component' && L.valveType(item.symbol)) return valveSection(d, item, h);
    return null;
  }

  function pipeSection(d, item, h) {
    const id = item.id;
    const cur = () => d.get(id) || item;
    const sys = units(d);
    const status = el('div', { class: 'spec-status' });
    const field = (k, q, label) => h.numberInput({
      key: `prop:${k}`, label: `Edit ${label.toLowerCase()}`, aria: label, unit: unitOf(q, sys), decimals: 1, step: q === 'temp' ? 5 : 0.5, allowEmpty: true,
      get: () => toDisp(q, num(propsOf(cur())[k]), sys),
      set: v => d.update(id, { props: { [k]: v === null ? null : Math.round(fromDisp(q, v, sys) * 1000) / 1000 } }),
    });
    const sync = () => {
      const p = cur(), code = specOf(p), r = resolve(d, code), cls = r.cls;
      status.replaceChildren();
      if (!code) { status.append(el('span', { class: 'dim' }, 'No class — set Spec above (e.g. A1).')); return; }
      if (!cls) { status.append(el('span', { class: 'spec-warn' }, `Class ${code} is not defined. `), manageLink()); return; }
      status.append(el('div', null, L.summary(cls)));
      if (r.source === 'starter') {
        const b = el('button', { type: 'button', class: 'btn btn-sm' }, `Add ${cls.code} to project`);
        b.addEventListener('click', () => h.act(`Add piping class ${cls.code}`, () => adopt(d, cls.code)));
        status.append(el('div', { class: 'spec-warn' }, 'Starter class, not yet in this project. '), b);
        return;
      }
      const issues = L.checkDesign(cls, designOf(p));
      if (issues.length) for (const is of issues) status.append(el('div', { class: is.sev === 'error' ? 'spec-err' : 'spec-warn' }, is.text));
      else if (hasDesign(designOf(p))) status.append(el('div', { class: 'spec-ok' }, 'Design conditions within the class limits'));
      const w = wallFor(d, p, cls);
      if (w && w.ok !== null) {
        status.append(el('div', { class: w.ok ? 'spec-ok' : 'spec-err', 'data-wall': w.ok ? 'ok' : 'thin', title: `B31.3 eq. 3a: t = P·D / 2(SE + PY) = ${fmt2(w.t)} mm with S = ${PID.fmt(w.S, 3)} MPa, E = ${w.E}; + CA ${w.c} mm; ÷ (1 − ${w.millTol} % mill tolerance)` },
          `Wall: ${fmt2(w.tNom)} mm needed (incl. CA, mill tol.) · Sch ${w.sch} = ${fmt2(w.have)} mm ${w.ok ? '✓' : '— too thin'}`));
        if (w.thick) status.append(el('div', { class: 'spec-warn' }, 't ≥ D/6: thick-wall pipe, the simple formula does not apply'));
      } else if (w && hasDesign(designOf(p)) && w.reason !== 'no design pressure') status.append(el('div', { class: 'dim' }, `Wall not checked: ${w.reason}`));
    };
    h.bind({ sync });
    sync();
    return h.section('spec', 'Piping class', [
      h.row('Design P', field('designP', 'pressure', 'Design pressure'), { tip: 'Line design pressure (checked against the class rating)' }),
      h.row('Design T', field('designT', 'temp', 'Design temperature'), { tip: 'Line maximum design temperature' }),
      h.row('Min. design T', field('designTmin', 'temp', 'Minimum design temperature'), { tip: 'Lowest design temperature (cold service)' }),
      status,
    ]);
  }

  function valveSection(d, item, h) {
    const box = el('div', { class: 'spec-status' });
    const sync = () => {
      const it = d.get(item.id) || item;
      const ctx = PID.Lint && PID.Lint._ctx ? safe(() => PID.Lint._ctx(d), null) : null;
      const c = ctx && ctx.cmap.get(it.id);
      const cls = c && classOfComp(ctx, c, d);
      const type = L.valveType(it.symbol);
      box.replaceChildren();
      if (!cls) { box.append(el('span', { class: 'dim' }, 'Not in a line with a project piping class.')); return; }
      const code = L.valveCode(cls, it.symbol);
      box.append(el('div', null, `Class ${cls.code} · ${cls.rating || ''}`.trim()),
        code ? el('div', { class: 'mono' }, `Valve code ${code}`) : el('div', { class: 'spec-warn' }, `Class ${cls.code} has no ${L.VALVE_TYPES[type].name.toLowerCase()} valve`));
    };
    h.bind({ sync });
    sync();
    return h.section('spec', 'Piping class', [box]);
  }

  /* ---------------------------------------------- class manager --------------------------------------------- */

  const manageLink = () => {
    const a = el('button', { type: 'button', class: 'btn btn-sm btn-link' }, 'Piping classes…');
    a.addEventListener('click', () => openManager());
    return a;
  };

  const ptToText = pt => (pt || []).map(r => `${r[0]}, ${r[1]}`).join('\n');
  function textToPt(s) {
    const out = [];
    for (const line of str(s).split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      const m = t.split(/[\s,;]+/).map(Number);
      if (m.length < 2 || !isFinite(m[0]) || !isFinite(m[1])) return { error: `Cannot read “${t}”: write temperature, pressure per line` };
      out.push([m[0], m[1]]);
    }
    return { pt: out };
  }
  const usage = (doc, code) => doc.pipes().filter(p => L.norm(specOf(p)) === L.norm(code)).length;

  const FIELDS = [
    ['code', 'Code', 'A1'], ['name', 'Name', 'Carbon steel 150#'], ['rating', 'Rating', '150# / PN16'], ['material', 'Material', 'A106 Gr. B'],
    ['group', `Flange material group (B16.5: ${Object.keys(L.FLANGE).join(', ')})`, '1.1'], ['sch', 'Schedule', '40'], ['ca', 'Corrosion allowance (mm)', '1.5'], ['ends', 'End connections', 'RF flanged'], ['service', 'Service', 'General process'],
    ['tMin', 'Min. temperature (°C)', '-29'], ['tMax', 'Max. temperature (°C)', '425'], ['E', 'Weld joint factor E', '1'],
    ['millTol', 'Mill tolerance (%)', '12.5'], ['notes', 'Notes', ''],
  ];

  function editClass(doc, cls, onSave) {
    const isNew = !cls;
    const c = cls ? PID.clone(cls) : { code: '', valves: {}, pt: [] };
    const inputs = {};
    const fieldEls = FIELDS.map(([k, label, ph]) => {
      const i = el('input', { class: 'input input-sm', type: 'text', value: str(c[k]), placeholder: ph, 'data-field': k, 'aria-label': label });
      inputs[k] = i;
      return el('label', { class: 'spec-field' }, el('span', null, label), i);
    });
    const pt = el('textarea', { class: 'input input-sm mono', rows: 8, 'data-field': 'pt', 'aria-label': 'Pressure–temperature limits', placeholder: '-29, 19.6\n38, 19.6\n200, 13.8' });
    pt.value = ptToText(c.pt);
    const stress = el('textarea', { class: 'input input-sm mono', rows: 5, 'data-field': 'stress', 'aria-label': 'Allowable stress', placeholder: '-29, 137.9\n204, 137.9\n316, 119.3' });
    stress.value = ptToText(c.stress);
    const valveInputs = {};
    const valves = Object.keys(L.VALVE_TYPES).map(t => {
      const i = el('input', { class: 'input input-sm mono', type: 'text', value: str(c.valves && c.valves[t]), 'data-valve': t, 'aria-label': `${L.VALVE_TYPES[t].name} valve code` });
      valveInputs[t] = i;
      return el('label', { class: 'spec-field' }, el('span', null, L.VALVE_TYPES[t].name), i);
    });
    const err = el('div', { class: 'spec-err', role: 'alert' });
    UI.modal({
      title: isNew ? 'New piping class' : `Edit piping class ${c.code}`, width: 640, className: 'spec-edit-modal',
      body: [
        el('div', { class: 'spec-grid' }, fieldEls),
        el('div', { class: 'spec-cols' },
          el('label', { class: 'spec-field' }, el('span', null, 'Pressure–temperature limits: °C, barg per line'), pt),
          el('div', null, el('div', { class: 'spec-sub' }, 'Valve codes'), el('div', { class: 'spec-grid' }, valves))),
        el('label', { class: 'spec-field spec-stress' }, el('span', null, 'Allowable stress for the wall check (B31.3 Table A-1): °C, MPa per line — empty skips the check'), stress),
        err,
      ],
      buttons: [{ label: 'Cancel' }, {
        label: 'Save', primary: true, onClick: () => {
          const out = { valves: {}, starter: false };
          for (const [k] of FIELDS) out[k] = inputs[k].value.trim();
          if (out.group && !L.FLANGE[out.group]) { err.textContent = `Flange material group must be ${Object.keys(L.FLANGE).join(', ')} or empty (empty skips the flange check).`; return false; }
          const p = textToPt(pt.value);
          if (p.error) { err.textContent = p.error; return false; }
          out.pt = p.pt;
          const st = textToPt(stress.value);
          if (st.error) { err.textContent = st.error.replace('pressure', 'stress'); return false; }
          out.stress = st.pt;
          for (const t in valveInputs) if (valveInputs[t].value.trim()) out.valves[t] = valveInputs[t].value.trim();
          const n = L.normalizeClass(out);
          if (!n) { err.textContent = 'The class needs a code.'; return false; }
          const clash = classes(doc).find(x => L.norm(x.code) === L.norm(n.code) && (!cls || L.norm(x.code) !== L.norm(cls.code)));
          if (clash) { err.textContent = `Class ${n.code} already exists.`; return false; }
          onSave(n);
          return true;
        },
      }],
    });
  }

  let mgr = null;
  function openManager() {
    const doc = appDoc();
    if (!doc) return;
    const list = el('div', { class: 'spec-list' });
    const commit = (label, fn) => { fn(); doc.commit(label); render(); };
    function render() {
      const cl = classes(doc);
      list.replaceChildren();
      if (!cl.length) list.append(el('p', { class: 'dim' }, 'No piping classes yet. Add a starter class below or create your own.'));
      for (const c of cl) {
        const n = usage(doc, c.code);
        const edit = el('button', { type: 'button', class: 'btn btn-sm', 'data-act': 'edit' }, 'Edit');
        const del = el('button', { type: 'button', class: 'btn btn-sm', 'data-act': 'delete' }, 'Delete');
        edit.addEventListener('click', () => editClass(doc, c, nc => commit(`Edit piping class ${nc.code}`, () => {
          saveClasses(doc, classes(doc).map(x => (L.norm(x.code) === L.norm(c.code) ? nc : x)));
          if (L.norm(nc.code) !== L.norm(c.code)) {
            doc.updateMany(doc.pipes().filter(p => L.norm(specOf(p)) === L.norm(c.code)).map(p => ({ id: p.id, patch: { props: { spec: nc.code } } })));
          }
        })));
        del.addEventListener('click', async () => {
          const ok = await UI.confirm(n ? `${n} line piece${n === 1 ? '' : 's'} use class ${c.code}. They keep the code but it will no longer be checked. Delete the class?` : `Delete class ${c.code}?`, { title: 'Delete piping class', okLabel: 'Delete', danger: true });
          if (ok) commit(`Delete piping class ${c.code}`, () => saveClasses(doc, classes(doc).filter(x => L.norm(x.code) !== L.norm(c.code))));
        });
        list.append(el('div', { class: 'spec-row', 'data-code': c.code },
          el('div', { class: 'spec-row-main' },
            el('div', { class: 'spec-row-title' }, el('b', { class: 'mono' }, c.code), ' ', c.name, c.starter ? el('span', { class: 'spec-badge', title: c.notes }, 'example') : null),
            el('div', { class: 'dim' }, [L.summary(c).split(' · ').slice(2).join(' · '), c.material, `${n} line piece${n === 1 ? '' : 's'}`].filter(Boolean).join(' · ')),
            L.flangeExcess(c).length ? el('div', { class: 'spec-err' }, excessText(c, L.flangeExcess(c))) : null),
          edit, del));
      }
      const missing = L.STARTERS.filter(s => !get(doc, s.code));
      starters.replaceChildren(...missing.map(s => {
        const b = el('button', { type: 'button', class: 'btn btn-sm', 'data-starter': s.code, title: s.service }, `+ ${s.code} ${s.name}`);
        b.addEventListener('click', () => commit(`Add piping class ${s.code}`, () => adopt(doc, s.code)));
        return b;
      }));
      startersWrap.hidden = !missing.length;
    }
    const starters = el('div', { class: 'spec-starters' });
    const startersWrap = el('div', null, el('div', { class: 'spec-sub' }, 'Starter classes (typical examples — check against your company classes)'), starters);
    render();
    const exportJson = () => {
      const data = { format: 'pid-designer.piping-classes', v: 1, classes: classes(doc) };
      UI.download(`${(doc.sheet && doc.sheet.title) || 'project'}-piping-classes.json`.replace(/[\\/:*?"<>|]+/g, '_'), JSON.stringify(data, null, 2), 'application/json');
    };
    const importJson = async () => {
      const f = await UI.pickFile('.json,application/json');
      if (!f) return;
      let data;
      try { data = JSON.parse(await f.text()); } catch (e) { UI.toast('That file is not valid JSON.', { type: 'error' }); return; }
      const inc = L.normalizeSettings({ classes: Array.isArray(data) ? data : data && data.classes }).classes;
      if (!inc.length) { UI.toast('No piping classes found in that file.', { type: 'error' }); return; }
      const have = classes(doc);
      const replaced = inc.filter(c => L.find(have, c.code)).length;
      commit(`Import ${inc.length} piping class${inc.length === 1 ? '' : 'es'}`, () => {
        const merged = have.filter(c => !L.find(inc, c.code)).concat(inc.map(c => Object.assign(c, { starter: false })));
        saveClasses(doc, merged);
      });
      UI.toast(`Imported ${inc.length} piping class${inc.length === 1 ? '' : 'es'}${replaced ? ` (${replaced} replaced)` : ''}.`, { type: 'success' });
    };
    mgr = UI.modal({
      title: 'Piping classes', width: 680, className: 'spec-modal',
      body: [list, startersWrap, el('p', { class: 'form-note' }, 'Set a line\'s class in its Spec field. Design pressure and temperature on the line are checked against the class limits in Check (Alt+K).')],
      buttons: [
        { label: 'Import…', left: true, onClick: () => { importJson(); return false; } },
        { label: 'Export…', left: true, onClick: () => { exportJson(); return false; } },
        { label: 'New class…', onClick: () => { editClass(doc, null, nc => commit(`Add piping class ${nc.code}`, () => saveClasses(doc, classes(doc).concat([nc])))); return false; } },
        { label: 'Close', primary: true },
      ],
      onClose: () => { mgr = null; },
    });
  }

  /* ---------------------------------------------- init ------------------------------------------------------ */

  function init() {
    registerLint();
    if (PID.Commands && PID.Commands.register) {
      PID.Commands.register('proc.specs', { label: 'Piping classes…', icon: 'layers', group: 'process', run: () => openManager() });
    }
    PID.bus.on('doc:commit', () => { if (document.getElementById('pid-spec-codes')) datalistId(); });
  }

  PID.Specs = {
    init, settings, classes, get, resolve, adopt, saveClasses, setLineSpec, designOf, propsSection, openManager, datalistId,
    wallFor, isProcPipe, RULES, DESIGN_KEYS, _textToPt: textToPt,
  };
})(window.PID);
