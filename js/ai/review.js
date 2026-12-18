/* P&ID Designer — AI design review (PID.AIReview), js/ai/review.js.
 *
 * "Review my P&ID": with a Claude API key the drawing summary (PID.AIEdit.summarize) and the drawing-check results
 * (PID.Lint) go to Claude, which answers through the 'report_review' tool (PID.AIClaude.review). Without a key the
 * offline review explains the drawing-check results in plain language and adds a built-in heuristic checklist plus a
 * short HAZOP-style what-if per main line. Both give the same review object, shown as rich cards in the Assistant
 * (PID.Chat) and exportable as a printable HTML / PDF report.
 *
 * Review object (JSON, stored in the chat history)
 *   {v:1, source:'claude'|'offline', model?, time, title, drawingNo, summary, note?,
 *    stats:{equipment, lines, instruments}, lint:{error, warning, info}, counts:{high, medium, low},
 *    findings:[{id, severity:'high'|'medium'|'low', category:'safety'|'operability'|'maintainability'|'standards'|'hazop',
 *               title, detail, items:[tags / line numbers], suggestion, suggestedOps?:[PID.AIEdit ops], rule?}],
 *    hazop:[{line, deviation, cause, consequence, safeguard, recommendation, items:[tags]}]}
 *
 * API
 *   offline(doc?) -> review                         built-in review (no network)
 *   run({engine:'claude'|'offline', signal, onProgress, model}) -> Promise<review>   Claude errors reject (AIError)
 *   normalize(raw, extra) -> review                  a 'report_review' tool input -> review object
 *   card(review, {onApply(ops, finding), onFocus(items), onExport(review, how), onRerun()}) -> HTMLElement
 *   focus(items)                                     select + zoom to tags / line numbers
 *   reportHTML(review) · printReport(review) · downloadReport(review)
 *   Command 'tools.review' (Tools menu, Assistant header, Check panel) -> PID.Chat.review()
 */
(function (PID) {
  'use strict';
  if (!PID) return;
  const UI = PID.UI;
  if (UI && UI.registerIcon && UI.hasIcon && !UI.hasIcon('clipboard-check')) {
    UI.registerIcon('clipboard-check', '<rect x="8" y="2.5" width="8" height="4" rx="1"/><path d="M16 4.5h2a2 2 0 0 1 2 2V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2h2"/><path d="M9 14l2 2 4-4.5"/>');
  }

  const str = v => (v === null || v === undefined ? '' : String(v));
  const up = v => str(v).trim().toUpperCase();
  const arr = v => (Array.isArray(v) ? v : v === null || v === undefined || v === '' ? [] : [v]);
  const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
  const esc = s => PID.escapeHTML(str(s));
  const appDoc = () => (PID.app && PID.app.doc) || null;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const safe = (fn, fb) => { try { return fn(); } catch (e) { console.error('[PID.AIReview]', e); return fb; } };
  const uniq = a => Array.from(new Set(a.filter(Boolean)));

  const SEV = {
    high: { label: 'High', order: 0 },
    medium: { label: 'Medium', order: 1 },
    low: { label: 'Low', order: 2 },
  };
  const CAT = {
    safety: { label: 'Safety', icon: 'alert' },
    operability: { label: 'Operability', icon: 'sliders' },
    maintainability: { label: 'Maintainability', icon: 'settings' },
    standards: { label: 'Standards', icon: 'book' },
    hazop: { label: 'HAZOP', icon: 'help' },
  };
  const normSev = s => {
    const k = str(s).toLowerCase();
    if (/^(high|critical|severe|major|error|danger)$/.test(k)) return 'high';
    if (/^(low|minor|info|note|suggestion|nit)$/.test(k)) return 'low';
    return 'medium';
  };
  const normCat = c => {
    const k = str(c).toLowerCase();
    if (CAT[k]) return k;
    if (/safe|relief|protect/.test(k)) return 'safety';
    if (/maint/.test(k)) return 'maintainability';
    if (/standard|doc|isa|tag|draft/.test(k)) return 'standards';
    if (/hazop|what.?if/.test(k)) return 'hazop';
    return 'operability';
  };

  /* ================================================================================================================
   * Drawing analysis (shared by the heuristics and the HAZOP rows)
   * ============================================================================================================== */

  function analyze(doc) {
    const E = PID.AIEdit && PID.AIEdit._helpers;
    const defOf = it => safe(() => (doc.symbolDef ? doc.symbolDef(it) : PID.Symbols.get(it.symbol)), null) || { id: it.symbol, name: it.symbol };
    const comps = doc.components();
    const pipes = doc.pipes();
    const byId = new Map(doc.items.map(i => [i.id, i]));
    const lt = p => (PID.LineTypes && PID.LineTypes.get ? PID.LineTypes.get(p.lineType) : null) || { group: 'process' };
    const isProc = p => lt(p).group !== 'signal';
    const cat = c => str(defOf(c).category);
    const isEquip = c => { const d = defOf(c); return !!d.equipment && !d.instrument; };
    const isInst = c => !!defOf(c).instrument;
    const isConn = c => /^conn\./.test(c.symbol);
    const name = c => (c ? (c.tag || (isConn(c) ? `[${up((c.props || {}).text || (c.props || {}).stream || defOf(c).name)}]` : defOf(c).name)) : '?');
    const kind = c => str(defOf(c).name).toLowerCase();
    const isPump = c => cat(c) === 'Pumps';
    const isComp = c => cat(c) === 'Compressors & Blowers';
    const isVessel = c => cat(c) === 'Vessels & Tanks' || /^(column|reactor)\./.test(c.symbol) || cat(c) === 'Separators & Filters' && /drum|separator|knock/i.test(defOf(c).name);
    const isReactor = c => /^reactor\./.test(c.symbol);
    const isHeater = c => /^(hx\.(heater|kettle|electric)|furnace)/.test(c.symbol) || /HEATER|REBOILER|VAPORI[SZ]ER/.test(up(c.desc));
    const isCV = c => cat(c) === 'Actuated Valves' && !!(PID.Symbols.portsWorld ? safe(() => PID.Symbols.portsWorld(c, defOf(c)), []) : []).some(p => p.id === 'sig');
    const fnOf = c => up((c.props || {}).fn || (/^inst\.p\.(\w+)/.exec(c.symbol) || [])[1] || (/^([A-Z]+)/.exec(up(c.tag)) || [])[1] || '');
    const loopOf = c => str((c.props || {}).loop) || (/-(\d+)/.exec(str(c.tag)) || [])[1] || '';
    const boxes = new Map();
    const boxOf = c => { if (!boxes.has(c.id)) boxes.set(c.id, safe(() => PID.Symbols.bboxWorld(c, defOf(c)), null)); return boxes.get(c.id); };

    // instruments: what each one measures (components or pipes), grouped by loop + variable letter
    const inst = comps.filter(isInst).map(c => ({ c, fn: fnOf(c), loop: loopOf(c), measures: new Set(), acts: new Set() }));
    const instById = new Map(inst.map(x => [x.c.id, x]));
    for (const p of pipes) {
      const ends = [p.from, p.to];
      for (let k = 0; k < 2; k++) {
        const me = ends[k], other = ends[1 - k];
        if (!me || !instById.has(me.item)) continue;
        const I = instById.get(me.item);
        if (p.lineType === 'connection') {
          if (other && other.port === 'tee') I.measures.add(other.item);
          else if (other && byId.get(other.item)) I.measures.add(other.item);
          else {
            const pt = k === 0 ? p.points[p.points.length - 1] : p.points[0];
            const hit = comps.find(c => !isInst(c) && boxOf(c) && PID.Geom.boxContains(PID.Geom.expandBox(boxOf(c), 8), pt));
            if (hit) I.measures.add(hit.id);
            else {
              const q = pipes.find(q => q !== p && isProc(q) && q.lineType !== 'connection' && q.points.some((a, i) => i && PID.Geom.distToSegment(pt, q.points[i - 1], a).d < 6));
              if (q) I.measures.add(q.id);
            }
          }
        } else if (other && byId.get(other.item) && byId.get(other.item).type === 'component' && !instById.has(other.item)) I.acts.add(other.item);
      }
    }
    // what a measurement point stands for: a primary element (FE, TW, AE …) -> the line / equipment it sits in;
    // a line -> the equipment at both ends of its run (an LT tapped on a vessel's drain line measures the vessel)
    const isPassC = c => { const d = defOf(c); return !!d.inline && !d.equipment && !d.instrument; };
    const runEnds = p => {
      const out = [];
      for (const end0 of ['from', 'to']) {
        let cur = p, end = end0;
        for (let g = 0; g < 30; g++) {
          const e = cur[end];
          if (!e || e.port === 'tee') break;
          const c = byId.get(e.item);
          if (!c || c.type !== 'component') break;
          if (!isPassC(c)) { out.push(c.id); break; }
          const nx = doc.connectedPipes(c.id).find(q => q.id !== cur.id && isProc(q) && q.lineType !== 'connection');
          if (!nx) break;
          end = nx.from && nx.from.item === c.id ? 'to' : 'from';
          cur = nx;
        }
      }
      return out;
    };
    for (const I of inst) {
      const add = new Set(I.measures);
      for (const id of I.measures) {
        const it = byId.get(id);
        if (!it) continue;
        if (it.type === 'pipe') { runEnds(it).forEach(x => add.add(x)); continue; }
        if (isEquip(it)) continue;
        const ps = doc.connectedPipes(it.id).filter(q => isProc(q) && q.lineType !== 'connection');
        for (const q of ps) { add.add(q.id); runEnds(q).forEach(x => add.add(x)); }
        if (!ps.length) {
          const b = boxOf(it);
          const ctr = b ? [b.x + b.w / 2, b.y + b.h / 2] : null;
          const host = ctr && comps.find(c => c !== it && isEquip(c) && boxOf(c) && PID.Geom.boxContains(PID.Geom.expandBox(boxOf(c), 12), ctr));
          if (host) add.add(host.id);
        }
      }
      I.measures = add;
    }
    // loop groups share what they measure / act on
    const groups = new Map();
    for (const I of inst) {
      if (!I.loop || !I.fn) continue;
      const k = I.loop + '|' + I.fn.charAt(0);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(I);
    }
    for (const g of groups.values()) {
      const m = new Set(), a = new Set();
      g.forEach(I => { I.measures.forEach(x => m.add(x)); I.acts.forEach(x => a.add(x)); });
      g.forEach(I => { I.measuresAll = m; I.actsAll = a; });
    }
    inst.forEach(I => { I.measuresAll = I.measuresAll || I.measures; I.actsAll = I.actsAll || I.acts; });
    /** Instruments on any of `ids` whose function starts with one of the letters ('L', 'T', 'PI' ...). */
    const instOn = (ids, re) => { const s = new Set(arr(ids)); return inst.filter(I => re.test(I.fn) && Array.from(I.measuresAll).some(x => s.has(x))); };

    // main process runs between equipment / connectors through in-line items
    const runs = [];
    const seen = new Set();
    if (E) {
      for (const c of comps) {
        if (!(isEquip(c) || isConn(c))) continue;
        for (const fp of E.flowPorts(doc, c, 'out').filter(x => x.main)) {
          const r = E.sideRun(doc, c.id, fp.port.id);
          if (!r.steps.length || seen.has(r.steps[0].pipe.id)) continue;
          r.steps.forEach(s => seen.add(s.pipe.id));
          const to = r.end.kind === 'comp' ? r.end.comp : r.end.kind === 'tee' ? byId.get(r.end.host) : null;
          const pipesOf = r.steps.map(s => s.pipe);
          runs.push({
            from: c, to, toKind: r.end.kind, items: r.items, pipes: pipesOf, ids: pipesOf.map(p => p.id),
            lineNos: uniq(pipesOf.map(p => p.lineNo)), fluid: uniq(pipesOf.map(p => up((p.props || {}).fluid)))[0] || '',
            utility: pipesOf.every(p => p.lineType === 'utility'),
          });
        }
      }
    }
    return { doc, comps, pipes, byId, defOf, cat, isEquip, isInst, isConn, isPump, isComp, isVessel, isReactor, isHeater, isCV, name, kind, fnOf, inst, instOn, runs, isProc };
  }

  /* ================================================================================================================
   * Offline review: drawing check explained + heuristic checklist + HAZOP what-if
   * ============================================================================================================== */

  const LINT_INFO = {
    'pipe.dangling': { cat: 'standards', sev: 'medium', why: 'A line with a loose end leaves the reader guessing where the fluid goes; on site it can mean an open, unblinded pipe end.', fix: 'Connect the line to its equipment, or end it with an off-page connector or a blind.' },
    'port.unconnected': { cat: 'standards', sev: 'low', why: 'An open nozzle should be connected or shown blinded so nobody assumes it is in service.', fix: 'Connect it, or mark it as a spare nozzle with a blind flange.' },
    'pipe.lineNo': { cat: 'standards', sev: 'low', why: 'Line numbers tie the P&ID to the line list, the isometrics and the pressure-test packs.', fix: 'Give every process and utility line a line number.' },
    'tag.duplicate': { cat: 'standards', sev: 'medium', why: 'Two items with the same tag break the equipment and instrument lists and confuse operators.', fix: 'Renumber one of them.' },
    'pump.checkValve': { cat: 'safety', sev: 'medium', why: 'Without a check valve liquid can flow back through a stopped pump: it may spin backwards, drain the system downstream or overpressure the suction side.', fix: 'Add a check valve on the discharge, between the pump and its discharge isolation valve.' },
    'pump.isolation': { cat: 'maintainability', sev: 'medium', why: 'A pump cannot be taken out for repair safely without isolation valves on both suction and discharge.', fix: 'Add suction and discharge isolation (gate) valves.' },
    'vessel.relief': { cat: 'safety', sev: 'high', why: 'A vessel that can be blocked in, overfilled by a pump or exposed to fire needs protection against overpressure.', fix: 'Add a pressure safety valve (a vent or breather valve for an atmospheric tank) and show where it discharges.' },
    'cv.signal': { cat: 'operability', sev: 'medium', why: 'A control valve without a signal from its controller cannot act; the loop is incomplete as drawn.', fix: 'Connect the controller output to the valve actuator.' },
    'cv.bypass': { cat: 'operability', sev: 'low', why: 'Block valves and a bypass let the plant keep running while the control valve is repaired.', fix: 'Add block valves and a globe-valve bypass where continuous operation matters.' },
    'inst.loop': { cat: 'standards', sev: 'low', why: 'ISA-5.1 tags need a loop number so instruments can be found in the loop diagrams and the instrument index.', fix: 'Give the instrument a loop number.' },
    'inst.unconnected': { cat: 'standards', sev: 'low', why: 'An instrument that is not connected to the process or to its loop does not show what it measures.', fix: 'Connect it to the line or equipment it measures.' },
    'loop.incomplete': { cat: 'operability', sev: 'medium', why: 'A controller needs a measurement and a final element; otherwise the loop cannot work.', fix: 'Add the missing transmitter or control valve and the signal lines.' },
    'hx.side': { cat: 'operability', sev: 'medium', why: 'An exchanger with one side unconnected cannot transfer heat as drawn.', fix: 'Connect both the process side and the utility side.' },
    'line.mismatch': { cat: 'standards', sev: 'low', why: 'A change of line number, size or type without a fitting or spec break is usually a drawing error.', fix: 'Check the line data on both sides.' },
    'sheet.bounds': { cat: 'standards', sev: 'low', why: 'Items outside the frame or over the title block do not print properly.', fix: 'Move them inside the drawing area.' },
    'equip.overlap': { cat: 'standards', sev: 'low', why: 'Overlapping symbols are hard to read and easy to misinterpret.', fix: 'Move the symbols apart.' },
    'offpage.text': { cat: 'standards', sev: 'low', why: 'An off-page connector must say what the stream is and where it comes from or goes to.', fix: 'Fill in the connector text and reference.' },
  };

  function tagsOf(doc, ids) {
    return uniq(arr(ids).map(id => { const it = doc.get(id); return it ? (it.tag || (it.type === 'pipe' ? it.lineNo : '')) : ''; }));
  }

  function lintFindings(doc, issues) {
    const out = [];
    const byRule = new Map();
    for (const is of issues) {
      if (!byRule.has(is.rule)) byRule.set(is.rule, []);
      byRule.get(is.rule).push(is);
    }
    for (const [rule, list] of byRule) {
      const info = LINT_INFO[rule] || { cat: 'standards', sev: list[0].severity === 'error' ? 'medium' : 'low', why: '', fix: '' };
      let sev = info.sev;
      if (list.some(i => i.severity === 'error') && sev === 'low') sev = 'medium';
      const items = uniq([].concat(...list.map(i => tagsOf(doc, i.items))));
      const ops = [];
      for (const is of list) {
        const t = tagsOf(doc, is.items)[0];
        if (!t) continue;
        if (rule === 'vessel.relief') ops.push({ op: 'relief', on: t });
        else if (is.fixable || /^(pump\.checkValve|cv\.bypass)$/.test(rule)) ops.push({ op: 'checkFix', rule, items: [t] });
      }
      const title = list.length === 1 ? list[0].message : `${list[0].ruleTitle || rule} (${list.length})`;
      out.push({
        severity: sev, category: info.cat, title, rule,
        detail: (list.length > 1 ? list.slice(0, 6).map(i => i.message).join('; ') + (list.length > 6 ? '; …' : '') + '. ' : '') + info.why,
        items, suggestion: info.fix, suggestedOps: ops.length ? ops : undefined,
      });
    }
    return out;
  }

  function heuristics(A, lintRules) {
    const out = [];
    const doc = A.doc;
    const E = PID.AIEdit && PID.AIEdit._helpers;
    const has = r => lintRules.has(r);
    const push = f => out.push(f);
    const equip = A.comps.filter(A.isEquip);
    const pumps = equip.filter(A.isPump);
    // pumps: strainer, discharge pressure gauge, spare
    const noStrainer = [], noPI = [], single = [];
    for (const p of pumps) {
      if (!p.tag) continue;
      const ins = E ? E.flowPorts(doc, p, 'in').filter(x => x.main) : [];
      const outs = E ? E.flowPorts(doc, p, 'out').filter(x => x.main) : [];
      if (ins.length) {
        const r = E.sideRun(doc, p.id, ins[0].port.id);
        if (!r.items.some(i => /strainer|filter/.test(i.symbol))) noStrainer.push(p.tag);
      }
      if (outs.length) {
        const r = E.sideRun(doc, p.id, outs[0].port.id);
        const ids = r.steps.map(s => s.pipe.id).concat([p.id]);
        const gauges = A.comps.filter(c => /^elem\.gauge/.test(c.symbol) && doc.connectedPipes(c.id).some(q => ids.indexOf(q.id) >= 0 || [q.from, q.to].some(e => e && ids.indexOf(e.item) >= 0)));
        if (!A.instOn(ids, /^P/).length && !gauges.length) noPI.push(p.tag);
      }
      const base = up(p.tag).replace(/(\d)[A-Z]$/, '$1');
      if (!pumps.some(q => q !== p && q.tag && up(q.tag).replace(/(\d)[A-Z]$/, '$1') === base)) single.push(p.tag);
    }
    if (noStrainer.length) push({
      severity: 'low', category: 'maintainability', title: `No suction strainer on ${noStrainer.join(', ')}`, items: noStrainer,
      detail: 'Debris from tanks and new pipework can damage pump impellers and seals, especially at start-up.',
      suggestion: 'Add a strainer (Y-type or basket) on the pump suction, with a pressure gauge to see when it is blocked.',
      suggestedOps: noStrainer.map(t => ({ op: 'insertInline', on: `${t} suction`, kind: 'strainer' })),
    });
    if (noPI.length) push({
      severity: 'low', category: 'operability', title: `No discharge pressure indication on ${noPI.join(', ')}`, items: noPI,
      detail: 'Without a pressure gauge on the discharge, operators cannot see whether the pump is delivering or running against a closed valve.',
      suggestion: 'Add a local pressure indicator (PI) on each pump discharge.',
      suggestedOps: [{ op: 'add', topology: { equipment: [], lines: [], instruments: noPI.map(t => ({ fn: 'PI', on: `${t} discharge`, loc: 'field' })) } }],
    });
    if (single.length && pumps.length) push({
      severity: 'low', category: 'operability', title: `No spare for ${single.join(', ')}`, items: single,
      detail: 'A single pump in continuous service stops the unit when it trips or needs maintenance.',
      suggestion: 'Consider an installed spare (duty / standby A/B pumps with common suction and discharge headers).',
      suggestedOps: single.slice(0, 3).map(t => ({ op: 'replaceWithParallel', tag: t, count: 2, standby: true })),
    });
    // vessels: level measurement and high-level protection
    const noLevel = [], noHigh = [];
    for (const v of equip.filter(A.isVessel)) {
      if (!v.tag || /^column\./.test(v.symbol) && false) continue;
      const lv = A.instOn([v.id], /^L/);
      if (!lv.length) noLevel.push(v.tag);
      else if (!lv.some(I => /(AH|SH|AHH|SHH)$/.test(I.fn))) noHigh.push(v.tag);
    }
    if (noLevel.length) push({
      severity: 'medium', category: 'safety', title: `No level measurement on ${noLevel.join(', ')}`, items: noLevel,
      detail: 'Liquid inventory cannot be seen: the vessel can overfill (release, liquid carry-over) or run dry (pump damage) unnoticed.',
      suggestion: 'Add a level transmitter / indicator, and level control where the level must be held.',
      suggestedOps: [{ op: 'add', topology: { equipment: [], lines: [], instruments: noLevel.map(t => ({ fn: 'LI', on: t, loc: 'dcs' })) } }],
    });
    if (noHigh.length) push({
      severity: 'medium', category: 'safety', title: `No high-level alarm on ${noHigh.join(', ')}`, items: noHigh,
      detail: 'The level controller is the only protection against overfilling; if it fails, nothing warns the operator.',
      suggestion: 'Add an independent high-level alarm or switch (LAH / LSH), separate from the control loop.',
      suggestedOps: [{ op: 'add', topology: { equipment: [], lines: [], instruments: noHigh.map(t => ({ fn: 'LSH', on: t, loc: 'dcs' })) } }],
    });
    // reactors and heaters: temperature
    const noTempR = equip.filter(A.isReactor).filter(r => r.tag && !A.instOn([r.id].concat(A.runs.filter(x => x.from === r).flatMap(x => x.ids)), /^T/).length).map(r => r.tag);
    if (noTempR.length) push({
      severity: 'high', category: 'safety', title: `No temperature measurement on ${noTempR.join(', ')}`, items: noTempR,
      detail: 'Reaction temperature is the first sign of a runaway; without it there is no alarm and no basis for cooling or feed cut-off.',
      suggestion: 'Add temperature control (TIC) with a high-temperature alarm, and consider an independent high-temperature trip.',
      suggestedOps: [{ op: 'add', topology: { equipment: [], lines: [], instruments: noTempR.map(t => ({ fn: 'TIC', on: t, loc: 'dcs' })) } }],
    });
    const noTempH = equip.filter(A.isHeater).filter(h => h.tag && !A.instOn([h.id].concat(A.runs.filter(x => x.from === h).flatMap(x => x.ids)), /^T/).length).map(h => h.tag);
    if (noTempH.length) push({
      severity: 'medium', category: 'safety', title: `No outlet temperature control on ${noTempH.join(', ')}`, items: noTempH,
      detail: 'Without outlet temperature control the heater can overheat the process fluid when the flow drops.',
      suggestion: 'Add a temperature controller on the heater outlet acting on the heating medium, with a high-temperature alarm.',
      suggestedOps: [{ op: 'add', topology: { equipment: [], lines: [], instruments: noTempH.map(t => ({ fn: 'TIC', on: `${t} outlet`, loc: 'dcs' })) } }],
    });
    // control valves: fail position
    const noFail = A.comps.filter(c => A.isCV(c) && c.tag && (!(c.props || {}).fail || (c.props || {}).fail === 'none')).map(c => c.tag);
    if (noFail.length) push({
      severity: 'medium', category: 'safety', title: `Fail position not stated for ${noFail.join(', ')}`, items: noFail,
      detail: 'On loss of air or signal every control valve goes to a defined position; the drawing must show whether that is open or closed so the safe state can be checked.',
      suggestion: 'Decide the safe position (usually fail-closed on feeds and heating, fail-open on cooling) and mark FO / FC.',
      suggestedOps: noFail.map(t => ({ op: 'set', tag: t, props: { fail: 'FC' } })),
    });
    // relief valves without a shown destination
    const psvOpen = A.comps.filter(c => /^relief\.(psv|prv|safety)/.test(c.symbol) && c.tag && !doc.connectedPipes(c.id).some(p => p.from && p.from.item === c.id && p.from.port === 'out' && p.to)).map(c => c.tag);
    if (psvOpen.length) push({
      severity: 'medium', category: 'safety', title: `Relief discharge not shown for ${psvOpen.join(', ')}`, items: psvOpen,
      detail: 'Where a relief valve discharges (flare, closed drain, safe location) decides whether its release is safe.',
      suggestion: 'Draw the outlet line to the flare / vent header or a "TO ATMOSPHERE (SAFE LOCATION)" flag.',
    });
    // line sizes
    const noSize = uniq(A.pipes.filter(p => A.isProc(p) && p.lineType !== 'connection' && p.lineNo && !(p.props || {}).size).map(p => p.lineNo));
    if (noSize.length) push({
      severity: 'low', category: 'standards', title: `${plural(noSize.length, 'line')} without a size`, items: noSize.slice(0, 12),
      detail: `Line sizes are missing on ${noSize.slice(0, 8).join(', ')}${noSize.length > 8 ? ' …' : ''}. Sizes are needed for the line list, hydraulics and procurement.`,
      suggestion: 'Add the nominal size to each line (for example 3" or DN80).',
    });
    // equipment descriptions
    const noDesc = equip.filter(c => c.tag && !str(c.desc).trim()).map(c => c.tag);
    if (noDesc.length) push({
      severity: 'low', category: 'standards', title: `No service description on ${noDesc.slice(0, 6).join(', ')}${noDesc.length > 6 ? ' …' : ''}`, items: noDesc,
      detail: 'Equipment should carry its service name (e.g. FEED PUMP) so the drawing reads without the equipment list.',
      suggestion: 'Fill in the description of each equipment item.',
    });
    // compressors: suction knock-out
    for (const k of equip.filter(A.isComp)) {
      const r = A.runs.find(x => x.to === k);
      if (k.tag && (!r || !A.isVessel(r.from))) push({
        severity: 'medium', category: 'safety', title: `No suction knock-out drum before ${k.tag}`, items: [k.tag],
        detail: 'Liquid droplets entering a compressor cause severe damage; a knock-out drum with level alarm protects it.',
        suggestion: 'Add a suction knock-out drum with high-level alarm and trip upstream of the compressor.',
      });
    }
    void has;
    return out;
  }

  /** HAZOP-style what-if rows per main process line. */
  function hazopRows(A) {
    const rows = [];
    const doc = A.doc;
    const tagOr = c => (c ? A.name(c) : 'off-sheet');
    const lineName = r => (r.lineNos.length ? r.lineNos.join(' / ') : `${tagOr(r.from)} → ${tagOr(r.to)}`);
    const runs = A.runs.filter(r => !r.utility && (A.isEquip(r.from) || (r.to && A.isEquip(r.to)))).slice(0, 14);
    const list = (xs, none) => (xs.length ? xs.join('; ') : none || 'None shown');
    for (const r of runs) {
      const from = r.from, to = r.to && r.to.type === 'component' ? r.to : null;
      const route = `${tagOr(from)} → ${to ? tagOr(to) : 'header'}`;
      const cvs = r.items.filter(A.isCV);
      const checks = r.items.filter(i => /^valve\.(check|stopcheck)/.test(i.symbol));
      const flowI = A.instOn(r.ids, /^F/);
      const items = uniq([from.tag, to && to.tag].concat(r.items.map(i => i.tag)));
      const lineLbl = r.lineNos.length ? `${r.lineNos.join(" / ")} (${route})` : route;
      if (A.isPump(from) || A.isComp(from)) {
        const sg = [];
        if (flowI.length) sg.push(`flow measurement ${flowI.map(I => I.c.tag).filter(Boolean).join(', ')}`);
        const pi = A.instOn(r.ids.concat([from.id]), /^P/);
        if (pi.length) sg.push(`pressure indication ${pi.map(I => I.c.tag).filter(Boolean).join(', ')}`);
        rows.push({
          line: lineLbl, deviation: 'No / less flow', items,
          cause: `${from.tag} trips or loses suction; a valve downstream is closed by mistake${cvs.length ? `; ${cvs.map(c => c.tag).join(', ')} fails closed` : ''}.`,
          consequence: `${to ? tagOr(to) + ' is starved; ' : ''}${from.tag} may run dead-headed and overheat (seal damage, possible release).`,
          safeguard: list(sg),
          recommendation: flowI.length ? 'Confirm a low-flow alarm on the flow loop and minimum-flow protection for the pump.' : 'Add flow indication with a low-flow alarm, and minimum-flow protection (recycle or trip) for the pump.',
        });
        rows.push({
          line: lineLbl, deviation: 'Reverse flow', items,
          cause: `${from.tag} stops while the pressure downstream is higher.`,
          consequence: 'Back-flow into the suction side; the pump can spin backwards; the source vessel can overfill.',
          safeguard: list(checks.map(c => `check valve${c.tag ? ' ' + c.tag : ''}`)),
          recommendation: checks.length ? 'Keep the check valve in the inspection programme.' : `Install a check valve on the ${from.tag} discharge.`,
        });
      } else if (to && A.isVessel(to)) {
        const lv = A.instOn([to.id], /^L/);
        const high = lv.filter(I => /(AH|SH|AHH|SHH)$/.test(I.fn));
        const psv = A.comps.filter(c => /^relief\./.test(c.symbol) && doc.connectedPipes(c.id).some(p => [p.from, p.to].some(e => e && e.item === to.id)));
        rows.push({
          line: lineLbl, deviation: 'More flow / high level', items,
          cause: `${cvs.length ? cvs.map(c => c.tag).join(', ') + ' fails open; ' : ''}the outlet of ${to.tag} is blocked or its level control fails.`,
          consequence: `${to.tag} overfills: liquid into the vent or relief system, possible release; overpressure if it is blocked in.`,
          safeguard: list(lv.map(I => I.c.tag).filter(Boolean).concat(psv.map(c => c.tag || 'relief valve'))),
          recommendation: high.length ? 'Check that the high-level alarm is independent of the control loop.' : `Add an independent high-level alarm or trip on ${to.tag}${psv.length ? '' : ' and overpressure protection'}.`,
        });
      } else if (to && A.isHeater(to)) {
        const tI = A.instOn([to.id].concat(A.runs.filter(x => x.from === to).flatMap(x => x.ids)), /^T/);
        rows.push({
          line: lineLbl, deviation: 'Less flow through the heater', items,
          cause: `Low feed from ${tagOr(from)} or a blocked line while heating continues.`,
          consequence: `The fluid in ${to.tag} overheats: degradation, vaporisation or tube damage.`,
          safeguard: list(tI.map(I => I.c.tag).filter(Boolean)),
          recommendation: tI.length ? 'Add a low-flow interlock that cuts the heating medium.' : `Add outlet temperature control with a high-temperature alarm on ${to.tag}.`,
        });
      } else {
        rows.push({
          line: lineLbl, deviation: 'No flow', items,
          cause: `Blockage, a closed valve or loss of supply from ${tagOr(from)}.`,
          consequence: `${to ? tagOr(to) : 'The downstream unit'} loses feed; upstream pressure or level rises.`,
          safeguard: list(flowI.map(I => I.c.tag).filter(Boolean).concat(cvs.map(c => `${c.tag} (${(c.props || {}).fail || 'fail position?'})`))),
          recommendation: flowI.length ? 'Confirm alarms on the flow loop.' : 'Consider flow indication on this line.',
        });
      }
      if (rows.length >= 16) break;
    }
    return rows;
  }

  function stats(doc) {
    const A = analyze(doc);
    return {
      equipment: A.comps.filter(A.isEquip).length,
      lines: uniq(A.pipes.filter(p => A.isProc(p) && p.lineType !== 'connection').map(p => p.lineNo || p.id)).length,
      instruments: A.comps.filter(A.isInst).length,
    };
  }
  function docInfo(doc) {
    const tb = (doc.sheet && doc.sheet.titleBlock) || {};
    const P = PID.Projects && PID.Projects.current ? safe(() => PID.Projects.current(), null) : null;
    return { title: str((P && P.name) || tb.title || tb.subtitle || 'P&ID'), drawingNo: str(tb.drawingNo), rev: str(tb.rev), subtitle: str(tb.subtitle) };
  }
  const lintCounts = issues => ({ error: issues.filter(i => i.severity === 'error').length, warning: issues.filter(i => i.severity === 'warning').length, info: issues.filter(i => i.severity === 'info').length });

  function finish(rv) {
    rv.findings = rv.findings.map((f, i) => Object.assign({ id: 'f' + (i + 1) }, f));
    rv.findings.sort((a, b) => SEV[a.severity].order - SEV[b.severity].order);
    rv.findings.forEach((f, i) => { f.id = 'f' + (i + 1); });
    rv.counts = { high: 0, medium: 0, low: 0 };
    rv.findings.forEach(f => { rv.counts[f.severity]++; });
    return rv;
  }

  /** Built-in review of the drawing (no network). */
  function offline(doc) {
    doc = doc || appDoc();
    if (!doc) return null;
    const issues = PID.Lint && PID.Lint.run ? safe(() => PID.Lint.run(doc), []) : [];
    const A = analyze(doc);
    const lintRules = new Set(issues.map(i => i.rule));
    const findings = lintFindings(doc, issues).concat(heuristics(A, lintRules));
    const info = docInfo(doc);
    const rv = finish({
      v: 1, source: 'offline', time: Date.now(), title: info.title, drawingNo: info.drawingNo, rev: info.rev,
      stats: stats(doc), lint: lintCounts(issues), findings, hazop: hazopRows(A),
    });
    const top = rv.findings.filter(f => f.severity === 'high').slice(0, 2).map(f => f.title);
    rv.summary = !A.comps.length ? 'The drawing is empty, so there is nothing to review yet.'
      : `Offline review of ${plural(rv.stats.equipment, 'equipment item')}, ${plural(rv.stats.lines, 'line')} and ${plural(rv.stats.instruments, 'instrument')}: ` +
        `${rv.counts.high} high, ${rv.counts.medium} medium and ${rv.counts.low} low findings` +
        (top.length ? `. Most important: ${top.join('; ')}.` : rv.findings.length ? '.' : '. Nothing stands out.');
    rv.note = PID.AIClaude && PID.AIClaude.hasKey() ? 'Built-in rules and checklist only; Claude was not used for this review.' : 'Built-in rules and checklist only. With a Claude API key the review is written by Claude for this specific design.';
    return rv;
  }

  /** A 'report_review' tool input -> review object (validated; suggested ops checked against the drawing). */
  function normalize(raw, extra) {
    raw = isObj(raw) ? raw : {};
    const doc = (extra && extra.doc) || appDoc();
    const E = PID.AIEdit;
    const findings = arr(raw.findings).filter(isObj).slice(0, 30).map(f => {
      const o = {
        severity: normSev(f.severity), category: normCat(f.category), title: str(f.title).trim() || 'Finding',
        detail: str(f.detail).trim(), items: uniq(arr(f.items).map(x => str(x).trim())).slice(0, 12), suggestion: str(f.suggestion).trim(),
      };
      const ops = arr(f.suggestedOps).filter(isObj);
      if (ops.length && E && doc) {
        const v = safe(() => E.validate(ops, { doc }), null);
        if (v && v.ok) o.suggestedOps = ops;
        else if (v) { o.suggestedOps = ops; o.opsWarning = v.errors.slice(0, 3).join(' '); }
      }
      return o;
    });
    const hazop = arr(raw.hazop).filter(isObj).slice(0, 30).map(h => ({
      line: str(h.line).trim(), deviation: str(h.deviation).trim(), cause: str(h.cause).trim(), consequence: str(h.consequence).trim(),
      safeguard: str(h.safeguard).trim() || 'None shown', recommendation: str(h.recommendation).trim(), items: uniq(arr(h.items).map(x => str(x).trim())),
    })).filter(h => h.line || h.deviation);
    const info = doc ? docInfo(doc) : { title: 'P&ID', drawingNo: '', rev: '' };
    const issues = doc && PID.Lint ? safe(() => PID.Lint.run(doc), []) : [];
    const rv = finish(Object.assign({
      v: 1, source: 'claude', time: Date.now(), title: info.title, drawingNo: info.drawingNo, rev: info.rev,
      summary: str(raw.summary).trim(), stats: doc ? stats(doc) : {}, lint: lintCounts(issues), findings,
      hazop: hazop.length ? hazop : (doc ? hazopRows(analyze(doc)) : []),
    }, extra && extra.model ? { model: extra.model } : {}));
    if (!hazop.length && rv.hazop.length) rv.hazopNote = 'Claude returned no what-if rows; these come from the built-in checklist.';
    return rv;
  }

  /** Run a review: Claude when engine is 'claude' (errors reject), otherwise offline. */
  async function run(opts) {
    opts = opts || {};
    const doc = appDoc();
    if (!doc) throw new Error('No drawing is open.');
    if (opts.engine !== 'claude' || !PID.AIClaude) {
      await new Promise(r => setTimeout(r, 120));
      return offline(doc);
    }
    const lint = PID.Lint && PID.Lint.describe ? safe(() => PID.Lint.describe(doc, 40), '') : '';
    const r = await PID.AIClaude.review({ doc, lint, signal: opts.signal, onProgress: opts.onProgress, model: opts.model });
    if (r.type !== 'review') {
      const rv = offline(doc);
      rv.note = 'Claude answered without a structured review, so the built-in review is shown.' + (r.text ? ' Claude said: ' + r.text.slice(0, 400) : '');
      return rv;
    }
    return normalize(r.review, { doc, model: r.model });
  }

  /* ================================================================================================================
   * Focus: select + zoom to tags / line numbers
   * ============================================================================================================== */

  function idsFor(doc, items) {
    const E = PID.AIEdit && PID.AIEdit._helpers;
    const ids = [];
    for (const t of arr(items)) {
      const s = str(t).replace(/\s+(discharge|suction|outlet|inlet|top|bottom)$/i, '').trim();
      const c = E ? E.findComp(doc, s) : doc.findByTag && doc.findByTag(s);
      if (c) { ids.push(c.id); continue; }
      if (E) for (const p of E.pipesByLine(doc, s)) ids.push(p.id);
    }
    return uniq(ids);
  }
  function focus(items) {
    const doc = appDoc();
    const Ed = PID.Editor;
    if (!doc || !Ed) return false;
    const ids = idsFor(doc, items);
    if (!ids.length) { UI.toast(`${arr(items).join(', ')} ${arr(items).length === 1 ? 'is' : 'are'} not on the drawing.`, { type: 'warn' }); return false; }
    if (PID.View3D && PID.View3D.isActive && PID.View3D.isActive()) safe(() => PID.View3D.hide());
    safe(() => Ed.select(ids));
    let box = null;
    for (const id of ids) { const b = safe(() => doc.itemBounds(id, { label: true }), null); if (b) box = box ? PID.Geom.unionBox(box, b) : b; }
    if (box && Ed.fitBox) {
      const vb = Ed.visibleBounds ? Ed.visibleBounds() : null;
      const inView = vb && box.x >= vb.x && box.y >= vb.y && box.x + box.w <= vb.x + vb.w && box.y + box.h <= vb.y + vb.h && (vb.w < 6 * Math.max(box.w, 60));
      if (!inView) safe(() => Ed.fitBox(PID.Geom.expandBox(box, Math.max(80, 0.4 * Math.max(box.w, box.h))), { margin: 40, maxZoom: 1.6 }));
    }
    if (PID.AIEdit && PID.AIEdit.highlightItems) PID.AIEdit.highlightItems(ids, { timeout: 2600 });
    return true;
  }

  /* ================================================================================================================
   * Card (chat)
   * ============================================================================================================== */

  const el = (tag, attrs, ...kids) => UI.el(tag, attrs || {}, ...kids);
  const iconEl = (name, size) => { const t = document.createElement('template'); t.innerHTML = UI.icon(UI.hasIcon && !UI.hasIcon(name) ? 'info' : name, size || 14); return t.content.firstChild; };
  function timeText(t) {
    const d = new Date(t);
    const pad = n => String(n).padStart(2, '0');
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function sourceLabel(rv) {
    if (rv.source !== 'claude') return 'Offline review';
    const A = PID.AIClaude;
    return A ? A.modelLabel(rv.model || A.settings().model) : 'Claude';
  }

  function tagChips(items, ctx) {
    const wrap = el('div', { class: 'rv-tags' });
    for (const t of arr(items).slice(0, 10)) {
      const b = el('button', { type: 'button', class: 'rv-tag', 'data-tip': 'Select on the sheet', 'data-tip-pos': 'top' }, t);
      b.addEventListener('click', e => { e.stopPropagation(); (ctx.onFocus || focus)([t]); });
      wrap.appendChild(b);
    }
    return wrap;
  }

  function findingNode(f, ctx) {
    const node = el('div', { class: `rv-item sev-${f.severity}`, role: 'listitem', dataset: { finding: f.id } });
    const head = el('button', { type: 'button', class: 'rv-item-head', 'aria-label': `${SEV[f.severity].label}: ${f.title}` });
    head.appendChild(el('span', { class: 'rv-sev', 'aria-hidden': 'true' }));
    head.appendChild(el('span', { class: 'rv-item-title' }, f.title));
    head.appendChild(el('span', { class: `rv-cat cat-${f.category}` }, (CAT[f.category] || CAT.operability).label));
    head.addEventListener('click', () => { if (f.items && f.items.length) (ctx.onFocus || focus)(f.items); });
    node.appendChild(head);
    if (f.detail) node.appendChild(el('div', { class: 'rv-detail' }, f.detail));
    if (f.items && f.items.length) node.appendChild(tagChips(f.items, ctx));
    if (f.suggestion) node.appendChild(el('div', { class: 'rv-sugg' }, iconEl('check-circle', 12), el('span', {}, f.suggestion)));
    if (f.suggestedOps && f.suggestedOps.length && ctx.onApply) {
      const act = el('div', { class: 'rv-item-actions' });
      const b = el('button', { type: 'button', class: 'btn btn-sm rv-apply', 'data-tip': 'Preview the change on the sheet first', 'data-tip-pos': 'top' }, iconEl('edit', 13), 'Apply suggestion');
      b.addEventListener('click', e => { e.stopPropagation(); ctx.onApply(f.suggestedOps, f); });
      act.appendChild(b);
      const n = f.suggestedOps.length;
      act.appendChild(el('span', { class: 'rv-ops-n' }, plural(n, 'change')));
      node.appendChild(act);
    }
    return node;
  }

  function hazopNode(rv, ctx) {
    const d = el('details', { class: 'rv-hazop' });
    d.appendChild(el('summary', {}, iconEl('help', 13), el('span', {}, `What-if (HAZOP) — ${plural(rv.hazop.length, 'row')}`)));
    const list = el('div', { class: 'rv-hz-list' });
    for (const h of rv.hazop) {
      const row = el('div', { class: 'rv-hz' });
      const top = el('div', { class: 'rv-hz-top' }, el('span', { class: 'rv-hz-dev' }, h.deviation), el('span', { class: 'rv-hz-line', title: h.line }, h.line));
      row.appendChild(top);
      const dl = el('dl', { class: 'rv-hz-dl' });
      for (const [k, v] of [['Cause', h.cause], ['Consequence', h.consequence], ['Safeguards', h.safeguard], ['Action', h.recommendation]]) {
        if (!v) continue;
        dl.appendChild(el('dt', {}, k));
        dl.appendChild(el('dd', { class: k === 'Action' ? 'rv-hz-rec' : '' }, v));
      }
      row.appendChild(dl);
      if (h.items && h.items.length) row.appendChild(tagChips(h.items, ctx));
      list.appendChild(row);
    }
    d.appendChild(list);
    if (rv.hazopNote) d.appendChild(el('div', { class: 'rv-note' }, rv.hazopNote));
    return d;
  }

  /** Rich review card. ctx: {onApply(ops, finding), onFocus(items), onExport(review, how), onRerun()} */
  function card(rv, ctx) {
    ctx = ctx || {};
    const root = el('div', { class: 'rv-card' + (rv.source === 'claude' ? ' claude' : ' offline') });
    // head
    const head = el('div', { class: 'rv-head' });
    head.appendChild(el('span', { class: 'rv-head-icon' }, iconEl('clipboard-check', 15)));
    const ht = el('div', { class: 'rv-head-text' },
      el('div', { class: 'rv-head-title' }, 'Design review'),
      el('div', { class: 'rv-head-sub' }, el('span', { class: 'badge ' + (rv.source === 'claude' ? 'badge-accent' : 'badge-outline') }, sourceLabel(rv)), el('span', { class: 'rv-time' }, timeText(rv.time))));
    head.appendChild(ht);
    root.appendChild(head);
    if (rv.source !== 'claude') root.appendChild(el('div', { class: 'rv-offline' }, iconEl('wifi-off', 13), el('span', {}, rv.note || 'Offline review: built-in rules and checklist.')));
    else if (rv.note) root.appendChild(el('div', { class: 'rv-note' }, rv.note));
    // counts
    const counts = el('div', { class: 'rv-counts', role: 'group', 'aria-label': 'Findings by severity' });
    for (const k of ['high', 'medium', 'low']) {
      const n = (rv.counts || {})[k] || 0;
      counts.appendChild(el('span', { class: `rv-count sev-${k}${n ? '' : ' zero'}` }, el('span', { class: 'rv-sev', 'aria-hidden': 'true' }), el('b', {}, String(n)), ' ' + SEV[k].label.toLowerCase()));
    }
    if (rv.lint) {
      const L = rv.lint;
      const b = el('button', { type: 'button', class: 'rv-count rv-lint', 'data-tip': 'Open the drawing check', 'data-tip-pos': 'top' }, iconEl('shield-check', 12), `Check ${L.error}·${L.warning}·${L.info}`);
      b.addEventListener('click', () => { if (PID.Lint && PID.Lint.open) PID.Lint.open({ check: true }); });
      counts.appendChild(b);
    }
    root.appendChild(counts);
    // findings
    const list = el('div', { class: 'rv-list', role: 'list' });
    const SHOW = 5;
    rv.findings.forEach((f, i) => { const n = findingNode(f, ctx); if (i >= SHOW) n.classList.add('rv-more'); list.appendChild(n); });
    if (!rv.findings.length) list.appendChild(el('div', { class: 'rv-empty' }, iconEl('check-circle', 14), 'No findings.'));
    root.appendChild(list);
    if (rv.findings.length > SHOW) {
      const more = el('button', { type: 'button', class: 'chat-link rv-showall' }, `Show all ${rv.findings.length} findings`);
      more.addEventListener('click', () => {
        const open = root.classList.toggle('rv-all');
        more.textContent = open ? 'Show fewer' : `Show all ${rv.findings.length} findings`;
      });
      root.appendChild(more);
    }
    if (rv.hazop && rv.hazop.length) root.appendChild(hazopNode(rv, ctx));
    // actions
    const actions = el('div', { class: 'rv-actions' });
    const exp = el('button', { type: 'button', class: 'btn btn-sm', 'aria-haspopup': 'menu' }, iconEl('printer', 13), 'Export report', iconEl('chevron-down', 12));
    exp.addEventListener('click', () => {
      UI.dropdown(exp, [
        { label: 'Print / Save as PDF…', icon: 'printer', onClick: () => (ctx.onExport ? ctx.onExport(rv, 'print') : printReport(rv)) },
        { label: 'Download HTML report', icon: 'download', onClick: () => (ctx.onExport ? ctx.onExport(rv, 'html') : downloadReport(rv)) },
      ], { align: 'left' });
    });
    actions.appendChild(exp);
    if (ctx.onRerun) {
      const rr = el('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, iconEl('refresh', 13), 'Review again');
      rr.addEventListener('click', () => ctx.onRerun());
      actions.appendChild(rr);
    }
    root.appendChild(actions);
    return root;
  }

  /* ================================================================================================================
   * Report (printable HTML / PDF)
   * ============================================================================================================== */

  function reportHTML(rv, opts) {
    opts = opts || {};
    const doc = opts.doc || appDoc();
    const E = PID.Export;
    let sheet = '';
    if (doc && E && E.svgString && opts.drawing !== false) sheet = safe(() => E.svgString(doc, { background: '#ffffff', xmlDecl: false }), '');
    const sevBadge = s => `<span class="sev sev-${s}">${SEV[s].label}</span>`;
    const findings = rv.findings.map((f, i) => `
      <tr class="f sev-${f.severity}">
        <td class="n">${i + 1}</td>
        <td>${sevBadge(f.severity)}<div class="cat">${esc((CAT[f.category] || CAT.operability).label)}</div></td>
        <td><div class="t">${esc(f.title)}</div>${f.detail ? `<div class="d">${esc(f.detail)}</div>` : ''}${f.items && f.items.length ? `<div class="tags">${f.items.map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}</td>
        <td>${esc(f.suggestion || '')}</td>
      </tr>`).join('');
    const hazop = (rv.hazop || []).map(h => `
      <tr><td><b>${esc(h.line)}</b></td><td>${esc(h.deviation)}</td><td>${esc(h.cause)}</td><td>${esc(h.consequence)}</td><td>${esc(h.safeguard)}</td><td>${esc(h.recommendation)}</td></tr>`).join('');
    const src = rv.source === 'claude' ? `Claude review (${esc(sourceLabel(rv))})` : 'Offline review (built-in rules and checklist)';
    const c = rv.counts || {};
    const L = rv.lint || {};
    const title = `Design review — ${rv.title || 'P&ID'}`;
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
@page { size: A4 portrait; margin: 14mm 12mm 16mm; }
:root { --ink: #0f172a; --dim: #475569; --line: #cbd5e1; --high: #dc2626; --med: #d97706; --low: #2563eb; }
* { box-sizing: border-box; }
html, body { margin: 0; background: #ffffff; color: var(--ink); }
body { font: 10.5pt/1.45 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
main { max-width: 190mm; margin: 0 auto; padding: 10mm 0; }
@media print { main { padding: 0; max-width: none; } }
header { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; border-bottom: 2px solid var(--ink); padding-bottom: 6px; }
h1 { font-size: 17pt; margin: 0; letter-spacing: -0.01em; }
.meta { color: var(--dim); font-size: 9pt; text-align: right; }
.src { margin-top: 8px; color: var(--dim); font-size: 9pt; }
.summary { margin: 10px 0 8px; font-size: 11pt; }
.counts { display: flex; gap: 6px; flex-wrap: wrap; margin: 6px 0 12px; }
.counts span { border: 1px solid var(--line); border-radius: 999px; padding: 1px 9px; font-size: 9pt; }
.counts .h { border-color: var(--high); color: var(--high); } .counts .m { border-color: var(--med); color: var(--med); } .counts .l { border-color: var(--low); color: var(--low); }
h2 { font-size: 12.5pt; margin: 16px 0 6px; padding-bottom: 3px; border-bottom: 1px solid var(--line); break-after: avoid; }
table { width: 100%; border-collapse: collapse; font-size: 9pt; }
th { text-align: left; font-size: 8pt; text-transform: uppercase; letter-spacing: 0.04em; color: var(--dim); border-bottom: 1.5px solid var(--ink); padding: 4px 5px; }
td { vertical-align: top; border-bottom: 1px solid var(--line); padding: 5px; }
tr { break-inside: avoid; }
td.n { width: 6mm; color: var(--dim); }
.sev { display: inline-block; font-weight: 700; font-size: 8pt; padding: 0 6px; border-radius: 3px; color: #fff; }
.sev.sev-high { background: var(--high); } .sev.sev-medium { background: var(--med); } .sev.sev-low { background: var(--low); }
tr.f.sev-high td.n { box-shadow: inset 3px 0 0 var(--high); } tr.f.sev-medium td.n { box-shadow: inset 3px 0 0 var(--med); } tr.f.sev-low td.n { box-shadow: inset 3px 0 0 var(--low); }
.cat { color: var(--dim); font-size: 8pt; margin-top: 2px; }
.t { font-weight: 650; } .d { color: var(--dim); margin-top: 2px; }
.tags { margin-top: 3px; display: flex; flex-wrap: wrap; gap: 3px; }
.tags span { font: 8pt ui-monospace, Consolas, monospace; border: 1px solid var(--line); border-radius: 3px; padding: 0 4px; }
.sheet { border: 1px solid var(--line); margin: 6px 0; break-inside: avoid; }
.sheet svg { display: block; width: 100%; height: auto; max-height: 120mm; }
.note { color: var(--dim); font-size: 8.5pt; margin-top: 14px; border-top: 1px solid var(--line); padding-top: 6px; }
.hz td:first-child { width: 22mm; }
</style></head><body><main>
<header><div><h1>P&amp;ID design review</h1><div class="src">${src}</div></div>
<div class="meta">${esc(rv.title || '')}${rv.drawingNo ? `<br>Drawing ${esc(rv.drawingNo)}${rv.rev ? ' rev ' + esc(rv.rev) : ''}` : ''}<br>${esc(timeText(rv.time))}</div></header>
${rv.summary ? `<p class="summary">${esc(rv.summary)}</p>` : ''}
<div class="counts"><span class="h">${c.high || 0} high</span><span class="m">${c.medium || 0} medium</span><span class="l">${c.low || 0} low</span>
<span>Drawing check: ${L.error || 0} errors · ${L.warning || 0} warnings · ${L.info || 0} info</span>
${rv.stats ? `<span>${rv.stats.equipment || 0} equipment · ${rv.stats.lines || 0} lines · ${rv.stats.instruments || 0} instruments</span>` : ''}</div>
${sheet ? `<div class="sheet">${sheet}</div>` : ''}
<h2>Findings</h2>
${rv.findings.length ? `<table><thead><tr><th>#</th><th>Severity</th><th>Finding</th><th>Suggestion</th></tr></thead><tbody>${findings}</tbody></table>` : '<p>No findings.</p>'}
${rv.hazop && rv.hazop.length ? `<h2>What-if (HAZOP) per line</h2><table class="hz"><thead><tr><th>Line</th><th>Deviation</th><th>Cause</th><th>Consequence</th><th>Safeguards</th><th>Recommendation</th></tr></thead><tbody>${hazop}</tbody></table>` : ''}
<p class="note">${rv.source === 'claude' ? 'Generated with Claude from a summary of the drawing and the automatic drawing check.' : 'Generated offline from the automatic drawing check and a built-in checklist.'}
This is an aid for the design team, not a substitute for a formal HAZOP or a review by a qualified engineer.</p>
</main></body></html>`;
  }

  let printFrame = null;
  function fileName(rv, ext) {
    const base = `${rv.title || 'P&ID'} design review`.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    return `${base}.${ext}`;
  }
  function printReport(rv) {
    let html;
    try { html = reportHTML(rv); } catch (e) { console.error('[PID.AIReview] report failed:', e); UI.toast('The report could not be prepared.', { type: 'error' }); return false; }
    if (printFrame) { printFrame.remove(); printFrame = null; }
    const frame = document.createElement('iframe');
    frame.className = 'pid-print-frame';
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('title', 'Review report');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:794px;height:1123px;border:0;';
    document.body.appendChild(frame);
    printFrame = frame;
    const win = frame.contentWindow;
    win.document.open();
    win.document.write(html);
    win.document.close();
    const prevTitle = document.title;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.title = prevTitle;
      setTimeout(() => { if (printFrame === frame) { frame.remove(); printFrame = null; } }, 500);
    };
    setTimeout(() => {
      try {
        document.title = fileName(rv, 'pdf').replace(/\.pdf$/, '');
        win.addEventListener('afterprint', cleanup, { once: true });
        win.focus();
        win.print();
      } catch (e) {
        UI.toast('Printing is not available in this browser.', { type: 'error' });
        cleanup();
        return;
      }
      setTimeout(cleanup, 60000);
    }, 60);
    logExport(rv, 'print');
    return true;
  }
  function downloadReport(rv) {
    let html;
    try { html = reportHTML(rv); } catch (e) { console.error('[PID.AIReview] report failed:', e); UI.toast('The report could not be prepared.', { type: 'error' }); return false; }
    const name = fileName(rv, 'html');
    UI.download(name, html, 'text/html');
    UI.toast(`Saved ${name}`, { type: 'success' });
    logExport(rv, 'html');
    return true;
  }
  function logExport(rv, how) {
    const H = PID.History;
    if (H && typeof H.log === 'function') safe(() => { const r = H.log('export', `Exported the design review (${how === 'print' ? 'print / PDF' : 'HTML'})`, { format: 'review-' + how, findings: rv.findings.length }); if (r && r.catch) r.catch(() => {}); });
  }

  /* ================================================================================================================
   * Command + Check panel button
   * ============================================================================================================== */

  function startReview() {
    if (PID.Chat && PID.Chat.review) return PID.Chat.review();
    const rv = offline();
    if (rv) printReport(rv);
    return !!rv;
  }
  function addCheckButton() {
    const head = document.querySelector('#check-panel .lint-head');
    if (!head || head.querySelector('.rv-check-btn')) return;
    const b = el('button', { type: 'button', class: 'btn btn-sm rv-check-btn', 'aria-label': 'Review my P&ID', 'data-tip': 'AI design review (Alt+R)', 'data-tip-pos': 'bottom-left' }, iconEl('clipboard-check', 13), el('span', {}, 'Review'));
    b.addEventListener('click', () => startReview());
    const spacer = head.querySelector('.spacer');
    if (spacer && spacer.nextSibling) head.insertBefore(b, spacer.nextSibling); else head.appendChild(b);
  }
  function init() {
    const C = PID.Commands;
    if (C && !C.get('tools.review')) {
      C.register('tools.review', {
        label: 'Review my P&ID', icon: 'clipboard-check', group: 'tools', shortcut: 'Alt+R',
        enabled: () => !!(appDoc() && appDoc().items.length),
        run: () => startReview(),
      });
    }
    addCheckButton();
    // lint.js builds its panel during its own init (after this one) and may rebuild it
    if (PID.bus) {
      PID.bus.on('panel:show', () => setTimeout(addCheckButton, 0));
      PID.bus.on('lint:change', () => addCheckButton());
    }
    setTimeout(addCheckButton, 0);
    return true;
  }

  PID.AIReview = {
    init, offline, run, normalize, card, focus, reportHTML, printReport, downloadReport, analyze, start: startReview,
    SEV, CAT, LINT_INFO, _heuristics: heuristics, _hazop: hazopRows, _idsFor: idsFor,
  };
})(window.PID);
