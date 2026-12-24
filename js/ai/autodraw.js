/* P&ID Designer — automatic P&ID drawing from a process topology (PID.AutoDraw).
 *
 * Input: the "topology" JSON produced by the offline rule parser (PID.AIRules) or by Claude (PID.AIClaude):
 *   { title?, equipment: [{ref, kind, name?, service?, props?}],
 *     lines: [{from, to, lineType?, fluid?, size?, lineNo?, inline?: [{kind, tag?, props?}]}],
 *     instruments: [{fn, loop?, on, loc?, controls?}],
 *     offPage?: [{text, ref, dir:'in'|'out', to|from}], notes?: [string] }
 *
 * API
 *   resolveSymbol(kindOrId)              -> registered symbol id | null (kinds, synonyms, exact ids)
 *   validate(topology, {existingDoc})    -> {ok, errors, warnings}
 *   layout(topology, {mode, origin, existingDoc}) -> {ok, items, updates, sheet, report, errors, warnings}
 *   apply(topology, {mode:'replace'|'append'}) -> result of layout + {applied, ids}; ONE commit ('AI: draw <title>')
 *
 * Layout: equipment is layered by process flow (left to right, recycles broken), ports are chosen by role and
 * direction, vertical positions align connected nozzles (pumps sit below their suction vessels), pipes are routed
 * with PID.Route (orthogonal, obstacle-aware, overlap-avoiding), shared nozzles become tees, in-line items are
 * placed on straight runs of their line (the line is split like PID.Pipes.insertInline), instruments are placed as
 * bubbles near what they measure with process-connection and signal lines, and the drawing is fitted into the
 * sheet frame clear of the title block / legend (the sheet grows when needed).
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const G = PID.Geom;
  const GRID = 10;
  const STUB = 20;
  const DIRV = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
  const OPP = { N: 'S', S: 'N', E: 'W', W: 'E' };
  const snap = v => Math.round(v / GRID) * GRID;
  const str = v => (v === null || v === undefined ? '' : String(v));
  const up = v => str(v).toUpperCase();
  const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
  const arr = v => (Array.isArray(v) ? v : v === null || v === undefined || v === '' ? [] : [v]);
  const sign = v => (v > 0 ? 1 : v < 0 ? -1 : 0);
  const clean = v => Math.round(v * 1000) / 1000;
  const isH = d => d === 'E' || d === 'W';
  const isV = d => d === 'N' || d === 'S';
  const boxOf = (x, y, w, h) => ({ x, y, w, h });
  const grow = (b, m) => ({ x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m });
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const inside = (a, r) => a.x >= r.x - 0.5 && a.y >= r.y - 0.5 && a.x + a.w <= r.x + r.w + 0.5 && a.y + a.h <= r.y + r.h + 0.5;
  const unionBox = (a, b) => (!a ? b : !b ? a : G.unionBox(a, b));

  /** 'heatExchanger' / 'Heat-Exchanger' / 'heat_exchanger' -> 'heat exchanger'. */
  function norm(s) {
    return str(s).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }

  /* ================================================================================================================
   * Symbol resolution: kinds, synonyms and exact ids -> registered symbol ids
   * ============================================================================================================== */

  // phrase|phrase|...  ->  symbol id   (phrases are matched after norm(): lower case, single spaces)
  const SYN_LIST = [
    // vessels & tanks
    ['tank|storage tank|cone roof tank|coneroof tank|atmospheric tank|feed tank|product tank|day tank|holding tank|' +
      'rundown tank|run down tank|surge tank|intermediate tank|raw material tank|solvent tank|water tank|chemical tank', 'tank.coneroof'],
    ['open tank|sump|pit|basin|pond|open top tank|collection tank', 'tank.open'],
    ['dome roof tank|domeroof tank', 'tank.domeroof'],
    ['floating roof tank|floatingroof tank', 'tank.floatingroof'],
    ['vessel|vertical vessel|pressure vessel|receiver|buffer vessel|buffer tank|surge vessel|knock out pot|storage vessel|' +
      'process vessel|holding vessel|feed vessel|feed drum|charge vessel', 'vessel.vertical'],
    ['drum|reflux drum|accumulator|reflux accumulator|surge drum|overhead drum|receiver drum|flash tank|distillate drum', 'vessel.drum'],
    ['horizontal vessel|horizontal drum|horizontal tank|bullet|bullet tank', 'vessel.horizontal'],
    ['sphere|spherical tank|spherical vessel', 'vessel.sphere'],
    ['jacketed vessel|jacketed tank', 'vessel.jacketed'],
    ['gas holder|gasholder', 'vessel.gasholder'],
    ['gas cylinder|cylinder|bottle', 'vessel.cylinder'],
    ['reservoir|reservoir bottle|solvent bottle', 'vessel.reservoir'],
    ['ibc|tote|ibc tote', 'vessel.ibc'],
    ['hopper|bin|feed hopper', 'bin.hopper'],
    ['silo', 'silo'],
    // columns & reactors
    ['column|tower|distillation column|distillation tower|tray column|trayed column|fractionator|fractionation column|' +
      'stripper|stripping column|rectifier|rectifying column|splitter|distillation', 'column.tray'],
    ['packed column|packed tower|absorber|absorption column|absorption tower|packed bed column', 'column.packed'],
    ['generic column', 'column.tower'],
    ['reactor|cstr|stirred tank|stirred tank reactor|stirred reactor|batch reactor|agitated vessel|agitated tank|' +
      'continuous stirred tank reactor|autoclave|reaction vessel', 'reactor.stirred'],
    ['bioreactor|fermenter|fermentor|fermentation tank|fermentation vessel', 'reactor.bioreactor'],
    ['fixed bed reactor|packed bed reactor|catalytic reactor|converter|catalyst bed', 'reactor.fixedbed'],
    ['tubular reactor|pfr|plug flow reactor', 'reactor.tubular'],
    ['fluidized bed reactor|fluidised bed reactor|fluid bed reactor', 'reactor.fluidized'],
    ['mixer|mixing tank|mix tank|blend tank|blending tank|make up tank|makeup tank|preparation tank|dissolver|mixing vessel', 'mixer.tank'],
    ['static mixer|inline mixer', 'mixer.static'],
    ['agitator|stirrer', 'mixer.agitator'],
    // pumps
    ['pump|centrifugal pump|feed pump|transfer pump|reflux pump|product pump|booster pump|charge pump|circulation pump|' +
      'recirculation pump|bottoms pump|water pump|process pump|discharge pump|recycle pump|sump pump', 'pump.centrifugal'],
    ['vertical pump|inline pump|vertical inline pump', 'pump.vertical'],
    ['vacuum pump', 'pump.vacuum'],
    ['gear pump', 'pump.gear'],
    ['screw pump', 'pump.screw'],
    ['reciprocating pump|piston pump|plunger pump', 'pump.reciprocating'],
    ['diaphragm pump|aodd pump|air operated diaphragm pump', 'pump.diaphragm'],
    ['peristaltic pump|hose pump', 'pump.peristaltic'],
    ['progressive cavity pump|mono pump|pc pump', 'pump.progressivecavity'],
    ['submersible pump', 'pump.submersible'],
    ['metering pump|dosing pump|chemical injection pump|injection pump', 'pump.metering'],
    ['lobe pump|rotary lobe pump', 'pump.rotarylobe'],
    ['eductor|jet pump', 'pump.jet'],
    ['hplc pump', 'pump.hplc'],
    // compressors & blowers
    ['compressor|centrifugal compressor|gas compressor|recycle compressor', 'comp.centrifugal'],
    ['reciprocating compressor|piston compressor', 'comp.reciprocating'],
    ['rotary compressor', 'comp.rotary'],
    ['screw compressor', 'comp.screw'],
    ['axial compressor', 'comp.axial'],
    ['liquid ring compressor|liquid ring pump', 'comp.liquidring'],
    ['blower|centrifugal blower|centrifugal fan|air blower', 'fan.centrifugal'],
    ['fan|axial fan', 'fan.axial'],
    ['ejector|steam ejector', 'ejector.steam'],
    // drivers
    ['motor|electric motor', 'driver.motor'],
    ['turbine|steam turbine', 'driver.turbine'],
    ['engine|diesel engine', 'driver.engine'],
    ['gearbox', 'driver.gearbox'],
    // heat transfer
    ['heat exchanger|exchanger|hx|interchanger|economizer|economiser|feed effluent exchanger|process exchanger', 'hx.singlepass'],
    ['shell and tube|shell and tube exchanger|shell and tube heat exchanger|shell tube heat exchanger|shell tube exchanger', 'hx.shelltube'],
    ['u tube exchanger|u tube heat exchanger', 'hx.utube'],
    ['double pipe exchanger|double pipe heat exchanger', 'hx.doublepipe'],
    ['hairpin exchanger|hairpin heat exchanger', 'hx.hairpin'],
    ['plate heat exchanger|plate exchanger|phe|gasketed plate exchanger', 'hx.plate'],
    ['spiral heat exchanger|spiral exchanger', 'hx.spiral'],
    ['heater|preheater|pre heater|feed heater|feed preheater|steam heater|trim heater|warmer|vaporizer|vaporiser', 'hx.heater'],
    ['cooler|product cooler|aftercooler|after cooler|intercooler|trim cooler|chiller|water cooler', 'hx.cooler'],
    ['condenser|overhead condenser|total condenser|partial condenser', 'hx.condenser'],
    ['reboiler|kettle reboiler|kettle|thermosiphon reboiler|thermosyphon reboiler', 'hx.kettle'],
    ['air cooler|fin fan|fin fan cooler|air cooled exchanger|air cooled heat exchanger', 'hx.aircooler'],
    ['electric heater', 'hx.electric'],
    ['coil|heating coil|cooling coil', 'hx.coil'],
    ['heating circulator|thermostat', 'hx.circulator'],
    ['cooling tower|induced draft cooling tower', 'tower.cooling.induced'],
    ['forced draft cooling tower', 'tower.cooling.forced'],
    ['furnace|fired heater|process heater', 'furnace'],
    ['boiler|steam boiler', 'boiler'],
    // separators & filters
    ['separator|gas liquid separator|knockout drum|knock out drum|ko drum|flash drum|flash vessel|two phase separator|' +
      'vapor liquid separator|vapour liquid separator|degasser', 'separator.gasliquid'],
    ['three phase separator|3 phase separator', 'separator.threephase'],
    ['cyclone|hydrocyclone', 'separator.cyclone'],
    ['centrifuge', 'separator.centrifuge'],
    ['decanter|decanter centrifuge', 'separator.decanter'],
    ['filter|inline filter|air filter|sterile filter|sterile air filter|line filter', 'filter.generic'],
    ['bag filter', 'filter.bag'],
    ['cartridge filter', 'filter.cartridge'],
    ['nutsch|nutsche|nutsch filter|anfd|filter dryer|filter drier|agitated nutsch filter dryer', 'filter.anfd'],
    ['rotary drum filter|drum filter|vacuum filter', 'filter.rotarydrum'],
    ['filter press', 'filter.press'],
    ['scrubber|gas scrubber|wet scrubber', 'scrubber'],
    ['dryer|drier|rotary dryer', 'dryer.rotary'],
    ['spray dryer', 'dryer.spray'],
    ['evaporator', 'evaporator'],
    ['crystallizer|crystalliser', 'crystallizer'],
    ['clarifier|thickener|settler|settling tank', 'clarifier'],
    ['screen|vibrating screen|sieve', 'screen.vibrating'],
    // solids handling
    ['conveyor|belt conveyor', 'conveyor.belt'],
    ['screw conveyor|auger', 'conveyor.screw'],
    ['bucket elevator', 'conveyor.bucket'],
    ['rotary valve|rotary feeder|rotary airlock', 'feeder.rotary'],
    ['crusher', 'crusher'],
    ['mill|ball mill|grinder', 'mill.ball'],
    ['weigh scale|scale|load cell', 'scale.weigh'],
    ['truck|tanker|road tanker', 'truck'],
    // valves
    ['gate valve|gate|isolation valve|block valve|hand valve|manual valve|shut off valve|shutoff valve|isolating valve|valve|hv', 'valve.gate'],
    ['globe valve|globe|throttling valve', 'valve.globe'],
    ['ball valve|ball', 'valve.ball'],
    ['butterfly valve|butterfly', 'valve.butterfly'],
    ['plug valve', 'valve.plug'],
    ['needle valve', 'valve.needle'],
    ['diaphragm valve', 'valve.diaphragm'],
    ['pinch valve', 'valve.pinch'],
    ['knife gate valve|knife valve', 'valve.knifegate'],
    ['check valve|non return valve|nonreturn valve|non return|nrv|check', 'valve.check'],
    ['stop check valve', 'valve.stopcheck'],
    ['foot valve', 'valve.foot'],
    ['three way valve|3 way valve|diverter valve', 'valve.threeway'],
    ['four way valve|4 way valve', 'valve.fourway'],
    ['handwheel valve', 'valve.manual'],
    ['float valve', 'valve.float'],
    ['control valve|cv|flow control valve|fcv|level control valve|lcv|pressure control valve|pcv|temperature control valve|tcv|' +
      'modulating valve|throttle valve|fv|lv|pv|tv|av', 'valve.control'],
    ['actuated valve|pneumatic valve|on off valve|shutdown valve|esd valve|xv|sdv|automatic valve', 'valve.pneumatic'],
    ['piston valve|piston actuated valve', 'valve.piston'],
    ['motor operated valve|motorised valve|motorized valve|mov', 'valve.motor'],
    ['solenoid valve|sov|solenoid', 'valve.solenoid'],
    ['hydraulic valve|hydraulic actuated valve', 'valve.hydraulic'],
    ['butterfly control valve', 'valve.butterfly.pneumatic'],
    ['actuated ball valve', 'valve.ball.pneumatic'],
    ['three way control valve|3 way control valve', 'valve.control.threeway'],
    ['relief valve|safety valve|psv|safety relief valve|pressure safety valve', 'relief.psv'],
    ['pressure relief valve|prv', 'relief.prv'],
    ['vacuum relief valve|vacuum breaker', 'relief.vacuum'],
    ['breather valve|pvrv|pressure vacuum valve|pressure vacuum relief valve|conservation vent', 'relief.pvrv'],
    ['rupture disc|rupture disk|bursting disc|burst disc', 'relief.rupture'],
    ['pressure regulator|pressure reducing valve|pressure reducing regulator|reducing valve', 'reg.pressure'],
    ['back pressure regulator|back pressure valve', 'reg.backpressure'],
    ['temperature regulator', 'reg.temperature'],
    ['flow regulator', 'reg.flow'],
    // fittings & meters
    ['reducer|concentric reducer', 'pipe.reducer'],
    ['eccentric reducer', 'pipe.reducer.ecc'],
    ['flange|flanged joint', 'pipe.flange'],
    ['blind flange|blind', 'pipe.flange.blind'],
    ['spectacle blind|spectacle', 'pipe.spectacle'],
    ['cap|pipe cap', 'pipe.cap'],
    ['union', 'pipe.union'],
    ['hose|flexible hose', 'pipe.hose'],
    ['expansion joint|bellows', 'pipe.expansion'],
    ['strainer|y strainer|y type strainer', 'pipe.strainer.y'],
    ['basket strainer', 'pipe.strainer.basket'],
    ['temporary strainer', 'pipe.strainer.temporary'],
    ['steam trap|trap', 'pipe.steamtrap'],
    ['sight glass|sight flow indicator|sightglass', 'pipe.sightglass'],
    ['flame arrestor|flame arrester', 'pipe.flamearrestor'],
    ['silencer', 'pipe.silencer'],
    ['vent', 'pipe.vent'],
    ['drain|drain funnel', 'pipe.drain'],
    ['restriction orifice|ro', 'pipe.restriction'],
    ['spec break', 'pipe.specbreak'],
    ['mixing tee', 'pipe.mixingtee'],
    ['flow meter|flowmeter|magnetic flowmeter|magnetic flow meter|mag meter|magmeter|flow element|fe', 'elem.flow.magnetic'],
    ['turbine meter|turbine flowmeter|turbine flow meter', 'elem.flow.turbine'],
    ['vortex meter|vortex flowmeter|vortex flow meter', 'elem.flow.vortex'],
    ['coriolis meter|coriolis flowmeter|coriolis flow meter|mass flow meter|mass flowmeter', 'elem.flow.coriolis'],
    ['ultrasonic meter|ultrasonic flowmeter|ultrasonic flow meter', 'elem.flow.ultrasonic'],
    ['venturi|venturi tube|venturi meter', 'elem.flow.venturi'],
    ['pitot|pitot tube', 'elem.flow.pitot'],
    ['orifice|orifice plate|orifice meter', 'elem.orifice'],
    ['pd meter|positive displacement meter', 'elem.flow.pd'],
    ['rotameter|variable area meter', 'elem.rotameter'],
    ['thermowell', 'elem.thermowell'],
    ['pressure gauge', 'elem.gauge.pressure'],
    ['temperature gauge|thermometer', 'elem.gauge.temperature'],
    ['level gauge|level glass', 'elem.level.gauge'],
    ['sample point|sample connection|sampling point', 'elem.sample'],
    ['analyzer probe|analyser probe|ph probe|probe', 'elem.analyzer.probe'],
    // connectors
    ['off page connector|off page|offpage connector|offpage', 'conn.offpage.to'],
    ['stream flag|flag', 'conn.flag.right'],
    ['utility connection', 'conn.utility'],
    ['battery limit', 'label.batterylimit'],
  ];

  let SYN = null;
  function synonyms() {
    if (SYN) return SYN;
    SYN = new Map();
    for (const [phrases, id] of SYN_LIST) {
      for (const ph of phrases.split('|')) {
        const k = norm(ph);
        if (k && !SYN.has(k)) SYN.set(k, id);
      }
    }
    return SYN;
  }

  const symbolCache = new Map();

  /** Map an equipment / item kind, a synonym or an exact symbol id to a registered symbol id (null if unknown). */
  function resolveSymbol(kindOrId) {
    const raw = str(kindOrId).trim();
    if (!raw) return null;
    if (PID.Symbols.has(raw)) return raw;
    const lower = raw.toLowerCase();
    const exact = PID.Symbols.all().find(d => d.id.toLowerCase() === lower);
    if (exact) return exact.id;
    const key = norm(raw);
    if (symbolCache.has(key)) return symbolCache.get(key);
    const found = lookupKind(key);
    symbolCache.set(key, found);
    return found;
  }
  function lookupKind(key) {
    const syn = synonyms();
    const ok = id => (id && PID.Symbols.has(id) ? id : null);
    if (syn.has(key)) return ok(syn.get(key));
    const singular = key.replace(/\b(\w+?)(es|s)\b$/, (m, a, b) => (b === 'es' && /(ss|x|ch|sh)$/.test(a) ? a : a + (b === 'es' ? 'e' : '')));
    if (syn.has(singular)) return ok(syn.get(singular));
    const words = singular.split(' ');
    // drop leading qualifiers ('main feed tank' -> 'feed tank' -> 'tank')
    for (let i = 1; i < words.length; i++) {
      const k = words.slice(i).join(' ');
      if (syn.has(k)) return ok(syn.get(k));
    }
    // drop trailing words ('pump p 101' -> 'pump')
    for (let i = words.length - 1; i > 0; i--) {
      const k = words.slice(0, i).join(' ');
      if (syn.has(k)) return ok(syn.get(k));
    }
    // symbol names ('Kettle Reboiler', 'Bag Filter')
    const byName = PID.Symbols.all().find(d => norm(d.name) === key);
    if (byName) return byName.id;
    const hits = PID.Symbols.search(key);
    if (hits && hits.length) {
      const h = hits[0];
      const hay = norm(h.name + ' ' + (h.keywords || []).join(' ') + ' ' + h.id);
      if (words.every(w => hay.indexOf(w) >= 0)) return h.id;
    }
    return null;
  }

  /** Exact kind phrase ('pump', 'the feed tank', 'reactors') -> symbol id, without fuzzy search. */
  function kindExact(text) {
    const k = norm(text).replace(/^(the|a|an)\s+/, '');
    const syn = synonyms();
    if (syn.has(k)) return syn.get(k);
    const s = k.replace(/s$/, '');
    return syn.has(s) ? syn.get(s) : null;
  }

  /** Instrument bubble symbol for function letters + location. */
  function instrumentSymbol(fn, loc) {
    const id = 'inst.p.' + fn;
    if (PID.Symbols.has(id)) return id;
    const byLoc = { field: 'inst.field', panel: 'inst.panel', panelBehind: 'inst.panel.behind', local: 'inst.local',
      dcs: 'inst.dcs', dcsBehind: 'inst.dcs.behind', computer: 'inst.computer', plc: 'inst.plc' };
    return byLoc[loc] && PID.Symbols.has(byLoc[loc]) ? byLoc[loc] : 'inst.field';
  }

  /* ================================================================================================================
   * Port roles
   * ============================================================================================================== */

  // in / out = process side, uin / uout = utility side (jackets, shell / tube of exchangers), gas = vapour outlets
  const PORTS = {
    'tank.coneroof': { in: ['inL', 'topL', 'top', 'inR', 'topR'], out: ['outR', 'bottom', 'outL'], gas: ['top', 'topR'] },
    'tank.open': { in: ['inL', 'top', 'inR'], out: ['outR', 'bottom', 'outL'] },
    'tank.domeroof': { in: ['inL', 'top', 'inR'], out: ['outR', 'bottom', 'outL'], gas: ['top'] },
    'tank.floatingroof': { in: ['inL', 'inR'], out: ['outR', 'bottom', 'outL'] },
    'vessel.vertical': { in: ['inL', 'topL', 'top', 'inR', 'topR'], out: ['outR', 'bottom', 'outL'], gas: ['top', 'topR'] },
    'vessel.horizontal': { in: ['left', 'topL', 'top'], out: ['botR', 'right', 'botL'], gas: ['topR', 'top'] },
    'vessel.drum': { in: ['topL', 'left', 'top'], out: ['bottom', 'right', 'boot'], gas: ['top'] },
    'vessel.sphere': { in: ['left', 'top'], out: ['bottom', 'right'], gas: ['top'] },
    'vessel.jacketed': { in: ['inL', 'topL', 'top', 'inR', 'topR'], out: ['bottom', 'inR'], uin: ['jacketIn'], uout: ['jacketOut'], gas: ['top', 'topR'] },
    'vessel.gasholder': { in: ['inL', 'top'], out: ['outR', 'bottom'] },
    'vessel.reservoir': { in: ['top'], out: ['outR', 'outL', 'bottom'] },
    'vessel.ibc': { in: ['top'], out: ['out'] },
    'vessel.cylinder': { in: [], out: ['out'] },
    'bin.hopper': { in: ['top', 'inL'], out: ['bottom'] },
    'silo': { in: ['top', 'topL', 'inL'], out: ['bottom'] },
    'column.tower': { in: ['feed', 'feedR', 'upL', 'lowL'], out: ['top', 'bottom'], gas: ['top'], reflux: ['reflux'], reboil: ['reboil'] },
    'column.tray': { in: ['feed', 'feedR', 'upL', 'lowL'], out: ['top', 'bottom'], gas: ['top'], reflux: ['reflux'], reboil: ['reboil'] },
    'column.packed': { in: ['feed', 'feedR', 'upL', 'lowL'], out: ['top', 'bottom'], gas: ['top'], reflux: ['reflux'], reboil: ['reboil'] },
    'reactor.stirred': { in: ['inL', 'feed1', 'feed2', 'inR'], out: ['bottom', 'inR'], uin: ['jacketIn'], uout: ['jacketOut'], gas: ['feed2'] },
    'reactor.bioreactor': { in: ['feed', 'air', 'addR'], out: ['harvest', 'offgas'], uin: ['jacketIn'], uout: ['jacketOut'], gas: ['offgas'] },
    'reactor.fixedbed': { in: ['top', 'inL'], out: ['outR', 'bottom'] },
    'reactor.tubular': { in: ['in'], out: ['out'], uin: ['jacketIn'], uout: ['jacketOut'] },
    'reactor.fluidized': { in: ['feed', 'bottom'], out: ['outR', 'top', 'solids'], gas: ['top', 'outR'] },
    'mixer.tank': { in: ['inL', 'topL', 'topR'], out: ['outR', 'bottom'] },
    'separator.gasliquid': { in: ['inL'], out: ['bottom', 'lvlL', 'lvlH'], gas: ['top'] },
    'separator.threephase': { in: ['in'], out: ['oil', 'water'], gas: ['gas', 'top'] },
    'separator.cyclone': { in: ['in'], out: ['bottom'], gas: ['top'] },
    'separator.centrifuge': { in: ['feed'], out: ['liquid', 'solids'] },
    'separator.decanter': { in: ['feed'], out: ['liquid', 'solids'] },
    'filter.bag': { in: ['in'], out: ['out', 'drain'], gas: ['vent'] },
    'filter.cartridge': { in: ['in'], out: ['out', 'drain'], gas: ['vent'] },
    'filter.anfd': { in: ['feed'], out: ['filtrate', 'discharge'], gas: ['vent'] },
    'filter.rotarydrum': { in: ['feed'], out: ['filtrate', 'solids'] },
    'filter.press': { in: ['feed'], out: ['filtrate'] },
    'scrubber': { in: ['gasIn', 'liqIn'], out: ['liqOut'], gas: ['gasOut'] },
    'evaporator': { in: ['feed'], out: ['bottom'], gas: ['vapor'], uin: ['steamIn'], uout: ['cond'] },
    'crystallizer': { in: ['feed'], out: ['bottom', 'circ'], gas: ['vapor'] },
    'clarifier': { in: ['feed'], out: ['overflow', 'underflow'] },
    'dryer.rotary': { in: ['feed', 'gasIn'], out: ['product'], gas: ['gasOut'] },
    'dryer.spray': { in: ['feed', 'air'], out: ['product'], gas: ['exhaust'] },
    'hx.shelltube': { in: ['tubeIn'], out: ['tubeOut'], uin: ['shellIn'], uout: ['shellOut'] },
    'hx.utube': { in: ['tubeIn'], out: ['tubeOut'], uin: ['shellIn'], uout: ['shellOut'] },
    'hx.singlepass': { in: ['tubeIn'], out: ['tubeOut'], uin: ['shellIn'], uout: ['shellOut'] },
    'hx.doublepipe': { in: ['tubeIn'], out: ['tubeOut'], uin: ['shellIn'], uout: ['shellOut'] },
    'hx.hairpin': { in: ['tubeIn'], out: ['tubeOut'], uin: ['shellIn'], uout: ['shellOut'] },
    'hx.heater': { in: ['tubeIn'], out: ['tubeOut'], uin: ['shellIn'], uout: ['shellOut'] },
    'hx.cooler': { in: ['tubeIn'], out: ['tubeOut'], uin: ['shellIn'], uout: ['shellOut'] },
    'hx.condenser': { in: ['shellIn'], out: ['shellOut'], uin: ['tubeIn'], uout: ['tubeOut'] },
    'hx.kettle': { in: ['shellIn'], out: ['shellOut', 'liqOut'], uin: ['tubeIn'], uout: ['tubeOut'], gas: ['shellOut'] },
    'hx.plate': { in: ['hotIn'], out: ['hotOut'], uin: ['coldIn'], uout: ['coldOut'] },
    'hx.spiral': { in: ['hotIn'], out: ['hotOut'], uin: ['coldIn'], uout: ['coldOut'] },
    'hx.aircooler': { in: ['tubeIn'], out: ['tubeOut'] },
    'hx.electric': { in: ['in'], out: ['out'] },
    'furnace': { in: ['in'], out: ['out'], uin: ['fuel'], uout: ['flue'] },
    'boiler': { in: ['feed'], out: ['steam'], uin: ['fuel'], uout: ['blowdown', 'flue'] },
    'tower.cooling.forced': { in: ['in'], out: ['out'] },
    'tower.cooling.induced': { in: ['in'], out: ['out'] },
    'comp.turbinedriven': { in: ['in'], out: ['out'], uin: ['steamIn'], uout: ['steamOut'] },
  };
  const RE_IN = /^(in\d*|inl|inr|feed\d*|feedr|suction|tubein|shellin|hotin|coldin|liqin|gasin|top|topl|topr|left|upl|load|air|addr|steamin|fuel)$/i;
  const RE_OUT = /^(out\d*|outr|outl|bottom|harvest|liqout|liquid|product|tubeout|shellout|hotout|coldout|discharge|gasout|gas|oil|water|underflow|overflow|over|under|filtrate|solids|vapor|offgas|lvll|lvlh|botl|botr|boot|right|cond|steam|blowdown|flue|exhaust)$/i;

  function processPorts(def) {
    return (def.ports || []).filter(p => p.kind !== 'signal' && p.id !== 'power' && !/^shaft/.test(p.id));
  }
  function portSpec(def) {
    if (PORTS[def.id]) return PORTS[def.id];
    const ps = processPorts(def);
    if (ps.length === 2 && def.inline) return { in: [ps[0].id], out: [ps[1].id] };
    return {
      in: ps.filter(p => RE_IN.test(p.id)).map(p => p.id),
      out: ps.filter(p => RE_OUT.test(p.id)).map(p => p.id),
    };
  }

  /** Order of an item's nozzles for 'outlet' (dir 'out') or 'inlet' ('in'): the process ones as in PORTS, jacket or shell side last. */
  function nozzleRank(def, id, dir) {
    const spec = portSpec(def), i = (spec[dir] || []).indexOf(id);
    return i >= 0 ? i / 10 : (spec['u' + dir] || []).includes(id) ? 3 : 1;
  }

  const PORT_ALIASES = {
    top: ['top', 'gasout', 'vapor', 'offgas', 'gas', 'vent', 'shellout', 'topr', 'topl', 'feed2'],
    overhead: ['top', 'gasout', 'vapor', 'offgas', 'gas'], vapor: ['top', 'vapor', 'gasout', 'gas', 'offgas', 'shellout'],
    vapour: ['top', 'vapor', 'gasout', 'gas', 'offgas', 'shellout'], gas: ['gas', 'gasout', 'top', 'offgas', 'vapor'],
    bottom: ['bottom', 'harvest', 'liqout', 'botl', 'botr', 'underflow', 'drain'], bottoms: ['bottom', 'harvest', 'liqout'],
    liquid: ['bottom', 'liqout', 'liquid', 'oil', 'lvll'], drain: ['drain', 'bottom'],
    side: ['inr', 'outr', 'feedr', 'right', 'inl', 'outl', 'left'],
    feed: ['feed', 'feed1', 'inl', 'in', 'feedr'], inlet: ['in', 'inl', 'feed', 'tubein', 'shellin', 'left'],
    outlet: ['out', 'outr', 'bottom', 'tubeout', 'shellout', 'right'], suction: ['in'], discharge: ['out'],
    reflux: ['reflux'], reboil: ['reboil'], return: ['reboil', 'reflux', 'inr'],
    shell: ['shellin', 'shellout'], tube: ['tubein', 'tubeout'], jacket: ['jacketin', 'jacketout'],
    hot: ['hotin', 'hotout'], cold: ['coldin', 'coldout'], left: ['left', 'inl', 'outl'], right: ['right', 'inr', 'outr'],
  };

  /* ================================================================================================================
   * Classification helpers
   * ============================================================================================================== */

  const RE_UTIL = /\b(steam|condensate|cooling water|cw|cws|cwr|chilled|chw|nitrogen|n2|instrument air|plant air|utility air|hot oil|thermal oil|brine|glycol|refrigerant|fuel gas|fuel oil|flare|heating medium|cooling medium|hot water|tempered water|lps|mps|hps|ls|ms|hs|bfw|boiler feed water|service water|demin|vent|drain|purge)\b/i;
  const RE_GAS = /\b(gas|vapou?r|overhead|off ?gas|vent|steam|air|nitrogen|hydrogen|oxygen|co2|flue)\b/i;
  const RE_CONTROLLER = /^[A-Z]D?[A-Z]*C$/; // FIC, LIC, TIC, PDIC, LC, TRC ...
  const VALVE_KINDS = /^valve\.(control|pneumatic|piston|motor|solenoid|hydraulic|electrohydraulic|butterfly\.pneumatic|ball\.pneumatic|control\.threeway)$/;

  const catOf = def => (def && def.category) || '';
  const isPumpDef = def => catOf(def) === 'Pumps';
  const isVesselDef = def => /Vessels & Tanks|Columns & Reactors|Separators & Filters/.test(catOf(def)) && !def.inline;
  const isColumnDef = def => /^column\./.test(def.id) || def.id === 'scrubber';
  const isCondenserLike = n => n.def.id === 'hx.condenser' || /condens/i.test(n.name);
  const isReboilerLike = n => n.def.id === 'hx.kettle' || /reboil/i.test(n.name);
  /** Not part of the line but on a short branch off it: a drain, vent, gauge, sample point or relief valve. */
  const goesOnBranch = def => !def.inline || processPorts(def).length < 2;
  const isControlValveDef = def => !!def && (VALVE_KINDS.test(def.id) || (def.ports || []).some(p => p.id === 'sig' && def.inline && /Actuated/.test(catOf(def))));

  /** Fluid code for automatic line numbers. */
  function fluidCode(fluid, utility) {
    const f = norm(fluid);
    const table = [
      [/\b(cooling water supply|cws)\b/, 'CWS'], [/\b(cooling water return|cwr)\b/, 'CWR'], [/\b(cooling water|cw)\b/, 'CW'],
      [/\bchilled water\b/, 'CHW'], [/\bcondensate\b/, 'SC'], [/\b(low pressure steam|lp steam|lps)\b/, 'LS'],
      [/\b(medium pressure steam|mp steam)\b/, 'MS'], [/\b(high pressure steam|hp steam)\b/, 'HS'], [/\bsteam\b/, 'LS'],
      [/\b(nitrogen|n2)\b/, 'N'], [/\binstrument air\b/, 'IA'], [/\b(plant air|utility air|process air|fresh air|air)\b/, 'PA'],
      [/\b(hot oil|thermal oil)\b/, 'HO'], [/\bfuel gas\b/, 'FG'], [/\bflare\b/, 'FL'], [/\bdrain\b/, 'DR'], [/\bvent\b/, 'VT'],
      [/\bhydrogen\b/, 'H'], [/\bwater\b/, 'W'], [/\bbrine\b/, 'BR'], [/\bglycol\b/, 'GL'], [/\b(off gas|offgas)\b/, 'OG'],
      [/\b(gas|vapou?r|overhead)\b/, 'PG'], [/\bacid\b/, 'AC'], [/\b(caustic|alkali|alkaline)\b/, 'AL'],
    ];
    for (const [re, code] of table) if (re.test(f)) return code;
    return utility ? 'U' : 'P';
  }

  /* ================================================================================================================
   * Normalisation (+ validation messages)
   * ============================================================================================================== */

  const TAG_RE = /^[A-Z]{1,4}-?\d{1,5}[A-Z]?$/i;

  function existingDocOf(opts) {
    const d = opts && opts.existingDoc;
    if (!d) return null;
    if (d instanceof PID.Doc) return d;
    if (isObj(d) && Array.isArray(d.items)) return new PID.Doc(d, { silent: true });
    return null;
  }

  /** Tag allocator seeded with every tag already in use. */
  function TagPool(doc) {
    const used = new Set();
    const loops = new Set();
    if (doc) {
      for (const it of doc.items) {
        if (it.tag) used.add(up(it.tag));
        if (it.type === 'component' && it.props && it.props.loop) loops.add(up(it.props.fn).charAt(0) + '|' + str(it.props.loop));
      }
    }
    const start = doc && doc.settings ? +doc.settings.tagStart || 101 : 101;
    const rules = doc && doc.settings ? doc.settings.tags : null;
    return {
      used, loops,
      has: t => used.has(up(t)),
      take(t) { used.add(up(t)); return t; },
      next(prefix, base) {
        if (!prefix) return '';
        let n = Math.max(start, +base || start);
        while (used.has(up(`${prefix}-${n}`)) || PID.TagLib.blocked(rules, `${prefix}-${n}`)) n++;
        return this.take(`${prefix}-${n}`);
      },
      loop(fn, prefer) {
        const v = up(fn).charAt(0);
        let n = Math.max(start, parseInt(prefer, 10) || start);
        while (loops.has(v + '|' + n) || PID.TagLib.blockedLoop(rules, n)) n++;
        loops.add(v + '|' + n);
        return String(n);
      },
    };
  }

  function lineTypeOf(v, utility) {
    const t = str(v).trim();
    if (t && PID.LineTypes[t]) return t;
    const n = norm(t);
    if (/utility/.test(n)) return 'utility';
    if (/minor|small/.test(n)) return 'processMinor';
    if (/future/.test(n)) return 'future';
    return utility ? 'utility' : 'process';
  }

  /** Normalise a topology into nodes / lines / instruments. Collects errors (fatal) and warnings. */
  function normalize(topology, opts) {
    opts = opts || {};
    const errors = [], warnings = [];
    const T = isObj(topology) ? topology : {};
    if (!isObj(topology)) errors.push('Topology must be an object.');
    const doc = existingDocOf(opts);
    const tags = TagPool(doc);
    const nodes = [];
    const byKey = new Map(); // lower-case ref / tag / name -> node
    const keyOf = s => str(s).trim().toLowerCase();
    const addKey = (k, n) => { const kk = keyOf(k); if (kk && !byKey.has(kk)) byKey.set(kk, n); };

    /* ---------- equipment ---------- */
    const eqList = arr(T.equipment).filter(isObj);
    if (T.equipment !== undefined && !Array.isArray(T.equipment)) errors.push('"equipment" must be an array.');
    // first pass: reserve explicit tags
    for (const e of eqList) if (TAG_RE.test(str(e.ref).trim())) tags.take(str(e.ref).trim().toUpperCase());
    eqList.forEach((e, i) => {
      const kind = str(e.kind || e.type || e.symbol).trim();
      let sym = resolveSymbol(kind) || resolveSymbol(e.name) || resolveSymbol(e.service);
      if (!sym) {
        if (kind) warnings.push(`Unknown equipment kind "${kind}" (${e.ref || 'equipment ' + (i + 1)}) — drawn as a vertical vessel.`);
        else warnings.push(`Equipment ${e.ref || i + 1} has no kind — drawn as a vertical vessel.`);
        sym = 'vessel.vertical';
      }
      const def = PID.Symbols.get(sym);
      const ref = str(e.ref).trim();
      if (ref && byKey.has(keyOf(ref))) { warnings.push(`Duplicate equipment reference "${ref}" ignored.`); return; }
      let tag = TAG_RE.test(ref) ? ref.toUpperCase() : '';
      if (!tag && doc) {
        const ex = ref && doc.findByTag(ref);
        if (ex) { warnings.push(`Equipment ${ref} already exists on the drawing — reused.`); }
      }
      if (!tag) tag = tags.next(def.tagPrefix || 'X');
      const name = up(e.name || e.service || '');
      const n = {
        key: 'n' + nodes.length, kind: 'equip', ref: ref || tag, tag, name, service: str(e.service || e.name || ''),
        sym, def, props: isObj(e.props) ? PID.clone(e.props) : {}, src: e,
      };
      nodes.push(n);
      addKey(ref, n); addKey(tag, n);
    });
    if (doc) {
      // existing components can be referenced by tag (append / edit commands)
      for (const c of doc.components()) {
        if (!c.tag) continue;
        const k = keyOf(c.tag);
        if (byKey.has(k)) continue;
        const def = doc.symbolDef(c);
        const n = { key: 'x_' + c.id, kind: 'exist', ref: c.tag, tag: c.tag, name: up(c.desc), sym: c.symbol, def, item: c, props: c.props || {} };
        byKey.set(k, n);
        n.lazy = true; // only becomes part of the layout when referenced
      }
    }

    /* ---------- off-page connectors ---------- */
    const offs = [];
    arr(T.offPage).filter(isObj).forEach((o, i) => {
      const dir = /^(out|to|export|product)$/i.test(str(o.dir)) || (o.from && !o.to) ? 'out' : 'in';
      const text = up(o.text || o.stream || o.name || (dir === 'in' ? 'FEED' : 'PRODUCT'));
      const n = {
        key: 'o' + i, kind: 'off', dir, ref: str(o.id || o.text || ''), tag: '', name: text, text, refText: up(o.ref || ''),
        sym: dir === 'in' ? 'conn.offpage.from' : 'conn.offpage.to', place: o.place, src: o,
      };
      n.def = PID.Symbols.get(n.sym);
      nodes.push(n);
      offs.push(n);
      addKey(o.id, n); addKey(o.text, n);
      if (o.ref && !byKey.has(keyOf(o.ref))) addKey(o.ref, n);
    });

    /** Resolve a line end: 'T-101' | {ref, port} | kind name ('pump') | unknown text -> auto off-page connector. */
    const autoOff = new Map();
    function endOf(spec, role, line) {
      if (isObj(spec) && spec.__node) { spec.__node.used = true; return { node: spec.__node, hint: spec.port ? str(spec.port) : null }; }
      let ref = spec, port = null;
      if (isObj(spec)) { ref = spec.ref || spec.tag || spec.id || spec.equipment || spec.node; port = spec.port || spec.nozzle || null; }
      ref = str(ref).trim();
      // 'P-101.out' / 'T-101:bottom' / 'P-101 discharge'
      let m = /^(.+?)[.:]([A-Za-z]\w*)$/.exec(ref);
      if (m && byKey.has(keyOf(m[1]))) { ref = m[1]; port = port || m[2]; }
      m = /^(.+?)\s+(suction|discharge|top|bottom|overhead|bottoms|outlet|inlet|side|shell|tube|jacket|reflux|feed)$/i.exec(ref);
      if (m && byKey.has(keyOf(m[1]))) { ref = m[1]; port = port || m[2]; }
      if (!ref) return null;
      let n = byKey.get(keyOf(ref));
      if (n && n.kind === 'off') {
        // several connectors may share a text (two COOLING WATER supplies): take a free one of the right direction
        const same = offs.filter(o => keyOf(o.text) === keyOf(ref) || keyOf(o.ref) === keyOf(ref) || keyOf(o.refText) === keyOf(ref));
        const want = role === 'from' ? 'in' : 'out';
        n = same.find(o => !o.used && o.dir === want) || same.find(o => o.dir === want) || n;
      }
      if (!n) {
        // a kind name ('pump', 'the reactor'): first equipment of that kind
        const sym = kindExact(ref);
        if (sym) n = nodes.find(x => x.kind === 'equip' && x.sym === sym) || nodes.find(x => x.kind === 'equip' && x.def && catOf(x.def) === catOf(PID.Symbols.get(sym)));
      }
      if (!n) {
        let k = keyOf(ref) + '|' + role;
        // several lines may feed from one inlet (a header), but every outlet line gets its own connector
        if (role === 'to') { let i = 0; while (autoOff.has(k) && autoOff.get(k).used) k = keyOf(ref) + '|to|' + (++i); }
        n = autoOff.get(k);
        if (!n) {
          const dir = role === 'from' ? 'in' : 'out';
          n = {
            key: 'a' + autoOff.size, kind: 'off', dir, ref, tag: '', name: up(ref), text: up(ref),
            refText: dir === 'in' ? 'FROM BATTERY LIMIT' : 'TO BATTERY LIMIT', sym: dir === 'in' ? 'conn.offpage.from' : 'conn.offpage.to',
          };
          n.def = PID.Symbols.get(n.sym);
          nodes.push(n);
          autoOff.set(k, n);
          if (TAG_RE.test(ref)) warnings.push(`"${ref}" is not a known equipment reference — drawn as an off-page connector.`);
        }
      }
      if (n.kind === 'off') {
        if (role === 'from' && n.dir === 'out') { warnings.push(`Off-page "${n.text}" is used as a source — treated as an incoming stream.`); n.dir = 'in'; n.sym = 'conn.offpage.from'; n.def = PID.Symbols.get(n.sym); }
        if (role === 'to' && n.dir === 'in' && n.used) { /* a second use of an inlet as target: leave it */ }
      }
      if (n.lazy) { n.lazy = false; nodes.push(n); }
      n.used = true;
      return { node: n, hint: port ? str(port) : null };
    }

    /* ---------- lines ---------- */
    const lines = [];
    function addLine(L, i, implicit) {
      const a = endOf(L.from, 'from', L), b = endOf(L.to, 'to', L);
      if (!a || !b) { errors.push(`Line ${i + 1}: "from" and "to" are required.`); return null; }
      if (a.node === b.node) { warnings.push(`Line ${i + 1} connects ${a.node.ref} to itself — ignored.`); return null; }
      const fluid = up(L.fluid || L.service || '');
      const utility = L.lineType === 'utility' || (!L.lineType && (RE_UTIL.test(norm(fluid)) || (a.node.kind === 'off' && RE_UTIL.test(norm(a.node.text))) ||
        (b.node.kind === 'off' && RE_UTIL.test(norm(b.node.text)))));
      const inline = [];
      arr(L.inline).forEach((it, j) => {
        const o = isObj(it) ? it : { kind: it };
        const sym = resolveSymbol(o.kind || o.type || o.symbol);
        const def = sym && PID.Symbols.get(sym);
        if (!def) { warnings.push(`Line ${i + 1}: unknown in-line item "${o.kind}" ignored.`); return; }
        if (goesOnBranch(def)) {
          inline.push({ sym, def, tag: str(o.tag).trim().toUpperCase(), props: isObj(o.props) ? o.props : {}, branch: true, src: o });
          return;
        }
        inline.push({ sym, def, tag: str(o.tag).trim().toUpperCase(), props: isObj(o.props) ? o.props : {}, src: o });
      });
      const l = {
        idx: lines.length, src: { node: a.node, hint: a.hint }, dst: { node: b.node, hint: b.hint },
        lineType: lineTypeOf(L.lineType, utility), utility: !!utility, fluid, size: str(L.size || ''),
        spec: str(L.spec || ''), insulation: str(L.insulation || ''), lineNo: str(L.lineNo || '').trim(),
        inline, implicit: !!implicit, src0: L,
      };
      if (PID.LineTypes.get(l.lineType).group === 'signal') { warnings.push(`Line ${i + 1}: signal line types are drawn by instruments — drawn as process.`); l.lineType = 'process'; }
      lines.push(l);
      return l;
    }
    if (T.lines !== undefined && !Array.isArray(T.lines)) errors.push('"lines" must be an array.');
    arr(T.lines).filter(isObj).forEach((L, i) => addLine(L, i));
    // off-page entries with to / from create their own line
    for (const n of offs) {
      const o = n.src;
      const other = n.dir === 'in' ? (o.to || o.target) : (o.from || o.source);
      if (!other) continue;
      const already = lines.some(l => (l.src.node === n || l.dst.node === n));
      if (already) continue;
      addLine(n.dir === 'in' ? { from: { __node: n }, to: other, inline: o.inline, fluid: o.fluid || n.text, lineType: o.lineType, size: o.size }
        : { from: other, to: { __node: n }, inline: o.inline, fluid: o.fluid || n.text, lineType: o.lineType, size: o.size }, lines.length, true);
    }
    for (const n of offs) if (!lines.some(l => l.src.node === n || l.dst.node === n)) warnings.push(`Off-page "${n.text}" is not connected.`);

    /* ---------- instruments ---------- */
    const instruments = [];
    if (T.instruments !== undefined && !Array.isArray(T.instruments)) errors.push('"instruments" must be an array.');
    arr(T.instruments).filter(isObj).forEach((I, i) => {
      const fn = up(I.fn || I.function || I.type).replace(/[^A-Z]/g, '');
      if (!fn || fn.length > 6) { warnings.push(`Instrument ${i + 1}: invalid function letters "${I.fn}" — ignored.`); return; }
      const on = resolveTarget(I.on || I.measures || I.target, fn);
      if (!on) { const at = isObj(I.on) ? [I.on.from, I.on.to].map(x => str(isObj(x) ? x.ref || x.tag : x)).filter(Boolean).join(' → ') || I.on.ref || I.on.tag : I.on; warnings.push(`Instrument ${fn}${at ? ' on "' + at + '"' : ''}: measured item not found — ignored.`); return; }
      const loc = normLoc(I.loc || I.location, fn);
      instruments.push({ fn, loop: str(I.loop || '').replace(/^[A-Z]+-/i, ''), on, loc, controls: str(I.controls || I.valve || '').trim(), src: I,
        transmitter: I.transmitter !== false, signal: I.signal || null });
    });
    function resolveTarget(spec, fn) {
      if (spec === undefined || spec === null || spec === '') return null;
      if (isObj(spec)) {
        if (spec.line !== undefined && lines[+spec.line]) return { line: lines[+spec.line] };
        if (spec.from || spec.to) {
          const l = lines.find(x => (!spec.from || refMatch(x.src.node, spec.from)) && (!spec.to || refMatch(x.dst.node, spec.to)));
          if (l) return { line: l };
          let run = []; // between two drawn items: the pieces of their line, the longest first
          try { if (doc && spec.from && spec.to) run = PID.AIEdit._helpers.namedPieces(doc, spec).pieces; } catch (e) { /* no line between them */ }
          if (run.length) return { pipe: run[0], run };
        }
        spec = spec.ref || spec.tag || '';
      }
      const s = str(spec).trim();
      // line number
      const byNo = lines.find(l => l.lineNo && keyOf(l.lineNo) === keyOf(s));
      if (byNo) return { line: byNo };
      const m = /^(.+?)(?:[.:]|\s+)(suction|discharge|inlet|outlet|out|in|feed|product|overhead|bottoms?)$/i.exec(s);
      if (m && byKey.has(keyOf(m[1]))) {
        const n = byKey.get(keyOf(m[1]));
        if (n.lazy) { n.lazy = false; nodes.push(n); }
        const outward = /discharge|outlet|out|product|overhead|bottom/i.test(m[2]);
        const l = lines.find(x => (outward ? x.src.node : x.dst.node) === n);
        return l ? { line: l } : { node: n, side: outward ? 'out' : 'in', low: /bottom/i.test(m[2]) };
      }
      const n = byKey.get(keyOf(s));
      if (n) { if (n.lazy) { n.lazy = false; nodes.push(n); } return { node: n }; }
      // an in-line item tag
      for (const l of lines) for (const it of l.inline) if (it.tag && keyOf(it.tag) === keyOf(s)) return { line: l, item: it };
      if (doc) {
        const p = doc.items.find(it => it.type === 'pipe' && it.lineNo && keyOf(it.lineNo) === keyOf(s));
        if (p) return { pipe: p };
      }
      const sym = resolveSymbol(s);
      if (sym) {
        const k = nodes.find(x => x.kind === 'equip' && x.sym === sym);
        if (k) return { node: k };
      }
      return null;
    }
    function refMatch(node, ref) { return keyOf(node.ref) === keyOf(ref) || keyOf(node.tag) === keyOf(ref); }

    return { title: str(T.title || '').trim(), notes: arr(T.notes).map(str).filter(Boolean), nodes, lines, instruments, errors, warnings, doc, tags };
  }

  function normLoc(v, fn) {
    const n = norm(v);
    if (/dcs|shared|display|scada|hmi/.test(n)) return 'dcs';
    if (/plc/.test(n)) return 'plc';
    if (/computer/.test(n)) return 'computer';
    if (/local/.test(n)) return 'local';
    if (/behind/.test(n)) return 'panelBehind';
    if (/panel|control room|board/.test(n)) return 'panel';
    if (/field/.test(n)) return 'field';
    // ISA default: controllers, recorders and alarms in the control room, the rest in the field
    return /C$|R$|A[HL]*$/.test(fn) && fn.length > 1 && !/T$/.test(fn) ? 'panel' : 'field';
  }

  /** Public validation: structural problems (errors) and soft issues (warnings). */
  function validate(topology, opts) {
    const N = normalize(topology, opts || {});
    if (!N.errors.length && !N.nodes.some(n => n.kind === 'equip') && !N.lines.length && !N.instruments.length) {
      // items for lines that are drawn already are enough, when there is such a line
      const edits = N.doc ? arr(topology && topology.edits).filter(isObj) : [], on = edits.map(E => str(E.on)).filter(Boolean);
      const known = edits.some(E => (E.pipes ? arr(E.pipes).some(id => N.doc.get(id)) : N.doc.findByTag(str(E.on))));
      if (!known) N.errors.push(on.length ? `${on.join(', ')}: not on the drawing.` : 'Nothing to draw: the topology has no equipment, lines or instruments.');
    }
    return { ok: !N.errors.length, errors: N.errors, warnings: N.warnings };
  }

  /* ================================================================================================================
   * Geometry of nodes (component placements)
   * ============================================================================================================== */

  const probe = n => ({ x: 0, y: 0, rot: n.rot || 0, flipX: !!n.flipX, flipY: !!n.flipY, scale: n.scale || 1, symbol: n.sym });
  function relPorts(n) { return PID.Symbols.portsWorld(probe(n), n.def); }
  function portRel(n, id) { return relPorts(n).find(p => p.id === id) || null; }
  function portAbs(n, id) {
    const p = portRel(n, id);
    return p ? { id, x: clean(n.x + p.x), y: clean(n.y + p.y), dir: p.dir } : null;
  }
  function measure(n) {
    const b = PID.Symbols.bboxWorld(probe(n), n.def);
    n.w = b.w; n.h = b.h; n.bx = b.x; n.by = b.y;
  }
  const nodeBox = n => boxOf(n.x + n.bx, n.y + n.by, n.w, n.h);
  function labelBoxOf(item, def) {
    const L = PID.Model.componentLabel ? PID.Model.componentLabel(item, def) : null;
    return L && L.box ? L.box : null;
  }

  /* ---------------- polylines ---------------- */
  function dirOf(a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return null;
    if (Math.abs(dy) < 1e-6) return dx > 0 ? 'E' : 'W';
    if (Math.abs(dx) < 1e-6) return dy > 0 ? 'S' : 'N';
    return 'D';
  }
  function arcs(pts) {
    const s = [0];
    for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return s;
  }
  function pointAt(pts, A, t) {
    for (let i = 0; i < pts.length - 1; i++) {
      if (t <= A[i + 1] + 1e-9 || i === pts.length - 2) {
        const L = A[i + 1] - A[i] || 1;
        const k = PID.clamp((t - A[i]) / L, 0, 1);
        return [clean(pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k), clean(pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k)];
      }
    }
    return pts[pts.length - 1].slice();
  }
  function subPoly(pts, A, t0, t1) {
    const out = [pointAt(pts, A, t0)];
    for (let i = 1; i < pts.length - 1; i++) if (A[i] > t0 + 1e-6 && A[i] < t1 - 1e-6) out.push(pts[i].slice());
    out.push(pointAt(pts, A, t1));
    return tidyPts(out);
  }
  function tidyPts(pts) {
    const out = [];
    for (const p of pts) {
      const l = out[out.length - 1];
      if (l && Math.abs(l[0] - p[0]) < 1e-6 && Math.abs(l[1] - p[1]) < 1e-6) continue;
      out.push([clean(p[0]), clean(p[1])]);
    }
    return out.length > 2 ? G.simplifyPolyline(out).map(p => [clean(p[0]), clean(p[1])]) : out;
  }
  /** Arc length of the point of polyline nearest to pt. */
  function arcOf(pts, A, pt) {
    let best = null;
    for (let i = 0; i < pts.length - 1; i++) {
      const q = G.distToSegment({ x: pt[0], y: pt[1] }, { x: pts[i][0], y: pts[i][1] }, { x: pts[i + 1][0], y: pts[i + 1][1] });
      if (!best || q.d < best.d) best = { d: q.d, t: A[i] + (A[i + 1] - A[i]) * q.t };
    }
    return best ? best.t : 0;
  }
  function onPoly(pts, pt, tol = 0.6) {
    for (let i = 0; i < pts.length - 1; i++) {
      const q = G.distToSegment({ x: pt[0], y: pt[1] }, { x: pts[i][0], y: pts[i][1] }, { x: pts[i + 1][0], y: pts[i + 1][1] });
      if (q.d <= tol) return true;
    }
    return false;
  }
  function segsOf(pts, owner) {
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const d = dirOf(a, b);
      if (!d || d === 'D') continue;
      out.push({ a, b, h: isH(d), owner });
    }
    return out;
  }
  function segBox(s, m) {
    return grow(boxOf(Math.min(s.a[0], s.b[0]), Math.min(s.a[1], s.b[1]), Math.abs(s.a[0] - s.b[0]), Math.abs(s.a[1] - s.b[1])), m);
  }
  function overlap1(a0, a1, b0, b1) {
    return Math.min(Math.max(a0, a1), Math.max(b0, b1)) - Math.max(Math.min(a0, a1), Math.min(b0, b1));
  }

  /* ================================================================================================================
   * Planning: layering, ports, positions
   * ============================================================================================================== */

  const isProcessLine = l => !l.utility;

  function layerNodes(nodes, lines) {
    const eq = nodes.filter(n => n.kind === 'equip');
    const outs = new Map(eq.map(n => [n, []])), ins = new Map(eq.map(n => [n, []]));
    const graphLines = lines.filter(l => outs.has(l.src.node) && outs.has(l.dst.node));
    for (const l of graphLines) { outs.get(l.src.node).push(l); ins.get(l.dst.node).push(l); }
    // break cycles (recycles, reflux, reboiler returns) with a DFS in input order; process lines first
    const state = new Map();
    const order = [];
    function dfs(v) {
      state.set(v, 1);
      const list = outs.get(v).slice().sort((a, b) => (a.utility - b.utility) || (a.idx - b.idx));
      for (const l of list) {
        const w = l.dst.node;
        const s = state.get(w);
        if (s === 1) l.back = true;
        else if (!s) dfs(w);
      }
      state.set(v, 2);
      order.push(v);
    }
    const sources = eq.filter(n => !ins.get(n).some(l => !l.utility));
    for (const n of sources) if (!state.get(n)) dfs(n);
    for (const n of eq) if (!state.get(n)) dfs(n);
    // utility edges never drive the layering unless they are the only link
    const dag = graphLines.filter(l => !l.back);
    const preds = n => dag.filter(l => l.dst.node === n);
    const succs = n => dag.filter(l => l.src.node === n);
    const topo = order.slice().reverse();
    for (const n of topo) {
      let L = 0;
      for (const l of preds(n)) {
        const s = l.src.node;
        if (s.layer === undefined) continue;
        L = Math.max(L, s.layer + 1);
      }
      n.layer = L;
    }
    // pull pure sources next to their first consumer (additive tanks, utilities drums ...)
    for (let pass = 0; pass < 2; pass++) {
      for (const n of topo) {
        if (preds(n).length) continue;
        const ss = succs(n);
        if (!ss.length) continue;
        const m = Math.min(...ss.map(l => l.dst.node.layer)) - 1;
        if (m > n.layer) n.layer = m;
      }
    }
    // isolated equipment: after everything else
    const maxL = Math.max(0, ...eq.map(n => n.layer || 0));
    for (const n of eq) if (!graphLines.some(l => l.src.node === n || l.dst.node === n) && lines.every(l => l.src.node !== n && l.dst.node !== n)) n.layer = eq.length > 1 ? maxL + 1 : 0;
    return { dag, graphLines };
  }

  /** Vertical offset of a target nozzle relative to its source nozzle for a tidy connection. */
  function alignOffset(sd, td) {
    switch (sd + td) {
      case 'EW': case 'WE': case 'EE': case 'WW': return 0;
      case 'SW': case 'SE': return 70;
      case 'SN': return 90;
      case 'EN': case 'WN': return 60;
      case 'NN': return -60;
      case 'NW': case 'NE': return -60;
      case 'ES': case 'WS': return -60;
      case 'NS': return -90;
      case 'SS': return 60;
      default: return 0;
    }
  }

  function towardVec(n, o) {
    let dx = sign((o.layer !== undefined ? o.layer : n.layer || 0) - (n.layer || 0));
    let dy = 0;
    if (n.placed && o.placed) { dx = o.x - n.x; dy = o.y - n.y; }
    else {
      if (o.def && isPumpDef(o.def) && !isPumpDef(n.def)) dy = 1;
      else if (isPumpDef(n.def) && o.def && !isPumpDef(o.def)) dy = -0.7;
      if (isColumnDef(n.def) && isCondenserLike(o)) dy = -1.2;
      if (isColumnDef(n.def) && isReboilerLike(o)) dy = 0.8;
      if (o.kind === 'off' && o.local) dy = o.dir === 'in' ? -0.6 : 0.6;
    }
    const L = Math.hypot(dx, dy) || 1;
    return [dx / L, dy / L];
  }

  function sibling(u, l, n) {
    const ou = u.src.node === n ? u.dst.node : u.src.node;
    const ol = l.src.node === n ? l.dst.node : l.src.node;
    return ou !== ol && ou.sym === ol.sym && (ou.layer === ol.layer || ou.kind === 'exist' || ol.kind === 'exist');
  }

  function pickPort(end, other, l, role, used) {
    const n = end.node;
    if (n.kind === 'off') {
      const ps = processPorts(n.def);
      return ps.length ? ps[0].id : null;
    }
    const spec = portSpec(n.def);
    const util = l.utility;
    const want = role === 'out' ? ((util && spec.uout) || spec.out || []) : ((util && spec.uin) || spec.in || []);
    const alt = role === 'out' ? (spec.in || []) : (spec.out || []);
    const utilPorts = (spec.uin || []).concat(spec.uout || []);
    const tv = towardVec(n, other.node);
    const o = other.node;
    const gasMachine = d => !!d && /Compressors & Blowers/.test(catOf(d));
    const gasLine = RE_GAS.test(norm(l.fluid + ' ' + (o.kind === 'off' ? o.text : ''))) || gasMachine(o.def) || gasMachine(n.def);
    let best = null;
    for (const p of relPorts(n)) {
      if (p.kind === 'signal' || p.id === 'power' || /^shaft/.test(p.id)) continue;
      const lid = p.id.toLowerCase();
      let s = 0;
      if (end.hint) {
        const h = norm(end.hint).replace(/ /g, '');
        const al = PORT_ALIASES[h] || [h];
        if (lid === h) s += 2000;
        else { const i = al.indexOf(lid); if (i >= 0) s += 1000 - i * 20; }
      }
      const wi = want.indexOf(p.id);
      if (wi >= 0) s += 100 - wi * 12;
      else if (!util && utilPorts.indexOf(p.id) >= 0) s -= 320;
      else if (alt.indexOf(p.id) >= 0) s -= 160;
      else s -= 80;
      const dv = DIRV[p.dir];
      if (dv) s += 45 * (dv[0] * tv[0] + dv[1] * tv[1]);
      if (role === 'out') {
        if (o.def && isPumpDef(o.def) && isVesselDef(n.def)) {
          if (p.dir === 'S') s += 90;
          if ((spec.gas || []).indexOf(p.id) >= 0) s -= 200;
        }
        if (isColumnDef(n.def) && isCondenserLike(o) && p.id === 'top') s += 300;
        if (isColumnDef(n.def) && isReboilerLike(o) && p.id === 'bottom') s += 300;
        if (spec.gas && spec.gas.indexOf(p.id) >= 0) s += gasLine || isCondenserLike(o) ? 260 : -40;
      } else {
        if (isColumnDef(n.def)) {
          if (isReboilerLike(o) && p.id === 'reboil') s += 420;
          else if (l.back && !isReboilerLike(o) && p.id === 'reflux') s += 420;
          else if (p.id === 'reflux' || p.id === 'reboil') s -= 120;
        }
      }
      const u = used.get(n.key + '|' + p.id);
      if (u && u.length) s += u.some(x => sibling(x, l, n)) ? 40 : -240;
      if (!best || s > best.s) best = { id: p.id, s };
    }
    return best ? best.id : null;
  }

  function assignPorts(lines, used) {
    const order = lines.slice().sort((a, b) => (!!b.src.hint + !!b.dst.hint) - (!!a.src.hint + !!a.dst.hint) ||
      (a.utility - b.utility) || ((a.back ? 1 : 0) - (b.back ? 1 : 0)) || (a.idx - b.idx));
    for (const l of order) {
      if (!l.src.port) l.src.port = pickPort(l.src, l.dst, l, 'out', used);
      if (!l.dst.port) l.dst.port = pickPort(l.dst, l.src, l, 'in', used);
      for (const e of [l.src, l.dst]) {
        const k = e.node.key + '|' + e.port;
        if (!used.has(k)) used.set(k, []);
        used.get(k).push(l);
      }
    }
  }

  /** Pool-adjacent-violators: y positions with order and minimum spacing, as close as possible to desired. */
  function stackColumn(list, gap) {
    if (!list.length) return;
    list.sort((a, b) => (a.desired - b.desired) || ((a.tie || 0) - (b.tie || 0)) || (a.seq - b.seq));
    const c = [0];
    for (let i = 1; i < list.length; i++) c.push(c[i - 1] + list[i - 1].extBot + gap + list[i].extTop);
    const blocks = [];
    for (let i = 0; i < list.length; i++) {
      blocks.push({ sum: list[i].desired - c[i], n: 1, start: i });
      while (blocks.length > 1) {
        const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
        if (a.sum / a.n <= b.sum / b.n) break;
        a.sum += b.sum; a.n += b.n;
        blocks.pop();
      }
    }
    for (const b of blocks) {
      const z = b.sum / b.n;
      for (let i = b.start; i < b.start + b.n; i++) list[i].y = z + c[i];
    }
    // snap without breaking the spacing
    for (let i = 0; i < list.length; i++) {
      let y = snap(list[i].y);
      if (i > 0) {
        const min = list[i - 1].y + list[i - 1].extBot + gap + list[i].extTop;
        while (y < min - 0.5) y += GRID;
      }
      list[i].y = y;
    }
  }

  function inlineSpan(def) {
    const ps = processPorts(def);
    if (ps.length < 2) return Math.max(def.w, def.h);
    return Math.max(Math.abs(ps[1].x - ps[0].x), Math.abs(ps[1].y - ps[0].y)) || def.w;
  }
  const INLINE_GAP = 20;
  /** Gaps between consecutive in-line items (two tagged items need room for both tags). */
  function inlineGaps(items) {
    return items.map((it, k) => (k === 0 ? 0 : (it.showTag && items[k - 1].showTag ? INLINE_GAP + 20 : INLINE_GAP)));
  }
  /** Straight run a line needs for its in-line items. header: undefined = all, false = the line's own, true = common-header items. */
  function inlineNeed(l, header) {
    const it = l.inline.filter(i => !i.branch && (header === undefined || !!i.header === header));
    if (!it.length) return 0;
    return it.reduce((s, i) => s + inlineSpan(i.def), 0) + inlineGaps(it).reduce((s, v) => s + v, 0) + 2 * (STUB + 10) + pumpRun(l);
  }
  /** Extra straight run out of a pump discharge before its first valve. */
  const PUMP_RUN = 20;
  function pumpRun(l) {
    const n = l && l.src && l.src.node;
    if (!(n && n.def && isPumpDef(n.def) && !l.startTee)) return 0;
    // no check valve yet: keep room for one right at the discharge (the drawing check / chat can add it there)
    const check = (l.inline || []).some(i => !i.branch && /^valve\.(check|stopcheck)$/.test(i.sym));
    return check ? PUMP_RUN : PUMP_RUN + 60;
  }

  /** Label metrics of a node (tag and optional description) for spacing. */
  function labelExtent(n) {
    const lines = [];
    if (n.tag) lines.push(n.tag);
    if (n.showDesc && n.name) lines.push(n.name);
    const w = lines.length ? Math.max(...lines.map(s => PID.textWidth(s, 10))) : 0;
    return { w, h: lines.length * 12 + 4 };
  }

  function chooseLabelPos(n, lines) {
    if (n.kind !== 'equip') return 'bottom';
    const dirs = new Set();
    for (const l of lines) {
      for (const e of [l.src, l.dst]) if (e.node === n && e.port) { const p = portRel(n, e.port); if (p) dirs.add(p.dir); }
    }
    if (!dirs.has('S')) return 'bottom';
    if (!dirs.has('N')) return 'top';
    if (!dirs.has('E')) return 'right';
    if (!dirs.has('W')) return 'left';
    return 'bottom';
  }

  /** Abstract positions of the layout nodes (equipment + edge off-page connectors), origin at the first column. */
  function computePositions(plan) {
    const nodes = plan.layoutNodes;
    const lines = plan.lines.filter(l => nodes.indexOf(l.src.node) >= 0 && nodes.indexOf(l.dst.node) >= 0);
    let seq = 0;
    for (const n of nodes) {
      n.seq = seq++;
      const lab = labelExtent(n);
      n.labW = lab.w;
      const pos = n.labelPos || 'bottom';
      n.extTop = -n.by + (pos === 'top' ? lab.h + 4 : 0);
      n.extBot = n.by + n.h + (pos === 'bottom' ? lab.h + 4 : 0);
    }
    // room for utility connectors placed next to their nozzle
    for (const l of plan.lines) {
      for (const [me, ot] of [[l.src, l.dst], [l.dst, l.src]]) {
        if (ot.node.kind !== 'off' || !ot.node.local || nodes.indexOf(me.node) < 0 || !me.port) continue;
        const p = portRel(me.node, me.port);
        if (!p) continue;
        if (p.dir === 'N') me.node.extTop += 70;
        else if (p.dir === 'S') me.node.extBot += 70;
        else if (p.dir === 'W') me.node.locW = true;
        else if (p.dir === 'E') me.node.locE = true;
      }
    }
    // equipment first; edge connectors are lined up with their nozzle afterwards
    const byLayer = new Map();
    for (const n of nodes) {
      if (n.kind === 'off') continue;
      if (!byLayer.has(n.layer)) byLayer.set(n.layer, []);
      byLayer.get(n.layer).push(n);
    }
    let layers = Array.from(byLayer.keys()).sort((a, b) => a - b);
    const rel = (n, id) => portRel(n, id) || { x: 0, y: 0, dir: 'E' };
    const into = n => lines.filter(l => l.dst.node === n && !l.back && l.src.node.kind !== 'off' && l.src.node.layer < n.layer);
    const outof = n => lines.filter(l => l.src.node === n && !l.back && l.dst.node.kind !== 'off' && l.dst.node.layer > n.layer);
    const placedY = new Set();
    const GAP_Y = 70;
    // order key from the right (barycentre of the consumers + nozzle height): equal wishes and stacked sources
    // follow the order of what they feed, so lines into a common consumer do not cross
    const keyOfN = new Map();
    for (let i = layers.length - 1; i >= 0; i--) {
      for (const n of byLayer.get(layers[i])) {
        const outs = lines.filter(l => l.src.node === n && !l.back && l.dst.node.kind !== 'off' && keyOfN.has(l.dst.node));
        n.tie = outs.length ? outs.reduce((s, l) => s + keyOfN.get(l.dst.node) + rel(l.dst.node, l.dst.port).y / 10000, 0) / outs.length : n.seq * 0.01;
        keyOfN.set(n, n.tie);
      }
    }
    // pass A: left to right from the predecessors
    for (const k of layers) {
      const list = byLayer.get(k);
      for (const n of list) {
        const ins = into(n).filter(l => placedY.has(l.src.node));
        if (!ins.length) { n.desired = 0; n.fromSucc = true; n.anchor = 0; n.seq = n.tie * 1000; continue; }
        ins.sort((a, b) => (a.utility - b.utility) || ((a.src.node.kind === 'off') - (b.src.node.kind === 'off')) || (a.idx - b.idx));
        const l = ins[0], s = l.src.node;
        const sp = rel(s, l.src.port), tp = rel(n, l.dst.port);
        const pumpS = s.def && isPumpDef(s.def), pumpN = isPumpDef(n.def);
        if (pumpS && !pumpN && s.anchor !== undefined) {
          n.desired = s.anchor;
        } else {
          n.desired = s.y + sp.y + alignOffset(sp.dir, tp.dir) - tp.y;
        }
        n.anchor = pumpN ? (s.anchor !== undefined ? s.anchor : s.y) : n.desired;
        n.fromSucc = false;
      }
      stackColumn(list, GAP_Y);
      for (const n of list) { placedY.add(n); if (!isPumpDef(n.def) && !n.fromSucc) n.anchor = n.y; }
    }
    // pass B: right to left for sources (align them with their consumer)
    for (let i = layers.length - 1; i >= 0; i--) {
      const list = byLayer.get(layers[i]);
      let changed = false;
      for (const n of list) {
        if (!n.fromSucc) continue;
        const outs = outof(n);
        if (!outs.length) continue;
        outs.sort((a, b) => (a.utility - b.utility) || (a.idx - b.idx));
        const l = outs[0], t = l.dst.node;
        const sp = rel(n, l.src.port), tp = rel(t, l.dst.port);
        n.desired = t.y + tp.y - alignOffset(sp.dir, tp.dir) - sp.y;
        if (isPumpDef(t.def) && !isPumpDef(n.def)) n.desired = t.y + tp.y - 70 - sp.y;
        n.anchor = n.desired;
        changed = true;
      }
      if (changed) {
        for (const n of list) if (!n.fromSucc) n.desired = n.y;
        stackColumn(list, GAP_Y);
        for (const n of list) if (!isPumpDef(n.def)) n.anchor = n.y;
      }
    }
    // edge connectors: level with the nozzle they serve (a little above / below vertical nozzles), stacked per edge
    const edgeCols = new Map();
    for (const n of nodes) {
      if (n.kind !== 'off') continue;
      const l = lines.find(x => x.src.node === n || x.dst.node === n);
      const e = l ? (l.src.node === n ? l.dst : l.src) : null;
      const own = l ? rel(n, l.src.node === n ? l.src.port : l.dst.port) : { y: 0 };
      if (e && e.node.y !== undefined && e.port) {
        const p = rel(e.node, e.port);
        n.desired = e.node.y + p.y + (p.dir === 'N' ? -40 : p.dir === 'S' ? 40 : 0) - own.y;
      } else n.desired = 0;
      n.extTop = -n.by + 6; n.extBot = n.by + n.h + 6;
      if (!edgeCols.has(n.layer)) edgeCols.set(n.layer, []);
      edgeCols.get(n.layer).push(n);
    }
    for (const [k, list] of edgeCols) {
      stackColumn(list, 16);
      if (!byLayer.has(k)) byLayer.set(k, []);
      byLayer.get(k).push(...list);
    }
    layers = Array.from(byLayer.keys()).sort((a, b) => a - b);
    // columns
    const colW = new Map();
    for (const k of layers) colW.set(k, Math.max(...byLayer.get(k).map(n => Math.max(n.w, n.labelPos === 'bottom' || n.labelPos === 'top' ? n.labW : n.w + n.labW + 10))));
    const gapBefore = new Map();
    for (let i = 1; i < layers.length; i++) {
      const k = layers[i], kp = layers[i - 1];
      const offCol = byLayer.get(kp).some(n => n.kind === 'off') || byLayer.get(k).some(n => n.kind === 'off');
      let g = offCol ? 60 : 90;
      const ux = (n, id) => { const p = portRel(n, id); return p ? p.x - (n.bx + n.w / 2) : 0; };
      for (const l of plan.lines) {
        const a = l.src.node.layer, b = l.dst.node.layer;
        if (a === undefined || b === undefined || nodes.indexOf(l.src.node) < 0 || nodes.indexOf(l.dst.node) < 0) continue;
        const need = inlineNeed(l);
        if (!need) continue;
        // horizontal distance between the two nozzles = half columns + gap + nozzle offsets
        const half = colW.get(kp) / 2 + colW.get(k) / 2;
        if (a === kp && b === k) g = Math.max(g, need + 10 - half - ux(l.dst.node, l.dst.port) + ux(l.src.node, l.src.port));
        else if (a === k && b === kp) g = Math.max(g, need + 10 - half - ux(l.src.node, l.src.port) + ux(l.dst.node, l.dst.port));
      }
      if (byLayer.get(k).some(n => n.locW)) g += 80;
      if (byLayer.get(kp).some(n => n.locE)) g += 80;
      // instruments and labels need breathing room around big items
      // edge connector columns are stretched to the frame later: keep them close for the fit
      // side labels
      const sideL = byLayer.get(k).some(n => n.labelPos === 'left'), sideR = byLayer.get(kp).some(n => n.labelPos === 'right');
      if (sideL || sideR) g += 50;
      gapBefore.set(k, g);
    }
    let x = 0;
    for (let i = 0; i < layers.length; i++) {
      const k = layers[i];
      if (i > 0) x += colW.get(layers[i - 1]) / 2 + gapBefore.get(k) + colW.get(k) / 2;
      for (const n of byLayer.get(k)) {
        n.col = i;
        // nodes in the column are centred on the column; the box centre may not be the symbol centre
        n.x = snap(x - (n.bx + n.w / 2));
      }
    }
    // quality hook (js/quality.js): long trains wrap onto several rows so the sheet is well filled
    if (!plan.noWrap && PID.AutoDrawPlus && PID.AutoDrawPlus.wrapBands) { try { PID.AutoDrawPlus.wrapBands(plan); } catch (e) { console.error('[PID.AutoDraw] wrapBands', e); } }
    for (const n of nodes) { n.y = snap(n.y); n.x0 = n.x; n.y0 = n.y; }
  }

  /* ================================================================================================================
   * Realisation: concrete items for one placement (translation + edge connector columns)
   * ============================================================================================================== */

  function Ctx(plan) {
    return {
      plan, items: [], updates: [], warnings: [], occ: [], segs: [], soft: [],
      compByKey: new Map(), // node key -> component item
      pieces: new Map(),    // line idx -> [pipe items]
      inlineComp: new Map(), // inline item object -> component item
      bubbles: [],
    };
  }

  function addOcc(ctx, box, owner, kind) { if (box && box.w > 0 && box.h > 0) ctx.occ.push({ x: box.x, y: box.y, w: box.w, h: box.h, owner, kind }); }

  /** Hard obstacles near a pair of points for routing. */
  function obstaclesFor(ctx, a, b, exclude) {
    const bb = grow(G.bboxOfPoints([[a.x, a.y], [b.x, b.y]]), 160);
    const hard = ctx.occ.filter(o => o.kind !== 'label' && !exclude.has(o.owner) && hit(bb, o));
    const soft = ctx.occ.filter(o => o.kind === 'label' && hit(bb, o)).map(o => Object.assign({}, grow(o, 2), { soft: true }));
    return hard.map(o => boxOf(o.x, o.y, o.w, o.h)).concat(soft.slice(0, 16));
  }

  function overlapCost(ctx, pts, self) {
    let c = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const d = dirOf(a, b);
      if (!d || d === 'D') continue;
      const h = isH(d);
      for (const s of ctx.segs) {
        if (self !== undefined && s.owner === self) continue;
        if (h && s.h) {
          const dy = Math.abs(a[1] - s.a[1]);
          if (dy < 14) {
            const ov = overlap1(a[0], b[0], s.a[0], s.b[0]);
            if (ov > 1) c += dy < 1 ? 5000 + ov * 30 : 200 + ov * 2;
          }
        } else if (!h && !s.h) {
          const dx = Math.abs(a[0] - s.a[0]);
          if (dx < 14) {
            const ov = overlap1(a[1], b[1], s.a[1], s.b[1]);
            if (ov > 1) c += dx < 1 ? 5000 + ov * 30 : 200 + ov * 2;
          }
        } else {
          const H = h ? [a, b] : [s.a, s.b], V = h ? [s.a, s.b] : [a, b];
          const x = V[0][0], y = H[0][1];
          if (x > Math.min(H[0][0], H[1][0]) + 1 && x < Math.max(H[0][0], H[1][0]) - 1 &&
              y > Math.min(V[0][1], V[1][1]) + 1 && y < Math.max(V[0][1], V[1][1]) - 1) c += 45;
        }
      }
    }
    return c;
  }

  /** Cost of a route that offers no straight run long enough for the line's in-line items. */
  function fitPenalty(pts, need, tees) {
    let best = 0, sum = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      const m0 = i === 0 ? (tees && tees[0] ? 16 : STUB + 10) : 16, m1 = i === pts.length - 2 ? (tees && tees[1] ? 16 : STUB + 10) : 16;
      const u = Math.max(0, L - m0 - m1);
      best = Math.max(best, u); sum += u;
    }
    const inner = need - 2 * (STUB + 10);
    if (best >= inner - 0.5) return 0;
    return (sum >= inner ? 120 : 500) + (inner - best) * 2;
  }

  function bestRoute(ctx, a, aDir, b, bDir, o) {
    const base = { grid: GRID, boxA: o.boxA || null, boxB: o.boxB || null, obstacles: o.obstacles || [] };
    let best = null;
    const seen = new Set();
    for (let v = 0; v < (o.quick ? 1 : 5); v++) {
      let r;
      try { r = PID.Route.solve([a.x, a.y], aDir || 'any', [b.x, b.y], bDir || 'any', Object.assign({}, base, { variant: v })); }
      catch (e) { r = null; }
      if (!r || !r.points || r.points.length < 2) continue;
      const key = r.points.map(p => p.join(',')).join(' ');
      if (seen.has(key)) { if (v > 1) break; continue; }
      seen.add(key);
      if (v > 0 && r.pen > 0) continue;
      const ov = overlapCost(ctx, r.points, o.self);
      const fit = o.need ? fitPenalty(r.points, o.need, o.tees) : 0;
      const sc = r.cost + ov + fit + (r.pen || 0);
      if (!best || sc < best.sc) best = { pts: r.points, sc, ov, pen: r.pen };
      if (v === 0 && ov === 0 && fit === 0 && !(r.pen > 0)) break;
    }
    if (!best) best = { pts: [[a.x, a.y], [b.x, b.y]], sc: 1e9, ov: 0, pen: 1e9 };
    return best;
  }

  function registerSegs(ctx, pts, owner) { for (const s of segsOf(pts, owner)) ctx.segs.push(s); }

  /* ---------------- node components ---------------- */

  function buildNodeComponent(ctx, n) {
    if (n.kind === 'exist') { ctx.compByKey.set(n.key, n.item); return n.item; }
    let item;
    if (n.kind === 'off') {
      item = PID.Model.component(n.sym, n.x, n.y, { id: n.id, flipX: !!n.flipX, props: { stream: n.text, ref: n.refText || '' } });
    } else {
      const props = Object.assign({}, n.props || {});
      if (n.service && n.def.fields && n.def.fields.some(f => f.key === 'service') && !props.service) props.service = up(n.service);
      item = PID.Model.component(n.sym, n.x, n.y, {
        id: n.id, tag: n.tag, desc: n.name || '', showDesc: !!(n.showDesc && n.name), labelPos: n.labelPos || 'bottom', props,
      });
      if (n.scale && n.scale !== 1) item.scale = n.scale;
    }
    ctx.items.push(item);
    ctx.compByKey.set(n.key, item);
    const box = PID.Symbols.bboxWorld(item, n.def);
    addOcc(ctx, box, n.key, 'node');
    const lb = labelBoxOf(item, n.def);
    if (lb) addOcc(ctx, grow(lb, 2), n.key, 'label');
    return item;
  }

  /** Local placement of an off-page connector next to the nozzle it serves (utilities, mid-train streams): the
   *  free spot of a ring of candidates around the nozzle, far enough out for the line's in-line items. */
  function placeLocalOff(ctx, n, l, region) {
    const other = l.src.node === n ? l.dst : l.src;
    const on = other.node;
    const P = portAbs(on, other.port);
    if (!P) { n.x = on.x - 200; n.y = on.y; return; }
    measure(n);
    const halfW = n.w / 2, halfH = n.h / 2;
    const d = P.dir;
    const need = inlineNeed(l);
    const base = Math.max(50, need ? need + 20 : 0);
    const vert = d === 'N' || d === 'S';
    const cands = [];
    const gxs = vert ? [30, base, base + 80, base + 170] : [base, base + 60, base + 140, base + 240];
    const v0 = Math.max(50, snap(need ? need + 30 : 0));
    const gys = vert ? [v0, v0 + 60, v0 + 120, v0 + 180].map(v => (d === 'N' ? -v : v)) : [0, -60, 60, -120, 120, -180, 180, -240, 240];
    for (const side of [-1, 1]) {
      for (const gx of gxs) {
        for (const gy of gys) {
          const cx = snap(P.x + side * (gx + halfW)), cy = snap(P.y + gy);
          let cost = gx * 0.4 + Math.abs(gy) * 0.5;
          if (!vert && side !== (d === 'W' ? -1 : 1)) cost += 600;
          if ((n.dir === 'in') === (side > 0)) cost += 40;
          cands.push({ x: cx, y: cy, side, cost, end: { x: cx - side * halfW, y: cy } });
        }
      }
    }
    const ignore = new Set([on.key]);
    let best = null;
    for (const c of cands) {
      const box = grow(boxOf(c.x - halfW, c.y - halfH, n.w, n.h), 10);
      let pen = c.cost;
      for (const o of ctx.occ) if (hit(box, o)) pen += o.kind === 'label' ? 600 : o.kind === 'reserve' ? 900 : 3000;
      for (const s of ctx.segs) if (hit(box, segBox(s, 3))) pen += 900;
      if (region && !inside(boxOf(c.x - halfW, c.y - halfH, n.w, n.h), region)) pen += 5000;
      // the connecting run (one bend) should not cut through symbols
      const knee = vert ? { x: P.x, y: c.y } : { x: P.x + DIRV[d][0] * STUB, y: c.y };
      pen += segPenalty(ctx, c.end, knee, ignore) * 0.6 + segPenalty(ctx, knee, { x: knee.x, y: P.y }, ignore) * 0.6;
      if (!best || pen < best.pen) best = { c, pen };
    }
    n.x = best.c.x; n.y = best.c.y;
    n.flipX = n.dir === 'in' ? best.c.side > 0 : best.c.side < 0;
  }
  /* ---------------- routing ---------------- */

  function lineEnds(ctx, l) {
    const A = portAbs(l.src.node, l.src.port), B = portAbs(l.dst.node, l.dst.port);
    return { A, B };
  }

  /** Lines sharing a nozzle: the farthest one is the trunk, the others branch off it with a tee. */
  function planTees(lines) {
    const groups = new Map();
    for (const l of lines) {
      for (const [end, role] of [[l.src, 'src'], [l.dst, 'dst']]) {
        if (end.node.kind === 'off') continue;
        const k = end.node.key + '|' + end.port + '|' + role;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push({ l, role });
      }
    }
    for (const l of lines) { l.teeOn = null; l.teeRole = null; }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const dist = e => {
        const o = e.role === 'src' ? e.l.dst : e.l.src;
        const me = e.role === 'src' ? e.l.src : e.l.dst;
        const a = portAbs(me.node, me.port), b = portAbs(o.node, o.port);
        return a && b ? Math.abs(a.x - b.x) + Math.abs(a.y - b.y) : 0;
      };
      g.sort((u, v) => dist(v) - dist(u));
      const trunk = g[0].l;
      for (let i = 1; i < g.length; i++) {
        const b = g[i].l;
        if (b.teeOn) continue;
        b.teeOn = trunk; b.teeRole = g[i].role;
      }
    }
  }

  function routeLines(ctx, lines) {
    const order = lines.slice().sort((a, b) => ((a.teeOn ? 1 : 0) - (b.teeOn ? 1 : 0)) || (a.utility - b.utility) ||
      ((a.back ? 1 : 0) - (b.back ? 1 : 0)) || (a.idx - b.idx));
    // trunks of branches must be routed first
    const done = new Set();
    const queue = order.slice();
    let guard = 0;
    while (queue.length && guard++ < 1000) {
      const l = queue.shift();
      if (l.teeOn && !done.has(l.teeOn) && queue.indexOf(l.teeOn) >= 0) { queue.push(l); continue; }
      routeLine(ctx, l);
      done.add(l);
    }
  }

  function routeLine(ctx, l) {
    const { A, B } = lineEnds(ctx, l);
    if (!A || !B) { ctx.warnings.push(`Line ${l.src.node.ref} → ${l.dst.node.ref}: nozzle not found.`); l.points = null; return; }
    const ex = new Set([l.src.node.key, l.dst.node.key]);
    const boxA = l.src.node.kind === 'exist' || l.src.node.kind === 'equip' || l.src.node.kind === 'off' ? nodeBox(l.src.node) : null;
    const boxB = nodeBox(l.dst.node);
    l.excl0 = 0; l.excl1 = Infinity; l.startTee = false; l.endTee = false; l.hdr0 = 0;
    if (l.teeOn && l.teeOn.points) {
      const T = l.teeOn;
      const shared = l.teeRole === 'src' ? A : B;
      const other = l.teeRole === 'src' ? B : A;
      const otherBox = l.teeRole === 'src' ? boxB : boxA;
      const tp = T.points, TA = arcs(tp), total = TA[TA.length - 1];
      const tNeed = inlineNeed(T, false);
      const hNeed = inlineNeed(T, true); // common-header items (parallel pumps): after the tee
      const approach = { x: other.x + DIRV[other.dir][0] * STUB, y: other.y + DIRV[other.dir][1] * STUB };
      let best = null;
      for (let i = 0; i < tp.length - 1; i++) {
        const a = tp[i], b = tp[i + 1];
        const d = dirOf(a, b);
        if (!d || d === 'D') continue;
        const h = isH(d);
        const lo = h ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]), hi = h ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]);
        if (hi - lo < 30) continue;
        const along = h ? approach.x : approach.y;
        const cs = new Set([PID.clamp(snap(along), lo + 10, hi - 10), snap(lo + 20), snap((lo + hi) / 2), snap(hi - 20)]);
        for (const v of cs) {
          if (v < lo + 10 - 1e-6 || v > hi - 10 + 1e-6) continue;
          const X = h ? { x: v, y: a[1] } : { x: a[0], y: v };
          const ta = arcOf(tp, TA, [X.x, X.y]);
          // the tee must leave the trunk's own in-line items room on the exclusive part
          const excl = l.teeRole === 'src' ? total - ta : ta;
          let pen = excl < tNeed + 20 ? 3000 : 0;
          if (l.teeRole === 'src' ? ta < 25 : total - ta < 25) pen += 400; // too close to the shared nozzle
          if (hNeed && l.teeRole === 'dst' && total - ta < hNeed - 2 * (STUB + 10) + 60) pen += 2500; // room on the common header
          const side = h ? (other.y < X.y ? 'N' : 'S') : (other.x < X.x ? 'W' : 'E');
          const ob = obstaclesFor(ctx, X, other, ex);
          const r = l.teeRole === 'src'
            ? bestRoute(ctx, X, side, other, other.dir, { boxB: otherBox, obstacles: ob, self: T.idx })
            : bestRoute(ctx, other, other.dir, X, side, { boxA: otherBox, obstacles: ob, self: T.idx });
          const need = inlineNeed(l);
          const len = arcs(r.pts)[r.pts.length - 1];
          if (len < need) pen += 1500;
          const sc = r.sc + pen;
          if (!best || sc < best.sc) best = { sc, r, X, ta };
        }
      }
      if (best) {
        l.points = best.r.pts;
        l.teePoint = [best.X.x, best.X.y];
        if (l.teeRole === 'src') { l.startTee = true; T.excl0 = Math.max(T.excl0 || 0, best.ta + 15); }
        else { l.endTee = true; T.excl1 = Math.min(T.excl1 === undefined ? Infinity : T.excl1, best.ta - 15); T.hdr0 = Math.max(T.hdr0 || 0, best.ta + 15); }
        registerSegs(ctx, l.points, l.idx);
        return;
      }
      l.teeOn = null;
    }
    const ob = obstaclesFor(ctx, A, B, ex);
    const r = bestRoute(ctx, A, A.dir, B, B.dir, { boxA, boxB, obstacles: ob, self: l.idx, need: inlineNeed(l) });
    l.points = r.pts;
    registerSegs(ctx, l.points, l.idx);
  }

  /* ---------------- in-line items ---------------- */

  /** Orientation (rot, flipX) of an in-line symbol so that port 0 -> port 1 runs in direction d. */
  function orientInline(def, d) { return orientAll(def, d)[0] || null; }
  /** Every orientation that runs the item in direction d, preferred first. */
  function orientAll(def, d) {
    const prefs = d === 'E' ? [[0, false]] : d === 'W' ? [[0, true], [180, false]] : d === 'S' ? [[90, false], [270, true]] : [[270, false], [90, true]];
    const all = prefs.concat([[0, false], [90, false], [180, false], [270, false], [0, true], [90, true], [180, true], [270, true]]);
    const out = [];
    const seen = new Set();
    for (const [rot, flipX] of all) {
      if (seen.has(rot + '|' + flipX)) continue;
      seen.add(rot + '|' + flipX);
      const ps = PID.Symbols.portsWorld({ x: 0, y: 0, rot, flipX, flipY: false, scale: 1, symbol: def.id }, def).filter(p => p.kind !== 'signal');
      if (ps.length < 2) continue;
      const v = [ps[1].x - ps[0].x, ps[1].y - ps[0].y];
      const L = Math.hypot(v[0], v[1]) || 1;
      const w = DIRV[d];
      if ((v[0] * w[0] + v[1] * w[1]) / L > 0.999) out.push({ rot, flipX, p0: ps[0], p1: ps[1] });
    }
    return out;
  }

  /** Place the in-line items of a routed line and split it into connected pipe pieces. */
  function placeInline(ctx, l) {
    const pts = l.points;
    const A = arcs(pts), total = A[A.length - 1];
    const items = l.inline.filter(i => !i.branch);
    const placements = [];
    const spans = items.map(it => inlineSpan(it.def));
    // common-header items (parallel pumps, js/quality.js) go after the last branch tee, the line's own items before it
    const nOwn = (l.hdr0 > 0) ? items.filter(i => !i.header).length : items.length;
    const ranges = nOwn < items.length && items.slice(nOwn).every(i => i.header)
      ? [[0, nOwn, l.excl0 || 0, l.excl1], [nOwn, items.length, l.hdr0, undefined]] : [[0, items.length, l.excl0 || 0, l.excl1]];
    for (const [kFrom, kTo, x0, x1] of ranges) {
      if (kTo <= kFrom) continue;
      const e0 = Math.max(0, x0 || 0), e1 = Math.min(total, x1 === undefined ? total : x1);
      const segs = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const d = dirOf(pts[i], pts[i + 1]);
        if (!d || d === 'D') continue;
        const m0 = i === 0 ? (l.startTee ? 16 : STUB + 10) : 16;
        const m1 = i === pts.length - 2 ? (l.endTee ? 16 : STUB + 10) : 16;
        const u0 = Math.max(A[i] + m0, e0), u1 = Math.min(A[i + 1] - m1, e1);
        segs.push({ i, d, u0, u1, len: u1 - u0, h: isH(d) });
      }
      const gaps = inlineGaps(items);
      const need = spans.slice(kFrom, kTo).reduce((s, v) => s + v, 0) + gaps.slice(kFrom + 1, kTo).reduce((s, v) => s + v, 0);
      // crossings with other pipes (and close parallel runs) are no place for a valve body
      const blocked = new Map();
      for (const s of segs) {
        const a = pts[s.i], b = pts[s.i + 1];
        const list = [];
        for (const o of ctx.segs) {
          if (o.owner === l.idx) continue;
          if (s.h !== o.h) {
            const H = s.h ? [a, b] : [o.a, o.b], V = s.h ? [o.a, o.b] : [a, b];
            const x = V[0][0], y = H[0][1];
            if (x >= Math.min(H[0][0], H[1][0]) - 1 && x <= Math.max(H[0][0], H[1][0]) + 1 &&
                y >= Math.min(V[0][1], V[1][1]) - 1 && y <= Math.max(V[0][1], V[1][1]) + 1) {
              const v = s.h ? x : y;
              const t = A[s.i] + Math.abs(v - (s.h ? a[0] : a[1]));
              list.push([t - 8, t + 8]);
            }
          } else {
            const dd = s.h ? Math.abs(a[1] - o.a[1]) : Math.abs(a[0] - o.a[0]);
            if (dd > 12) continue;
            const lo = Math.max(Math.min(s.h ? a[0] : a[1], s.h ? b[0] : b[1]), Math.min(s.h ? o.a[0] : o.a[1], s.h ? o.b[0] : o.b[1]));
            const hi = Math.min(Math.max(s.h ? a[0] : a[1], s.h ? b[0] : b[1]), Math.max(s.h ? o.a[0] : o.a[1], s.h ? o.b[0] : o.b[1]));
            if (hi <= lo) continue;
            const t0 = A[s.i] + Math.abs(lo - (s.h ? a[0] : a[1])), t1 = A[s.i] + Math.abs(hi - (s.h ? a[0] : a[1]));
            list.push([Math.min(t0, t1) - 6, Math.max(t0, t1) + 6]);
          }
        }
        blocked.set(s.i, list);
      }
      const layoutAt = (seg, from, to, start) => {
        let t = start;
        const out = [];
        for (let k = from; k < to; k++) {
          if (k > from) t += gaps[k];
          let c = t + spans[k] / 2;
          c = A[seg.i] + snap(c - A[seg.i]);
          if (out.length) {
            const prev = out[out.length - 1];
            const min = prev.c + spans[prev.k] / 2 + gaps[k] * 0.75 + spans[k] / 2;
            while (c < min - 0.5) c += GRID;
          }
          out.push({ k, c, seg });
          t = c + spans[k] / 2;
        }
        const first = out[0], last = out[out.length - 1];
        if (first.c - spans[first.k] / 2 < seg.u0 - 1 || last.c + spans[last.k] / 2 > seg.u1 + 1) return null;
        const bl = blocked.get(seg.i) || [];
        for (const p of out) {
          const lo = p.c - spans[p.k] / 2 - 6, hi = p.c + spans[p.k] / 2 + 6;
          if (bl.some(r => r[1] > lo && r[0] < hi)) return null;
        }
        return out;
      };
      // centre the group on the usable part of the segment, slide it off crossings, keep grid positions
      const fits = (seg, from, to) => {
        let w = 0;
        for (let k = from; k < to; k++) w += spans[k] + (k > from ? gaps[k] : 0);
        if (w > seg.len + 0.5) return null;
        // pump discharge: the valves sit close to the pump (check valve first), other lines: centred
        const centre = from === 0 && pumpRun(l) ? seg.u0 + Math.min(pumpRun(l), (seg.len - w) / 2) : seg.u0 + (seg.len - w) / 2;
        for (let dd = 0; dd <= seg.len - w + 2 * GRID; dd += GRID / 2) {
          for (const s0 of dd ? [centre - dd, centre + dd] : [centre]) {
            if (s0 < seg.u0 - GRID || s0 + w > seg.u1 + GRID) continue;
            const r = layoutAt(seg, from, to, s0);
            if (r) return r;
          }
        }
        return null;
      };
      if (PID.AutoDraw && PID.AutoDraw.debug) (ctx.dbg = ctx.dbg || []).push({ line: l.src.node.ref + '>' + l.dst.node.ref, need, spans, gaps, segs: segs.map(s => [s.i, s.d, Math.round(s.u0), Math.round(s.u1)]), blocked: Array.from(blocked.entries()) });
      let done = false;
      const single = segs.filter(s => s.len >= need - 0.5).sort((a, b) => ((b.h ? 1 : 0) - (a.h ? 1 : 0)) || (b.len - a.len));
      for (const s of single) {
        const r = fits(s, kFrom, kTo);
        if (r) { placements.push(...r); done = true; break; }
      }
      if (!done) {
        // flow order across segments: as many as fit on each
        let k = kFrom;
        for (const s of segs) {
          if (k >= kTo) break;
          for (let j = kTo; j > k; j--) {
            const r = fits(s, k, j);
            if (r) { placements.push(...r); k = j; break; }
          }
        }
        if (k < kTo) {
          // last resort (a short branch into a shared nozzle): tighter end margins and crossings allowed, so an item is
          // never dropped; flow order is kept (only segments after the last placed one)
          const lastSeg = placements.length ? Math.max(...placements.map(p => p.seg.i)) : -1;
          const lastC = placements.length ? Math.max(...placements.map(p => p.c + spans[p.k] / 2)) : -Infinity;
          for (const s0 of segs) {
            if (k >= kTo) break;
            if (s0.i < lastSeg) continue;
            const s = Object.assign({}, s0, { u0: Math.max(A[s0.i] + 8, s0.i === lastSeg ? lastC + 6 : -Infinity, e0), u1: Math.min(A[s0.i + 1] - 8, e1) });
            s.len = s.u1 - s.u0;
            if (s.len <= 0) continue;
            for (let j = kTo; j > k; j--) {
              let w = 0;
              for (let q = k; q < j; q++) w += spans[q] + (q > k ? gaps[q] * 0.75 : 0);
              if (w > s.len + 0.5) continue;
              const out = [];
              let c = s.u0 + (s.len - w) / 2;
              for (let q = k; q < j; q++) { if (q > k) c += gaps[q] * 0.75; out.push({ k: q, c: c + spans[q] / 2, seg: s }); c += spans[q]; }
              placements.push(...out); k = j; break;
            }
          }
        }
        if (k < kTo) {
          ctx.warnings.push(`Line ${l.src.node.ref} → ${l.dst.node.ref}: not enough straight run for ${kTo - k} in-line item(s).`);
        }
      }
    }    // components + pieces
    placements.sort((a, b) => a.c - b.c);
    const pieces = [];
    let cursor = 0;
    let fromConn = l.fromConn !== undefined ? l.fromConn : l.startTee ? { item: '@tee', port: 'tee' } : { item: ctx.compByKey.get(l.src.node.key).id, port: l.src.port };
    for (const pl of placements) {
      const it = items[pl.k];
      const d = pl.seg.d;
      const span = spans[pl.k];
      const mid = pointAt(pts, A, pl.c);
      // of the orientations that run with the flow, the one whose actuator and tag hit the least
      let comp = null, bestPen = Infinity;
      const opts = orientAll(it.def, d).slice(0, isH(d) ? 1 : 2);
      for (const o of opts) {
        const midOff = { x: (o.p0.x + o.p1.x) / 2, y: (o.p0.y + o.p1.y) / 2 };
        const cand = PID.Model.component(it.sym, clean(mid[0] - midOff.x), clean(mid[1] - midOff.y), {
          id: PID.uid('c'), rot: o.rot, flipX: o.flipX, tag: it.tag, showTag: it.showTag, labelPos: 'bottom',
          props: Object.assign({}, it.props || {}),
        });
        let pen = 0;
        const bb = grow(PID.Symbols.bboxWorld(cand, it.def), -1);
        const lb = it.showTag ? labelBoxOf(cand, it.def) : null;
        for (const q of ctx.occ) {
          if (hit(bb, q)) pen += q.kind === 'label' ? 200 : 1000;
          if (lb && hit(lb, q)) pen += 300;
        }
        if (lb) for (const s of ctx.segs) if (s.owner !== l.idx && hit(lb, segBox(s, 1))) pen += 150;
        if (pen < bestPen) { bestPen = pen; comp = cand; }
      }
      if (!comp) continue;
      ctx.items.push(comp);
      ctx.inlineComp.set(it, comp);
      it.comp = comp;
      const ps = PID.Symbols.portsWorld(comp, it.def).filter(p => p.kind !== 'signal');
      const pin = [clean(ps[0].x), clean(ps[0].y)], pout = [clean(ps[1].x), clean(ps[1].y)];
      const t0 = pl.c - span / 2, t1 = pl.c + span / 2;
      const ptsPiece = subPoly(pts, A, cursor, t0);
      ptsPiece[ptsPiece.length - 1] = pin;
      if (cursor === 0) ptsPiece[0] = pts[0].slice();
      pieces.push({ points: ptsPiece, from: fromConn, to: { item: comp.id, port: ps[0].id } });
      fromConn = { item: comp.id, port: ps[1].id };
      cursor = t1;
      const box = PID.Symbols.bboxWorld(comp, it.def);
      addOcc(ctx, box, 'inl:' + comp.id, 'inline');
      const lb = labelBoxOf(comp, it.def);
      if (lb) addOcc(ctx, grow(lb, 2), 'inl:' + comp.id, 'label');
      // keep the segment the item sits on through the pipe registry (for overlap tests) — already registered
      if (placements[placements.length - 1] === pl) pieces.lastOut = pout;
    }
    const last = subPoly(pts, A, cursor, total);
    if (pieces.lastOut) last[0] = pieces.lastOut;
    last[last.length - 1] = pts[pts.length - 1].slice();
    const toConn = l.toConn !== undefined ? l.toConn : l.endTee ? { item: '@tee', port: 'tee' } : { item: ctx.compByKey.get(l.dst.node.key).id, port: l.dst.port };
    pieces.push({ points: last, from: fromConn, to: toConn });
    l.pieceList = pieces;
  }

  /** Build pipe items of a line after all lines are placed (tees resolved against the trunk's pieces). */
  function buildPipes(ctx, l, lineNo) {
    const pieces = l.pieceList;
    let longest = 0;
    pieces.forEach((p, i) => { const L = arcs(p.points); if (L[L.length - 1] > arcs(pieces[longest].points).slice(-1)[0]) longest = i; });
    const out = [];
    pieces.forEach((p, i) => {
      const id = PID.uid('p');
      p.id = id;
      const toEquip = i === pieces.length - 1 && l.dst.node.kind !== 'off' && !l.endTee;
      const it = PID.Model.pipe(p.points, l.lineType, {
        id, from: p.from, to: p.to, arrow: toEquip && PID.LineTypes.get(l.lineType).group !== 'signal' ? 'end' : 'none',
        lineNo: lineNo || '', showLabel: i === longest,
        props: { size: l.size || '', spec: l.spec || '', fluid: l.fluid || '', insulation: l.insulation || '' },
      });
      out.push(it);
    });
    l.pipeItems = out;
    return out;
  }

  function resolveTees(ctx, lines) {
    for (const l of lines) {
      if (!l.pipeItems) continue;
      for (const [k, end] of [[0, 'from'], [l.pipeItems.length - 1, 'to']]) {
        const p = l.pipeItems[k];
        if (!p[end] || p[end].item !== '@tee') continue;
        const T = l.teeOn;
        const pt = end === 'from' ? p.points[0] : p.points[p.points.length - 1];
        const host = T && T.pipeItems && T.pipeItems.find(q => onPoly(q.points, pt));
        p[end] = host ? { item: host.id, port: 'tee' } : null;
      }
    }
  }

  /* ---------------- branch items (relief valves, vents, drains, gauges on a line) ---------------- */

  function placeBranchItems(ctx, l) {
    const br = l.inline.filter(i => i.branch);
    if (!br.length || !l.pipeItems) return;
    for (const it of br) {
      const ps = processPorts(it.def);
      if (!ps.length) continue;
      const p0 = ps[0];
      const wantAbove = p0.dir === 'S';
      let best = null;
      const search = (dist, edge, step) => {
        for (const [at, pipe] of l.pipeItems.entries()) {
          const pts = pipe.points;
          for (let i = 0; i < pts.length - 1; i++) {
            const d = dirOf(pts[i], pts[i + 1]);
            if (!d || d === 'D' || !isH(d)) continue;
            const lo = Math.min(pts[i][0], pts[i + 1][0]) + edge, hi = Math.max(pts[i][0], pts[i + 1][0]) - edge;
            for (let x = snap(lo); x <= hi; x += step) {
              const y = pts[i][1];
              const py = wantAbove ? y - dist : y + dist;
              const cx = x - (p0.x - it.def.w / 2), cy = py - (p0.y - it.def.h / 2);
              const box = boxOf(cx - it.def.w / 2, cy - it.def.h / 2, it.def.w, it.def.h);
              let over = 0;
              for (const o of ctx.occ) if (hit(grow(box, 6), o)) over += o.kind === 'label' ? 200 : 1500;
              for (const s of ctx.segs) if (hit(grow(box, 4), segBox(s, 2))) over += 700;
              // the branch: not through a symbol or a text, not along another line, better not across one
              const br = grow(boxOf(x, Math.min(y, py), 0, dist), 3);
              for (const o of ctx.occ) if (hit(br, o)) over += o.kind === 'label' ? 200 : 1500;
              for (const s of ctx.segs) if (!(s.h && s.a[1] === y) && hit(br, segBox(s, 1))) over += s.h ? 300 : 1500;
              const pen = over + Math.abs(x - (lo + hi) / 2) * 0.2 + (dist - 50) + (l.inOrder ? at * 100 : 0); // a further piece costs less than an overlap
              if (!best || pen < best.pen) best = { pen, over, cx, cy, tee: [x, y], port: [x, py], pipe };
            }
          }
        }
      };
      search(50, 24, 20);
      // on a drawn line with things around it: nearer to its ends, on a longer branch
      if (l.inOrder && (!best || best.over)) for (const dist of [50, 80, 110, 140]) search(dist, 14, 10);
      if (best && best.over >= 700 && l.inOrder) ctx.warnings.push(`${it.tag || 'The ' + it.def.name.toLowerCase()} is close to other items; check the layout.`);
      if (!best) { ctx.warnings.push(`No room for ${it.def.name} on line ${l.src.node.ref} → ${l.dst.node.ref}.`); continue; }
      const comp = PID.Model.component(it.sym, snap(best.cx), snap(best.cy), { id: PID.uid('c'), tag: it.tag, showTag: it.showTag !== false, labelPos: 'right', props: it.props || {} });
      ctx.items.push(comp);
      const pp = PID.Symbols.port(comp, p0.id, it.def);
      const br1 = PID.Model.pipe([[best.tee[0], best.tee[1]], [clean(pp.x), clean(pp.y)]], l.lineType, {
        id: PID.uid('p'), from: { item: best.pipe.id, port: 'tee' }, to: { item: comp.id, port: p0.id }, arrow: 'none', showLabel: false,
      });
      ctx.items.push(br1);
      addOcc(ctx, PID.Symbols.bboxWorld(comp, it.def), 'br:' + comp.id, 'inline');
      const lb = labelBoxOf(comp, it.def);
      if (lb) addOcc(ctx, grow(lb, 2), 'br:' + comp.id, 'label');
      registerSegs(ctx, br1.points, 'br');
    }
  }

  /* ================================================================================================================
   * Instruments
   * ============================================================================================================== */

  const BUB = 40;          // bubble size
  const BUB_D = 70;        // bubble centre distance from what it measures

  function bubbleBox(x, y) { return boxOf(x - BUB / 2, y - BUB / 2, BUB, BUB); }

  function spotPenalty(ctx, box, ignore, region) {
    let pen = 0;
    const g = grow(box, 8);
    for (const o of ctx.occ) {
      if (ignore && ignore.has(o.owner)) continue;
      if (hit(g, o)) pen += o.kind === 'label' ? 1200 : 3000;
    }
    for (const s of ctx.segs) if (hit(grow(box, 5), segBox(s, 1))) pen += 3000;
    if (region && !inside(box, region)) pen += 4000;
    return pen;
  }
  function segPenalty(ctx, a, b, ignore) {
    // a straight connection line should not cut through other symbols
    const s = { a: [a.x, a.y], b: [b.x, b.y] };
    const sb = segBox(s, 0.5);
    let pen = 0;
    for (const o of ctx.occ) {
      if (ignore && ignore.has(o.owner)) continue;
      if (hit(sb, grow(o, -1))) pen += o.kind === 'label' ? 900 : 2500;
    }
    return pen;
  }

  /** Lines connected to a node (new topology lines and, in append mode, existing pipes). */
  function linesOf(plan, n, dirn) {
    return plan.lines.filter(l => (dirn !== 'in' && l.src.node === n) || (dirn !== 'out' && l.dst.node === n));
  }

  /** Measurement point of an instrument: {node} | {line} | {pipe}. */
  function measurePoint(plan, I) {
    if (I.on.side && !/^L/.test(I.fn) && I.on.node.kind === 'exist' && plan.doc) { // 'P-201 suction' of a drawn pump; a level is in the vessel
      const run = runPieces(plan.doc, I.on.node.item, I.on.side, true, I.on.low);
      if (run.length) return { pipe: run[0], run, nearStart: I.on.side === 'out' };
    }
    // quality hook (js/quality.js): flow loops of parallel pumps measure on the common header
    if (PID.AutoDrawPlus && PID.AutoDrawPlus.measureOn) { try { const r = PID.AutoDrawPlus.measureOn(plan, I); if (r) return r; } catch (e) { console.error('[PID.AutoDraw] measureOn', e); } }
    const v = I.fn.charAt(0);
    const t = I.on;
    if (t.line || t.pipe) return t;
    const n = t.node;
    if (!n) return t;
    const outs = linesOf(plan, n, 'out').filter(isProcessLine), ins = linesOf(plan, n, 'in').filter(isProcessLine);
    if (n.kind === 'off') { const l = outs[0] || ins[0]; return l ? { line: l } : t; }
    const pumpLike = isPumpDef(n.def) || /Compressors/.test(catOf(n.def));
    const hxLike = /Heat Exchangers/.test(catOf(n.def));
    if (v === 'F' || (v === 'P' && pumpLike) || (v === 'T' && hxLike) || (pumpLike && v !== 'S')) {
      const l = outs[0] || ins[0];
      if (l) return { line: l, nearStart: true };
      if (n.kind === 'exist' && plan.doc) {
        const run = runPieces(plan.doc, n.item, 'out');
        if (run.length) return { pipe: run[0], run, nearStart: true };
      }
    }
    if (v === 'A' && !isVesselDef(n.def)) { const l = outs[0] || ins[0]; if (l) return { line: l }; }
    return t;
  }

  function sensorFnOf(fn) {
    const v = fn.charAt(0) === 'P' && fn.charAt(1) === 'D' ? 'PD' : fn.charAt(0);
    if (v === 'H' || v === 'Y' || v === 'K') return null;
    return v + 'T';
  }

  /** Candidate bubble spots around a node box. */
  function nodeSpots(n, box, v, fn) {
    fn = fn || v;
    const out = [];
    const sideCost = { L: [0, 0, 160, 200], P: [40, 40, 0, 220], T: [0, 0, 60, 160], A: [0, 0, 40, 160] }[v] || [0, 0, 40, 160];
    const ys = [];
    for (let t = 0.3; t <= 0.71; t += 0.1) ys.push(snap(box.y + box.h * t));
    // high level / pressure switches and alarms sit high on the vessel, low ones low
    const hiLo = /^[A-Z][A-Z]*H+$/.test(fn.slice(1)) ? -1 : /^[A-Z][A-Z]*L+$/.test(fn.slice(1)) ? 1 : 0;
    const yCost = y => (hiLo ? (hiLo < 0 ? (y - box.y) / box.h : (box.y + box.h - y) / box.h) * 120 : Math.abs(y - (box.y + box.h / 2)) * 0.2);
    const xs = [];
    for (let t = 0.25; t <= 0.76; t += 0.25) xs.push(snap(box.x + box.w * t));
    for (const y of ys) {
      out.push({ x: snap(box.x - BUB_D), y, port: 'e', edge: { x: box.x, y }, cost: sideCost[0] + yCost(y) });
      out.push({ x: snap(box.x + box.w + BUB_D), y, port: 'w', edge: { x: box.x + box.w, y }, cost: sideCost[1] + 5 + yCost(y) });
    }
    for (const x of xs) {
      out.push({ x, y: snap(box.y - BUB_D), port: 's', edge: { x, y: box.y }, cost: sideCost[2] + Math.abs(x - (box.x + box.w / 2)) * 0.2 });
      out.push({ x, y: snap(box.y + box.h + BUB_D), port: 'n', edge: { x, y: box.y + box.h }, cost: sideCost[3] });
    }
    // further out, for crowded equipment
    for (const extra of [60, 120]) {
      for (const y of ys) {
        out.push({ x: snap(box.x - BUB_D - extra), y, port: 'e', edge: { x: box.x, y }, cost: sideCost[0] + extra * 2 });
        out.push({ x: snap(box.x + box.w + BUB_D + extra), y, port: 'w', edge: { x: box.x + box.w, y }, cost: sideCost[1] + 5 + extra * 2 });
      }
      for (const x of xs) out.push({ x, y: snap(box.y - BUB_D - extra), port: 's', edge: { x, y: box.y }, cost: sideCost[2] + extra * 2 });
    }
    return out;
  }

  /** Candidate bubble spots along pipe pieces ({points, id}). */
  function lineSpots(pieces, nearStart) {
    const out = [];
    let arc0 = 0;
    for (const p of pieces) {
      const pts = p.points;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const d = dirOf(a, b);
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const mg = nearStart ? 14 : 20;
        if (d && d !== 'D' && L >= 2 * mg + 4) {
          const h = isH(d);
          const lo = (h ? Math.min(a[0], b[0]) : Math.min(a[1], b[1])) + mg, hi = (h ? Math.max(a[0], b[0]) : Math.max(a[1], b[1])) - mg;
          for (let v = Math.ceil(lo / GRID) * GRID; v <= hi + 1e-6; v += 20) {
            const tee = h ? { x: v, y: a[1] } : { x: a[0], y: v };
            const along = arc0 + Math.abs(h ? v - a[0] : v - a[1]);
            const base = nearStart ? along * 0.25 : 0;
            if (h) {
              out.push({ x: v, y: snap(a[1] - BUB_D), port: 's', tee, pipe: p, cost: base });
              out.push({ x: v, y: snap(a[1] + BUB_D), port: 'n', tee, pipe: p, cost: base + 40 });
            } else {
              out.push({ x: snap(a[0] - BUB_D), y: v, port: 'e', tee, pipe: p, cost: base + 15 });
              out.push({ x: snap(a[0] + BUB_D), y: v, port: 'w', tee, pipe: p, cost: base + 20 });
            }
          }
        }
        arc0 += L;
      }
    }
    return out;
  }

  /** World coordinate where a straight line from the given side meets the drawn outline of an (unrotated)
   *  symbol: side W/E -> x at world y = v, side N/S -> y at world x = v. null when it cannot be told. */
  function outlineAt(item, def, side, v) {
    if (!def || (item.rot || 0) % 360 || item.flipX || item.flipY) return null;
    const k = item.scale || 1;
    const ox = item.x - def.w * k / 2, oy = item.y - def.h * k / 2;
    const horiz = side === 'W' || side === 'E';
    const lv = horiz ? (v - oy) / k : (v - ox) / k;          // local coordinate along the scan line
    let best = null;
    const take = t => { if (!isFinite(t)) return; if (best === null || (side === 'W' || side === 'N' ? t < best : t > best)) best = t; };
    const seg = (x1, y1, x2, y2) => {
      // crossing of the scan line with segment (x1,y1)-(x2,y2): along-axis coordinate
      const a1 = horiz ? y1 : x1, a2 = horiz ? y2 : x2, b1 = horiz ? x1 : y1, b2 = horiz ? x2 : y2;
      if (Math.abs(a2 - a1) < 1e-6) return; // parallel to the scan line (nozzle stubs, roofs seen edge-on)
      const t = (lv - a1) / (a2 - a1);
      if (t < -1e-6 || t > 1 + 1e-6) return;
      take(b1 + (b2 - b1) * t);
    };
    const props = item.props || {};
    for (const s of def.shapes || []) {
      if (s.when && !PID.Symbols.evalWhen(s.when, props)) continue;
      if (s.t === 'text' || s.t === 'image') continue;
      if (s.t === 'rect') { seg(s.x, s.y, s.x, s.y + s.h); seg(s.x + s.w, s.y, s.x + s.w, s.y + s.h); seg(s.x, s.y, s.x + s.w, s.y); seg(s.x, s.y + s.h, s.x + s.w, s.y + s.h); }
      else if (s.t === 'circle' || s.t === 'ellipse') {
        const rx = s.t === 'circle' ? s.r : s.rx, ry = s.t === 'circle' ? s.r : s.ry;
        const d = horiz ? (lv - s.cy) / ry : (lv - s.cx) / rx;
        if (Math.abs(d) <= 1) { const q = Math.sqrt(1 - d * d); if (horiz) { take(s.cx - rx * q); take(s.cx + rx * q); } else { take(s.cy - ry * q); take(s.cy + ry * q); } }
      } else if (s.t === 'line') seg(s.x1, s.y1, s.x2, s.y2);
      else if (s.t === 'polyline' || s.t === 'polygon') {
        const p = s.pts || [];
        for (let i = 0; i < p.length - 1; i++) seg(p[i][0], p[i][1], p[i + 1][0], p[i + 1][1]);
        if (s.t === 'polygon' && p.length > 2) seg(p[p.length - 1][0], p[p.length - 1][1], p[0][0], p[0][1]);
      } else if (s.t === 'path' && s.d) {
        let cmds;
        try { cmds = G.parsePath(s.d); } catch (e) { cmds = []; }
        let cx = 0, cy = 0, sx = 0, sy = 0;
        for (const c of cmds) {
          const a = c.args || [];
          const C = String(c.cmd).toUpperCase();
          let nx = cx, ny = cy;
          if (C === 'M') { nx = a[0]; ny = a[1]; sx = nx; sy = ny; cx = nx; cy = ny; continue; }
          if (C === 'Z') { nx = sx; ny = sy; }
          else if (C === 'H') nx = a[a.length - 1];
          else if (C === 'V') ny = a[a.length - 1];
          else if (a.length >= 2) { nx = a[a.length - 2]; ny = a[a.length - 1]; }
          if (C === 'C' || C === 'S' || C === 'Q' || C === 'A') {
            // curves: a few chords through the control polygon / end point are close enough for a line end
            const mx = C === 'C' ? (a[0] + a[2]) / 2 : C === 'Q' || C === 'S' ? a[0] : (cx + nx) / 2;
            const my = C === 'C' ? (a[1] + a[3]) / 2 : C === 'Q' || C === 'S' ? a[1] : (cy + ny) / 2;
            const hx = (cx + 2 * mx + nx) / 4, hy = (cy + 2 * my + ny) / 4;
            seg(cx, cy, hx, hy); seg(hx, hy, nx, ny);
          } else seg(cx, cy, nx, ny);
          cx = nx; cy = ny;
        }
      }
    }
    if (best === null) return null;
    return horiz ? ox + best * k : oy + best * k;
  }

  function makeBubble(ctx, fn, loop, loc, x, y) {
    const sym = instrumentSymbol(fn, loc);
    const comp = PID.Model.component(sym, snap(x), snap(y), { id: PID.uid('c'), props: { fn, loop, loc } });
    comp.tag = PID.Model.instrumentTag(fn, loop);
    ctx.items.push(comp);
    addOcc(ctx, bubbleBox(comp.x, comp.y), 'b:' + comp.id, 'bubble');
    const b = { comp, def: PID.Symbols.get(sym), used: new Set() };
    ctx.bubbles.push(b);
    return b;
  }
  function bubblePort(b, id) { const p = PID.Symbols.port(b.comp, id, b.def); return { x: clean(p.x), y: clean(p.y), dir: p.dir, id }; }

  function addSignal(ctx, pts, lt, from, to) {
    const it = PID.Model.pipe(pts, lt, { id: PID.uid('p'), from, to, arrow: 'none', showLabel: false });
    ctx.items.push(it);
    registerSegs(ctx, it.points, 'sig');
    return it;
  }

  /** Pick a free bubble position from candidates; returns the best candidate. */
  function chooseSpot(ctx, cands, ignore, region, conn) {
    let best = null;
    for (const c of cands) {
      const box = bubbleBox(c.x, c.y);
      let pen = c.cost + spotPenalty(ctx, box, ignore, region);
      if (conn) pen += conn(c);
      if (!best || pen < best.pen) best = Object.assign({ pen }, c);
    }
    if (PID.AutoDraw && PID.AutoDraw.debug) (ctx.dbg = ctx.dbg || []).push({ n: cands.length, best: best && { x: best.x, y: best.y, pen: best.pen, cost: best.cost } });
    return best;
  }

  function placeInstrument(ctx, plan, I, region) {
    const mp = measurePoint(plan, I);
    const v = I.fn.charAt(0);
    const isCtrl = RE_CONTROLLER.test(I.fn) && I.fn.length >= 2;
    const sFn = isCtrl && I.transmitter ? sensorFnOf(I.fn) : null;
    const loop = I.loopNo;
    const sensorFn = sFn || I.fn;
    const sensorLoc = sFn ? 'field' : I.loc;
    // ---- sensor bubble at the measurement point
    let sensor = null;
    if (mp.node) {
      const n = mp.node;
      const comp = ctx.compByKey.get(n.key);
      const box = comp ? PID.Symbols.bboxWorld(comp, n.def) : nodeBox(n);
      const ignore = new Set([n.key]);
      const cands = nodeSpots(n, box, v, I.fn);
      const best = chooseSpot(ctx, cands, ignore, region, c => {
        const bp = { x: c.x + (c.port === 'e' ? 20 : c.port === 'w' ? -20 : 0), y: c.y + (c.port === 's' ? 20 : c.port === 'n' ? -20 : 0) };
        return segPenalty(ctx, bp, c.edge, ignore);
      });
      sensor = makeBubble(ctx, sensorFn, loop, sensorLoc, best.x, best.y);
      const bp = bubblePort(sensor, best.port);
      sensor.used.add(best.port);
      const edge = { x: clean(best.edge.x), y: clean(best.edge.y) };
      // a free nozzle on that side right at the connection point is used, else the line ends on the shell outline
      let toConn = null;
      for (const p of PID.Symbols.portsWorld(comp, n.def)) {
        if (p.kind === 'signal') continue;
        if (Math.abs(p.x - edge.x) < 1 && Math.abs(p.y - edge.y) < 1) { toConn = { item: comp.id, port: p.id }; break; }
      }
      if (!toConn) {
        const side = best.port === 'e' ? 'W' : best.port === 'w' ? 'E' : best.port === 's' ? 'N' : 'S';
        const o = outlineAt(comp, n.def, side, side === 'W' || side === 'E' ? edge.y : edge.x);
        if (o !== null) { if (side === 'W' || side === 'E') edge.x = clean(o); else edge.y = clean(o); }
      }
      addSignal(ctx, [[bp.x, bp.y], [edge.x, edge.y]], 'connection', { item: sensor.comp.id, port: best.port }, toConn);
    } else {
      const pieces = mp.line ? (mp.line.pipeItems || []) : mp.run ? [].concat(...mp.run.map(p => piecesNow(ctx, p))) : mp.pipe ? piecesNow(ctx, mp.pipe) : [];
      if (!pieces.length) { ctx.warnings.push(`${I.fn}: measured line not drawn.`); return; }
      const cands = lineSpots(pieces, mp.nearStart);
      const best = chooseSpot(ctx, cands, null, region, c => segPenalty(ctx, { x: c.x, y: c.y }, c.tee, null) * 0);
      if (!best) { ctx.warnings.push(`${I.fn}: no room on the line.`); return; }
      sensor = makeBubble(ctx, sensorFn, loop, sensorLoc, best.x, best.y);
      const bp = bubblePort(sensor, best.port);
      sensor.used.add(best.port);
      addSignal(ctx, [[bp.x, bp.y], [best.tee.x, best.tee.y]], 'connection', { item: sensor.comp.id, port: best.port }, { item: best.pipe.id, port: 'tee' });
    }
    if (!isCtrl) return;
    // ---- controller + final element
    const target = I.valveComp || null;
    const tdef = target ? (I.valveDef || PID.Symbols.get(target.symbol)) : null;
    const sig = target && tdef ? PID.Symbols.portsWorld(target, tdef).find(p => p.id === 'sig' || p.id === 'power') : null;
    let ctrl = sensor;
    if (sFn) {
      let cands = [];
      if (sig) {
        const dv = DIRV[sig.dir] || [0, -1];
        for (const dist of [70, 110, 150]) {
          for (const off of [0, -60, 60, -120, 120]) {
            const px = -dv[1], py = dv[0];
            cands.push({ x: snap(sig.x + dv[0] * dist + px * off), y: snap(sig.y + dv[1] * dist + py * off), cost: dist * 0.5 + Math.abs(off) * 0.8 });
          }
        }
      } else {
        const s = sensor.comp;
        for (const [dx, dy, c] of [[0, -90, 0], [90, 0, 20], [-90, 0, 20], [0, 90, 50], [90, -90, 30], [-90, -90, 30], [0, -150, 60]]) {
          cands.push({ x: s.x + dx, y: s.y + dy, cost: c });
        }
      }
      const ign = new Set(target ? ['inl:' + target.id, 'x:' + target.id] : []);
      const best = chooseSpot(ctx, cands, ign, region, c => (sig ? segPenalty(ctx, { x: c.x, y: c.y }, { x: c.x, y: sig.y }, ign) + segPenalty(ctx, { x: c.x, y: sig.y }, sig, ign) : segPenalty(ctx, { x: c.x, y: c.y }, sensor.comp, ign)) * 0.5);
      ctrl = makeBubble(ctx, I.fn, loop, I.loc, best.x, best.y);
      // transmitter -> controller
      const a = sensor.comp, b = ctrl.comp;
      const dx = b.x - a.x, dy = b.y - a.y;
      const pick = (bub, vx, vy) => {
        const order = Math.abs(vy) >= Math.abs(vx) ? [vy < 0 ? 'n' : 's', vx < 0 ? 'w' : 'e', vx < 0 ? 'e' : 'w'] : [vx < 0 ? 'w' : 'e', vy < 0 ? 'n' : 's', vy < 0 ? 's' : 'n'];
        return order.find(p => !bub.used.has(p)) || order[0];
      };
      const wantCtrlValvePort = sig ? (OPP[sig.dir] === 'S' ? 's' : OPP[sig.dir] === 'N' ? 'n' : OPP[sig.dir] === 'E' ? 'e' : 'w') : null;
      if (wantCtrlValvePort) ctrl.used.add(wantCtrlValvePort);
      // the pair of bubble ports with the cheapest route (short, few bends, no detours round the bubbles)
      let bestPair = null;
      const ob = obstaclesFor(ctx, { x: a.x, y: a.y }, { x: b.x, y: b.y }, new Set(['b:' + a.id, 'b:' + b.id]));
      const pref = pick(sensor, dx, dy) + pick(ctrl, -dx, -dy);
      for (const pa of ['n', 'e', 's', 'w']) {
        if (sensor.used.has(pa)) continue;
        for (const pb of ['n', 'e', 's', 'w']) {
          if (ctrl.used.has(pb)) continue;
          const A = bubblePort(sensor, pa), B = bubblePort(ctrl, pb);
          const r = bestRoute(ctx, A, A.dir, B, B.dir, { boxA: bubbleBox(a.x, a.y), boxB: bubbleBox(b.x, b.y), obstacles: ob, quick: true });
          const sc = r.sc + (pa + pb === pref ? -5 : 0);
          if (!bestPair || sc < bestPair.sc) bestPair = { sc, pa, pb, r };
        }
      }
      const pa = bestPair ? bestPair.pa : pick(sensor, dx, dy), pb = bestPair ? bestPair.pb : pick(ctrl, -dx, -dy);
      sensor.used.add(pa); ctrl.used.add(pb);
      const PA = bubblePort(sensor, pa), PB = bubblePort(ctrl, pb);
      const r = bestRoute(ctx, PA, PA.dir, PB, PB.dir, { boxA: bubbleBox(a.x, a.y), boxB: bubbleBox(b.x, b.y), obstacles: ob });
      addSignal(ctx, r.pts, 'electric', { item: a.id, port: pa }, { item: b.id, port: pb });
      if (wantCtrlValvePort) ctrl.used.delete(wantCtrlValvePort);
    }
    if (target && sig) {
      const pc = sig ? (OPP[sig.dir] === 'S' ? 's' : OPP[sig.dir] === 'N' ? 'n' : OPP[sig.dir] === 'E' ? 'e' : 'w') : 's';
      const port = ctrl.used.has(pc) ? ['s', 'e', 'w', 'n'].find(p => !ctrl.used.has(p)) : pc;
      ctrl.used.add(port);
      const A = bubblePort(ctrl, port);
      const lt = I.signal && PID.LineTypes[I.signal] ? I.signal : /^(dcs|dcsBehind|plc|computer)$/.test(I.loc) ? 'electric' : 'pneumatic';
      const tb = PID.Symbols.bboxWorld(target, tdef);
      const ob = obstaclesFor(ctx, A, sig, new Set(['b:' + ctrl.comp.id]));
      const r = bestRoute(ctx, A, A.dir, { x: sig.x, y: sig.y }, sig.dir, { boxA: bubbleBox(ctrl.comp.x, ctrl.comp.y), boxB: tb, obstacles: ob.filter(o => !hit(o, grow(tb, -1))) });
      addSignal(ctx, r.pts, lt, { item: ctrl.comp.id, port }, { item: target.id, port: sig.id });
    } else if (target && !sig) {
      // equipment without an actuator port: signal ends on its outline
      const tb = PID.Symbols.bboxWorld(target, tdef);
      const port = ['s', 'n', 'e', 'w'].find(p => !ctrl.used.has(p)) || 's';
      const A = bubblePort(ctrl, port);
      const edge = { x: PID.clamp(A.x, tb.x + 5, tb.x + tb.w - 5), y: A.y < tb.y ? tb.y : tb.y + tb.h };
      const r = bestRoute(ctx, A, A.dir, edge, A.y < tb.y ? 'N' : 'S', { obstacles: [] });
      addSignal(ctx, r.pts, 'electric', { item: ctrl.comp.id, port }, null);
    }
  }

  /* ================================================================================================================
   * Plan preparation (once per layout call)
   * ============================================================================================================== */

  function linkControlValves(N, warnings) {
    const allInline = [];
    for (const l of N.lines) for (const it of l.inline) allInline.push({ l, it });
    const tagsUsed = N.tags;
    // flow, pressure, temperature and analysis loops claim their lines before level loops
    const prio = { F: 0, P: 1, T: 2, A: 3, L: 4 };
    const ordered = N.instruments.slice().sort((a, b) => (prio[a.fn.charAt(0)] ?? 5) - (prio[b.fn.charAt(0)] ?? 5));
    const numFrom = s => { const m = /(\d{2,5})/.exec(str(s)); return m ? m[1] : null; };
    const onNodeOf = I => I.on.node || (I.on.line ? (I.on.line.src.node.kind !== 'off' ? I.on.line.src.node : I.on.line.dst.node) : null);
    for (const I of N.instruments) if (I.loop) tagsUsed.loops.add(I.fn.charAt(0) + '|' + I.loop);
    for (const I of N.instruments) {
      const onNode = onNodeOf(I);
      I.loopNo = I.loop || tagsUsed.loop(I.fn, numFrom(I.controls) || numFrom(onNode && onNode.tag));
    }
    for (const I of ordered) {
      const v = I.fn.charAt(0);
      const onNode = onNodeOf(I);
      const isCtrl = RE_CONTROLLER.test(I.fn) && I.fn.length >= 2;
      if (!isCtrl) continue;
      const want = I.controls;
      // 1) an equipment / existing component by tag
      if (want) {
        const hitInline = allInline.find(x => x.it.tag && up(x.it.tag) === up(want));
        if (hitInline) { I.valveItem = hitInline.it; continue; }
        const eq = N.nodes.find(n => (n.kind === 'equip' || n.kind === 'exist') && (up(n.tag) === up(want) || up(n.ref) === up(want)));
        if (eq) { I.valveNode = eq; continue; }
        if (N.doc) {
          const c = N.doc.findByTag(want);
          if (c && c.type === 'component') { I.valveExisting = c; continue; }
        }
      }
      if (v === 'H') continue;
      const tag = want && /^[A-Z]{1,3}V-?\d+/i.test(want) ? up(want) : `${v === 'P' && I.fn.charAt(1) === 'D' ? 'PD' : v}V-${I.loopNo}`;
      // 2) an untagged control valve on a related line
      const related = relatedLines(N, I, v);
      let cv = null;
      for (const l of related) {
        cv = l.inline.find(it => !it.tag && isControlValveDef(it.def));
        if (cv) break;
      }
      if (cv) { cv.tag = tag; cv.showTag = true; I.valveItem = cv; tagsUsed.take(tag); continue; }
      // 3) a new control valve on the most relevant line that has none yet
      const l = related.find(x => !x.inline.some(it => isControlValveDef(it.def))) || related[0];
      if (l) {
        const def = PID.Symbols.get('valve.control');
        const it = { sym: 'valve.control', def, tag, showTag: true, props: { fail: v === 'P' ? 'FO' : 'FC' }, auto: true };
        l.inline.push(it);
        I.valveItem = it;
        tagsUsed.take(tag);
      } else if (I.on.pipe || (onNode && onNode.kind === 'exist')) {
        I.valveOnExisting = { tag };
      } else {
        warnings.push(`${I.fn}-${I.loopNo}: no line found for its control valve.`);
      }
    }
  }

  /** Candidate lines for the final control element of a loop, best first. */
  function relatedLines(N, I, v) {
    if (I.on.line) return [I.on.line];
    const n = I.on.node;
    if (!n) return [];
    const outs = N.lines.filter(l => l.src.node === n), ins = N.lines.filter(l => l.dst.node === n);
    const proc = ls => ls.filter(l => !l.utility);
    const utilIn = ins.filter(l => l.utility);
    const isGas = l => RE_GAS.test(norm(l.fluid)) || /^(top|overhead|vapou?r|gas|offgas)$/i.test(str(l.src.hint));
    // a level / flow valve belongs on the pump discharge, not on the suction
    const follow = ls => {
      const out = [];
      for (const l of ls) {
        if (l && l.dst.node.def && isPumpDef(l.dst.node.def)) out.push(...N.lines.filter(x => x.src.node === l.dst.node && !x.utility));
        else out.push(l);
      }
      return out;
    };
    const uniq = ls => ls.filter((l, i) => l && ls.indexOf(l) === i);
    switch (v) {
      case 'L': {
        // product draw-off rather than reflux / recycle
        const liq = follow(proc(outs).filter(l => !isGas(l)));
        liq.sort((a, b) => (a.dst.node.kind === 'off' ? -1 : 0) - (b.dst.node.kind === 'off' ? -1 : 0));
        return uniq(liq.concat(proc(ins)));
      }
      case 'F': return uniq(follow(proc(outs)).concat(proc(ins)));
      case 'P': return uniq(proc(outs).filter(isGas).concat(follow(proc(outs)), proc(ins)));
      case 'T': return uniq(utilIn.concat(proc(ins), proc(outs)));
      case 'A': return uniq(proc(ins).slice().reverse().concat(proc(outs)));
      default: return uniq(proc(outs).concat(proc(ins)));
    }
  }
  /* ================================================================================================================
   * Edits on existing pipes (append mode): in-line items onto a drawn line, control valves for new loops
   * ============================================================================================================== */

  /** Existing pipe pieces between two components, following the line through in-line components. */
  function pipePath(doc, fromId, toId) {
    const seen = new Set();
    let frontier = doc.pipes().filter(p => p.from && p.from.item === fromId).map(p => [p]);
    for (let depth = 0; depth < 12 && frontier.length; depth++) {
      const next = [];
      for (const path of frontier) {
        const p = path[path.length - 1];
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        if (!p.to) continue;
        if (p.to.item === toId) return path;
        const c = doc.get(p.to.item);
        const def = c && c.type === 'component' ? doc.symbolDef(c) : null;
        if (!def || !def.inline) continue;
        for (const q of doc.pipes()) if (q.from && q.from.item === c.id) next.push(path.concat([q]));
      }
      frontier = next;
    }
    return null;
  }
  const pipeLen = p => { const A = arcs(p.points); return A[A.length - 1]; };

  const ON_BRANCH = /^relief\.|^pipe\.(vent|drain)$|^elem\.(gauge|sample)/;
  const NEAR = { out: ['from', 'to'], in: ['to', 'from'] };
  /** The pipes at an item where flow leaves (dir 'out') or enters ('in'). */
  const pipesAt = (doc, id, dir) => doc.pipes().filter(q => q[NEAR[dir][0]] && q[NEAR[dir][0]].item === id && PID.LineTypes.get(q.lineType).group !== 'signal');
  /** From a pipe on, through in-line items: {run: [pipe], defs: [what it passes and where it ends], port: where it ends}. */
  function runFrom(doc, p, dir) {
    const run = [], defs = [];
    let port = '';
    while (p && !run.includes(p) && run.length < 12) {
      run.push(p);
      const far = p[NEAR[dir][1]], c = far && doc.get(far.item), def = c && c.type === 'component' ? doc.symbolDef(c) : null;
      if (def) defs.push(def);
      port = far ? far.port : '';
      p = def && def.inline ? pipesAt(doc, c.id, dir)[0] : null;
    }
    return { run, defs, port };
  }
  /** The pipe pieces of the run leaving or entering a component, through in-line items: a process line before a utility
   *  line, with `low` one at the bottom first. A line to a relief device is not meant (one with a rupture disc in it that
   *  goes on to equipment is); one to a vent, drain or gauge, or from a relief valve, only with `any` and without another. */
  function runPieces(doc, start, dir, any, low) {
    const def = doc.symbolDef(start), ports = PID.Symbols.portsWorld(start, def), at = p => (ports.find(q => q.id === p[NEAR[dir][0]].port) || {}).dir;
    const rank = p => (p.lineType === 'utility' ? 2 : 0) + (low && at(p) !== 'S' ? 1 : 0) + nozzleRank(def, p[NEAR[dir][0]].port, dir);
    let other = null;
    for (const p of pipesAt(doc, start.id, dir).sort((a, b) => rank(a) - rank(b))) {
      const { run, defs, port } = runFrom(doc, p, dir), relief = defs.filter(d => /^relief\./.test(d.id)), end = defs[defs.length - 1];
      const disc = relief.length && relief.every(d => d.id === 'relief.rupture') && end.equipment && (dir === 'in' || at(p) !== 'N' || isPumpDef(def));
      if (disc || !defs.some(d => ON_BRANCH.test(d.id))) return run;
      if (relief.length && !(dir === 'in' && !end.inline && port === 'out')) continue;
      other = other || run;
    }
    return any && other ? other : [];
  }
  const longestOf = list => list.slice().sort((a, b) => pipeLen(b) - pipeLen(a))[0] || null;

  /** Outlet pipe of an existing component; a level / flow valve goes on the pump discharge after a suction line. */
  function outletPipe(doc, comp, v) {
    const follow = v === 'L' || v === 'F';
    let p = runPieces(doc, comp, 'out', false, v === 'L')[0];
    if (p && follow && p.to) {
      const c = doc.get(p.to.item);
      if (c && c.type === 'component' && isPumpDef(doc.symbolDef(c))) p = runPieces(doc, c, 'out')[0] || p;
    }
    return p || null;
  }
  function inletPipe(doc, comp, utility) {
    const ins = doc.pipes().filter(q => q.to && q.to.item === comp.id && PID.LineTypes.get(q.lineType).group !== 'signal');
    return (utility && ins.find(q => q.lineType === 'utility')) || ins[0] || null;
  }

  /** Is the tag of an item on a line drawn when nobody asked for it? */
  const showsTag = it => !!it.tag || isControlValveDef(it.def) || /Primary Elements|Relief/.test(catOf(it.def));
  /** The pieces of a drawn pipe, as they are after items were put into it. */
  const piecesNow = (ctx, p) => (ctx.splitPieces && ctx.splitPieces.get(p.id)) || [p];

  /** The items of an edit. With `side` (a side of an item, not given pieces of a line) no relief valve: which piece is
   *  safe for it is for PID.AIEdit to say. */
  function resolveItems(list, warnings, side) {
    const out = [];
    for (const it of arr(list)) {
      const o = isObj(it) ? it : { kind: it };
      const sym = resolveSymbol(o.kind || o.type || o.symbol);
      const def = sym && PID.Symbols.get(sym);
      if (!def || (!def.inline && !ON_BRANCH.test(def.id)) || (side && !def.inline && /^relief\./.test(def.id))) { warnings.push(`"${o.kind}" cannot be inserted into a line.`); continue; }
      const item = { sym, def, tag: str(o.tag).trim().toUpperCase(), props: isObj(o.props) ? o.props : {}, branch: goesOnBranch(def) };
      item.showTag = item.branch ? showsTag(item) : !!item.tag || isControlValveDef(def);
      out.push(item);
    }
    return out;
  }

  function collectEdits(N, topology, warnings) {
    const doc = N.doc;
    if (!doc) return [];
    const edits = [];
    const add = (pipe, items, alts) => {
      if (!pipe || !items.length) return;
      const e = edits.find(x => x.pipe === pipe);
      if (e) e.items.push(...items); else edits.push({ pipe, items, alts: (alts || []).filter(p => p !== pipe) });
    };
    // explicit edits: {on: 'P-101', side: 'out'|'in', inline: [...]}, or {pipes: [ids], inline: [...]}
    for (const E of arr(topology && topology.edits).filter(isObj)) {
      if (E.pipes) { const run = E.pipes.map(id => doc.get(id)).filter(Boolean); add(run[0], resolveItems(E.inline, warnings), run); continue; }
      const c = doc.findByTag(str(E.on));
      if (!c || c.type !== 'component') { warnings.push(`${E.on || 'Item'} is not on the drawing.`); continue; }
      const run = runPieces(doc, c, E.side === 'in' ? 'in' : 'out', true).sort((a, b) => pipeLen(b) - pipeLen(a));
      const p = run[0];
      if (!p) { warnings.push(`${c.tag} has no ${E.side === 'in' ? 'inlet' : 'outlet'} line to put the items on.`); continue; }
      add(p, resolveItems(E.inline, warnings, true), run);
    }
    // a new line between two drawn items that are already connected: the items go onto the existing line
    for (const l of N.lines.slice()) {
      if (l.src.node.kind !== 'exist' || l.dst.node.kind !== 'exist') continue;
      const path = pipePath(doc, l.src.node.item.id, l.dst.node.item.id) || pipePath(doc, l.dst.node.item.id, l.src.node.item.id);
      if (!path) continue;
      N.lines.splice(N.lines.indexOf(l), 1);
      const items = l.inline;
      for (const it of items) if (it.showTag === undefined) it.showTag = !!it.tag || isControlValveDef(it.def);
      if (!items.length) { warnings.push(`${l.src.node.ref} and ${l.dst.node.ref} are already connected.`); continue; }
      const sorted = path.slice().sort((a, b) => pipeLen(b) - pipeLen(a));
      add(sorted[0], items, sorted);
    }
    // control valves of new loops on drawn equipment
    for (const I of N.instruments) {
      if (!I.valveOnExisting) continue;
      const v = I.fn.charAt(0);
      let p = null;
      if (I.on.pipe) p = I.on.pipe; // of the pieces between two items the longest
      else if (I.on.node && I.on.node.kind === 'exist') {
        const c = I.on.node.item;
        const out = v === 'T' || (I.on.side === 'in' && !isPumpDef(I.on.node.def)) ? null : outletPipe(doc, c, v);
        p = out || inletPipe(doc, c, v === 'T');
        if (p) p = longestOf(runFrom(doc, p, out ? 'out' : 'in').run);
      }
      if (!p) { warnings.push(`${I.fn}-${I.loopNo}: no line found for its control valve.`); continue; }
      const def = PID.Symbols.get('valve.control');
      const it = { sym: 'valve.control', def, tag: I.valveOnExisting.tag, showTag: true, props: { fail: v === 'P' ? 'FO' : 'FC' } };
      I.valveItem = it;
      N.tags.take(it.tag);
      add(p, [it], I.on.run);
    }
    for (const e of edits) for (const it of e.items) if (!it.tag) it.tag = it.def.tagPrefix ? N.tags.next(it.def.tagPrefix) : '';
    return edits;
  }

  /** Put items on an existing pipe: the in-line ones into it, then each of the others on a short branch off it. */
  function applyEdit(ctx, plan, e) {
    const branch = e.items.filter(i => i.branch), inline = e.items.filter(i => !i.branch);
    if (inline.length) applyInline(ctx, plan, Object.assign({}, e, { items: inline }));
    if (!branch.length) return;
    const end = c => { const it = c && plan.doc.get(c.item); return { node: { ref: (it && it.tag) || 'line' } }; };
    const pipeItems = [e.pipe].concat(e.alts || []).map(p => piecesNow(ctx, p)).flat();
    placeBranchItems(ctx, { inline: branch, pipeItems, inOrder: true, lineType: e.pipe.lineType, src: end(e.pipe.from), dst: end(e.pipe.to) });
  }

  /** In-line items cut the pipe: it keeps its id for the first piece, the rest are new pipes. */
  function applyInline(ctx, plan, e) {
    // the preferred piece first, then the other pieces of the same run, until the items fit; a locked line is not cut
    const all = [e.pipe].concat(e.alts || []), free = all.filter(q => !PID.isLocked(q, plan.doc));
    for (const cand of free) {
      const mark = { items: ctx.items.length, occ: ctx.occ.length, warn: ctx.warnings.length, upd: ctx.updates.length };
      const placed = applyEditOn(ctx, plan, e, cand);
      if (placed >= e.items.length) return;
      ctx.items.length = mark.items; ctx.occ.length = mark.occ; ctx.updates.length = mark.upd; ctx.warnings.length = mark.warn;
    }
    const p = e.pipe;
    const tag = c => { const it = c && plan.doc.get(c.item); return it && it.tag ? it.tag : '?'; };
    ctx.warnings.push(`No room for ${e.items.map(i => i.def.name.toLowerCase()).join(', ')} on line ${p.lineNo || tag(p.from) + ' → ' + tag(p.to)}: ${!free.length ? 'it is locked' : free.length < all.length ? 'the straight runs are taken or locked' : 'the straight runs are taken'}.`);
  }

  function applyEditOn(ctx, plan, e, p) {
    const doc = plan.doc;
    const tagOf = c => { const it = c && doc.get(c.item); return it && it.tag ? it.tag : 'line'; };
    const pseudo = {
      idx: 'x:' + p.id, points: p.points.map(q => [q[0], q[1]]), inline: e.items,
      src: { node: { ref: tagOf(p.from) } }, dst: { node: { ref: tagOf(p.to) } },
      excl0: 0, excl1: undefined, startTee: !!(p.from && p.from.port === 'tee'), endTee: !!(p.to && p.to.port === 'tee'),
      fromConn: p.from ? { item: p.from.item, port: p.from.port } : null, toConn: p.to ? { item: p.to.item, port: p.to.port } : null,
    };
    placeInline(ctx, pseudo);
    const pieces = pseudo.pieceList || [];
    if (pieces.length < 2) { ctx.warnings.push(`No room for ${e.items.map(i => i.def.name.toLowerCase()).join(', ')} on line ${p.lineNo || tagOf(p.from) + ' → ' + tagOf(p.to)}.`); return 0; }
    const arrow = p.arrow || 'none';
    const lens = pieces.map(q => arcs(q.points).slice(-1)[0]);
    const longest = lens.indexOf(Math.max(...lens));
    const list = [];
    pieces.forEach((q, i) => {
      const last = i === pieces.length - 1;
      const a = (arrow === 'end' || arrow === 'both') && last ? 'end' : (arrow === 'start' || arrow === 'both') && i === 0 ? 'start' : 'none';
      if (i === 0) {
        ctx.updates.push({ id: p.id, patch: { points: q.points, to: q.to, arrow: a, labelPos: null, showLabel: p.showLabel !== false && longest === 0 } });
        list.push({ id: p.id, points: q.points });
      } else {
        const it = PID.Model.pipe(q.points, p.lineType, {
          id: PID.uid('p'), from: q.from, to: last ? p.to : q.to, arrow: a, lineNo: p.lineNo || '',
          showLabel: p.showLabel !== false && longest === i, layer: p.layer, color: p.color || null, width: p.width || null, props: PID.clone(p.props || {}),
        });
        ctx.items.push(it);
        list.push({ id: it.id, points: it.points });
      }
    });
    ctx.splitPieces = ctx.splitPieces || new Map();
    ctx.splitPieces.set(p.id, list);
    // branches teed into the downstream part now belong to the piece under them
    for (const q of doc.pipes()) {
      for (const end of ['from', 'to']) {
        const c = q[end];
        if (!c || c.item !== p.id || c.port !== 'tee') continue;
        const pt = end === 'from' ? q.points[0] : q.points[q.points.length - 1];
        const host = list.find(x => onPoly(x.points, pt));
        if (host && host.id !== p.id) ctx.updates.push({ id: q.id, patch: { [end]: { item: host.id, port: 'tee' } } });
      }
    }
    return pieces.length - 1;
  }

  function prepare(topology, opts) {
    const N = normalize(topology, opts);
    const warnings = N.warnings.slice();
    if (N.errors.length) return { N, errors: N.errors, warnings };
    const mode = opts.mode === 'append' ? 'append' : 'replace';
    const nodes = N.nodes;
    for (const n of nodes) {
      if (n.kind === 'exist') {
        const c = n.item;
        Object.assign(n, { x: c.x, y: c.y, rot: c.rot, flipX: c.flipX, flipY: c.flipY, scale: c.scale, placed: true });
      } else {
        n.id = PID.uid('c');
        // equipment may keep a drawing scale (Tidy up layout passes the scale the user drew it at)
        const sc = n.kind === 'equip' && n.src ? +n.src.scale : NaN;
        n.rot = 0; n.flipX = false; n.scale = sc > 0 ? Math.min(3, Math.max(0.5, sc)) : 1;
      }
      measure(n);
    }
    // inline item tags and visibility
    for (const l of N.lines) {
      for (const it of l.inline) {
        if (it.showTag === undefined) it.showTag = showsTag(it);
      }
    }
    linkControlValves(N, warnings);
    // quality hook (js/quality.js): check valve first on pump discharges
    if (PID.AutoDrawPlus && PID.AutoDrawPlus.orderInline) { try { PID.AutoDrawPlus.orderInline(N); } catch (e) { console.error('[PID.AutoDraw] orderInline', e); } }
    const edits = collectEdits(N, topology, warnings);
    for (const l of N.lines) {
      for (const it of l.inline) {
        if (!it.tag) it.tag = it.def.tagPrefix ? N.tags.next(it.def.tagPrefix) : '';
        else N.tags.take(it.tag);
        if (it.showTag && isControlValveDef(it.def) && !it.props.fail) it.props.fail = 'FC';
      }
    }
    const { dag } = layerNodes(nodes, N.lines);
    const eq = nodes.filter(n => n.kind === 'equip');
    const maxL = Math.max(0, ...eq.map(n => n.layer || 0));
    // off-page connectors: sheet edge (feeds / products of the train) or local (utilities, mid-train streams)
    for (const n of nodes) {
      if (n.kind !== 'off') continue;
      const l = N.lines.find(x => x.src.node === n || x.dst.node === n);
      if (!l) { n.layer = n.dir === 'in' ? -1 : maxL + 1; n.local = false; continue; }
      const other = l.src.node === n ? l.dst.node : l.src.node;
      if (other.kind === 'exist') { n.local = true; continue; }
      // process streams enter / leave at the sheet edges, utilities next to the nozzle they serve
      const edge = n.place === 'edge' ? true : n.place === 'local' ? false : !l.utility;
      n.local = !edge;
      n.edgeSide = n.dir === 'in' ? 'L' : 'R';
      n.layer = n.local ? other.layer : n.dir === 'in' ? -1 : maxL + 1;
    }
    // ports (lines between two new / edge nodes first; lines touching existing nodes after placement)
    const used = new Map();
    if (N.doc) {
      for (const p of N.doc.pipes()) {
        for (const e of [p.from, p.to]) {
          if (!e) continue;
          const n = nodes.find(x => x.kind === 'exist' && x.item.id === e.item);
          if (n) { const k = n.key + '|' + e.port; if (!used.has(k)) used.set(k, []); used.get(k).push({ src: { node: n }, dst: { node: { sym: '?' } } }); }
        }
      }
    }
    const newLines = N.lines.filter(l => l.src.node.kind !== 'exist' && l.dst.node.kind !== 'exist');
    assignPorts(newLines, used);
    // a stream entering on the right-hand side of its equipment comes from the right edge (and vice versa)
    for (const n of nodes) {
      if (n.kind !== 'off' || n.local) continue;
      const l = N.lines.find(x => x.src.node === n || x.dst.node === n);
      if (!l) continue;
      const e = l.src.node === n ? l.dst : l.src;
      const p = e.port && e.node.kind !== 'exist' ? portRel(e.node, e.port) : null;
      if (!p) continue;
      if (n.dir === 'in' && p.dir === 'E') { n.edgeSide = 'R'; n.layer = maxL + 1; n.flipX = true; }
      if (n.dir === 'out' && p.dir === 'W') { n.edgeSide = 'L'; n.layer = -1; n.flipX = true; }
    }
    // labels: header carries the names on fresh drawings
    const header = mode === 'replace' ? opts.header !== false : !!(N.doc && N.doc.sheet.showEquipmentHeader);
    for (const n of eq) {
      n.showDesc = !header;
      n.labelPos = chooseLabelPos(n, newLines);
    }
    const layoutNodes = nodes.filter(n => n.kind === 'equip' || (n.kind === 'off' && !n.local));
    const plan = { N, mode, nodes, lines: N.lines, newLines, layoutNodes, used, header, doc: N.doc, instruments: N.instruments, warnings, edits };
    // quality hook (js/quality.js): the control valve of parallel pumps goes on their common header
    if (PID.AutoDrawPlus && PID.AutoDrawPlus.parallelHeaders) { try { PID.AutoDrawPlus.parallelHeaders(plan); } catch (e) { console.error('[PID.AutoDraw] parallelHeaders', e); } }
    if (layoutNodes.length) computePositions(plan);
    return { N, plan, errors: [], warnings };
  }

  /** One concrete drawing for the plan. t = {dx, dy, edgeL, edgeR, region}. */
  function realize(plan, t) {
    const ctx = Ctx(plan);
    const dx = t.dx || 0, dy = t.dy || 0;
    for (const n of plan.layoutNodes) {
      n.x = snap(n.x0 + dx + (t.gapAdd || 0) * (n.col || 0)); n.y = n.y0 + dy; n.placed = true;
      if (n.kind === 'off' && !n.local) {
        if (n.edgeSide === 'L' && t.edgeL !== undefined) n.x = snap(t.edgeL + n.w / 2);
        if (n.edgeSide === 'R' && t.edgeR !== undefined) n.x = snap(t.edgeR - n.w / 2);
      }
    }
    // existing components are obstacles
    if (plan.doc) {
      for (const it of plan.doc.items) {
        if (it.type === 'component') {
          const def = plan.doc.symbolDef(it);
          const nn = plan.nodes.find(x => x.kind === 'exist' && x.item === it);
          addOcc(ctx, PID.Symbols.bboxWorld(it, def), nn ? nn.key : 'x:' + it.id, def.instrument ? 'bubble' : 'node');
          const lb = labelBoxOf(it, def);
          if (lb) addOcc(ctx, grow(lb, 2), nn ? nn.key : 'x:' + it.id, 'label');
        } else if (it.type === 'pipe') {
          registerSegs(ctx, it.points, 'x:' + it.id);
        } else {
          const b = PID.Model.itemBBox(it, plan.doc);
          if (b) addOcc(ctx, b, 'x:' + it.id, 'node');
        }
      }
    }
    for (const n of plan.layoutNodes) buildNodeComponent(ctx, n);
    // lines touching existing equipment: ports from the real geometry
    const touch = plan.lines.filter(l => l.src.node.kind === 'exist' || l.dst.node.kind === 'exist');
    for (const l of touch) { l.src.port = null; l.dst.port = null; }
    if (touch.length) {
      assignPorts(touch, new Map(plan.used));
      // a drawn item whose tag side now gets a pipe: move the tag to a free side
      for (const n of plan.nodes) {
        if (n.kind !== 'exist' || !n.def.equipment) continue;
        const mine = touch.filter(l => l.src.node === n || l.dst.node === n);
        if (!mine.length) continue;
        const dirs = new Set();
        for (const p of plan.doc.connectedPipes(n.item.id)) {
          const e = p.from && p.from.item === n.item.id ? p.from : p.to;
          const q = e && portRel(n, e.port);
          if (q) dirs.add(q.dir);
        }
        for (const l of mine) { const e = l.src.node === n ? l.src : l.dst; const q = e.port && portRel(n, e.port); if (q) dirs.add(q.dir); }
        const side = { bottom: 'S', top: 'N', right: 'E', left: 'W' };
        const cur = n.item.labelPos || 'bottom';
        if (!dirs.has(side[cur])) continue;
        const free = ['bottom', 'top', 'right', 'left'].find(s => !dirs.has(side[s]));
        if (free) ctx.updates.push({ id: n.item.id, patch: { labelPos: free } });
      }
    }
    for (const n of plan.nodes) {
      if (!ctx.compByKey.has(n.key) && n.kind === 'exist') ctx.compByKey.set(n.key, n.item);
    }
    for (const l of plan.lines) { l.points = null; l.pieceList = null; l.pipeItems = null; l.excl0 = 0; l.excl1 = undefined; l.teePoint = null; }
    // phase 1: lines between placed equipment / edge connectors
    const phase1 = plan.lines.filter(l => ctx.compByKey.has(l.src.node.key) && ctx.compByKey.has(l.dst.node.key));
    planTees(phase1);
    if (PID.AutoDrawPlus && PID.AutoDrawPlus.assignHeaders) PID.AutoDrawPlus.assignHeaders(plan);
    routeLines(ctx, phase1);
    for (const l of phase1) if (l.points) placeInline(ctx, l);
    // keep the space above control valves free for their controllers while utility connectors are placed
    const reserves = [];
    for (const l of phase1) {
      for (const it of l.inline) {
        if (!it.comp || !isControlValveDef(it.def)) continue;
        const sig = PID.Symbols.port(it.comp, 'sig', it.def);
        if (!sig) continue;
        const dv = DIRV[sig.dir] || [0, -1];
        const r = dv[1] ? boxOf(sig.x - 30, dv[1] < 0 ? sig.y - 130 : sig.y, 60, 130) : boxOf(dv[0] < 0 ? sig.x - 130 : sig.x, sig.y - 30, 130, 60);
        reserves.push(r);
        addOcc(ctx, r, 'reserve', 'reserve');
      }
    }
    // phase 2: local off-page connectors next to their nozzle, then their lines
    const locals = [];
    for (const n of plan.nodes) {
      if (n.kind !== 'off' || !n.local) continue;
      const l = plan.lines.find(x => x.src.node === n || x.dst.node === n);
      if (!l || !ctx.compByKey.has((l.src.node === n ? l.dst.node : l.src.node).key)) continue;
      placeLocalOff(ctx, n, l, t.region || null);
      n.placed = true;
      buildNodeComponent(ctx, n);
      // its own line is routed right away so the next connector sees it
      planTees([l]);
      routeLines(ctx, [l]);
      if (l.points) placeInline(ctx, l);
      locals.push(l);
    }
    ctx.occ = ctx.occ.filter(o => o.kind !== 'reserve');
    const lines = phase1.concat(locals);
    const routed = lines.filter(l => l.points);    // line numbers
    const seqStart = 1001; // 4-digit line sequence: never mistaken for an equipment tag (P-101)
    let seq = seqStart;
    const usedNos = new Set(plan.doc ? plan.doc.pipes().map(p => up(p.lineNo)).filter(Boolean) : []);
    // number in flow order: feeds first, then by the upstream equipment's column, utilities last
    const lyr = n => (n.layer === undefined ? 0 : n.layer);
    routed.sort((a, b) => (a.utility - b.utility) || ((a.teeOn ? 1 : 0) - (b.teeOn ? 1 : 0)) || (lyr(a.src.node) - lyr(b.src.node)) || (a.idx - b.idx));
    for (const l of routed) {
      let no = l.lineNo;
      if (!no && !l.teeOn) {
        const code = fluidCode(l.fluid || (l.src.node.kind === 'off' ? l.src.node.text : l.dst.node.kind === 'off' ? l.dst.node.text : ''), l.utility);
        do { no = (l.size ? l.size + '-' : '') + code + '-' + seq++; } while (usedNos.has(up(no)));
        usedNos.add(up(no));
      }
      if (!no && l.teeOn) no = l.teeOn.lineNoFinal || '';
      l.lineNoFinal = no;
      for (const p of buildPipes(ctx, l, no)) ctx.items.push(p);
    }
    resolveTees(ctx, routed);
    for (const l of routed) placeBranchItems(ctx, l);
    for (const e of plan.edits || []) applyEdit(ctx, plan, e);
    // control valve components for the instruments
    for (const I of plan.instruments) {
      I.valveComp = I.valveItem ? I.valveItem.comp || null : I.valveNode ? ctx.compByKey.get(I.valveNode.key) || null : I.valveExisting || null;
      I.valveDef = I.valveComp ? (plan.doc && I.valveExisting ? plan.doc.symbolDef(I.valveComp) : PID.Symbols.get(I.valveComp.symbol)) : null;
    }
    for (const I of plan.instruments) placeInstrument(ctx, plan, I, t.region || null);
    finalizeLabels(ctx, plan);
    // bounding box & overlaps
    let bbox = null;
    for (const it of ctx.items) bbox = unionBox(bbox, PID.Model.itemBBox(it, null));
    const comps = ctx.items.filter(i => i.type === 'component');
    let overlaps = 0;
    const boxes = comps.map(c => ({ c, b: grow(PID.Symbols.bboxWorld(c, PID.Symbols.get(c.symbol)), -1) }));
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (hit(boxes[i].b, boxes[j].b)) overlaps++;
    // what is added to a drawing goes on the layer for new items; the pieces of a line that was cut stay on the line's layer
    if (plan.doc) {
      const pieces = new Set(Array.from((ctx.splitPieces || new Map()).values(), list => list.map(x => x.id)).flat());
      for (const it of ctx.items) if (!pieces.has(it.id)) PID.LayerLib.onActive(it, plan.doc);
    }
    return { ctx, items: ctx.items, updates: ctx.updates, bbox, overlaps, warnings: ctx.warnings };
  }

  /** Equipment tags go to the side where they collide least with pipes, bubbles and other tags. */
  function finalizeLabels(ctx, plan) {
    const pipes = ctx.items.filter(i => i.type === 'pipe');
    const segs = [];
    for (const p of pipes) for (const s of segsOf(p.points, p.id)) segs.push(s);
    if (plan.doc) for (const p of plan.doc.pipes()) for (const s of segsOf(p.points, p.id)) segs.push(s);
    const comps = ctx.items.filter(i => i.type === 'component');
    const boxes = comps.map(c => ({ id: c.id, b: PID.Symbols.bboxWorld(c, PID.Symbols.get(c.symbol)) }));
    const placed = [];
    for (const n of plan.nodes) {
      if (n.kind !== 'equip') continue;
      const c = ctx.compByKey.get(n.key);
      if (!c || c.showTag === false) continue;
      let best = null;
      const b = PID.Symbols.bboxWorld(c, n.def);
      for (const pos of [c.labelPos || 'bottom', 'bottom', 'top', 'right', 'left']) {
        const base = labelBoxOf(Object.assign({}, c, { labelPos: pos, labelDx: 0, labelDy: 0 }), n.def);
        if (!base) continue;
        // centred first; then slid off a pipe that leaves through the middle of that side
        const slide = pos === 'bottom' || pos === 'top' ? [[0, 0], [snap(b.w / 2 + base.w / 2 + 6), 0], [-snap(b.w / 2 + base.w / 2 + 6), 0]]
          : [[0, 0], [0, -snap(b.h / 4 + 8)], [0, snap(b.h / 4 + 8)]];
        for (const [dx, dy] of slide) {
          const lb = { x: base.x + dx, y: base.y + dy, w: base.w, h: base.h };
          const g = grow(lb, 2);
          let pen = (pos === c.labelPos ? -15 : 0) + (dx || dy ? 25 : 0);
          for (const s of segs) if (hit(g, segBox(s, 1))) pen += 120;
          for (const o of boxes) if (o.id !== c.id && hit(g, o.b)) pen += 300;
          for (const o of placed) if (hit(g, o)) pen += 300;
          if (!best || pen < best.pen) best = { pos, pen, lb, dx, dy };
        }
      }
      if (best) { c.labelPos = best.pos; c.labelDx = best.dx; c.labelDy = best.dy; placed.push(best.lb); }
    }
  }

  /* ================================================================================================================
   * Sheet fitting
   * ============================================================================================================== */

  const SIZES = ['A3', 'A2', 'A1', 'A0'];

  function sheetFor(base, patch) {
    const sh = Object.assign(PID.clone(base || PID.Model.defaultSheet()), patch || {});
    const dims = PID.SheetSizes.dims(sh.size, sh.orientation || 'landscape');
    if (dims) { sh.width = dims[0]; sh.height = dims[1]; }
    return sh;
  }

  /** Drawing regions of a sheet clear of the title block, revision table, legend and equipment header. */
  function regionsOf(sheet) {
    const L = PID.Sheet && PID.Sheet.layout ? PID.Sheet.layout({ sheet }) : null;
    const m = 26;
    if (!L) return [boxOf(m, m, sheet.width - 2 * m, sheet.height - 2 * m)];
    const fr = L.frame;
    const x0 = fr.x + m;
    const y0 = (L.header ? L.header.y + L.header.h : fr.y) + m;
    const right = fr.x + fr.w - m, bottom = fr.y + fr.h - m;
    const col = [L.legend, L.titleBlock, L.revisions].filter(Boolean);
    if (!col.length) return [boxOf(x0, y0, right - x0, bottom - y0)];
    const colX = Math.min(...col.map(b => b.x)) - m;
    const out = [boxOf(x0, y0, colX - x0, bottom - y0)];
    const low = [L.titleBlock, L.revisions].filter(Boolean);
    if (!L.legend) {
      const top = Math.min(...col.map(b => b.y)) - m;
      out.unshift(boxOf(x0, y0, right - x0, top - y0));
    } else if (low.length && Math.min(...low.map(b => b.x)) < L.legend.x - 1) { // a wide title block: the room above it, beside the legend
      out.unshift(boxOf(x0, y0, L.legend.x - m - x0, Math.min(...low.map(b => b.y)) - m - y0));
    }
    return out.filter(r => r.w > 50 && r.h > 50);
  }

  function fitRegion(sheet, w, h) {
    for (const r of regionsOf(sheet)) if (r.w >= w && r.h >= h) return r;
    return null;
  }

  /* ================================================================================================================
   * layout() / apply()
   * ============================================================================================================== */

  function summarize(plan, res, sheet) {
    const comps = res.items.filter(i => i.type === 'component');
    const eqN = plan.nodes.filter(n => n.kind === 'equip').length;
    const inst = comps.filter(c => { const d = PID.Symbols.get(c.symbol); return d && d.instrument; }).length;
    const inl = comps.filter(c => { const d = PID.Symbols.get(c.symbol); return d && d.inline && !d.equipment; }).length;
    const pipes = res.items.filter(i => i.type === 'pipe');
    const proc = pipes.filter(p => PID.LineTypes.get(p.lineType).group !== 'signal');
    return {
      title: plan.N.title, sheet: sheet ? sheet.size : null,
      equipment: eqN, lines: plan.lines.length, pipes: proc.length, signals: pipes.length - proc.length,
      instruments: inst, inline: inl, offPage: plan.nodes.filter(n => n.kind === 'off').length,
      overlaps: res.overlaps, bbox: res.bbox,
      text: `${eqN} equipment · ${plan.lines.length} lines · ${inl} in-line items · ${inst} instruments` + (sheet ? ` · ${sheet.size}` : ''),
    };
  }

  function layout(topology, opts) {
    opts = Object.assign({ mode: 'replace' }, opts || {});
    if (opts.mode === 'replace' && opts.existingDoc) opts = Object.assign({}, opts, { existingDoc: null });
    const prep = prepare(topology, opts);
    if (prep.errors.length) return { ok: false, errors: prep.errors, warnings: prep.warnings, items: [], updates: [], report: null };
    const plan = prep.plan;
    const warnings = prep.warnings.slice();
    if (!plan.layoutNodes.length && !plan.lines.length && !plan.instruments.length && !(plan.edits && plan.edits.length)) {
      return { ok: false, errors: ['Nothing to draw: the topology has no equipment, lines or instruments.'], warnings, items: [], updates: [], report: null };
    }
    let res, sheetPatch = null, sheet;
    if (plan.mode === 'replace') {
      const r1 = realize(plan, {});
      const bb = r1.bbox || boxOf(0, 0, 100, 100);
      const base = PID.Model.defaultSheet();
      const legendWanted = opts.legend !== false;
      let chosen = null;
      for (const size of SIZES) {
        for (const lg of legendWanted ? [true, false] : [false]) {
          const sh = sheetFor(base, { size, orientation: 'landscape', showLegend: lg, showEquipmentHeader: plan.header });
          const reg = fitRegion(sh, bb.w + 20, bb.h + 20);
          if (reg) { chosen = { sh, reg }; break; }
        }
        if (chosen) break;
      }
      if (!chosen) {
        const sh = sheetFor(base, { size: 'A0', orientation: 'landscape', showLegend: false, showEquipmentHeader: plan.header });
        chosen = { sh, reg: regionsOf(sh)[0] };
        warnings.push('The process is larger than an A0 sheet; parts of it lie outside the frame.');
      }
      sheet = chosen.sh;
      const reg = chosen.reg;
      // spread the columns over the free width (more room for instruments), feeds / products to the frame edges
      const cols = Math.max(1, ...plan.layoutNodes.map(n => (n.col || 0) + 1));
      const spare = reg.w - bb.w - 30;
      const tries = [];
      for (const f of [1, 0.6, 0.3, 0]) {
        const gapAdd = cols > 1 ? Math.floor(Math.min(150, Math.max(0, spare * f / (cols - 1))) / GRID) * GRID : 0;
        const w = bb.w + gapAdd * (cols - 1);
        tries.push({ gapAdd, dx: snap(reg.x + (reg.w - w) / 2 - bb.x), dy: snap(reg.y + (reg.h - bb.h) / 2 - bb.y) });
      }
      const hasEdge = plan.layoutNodes.some(n => n.kind === 'off');
      res = null;
      for (const tr of tries) {
        const r = realize(plan, Object.assign({ region: reg }, tr, hasEdge ? { edgeL: reg.x + 10, edgeR: reg.x + reg.w - 10 } : {}));
        if (PID.AutoDraw && PID.AutoDraw.debug) (r1.ctx.dbg = r1.ctx.dbg || []).push({ fit: tr, bbox: r.bbox, reg, ov: r.overlaps, ov1: r1.overlaps });
        if (r.bbox && inside(r.bbox, grow(reg, 12)) && r.overlaps <= r1.overlaps) { res = r; break; }
      }
      if (!res) res = realize(plan, { dx: tries[tries.length - 1].dx, dy: tries[tries.length - 1].dy, region: reg });
      res.fitBox = { w: Math.round(bb.w), h: Math.round(bb.h), reg: [Math.round(reg.w), Math.round(reg.h)] };
      res.fitDbg = r1.ctx.dbg && r1.ctx.dbg.filter(d => d.fit);
      sheetPatch = { size: sheet.size, orientation: 'landscape', showLegend: sheet.showLegend, showEquipmentHeader: sheet.showEquipmentHeader };
    } else {
      res = realizeAppend(plan, opts, warnings);
      sheet = res.sheet;
      sheetPatch = res.sheetPatch;
    }
    const report = summarize(plan, res, sheet);
    if (res.fitBox) report.fitBox = res.fitBox;
    const allWarnings = warnings.concat(res.warnings || []);
    report.warnings = allWarnings;
    return { ok: true, debug: (res.ctx && res.ctx.dbg || []).concat(res.fitDbg || []), items: res.items, updates: res.updates || [], sheet: sheetPatch, report, errors: [], warnings: allWarnings, title: plan.N.title, notes: plan.N.notes };
  }

  /** Append: new equipment goes into free space (next to the equipment it connects to, else below / beside the drawing). */
  function realizeAppend(plan, opts, warnings) {
    const doc = plan.doc;
    let sheet = sheetFor(doc ? doc.sheet : null, {});
    let sheetPatch = null;
    const hasBlock = plan.layoutNodes.length > 0;
    if (!hasBlock) {
      const r = realize(plan, { region: fitRegion(sheet, 0, 0) || regionsOf(sheet)[0] });
      return Object.assign(r, { sheet, sheetPatch });
    }
    // the block = the new equipment (and room for its labels / instruments), not the pipes back to the drawing
    let bb = null;
    for (const n of plan.layoutNodes) bb = unionBox(bb, nodeBox({ x: n.x0, y: n.y0, bx: n.bx, by: n.by, w: n.w, h: n.h }));
    bb = grow(bb || boxOf(0, 0, 100, 100), 40);
    const existing = doc ? doc.bounds() : null;
    const tryAt = (sh, dx, dy) => {
      const b = boxOf(bb.x + dx, bb.y + dy, bb.w, bb.h);
      const regs = regionsOf(sh);
      if (!regs.some(r => inside(b, r))) return false;
      if (doc) for (const it of doc.items) { const ib = PID.Model.itemBBox(it, doc); if (ib && hit(grow(b, 10), ib)) return false; }
      return true;
    };
    const candidates = sh => {
      const out = [];
      const regs = regionsOf(sh);
      const R = regs[regs.length - 1];
      if (opts.origin) out.push([snap(opts.origin.x - bb.x), snap(opts.origin.y - bb.y)]);
      // next to connected existing equipment
      for (const l of plan.lines) {
        const ex = l.src.node.kind === 'exist' ? l.src.node : l.dst.node.kind === 'exist' ? l.dst.node : null;
        const nw = ex === l.src.node ? l.dst.node : l.src.node;
        if (!ex || plan.layoutNodes.indexOf(nw) < 0) continue;
        const eb = nodeBox(ex);
        const toRight = ex === l.src.node;
        for (const gx of [110, 170, 240]) {
          for (const gy of [0, 60, 120, -60, 180]) {
            const tx = toRight ? eb.x + eb.w + gx - (nw.x0 + nw.bx) : eb.x - gx - (nw.x0 + nw.bx + nw.w);
            out.push([snap(tx), snap(ex.y + gy + (isPumpDef(nw.def) ? eb.h / 2 + 40 : 0) - nw.y0)]);
          }
        }
        // below / above the connected item
        for (const gy of [90, 150, 220]) {
          for (const gx of [0, 80, -80, 160, -160]) {
            out.push([snap(ex.x + gx - nw.x0), snap(eb.y + eb.h + gy - (nw.y0 + nw.by))]);
            out.push([snap(ex.x + gx - nw.x0), snap(eb.y - gy - (nw.y0 + nw.by + nw.h))]);
          }
        }
      }
      if (existing) {
        out.push([snap(R.x - bb.x), snap(existing.y + existing.h + 70 - bb.y)]);
        out.push([snap(existing.x + existing.w + 90 - bb.x), snap(R.y - bb.y)]);
        out.push([snap(existing.x + existing.w + 90 - bb.x), snap(existing.y - bb.y)]);
      } else out.push([snap(R.x + (R.w - bb.w) / 2 - bb.x), snap(R.y + (R.h - bb.h) / 2 - bb.y)]);
      return out;
    };
    let pick = null;
    const startIdx = Math.max(0, SIZES.indexOf(sheet.size));
    for (let si = startIdx; si < SIZES.length && !pick; si++) {
      const sh = si === startIdx ? sheet : sheetFor(sheet, { size: SIZES[si] });
      for (const [dx, dy] of candidates(sh)) if (tryAt(sh, dx, dy)) { pick = { sh, dx, dy }; break; }
      if (!pick && sheet.size === 'Custom') break;
    }
    if (!pick) {
      const R = regionsOf(sheet)[0];
      pick = { sh: sheet, dx: snap(R.x - bb.x), dy: snap((existing ? existing.y + existing.h + 60 : R.y) - bb.y) };
      warnings.push('No free space was found on the sheet for the new equipment; it was placed below the drawing.');
    }
    if (pick.sh.size !== sheet.size) sheetPatch = { size: pick.sh.size };
    const reg = regionsOf(pick.sh);
    const r = realize(plan, { dx: pick.dx, dy: pick.dy, region: reg[reg.length - 1] });
    return Object.assign(r, { sheet: pick.sh, sheetPatch });
  }

  /** Lay the topology out and apply it to the open drawing as one undo step. */
  function apply(topology, opts) {
    opts = Object.assign({ mode: 'replace' }, opts || {});
    const doc = opts.doc || (PID.app && PID.app.doc);
    if (!doc) return { ok: false, errors: ['No drawing is open.'], warnings: [] };
    const res = layout(topology, Object.assign({}, opts, { existingDoc: opts.mode === 'append' ? doc : null }));
    if (!res.ok) return res;
    const title = res.title || (topology && topology.title) || 'process';
    if (opts.mode !== 'append') {
      const ids = doc.items.map(i => i.id);
      if (ids.length) doc.remove(ids);
      const patch = Object.assign({}, res.sheet || {});
      if (res.title) patch.titleBlock = { subtitle: up(res.title) };
      patch.notes = (res.notes || []).map(up);
      doc.setSheet(patch);
    } else if (res.sheet) {
      doc.setSheet(res.sheet);
    }
    const added = doc.add(res.items) || [];
    if (res.updates && res.updates.length) doc.updateMany(res.updates);
    const label = 'AI: draw ' + title;
    doc.commit(label);
    res.applied = true;
    res.ids = added.map(i => i.id);
    try {
      const E = PID.Editor;
      if (E && E.svg) {
        if (opts.mode !== 'append' && typeof E.zoomFit === 'function') E.zoomFit();
        else if (typeof E.select === 'function') {
          E.select(added.filter(i => i.type === 'component').map(i => i.id));
          if (typeof E.zoomToItems === 'function') E.zoomToItems(res.ids);
        }
      }
    } catch (e) { /* view helpers are optional */ }
    return res;
  }

  PID.AutoDraw = {
    resolveSymbol, validate, layout, apply,
    normalize, instrumentSymbol, regionsOf, kindExact,
    _norm: norm, _portSpec: portSpec, _nozzleRank: nozzleRank,
  };
})(window.PID);
