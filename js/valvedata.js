/* =====================================================================================================================
 * PID.ValveData — ball valve sizing: selectable data and standard dimensions.
 *   Flanges:       ASME B16.5 raised face, Class 150 / 300
 *   Face to face:  ASME B16.10 flanged ball valve, long pattern
 *   Bore:          full bore as API 6D / ISO 17292; reduced bore = full bore of the next smaller size
 * Values are nominal (mm) for layout and enquiry; the certified vendor drawing governs.
 * =================================================================================================================== */
(function () {
  'use strict';
  const PID = window.PID = window.PID || {};
  const str = v => (v === null || v === undefined ? '' : String(v).trim());

  const SIZES = [15, 20, 25, 32, 40, 50, 65, 80, 100, 125, 150, 200, 250, 300];
  const NPS = { 15: '1/2', 20: '3/4', 25: '1', 32: '1 1/4', 40: '1 1/2', 50: '2', 65: '2 1/2', 80: '3', 100: '4', 125: '5', 150: '6', 200: '8', 250: '10', 300: '12' };
  const FULL_BORE = { 15: 13, 20: 19, 25: 25, 32: 32, 40: 38, 50: 49, 65: 62, 80: 74, 100: 100, 125: 125, 150: 150, 200: 201, 250: 252, 300: 303 };
  // [flange OD, bolt circle, number of bolts, bolt size (in), face to face]
  const DIMS = {
    150: {
      15: [90, 60.3, 4, '1/2', 108], 20: [100, 69.9, 4, '1/2', 117], 25: [110, 79.4, 4, '1/2', 127], 32: [115, 88.9, 4, '1/2', 140],
      40: [125, 98.4, 4, '1/2', 165], 50: [150, 120.7, 4, '5/8', 178], 65: [180, 139.7, 4, '5/8', 191], 80: [190, 152.4, 4, '5/8', 203],
      100: [230, 190.5, 8, '5/8', 229], 125: [255, 215.9, 8, '3/4', 356], 150: [280, 241.3, 8, '3/4', 394], 200: [345, 298.5, 8, '3/4', 457],
      250: [405, 362, 12, '7/8', 533], 300: [485, 431.8, 12, '7/8', 610],
    },
    300: {
      15: [95, 66.7, 4, '1/2', 140], 20: [115, 82.6, 4, '5/8', 152], 25: [125, 88.9, 4, '5/8', 165], 32: [135, 98.4, 4, '5/8', 178],
      40: [155, 114.3, 4, '3/4', 190], 50: [165, 127, 8, '5/8', 216], 65: [190, 149.2, 8, '3/4', 241], 80: [210, 168.3, 8, '3/4', 283],
      100: [255, 200, 8, '3/4', 305], 125: [280, 235, 8, '3/4', 381], 150: [320, 269.9, 12, '3/4', 403], 200: [380, 330.2, 12, '7/8', 502],
      250: [445, 387.4, 16, '1', 568], 300: [520, 450.8, 16, '1 1/8', 648],
    },
  };

  const OPTIONS = {
    bore: [['', 'Not set'], ['full', 'Full bore'], ['reduced', 'Reduced bore']],
    vclass: [['', 'Not set'], ['150', 'Class 150'], ['300', 'Class 300'], ['600', 'Class 600'], ['800', 'Class 800']],
    ends: [['', 'Not set'], ['RF', 'Flanged RF'], ['FF', 'Flanged FF'], ['RTJ', 'Flanged RTJ'], ['SW', 'Socket weld'], ['BW', 'Butt weld'], ['SCR', 'Screwed (NPT)'], ['TC', 'Tri-clamp']],
    construction: [['', 'Not set'], ['1-piece', '1-piece'], ['2-piece', '2-piece'], ['3-piece', '3-piece'], ['Floating ball', 'Floating ball'], ['Trunnion', 'Trunnion mounted']],
    actuator: [['', 'Not set'], ['Lever', 'Lever'], ['Gear', 'Gear operator'], ['Pneumatic', 'Pneumatic actuator'], ['Electric', 'Electric actuator']],
  };
  const TRIM = ['SS304', 'SS316', 'SS316L', 'Hastelloy C-276', 'Alloy 20', 'CS + ENP', 'PFA lined'];
  const SEATS = ['PTFE', 'RPTFE (glass filled)', 'PEEK', 'Devlon', 'Metal seated', 'UHMWPE'];

  function isBall(def) {
    const b = def && def.custom && PID.Symbols.baseOf ? PID.Symbols.baseOf(def) : null;
    return /^valve\.ball(\.|$)/.test((b || def || {}).id || '');
  }

  /** Nominal size in mm from "25NB", "DN25", "25", '1"', '1 1/2"'; null when it is not a listed size. */
  function parseDN(text) {
    const t = str(text);
    if (!t) return null;
    if (/"|”|\bin(ch)?\b|\bnps\b/i.test(t)) {
      const n = t.replace(/nps|inch|in\b|["”]/gi, '').trim().replace(/\s*-\s*|\s+/g, ' ');
      const val = s => s.split(' ').reduce((a, p) => { const f = p.split('/'); return a + (f.length === 2 ? f[0] / f[1] : +p); }, 0);
      const v = val(n);
      return SIZES.find(d => Math.abs(val(NPS[d]) - v) < 0.01) || null;
    }
    const m = t.match(/^(?:dn|nb)?\s*(\d+(?:\.\d+)?)\s*(?:nb|mm|dn)?$/i);
    return m && SIZES.indexOf(+m[1]) >= 0 ? +m[1] : null;
  }

  /** Size of a valve: its own, else that of the line it sits in, else that of the equipment nozzle it is piped to. */
  function sizeOf(d, it) {
    const own = str(it.props && it.props.size);
    if (own) return { text: own, from: 'valve' };
    const pipes = d.connectedPipes(it.id);
    const p = pipes.find(q => q.props && str(q.props.size));
    if (p) return { text: str(p.props.size), from: 'line' };
    for (const q of pipes) for (const e of [q.from, q.to]) {
      const o = e && e.item !== it.id ? d.get(e.item) : null;
      const size = o ? PID.Symbols.nozzleSize(o, e.port) : '';
      if (size) return { text: size, from: `nozzle ${e.port}` };
    }
    return { text: '', from: '' };
  }

  const boreOf = (dn, bore) => (bore === 'reduced' ? FULL_BORE[SIZES[SIZES.indexOf(dn) - 1]] || null : FULL_BORE[dn] || null);

  /** Result rows [{label, value, warn?}] and notes for a valve's props. */
  function results(dn, props) {
    const p = props || {}, rows = [], notes = [];
    if (!dn) return { rows, notes: [`Enter a standard size (${SIZES[0]}NB to ${SIZES[SIZES.length - 1]}NB) to see the dimensions.`] };
    const cls = str(p.vclass) || '150', ends = str(p.ends) || 'RF', bore = str(p.bore) || 'full';
    const assumed = [!str(p.bore) && 'full bore', !str(p.vclass) && 'Class 150', !str(p.ends) && 'flanged RF'].filter(Boolean);
    if (assumed.length) notes.push(`Not set, so assumed: ${assumed.join(', ')}.`);
    rows.push({ label: 'Nominal size', value: `${dn}NB (${NPS[dn]}")` });
    const b = boreOf(dn, bore);
    rows.push({ label: 'Bore', value: b ? `Ø ${b} mm` : 'Vendor data' });
    const f = DIMS[cls] && DIMS[cls][dn];
    if (/^(RF|FF)$/.test(ends) && f) {
      rows.push({ label: 'Face to face', value: `${f[4]} mm` }, { label: 'Flange OD', value: `Ø ${f[0]} mm` },
        { label: 'Bolt circle (PCD)', value: `Ø ${f[1]} mm` }, { label: 'Bolts per flange', value: `${f[2]} × ${f[3]}"` });
      notes.push('Flange ASME B16.5, face to face ASME B16.10 long pattern. Confirm with the vendor drawing.');
    } else notes.push('Face to face and end dimensions for this class and end connection: use the vendor drawing.');
    const q = parseFloat(p.flow);
    if (q > 0 && b) {
      const v = q / 3600 / (Math.PI / 4 * Math.pow(b / 1000, 2));
      rows.push({ label: 'Velocity in bore', value: `${v < 10 ? v.toFixed(2) : v.toFixed(1)} m/s` });
    }
    return { rows, notes };
  }

  /** One-line specification from the data that has been set (valve lists). */
  function summary(it) {
    const p = (it && it.props) || {};
    const name = (k, v) => { const o = OPTIONS[k].find(q => q[0] === v); return o ? o[1] : v; };
    return [p.bore && name('bore', p.bore), p.vclass && name('vclass', p.vclass), p.ends && name('ends', p.ends), p.construction,
      p.material && `Body ${p.material}`, p.ballMoc && `Ball ${p.ballMoc}`, p.seat && `Seat ${p.seat}`].map(str).filter(Boolean).join(', ');
  }

  PID.ValveData = { SIZES, NPS, OPTIONS, TRIM, SEATS, isBall, parseDN, sizeOf, boreOf, results, summary };
})();
