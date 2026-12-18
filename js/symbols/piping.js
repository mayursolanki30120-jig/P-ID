/*
 * P&ID Designer — built-in symbol library: piping, fittings, connectors and labels.
 * Categories: 'Piping & Fittings', 'Connectors & Labels'.
 *
 * Inline fittings are 40x20 (20x20 for flanges / unions) with the pipe on y = 10, ports 'in' (W) and 'out' (E).
 * End fittings (caps, vents, drains, nozzles ...) have a single process port where the pipe attaches.
 * Connectors and labels show their text through fields bound with 'prop:<key>'.
 * Conventions: see js/symbols/valves.js (currentColor line art, 'paper' filled bodies, ports on the 10-grid).
 */
(function (PID) {
  'use strict';

  /* ---------------------------------------------------------------------------------------------------------------
   * Primitive helpers
   * ------------------------------------------------------------------------------------------------------------- */

  const line = (x1, y1, x2, y2, extra) => Object.assign({ t: 'line', x1, y1, x2, y2 }, extra);
  const rect = (x, y, w, h, extra) => Object.assign({ t: 'rect', x, y, w, h, fill: 'paper' }, extra);
  const circle = (cx, cy, r, extra) => Object.assign({ t: 'circle', cx, cy, r, fill: 'paper' }, extra);
  const poly = (pts, extra) => Object.assign({ t: 'polygon', pts, fill: 'paper' }, extra);
  const solid = (pts, extra) => Object.assign({ t: 'polygon', pts, fill: 'currentColor' }, extra);
  const text = (x, y, str, size, extra) => Object.assign({ t: 'text', x, y, text: str, size, anchor: 'middle' }, extra);
  const bound = (x, y, key, size, extra) => Object.assign({ t: 'text', x, y, size, anchor: 'middle', bind: `prop:${key}` }, extra);
  const stub = (x1, x2, y) => line(x1, y, x2, y);
  const r2 = v => Math.round(v * 100) / 100;

  /** 45° cross-hatch clipped to a rectangle (both diagonals), spacing `step`. */
  function crossHatch(x0, y0, w, h, step, extra) {
    const x1 = x0 + w, y1 = y0 + h, out = [];
    for (let c = y0 - x1 + step; c < y1 - x0; c += step) { // lines y = x + c
      const a = Math.max(x0, y0 - c), b = Math.min(x1, y1 - c);
      if (b - a > 0.5) out.push(line(r2(a), r2(a + c), r2(b), r2(b + c), extra));
    }
    for (let c = x0 + y0 + step; c < x1 + y1; c += step) { // lines y = -x + c
      const a = Math.max(x0, c - y1), b = Math.min(x1, c - y0);
      if (b - a > 0.5) out.push(line(r2(a), r2(c - a), r2(b), r2(c - b), extra));
    }
    return out;
  }

  /** Hollow block arrow pointing right: tail at x0, tip at x0 + len, centred on cy. */
  function blockArrow(x0, cy, len = 30, shaft = 7, head = 14) {
    const hx = x0 + len - head;
    return poly([[x0, cy - shaft], [hx, cy - shaft], [hx, cy - 14], [x0 + len, cy], [hx, cy + 14], [hx, cy + shaft], [x0, cy + shaft]]);
  }

  /* ---------------------------------------------------------------------------------------------------------------
   * Ports and shared fields
   * ------------------------------------------------------------------------------------------------------------- */

  const pIn = (x, y, dir = 'W') => ({ id: 'in', x, y, dir });
  const pOut = (x, y, dir = 'E') => ({ id: 'out', x, y, dir });
  const INLINE_40 = [pIn(0, 10), pOut(40, 10)];
  const INLINE_20 = [pIn(0, 10), pOut(20, 10)];

  const textField = (key, label, def) => ({ key, label, type: 'text', default: def });

  function fitting(id, name, keywords, legend, shapes, extra) {
    return Object.assign({
      id, name, category: 'Piping & Fittings', keywords, w: 40, h: 20, inline: true, ports: INLINE_40,
      tagPrefix: '', showTag: false, legend, shapes,
    }, extra);
  }

  /* ---------------------------------------------------------------------------------------------------------------
   * Piping & Fittings
   * ------------------------------------------------------------------------------------------------------------- */

  const expansionPts = (() => {
    const top = [], bottom = [];
    for (let i = 0; i <= 8; i++) {
      const x = 10 + i * 2.5;
      top.push([x, i % 2 ? 5 : 2]);
      bottom.unshift([x, i % 2 ? 15 : 18]);
    }
    return top.concat(bottom);
  })();

  const fittings = [
    fitting('pipe.reducer', 'Concentric Reducer', ['reducer', 'concentric', 'expander', 'swage', 'size change'],
      'Concentric reducer',
      [stub(0, 12, 10), stub(28, 40, 10), poly([[12, 1], [28, 5], [28, 15], [12, 19]])]),

    fitting('pipe.reducer.ecc', 'Eccentric Reducer', ['reducer', 'eccentric', 'fob', 'fot', 'flat side', 'pump suction'],
      'Eccentric reducer',
      [stub(0, 12, 10), stub(28, 40, 10),
        poly([[12, 1], [28, 7], [28, 19], [12, 19]], { when: 'flat!=top' }),
        poly([[12, 1], [28, 1], [28, 13], [12, 19]], { when: 'flat=top' })],
      {
        fields: [{
          key: 'flat', label: 'Flat side', type: 'select', default: 'bottom',
          options: [['bottom', 'Flat on bottom (FOB)'], ['top', 'Flat on top (FOT)']],
        }],
      }),

    fitting('pipe.flange', 'Flanged Joint', ['flange', 'flanged joint', 'connection', 'spool'],
      'Flanged joint',
      [stub(0, 8, 10), stub(12, 20, 10), line(8, 2, 8, 18), line(12, 2, 12, 18)],
      { w: 20, ports: INLINE_20 }),

    fitting('pipe.flange.blind', 'Blind Flange', ['blind', 'blank', 'blank flange', 'end closure'],
      'Blind flange',
      [stub(0, 8, 10), line(8, 2, 8, 18), rect(11, 2, 3, 16, { fill: 'currentColor' })],
      { w: 20, inline: false, ports: [pIn(0, 10)] }),

    fitting('pipe.spectacle', 'Spectacle Blind', ['spectacle', 'figure 8', 'figure eight', 'line blind', 'spade', 'blank'],
      'Spectacle blind (shown open / closed)',
      [stub(0, 12, 20), stub(28, 40, 20), line(12, 10, 12, 30), line(28, 10, 28, 30),
        { ...stub(12, 28, 20), when: 'state!=closed' },
        line(20, 15, 20, 9.5, { sw: 1.2 }),
        circle(20, 20, 5, { fill: 'none', when: 'state!=closed' }),
        circle(20, 5, 4.5, { fill: 'currentColor', when: 'state!=closed' }),
        circle(20, 20, 5, { fill: 'currentColor', when: 'state=closed' }),
        circle(20, 5, 4.5, { when: 'state=closed' })],
      {
        w: 40, h: 40, ports: [pIn(0, 20), pOut(40, 20)],
        fields: [{ key: 'state', label: 'State', type: 'select', default: 'open', options: [['open', 'Open'], ['closed', 'Closed']] }],
      }),

    fitting('pipe.cap', 'Pipe Cap', ['cap', 'end cap', 'dead end', 'closure'],
      'Pipe cap',
      [stub(0, 10, 10), { t: 'path', d: 'M10 3 A7 7 0 0 1 10 17 Z', fill: 'paper' }],
      { w: 20, inline: false, ports: [pIn(0, 10)] }),

    fitting('pipe.plug', 'Plug', ['plug', 'threaded plug', 'bull plug', 'end closure'],
      'Plug',
      [stub(0, 9, 10), solid([[9, 5], [14, 5], [17, 10], [14, 15], [9, 15]])],
      { w: 20, inline: false, ports: [pIn(0, 10)] }),

    fitting('pipe.union', 'Union', ['union', 'coupling', 'threaded joint', 'screwed'],
      'Union',
      [stub(0, 20, 10), line(6, 4, 6, 16), line(14, 4, 14, 16), line(10, 1, 10, 19)],
      { w: 20, ports: INLINE_20 }),

    fitting('pipe.hose', 'Flexible Hose', ['hose', 'flexible', 'flex hose', 'braided', 'connector'],
      'Flexible hose',
      [stub(0, 6, 10), stub(34, 40, 10), line(6, 5, 6, 15), line(34, 5, 34, 15),
        { t: 'path', d: 'M6 10 Q9.5 3 13 10 T20 10 T27 10 T34 10' }]),

    fitting('pipe.expansion', 'Expansion Joint', ['expansion joint', 'bellows', 'compensator', 'flexible joint'],
      'Expansion joint (bellows)',
      [stub(0, 10, 10), stub(30, 40, 10), poly(expansionPts, { sw: 1.2 })]),

    fitting('pipe.strainer.y', 'Y-Strainer', ['strainer', 'y strainer', 'filter', 'screen', 'wye'],
      'Y-type strainer',
      [stub(0, 40, 10), poly([[12, 10], [22, 10], [32, 27], [22, 27]]),
        line(19.5, 29.5, 34.5, 29.5, { sw: 1.8 }),
        line(17.6, 11.5, 26.4, 26, { sw: 1, dash: '2.5 2' })],
      { h: 40, ports: [pIn(0, 10), pOut(40, 10)] }),

    fitting('pipe.strainer.basket', 'Basket Strainer', ['strainer', 'basket', 'pot strainer', 'filter', 'screen'],
      'Basket strainer',
      [stub(0, 10, 10), stub(30, 40, 10),
        { t: 'path', d: 'M10 4 V30 Q10 36 16 36 H24 Q30 36 30 30 V4 Z', fill: 'paper' },
        line(7, 4, 33, 4, { sw: 2 }),
        { t: 'polyline', pts: [[14, 8], [14, 31], [26, 31], [26, 8]], sw: 1, dash: '2.5 2' }],
      { h: 40, ports: [pIn(0, 10), pOut(40, 10)] }),

    fitting('pipe.strainer.temporary', 'Temporary Strainer', ['strainer', 'temporary', 'cone', 'witch hat', 'start-up', 'conical'],
      'Temporary (cone) strainer',
      [stub(0, 12, 10), stub(28, 40, 10), line(12, 2, 12, 18), line(28, 2, 28, 18),
        { t: 'polyline', pts: [[12, 4], [26, 10], [12, 16]], sw: 1.2, dash: '2.5 2' }]),

    fitting('pipe.steamtrap', 'Steam Trap', ['steam trap', 'trap', 'condensate', 'thermodynamic', 'float trap'],
      'Steam trap',
      [stub(0, 11, 10), stub(29, 40, 10), rect(11, 1, 18, 18), text(20, 10.5, 'T', 10, { bold: true })],
      { tagPrefix: 'ST' }),

    fitting('pipe.sightglass', 'Sight Flow Indicator', ['sight glass', 'sight flow', 'flow indicator', 'window', 'sfi'],
      'Sight glass (in-line)',
      [stub(0, 8, 10), stub(32, 40, 10), rect(8, 2, 24, 16, { rx: 2 }), circle(20, 10, 5.5, { sw: 1.2 }),
        circle(20, 10, 2.2, { fill: 'currentColor', stroke: 'none' })]),

    fitting('pipe.flamearrestor', 'Flame Arrestor', ['flame arrestor', 'flame arrester', 'detonation arrestor', 'deflagration'],
      'Flame arrestor',
      [stub(0, 10, 10), stub(30, 40, 10), rect(10, 1, 20, 18), ...crossHatch(10, 1, 20, 18, 5, { sw: 0.8 }),
        rect(10, 1, 20, 18, { fill: 'none' })]),

    fitting('pipe.silencer', 'Silencer', ['silencer', 'muffler', 'vent silencer', 'exhaust', 'noise'],
      'Silencer',
      [line(20, 34, 20, 40), rect(10, 6, 20, 28, { rx: 3 }),
        line(13, 13, 27, 13, { sw: 1 }), line(13, 20, 27, 20, { sw: 1 }), line(13, 27, 27, 27, { sw: 1 }),
        line(15, 4.5, 13, 0.5, { sw: 1 }), line(20, 4.5, 20, 0.5, { sw: 1 }), line(25, 4.5, 27, 0.5, { sw: 1 })],
      { h: 40, inline: false, ports: [pIn(20, 40, 'S')] }),

    fitting('pipe.vent', 'Vent', ['vent', 'vent cap', 'rain cap', 'gooseneck', 'atmosphere', 'breather'],
      'Vent to atmosphere',
      [line(20, 20, 20, 4, { when: 'style!=gooseneck' }),
        { t: 'polyline', pts: [[6, 13], [20, 3], [34, 13]], when: 'style!=gooseneck' },
        { t: 'path', d: 'M20 20 V9 A6 6 0 0 1 32 9 V17', when: 'style=gooseneck' }],
      {
        inline: false, ports: [pIn(20, 20, 'S')],
        fields: [{ key: 'style', label: 'Style', type: 'select', default: 'cap', options: [['cap', 'Rain cap'], ['gooseneck', 'Gooseneck']] }],
      }),

    fitting('pipe.drain', 'Drain Funnel', ['drain', 'funnel', 'tundish', 'drain hub', 'open drain', 'sewer'],
      'Drain funnel (tundish)',
      [line(20, 0, 20, 17), { t: 'path', d: 'M6 10 L17 22 V31 M34 10 L23 22 V31' },
        solid([[15.5, 31], [24.5, 31], [20, 37]], { sw: 1 })],
      { h: 40, inline: false, ports: [pIn(20, 0, 'N')] }),

    fitting('pipe.hoseconn', 'Hose Connection', ['hose connection', 'hose coupling', 'camlock', 'barb', 'quick coupling', 'utility station'],
      'Hose connection',
      [stub(0, 10, 10), rect(10, 3, 7, 14), poly([[17, 5], [25, 7], [25, 13], [17, 15]], { sw: 1.2 }),
        poly([[25, 5], [33, 7], [33, 13], [25, 15]], { sw: 1.2 })],
      { inline: false, ports: [pIn(0, 10)] }),

    fitting('pipe.spraynozzle', 'Spray Nozzle', ['spray nozzle', 'nozzle', 'sprinkler', 'atomiser', 'deluge'],
      'Spray nozzle',
      [line(20, 0, 20, 10), poly([[14, 10], [26, 10], [23, 17], [17, 17]]),
        ...[[6, 37], [13, 39], [20, 40], [27, 39], [34, 37]].map(([x, y]) => line(20, 20, x, y, { sw: 1, dash: '2 2' }))],
      { h: 40, inline: false, ports: [pIn(20, 0, 'N')] }),

    fitting('pipe.restriction', 'Restriction Orifice', ['restriction orifice', 'ro', 'flow restrictor', 'choke', 'orifice'],
      'Restriction orifice',
      [stub(0, 40, 10), rect(17, 1, 6, 6, { fill: 'currentColor', sw: 1 }), rect(17, 13, 6, 6, { fill: 'currentColor', sw: 1 })],
      { tagPrefix: 'RO', showTag: true }),

    fitting('pipe.nozzle', 'Vessel Nozzle', ['nozzle', 'connection', 'vessel nozzle', 'flange', 'n1', 'stub'],
      'Vessel nozzle',
      [stub(0, 8, 10), line(8, 3, 8, 17), line(12, 3, 12, 17), stub(12, 20, 10), bound(31, 10.5, 'text', 10)],
      {
        inline: false, ports: [{ id: 'pipe', x: 0, y: 10, dir: 'W' }, { id: 'vessel', x: 20, y: 10, dir: 'E' }],
        fields: [textField('text', 'Nozzle mark', 'N1'), textField('size', 'Size', '')],
      }),

    fitting('pipe.manhole', 'Manhole', ['manhole', 'manway', 'inspection opening', 'access', 'm1'],
      'Manhole',
      [line(8, 1, 8, 19, { sw: 2 }), { t: 'polyline', pts: [[20, 3], [11, 3], [11, 17], [20, 17]] },
        bound(31, 10.5, 'text', 10)],
      {
        inline: false, ports: [{ id: 'vessel', x: 20, y: 10, dir: 'E' }],
        fields: [textField('text', 'Manhole mark', 'M1'), textField('size', 'Size', '')],
      }),

    fitting('pipe.dampener', 'Pulsation Dampener', ['pulsation dampener', 'damper', 'accumulator', 'surge', 'bladder', 'pulse'],
      'Pulsation dampener',
      [line(20, 30, 20, 40), rect(8, 2, 24, 28, { rx: 10 }), { t: 'path', d: 'M8 17 Q20 23 32 17', sw: 1.2 }],
      { h: 40, inline: false, ports: [pIn(20, 40, 'S')] }),

    fitting('pipe.mixingtee', 'Mixing Tee', ['mixing tee', 'mixer', 'hplc', 'cross', 'tee', 'static mixer', 'junction'],
      'Mixing tee',
      [stub(0, 2, 20), stub(38, 40, 20), line(20, 0, 20, 2), line(20, 38, 20, 40),
        poly([[2, 13], [15, 20], [2, 27]]), poly([[38, 13], [25, 20], [38, 27]]),
        poly([[13, 2], [20, 15], [27, 2]]), poly([[13, 38], [20, 25], [27, 38]]),
        circle(20, 20, 5)],
      {
        w: 40, h: 40,
        ports: [pIn(0, 20), pOut(40, 20), { id: 'in2', x: 20, y: 0, dir: 'N' }, { id: 'in3', x: 20, y: 40, dir: 'S' }],
      }),

    fitting('pipe.specbreak', 'Spec Break', ['spec break', 'specification break', 'class change', 'piping class', 'material change'],
      'Piping specification break',
      [stub(0, 60, 20), line(30, 6, 30, 34), line(26, 6, 34, 6, { sw: 1.2 }), line(26, 34, 34, 34, { sw: 1.2 }),
        bound(16, 12, 'specA', 8, { bold: true }), bound(44, 12, 'specB', 8, { bold: true })],
      {
        w: 60, h: 40, ports: [pIn(0, 20), pOut(60, 20)],
        fields: [textField('specA', 'Spec upstream', 'A1'), textField('specB', 'Spec downstream', 'B1')],
      }),
  ];

  /* ---------------------------------------------------------------------------------------------------------------
   * Connectors & Labels
   * ------------------------------------------------------------------------------------------------------------- */

  function label(id, name, keywords, legend, shapes, extra) {
    return Object.assign({
      id, name, category: 'Connectors & Labels', keywords, tagPrefix: '', showTag: false, legend, shapes, ports: [],
    }, extra);
  }

  const offpageFields = ref => [textField('stream', 'Stream', 'SOLVENT'), textField('ref', ref[0], ref[1])];
  const twoRowBox = x0 => [
    rect(x0, 0, 100, 40), line(x0, 20, x0 + 100, 20, { sw: 1.2 }),
    bound(x0 + 50, 10.5, 'stream', 10, { fit: 92 }), bound(x0 + 50, 30.5, 'ref', 10, { fit: 92 }),
  ];
  const NOTE_HEX = [[0, 10], [5, 1.5], [15, 1.5], [20, 10], [15, 18.5], [5, 18.5]];
  const TRIANGLE = [[10, 1], [19.5, 18.5], [0.5, 18.5]];

  const connectors = [
    label('conn.offpage.to', 'Off-Page Connector (To)', ['off page', 'off-sheet', 'continuation', 'to', 'outgoing', 'destination', 'battery limit'],
      'Off-page connector – to',
      [blockArrow(0, 20), ...twoRowBox(40)],
      { w: 140, h: 40, axisText: true, ports: [{ id: 'in', x: 0, y: 20, dir: 'W' }], fields: offpageFields(['Destination', 'TO UNIT 3']) }),

    label('conn.offpage.from', 'Off-Page Connector (From)', ['off page', 'off-sheet', 'continuation', 'from', 'incoming', 'source', 'battery limit'],
      'Off-page connector – from',
      [...twoRowBox(0), blockArrow(110, 20)],
      { w: 140, h: 40, axisText: true, ports: [{ id: 'out', x: 140, y: 20, dir: 'E' }], fields: offpageFields(['Origin', 'FROM UNIT 1']) }),

    label('conn.flag.right', 'Stream Flag (Right)', ['stream flag', 'flag', 'banner', 'stream', 'arrow', 'outgoing', 'incoming'],
      'Stream flag',
      [poly([[0, 0], [88, 0], [100, 10], [88, 20], [0, 20]]), bound(44, 10.5, 'text', 9, { fit: 80 })],
      {
        w: 100, h: 20, axisText: true,
        ports: [{ id: 'tail', x: 0, y: 10, dir: 'W' }, { id: 'tip', x: 100, y: 10, dir: 'E' }],
        fields: [textField('text', 'Stream', 'FLUE')],
      }),

    label('conn.flag.left', 'Stream Flag (Left)', ['stream flag', 'flag', 'banner', 'stream', 'arrow', 'outgoing', 'incoming'],
      'Stream flag',
      [poly([[12, 0], [100, 0], [100, 20], [12, 20], [0, 10]]), bound(56, 10.5, 'text', 9, { fit: 80 })],
      {
        w: 100, h: 20, axisText: true,
        ports: [{ id: 'tip', x: 0, y: 10, dir: 'W' }, { id: 'tail', x: 100, y: 10, dir: 'E' }],
        fields: [textField('text', 'Stream', 'OFF GAS')],
      }),

    label('conn.utility', 'Utility Connection', ['utility', 'utility connection', 'cooling water', 'steam', 'nitrogen', 'air', 'cw', 'lps', 'n2', 'ia'],
      'Utility connection',
      [rect(0, 0, 60, 20, { rx: 10 }), bound(30, 10.5, 'text', 9, { bold: true, fit: 52 })],
      {
        w: 60, h: 20,
        ports: [{ id: 'w', x: 0, y: 10, dir: 'W' }, { id: 'e', x: 60, y: 10, dir: 'E' },
          { id: 'n', x: 30, y: 0, dir: 'N' }, { id: 's', x: 30, y: 20, dir: 'S' }],
        fields: [textField('text', 'Utility code', 'CW')],
      }),

    label('conn.continuation', 'Sheet Continuation', ['continuation', 'sheet', 'drawing', 'match line', 'continued', 'off page'],
      'Continued on drawing',
      [poly([[0, 0], [104, 0], [120, 20], [104, 40], [0, 40]]), line(0, 20, 104, 20, { sw: 1.2 }),
        bound(52, 10.5, 'dwg', 9, { bold: true, fit: 76 }), bound(52, 30.5, 'line', 9, { fit: 76 })],
      {
        w: 120, h: 40, axisText: true,
        ports: [{ id: 'in', x: 0, y: 20, dir: 'W' }, { id: 'out', x: 120, y: 20, dir: 'E' }],
        fields: [textField('dwg', 'Drawing no.', 'PID-002'), textField('line', 'Line / reference', '01-100-PE-N')],
      }),

    label('label.note', 'Note Marker', ['note', 'note flag', 'remark', 'reference', 'hexagon', 'triangle', 'number'],
      'Note reference',
      [poly(NOTE_HEX, { sw: 1.2, when: 'shape!=triangle|circle' }),
        poly(TRIANGLE, { sw: 1.2, when: 'shape=triangle' }),
        circle(10, 10, 9.5, { sw: 1.2, when: 'shape=circle' }),
        bound(10, 10.5, 'num', 9, { when: 'shape!=triangle' }),
        bound(10, 12.8, 'num', 8, { when: 'shape=triangle' })],
      {
        w: 20, h: 20,
        fields: [textField('num', 'Note no.', '1'), {
          key: 'shape', label: 'Shape', type: 'select', default: 'hexagon',
          options: [['hexagon', 'Hexagon'], ['triangle', 'Triangle'], ['circle', 'Circle']],
        }],
      }),

    label('label.revision', 'Revision Marker', ['revision', 'rev', 'delta', 'triangle', 'change', 'cloud'],
      'Revision marker',
      [poly(TRIANGLE, { sw: 1.2 }), bound(10, 12.8, 'rev', 8.5, { bold: true })],
      { w: 20, h: 20, fields: [textField('rev', 'Revision', 'A')] }),

    label('label.tiein', 'Tie-In Point', ['tie-in', 'tie in', 'tiein', 'connection point', 'diamond', 'hot tap'],
      'Tie-in point',
      [poly([[0, 20], [30, 0], [60, 20], [30, 40]]), bound(30, 20.5, 'text', 9, { bold: true })],
      { w: 60, h: 40, fields: [textField('text', 'Tie-in no.', 'TI-01')] }),

    label('label.batterylimit', 'Battery Limit', ['battery limit', 'bl', 'boundary', 'scope', 'limit', 'interface'],
      'Battery limit',
      [stub(0, 40, 20), line(20, 0, 20, 40, { sw: 1.2, dash: 'dashdot' }), bound(30.5, 7, 'text', 8, { bold: true })],
      {
        w: 40, h: 40, inline: true, ports: [pIn(0, 20), pOut(40, 20)],
        fields: [textField('text', 'Marker text', 'BL')],
      }),
  ];

  PID.Symbols.register([...fittings, ...connectors]);
})(window.PID);
