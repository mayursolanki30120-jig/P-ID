/* P&ID Designer — "Explain this drawing" / "Explain this item" (PID.Explain).
 *
 * Plain-language explanations built from the drawing's topology (offline, always available) and, with a Claude key,
 * a richer narrative written by Claude from the same facts (tool 'explain_pid'; falls back to the offline text when
 * Claude cannot be reached).
 *
 *   drawing(doc)   -> {title, text (markdown-lite), focus: [ids]}  overview, equipment, flow paths, control loops,
 *                     protection, utilities and open points
 *   item(doc, id)  -> {title, text, focus}  what the item is (ISA letters decoded), what it does, where it sits,
 *                     its loop / signals, its data and the checker's findings
 *   decodeFn('PDIC') -> 'pressure differential indicating controller'
 *   ask({scope: 'drawing'|'item', id}) -> runs through the Assistant (shows the answer as a chat message)
 *
 * UI: chat phrases ("explain this drawing", "what does this P&ID show", "explain FV-101", "what is P-100",
 * "explain the selection"), right-click "Explain this item" / "Explain this drawing", commands ai.explainDrawing
 * (Alt+Shift+E) and ai.explainItem. Messages carry m.explain = {scope, ids} and get "Show on sheet" / "Read aloud"
 * buttons (Read aloud uses PID.Voice when speech synthesis is available).
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const UI = PID.UI;
  const str = v => (v === null || v === undefined ? '' : String(v));
  const up = s => str(s).toUpperCase().trim();
  const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const cap = s => { s = str(s); return s.charAt(0).toUpperCase() + s.slice(1); };
  const lc = s => str(s).toLowerCase();
  const appDoc = () => (PID.app && PID.app.doc) || null;
  function safe(fn, fb) { try { return fn(); } catch (e) { console.error('[PID.Explain]', e); return fb; } }
  const listJoin = arr => { arr = arr.filter(Boolean); return arr.length <= 1 ? (arr[0] || '') : arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1]; };

  if (UI && UI.registerIcon && !UI.hasIcon('explain')) {
    UI.registerIcon('explain', '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6"/><path d="M12 17h.01"/>');
  }
  if (UI && UI.registerIcon && !UI.hasIcon('volume')) {
    UI.registerIcon('volume', '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>');
  }

  /* ================================================================================================================
   * ISA-5.1 letters
   * ============================================================================================================== */

  const FIRST = {
    A: 'analysis', B: 'burner / flame', C: 'conductivity', D: 'density', E: 'voltage', F: 'flow', G: 'gauging / position',
    H: 'hand (manual)', I: 'current', J: 'power', K: 'time', L: 'level', M: 'moisture', N: 'user-defined', O: 'user-defined',
    P: 'pressure', Q: 'quantity', R: 'radiation', S: 'speed', T: 'temperature', U: 'multivariable', V: 'vibration',
    W: 'weight', X: 'unclassified', Y: 'event / state', Z: 'position',
  };
  const MODIFIER = { D: 'differential', F: 'ratio', Q: 'totalising', K: 'rate-of-change', J: 'scanning' };
  const SUCC = {
    A: 'alarm', C: 'controller', E: 'sensing element', G: 'gauge / sight glass', I: 'indicator', K: 'control station',
    L: 'light', O: 'restriction orifice', P: 'test point', R: 'recorder', S: 'switch', T: 'transmitter', U: 'multifunction',
    V: 'valve', W: 'well', X: 'accessory', Y: 'relay / compute', Z: 'final element / actuator', Q: 'totaliser',
  };
  const SPECIAL = {
    PSV: 'pressure safety valve (opens to relieve over-pressure)', PRV: 'pressure relief valve', TSV: 'thermal relief valve',
    PSE: 'rupture disc (bursts at a set pressure)', PCV: 'self-acting pressure regulator', TCV: 'self-acting temperature regulator',
    FCV: 'flow control valve', LCV: 'level control valve', HV: 'hand-operated valve', XV: 'on / off valve',
    TW: 'thermowell (protects a temperature sensor)', FE: 'flow element (e.g. orifice plate)', AE: 'analyser probe',
    SP: 'sample point', LG: 'level gauge (sight glass)', PG: 'pressure gauge', TG: 'temperature gauge', FG: 'sight glass',
  };
  const VAR_UNIT = { F: 'flow', T: 'temperature', P: 'pressure', L: 'level', A: 'composition (analysis)', W: 'weight', S: 'speed', D: 'density' };

  /** 'PDIC' -> 'pressure differential indicating controller'; '' for no letters. */
  function decodeFn(fn) {
    fn = up(fn).replace(/[^A-Z]/g, '');
    if (!fn) return '';
    if (SPECIAL[fn]) return SPECIAL[fn];
    const first = FIRST[fn[0]] || fn[0];
    let i = 1;
    let mod = '';
    if (fn.length > 2 && MODIFIER[fn[1]] && !(fn[1] === 'F' && fn[0] !== 'F')) { mod = MODIFIER[fn[1]]; i = 2; }
    else if (fn.length > 2 && fn[1] === 'D') { mod = 'differential'; i = 2; }
    const parts = [];
    let alarmLevel = '';
    while (i < fn.length) {
      const ch = fn[i];
      // H / L / HH / LL after a switch or alarm = high / low
      if ((ch === 'H' || ch === 'L') && i > 1 && /[AS]/.test(fn[i - 1] + (fn[i - 2] || ''))) {
        alarmLevel += ch === 'H' ? ' high' : ' low';
        i++; continue;
      }
      const s = SUCC[ch];
      if (s) parts.push(ch === 'I' && i < fn.length - 1 ? 'indicating' : ch === 'R' && i < fn.length - 1 ? 'recording' : s);
      i++;
    }
    let out = [first, mod].filter(Boolean).join(' ') + (parts.length ? ' ' + parts.join(' ') : '');
    if (alarmLevel) out += alarmLevel.replace(/ high high/, ' high-high').replace(/ low low/, ' low-low');
    return out.trim();
  }

  const LOC = {
    field: 'mounted in the field, next to the process', panel: 'on the main control-room panel', panelBehind: 'behind the main panel (not operator accessible)',
    local: 'on a local panel', dcs: 'in the DCS (shared display / control)', dcsBehind: 'in the DCS, not operator accessible',
    computer: 'in a process computer', plc: 'in a PLC',
  };

  /* ================================================================================================================
   * Topology helpers
   * ============================================================================================================== */

  function defOf(doc, it) {
    return safe(() => (doc.symbolDef ? doc.symbolDef(it) : PID.Symbols.get(it.symbol)), null) || { id: str(it && it.symbol), name: str(it && it.symbol), ports: [] };
  }
  const ltGroup = p => (PID.LineTypes && PID.LineTypes.get ? PID.LineTypes.get(p.lineType).group : 'process');
  const isProc = p => p && p.type === 'pipe' && ltGroup(p) === 'process' && p.lineType !== 'connection';
  const isSignal = p => p && p.type === 'pipe' && (ltGroup(p) === 'signal');
  const isConn = d => /^conn\./.test(d.id) || /connector|off-?page/i.test(d.name || '');
  const isInstr = d => !!d.instrument && !d.inline;

  function ctxOf(doc) {
    const items = doc.items || [];
    const byId = new Map(items.map(i => [i.id, i]));
    const comps = items.filter(i => i.type === 'component');
    const pipes = items.filter(i => i.type === 'pipe');
    const defs = new Map(comps.map(c => [c.id, defOf(doc, c)]));
    const attached = new Map();   // compId -> [{pipe, end}]
    for (const p of pipes) {
      for (const end of ['from', 'to']) {
        const e = p[end];
        if (!e || !e.item || e.port === 'tee') continue;
        if (!attached.has(e.item)) attached.set(e.item, []);
        attached.get(e.item).push({ pipe: p, end, port: e.port });
      }
    }
    return { doc, items, byId, comps, pipes, defs, attached, def: c => defs.get(c.id) || defOf(doc, c) };
  }

  function fnOf(ctx, c) {
    const p = c.props || {};
    if (p.fn) return up(p.fn);
    const m = /^([A-Z]{1,5})-?\d/.exec(up(c.tag));
    return m ? m[1] : '';
  }
  /** The tag people read on the sheet. */
  function tagOf(ctx, c) {
    if (!c) return '';
    if (c.type === 'pipe') return c.lineNo ? c.lineNo : '';
    if (c.tag) return c.tag;
    const d = ctx.def(c);
    const p = c.props || {};
    if (isInstr(d) && p.fn) return p.loop ? `${up(p.fn)}-${p.loop}` : up(p.fn);
    if (isConn(d)) return '';
    return '';
  }
  function streamName(c) { const p = c.props || {}; return str(p.stream || p.text || p.label || c.desc).trim(); }
  /** "pump **P-100** (glucose feed pump)" style name. */
  function nameOf(ctx, c, opts) {
    opts = opts || {};
    if (!c) return 'an open end';
    if (c.type === 'pipe') return c.lineNo ? `line **${c.lineNo}**` : 'an unnumbered line';
    const d = ctx.def(c);
    if (isConn(d)) { const s = streamName(c); return s ? `**${cap(lc(s))}**` : 'an off-sheet connection'; }
    const tag = tagOf(ctx, c);
    let kind = lc(d.name).replace(/\s*\(.*?\)\s*/g, ' ').replace(/^.*—\s*/, '').trim();
    if (isInstr(d)) { const f = decodeFn(fnOf(ctx, c)); if (f) kind = f; }
    const desc = c.desc && !opts.noDesc && kind.indexOf(lc(c.desc)) < 0 ? ` (${lc(c.desc)})` : '';
    return tag ? `${kind} **${tag}**${desc}` : `a ${kind}${desc}`;
  }
  const shortName = (ctx, c) => (c ? (c.type === 'pipe' ? (c.lineNo || 'line') : tagOf(ctx, c) || (isConn(ctx.def(c)) ? cap(lc(streamName(c))) || 'connector' : ctx.def(c).name)) : 'open end');

  /** Passes flow through (valves, in-line elements, strainers …), i.e. not a destination of its own. */
  function isPass(ctx, c) {
    if (!c || c.type !== 'component') return false;
    const d = ctx.def(c);
    if (d.equipment || isConn(d)) return false;
    if (d.inline) return true;
    const n = (ctx.attached.get(c.id) || []).filter(a => isProc(a.pipe)).length;
    return n === 2 && !isInstr(d);
  }

  /** Process runs: from a non-pass end through in-line items to the next non-pass end. */
  function runs(ctx) {
    const seen = new Set();
    const out = [];
    const procPipes = ctx.pipes.filter(isProc);
    const passOf = e => { if (!e || e.port === 'tee') return null; const c = ctx.byId.get(e.item); return isPass(ctx, c) ? c : null; };
    const nextFrom = (c, cur, endWanted) => (ctx.attached.get(c.id) || []).find(a => a.pipe.id !== cur.id && isProc(a.pipe) && a.end === endWanted);
    for (const p of procPipes) {
      if (seen.has(p.id)) continue;
      let start = p, guard = 0;
      while (guard++ < 80) {
        const c = passOf(start.from);
        if (!c) break;
        const prev = nextFrom(c, start, 'to');
        if (!prev || seen.has(prev.pipe.id) || prev.pipe.id === p.id) break;
        start = prev.pipe;
      }
      const run = { pipes: [], via: [], from: start.from, to: null, lineNos: [] };
      let cur = start;
      guard = 0;
      while (cur && guard++ < 80 && !seen.has(cur.id)) {
        seen.add(cur.id);
        run.pipes.push(cur);
        if (cur.lineNo && run.lineNos.indexOf(cur.lineNo) < 0) run.lineNos.push(cur.lineNo);
        const c = passOf(cur.to);
        if (!c) { run.to = cur.to; break; }
        run.via.push(c);
        const nx = nextFrom(c, cur, 'from');
        cur = nx ? nx.pipe : null;
        if (!cur) run.to = null;
      }
      const f = run.pipes[0] || {};
      run.lineType = f.lineType;
      run.props = Object.assign({}, ...run.pipes.map(x => x.props || {}).reverse());
      out.push(run);
    }
    return out;
  }
  function endItem(ctx, e) { if (!e) return null; return ctx.byId.get(e.item) || null; }
  function endText(ctx, e, dirIn) {
    if (!e) return dirIn ? 'an open end' : 'an open end';
    if (e.port === 'tee') { const h = ctx.byId.get(e.item); return h ? `a branch of ${nameOf(ctx, h)}` : 'a branch'; }
    const c = ctx.byId.get(e.item);
    if (!c) return 'an open end';
    const d = ctx.def(c);
    if (isConn(d)) { const s = streamName(c); return s ? `**${cap(lc(s))}** (off-sheet)` : 'an off-sheet connection'; }
    const port = e.port && !/^(in|out|a|b|p\d|n|e|s|w)$/i.test(e.port) ? ` (${lc(str(e.port).replace(/([a-z])([A-Z])/g, '$1 $2'))} nozzle)` : '';
    return nameOf(ctx, c, { noDesc: false }) + port;
  }

  /* ---------------------------------------------------------------------------------------------------------- */

  const PURPOSE = [
    [/^pump\.|pump/i, 'moves liquid by adding pressure'],
    [/^comp\.|compressor/i, 'raises the pressure of a gas'],
    [/^fan\.|blower|fan/i, 'moves air or gas at low pressure'],
    [/ejector/i, 'creates vacuum using a motive steam jet'],
    [/^hx\.condenser|condenser/i, 'condenses vapour into liquid by removing heat'],
    [/^hx\.kettle|reboiler/i, 'boils liquid at the bottom of a column'],
    [/^hx\.heater|heater|furnace|boiler/i, 'adds heat to the process stream'],
    [/^hx\.cooler|aircooler|cooling tower|^tower\.cooling/i, 'removes heat from the process stream'],
    [/^hx\./i, 'transfers heat between two streams without mixing them'],
    [/bioreactor|fermenter/i, 'grows cells or micro-organisms under controlled conditions'],
    [/^reactor\./i, 'is where the chemical reaction takes place'],
    [/^column\.|tower/i, 'separates a mixture by boiling point or absorption'],
    [/^tank\.|^vessel\.|drum|silo|bin|hopper|tote|cylinder/i, 'stores or buffers material'],
    [/separator|cyclone|centrifuge|decanter|clarifier/i, 'separates phases or solids from the stream'],
    [/^filter\.|strainer/i, 'removes solid particles from the stream'],
    [/^mixer\.|agitator/i, 'mixes the contents'],
    [/dryer|evaporator|crystallizer/i, 'removes liquid to concentrate or dry the product'],
    [/conveyor|feeder|crusher|mill|screen/i, 'handles or sizes solids'],
    [/valve\.check|non-?return|check valve/i, 'lets flow pass in one direction only, preventing back-flow'],
    [/valve\.control|control valve/i, 'is moved automatically by a controller to throttle the flow'],
    [/relief\.psv|relief\.prv|safety valve|relief valve/i, 'opens automatically to protect equipment from over-pressure'],
    [/relief\.rupture|rupture/i, 'bursts at a set pressure to protect equipment from over-pressure'],
    [/relief\.vacuum|relief\.pvrv|breather/i, 'protects a tank from over-pressure and vacuum'],
    [/^reg\./i, 'holds a pressure, temperature or flow without external power'],
    [/valve\.gate|valve\.ball|valve\.plug|valve\.butterfly|isolat/i, 'isolates the line (normally fully open or fully closed)'],
    [/valve\.globe|valve\.needle|throttl/i, 'throttles the flow by hand'],
    [/steam ?trap|trap/i, 'drains condensate from steam lines while holding back the steam'],
    [/sample/i, 'lets operators take a sample of the process fluid'],
    [/thermowell/i, 'protects a temperature sensor inserted into the process'],
    [/orifice|flow element|venturi|rotameter|flowmeter|meter/i, 'measures flow'],
    [/gauge|sight glass/i, 'shows a local reading to operators'],
    [/analy[sz]er/i, 'measures composition (e.g. pH, oxygen, conductivity)'],
    [/^valve\./i, 'controls or isolates the flow'],
    [/motor|turbine|engine|driver/i, 'drives a machine'],
  ];
  function purposeOf(d) {
    const key = `${d.id} ${d.name}`;
    for (const [re, txt] of PURPOSE) if (re.test(key)) return txt;
    return '';
  }

  /** Instrument loops: Map(loopKey -> {key, variable, members: [comp], controllers, transmitters, elements, finals}). */
  function loops(ctx) {
    const out = new Map();
    const add = (key, c) => {
      if (!out.has(key)) out.set(key, { key, members: [], controllers: [], transmitters: [], elements: [], finals: [], switches: [], indicators: [] });
      const L = out.get(key);
      if (L.members.indexOf(c) < 0) L.members.push(c);
      return L;
    };
    const numOf = c => {
      const p = c.props || {};
      if (p.loop) return str(p.loop).trim();
      const m = /^[A-Z]{1,5}-?(\d+[A-Z]?)/.exec(up(c.tag));
      return m ? m[1].replace(/[A-Z]$/, '') : '';
    };
    for (const c of ctx.comps) {
      const d = ctx.def(c);
      const fn = fnOf(ctx, c);
      if (!fn || d.equipment) continue;
      if (!(isInstr(d) || /^elem\./.test(d.id) || /control|actuat/i.test(d.id + ' ' + (d.category || '')) || /^(relief|reg)\./.test(d.id))) continue;
      if (!isInstr(d) && !FIRST[fn[0]]) continue;
      const n = numOf(c);
      if (!n) continue;
      const L = add(n, c);
      const rest = fn.slice(1);
      if (!L.variable && /^[FTPLAWSD]/.test(fn)) L.variable = fn[0];
      if (/V$/.test(fn) && !/^(PSV|TSV|PRV|HV)$/.test(fn) && !isInstr(d)) L.finals.push(c);
      else if (/C/.test(rest) && isInstr(d)) L.controllers.push(c);
      else if (/T$/.test(fn) && isInstr(d)) L.transmitters.push(c);
      else if (/E$|^TW$/.test(fn)) L.elements.push(c);
      else if (/S[HL]*$|A[HL]+$/.test(fn)) L.switches.push(c);
      else if (/I$|G$/.test(fn)) L.indicators.push(c);
    }
    // a controller's signal lines lead to final elements without matching numbers
    for (const L of out.values()) {
      for (const k of L.controllers) {
        for (const a of ctx.attached.get(k.id) || []) {
          if (!isSignal(a.pipe)) continue;
          const o = a.end === 'from' ? a.pipe.to : a.pipe.from;
          const c = o && ctx.byId.get(o.item);
          if (c && c.type === 'component' && L.finals.indexOf(c) < 0 && /valve|reg/.test(ctx.def(c).id) && !isInstr(ctx.def(c))) L.finals.push(c);
        }
      }
    }
    return out;
  }

  function runOf(ctx, rs, comp) { return rs.find(r => r.via.indexOf(comp) >= 0) || null; }
  function runWhere(ctx, r) {
    if (!r) return '';
    const a = endItem(ctx, r.from), b = endItem(ctx, r.to);
    const an = a ? shortName(ctx, a) : 'open end', bn = b ? shortName(ctx, b) : 'open end';
    const no = r.lineNos.length ? ` on line **${r.lineNos[0]}**` : '';
    return `${no} from ${an.replace(/^(\w)/, s => s)} to ${bn}`;
  }

  /* ================================================================================================================
   * Drawing explanation
   * ============================================================================================================== */

  function drawing(doc) {
    doc = doc || appDoc();
    if (!doc || !doc.items || !doc.items.some(i => i.type === 'component' || i.type === 'pipe')) {
      return { title: 'Empty drawing', text: 'The sheet is empty, so there is nothing to explain yet. Draw a process, insert a template from the palette, or describe a process to the Assistant.', focus: [] };
    }
    const ctx = ctxOf(doc);
    const tb = (doc.sheet && doc.sheet.titleBlock) || {};
    const title = str(tb.subtitle || tb.title || (doc.meta && doc.meta.name) || '').trim();
    const eq = ctx.comps.filter(c => { const d = ctx.def(c); return d.equipment && !isInstr(d); });
    const rs = runs(ctx);
    const procRuns = rs.filter(r => r.lineType !== 'utility');
    const utilRuns = rs.filter(r => r.lineType === 'utility' || /steam|cooling|cw|condensate|air|nitrogen|n2/i.test(str(r.props.fluid)));
    const lp = loops(ctx);
    const ctrlLoops = Array.from(lp.values()).filter(L => L.controllers.length || L.finals.length);
    const valves = ctx.comps.filter(c => /^valve\./.test(ctx.def(c).id));
    const out = [];

    // overview
    const roles = [];
    const byCat = new Map();
    for (const c of eq) { const k = ctx.def(c).category || 'Equipment'; byCat.set(k, (byCat.get(k) || 0) + 1); }
    const main = eq.slice().sort((a, b) => (ctx.attached.get(b.id) || []).length - (ctx.attached.get(a.id) || []).length)[0];
    roles.push(`This drawing${title ? ` (**${title}**)` : ''} shows ${eq.length ? plural(eq.length, 'piece', 'pieces') + ' of equipment' : 'no major equipment'}, ${plural(rs.length, 'process or utility line run')} and ${plural(ctrlLoops.length, 'control loop')}.`);
    if (main) {
      const d = ctx.def(main);
      const p = purposeOf(d);
      roles.push(`The heart of the process is ${nameOf(ctx, main)}${p ? `, which ${p}` : ''}.`);
    }
    out.push(roles.join(' '));

    // equipment
    if (eq.length) {
      out.push('\n**Main equipment**');
      for (const c of eq.slice(0, 24)) {
        const d = ctx.def(c);
        const p = purposeOf(d);
        const n = (ctx.attached.get(c.id) || []).filter(a => isProc(a.pipe)).length;
        out.push(`- ${cap(nameOf(ctx, c))}${p ? ' — ' + p : ''}${n ? ` (${plural(n, 'connection')})` : ''}`);
      }
      if (eq.length > 24) out.push(`- … and ${eq.length - 24} more`);
    }

    // flow paths: sources first, then along the flow
    if (procRuns.length) {
      out.push('\n**How the material flows**');
      const scoreRun = r => { const a = endItem(ctx, r.from); if (!a || r.from.port === 'tee') return 2; return isConn(ctx.def(a)) ? 0 : 1; };
      const ordered = [];
      const used = new Set();
      const queue = procRuns.filter(r => scoreRun(r) === 0);
      const visit = r => {
        if (used.has(r)) return;
        used.add(r); ordered.push(r);
        const b = endItem(ctx, r.to);
        if (!b) return;
        for (const n of procRuns) { const a = endItem(ctx, n.from); if (a === b && !used.has(n)) visit(n); }
        // branches off this run
        for (const n of procRuns) { if (!used.has(n) && n.from && n.from.port === 'tee' && r.pipes.some(p => p.id === n.from.item)) visit(n); }
      };
      for (const r of queue) visit(r);
      for (const r of procRuns) visit(r);
      for (const r of ordered.slice(0, 30)) {
        const via = r.via.filter(c => !/^(valve\.gate|valve\.ball|valve\.butterfly|valve\.plug)$/.test(ctx.def(c).id));
        const iso = r.via.length - via.length;
        const viaTxt = via.length ? `, passing ${listJoin(via.map(c => nameOf(ctx, c, { noDesc: true })))}` : '';
        const isoTxt = iso ? ` (${plural(iso, 'isolation valve')})` : '';
        const fl = str(r.props.fluid).trim();
        out.push(`- ${cap(endText(ctx, r.from, true))} → ${endText(ctx, r.to)}${viaTxt}${isoTxt}${fl ? ` — ${lc(fl)}` : ''}${r.lineNos.length ? ` [${r.lineNos.join(', ')}]` : ''}`);
      }
      if (ordered.length > 30) out.push(`- … ${ordered.length - 30} more runs`);
    }

    // control
    if (ctrlLoops.length) {
      out.push('\n**How it is controlled**');
      for (const L of ctrlLoops.slice(0, 20)) out.push('- ' + loopSentence(ctx, rs, L));
    }
    const indLoops = Array.from(lp.values()).filter(L => !L.controllers.length && !L.finals.length && (L.indicators.length || L.transmitters.length || L.switches.length));
    if (indLoops.length) {
      const items = indLoops.flatMap(L => L.members).slice(0, 14).map(c => `**${tagOf(ctx, c)}** (${decodeFn(fnOf(ctx, c))})`);
      out.push(`\nMeasurements without a controller: ${listJoin(items)}.`);
    }

    // protection
    const prot = [];
    const relief = ctx.comps.filter(c => /^relief\./.test(ctx.def(c).id) || /^(PSV|PRV|TSV|PSE)$/.test(fnOf(ctx, c)));
    for (const c of relief) {
      const a = (ctx.attached.get(c.id) || []).map(x => (x.end === 'from' ? x.pipe.to : x.pipe.from)).map(e => endItem(ctx, e)).find(Boolean);
      const r = runOf(ctx, rs, c);
      const what = a && a.type === 'component' && !isPass(ctx, a) ? `protects ${nameOf(ctx, a, { noDesc: true })}` : r ? `protects the line${runWhere(ctx, r)}` : 'protects the system';
      prot.push(`${cap(nameOf(ctx, c, { noDesc: true }))} ${what} against over-pressure.`);
    }
    const sw = ctx.comps.filter(c => isInstr(ctx.def(c)) && /S[HL]+$|A[HL]+$|^[A-Z]SH|^[A-Z]SL/.test(fnOf(ctx, c)));
    if (sw.length) prot.push(`Alarms / trips: ${listJoin(sw.slice(0, 10).map(c => `**${tagOf(ctx, c)}** (${decodeFn(fnOf(ctx, c))})`))}.`);
    const il = ctx.comps.filter(c => ctx.def(c).id === 'inst.interlock');
    if (il.length) prot.push(`${plural(il.length, 'interlock')} (${listJoin(il.map(c => tagOf(ctx, c) || 'I'))}) shut down or permit operation automatically.`);
    const checks = valves.filter(c => /check/.test(ctx.def(c).id));
    if (checks.length) prot.push(`${plural(checks.length, 'check valve')} (${listJoin(checks.slice(0, 8).map(c => tagOf(ctx, c) || 'untagged'))}) prevent back-flow, typically on pump discharges.`);
    const fails = ctx.comps.filter(c => c.props && /^(FC|FO|FL)$/.test(c.props.fail));
    if (fails.length) {
      const fc = fails.filter(c => c.props.fail === 'FC').map(c => tagOf(ctx, c)), fo = fails.filter(c => c.props.fail === 'FO').map(c => tagOf(ctx, c));
      prot.push(`On loss of air or power the control valves go to their safe position${fc.length ? `: ${listJoin(fc.slice(0, 8))} close` : ''}${fc.length && fo.length ? ';' : ''}${fo.length ? ` ${listJoin(fo.slice(0, 8))} open` : ''}.`);
    }
    if (prot.length) { out.push('\n**Protection and safety**'); for (const p of prot) out.push('- ' + p); }

    // utilities
    const util = utilRuns.filter((r, i, a) => a.indexOf(r) === i);
    const traps = ctx.comps.filter(c => /trap/i.test(ctx.def(c).id + ctx.def(c).name));
    if (util.length || traps.length) {
      out.push('\n**Utilities**');
      const fluids = Array.from(new Set(util.map(r => str(r.props.fluid).trim() || (r.lineNos[0] || '')).filter(Boolean)));
      if (fluids.length) out.push(`- Utility services: ${listJoin(fluids.slice(0, 8).map(f => lc(f)))}.`);
      if (traps.length) out.push(`- ${plural(traps.length, 'steam trap')} ${traps.length === 1 ? 'drains' : 'drain'} condensate (${listJoin(traps.slice(0, 6).map(c => tagOf(ctx, c) || 'untagged'))}).`);
    }

    // open points
    const open = [];
    const openEnds = ctx.pipes.filter(p => isProc(p) && (!p.from || !p.to)).length;
    if (openEnds) open.push(`${plural(openEnds, 'line')} with an unconnected end`);
    const untagged = eq.filter(c => !c.tag).length;
    if (untagged) open.push(`${plural(untagged, 'equipment item')} without a tag`);
    const noLine = rs.filter(r => !r.lineNos.length).length;
    if (noLine) open.push(`${plural(noLine, 'line run')} without a line number`);
    if (PID.Lint && PID.Lint.run) {
      const iss = safe(() => PID.Lint.run(doc), []) || [];
      const hi = iss.filter(i => i.severity === 'error').length, wa = iss.filter(i => i.severity === 'warning').length;
      if (hi || wa) open.push(`the drawing checker reports ${[hi ? plural(hi, 'error') : '', wa ? plural(wa, 'warning') : ''].filter(Boolean).join(' and ')} (Check tab)`);
    }
    if (open.length) out.push(`\n**Open points:** ${listJoin(open)}.`);
    return { title: title || 'This drawing', text: out.join('\n'), focus: eq.map(c => c.id) };
  }

  function loopSentence(ctx, rs, L) {
    const v = L.variable ? VAR_UNIT[L.variable] || lc(FIRST[L.variable] || '') : 'the process';
    const k = L.controllers[0];
    const tx = L.transmitters[0] || L.elements[0];
    const fin = L.finals;
    const parts = [];
    parts.push(`**Loop ${L.key}** keeps the ${v} at its set point: `);
    if (tx) {
      const r = runOf(ctx, rs, L.elements[0] || tx);
      const where = r ? runWhere(ctx, r) : '';
      parts.push(`${nameOf(ctx, tx, { noDesc: true })} measures it${where}`);
    }
    if (k) {
      const loc = LOC[(k.props || {}).loc] || '';
      parts.push(`${tx ? ', ' : ''}${nameOf(ctx, k, { noDesc: true })}${loc ? ` (${loc.replace(/^mounted /, '')})` : ''} compares it with the set point`);
    }
    if (fin.length) {
      const fs = fin.map(f => {
        const r = runOf(ctx, rs, f);
        const fail = f.props && f.props.fail && f.props.fail !== 'none' ? `, fails ${({ FC: 'closed', FO: 'open', FL: 'in last position' })[f.props.fail] || f.props.fail}` : '';
        return `${nameOf(ctx, f, { noDesc: true })}${r ? runWhere(ctx, r) : ''}${fail}`;
      });
      parts.push(`${k || tx ? ' and moves ' : 'Final element: '}${listJoin(fs)}${fin.length > 1 ? ' (split range or ratio)' : ''}`);
    }
    const cascade = L.controllers.length > 1 ? ` It has ${L.controllers.length} controllers (cascade / selector).` : '';
    return parts.join('').replace(/:\s*,\s*/, ': ') + '.' + cascade;
  }

  /* ================================================================================================================
   * Item explanation
   * ============================================================================================================== */

  function fieldLabel(d, key) {
    const f = (d.fields || []).find(x => x.key === key);
    if (f && f.label) return f.label;
    return cap(key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' '));
  }
  function optionLabel(d, key, val) {
    const f = (d.fields || []).find(x => x.key === key);
    const opts = f && f.options;
    if (Array.isArray(opts)) { const o = opts.find(x => (Array.isArray(x) ? x[0] : x && x.value) === val); if (o) return Array.isArray(o) ? o[1] : o.label; }
    return str(val);
  }

  function lineNoParts(no) {
    const m = /^(\d+(?:[.,]\d+)?(?:"|in|mm)?)-([A-Z]{1,4})-(\d+[A-Z]?)(?:-([A-Z0-9]+))?(?:-(.+))?$/i.exec(str(no).trim());
    if (!m) return null;
    return { size: m[1], fluid: m[2], seq: m[3], spec: m[4] || '', extra: m[5] || '' };
  }

  function item(doc, id) {
    doc = doc || appDoc();
    const ctx = doc ? ctxOf(doc) : null;
    const it = ctx && (ctx.byId.get(id) || (typeof id === 'string' ? findByName(ctx, id) : null));
    if (!it) return { title: 'Not found', text: `**${str(id)}** is not on this sheet. Select an item (or name a tag or line number) and ask again.`, focus: [] };
    const rs = runs(ctx);
    const out = [];
    let title = '';
    if (it.type === 'pipe') {
      title = it.lineNo ? `Line ${it.lineNo}` : 'Line';
      const lt = PID.LineTypes ? PID.LineTypes.get(it.lineType) : { name: it.lineType };
      const r = rs.find(x => x.pipes.indexOf(it) >= 0);
      if (isSignal(it)) {
        const a = endItem(ctx, it.from), b = endItem(ctx, it.to);
        out.push(`This is a **${lc(lt.name)}** line. It carries a control signal (not process fluid) from ${a ? nameOf(ctx, a, { noDesc: true }) : 'an open end'} to ${b ? nameOf(ctx, b, { noDesc: true }) : 'an open end'}.`);
      } else if (it.lineType === 'connection') {
        out.push('This is an **instrument / process connection**: the impulse or sensing connection between an instrument and the process.');
      } else {
        out.push(`This is a **${lc(lt.name)}** line${it.lineNo ? ` numbered **${it.lineNo}**` : ' without a line number'}.`);
        const lp = lineNoParts(it.lineNo);
        if (lp) out.push(`The line number reads as: nominal size **${lp.size}**, fluid code **${lp.fluid}**, sequence number **${lp.seq}**${lp.spec ? `, piping class **${lp.spec}**` : ''}${lp.extra ? `, then **${lp.extra}** (insulation / tracing code)` : ''}.`);
        if (r) {
          out.push(`Flow goes from ${endText(ctx, r.from, true)} to ${endText(ctx, r.to)}.`);
          if (r.via.length) out.push(`On the way it passes ${listJoin(r.via.map(c => nameOf(ctx, c, { noDesc: true })))}.`);
        }
        const branches = ctx.pipes.filter(p => p !== it && ((p.from && p.from.port === 'tee' && p.from.item === it.id) || (p.to && p.to.port === 'tee' && p.to.item === it.id)));
        if (branches.length) out.push(`${plural(branches.length, 'branch', 'branches')} ${branches.length === 1 ? 'ties' : 'tie'} in to this line (${listJoin(branches.map(p => p.lineNo || 'unnumbered'))}).`);
      }
      const pr = it.props || {};
      const data = [['Size', pr.size], ['Piping class', pr.spec], ['Fluid', pr.fluid], ['Insulation', pr.insulation]].filter(x => str(x[1]).trim());
      for (const k of Object.keys(pr)) if (['size', 'spec', 'fluid', 'insulation'].indexOf(k) < 0 && str(pr[k]).trim() && typeof pr[k] !== 'object') {
        const f = PID.LineDataLib && PID.LineDataLib.BY_KEY[k], u = f && typeof pr[k] === 'number' ? { pressure: ' barg', temp: ' °C', diameter: ' mm' }[f.q] : '';
        data.push([f ? f.label : cap(k.replace(/([a-z])([A-Z])/g, '$1 $2')), f && f.options ? (f.options.find(o => o[0] === pr[k]) || [0, pr[k]])[1] : pr[k] + (u || '')]);
      }
      if (data.length) out.push('**Data:** ' + data.map(([k, v]) => `${k}: ${v}`).join(' · '));
    } else if (it.type === 'component') {
      const d = ctx.def(it);
      const fn = fnOf(ctx, it);
      const tag = tagOf(ctx, it);
      title = tag ? `${tag} — ${d.name.replace(/^.*—\s*/, '')}` : d.name;
      if (isInstr(d)) {
        const dec = decodeFn(fn);
        const loc = LOC[(it.props || {}).loc] || '';
        out.push(`**${tag || fn || d.name}** is an instrument${dec ? `: a **${dec}**` : ''}${loc ? `, ${loc}` : ''}.`);
        if (fn) out.push(`ISA-5.1 letters: ${fn.split('').map((ch, i) => `**${ch}** = ${i === 0 ? FIRST[ch] || '?' : (MODIFIER[ch] && i === 1 && fn.length > 2 ? MODIFIER[ch] : SUCC[ch] || (ch === 'H' ? 'high' : ch === 'L' ? 'low' : '?'))}`).join(', ')}.`);
        if (/C/.test(fn.slice(1))) out.push('A controller compares the measured value with its set point and sends an output signal to a final element (usually a control valve) to correct any difference.');
        else if (/T$/.test(fn)) out.push('A transmitter converts the measurement into a signal (4–20 mA, fieldbus …) for the control system.');
        else if (/S[HL]*$/.test(fn)) out.push('A switch changes state at a set value, typically to raise an alarm or trip equipment.');
        else if (/A[HL]+$/.test(fn)) out.push('An alarm warns the operator when the value goes past its limit.');
      } else {
        const p = purposeOf(d);
        out.push(`**${tag || d.name}** is a **${lc(d.name)}**${d.category ? ` (${lc(d.category)})` : ''}${p ? ` — it ${p}` : ''}.`);
        if (it.desc) out.push(`Service: ${it.desc}.`);
        if (fn && /V$/.test(fn) && SPECIAL[fn]) out.push(`The tag letters **${fn}** mean ${SPECIAL[fn]}.`);
      }
      // where it sits
      const r = runOf(ctx, rs, it);
      if (r) out.push(`It sits on ${r.lineNos.length ? `line **${r.lineNos.join(' / ')}**` : 'a line'} between ${endText(ctx, r.from, true)} and ${endText(ctx, r.to)}.`);
      else {
        const conns = (ctx.attached.get(it.id) || []).filter(a => isProc(a.pipe));
        if (conns.length) {
          const ins = [], outs = [];
          for (const a of conns) {
            const rr = rs.find(x => x.pipes.indexOf(a.pipe) >= 0);
            if (a.end === 'to') ins.push(rr ? endText(ctx, rr.from, true) : 'an open end');
            else outs.push(rr ? endText(ctx, rr.to) : 'an open end');
          }
          if (ins.length) out.push(`It receives material from ${listJoin(Array.from(new Set(ins)))}.`);
          if (outs.length) out.push(`It sends material to ${listJoin(Array.from(new Set(outs)))}.`);
        } else if (!isInstr(d)) out.push('It has no process connections yet.');
      }
      // loop and signals
      const lp = loops(ctx);
      const L = Array.from(lp.values()).find(x => x.members.indexOf(it) >= 0 || x.finals.indexOf(it) >= 0);
      if (L && (L.controllers.length || L.finals.length)) out.push('Control: ' + loopSentence(ctx, rs, L));
      else if (L && L.members.length > 1) out.push(`Loop **${L.key}** also includes ${listJoin(L.members.filter(c => c !== it).map(c => `**${tagOf(ctx, c)}**`))}.`);
      const sig = (ctx.attached.get(it.id) || []).filter(a => isSignal(a.pipe) || a.pipe.lineType === 'connection');
      if (sig.length) {
        const others = sig.map(a => ({ c: endItem(ctx, a.end === 'from' ? a.pipe.to : a.pipe.from), lt: a.pipe.lineType, dir: a.end === 'from' ? 'to' : 'from' })).filter(x => x.c);
        if (others.length) out.push(`Signals: ${others.map(x => `${x.lt === 'connection' ? 'connected' : lc(PID.LineTypes.get(x.lt).name)} ${x.dir} ${x.c.type === 'pipe' ? 'line ' + (x.c.lineNo || '') : '**' + (tagOf(ctx, x.c) || ctx.def(x.c).name) + '**'}`).join('; ')}.`);
      }
      // data
      const pr = it.props || {};
      const skip = /^(fn|loop|loc|locLine|text|stream|label|show.*|service)$/i;
      const val = (k, v) => (v === true ? 'yes' : str(optionLabel(d, k, v)).replace(/\s*\n\s*/g, '; '));
      const data = Object.keys(pr).filter(k => !skip.test(k) && !/^show\b/i.test(fieldLabel(d, k)) && pr[k] !== false && str(pr[k]).trim() && pr[k] !== 'none' && typeof pr[k] !== 'object').map(k => `${fieldLabel(d, k)}: ${val(k, pr[k])}`);
      if (data.length) out.push('**Data:** ' + data.slice(0, 14).join(' · '));
    } else {
      title = cap(it.type);
      out.push(`This is a **${it.type}** item${it.text ? `: "${str(it.text).slice(0, 120)}"` : ''}. It is annotation only and does not take part in the process.`);
    }
    // the checker's findings
    if (PID.Lint && PID.Lint.run) {
      const iss = (safe(() => PID.Lint.run(doc), []) || []).filter(i => (i.items || []).indexOf(it.id) >= 0);
      if (iss.length) out.push('**Checker:** ' + iss.slice(0, 5).map(i => `${i.severity === 'error' ? '⛔' : i.severity === 'warning' ? '⚠' : 'ℹ'} ${i.message}`).join(' · '));
    }
    return { title, text: out.join('\n\n'), focus: [it.id] };
  }

  function findByName(ctx, name) {
    const n = up(name).replace(/\s+/g, '');
    if (!n) return null;
    return ctx.comps.find(c => up(c.tag).replace(/\s+/g, '') === n || up(tagOf(ctx, c)).replace(/\s+/g, '') === n) ||
      ctx.pipes.find(p => up(p.lineNo).replace(/\s+/g, '') === n) || null;
  }

  /* ================================================================================================================
   * Claude (optional): richer narrative from the same facts
   * ============================================================================================================== */

  const TOOL = {
    name: 'explain_pid',
    description: 'Return a plain-language explanation of the P&ID (or of one item) for the user.',
    input_schema: {
      type: 'object',
      properties: {
        explanation: { type: 'string', description: 'The explanation in simple Markdown (short paragraphs, **bold** tags, "- " bullets, no tables, no headings with #).' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags / line numbers the explanation refers to most (max 12).' },
      },
      required: ['explanation'],
    },
  };
  function systemPrompt(scope) {
    return [
      'You are a senior process engineer explaining a P&ID (piping and instrumentation diagram) to a colleague who is new to the plant.',
      'Use plain language, explain the purpose of things and the why behind the design, not only what is drawn. Use only facts from',
      'the drawing summary and the offline analysis you are given; never invent equipment, tags or values. Say when something is',
      'unclear or looks missing. Keep it compact: about ' + (scope === 'item' ? '80-180' : '180-380') + ' words. Bold the tags you mention.',
      'Answer by calling the explain_pid tool.',
    ].join(' ');
  }

  /* ================================================================================================================
   * Chat integration
   * ============================================================================================================== */

  function parse(text, doc) {
    const t = str(text).trim();
    const n = lc(t).replace(/[’']/g, "'").replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
    if (/->|→|=>|\bfeeds?\b/.test(n)) return null;
    const body = n.replace(/^(please\s+)?((can|could|would|will)\s+you\s+)?(please\s+)?/, '');
    if (/^(explain|describe|summari[sz]e|walk me through|talk me through|tell me about|give me an? (overview|summary) of|what does|what is shown (on|in))\s+(this|the|my|our)\s+(drawing|p&?id|pid|sheet|diagram|process|plant|unit|system|scheme)\b/.test(body) ||
      /^what (does|is) (this|the|my) (drawing|p&?id|pid|sheet|diagram) (show|showing|about|do)\b/.test(body) ||
      /^(explain|summari[sz]e|overview)$/.test(body) || /^explain (it|this)$/.test(body)) return { scope: 'drawing' };
    if (/^(explain|describe|what is|what's|whats|tell me about|what does)\s+(the\s+)?(selected (item|items|component|line)|selection|this (item|component|valve|instrument|line|equipment))\b/.test(body)) return { scope: 'item', selection: true };
    const m = /^(explain|describe|what is|what's|whats|tell me about|what does|what do(es)?)\s+(the\s+)?(item\s+|tag\s+|line\s+)?([a-z0-9][a-z0-9"/.\-]*[0-9][a-z0-9"\-]*)(\s+(do|mean|for))?$/.exec(body);
    if (m && doc) {
      const ctx = ctxOf(doc);
      const it = findByName(ctx, m[5]);
      if (it) return { scope: 'item', id: it.id, name: m[5] };
    }
    return null;
  }
  function selectedId() {
    const E = PID.Editor;
    const sel = E && E.selectedItems ? safe(() => E.selectedItems(), []) : [];
    return sel && sel.length ? sel[0].id : null;
  }

  function chatHandler() {
    return {
      id: 'explain',
      match: text => !!parse(text, appDoc()),
      run: async (text, api) => {
        const d = appDoc();
        const p = parse(text, d) || { scope: 'drawing' };
        let id = p.id;
        if (p.scope === 'item' && !id) id = selectedId();
        if (p.scope === 'item' && !id) {
          api.post({ kind: 'text', engine: 'offline', text: 'Nothing is selected. Click an item on the sheet (or name a tag such as **P-101** or a line number) and ask again — or right-click an item and choose **Explain this item**.' });
          return;
        }
        const base = p.scope === 'item' ? item(d, id) : drawing(d);
        const A = PID.AIClaude;
        const useClaude = api.engine === 'claude' && A && A.active && A.active() && base.focus !== undefined && !/^(Empty drawing|Not found)$/.test(base.title);
        if (useClaude) {
          api.progress('connecting', 'claude');
          try {
            const facts = A.docContext ? A.docContext(d) : '';
            const req = p.scope === 'item'
              ? `Explain the item "${base.title}" in plain language: what it is, why it is there and how it interacts with the rest of the drawing.`
              : 'Explain this whole drawing in plain language: what the process does, how material flows, how it is controlled and protected, and anything that looks missing.';
            const r = await A.toolCall({
              system: systemPrompt(p.scope), tool: TOOL, signal: api.signal,
              onProgress: info => api.setProgress(info),
              text: `${facts}\n\nOffline analysis by the app:\n${base.text}\n\nRequest: ${req}`,
            });
            api.hideProgress();
            const expl = str(r.input.explanation).trim();
            if (expl) {
              const ids = (Array.isArray(r.input.tags) ? r.input.tags : []).map(tg => { const x = findByName(ctxOf(d), tg); return x && x.id; }).filter(Boolean);
              api.post({ kind: 'text', engine: 'claude', model: r.model, text: (p.scope === 'item' ? `**${base.title}**\n\n` : '') + expl, explain: { scope: p.scope, ids: base.focus.concat(ids).slice(0, 40), title: base.title } });
              return;
            }
          } catch (e) {
            api.hideProgress();
            if (e && e.code === 'aborted') throw e;
            const why = e && e.code === 'no_key' ? 'no API key is stored' : e && (e.code === 'network' || e.code === 'offline') ? 'Claude could not be reached' : 'Claude could not answer';
            api.post({ kind: 'text', engine: 'offline', text: `*(${why}; here is the offline explanation.)*\n\n` + (p.scope === 'item' ? `**${base.title}**\n\n` : '') + base.text, explain: { scope: p.scope, ids: base.focus, title: base.title } });
            return;
          }
        }
        api.post({ kind: 'text', engine: 'offline', text: (p.scope === 'item' ? `**${base.title}**\n\n` : '') + base.text, explain: { scope: p.scope, ids: base.focus, title: base.title } });
      },
    };
  }

  /** Buttons under an explanation: Show on sheet, Read aloud. */
  function renderer(m, b) {
    if (!m || !m.explain || m.role !== 'assistant') return;
    const wrap = UI.el('div', { class: 'chat-actions aip-explain-actions' });
    const ids = (m.explain.ids || []).filter(id => { const d = appDoc(); return d && d.get && d.get(id); });
    if (ids.length) {
      const s = UI.el('button', { type: 'button', class: 'btn btn-sm', 'data-tip': 'Select and zoom to the items' });
      s.innerHTML = UI.icon('crosshair', 13) + '<span>Show on sheet</span>';
      s.addEventListener('click', () => showOnSheet(ids));
      wrap.appendChild(s);
    }
    if (PID.Voice && PID.Voice.canSpeak && PID.Voice.canSpeak()) {
      const r = UI.el('button', { type: 'button', class: 'btn btn-sm', 'data-tip': 'Read the explanation aloud' });
      r.innerHTML = UI.icon('volume', 13) + '<span>Read aloud</span>';
      r.addEventListener('click', () => PID.Voice.speak(m.text, { force: true }));
      wrap.appendChild(r);
    }
    if (wrap.childNodes.length) b.appendChild(wrap);
  }
  function showOnSheet(ids) {
    const E = PID.Editor;
    if (!E) return;
    safe(() => { E.select(ids); if (E.zoomToItems) E.zoomToItems(ids); });
  }

  /** Ask through the Assistant (shows the user turn and the answer). */
  function ask(opts) {
    opts = opts || {};
    const C = PID.Chat;
    if (!C) { UI.toast('The Assistant is not loaded.', { type: 'error' }); return false; }
    if (C.isBusy && C.isBusy()) { UI.toast('The Assistant is busy — try again in a moment.', { type: 'info' }); return false; }
    C.open({ focus: false });
    if (opts.scope === 'item') {
      const d = appDoc();
      const id = opts.id || selectedId();
      if (!d || !id) { UI.toast('Select an item to explain.', { type: 'info' }); return false; }
      const ctx = ctxOf(d);
      const it = ctx.byId.get(id);
      const name = it ? (it.type === 'pipe' ? it.lineNo : tagOf(ctx, it)) : '';
      if (name && findByName(ctx, name) === it) return C.send(`Explain ${name}`);
      if (PID.Editor && PID.Editor.select) safe(() => PID.Editor.select([id]));
      return C.send('Explain the selected item');
    }
    return C.send('Explain this drawing');
  }

  /** Right-click entries (editor.js itemMenu / canvasMenu). */
  function contextItems(one) {
    if (!one) return [];
    return [{ label: 'Explain this item', icon: 'explain', onClick: () => ask({ scope: 'item', id: one.id }) }];
  }

  /* ================================================================================================================
   * Init
   * ============================================================================================================== */

  let inited = false;
  function free(C, sc) { return C.all().some(c => [].concat(c.shortcut || []).indexOf(sc) >= 0) ? undefined : sc; }
  function init() {
    if (inited) return true;
    inited = true;
    const C = PID.Commands;
    if (C) {
      C.register('ai.explainDrawing', { label: 'Explain this drawing', icon: 'explain', group: 'tools', shortcut: free(C, 'Alt+Shift+E'), run: () => ask({ scope: 'drawing' }) });
      C.register('ai.explainItem', { label: 'Explain selected item', icon: 'explain', group: 'tools', enabled: () => !!selectedId(), run: args => ask({ scope: 'item', id: args && args.id }) });
    }
    if (PID.Chat && PID.Chat.hooks) {
      PID.Chat.hooks.handlers.push(chatHandler());
      PID.Chat.hooks.renderers.push(renderer);
    }
    return true;
  }

  PID.Explain = { init, drawing, item, decodeFn, ask, contextItems, parse, _runs: c => runs(ctxOf(c || appDoc())), _loops: c => loops(ctxOf(c || appDoc())) };
  PID.AIPlus = PID.AIPlus || { parts: [], init() { for (const [name, fn] of this.parts) { try { fn(); } catch (e) { console.error('[PID.AIPlus] ' + name + ' failed:', e); } } return true; } };
  PID.AIPlus.parts.push(['Explain', () => PID.Explain.init()]);
})(window.PID);
