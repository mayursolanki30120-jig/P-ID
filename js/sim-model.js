/* P&ID Designer — process simulation engine (PID.SimModel).
 *
 * Pure model code, no DOM: builds a hydraulic network from the drawing, solves it, and steps simple process
 * dynamics. Used by js/sim.js (UI) and by the 'What if this fails?' analysis (runs a copy of the state ahead).
 * The drawing is only read — every simulated value lives in a separate state object.
 *
 *   build(doc)                       -> model   (graph of nodes / edges, reservoirs, instruments, control loops)
 *   initState(model, prev?)          -> state   (defaults from the drawing: NC valves, spare pumps, set points …)
 *   step(model, state, dt)           advances the state by dt seconds (solve, control, level / T / pH, alarms, events)
 *   solve(model, state, opts)        -> sol     (pressures, flows, fluid properties per node; no state change)
 *   analyze(model, state)            -> {segs, pipes, comps, warnings, counts}
 *   trace(model, state, id, 'down'|'up') -> {edges, comps, ends, flowing}
 *   whatIf(model, state, id, mode, {horizon}) -> {baseline, failed, consequences}
 *
 * Network: every process port is a node, pipes are chains of segments between stations (ends + tee points),
 * components add internal edges (valves, check valves, pumps with head, hubs for fittings / equipment sides).
 * Boundary nodes have a fixed pressure: feed connectors (supply), product connectors and vents/drains (0 barg),
 * reservoir nozzles (gas pressure + hydrostatic head above the nozzle). Flows are linear in pressure difference
 * (q [m³/h] = G·Δp [bar]); check valves, pumps and relief valves are handled with an active-set iteration.
 */
(function (PID) {
  'use strict';

  /* ================================================================================================================
   * Constants
   * ============================================================================================================== */

  const COND = {
    pipe: 90, valve: 30, globe: 12, needle: 3, check: 25, cv: 24, fitting: 60, strainer: 30, orifice: 22,
    restriction: 6, trap: 5, hub: 45, hx: 28, res: 90, src: 5, sink: 40, outlet: 25, pump: 1.3, relief: 9, reg: 16,
  };
  const HEAD = { pump: 6, compressor: 4, fan: 0.6, ejector: 2 };
  const SUPPLY = 3;            // barg, default feed / utility supply pressure
  const AMBIENT = 20;          // °C
  const EPS_Q = 0.02;          // m³/h — below this a line counts as not flowing
  const HIST_DT = 2;           // s between trend samples
  const HIST_MAX = 900;

  const SPAN = { L: [0, 100], W: [0, 100], F: [0, 20], P: [0, 10], T: [0, 200], A: [0, 14], S: [0, 100] };
  const UNIT = { L: '%', W: '%', F: 'm³/h', P: 'barg', T: '°C', A: 'pH', S: '%' };
  const VAR_NAME = { L: 'Level', W: 'Weight', F: 'Flow', P: 'Pressure', T: 'Temperature', A: 'pH', S: 'Speed', H: 'Hand' };
  const TUNE = { L: [4, 400], W: [4, 400], F: [0.6, 12], P: [3, 60], T: [8, 400], A: [3, 200], S: [1, 30] };

  // fluids: key, test, colour, gas?, temperature, acidity (a = 7 - pH)
  const FLUIDS = [
    { key: 'condensate', re: /condensate|\bcond\b|\bsc\b/i, color: '#ea580c', gas: false, T: 95 },
    { key: 'steam', re: /steam|\b[lmh]ps\b|\bls\b/i, color: '#e11d48', gas: true, T: 150 },
    { key: 'chilled', re: /chilled|glycol|brine|refrigerant/i, color: '#0369a1', gas: false, T: 7 },
    { key: 'cw', re: /cooling water|\bcw[sr]?\b|tower water/i, color: '#0284c7', gas: false, T: 22 },
    { key: 'water', re: /water|\bwfi\b|\bpw\b|potable|demin|\bbfw\b/i, color: '#2563eb', gas: false, T: 20 },
    { key: 'air', re: /\bair\b|oxygen|\bo2\b|\bia\b|\bpa\b/i, color: '#0891b2', gas: true, T: 20 },
    { key: 'nitrogen', re: /nitrogen|\bn2\b|inert/i, color: '#0e7490', gas: true, T: 20 },
    { key: 'offgas', re: /off.?gas|exhaust|\bflue\b|flare|\bvents?\b/i, color: '#a16207', gas: true, T: 30 },
    { key: 'gas', re: /\bgas\b|hydrogen|\bh2\b|vapou?r|methane|propane/i, color: '#ca8a04', gas: true, T: 20 },
    { key: 'acid', re: /acid|\bhcl\b|h2so4|sulphuric|sulfuric/i, color: '#d97706', gas: false, T: 20, a: 5 },
    { key: 'alkali', re: /alkal|caustic|naoh|\bbase\b|ammonia|lye/i, color: '#7c3aed', gas: false, T: 20, a: -5 },
    { key: 'oil', re: /\boil\b|fuel|diesel|crude|lube|bitumen/i, color: '#92400e', gas: false, T: 40 },
    { key: 'solvent', re: /solvent|ethanol|methanol|acetone|toluene|hexane|ipa\b/i, color: '#0d9488', gas: false, T: 20 },
    { key: 'feed', re: /glucose|nutrient|sugar|\bmedia\b|medium|\bfeed\b|\braw\b/i, color: '#65a30d', gas: false, T: 20 },
    { key: 'product', re: /product|broth|harvest|slurry|beer|wort/i, color: '#16a34a', gas: false, T: 30 },
    { key: 'drain', re: /drain|waste|effluent|sewer|sludge/i, color: '#78716c', gas: false, T: 20 },
    { key: 'process', re: null, color: '#059669', gas: false, T: 20 },
  ];
  const FLUID_BY_KEY = {};
  FLUIDS.forEach((f, i) => { f.i = i; FLUID_BY_KEY[f.key] = f; });
  const F_PROCESS = FLUID_BY_KEY.process.i;
  const F_GAS = FLUID_BY_KEY.gas.i;
  const F_AIR = FLUID_BY_KEY.air.i;

  function fluidOf(text) {
    const s = String(text || '');
    if (!s.trim()) return null;
    for (const f of FLUIDS) if (f.re && f.re.test(s)) return f;
    return null;
  }

  /* ================================================================================================================
   * Small helpers
   * ============================================================================================================== */

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const isNum = v => typeof v === 'number' && isFinite(v);
  const num = (s, d) => { const m = /(-?\d+(?:[.,]\d+)?)/.exec(String(s == null ? '' : s)); return m ? parseFloat(m[1].replace(',', '.')) : d; };

  function polyLen(pts) {
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return L;
  }
  /** Closest point of a polyline: {s (arc length), d (distance), x, y}. */
  function project(pts, p) {
    let best = { s: 0, d: Infinity, x: pts[0][0], y: pts[0][1] };
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1][0], ay = pts[i - 1][1], bx = pts[i][0], by = pts[i][1];
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, L = Math.sqrt(L2);
      let t = L2 > 1e-9 ? ((p.x - ax) * dx + (p.y - ay) * dy) / L2 : 0;
      t = clamp(t, 0, 1);
      const x = ax + dx * t, y = ay + dy * t, d = Math.hypot(p.x - x, p.y - y);
      if (d < best.d) best = { s: acc + L * t, d, x, y };
      acc += L;
    }
    return best;
  }
  /** Part of a polyline between arc lengths s0 < s1. */
  function subPolyline(pts, s0, s1) {
    const out = [];
    let acc = 0;
    const at = (i, t) => [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    for (let i = 1; i < pts.length; i++) {
      const L = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      const a = acc, b = acc + L;
      if (b >= s0 && a <= s1 && L > 1e-9) {
        if (!out.length) out.push(at(i, clamp((s0 - a) / L, 0, 1)));
        out.push(at(i, clamp((s1 - a) / L, 0, 1)));
      }
      acc = b;
    }
    if (out.length === 1) out.push(out[0].slice());
    return out;
  }
  function pointAt(pts, s) {
    const p = subPolyline(pts, s, s + 0.001);
    return p.length ? { x: p[0][0], y: p[0][1] } : { x: pts[0][0], y: pts[0][1] };
  }

  /** ISA function letters: {v: measured variable, fn, ctl, tx, ind, sw, al, hl: 'H'|'HH'|'L'|'LL'|''}. */
  function parseFn(fn) {
    fn = String(fn || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (!fn) return null;
    const v = fn[0];
    let rest = fn.slice(1);
    if (/^[DFQ]/.test(rest) && rest.length > 1) rest = rest.slice(1); // differential / ratio / totalise modifiers
    const hl = /HH$/.test(rest) ? 'HH' : /LL$/.test(rest) ? 'LL' : /H$/.test(rest) && /[SA]/.test(rest) ? 'H' : /L$/.test(rest) && /[SA]/.test(rest) ? 'L' : '';
    const core = rest.replace(/(HH|LL|H|L)$/, hl ? '' : '$1');
    return {
      v, fn, hl,
      ctl: /C/.test(core) && !/CV/.test(core),
      tx: /T/.test(core), ind: /[IRG]/.test(core), sw: /S/.test(core) && !!hl, al: /A/.test(core) && !!hl,
      elem: /E/.test(core), relay: /Y/.test(core), valve: /V/.test(core),
    };
  }

  /* ================================================================================================================
   * Symbol classification
   * ============================================================================================================== */

  const RES_RE = /^(tank\.|vessel\.(vertical|horizontal|drum|sphere|jacketed|gasholder|reservoir|ibc)$|bin\.|silo$|column\.|reactor\.(stirred|bioreactor|fluidized)$|mixer\.tank$|separator\.(gasliquid|threephase)$|scrubber$|evaporator$|crystallizer$|clarifier$|tower\.cooling)/;
  const ATM_RE = /^(tank\.|vessel\.(reservoir|ibc|gasholder)$|bin\.|silo$|clarifier$|tower\.cooling)/;
  const JACKET_RE = /^(jacket|steamIn$|cond$|coil|heat)/i;
  const OUTLET_RE = /^pipe\.(vent|drain|silencer|spraynozzle|hoseconn)$/;

  function procPorts(def) { return (def.ports || []).filter(p => (p.kind || 'process') !== 'signal'); }

  function classify(def) {
    const id = def.id || '';
    const pp = procPorts(def);
    const has = k => (def.fields || []).some(f => f.key === k);
    if (def.instrument || /^inst\./.test(id)) return { role: 'instrument' };
    if (!pp.length) return { role: /^driver\./.test(id) ? 'driver' : 'none' };
    if (id === 'conn.offpage.from') return { role: 'connector', dir: 'in' };
    if (id === 'conn.offpage.to') return { role: 'connector', dir: 'out' };
    if (/^conn\./.test(id)) return { role: 'connector', dir: 'auto' };
    if (id === 'vessel.cylinder') return { role: 'connector', dir: 'in', supply: 8, fluidText: 'gas' };
    if (/^valve\.(check|foot)$/.test(id)) return { role: 'check', G: COND.check };
    if (id === 'valve.stopcheck') return { role: 'check', closable: true, G: COND.check };
    if (id === 'valve.bleeder') return { role: 'bleeder', G: COND.needle * 2 };
    if (pp.length >= 2 && has('fail')) return { role: 'cv', G: COND.cv };
    if (/^valve\.(threeway|fourway)$/.test(id)) return { role: 'valve', hub: true, G: COND.valve };
    if (/^valve\./.test(id)) return { role: 'valve', G: /globe|angle/.test(id) ? COND.globe : /needle|gauge/.test(id) ? COND.needle : COND.valve };
    if (id === 'pipe.spectacle') return { role: 'valve', spectacle: true, G: COND.fitting };
    if (/^relief\.(psv|prv|vacuum|rupture)$/.test(id)) return { role: 'relief', G: COND.relief };
    if (id === 'relief.pvrv') return { role: 'reliefOut', G: COND.relief };
    if (/^reg\./.test(id)) return { role: 'fitting', G: COND.reg };
    if (id === 'pump.submersible') return { role: 'pumpSource', H: HEAD.pump, kind: 'pump' };
    if (/^pump\.jet$|^ejector\./.test(id)) return { role: 'pump', H: HEAD.ejector, kind: 'ejector' };
    if (/^pump\./.test(id)) return { role: 'pump', H: HEAD.pump, kind: 'pump' };
    if (/^fan\./.test(id)) return { role: 'pump', H: HEAD.fan, kind: 'fan' };
    if (/^comp\./.test(id) && id !== 'comp.silencer') return { role: 'pump', H: HEAD.compressor, kind: 'compressor' };
    if (RES_RE.test(id)) return { role: 'reservoir', atm: ATM_RE.test(id) };
    if (/^hx\./.test(id) || id === 'furnace' || id === 'boiler' || id === 'reactor.tubular' || id === 'driver.turbine') {
      return { role: 'hx', heat: id === 'hx.electric' ? 40 : id === 'furnace' ? 120 : id === 'boiler' ? 160 : 0 };
    }
    if (pp.length === 1) {
      if (OUTLET_RE.test(id)) return { role: 'outlet' };
      return { role: 'cap' };
    }
    if (/^elem\.level\.gauge$/.test(id)) return { role: 'cap' };
    if (def.inline || pp.length >= 2) {
      let G = COND.fitting;
      if (/strainer|filter/.test(id)) G = COND.strainer;
      else if (/orifice|venturi|pitot/.test(id)) G = COND.orifice;
      else if (/restriction/.test(id)) G = COND.restriction;
      else if (/steamtrap/.test(id)) G = COND.trap;
      return { role: def.equipment ? 'hub' : 'fitting', G };
    }
    return { role: 'none' };
  }

  /** Heat-exchanger sides: port id -> side name. */
  function hxSide(portId) {
    const p = String(portId);
    if (/^tube/i.test(p)) return 'tube';
    if (/^shell|^liqOut$/i.test(p)) return 'shell';
    if (/^hot/i.test(p)) return 'hot';
    if (/^cold/i.test(p)) return 'cold';
    if (/^jacket/i.test(p)) return 'jacket';
    if (/^steam/i.test(p)) return 'steam';
    if (/^(fuel|flue|exhaust)$/i.test(p)) return 'fuel';
    if (/^(feed|steam|blowdown)$/i.test(p)) return 'main';
    return 'main';
  }

  /* ================================================================================================================
   * Model building
   * ============================================================================================================== */

  /** Pump head / conductance from the data field ('FLOW: 0.4 m³/h', 'HEAD: 25 m', 'DIFF. PRESSURE: 2.5 bar'). */
  function pumpRating(c) {
    const data = String((c.item.props || {}).data || '');
    let H = c.cls.H;
    const head = /head[^:\n]*:\s*([\d.,]+)\s*m\b/i.exec(data);
    const dp = /(?:diff\.?\s*pressure|pressure\s*rise|delta\s*p|Δp)[^:\n]*:\s*([\d.,]+)\s*bar/i.exec(data);
    if (dp) H = num(dp[1], H);
    else if (head) H = num(head[1], 0) * 0.0981 || H;
    H = clamp(H, 0.1, 60);
    const fl = /(?:flow|capacity)[^:\n]*:\s*([\d.,]+)\s*m/i.exec(data);
    const qd = fl ? num(fl[1], NaN) : NaN;
    c.pumpH = H;
    c.qDesign = isNum(qd) && qd > 0 ? qd : NaN;
    c.pumpG = isNum(c.qDesign) ? c.qDesign / (0.6 * H) : COND.pump * HEAD.pump / H;
  }

  function compLabel(c) {
    if (!c) return '';
    if (c.item.tag) return c.item.tag;
    const p = c.item.props || {};
    const t = p.stream || p.text || p.ref || c.item.desc || '';
    return t ? String(t).split('\n')[0] : c.def.name;
  }

  function build(doc) {
    const m = {
      doc, rev: doc.rev, nodes: [], nodeIndex: new Map(), edges: [], comps: new Map(), pipes: new Map(), segs: [],
      reservoirs: [], connectors: [], instruments: [], controllers: [], pumps: [], valves: [], fixed: [], drivers: [],
      nodeEdges: [], maxHead: SUPPLY, notes: [],
    };
    const node = (key, info) => {
      let i = m.nodeIndex.get(key);
      if (i === undefined) {
        i = m.nodes.length;
        m.nodes.push(Object.assign({ key, i }, info || {}));
        m.nodeIndex.set(key, i);
      }
      return i;
    };
    const edge = (a, b, info) => {
      const e = Object.assign({ a, b, i: m.edges.length, G0: 1, fwd: false, H: 0 }, info);
      m.edges.push(e);
      return e;
    };
    const fixedNode = (key, info) => {
      const i = node(key, Object.assign({ fixed: true }, info));
      if (!m.nodes[i]._listed) { m.nodes[i]._listed = true; m.fixed.push(m.nodes[i]); }
      return i;
    };

    const isProcPipe = p => {
      const lt = PID.LineTypes[p.lineType] || PID.LineTypes.process;
      return (lt.group || 'process') === 'process' && p.lineType !== 'future';
    };

    // ---- components
    for (const it of doc.components()) {
      const def = doc.symbolDef(it);
      if (!def) continue;
      const cls = classify(def);
      const portsW = PID.Symbols.portsWorld(it, def);
      const bbox = PID.Symbols.bboxWorld(it, def);
      const c = {
        id: it.id, item: it, def, role: cls.role, cls, bbox, ports: {}, portList: [], tag: '', edges: [],
        cx: bbox.x + bbox.w / 2, cy: bbox.y + bbox.h / 2,
      };
      c.tag = compLabel(c);
      for (const p of portsW) {
        const proc = (p.kind || 'process') !== 'signal';
        const rec = { id: p.id, x: p.x, y: p.y, dir: p.dir, proc, node: proc ? node(`${it.id}:${p.id}`, { comp: it.id, port: p.id, x: p.x, y: p.y }) : -1 };
        c.ports[p.id] = rec;
        c.portList.push(rec);
      }
      m.comps.set(it.id, c);
    }

    // ---- process pipes: end nodes
    const pipeRecs = [];
    for (const p of doc.pipes()) {
      if (!isProcPipe(p) || !p.points || p.points.length < 2) continue;
      const pts = p.points.map(q => [+q[0], +q[1]]);
      const rec = { id: p.id, item: p, pts, len: Math.max(polyLen(pts), 0.01), stations: [], segs: [], ends: [null, null], fluid: fluidOf(p.props && p.props.fluid) };
      m.pipes.set(p.id, rec);
      pipeRecs.push(rec);
    }
    const endNode = (rec, k) => {
      const ref = k === 0 ? rec.item.from : rec.item.to;
      const pt = k === 0 ? rec.pts[0] : rec.pts[rec.pts.length - 1];
      if (ref && ref.item) {
        const c = m.comps.get(ref.item);
        if (c && c.ports[ref.port] && c.ports[ref.port].proc) return { node: c.ports[ref.port].node, comp: c.id, port: ref.port };
        if (m.pipes.has(ref.item) && ref.item !== rec.id) return { tee: ref.item, x: pt[0], y: pt[1] };
      }
      return { node: node(`free:${rec.id}:${k}`, { free: true, x: pt[0], y: pt[1] }), free: true };
    };
    for (const rec of pipeRecs) { rec.ends = [endNode(rec, 0), endNode(rec, 1)]; }
    // stations: ends + tee points
    for (const rec of pipeRecs) {
      rec.stations.push({ s: 0, end: 0 }, { s: rec.len, end: 1 });
    }
    const addStation = (host, x, y) => {
      const pr = project(host.pts, { x, y });
      let s = pr.s;
      for (const st of host.stations) if (Math.abs(st.s - s) < 1.5) return st;
      const st = { s, tee: true };
      host.stations.push(st);
      return st;
    };
    for (const rec of pipeRecs) {
      rec.ends.forEach((e, k) => {
        if (!e.tee) return;
        const host = m.pipes.get(e.tee);
        const st = addStation(host, e.x, e.y);
        e.station = st;
        e.host = host.id;
      });
    }
    // node ids for stations (end stations of a pipe use the end node; tee stations get their own)
    for (const rec of pipeRecs) {
      rec.stations.sort((a, b) => a.s - b.s);
      for (const st of rec.stations) {
        if (st.end === 0 && rec.ends[0].node !== undefined) st.node = rec.ends[0].node;
        else if (st.end === 1 && rec.ends[1].node !== undefined) st.node = rec.ends[1].node;
        else if (st.node === undefined) {
          const p = pointAt(rec.pts, st.s);
          st.node = node(`st:${rec.id}:${Math.round(st.s * 10)}`, { x: p.x, y: p.y, pipe: rec.id });
        }
      }
    }
    // tee ends adopt the host station node; end stations that are tees keep a node and get joined to the host
    for (const rec of pipeRecs) {
      rec.ends.forEach((e, k) => {
        if (!e.tee) return;
        const endSt = rec.stations.find(s => s.end === k);
        if (e.station.node === undefined) {
          const host = m.pipes.get(e.host);
          const p = pointAt(host.pts, e.station.s);
          e.station.node = node(`st:${host.id}:${Math.round(e.station.s * 10)}`, { x: p.x, y: p.y, pipe: host.id });
        }
        // join this pipe's end station with the host station (a short, very conductive link)
        if (endSt && endSt.node !== e.station.node) edge(endSt.node, e.station.node, { kind: 'tee', G0: COND.pipe * 4, pipe: rec.id });
        e.node = e.station.node;
      });
    }
    // segments
    for (const rec of pipeRecs) {
      const sts = rec.stations;
      for (let i = 1; i < sts.length; i++) {
        const a = sts[i - 1], b = sts[i];
        if (a.node === b.node) continue;
        const e = edge(a.node, b.node, { kind: 'pipe', G0: COND.pipe, pipe: rec.id });
        const seg = { i: m.segs.length, pipe: rec.id, s0: a.s, s1: b.s, a: a.node, b: b.node, edge: e.i, pts: subPolyline(rec.pts, a.s, b.s) };
        e.seg = seg.i;
        m.segs.push(seg);
        rec.segs.push(seg.i);
      }
    }

    // ---- connector roles (from pipe direction)
    const attachedPipes = new Map(); // compId -> [{pipe, end: 0|1}]
    for (const rec of pipeRecs) {
      [rec.item.from, rec.item.to].forEach((ref, k) => {
        if (!ref || !m.comps.has(ref.item)) return;
        if (!attachedPipes.has(ref.item)) attachedPipes.set(ref.item, []);
        attachedPipes.get(ref.item).push({ pipe: rec.id, end: k, port: ref.port });
      });
    }

    // ---- component internals
    const hubOf = (c, side) => node(`${c.id}:#${side || 'hub'}`, { comp: c.id, hub: side || 'hub', x: c.cx, y: c.cy });
    for (const c of m.comps.values()) {
      const pp = c.portList.filter(p => p.proc);
      const P = id => (c.ports[id] && c.ports[id].proc ? c.ports[id].node : -1);
      const cls = c.cls;
      const addE = (a, b, info) => { if (a < 0 || b < 0) return null; const e = edge(a, b, Object.assign({ comp: c.id }, info)); c.edges.push(e.i); return e; };
      switch (c.role) {
        case 'valve': {
          if (cls.hub || pp.length > 2) { const h = hubOf(c); pp.forEach(p => addE(p.node, h, { kind: 'valve', G0: cls.G })); }
          else if (pp.length === 2) addE(pp[0].node, pp[1].node, { kind: 'valve', G0: cls.G });
          m.valves.push(c);
          break;
        }
        case 'check': {
          const a = P('in') >= 0 ? P('in') : pp[0].node, b = P('out') >= 0 ? P('out') : (pp[1] || {}).node;
          if (b !== undefined) addE(a, b, { kind: 'check', G0: cls.G, fwd: true });
          m.valves.push(c);
          break;
        }
        case 'cv': {
          const a = P('in') >= 0 ? P('in') : pp[0].node, b = P('out') >= 0 ? P('out') : pp[1].node;
          addE(a, b, { kind: 'cv', G0: cls.G });
          pp.filter(p => p.node !== a && p.node !== b).forEach(p => addE(a, p.node, { kind: 'cv', G0: cls.G, inv: true }));
          m.valves.push(c);
          break;
        }
        case 'relief': {
          const a = P('in') >= 0 ? P('in') : pp[0].node;
          const outs = pp.filter(p => p.node !== a);
          if (outs.length) addE(a, outs[0].node, { kind: 'relief', G0: cls.G, fwd: true });
          else addE(a, fixedNode(`atm:${c.id}`, { bc: 'atm', comp: c.id }), { kind: 'relief', G0: cls.G, fwd: true });
          m.valves.push(c);
          break;
        }
        case 'reliefOut':
          addE(pp[0].node, fixedNode(`atm:${c.id}`, { bc: 'atm', comp: c.id }), { kind: 'relief', G0: cls.G, fwd: true });
          m.valves.push(c);
          break;
        case 'bleeder':
          addE(pp[0].node, fixedNode(`atm:${c.id}`, { bc: 'atm', comp: c.id }), { kind: 'valve', G0: cls.G });
          m.valves.push(c);
          break;
        case 'pump': {
          const out = P('out') >= 0 ? P('out') : pp[pp.length - 1].node;
          pumpRating(c);
          pp.filter(p => p.node !== out).forEach(p => addE(p.node, out, { kind: 'pump', G0: c.pumpG, fwd: true, H: p.id === 'suction' ? c.pumpH * 0.6 : c.pumpH }));
          m.pumps.push(c);
          m.maxHead = Math.max(m.maxHead, c.pumpH + 1);
          break;
        }
        case 'pumpSource': {
          const s = fixedNode(`sump:${c.id}`, { bc: 'sump', comp: c.id });
          pumpRating(c);
          addE(s, pp[0].node, { kind: 'pump', G0: c.pumpG, fwd: true, H: c.pumpH });
          m.pumps.push(c);
          break;
        }
        case 'fitting':
        case 'hub': {
          if (pp.length === 2) addE(pp[0].node, pp[1].node, { kind: c.role, G0: cls.G || COND.hub });
          else { const h = hubOf(c); pp.forEach(p => addE(p.node, h, { kind: c.role, G0: cls.G || COND.hub })); }
          break;
        }
        case 'hx': {
          const sides = {};
          pp.forEach(p => { const s = hxSide(p.id); (sides[s] = sides[s] || []).push(p); });
          c.hxSides = {};
          for (const s in sides) {
            const h = hubOf(c, s);
            m.nodes[h].hx = c.id;
            m.nodes[h].side = s;
            c.hxSides[s] = h;
            sides[s].forEach(p => addE(p.node, h, { kind: 'hx', G0: COND.hx, side: s }));
          }
          break;
        }
        case 'reservoir': {
          const r = {
            id: c.id, comp: c, atm: !!cls.atm, ports: [], jacket: null, cap: 10, height: 3, name: c.tag,
            bio: /bio|ferment|culture/i.test(`${c.def.id} ${c.item.desc || ''} ${(c.item.props || {}).service || ''}`),
            fluid: fluidOf(`${c.item.desc || ''} ${(c.item.props || {}).service || ''}`),
          };
          const data = `${(c.item.props || {}).data || ''}`;
          const cap = num((/(?:capacity|volume)[^:\n]*:\s*([\d.,]+)\s*m/i.exec(data) || [])[1], NaN);
          const ht = num((/height[^:\n]*:\s*([\d.,]+)\s*(mm|m)\b/i.exec(data) || [])[1], NaN);
          const htUnit = (/height[^:\n]*:\s*[\d.,]+\s*(mm|m)\b/i.exec(data) || [])[1];
          const id = c.def.id;
          const capL = PID.Model && PID.Model.capacityOf ? PID.Model.capacityOf(c.item) : null; // Capacity field, litres
          r.cap = capL !== null ? capL / 1000 : isNum(cap) && cap > 0 ? cap : /^column\./.test(id) ? 15 : /^reactor\./.test(id) ? 5 : /^tank\./.test(id) ? 25 : /ibc/.test(id) ? 1 : 8;
          r.height = isNum(ht) && ht > 0 ? (htUnit === 'mm' ? ht / 1000 : ht) : /^column\./.test(id) ? 12 : /horizontal|drum/.test(id) ? 2 : 3;
          r.hydro = 0.0981 * r.height;                     // bar of liquid head at 100 % level
          const bb = c.bbox;
          for (const p of pp) {
            if (JACKET_RE.test(p.id)) {
              if (!r.jacket) r.jacket = hubOf(c, 'jacket');
              m.nodes[r.jacket].jacketOf = c.id;
              addE(p.node, r.jacket, { kind: 'hx', G0: COND.hx, side: 'jacket' });
              continue;
            }
            const elev = bb.h > 1 ? clamp((bb.y + bb.h - p.y) / bb.h, 0, 1) : 0.5;
            const f = fixedNode(`res:${c.id}:${p.id}`, { bc: 'res', res: c.id, port: p.id, elev, x: p.x, y: p.y });
            const e = addE(f, p.node, { kind: 'res', G0: COND.res });
            r.ports.push({ id: p.id, node: p.node, fixed: f, elev, edge: e.i });
          }
          c.res = r;
          m.reservoirs.push(r);
          break;
        }
        case 'connector': {
          const list = attachedPipes.get(c.id) || [];
          let dir = cls.dir;
          if (dir === 'auto') {
            let outN = 0, inN = 0;
            list.forEach(a => { if (a.end === 0) outN++; else inN++; });
            dir = outN > inN ? 'in' : inN > outN ? 'out' : 'in';
            // flags labelled as outgoing streams
            const txt = `${(c.item.props || {}).text || ''}`;
            if (outN === inN && /\b(out|to|product|drain|vent|off.?gas|return|condensate)\b/i.test(txt)) dir = 'out';
          }
          c.dir = dir;
          const txt = cls.fluidText || `${(c.item.props || {}).stream || ''} ${(c.item.props || {}).text || ''} ${(c.item.props || {}).ref || ''} ${c.item.desc || ''}`;
          // fluid from the connector text, else from the attached pipe's fluid
          let fl = fluidOf(txt);
          if (!fl) for (const a of list) { const pr = m.pipes.get(a.pipe); if (pr && pr.fluid) { fl = pr.fluid; break; } }
          c.fluid = fl;
          c.supply = cls.supply || (fl && fl.key === 'steam' ? 3 : fl && fl.gas ? 4 : 1);
          const f = fixedNode(`bc:${c.id}`, { bc: 'conn', comp: c.id });
          const used = pp.filter(p => list.some(a => a.port === p.id));
          (used.length ? used : pp.slice(0, 1)).forEach(p => addE(f, p.node, { kind: 'bc', G0: 1 }));
          c.bcNode = f;
          m.connectors.push(c);
          break;
        }
        case 'outlet': {
          const f = fixedNode(`atm:${c.id}`, { bc: 'atm', comp: c.id });
          addE(pp[0].node, f, { kind: 'bc', G0: COND.outlet, outlet: true });
          c.dir = 'out';
          c.bcNode = f;
          break;
        }
        case 'driver':
          m.drivers.push(c);
          break;
        case 'instrument':
          m.instruments.push(c);
          break;
        default:
          break;
      }
    }

    // node -> incident edges
    m.nodeEdges = m.nodes.map(() => []);
    for (const e of m.edges) { m.nodeEdges[e.a].push(e.i); m.nodeEdges[e.b].push(e.i); }

    buildControl(m, doc, pipeRecs);
    // relief set pressures
    for (const c of m.valves) {
      if (c.role !== 'relief' && c.role !== 'reliefOut') continue;
      const sp = num((c.item.props || {}).setp, NaN);
      c.setP = isNum(sp) && sp > 0 ? sp : Math.max(1, 0.85 * m.maxHead);
    }
    return m;
  }

  /* ---------------------------------------------------------------------------------------------------------------
   * Control system: signal graph, instrument measurements, controller outputs, interlocks
   * ------------------------------------------------------------------------------------------------------------- */

  function buildControl(m, doc, pipeRecs) {
    const sig = new Map();      // compId -> [{other, lineType}]
    const conn = new Map();     // compId -> [attachment]  (instrument / process connection lines)
    const addSig = (a, b, lt) => { if (!sig.has(a)) sig.set(a, []); sig.get(a).push({ other: b, lineType: lt }); };
    const addConn = (a, att) => { if (!conn.has(a)) conn.set(a, []); conn.get(a).push(att); };
    for (const p of doc.pipes()) {
      const lt = PID.LineTypes[p.lineType] || {};
      if ((lt.group || 'process') !== 'signal' || !p.points || p.points.length < 2) continue;
      const ends = [p.from, p.to].map((ref, k) => {
        const pt = k === 0 ? p.points[0] : p.points[p.points.length - 1];
        if (ref && m.comps.has(ref.item)) return { comp: ref.item, port: ref.port, x: pt[0], y: pt[1] };
        if (ref && m.pipes.has(ref.item)) return { pipe: ref.item, x: pt[0], y: pt[1] };
        return { free: true, x: pt[0], y: pt[1] };
      });
      const [A, B] = ends;
      if (p.lineType === 'connection' || p.lineType === 'capillary') {
        // process connection: instrument (or element) <-> process
        const isInst = e => e.comp && m.comps.get(e.comp).role === 'instrument';
        if (isInst(A) && !isInst(B)) addConn(A.comp, B);
        else if (isInst(B) && !isInst(A)) addConn(B.comp, A);
        else if (A.comp && B.comp) { addSig(A.comp, B.comp, p.lineType); addSig(B.comp, A.comp, p.lineType); }
        continue;
      }
      if (A.comp && B.comp) { addSig(A.comp, B.comp, p.lineType); addSig(B.comp, A.comp, p.lineType); }
      else if (A.comp && B.free) addConn(A.comp, Object.assign({ sigFree: true }, B));
      else if (B.comp && A.free) addConn(B.comp, Object.assign({ sigFree: true }, A));
    }
    // mechanical / shaft links between drivers and pumps
    m.sig = sig;
    for (const d of m.drivers) {
      let pump = null;
      for (const s of sig.get(d.id) || []) { const o = m.comps.get(s.other); if (o && (o.role === 'pump' || o.role === 'pumpSource')) pump = o; }
      if (!pump) {
        let best = Infinity;
        for (const p of m.pumps) {
          const dd = Math.hypot(p.cx - d.cx, p.cy - d.cy);
          const lim = Math.max(d.bbox.w, d.bbox.h, p.bbox.w, p.bbox.h) * 2.2 + 40;
          if (dd < lim && dd < best) { best = dd; pump = p; }
        }
      }
      if (pump) { d.drives = pump.id; pump.driver = d.id; }
    }

    const nearestReservoir = (x, y, lim) => {
      let best = null, bd = lim || 140;
      for (const r of m.reservoirs) {
        const b = r.comp.bbox;
        const dx = Math.max(b.x - x, 0, x - (b.x + b.w)), dy = Math.max(b.y - y, 0, y - (b.y + b.h));
        const d = Math.hypot(dx, dy);
        if (d < bd) { bd = d; best = r; }
      }
      return best;
    };
    const nearestSeg = (x, y, lim) => {
      let best = null, bd = lim || 60;
      for (const s of m.segs) {
        const pr = project(s.pts, { x, y });
        if (pr.d < bd) { bd = pr.d; best = s; }
      }
      return best;
    };
    const nearestComp = (x, y, lim) => {
      let best = null, bd = lim || 30;
      for (const c of m.comps.values()) {
        if (c.role === 'instrument' || c.role === 'none') continue;
        const b = c.bbox;
        const dx = Math.max(b.x - x, 0, x - (b.x + b.w)), dy = Math.max(b.y - y, 0, y - (b.y + b.h));
        const d = Math.hypot(dx, dy);
        if (d < bd) { bd = d; best = c; }
      }
      return best;
    };
    // reservoir reachable through pipes / fittings / valves (not through pumps or other equipment)
    const reservoirFromNode = (start, maxDepth) => {
      const seen = new Set([start]);
      let frontier = [start];
      for (let d = 0; d < (maxDepth || 14) && frontier.length; d++) {
        const next = [];
        for (const n of frontier) {
          for (const ei of m.nodeEdges[n]) {
            const e = m.edges[ei];
            if (e.kind === 'res') { const nd = m.nodes[e.a]; return m.comps.get(nd.res).res; }
            if (!/^(pipe|tee|valve|check|cv|fitting)$/.test(e.kind)) continue;
            const o = e.a === n ? e.b : e.a;
            if (!seen.has(o)) { seen.add(o); next.push(o); }
          }
        }
        frontier = next;
      }
      return null;
    };
    const jacketReservoirFromNode = (start) => {
      const seen = new Set([start]);
      let frontier = [start];
      for (let d = 0; d < 10 && frontier.length; d++) {
        const next = [];
        for (const n of frontier) {
          const nd = m.nodes[n];
          if (nd.jacketOf) return m.comps.get(nd.jacketOf).res;
          for (const ei of m.nodeEdges[n]) {
            const e = m.edges[ei];
            if (!/^(pipe|tee|valve|cv|fitting|hx)$/.test(e.kind)) continue;
            const o = e.a === n ? e.b : e.a;
            if (!seen.has(o)) { seen.add(o); next.push(o); }
          }
        }
        frontier = next;
      }
      return null;
    };
    const segAt = (pipeId, x, y) => {
      const rec = m.pipes.get(pipeId);
      if (!rec) return null;
      const pr = project(rec.pts, { x, y });
      for (const si of rec.segs) { const s = m.segs[si]; if (pr.s >= s.s0 - 0.5 && pr.s <= s.s1 + 0.5) return { seg: s, s: pr.s }; }
      return rec.segs.length ? { seg: m.segs[rec.segs[0]], s: pr.s } : null;
    };

    /** Resolve what an attachment measures for variable v -> meas object. */
    const measureFrom = (att, v) => {
      if (!att) return null;
      if (att.comp) {
        const c = m.comps.get(att.comp);
        if (!c) return null;
        if (c.res) {
          if (v === 'P') return { type: 'resP', res: c.res };
          return { type: 'res', res: c.res };
        }
        if (c.role === 'instrument') return null;
        // in-line element (orifice, thermowell, analyser probe, flow meter …) or any component
        const pn = c.portList.filter(p => p.proc);
        if (v === 'L' || v === 'W') { for (const p of pn) { const r = reservoirFromNode(p.node); if (r) return { type: 'res', res: r }; } return null; }
        if (v === 'T') { for (const p of pn) { const r = jacketReservoirFromNode(p.node); if (r) return { type: 'res', res: r, via: c.id }; } }
        if (v === 'F' && c.edges.length) return { type: 'edge', edge: c.edges[0], node: pn[0] ? pn[0].node : -1 };
        if (pn.length) return { type: 'node', node: pn[pn.length > 1 ? 1 : 0].node, edge: c.edges[0] };
        return null;
      }
      if (att.pipe) {
        const sa = segAt(att.pipe, att.x, att.y);
        if (!sa) return null;
        const s = sa.seg;
        const nodeN = Math.abs(sa.s - s.s0) < Math.abs(sa.s - s.s1) ? s.a : s.b;
        if (v === 'L' || v === 'W') { const r = reservoirFromNode(nodeN); return r ? { type: 'res', res: r } : null; }
        if (v === 'T') { const r = jacketReservoirFromNode(nodeN); if (r) return { type: 'res', res: r }; }
        return { type: v === 'F' ? 'edge' : 'node', edge: s.edge, node: nodeN };
      }
      // free end: whatever is close
      const c = nearestComp(att.x, att.y, 30);
      if (c && c.res) return v === 'P' ? { type: 'resP', res: c.res } : { type: 'res', res: c.res };
      if (v === 'L' || v === 'W') { const r = nearestReservoir(att.x, att.y, 80); return r ? { type: 'res', res: r } : null; }
      if (c && c.role !== 'instrument') return measureFrom({ comp: c.id }, v);
      const s = nearestSeg(att.x, att.y, 40);
      if (s) return { type: v === 'F' ? 'edge' : 'node', edge: s.edge, node: s.a };
      return null;
    };

    const loopOf = c => { const p = c.item.props || {}; return String(p.loop || (/(\d+)\s*[A-Z]?$/.exec(c.tag || '') || [])[1] || ''); };
    const instInfo = new Map();
    for (const c of m.instruments) {
      const f = parseFn((c.item.props || {}).fn || (c.tag || '').split('-')[0]);
      instInfo.set(c.id, f);
      c.fn = f;
      c.loop = loopOf(c);
    }

    // measurement of each instrument
    const measOf = (c, v, depth, seen) => {
      seen = seen || new Set();
      if (seen.has(c.id)) return null;
      seen.add(c.id);
      for (const att of conn.get(c.id) || []) {
        const r = measureFrom(att, v);
        if (r) return r;
      }
      if (depth > 3) return null;
      // through the signal graph: transmitter / element of the same variable first
      const ns = (sig.get(c.id) || []).map(s => m.comps.get(s.other)).filter(Boolean);
      for (const o of ns) {
        if (o.role === 'instrument') {
          const f = o.fn;
          if (f && f.v === v && !f.ctl) { const r = measOf(o, v, depth + 1, seen); if (r) return r; }
        } else if (o.role !== 'cv' && o.role !== 'pump' && o.role !== 'driver') {
          const r = measureFrom({ comp: o.id }, v);
          if (r) return r;
        }
      }
      for (const o of ns) {
        if (o.role === 'instrument' && o.fn && o.fn.v === v) { const r = measOf(o, v, depth + 1, seen); if (r) return r; }
      }
      return null;
    };

    for (const c of m.instruments) {
      const f = c.fn;
      if (!f) continue;
      let meas = measOf(c, f.v, 0);
      if (!meas) {
        // same loop transmitter / element
        for (const o of m.instruments) {
          if (o === c || o.loop !== c.loop || !o.fn || o.fn.v !== f.v) continue;
          meas = measOf(o, f.v, 0);
          if (meas) break;
        }
      }
      if (!meas && (f.v === 'L' || f.v === 'W')) { const r = nearestReservoir(c.cx, c.cy, 160); if (r) meas = { type: 'res', res: r, guessed: true }; }
      c.meas = meas;
      // switch / alarm thresholds (level switches tripping at their nozzle height)
      if (f.sw || f.al) {
        const span = SPAN[f.v] || [0, 100];
        const k = { H: 0.8, HH: 0.9, L: 0.2, LL: 0.1 }[f.hl] || 0.8;
        c.limit = span[0] + (span[1] - span[0]) * k;
        if ((f.v === 'L') && meas && meas.type === 'res') {
          for (const att of conn.get(c.id) || []) {
            if (att.comp === meas.res.id && meas.res.comp.ports[att.port]) {
              const bb = meas.res.comp.bbox, py = meas.res.comp.ports[att.port].y;
              c.limit = clamp((bb.y + bb.h - py) / bb.h, 0.05, 0.97) * 100;
            }
          }
        }
        if (f.v === 'F' && m.pumps.length) c.limit = f.hl[0] === 'L' ? 0.8 : 15;
        if (f.v === 'P') c.limit = f.hl[0] === 'L' ? 0.3 : Math.max(1, 0.8 * m.maxHead);
      }
    }

    // final elements reached through signal lines (controllers, switches -> valves / pumps / drivers)
    const finalElements = c => {
      const out = [];
      const seen = new Set([c.id]);
      let frontier = [c.id];
      for (let d = 0; d < 4 && frontier.length; d++) {
        const next = [];
        for (const id of frontier) {
          for (const s of sig.get(id) || []) {
            if (seen.has(s.other)) continue;
            seen.add(s.other);
            const o = m.comps.get(s.other);
            if (!o) continue;
            if (o.role === 'cv' || o.role === 'pump' || o.role === 'pumpSource') out.push(o.id);
            else if (o.role === 'driver') { if (o.drives) out.push(o.drives); }
            else if (o.role === 'valve') out.push(o.id);
            else if (o.role === 'instrument' && o.fn && (o.fn.relay || /^[A-Z]Y/.test(o.fn.fn))) next.push(o.id);
          }
        }
        frontier = next;
      }
      return Array.from(new Set(out));
    };

    for (const c of m.instruments) {
      const f = c.fn;
      if (!f) continue;
      if (f.ctl) {
        let outs = finalElements(c).filter(id => m.comps.get(id).role === 'cv');
        if (!outs.length) {
          // by loop number: FV-101 / LV-101 …
          outs = m.valves.filter(v => v.role === 'cv' && c.loop && new RegExp(`(^|\\D)${c.loop}[A-Z]?$`).test(v.tag || '')).map(v => v.id);
          const pref = outs.filter(id => (m.comps.get(id).tag || '')[0] === f.v);
          if (pref.length) outs = pref;
        }
        const ctl = { id: c.id, comp: c, v: f.v, fn: f, outs, meas: c.meas, manualOnly: f.v === 'H' || !c.meas };
        c.ctl = ctl;
        m.controllers.push(ctl);
        outs.forEach(id => { const v = m.comps.get(id); v.controller = v.controller || c.id; });
      }
      if (f.sw) {
        c.trips = finalElements(c);
      }
    }
  }

  /* ================================================================================================================
   * State
   * ============================================================================================================== */

  function defaultSP(ctl, m) {
    const v = ctl.v;
    // level: half full; bioreactor temperature 37 °C; everything else starts at the measured value (null = take PV)
    if (v === 'L' || v === 'W') return 50;
    if (v === 'T') { const r = ctl.meas && ctl.meas.res; return r && r.bio ? 37 : null; }
    if (v === 'A') return 7;
    return null;
  }

  function isSpare(c, m) {
    const t = `${c.item.desc || ''} ${(c.item.props || {}).service || ''}`;
    if (/spare|stand-?by|reserve|back-?up/i.test(t)) return true;
    const mt = /^(.*\d)B$/.exec(c.tag || '');
    if (mt && m.pumps.some(p => p !== c && p.tag === mt[1] + 'A')) return true;
    return false;
  }

  /** Fresh state from the drawing; `prev` (optional) carries user choices and dynamic values over by item id. */
  function initState(m, prev) {
    const st = {
      t: prev ? prev.t : 0, items: {}, res: {}, ctl: {}, inst: {}, relief: {}, alarms: {}, warn: {}, events: prev ? prev.events : [],
      hist: prev ? prev.hist : {}, histT: prev ? prev.histT : -1, version: (prev && prev.version) || 0, sol: null, gainsAt: -1,
    };
    const P = prev || { items: {}, res: {}, ctl: {}, inst: {}, relief: {}, alarms: {}, warn: {} };
    for (const c of m.comps.values()) {
      const p = c.item.props || {};
      const old = P.items[c.id];
      let s = null;
      switch (c.role) {
        case 'valve': s = { open: c.cls.spectacle ? p.state !== 'closed' : !p.nc }; break;
        case 'check': s = { open: true }; break;
        case 'bleeder': s = { open: false }; break;
        case 'cv': s = { opening: c.controller ? 0.5 : 1, mode: c.controller ? 'auto' : 'manual' }; break;
        case 'relief': case 'reliefOut': s = {}; break;
        case 'pump': case 'pumpSource': s = { run: !isSpare(c, m) }; break;
        case 'connector': case 'outlet': s = { role: c.dir === 'in' ? 'source' : 'sink', supply: c.supply || SUPPLY }; break;
        default: break;
      }
      if (s) st.items[c.id] = old ? Object.assign(s, old) : s;
    }
    for (const r of m.reservoirs) {
      const old = P.res[r.id];
      st.res[r.id] = old ? Object.assign({}, old) : { V: 0.5 * r.cap, T: r.bio ? 35 : AMBIENT, a: 0, Pg: 0, fixed: false };
      if (st.res[r.id].V > r.cap) st.res[r.id].V = r.cap;
    }
    for (const ctl of m.controllers) {
      const old = P.ctl[ctl.id];
      st.ctl[ctl.id] = old ? Object.assign({}, old) : { sp: defaultSP(ctl, m), mode: ctl.manualOnly ? 'manual' : 'auto', s: 0, I: 0, man: 50, kp: TUNE[ctl.v] ? TUNE[ctl.v][0] : 1, ti: TUNE[ctl.v] ? TUNE[ctl.v][1] : 60, g: {} };
      st.ctl[ctl.id].g = {};
      // level controllers start at their set point
      if (!old && ctl.meas && ctl.meas.type === 'res' && (ctl.v === 'L' || ctl.v === 'W')) st.res[ctl.meas.res.id].V = ctl.meas.res.cap * st.ctl[ctl.id].sp / 100;
    }
    for (const c of m.instruments) {
      const old = P.inst[c.id];
      st.inst[c.id] = old ? Object.assign({}, old) : { fail: '' };
    }
    if (prev) { st.relief = Object.assign({}, P.relief); st.alarms = Object.assign({}, P.alarms); st.warn = Object.assign({}, P.warn); }
    return st;
  }

  /* ================================================================================================================
   * Hydraulic solution
   * ============================================================================================================== */

  function edgeParams(m, st, e, ov) {
    // returns [G, H, fwd]
    const c = e.comp ? m.comps.get(e.comp) : null;
    const s = c ? (ov && ov[c.id]) || st.items[c.id] || {} : {};
    switch (e.kind) {
      case 'valve': return [s.open ? e.G0 : 0, 0, false];
      case 'check': return [s.open === false ? 0 : e.G0, 0, !s.failOpen];
      case 'cv': {
        let o = clamp(isNum(s.opening) ? s.opening : 1, 0, 1);
        if (e.inv) o = 1 - o;
        return [e.G0 * o, 0, false];
      }
      case 'relief': {
        // spring-loaded: passes forward once the pressure difference exceeds the set pressure (cracking pressure)
        if (s.stuckOpen) return [e.G0, 0, false];
        if (s.stuck) return [0, 0, true];
        return [e.G0, -(c.setP || 1), true];
      }
      case 'pump': return [s.run && !s.trip ? e.G0 : 0, e.H, true];
      case 'bc': {
        if (e.outlet) return [e.G0, 0, false];
        if (s.role === 'closed') return [0, 0, false];
        return [s.role === 'source' ? COND.src : COND.sink, 0, false];
      }
      default: return [e.G0, 0, false];
    }
  }

  function fixedPressure(m, st, n) {
    if (n.bc === 'res') {
      const r = m.comps.get(n.res).res, rs = st.res[r.id];
      const lvl = rs.V / r.cap;
      const pg = r.atm ? 0 : rs.Pg;
      return pg + (lvl > n.elev ? (lvl - n.elev) * r.hydro : 0);
    }
    if (n.bc === 'conn') {
      const s = st.items[n.comp] || {};
      return s.role === 'source' ? (isNum(+s.supply) ? +s.supply : SUPPLY) : 0;
    }
    return 0; // atmosphere, sump
  }

  /** Preconditioned conjugate gradients on the reduced Laplacian. */
  function pcg(n, diag, links, b, x, maxIt) {
    const r = new Float64Array(n), z = new Float64Array(n), p = new Float64Array(n), Ap = new Float64Array(n);
    const mul = (v, out) => {
      for (let i = 0; i < n; i++) out[i] = diag[i] * v[i];
      for (let k = 0; k < links.length; k += 3) { const a = links[k], c = links[k + 1], g = links[k + 2]; out[a] -= g * v[c]; out[c] -= g * v[a]; }
    };
    mul(x, Ap);
    let bn = 0;
    for (let i = 0; i < n; i++) { r[i] = b[i] - Ap[i]; z[i] = r[i] / diag[i]; p[i] = z[i]; bn += b[i] * b[i]; }
    let rz = 0;
    for (let i = 0; i < n; i++) rz += r[i] * z[i];
    const tol = 1e-20 * Math.max(bn, 1);
    for (let it = 0; it < maxIt; it++) {
      let rr = 0;
      for (let i = 0; i < n; i++) rr += r[i] * r[i];
      if (rr <= tol) break;
      mul(p, Ap);
      let pAp = 0;
      for (let i = 0; i < n; i++) pAp += p[i] * Ap[i];
      if (!(pAp > 0)) break;
      const al = rz / pAp;
      let rz2 = 0;
      for (let i = 0; i < n; i++) { x[i] += al * p[i]; r[i] -= al * Ap[i]; z[i] = r[i] / diag[i]; rz2 += r[i] * z[i]; }
      const be = rz2 / rz;
      rz = rz2;
      for (let i = 0; i < n; i++) p[i] = z[i] + be * p[i];
    }
    return x;
  }

  /**
   * Solve pressures and flows. opts.override: {compId: itemState} (what-if probes), opts.noRelief: do not change
   * relief states (probing), opts.props: false to skip fluid property propagation.
   */
  function solve(m, st, opts) {
    opts = opts || {};
    const N = m.nodes.length, E = m.edges.length;
    const P = new Float64Array(N);
    if (st.sol && st.sol.P.length === N) P.set(st.sol.P);
    const fixed = new Uint8Array(N);
    for (const n of m.fixed) { fixed[n.i] = 1; P[n.i] = fixedPressure(m, st, n); }
    const G = new Float64Array(E), H = new Float64Array(E), fwd = new Uint8Array(E), act = new Uint8Array(E);
    const stx = st;
    for (const e of m.edges) {
      const [g, h, f] = edgeParams(m, stx, e, opts.override);
      G[e.i] = g; H[e.i] = h; fwd[e.i] = f ? 1 : 0; act[e.i] = g > 0 ? 1 : 0;
    }
    const solvable = new Uint8Array(N);
    const uIndex = new Int32Array(N);
    const parent = new Int32Array(N);
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    for (let iter = 0; iter < 10; iter++) {
      // connected components over active edges
      for (let i = 0; i < N; i++) parent[i] = i;
      for (const e of m.edges) if (act[e.i]) { const a = find(e.a), b = find(e.b); if (a !== b) parent[a] = b; }
      const anchored = new Uint8Array(N);
      for (let i = 0; i < N; i++) if (fixed[i]) anchored[find(i)] = 1;
      let n = 0;
      for (let i = 0; i < N; i++) {
        solvable[i] = anchored[find(i)];
        uIndex[i] = solvable[i] && !fixed[i] ? n++ : -1;
      }
      const diag = new Float64Array(n), b = new Float64Array(n), x = new Float64Array(n), links = [];
      for (let i = 0; i < N; i++) if (uIndex[i] >= 0) x[uIndex[i]] = P[i];
      for (const e of m.edges) {
        if (!act[e.i]) continue;
        const g = G[e.i], h = H[e.i], ua = uIndex[e.a], ub = uIndex[e.b];
        if (ua >= 0) { diag[ua] += g; b[ua] -= g * h; if (ub < 0) b[ua] += g * P[e.b]; }
        if (ub >= 0) { diag[ub] += g; b[ub] += g * h; if (ua < 0) b[ub] += g * P[e.a]; }
        if (ua >= 0 && ub >= 0) links.push(ua, ub, g);
      }
      for (let i = 0; i < n; i++) if (!(diag[i] > 0)) diag[i] = 1;
      if (n) pcg(n, diag, links, b, x, Math.max(60, n * 3));
      for (let i = 0; i < N; i++) { if (uIndex[i] >= 0) P[i] = x[uIndex[i]]; else if (!solvable[i]) P[i] = NaN; }
      // active set: one-way elements, relief valves
      let changed = false;
      for (const e of m.edges) {
        const pa = P[e.a], pb = P[e.b];
        if (!fwd[e.i] || !(G[e.i] > 0)) continue;
        if (!isNum(pa) || !isNum(pb)) continue;
        const pot = pa - pb + H[e.i];
        if (act[e.i] && pot < -1e-7) { act[e.i] = 0; changed = true; }
        else if (!act[e.i] && pot > 1e-6) { act[e.i] = 1; changed = true; }
      }
      if (!changed) break;
    }
    const q = new Float64Array(E);
    for (const e of m.edges) {
      if (!act[e.i]) continue;
      const pa = P[e.a], pb = P[e.b];
      if (!isNum(pa) || !isNum(pb)) continue;
      q[e.i] = G[e.i] * (pa - pb + H[e.i]);
    }
    const sol = { P, q, act, G, solvable, fixed, t: st.t };
    if (opts.props !== false) propagate(m, st, sol);
    return sol;
  }

  /** Fluid properties carried with the flow: liquid fraction, temperature, acidity (a = 7 − pH), fluid kind. */
  function propagate(m, st, sol) {
    const N = m.nodes.length;
    const ph = new Float64Array(N).fill(NaN), T = new Float64Array(N).fill(NaN), A = new Float64Array(N).fill(NaN);
    const fl = new Int16Array(N).fill(-1), inflow = new Float64Array(N);
    for (const n of m.fixed) {
      const i = n.i;
      if (n.bc === 'res') {
        const r = m.comps.get(n.res).res, rs = st.res[r.id];
        const lvl = rs.V / r.cap;
        const liquid = lvl > n.elev + 0.005 || lvl >= 0.999;
        ph[i] = liquid && rs.V > 1e-4 ? 1 : 0;
        T[i] = rs.T; A[i] = rs.a;
        fl[i] = liquid ? (r.fluid ? r.fluid.i : (rs.fluid >= 0 ? rs.fluid : F_PROCESS)) : (r.atm ? F_AIR : (rs.gasFluid >= 0 ? rs.gasFluid : F_GAS));
      } else if (n.bc === 'conn') {
        const c = m.comps.get(n.comp), f = c.fluid;
        const s = st.items[c.id] || {};
        if (s.role === 'source') {
          ph[i] = f && f.gas ? 0 : 1; T[i] = f ? f.T : AMBIENT; A[i] = f && f.a ? f.a : 0; fl[i] = f ? f.i : F_PROCESS;
        } else { ph[i] = 0; T[i] = AMBIENT; A[i] = 0; fl[i] = F_AIR; }
      } else if (n.bc === 'sump') { ph[i] = 1; T[i] = AMBIENT; A[i] = 0; fl[i] = FLUID_BY_KEY.water.i; }
      else { ph[i] = 0; T[i] = AMBIENT; A[i] = 0; fl[i] = F_AIR; }
    }
    const q = sol.q;
    for (const e of m.edges) {
      const v = q[e.i];
      if (v > EPS_Q * 0.05) inflow[e.b] += v; else if (v < -EPS_Q * 0.05) inflow[e.a] -= v;
    }
    const isFixed = sol.fixed;
    for (let pass = 0; pass < 40; pass++) {
      let delta = 0;
      for (let i = 0; i < N; i++) {
        if (isFixed[i] || !(inflow[i] > 0)) continue;
        let sP = 0, sT = 0, sA = 0, w = 0, best = -1, bq = 0;
        for (const ei of m.nodeEdges[i]) {
          const e = m.edges[ei];
          const v = q[ei];
          let from = -1, qq = 0;
          if (e.b === i && v > 0) { from = e.a; qq = v; } else if (e.a === i && v < 0) { from = e.b; qq = -v; }
          if (from < 0 || !isNum(T[from])) continue;
          sP += qq * ph[from]; sT += qq * T[from]; sA += qq * A[from]; w += qq;
          if (qq > bq) { bq = qq; best = fl[from]; }
        }
        if (!(w > 0)) continue;
        let nT = sT / w;
        const nd = m.nodes[i];
        if (nd.hx) {
          const c = m.comps.get(nd.hx);
          if (c.cls.heat) nT += c.cls.heat;
          for (const side in c.hxSides || {}) {
            const o = c.hxSides[side];
            if (o === i || !(inflow[o] > 0)) continue;
            const oT = rawInflowT(m, q, T, o);
            if (isNum(oT)) nT += 0.6 * (oT - nT) * Math.min(1, inflow[o] / Math.max(inflow[i], 1e-6));
          }
        }
        const nP = sP / w, nA = sA / w;
        if (!isNum(T[i])) delta += 1; else delta += Math.abs(nT - T[i]) + Math.abs(nP - ph[i]);
        ph[i] = nP; T[i] = nT; A[i] = nA; fl[i] = best;
      }
      if (delta < 1e-4) break;
    }
    sol.ph = ph; sol.T = T; sol.A = A; sol.fl = fl; sol.inflow = inflow;
    return sol;
  }
  function rawInflowT(m, q, T, i) {
    let s = 0, w = 0;
    for (const ei of m.nodeEdges[i]) {
      const e = m.edges[ei], v = q[ei];
      let from = -1, qq = 0;
      if (e.b === i && v > 0) { from = e.a; qq = v; } else if (e.a === i && v < 0) { from = e.b; qq = -v; }
      if (from >= 0 && isNum(T[from])) { s += qq * T[from]; w += qq; }
    }
    return w > 0 ? s / w : NaN;
  }

  /* ================================================================================================================
   * Measurements
   * ============================================================================================================== */

  /** Nearest reservoir value for a stagnant node (the line is full of what the vessel holds). */
  function stagnantRes(m, node) {
    const seen = new Set([node]);
    let frontier = [node];
    for (let d = 0; d < 12 && frontier.length; d++) {
      const next = [];
      for (const n of frontier) {
        for (const ei of m.nodeEdges[n]) {
          const e = m.edges[ei];
          if (e.kind === 'res') return m.comps.get(m.nodes[e.a].res).res;
          if (!/^(pipe|tee|valve|check|cv|fitting)$/.test(e.kind)) continue;
          const o = e.a === n ? e.b : e.a;
          if (!seen.has(o)) { seen.add(o); next.push(o); }
        }
      }
      frontier = next;
    }
    return null;
  }

  /** True process value of a measurement (no instrument failure applied). */
  function measValue(m, st, sol, meas, v) {
    if (!meas || !sol) return NaN;
    if (meas.type === 'res' || meas.type === 'resP') {
      const r = meas.res, rs = st.res[r.id];
      if (v === 'L' || v === 'W') return 100 * rs.V / r.cap;
      if (v === 'P') return r.atm ? 0 : rs.Pg;
      if (v === 'T') return rs.T;
      if (v === 'A') return 7 - rs.a;
      if (v === 'F') return NaN;
      return NaN;
    }
    if (v === 'F') return Math.abs(sol.q[meas.edge] || 0);
    const n = meas.node >= 0 ? meas.node : (meas.edge >= 0 ? m.edges[meas.edge].a : -1);
    if (n < 0) return NaN;
    if (v === 'P') return isNum(sol.P[n]) ? sol.P[n] : 0;
    if (v === 'T' || v === 'A') {
      let x = v === 'T' ? sol.T[n] : sol.A[n];
      if (!isNum(x) || !(sol.inflow[n] > EPS_Q)) {
        const r = stagnantRes(m, n);
        if (r) x = v === 'T' ? st.res[r.id].T : st.res[r.id].a;
        else x = v === 'T' ? AMBIENT : 0;
      }
      return v === 'T' ? x : 7 - x;
    }
    return NaN;
  }

  /** Value shown / used by an instrument (failure modes applied). */
  function instValue(m, st, sol, c) {
    if (!c.fn) return NaN;
    const span = SPAN[c.fn.v] || [0, 100];
    const f = st.inst[c.id] && st.inst[c.id].fail;
    if (f === 'low') return span[0];
    if (f === 'high') return span[1];
    if (f === 'frozen' && isNum(st.inst[c.id].frozen)) return st.inst[c.id].frozen;
    return measValue(m, st, sol, c.meas, c.fn.v);
  }

  /** Controller metric used to find which way each valve acts (PV or its rate of change). */
  function ctlMetric(m, st, sol, ctl) {
    const meas = ctl.meas, v = ctl.v;
    if (!meas) return NaN;
    if (meas.type === 'res' || meas.type === 'resP') {
      const r = meas.res, rs = st.res[r.id];
      let liq = 0, tot = 0, heat = 0, acid = 0;
      for (const p of r.ports) {
        const qo = sol.q[p.edge]; // fixed -> port: positive = out of the vessel
        tot -= qo;
        const n = p.node;
        if (qo < 0) { const ph = isNum(sol.ph[n]) ? sol.ph[n] : 1; liq += -qo * ph; heat += -qo * ph * ((isNum(sol.T[n]) ? sol.T[n] : rs.T) - rs.T); acid += -qo * ph * ((isNum(sol.A[n]) ? sol.A[n] : rs.a) - rs.a); }
        else if (sol.ph[p.fixed] > 0.5) liq -= qo;
      }
      if (r.jacket >= 0 && r.jacket !== null) { const ji = sol.inflow[r.jacket]; const jT = rawInflowT(m, sol.q, sol.T, r.jacket); if (ji > 0 && isNum(jT)) heat += ji * 0.1 * (jT - rs.T); }
      if (v === 'L' || v === 'W') return liq;
      if (v === 'P') return tot;
      if (v === 'T') return heat;
      if (v === 'A') return -acid;
      return NaN;
    }
    return measValue(m, st, sol, meas, v);
  }

  /* ================================================================================================================
   * Dynamics
   * ============================================================================================================== */

  function event(st, sev, id, tag, text) {
    st.events.push({ t: st.t, sev, id: id || null, tag: tag || '', text });
    if (st.events.length > 1500) st.events.splice(0, st.events.length - 1500);
  }

  function probeGains(m, st, ctl) {
    const cs = st.ctl[ctl.id];
    cs.g = {};
    if (!ctl.outs.length || !ctl.meas) return;
    const base = solve(m, st, { noRelief: true });
    const m0 = ctlMetric(m, st, base, ctl);
    for (const vid of ctl.outs) {
      const s = st.items[vid] || {};
      const o = isNum(s.opening) ? s.opening : 0.5;
      const o2 = o > 0.7 ? o - 0.25 : o + 0.25;
      const ov = {}; ov[vid] = Object.assign({}, s, { opening: o2 });
      const sol2 = solve(m, st, { noRelief: true, override: ov });
      const m1 = ctlMetric(m, st, sol2, ctl);
      let g = 0;
      const d = (m1 - m0) * (o2 - o);
      if (isNum(d) && Math.abs(d) > 1e-7) g = d > 0 ? 1 : -1;
      if (!g) g = heuristicGain(m, ctl, vid);
      cs.g[vid] = g;
    }
  }
  function heuristicGain(m, ctl, vid) {
    const v = ctl.v, c = m.comps.get(vid);
    if (v === 'F') return 1;
    if (v === 'A') { const t = `${c.tag} ${c.item.desc || ''}`; return /acid/i.test(neighbourText(m, c)) || /A$/.test(c.tag) ? -1 : 1; }
    if (v === 'L' || v === 'P') {
      // valve between the vessel and an outlet → opening lowers level / pressure
      const r = ctl.meas && ctl.meas.res;
      if (r) { for (const p of c.portList) { const rr = p.proc ? stagnantRes(m, p.node) : null; if (rr === r) return p.id === 'in' ? -1 : 1; } }
      return -1;
    }
    return 1;
  }
  function neighbourText(m, c) {
    let t = '';
    for (const p of c.portList) for (const ei of p.proc ? m.nodeEdges[p.node] : []) { const e = m.edges[ei]; if (e.pipe) { const pr = m.pipes.get(e.pipe); t += ' ' + ((pr.item.props || {}).fluid || ''); } }
    return t;
  }

  function step(m, st, dt) {
    dt = clamp(+dt || 1, 0.05, 5);
    // 1. hydraulics with the current valve openings / pump states
    const sol = solve(m, st);
    st.sol = sol;
    for (const c of m.valves) {
      if (c.role !== 'relief' && c.role !== 'reliefOut') continue;
      let q = 0;
      for (const ei of c.edges) q += Math.abs(sol.q[ei]);
      const now = q > EPS_Q;
      const key = `relief:${c.id}`;
      st.warn[key] = now ? (st.warn[key] > 0 ? st.warn[key] + dt : dt) : (st.warn[key] < 0 ? st.warn[key] - dt : -dt);
      const was = !!st.relief[c.id];
      if (now !== was && Math.abs(st.warn[key]) >= (now ? 0.5 : 5)) {
        st.relief[c.id] = now;
        event(st, now ? 'alarm' : 'info', c.id, c.tag, now ? `${c.tag || 'Relief valve'} lifted — relieving ${q.toFixed(2)} m³/h (set ${c.setP.toFixed(1)} bar)` : `${c.tag || 'Relief valve'} reseated`);
      }
    }

    // 2. instruments: alarms, switches, interlocks
    for (const c of m.instruments) {
      const f = c.fn;
      if (!f) continue;
      const val = instValue(m, st, sol, c);
      const is = st.inst[c.id];
      is.value = val;
      if ((f.sw || f.al) && isNum(val) && isNum(c.limit)) {
        const high = f.hl[0] === 'H';
        const hyst = (SPAN[f.v] ? SPAN[f.v][1] - SPAN[f.v][0] : 100) * 0.02;
        const was = !!st.alarms[c.id];
        const on = high ? (was ? val > c.limit - hyst : val >= c.limit) : (was ? val < c.limit + hyst : val <= c.limit);
        if (on !== was) {
          st.alarms[c.id] = on;
          const what = `${VAR_NAME[f.v] || f.v} ${high ? 'high' : 'low'}${f.hl.length > 1 ? '-' + (high ? 'high' : 'low') : ''}`;
          event(st, on ? 'alarm' : 'info', c.id, c.tag, on ? `${c.tag}: ${what} (${fmtVal(f.v, val)})` : `${c.tag}: ${what} cleared`);
          if (on && f.sw && c.trips && c.trips.length) {
            for (const tid of c.trips) {
              const t = m.comps.get(tid), ts = st.items[tid];
              if (!t || !ts) continue;
              if (t.role === 'pump' || t.role === 'pumpSource') {
                if (ts.run && !ts.trip) { ts.trip = c.tag; event(st, 'action', tid, t.tag, `Interlock: ${c.tag} stopped ${t.tag}`); }
              } else if (t.role === 'cv') {
                ts.trip = c.tag; ts.opening = failOpening(t, ts.opening); event(st, 'action', tid, t.tag, `Interlock: ${c.tag} drove ${t.tag} to its fail position (${Math.round(ts.opening * 100)} %)`);
              } else if (t.role === 'valve') {
                if (ts.open) { ts.open = false; ts.trip = c.tag; event(st, 'action', tid, t.tag, `Interlock: ${c.tag} closed ${t.tag}`); }
              }
            }
          }
        }
      }
    }

    // 3. controllers
    if (st.gainsAt !== st.version || (st.t - (st.gainsT || 0) > 120)) {
      for (const ctl of m.controllers) probeGains(m, st, ctl);
      st.gainsAt = st.version;
      st.gainsT = st.t;
    }
    for (const ctl of m.controllers) {
      const cs = st.ctl[ctl.id];
      const pv = instValue(m, st, sol, ctl.comp);
      cs.pv = pv;
      if (cs.sp === null || cs.sp === undefined) {
        if (!isNum(pv)) continue;
        const stepv = { F: 0.1, P: 0.05, T: 0.5 }[ctl.v] || 0.1;
        cs.sp = Math.round(pv / stepv) * stepv;
        cs.sp = +cs.sp.toFixed(2);
        if (ctl.v === 'P' && cs.sp < 0.05) cs.sp = 1;
        if (ctl.v === 'F') cs.sp = +(Math.round(0.7 * pv / stepv) * stepv).toFixed(2);
      }
      const failed = st.inst[ctl.id] && st.inst[ctl.id].fail === 'output';
      let out;
      if (failed) { cs.out = NaN; for (const vid of ctl.outs) { const vs = st.items[vid]; if (vs && vs.mode !== 'manual' && !vs.trip) vs.opening = failOpening(m.comps.get(vid), vs.opening); } continue; }
      if (cs.mode === 'auto' && isNum(pv) && ctl.outs.length) {
        const span = SPAN[ctl.v] || [0, 100];
        const e = (cs.sp - pv) / (span[1] - span[0]);
        const kp = +cs.kp || 1, ti = Math.max(1, +cs.ti || 60);
        let I = cs.I + kp * e * dt / ti;
        I = clamp(I, -1.2, 1.2);
        let s = kp * e + I;
        if (s > 1 && e > 0) I = cs.I; else if (s < -1 && e < 0) I = cs.I;
        cs.I = I;
        s = clamp(kp * e + I, -1, 1);
        cs.s = s;
        out = (s + 1) / 2;
      } else if (cs.mode !== 'auto') {
        out = clamp((+cs.man || 0) / 100, 0, 1);
        cs.s = out * 2 - 1;
      } else out = (cs.s + 1) / 2;
      cs.out = out;
      const gs = ctl.outs.map(id => cs.g[id] || 1);
      const split = gs.some(g => g > 0) && gs.some(g => g < 0);
      ctl.outs.forEach((vid, k) => {
        const vs = st.items[vid];
        if (!vs || vs.mode === 'manual' || vs.trip || vs.failed) return;
        const g = gs[k];
        let o;
        if (cs.mode !== 'auto') o = out;
        else if (split) o = clamp(cs.s * g, 0, 1);
        else o = g > 0 ? out : 1 - out;
        // valve stroking speed: 10 %/s
        const cur = isNum(vs.opening) ? vs.opening : 0.5;
        vs.opening = cur + clamp(o - cur, -0.1 * dt, 0.1 * dt);
      });
    }

    // 4. reservoirs
    for (const r of m.reservoirs) {
      const rs = st.res[r.id];
      let liqIn = 0, liqOut = 0, gasIn = 0, gasOut = 0, heat = 0, acid = 0, bestIn = 0;
      for (const p of r.ports) {
        const qo = sol.q[p.edge]; // positive: vessel -> line
        const portLiquid = sol.ph[p.fixed] > 0.5;
        if (qo > 0) { if (portLiquid) liqOut += qo; else gasOut += qo; }
        else if (qo < 0) {
          const n = p.node, qi = -qo;
          const phv = isNum(sol.ph[n]) ? sol.ph[n] : 1;
          liqIn += qi * phv; gasIn += qi * (1 - phv);
          heat += qi * phv * ((isNum(sol.T[n]) ? sol.T[n] : rs.T) - rs.T);
          acid += qi * phv * ((isNum(sol.A[n]) ? sol.A[n] : rs.a) - rs.a);
          if (phv > 0.5 && sol.fl[n] >= 0 && qi > bestIn) { bestIn = qi; rs.inFluid = sol.fl[n]; }
          else if (sol.fl[n] >= 0) rs.gasFluid = sol.fl[n];
        }
      }
      if (rs.leak) liqOut += Math.min(r.cap * 0.8, 30);
      const h = dt / 3600;
      const V0 = rs.V;
      if (!rs.fixed) rs.V = clamp(rs.V + (liqIn - liqOut) * h, 0, r.cap);
      const Vm = Math.max(rs.V, r.cap * 0.03);
      rs.T += heat * h / Vm;
      if (r.jacket !== null && r.jacket >= 0) {
        const ji = sol.inflow[r.jacket];
        const jT = rawInflowT(m, sol.q, sol.T, r.jacket);
        const jph = isNum(sol.ph[r.jacket]) ? sol.ph[r.jacket] : 1;
        if (ji > 0 && isNum(jT)) rs.T += ji * (jph < 0.5 ? 0.04 : 0.4) * (jT - rs.T) * h / Vm;
      }
      rs.T += -(rs.T - AMBIENT) * 0.00004 * dt;
      rs.a += acid * h / Vm + (r.bio && rs.V > 0.01 * r.cap ? 0.00025 * dt : 0);
      rs.a = clamp(rs.a, -7, 7);
      if (!r.atm) {
        const Vg = Math.max(r.cap - rs.V, r.cap * 0.04);
        const dP = (1 + rs.Pg) * ((gasIn - gasOut) * h + (rs.V - V0)) / Vg;
        rs.Pg = clamp(rs.Pg + clamp(dP, -0.25, 0.25), -0.95, 40);
      }
      // level events
      const lvl = rs.V / r.cap;
      const prevFlag = st.warn[`res:${r.id}`] || '';
      let flag = '';
      if (lvl >= 0.999) flag = 'full'; else if (lvl <= 0.001) flag = 'empty';
      if (flag !== prevFlag) {
        st.warn[`res:${r.id}`] = flag;
        if (flag === 'full') event(st, 'alarm', r.id, r.name, `${r.name} is full${liqIn > liqOut ? ' — overflowing' : ''}`);
        else if (flag === 'empty') event(st, 'alarm', r.id, r.name, `${r.name} is empty`);
        else if (prevFlag) event(st, 'info', r.id, r.name, `${r.name} level back to ${Math.round(lvl * 100)} %`);
      }
      if (!r.atm) {
        const pf = st.warn[`resP:${r.id}`] || false;
        const hiP = rs.Pg > Math.max(2, m.maxHead * 0.8);
        if (hiP !== pf) { st.warn[`resP:${r.id}`] = hiP; if (hiP) event(st, 'alarm', r.id, r.name, `${r.name} pressure ${rs.Pg.toFixed(2)} barg — no gas outlet / vent open?`); }
      }
    }

    // 5. pumps
    for (const c of m.pumps) {
      const s = st.items[c.id];
      const ps = pumpStatus(m, st, sol, c);
      s.q = ps.q;
      const key = `pump:${c.id}`;
      const was = st.warn[key] || '';
      if (ps.state !== was) {
        st.warn[key] = ps.state;
        if (ps.state === 'deadhead') event(st, 'alarm', c.id, c.tag, `${c.tag} is running dead-headed — discharge blocked`);
        else if (ps.state === 'dry') event(st, 'alarm', c.id, c.tag, `${c.tag} is running dry — no liquid at the suction`);
        else if (was === 'deadhead' || was === 'dry') event(st, 'info', c.id, c.tag, `${c.tag} ${ps.state === 'running' ? 'pumping normally again' : 'no longer ' + (was === 'dry' ? 'running dry' : 'dead-headed')}`);
      }
    }

    // 6. history
    st.t += dt;
    if (st.t - st.histT >= HIST_DT) { st.histT = st.t; sample(m, st, sol); }
    return sol;
  }

  function failOpening(c, cur) {
    const f = String((c.item.props || {}).fail || '').toUpperCase();
    if (f === 'FO') return 1;
    if (f === 'FC') return 0;
    return isNum(cur) ? cur : 0.5;
  }

  function pumpStatus(m, st, sol, c) {
    const s = st.items[c.id] || {};
    let q = 0, pin = NaN, phin = NaN;
    for (const ei of c.edges) { const e = m.edges[ei]; if (e.kind === 'pump') { q += sol.q[ei]; pin = sol.P[e.a]; phin = sol.ph ? sol.ph[e.a] : NaN; } }
    if (!s.run || s.trip) return { state: s.trip ? 'tripped' : 'stopped', q: 0, pin };
    const qnom = c.pumpG * c.pumpH * 0.5;
    const isGasMover = c.cls.kind === 'compressor' || c.cls.kind === 'fan';
    if (!isNum(pin)) return { state: 'deadhead', q: 0, pin, blockedIn: true };
    if (pin < -0.6 * c.pumpH || (!isGasMover && q > EPS_Q && isNum(phin) && phin < 0.5)) return { state: 'dry', q, pin };
    if (q < Math.max(EPS_Q, qnom * 0.03)) return { state: 'deadhead', q, pin };
    return { state: 'running', q, pin };
  }

  function sample(m, st, sol) {
    const push = (k, v) => { const a = st.hist[k] || (st.hist[k] = []); a.push([st.t, v]); if (a.length > HIST_MAX) a.splice(0, a.length - HIST_MAX); };
    for (const r of m.reservoirs) push(r.id, 100 * st.res[r.id].V / r.cap);
    for (const ctl of m.controllers) { const cs = st.ctl[ctl.id]; push(ctl.id, cs.pv); push(ctl.id + ':sp', cs.sp); push(ctl.id + ':out', isNum(cs.out) ? cs.out * 100 : NaN); }
    for (const c of m.instruments) if (!c.ctl) push(c.id, st.inst[c.id].value);
    for (const c of m.pumps) push(c.id, st.items[c.id].q || 0);
    for (const c of m.valves) if (c.role === 'cv') push(c.id, 100 * (st.items[c.id].opening || 0));
  }

  /* ================================================================================================================
   * Analysis: line states, warnings
   * ============================================================================================================== */

  function analyze(m, st, sol) {
    sol = sol || st.sol || solve(m, st);
    const segs = new Array(m.segs.length);
    // open connectivity (for blocked-in sections)
    const N = m.nodes.length;
    const parent = new Int32Array(N);
    for (let i = 0; i < N; i++) parent[i] = i;
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const isOpen = e => {
      if (e.kind === 'bc' || e.kind === 'res') return false;
      if (e.kind === 'check') return true;
      if (e.kind === 'relief') return false;
      return sol.G[e.i] > 0;
    };
    for (const e of m.edges) if (isOpen(e)) { const a = find(e.a), b = find(e.b); if (a !== b) parent[a] = b; }
    const anchored = new Set();
    for (const e of m.edges) {
      if ((e.kind === 'bc' && sol.G[e.i] > 0) || e.kind === 'res') { anchored.add(find(e.a)); anchored.add(find(e.b)); }
    }
    // closures at the boundary of each floating group
    const closures = new Map();
    for (const e of m.edges) {
      if (isOpen(e) || !e.comp) continue;
      const c = m.comps.get(e.comp);
      if (!/^(valve|cv|pump|bleeder)$/.test(c.role) && !(e.kind === 'bc')) continue;
      for (const n of [e.a, e.b]) {
        const r = find(n);
        if (anchored.has(r)) continue;
        if (!closures.has(r)) closures.set(r, new Map());
        closures.get(r).set(c.id, c);
      }
    }
    const groupSegs = new Map();
    m.segs.forEach((s, i) => {
      const q = sol.q[s.edge];
      const live = Math.abs(q) > EPS_Q;
      const pa = sol.P[s.a], pb = sol.P[s.b];
      const pressurised = isNum(pa) || isNum(pb);
      const g = find(s.a);
      let state = live ? 'live' : pressurised ? 'stagnant' : 'isolated';
      if (!live && !anchored.has(g)) {
        const cl = closures.get(g);
        const valves = cl ? Array.from(cl.values()).filter(c => c.role === 'valve' || c.role === 'cv') : [];
        if (cl && valves.length >= 1 && cl.size >= 2) state = 'blocked';
      }
      if (!groupSegs.has(g)) groupSegs.set(g, []);
      groupSegs.get(g).push(i);
      const n = live ? (q > 0 ? s.b : s.a) : s.a;
      const fi = sol.fl ? sol.fl[n] : -1;
      const phv = sol.ph ? sol.ph[n] : NaN;
      segs[i] = { state, q, dir: q >= 0 ? 1 : -1, fluid: fi >= 0 ? FLUIDS[fi] : null, gas: isNum(phv) && phv < 0.5, group: g, p: isNum(pa) ? pa : pb };
    });
    // per pipe
    const pipes = new Map();
    for (const [id, rec] of m.pipes) {
      const ss = rec.segs.map(i => segs[i]);
      const live = ss.some(s => s.state === 'live');
      const blocked = ss.some(s => s.state === 'blocked');
      const stagn = ss.some(s => s.state === 'stagnant');
      pipes.set(id, { state: live ? 'live' : blocked ? 'blocked' : stagn ? 'stagnant' : 'isolated', q: Math.max(0, ...ss.map(s => Math.abs(s.q))) });
    }
    // warnings
    const warnings = [];
    const seenGroups = new Set();
    for (const [g, list] of groupSegs) {
      const s0 = segs[list[0]];
      if (s0.state !== 'blocked' || seenGroups.has(g)) continue;
      seenGroups.add(g);
      const cl = Array.from((closures.get(g) || new Map()).values());
      const tags = cl.map(c => c.tag).filter(Boolean);
      warnings.push({
        sev: 'warn', kind: 'blocked', id: cl[0] ? cl[0].id : null, ids: cl.map(c => c.id), segs: list,
        text: `Blocked-in section between ${listTags(tags)} — trapped liquid can expand when heated (thermal relief?)`,
      });
    }
    for (const c of m.pumps) {
      const ps = pumpStatus(m, st, sol, c);
      if (ps.state === 'deadhead') warnings.push({ sev: 'alarm', kind: 'deadhead', id: c.id, text: `${c.tag} running dead-headed — no flow path from the discharge` });
      else if (ps.state === 'dry') warnings.push({ sev: 'alarm', kind: 'dry', id: c.id, text: `${c.tag} running dry — suction blocked or no liquid` });
      else if (ps.state === 'tripped') warnings.push({ sev: 'warn', kind: 'trip', id: c.id, text: `${c.tag} tripped by ${(st.items[c.id] || {}).trip}` });
    }
    for (const r of m.reservoirs) {
      const rs = st.res[r.id], lvl = rs.V / r.cap;
      if (lvl >= 0.999) warnings.push({ sev: 'alarm', kind: 'full', id: r.id, text: `${r.name} full — overflowing` });
      else if (lvl <= 0.001) warnings.push({ sev: 'warn', kind: 'empty', id: r.id, text: `${r.name} empty` });
      if (!r.atm && rs.Pg > Math.max(2, m.maxHead * 0.8)) warnings.push({ sev: 'alarm', kind: 'pressure', id: r.id, text: `${r.name} pressure ${rs.Pg.toFixed(2)} barg` });
    }
    for (const c of m.valves) {
      if ((c.role === 'relief' || c.role === 'reliefOut') && st.relief[c.id]) warnings.push({ sev: 'alarm', kind: 'relief', id: c.id, text: `${c.tag || 'Relief valve'} is lifting` });
    }
    for (const ctl of m.controllers) {
      const cs = st.ctl[ctl.id];
      if (cs.mode === 'auto' && isNum(cs.pv) && ctl.outs.length && Math.abs(cs.s) >= 0.999 && Math.abs(cs.sp - cs.pv) > 0.05 * ((SPAN[ctl.v] || [0, 100])[1])) {
        warnings.push({ sev: 'warn', kind: 'saturated', id: ctl.id, text: `${ctl.comp.tag} saturated — cannot reach set point ${fmtVal(ctl.v, cs.sp)} (PV ${fmtVal(ctl.v, cs.pv)})` });
      }
      if (!ctl.outs.length) warnings.push({ sev: 'info', kind: 'noout', id: ctl.id, text: `${ctl.comp.tag} has no control valve to drive` });
      else if (!ctl.meas) warnings.push({ sev: 'info', kind: 'nomeas', id: ctl.id, text: `${ctl.comp.tag}: measured point not found — manual only` });
    }
    for (const c of m.instruments) if (st.alarms[c.id]) warnings.push({ sev: 'alarm', kind: 'alarm', id: c.id, text: `${c.tag} in alarm (${fmtVal(c.fn.v, st.inst[c.id].value)})` });
    for (const c of m.instruments) if (st.inst[c.id].fail) warnings.push({ sev: 'warn', kind: 'failed', id: c.id, text: `${c.tag} failed (${st.inst[c.id].fail})` });
    for (const c of m.valves) { const s = st.items[c.id]; if (s && s.failed) warnings.push({ sev: 'warn', kind: 'failed', id: c.id, text: `${c.tag} failed (${s.failed})` }); }
    const order = { alarm: 0, warn: 1, info: 2 };
    warnings.sort((a, b) => order[a.sev] - order[b.sev]);
    const counts = { live: 0, stagnant: 0, blocked: 0, isolated: 0 };
    for (const p of pipes.values()) counts[p.state]++;
    counts.pumpsRunning = m.pumps.filter(c => { const s = st.items[c.id]; return s && s.run && !s.trip; }).length;
    counts.pumps = m.pumps.length;
    return { segs, pipes, warnings, counts, sol };
  }

  function listTags(tags) {
    tags = Array.from(new Set(tags));
    if (!tags.length) return 'closed valves';
    if (tags.length === 1) return tags[0];
    return tags.slice(0, -1).join(', ') + ' and ' + tags[tags.length - 1];
  }

  /* ================================================================================================================
   * Tracing
   * ============================================================================================================== */

  function startNodes(m, id) {
    const c = m.comps.get(id);
    if (c) {
      const out = c.portList.filter(p => p.proc).map(p => p.node);
      if (c.bcNode !== undefined) out.push(c.bcNode);
      if (c.res) c.res.ports.forEach(p => out.push(p.fixed));
      if (c.meas) { if (c.meas.node >= 0) out.push(c.meas.node); else if (c.meas.edge >= 0) out.push(m.edges[c.meas.edge].a); else if (c.meas.res) c.meas.res.ports.forEach(p => out.push(p.fixed)); }
      return out;
    }
    const p = m.pipes.get(id);
    if (p) { const s = new Set(); p.segs.forEach(i => { s.add(m.segs[i].a); s.add(m.segs[i].b); }); return Array.from(s); }
    return [];
  }

  /** Follow the flow from an item downstream ('down') or upstream ('up'). Shares of the flow per end point. */
  function trace(m, st, id, dir, sol) {
    sol = sol || st.sol || solve(m, st);
    const q = sol.q;
    const down = dir !== 'up';
    const starts = startNodes(m, id);
    const edges = new Set(), comps = new Set(), nodes = new Set(starts);
    const ends = new Map();
    // flow-share propagation
    const share = new Map();
    starts.forEach(n => share.set(n, 1 / Math.max(1, starts.length)));
    let frontier = starts.slice();
    const own = m.comps.get(id);
    const ownEdges = new Set(own ? own.edges : []);
    let flowing = false;
    for (let it = 0; it < 400 && frontier.length; it++) {
      const next = [];
      for (const n of frontier) {
        const sh = share.get(n) || 0;
        const outs = [];
        let tot = 0;
        for (const ei of m.nodeEdges[n]) {
          const e = m.edges[ei];
          const v = q[ei];
          let to = -1;
          if (down) { if (e.a === n && v > EPS_Q) to = e.b; else if (e.b === n && v < -EPS_Q) to = e.a; }
          else { if (e.b === n && v > EPS_Q) to = e.a; else if (e.a === n && v < -EPS_Q) to = e.b; }
          if (to < 0) continue;
          outs.push([ei, to, Math.abs(v)]);
          tot += Math.abs(v);
        }
        for (const [ei, to, v] of outs) {
          const e = m.edges[ei];
          if (!ownEdges.has(ei)) flowing = true;
          edges.add(ei);
          if (e.comp && e.comp !== id) comps.add(e.comp);
          const add = sh * v / (tot || 1);
          const tn = m.nodes[to];
          if (tn.fixed) {
            const key = tn.res || tn.comp || tn.key;
            const prev = ends.get(key) || { id: key, share: 0, q: 0 };
            prev.share += add; prev.q += v;
            ends.set(key, prev);
            continue;
          }
          share.set(to, (share.get(to) || 0) + add);
          if (!nodes.has(to)) { nodes.add(to); next.push(to); }
        }
      }
      frontier = next;
    }
    let potential = false;
    if (!flowing) {
      // nothing flows: show what is connected through open elements instead
      potential = true;
      const seen = new Set(starts);
      let fr = starts.slice();
      for (let d = 0; d < 300 && fr.length; d++) {
        const next = [];
        for (const n of fr) {
          for (const ei of m.nodeEdges[n]) {
            const e = m.edges[ei];
            if (!(sol.G[ei] > 0) && e.kind !== 'check') continue;
            if (e.kind === 'check' && ((down && e.b === n) || (!down && e.a === n))) continue;
            if (e.kind === 'pump' && ((down && e.b === n) || (!down && e.a === n))) continue;
            const to = e.a === n ? e.b : e.a;
            edges.add(ei);
            if (e.comp && e.comp !== id) comps.add(e.comp);
            const tn = m.nodes[to];
            if (tn.fixed) { const key = tn.res || tn.comp || tn.key; if (!ends.has(key)) ends.set(key, { id: key, share: 0, q: 0 }); continue; }
            if (!seen.has(to)) { seen.add(to); next.push(to); }
          }
        }
        fr = next;
      }
    }
    const endList = Array.from(ends.values()).filter(e => e.id !== id).map(e => {
      const c = m.comps.get(e.id);
      return Object.assign(e, { tag: c ? c.tag : e.id, kind: c ? (c.res ? 'vessel' : c.role === 'outlet' ? 'outlet' : c.role) : 'boundary' });
    }).sort((a, b) => b.share - a.share);
    return { id, dir: down ? 'down' : 'up', edges, comps: Array.from(comps), ends: endList, flowing: !potential };
  }

  /* ================================================================================================================
   * What if this fails?
   * ============================================================================================================== */

  function failModes(m, id) {
    const c = m.comps.get(id);
    if (!c) return [];
    switch (c.role) {
      case 'valve': return [{ mode: 'closed', label: 'Fails closed (stuck shut)' }, { mode: 'open', label: 'Fails open (passing)' }];
      case 'check': return [{ mode: 'open', label: 'Fails open (allows backflow)' }, { mode: 'closed', label: 'Fails closed (stuck shut)' }];
      case 'cv': {
        const f = String((c.item.props || {}).fail || '').toUpperCase();
        const lbl = f === 'FO' ? 'Air / signal failure — fails open (FO)' : f === 'FC' ? 'Air / signal failure — fails closed (FC)' : 'Air / signal failure — fails in last position';
        return [{ mode: 'fail', label: lbl }, { mode: 'closed', label: 'Sticks closed' }, { mode: 'open', label: 'Sticks fully open' }];
      }
      case 'relief': case 'reliefOut': return [{ mode: 'stuck', label: 'Fails to lift (stuck shut)' }, { mode: 'open', label: 'Lifts and stays open' }];
      case 'pump': case 'pumpSource': return [{ mode: 'stop', label: 'Trips / stops' }];
      case 'connector': return c.dir === 'in' ? [{ mode: 'lost', label: 'Supply lost' }] : [{ mode: 'blocked', label: 'Outlet blocked' }];
      case 'instrument': {
        const f = c.fn || {};
        const out = [];
        if (f.ctl) out.push({ mode: 'output', label: 'Controller output fails (valves to fail position)' });
        if (c.meas) out.push({ mode: 'low', label: 'Measurement fails low' }, { mode: 'high', label: 'Measurement fails high' }, { mode: 'frozen', label: 'Measurement freezes' });
        return out;
      }
      case 'reservoir': return [{ mode: 'drain', label: 'Leak — drains to empty' }];
      default: return [];
    }
  }

  /** Apply a failure to a state (also used to inject it into the live simulation). */
  function applyFailure(m, st, id, mode) {
    const c = m.comps.get(id);
    if (!c) return false;
    const s = st.items[id];
    const lbl = (failModes(m, id).find(f => f.mode === mode) || {}).label || mode;
    switch (c.role) {
      case 'valve': s.open = mode !== 'closed'; s.failed = lbl; break;
      case 'check': if (mode === 'open') { s.failOpen = true; s.open = true; } else s.open = false; s.failed = lbl; break;
      case 'cv': s.mode = 'manual'; s.failed = lbl; s.opening = mode === 'closed' ? 0 : mode === 'open' ? 1 : failOpening(c, s.opening); break;
      case 'relief': case 'reliefOut': s.failed = lbl; if (mode === 'open') s.stuckOpen = true; else s.stuck = true; break;
      case 'pump': case 'pumpSource': s.trip = 'failure'; s.failed = lbl; break;
      case 'connector': s.role = 'closed'; s.failed = lbl; break;
      case 'instrument': {
        const is = st.inst[id];
        is.fail = mode;
        if (mode === 'frozen') is.frozen = is.value;
        break;
      }
      case 'reservoir': st.res[id].leak = true; break;
      default: return false;
    }
    st.version = (st.version || 0) + 1;
    event(st, 'action', id, c.tag, `Failure: ${c.tag} — ${lbl}`);
    return true;
  }

  function cloneState(st) {
    const o = JSON.parse(JSON.stringify(Object.assign({}, st, { sol: null, hist: {}, events: [] })));
    o.sol = st.sol;
    o.hist = {};
    o.events = [];
    return o;
  }

  function snapshot(m, st) {
    const a = analyze(m, st, st.sol);
    const s = { res: {}, pumps: {}, sinks: {}, pipes: {}, alarms: {}, relief: {} };
    for (const r of m.reservoirs) s.res[r.id] = { lvl: 100 * st.res[r.id].V / r.cap, P: st.res[r.id].Pg, T: st.res[r.id].T };
    for (const c of m.pumps) s.pumps[c.id] = pumpStatus(m, st, st.sol, c).state;
    for (const c of m.connectors) { let q = 0; for (const ei of c.edges) q += st.sol.q[ei]; s.sinks[c.id] = q; }
    for (const [id, p] of a.pipes) s.pipes[id] = p;
    for (const c of m.instruments) if (st.alarms[c.id]) s.alarms[c.id] = true;
    for (const id in st.relief) if (st.relief[id]) s.relief[id] = true;
    return s;
  }

  function lineName(m, pipeId) {
    const rec = m.pipes.get(pipeId);
    if (!rec) return pipeId;
    if (rec.item.lineNo) return rec.item.lineNo;
    const ends = [rec.item.from, rec.item.to].map(r => (r && m.comps.get(r.item) ? m.comps.get(r.item).tag : null));
    return ends[0] && ends[1] ? `${ends[0]} → ${ends[1]}` : ends[0] || ends[1] || 'line';
  }

  /**
   * Run the plant ahead twice (as is, and with the failure) and list what changes.
   * opts.horizon: seconds of simulated time (default 1800).
   */
  function whatIf(m, st, id, mode, opts) {
    opts = opts || {};
    const horizon = clamp(+opts.horizon || 1800, 60, 4 * 3600);
    const dt = clamp(horizon / 450, 1, 5);
    const base = cloneState(st), fail = cloneState(st);
    const c = m.comps.get(id);
    if (!c) return null;
    base.sol = solve(m, base);
    fail.sol = base.sol;
    const s0 = snapshot(m, base);
    applyFailure(m, fail, id, mode);
    const firsts = {};
    const trackFirst = (k, t) => { if (!(k in firsts)) firsts[k] = t; };
    const t0 = st.t;
    for (let t = 0; t < horizon; t += dt) {
      step(m, base, dt);
      step(m, fail, dt);
      // first occurrences in the failed run
      for (const cp of m.pumps) { const ps = fail.warn[`pump:${cp.id}`]; if (ps === 'deadhead' || ps === 'dry') trackFirst(`pump:${cp.id}:${ps}`, fail.t - t0); }
      for (const r of m.reservoirs) { const f = fail.warn[`res:${r.id}`]; if (f) trackFirst(`res:${r.id}:${f}`, fail.t - t0); }
    }
    const b1 = snapshot(m, base), f1 = snapshot(m, fail);
    const cons = [];
    const fmtT = s => (s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
    // immediate line effects (right after the failure)
    const fImm = cloneState(st);
    applyFailure(m, fImm, id, mode);
    fImm.sol = solve(m, fImm, { noRelief: true });
    const aImm = analyze(m, fImm, fImm.sol), aBase = analyze(m, base, base.sol);
    const stopped = [], started = [], affected = new Set();
    for (const [pid, p] of aBase.pipes) {
      const f = aImm.pipes.get(pid), f2 = f1.pipes[pid];
      if (p.state === 'live' && f && f.state !== 'live') { stopped.push(pid); affected.add(pid); }
      else if (p.state !== 'live' && f2 && f2.state === 'live') { started.push(pid); affected.add(pid); }
      else if (f && f2 && Math.abs(f2.q - p.q) > Math.max(0.3, 0.25 * p.q)) affected.add(pid);
    }
    const lineList = ids => { const names = Array.from(new Set(ids.map(i => lineName(m, i)))); return names.slice(0, 6).join(', ') + (names.length > 6 ? ` and ${names.length - 6} more` : ''); };
    if (stopped.length) cons.push({ sev: 'warn', kind: 'flow', text: `Flow stops in ${lineList(stopped)}`, pipes: stopped });
    if (started.length) cons.push({ sev: 'info', kind: 'flow', text: `New flow through ${lineList(started)}`, pipes: started });
    // connectors (feeds / products)
    for (const cn of m.connectors) {
      const a = b1.sinks[cn.id] || 0, b = f1.sinks[cn.id] || 0;
      if (Math.abs(a - b) > Math.max(0.2, Math.abs(a) * 0.2)) {
        const word = cn.dir === 'in' ? 'Supply from' : 'Flow to';
        cons.push({ sev: Math.abs(b) < EPS_Q ? 'warn' : 'info', kind: 'stream', id: cn.id, text: `${word} ${cn.tag}: ${Math.abs(a).toFixed(1)} → ${Math.abs(b).toFixed(1)} m³/h` });
      }
    }
    // pumps
    for (const cp of m.pumps) {
      const a = b1.pumps[cp.id], b = f1.pumps[cp.id];
      for (const ps of ['deadhead', 'dry']) {
        const k = `pump:${cp.id}:${ps}`;
        if (firsts[k] !== undefined && a !== ps) cons.push({ sev: 'alarm', kind: 'pump', id: cp.id, text: `${cp.tag} ${ps === 'dry' ? 'runs dry' : 'runs dead-headed'} after ${fmtT(firsts[k])}${ps === 'deadhead' ? ' — overheating, seal damage' : ' — cavitation, seal damage'}` });
      }
      if (a !== b && b === 'tripped' && cp.id !== id) cons.push({ sev: 'warn', kind: 'pump', id: cp.id, text: `${cp.tag} tripped by interlock` });
    }
    // vessels
    for (const r of m.reservoirs) {
      const a = b1.res[r.id], b = f1.res[r.id], s = s0.res[r.id];
      const kf = `res:${r.id}:full`, ke = `res:${r.id}:empty`;
      if (firsts[kf] !== undefined && !(a.lvl >= 99.9)) cons.push({ sev: 'alarm', kind: 'level', id: r.id, text: `${r.name} fills up and overflows after ${fmtT(firsts[kf])}` });
      else if (firsts[ke] !== undefined && !(a.lvl <= 0.1)) cons.push({ sev: 'alarm', kind: 'level', id: r.id, text: `${r.name} runs empty after ${fmtT(firsts[ke])}` });
      else if (Math.abs(a.lvl - b.lvl) > 5) cons.push({ sev: 'warn', kind: 'level', id: r.id, text: `${r.name} level ${Math.round(s.lvl)} % → ${Math.round(b.lvl)} % after ${fmtT(horizon)} (normally ${Math.round(a.lvl)} %)` });
      if (!r.atm && Math.abs(a.P - b.P) > 0.3) cons.push({ sev: b.P > a.P ? 'alarm' : 'warn', kind: 'pressure', id: r.id, text: `${r.name} pressure ${a.P.toFixed(2)} → ${b.P.toFixed(2)} barg` });
      if (Math.abs(a.T - b.T) > 3) cons.push({ sev: 'warn', kind: 'temperature', id: r.id, text: `${r.name} temperature ${a.T.toFixed(1)} → ${b.T.toFixed(1)} °C` });
    }
    // alarms, trips, relief valves raised in the failed run only
    const baseTexts = new Set(base.events.map(e => e.text));
    const seen = new Set();
    for (const ev of fail.events) {
      if (ev.sev !== 'alarm' && ev.sev !== 'action') continue;
      if (baseTexts.has(ev.text) || seen.has(ev.text) || /^Failure:/.test(ev.text)) continue;
      if (/dead-headed|running dry|is full|is empty/.test(ev.text)) continue; // already summarised above
      seen.add(ev.text);
      cons.push({ sev: ev.sev === 'action' ? 'warn' : 'alarm', kind: 'event', id: ev.id, text: `${ev.text} (after ${fmtT(ev.t - t0)})` });
    }
    for (const ctl of m.controllers) {
      const a = base.ctl[ctl.id], b = fail.ctl[ctl.id];
      if (b && a && b.mode === 'auto' && Math.abs(b.s) > 0.999 && Math.abs(a.s) < 0.99 && ctl.id !== id) cons.push({ sev: 'warn', kind: 'control', id: ctl.id, text: `${ctl.comp.tag} runs to its limit and cannot hold ${fmtVal(ctl.v, b.sp)}` });
    }
    const order = { alarm: 0, warn: 1, info: 2 };
    cons.sort((a, b) => order[a.sev] - order[b.sev]);
    const label = (failModes(m, id).find(f => f.mode === mode) || {}).label || mode;
    return { id, tag: c.tag, mode, label, horizon, consequences: cons, affected: Array.from(affected), failedState: fail };
  }

  /* ================================================================================================================
   * Formatting
   * ============================================================================================================== */

  function fmtVal(v, x) {
    if (!isNum(x)) return '—';
    switch (v) {
      case 'L': case 'W': case 'S': return `${x.toFixed(x < 10 ? 1 : 0)} %`;
      case 'F': return `${x.toFixed(x < 10 ? 2 : 1)} m³/h`;
      case 'P': return `${x.toFixed(2)} barg`;
      case 'T': return `${x.toFixed(1)} °C`;
      case 'A': return `pH ${x.toFixed(2)}`;
      default: return x.toFixed(2);
    }
  }
  function fmtClock(t) {
    t = Math.max(0, Math.floor(t));
    const h = Math.floor(t / 3600), mi = Math.floor((t % 3600) / 60), s = t % 60;
    return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  PID.SimModel = {
    build, initState, solve, step, analyze, trace, whatIf, failModes, applyFailure, pumpStatus, instValue, measValue,
    classify, parseFn, fluidOf, fmtVal, fmtClock, lineName, failOpening, cloneState,
    FLUIDS, FLUID_BY_KEY, SPAN, UNIT, VAR_NAME, COND, EPS_Q, SUPPLY,
    _util: { project, subPolyline, polyLen },
  };
})(window.PID);
