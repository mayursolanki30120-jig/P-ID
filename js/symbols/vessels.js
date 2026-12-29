/* P&ID Designer — built-in symbol library: vessels, tanks, columns, reactors, separators, filters, solids handling.
 * Categories: Vessels & Tanks, Columns & Reactors, Separators & Filters, Solids Handling.
 * Pure data + small geometry helpers; registered with PID.Symbols at load time (no UI, no other module needed).
 * Conventions (shared by every symbol file): stroke currentColor, body sw 1.5, details 1–1.2, closed bodies
 * fill 'paper', ports on the 10-grid relative to the box centre, dir = direction a pipe leaves the port.
 * Vessel shells use 2:1 elliptical (dished) heads. Nozzles that do not sit on the outline get a short stub that
 * ends exactly at the port, so a connected pipe always meets the drawn body.
 */
(function (PID) {
  'use strict';
  if (!PID || !PID.Symbols || typeof PID.Symbols.register !== 'function') return;

  /* ------------------------------------------------------------------------------------------------------------
   * Primitive helpers
   * ---------------------------------------------------------------------------------------------------------- */

  const SEC = 1.2;   // secondary detail stroke (internals, impellers, trays)
  const FINE = 1;    // fine detail stroke (packing, hatching, levels)
  const PAPER = { fill: 'paper' };
  const SOLID = { fill: 'currentColor', stroke: 'none' };

  const r2 = v => Math.round(v * 100) / 100;
  const st = (base, style) => (style ? Object.assign(base, style) : base);
  const sx = (a, b) => Object.assign({}, a, b);
  const pt = (x, y) => [r2(x), r2(y)];

  const line = (x1, y1, x2, y2, s) => st({ t: 'line', x1: r2(x1), y1: r2(y1), x2: r2(x2), y2: r2(y2) }, s);
  const rect = (x, y, w, h, s) => st({ t: 'rect', x, y, w, h }, s);
  const circle = (cx, cy, r, s) => st({ t: 'circle', cx, cy, r }, s);
  const polygon = (pts, s) => st({ t: 'polygon', pts: pts.map(p => pt(p[0], p[1])) }, s);
  const polyline = (pts, s) => st({ t: 'polyline', pts: pts.map(p => pt(p[0], p[1])) }, s);
  const path = (d, s) => st({ t: 'path', d }, s);
  const arc = (cx, cy, r, a0, a1, s) => st({ t: 'arc', cx, cy, r, a0, a1 }, s);
  const text = (x, y, str, size, s) => st({ t: 'text', x, y, text: str, size, anchor: 'middle' }, s);
  const port = (id, x, y, dir, kind) => (kind ? { id, x, y, dir, kind } : { id, x, y, dir });
  const sig = (id, x, y, dir) => port(id, x, y, dir, 'signal');
  /** Nozzle stub (process line weight). */
  const stub = (x1, y1, x2, y2, s) => line(x1, y1, x2, y2, s);

  const group = (base, defs) => defs.map(d => Object.assign({}, base, d));
  const rad = d => d * Math.PI / 180;
  const onCircle = (cx, cy, r, deg) => [cx + r * Math.cos(rad(deg)), cy + r * Math.sin(rad(deg))];

  /** Vertical shell x0..x1 with dished heads: top apex yT, bottom apex yB, head depths hdT / hdB. */
  function vShellD(x0, x1, yT, yB, hdT, hdB = hdT) {
    const rx = r2((x1 - x0) / 2);
    return `M${x0} ${yT + hdT} A${rx} ${hdT} 0 0 1 ${x1} ${yT + hdT} L${x1} ${yB - hdB} ` +
      `A${rx} ${hdB} 0 0 1 ${x0} ${yB - hdB} Z`;
  }
  const vShell = (x0, x1, yT, yB, hdT, hdB, s) => path(vShellD(x0, x1, yT, yB, hdT, hdB), sx(PAPER, s));

  /** Horizontal shell y0..y1 with dished heads: left apex xL, right apex xR, head depth hd. */
  function hShellD(xL, xR, y0, y1, hd) {
    const ry = r2((y1 - y0) / 2);
    return `M${xL + hd} ${y0} L${xR - hd} ${y0} A${hd} ${ry} 0 0 1 ${xR - hd} ${y1} ` +
      `L${xL + hd} ${y1} A${hd} ${ry} 0 0 1 ${xL + hd} ${y0} Z`;
  }
  const hShell = (xL, xR, y0, y1, hd, s) => path(hShellD(xL, xR, y0, y1, hd), sx(PAPER, s));

  /** y of a top dished head (x0..x1, apex yT, depth hd) at x; bottom head variant mirrors it. */
  function headTopY(x0, x1, yT, hd, x) {
    const u = (x - (x0 + x1) / 2) / ((x1 - x0) / 2);
    return r2(yT + hd - hd * Math.sqrt(Math.max(0, 1 - u * u)));
  }
  function headBotY(x0, x1, yB, hd, x) {
    const u = (x - (x0 + x1) / 2) / ((x1 - x0) / 2);
    return r2(yB - hd + hd * Math.sqrt(Math.max(0, 1 - u * u)));
  }
  /** x of the left / right head of a horizontal shell at y. */
  function headLeftX(xL, y0, y1, hd, y) {
    const v = (y - (y0 + y1) / 2) / ((y1 - y0) / 2);
    return r2(xL + hd - hd * Math.sqrt(Math.max(0, 1 - v * v)));
  }
  const headRightX = (xR, y0, y1, hd, y) => r2(xR - (headLeftX(0, y0, y1, hd, y)));

  /** Small solid arrow head with its tip at (x,y) pointing at angle deg. */
  function arrowHead(x, y, deg, len = 6, half = 2.4, s) {
    const c = Math.cos(rad(deg)), si = Math.sin(rad(deg));
    const bx = x - len * c, by = y - len * si;
    return polygon([[x, y], [bx - half * si, by + half * c], [bx + half * si, by - half * c]], sx(SOLID, s));
  }
  /** Rotation indicator: thin arc with an arrow head at its end (a1 > a0 = clockwise). */
  function spinArrow(cx, cy, r, a0, a1, s) {
    const end = onCircle(cx, cy, r, a1);
    const dir = a1 + (a1 > a0 ? 90 : -90);
    // pull the arc end back under the arrow head so the line does not poke through the tip
    const back = (a1 > a0 ? -1 : 1) * (5 / (r * Math.PI / 180));
    return [arc(cx, cy, r, a0, r2(a1 + back), sx({ sw: FINE }, s)), arrowHead(end[0], end[1], dir, 5.5, 2.4, s)];
  }

  /** Liquid level: dashed surface line with the ▽ level mark (shown when prop 'level' is set, or always). */
  function level(x0, x1, y, when = 'level') {
    const xm = r2(x0 + (x1 - x0) * 0.72);
    const s = when ? { when } : {};
    return [
      line(x0, y, x1, y, sx({ sw: FINE, dash: 'dashed' }, s)),
      polygon([[xm - 4, y - 6.5], [xm + 4, y - 6.5], [xm, y - 0.6]], sx({ sw: FINE }, s)),
    ];
  }

  /** Vertical zig-zag spring from (x,y0) to (x,y1). */
  function spring(x, y0, y1, amp = 4, n = 6) {
    const pts = [[x, y0]];
    const seg = (y1 - y0) / n;
    for (let i = 0; i < n; i++) pts.push([x + (i % 2 ? amp : -amp), y0 + seg * (i + 0.5)]);
    pts.push([x, y1]);
    return polyline(pts, { sw: FINE });
  }

  /** Saw-toothed jaw from (x0,y0) to (x1,y1), n teeth of depth amp on the side given by sgn (+1 = left of travel). */
  function teeth(x0, y0, x1, y1, n, amp, sgn) {
    const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy);
    const nx = (-dy / L) * sgn, ny = (dx / L) * sgn;
    const pts = [[x0, y0]];
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n, v = (i + 1) / n;
      pts.push([x0 + dx * u + nx * amp, y0 + dy * u + ny * amp], [x0 + dx * v, y0 + dy * v]);
    }
    return polyline(pts, { sw: SEC });
  }

  /** Electric motor bubble (circle + 'M'), as used for agitator drives. */
  const motor = (cx, cy, r = 10) => [circle(cx, cy, r, PAPER), text(cx, cy + 0.5, 'M', r2(r * 1.15))];

  const LEVEL_FIELD = { key: 'level', label: 'Show liquid level', type: 'checkbox', default: false };
  const JACKET_FIELD = { key: 'jacket', label: 'Jacket', type: 'checkbox', default: true };
  /** Heating / cooling coil of a reactor: limpet (half-pipe) coil welded outside, or a helical coil inside. */
  const COIL_FIELD = {
    key: 'coil', label: 'Coil', type: 'select', default: 'none',
    options: [['none', 'None'], ['limpet', 'Limpet coil (outside)'], ['internal', 'Internal coil']],
  };
  /** Limpet coil: half-pipe bumps on both sides of a vertical shell x0..x1 from y0 to y1. */
  function limpet(x0, x1, y0, y1, pitch = 8) {
    const out = [];
    for (let y = y0; y + pitch <= y1 + 0.01; y += pitch) {
      out.push(path(`M${x0} ${r2(y)} A${pitch / 2} ${pitch / 2} 0 0 0 ${x0} ${r2(y + pitch)}`, { sw: FINE, when: 'coil=limpet' }));
      out.push(path(`M${x1} ${r2(y)} A${pitch / 2} ${pitch / 2} 0 0 1 ${x1} ${r2(y + pitch)}`, { sw: FINE, when: 'coil=limpet' }));
    }
    return out;
  }
  /** Internal helical coil seen from the side: flat ellipses from y0 to y1. */
  function innerCoil(x0, x1, y0, y1, pitch = 8) {
    const out = [], rx = (x1 - x0) / 2;
    for (let y = y0; y <= y1 + 0.01; y += pitch) {
      out.push(path(`M${x0} ${r2(y)} A${rx} 2.6 0 1 0 ${x1} ${r2(y)} A${rx} 2.6 0 1 0 ${x0} ${r2(y)}`, { sw: FINE, when: 'coil=internal' }));
    }
    return out;
  }
  const IMPELLER_FIELD = {
    key: 'impeller', label: 'Impeller', type: 'select', default: 'turbine',
    options: [['turbine', 'Turbine'], ['gasinducing', 'Gas-inducing turbine'], ['propeller', 'Propeller'], ['paddle', 'Paddle'],
      ['anchor', 'Anchor'], ['none', 'None']],
  };

  /** Agitator: shaft from yTop down to the impeller at yImp (half width hw); the anchor variant sits at yAnchor. */
  function agitator(cx, yTop, yImp, hw, yAnchor, anchorH) {
    const W = s => ({ when: s });
    return [
      line(cx, yTop, cx, yImp, sx({ sw: SEC }, W('impeller=turbine|propeller|paddle'))),
      line(cx, yTop, cx, yAnchor, sx({ sw: SEC }, W('impeller=anchor'))),
      // turbine: bow-tie blades
      polygon([[cx, yImp], [cx - hw, yImp - 5], [cx - hw, yImp + 5]], sx({ sw: SEC, fill: 'paper' }, W('impeller=turbine'))),
      polygon([[cx, yImp], [cx + hw, yImp - 5], [cx + hw, yImp + 5]], sx({ sw: SEC, fill: 'paper' }, W('impeller=turbine'))),
      // propeller: two twisted blades
      path(`M${cx} ${yImp} Q${r2(cx - hw * 0.5)} ${yImp - 8} ${cx - hw} ${yImp - 2} Q${r2(cx - hw * 0.55)} ${yImp + 4} ${cx} ${yImp} Z`,
        sx({ sw: SEC, fill: 'paper' }, W('impeller=propeller'))),
      path(`M${cx} ${yImp} Q${r2(cx + hw * 0.5)} ${yImp + 8} ${cx + hw} ${yImp + 2} Q${r2(cx + hw * 0.55)} ${yImp - 4} ${cx} ${yImp} Z`,
        sx({ sw: SEC, fill: 'paper' }, W('impeller=propeller'))),
      // paddle: flat blade
      rect(cx - hw, yImp - 2.5, 2 * hw, 5, sx({ sw: SEC, fill: 'paper' }, W('impeller=paddle'))),
      // gas-inducing (self-aspirating) turbine: hollow shaft drawing gas from the headspace through inlet holes,
      // hollow rotor dispersing it as bubbles at the blade tips
      line(cx - 2, yTop, cx - 2, yImp - 4, sx({ sw: SEC }, W('impeller=gasinducing'))),
      line(cx + 2, yTop, cx + 2, yImp - 4, sx({ sw: SEC }, W('impeller=gasinducing'))),
      polyline([[cx - 7, yTop + 27], [cx - 2.6, yTop + 30]], sx({ sw: FINE }, W('impeller=gasinducing'))),
      polyline([[cx + 7, yTop + 27], [cx + 2.6, yTop + 30]], sx({ sw: FINE }, W('impeller=gasinducing'))),
      arrowHead(cx - 2.6, yTop + 30, 34, 3.5, 1.6, W('impeller=gasinducing')),
      arrowHead(cx + 2.6, yTop + 30, 146, 3.5, 1.6, W('impeller=gasinducing')),
      rect(cx - hw, yImp - 4, 2 * hw, 8, sx({ sw: SEC, fill: 'paper' }, W('impeller=gasinducing'))),
      line(cx - hw + 3, yImp, cx + hw - 3, yImp, sx({ sw: FINE, dash: 'dashed' }, W('impeller=gasinducing'))),
      ...[-1, 1].flatMap(sg => [
        circle(r2(cx + sg * (hw + 3.5)), yImp - 1, 1.6, sx({ sw: FINE }, W('impeller=gasinducing'))),
        circle(r2(cx + sg * (hw + 6.5)), yImp - 6, 2, sx({ sw: FINE }, W('impeller=gasinducing'))),
        circle(r2(cx + sg * (hw + 3)), yImp - 11, 1.4, sx({ sw: FINE }, W('impeller=gasinducing'))),
      ]),
      // anchor: U following the bottom head
      path(`M${cx - hw} ${yAnchor - anchorH} V${yAnchor - 6} Q${cx - hw} ${yAnchor} ${cx - hw + 6} ${yAnchor} ` +
        `H${cx + hw - 6} Q${cx + hw} ${yAnchor} ${cx + hw} ${yAnchor - 6} V${yAnchor - anchorH}`,
        sx({ sw: SEC }, W('impeller=anchor'))),
    ];
  }

  /** Grid of small particles (catalyst / fluidised bed) inside x0..x1, y0..y1. */
  function particles(x0, x1, y0, y1, step, r) {
    const out = [];
    let row = 0;
    for (let y = y0; y <= y1 + 1e-6; y += step, row++) {
      for (let x = x0 + (row % 2 ? step / 2 : 0); x <= x1 + 1e-6; x += step) out.push(circle(r2(x), r2(y), r, { sw: FINE }));
    }
    return out;
  }

  /** Packed bed between y0 and y1 across x0..x1: support/hold-down lines and crossed diagonals. */
  const packing = (x0, x1, y0, y1) => [
    line(x0, y0, x1, y0, { sw: SEC }), line(x0, y1, x1, y1, { sw: SEC }),
    line(x0, y0, x1, y1, { sw: FINE }), line(x1, y0, x0, y1, { sw: FINE }),
  ];
  /** Mesh pad / demister: thin box with cross hatching (cells of width cw). */
  function meshPad(x0, x1, y0, y1, cw = 10) {
    const out = [line(x0, y0, x1, y0, { sw: FINE }), line(x0, y1, x1, y1, { sw: FINE })];
    for (let x = x0; x < x1 - 1e-6; x += cw) {
      const xe = Math.min(x1, x + cw);
      out.push(line(x, y0, xe, y1, { sw: FINE }), line(xe, y0, x, y1, { sw: FINE }));
    }
    return out;
  }

  /* ------------------------------------------------------------------------------------------------------------
   * Vessels & Tanks  (T tanks, V vessels and lab bottles, D drums)
   * ---------------------------------------------------------------------------------------------------------- */

  const VT = { category: 'Vessels & Tanks', equipment: true, showTag: true, tagPrefix: 'T' };

  // Standard 120-wide storage-tank side ports: upper pair (in*), lower pair (out*), bottom.
  const tankSides = (yIn, yOut, w = 120, h = 120) => [
    port('inL', 0, yIn, 'W'), port('inR', w, yIn, 'E'), port('outL', 0, yOut, 'W'), port('outR', w, yOut, 'E'),
    port('bottom', w / 2, h, 'S'),
  ];

  // vessel.vertical geometry (60x180, nozzle numbering as in ISO drawings)
  const VV = { x0: 0, x1: 60, yT: 10, yB: 170, hd: 15 };
  const vvTop = x => headTopY(VV.x0, VV.x1, VV.yT, VV.hd, x);

  // vessel.horizontal geometry (180x80)
  const HV = { xL: 0, xR: 180, y0: 10, y1: 70, hd: 15 };

  const vessels = group(VT, [
    {
      id: 'tank.open', name: 'Open Tank',
      keywords: ['tank', 'open', 'open top', 'basin', 'pit', 'sump', 'atmospheric', 'storage', 'vat'],
      legend: 'Open-top tank', w: 120, h: 100,
      fields: [LEVEL_FIELD],
      ports: [port('top', 60, 0, 'N'), port('inL', 0, 30, 'W'), port('inR', 120, 30, 'E'),
        port('outL', 0, 80, 'W'), port('outR', 120, 80, 'E'), port('bottom', 60, 100, 'S')],
      shapes: [
        polyline([[0, 0], [0, 100], [120, 100], [120, 0]], PAPER),
        line(-3, 0, 0, 0, { sw: SEC }), line(120, 0, 123, 0, { sw: SEC }),
        ...level(0, 120, 20),
      ],
    },
    {
      id: 'tank.coneroof', name: 'Cone Roof Tank',
      keywords: ['tank', 'storage', 'cone roof', 'fixed roof', 'atmospheric', 'api 650'],
      legend: 'Cone roof storage tank', w: 120, h: 120,
      fields: [LEVEL_FIELD],
      ports: [port('top', 60, 0, 'N'), port('topL', 30, 10, 'N'), port('topR', 90, 10, 'N'), ...tankSides(40, 100)],
      shapes: [
        polygon([[0, 120], [0, 20], [60, 0], [120, 20], [120, 120]], PAPER),
        ...level(0, 120, 40),
      ],
    },
    {
      id: 'tank.domeroof', name: 'Dome Roof Tank',
      keywords: ['tank', 'storage', 'dome roof', 'fixed roof', 'umbrella roof'],
      legend: 'Dome roof storage tank', w: 120, h: 120,
      fields: [LEVEL_FIELD],
      ports: [port('top', 60, 0, 'N'), ...tankSides(40, 100)],
      shapes: [
        path('M0 120 V20 A60 20 0 0 1 120 20 V120 Z', PAPER),
        ...level(0, 120, 40),
      ],
    },
    {
      id: 'tank.floatingroof', name: 'Floating Roof Tank',
      keywords: ['tank', 'storage', 'floating roof', 'external floating roof', 'efr', 'crude', 'pontoon'],
      legend: 'Floating roof storage tank', w: 120, h: 120,
      ports: [port('inL', 0, 60, 'W'), port('inR', 120, 60, 'E'), port('outL', 0, 100, 'W'),
        port('outR', 120, 100, 'E'), port('bottom', 60, 120, 'S')],
      shapes: [
        polyline([[0, 0], [0, 120], [120, 120], [120, 0]], PAPER),
        // rolling ladder from the wall top down to the deck
        line(116, 2, 84, 30, { sw: FINE }),
        // deck legs
        line(30, 36, 30, 42, { sw: FINE }), line(60, 36, 60, 42, { sw: FINE }), line(90, 36, 90, 42, { sw: FINE }),
        // pontoon deck with rim seals
        rect(6, 30, 108, 6, { sw: SEC, fill: 'paper' }),
        polygon([[0.75, 29], [6, 30], [6, 36], [0.75, 37]], { sw: FINE }),
        polygon([[119.25, 29], [114, 30], [114, 36], [119.25, 37]], { sw: FINE }),
        line(-3, 0, 0, 0, { sw: SEC }), line(120, 0, 123, 0, { sw: SEC }),
      ],
    },
    {
      id: 'vessel.vertical', name: 'Vertical Vessel', tagPrefix: 'V',
      keywords: ['vessel', 'vertical', 'pressure vessel', 'receiver', 'tank', 'accumulator', 'dished', 'nozzles'],
      legend: 'Vertical vessel', w: 60, h: 180,
      fields: [LEVEL_FIELD, { key: 'nozzles', label: 'Show nozzle numbers', type: 'checkbox', default: false }],
      // port order = nozzle numbering N1..N8, clockwise from the top nozzle
      ports: [
        port('top', 30, 0, 'N'), port('topR', 50, 0, 'N'), port('inR', 60, 40, 'E'), port('outR', 60, 140, 'E'),
        port('bottom', 30, 180, 'S'), port('outL', 0, 140, 'W'), port('inL', 0, 40, 'W'), port('topL', 10, 0, 'N'),
      ],
      shapes: [
        stub(10, vvTop(10), 10, 0), stub(50, vvTop(50), 50, 0), stub(30, 10, 30, 0), stub(30, 170, 30, 180),
        vShell(VV.x0, VV.x1, VV.yT, VV.yB, VV.hd),
        ...level(0, 60, 60),
        // nozzle numbers N1..N8 (ports in the same order)
        ...[['N1', 30, 19], ['N2', 47, 24], ['N3', 51, 40], ['N4', 51, 140], ['N5', 30, 161], ['N6', 9, 140],
          ['N7', 9, 40], ['N8', 13, 24]].map(([s, x, y]) => text(x, y, s, 7, { when: 'nozzles' })),
      ],
    },
    {
      id: 'vessel.horizontal', name: 'Horizontal Vessel', tagPrefix: 'V',
      keywords: ['vessel', 'horizontal', 'pressure vessel', 'receiver', 'bullet', 'tank', 'saddles', 'dished'],
      legend: 'Horizontal vessel', w: 180, h: 80,
      fields: [LEVEL_FIELD],
      ports: [port('left', 0, 40, 'W'), port('right', 180, 40, 'E'), port('top', 90, 0, 'N'),
        port('topL', 60, 0, 'N'), port('topR', 120, 0, 'N'), port('botL', 60, 80, 'S'), port('botR', 120, 80, 'S')],
      shapes: [
        polygon([[32, 66], [48, 66], [52, 80], [28, 80]], { sw: SEC, fill: 'paper' }),
        polygon([[132, 66], [148, 66], [152, 80], [128, 80]], { sw: SEC, fill: 'paper' }),
        stub(60, 10, 60, 0), stub(90, 10, 90, 0), stub(120, 10, 120, 0), stub(60, 70, 60, 80), stub(120, 70, 120, 80),
        hShell(HV.xL, HV.xR, HV.y0, HV.y1, HV.hd),
        ...level(headLeftX(0, 10, 70, 15, 30), headRightX(180, 10, 70, 15, 30), 30),
      ],
    },
    {
      id: 'vessel.drum', name: 'Drum', tagPrefix: 'D',
      keywords: ['drum', 'horizontal', 'reflux drum', 'accumulator', 'condenser drum', 'flash drum', 'boot', 'receiver'],
      legend: 'Drum', w: 120, h: 60,
      fields: [LEVEL_FIELD, { key: 'boot', label: 'Water boot', type: 'checkbox', default: false }],
      ports: [port('left', 0, 30, 'W'), port('right', 120, 30, 'E'), port('top', 60, 0, 'N'), port('topL', 30, 0, 'N'),
        port('bottom', 60, 60, 'S'), port('boot', 90, 60, 'S')],
      shapes: [
        path('M82 49 V54 A8 6 0 0 0 98 54 V49', { fill: 'paper', when: 'boot' }),
        stub(30, 10, 30, 0), stub(60, 10, 60, 0), stub(60, 50, 60, 60), stub(90, 50, 90, 60, { when: '!boot' }),
        hShell(0, 120, 10, 50, 10),
        ...level(headLeftX(0, 10, 50, 10, 26), headRightX(120, 10, 50, 10, 26), 26),
      ],
    },
    {
      id: 'vessel.sphere', name: 'Spherical Tank', tagPrefix: 'T',
      keywords: ['sphere', 'spherical', 'tank', 'lpg', 'horton sphere', 'pressurised storage', 'ball tank'],
      legend: 'Spherical tank', w: 100, h: 100,
      fields: [LEVEL_FIELD],
      ports: [port('top', 50, 10, 'N'), port('left', 10, 50, 'W'), port('right', 90, 50, 'E'), port('bottom', 50, 100, 'S')],
      shapes: [
        line(20, 50, 20, 100, { sw: SEC }), line(80, 50, 80, 100, { sw: SEC }),
        line(15, 100, 25, 100, { sw: SEC }), line(75, 100, 85, 100, { sw: SEC }),
        line(20, 88, 44, 96, { sw: FINE }), line(80, 88, 56, 96, { sw: FINE }),
        circle(50, 50, 40, PAPER),
        stub(50, 90, 50, 100),
        ...level(r2(50 - Math.sqrt(1600 - 400)), r2(50 + Math.sqrt(1600 - 400)), 30),
      ],
    },
    {
      id: 'vessel.jacketed', name: 'Jacketed Vessel', tagPrefix: 'V',
      keywords: ['vessel', 'jacket', 'jacketed', 'heating jacket', 'cooling jacket', 'tank', 'double wall'],
      legend: 'Jacketed vessel', w: 100, h: 160,
      fields: [LEVEL_FIELD],
      ports: [port('top', 50, 0, 'N'), port('topL', 30, 0, 'N'), port('topR', 70, 0, 'N'),
        port('inL', 0, 40, 'W'), port('inR', 100, 40, 'E'),
        port('jacketIn', 0, 130, 'W'), port('jacketOut', 100, 70, 'E'), port('bottom', 50, 160, 'S')],
      shapes: [
        path('M12 60 L12 135 A38 23 0 0 0 88 135 L88 60 Z', PAPER),
        stub(12, 130, 0, 130), stub(88, 70, 100, 70),
        stub(20, 40, 0, 40), stub(80, 40, 100, 40),
        stub(30, headTopY(20, 80, 10, 15, 30), 30, 0), stub(70, headTopY(20, 80, 10, 15, 70), 70, 0), stub(50, 10, 50, 0),
        vShell(20, 80, 10, 150, 15),
        stub(50, 150, 50, 160),
        ...level(20, 80, 70),
      ],
    },
    {
      id: 'vessel.gasholder', name: 'Gas Holder', tagPrefix: 'V',
      keywords: ['gas holder', 'gasholder', 'gasometer', 'bell', 'telescopic', 'biogas', 'gas storage'],
      legend: 'Gas holder', w: 120, h: 120,
      ports: [port('top', 60, 0, 'N'), port('inL', 0, 100, 'W'), port('outR', 120, 100, 'E'), port('bottom', 60, 120, 'S')],
      shapes: [
        polyline([[0, 50], [0, 120], [120, 120], [120, 50]], PAPER),
        line(0, 62, 120, 62, { sw: FINE, dash: 'dashed' }),
        line(10, 50, 10, 104, { sw: FINE, dash: 'dashed' }), line(110, 50, 110, 104, { sw: FINE, dash: 'dashed' }),
        path('M10 50 V22 A50 22 0 0 1 110 22 V50', PAPER),
        line(-3, 50, 0, 50, { sw: SEC }), line(120, 50, 123, 50, { sw: SEC }),
      ],
    },
    {
      id: 'vessel.cylinder', name: 'Gas Cylinder', tagPrefix: 'V',
      keywords: ['gas cylinder', 'bottle', 'gas bottle', 'cylinder', 'nitrogen', 'compressed gas', 'calibration gas'],
      legend: 'Gas cylinder', w: 40, h: 100,
      fields: [{ key: 'gas', label: 'Gas', type: 'text', default: '' }],
      ports: [port('out', 20, 0, 'N')],
      shapes: [
        stub(20, 6, 20, 0),
        rect(15, 12, 10, 9, PAPER),
        rect(12, 6, 16, 6, { sw: SEC, fill: 'paper' }),
        path('M6 100 V34 A14 14 0 0 1 34 34 V100 Z', PAPER),
        line(6, 40, 34, 40, { sw: FINE }),
        text(20, 66, '', 9, { bind: 'prop:gas', bold: true }),
      ],
    },
    {
      id: 'vessel.reservoir', name: 'Reservoir Bottle', tagPrefix: 'V',
      keywords: ['reservoir', 'bottle', 'lab', 'laboratory', 'solvent bottle', 'feed bottle', 'container', 'carboy'],
      legend: 'Reservoir bottle', w: 60, h: 100,
      fields: [
        { key: 'content', label: 'Content', type: 'text', default: '' },
        { key: 'dip', label: 'Dip tube', type: 'checkbox', default: true },
        LEVEL_FIELD,
      ],
      ports: [port('top', 30, 0, 'N'), port('outL', 0, 80, 'W'), port('outR', 60, 80, 'E'), port('bottom', 30, 100, 'S')],
      shapes: [
        // lab bottle: screw cap, neck, rounded shoulders, flat bottom with rounded corners
        path('M23 8 V15 Q23 21 13 24 Q0 28 0 42 V92 Q0 100 8 100 H52 Q60 100 60 92 V42 Q60 28 47 24 ' +
          'Q37 21 37 15 V8 Z', PAPER),
        rect(20, 0, 20, 8, { sw: SEC, fill: 'paper', rx: 1.5 }),
        line(26, 2.5, 26, 5.5, { sw: FINE }), line(30, 2.5, 30, 5.5, { sw: FINE }), line(34, 2.5, 34, 5.5, { sw: FINE }),
        // dip tube from the cap to just above the bottom
        polyline([[30, 8], [30, 94]], { sw: SEC, when: 'dip' }),
        ...level(0, 60, 44),
        rect(6, 59, 48, 12, { fill: 'paper', stroke: 'none', when: 'content' }),
        text(30, 65, '', 9, { bind: 'prop:content' }),
      ],
    },
    {
      id: 'vessel.ibc', name: 'IBC Tote', tagPrefix: 'T',
      keywords: ['ibc', 'tote', 'intermediate bulk container', 'container', 'cage', 'pallet', 'drum'],
      legend: 'IBC tote', w: 80, h: 80,
      ports: [port('top', 40, 0, 'N'), port('out', 80, 60, 'E')],
      shapes: [
        stub(40, 4, 40, 0),
        rect(32, 4, 16, 6, { sw: SEC, fill: 'paper' }),
        rect(0, 10, 80, 60, PAPER),
        rect(5, 14, 70, 52, { sw: FINE, rx: 6 }),
        line(20, 10, 20, 70, { sw: FINE }), line(40, 10, 40, 70, { sw: FINE }), line(60, 10, 60, 70, { sw: FINE }),
        line(0, 30, 80, 30, { sw: FINE }), line(0, 50, 80, 50, { sw: FINE }),
        rect(0, 70, 80, 4, { sw: SEC, fill: 'paper' }),
        rect(2, 74, 10, 6, { sw: SEC, fill: 'paper' }), rect(35, 74, 10, 6, { sw: SEC, fill: 'paper' }),
        rect(68, 74, 10, 6, { sw: SEC, fill: 'paper' }),
      ],
    },
    {
      id: 'vessel.carboy', name: 'Carboy / Barrel', tagPrefix: 'CB',
      keywords: ['carboy', 'barrel', 'drum', 'charging drum', 'chemical drum', 'hdpe drum', 'al drum', 'container', 'charging'],
      legend: 'Carboy / barrel', w: 80, h: 44,
      ports: [port('out', 80, 22, 'E'), port('top', 40, 4, 'N')],
      shapes: [
        stub(72, 22, 80, 22),
        path('M12 4 H62 A10 18 0 0 1 62 40 H12', PAPER),
        path('M12 4 A10 18 0 1 0 12 40 A10 18 0 1 0 12 4', PAPER),
        path('M30 4 A10 18 0 0 1 30 40', { sw: SEC }), path('M34 4 A10 18 0 0 1 34 40', { sw: SEC }),
        path('M48 4 A10 18 0 0 1 48 40', { sw: SEC }), path('M52 4 A10 18 0 0 1 52 40', { sw: SEC }),
      ],
    },
    {
      id: 'vessel.vacuumtrap', name: 'Vacuum Trap / Catch Pot', tagPrefix: 'V',
      keywords: ['vacuum trap', 'catch pot', 'receiving pot', 'knock out pot', 'ko pot', 'seal pot', 'liquid trap', 'receiver'],
      legend: 'Vacuum trap / catch pot', w: 60, h: 100,
      fields: [LEVEL_FIELD],
      ports: [port('in', 20, 0, 'N'), port('out', 40, 0, 'N'), port('side', 60, 40, 'E'), port('drain', 30, 100, 'S')],
      shapes: [
        stub(20, headTopY(5, 55, 10, 10, 20), 20, 0), stub(40, headTopY(5, 55, 10, 10, 40), 40, 0),
        stub(55, 40, 60, 40), stub(30, 90, 30, 100),
        vShell(5, 55, 10, 90, 10),
        line(20, headTopY(5, 55, 10, 10, 20), 20, 66, { sw: SEC }),
        ...level(5, 55, 58),
      ],
    },
    {
      id: 'bin.hopper', name: 'Bin / Hopper', tagPrefix: 'T',
      keywords: ['bin', 'hopper', 'bunker', 'surge bin', 'feed hopper', 'solids', 'powder', 'cone'],
      legend: 'Bin / hopper', w: 80, h: 100,
      fields: [{ key: 'open', label: 'Open top', type: 'checkbox', default: false }],
      ports: [port('top', 40, 0, 'N'), port('inL', 0, 20, 'W'), port('bottom', 40, 100, 'S')],
      shapes: [
        polyline([[0, 0], [0, 50], [32, 90], [48, 90], [80, 50], [80, 0]], PAPER),
        line(0, 0, 80, 0, { when: '!open' }),
        line(-3, 0, 0, 0, { sw: SEC, when: 'open' }), line(80, 0, 83, 0, { sw: SEC, when: 'open' }),
        stub(40, 90, 40, 100),
      ],
    },
    {
      id: 'silo', name: 'Silo', tagPrefix: 'T',
      keywords: ['silo', 'storage silo', 'powder', 'grain', 'cement', 'flour', 'bulk solids', 'hopper'],
      legend: 'Silo', w: 80, h: 160,
      ports: [port('top', 40, 0, 'N'), port('topL', 20, 10, 'N'), port('inL', 0, 40, 'W'), port('bottom', 40, 140, 'S')],
      shapes: [
        line(6, 96, 6, 160, { sw: SEC }), line(74, 96, 74, 160, { sw: SEC }),
        line(1, 160, 11, 160, { sw: SEC }), line(69, 160, 79, 160, { sw: SEC }),
        line(6, 146, 30, 156, { sw: FINE }), line(74, 146, 50, 156, { sw: FINE }),
        polygon([[0, 20], [40, 0], [80, 20], [80, 100], [50, 130], [30, 130], [0, 100]], PAPER),
        stub(40, 130, 40, 140),
      ],
    },
  ]);

  /* ------------------------------------------------------------------------------------------------------------
   * Columns & Reactors  (C columns, R reactors, A agitators, MX mixers)
   * ---------------------------------------------------------------------------------------------------------- */

  const CR = { category: 'Columns & Reactors', equipment: true, showTag: true };

  // Column: 60x240, shell fills the box, 2:1 heads; ports on the outline.
  const colShell = () => vShell(0, 60, 0, 240, 15);
  const colPorts = () => [
    port('top', 30, 0, 'N'), port('reflux', 60, 40, 'E'), port('upL', 0, 40, 'W'), port('feed', 0, 120, 'W'),
    port('feedR', 60, 120, 'E'), port('reboil', 60, 200, 'E'), port('lowL', 0, 200, 'W'), port('bottom', 30, 240, 'S'),
  ];
  function trays() {
    const ys = [52, 66, 80, 94, 108, 132, 146, 160, 174, 188];
    const out = [];
    ys.forEach((y, i) => {
      if (i % 2 === 0) out.push(line(0, y, 46, y, { sw: SEC }), line(46, y, 46, y + 8, { sw: FINE }));
      else out.push(line(14, y, 60, y, { sw: SEC }), line(14, y, 14, y + 8, { sw: FINE }));
    });
    return out;
  }
  function distributor(x0, x1, y) {
    const out = [line(x0, y, x1, y, { sw: FINE })];
    const n = 4, step = (x1 - x0) / n;
    for (let i = 0; i < n; i++) { const x = r2(x0 + step * (i + 0.5)); out.push(line(x, y, x, y + 3, { sw: FINE })); }
    return out;
  }

  // Stirred reactor geometry: 100x200, shell x 20..80, top apex 40, bottom apex 180, jacket 8 outside.
  const RS = { x0: 20, x1: 80, yT: 40, yB: 180, hd: 15 };
  const rsTop = x => headTopY(RS.x0, RS.x1, RS.yT, RS.hd, x);
  const reactorBody = (jacketWhen = 'jacket', plain = false) => [
    path('M12 90 L12 165 A38 23 0 0 0 88 165 L88 90 Z', { fill: 'paper', when: jacketWhen }),
    stub(12, 160, 0, 160, { when: jacketWhen }), stub(88, 100, 100, 100, { when: jacketWhen }),
    // without a jacket the jacket ports become plain shell nozzles, so connected pipes still meet the body
    stub(20, 160, 0, 160, { when: '!' + jacketWhen }), stub(80, 100, 100, 100, { when: '!' + jacketWhen }),
    stub(20, 70, 0, 70), stub(80, 70, 100, 70),
    ...(plain ? [] : [stub(30, rsTop(30), 30, 30), stub(70, rsTop(70), 70, 30)]),
    vShell(RS.x0, RS.x1, RS.yT, RS.yB, RS.hd),
    stub(50, 180, 50, 200),
  ];

  /** Shapes of the wide batch reactor (240 x 240). o.plain: no nozzles on the head, manhole only when switched on;
   *  o.flange: body flange between head and shell. */
  function wideReactor(o = {}) {
    const mh = o.plain ? { when: 'manhole' } : {};
    const X0 = 40, X1 = 200, YT = 50, YB = 196, HD = 34;
    const top = x => headTopY(X0, X1, YT, HD, x);
    return [
      // jacket (behind the shell) and its connections
      path('M30 102 L30 162 A90 44 0 0 0 210 162 L210 102 Z', { fill: 'paper', when: 'jacket' }),
      stub(38, 180, 0, 180, { when: 'jacket' }), stub(210, 112, 240, 112, { when: 'jacket' }),
      stub(46, 180, 0, 180, { when: '!jacket' }), stub(200, 112, 240, 112, { when: '!jacket' }),
      // support lugs
      rect(14, 104, 16, 4, { sw: SEC, fill: 'paper', when: 'lugs' }), line(16, 108, 30, 120, { sw: SEC, when: 'lugs' }),
      rect(210, 104, 16, 4, { sw: SEC, fill: 'paper', when: 'lugs' }), line(224, 108, 210, 120, { sw: SEC, when: 'lugs' }),
      ...[16, 20, 24, 28].map(x => line(x, 100, x - 3, 104, { sw: FINE, when: 'lugs' })),
      ...[212, 216, 220, 224].map(x => line(x, 100, x + 3, 104, { sw: FINE, when: 'lugs' })),
      // nozzles
      ...(o.plain ? [] : [stub(64, top(64), 64, 20), stub(92, top(92), 92, 20), stub(174, top(174), 174, 20)]),
      stub(X0, 92, 0, 92), stub(X1, 92, 240, 92), stub(X0, 142, 0, 142), stub(X1, 142, 240, 142),
      stub(120, YB, 120, 240),
      // manhole on the top head
      line(141, top(141), 141, 30, mh), line(157, top(157), 157, 30, mh),
      rect(136, 26, 26, 4, Object.assign({ sw: SEC, fill: 'paper' }, mh)), Object.assign(text(149, 21, 'MH', 7), mh),
      // shell
      vShell(X0, X1, YT, YB, HD),
      // body flange with clamps between head and shell
      ...(o.flange ? [rect(X0 - 8, 80, X1 - X0 + 16, 4, { sw: SEC, fill: 'paper' }), rect(X0 - 8, 84, X1 - X0 + 16, 4, { sw: SEC, fill: 'paper' }),
        ...[X0 - 5, X1 + 5].map(x => rect(x - 1.5, 77, 3, 14, { sw: SEC, fill: 'paper' }))] : []),
      ...limpet(X0, X1, 106, 162),
      ...innerCoil(62, 178, 96, 140),
      ...level(X0, X1, 112),
      line(92, top(92), 92, 178, { sw: SEC, dash: 'dashed', when: 'dip' }),
      // drive: motor on a gearbox, shaft into the vessel
      ...agitator(120, 38, 162, 42, 188, 84),
      rect(110, 26, 20, 12, { sw: SEC, fill: 'paper' }),
      ...motor(120, 14, 10),
      line(120, 0, 120, 4, { sw: FINE }),
    ];
  }

  const WIDE_SIDE_PORTS = [port('inL', 0, 92, 'W'), port('inR', 240, 92, 'E'), port('sideL', 0, 142, 'W'), port('sideR', 240, 142, 'E'),
    port('jacketIn', 0, 180, 'W'), port('jacketOut', 240, 112, 'E'), port('bottom', 120, 240, 'S'), sig('power', 120, 0, 'N')];
  /** Reactor with a plain head: nozzles are added where they are needed ("Add nozzle" in Properties). */
  const plainReactor = (id, name, legend, keywords, f = {}) => ({
    id, name, tagPrefix: 'R', keywords: ['reactor', 'without nozzles', 'no head nozzles', 'plain head', 'blank head', ...keywords],
    legend, w: 240, h: 240,
    fields: [Object.assign({}, JACKET_FIELD, { default: f.jacket !== false }), Object.assign({}, COIL_FIELD, f.coil ? { default: f.coil } : {}),
      Object.assign({}, IMPELLER_FIELD, { default: 'anchor' }), LEVEL_FIELD,
      { key: 'manhole', label: 'Manhole', type: 'checkbox', default: false },
      { key: 'dip', label: 'Dip pipe', type: 'checkbox', default: false },
      { key: 'lugs', label: 'Support lugs', type: 'checkbox', default: true }],
    ports: WIDE_SIDE_PORTS.map(q => Object.assign({}, q)),
    shapes: wideReactor({ plain: true, flange: f.flange }),
  });

  const columns = group(CR, [
    {
      id: 'column.tower', name: 'Column / Tower', tagPrefix: 'C',
      keywords: ['column', 'tower', 'distillation', 'absorber', 'stripper', 'absorption tower', 'fractionator'],
      legend: 'Column', w: 60, h: 240,
      ports: colPorts(),
      shapes: [colShell()],
    },
    {
      id: 'column.tray', name: 'Tray Column', tagPrefix: 'C',
      keywords: ['column', 'tray', 'trays', 'plate column', 'sieve tray', 'valve tray', 'bubble cap', 'distillation', 'downcomer'],
      legend: 'Tray column', w: 60, h: 240,
      ports: colPorts(),
      shapes: [colShell(), ...trays()],
    },
    {
      id: 'column.packed', name: 'Packed Column', tagPrefix: 'C',
      keywords: ['column', 'packed', 'packing', 'random packing', 'structured packing', 'absorber', 'stripper', 'scrubber'],
      legend: 'Packed column', w: 60, h: 240,
      ports: colPorts(),
      shapes: [
        colShell(),
        ...distributor(8, 52, 48), ...packing(0, 60, 56, 108),
        ...distributor(8, 52, 128), ...packing(0, 60, 136, 188),
      ],
    },
    {
      id: 'reactor.stirred', name: 'Stirred Tank Reactor', tagPrefix: 'R',
      keywords: ['reactor', 'cstr', 'stirred', 'agitated', 'jacketed', 'batch reactor', 'autoclave', 'kettle', 'tank reactor'],
      legend: 'Stirred tank reactor', w: 100, h: 200,
      fields: [JACKET_FIELD, COIL_FIELD, IMPELLER_FIELD, LEVEL_FIELD],
      ports: [port('feed1', 30, 30, 'N'), port('feed2', 70, 30, 'N'), port('inL', 0, 70, 'W'), port('inR', 100, 70, 'E'),
        port('jacketIn', 0, 160, 'W'), port('jacketOut', 100, 100, 'E'), port('bottom', 50, 200, 'S'),
        sig('power', 50, 0, 'N')],
      shapes: [
        ...reactorBody(),
        ...limpet(20, 80, 92, 156),
        ...innerCoil(27, 73, 76, 124),
        ...level(20, 80, 100),
        ...agitator(50, 25, 140, 18, 170, 50),
        ...motor(50, 15),
        line(50, 0, 50, 5, { sw: FINE }),
      ],
    },
    {
      // wide, P&ID-sheet style batch reactor (2:1 dished heads, jacket, lugs, manhole, gearbox + motor)
      id: 'reactor.jacketed', name: 'Reactor – Jacketed (Wide, detailed)', tagPrefix: 'R',
      keywords: ['reactor', 'jacketed reactor', 'glass lined', 'mseg', 'sslr', 'batch reactor', 'autoclave', 'kettle', 'wide', 'agitated',
        'limpet', 'manhole', 'lug', 'r-601'],
      legend: 'Jacketed reactor', w: 240, h: 240,
      fields: [JACKET_FIELD, COIL_FIELD, Object.assign({}, IMPELLER_FIELD, { default: 'anchor' }), LEVEL_FIELD,
        { key: 'dip', label: 'Dip pipe', type: 'checkbox', default: false },
        { key: 'lugs', label: 'Support lugs', type: 'checkbox', default: true }],
      ports: [port('top1', 64, 20, 'N'), port('top2', 92, 20, 'N'), port('top3', 174, 20, 'N'),
        port('inL', 0, 92, 'W'), port('inR', 240, 92, 'E'), port('sideL', 0, 142, 'W'), port('sideR', 240, 142, 'E'),
        port('jacketIn', 0, 180, 'W'), port('jacketOut', 240, 112, 'E'), port('bottom', 120, 240, 'S'),
        sig('power', 120, 0, 'N')],
      shapes: wideReactor(),
    },
    plainReactor('reactor.jacketedplain', 'Reactor – Jacketed (No head nozzles)', 'Jacketed reactor, plain head', ['jacket', 'wide', 'batch']),
    {
      id: 'reactor.stirredplain', name: 'Reactor – Jacketed, Narrow (No head nozzles)', tagPrefix: 'R',
      keywords: ['reactor', 'without nozzles', 'no head nozzles', 'plain head', 'blank head', 'jacket', 'narrow', 'tall', 'stirred'],
      legend: 'Jacketed reactor, narrow, plain head', w: 100, h: 200,
      fields: [JACKET_FIELD, COIL_FIELD, IMPELLER_FIELD, LEVEL_FIELD],
      ports: [port('inL', 0, 70, 'W'), port('inR', 100, 70, 'E'), port('jacketIn', 0, 160, 'W'), port('jacketOut', 100, 100, 'E'),
        port('bottom', 50, 200, 'S'), sig('power', 50, 0, 'N')],
      shapes: [
        ...reactorBody('jacket', true),
        ...limpet(20, 80, 92, 156),
        ...innerCoil(27, 73, 76, 124),
        ...level(20, 80, 100),
        ...agitator(50, 25, 140, 18, 170, 50),
        ...motor(50, 15),
        line(50, 0, 50, 5, { sw: FINE }),
      ],
    },
    plainReactor('reactor.limpet', 'Reactor – Limpet Coil (No head nozzles)', 'Limpet coil reactor, plain head', ['limpet', 'half pipe', 'coil', 'ss reactor'], { jacket: false, coil: 'limpet' }),
    plainReactor('reactor.glasslined', 'Reactor – Glass-lined, Body Flange (No head nozzles)', 'Glass-lined reactor, plain head', ['glass lined', 'glr', 'msgl', 'mseg', 'body flange', 'clamps', 'jacket'], { flange: true }),
    {
      id: 'reactor.fixedbed', name: 'Fixed Bed Reactor', tagPrefix: 'R',
      keywords: ['reactor', 'fixed bed', 'packed bed', 'catalyst', 'catalytic', 'converter', 'adsorber'],
      legend: 'Fixed bed reactor', w: 60, h: 180,
      ports: [port('top', 30, 0, 'N'), port('inL', 0, 40, 'W'), port('outR', 60, 140, 'E'), port('bottom', 30, 180, 'S')],
      shapes: [
        stub(30, 10, 30, 0), stub(30, 170, 30, 180),
        vShell(0, 60, 10, 170, 15),
        line(0, 56, 60, 56, { sw: FINE, dash: 'dashed' }),
        ...particles(9, 51, 64, 124, 8.4, 1.7),
        line(0, 132, 60, 132, { sw: SEC }),
        line(10, 132, 10, 136, { sw: FINE }), line(30, 132, 30, 136, { sw: FINE }), line(50, 132, 50, 136, { sw: FINE }),
      ],
    },
    {
      id: 'reactor.tubular', name: 'Tubular Reactor', tagPrefix: 'R',
      keywords: ['reactor', 'tubular', 'pfr', 'plug flow', 'tube reactor', 'coil reactor', 'flow reactor', 'jacketed'],
      legend: 'Tubular reactor', w: 120, h: 60,
      ports: [port('in', 0, 30, 'W'), port('out', 120, 30, 'E'), port('jacketIn', 30, 60, 'S'), port('jacketOut', 90, 0, 'N')],
      shapes: [
        stub(30, 56, 30, 60), stub(90, 4, 90, 0),
        rect(10, 4, 100, 52, Object.assign({ rx: 8 }, PAPER)),
        path('M0 30 H24 V18 A6 6 0 0 1 36 18 V42 A6 6 0 0 0 48 42 V18 A6 6 0 0 1 60 18 V42 A6 6 0 0 0 72 42 ' +
          'V18 A6 6 0 0 1 84 18 V42 A6 6 0 0 0 96 42 V30 H120'),
      ],
    },
    {
      id: 'reactor.fluidized', name: 'Fluidized Bed Reactor', tagPrefix: 'R',
      keywords: ['reactor', 'fluidized', 'fluidised', 'fluid bed', 'fcc', 'riser', 'disengaging', 'distributor plate'],
      legend: 'Fluidized bed reactor', w: 80, h: 200,
      ports: [port('top', 40, 0, 'N'), port('outR', 80, 40, 'E'), port('feed', 10, 120, 'W'), port('solids', 70, 140, 'E'),
        port('bottom', 40, 200, 'S')],
      shapes: [
        stub(40, 185, 40, 200),
        path('M0 20 A40 20 0 0 1 80 20 V60 L70 76 V170 A30 15 0 0 1 10 170 V76 L0 60 Z', PAPER),
        line(10, 94, 70, 94, { sw: FINE, dash: 'dashed' }),
        ...particles(16, 64, 102, 150, 8, 1.4),
        line(10, 160, 70, 160, { sw: SEC, dash: '4 2' }),
      ],
    },
    {
      id: 'reactor.bioreactor', name: 'Bioreactor / Fermenter', tagPrefix: 'R',
      keywords: ['bioreactor', 'fermenter', 'fermentor', 'sparger', 'aerated', 'cell culture', 'biotech', 'stirred'],
      legend: 'Bioreactor (fermenter)', w: 100, h: 200,
      fields: [JACKET_FIELD, IMPELLER_FIELD, LEVEL_FIELD],
      ports: [port('feed', 30, 30, 'N'), port('offgas', 70, 30, 'N'), port('air', 0, 70, 'W'), port('addR', 100, 70, 'E'),
        port('jacketIn', 0, 160, 'W'), port('jacketOut', 100, 100, 'E'), port('harvest', 50, 200, 'S'),
        sig('power', 50, 0, 'N')],
      shapes: [
        ...reactorBody(),
        ...level(20, 80, 90),
        // sparger: dip pipe from the air nozzle to a perforated ring below the impeller
        polyline([[20, 70], [32, 70], [32, 158], [68, 158]], { sw: SEC }),
        ...[40, 50, 60].map(x => circle(x, 161.5, 1.2, { sw: FINE })),
        circle(42, 148, 2, { sw: FINE }), circle(57, 144, 2.4, { sw: FINE }), circle(47, 136, 1.8, { sw: FINE }),
        ...agitator(50, 25, 122, 18, 150, 40),
        ...motor(50, 15),
        line(50, 0, 50, 5, { sw: FINE }),
      ],
    },
    {
      id: 'mixer.agitator', name: 'Agitator', tagPrefix: 'A',
      keywords: ['agitator', 'mixer', 'stirrer', 'impeller', 'turbine', 'propeller', 'anchor'],
      legend: 'Agitator', w: 40, h: 120, labelPos: 'right',
      fields: [IMPELLER_FIELD],
      ports: [sig('power', 20, 0, 'N')],
      shapes: [
        ...agitator(20, 20, 100, 16, 112, 40),
        ...motor(20, 10),
      ],
    },
    {
      id: 'mixer.tank', name: 'Mixing Tank', tagPrefix: 'MX',
      keywords: ['mixing tank', 'mixer', 'agitated tank', 'dissolution tank', 'blend tank', 'stirred tank', 'mixing pool'],
      legend: 'Mixing tank', w: 100, h: 160,
      fields: [IMPELLER_FIELD, LEVEL_FIELD],
      ports: [port('topL', 30, 20, 'N'), port('topR', 70, 20, 'N'), port('inL', 0, 60, 'W'), port('outR', 100, 120, 'E'),
        port('bottom', 50, 160, 'S'), sig('power', 50, 0, 'N')],
      shapes: [
        stub(30, headTopY(20, 80, 30, 15, 30), 30, 20), stub(70, headTopY(20, 80, 30, 15, 70), 70, 20),
        stub(20, 60, 0, 60), stub(80, 120, 100, 120),
        vShell(20, 80, 30, 150, 15),
        stub(50, 150, 50, 160),
        ...level(20, 80, 64),
        ...agitator(50, 20, 112, 18, 140, 44),
        ...motor(50, 10),
      ],
    },
    {
      id: 'mixer.static', name: 'Static Mixer', tagPrefix: 'MX', inline: true,
      keywords: ['static mixer', 'inline mixer', 'in-line mixer', 'motionless mixer', 'mixing element', 'blender'],
      legend: 'Static mixer', w: 80, h: 20,
      ports: [port('in', 0, 10, 'W'), port('out', 80, 10, 'E')],
      shapes: [
        line(0, 10, 10, 10), line(70, 10, 80, 10),
        rect(10, 2, 60, 16, PAPER),
        polyline([[12, 16], [20, 4], [28, 16], [36, 4], [44, 16], [52, 4], [60, 16], [68, 4]], { sw: FINE }),
      ],
    },
  ]);

  /* ------------------------------------------------------------------------------------------------------------
   * Separators & Filters  (S separators, F filters, DR dryers, EV evaporators, CR crystallizers, CL clarifiers)
   * ---------------------------------------------------------------------------------------------------------- */

  const SF = { category: 'Separators & Filters', equipment: true, showTag: true, tagPrefix: 'S' };

  // Bag / cartridge filter housing: 60x100, shell x 10..50, cover 8..16, dished bottom apex 90.
  const housing = () => [
    stub(30, 8, 30, 0), stub(30, 90, 30, 100),
    path('M10 16 V80 A20 10 0 0 0 50 80 V16 Z', PAPER),
    rect(6, 8, 48, 8, { sw: SEC, fill: 'paper' }),
  ];

  const separators = group(SF, [
    {
      id: 'separator.gasliquid', name: 'Gas-Liquid Separator',
      keywords: ['separator', 'knock-out drum', 'ko drum', 'knockout', 'demister', 'mesh pad', 'scrubber', 'flash drum', 'two phase'],
      legend: 'Gas/liquid separator (KO drum)', w: 60, h: 160,
      fields: [Object.assign({}, LEVEL_FIELD, { default: true })],
      ports: [port('top', 30, 0, 'N'), port('inL', 0, 80, 'W'), port('lvlH', 60, 100, 'E'), port('lvlL', 60, 130, 'E'),
        port('bottom', 30, 160, 'S')],
      shapes: [
        stub(30, 10, 30, 0), stub(30, 150, 30, 160),
        vShell(0, 60, 10, 150, 15),
        ...meshPad(0, 60, 32, 42),
        polyline([[0, 72], [10, 72], [10, 90]], { sw: SEC }),
        ...level(0, 60, 116),
      ],
    },
    {
      id: 'separator.threephase', name: 'Three-Phase Separator',
      keywords: ['separator', 'three phase', '3-phase', 'oil water', 'gas oil water', 'weir', 'free water knockout', 'fwko'],
      legend: 'Three-phase separator', w: 180, h: 80,
      ports: [port('in', 0, 40, 'W'), port('top', 90, 0, 'N'), port('gas', 150, 0, 'N'), port('water', 60, 80, 'S'),
        port('oil', 150, 80, 'S')],
      shapes: [
        stub(90, 10, 90, 0), stub(150, 10, 150, 0), stub(60, 70, 60, 80), stub(150, 70, 150, 80),
        hShell(0, 180, 10, 70, 15),
        line(24, 22, 24, 46, { sw: SEC }),
        line(130, 70, 130, 42, { sw: SEC }),
        ...level(headLeftX(0, 10, 70, 15, 38), 130, 38, ''),
        line(headLeftX(0, 10, 70, 15, 56), 56, 130, 56, { sw: FINE, dash: 'dashdot' }),
        line(130, 52, headRightX(180, 10, 70, 15, 52), 52, { sw: FINE, dash: 'dashed' }),
      ],
    },
    {
      id: 'separator.cyclone', name: 'Cyclone',
      keywords: ['cyclone', 'hydrocyclone', 'dust separator', 'centrifugal separator', 'vortex', 'dust collector'],
      legend: 'Cyclone', w: 60, h: 120,
      ports: [port('in', 0, 20, 'W'), port('top', 30, 0, 'N'), port('bottom', 30, 120, 'S')],
      shapes: [
        polygon([[10, 10], [50, 10], [50, 50], [34, 100], [26, 100], [10, 50]], PAPER),
        rect(0, 13, 10, 14, PAPER),
        line(24, 0, 24, 10), line(36, 0, 36, 10),
        line(24, 10, 24, 32, { sw: FINE, dash: 'dashed' }), line(36, 10, 36, 32, { sw: FINE, dash: 'dashed' }),
        line(24, 32, 36, 32, { sw: FINE, dash: 'dashed' }),
        stub(30, 100, 30, 120),
      ],
    },
    {
      id: 'separator.centrifuge', name: 'Centrifuge',
      keywords: ['centrifuge', 'basket centrifuge', 'disc stack', 'separator', 'clarifier centrifuge', 'spinning'],
      legend: 'Centrifuge', w: 80, h: 80,
      ports: [port('feed', 40, 0, 'N'), port('liquid', 80, 30, 'E'), port('solids', 0, 50, 'W')],
      shapes: [
        rect(16, 66, 48, 14, { sw: SEC, fill: 'paper' }),
        line(40, 60, 40, 66, { sw: SEC }),
        rect(0, 10, 80, 50, Object.assign({ rx: 6 }, PAPER)),
        polygon([[14, 18], [66, 18], [56, 52], [24, 52]], { sw: SEC }),
        stub(40, 0, 40, 28),
        ...spinArrow(40, 40, 10, 210, 470),
        text(40, 73.5, 'M', 9),
      ],
    },
    {
      id: 'separator.decanter', name: 'Decanter Centrifuge',
      keywords: ['decanter', 'decanter centrifuge', 'scroll centrifuge', 'screw centrifuge', 'dewatering', 'sludge'],
      legend: 'Decanter centrifuge', w: 160, h: 60,
      ports: [port('feed', 0, 30, 'W'), port('liquid', 20, 60, 'S'), port('solids', 140, 60, 'S')],
      shapes: [
        stub(20, 50, 20, 60), stub(140, 41, 140, 60),
        polygon([[10, 10], [110, 10], [150, 22], [150, 38], [110, 50], [10, 50]], PAPER),
        ...[20, 32, 44, 56, 68, 80, 92].map(x => line(x + 7, 13, x, 47, { sw: FINE })),
        line(124, 17.4, 120, 43.6, { sw: FINE }), line(138, 21.6, 134, 39, { sw: FINE }),
        line(0, 30, 62, 30, { sw: 1.5 }),
        line(150, 30, 160, 30, { sw: SEC }),
      ],
    },
    {
      id: 'filter.generic', name: 'Filter', tagPrefix: 'F', inline: true,
      keywords: ['filter', 'filtration', 'fluid filter', 'separator', 'polishing filter'],
      legend: 'Filter', w: 60, h: 40,
      ports: [port('in', 0, 20, 'W'), port('out', 60, 20, 'E')],
      shapes: [
        line(0, 20, 10, 20), line(50, 20, 60, 20),
        rect(10, 0, 40, 40, PAPER),
        line(10, 40, 50, 0, { sw: FINE, dash: 'dashed' }),
      ],
    },
    {
      id: 'filter.carbon', name: 'Pressure Carbon / Sand Filter', tagPrefix: 'F',
      keywords: ['carbon filter', 'pressure filter', 'activated carbon', 'sand filter', 'media filter', 'adsorber', 'bed filter', 'pcf'],
      legend: 'Pressure carbon filter', w: 140, h: 60,
      ports: [port('in', 0, 30, 'W'), port('out', 140, 30, 'E'), port('vent', 70, 0, 'N'), port('drain', 70, 60, 'S')],
      shapes: [
        stub(0, 30, 12, 30), stub(128, 30, 140, 30), stub(70, 10, 70, 0), stub(70, 50, 70, 60),
        hShell(10, 130, 10, 50, 12),
        line(42, 10, 42, 50, { sw: FINE }), line(98, 10, 98, 50, { sw: FINE }),
        line(42, 10, 98, 50, { sw: FINE }), line(42, 50, 98, 10, { sw: FINE }),
      ],
    },
    {
      id: 'filter.bag', name: 'Bag Filter', tagPrefix: 'F',
      keywords: ['filter', 'bag filter', 'filter bag', 'sock filter', 'housing', 'liquid filter'],
      legend: 'Bag filter', w: 60, h: 100,
      ports: [port('vent', 30, 0, 'N'), port('in', 0, 30, 'W'), port('out', 60, 70, 'E'), port('drain', 30, 100, 'S')],
      shapes: [
        stub(10, 30, 0, 30), stub(50, 70, 60, 70),
        ...housing(),
        line(14, 20, 46, 20, { sw: SEC }),
        path('M17 20 V66 Q17 74 25 74 H35 Q43 74 43 66 V20', { sw: FINE, dash: 'dashed' }),
        line(10, 30, 17, 30),
      ],
    },
    {
      id: 'filter.cartridge', name: 'Cartridge Filter', tagPrefix: 'F',
      keywords: ['filter', 'cartridge filter', 'candle filter', 'element', 'housing', 'polishing', 'microfilter'],
      legend: 'Cartridge filter', w: 60, h: 100,
      ports: [port('vent', 30, 0, 'N'), port('out', 60, 20, 'E'), port('in', 0, 70, 'W'), port('drain', 30, 100, 'S')],
      shapes: [
        stub(50, 20, 60, 20), stub(10, 70, 0, 70),
        ...housing(),
        line(10, 26, 50, 26, { sw: SEC }),
        ...[15, 27, 39].map(x => rect(x, 26, 6, 48, { sw: FINE })),
        ...[18, 30, 42].map(x => line(x, 30, x, 70, { sw: FINE, dash: 'dotted' })),
      ],
    },
    {
      id: 'filter.rotarydrum', name: 'Rotary Drum Filter', tagPrefix: 'F',
      keywords: ['filter', 'rotary drum', 'vacuum filter', 'drum filter', 'rotary vacuum', 'rvf', 'scraper'],
      legend: 'Rotary drum vacuum filter', w: 100, h: 80,
      ports: [port('feed', 0, 50, 'W'), port('solids', 100, 30, 'E'), port('filtrate', 50, 80, 'S')],
      shapes: [
        stub(6, 50, 0, 50),
        path('M6 40 V64 Q6 76 18 76 H82 Q94 76 94 64 V40 Z', { fill: 'paper', stroke: 'none' }),
        path('M6 40 V64 Q6 76 18 76 H82 Q94 76 94 64 V40'),
        line(6, 54, 94, 54, { sw: FINE, dash: 'dashed' }),
        circle(50, 40, 26, PAPER),
        ...spinArrow(50, 40, 17, 200, 300),
        circle(50, 40, 3, { sw: FINE }),
        line(50, 43, 50, 80, { sw: SEC }),
        line(73, 51, 100, 30, { sw: SEC }),
      ],
    },
    {
      id: 'filter.press', name: 'Filter Press', tagPrefix: 'F',
      keywords: ['filter press', 'plate and frame', 'chamber press', 'membrane press', 'screw press', 'dewatering', 'sludge'],
      legend: 'Filter press', w: 120, h: 60,
      ports: [port('feed', 0, 30, 'W'), port('filtrate', 60, 60, 'S')],
      shapes: [
        line(5, 50, 5, 60, { sw: SEC }), line(100, 50, 100, 60, { sw: SEC }),
        line(10, 8, 96, 8, { sw: FINE }),
        rect(0, 6, 10, 44, PAPER),
        ...Array.from({ length: 10 }, (_, i) => rect(14 + i * 8, 10, 6, 36, { sw: SEC, fill: 'paper' })),
        rect(96, 6, 8, 44, PAPER),
        line(104, 28, 108, 28, { sw: SEC }),
        rect(108, 20, 12, 16, { sw: SEC, fill: 'paper' }),
        polyline([[14, 50], [16, 54], [90, 54], [92, 50]], { sw: FINE }),
        stub(60, 54, 60, 60),
      ],
    },
    {
      // Agitated Nutsch Filter Dryer: jacketed vessel, filter plate near the flat bottom, height-adjustable
      // agitator (raise/lower arrow), filtrate out through the bottom plenum, side cake discharge.
      id: 'filter.anfd', name: 'Agitated Nutsch Filter Dryer', tagPrefix: 'F',
      keywords: ['anfd', 'nutsch', 'nutsche', 'nutsch filter', 'agitated nutsch filter dryer', 'filter dryer', 'filter drier',
        'agitated filter', 'pharma filter', 'cake wash', 'vacuum dryer'],
      legend: 'Agitated Nutsch filter dryer', w: 120, h: 160,
      fields: [JACKET_FIELD],
      ports: [port('feed', 40, 0, 'N'), port('vent', 80, 0, 'N'), port('jacketOut', 120, 60, 'E'), port('jacketIn', 0, 90, 'W'),
        port('discharge', 120, 110, 'E'), port('filtrate', 60, 160, 'S'), sig('power', 60, 0, 'N')],
      shapes: [
        rect(12, 55, 96, 45, { fill: 'paper', when: 'jacket' }),
        stub(12, 90, 0, 90, { when: 'jacket' }), stub(108, 60, 120, 60, { when: 'jacket' }),
        stub(20, 90, 0, 90, { when: '!jacket' }), stub(100, 60, 120, 60, { when: '!jacket' }),
        stub(100, 110, 120, 110),
        stub(40, headTopY(20, 100, 30, 15, 40), 40, 0), stub(80, headTopY(20, 100, 30, 15, 80), 80, 0),
        path('M20 45 A40 15 0 0 1 100 45 V130 L68 142 H52 L20 130 Z', PAPER),
        // filter plate + filter medium
        line(20, 120, 100, 120, { sw: SEC }),
        line(20, 124, 100, 124, { sw: FINE, dash: 'dashed' }),
        // agitator: shaft + plough blade just above the cake
        line(60, 22, 60, 113, { sw: SEC }),
        polyline([[27, 104], [31, 113], [89, 113], [93, 104]], { sw: SEC }),
        // raise / lower indicator
        line(74, 76, 74, 92, { sw: FINE }), arrowHead(74, 72, -90, 5, 2.2), arrowHead(74, 96, 90, 5, 2.2),
        ...motor(60, 12),
        line(60, 0, 60, 2, { sw: FINE }),
        stub(60, 142, 60, 160),
      ],
    },
    {
      id: 'scrubber', name: 'Scrubber',
      keywords: ['scrubber', 'wet scrubber', 'gas scrubber', 'absorber', 'packed tower', 'spray tower', 'washer', 'smoke abatement'],
      legend: 'Scrubber', w: 60, h: 180,
      fields: [LEVEL_FIELD],
      ports: [port('gasOut', 30, 0, 'N'), port('liqIn', 60, 40, 'E'), port('gasIn', 0, 140, 'W'), port('liqOut', 30, 180, 'S')],
      shapes: [
        vShell(0, 60, 0, 180, 15),
        ...meshPad(0, 60, 20, 28),
        polyline([[60, 40], [14, 40]], { sw: SEC }),
        ...[20, 32, 44].map(x => polygon([[x, 40], [x - 3.5, 46], [x + 3.5, 46]], { sw: FINE, fill: 'paper' })),
        ...packing(0, 60, 58, 120),
        ...level(0, 60, 158),
      ],
    },
    {
      id: 'dryer.rotary', name: 'Rotary Dryer', tagPrefix: 'DR',
      keywords: ['dryer', 'drier', 'rotary dryer', 'kiln', 'rotary kiln', 'drum dryer', 'calciner'],
      legend: 'Rotary dryer', w: 160, h: 60,
      ports: [port('feed', 10, 0, 'N'), port('gasOut', 0, 30, 'W'), port('gasIn', 160, 30, 'E'), port('product', 150, 60, 'S')],
      shapes: [
        circle(42, 51, 4, { sw: FINE, fill: 'paper' }), circle(118, 51, 4, { sw: FINE, fill: 'paper' }),
        rect(14, 16, 132, 28, PAPER),
        rect(38, 13, 8, 34, { sw: SEC, fill: 'paper' }), rect(114, 13, 8, 34, { sw: SEC, fill: 'paper' }),
        rect(76, 12, 6, 36, { sw: FINE, fill: 'paper' }),
        rect(0, 14, 14, 32, PAPER),
        rect(146, 10, 14, 40, PAPER),
        stub(10, 14, 10, 0), stub(150, 50, 150, 60),
        ...spinArrow(100, 30, 8, 200, 470),
      ],
    },
    {
      id: 'dryer.spray', name: 'Spray Dryer', tagPrefix: 'DR',
      keywords: ['dryer', 'drier', 'spray dryer', 'atomizer', 'atomiser', 'spray drying', 'powder'],
      legend: 'Spray dryer', w: 80, h: 140,
      ports: [port('feed', 40, 0, 'N'), port('air', 0, 20, 'W'), port('exhaust', 80, 70, 'E'), port('product', 40, 140, 'S')],
      shapes: [
        path('M0 10 H80 V84 L48 124 H32 L0 84 Z', PAPER),
        stub(40, 0, 40, 18),
        line(33, 18, 47, 18, { sw: SEC }),
        line(36, 21, 22, 46, { sw: FINE, dash: 'dashed' }), line(40, 21, 40, 50, { sw: FINE, dash: 'dashed' }),
        line(44, 21, 58, 46, { sw: FINE, dash: 'dashed' }),
        stub(40, 124, 40, 140),
      ],
    },
    {
      id: 'evaporator', name: 'Evaporator', tagPrefix: 'EV',
      keywords: ['evaporator', 'calandria', 'concentrator', 'falling film', 'rising film', 'robert evaporator', 'vapour'],
      legend: 'Evaporator', w: 80, h: 180,
      fields: [LEVEL_FIELD],
      ports: [port('vapor', 40, 0, 'N'), port('steamIn', 80, 110, 'E'), port('cond', 80, 140, 'E'),
        port('feed', 0, 160, 'W'), port('bottom', 40, 180, 'S')],
      shapes: [
        vShell(0, 80, 0, 180, 20),
        line(0, 100, 80, 100, { sw: SEC }), line(0, 150, 80, 150, { sw: SEC }),
        ...[12, 22, 32, 48, 58, 68].map(x => line(x, 100, x, 150, { sw: FINE })),
        line(36, 100, 36, 150, { sw: FINE }), line(44, 100, 44, 150, { sw: FINE }),
        ...level(0, 80, 90),
      ],
    },
    {
      id: 'crystallizer', name: 'Crystallizer', tagPrefix: 'CR',
      keywords: ['crystallizer', 'crystalliser', 'draft tube', 'dtb', 'crystallization', 'precipitator'],
      legend: 'Crystallizer', w: 80, h: 160,
      ports: [port('vapor', 60, 10, 'N'), port('feed', 0, 60, 'W'), port('circ', 80, 90, 'E'), port('bottom', 40, 160, 'S'),
        sig('power', 40, 0, 'N')],
      shapes: [
        stub(60, headTopY(0, 80, 20, 20, 60), 60, 10),
        path('M0 40 A40 20 0 0 1 80 40 V110 L50 140 H30 L0 110 Z', PAPER),
        stub(40, 140, 40, 160),
        line(26, 56, 26, 104, { sw: SEC }), line(54, 56, 54, 104, { sw: SEC }),
        line(40, 20, 40, 94, { sw: SEC }),
        path('M40 94 Q34 86 29 92 Q34 98 40 94 Z', { sw: SEC, fill: 'paper' }),
        path('M40 94 Q46 102 51 96 Q46 90 40 94 Z', { sw: SEC, fill: 'paper' }),
        ...[[13, 90], [67, 76], [40, 124]].map(([x, y]) => polygon([[x, y - 3.5], [x + 2.5, y], [x, y + 3.5], [x - 2.5, y]], { sw: FINE })),
        ...motor(40, 10),
      ],
    },
    {
      id: 'clarifier', name: 'Clarifier / Thickener', tagPrefix: 'CL',
      keywords: ['clarifier', 'thickener', 'settler', 'settling tank', 'sedimentation', 'decanter tank', 'rake'],
      legend: 'Clarifier / thickener', w: 160, h: 60,
      ports: [port('feed', 80, 0, 'N'), port('overflow', 160, 20, 'E'), port('underflow', 80, 60, 'S')],
      shapes: [
        polyline([[0, 10], [0, 40], [70, 54], [90, 54], [160, 40], [160, 10]], PAPER),
        line(0, 14, 148, 14, { sw: FINE, dash: 'dashed' }),
        polyline([[148, 10], [148, 22], [160, 22]], { sw: SEC }),
        line(68, 8, 68, 30, { sw: SEC }), line(92, 8, 92, 30, { sw: SEC }),
        stub(80, 0, 80, 24),
        line(80, 24, 80, 49, { sw: FINE }),
        line(8, 36, 76, 49.6, { sw: FINE }), line(84, 49.6, 152, 36, { sw: FINE }),
        ...[20, 40, 60].map(x => line(x, 38.4 + (x - 8) * 0.2, x, 41.4 + (x - 8) * 0.2, { sw: FINE })),
        ...[100, 120, 140].map(x => line(x, 38.4 + (152 - x) * 0.2, x, 41.4 + (152 - x) * 0.2, { sw: FINE })),
        stub(80, 54, 80, 60),
      ],
    },
    {
      id: 'screen.vibrating', name: 'Vibrating Screen',
      keywords: ['screen', 'vibrating screen', 'sieve', 'shaker', 'classifier', 'sizing', 'scalping', 'grizzly'],
      legend: 'Vibrating screen', w: 120, h: 60,
      ports: [port('feed', 20, 0, 'N'), port('over', 120, 30, 'E'), port('under', 60, 60, 'S')],
      shapes: [
        spring(24, 24.24, 46), spring(96, 35.76, 46),
        rect(16, 46, 16, 4, { sw: SEC, fill: 'paper' }), rect(88, 46, 16, 4, { sw: SEC, fill: 'paper' }),
        polygon([[40, 26.8], [80, 33.2], [66, 46], [54, 46]], { sw: SEC, fill: 'paper' }),
        stub(60, 46, 60, 60),
        polygon([[10, 6], [110, 22], [110, 38], [10, 22]], PAPER),
        line(10, 14, 110, 30, { sw: FINE, dash: 'dashed' }),
        stub(20, 7.6, 20, 0), stub(110, 30, 120, 30),
      ],
    },
  ]);

  /* ------------------------------------------------------------------------------------------------------------
   * Solids Handling  (CV conveyors, BE bucket elevator, RV rotary valve, CH crusher, ML mill, WS scale, TR truck)
   * ---------------------------------------------------------------------------------------------------------- */

  const SH = { category: 'Solids Handling', equipment: true, showTag: true };

  function bucketCups() {
    const out = [];
    for (let y = 40; y <= 120; y += 16) {
      out.push(polygon([[42, y], [49, y], [48, y + 6], [42, y + 6]], { sw: FINE, fill: 'paper' }));
      out.push(polygon([[18, y + 8], [11, y + 8], [12, y + 2], [18, y + 2]], { sw: FINE, fill: 'paper' }));
    }
    return out;
  }

  const solids = group(SH, [
    {
      id: 'dryer.flaker', name: 'Drum Flaker', tagPrefix: 'PK',
      keywords: ['flaker', 'drum flaker', 'flaking', 'flakes', 'chill roll', 'cooling drum', 'solidifier', 'pastillator'],
      legend: 'Drum flaker', w: 110, h: 90,
      ports: [port('feed', 0, 70, 'W'), port('flakes', 110, 64, 'E'), port('coolIn', 40, 0, 'N'), port('coolOut', 60, 0, 'N'),
        sig('power', 90, 0, 'N')],
      shapes: [
        stub(40, 0, 40, 18), stub(60, 0, 60, 18),
        stub(0, 70, 16, 70),
        path('M16 60 V82 H84 V60', PAPER),
        line(20, 70, 80, 70, { sw: FINE, dash: 'dashed' }),
        circle(50, 42, 28, PAPER),
        circle(50, 42, 4, { sw: FINE }),
        ...spinArrow(50, 42, 18, 200, 320),
        line(76, 50, 98, 58, { sw: SEC }),
        polyline([[94, 56], [104, 64], [110, 64]]),
        line(90, 0, 90, 8, { sw: FINE }),
        circle(90, 14, 6, PAPER), text(90, 16.5, 'M', 7),
      ],
    },
    {
      id: 'conveyor.belt', name: 'Belt Conveyor', tagPrefix: 'CV',
      keywords: ['conveyor', 'belt conveyor', 'belt', 'transport', 'solids', 'bulk handling', 'idler'],
      legend: 'Belt conveyor', w: 160, h: 40,
      ports: [port('in', 20, 0, 'N'), port('out', 160, 20, 'E')],
      shapes: [
        polygon([[12, 0], [28, 0], [24, 8], [16, 8]], { sw: SEC, fill: 'paper' }),
        line(12, 12, 148, 12), line(12, 28, 148, 28),
        ...[40, 60, 80, 100, 120].map(x => circle(x, 15.4, 2.6, { sw: FINE })),
        circle(12, 20, 8, PAPER), circle(148, 20, 8, PAPER),
        circle(12, 20, 1.5, { sw: FINE }), circle(148, 20, 1.5, { sw: FINE }),
        stub(156, 20, 160, 20),
      ],
    },
    {
      id: 'conveyor.screw', name: 'Screw Conveyor', tagPrefix: 'CV',
      keywords: ['conveyor', 'screw conveyor', 'auger', 'screw feeder', 'worm', 'helical', 'solids'],
      legend: 'Screw conveyor', w: 160, h: 40,
      ports: [port('in', 30, 0, 'N'), port('out', 130, 40, 'S')],
      shapes: [
        stub(30, 8, 30, 0), stub(130, 32, 130, 40),
        rect(10, 8, 140, 24, PAPER),
        line(10, 20, 150, 20, { sw: FINE }),
        ...[16, 28, 40, 52, 64, 76, 88, 100, 112, 124, 136].map(x => line(x, 30, x + 8, 10, { sw: FINE })),
        rect(150, 12, 10, 16, { sw: SEC, fill: 'paper' }),
        text(155, 20.5, 'M', 8),
      ],
    },
    {
      id: 'conveyor.bucket', name: 'Bucket Elevator', tagPrefix: 'BE',
      keywords: ['bucket elevator', 'elevator', 'conveyor', 'vertical conveyor', 'lift', 'solids'],
      legend: 'Bucket elevator', w: 60, h: 160,
      ports: [port('out', 60, 30, 'E'), port('in', 0, 140, 'W')],
      shapes: [
        polygon([[50, 18], [60, 24], [60, 36], [50, 30]], { sw: SEC, fill: 'paper' }),
        polygon([[10, 128], [0, 132], [0, 148], [10, 148]], { sw: SEC, fill: 'paper' }),
        path('M10 160 V20 A20 20 0 0 1 50 20 V160 Z', PAPER),
        line(18, 20, 18, 140, { sw: FINE }), line(42, 20, 42, 140, { sw: FINE }),
        circle(30, 20, 12, { sw: SEC }), circle(30, 140, 12, { sw: SEC }),
        circle(30, 20, 1.5, { sw: FINE }), circle(30, 140, 1.5, { sw: FINE }),
        ...bucketCups(),
      ],
    },
    {
      id: 'feeder.rotary', name: 'Rotary Valve / Feeder', tagPrefix: 'RV',
      keywords: ['rotary valve', 'rotary feeder', 'airlock', 'star valve', 'cellular wheel', 'feeder', 'solids'],
      legend: 'Rotary valve (airlock)', w: 40, h: 60,
      ports: [port('in', 20, 0, 'N'), port('out', 20, 60, 'S')],
      shapes: [
        rect(12, 0, 16, 18, PAPER), rect(12, 42, 16, 18, PAPER),
        line(8, 0, 32, 0, { sw: SEC }), line(8, 60, 32, 60, { sw: SEC }),
        circle(20, 30, 15, PAPER),
        ...[0, 60, 120, 180, 240, 300].map(a => { const p = onCircle(20, 30, 13, a); return line(20, 30, p[0], p[1], { sw: FINE }); }),
        circle(20, 30, 2.5, { sw: FINE, fill: 'paper' }),
      ],
    },
    {
      id: 'crusher', name: 'Crusher', tagPrefix: 'CH',
      keywords: ['crusher', 'jaw crusher', 'roll crusher', 'breaker', 'size reduction', 'grinder', 'lump breaker'],
      legend: 'Crusher', w: 60, h: 80,
      fields: [{ key: 'type', label: 'Type', type: 'select', options: [['jaw', 'Jaw'], ['roll', 'Roll']], default: 'jaw' }],
      ports: [port('in', 30, 0, 'N'), port('out', 30, 80, 'S')],
      shapes: [
        polygon([[0, 0], [60, 0], [48, 20], [12, 20]], PAPER),
        polygon([[22, 64], [38, 64], [34, 72], [26, 72]], { sw: SEC, fill: 'paper' }),
        rect(10, 20, 40, 44, PAPER),
        sx(teeth(15, 24, 27, 60, 5, 2.6, -1), { when: 'type=jaw' }),
        sx(teeth(45, 24, 33, 60, 5, 2.6, 1), { when: 'type=jaw' }),
        circle(21, 42, 9, { sw: SEC, when: 'type=roll' }), circle(39, 42, 9, { sw: SEC, when: 'type=roll' }),
        circle(21, 42, 1.5, { sw: FINE, when: 'type=roll' }), circle(39, 42, 1.5, { sw: FINE, when: 'type=roll' }),
        stub(30, 72, 30, 80),
      ],
    },
    {
      id: 'mill.ball', name: 'Ball Mill', tagPrefix: 'ML',
      keywords: ['mill', 'ball mill', 'grinding', 'tube mill', 'pulveriser', 'pulverizer', 'size reduction'],
      legend: 'Ball mill', w: 140, h: 60,
      ports: [port('feed', 0, 30, 'W'), port('out', 140, 30, 'E')],
      shapes: [
        stub(0, 30, 10, 30), stub(130, 30, 140, 30),
        polygon([[20, 14], [10, 24], [10, 36], [20, 46]], PAPER),
        polygon([[120, 14], [130, 24], [130, 36], [120, 46]], PAPER),
        rect(20, 8, 100, 44, Object.assign({ rx: 3 }, PAPER)),
        ...[[30, 45], [39.5, 46.5], [49, 45], [58.5, 46.5], [68, 45], [35, 37], [44, 38], [53.5, 37], [63, 38.5],
          [40, 29], [49, 29.5], [97, 46.5], [106.5, 45], [102, 37.5]].map(([x, y]) => circle(x, y, 4.2, { sw: FINE })),
        rect(80, 4, 6, 52, { sw: SEC, fill: 'paper' }),
      ],
    },
    {
      id: 'scale.weigh', name: 'Weigh Scale', tagPrefix: 'WS',
      keywords: ['scale', 'weigh scale', 'weighing', 'platform scale', 'load cell', 'weighbridge', 'balance'],
      legend: 'Weigh scale', w: 80, h: 40,
      ports: [sig('sig', 80, 10, 'E')],
      shapes: [
        polygon([[16, 14], [11, 24], [21, 24]], { sw: SEC, fill: 'paper' }),
        polygon([[64, 14], [59, 24], [69, 24]], { sw: SEC, fill: 'paper' }),
        rect(0, 6, 80, 8, PAPER),
        line(2, 24, 78, 24),
        ...[8, 18, 28, 38, 48, 58, 68, 78].map(x => line(x, 24, x - 5, 31, { sw: FINE })),
      ],
    },
    {
      id: 'truck', name: 'Truck', tagPrefix: 'TR',
      keywords: ['truck', 'lorry', 'mud truck', 'dump truck', 'tanker', 'vehicle', 'transport', 'loading'],
      legend: 'Truck', w: 120, h: 60,
      fields: [{ key: 'body', label: 'Body', type: 'select', default: 'dump',
        options: [['dump', 'Dump body (open)'], ['tanker', 'Tanker (vacuum / mud)']] }],
      ports: [port('load', 40, 0, 'N')],
      shapes: [
        // open dump body with sloped front, top rim lips
        path('M0 0 L8 40 H80 V0', sx(PAPER, { when: 'body=dump' })),
        line(-3, 0, 0, 0, { sw: SEC, when: 'body=dump' }), line(80, 0, 83, 0, { sw: SEC, when: 'body=dump' }),
        ...[30, 55].map(x => line(x, 0, x, 40, { sw: FINE, when: 'body=dump' })),
        // tanker barrel with manway on top
        hShell(0, 80, 8, 40, 8, { when: 'body=tanker' }),
        stub(40, 8, 40, 0, { when: 'body=tanker' }),
        rect(34, 4, 12, 4, { sw: SEC, fill: 'paper', when: 'body=tanker' }),
        // cab
        path('M84 16 H104 L116 30 V44 H84 Z', PAPER),
        polygon([[88, 20], [102, 20], [110, 30], [88, 30]], { sw: FINE }),
        // chassis and wheels
        rect(0, 40, 118, 6, { sw: SEC, fill: 'paper' }),
        ...[18, 34, 98].map(x => circle(x, 50, 7, PAPER)),
        ...[18, 34, 98].map(x => circle(x, 50, 2, { sw: FINE })),
      ],
    },
  ]);

  /* ------------------------------------------------------------------------------------------------------------
   * Default tag position: below the symbol, unless a bottom-centre outlet would run straight through the tag.
   * Then the tag goes to the right (or left) side at mid height, when no nozzle sits within the label block there.
   * ---------------------------------------------------------------------------------------------------------- */
  function autoLabelPos(def) {
    if (def.labelPos) return def;
    const ports = def.ports || [];
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    const bottomOutlet = ports.some(p => p.dir === 'S' && p.y > def.h / 2 && Math.abs(p.x - def.w / 2) <= 10);
    if (!bottomOutlet) return def;
    const sideFree = x => !ports.some(p => near(p.x, x) && Math.abs(p.y - def.h / 2) < 14);
    if (sideFree(def.w)) def.labelPos = 'right';
    else if (sideFree(0)) def.labelPos = 'left';
    return def;
  }

  PID.Symbols.register([...vessels, ...columns, ...separators, ...solids].map(autoLabelPos));
})(window.PID);
