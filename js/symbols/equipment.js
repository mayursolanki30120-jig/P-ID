/* P&ID Designer — built-in symbol library: rotating & heat-transfer equipment.
 * Categories: Pumps, Compressors & Blowers, Drivers, Heat Exchangers, Heating & Cooling.
 * Pure data + small geometry helpers; registered with PID.Symbols at load time (no UI, no other module needed).
 * Conventions (shared by every symbol file): stroke currentColor, body sw 1.5, details 1–1.2, closed bodies
 * fill 'paper', ports on the 10-grid relative to the box centre, dir = direction a pipe leaves the port.
 */
(function (PID) {
  'use strict';
  if (!PID || !PID.Symbols || typeof PID.Symbols.register !== 'function') return;

  /* ------------------------------------------------------------------------------------------------------------
   * Primitive helpers
   * ---------------------------------------------------------------------------------------------------------- */

  const SEC = 1.2;   // secondary detail stroke
  const FINE = 1;    // fine detail stroke (tubes, plates, baffles)
  const PAPER = { fill: 'paper' };
  const SOLID = { fill: 'currentColor' };

  const r2 = v => Math.round(v * 100) / 100;
  const st = (base, style) => (style ? Object.assign(base, style) : base);
  const pt = (x, y) => [r2(x), r2(y)];

  const line = (x1, y1, x2, y2, s) => st({ t: 'line', x1: r2(x1), y1: r2(y1), x2: r2(x2), y2: r2(y2) }, s);
  const rect = (x, y, w, h, s) => st({ t: 'rect', x, y, w, h }, s);
  const circle = (cx, cy, r, s) => st({ t: 'circle', cx, cy, r }, s);
  const ellipse = (cx, cy, rx, ry, s) => st({ t: 'ellipse', cx, cy, rx, ry }, s);
  const polygon = (pts, s) => st({ t: 'polygon', pts: pts.map(p => pt(p[0], p[1])) }, s);
  const polyline = (pts, s) => st({ t: 'polyline', pts: pts.map(p => pt(p[0], p[1])) }, s);
  const path = (d, s) => st({ t: 'path', d }, s);
  const arc = (cx, cy, r, a0, a1, s) => st({ t: 'arc', cx, cy, r, a0, a1 }, s);
  const text = (x, y, str, size, s) => st({ t: 'text', x, y, text: str, size, anchor: 'middle' }, s);
  const port = (id, x, y, dir, kind) => (kind ? { id, x, y, dir, kind } : { id, x, y, dir });
  const sig = (id, x, y, dir) => port(id, x, y, dir, 'signal');

  /** Zig-zag between (x0,y) and (x1,y) with n half-waves of amplitude amp (first peak up). */
  function zigzag(x0, x1, y, amp, n) {
    const pts = [[x0, y]];
    const seg = (x1 - x0) / n;
    for (let i = 0; i < n; i++) pts.push([x0 + seg * (i + 0.5), y + (i % 2 ? amp : -amp)]);
    pts.push([x1, y]);
    return pts;
  }

  /** Sampled sine wave between x0 and x1 around y (periods full waves, phase in radians). */
  function sine(x0, x1, y, amp, periods, phase = 0, samples = 16) {
    const n = Math.max(2, Math.round(periods * samples));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      pts.push([x0 + (x1 - x0) * u, y - amp * Math.sin(phase + u * periods * 2 * Math.PI)]);
    }
    return pts;
  }

  /** Prolate trochoid (a row of loops) from (x0,y) to (x1,y): the classic heating-coil glyph. */
  function coilLoops(x0, x1, y, loops, radius) {
    const a = (x1 - x0) / (loops * 2 * Math.PI);
    const pts = [];
    const n = loops * 28;
    for (let i = 0; i <= n; i++) {
      const t = Math.PI / 2 + (i / n) * loops * 2 * Math.PI;
      pts.push([x0 + a * (t - Math.PI / 2) - radius * (Math.sin(t) - 1), y - radius * Math.cos(t)]);
    }
    return pts;
  }

  /** Archimedean spiral around (cx,cy) from r0 to r1, outer end at angle endDeg (0 = +x, clockwise). */
  function spiral(cx, cy, r0, r1, turns, endDeg) {
    const pts = [];
    const n = Math.round(turns * 36);
    const end = endDeg * Math.PI / 180;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const ang = end - (1 - u) * turns * 2 * Math.PI;
      const r = r0 + (r1 - r0) * u;
      pts.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
    }
    return pts;
  }

  /** Point on a circle (degrees, 0 = +x, clockwise on screen). */
  const onCircle = (cx, cy, r, deg) => [cx + r * Math.cos(deg * Math.PI / 180), cy + r * Math.sin(deg * Math.PI / 180)];

  /** Two-blade fan (bow-tie) centred at (cx,cy); horizontal blades unless vertical. */
  function fanBlades(cx, cy, len, half, vertical, s) {
    const blade = sgn => (vertical
      ? [[cx, cy], [cx - half, cy + sgn * len], [cx + half, cy + sgn * len]]
      : [[cx, cy], [cx + sgn * len, cy - half], [cx + sgn * len, cy + half]]);
    return [polygon(blade(-1), Object.assign({ sw: SEC }, s)), polygon(blade(1), Object.assign({ sw: SEC }, s))];
  }

  /** Flame glyph: base centre (x, y), height h. */
  function flame(x, y, h, s) {
    const w = h * 0.36;
    return path(`M${r2(x - w)} ${y} C${r2(x - w * 1.3)} ${r2(y - h * 0.5)} ${r2(x - w * 0.2)} ${r2(y - h * 0.6)} ${x} ${y - h} ` +
      `C${r2(x + w * 0.2)} ${r2(y - h * 0.6)} ${r2(x + w * 1.3)} ${r2(y - h * 0.5)} ${r2(x + w)} ${y} Z`, Object.assign({ sw: SEC }, s));
  }

  /** Rotary-lobe rotor (two overlapping circles r6, centres 4 apart) at (cx,cy); vertical or horizontal. */
  function bilobe(cx, cy, vertical) {
    const hw = r2(Math.sqrt(36 - 16));
    const d = vertical
      ? `M${r2(cx - hw)} ${cy} A6 6 0 1 1 ${r2(cx + hw)} ${cy} A6 6 0 1 1 ${r2(cx - hw)} ${cy} Z`
      : `M${cx} ${r2(cy - hw)} A6 6 0 1 0 ${cx} ${r2(cy + hw)} A6 6 0 1 0 ${cx} ${r2(cy - hw)} Z`;
    return path(d, { sw: SEC });
  }

  /** Small solid arrow head with its tip at (x,y) pointing at angle deg. */
  function arrowHead(x, y, deg, len = 7, half = 3) {
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const bx = x - c * len, by = y - s * len;
    return polygon([[x, y], [bx - s * half, by + c * half], [bx + s * half, by - c * half]], { fill: 'currentColor', sw: FINE });
  }

  /** Ejector / eductor body (80x40): motive in W (0,20), discharge E (80,20), suction stub at x=30 top or bottom. */
  function ejectorShapes(suctionTop) {
    return [
      suctionTop ? line(30, 0, 30, 13) : line(30, 27, 30, 40),
      line(0, 20, 10, 20),
      line(72, 20, 80, 20),
      path('M10 13 H30 L44 17.5 H52 L72 10 V30 L52 22.5 H44 L30 27 H10 Z', PAPER),
      line(10, 16, 28, 19, { sw: FINE }),
      line(10, 24, 28, 21, { sw: FINE }),
    ];
  }

  /** Nozzle stubs W (0,cy)-(x0,cy) and E (x1,cy)-(w,cy). */
  const stubsWE = (w, cy, x0, x1) => [line(0, cy, x0, cy), line(x1, cy, w, cy)];

  const group = (base, defs) => defs.map(d => Object.assign({}, base, d));

  /* ------------------------------------------------------------------------------------------------------------
   * Pumps  (tag P)
   * ---------------------------------------------------------------------------------------------------------- */

  const PUMP = { category: 'Pumps', tagPrefix: 'P', equipment: true, showTag: true };
  // Standard 60x60 pump: casing r20 centred, suction W / discharge E at centre height.
  const casing = (r = 20) => circle(30, 30, r, PAPER);
  const inOutWE = (y = 30, w = 60) => [port('in', 0, y, 'W'), port('out', w, y, 'E')];
  const pumpFoot = () => polygon([onCircle(30, 30, 20, 130), [11, 56], [49, 56], onCircle(30, 30, 20, 50)], PAPER);

  const pumps = group(PUMP, [
    {
      id: 'pump.centrifugal', name: 'Centrifugal Pump',
      keywords: ['pump', 'centrifugal', 'horizontal', 'process pump', 'end suction', 'kreiselpumpe'],
      legend: 'Centrifugal pump', w: 60, h: 60,
      ports: [port('in', 0, 30, 'W'), port('out', 60, 10, 'E')],
      shapes: [pumpFoot(), line(0, 30, 10, 30), casing(), line(30, 10, 60, 10)],
    },
    {
      id: 'pump.vertical', name: 'Vertical Inline Pump', inline: true,
      keywords: ['pump', 'vertical', 'inline', 'in-line', 'canned', 'motor'],
      legend: 'Vertical in-line pump', w: 60, h: 80,
      ports: inOutWE(60),
      shapes: [
        ...stubsWE(60, 60, 14, 46),
        line(30, 34, 30, 44, { sw: SEC }),
        circle(30, 60, 16, PAPER),
        rect(18, 4, 24, 30, Object.assign({ rx: 2 }, PAPER)),
        text(30, 19, 'M', 12),
      ],
    },
    {
      id: 'pump.vacuum', name: 'Vacuum Pump', inline: true,
      keywords: ['vacuum', 'pump', 'exhauster', 'evacuation'],
      legend: 'Vacuum pump', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        pumpFoot(), ...stubsWE(60, 30, 10, 50), casing(),
        line(...onCircle(30, 30, 20, 212), 47, 25, { sw: SEC }),
        line(...onCircle(30, 30, 20, 148), 47, 35, { sw: SEC }),
        line(47, 25, 47, 35, { sw: SEC }),
      ],
    },
    {
      id: 'pump.gear', name: 'Gear Pump', inline: true,
      keywords: ['gear', 'pump', 'positive displacement', 'rotary', 'external gear'],
      legend: 'Gear pump', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        ...stubsWE(60, 30, 14, 46),
        rect(14, 6, 32, 48, Object.assign({ rx: 14 }, PAPER)),
        circle(30, 20, 9.5, { sw: SEC }), circle(30, 40, 9.5, { sw: SEC }),
        circle(30, 20, 1.6, SOLID), circle(30, 40, 1.6, SOLID),
      ],
    },
    {
      id: 'pump.screw', name: 'Screw Pump', inline: true,
      keywords: ['screw', 'pump', 'positive displacement', 'archimedes', 'twin screw'],
      legend: 'Screw pump', w: 80, h: 40,
      ports: inOutWE(20, 80),
      shapes: [
        ...stubsWE(80, 20, 10, 70),
        rect(10, 8, 60, 24, Object.assign({ rx: 4 }, PAPER)),
        line(14, 20, 66, 20, { sw: FINE }),
        polyline(sine(16, 64, 20, 8, 4), { sw: SEC }),
      ],
    },
    {
      id: 'pump.reciprocating', name: 'Reciprocating Pump',
      keywords: ['reciprocating', 'piston', 'plunger', 'pump', 'positive displacement'],
      legend: 'Reciprocating (piston) pump', w: 60, h: 40,
      ports: [port('in', 10, 40, 'S'), port('out', 10, 0, 'N')],
      shapes: [
        line(10, 32, 10, 40), line(10, 0, 10, 8),
        line(22, 20, 47, 20),
        rect(2, 8, 38, 24, PAPER),
        rect(20, 9, 4, 22, Object.assign({ sw: FINE }, SOLID)),
        line(24, 20, 47, 20),
        circle(52, 20, 5, PAPER), circle(52, 20, 1.4, SOLID),
      ],
    },
    {
      id: 'pump.diaphragm', name: 'Diaphragm Pump', inline: true,
      keywords: ['diaphragm', 'membrane', 'pump', 'aodd', 'air operated', 'positive displacement'],
      legend: 'Diaphragm pump', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        ...stubsWE(60, 30, 10, 50), casing(),
        path('M30 10 Q44 30 30 50', { sw: SEC }),
        path('M24 12 Q36 30 24 48', { sw: FINE, dash: 'dashed' }),
      ],
    },
    {
      id: 'pump.peristaltic', name: 'Peristaltic Pump', inline: true,
      keywords: ['peristaltic', 'hose', 'tube', 'roller', 'pump', 'dosing'],
      legend: 'Peristaltic (hose) pump', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        line(0, 30, 10, 30), line(50, 30, 60, 30), casing(),
        line(10, 30, 15, 30, { sw: SEC }), line(45, 30, 50, 30, { sw: SEC }),
        arc(30, 30, 15, 180, 360, { sw: SEC }),
        ...[270, 30, 150].map(a => line(30, 30, ...onCircle(30, 30, 10.5, a), { sw: FINE })),
        ...[270, 30, 150].map(a => circle(...onCircle(30, 30, 10.5, a).map(r2), 3.5, Object.assign({ sw: SEC }, PAPER))),
        circle(30, 30, 2.5, SOLID),
      ],
    },
    {
      id: 'pump.progressivecavity', name: 'Progressive Cavity Pump',
      keywords: ['progressive cavity', 'progressing cavity', 'mono', 'eccentric screw', 'helical rotor', 'pump', 'pcp'],
      legend: 'Progressive cavity pump', w: 100, h: 40,
      ports: [port('in', 30, 0, 'N'), port('out', 100, 20, 'E')],
      shapes: [
        line(30, 0, 30, 8), line(86, 20, 100, 20),
        line(2, 20, 14, 20, { sw: SEC }),
        rect(14, 8, 72, 24, PAPER),
        line(38, 8, 38, 32, { sw: FINE }),
        line(14, 20, 38, 20, { sw: FINE }),
        polyline(sine(38, 82, 20, 6, 2.5), { sw: SEC }),
      ],
    },
    {
      id: 'pump.submersible', name: 'Submersible Pump',
      keywords: ['submersible', 'sump', 'well', 'borehole', 'pump', 'immersed'],
      legend: 'Submersible pump', w: 40, h: 80,
      ports: [port('out', 20, 0, 'N')],
      shapes: [
        line(20, 0, 20, 12),
        rect(11, 12, 18, 28, PAPER),
        line(11, 34, 29, 34, { sw: FINE }),
        ...[15, 20, 25].map(x => line(x, 34, x, 40, { sw: FINE })),
        rect(8, 40, 24, 30, Object.assign({ rx: 2 }, PAPER)),
        text(20, 55, 'M', 12),
        line(20, 70, 20, 76, { sw: FINE }),
        line(14, 76, 26, 76, { sw: FINE }),
      ],
    },
    {
      id: 'pump.jet', name: 'Jet Pump (Eductor)', tagPrefix: 'J', inline: true,
      keywords: ['jet pump', 'eductor', 'ejector', 'injector', 'venturi', 'pump'],
      legend: 'Jet pump / eductor', w: 80, h: 40,
      ports: [port('in', 0, 20, 'W'), port('out', 80, 20, 'E'), port('suction', 30, 40, 'S')],
      shapes: ejectorShapes(false),
    },
    {
      id: 'pump.metering', name: 'Metering Pump', inline: true,
      keywords: ['metering', 'dosing', 'proportioning', 'chemical injection', 'pump', 'adjustable stroke'],
      legend: 'Metering (dosing) pump', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        ...stubsWE(60, 30, 10, 50), casing(),
        path('M30 10 Q44 30 30 50', { sw: SEC }),
        line(12, 48, 44.5, 15.5, { sw: SEC }),
        arrowHead(48, 12, -45),
      ],
    },
    {
      id: 'pump.hplc', name: 'HPLC Piston Pump', inline: true,
      keywords: ['hplc', 'piston', 'syringe', 'laboratory', 'lab', 'high pressure', 'pump'],
      legend: 'HPLC piston pump', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        ...stubsWE(60, 30, 5, 55),
        circle(30, 30, 25, PAPER),
        polyline([[30, 5], [55, 30], [30, 55]], { sw: SEC }),
      ],
    },
    {
      id: 'pump.rotarylobe', name: 'Rotary Lobe Pump', inline: true,
      keywords: ['lobe', 'rotary lobe', 'pump', 'positive displacement', 'hygienic', 'sanitary'],
      legend: 'Rotary lobe pump', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        ...stubsWE(60, 30, 14, 46),
        rect(14, 6, 32, 48, Object.assign({ rx: 14 }, PAPER)),
        bilobe(30, 19, false), bilobe(30, 41, true),
        circle(30, 19, 1.6, SOLID), circle(30, 41, 1.6, SOLID),
      ],
    },
  ]);

  /* ------------------------------------------------------------------------------------------------------------
   * Compressors & Blowers  (C compressors, B blowers / fans, J ejectors)
   * ---------------------------------------------------------------------------------------------------------- */

  const COMP = { category: 'Compressors & Blowers', tagPrefix: 'C', equipment: true, showTag: true };

  const compressors = group(COMP, [
    {
      id: 'comp.centrifugal', name: 'Centrifugal Compressor', inline: true,
      keywords: ['compressor', 'centrifugal', 'turbo', 'gas', 'radial'],
      legend: 'Centrifugal compressor', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [...stubsWE(60, 30, 12, 48), polygon([[12, 6], [48, 18], [48, 42], [12, 54]], PAPER)],
    },
    {
      id: 'comp.reciprocating', name: 'Reciprocating Compressor',
      keywords: ['compressor', 'reciprocating', 'piston', 'gas'],
      legend: 'Reciprocating compressor', w: 60, h: 60,
      ports: [port('in', 20, 0, 'N'), port('out', 20, 60, 'S')],
      shapes: [
        line(20, 0, 20, 12), line(20, 48, 20, 60),
        rect(4, 12, 40, 36, PAPER),
        polyline([[8, 18], [28, 26], [28, 34], [8, 42]], { sw: FINE }),
        rect(30, 13, 4, 34, Object.assign({ sw: FINE }, SOLID)),
        line(34, 30, 46, 30),
        circle(52, 30, 6, PAPER), circle(52, 30, 1.4, SOLID),
      ],
    },
    {
      id: 'comp.rotary', name: 'Rotary Compressor', inline: true,
      keywords: ['compressor', 'rotary', 'vane', 'sliding vane', 'gas'],
      legend: 'Rotary (vane) compressor', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        ...stubsWE(60, 30, 10, 50), casing(),
        circle(34, 30, 11, { sw: SEC }),
        line(34, 19, 34, r2(30 - Math.sqrt(400 - 16)), { sw: SEC }),
        line(34, 41, 34, r2(30 + Math.sqrt(400 - 16)), { sw: SEC }),
        line(23, 30, 10.5, 30, { sw: SEC }),
        circle(34, 30, 1.6, SOLID),
      ],
    },
    {
      id: 'comp.screw', name: 'Screw Compressor', inline: true,
      keywords: ['compressor', 'screw', 'rotary screw', 'twin screw', 'helical', 'gas', 'air'],
      legend: 'Screw compressor', w: 80, h: 40,
      ports: inOutWE(20, 80),
      shapes: [
        ...stubsWE(80, 20, 10, 70),
        rect(10, 4, 60, 32, Object.assign({ rx: 4 }, PAPER)),
        line(14, 12, 66, 12, { sw: FINE }), line(14, 28, 66, 28, { sw: FINE }),
        polyline(sine(16, 64, 12, 5, 4), { sw: SEC }),
        polyline(sine(16, 64, 28, 5, 4, Math.PI), { sw: SEC }),
      ],
    },
    {
      id: 'comp.liquidring', name: 'Liquid Ring Compressor', inline: true,
      keywords: ['liquid ring', 'water ring', 'vacuum', 'compressor', 'pump'],
      legend: 'Liquid ring compressor / vacuum pump', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        ...stubsWE(60, 30, 10, 50), casing(),
        circle(30, 30, 16, { sw: FINE, dash: 'dashed' }),
        ...[0, 45, 90, 135, 180, 225, 270, 315].map(a => line(...onCircle(30, 33, 3.5, a), ...onCircle(30, 33, 12, a), { sw: FINE })),
        circle(30, 33, 3.5, Object.assign({ sw: SEC }, PAPER)),
      ],
    },
    {
      id: 'comp.silencer', name: 'Compressor & Silencers', inline: true,
      keywords: ['compressor', 'silencer', 'muffler', 'pulsation dampener', 'snubber', 'gas'],
      legend: 'Compressor with silencers', w: 100, h: 60,
      ports: inOutWE(30, 100),
      shapes: [
        line(0, 30, 6, 30), line(22, 30, 34, 30), line(66, 30, 78, 30), line(94, 30, 100, 30),
        rect(6, 10, 16, 40, Object.assign({ rx: 8 }, PAPER)),
        rect(78, 10, 16, 40, Object.assign({ rx: 8 }, PAPER)),
        line(9, 24, 19, 24, { sw: FINE }), line(9, 36, 19, 36, { sw: FINE }),
        line(81, 24, 91, 24, { sw: FINE }), line(81, 36, 91, 36, { sw: FINE }),
        polygon([[34, 10], [66, 20], [66, 40], [34, 50]], PAPER),
      ],
    },
    {
      id: 'comp.turbinedriven', name: 'Turbine-Driven Centrifugal Compressor',
      keywords: ['compressor', 'centrifugal', 'turbine', 'steam turbine', 'gas turbine', 'driven', 'turbo'],
      legend: 'Centrifugal compressor, turbine driven', w: 120, h: 60,
      ports: [port('in', 0, 30, 'W'), port('out', 40, 0, 'N'), port('steamIn', 80, 0, 'N'), port('steamOut', 100, 60, 'S')],
      shapes: [
        line(0, 30, 10, 30), line(40, 0, 40, 16), line(80, 0, 80, 16), line(100, r2(42 + 12 * 26 / 36), 100, 60),
        line(46, 30, 74, 30),
        polygon([[10, 6], [46, 18], [46, 42], [10, 54]], PAPER),
        polygon([[74, 18], [110, 6], [110, 54], [74, 42]], PAPER),
      ],
    },
    {
      id: 'comp.axial', name: 'Axial Compressor', inline: true,
      keywords: ['compressor', 'axial', 'multistage', 'gas', 'air'],
      legend: 'Axial compressor', w: 80, h: 60,
      ports: inOutWE(30, 80),
      shapes: [
        ...stubsWE(80, 30, 10, 70),
        polygon([[10, 6], [70, 18], [70, 42], [10, 54]], PAPER),
        ...[22, 34, 46, 58].map(x => line(x, 6 + 12 * (x - 10) / 60 + 3, x, 54 - 12 * (x - 10) / 60 - 3, { sw: FINE })),
      ],
    },
    {
      id: 'fan.centrifugal', name: 'Centrifugal Blower', tagPrefix: 'B',
      keywords: ['blower', 'fan', 'centrifugal', 'radial fan', 'air', 'exhaust'],
      legend: 'Centrifugal blower / fan', w: 60, h: 60,
      ports: [port('in', 0, 30, 'W'), port('out', 60, 20, 'E')],
      shapes: [
        line(0, 30, 10, 30),
        polygon([[30, 10], [60, 10], [60, 30], [50, 30]], PAPER),
        casing(),
        circle(30, 30, 6, { sw: SEC }),
        ...[0, 60, 120, 180, 240, 300].map(a => {
          const p0 = onCircle(30, 30, 6, a), p1 = onCircle(30, 30, 15, a + 25);
          return line(p0[0], p0[1], p1[0], p1[1], { sw: FINE });
        }),
      ],
    },
    {
      id: 'fan.axial', name: 'Axial Fan', tagPrefix: 'B', inline: true,
      keywords: ['fan', 'axial', 'propeller', 'blower', 'ventilator', 'air'],
      legend: 'Axial fan', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        ...stubsWE(60, 30, 10, 50), casing(),
        ...fanBlades(30, 30, 17, 5, true),
        circle(30, 30, 2.5, Object.assign({ sw: SEC }, PAPER)),
      ],
    },
    {
      id: 'ejector.steam', name: 'Steam Ejector', tagPrefix: 'J', inline: true,
      keywords: ['ejector', 'steam jet', 'vacuum', 'thermocompressor', 'venturi', 'jet'],
      legend: 'Steam jet ejector', w: 80, h: 40,
      ports: [port('in', 0, 20, 'W'), port('out', 80, 20, 'E'), port('suction', 30, 0, 'N')],
      shapes: ejectorShapes(true),
    },
  ]);

  /* ------------------------------------------------------------------------------------------------------------
   * Drivers  (M motor, TU turbine, G engine, GB gearbox) — shaft / power ports are signal-kind (mechanical link)
   * ---------------------------------------------------------------------------------------------------------- */

  const DRV = { category: 'Drivers', equipment: true, showTag: true };

  const drivers = group(DRV, [
    {
      id: 'driver.motor', name: 'Electric Motor', tagPrefix: 'M',
      keywords: ['motor', 'electric', 'drive', 'driver', 'vfd', 'vsd'],
      legend: 'Electric motor', w: 40, h: 40,
      ports: [sig('shaftE', 40, 20, 'E'), sig('shaftW', 0, 20, 'W'), sig('power', 20, 0, 'N')],
      fields: [{ key: 'vsd', label: 'Variable speed drive', type: 'checkbox', default: false }],
      shapes: [
        circle(20, 20, 20, PAPER),
        text(20, 20.5, 'M', 15),
        line(6, 34, 31, 9, { sw: FINE, when: 'vsd' }),
        st(arrowHead(34, 6, -45, 6, 2.6), { when: 'vsd' }),
      ],
    },
    {
      id: 'driver.turbine', name: 'Turbine', tagPrefix: 'TU',
      keywords: ['turbine', 'steam turbine', 'gas turbine', 'expander', 'driver', 'drive'],
      legend: 'Turbine (driver)', w: 60, h: 60,
      ports: [port('in', 20, 0, 'N'), port('out', 40, 60, 'S'), sig('shaft', 0, 30, 'W')],
      shapes: [
        line(20, 0, 20, r2(18 - 12 * 8 / 36)), line(40, r2(42 + 12 * 28 / 36), 40, 60),
        line(0, 30, 12, 30, { sw: SEC }),
        polygon([[12, 18], [48, 6], [48, 54], [12, 42]], PAPER),
      ],
    },
    {
      id: 'driver.engine', name: 'Combustion Engine', tagPrefix: 'G',
      keywords: ['engine', 'diesel', 'gas engine', 'combustion', 'driver', 'drive', 'reciprocating engine'],
      legend: 'Combustion engine', w: 60, h: 40,
      ports: [sig('shaft', 60, 20, 'E'), port('fuel', 20, 40, 'S'), port('exhaust', 40, 0, 'N')],
      shapes: [
        line(20, 34, 20, 40), line(40, 0, 40, 6), line(54, 20, 60, 20, { sw: SEC }),
        rect(6, 6, 48, 28, Object.assign({ rx: 3 }, PAPER)),
        text(30, 20.5, 'ENG', 10),
      ],
    },
    {
      id: 'driver.gearbox', name: 'Gearbox', tagPrefix: 'GB',
      keywords: ['gearbox', 'gear', 'reducer', 'speed reducer', 'transmission', 'drive'],
      legend: 'Gearbox', w: 40, h: 40,
      ports: [sig('shaftIn', 0, 20, 'W'), sig('shaftOut', 40, 20, 'E')],
      shapes: [
        line(0, 20, 4, 20, { sw: SEC }), line(36, 20, 40, 20, { sw: SEC }),
        rect(4, 6, 32, 28, Object.assign({ rx: 2 }, PAPER)),
        circle(14.5, 20, 7.5, { sw: SEC }), circle(28, 20, 6, { sw: SEC }),
        circle(14.5, 20, 1.4, SOLID), circle(28, 20, 1.4, SOLID),
      ],
    },
  ]);

  /* ------------------------------------------------------------------------------------------------------------
   * Heat Exchangers  (tag E; HC heating circulator)
   * ---------------------------------------------------------------------------------------------------------- */

  const HX = { category: 'Heat Exchangers', tagPrefix: 'E', equipment: true, showTag: true };

  // Front channel (0..20) with pass partition and the 4 standard nozzles of the 120x40 TEMA exchangers.
  const tubeSidePorts = [port('tubeIn', 10, 0, 'N'), port('tubeOut', 10, 40, 'S')];
  const channel = () => [
    line(10, 0, 10, 6), line(10, 34, 10, 40),
    rect(0, 6, 20, 28, PAPER),
    line(0, 20, 20, 20, { sw: FINE }),
  ];
  const baffles = xs => xs.map((x, i) => (i % 2 ? line(x, 16, x, 34, { sw: FINE }) : line(x, 6, x, 24, { sw: FINE })));

  const exchangers = group(HX, [
    {
      id: 'hx.shelltube', name: 'Shell & Tube Heat Exchanger',
      keywords: ['heat exchanger', 'shell and tube', 'shell & tube', 'tema', 'exchanger', 'floating head'],
      legend: 'Shell & tube heat exchanger', w: 120, h: 40,
      ports: [...tubeSidePorts, port('shellIn', 90, 0, 'N'), port('shellOut', 40, 40, 'S')],
      shapes: [
        line(90, 0, 90, 6), line(40, 34, 40, 40),
        path('M20 6 H104 A14 14 0 0 1 104 34 H20 Z', PAPER),
        ...baffles([50, 70, 90]),
        line(20, 13, 102, 13, { sw: FINE }), line(20, 27, 102, 27, { sw: FINE }),
        line(102, 9, 102, 31, { sw: SEC }),
        ...channel(),
      ],
    },
    {
      id: 'hx.utube', name: 'U-Tube Heat Exchanger',
      keywords: ['heat exchanger', 'u-tube', 'u tube', 'hairpin bundle', 'exchanger', 'tema'],
      legend: 'U-tube heat exchanger', w: 120, h: 40,
      ports: [...tubeSidePorts, port('shellIn', 90, 0, 'N'), port('shellOut', 40, 40, 'S')],
      shapes: [
        line(90, 0, 90, 6), line(40, 34, 40, 40),
        path('M20 6 H100 A14 14 0 0 1 100 34 H20 Z', PAPER),
        path('M20 13 H98 A7 7 0 0 1 98 27 H20', { sw: SEC }),
        ...channel(),
      ],
    },
    {
      id: 'hx.hairpin', name: 'Hairpin Heat Exchanger',
      keywords: ['heat exchanger', 'hairpin', 'double pipe', 'u-bend', 'exchanger'],
      legend: 'Hairpin heat exchanger', w: 100, h: 40,
      ports: [port('tubeIn', 0, 10, 'W'), port('tubeOut', 0, 30, 'W'), port('shellIn', 30, 0, 'N'), port('shellOut', 60, 40, 'S')],
      shapes: [
        line(30, 0, 30, 4), line(60, 36, 60, 40),
        path('M10 4 H76 A16 16 0 0 1 76 36 H10 V24 H76 A4 4 0 0 0 76 16 H10 Z', PAPER),
        path('M0 10 H76 A10 10 0 0 1 76 30 H0', { sw: SEC }),
      ],
    },
    {
      id: 'hx.singlepass', name: 'Single-Pass Heat Exchanger',
      keywords: ['heat exchanger', 'single pass', 'fixed tubesheet', 'straight tube', 'exchanger', 'tema'],
      legend: 'Single-pass heat exchanger', w: 120, h: 40,
      ports: [port('tubeIn', 0, 20, 'W'), port('tubeOut', 120, 20, 'E'), port('shellIn', 80, 0, 'N'), port('shellOut', 40, 40, 'S')],
      shapes: [
        line(0, 20, 6, 20), line(114, 20, 120, 20), line(80, 0, 80, 6), line(40, 34, 40, 40),
        path('M20 6 A14 14 0 0 0 20 34 Z', PAPER),
        path('M100 6 A14 14 0 0 1 100 34 Z', PAPER),
        rect(20, 6, 80, 28, PAPER),
        ...baffles([50, 70]),
        line(20, 13, 100, 13, { sw: FINE }), line(20, 20, 100, 20, { sw: FINE }), line(20, 27, 100, 27, { sw: FINE }),
      ],
    },
    {
      id: 'hx.doublepipe', name: 'Double-Pipe Heat Exchanger',
      keywords: ['heat exchanger', 'double pipe', 'pipe in pipe', 'concentric', 'jacketed pipe', 'exchanger'],
      legend: 'Double-pipe heat exchanger', w: 100, h: 40,
      ports: [port('tubeIn', 0, 20, 'W'), port('tubeOut', 100, 20, 'E'), port('shellIn', 20, 0, 'N'), port('shellOut', 80, 40, 'S')],
      shapes: [
        line(0, 20, 4, 20), line(96, 20, 100, 20), line(20, 0, 20, 8), line(80, 32, 80, 40),
        rect(10, 8, 80, 24, PAPER),
        rect(4, 15, 92, 10, Object.assign({ sw: SEC }, PAPER)),
      ],
    },
    {
      id: 'hx.plate', name: 'Plate Heat Exchanger',
      keywords: ['heat exchanger', 'plate', 'gasketed', 'phe', 'plate and frame', 'exchanger'],
      legend: 'Plate heat exchanger', w: 60, h: 60,
      ports: [port('hotIn', 0, 10, 'W'), port('hotOut', 0, 50, 'W'), port('coldIn', 60, 50, 'E'), port('coldOut', 60, 10, 'E')],
      shapes: [
        line(0, 10, 12, 10), line(0, 50, 12, 50), line(48, 10, 60, 10), line(48, 50, 60, 50),
        rect(12, 4, 36, 52, PAPER),
        line(17, 4, 17, 56), line(43, 4, 43, 56),
        ...[21.5, 26, 30.5, 35, 39.5].map(x => line(x, 8, x, 52, { sw: FINE })),
      ],
    },
    {
      id: 'hx.spiral', name: 'Spiral Heat Exchanger',
      keywords: ['heat exchanger', 'spiral', 'she', 'exchanger'],
      legend: 'Spiral heat exchanger', w: 60, h: 60,
      ports: [port('hotIn', 30, 0, 'N'), port('hotOut', 60, 30, 'E'), port('coldIn', 30, 60, 'S'), port('coldOut', 0, 30, 'W')],
      shapes: [
        line(30, 0, 30, 10), line(50, 30, 60, 30), line(30, 50, 30, 60), line(0, 30, 10, 30),
        casing(),
        line(30, 10, 30, 13, { sw: SEC }),
        polyline(spiral(30, 30, 1.5, 17, 3, 270), { sw: SEC }),
      ],
    },
    {
      id: 'hx.kettle', name: 'Kettle Reboiler',
      keywords: ['reboiler', 'kettle', 'vaporizer', 'evaporator', 'heat exchanger', 'boiler'],
      legend: 'Kettle reboiler', w: 140, h: 60,
      ports: [port('tubeIn', 10, 20, 'N'), port('tubeOut', 10, 60, 'S'), port('shellIn', 70, 60, 'S'),
        port('shellOut', 90, 0, 'N'), port('liqOut', 120, 60, 'S')],
      shapes: [
        line(10, 20, 10, 26), line(10, 54, 10, 60), line(70, 54, 70, 60), line(90, 0, 90, 6), line(120, 54, 120, 60),
        path('M20 26 H38 L52 6 H124 Q138 6 138 30 Q138 54 124 54 H20 Z', PAPER),
        line(54, 24, 110, 24, { sw: FINE, dash: 'dashed' }),
        line(112, 54, 112, 30, { sw: SEC }),
        path('M20 33 H96 A7 7 0 0 1 96 47 H20', { sw: SEC }),
        rect(0, 26, 20, 28, PAPER),
        line(0, 40, 20, 40, { sw: FINE }),
      ],
    },
    {
      id: 'hx.condenser', name: 'Condenser',
      keywords: ['condenser', 'heat exchanger', 'cooler', 'overhead condenser', 'exchanger'],
      legend: 'Condenser', w: 60, h: 60,
      ports: [port('shellIn', 30, 0, 'N'), port('shellOut', 30, 60, 'S'), port('tubeIn', 0, 50, 'W'), port('tubeOut', 60, 10, 'E')],
      shapes: [
        line(30, 0, 30, 10), line(30, 50, 30, 60),
        casing(),
        polyline([[0, 50], [10, 50], [50, 10], [60, 10]], { sw: SEC }),
        arrowHead(42, 18, -45),
      ],
    },
    {
      id: 'hx.aircooler', name: 'Air Cooler (Fin-Fan)',
      keywords: ['air cooler', 'fin fan', 'fin-fan', 'air cooled exchanger', 'aerial cooler', 'acc', 'radiator'],
      legend: 'Air-cooled heat exchanger', w: 100, h: 60,
      ports: [port('tubeIn', 0, 20, 'W'), port('tubeOut', 100, 20, 'E')],
      shapes: [
        line(0, 20, 10, 20), line(90, 20, 100, 20),
        line(22, 30, 37, 42, { sw: SEC }), line(78, 30, 63, 42, { sw: SEC }),
        rect(10, 10, 80, 20, PAPER),
        polyline(zigzag(10, 90, 20, 6, 12), { sw: SEC }),
        ...fanBlades(50, 45, 14, 3.5, false),
        circle(50, 45, 2.2, Object.assign({ sw: SEC }, PAPER)),
        line(50, 47.2, 50, 53, { sw: SEC }),
        rect(45, 53, 10, 6, Object.assign({ sw: SEC, rx: 1 }, PAPER)),
      ],
    },
    {
      id: 'hx.heater', name: 'Heater',
      keywords: ['heater', 'heat exchanger', 'preheater', 'steam heater', 'exchanger'],
      legend: 'Heater', w: 60, h: 60,
      ports: [port('tubeIn', 0, 30, 'W'), port('tubeOut', 60, 30, 'E'), port('shellIn', 30, 0, 'N'), port('shellOut', 30, 60, 'S')],
      shapes: [
        line(30, 0, 30, 10), line(30, 50, 30, 60),
        casing(),
        polyline([[0, 30], ...zigzag(12, 48, 30, 7, 6), [60, 30]], { sw: SEC }),
        polygon([[30, 39], [26.5, 45.5], [33.5, 45.5]], Object.assign({ sw: FINE }, SOLID)),
      ],
    },
    {
      id: 'hx.cooler', name: 'Cooler',
      keywords: ['cooler', 'heat exchanger', 'aftercooler', 'trim cooler', 'chiller', 'exchanger'],
      legend: 'Cooler', w: 60, h: 60,
      ports: [port('tubeIn', 0, 30, 'W'), port('tubeOut', 60, 30, 'E'), port('shellIn', 30, 0, 'N'), port('shellOut', 30, 60, 'S')],
      shapes: [
        line(30, 0, 30, 10), line(30, 50, 30, 60),
        casing(),
        polyline([[0, 30], ...zigzag(12, 48, 30, 7, 6), [60, 30]], { sw: SEC }),
        polygon([[30, 45.5], [26.5, 39], [33.5, 39]], Object.assign({ sw: FINE }, SOLID)),
      ],
    },
    {
      id: 'hx.coil', name: 'Heating / Cooling Coil', showTag: false, labelPos: 'top',
      keywords: ['coil', 'heating coil', 'cooling coil', 'internal coil', 'serpentine', 'tracing'],
      legend: 'Heating / cooling coil', w: 80, h: 40,
      ports: [port('in', 0, 20, 'W'), port('out', 80, 20, 'E')],
      shapes: [polyline([[0, 20], ...coilLoops(10, 70, 20, 4, 8), [80, 20]], { sw: SEC })],
    },
    {
      id: 'hx.electric', name: 'Electric Heater',
      keywords: ['electric heater', 'immersion heater', 'resistance', 'heater', 'element', 'trace'],
      legend: 'Electric heater', w: 60, h: 60,
      ports: [port('in', 0, 30, 'W'), port('out', 60, 30, 'E'), sig('power', 30, 0, 'N')],
      shapes: [
        ...stubsWE(60, 30, 10, 50), line(30, 0, 30, 4),
        rect(10, 14, 40, 32, PAPER),
        rect(18, 4, 24, 10, Object.assign({ sw: SEC }, PAPER)),
        polyline([[22, 14], ...zigzag(22, 38, 32, 5, 5), [38, 14]], { sw: SEC }),
      ],
    },
    {
      id: 'hx.circulator', name: 'Heating Circulator', tagPrefix: 'HC', inline: true,
      keywords: ['circulator', 'thermostat', 'heating circulator', 'chiller', 'temperature control unit', 'tcu', 'bath', 'lab'],
      legend: 'Heating circulator', w: 60, h: 60,
      ports: inOutWE(),
      shapes: [
        ...stubsWE(60, 30, 5, 55),
        circle(30, 30, 25, PAPER),
        polyline([[18, 45], [18, 15], [30, 41], [42, 15], [42, 45]], { sw: SEC }),
      ],
    },
  ]);

  /* ------------------------------------------------------------------------------------------------------------
   * Heating & Cooling  (CT cooling towers, H fired heater, BL boiler)
   * ---------------------------------------------------------------------------------------------------------- */

  const HC = { category: 'Heating & Cooling', equipment: true, showTag: true };

  // Fill / packing cross-hatch between y0 and y1 for x0..x1 (cell width cw).
  function packing(x0, x1, y0, y1, cw) {
    const out = [];
    for (let x = x0; x < x1 - 0.01; x += cw) {
      out.push(line(x, y0, Math.min(x + cw, x1), y1, { sw: FINE }));
      out.push(line(Math.min(x + cw, x1), y0, x, y1, { sw: FINE }));
    }
    return out;
  }
  const sprays = (xs, y) => xs.map(x => polyline([[x - 3, y + 5], [x, y], [x + 3, y + 5]], { sw: FINE }));

  // Induced-draft tower walls: x of the left/right wall at height y.
  const ctL = y => 22 - 12 * (y - 24) / 66;
  const ctR = y => 78 + 12 * (y - 24) / 66;

  const heating = group(HC, [
    {
      id: 'tower.cooling.forced', name: 'Forced-Draft Cooling Tower', tagPrefix: 'CT',
      keywords: ['cooling tower', 'forced draft', 'tower', 'cooling water', 'evaporative'],
      legend: 'Forced-draft cooling tower', w: 100, h: 100,
      ports: [port('in', 100, 30, 'E'), port('out', 60, 100, 'S')],
      shapes: [
        line(90, 30, 100, 30), line(60, 90, 60, 100),
        rect(20, 10, 70, 80, PAPER),
        line(20, 18, 90, 18, { sw: FINE, dash: 'dashed' }),
        line(30, 30, 90, 30, { sw: SEC }),
        ...sprays([40, 55, 70], 30),
        line(20, 42, 90, 42, { sw: FINE }), line(20, 64, 90, 64, { sw: FINE }),
        ...packing(20, 90, 42, 64, 14),
        line(20, 80, 90, 80, { sw: FINE }),
        circle(10, 72, 9, PAPER),
        ...fanBlades(10, 72, 7.5, 3, true),
        line(19, 72, 20, 72),
      ],
    },
    {
      id: 'tower.cooling.induced', name: 'Induced-Draft Cooling Tower', tagPrefix: 'CT',
      keywords: ['cooling tower', 'induced draft', 'tower', 'cooling water', 'evaporative', 'fan stack'],
      legend: 'Induced-draft cooling tower', w: 100, h: 100,
      ports: [port('in', 100, 40, 'E'), port('out', 50, 100, 'S')],
      shapes: [
        line(ctR(40), 40, 100, 40), line(50, 90, 50, 100),
        polygon([[10, 90], [90, 90], [78, 24], [22, 24]], PAPER),
        rect(34, 6, 32, 18, PAPER),
        ...fanBlades(50, 15, 13, 3.5, false),
        circle(50, 15, 2.2, Object.assign({ sw: SEC }, PAPER)),
        line(28, 40, ctR(40), 40, { sw: SEC }),
        ...sprays([36, 50, 64], 40),
        line(ctL(50), 50, ctR(50), 50, { sw: FINE }), line(ctL(68), 68, ctR(68), 68, { sw: FINE }),
        ...packing(24, 76, 50, 68, 13),
        line(ctL(82), 82, ctR(82), 82, { sw: FINE }),
      ],
    },
    {
      id: 'furnace', name: 'Fired Heater (Furnace)', tagPrefix: 'H',
      keywords: ['furnace', 'fired heater', 'heater', 'process heater', 'stack', 'burner', 'radiant'],
      legend: 'Fired heater', w: 80, h: 140,
      ports: [port('in', 0, 80, 'W'), port('out', 80, 80, 'E'), port('fuel', 40, 140, 'S'), port('flue', 40, 0, 'N')],
      shapes: [
        line(40, 130, 40, 140),
        rect(32, 0, 16, 36, PAPER),
        polygon([[10, 60], [24, 36], [56, 36], [70, 60]], PAPER),
        rect(10, 60, 60, 70, PAPER),
        polyline([[0, 80], ...zigzag(16, 64, 80, 8, 8), [80, 80]], { sw: SEC }),
        ...[25, 40, 55].map(x => flame(x, 128, 13)),
      ],
    },
    {
      id: 'boiler', name: 'Boiler', tagPrefix: 'BL',
      keywords: ['boiler', 'steam generator', 'steam boiler', 'water tube', 'fire tube', 'drum'],
      legend: 'Steam boiler', w: 80, h: 100,
      ports: [port('feed', 0, 10, 'W'), port('steam', 80, 10, 'E'), port('fuel', 40, 100, 'S'),
        port('blowdown', 60, 100, 'S'), port('flue', 80, 40, 'E')],
      shapes: [
        line(0, 10, 14, 10), line(66, 10, 80, 10), line(40, 90, 40, 100), line(60, 90, 60, 100), line(70, 40, 80, 40),
        line(24, 20, 24, 30), line(56, 20, 56, 30),
        rect(10, 30, 60, 60, PAPER),
        ...[24, 32, 40, 48, 56].map(x => line(x, x === 24 || x === 56 ? 30 : 20, x, 62, { sw: FINE })),
        rect(18, 60, 44, 8, Object.assign({ sw: SEC, rx: 4 }, PAPER)),
        rect(14, 0, 52, 20, Object.assign({ rx: 10 }, PAPER)),
        line(18, 10, 62, 10, { sw: FINE, dash: 'dashed' }),
        flame(40, 86, 13),
      ],
    },
    {
      id: 'heater.thermopack', name: 'Thermic Fluid Heater (Thermopack)', tagPrefix: 'H',
      keywords: ['thermopack', 'thermic fluid', 'thermal oil', 'hot oil', 'heater', 'tfh', 'hot oil system', 'package'],
      legend: 'Thermic fluid heater (thermopack)', w: 90, h: 110,
      ports: [port('hosOut', 90, 22, 'E'), port('horIn', 90, 70, 'E'), port('fuel', 0, 96, 'W'), port('flue', 45, 0, 'N')],
      shapes: [
        line(45, 0, 45, 10), line(72, 22, 90, 22), line(72, 70, 90, 70), line(0, 96, 14, 96),
        rect(10, 10, 70, 100, PAPER),
        path('M72 22 H24 ' + [0, 1, 2, 3, 4].map(i => `A5 4 0 0 0 24 ${30 + i * 8} H66 A5 4 0 0 1 66 ${34 + i * 8} H24`).join(' ').replace(/ H24$/, '') + ' V70 H72', { sw: SEC }),
        flame(45, 104, 12),
        text(45, 18, 'TFH', 7, { bold: true }),
      ],
    },
  ]);

  PID.Symbols.register([...pumps, ...compressors, ...drivers, ...exchangers, ...heating]);
})(window.PID);
