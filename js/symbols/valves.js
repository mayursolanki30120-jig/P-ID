/*
 * P&ID Designer — built-in symbol library: valves.
 * Categories: 'Valves', 'Actuated Valves', 'Relief & Regulators'.
 *
 * Drawing conventions (shared by every built-in library):
 *  - line art in currentColor, default stroke PID.Symbols.STROKE (1.5), secondary details 1-1.2;
 *  - closed bodies are filled 'paper' so pipes underneath are masked; solid parts use 'currentColor';
 *  - inline items: ports[0] = 'in' (W), ports[1] = 'out' (E) on the same y (the pipe centre line);
 *  - manual valves are 40x20 with the pipe on the box centre line; actuated valves and regulators are 60 high with the
 *    pipe at y = 40 and the actuator above it ('sig' signal port on top); the fail position text sits below the body.
 */
(function (PID) {
  'use strict';

  const HH = 9;   // half height of a valve body triangle
  const LEN = 20; // length of a body triangle along the pipe (apex at the body centre)

  /* ---------------------------------------------------------------------------------------------------------------
   * Primitive helpers
   * ------------------------------------------------------------------------------------------------------------- */

  const line = (x1, y1, x2, y2, extra) => Object.assign({ t: 'line', x1, y1, x2, y2 }, extra);
  const circle = (cx, cy, r, extra) => Object.assign({ t: 'circle', cx, cy, r, fill: 'paper' }, extra);
  const text = (x, y, str, size, extra) => Object.assign({ t: 'text', x, y, text: str, size, anchor: 'middle' }, extra);
  const dot = (cx, cy, r) => ({ t: 'circle', cx, cy, r: r || 1.6, fill: 'currentColor', stroke: 'none' });

  /** A closed body part: paper filled, or solid when the instance's 'nc' (normally closed) box is ticked. */
  function part(pts, nc) {
    if (!nc) return [{ t: 'polygon', pts, fill: 'paper' }];
    return [
      { t: 'polygon', pts, fill: 'paper', when: '!nc' },
      { t: 'polygon', pts, fill: 'currentColor', when: 'nc' },
    ];
  }

  /** Body triangle with its apex at (cx, cy), opening towards dir ('W'|'E'|'N'|'S'). */
  function tri(cx, cy, dir, opts = {}) {
    const len = opts.len || LEN, hh = opts.hh || HH;
    let pts;
    if (dir === 'W') pts = [[cx - len, cy - hh], [cx, cy], [cx - len, cy + hh]];
    else if (dir === 'E') pts = [[cx + len, cy - hh], [cx, cy], [cx + len, cy + hh]];
    else if (dir === 'N') pts = [[cx - hh, cy - len], [cx, cy], [cx + hh, cy - len]];
    else pts = [[cx - hh, cy + len], [cx, cy], [cx + hh, cy + len]];
    return part(pts, opts.nc);
  }

  /** Classic two-triangle valve body centred on (cx, cy). */
  const bowtie = (cx, cy, opts = {}) => [...tri(cx, cy, 'W', opts), ...tri(cx, cy, 'E', opts)];

  /** Globe dot: solid on an open body, paper on a solid (normally closed) body. */
  function globeDot(cx, cy, nc) {
    if (!nc) return [dot(cx, cy, 3)];
    return [
      { t: 'circle', cx, cy, r: 3, fill: 'currentColor', stroke: 'none', when: '!nc' },
      { t: 'circle', cx, cy, r: 2.6, fill: 'paper', sw: 1, when: 'nc' },
    ];
  }

  /** Butterfly body: end flanges, through line, inclined disc with its shaft dot. */
  function butterflyBody(cy) {
    return [
      line(0, cy, 40, cy),
      line(5, cy - HH, 5, cy + HH),
      line(35, cy - HH, 35, cy + HH),
      line(14, cy + 8, 26, cy - 8),
      dot(20, cy, 2.2),
    ];
  }

  /** Swing-check body (flow from left to right): solid triangle closing against the seat bar. */
  function checkBody(x0, cy) {
    return [
      { t: 'polygon', pts: [[x0, cy - HH], [x0 + 18, cy], [x0, cy + HH]], fill: 'currentColor' },
      line(x0 + 20, cy - HH, x0 + 20, cy + HH, { sw: 2 }),
    ];
  }

  /** Pipe stub drawn inside a symbol box. */
  const stub = (x1, x2, y) => line(x1, y, x2, y);

  /* Actuators: all sit on top of a 40-wide box with the signal port at (cx, 0) and the stem down to the body at cy. */
  const ACT = {
    diaphragm: (cx, cy) => [
      line(cx, 13, cx, cy),
      { t: 'path', d: `M${cx - 13} 13 A13 13 0 0 1 ${cx + 13} 13 Z`, fill: 'paper' },
    ],
    piston: (cx, cy) => [
      { t: 'rect', x: cx - 12, y: 0, w: 24, h: 16, fill: 'paper' },
      line(cx - 12, 8, cx + 12, 8, { sw: 2 }),
      line(cx, 8, cx, cy),
    ],
    motor: (cx, cy) => [
      line(cx, 20, cx, cy),
      circle(cx, 10, 10),
      text(cx, 10.5, 'M', 10),
    ],
    solenoid: (cx, cy) => [
      line(cx, 20, cx, cy),
      { t: 'rect', x: cx - 10, y: 0, w: 20, h: 20, fill: 'paper' },
      text(cx, 10.5, 'S', 10),
    ],
    hydraulic: (cx, cy) => [
      line(cx, 20, cx, cy),
      { t: 'rect', x: cx - 10, y: 0, w: 20, h: 20, fill: 'paper' },
      text(cx, 10.5, 'H', 10),
    ],
    electrohydraulic: (cx, cy) => [
      line(cx, 20, cx, cy),
      { t: 'rect', x: cx - 14, y: 0, w: 28, h: 20, fill: 'paper' },
      text(cx, 10.5, 'E/H', 8),
    ],
  };

  /* ---------------------------------------------------------------------------------------------------------------
   * Shared fields, ports and text
   * ------------------------------------------------------------------------------------------------------------- */

  const NC_FIELD = { key: 'nc', label: 'Normally closed', type: 'checkbox', default: false };
  const FAIL_FIELD = {
    key: 'fail', label: 'Fail position', type: 'select', default: 'none',
    options: [['none', 'None'], ['FO', 'Fail open (FO)'], ['FC', 'Fail closed (FC)'],
      ['FL', 'Fail last / locked (FL)'], ['FI', 'Fail indeterminate (FI)']],
  };
  const SET_FIELD = { key: 'setp', label: 'Set pressure', type: 'text', default: '' };

  /** Fail position text (FO/FC/FL/FI), hidden for 'none'. */
  const failText = (x = 20, y = 56, anchor = 'middle') =>
    ({ t: 'text', x, y, size: 7, anchor, bind: 'prop:fail', when: 'fail=FO|FC|FL|FI' });

  const pIn = (x, y, dir = 'W') => ({ id: 'in', x, y, dir });
  const pOut = (x, y, dir = 'E') => ({ id: 'out', x, y, dir });
  const pSig = (x = 20) => ({ id: 'sig', x, y: 0, dir: 'N', kind: 'signal' });
  const INLINE_20 = [pIn(0, 10), pOut(40, 10)];   // 40x20 manual valves
  const INLINE_40 = [pIn(0, 40), pOut(40, 40)];   // 40x60 actuated valves

  /* ---------------------------------------------------------------------------------------------------------------
   * Valves (manual)
   * ------------------------------------------------------------------------------------------------------------- */

  function manual(id, name, keywords, shapes, extra) {
    return Object.assign({
      id, name, category: 'Valves', keywords, w: 40, h: 20, inline: true, ports: INLINE_20,
      tagPrefix: 'HV', showTag: false, shapes,
    }, extra);
  }

  const valves = [
    manual('valve.gate', 'Gate Valve', ['isolation', 'block', 'shut-off', 'on/off', 'sluice', 'hand valve'],
      bowtie(20, 10, { nc: true }),
      { fields: [NC_FIELD], legend: 'Gate valve (solid = normally closed)' }),

    manual('valve.globe', 'Globe Valve', ['throttling', 'regulating', 'hand control', 'stop valve'],
      [...bowtie(20, 10, { nc: true }), ...globeDot(20, 10, true)],
      { fields: [NC_FIELD], legend: 'Globe valve' }),

    manual('valve.ball', 'Ball Valve', ['quarter turn', 'isolation', 'on/off', 'shut-off'],
      [...bowtie(20, 10, { nc: true }), circle(20, 10, 5)],
      { fields: [NC_FIELD], legend: 'Ball valve' }),

    manual('valve.butterfly', 'Butterfly Valve', ['disc', 'wafer', 'quarter turn', 'damper'],
      butterflyBody(10),
      { legend: 'Butterfly valve' }),

    manual('valve.plug', 'Plug Valve', ['cock', 'quarter turn', 'isolation'],
      [...bowtie(20, 10, { nc: true }), { t: 'rect', x: 17, y: 4, w: 6, h: 12, fill: 'paper' }],
      { fields: [NC_FIELD], legend: 'Plug valve' }),

    manual('valve.needle', 'Needle Valve', ['fine control', 'metering', 'instrument valve'],
      [...bowtie(20, 10, { nc: true }), { t: 'polygon', pts: [[16, 0], [24, 0], [20, 8]], fill: 'currentColor' }],
      { fields: [NC_FIELD], legend: 'Needle valve' }),

    manual('valve.diaphragm', 'Diaphragm Valve', ['weir', 'saunders', 'sanitary', 'hygienic', 'membrane'],
      [{ t: 'arc', cx: 20, cy: 10, r: 6, a0: 180, a1: 360 }, ...bowtie(20, 10, { nc: true })],
      { fields: [NC_FIELD], legend: 'Diaphragm valve' }),

    manual('valve.pinch', 'Pinch Valve', ['sleeve', 'hose', 'slurry', 'squeeze'],
      [...bowtie(20, 10, { nc: true }),
        { t: 'polygon', pts: [[15, 0], [25, 0], [20, 6]], fill: 'currentColor' },
        { t: 'polygon', pts: [[15, 20], [25, 20], [20, 14]], fill: 'currentColor' }],
      { fields: [NC_FIELD], legend: 'Pinch valve' }),

    manual('valve.knifegate', 'Knife Gate Valve', ['slide gate', 'slurry', 'pulp', 'knife'],
      [...bowtie(20, 10, { nc: true }), line(20, 0, 20, 20, { sw: 2 })],
      { fields: [NC_FIELD], legend: 'Knife gate valve' }),

    manual('valve.check', 'Check Valve', ['non-return', 'nrv', 'swing check', 'one-way', 'backflow'],
      [stub(0, 10, 10), stub(30, 40, 10), ...checkBody(10, 10)],
      { tagPrefix: 'NRV', legend: 'Check valve (flow left to right)' }),

    {
      id: 'valve.stopcheck', name: 'Stop Check Valve', category: 'Valves',
      keywords: ['screw-down non-return', 'stop-check', 'sdnr', 'non-return', 'check'],
      w: 40, h: 40, inline: true, ports: [pIn(0, 30), pOut(40, 30)], tagPrefix: 'NRV', showTag: false,
      legend: 'Stop check valve',
      shapes: [line(20, 6, 20, 26), line(12, 6, 28, 6), stub(0, 10, 30), stub(30, 40, 30), ...checkBody(10, 30)],
    },

    manual('valve.foot', 'Foot Valve', ['suction', 'strainer', 'pump suction', 'non-return', 'check'],
      [stub(10, 13, 10), stub(33, 40, 10),
        { t: 'rect', x: 0, y: 2, w: 10, h: 16, fill: 'paper' },
        line(3.3, 2, 3.3, 18, { sw: 1 }), line(6.7, 2, 6.7, 18, { sw: 1 }),
        ...checkBody(13, 10)],
      { tagPrefix: 'NRV', legend: 'Foot valve with strainer' }),

    {
      id: 'valve.angle', name: 'Angle Valve', category: 'Valves', keywords: ['angle body', 'elbow valve', '90 degree'],
      w: 40, h: 40, ports: [pIn(20, 40, 'S'), pOut(40, 20)], tagPrefix: 'HV', showTag: false, labelPos: 'left',
      fields: [NC_FIELD], legend: 'Angle valve',
      shapes: [...tri(20, 20, 'E', { nc: true }), ...tri(20, 20, 'S', { nc: true })],
    },

    {
      id: 'valve.threeway', name: 'Three-Way Valve', category: 'Valves',
      keywords: ['3-way', '3 way', 'diverting', 'mixing', 'selector', 'tee valve'],
      w: 40, h: 40, inline: true, ports: [pIn(0, 20), pOut(40, 20), { id: 'branch', x: 20, y: 40, dir: 'S' }],
      tagPrefix: 'HV', showTag: false, labelPos: 'top', legend: 'Three-way valve',
      shapes: [...bowtie(20, 20), ...tri(20, 20, 'S')],
    },

    {
      id: 'valve.fourway', name: 'Four-Way Valve', category: 'Valves',
      keywords: ['4-way', '4 way', 'reversing', 'cross', 'selector'],
      w: 40, h: 40, inline: true,
      ports: [pIn(0, 20), pOut(40, 20), { id: 'top', x: 20, y: 0, dir: 'N' }, { id: 'bottom', x: 20, y: 40, dir: 'S' }],
      tagPrefix: 'HV', showTag: false, legend: 'Four-way valve',
      shapes: [...bowtie(20, 20), ...tri(20, 20, 'N'), ...tri(20, 20, 'S')],
    },

    {
      id: 'valve.bleeder', name: 'Bleeder Valve', category: 'Valves',
      keywords: ['bleed', 'drain', 'vent', 'purge', 'blow-off', 'open end'],
      w: 20, h: 20, ports: [pIn(0, 10)], tagPrefix: 'HV', showTag: false, legend: 'Bleed / drain valve',
      shapes: [stub(0, 2, 10), ...bowtie(10, 10, { len: 8, hh: 6 })],
    },

    {
      id: 'valve.manual', name: 'Handwheel Valve', category: 'Valves',
      keywords: ['manual', 'hand operated', 'handwheel', 'gate', 'operator'],
      w: 40, h: 40, inline: true, ports: [pIn(0, 30), pOut(40, 30)], tagPrefix: 'HV', showTag: false,
      fields: [NC_FIELD], legend: 'Manually operated valve (handwheel)',
      shapes: [line(20, 6, 20, 30), line(12, 6, 28, 6), ...bowtie(20, 30, { nc: true })],
    },

    {
      id: 'valve.float', name: 'Float Valve', category: 'Valves',
      keywords: ['float operated', 'ball float', 'level', 'cistern', 'self-acting level'],
      w: 40, h: 40, inline: true, ports: [pIn(0, 10), pOut(40, 10)], tagPrefix: 'LCV', showTag: true,
      legend: 'Float operated valve',
      shapes: [line(20, 10, 27, 24.7), ...bowtie(20, 10), circle(30, 31, 7)],
    },

    {
      id: 'valve.gauge', name: 'Gauge Valve', category: 'Valves',
      keywords: ['root valve', 'instrument valve', 'gauge cock', 'isolation', 'impulse'],
      w: 20, h: 20, inline: true, ports: [pIn(0, 10), pOut(20, 10)], tagPrefix: 'HV', showTag: false,
      legend: 'Gauge / instrument root valve',
      shapes: [...bowtie(10, 10, { len: 10, hh: 6 }), dot(10, 10, 1.8)],
    },
  ];

  /* ---------------------------------------------------------------------------------------------------------------
   * Actuated valves (40x60: actuator on top, body centre at (20, 40), fail text below the body)
   * ------------------------------------------------------------------------------------------------------------- */

  function actuated(id, name, keywords, actuator, bodyShapes, extra) {
    return Object.assign({
      id, name, category: 'Actuated Valves', keywords, w: 40, h: 60, inline: true,
      ports: [...INLINE_40, pSig()], tagPrefix: 'XV', showTag: true, fields: [FAIL_FIELD],
      shapes: [...ACT[actuator](20, 40), ...bodyShapes, failText()],
    }, extra);
  }

  const actuatedValves = [
    actuated('valve.control', 'Control Valve', ['cv', 'globe', 'diaphragm actuator', 'pneumatic', 'modulating', 'throttling', 'fcv', 'pcv', 'lcv', 'tcv'],
      'diaphragm', [...bowtie(20, 40), dot(20, 40, 3)],
      { tagPrefix: 'CV', legend: 'Control valve (diaphragm actuated)' }),

    actuated('valve.pneumatic', 'Diaphragm Actuated Valve', ['pneumatic', 'air operated', 'aov', 'gate', 'on/off', 'xv'],
      'diaphragm', bowtie(20, 40),
      { legend: 'Pneumatic (diaphragm) actuated valve' }),

    actuated('valve.piston', 'Piston Actuated Valve', ['cylinder', 'pneumatic', 'air operated', 'on/off', 'xv'],
      'piston', bowtie(20, 40),
      { legend: 'Piston (cylinder) actuated valve' }),

    actuated('valve.motor', 'Motor Operated Valve', ['mov', 'electric actuator', 'motorised', 'motorized', 'emov'],
      'motor', bowtie(20, 40),
      { tagPrefix: 'MOV', legend: 'Motor operated valve' }),

    actuated('valve.solenoid', 'Solenoid Valve', ['sov', 'electric', 'on/off', 'xv', 'trip'],
      'solenoid', bowtie(20, 40),
      { legend: 'Solenoid valve' }),

    actuated('valve.hydraulic', 'Hydraulic Actuated Valve', ['hydraulic', 'oil operated', 'xv'],
      'hydraulic', bowtie(20, 40),
      { legend: 'Hydraulically actuated valve' }),

    actuated('valve.electrohydraulic', 'Electro-Hydraulic Valve', ['e/h', 'electrohydraulic', 'actuator', 'modulating'],
      'electrohydraulic', [...bowtie(20, 40), dot(20, 40, 3)],
      { tagPrefix: 'CV', legend: 'Electro-hydraulic actuated valve' }),

    actuated('valve.butterfly.pneumatic', 'Butterfly Control Valve', ['butterfly', 'pneumatic', 'diaphragm', 'damper', 'disc', 'modulating'],
      'diaphragm', butterflyBody(40),
      { tagPrefix: 'CV', legend: 'Butterfly valve (diaphragm actuated)' }),

    actuated('valve.ball.pneumatic', 'Actuated Ball Valve', ['ball', 'pneumatic', 'on/off', 'xv', 'quarter turn', 'shutdown', 'esd'],
      'diaphragm', [...bowtie(20, 40), circle(20, 40, 5)],
      { legend: 'Ball valve, on/off (pneumatic)' }),

    {
      id: 'valve.control.threeway', name: 'Three-Way Control Valve', category: 'Actuated Valves',
      keywords: ['3-way', 'diverting', 'mixing', 'control valve', 'temperature control'],
      w: 40, h: 60, inline: true,
      ports: [...INLINE_40, { id: 'branch', x: 20, y: 60, dir: 'S' }, pSig()],
      tagPrefix: 'CV', showTag: true, labelPos: 'left', fields: [FAIL_FIELD], legend: 'Three-way control valve',
      shapes: [...ACT.diaphragm(20, 40), ...bowtie(20, 40), ...tri(20, 40, 'S'), dot(20, 40, 3), failText(30, 56, 'start')],
    },

    {
      id: 'valve.control.angle', name: 'Angle Control Valve', category: 'Actuated Valves',
      keywords: ['angle body', 'control valve', 'choke', 'letdown'],
      w: 40, h: 60, ports: [pIn(20, 60, 'S'), pOut(40, 40), pSig()],
      tagPrefix: 'CV', showTag: true, labelPos: 'left', fields: [FAIL_FIELD], legend: 'Angle control valve',
      shapes: [...ACT.diaphragm(20, 40), ...tri(20, 40, 'E'), ...tri(20, 40, 'S'), dot(20, 40, 3), failText(30, 56, 'start')],
    },
  ];

  /* ---------------------------------------------------------------------------------------------------------------
   * Relief devices & self-contained regulators
   * ------------------------------------------------------------------------------------------------------------- */

  /** Angle relief body: inlet from below (S), outlet to the right (E), body centre (20, 40) in a 40x60 box. */
  const reliefBody = () => [...tri(20, 40, 'E'), ...tri(20, 40, 'S')];
  const SPRING = [
    { t: 'polyline', pts: [[20, 40], [20, 28], [14, 26], [26, 22], [14, 18], [26, 14], [20, 12], [20, 8]] },
    line(15, 8, 25, 8),
  ];
  const RELIEF_PORTS = [pIn(20, 60, 'S'), pOut(40, 40)];
  const setText = { t: 'text', x: 27, y: 18, size: 7, anchor: 'start', bind: 'prop:setp' };

  /** Self-contained regulator: diaphragm on a bowtie centred at (cx, 40), with sensing line(s). */
  const regHead = cx => [
    line(cx, 13, cx, 40),
    ...bowtie(cx, 40),
    { t: 'path', d: `M${cx - 13} 13 A13 13 0 0 1 ${cx + 13} 13 Z`, fill: 'paper' },
  ];
  const sense = (pts, tapX) => [{ t: 'polyline', pts, sw: 1.2 }, dot(tapX, 40, 1.8)];

  const relief = [
    {
      id: 'relief.prv', name: 'Pressure Relief Valve', category: 'Relief & Regulators',
      keywords: ['prv', 'relief', 'spring loaded', 'overpressure', 'liquid relief'],
      w: 40, h: 60, ports: RELIEF_PORTS, tagPrefix: 'PRV', showTag: true, labelPos: 'left',
      fields: [SET_FIELD], legend: 'Pressure relief valve',
      shapes: [...SPRING, ...reliefBody(), setText],
    },
    {
      id: 'relief.psv', name: 'Pressure Safety Valve', category: 'Relief & Regulators',
      keywords: ['psv', 'safety valve', 'pop', 'spring loaded', 'overpressure', 'srv'],
      w: 40, h: 60, ports: RELIEF_PORTS, tagPrefix: 'PSV', showTag: true, labelPos: 'left',
      fields: [SET_FIELD], legend: 'Pressure safety valve (with lifting lever)',
      shapes: [...SPRING, line(20, 8, 31, 2.5), dot(32.5, 1.8, 1.8), ...reliefBody(), setText],
    },
    {
      id: 'relief.vacuum', name: 'Vacuum Relief Valve', category: 'Relief & Regulators',
      keywords: ['vacuum breaker', 'vrv', 'anti-vacuum', 'air inlet', 'weight loaded'],
      w: 40, h: 60, ports: RELIEF_PORTS, tagPrefix: 'PSV', showTag: true, labelPos: 'left',
      fields: [SET_FIELD], legend: 'Vacuum relief valve',
      shapes: [line(20, 20, 20, 40), { t: 'rect', x: 12, y: 12, w: 16, h: 8, fill: 'currentColor' },
        ...reliefBody(), text(32, 25, 'VAC', 6), setText],
    },
    {
      id: 'relief.pvrv', name: 'Pressure/Vacuum Breather Valve', category: 'Relief & Regulators',
      keywords: ['pvrv', 'breather', 'conservation vent', 'tank vent', 'p/v valve', 'vent'],
      w: 40, h: 40, ports: [pIn(20, 40, 'S')], tagPrefix: 'PVRV', showTag: true, labelPos: 'right',
      legend: 'Pressure / vacuum breather valve',
      shapes: [
        line(20, 28, 20, 40),
        { t: 'polyline', pts: [[4, 10], [4, 5], [36, 5], [36, 10]], sw: 1.2 },
        { t: 'rect', x: 6, y: 12, w: 28, h: 16, fill: 'paper' },
        line(20, 12, 20, 28, { sw: 1 }),
        text(13, 20.5, 'P', 8), text(27, 20.5, 'V', 8),
      ],
    },
    {
      id: 'relief.rupture', name: 'Rupture Disc', category: 'Relief & Regulators',
      keywords: ['bursting disc', 'burst disk', 'rupture disk', 'pse', 'overpressure'],
      w: 40, h: 20, inline: true, ports: INLINE_20, tagPrefix: 'PSE', showTag: true,
      fields: [SET_FIELD], legend: 'Rupture disc',
      shapes: [stub(0, 15, 10), stub(25, 40, 10), line(15, 1, 15, 19), line(25, 1, 25, 19),
        { t: 'arc', cx: 14.667, cy: 10, r: 8.333, a0: -73.74, a1: 73.74 }],
    },
    {
      id: 'reg.pressure', name: 'Pressure Reducing Regulator', category: 'Relief & Regulators',
      keywords: ['prv', 'pressure reducing', 'self-contained', 'self-acting', 'regulator', 'pcv', 'downstream'],
      w: 60, h: 60, inline: true, ports: [pIn(0, 40), pOut(60, 40)], tagPrefix: 'PCV', showTag: true,
      legend: 'Pressure reducing regulator (downstream sensing)',
      shapes: [stub(40, 60, 40), ...regHead(20), ...sense([[33, 13], [52, 13], [52, 40]], 52)],
    },
    {
      id: 'reg.backpressure', name: 'Back Pressure Regulator', category: 'Relief & Regulators',
      keywords: ['bpr', 'back pressure', 'upstream', 'self-contained', 'self-acting', 'regulator', 'pcv'],
      w: 60, h: 60, inline: true, ports: [pIn(0, 40), pOut(60, 40)], tagPrefix: 'PCV', showTag: true,
      legend: 'Back pressure regulator (upstream sensing)',
      shapes: [stub(0, 20, 40), ...regHead(40), ...sense([[27, 13], [8, 13], [8, 40]], 8)],
    },
    {
      id: 'reg.temperature', name: 'Temperature Regulator', category: 'Relief & Regulators',
      keywords: ['self-acting', 'self-contained', 'thermostatic', 'capillary', 'bulb', 'tcv'],
      w: 60, h: 60, inline: true, ports: [pIn(0, 40), pOut(60, 40)], tagPrefix: 'TCV', showTag: true,
      legend: 'Self-acting temperature regulator (capillary bulb)',
      shapes: [
        stub(40, 60, 40), ...regHead(20),
        { t: 'polyline', pts: [[33, 13], [50, 13], [50, 30]], sw: 1 },
        line(37.5, 11, 41.5, 15, { sw: 1 }), line(41.5, 11, 37.5, 15, { sw: 1 }),
        line(42.5, 11, 46.5, 15, { sw: 1 }), line(46.5, 11, 42.5, 15, { sw: 1 }),
        { t: 'ellipse', cx: 50, cy: 36, rx: 3, ry: 6, fill: 'paper', sw: 1.2 },
      ],
    },
    {
      id: 'reg.flow', name: 'Flow Regulator', category: 'Relief & Regulators',
      keywords: ['self-contained', 'self-acting', 'constant flow', 'differential pressure', 'fcv', 'flow limiter'],
      w: 80, h: 60, inline: true, ports: [pIn(0, 40), pOut(80, 40)], tagPrefix: 'FCV', showTag: true,
      legend: 'Self-contained flow regulator',
      shapes: [stub(0, 20, 40), stub(60, 80, 40), ...regHead(40),
        ...sense([[27, 13], [8, 13], [8, 40]], 8), ...sense([[53, 13], [72, 13], [72, 40]], 72)],
    },
  ];

  PID.Symbols.register([...valves, ...actuatedValves, ...relief]);
})(window.PID);
