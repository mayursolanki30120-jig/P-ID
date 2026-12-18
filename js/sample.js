/* P&ID Designer — sample projects (PID.Samples).
 *
 * Contract (ARCHITECTURE.md §9 / §14): PID.Samples.list() -> [{id, name, description, build() -> docJSON}].
 * Every entry is offered as a template in File ▸ New project; 'bioreactor' is created and opened on first run.
 *
 * The drawings are built only from registered built-in symbols. Pipe end points are taken from the symbols' real port
 * positions (PID.Symbols.port), so every pipe is connected (from/to set) and starts / ends exactly on a port; the bends
 * in between are given explicitly so the routing is orthogonal and tidy. build() is called at run time (after the
 * symbol files are loaded) and returns a fresh document each call.
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  /* ================================================================================================================
   * Drawing builder
   * ============================================================================================================== */

  function today() {
    if (typeof PID.fmtDay === 'function') return PID.fmtDay();
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  /** Fluid codes used in the bioreactor line numbers. */
  const FLUIDS = {
    GL: 'GLUCOSE / NUTRIENTS', PA: 'PROCESS AIR', LS: 'LOW PRESSURE STEAM', SC: 'STEAM CONDENSATE', OG: 'OFF GAS',
    AC: 'ACID', AL: 'ALKALI', DR: 'DRAIN', PR: 'PRODUCT (BROTH)',
  };

  /** Small helper that collects items with stable ids and wires pipes to real port positions. */
  function Builder() {
    const items = [];
    const byId = Object.create(null);

    /** Component centred at (x, y). o: item overrides (tag, desc, props, rot, flipX, scale, showTag, labelPos ...). */
    function comp(id, symbol, x, y, o) {
      const it = PID.Model.component(symbol, x, y, Object.assign({ id }, o || {}));
      items.push(it);
      byId[id] = it;
      return it;
    }

    /** World position of a component port: [x, y]. Throws for unknown ports so a broken sample fails loudly. */
    function at(id, port) {
      const it = byId[id];
      const p = it && PID.Symbols.port(it, port);
      if (!p) throw new Error(`sample: no port ${id}.${port}`);
      return [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100];
    }

    /** End spec: ['compId', 'port'] (component port) or {tee: 'pipeId', at: [x, y]} (branch on another pipe). */
    function end(spec) {
      if (Array.isArray(spec)) return { pt: at(spec[0], spec[1]), conn: { item: spec[0], port: spec[1] } };
      return { pt: spec.at.slice(), conn: { item: spec.tee, port: 'tee' } };
    }

    /** Line data (size, spec, fluid, insulation) read from the sample line numbers so the line list is filled in:
     *  'size-fluid-seq-spec' (25-GL-101-S1, bioreactor) or 'seq-size-spec-insulation' (01-100-PE-N, storage tank). */
    function lineProps(no) {
      const p = String(no || '').split('-');
      if (p.length < 4) return {};
      if (/^[A-Z]+$/.test(p[1])) return { size: p[0], fluid: FLUIDS[p[1]] || p[1], spec: p[3], insulation: '' };
      return { size: p[1], spec: p[2], fluid: 'SOLVENT', insulation: p[3] };
    }

    /** Pipe / signal line from one end to the other through explicit bend points (`via`). */
    function pipe(id, from, to, o) {
      o = o || {};
      const a = end(from), b = end(to);
      const pts = [a.pt].concat(o.via || [], [b.pt]);
      const it = PID.Model.pipe(pts, o.lt || 'process', {
        id, from: a.conn, to: b.conn,
        arrow: o.arrow || 'none',
        lineNo: o.lineNo || '',
        props: o.props || lineProps(o.lineNo),
      });
      if (o.labelPos !== undefined) it.labelPos = o.labelPos;
      if (o.showLabel === false) it.showLabel = false;
      items.push(it);
      byId[id] = it;
      return it;
    }

    function text(x, y, str, o) {
      const it = PID.Model.text(x, y, str, o || {});
      items.push(it);
      return it;
    }

    function block(kind, x, y, o) {
      const it = PID.Model.block(kind, x, y, o || {});
      items.push(it);
      return it;
    }

    return { items, comp, pipe, at, text, block };
  }

  /** Common document skeleton. */
  function baseDoc(sheet) {
    const doc = PID.Model.defaultDoc();
    const s = doc.sheet;
    Object.assign(s, sheet.patch || {});
    s.titleBlock = Object.assign(s.titleBlock, sheet.titleBlock || {});
    if (sheet.revisions) s.revisions = sheet.revisions;
    if (sheet.abbreviations) s.abbreviations = sheet.abbreviations;
    if (sheet.notes) s.notes = sheet.notes;
    return doc;
  }

  const equipmentProps = (service, data, designPressure, designTemp, material) =>
    ({ service, data, designPressure, designTemp, material });

  // hand valves, check valves and fittings carry no visible tag on these drawings (like the references)
  const QUIET = { showTag: false };

  /* ================================================================================================================
   * Sample 1 — Bioreactor R-100 (reference 1: classic fermentation P&ID)
   * ============================================================================================================== */

  function buildBioreactor() {
    const B = Builder();
    const { comp, pipe } = B;
    const date = today();

    /* ---------------- equipment ---------------- */
    comp('R100', 'reactor.bioreactor', 620, 600, {
      tag: 'R-100', desc: 'BIOREACTOR', scale: 2, labelPos: 'left',
      props: Object.assign({ jacket: true, impeller: 'turbine', level: true },
        equipmentProps('BIOREACTOR', 'WORKING VOLUME: 2.0 m³\nAGITATOR: 7.5 kW', '3 barg / FV', '150 °C', 'SS316L')),
    });
    comp('P100', 'pump.centrifugal', 320, 200, {
      tag: 'P-100', desc: 'GLUCOSE FEED PUMP',
      props: equipmentProps('GLUCOSE FEED PUMP', 'FLOW: 0.4 m³/h\nHEAD: 25 m', '6 barg', '60 °C', 'SS316L'),
    });
    comp('P101', 'pump.centrifugal', 320, 300, {
      tag: 'P-101', desc: 'GLUCOSE FEED PUMP',
      props: equipmentProps('GLUCOSE FEED PUMP (SPARE)', 'FLOW: 0.4 m³/h\nHEAD: 25 m', '6 barg', '60 °C', 'SS316L'),
    });
    comp('F100', 'filter.generic', 340, 540, {
      tag: 'F-100', desc: 'STERILE AIR FILTER',
      props: equipmentProps('STERILE AIR FILTER', '0.2 µm PTFE CARTRIDGE', '6 barg', '150 °C', 'SS316L'),
    });

    /* ---------------- stream flags ---------------- */
    comp('FL_GLU', 'conn.flag.right', 95, 200, { props: { text: 'GLUCOSE + NUTRIENTS' } });
    comp('FL_AIR', 'conn.flag.right', 95, 540, { props: { text: 'FRESH AIR' } });
    comp('FL_STM', 'conn.flag.right', 95, 720, { props: { text: 'STEAM' } });
    comp('FL_OG', 'conn.flag.right', 1040, 200, { props: { text: 'OFF GAS' } });
    comp('FL_ACID', 'conn.flag.left', 1040, 420, { props: { text: 'ACID SOLUTION' } });
    comp('FL_ALK', 'conn.flag.left', 1040, 500, { props: { text: 'ALKALINE SOLUTION' } });
    comp('FL_CO', 'conn.flag.right', 1040, 600, { props: { text: 'CONDENSATE OUT' } });
    comp('FL_BR', 'conn.flag.right', 1040, 920, { props: { text: 'FERMENTATION BROTH' } });
    comp('FL_DR', 'conn.flag.right', 1040, 1000, { props: { text: 'DRAIN' } });

    /* ---------------- glucose feed: P-100 (duty) / P-101 (spare) ---------------- */
    comp('HV102', 'valve.gate', 230, 200, Object.assign({ tag: 'HV-102' }, QUIET));
    comp('HV103', 'valve.gate', 230, 300, Object.assign({ tag: 'HV-103' }, QUIET));
    comp('NRV100', 'valve.check', 400, 180, Object.assign({ tag: 'NRV-100' }, QUIET));
    comp('NRV101', 'valve.check', 400, 280, Object.assign({ tag: 'NRV-101' }, QUIET));
    comp('HV104', 'valve.gate', 470, 180, Object.assign({ tag: 'HV-104' }, QUIET));
    comp('HV105', 'valve.gate', 470, 280, Object.assign({ tag: 'HV-105' }, QUIET));

    // line numbers also sit on the unlabelled pieces of a line, so the line list reports whole lines
    pipe('pG1', ['FL_GLU', 'tip'], ['HV102', 'in'], { lineNo: '25-GL-101-S1', showLabel: false });
    pipe('pG1b', { tee: 'pG1', at: [180, 200] }, ['HV103', 'in'], { via: [[180, 300]], lineNo: '25-GL-101-S1' });
    pipe('pG2', ['HV102', 'out'], ['P100', 'in']);
    pipe('pG3', ['HV103', 'out'], ['P101', 'in']);
    pipe('pG4', ['P100', 'out'], ['NRV100', 'in']);
    pipe('pG5', ['NRV100', 'out'], ['HV104', 'in']);
    pipe('pG6', ['HV104', 'out'], ['R100', 'feed'], { via: [[580, 180]], arrow: 'end', lineNo: '25-GL-102-S1' });
    pipe('pG7', ['P101', 'out'], ['NRV101', 'in']);
    pipe('pG8', ['NRV101', 'out'], ['HV105', 'in']);
    pipe('pG9', ['HV105', 'out'], { tee: 'pG6', at: [530, 180] }, { via: [[530, 280]], lineNo: '25-GL-111-S1', showLabel: false });

    /* ---------------- fresh air with flow control loop 101 ---------------- */
    comp('HV101', 'valve.gate', 260, 540, Object.assign({ tag: 'HV-101' }, QUIET));
    comp('FE101', 'elem.orifice', 410, 540, { tag: 'FE-101', showTag: false });
    comp('FV101', 'valve.control', 470, 530, { tag: 'FV-101', props: { fail: 'FC' } });
    comp('FT101', 'inst.p.FT', 410, 470, { props: { loop: '101' } });
    comp('FIC101', 'inst.p.FIC', 470, 410, { props: { loop: '101' } });

    pipe('pA1', ['FL_AIR', 'tip'], ['HV101', 'in'], { lineNo: '50-PA-103-S1' });
    pipe('pA2', ['HV101', 'out'], ['F100', 'in']);
    pipe('pA3', ['F100', 'out'], ['FE101', 'in']);
    pipe('pA4', ['FE101', 'out'], ['FV101', 'in']);
    pipe('pA5', ['FV101', 'out'], ['R100', 'air'], { arrow: 'end' });
    pipe('sA1', ['FE101', 'tap'], ['FT101', 's'], { lt: 'connection' });
    pipe('sA2', ['FT101', 'n'], ['FIC101', 'w'], { lt: 'electric', via: [[410, 410]] });
    pipe('sA3', ['FIC101', 's'], ['FV101', 'sig'], { lt: 'pneumatic' });

    /* ---------------- steam to jacket with temperature loop 103, condensate out ---------------- */
    comp('HV106', 'valve.gate', 260, 720, Object.assign({ tag: 'HV-106' }, QUIET));
    comp('TV103', 'valve.control', 350, 710, { tag: 'TV-103', props: { fail: 'FC' } });
    comp('TW103', 'elem.thermowell', 440, 710, { tag: 'TW-103', showTag: false });
    comp('TT103', 'inst.p.TT', 440, 620, { props: { loop: '103' } });
    comp('TIC103', 'inst.p.TIC', 350, 620, { props: { loop: '103' } });
    comp('ST100', 'pipe.steamtrap', 820, 600, { tag: 'ST-100', showTag: false });

    pipe('pS1', ['FL_STM', 'tip'], ['HV106', 'in'], { lineNo: '25-LS-104-C1' });
    pipe('pS2', ['HV106', 'out'], ['TV103', 'in']);
    pipe('pS3', ['TV103', 'out'], ['TW103', 'in']);
    pipe('pS4', ['TW103', 'out'], ['R100', 'jacketIn'], { arrow: 'end' });
    pipe('pS5', ['R100', 'jacketOut'], ['ST100', 'in']);
    pipe('pS6', ['ST100', 'out'], ['FL_CO', 'tail'], { lineNo: '25-SC-105-C1' });
    pipe('sT1', ['TW103', 'conn'], ['TT103', 's'], { lt: 'connection' });
    pipe('sT2', ['TT103', 'w'], ['TIC103', 'e'], { lt: 'electric' });
    pipe('sT3', ['TIC103', 's'], ['TV103', 'sig'], { lt: 'pneumatic' });

    /* ---------------- off gas with back-pressure loop 102 ---------------- */
    comp('PV102', 'valve.control', 840, 190, { tag: 'PV-102', props: { fail: 'FO' } });
    comp('PT102', 'inst.p.PT', 740, 300, { props: { loop: '102' } });
    comp('PIC102', 'inst.p.PIC', 840, 110, { props: { loop: '102' } });

    pipe('pO1', ['R100', 'offgas'], ['PV102', 'in'], { via: [[660, 200]], lineNo: '80-OG-106-S1' });
    pipe('pO2', ['PV102', 'out'], ['FL_OG', 'tail']);
    pipe('sP1', { tee: 'pO1', at: [660, 300] }, ['PT102', 'w'], { lt: 'connection' });
    pipe('sP2', ['PT102', 'n'], ['PIC102', 'w'], { lt: 'electric', via: [[740, 110]] });
    pipe('sP3', ['PIC102', 's'], ['PV102', 'sig'], { lt: 'pneumatic' });

    /* ---------------- pH control loop 104: acid / alkaline dosing ---------------- */
    comp('AV104A', 'valve.control', 880, 410, { tag: 'AV-104A', flipX: true, props: { fail: 'FC' } });
    comp('AV104B', 'valve.control', 820, 490, { tag: 'AV-104B', flipX: true, props: { fail: 'FC' } });
    comp('AIC104', 'inst.p.AIC', 880, 320, { props: { loop: '104' } });

    pipe('pC1', ['FL_ACID', 'tip'], ['AV104A', 'in']);
    pipe('pC2', ['AV104A', 'out'], ['R100', 'addR'], { via: [[760, 420], [760, 540]], arrow: 'end', lineNo: '15-AC-107-P1' });
    pipe('pK1', ['FL_ALK', 'tip'], ['AV104B', 'in'], { lineNo: '15-AL-108-P1' });
    pipe('pK2', ['AV104B', 'out'], { tee: 'pC2', at: [760, 500] });
    pipe('sH1', ['AIC104', 's'], ['AV104A', 'sig'], { lt: 'pneumatic' });
    pipe('sH2', ['AIC104', 'w'], ['AV104B', 'sig'], { lt: 'pneumatic', via: [[820, 320]] });

    /* ---------------- harvest: level loop 105, pH probe, broth and drain ---------------- */
    comp('LV105', 'valve.control', 740, 910, { tag: 'LV-105', props: { fail: 'FC' } });
    comp('AE104', 'elem.analyzer.probe', 840, 910, { tag: 'AE-104', showTag: false });
    comp('AT104', 'inst.p.AT', 840, 840, { props: { loop: '104' } });
    comp('LT105', 'inst.p.LT', 680, 860, { props: { loop: '105' } });
    comp('LIC105', 'inst.p.LIC', 740, 800, { props: { loop: '105' } });
    comp('HV107', 'valve.gate', 780, 1000, Object.assign({ tag: 'HV-107', props: { nc: true } }, QUIET));

    pipe('pH1', ['R100', 'harvest'], ['HV107', 'in'], { via: [[620, 1000]], lineNo: '50-DR-109-S1' });
    pipe('pH2', ['HV107', 'out'], ['FL_DR', 'tail']);
    pipe('pB1', { tee: 'pH1', at: [620, 920] }, ['LV105', 'in']);
    pipe('pB2', ['LV105', 'out'], ['AE104', 'in']);
    pipe('pB3', ['AE104', 'out'], ['FL_BR', 'tail'], { lineNo: '50-PR-110-S1' });
    pipe('sL1', { tee: 'pH1', at: [620, 860] }, ['LT105', 'w'], { lt: 'connection' });
    pipe('sL2', ['LT105', 'n'], ['LIC105', 'w'], { lt: 'electric', via: [[680, 800]] });
    pipe('sL3', ['LIC105', 's'], ['LV105', 'sig'], { lt: 'pneumatic' });
    pipe('sH3', ['AE104', 'sig'], ['AT104', 's'], { lt: 'connection' });
    pipe('sH4', ['AT104', 'e'], ['AIC104', 'e'], { lt: 'electric', via: [[940, 840], [940, 320]] });

    const doc = baseDoc({
      patch: { size: 'A3', orientation: 'landscape', showLegend: true, showEquipmentHeader: true },
      titleBlock: {
        company: 'DEMO BIOPROCESS PLANT', project: 'FERMENTATION UNIT 100', title: 'PIPING & INSTRUMENT DIAGRAM',
        subtitle: 'BIOREACTOR R-100', drawingNo: 'PID-100-001', rev: 'A', scale: 'NTS', date, sheetNo: '1 OF 1',
        drawnBy: 'PID', checkedBy: '', approvedBy: '', client: '',
      },
      revisions: [{ rev: 'A', date, description: 'ISSUED FOR REVIEW', by: 'PID', checked: '', approved: '' }],
      abbreviations: [['FC', 'Fail Closed'], ['FO', 'Fail Open'], ['NC', 'Normally Closed'], ['SP', 'Set Point'],
        ['M', 'Motor'], ['FV', 'Full Vacuum']],
      notes: ['P-101 IS AN INSTALLED SPARE FOR P-100.', 'ALL LINES IN STERILE SERVICE TO BE STEAM-TRACEABLE.'],
    });
    doc.items = B.items;
    return doc;
  }

  /* ================================================================================================================
   * Sample 2 — Solvent storage tank T001 with feed pump P001 (reference 5: ISO 10628 style)
   * ============================================================================================================== */

  function buildStorageTank() {
    const B = Builder();
    const { comp, pipe } = B;
    const date = today();

    /* ---------------- equipment ---------------- */
    comp('T001', 'vessel.vertical', 460, 560, {
      tag: 'T001', desc: 'STORAGE TANK', scale: 2, labelPos: 'left',
      props: Object.assign({ nozzles: true, level: true },
        equipmentProps('STORAGE TANK', 'DIAMETER: 1000 mm\nHEIGHT: 3000 mm\nCAPACITY: 2.4 m³', '10 barg', '50 °C', 'SS304')),
    });
    comp('P001', 'pump.centrifugal', 760, 800, {
      tag: 'P001', desc: 'FEED PUMP',
      props: equipmentProps('FEED PUMP', 'FLOW RATE: 5 m³/h\nDIFF. PRESSURE: 2.5 bar', '10 barg', '50 °C', 'SS304'),
    });
    comp('M001', 'driver.motor', 760, 750, { tag: 'M001', showTag: false, props: { service: 'P001 MOTOR' } });

    /* ---------------- battery limits ---------------- */
    comp('OPC_IN', 'conn.offpage.from', 170, 460, { props: { stream: 'SOLVENT', ref: 'FROM UNIT 1' } });
    comp('OPC_OUT', 'conn.offpage.to', 1360, 780, { props: { stream: 'SOLVENT', ref: 'TO UNIT 3' } });

    /* ---------------- tank nozzles: inlet, vent, level instruments ---------------- */
    comp('VENT1', 'pipe.vent', 420, 330, { props: { style: 'cap' } });
    comp('LSH0011', 'inst.field', 500, 290, { props: { fn: 'LSH', loop: '0011' } });
    comp('LAL0012', 'inst.field', 300, 660, { props: { fn: 'LAL', loop: '0012' } });

    pipe('p01', ['OPC_IN', 'out'], ['T001', 'inL'], { arrow: 'end', lineNo: '01-100-PE-N' });
    pipe('pV1', ['T001', 'topL'], ['VENT1', 'in'], { lineNo: '07-50-PE-N', showLabel: false });
    pipe('sL1', ['T001', 'topR'], ['LSH0011', 's'], { lt: 'connection' });
    pipe('sL2', ['LAL0012', 'e'], ['T001', 'outL'], { lt: 'connection' });
    // high level switch trips the feed pump motor
    pipe('sL3', ['LSH0011', 'e'], ['M001', 'power'], { lt: 'electric', via: [[760, 290]] });

    /* ---------------- bottom outlet, drain, pump suction ---------------- */
    comp('HV0001', 'valve.ball', 460, 900, { tag: 'HV0001', showTag: false, rot: 90 });
    comp('DRN1', 'pipe.drain', 460, 960, {});
    comp('STR1', 'pipe.strainer.y', 560, 810, { tag: 'STR1', showTag: false });
    comp('RED1', 'pipe.reducer', 650, 800, { desc: '100/50', showDesc: true, labelPos: 'top', props: { size: '100/50' } });

    pipe('p03', ['T001', 'bottom'], ['HV0001', 'in'], { lineNo: '03-100-PE-N', labelPos: 0.3 });
    pipe('pD1', ['HV0001', 'out'], ['DRN1', 'in']);
    pipe('p04', { tee: 'p03', at: [460, 800] }, ['STR1', 'in'], { lineNo: '05-100-PE-N', showLabel: false });
    pipe('p05', ['STR1', 'out'], ['RED1', 'in']);
    pipe('p06', ['RED1', 'out'], ['P001', 'in']);

    /* ---------------- pump discharge: reducer, relief valve back to tank, PI, check valve ---------------- */
    comp('RED2', 'pipe.reducer', 850, 780, { desc: '100/50', showDesc: true, labelPos: 'top', flipX: true, props: { size: '100/50' } });
    comp('PSV0001', 'relief.psv', 920, 690, { tag: 'PSV0001', flipX: true, labelPos: 'right', props: { setp: 'PA: 6 barg' } });
    comp('PI0013', 'inst.field', 1040, 700, { props: { fn: 'PI', loop: '0013' } });
    comp('NRV0001', 'valve.check', 1110, 780, { tag: 'NRV0001', showTag: false });
    comp('HV0002', 'valve.gate', 1190, 780, { tag: 'HV0002', showTag: false });

    pipe('p07', ['P001', 'out'], ['RED2', 'out']);
    pipe('p02', ['RED2', 'in'], ['NRV0001', 'in'], { lineNo: '02-100-PE-N', labelPos: 0.45 });
    pipe('p08', ['NRV0001', 'out'], ['HV0002', 'in']);
    pipe('p09', ['HV0002', 'out'], ['OPC_OUT', 'in'], { arrow: 'end' });
    pipe('pR1', { tee: 'p02', at: [920, 780] }, ['PSV0001', 'in'], { lineNo: '06-50-PE-N', showLabel: false });
    pipe('pR2', ['PSV0001', 'out'], ['T001', 'inR'], { via: [[860, 700], [860, 460]], arrow: 'end', lineNo: '04-50-PE-N' });
    pipe('sP1', { tee: 'p02', at: [1040, 780] }, ['PI0013', 's'], { lt: 'connection' });

    /* ---------------- equipment data table ---------------- */
    B.block('equipmentTable', 60, 60, { title: 'EQUIPMENT DATA', props: { tags: ['T001', 'P001'] } });

    const doc = baseDoc({
      patch: { size: 'A3', orientation: 'landscape', showLegend: false, showEquipmentHeader: false },
      titleBlock: {
        company: 'DEMO CHEMICALS', project: 'SOLVENT HANDLING UNIT 2', title: 'PIPING & INSTRUMENT DIAGRAM',
        subtitle: 'SOLVENT STORAGE TANK T001', drawingNo: 'PID-200-001', rev: 'A', scale: 'NTS', date, sheetNo: '1 OF 1',
        drawnBy: 'PID', checkedBy: '', approvedBy: '', client: '',
      },
      revisions: [{ rev: 'A', date, description: 'ISSUED FOR REVIEW', by: 'PID', checked: '', approved: '' }],
      notes: ['LINE NUMBERS: SEQ-DN-FLUID-INSULATION.', 'PSV0001 RELIEVES BACK TO T001 (N3).'],
    });
    doc.items = B.items;
    return doc;
  }

  /* ================================================================================================================
   * Registry
   * ============================================================================================================== */

  const samples = [
    {
      id: 'bioreactor',
      name: 'Bioreactor R-100 (sample)',
      description: 'Fermentation P&ID: glucose feed pumps, sterile air, steam jacket, flow / pressure / temperature / level / pH loops',
      build: buildBioreactor,
    },
    {
      id: 'storage-tank',
      name: 'Solvent storage tank T001 (sample)',
      description: 'ISO-style tank with nozzles, level switches, feed pump with reducers, relief valve, equipment data table',
      build: buildStorageTank,
    },
  ];

  PID.Samples = {
    list() { return samples.slice(); },
    get(id) { return samples.find(s => s.id === id) || null; },
  };
})(window.PID);
