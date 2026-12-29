/*
 * P&ID Designer — built-in symbol library: instruments.
 * Categories: 'Instruments' (ISA-5.1 bubbles, interlock, pilot light, ~33 function presets) and 'Primary Elements'
 * (flow / temperature / pressure / level / analysis sensing elements and local gauges).
 *
 * Instrument bubbles are 40x40 with the bubble edge on the box (r = 20) and four signal ports N/E/S/W. One shape list
 * covers every ISA location style: the outline follows prop 'loc' (circle, DCS square + circle, computer hexagon,
 * PLC diamond-in-square) and the location line follows prop 'locLine' ('auto' = the standard line of that location).
 * Function letters (prop 'fn') sit in the top half, the loop number (prop 'loop') in the bottom half.
 * Conventions: see js/symbols/valves.js (currentColor line art, 'paper' filled bodies, ports on the 10-grid).
 */
(function (PID) {
  'use strict';

  const R = 20;            // bubble radius
  const C = 20;            // bubble centre (x and y) in the 40x40 box
  const FN_Y = 13;         // function letters baseline-centre
  const LOOP_Y = 28;       // loop number centre
  const DBL = 1.6;         // half gap of a double location line

  /* ---------------------------------------------------------------------------------------------------------------
   * Primitive helpers
   * ------------------------------------------------------------------------------------------------------------- */

  const line = (x1, y1, x2, y2, extra) => Object.assign({ t: 'line', x1, y1, x2, y2 }, extra);
  const rect = (x, y, w, h, extra) => Object.assign({ t: 'rect', x, y, w, h, fill: 'paper' }, extra);
  const circle = (cx, cy, r, extra) => Object.assign({ t: 'circle', cx, cy, r, fill: 'paper' }, extra);
  const text = (x, y, str, size, extra) => Object.assign({ t: 'text', x, y, text: str, size, anchor: 'middle' }, extra);
  const dot = (cx, cy, r) => ({ t: 'circle', cx, cy, r: r || 1.6, fill: 'currentColor', stroke: 'none' });
  const stub = (x1, x2, y) => line(x1, y, x2, y);
  const r1 = v => Math.round(v * 100) / 100;

  /* ---------------------------------------------------------------------------------------------------------------
   * Bubble (all ISA location styles in one shape list)
   * ------------------------------------------------------------------------------------------------------------- */

  /** Outline family of each location value. Unknown values fall back to the plain circle. */
  const SHAPE_OF = {
    field: 'circle', panel: 'circle', panelBehind: 'circle', local: 'circle', localBehind: 'circle',
    dcs: 'square', dcsBehind: 'square', computer: 'hex', plc: 'plc',
  };
  /** Location line drawn for locLine = 'auto'. */
  const AUTO_LINE = {
    field: 'none', panel: 'solid', panelBehind: 'dashed', local: 'double', localBehind: 'doubleDashed',
    dcs: 'solid', dcsBehind: 'dashed', computer: 'solid', plc: 'solid',
  };
  const NON_CIRCLE = Object.keys(SHAPE_OF).filter(k => SHAPE_OF[k] !== 'circle');
  const SHAPE_WHEN = {
    circle: `loc!=${NON_CIRCLE.join('|')}`,
    square: 'loc=dcs|dcsBehind',
    hex: 'loc=computer',
    plc: 'loc=plc',
  };
  const HEX = [[0, C], [10, 0], [30, 0], [40, C], [30, 40], [10, 40]];
  const DIAMOND = [[C, 0], [40, C], [C, 40], [0, C]];

  /** Horizontal extent [x1, x2] of the outline of `shape` at height y (where a location line ends). */
  function extentAt(shape, y) {
    if (shape === 'circle') {
      const h = Math.sqrt(Math.max(0, R * R - (y - C) * (y - C)));
      return [r1(C - h), r1(C + h)];
    }
    if (shape === 'hex') {
      const d = Math.abs(y - C) / 2; // hexagon sides run from (0,20) to (10,0)
      return [r1(d), r1(40 - d)];
    }
    return [0, 40]; // square and PLC square
  }

  /** Line primitives for one line style on one outline, all carrying `when`. */
  function locLines(shape, style, when) {
    const dash = style === 'dashed' || style === 'doubleDashed' ? '4 2.5' : undefined;
    const ys = style === 'double' || style === 'doubleDashed' ? [C - DBL, C + DBL] : [C];
    return ys.map(y => {
      const [x1, x2] = extentAt(shape, y);
      return line(x1, y, x2, y, { sw: 1.2, dash, when });
    });
  }

  const LINE_STYLES = ['solid', 'dashed', 'double', 'doubleDashed'];

  /** The complete bubble: every outline + every location line, gated by 'loc' and 'locLine'. */
  function bubbleShapes() {
    const out = [
      circle(C, C, R, { when: SHAPE_WHEN.circle }),
      rect(0, 0, 40, 40, { when: SHAPE_WHEN.square }),
      circle(C, C, R, { when: SHAPE_WHEN.square }),
      { t: 'polygon', pts: HEX, fill: 'paper', when: SHAPE_WHEN.hex },
      rect(0, 0, 40, 40, { when: SHAPE_WHEN.plc }),
      { t: 'polygon', pts: DIAMOND, fill: 'paper', when: SHAPE_WHEN.plc },
    ];
    for (const shape of Object.keys(SHAPE_WHEN)) {
      for (const style of LINE_STYLES) {
        // explicit line style
        out.push(...locLines(shape, style, `${SHAPE_WHEN[shape]} && locLine=${style}`));
        // automatic line style of the locations of this outline
        const locs = Object.keys(AUTO_LINE).filter(l => SHAPE_OF[l] === shape && AUTO_LINE[l] === style);
        if (locs.length) out.push(...locLines(shape, style, `locLine=auto && loc=${locs.join('|')}`));
      }
    }
    // texts: smaller inside the PLC diamond, which is narrower at the text rows
    out.push(
      { t: 'text', x: C, y: FN_Y, size: 9.5, bold: true, anchor: 'middle', bind: 'fn', when: 'loc!=plc' },
      { t: 'text', x: C, y: LOOP_Y, size: 8.5, anchor: 'middle', bind: 'loop', when: 'loc!=plc' },
      { t: 'text', x: C, y: FN_Y + 1, size: 8, bold: true, anchor: 'middle', bind: 'fn', when: 'loc=plc' },
      { t: 'text', x: C, y: LOOP_Y - 1, size: 7.5, anchor: 'middle', bind: 'loop', when: 'loc=plc' },
    );
    return out;
  }

  const SIG_PORTS = [
    { id: 'n', x: C, y: 0, dir: 'N', kind: 'signal' },
    { id: 'e', x: 40, y: C, dir: 'E', kind: 'signal' },
    { id: 's', x: C, y: 40, dir: 'S', kind: 'signal' },
    { id: 'w', x: 0, y: C, dir: 'W', kind: 'signal' },
  ];

  const LOCATIONS = (PID.Symbols.LOCATIONS || []).length ? PID.Symbols.LOCATIONS : [
    ['field', 'Field mounted'], ['panel', 'Main control panel'], ['panelBehind', 'Behind main panel'],
    ['local', 'Local / auxiliary panel'], ['localBehind', 'Behind local panel'], ['dcs', 'DCS shared display'],
    ['dcsBehind', 'DCS – not operator accessible'], ['computer', 'Computer function'], ['plc', 'PLC'],
  ];
  const instrumentFields = (loc = 'field') => [
    { key: 'fn', label: 'Function letters', type: 'text', default: '' },
    { key: 'loop', label: 'Loop no.', type: 'text', default: '' },
    { key: 'loc', label: 'Location', type: 'select', options: LOCATIONS, default: loc },
    {
      key: 'locLine', label: 'Location line', type: 'select', default: 'auto',
      options: [['auto', 'Per location'], ['none', 'None'], ['solid', 'Solid (accessible)'],
        ['dashed', 'Dashed (behind panel)'], ['double', 'Double (auxiliary)'], ['doubleDashed', 'Double dashed']],
    },
  ];

  const BUBBLE = bubbleShapes();
  const LOC_KEYWORDS = {
    field: ['field mounted', 'local', 'discrete'],
    panel: ['main panel', 'control room', 'board mounted', 'primary location'],
    panelBehind: ['behind panel', 'rear of panel', 'inaccessible'],
    local: ['local panel', 'auxiliary panel', 'secondary location'],
    localBehind: ['behind local panel', 'auxiliary', 'inaccessible'],
    dcs: ['dcs', 'shared display', 'shared control', 'distributed control'],
    dcsBehind: ['dcs', 'shared display', 'not accessible', 'software'],
    computer: ['computer function', 'software', 'hexagon', 'scada'],
    plc: ['plc', 'programmable logic controller', 'logic', 'diamond'],
  };

  function bubble(id, name, loc, legend, extra) {
    return Object.assign({
      id, name, category: 'Instruments',
      keywords: ['instrument', 'bubble', 'balloon', 'isa', 'tag'].concat(LOC_KEYWORDS[loc] || []),
      w: 40, h: 40, ports: SIG_PORTS, instrument: true, tagPrefix: '', showTag: false,
      fields: instrumentFields(loc), defaults: { loc }, legend, shapes: BUBBLE,
    }, extra);
  }

  const baseInstruments = [
    bubble('inst.field', 'Instrument – Field Mounted', 'field', 'Field mounted instrument'),
    bubble('inst.panel', 'Instrument – Main Panel', 'panel', 'Instrument on main control panel (accessible)'),
    bubble('inst.panel.behind', 'Instrument – Behind Panel', 'panelBehind', 'Instrument behind main panel (not accessible)'),
    bubble('inst.local', 'Instrument – Local Panel', 'local', 'Instrument on local / auxiliary panel'),
    bubble('inst.dcs', 'DCS Shared Display / Control', 'dcs', 'DCS shared display / control (accessible)'),
    bubble('inst.dcs.behind', 'DCS Function – Not Accessible', 'dcsBehind', 'DCS function, not operator accessible'),
    bubble('inst.computer', 'Computer Function', 'computer', 'Computer function'),
    bubble('inst.plc', 'PLC Function', 'plc', 'Programmable logic controller function'),
    {
      id: 'inst.interlock', name: 'Interlock', category: 'Instruments',
      keywords: ['interlock', 'logic', 'diamond', 'trip', 'permissive', 'sis', 'shutdown', 'isa'],
      w: 40, h: 40, ports: SIG_PORTS, instrument: true, tagPrefix: '', showTag: false,
      fields: instrumentFields('field'), defaults: { fn: 'I' }, legend: 'Interlock logic',
      shapes: [
        { t: 'polygon', pts: DIAMOND, fill: 'paper' },
        { t: 'text', x: C, y: 15, size: 10, bold: true, anchor: 'middle', bind: 'fn' },
        { t: 'text', x: C, y: 26.5, size: 7.5, anchor: 'middle', bind: 'loop' },
      ],
    },
    {
      id: 'inst.light', name: 'Pilot Light', category: 'Instruments',
      keywords: ['pilot light', 'lamp', 'indicator light', 'signal lamp', 'run light', 'status'],
      w: 40, h: 40, ports: SIG_PORTS, instrument: true, tagPrefix: '', showTag: false,
      fields: instrumentFields('field'), defaults: { fn: 'YL' }, legend: 'Pilot light',
      shapes: [
        // eight rays from the lamp to the box edge (the N/E/S/W rays end on the signal ports)
        ...[0, 45, 90, 135, 180, 225, 270, 315].map(a => {
          const t = a * Math.PI / 180, r0 = 15.5, r2 = a % 90 ? 18.5 : 20;
          return line(r1(C + r0 * Math.cos(t)), r1(C + r0 * Math.sin(t)), r1(C + r2 * Math.cos(t)), r1(C + r2 * Math.sin(t)), { sw: 1.2 });
        }),
        circle(C, C, 14),
        { t: 'text', x: C, y: 16, size: 8.5, bold: true, anchor: 'middle', bind: 'fn' },
        { t: 'text', x: C, y: 25.5, size: 7.5, anchor: 'middle', bind: 'loop' },
      ],
    },
  ];

  /* ---------------------------------------------------------------------------------------------------------------
   * Function presets  (inst.p.<FN>)
   * ------------------------------------------------------------------------------------------------------------- */

  const VARIABLE = {
    F: ['Flow', ['flow', 'rate', 'flowrate']],
    T: ['Temperature', ['temperature', 'temp', 'heat']],
    P: ['Pressure', ['pressure', 'vacuum']],
    L: ['Level', ['level', 'height', 'interface']],
    A: ['Analyzer', ['analyzer', 'analyser', 'analysis', 'composition', 'quality', 'ph', 'conductivity']],
    S: ['Speed', ['speed', 'frequency', 'rpm', 'rotation']],
    W: ['Weight', ['weight', 'mass', 'force', 'load cell']],
    H: ['Hand', ['hand', 'manual', 'operator']],
  };
  // [fn, full name, function keywords, default location]
  const PRESETS = [
    ['FI', 'Flow Indicator', ['indicator'], 'field'],
    ['FT', 'Flow Transmitter', ['transmitter'], 'field'],
    ['FE', 'Flow Element', ['element', 'sensor', 'primary'], 'field'],
    ['FIC', 'Flow Indicating Controller', ['controller', 'indicating', 'control loop'], 'panel'],
    ['FRC', 'Flow Recording Controller', ['controller', 'recorder', 'control loop'], 'panel'],
    ['FIRC', 'Flow Indicating Recording Controller', ['controller', 'recorder', 'indicating', 'control loop'], 'panel'],
    ['FQ', 'Flow Totalizer', ['totalizer', 'totaliser', 'quantity', 'integrator', 'counter'], 'field'],
    ['TI', 'Temperature Indicator', ['indicator'], 'field'],
    ['TT', 'Temperature Transmitter', ['transmitter'], 'field'],
    ['TE', 'Temperature Element', ['element', 'sensor', 'thermocouple', 'rtd', 'pt100', 'primary'], 'field'],
    ['TIC', 'Temperature Indicating Controller', ['controller', 'indicating', 'control loop'], 'panel'],
    ['TIR', 'Temperature Indicating Recorder', ['recorder', 'indicating', 'logger'], 'panel'],
    ['TRC', 'Temperature Recording Controller', ['controller', 'recorder', 'control loop'], 'panel'],
    ['PI', 'Pressure Indicator', ['indicator', 'gauge'], 'field'],
    ['PT', 'Pressure Transmitter', ['transmitter'], 'field'],
    ['PIC', 'Pressure Indicating Controller', ['controller', 'indicating', 'control loop'], 'panel'],
    ['PIR', 'Pressure Indicating Recorder', ['recorder', 'indicating', 'logger'], 'panel'],
    ['PRC', 'Pressure Recording Controller', ['controller', 'recorder', 'control loop'], 'panel'],
    ['PDT', 'Differential Pressure Transmitter', ['transmitter', 'differential', 'dp', 'delta p'], 'field'],
    ['PDI', 'Differential Pressure Indicator', ['indicator', 'differential', 'dp', 'delta p'], 'field'],
    ['LI', 'Level Indicator', ['indicator'], 'field'],
    ['LT', 'Level Transmitter', ['transmitter'], 'field'],
    ['LIC', 'Level Indicating Controller', ['controller', 'indicating', 'control loop'], 'panel'],
    ['LC', 'Level Controller', ['controller', 'control loop'], 'panel'],
    ['LG', 'Level Gauge', ['gauge', 'glass', 'sight glass', 'indicator'], 'field'],
    ['LSH', 'Level Switch High', ['switch', 'high', 'alarm', 'trip'], 'field'],
    ['LSL', 'Level Switch Low', ['switch', 'low', 'alarm', 'trip'], 'field'],
    ['LAH', 'Level Alarm High', ['alarm', 'high', 'annunciator'], 'panel'],
    ['AT', 'Analyzer Transmitter', ['transmitter'], 'field'],
    ['AIC', 'Analyzer Indicating Controller', ['controller', 'indicating', 'control loop'], 'panel'],
    ['ST', 'Speed Transmitter', ['transmitter'], 'field'],
    ['WT', 'Weight Transmitter', ['transmitter'], 'field'],
    ['HS', 'Hand Switch', ['switch', 'push button', 'selector', 'start stop'], 'field'],
  ];

  const presets = PRESETS.map(([fn, full, kws, loc]) => {
    const v = VARIABLE[fn[0]] || ['', []];
    const base = baseInstruments.find(b => b.defaults.loc === loc) || baseInstruments[0];
    return Object.assign({}, base, {
      id: `inst.p.${fn}`,
      name: `${fn} — ${full}`,
      keywords: ['preset', 'instrument', 'bubble', 'isa', fn.toLowerCase()].concat(v[1], kws),
      defaults: { fn, loc },
      legend: full.charAt(0) + full.slice(1).toLowerCase(),
    });
  });

  /* ---------------------------------------------------------------------------------------------------------------
   * Primary elements
   * ------------------------------------------------------------------------------------------------------------- */

  const pIn = (x, y) => ({ id: 'in', x, y, dir: 'W' });
  const pOut = (x, y) => ({ id: 'out', x, y, dir: 'E' });
  const pSig = (x, y, id = 'sig') => ({ id, x, y, dir: 'N', kind: 'signal' });
  const INLINE_20 = [pIn(0, 10), pOut(40, 10)];

  function element(id, name, tagPrefix, keywords, legend, shapes, extra) {
    return Object.assign({
      id, name, category: 'Primary Elements', keywords, w: 40, h: 20, inline: true,
      ports: [...INLINE_20, pSig(20, 0)], tagPrefix, showTag: true, labelPos: 'bottom', legend, shapes,
    }, extra);
  }

  /** In-line meter body: pipe stubs and a paper box spanning the full symbol height. */
  const meterBody = () => [stub(0, 8, 10), stub(32, 40, 10), rect(8, 0, 24, 20)];

  const elements = [
    element('elem.orifice', 'Orifice Plate', 'FE',
      ['orifice', 'flow element', 'dp flow', 'differential pressure', 'plate', 'fe'],
      'Orifice plate (flow element)',
      [stub(0, 40, 10), line(17, 2, 17, 18, { sw: 1.8 }), line(23, 2, 23, 18, { sw: 1.8 })],
      { ports: [...INLINE_20, pSig(20, 0, 'tap')] }),

    element('elem.flow.magnetic', 'Magnetic Flowmeter', 'FE',
      ['magmeter', 'mag', 'electromagnetic', 'flowmeter', 'flow meter', 'emf'],
      'Magnetic flowmeter',
      [...meterBody(), text(20, 10.5, 'M', 11, { bold: true })]),

    element('elem.flow.turbine', 'Turbine Flowmeter', 'FE',
      ['turbine', 'propeller', 'rotor', 'flowmeter', 'flow meter', 'paddle'],
      'Turbine flowmeter',
      [...meterBody(), stub(11, 29, 10),
        { t: 'path', d: 'M20 10 C16.5 7.5 16.5 3 20 3 C23.5 3 23.5 7.5 20 10 Z', fill: 'currentColor', sw: 1 },
        { t: 'path', d: 'M20 10 C16.5 12.5 16.5 17 20 17 C23.5 17 23.5 12.5 20 10 Z', fill: 'currentColor', sw: 1 }]),

    element('elem.flow.vortex', 'Vortex Flowmeter', 'FE',
      ['vortex', 'shedding', 'bluff body', 'flowmeter', 'flow meter'],
      'Vortex shedding flowmeter',
      [...meterBody(), { t: 'polygon', pts: [[12, 4], [12, 16], [18, 10]], fill: 'currentColor' },
        { t: 'path', d: 'M20 10 C22.5 5 25 5 26 8 S29 15 30 10', sw: 1 }]),

    element('elem.flow.coriolis', 'Coriolis Flowmeter', 'FE',
      ['coriolis', 'mass flow', 'mass meter', 'u-tube', 'flowmeter', 'flow meter'],
      'Coriolis mass flowmeter',
      [stub(0, 8, 10), stub(32, 40, 10), line(8, 10, 32, 10, { sw: 1 }),
        { t: 'path', d: 'M10 10 V28 A10 10 0 0 0 30 28 V10', fill: 'paper' },
        { t: 'path', d: 'M15 10 V27 A5 5 0 0 0 25 27 V10', sw: 1.2 }],
      { w: 40, h: 40, ports: [pIn(0, 10), pOut(40, 10), pSig(20, 0)] }),

    element('elem.flow.ultrasonic', 'Ultrasonic Flowmeter', 'FE',
      ['ultrasonic', 'transit time', 'doppler', 'sonic', 'clamp-on', 'flowmeter', 'flow meter'],
      'Ultrasonic flowmeter',
      [...meterBody(), line(13, 3, 27, 17, { sw: 1, dash: '2.5 2' }),
        rect(10, 0, 6, 4, { fill: 'currentColor', sw: 1 }), rect(24, 16, 6, 4, { fill: 'currentColor', sw: 1 })]),

    element('elem.flow.venturi', 'Venturi Tube', 'FE',
      ['venturi', 'flow nozzle', 'flow tube', 'dp flow', 'differential pressure', 'throat'],
      'Venturi tube',
      [stub(0, 4, 10), stub(36, 40, 10),
        { t: 'polygon', pts: [[4, 1], [16, 7], [24, 7], [36, 1], [36, 19], [24, 13], [16, 13], [4, 19]], fill: 'paper' }],
      { ports: [...INLINE_20, pSig(20, 0, 'tap')] }),

    element('elem.flow.pitot', 'Pitot Tube', 'FE',
      ['pitot', 'annubar', 'averaging pitot', 'insertion', 'velocity', 'dp flow'],
      'Pitot tube / averaging pitot',
      [stub(0, 8, 30), stub(32, 40, 30), rect(8, 22, 24, 16), line(20, 0, 20, 31, { sw: 1.2 }),
        line(13, 31, 20, 31, { sw: 1.2 }), dot(13, 31, 1.5), line(15, 10, 25, 10, { sw: 1.8 })],
      { w: 40, h: 40, ports: [pIn(0, 30), pOut(40, 30), pSig(20, 0, 'tap')] }),

    element('elem.flow.pd', 'Positive Displacement Meter', 'FQ',
      ['positive displacement', 'pd meter', 'oval gear', 'lobe', 'totalizer', 'flowmeter', 'flow meter'],
      'Positive displacement flowmeter',
      [stub(0, 10, 10), stub(30, 40, 10), circle(20, 10, 10),
        { t: 'ellipse', cx: 20, cy: 6.4, rx: 6, ry: 3, sw: 1 }, { t: 'ellipse', cx: 20, cy: 13.6, rx: 6, ry: 3, sw: 1 }],
      { ports: [...INLINE_20, pSig(20, 0)] }),

    {
      id: 'elem.rotameter', name: 'Rotameter', category: 'Primary Elements',
      keywords: ['variable area', 'va meter', 'float meter', 'flowmeter', 'flow meter', 'fi'],
      w: 20, h: 60, ports: [{ id: 'in', x: 10, y: 60, dir: 'S' }, { id: 'out', x: 10, y: 0, dir: 'N' }],
      tagPrefix: 'FI', showTag: true, labelPos: 'right', legend: 'Variable area flowmeter (rotameter)',
      fields: [{ key: 'size', label: 'Size', type: 'text', default: '' }],
      shapes: [
        line(10, 0, 10, 6), line(10, 54, 10, 60),
        { t: 'polygon', pts: [[3, 6], [17, 6], [13, 54], [7, 54]], fill: 'paper' },
        { t: 'polygon', pts: [[6.5, 33], [13.5, 33], [10, 39]], fill: 'currentColor', stroke: 'none' },
        line(6.5, 32.5, 13.5, 32.5, { sw: 1.4 }),
      ],
    },

    {
      id: 'elem.thermowell', name: 'Thermowell', category: 'Primary Elements',
      keywords: ['thermowell', 'well', 'pocket', 'temperature element', 'te', 'sheath'],
      w: 40, h: 40, inline: true, ports: [pIn(0, 30), pOut(40, 30), pSig(20, 0, 'conn')],
      tagPrefix: 'TW', showTag: true, labelPos: 'right', legend: 'Thermowell',
      shapes: [
        stub(0, 40, 30), line(20, 0, 20, 8, { sw: 1.2 }), line(12, 8, 28, 8, { sw: 2 }),
        { t: 'path', d: 'M16 8 V31 A4 4 0 0 0 24 31 V8', fill: 'paper' },
      ],
    },

    {
      id: 'elem.gauge.pressure', name: 'Pressure Gauge', category: 'Primary Elements',
      keywords: ['pressure gauge', 'manometer', 'dial', 'bourdon', 'pi', 'local indicator'],
      w: 40, h: 40, ports: [{ id: 'proc', x: 20, y: 40, dir: 'S' }],
      tagPrefix: 'PI', showTag: true, labelPos: 'right', legend: 'Pressure gauge',
      shapes: [
        line(20, 27, 20, 40),
        rect(16.5, 30, 7, 5, { sw: 1.2 }),
        ...dial(20, 14),
        text(20, 20.5, 'P', 5.5, { bold: true }),
      ],
    },

    {
      id: 'elem.gauge.temperature', name: 'Temperature Gauge', category: 'Primary Elements',
      keywords: ['thermometer', 'dial thermometer', 'bimetal', 'temperature gauge', 'ti', 'local indicator'],
      w: 40, h: 40, ports: [{ id: 'proc', x: 20, y: 40, dir: 'S' }],
      tagPrefix: 'TI', showTag: true, labelPos: 'right', legend: 'Temperature gauge (dial thermometer)',
      shapes: [
        line(20, 27, 20, 37, { sw: 2.2 }),
        line(15, 31, 25, 31, { sw: 1.5 }),
        ...dial(20, 14),
        text(20, 20.5, 'T', 5.5, { bold: true }),
      ],
    },

    {
      id: 'elem.gauge.compound', name: 'Compound Gauge', category: 'Primary Elements',
      keywords: ['compound gauge', 'vacuum gauge', 'pressure vacuum gauge', 'cg', 'manometer', 'local indicator'],
      w: 40, h: 40, ports: [{ id: 'proc', x: 20, y: 40, dir: 'S' }],
      tagPrefix: 'CG', showTag: true, labelPos: 'right', legend: 'Compound (pressure / vacuum) gauge',
      shapes: [
        line(20, 27, 20, 40),
        rect(16.5, 30, 7, 5, { sw: 1.2 }),
        ...dial(20, 14),
        text(20, 20.5, 'C', 5.5, { bold: true }),
      ],
    },
    {
      id: 'elem.gauge.dp', name: 'Differential Pressure Gauge', category: 'Primary Elements',
      keywords: ['dp gauge', 'dpg', 'differential pressure', 'delta p', 'filter dp', 'pressure drop', 'local indicator'],
      w: 40, h: 44, ports: [{ id: 'hi', x: 8, y: 44, dir: 'S' }, { id: 'lo', x: 32, y: 44, dir: 'S' }],
      tagPrefix: 'DPG', showTag: true, labelPos: 'right', legend: 'Differential pressure gauge',
      shapes: [
        line(8, 34, 8, 44), line(32, 34, 32, 44), line(8, 34, 32, 34),
        line(20, 27, 20, 34),
        ...dial(20, 14),
        text(20, 20.5, 'ΔP', 5, { bold: true }),
      ],
    },

    {
      id: 'elem.level.gauge', name: 'Level Gauge (Sight Glass)', category: 'Primary Elements',
      keywords: ['sight glass', 'level glass', 'gauge glass', 'reflex', 'level indicator', 'lg'],
      w: 20, h: 80,
      ports: [{ id: 'top', x: 0, y: 10, dir: 'W' }, { id: 'bottom', x: 0, y: 70, dir: 'W' }],
      tagPrefix: 'LG', showTag: true, labelPos: 'right', legend: 'Level gauge (sight glass)',
      shapes: [
        stub(0, 6, 10), stub(0, 6, 70),
        rect(6, 4, 9, 72, { rx: 1.5 }),
        line(8.5, 46, 12.5, 46, { sw: 1 }), line(8.5, 49, 12.5, 49, { sw: 1 }),
        line(8.5, 52, 12.5, 52, { sw: 1 }), line(8.5, 55, 12.5, 55, { sw: 1 }),
        { t: 'polygon', pts: [[15, 46], [19, 43.5], [19, 48.5]], fill: 'currentColor', stroke: 'none' },
      ],
    },

    {
      id: 'elem.sample', name: 'Sample Point', category: 'Primary Elements',
      keywords: ['sample point', 'sample connection', 'sampling', 'sc', 'grab sample'],
      w: 40, h: 40, ports: [{ id: 'proc', x: 20, y: 40, dir: 'S' }],
      tagPrefix: 'SC', showTag: true, labelPos: 'right', legend: 'Sample connection',
      shapes: [
        line(20, 24, 20, 40),
        circle(20, 14, 10),
        text(20, 14.5, 'S', 9, { bold: true }),
      ],
    },

    {
      id: 'elem.analyzer.probe', name: 'Analyzer Probe', category: 'Primary Elements',
      keywords: ['analyzer', 'analyser', 'probe', 'ph', 'conductivity', 'oxygen', 'sensor', 'ae', 'analysis element'],
      w: 40, h: 40, inline: true, ports: [pIn(0, 30), pOut(40, 30), pSig(20, 0)],
      tagPrefix: 'AE', showTag: true, labelPos: 'right', legend: 'Analyzer probe (analysis element)',
      shapes: [
        stub(0, 40, 30),
        rect(13, 0, 14, 12, { rx: 1.5 }),
        text(20, 6.5, 'A', 7, { bold: true }),
        rect(18, 12, 4, 19, { sw: 1.2 }),
        { t: 'polygon', pts: [[18, 31], [22, 31], [20, 35]], fill: 'currentColor', sw: 1 },
      ],
    },
  ];

  /** Dial gauge face centred on (cx, cy): ring, scale ticks and needle. */
  function dial(cx, cy) {
    const out = [circle(cx, cy, 12)];
    for (let a = 150; a <= 390; a += 40) {
      const t = a * Math.PI / 180;
      out.push(line(r1(cx + 8.5 * Math.cos(t)), r1(cy + 8.5 * Math.sin(t)), r1(cx + 11 * Math.cos(t)), r1(cy + 11 * Math.sin(t)), { sw: 0.9 }));
    }
    out.push(line(cx, cy, cx + 5.5, cy - 5.5, { sw: 1.2 }), dot(cx, cy, 1.5));
    return out;
  }

  PID.Symbols.register([...baseInstruments, ...presets, ...elements]);
})(window.PID);
