/* P&ID Designer — exchange-dexpi.js
 * PID.Exchange.DEXPI — DEXPI 1.3 plant model written as Proteus XML (ProteusPIDSchema 4.1) and read back.
 *
 *   build(doc, {extensions=true, annotations=true}) -> {xml, stats, warnings}
 *   parse(xmlText) -> model (format-neutral: objects, segments, signals, loops, texts, drawing; stats, warnings)
 *   toDoc(model, {layout: 'file'|'autodraw'}) -> {doc (schema-1 JSON), stats, warnings, layout}
 *   classOf(def) -> DEXPI ComponentClass of a symbol;  symbolFor(cls, kind, hints) -> symbol id
 *   topology(model) -> §15.1 topology for PID.AutoDraw (used for layout 'autodraw')
 *
 * Mapping (P&ID Designer -> DEXPI):
 *   equipment symbol (def.equipment)      <Equipment> with one <Nozzle> per process port (+ ConnectionPoints)
 *   two-port in-line items, valves, ...    <PipingComponent> inside the <PipingNetworkSegment> they sit on
 *   off-page / utility / flag connectors   <PipeConnectorSymbol ComponentClass="PipeOffPageConnector">
 *   instrument bubble (def.instrument)     <ProcessInstrumentationFunction> (category / functions / number)
 *   same loop number                       <InstrumentationLoopFunction> associating its functions + valves
 *   process line run (pieces joined        <PipingNetworkSegment> (CenterLine per piece, PipingComponents between,
 *     through two-port in-line items)        <Connection FromID/ToID> to nozzles, components or tees)
 *   line number                            <PipingNetworkSystem> grouping its segments (line no., fluid, size, class)
 *   tee (pipe ending on a pipe)            <PipingComponent ComponentClass="PipeTee"> in the host segment, node 3
 *   signal lines                           <InformationFlow ComponentClass="SignalConveyingFunction"> (impulse /
 *                                          process connection lines: <MeasuringLineFunction>)
 *   text items                             <Text>
 * Coordinates: millimetres on paper, x right, y UP (origin bottom-left of the sheet).
 * P&ID Designer details that DEXPI has no slot for (symbol id, rotation, label placement, line style ...) are written
 * as <GenericAttributes Set="PIDDesigner"> so a file exported here re-opens unchanged; other tools ignore them.
 */
(function (PID) {
  'use strict';

  const MM = PID.MM || 3.7795275591;
  const SET_DEXPI = 'DexpiAttributes';
  const SET_EXT = 'PIDDesigner';
  const RDL = 'http://sandbox.dexpi.org/rdl/';
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const XML = () => PID.Exchange.XML;
  const num = (v, d = 0) => (isFinite(+v) && v !== '' && v !== null ? +v : d);

  /* ================================================================================================================
   * Symbol <-> DEXPI class
   * ============================================================================================================== */

  const CLASS_RULES = [
    // valves
    [/^valve\.(gate|knifegate)$/, 'GateValve'], [/^valve\.(globe|gauge)$/, 'GlobeValve'], [/^valve\.ball$/, 'BallValve'],
    [/^valve\.butterfly$/, 'ButterflyValve'], [/^valve\.plug$/, 'PlugValve'], [/^valve\.needle$/, 'NeedleValve'],
    [/^valve\.diaphragm$/, 'DiaphragmValve'], [/^valve\.pinch$/, 'PinchValve'], [/^valve\.(check|foot)$/, 'CheckValve'],
    [/^valve\.stopcheck$/, 'GlobeCheckValve'], [/^valve\.angle$/, 'AngleGlobeValve'], [/^valve\.threeway$/, 'ThreeWayValve'],
    [/^valve\.fourway$/, 'FourWayValve'], [/^valve\.(bleeder|manual|float)$/, 'CustomValve'],
    [/^valve\.control\.angle$/, 'OperatedValve'], [/^valve\./, 'OperatedValve'],
    [/^relief\.psv$/, 'SpringLoadedGlobeSafetyValve'], [/^relief\.prv$/, 'SpringLoadedAngleGlobeSafetyValve'],
    [/^relief\.(vacuum|pvrv)$/, 'BreatherValve'], [/^relief\.rupture$/, 'RuptureDisc'], [/^reg\./, 'OperatedValve'],
    // pumps, compressors, drivers
    [/^pump\.(centrifugal|vertical|submersible)$/, 'CentrifugalPump'], [/^pump\.(gear|screw|progressivecavity|rotarylobe|peristaltic)$/, 'RotaryPump'],
    [/^pump\.(reciprocating|diaphragm|metering|hplc)$/, 'ReciprocatingPump'], [/^pump\.jet$/, 'EjectorPump'], [/^pump\./, 'Pump'],
    [/^comp\.(centrifugal|turbinedriven)$/, 'CentrifugalCompressor'], [/^comp\.reciprocating$/, 'ReciprocatingCompressor'],
    [/^comp\.(rotary|screw|liquidring)$/, 'RotaryCompressor'], [/^comp\.axial$/, 'AxialCompressor'], [/^comp\.silencer$/, 'Silencer'],
    [/^fan\.centrifugal$/, 'RadialFan'], [/^fan\.axial$/, 'AxialFan'], [/^ejector\./, 'Ejector'],
    [/^driver\.motor$/, 'ElectricMotor'], [/^driver\.turbine$/, 'SteamTurbine'], [/^driver\.engine$/, 'CombustionEngine'], [/^driver\.gearbox$/, 'GearBox'],
    // heat transfer
    [/^hx\.(shelltube|singlepass|hairpin|kettle|condenser)$/, 'TubularHeatExchanger'], [/^hx\.utube$/, 'UTubeHeatExchanger'],
    [/^hx\.doublepipe$/, 'DoublePipeHeatExchanger'], [/^hx\.plate$/, 'PlateHeatExchanger'], [/^hx\.spiral$/, 'SpiralHeatExchanger'],
    [/^hx\.aircooler$/, 'AirCoolingSystem'], [/^hx\.heater$/, 'Heater'], [/^hx\.electric$/, 'ElectricHeater'], [/^hx\./, 'HeatExchanger'],
    [/^tower\.cooling/, 'CoolingTower'], [/^furnace/, 'Furnace'], [/^boiler/, 'SteamGenerator'],
    // vessels
    [/^tank\./, 'Tank'], [/^vessel\.(sphere|ibc)$/, 'Tank'], [/^vessel\.cylinder$/, 'GasBottle'], [/^vessel\./, 'Vessel'],
    [/^(bin\.hopper|silo)/, 'Silo'], [/^column\./, 'ProcessColumn'], [/^reactor\./, 'Vessel'],
    [/^mixer\.agitator$/, 'Agitator'], [/^mixer\.static$/, 'StaticMixer'], [/^mixer\./, 'Mixer'],
    [/^separator\.cyclone$/, 'Cyclone'], [/^separator\.centrifuge$/, 'Centrifuge'], [/^(separator\.|scrubber|clarifier)/, 'Separator'],
    [/^filter\./, 'Filter'], [/^dryer\./, 'Dryer'], [/^evaporator/, 'ThinFilmEvaporator'], [/^crystallizer/, 'Crystallizer'],
    [/^screen\./, 'Sieve'], [/^conveyor\.belt$/, 'BeltConveyor'], [/^conveyor\.screw$/, 'ScrewConveyor'], [/^conveyor\.bucket$/, 'BucketElevator'],
    [/^feeder\./, 'Feeder'], [/^crusher/, 'Crusher'], [/^mill\./, 'Mill'], [/^scale\./, 'Weigher'], [/^truck/, 'MobileTransportSystem'],
    // primary elements
    [/^elem\.orifice$/, 'FlowMeasuringOrifice'], [/^elem\.flow\.magnetic$/, 'ElectromagneticFlowMeter'], [/^elem\.flow\.turbine$/, 'TurbineFlowMeter'],
    [/^elem\.flow\.vortex$/, 'VortexFlowMeter'], [/^elem\.flow\.coriolis$/, 'MassFlowMeter'], [/^elem\.flow\.ultrasonic$/, 'UltrasonicFlowMeter'],
    [/^elem\.flow\.venturi$/, 'VenturiTube'], [/^elem\.flow\.pitot$/, 'PitotTube'], [/^elem\.flow\.pd$/, 'PositiveDisplacementFlowMeter'],
    [/^elem\.rotameter$/, 'VariableAreaFlowMeter'], [/^elem\.thermowell$/, 'Thermowell'], [/^elem\.gauge\.pressure$/, 'PressureGauge'],
    [/^elem\.gauge\.temperature$/, 'TemperatureGauge'], [/^elem\.level\.gauge$/, 'LevelGauge'], [/^elem\.sample$/, 'SamplePoint'],
    [/^elem\.analyzer/, 'AnalyserProbe'], [/^elem\./, 'InlinePrimaryElement'],
    // fittings
    [/^pipe\.reducer/, 'PipeReducer'], [/^pipe\.flange\.blind$/, 'BlindFlange'], [/^pipe\.flange$/, 'Flange'], [/^pipe\.spectacle$/, 'LineBlind'],
    [/^pipe\.cap$/, 'PipeCap'], [/^pipe\.plug$/, 'PipePlug'], [/^pipe\.union$/, 'PipeCoupling'], [/^pipe\.hose$/, 'Hose'],
    [/^pipe\.expansion$/, 'Compensator'], [/^pipe\.strainer/, 'Strainer'], [/^pipe\.steamtrap$/, 'SteamTrap'], [/^pipe\.sightglass$/, 'SightGlass'],
    [/^pipe\.flamearrestor$/, 'FlameArrestor'], [/^pipe\.silencer$/, 'Silencer'], [/^pipe\.vent$/, 'Vent'], [/^pipe\.drain$/, 'Drain'],
    [/^pipe\.hoseconn$/, 'HoseConnection'], [/^pipe\.spraynozzle$/, 'SprayNozzle'], [/^pipe\.restriction$/, 'RestrictionOrifice'],
    [/^pipe\.mixingtee$/, 'PipeTee'], [/^pipe\.specbreak$/, 'PropertyBreak'], [/^pipe\.dampener$/, 'PulsationDampener'],
    [/^pipe\.manhole$/, 'Manhole'], [/^pipe\./, 'CustomPipingComponent'],
    [/^conn\./, 'PipeOffPageConnector'], [/^label\.batterylimit$/, 'PropertyBreak'], [/^label\./, 'Label'],
  ];
  // preferred symbol when a foreign file names a class several symbols share
  const PREFERRED = {
    Tank: 'tank.coneroof', Vessel: 'vessel.vertical', HeatExchanger: 'hx.shelltube', TubularHeatExchanger: 'hx.shelltube',
    Separator: 'separator.gasliquid', Filter: 'filter.generic', OperatedValve: 'valve.control', ControlValve: 'valve.control',
    CheckValve: 'valve.check', CustomValve: 'valve.manual', Valve: 'valve.gate', Pump: 'pump.centrifugal', Compressor: 'comp.centrifugal',
    Fan: 'fan.centrifugal', Blower: 'fan.centrifugal', ProcessColumn: 'column.tray', Column: 'column.tower', Silo: 'silo', Mixer: 'mixer.tank',
    PipeReducer: 'pipe.reducer', Reducer: 'pipe.reducer', Strainer: 'pipe.strainer.y', PipeOffPageConnector: 'conn.offpage.to',
    SafetyValveOrFitting: 'relief.psv', SafetyValve: 'relief.psv', ReliefValve: 'relief.psv', Motor: 'driver.motor', ElectricMotor: 'driver.motor',
    Reactor: 'reactor.stirred', StirredVessel: 'reactor.stirred', Agitator: 'mixer.agitator', Heater: 'hx.heater', Cooler: 'hx.cooler',
    Condenser: 'hx.condenser', Reboiler: 'hx.kettle', Drum: 'vessel.drum', PressureVessel: 'vessel.vertical', InlinePrimaryElement: 'elem.orifice',
    FlowMeter: 'elem.flow.magnetic', CustomEquipment: 'vessel.vertical', CustomPipingComponent: 'pipe.flange', PipingComponent: 'pipe.flange',
  };

  function classOf(def) {
    if (!def) return 'CustomPipingComponent';
    if (def.instrument) return 'ProcessInstrumentationFunction';
    const id = String(def.id || '');
    for (const [re, cls] of CLASS_RULES) if (re.test(id)) return cls;
    return def.equipment ? 'CustomEquipment' : 'CustomPipingComponent';
  }

  let reverseCache = null;
  function reverseMap() {
    if (reverseCache) return reverseCache;
    reverseCache = {};
    for (const d of PID.Symbols.all()) {
      if (d.custom || d.instrument) continue;
      const c = classOf(d);
      if (!reverseCache[c]) reverseCache[c] = d.id;
    }
    return reverseCache;
  }
  const decamel = s => String(s || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase();

  /** Symbol for a DEXPI class. kind: 'equipment'|'piping'|'connector'. */
  function symbolFor(cls, kind, hints = {}) {
    const has = id => id && PID.Symbols.has(id);
    if (hints.symbol && has(hints.symbol)) return hints.symbol;
    // a ComponentName that is one of our symbol names of the same class (files written without the app attributes)
    if (hints.name) {
      const n = String(hints.name).trim().toLowerCase();
      const byName = PID.Symbols.all().find(d => !d.custom && !d.instrument && String(d.name || '').toLowerCase() === n && classOf(d) === cls);
      if (byName) return byName.id;
    }
    if (cls === 'PipeOffPageConnector' || kind === 'connector') return hints.dir === 'in' ? 'conn.offpage.from' : 'conn.offpage.to';
    if (has(PREFERRED[cls])) return PREFERRED[cls];
    const r = reverseMap()[cls];
    if (has(r)) return r;
    const AD = PID.AutoDraw;
    if (AD && typeof AD.resolveSymbol === 'function') {
      try {
        const s = AD.resolveSymbol(decamel(cls).replace(/^custom /, ''));
        if (has(s)) {
          const def = PID.Symbols.get(s);
          if (kind !== 'equipment' || def.equipment) return s;
        }
      } catch (e) { /* fall through */ }
    }
    if (kind === 'equipment') return /pump/i.test(cls) ? 'pump.centrifugal' : /exchang|cool|heat/i.test(cls) ? 'hx.shelltube' : 'vessel.vertical';
    if (/valve/i.test(cls)) return /check/i.test(cls) ? 'valve.check' : /safety|relief/i.test(cls) ? 'relief.psv' : 'valve.gate';
    return 'pipe.flange';
  }

  /* ================================================================================================================
   * Shared helpers
   * ============================================================================================================== */

  const xmlId = s => {
    let v = String(s || '').replace(/[^A-Za-z0-9_.-]/g, '_');
    if (!/^[A-Za-z_]/.test(v)) v = 'ID_' + v;
    return v;
  };
  const f6 = v => {
    const r = Math.round(v * 1e6) / 1e6;
    return String(Object.is(r, -0) ? 0 : r);
  };
  const json = v => JSON.stringify(v);
  const lineGroup = t => ((PID.LineTypes[t] || PID.LineTypes.process).group || 'process');
  const SIGNAL_TYPE = {
    pneumatic: 'Pneumatic', hydraulic: 'Hydraulic', electric: 'Electrical', capillary: 'Capillary', electromagnetic: 'Electromagnetic',
    software: 'Software', mechanical: 'Mechanical', connection: 'ProcessConnection',
  };
  const SIGNAL_TYPE_BACK = Object.fromEntries(Object.entries(SIGNAL_TYPE).map(([k, v]) => [v.toLowerCase(), k]));

  function instLocation(item, def) {
    const id = String(def && def.id || '');
    const loc = String(item.props && item.props.loc || '');
    if (/dcs|computer|plc|interlock/.test(id + loc)) return 'DistributedControlSystem';
    if (/panel/.test(id + loc)) return /behind/.test(id + loc) ? 'CentralControlRoomBehindPanel' : 'CentralControlRoom';
    if (/local/.test(id + loc)) return 'LocalPanel';
    return 'Field';
  }

  /* ================================================================================================================
   * Export
   * ============================================================================================================== */

  /** Pieces joined end to end through two-port in-line piping items -> runs (segments). */
  function analyse(d) {
    const comps = d.components();
    const byId = new Map(d.items.map(i => [i.id, i]));
    const defOf = it => (d.symbolDef ? d.symbolDef(it) : PID.Symbols.get(it.symbol) || PID.Symbols.missing(it.symbol));
    const info = new Map(); // comp id -> {item, def, role, cls, ports}
    for (const c of comps) {
      const def = defOf(c);
      const role = def.instrument ? 'instrument' : def.equipment ? 'equipment' : /^conn\./.test(def.id) ? 'connector' : 'piping';
      info.set(c.id, { item: c, def, role, cls: classOf(def), ports: PID.Symbols.portsWorld(c, def) });
    }
    const pipes = d.pipes();
    const proc = pipes.filter(p => lineGroup(p.lineType) === 'process' && Array.isArray(p.points) && p.points.length >= 2);
    const sig = pipes.filter(p => lineGroup(p.lineType) !== 'process' && Array.isArray(p.points) && p.points.length >= 2);
    // attachments: comp id -> [{pipe, end}] (process only)
    const att = new Map();
    for (const p of proc) {
      for (const end of ['from', 'to']) {
        const e = p[end];
        if (!e || !info.has(e.item)) continue;
        if (!att.has(e.item)) att.set(e.item, []);
        att.get(e.item).push({ pipe: p, end, port: e.port });
      }
    }
    // chain links through two-port piping items
    const link = new Map(); // `${pipeId}:${end}` -> {comp, other:{pipe,end}}
    for (const [cid, list] of att) {
      const inf = info.get(cid);
      if (inf.role !== 'piping' || list.length !== 2 || list[0].port === list[1].port || list[0].pipe === list[1].pipe) continue;
      link.set(`${list[0].pipe.id}:${list[0].end}`, { comp: cid, other: list[1] });
      link.set(`${list[1].pipe.id}:${list[1].end}`, { comp: cid, other: list[0] });
    }
    const opp = e => (e === 'from' ? 'to' : 'from');
    const seen = new Set();
    const runs = [];
    const walk = (start, startEnd) => {
      // start: pipe, startEnd: the end of `start` where the run begins
      const pieces = [];
      let p = start, inEnd = startEnd;
      for (;;) {
        seen.add(p.id);
        pieces.push({ pipe: p, rev: inEnd === 'to' });
        const out = opp(inEnd);
        const l = link.get(`${p.id}:${out}`);
        if (!l || seen.has(l.other.pipe.id)) { if (l) pieces[pieces.length - 1].loopComp = l.comp; break; }
        pieces.push({ comp: l.comp });
        p = l.other.pipe;
        inEnd = l.other.end;
      }
      return pieces;
    };
    // prefer starting at an unlinked 'from' end so pieces keep their own direction
    for (const pass of ['from', 'to', 'any']) {
      for (const p of proc) {
        if (seen.has(p.id)) continue;
        const fromFree = !link.has(`${p.id}:from`), toFree = !link.has(`${p.id}:to`);
        if (pass === 'from' && fromFree) runs.push(walk(p, 'from'));
        else if (pass === 'to' && toFree) runs.push(walk(p, 'to'));
        else if (pass === 'any') runs.push(walk(p, 'from')); // closed loop of in-line items
      }
    }
    return { comps, byId, info, proc, sig, att, runs, defOf };
  }

  function build(d, opts = {}) {
    if (!d) throw new Error('no document');
    const ext = opts.extensions !== false;
    const H = d.sheet.height, W = d.sheet.width;
    const X = x => f6(x / MM), Y = y => f6((H - y) / MM);
    const A = analyse(d);
    const zOf = new Map(d.items.map((it, i) => [it.id, i]));
    const warnings = [];
    const stats = { equipment: 0, nozzles: 0, segments: 0, systems: 0, pipingComponents: 0, instruments: 0, loops: 0, signals: 0, texts: 0, connectors: 0 };
    const w = XML().writer();
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const tb = d.sheet.titleBlock || {};

    // ---------- ids
    const ids = new Map();
    const used = new Set();
    const idOf = (key, want) => {
      if (ids.has(key)) return ids.get(key);
      let v = xmlId(want || key), n = 2;
      while (used.has(v)) v = `${xmlId(want || key)}_${n++}`;
      used.add(v);
      ids.set(key, v);
      return v;
    };
    for (const it of d.items) idOf(it.id, it.id);
    const nozzleId = (cid, port) => idOf(`nz:${cid}:${port}`, `${ids.get(cid)}_N_${port}`);

    // ---------- tees on process pipes: host pipe id -> [{branch, end, x, y, seg, t, along}]
    const tees = new Map();
    const sigTees = [];
    const pipeById = new Map(d.pipes().map(p => [p.id, p]));
    for (const p of d.pipes()) {
      for (const end of ['from', 'to']) {
        const e = p[end];
        if (!e || e.port !== 'tee' || !pipeById.has(e.item)) continue;
        const host = pipeById.get(e.item);
        const pt = end === 'from' ? p.points[0] : p.points[p.points.length - 1];
        if (lineGroup(host.lineType) !== 'process' || lineGroup(p.lineType) !== 'process') { sigTees.push({ branch: p, end, host, pt }); continue; }
        const pr = projectOnto(host.points, pt);
        if (!tees.has(host.id)) tees.set(host.id, []);
        tees.get(host.id).push({ branch: p, end, x: pr.x, y: pr.y, seg: pr.seg, along: pr.along, id: idOf(`tee:${p.id}:${end}`, `${ids.get(host.id)}_T${tees.get(host.id).length + 1}`) });
      }
    }
    const teeOf = (branch, end) => {
      for (const list of tees.values()) { const t = list.find(x => x.branch === branch && x.end === end); if (t) return t; }
      return null;
    };

    // ---------- connection target of a pipe end
    const target = (p, end) => {
      const e = p[end];
      if (!e) return null;
      if (e.port === 'tee') {
        const t = teeOf(p, end);
        if (t) return { id: t.id, node: 3 };
        if (pipeById.has(e.item)) return { id: ids.get(e.item) || xmlId(e.item), node: null };
        return null;
      }
      const inf = A.info.get(e.item);
      if (!inf) return null;
      if (inf.role === 'equipment') {
        const port = (inf.def.ports || []).find(q => q.id === e.port);
        if (port && port.kind !== 'signal') return { id: nozzleId(e.item, e.port), node: 1 };
        const sp = (inf.def.ports || []).filter(q => q.kind === 'signal');
        return { id: ids.get(e.item), node: Math.max(1, sp.findIndex(q => q.id === e.port) + 1) };
      }
      const k = (inf.def.ports || []).findIndex(q => q.id === e.port);
      return { id: ids.get(e.item), node: k >= 0 ? k + 1 : 1 };
    };

    // ---------- placement of piping items in runs
    const placedIn = new Map(); // comp id -> run index
    const runExtra = A.runs.map(() => ({ head: [], tail: [] }));
    A.runs.forEach((run, ri) => run.forEach(pc => { if (pc.comp) placedIn.set(pc.comp, ri); }));
    const runOfPipe = new Map();
    A.runs.forEach((run, ri) => run.forEach(pc => { if (pc.pipe) runOfPipe.set(pc.pipe.id, ri); }));
    const loose = [];
    for (const [cid, inf] of A.info) {
      if (inf.role !== 'piping' && inf.role !== 'connector') continue;
      if (placedIn.has(cid)) continue;
      const list = A.att.get(cid) || [];
      let placed = false;
      for (const a of list) {
        const ri = runOfPipe.get(a.pipe.id);
        if (ri === undefined) continue;
        const run = A.runs[ri];
        const first = run[0], last = run[run.length - 1];
        const startEnd = first.rev ? 'to' : 'from';
        const endEnd = last.rev ? 'from' : 'to';
        if (first.pipe === a.pipe && a.end === startEnd && !runExtra[ri].head.length) { runExtra[ri].head.push(cid); placed = true; }
        else if (last.pipe === a.pipe && a.end === endEnd && !runExtra[ri].tail.length) { runExtra[ri].tail.push(cid); placed = true; }
        if (placed) { placedIn.set(cid, ri); break; }
      }
      if (!placed) loose.push(cid);
    }

    // ---------- writers
    const position = (x, y, rot, flipX, flipY, scale) => {
      const r = -(+rot || 0) * Math.PI / 180; // y-up: screen clockwise = negative angle
      w.open('Position')
        .leaf('Location', { X: X(x), Y: Y(y), Z: '0' })
        .leaf('Axis', { X: '0', Y: '0', Z: '1' })
        .leaf('Reference', { X: f6(Math.cos(r)), Y: f6(Math.sin(r)), Z: '0' })
        .close();
      const s = +scale || 1;
      if (flipX || flipY || s !== 1) w.leaf('Scale', { X: f6(s * (flipX ? -1 : 1)), Y: f6(s * (flipY ? -1 : 1)), Z: '1' });
    };
    const attrs = (set, list) => {
      const l = list.filter(a => a && a[1] !== undefined && a[1] !== null && a[1] !== '');
      if (!l.length) return;
      w.open('GenericAttributes', { Number: String(l.length), Set: set });
      for (const [name, value, fmt, units] of l) w.leaf('GenericAttribute', { Name: name, Value: String(value), Format: fmt || 'string', Units: units || null });
      w.close();
    };
    const extAttrs = list => { if (ext) attrs(SET_EXT, list); };
    const compExt = c => ({
      symbol: c.symbol, rot: +c.rot || 0, flipX: !!c.flipX, flipY: !!c.flipY, scale: +c.scale || 1, desc: c.desc || '',
      showTag: c.showTag !== false, showDesc: !!c.showDesc, labelPos: c.labelPos || 'bottom', labelDx: +c.labelDx || 0, labelDy: +c.labelDy || 0,
      color: c.color || null, locked: !!c.locked, props: c.props || {}, tag: c.tag || '', z: zOf.get(c.id),
    });
    const connPoints = (inf, list) => {
      // node 0 = reference point (symbol centre), nodes 1..n = ports in definition order
      const c = inf.item;
      const flowIn = list.findIndex(p => p.kind !== 'signal') + 1;
      const flowOut = list.findIndex((p, i) => p.kind !== 'signal' && i + 1 !== flowIn) + 1;
      w.open('ConnectionPoints', { NumPoints: String(list.length + 1), FlowIn: flowIn > 0 ? String(flowIn) : null, FlowOut: flowOut > 0 ? String(flowOut) : null });
      w.open('Node', { ID: idOf(`node:${c.id}:0`, `${ids.get(c.id)}_node0`), Type: 'reference' }).open('Position').leaf('Location', { X: X(c.x), Y: Y(c.y), Z: '0' }).leaf('Axis', { X: '0', Y: '0', Z: '1' }).leaf('Reference', { X: '1', Y: '0', Z: '0' }).close().close();
      list.forEach((p, i) => {
        w.open('Node', { ID: idOf(`node:${c.id}:${p.id}`, `${ids.get(c.id)}_node${i + 1}`), Type: p.kind === 'signal' ? 'signal' : 'process', Name: p.id })
          .open('Position').leaf('Location', { X: X(p.x), Y: Y(p.y), Z: '0' }).leaf('Axis', { X: '0', Y: '0', Z: '1' }).leaf('Reference', { X: '1', Y: '0', Z: '0' }).close()
          .close();
      });
      w.close();
    };
    const tagParts = tag => {
      const m = /^([A-Z]*)[-\s]?(\d+)([A-Z]?)$/i.exec(String(tag || ''));
      return m ? { prefix: m[1], number: m[2], suffix: m[3] } : null;
    };

    const pipingComponent = cid => {
      const inf = A.info.get(cid);
      const c = inf.item;
      const isConn = inf.role === 'connector';
      const tag = c.tag || '';
      const tagEl = isConn ? 'PipeConnectorSymbol' : 'PipingComponent';
      w.open(tagEl, { ID: ids.get(cid), ComponentClass: inf.cls, ComponentClassURI: RDL + inf.cls, ComponentName: inf.def.name, TagName: tag || null });
      position(c.x, c.y, c.rot, c.flipX, c.flipY, c.scale);
      connPoints(inf, inf.ports);
      const p = c.props || {};
      const tp = tagParts(tag);
      attrs(SET_DEXPI, [
        isConn ? null : ['PipingComponentNumberAssignmentClass', tp ? tp.number : tag],
        isConn ? null : ['PipingComponentNameAssignmentClass', inf.def.name],
        ['TagNameAssignmentClass', tag],
        p.size ? ['NominalDiameterRepresentationAssignmentClass', p.size] : null,
        p.fail ? ['FailActionAssignmentClass', { FO: 'Open', FC: 'Closed', FL: 'Locked' }[p.fail] || p.fail] : null,
        p.setp || p.set ? ['SetPressureHighAssignmentClass', p.setp || p.set] : null,
        isConn ? ['PipeOffPageConnectorReferenceAssignmentClass', p.text || p.stream || p.label || p.ref || c.desc || tag] : null,
        isConn && (p.ref || p.linkSheet) ? ['DrawingReferenceAssignmentClass', p.ref || p.linkSheet] : null,
        inf.cls === 'OperatedValve' ? ['ValveBodyAssignmentClass', /butterfly/.test(inf.def.id) ? 'Butterfly' : /ball/.test(inf.def.id) ? 'Ball' : /angle/.test(inf.def.id) ? 'AngleGlobe' : /threeway/.test(inf.def.id) ? 'ThreeWayGlobe' : 'Globe'] : null,
        inf.cls === 'OperatedValve' ? ['ActuatorAssignmentClass', /motor/.test(inf.def.id) ? 'ElectricMotor' : /solenoid/.test(inf.def.id) ? 'Solenoid' : /hydraulic/.test(inf.def.id) ? 'Hydraulic' : /piston/.test(inf.def.id) ? 'Piston' : /^reg\./.test(inf.def.id) ? 'SelfActing' : 'PneumaticDiaphragm'] : null,
      ]);
      extAttrs([['Symbol', c.symbol], ['Item', json(compExt(c))]]);
      w.close();
      stats[isConn ? 'connectors' : 'pipingComponents']++;
    };

    const teeComponent = (t, hostPipe) => {
      w.open('PipingComponent', { ID: t.id, ComponentClass: 'PipeTee', ComponentClassURI: RDL + 'PipeTee', ComponentName: 'Tee' });
      w.open('Position').leaf('Location', { X: X(t.x), Y: Y(t.y), Z: '0' }).leaf('Axis', { X: '0', Y: '0', Z: '1' }).leaf('Reference', { X: '1', Y: '0', Z: '0' }).close();
      const bp = t.end === 'from' ? t.branch.points[1] : t.branch.points[t.branch.points.length - 2];
      w.open('ConnectionPoints', { NumPoints: '4', FlowIn: '1', FlowOut: '2' });
      for (let i = 0; i < 4; i++) {
        w.open('Node', { ID: `${t.id}_node${i}`, Type: i ? 'process' : 'reference' }).open('Position').leaf('Location', { X: X(i === 3 && bp ? t.x : t.x), Y: Y(t.y), Z: '0' }).leaf('Axis', { X: '0', Y: '0', Z: '1' }).leaf('Reference', { X: '1', Y: '0', Z: '0' }).close().close();
      }
      w.close();
      extAttrs([['Virtual', '1'], ['HostPipe', hostPipe.id], ['Branch', t.branch.id], ['BranchEnd', t.end]]);
      w.close();
    };

    const centerLine = pts => {
      w.open('CenterLine', { NumPoints: String(pts.length) });
      for (const q of pts) w.leaf('Coordinate', { X: X(q[0]), Y: Y(q[1]), Z: '0' });
      w.close();
    };
    const pieceExt = (p, rev) => ({
      id: p.id, rev: !!rev, lineType: p.lineType, arrow: p.arrow, lineNo: p.lineNo || '', showLabel: p.showLabel !== false,
      labelPos: p.labelPos === undefined ? null : p.labelPos, color: p.color || null, width: p.width === undefined ? null : p.width,
      locked: !!p.locked, props: p.props || {}, z: zOf.get(p.id),
    });

    // ---------- header
    w.open('PlantModel', { 'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance', 'xsi:noNamespaceSchemaLocation': 'ProteusPIDSchema_4.1.xsd' });
    w.open('PlantInformation', {
      SchemaVersion: '4.1.1', OriginatingSystem: 'P&ID Designer', Date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
      Time: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`, Is3D: 'no', Units: 'mm', Discipline: 'PID',
      ApplicationVersion: PID.version || '1.0.0',
    });
    w.leaf('UnitsOfMeasure', { Distance: 'mm' });
    w.close();
    w.open('MetaData');
    attrs(SET_DEXPI, [['DexpiVersion', '1.3'], ['ProjectNameAssignmentClass', tb.project], ['EnterpriseNameAssignmentClass', tb.company], ['ClientNameAssignmentClass', tb.client]]);
    w.close();
    w.open('Extent').leaf('Min', { X: '0', Y: '0', Z: '0' }).leaf('Max', { X: X(W), Y: Y(0), Z: '0' }).close();
    w.open('Drawing', { Name: tb.drawingNo || 'PID', Type: 'PID', Title: tb.title || '', Size: d.sheet.size || '' });
    w.leaf('Presentation', { Layer: 'Default', Color: '', LineType: 'Solid', LineWeight: '0.25', R: '0', G: '0', B: '0' });
    w.open('Extent').leaf('Min', { X: '0', Y: '0', Z: '0' }).leaf('Max', { X: X(W), Y: Y(0), Z: '0' }).close();
    attrs(SET_DEXPI, [
      ['DrawingNumberAssignmentClass', tb.drawingNo], ['DrawingNameAssignmentClass', tb.title], ['DrawingSubTitleAssignmentClass', tb.subtitle],
      ['RevisionNumberAssignmentClass', tb.rev], ['RevisionDateAssignmentClass', tb.date], ['ScaleAssignmentClass', tb.scale],
      ['SheetNumberAssignmentClass', tb.sheetNo], ['CreatorNameAssignmentClass', tb.drawnBy], ['CheckerNameAssignmentClass', tb.checkedBy],
      ['ApproverNameAssignmentClass', tb.approvedBy],
    ]);
    if (ext) {
      const sheet = PID.clone(d.sheet);
      delete sheet.underlay; // the trace underlay stays in the project (it can be megabytes)
      extAttrs([['Sheet', json(sheet)], ['Settings', json(d.settings)], ['Application', `P&ID Designer ${PID.version || ''}`.trim()]]);
    }
    w.close(); // Drawing

    // custom symbol definitions (Proteus: ShapeCatalogue)
    const customs = {};
    for (const [, inf] of A.info) if (inf.def && inf.def.custom) customs[inf.def.id] = PID.clone(inf.def);
    const embedded = (d.data && d.data.customSymbols) || {};
    for (const [, inf] of A.info) if (!customs[inf.item.symbol] && embedded[inf.item.symbol]) customs[inf.item.symbol] = PID.clone(embedded[inf.item.symbol]);
    w.open('ShapeCatalogue', { Name: 'P&ID Designer symbols' });
    if (ext && Object.keys(customs).length) extAttrs(Object.keys(customs).map(k => ['CustomSymbol', json(customs[k])]));
    w.close();

    // ---------- equipment
    for (const [cid, inf] of A.info) {
      if (inf.role !== 'equipment') continue;
      const c = inf.item;
      const p = c.props || {};
      w.open('Equipment', { ID: ids.get(cid), ComponentClass: inf.cls, ComponentClassURI: RDL + inf.cls, ComponentName: inf.def.name, TagName: c.tag || null });
      position(c.x, c.y, c.rot, c.flipX, c.flipY, c.scale);
      const sigPorts = inf.ports.filter(q => q.kind === 'signal');
      let nn = 0;
      for (const q of inf.ports) {
        if (q.kind === 'signal') continue;
        nn++;
        const nid = nozzleId(cid, q.id);
        w.open('Nozzle', { ID: nid, ComponentClass: 'Nozzle', ComponentClassURI: RDL + 'Nozzle', ComponentName: q.id, TagName: `N${nn}` });
        w.open('Position').leaf('Location', { X: X(q.x), Y: Y(q.y), Z: '0' }).leaf('Axis', { X: '0', Y: '0', Z: '1' }).leaf('Reference', { X: '1', Y: '0', Z: '0' }).close();
        w.open('ConnectionPoints', { NumPoints: '2', FlowIn: '1' });
        w.open('Node', { ID: `${nid}_node0`, Type: 'reference' }).open('Position').leaf('Location', { X: X(q.x), Y: Y(q.y), Z: '0' }).leaf('Axis', { X: '0', Y: '0', Z: '1' }).leaf('Reference', { X: '1', Y: '0', Z: '0' }).close().close();
        w.open('Node', { ID: `${nid}_node1`, Type: 'process', Name: q.id }).open('Position').leaf('Location', { X: X(q.x), Y: Y(q.y), Z: '0' }).leaf('Axis', { X: '0', Y: '0', Z: '1' }).leaf('Reference', { X: '1', Y: '0', Z: '0' }).close().close();
        w.close();
        attrs(SET_DEXPI, [['SubTagNameAssignmentClass', `N${nn}`]]);
        extAttrs([['Port', q.id], ['Direction', q.dir]]);
        w.close();
        stats.nozzles++;
      }
      if (sigPorts.length) {
        w.open('ConnectionPoints', { NumPoints: String(sigPorts.length + 1) });
        w.open('Node', { ID: idOf(`node:${cid}:0`, `${ids.get(cid)}_node0`), Type: 'reference' }).open('Position').leaf('Location', { X: X(c.x), Y: Y(c.y), Z: '0' }).leaf('Axis', { X: '0', Y: '0', Z: '1' }).leaf('Reference', { X: '1', Y: '0', Z: '0' }).close().close();
        sigPorts.forEach((q, i) => {
          w.open('Node', { ID: idOf(`node:${cid}:${q.id}`, `${ids.get(cid)}_node${i + 1}`), Type: 'signal', Name: q.id }).open('Position').leaf('Location', { X: X(q.x), Y: Y(q.y), Z: '0' }).leaf('Axis', { X: '0', Y: '0', Z: '1' }).leaf('Reference', { X: '1', Y: '0', Z: '0' }).close().close();
        });
        w.close();
      }
      attrs(SET_DEXPI, [
        ['TagNameAssignmentClass', c.tag], ['EquipmentDescriptionAssignmentClass', c.desc || p.service],
        p.designPressure ? ['UpperLimitDesignPressureAssignmentClass', p.designPressure] : null,
        p.designTemp ? ['UpperLimitDesignTemperatureAssignmentClass', p.designTemp] : null,
        p.material ? ['MaterialOfConstructionCodeAssignmentClass', p.material] : null,
        p.data ? ['EquipmentDataAssignmentClass', p.data] : null,
      ]);
      extAttrs([['Symbol', c.symbol], ['Item', json(compExt(c))]]);
      w.close();
      stats.equipment++;
    }

    // ---------- piping network systems / segments
    const systems = new Map(); // key -> [run index]
    A.runs.forEach((run, ri) => {
      const ln = (run.find(pc => pc.pipe && pc.pipe.lineNo) || {}).pipe;
      const key = ln ? `ln:${ln.lineNo}` : `run:${ri}`;
      if (!systems.has(key)) systems.set(key, []);
      systems.get(key).push(ri);
    });
    let sysN = 0;
    for (const [key, list] of systems) {
      sysN++;
      const first = A.runs[list[0]].find(pc => pc.pipe).pipe;
      const props = first.props || {};
      const sysId = idOf(`sys:${key}`, `PipingNetworkSystem_${sysN}`);
      w.open('PipingNetworkSystem', { ID: sysId, ComponentClass: 'PipingNetworkSystem', ComponentClassURI: RDL + 'PipingNetworkSystem', TagName: first.lineNo || null });
      attrs(SET_DEXPI, [
        ['LineNumberAssignmentClass', first.lineNo], ['FluidCodeAssignmentClass', props.fluid], ['NominalDiameterRepresentationAssignmentClass', props.size],
        ['PipingClassCodeAssignmentClass', props.spec], ['InsulationTypeAssignmentClass', props.insulation],
      ]);
      let segN = 0;
      for (const ri of list) {
        segN++;
        const run = A.runs[ri];
        const pieces = run.filter(pc => pc.pipe);
        const fp = pieces[0], lp = pieces[pieces.length - 1];
        const segId = idOf(`seg:${ri}`, `${sysId}_S${segN}`);
        const pp = fp.pipe.props || {};
        w.open('PipingNetworkSegment', { ID: segId, ComponentClass: 'PipingNetworkSegment', ComponentClassURI: RDL + 'PipingNetworkSegment', TagName: fp.pipe.lineNo || null });
        attrs(SET_DEXPI, [
          ['NominalDiameterRepresentationAssignmentClass', pp.size], ['PipingClassCodeAssignmentClass', pp.spec], ['FluidCodeAssignmentClass', pp.fluid],
          ['LineNumberAssignmentClass', fp.pipe.lineNo], ['InsulationTypeAssignmentClass', pp.insulation],
          ['FlowDirectionAssignmentClass', fp.pipe.arrow === 'both' ? 'Bidirectional' : 'FromStartToEnd'],
        ]);
        extAttrs(pieces.map((pc, i) => [`Piece.${i + 1}`, json(pieceExt(pc.pipe, pc.rev))]));
        for (const cid of runExtra[ri].head) pipingComponent(cid);
        for (const pc of run) {
          if (pc.comp) { pipingComponent(pc.comp); continue; }
          const p = pc.pipe;
          let pts = p.points.map(q => [+q[0], +q[1]]);
          let tl = (tees.get(p.id) || []).slice();
          if (pc.rev) {
            pts = pts.slice().reverse();
            const L = polyLen(p.points);
            tl = tl.map(t => Object.assign({}, t, { along: L - t.along }));
          }
          tl.sort((a, b) => a.along - b.along);
          // split the centre line at tee points
          let rest = pts;
          for (const t of tl) {
            const sp = splitAt(rest, t.x, t.y);
            centerLine(sp[0]);
            teeComponent(t, p);
            rest = sp[1];
          }
          centerLine(rest);
          if (pc.loopComp) pipingComponent(pc.loopComp);
        }
        for (const cid of runExtra[ri].tail) pipingComponent(cid);
        const fromT = target(fp.pipe, fp.rev ? 'to' : 'from');
        const toT = target(lp.pipe, lp.rev ? 'from' : 'to');
        w.leaf('Connection', {
          FromID: fromT ? fromT.id : null, FromNode: fromT && fromT.node ? String(fromT.node) : null,
          ToID: toT ? toT.id : null, ToNode: toT && toT.node ? String(toT.node) : null,
        });
        w.close();
        stats.segments++;
      }
      w.close();
      stats.systems++;
    }
    // piping items attached to no process line: one segment each (DEXPI keeps piping components inside segments)
    if (loose.length) {
      const sysId = idOf('sys:unconnected', 'PipingNetworkSystem_Unconnected');
      w.open('PipingNetworkSystem', { ID: sysId, ComponentClass: 'PipingNetworkSystem', ComponentClassURI: RDL + 'PipingNetworkSystem' });
      loose.forEach((cid, i) => {
        w.open('PipingNetworkSegment', { ID: idOf(`seg:loose:${cid}`, `${sysId}_S${i + 1}`), ComponentClass: 'PipingNetworkSegment', ComponentClassURI: RDL + 'PipingNetworkSegment' });
        pipingComponent(cid);
        w.close();
      });
      w.close();
    }

    // ---------- instrumentation
    const instIds = [];
    const loops = new Map();
    const sigByFrom = new Map();
    const sigTop = [];
    for (const s of A.sig) {
      const fi = s.from && A.info.get(s.from.item);
      if (fi && fi.role === 'instrument') {
        if (!sigByFrom.has(s.from.item)) sigByFrom.set(s.from.item, []);
        sigByFrom.get(s.from.item).push(s);
      } else sigTop.push(s);
    }
    const sigTarget = (s, end) => {
      const e = s[end];
      if (!e) return null;
      if (e.port === 'tee' && pipeById.has(e.item)) {
        const host = pipeById.get(e.item);
        if (lineGroup(host.lineType) === 'process') {
          const ri = runOfPipe.get(host.id);
          return { id: ri !== undefined ? ids.get(`seg:${ri}`) : ids.get(host.id), node: null, host: host.id };
        }
        return { id: ids.get(host.id), node: null, host: host.id };
      }
      const t = target(s, end);
      return t;
    };
    const signalLine = s => {
      const isMeas = s.lineType === 'connection';
      const cls = isMeas ? 'MeasuringLineFunction' : 'SignalConveyingFunction';
      w.open(isMeas ? 'MeasuringLineFunction' : 'InformationFlow', { ID: ids.get(s.id), ComponentClass: cls, ComponentClassURI: RDL + cls });
      centerLine(s.points.map(q => [+q[0], +q[1]]));
      const ft = sigTarget(s, 'from'), tt = sigTarget(s, 'to');
      attrs(SET_DEXPI, [isMeas ? null : ['SignalConveyingTypeAssignmentClass', SIGNAL_TYPE[s.lineType] || 'Electrical']]);
      extAttrs([['Line', json(pieceExt(s, false))], ft && ft.host ? ['FromTee', ft.host] : null, tt && tt.host ? ['ToTee', tt.host] : null]);
      w.leaf('Connection', {
        FromID: ft ? ft.id : null, FromNode: ft && ft.node ? String(ft.node) : null,
        ToID: tt ? tt.id : null, ToNode: tt && tt.node ? String(tt.node) : null,
      });
      w.close();
      stats.signals++;
    };
    // what an instrument measures: the item at the other end of its process connection / impulse lines
    const measured = cid => {
      for (const s of A.sig) {
        if (s.lineType !== 'connection' && s.lineType !== 'capillary') continue;
        const mine = s.from && s.from.item === cid ? 'from' : s.to && s.to.item === cid ? 'to' : null;
        if (!mine) continue;
        const other = s[mine === 'from' ? 'to' : 'from'];
        if (!other) continue;
        if (other.port === 'tee' && pipeById.has(other.item)) { const ri = runOfPipe.get(other.item); if (ri !== undefined) return ids.get(`seg:${ri}`); }
        if (A.info.has(other.item)) return ids.get(other.item);
      }
      return null;
    };
    for (const [cid, inf] of A.info) {
      if (inf.role !== 'instrument') continue;
      const c = inf.item;
      const p = c.props || {};
      const fn = String(p.fn || '').toUpperCase();
      const loop = String(p.loop || '');
      w.open('ProcessInstrumentationFunction', { ID: ids.get(cid), ComponentClass: 'ProcessInstrumentationFunction', ComponentClassURI: RDL + 'ProcessInstrumentationFunction', ComponentName: inf.def.name, TagName: c.tag || null });
      position(c.x, c.y, c.rot, c.flipX, c.flipY, c.scale);
      connPoints(inf, inf.ports);
      attrs(SET_DEXPI, [
        ['ProcessInstrumentationFunctionCategoryAssignmentClass', fn.slice(0, 1)],
        ['ProcessInstrumentationFunctionsAssignmentClass', fn.slice(1)],
        ['ProcessInstrumentationFunctionNumberAssignmentClass', loop],
        ['LocationAssignmentClass', instLocation(c, inf.def)],
        ['TagNameAssignmentClass', c.tag],
      ]);
      extAttrs([['Symbol', c.symbol], ['Item', json(compExt(c))]]);
      const m = measured(cid);
      if (m) w.leaf('Association', { Type: 'is logically located at', ItemID: m });
      for (const s of sigByFrom.get(cid) || []) signalLine(s);
      w.close();
      instIds.push(cid);
      stats.instruments++;
      if (loop) {
        if (!loops.has(loop)) loops.set(loop, []);
        loops.get(loop).push(ids.get(cid));
      }
    }
    for (const s of sigTop) signalLine(s);
    // loops: functions with the same number + valves tagged with it (FV-101, LV-101 ...)
    for (const [cid, inf] of A.info) {
      if (inf.role !== 'piping') continue;
      const m = /^[A-Z]{1,3}V-?(\d+)[A-Z]?$/i.exec(inf.item.tag || '');
      if (m && loops.has(m[1])) loops.get(m[1]).push(ids.get(cid));
    }
    for (const [loop, members] of loops) {
      w.open('InstrumentationLoopFunction', { ID: idOf(`loop:${loop}`, `InstrumentationLoopFunction_${loop}`), ComponentClass: 'InstrumentationLoopFunction', ComponentClassURI: RDL + 'InstrumentationLoopFunction', TagName: loop });
      attrs(SET_DEXPI, [['InstrumentationLoopFunctionNumberAssignmentClass', loop]]);
      for (const m of members) w.leaf('Association', { Type: 'is a collection including', ItemID: m });
      w.close();
      stats.loops++;
    }

    // ---------- labels, texts, other items
    if (opts.annotations !== false) {
      for (const it of d.items) {
        if (it.type === 'text') {
          w.open('Text', { ID: ids.get(it.id), String: it.text || '', Font: 'Arial', Height: f6((+it.size || 12) / MM), Justification: it.anchor === 'middle' ? 'CenterTop' : it.anchor === 'end' ? 'RightTop' : 'LeftTop', TextAngle: f6(-(+it.rot || 0)) });
          w.leaf('Presentation', { Layer: 'Text', Color: '', LineType: 'Solid', LineWeight: '0.25', R: '0', G: '0', B: '0' });
          w.open('Position').leaf('Location', { X: X(it.x), Y: Y(it.y), Z: '0' }).leaf('Axis', { X: '0', Y: '0', Z: '1' }).leaf('Reference', { X: '1', Y: '0', Z: '0' }).close();
          extAttrs([['Item', json(Object.assign({}, it, { id: undefined, z: zOf.get(it.id) }))]]);
          w.close();
          stats.texts++;
        }
      }
      const others = d.items.filter(it => it.type === 'shape' || it.type === 'block');
      if (ext && others.length) {
        w.open('Label', { ID: idOf('annotations', 'PIDDesigner_Annotations'), ComponentClass: 'Label', ComponentName: 'Annotations' });
        extAttrs(others.map(it => ['Annotation', json(Object.assign({}, it, { z: zOf.get(it.id) }))]));
        w.close();
      }
    }
    w.close(); // PlantModel

    for (const s of sigTees) if (!s.host) warnings.push(`Line ${s.branch.lineNo || s.branch.id}: tee target missing`);
    const unmapped = Array.from(A.info.values()).filter(i => /^Custom/.test(i.cls)).map(i => i.item.tag || i.def.name);
    if (unmapped.length) warnings.push(`${unmapped.length} item(s) have no standard DEXPI class and are written as Custom…: ${unmapped.slice(0, 6).join(', ')}`);
    const free = A.proc.filter(p => !p.from || !p.to).length;
    if (free) warnings.push(`${free} process line end(s) are not connected — their segments have an open end.`);
    return { xml: w.toString(), stats, warnings };
  }

  /* ---------- geometry helpers */
  function polyLen(pts) {
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return L;
  }
  /** Nearest point on a polyline: {x, y, seg, along, d}. */
  function projectOnto(pts, pt) {
    let best = null, acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / L2)) : 0;
      const x = a[0] + dx * t, y = a[1] + dy * t;
      const dd = Math.hypot(pt[0] - x, pt[1] - y);
      const L = Math.sqrt(L2);
      if (!best || dd < best.d - 1e-9) best = { x, y, seg: i - 1, along: acc + L * t, d: dd };
      acc += L;
    }
    return best || { x: pt[0], y: pt[1], seg: 0, along: 0, d: 0 };
  }
  /** Split a polyline at the point nearest (x, y): [head, tail] both containing the split point. */
  function splitAt(pts, x, y) {
    const pr = projectOnto(pts, [x, y]);
    const p = [pr.x, pr.y];
    const head = pts.slice(0, pr.seg + 1);
    const tail = pts.slice(pr.seg + 1);
    const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
    if (!same(head[head.length - 1], p)) head.push(p);
    if (!tail.length || !same(tail[0], p)) tail.unshift(p);
    if (head.length < 2) head.unshift(p.slice());
    if (tail.length < 2) tail.push(p.slice());
    return [head, tail];
  }

  /* ================================================================================================================
   * Parse
   * ============================================================================================================== */

  const OBJECT_TAGS = new Set(['Equipment', 'Nozzle', 'PipingComponent', 'PipeConnectorSymbol', 'ProcessInstrumentationFunction',
    'InstrumentComponent', 'Label', 'SignalConnectorSymbol', 'PropertyBreak', 'ActuatingSystem']);
  const CHILD_FUNCS = new Set(['ProcessSignalGeneratingFunction', 'ActuatingFunction', 'ActuatingSystem', 'ActuatingSystemComponent',
    'ControlledActuator', 'Positioner', 'SensingLocation', 'PrimaryElement', 'Transmitter', 'ProcessSignalGeneratingSystem', 'OperatedValveReference']);
  const normKey = s => String(s || '').replace(/AssignmentClass$/, '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();

  function readAttrs(node) {
    const dexpi = {}, extra = {};
    for (const ga of XML().kids(node, 'GenericAttributes')) {
      const set = ga.getAttribute('Set') || '';
      const target = set === SET_EXT ? extra : dexpi;
      for (const a of XML().kids(ga, 'GenericAttribute')) {
        const name = a.getAttribute('Name') || '';
        const value = a.getAttribute('Value');
        if (value === null) continue;
        if (set === SET_EXT) {
          if (target[name] === undefined) target[name] = value;
          else { if (!Array.isArray(target[name])) target[name] = [target[name]]; target[name].push(value); }
        } else target[normKey(name)] = value;
      }
    }
    return { dexpi, extra };
  }
  const parseJSON = s => { try { return JSON.parse(s); } catch (e) { return null; } };
  const listOf = v => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

  function readPos(node, conv) {
    const pos = XML().kid(node, 'Position');
    if (!pos) return null;
    const loc = XML().kid(pos, 'Location');
    if (!loc) return null;
    const ref = XML().kid(pos, 'Reference');
    const p = conv(+loc.getAttribute('X') || 0, +loc.getAttribute('Y') || 0);
    const rx = ref ? +ref.getAttribute('X') || 0 : 1, ry = ref ? +ref.getAttribute('Y') || 0 : 0;
    const rot = Math.round(((-Math.atan2(ry, rx) * 180 / Math.PI) % 360 + 360) % 360 * 1000) / 1000;
    const sc = XML().kid(node, 'Scale');
    const sx = sc ? +sc.getAttribute('X') || 1 : 1, sy = sc ? +sc.getAttribute('Y') || 1 : 1;
    return { x: p.x, y: p.y, rot, flipX: sx < 0, flipY: sy < 0, scale: Math.abs(sx) || 1 };
  }

  function parse(text) {
    const dom = XML().parse(text);
    const root = dom.documentElement;
    if (!root || root.localName !== 'PlantModel') throw new Error('the root element is not <PlantModel> (Proteus / DEXPI)');
    const pi = XML().kid(root, 'PlantInformation');
    const units = String((pi && pi.getAttribute('Units')) || 'mm').toLowerCase();
    const unitMM = { mm: 1, millimetre: 1, millimeter: 1, cm: 10, m: 1000, metre: 1000, meter: 1000, in: 25.4, inch: 25.4, ft: 304.8, foot: 304.8 }[units] || 1;
    const origin = (pi && pi.getAttribute('OriginatingSystem')) || '';
    const schema = (pi && pi.getAttribute('SchemaVersion')) || '';
    const drawingEl = XML().kid(root, 'Drawing');
    const drawingAttrs = drawingEl ? readAttrs(drawingEl) : { dexpi: {}, extra: {} };
    const sheetExt = drawingAttrs.extra.Sheet ? parseJSON(drawingAttrs.extra.Sheet) : null;
    const settingsExt = drawingAttrs.extra.Settings ? parseJSON(drawingAttrs.extra.Settings) : null;
    const native = !!sheetExt || /P&ID Designer/i.test(origin);
    const warnings = [];

    // extent (drawing or plant) in file units
    const extentOf = n => {
      const e = n && XML().kid(n, 'Extent');
      const mn = e && XML().kid(e, 'Min'), mx = e && XML().kid(e, 'Max');
      return mn && mx ? { x0: +mn.getAttribute('X') || 0, y0: +mn.getAttribute('Y') || 0, x1: +mx.getAttribute('X') || 0, y1: +mx.getAttribute('Y') || 0 } : null;
    };
    const ext = extentOf(drawingEl) || extentOf(root);

    // first pass: collect raw coordinates to fit foreign drawings
    const rawPts = [];
    root.querySelectorAll('Location, Coordinate').forEach(n => rawPts.push([+n.getAttribute('X') || 0, +n.getAttribute('Y') || 0]));
    let box = ext && ext.x1 > ext.x0 && ext.y1 > ext.y0 ? ext : null;
    if (!box && rawPts.length) {
      box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (const [x, y] of rawPts) { box.x0 = Math.min(box.x0, x); box.y0 = Math.min(box.y0, y); box.x1 = Math.max(box.x1, x); box.y1 = Math.max(box.y1, y); }
    }
    // world conversion: native files use the stored sheet height; foreign: mm on paper, scaled to fit A0 at most
    let k = unitMM * MM, H, sheet = null;
    if (sheetExt) {
      H = +sheetExt.height || 1123;
      sheet = sheetExt;
    } else {
      const wmm = box ? (box.x1 - Math.min(0, box.x0)) * unitMM : 420, hmm = box ? (box.y1 - Math.min(0, box.y0)) * unitMM : 297;
      const sizes = [['A3', 420, 297], ['A2', 594, 420], ['A1', 841, 594], ['A0', 1189, 841]];
      let pick = sizes.find(s => wmm <= s[1] + 0.5 && hmm <= s[2] + 0.5);
      if (!pick) { pick = sizes[3]; const f = Math.min(pick[1] / wmm, pick[2] / hmm); k *= f; }
      const dims = PID.SheetSizes.dims(pick[0], 'landscape');
      sheet = { size: pick[0], orientation: 'landscape' };
      H = dims[1];
    }
    const y0 = box && !sheetExt ? Math.min(0, box.y0) : 0, x0 = box && !sheetExt ? Math.min(0, box.x0) : 0;
    const conv = (x, y) => {
      let wx = (x - x0) * k, wy = H - (y - y0) * k;
      wx = Math.round(wx * 1e4) / 1e4; wy = Math.round(wy * 1e4) / 1e4;
      if (Math.abs(wx - Math.round(wx)) < 1e-3) wx = Math.round(wx);
      if (Math.abs(wy - Math.round(wy)) < 1e-3) wy = Math.round(wy);
      return { x: wx, y: wy };
    };
    const readLine = n => XML().kids(n, 'Coordinate').map(c => { const p = conv(+c.getAttribute('X') || 0, +c.getAttribute('Y') || 0); return [p.x, p.y]; });

    // ---------- objects
    const objects = new Map();
    const alias = new Map(); // child function / node id -> owner object id
    const nodeIndex = new Map(); // node element id -> {owner, index}
    const addObj = (n, kind, parent) => {
      const id = n.getAttribute('ID') || PID.uid('dx');
      const a = readAttrs(n);
      const o = {
        id, el: n.localName, kind, cls: n.getAttribute('ComponentClass') || n.localName, name: n.getAttribute('ComponentName') || '',
        tag: n.getAttribute('TagName') || a.dexpi.tagname || '', attrs: a.dexpi, ext: a.extra, pos: readPos(n, conv), parent: parent || null,
        nodes: [], nozzles: [],
      };
      o.item = o.ext.Item ? parseJSON(o.ext.Item) : null;
      const cp = XML().kid(n, 'ConnectionPoints');
      if (cp) {
        o.flowIn = +cp.getAttribute('FlowIn') || 1;
        o.flowOut = +cp.getAttribute('FlowOut') || 2;
        XML().kids(cp, 'Node').forEach((nd, i) => {
          const p = readPos(nd, conv);
          const rec = { id: nd.getAttribute('ID') || '', index: i, type: nd.getAttribute('Type') || '', name: nd.getAttribute('Name') || '', x: p ? p.x : null, y: p ? p.y : null };
          o.nodes.push(rec);
          if (rec.id) nodeIndex.set(rec.id, { owner: id, index: i });
        });
      }
      objects.set(id, o);
      return o;
    };
    const visitEl = (c, parent) => {
      const tag = c.localName;
      if (tag === 'Equipment') {
        const o = addObj(c, 'equipment', parent && parent.kind === 'equipment' ? parent.id : null);
        visit(c, o);
        return o;
      }
      if (tag === 'Nozzle') {
        const o = addObj(c, 'nozzle', parent ? parent.id : null);
        if (parent && parent.nozzles) parent.nozzles.push(o.id);
        return o;
      }
      if (tag === 'PipingComponent' || tag === 'PropertyBreak') {
        const cls = c.getAttribute('ComponentClass') || '';
        const o = addObj(c, /^PipeTee$|^Tee$/i.test(cls) ? 'tee' : 'piping', null);
        o.segment = parent && parent.segment ? parent.segment : null;
        return o;
      }
      if (tag === 'PipeConnectorSymbol' || tag === 'SignalConnectorSymbol') {
        const o = addObj(c, 'connector', null);
        o.segment = parent && parent.segment ? parent.segment : null;
        o.signal = tag === 'SignalConnectorSymbol';
        return o;
      }
      if (tag === 'ProcessInstrumentationFunction' || tag === 'InstrumentComponent') {
        const o = addObj(c, 'instrument', null);
        // child functions (sensors, actuating functions ...) are part of this bubble
        c.querySelectorAll('*').forEach(x => { if (CHILD_FUNCS.has(x.localName) && x.getAttribute('ID')) alias.set(x.getAttribute('ID'), o.id); });
        const at = XML().kids(c, 'Association').find(x => /located/i.test(x.getAttribute('Type') || ''));
        if (at) o.locatedAt = at.getAttribute('ItemID');
        visit(c, o);
        return o;
      }
      if (tag === 'Label') {
        const a = readAttrs(c);
        if (listOf(a.extra.Annotation).length) annotations.push(...listOf(a.extra.Annotation).map(parseJSON).filter(Boolean));
        else if (a.extra.Item) return addObj(c, 'label', null);
        return null;
      }
      if (tag === 'PipingNetworkSystem') { readSystem(c); return null; }
      if (tag === 'InformationFlow' || tag === 'MeasuringLineFunction' || tag === 'SignalLine') { readSignal(c, parent); return null; }
      if (tag === 'InstrumentationLoopFunction') {
        const a = readAttrs(c);
        loops.push({ id: c.getAttribute('ID') || '', number: a.dexpi.instrumentationloopfunctionnumber || a.dexpi.loopnumber || c.getAttribute('TagName') || '', members: XML().kids(c, 'Association').map(x => x.getAttribute('ItemID')).filter(Boolean) });
        return null;
      }
      if (tag === 'Text') { readText(c); return null; }
      if (tag === 'ShapeCatalogue') {
        const a = readAttrs(c);
        for (const s of listOf(a.extra.CustomSymbol)) { const def = parseJSON(s); if (def && def.id) customSymbols[def.id] = def; }
        return null;
      }
      if (tag === 'Drawing' || tag === 'PlantInformation' || tag === 'MetaData' || tag === 'Extent' || tag === 'Presentation' ||
          tag === 'Position' || tag === 'ConnectionPoints' || tag === 'GenericAttributes' || tag === 'CenterLine' || tag === 'Connection' || tag === 'Association') return null;
      if (CHILD_FUNCS.has(tag) && c.getAttribute('ID') && parent && parent.id) alias.set(c.getAttribute('ID'), parent.id);
      visit(c, parent);
      return null;
    };
    const visit = (n, parent) => { for (const c of XML().kids(n)) visitEl(c, parent); };
    const systems = [], segments = [], signals = [], loops = [], texts = [], annotations = [], customSymbols = {};
    const readConn = n => {
      const c = XML().kid(n, 'Connection');
      if (!c) return { from: null, to: null };
      const mk = (id, node) => (id ? { id, node: node !== null && node !== '' && node !== undefined ? +node : null } : null);
      return { from: mk(c.getAttribute('FromID'), c.getAttribute('FromNode')), to: mk(c.getAttribute('ToID'), c.getAttribute('ToNode')) };
    };
    function readSystem(n) {
      const a = readAttrs(n);
      const sys = { id: n.getAttribute('ID') || PID.uid('sys'), tag: n.getAttribute('TagName') || '', attrs: a.dexpi };
      systems.push(sys);
      for (const s of XML().kids(n, 'PipingNetworkSegment')) {
        const sa = readAttrs(s);
        const seg = { id: s.getAttribute('ID') || PID.uid('seg'), system: sys.id, tag: s.getAttribute('TagName') || '', attrs: sa.dexpi, ext: sa.extra, items: [], from: null, to: null };
        seg.pieces = Object.keys(sa.extra).filter(k => /^Piece\.\d+$/.test(k)).sort((p, q) => +p.split('.')[1] - +q.split('.')[1]).map(k => parseJSON(sa.extra[k]));
        const holder = { segment: seg.id, kind: 'segment' };
        Object.assign(seg, readConn(s));
        for (const c of XML().kids(s)) {
          if (c.localName === 'CenterLine') seg.items.push({ type: 'line', pts: readLine(c) });
          else if (c.localName === 'PipingComponent' || c.localName === 'PipeConnectorSymbol' || c.localName === 'PropertyBreak') {
            const o = visitEl(c, holder);
            if (o) seg.items.push({ type: 'comp', id: o.id });
          } else if (c.localName !== 'Connection' && c.localName !== 'GenericAttributes') visitEl(c, holder);
        }
        segments.push(seg);
      }
    }
    function readSignal(n, parent) {
      const a = readAttrs(n);
      const line = XML().kid(n, 'CenterLine');
      signals.push(Object.assign({
        id: n.getAttribute('ID') || PID.uid('sig'), el: n.localName, cls: n.getAttribute('ComponentClass') || n.localName,
        pts: line ? readLine(line) : [], attrs: a.dexpi, ext: a.extra, line: a.extra.Line ? parseJSON(a.extra.Line) : null, owner: parent ? parent.id : null,
      }, readConn(n)));
    }
    function readText(n) {
      const a = readAttrs(n);
      const item = a.extra.Item ? parseJSON(a.extra.Item) : null;
      const pos = readPos(n, conv);
      texts.push({ id: n.getAttribute('ID') || PID.uid('t'), text: n.getAttribute('String') || '', height: +n.getAttribute('Height') || 3, pos, item, angle: +n.getAttribute('TextAngle') || 0 });
    }
    visit(root, null);

    // resolve a connection reference -> {obj, nodeIndex}
    const resolve = ref => {
      if (!ref || !ref.id) return null;
      let id = ref.id, node = ref.node;
      if (nodeIndex.has(id)) { const ni = nodeIndex.get(id); id = ni.owner; if (node === null || node === undefined) node = ni.index; }
      if (alias.has(id)) id = alias.get(id);
      const o = objects.get(id);
      if (o) return { obj: o, node: node === null || node === undefined ? null : node };
      const seg = segments.find(s => s.id === id);
      if (seg) return { segment: seg, node };
      const sg = signals.find(s => s.id === id);
      if (sg) return { signal: sg, node };
      return { missing: id };
    };
    let missing = 0;
    for (const s of segments.concat(signals)) {
      s.fromRef = resolve(s.from);
      s.toRef = resolve(s.to);
      if (s.fromRef && s.fromRef.missing) missing++;
      if (s.toRef && s.toRef.missing) missing++;
    }
    if (missing) warnings.push(`${missing} connection(s) refer to objects that are not in the file.`);
    // direction of off-page connectors: a segment that starts at one brings flow in, one that ends at it takes flow out
    for (const sg of segments) {
      const comps = sg.items.filter(i => i.type === 'comp').map(i => objects.get(i.id)).filter(Boolean);
      const head = sg.fromRef && sg.fromRef.obj ? sg.fromRef.obj : (sg.items[0] && sg.items[0].type === 'comp' ? comps[0] : null);
      const tail = sg.toRef && sg.toRef.obj ? sg.toRef.obj : (sg.items.length && sg.items[sg.items.length - 1].type === 'comp' ? comps[comps.length - 1] : null);
      if (head && head.kind === 'connector' && !head.dir) head.dir = 'in';
      if (tail && tail.kind === 'connector' && !tail.dir) tail.dir = 'out';
    }

    const count = kind => Array.from(objects.values()).filter(o => o.kind === kind).length;
    const located = Array.from(objects.values()).filter(o => o.kind !== 'nozzle' && o.kind !== 'tee');
    const withPos = located.filter(o => o.pos).length;
    const lines = segments.filter(s => s.items.some(i => i.type === 'line' && i.pts.length >= 2)).length;
    const geometryQuality = located.length ? (withPos / located.length) * (segments.length ? lines / segments.length : 1) : 0;
    const tb = drawingAttrs.dexpi;
    const model = {
      origin, schema, native, units, unitMM, k, H, sheet, settings: settingsExt, customSymbols,
      titleBlock: sheetExt ? null : {
        drawingNo: tb.drawingnumber || (drawingEl && drawingEl.getAttribute('Name')) || '', title: tb.drawingname || (drawingEl && drawingEl.getAttribute('Title')) || '',
        subtitle: tb.drawingsubtitle || '', rev: tb.revisionnumber || '', date: tb.revisiondate || '', sheetNo: tb.sheetnumber || '', drawnBy: tb.creatorname || '',
        checkedBy: tb.checkername || '', approvedBy: tb.approvername || '',
      },
      // project name: the specific part of the title block (subtitle / drawing number) before the generic drawing title
      name: (sheetExt && sheetExt.titleBlock && (sheetExt.titleBlock.project || [sheetExt.titleBlock.drawingNo, sheetExt.titleBlock.subtitle].filter(Boolean).join(' ') || sheetExt.titleBlock.title))
        || [tb.drawingnumber || '', tb.drawingsubtitle || ''].filter(Boolean).join(' ') || tb.drawingname || (drawingEl && (drawingEl.getAttribute('Title') || drawingEl.getAttribute('Name'))) || '',
      objects, systems, segments, signals, loops, texts, annotations, resolve,
      hasGeometry: withPos > 0, geometryQuality,
      stats: {
        equipment: count('equipment'), nozzles: count('nozzle'), pipingComponents: count('piping'), connectors: count('connector'), instruments: count('instrument'),
        segments: segments.length, systems: systems.length, signals: signals.length, loops: loops.length, texts: texts.length, tees: count('tee'),
      },
      warnings,
    };
    return model;
  }

  /* ================================================================================================================
   * Model -> drawing
   * ============================================================================================================== */

  const PORT_TOL = 0.75;

  function toDoc(model, opts = {}) {
    const layout = opts.layout === 'autodraw' ? 'autodraw' : 'file';
    return layout === 'autodraw' ? viaAutoDraw(model) : fromGeometry(model);
  }

  /** Symbol id + instance fields for a DEXPI object. */
  function componentFor(o, model) {
    const base = o.item ? PID.clone(o.item) : {};
    let symbol = (o.ext && o.ext.Symbol) || base.symbol;
    if (!symbol || (!PID.Symbols.has(symbol) && !model.customSymbols[symbol])) {
      if (o.kind === 'instrument') {
        const loc = String(o.attrs.location || '').toLowerCase();
        const fn = instFn(o);
        symbol = PID.AutoDraw && PID.AutoDraw.instrumentSymbol ? safeCall(() => PID.AutoDraw.instrumentSymbol(fn, /control|central|dcs|distributed/.test(loc) ? (/distributed|dcs/.test(loc) ? 'dcs' : 'panel') : /local/.test(loc) ? 'local' : 'field'), null) : null;
        if (!symbol || !PID.Symbols.has(symbol)) symbol = /distributed|dcs/.test(loc) ? 'inst.dcs' : /central|control/.test(loc) ? 'inst.panel' : 'inst.field';
      } else symbol = symbolFor(o.cls, o.kind === 'equipment' ? 'equipment' : o.kind === 'connector' ? 'connector' : 'piping', { dir: o.dir, name: o.name });
    }
    const c = PID.Model.component(symbol, o.pos ? o.pos.x : 0, o.pos ? o.pos.y : 0, {});
    delete base.symbol;
    Object.assign(c, base);
    c.id = o.id;
    c.symbol = symbol;
    if (o.pos) {
      c.x = o.pos.x; c.y = o.pos.y;
      if (!o.item) { c.rot = o.pos.rot; c.flipX = o.pos.flipX; c.flipY = o.pos.flipY; c.scale = o.pos.scale; }
    }
    if (o.kind === 'instrument') {
      const fn = instFn(o), loop = instLoop(o);
      c.props = Object.assign({}, c.props, { fn: fn || (c.props && c.props.fn) || 'I', loop: loop || (c.props && c.props.loop) || '' });
    } else if (o.tag && !(base && base.tag)) c.tag = o.tag;
    if (!o.item) {
      if (o.kind === 'equipment' && o.attrs.equipmentdescription) c.props = Object.assign({}, c.props, { service: o.attrs.equipmentdescription });
      if (o.kind === 'connector') {
        const t = o.attrs.pipeoffpageconnectorreference || o.name || o.tag;
        const def = PID.Symbols.get(symbol);
        const keys = new Set(((def && def.fields) || []).map(f => f.key));
        // off-page connectors show stream + reference rows, flags one text
        if (keys.has('stream')) c.props = Object.assign({}, c.props, { stream: t || '', ref: o.attrs.drawingreference || '' });
        else if (t) c.props = Object.assign({}, c.props, { text: t });
      }
      if (o.attrs.nominaldiameterrepresentation) c.props = Object.assign({}, c.props, { size: o.attrs.nominaldiameterrepresentation });
    }
    return c;
  }
  const safeCall = (fn, d) => { try { return fn(); } catch (e) { return d; } };
  const instFn = o => String((o.attrs.processinstrumentationfunctioncategory || '') + (o.attrs.processinstrumentationfunctions || '')).toUpperCase() ||
    (/^([A-Z]+)-?\d/i.exec(o.tag || '') || [])[1] || '';
  const instLoop = o => String(o.attrs.processinstrumentationfunctionnumber || (/(\d+[A-Z]?)$/i.exec(o.tag || '') || [])[1] || '');

  function fromGeometry(model) {
    const warnings = [];
    const json = PID.Model.defaultDoc();
    if (model.sheet) Object.assign(json.sheet, PID.clone(model.sheet));
    if (model.titleBlock) json.sheet.titleBlock = Object.assign(json.sheet.titleBlock, Object.fromEntries(Object.entries(model.titleBlock).filter(([, v]) => v)));
    if (model.settings) Object.assign(json.settings, PID.clone(model.settings));
    json.customSymbols = PID.clone(model.customSymbols || {});
    // let the silent doc resolve custom symbols while we compute ports
    const defOf = id => PID.Symbols.get(id) || json.customSymbols[id] || PID.Symbols.missing(id);

    const items = [];
    const comps = new Map(); // object id -> component item
    for (const o of model.objects.values()) {
      if (o.kind === 'nozzle' || o.kind === 'tee') continue;
      if (o.kind === 'label' && o.item) { const c = componentFor(o, model); items.push(c); comps.set(o.id, c); continue; }
      if (!o.pos) { warnings.push(`${o.tag || o.cls}: no position — placed at the sheet origin`); }
      const c = componentFor(o, model);
      items.push(c);
      comps.set(o.id, c);
    }
    const portsOf = c => PID.Symbols.portsWorld(c, defOf(c.symbol));
    // object + node -> {item, port}
    const endFor = (ref, pt, prefer) => {
      if (!ref) return null;
      if (ref.obj) {
        let o = ref.obj;
        let portId = null;
        if (o.kind === 'nozzle') {
          portId = (o.ext && o.ext.Port) || null;
          const owner = o.parent && model.objects.get(o.parent);
          if (!owner || !comps.has(owner.id)) return null;
          const c = comps.get(owner.id);
          const ports = portsOf(c);
          if (!portId || !ports.some(p => p.id === portId)) {
            const at = o.pos || (pt ? { x: pt[0], y: pt[1] } : null);
            portId = nearestPort(ports, at, prefer, o.name) || (ports[0] && ports[0].id);
          }
          return { item: c.id, port: portId };
        }
        if (o.kind === 'tee') return { tee: o };
        const c = comps.get(o.id);
        if (!c) return null;
        const ports = portsOf(c);
        const nd = ref.node !== null && ref.node !== undefined ? o.nodes.find(n => n.index === ref.node) : null;
        if (nd && nd.name && ports.some(p => p.id === nd.name)) portId = nd.name;
        if (!portId && pt) portId = nearestPort(ports, { x: pt[0], y: pt[1] }, prefer);
        if (!portId && nd && ref.node >= 1 && ports[ref.node - 1]) portId = ports[ref.node - 1].id;
        if (!portId && ports.length) portId = ports[0].id;
        return portId ? { item: c.id, port: portId } : null;
      }
      return null;
    };

    // ---------- process lines
    const pipes = [];
    const teeHosts = new Map(); // tee object id -> host pipe item id
    const pendingTee = [];      // {pipe, end, tee}
    let lineN = 0;
    for (const seg of model.segments) {
      const sysAttrs = (model.systems.find(s => s.id === seg.system) || { attrs: {} }).attrs;
      const segLineNo = seg.attrs.linenumber || seg.tag || sysAttrs.linenumber || '';
      const defProps = {
        size: seg.attrs.nominaldiameterrepresentation || sysAttrs.nominaldiameterrepresentation || '',
        spec: seg.attrs.pipingclasscode || sysAttrs.pipingclasscode || '',
        fluid: seg.attrs.fluidcode || sysAttrs.fluidcode || '',
        insulation: seg.attrs.insulationtype || sysAttrs.insulationtype || '',
      };
      // group: lines merged across virtual / real tees; components split pieces
      const groups = []; // [{pts, before: itemRef|null, after: itemRef|null, tees: [teeObj]}]
      let cur = null, prevComp = null;
      const flush = nextComp => { if (cur) { cur.after = nextComp; groups.push(cur); cur = null; } };
      for (const it of seg.items) {
        if (it.type === 'line') {
          if (it.pts.length < 2) continue;
          if (!cur) cur = { pts: it.pts.map(p => p.slice()), before: prevComp, after: null, tees: [] };
          else cur.pts = cur.pts.concat(it.pts.slice(samePt(cur.pts[cur.pts.length - 1], it.pts[0]) ? 1 : 0));
        } else {
          const o = model.objects.get(it.id);
          if (!o) continue;
          if (o.kind === 'tee') { if (cur) cur.tees.push(o); else pendingTee.push({ orphanTee: o }); continue; }
          flush(o);
          prevComp = o;
        }
      }
      flush(null);
      groups.forEach((g, gi) => {
        lineN++;
        const pe = (seg.pieces && seg.pieces[gi]) || null;
        const p = PID.Model.pipe(g.pts, pe && pe.lineType ? pe.lineType : 'process', {});
        p.id = pe && pe.id ? pe.id : `${xmlId(seg.id)}_L${gi + 1}`;
        if (pe) {
          if (pe.z !== undefined) p.z = pe.z;
          for (const k of ['arrow', 'lineNo', 'showLabel', 'labelPos', 'color', 'width', 'locked']) if (pe[k] !== undefined) p[k] = pe[k];
          p.props = Object.assign({}, p.props, pe.props || {});
        } else {
          p.lineNo = segLineNo;
          p.props = Object.assign({}, p.props, Object.fromEntries(Object.entries(defProps).filter(([, v]) => v)));
        }
        // ends: first group starts at seg.from (unless a component precedes it), last ends at seg.to
        const startRef = g.before ? { obj: g.before, node: null } : (gi === 0 ? seg.fromRef : null);
        const endRef = g.after ? { obj: g.after, node: null } : (gi === groups.length - 1 ? seg.toRef : null);
        // connection node indices from the segment when it names the same object
        const fixNode = (ref, segRef) => (ref && segRef && segRef.obj && ref.obj === segRef.obj ? segRef : ref);
        const sRef = fixNode(startRef, seg.fromRef), eRef = fixNode(endRef, seg.toRef);
        const a = endFor(sRef, g.pts[0], 'out'), b = endFor(eRef, g.pts[g.pts.length - 1], 'in');
        if (a && a.tee) pendingTee.push({ pipe: p, end: 'from', tee: a.tee }); else p.from = a && a.item ? a : null;
        if (b && b.tee) pendingTee.push({ pipe: p, end: 'to', tee: b.tee }); else p.to = b && b.item ? b : null;
        for (const t of g.tees) teeHosts.set(t.id, p.id);
        if (pe && pe.rev) {
          p.points = p.points.slice().reverse();
          const f = p.from; p.from = p.to; p.to = f;
          for (const t of pendingTee) if (t.pipe === p) t.end = t.end === 'from' ? 'to' : 'from';
        }
        pipes.push(p);
      });
    }
    // tees: a pipe end on a tee joins the host pipe the tee sits in (or the first pipe that reaches the tee)
    for (const t of pendingTee) {
      if (!t.pipe) continue;
      let host = teeHosts.get(t.tee.id);
      if (!host) {
        const other = pendingTee.find(x => x !== t && x.pipe && x.tee === t.tee && x.pipe !== t.pipe);
        if (other && !teeHosts.has(t.tee.id)) { teeHosts.set(t.tee.id, other.pipe.id); host = other.pipe.id; if (other.pipe === t.pipe) host = null; }
        if (host === t.pipe.id) host = null;
      }
      t.pipe[t.end] = host ? { item: host, port: 'tee' } : null;
      if (host) {
        // put the branch end exactly on the host line
        const hp = pipes.find(p => p.id === host);
        const idx = t.end === 'from' ? 0 : t.pipe.points.length - 1;
        if (hp) { const pr = projectOnto(hp.points, t.pipe.points[idx]); t.pipe.points[idx] = [pr.x, pr.y]; }
      }
    }

    // ---------- signal lines
    for (const s of model.signals) {
      if (s.pts.length < 2) continue;
      const le = s.line || {};
      const lt = le.lineType || (s.el === 'MeasuringLineFunction' ? 'connection' : SIGNAL_TYPE_BACK[String(s.attrs.signalconveyingtype || '').toLowerCase()] || 'electric');
      const p = PID.Model.pipe(s.pts.map(q => q.slice()), lt, {});
      p.id = le.id || s.id;
      for (const k of ['arrow', 'lineNo', 'showLabel', 'labelPos', 'color', 'width', 'locked', 'z']) if (le[k] !== undefined) p[k] = le[k];
      if (le.props) p.props = Object.assign({}, p.props, le.props);
      const isProcess = pp => !(PID.LineTypes[pp.lineType] && PID.LineTypes[pp.lineType].group === 'signal');
      const end = (ref, pt, teeHost) => {
        // the original host piece (P&ID Designer files) when it came back with the same id
        if (teeHost && pipes.some(pp => pp.id === teeHost)) return { item: teeHost, port: 'tee' };
        if (!ref && !teeHost) return null;
        if (!ref || ref.segment) {
          // onto a process line: tee onto the nearest piece of that segment
          let best = null;
          for (const pp of pipes) {
            if (!pp.id || !isProcess(pp)) continue;
            const pr = projectOnto(pp.points, pt);
            if (!best || pr.d < best.d) best = { id: pp.id, d: pr.d };
          }
          return best ? { item: best.id, port: 'tee' } : null;
        }
        if (ref.signal) return { item: (ref.signal.line && ref.signal.line.id) || ref.signal.id, port: 'tee' };
        const r = endFor(ref, pt, 'sig');
        return r && r.item ? r : null;
      };
      p.from = end(s.fromRef, s.pts[0], s.ext.FromTee);
      p.to = end(s.toRef, s.pts[s.pts.length - 1], s.ext.ToTee);
      pipes.push(p);
    }

    // ---------- texts and annotations
    const texts = [];
    for (const t of model.texts) {
      if (t.item) { const it = PID.clone(t.item); it.id = t.id; it.type = 'text'; texts.push(it); continue; }
      if (!t.pos || !t.text) continue;
      const it = PID.Model.text(t.pos.x, t.pos.y, t.text);
      it.size = Math.max(6, Math.round(t.height * model.k));
      it.rot = -t.angle || 0;
      texts.push(it);
    }
    const annotations = (model.annotations || []).map(a => PID.clone(a));

    // pipe ends land exactly on their ports (no-op for files written by this app)
    const byId = new Map(items.map(c => [c.id, c]));
    for (const p of pipes) {
      for (const endName of ['from', 'to']) {
        const e = p[endName];
        if (!e || e.port === 'tee') continue;
        const c = byId.get(e.item);
        if (!c) { p[endName] = null; continue; }
        const port = portsOf(c).find(q => q.id === e.port);
        if (!port) continue;
        snapEnd(p, endName, port);
      }
    }
    const all = [].concat(annotations.filter(a => a.type === 'shape'), pipes, items, texts, annotations.filter(a => a.type !== 'shape'));
    // original z-order when the file carries it (P&ID Designer attributes), else the default stacking above
    const order = all.map((it, i) => ({ it, i, z: isFinite(+it.z) && it.z !== null ? +it.z : Infinity }));
    order.sort((a, b) => (a.z - b.z) || (a.i - b.i));
    json.items = order.map(o => { delete o.it.z; return o.it; });
    const d = new PID.Doc(json, { silent: true });
    const out = d.toJSON();
    out.customSymbols = Object.assign({}, json.customSymbols, out.customSymbols);
    return {
      doc: out, layout: 'file', warnings: warnings.concat(model.warnings),
      stats: { components: items.length, pipes: pipes.length, texts: texts.length },
    };
  }

  const samePt = (a, b) => a && b && Math.abs(a[0] - b[0]) < 1e-3 && Math.abs(a[1] - b[1]) < 1e-3;
  function nearestPort(ports, at, prefer, name) {
    if (name && ports.some(p => p.id === name)) return name;
    if (!ports.length) return null;
    let list = ports;
    if (prefer === 'sig') { const s = ports.filter(p => p.kind === 'signal'); if (s.length) list = s; }
    else { const s = ports.filter(p => p.kind !== 'signal'); if (s.length) list = s; }
    if (!at) return list[0].id;
    let best = null;
    for (const p of list) { const dd = Math.hypot(p.x - at.x, p.y - at.y); if (!best || dd < best.d) best = { id: p.id, d: dd }; }
    return best.id;
  }
  /** Move a pipe end onto a port; keep the line orthogonal with an extra bend when needed. */
  function snapEnd(p, endName, port) {
    const pts = p.points;
    const i = endName === 'from' ? 0 : pts.length - 1;
    const j = endName === 'from' ? 1 : pts.length - 2;
    const cur = pts[i];
    if (Math.hypot(cur[0] - port.x, cur[1] - port.y) < PORT_TOL * 0.01) { pts[i] = [port.x, port.y]; return; }
    const nb = pts[j];
    const wasH = Math.abs(nb[1] - cur[1]) < 1e-6, wasV = Math.abs(nb[0] - cur[0]) < 1e-6;
    pts[i] = [port.x, port.y];
    if (wasH && Math.abs(nb[1] - port.y) > 1e-6) {
      const mid = [nb[0], port.y];
      if (endName === 'from') pts.splice(1, 0, mid); else pts.splice(pts.length - 1, 0, mid);
    } else if (wasV && Math.abs(nb[0] - port.x) > 1e-6) {
      const mid = [port.x, nb[1]];
      if (endName === 'from') pts.splice(1, 0, mid); else pts.splice(pts.length - 1, 0, mid);
    }
  }

  /* ---------- topology for AutoDraw (no coordinates) */
  function topology(model) {
    const eqRef = new Map(); // object id -> ref
    const equipment = [];
    const used = new Set();
    const refOf = o => {
      if (eqRef.has(o.id)) return eqRef.get(o.id);
      let r = o.tag || (o.item && o.item.tag) || o.name || o.cls;
      let n = 2;
      const base = r;
      while (used.has(r)) r = `${base}-${n++}`;
      used.add(r);
      eqRef.set(o.id, r);
      return r;
    };
    for (const o of model.objects.values()) {
      if (o.kind !== 'equipment' || o.parent) continue;
      const sym = (o.ext && o.ext.Symbol) || null;
      equipment.push({
        ref: refOf(o), kind: sym && PID.Symbols.has(sym) ? sym : (symbolFor(o.cls, 'equipment', { name: o.name }) || decamel(o.cls)),
        name: o.attrs.equipmentdescription || (o.item && o.item.desc) || undefined,
        props: o.item && o.item.props ? o.item.props : undefined,
      });
    }
    const endpoint = ref => {
      if (!ref || !ref.obj) return null;
      const o = ref.obj;
      if (o.kind === 'nozzle') {
        const owner = o.parent && model.objects.get(o.parent);
        if (!owner || !eqRef.has(owner.id)) return null;
        const port = (o.ext && o.ext.Port) || null;
        return port ? { ref: eqRef.get(owner.id), port } : eqRef.get(owner.id);
      }
      if (o.kind === 'equipment' && eqRef.has(o.id)) return eqRef.get(o.id);
      return null;
    };
    const lines = [], offPage = [];
    const lineNoOf = new Map();
    const offLine = new Map(); // line number of a line that only reaches an off-page connector -> its equipment ref
    let gen = 0;
    const kindOf = o => {
      const sym = (o.ext && o.ext.Symbol) || null;
      return sym && PID.Symbols.has(sym) ? sym : symbolFor(o.cls, 'piping', { name: o.name });
    };
    // where does a segment really start / end (following tees to the host's equipment)
    const segEnds = new Map();
    for (const seg of model.segments) {
      const inline = [];
      let teeIn = null;
      for (const it of seg.items) {
        if (it.type !== 'comp') continue;
        const o = model.objects.get(it.id);
        if (!o) continue;
        if (o.kind === 'piping') inline.push({ kind: kindOf(o), tag: o.tag || undefined });
        if (o.kind === 'tee') teeIn = o;
      }
      void teeIn;
      const sys = model.systems.find(s => s.id === seg.system) || { attrs: {} };
      let lineNo = seg.attrs.linenumber || seg.tag || sys.attrs.linenumber || '';
      if (!lineNo) lineNo = `L-${++gen}`;
      lineNoOf.set(seg.id, lineNo);
      segEnds.set(seg.id, { from: endpoint(seg.fromRef), to: endpoint(seg.toRef), inline, lineNo, seg, sys });
    }
    const teeSegment = ref => (ref && ref.obj && ref.obj.kind === 'tee' ? ref.obj.segment : null);
    for (const [segId, e] of segEnds) {
      let from = e.from, to = e.to;
      // a branch from a tee starts at the same nozzle as its host line (AutoDraw turns shared nozzles into tees)
      if (!from && teeSegment(e.seg.fromRef)) { const h = segEnds.get(teeSegment(e.seg.fromRef)); if (h) from = h.from || h.to; }
      if (!to && teeSegment(e.seg.toRef)) { const h = segEnds.get(teeSegment(e.seg.toRef)); if (h) to = h.to || h.from; }
      const connText = ref => {
        if (!ref || !ref.obj || ref.obj.kind !== 'connector') return null;
        const o = ref.obj;
        return (o.item && o.item.props && (o.item.props.text || o.item.props.label)) || o.attrs.pipeoffpageconnectorreference || o.name || o.tag || e.lineNo;
      };
      const first = e.seg.items.find(i => i.type === 'comp');
      const last = e.seg.items.slice().reverse().find(i => i.type === 'comp');
      const startConn = connText(e.seg.fromRef) || (first && model.objects.get(first.id) && model.objects.get(first.id).kind === 'connector' ? connText({ obj: model.objects.get(first.id) }) : null);
      const endConn = connText(e.seg.toRef) || (last && model.objects.get(last.id) && model.objects.get(last.id).kind === 'connector' ? connText({ obj: model.objects.get(last.id) }) : null);
      const inline = e.inline.filter(x => !/^conn\./.test(x.kind));
      const extra = { fluid: e.seg.attrs.fluidcode || e.sys.attrs.fluidcode || undefined, size: e.seg.attrs.nominaldiameterrepresentation || e.sys.attrs.nominaldiameterrepresentation || undefined, lineNo: e.lineNo };
      if (from && to) lines.push(Object.assign({ from, to, inline }, extra));
      else if (from || to) {
        const eq = from || to;
        offLine.set(e.lineNo, typeof eq === 'string' ? eq : eq.ref);
        offPage.push(Object.assign({ text: (from ? endConn : startConn) || e.lineNo, dir: from ? 'out' : 'in' }, from ? { from } : { to }, inline.length ? { inline } : {}));
      }
      void segId;
    }
    // instruments
    const instruments = [];
    const tagOfObj = o => o.tag || (o.item && o.item.tag) || '';
    for (const o of model.objects.values()) {
      if (o.kind !== 'instrument') continue;
      const fn = instFn(o);
      if (!fn) continue;
      const assoc = Array.from((o.assoc || [])).concat([]);
      void assoc;
      let on = null;
      // association element "is logically located at"
      const meas = model.signals.find(s => (s.el === 'MeasuringLineFunction') && ((s.fromRef && s.fromRef.obj === o) || (s.toRef && s.toRef.obj === o)));
      if (meas) {
        const other = meas.fromRef && meas.fromRef.obj === o ? meas.toRef : meas.fromRef;
        if (other && other.obj && eqRef.has(other.obj.id)) on = eqRef.get(other.obj.id);
        else if (other && other.obj && other.obj.kind === 'nozzle' && other.obj.parent && eqRef.has(other.obj.parent)) on = eqRef.get(other.obj.parent);
        else if (other && other.segment) on = lineNoOf.get(other.segment.id);
      }
      if (!on && o.locatedAt) {
        const t = model.objects.get(o.locatedAt);
        if (t && eqRef.has(t.id)) on = eqRef.get(t.id);
        const sg = model.segments.find(s => s.id === o.locatedAt);
        if (sg) on = lineNoOf.get(sg.id);
      }
      let controls;
      for (const s of model.signals) {
        if (!(s.fromRef && s.fromRef.obj === o)) continue;
        const t = s.toRef && s.toRef.obj;
        if (t && t.kind === 'piping' && tagOfObj(t)) { controls = tagOfObj(t); break; }
      }
      const loc = String(o.attrs.location || '').toLowerCase();
      if (on && offLine.has(on)) on = offLine.get(on); // AutoDraw knows connector lines by their equipment only
      instruments.push({ fn, loop: instLoop(o) || undefined, on: on || (equipment[0] && equipment[0].ref), loc: /distributed|dcs/.test(loc) ? 'dcs' : /central|control/.test(loc) ? 'panel' : 'field', controls });
    }
    const tb = model.titleBlock || (model.sheet && model.sheet.titleBlock) || {};
    return { title: tb.title || model.name || 'DEXPI import', equipment, lines, instruments: instruments.filter(i => i.on), offPage };
  }

  function viaAutoDraw(model) {
    const AD = PID.AutoDraw;
    if (!AD || typeof AD.layout !== 'function') return Object.assign(fromGeometry(model), { warnings: ['AutoDraw is not available — the file geometry was used.'] });
    const topo = topology(model);
    if (!topo.equipment.length) {
      const r = fromGeometry(model);
      r.warnings.unshift('No equipment found for an automatic layout — the file geometry was used.');
      return r;
    }
    const lay = AD.layout(topo, { mode: 'replace' });
    if (!lay || !lay.ok || !Array.isArray(lay.items)) {
      const r = fromGeometry(model);
      r.warnings.unshift(`Automatic layout failed (${(lay && lay.errors && lay.errors.join('; ')) || 'unknown'}) — the file geometry was used.`);
      return r;
    }
    const json = PID.Model.defaultDoc();
    Object.assign(json.sheet, lay.sheet || {});
    const tb = model.titleBlock || (model.sheet && model.sheet.titleBlock) || null;
    if (tb) json.sheet.titleBlock = Object.assign(json.sheet.titleBlock, Object.fromEntries(Object.entries(tb).filter(([, v]) => v)));
    if (Array.isArray(lay.notes) && lay.notes.length) json.sheet.notes = lay.notes.slice();
    json.items = lay.items;
    json.customSymbols = PID.clone(model.customSymbols || {});
    const d = new PID.Doc(json, { silent: true });
    return {
      doc: d.toJSON(), layout: 'autodraw', topology: topo,
      warnings: [].concat(model.warnings, lay.warnings || []),
      stats: { components: d.components().length, pipes: d.pipes().length, texts: 0 },
    };
  }

  PID.Exchange = PID.Exchange || {};
  PID.Exchange.DEXPI = { build, parse, toDoc, topology, classOf, symbolFor, CLASS_RULES, _analyse: analyse, _projectOnto: projectOnto, _splitAt: splitAt };
})(window.PID);
