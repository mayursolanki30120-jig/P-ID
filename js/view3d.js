/* P&ID Designer — 3D plant layout view (PID.View3D).
 *
 * Turns the current P&ID into a 3D plant model, live:
 *   - every equipment component becomes a procedural 3D model (vessels with dished heads, cone-roof tanks, drums on
 *     saddles, columns with platforms, shell-and-tube exchangers, pumps with motor and baseplate, compressors, reactors
 *     with agitator drives ...), placed on a plan taken from the P&ID (P&ID x -> plan x, P&ID y -> plan z), never
 *     intersecting; nozzle heights come from the symbol port positions;
 *   - process pipes become tubes routed orthogonally in 3D between the real nozzles (up to a free elevation, across,
 *     down), coloured by fluid / line type; valves, fittings and in-line elements sit on the pipes;
 *   - instruments are small tagged boxes near what they measure, with impulse and signal lines.
 * Orbit (left drag), pan (right / middle drag), zoom (wheel), fit / iso / top / front / side views, hover highlight,
 * click selects the same item in the P&ID (and P&ID selection highlights in 3D), PNG screenshot.
 * The scene rebuilds (debounced) whenever the document changes while the 3D view is open, and renders on demand only.
 *
 * Uses vendor/three.min.js (three r158, global THREE). Everything else is in this file.
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const UI = PID.UI;
  const bus = PID.bus;

  /* ================================================================================================================
   * Constants & settings
   * ============================================================================================================== */

  const PLAN = 0.016;       // plan metres per P&ID unit (spacing between items)
  const SIZE = 0.012;       // model metres per P&ID unit (equipment size from the symbol box)
  const NECK = 0.22;        // nozzle neck length (m)
  const STUB = 0.3;         // straight pipe out of a nozzle before the first bend (m)
  const CLEAR = 0.9;        // min. clearance between equipment footprints (m)
  const STORE_KEY = 'pid.view3d';

  const settings = Object.assign({ labels: 'all', signals: true, insulation: true, supports: true, shadows: true, grid: true, legend: true },
    readSettings());

  function readSettings() {
    try { const s = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); return s && typeof s === 'object' ? s : {}; } catch (e) { return {}; }
  }
  function saveSettings() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch (e) { /* storage unavailable */ }
  }

  if (UI && typeof UI.registerIcon === 'function') {
    if (!UI.hasIcon || !UI.hasIcon('cube')) {
      UI.registerIcon('cube', '<path d="M12 2.8l8.2 4.6v9.2L12 21.2l-8.2-4.6V7.4z"/><path d="M3.8 7.4L12 12l8.2-4.6M12 12v9.2"/>');
    }
    if (!UI.hasIcon || !UI.hasIcon('camera')) {
      UI.registerIcon('camera', '<path d="M4.5 7.5h3l1.5-2.5h6l1.5 2.5h3a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V9a1.5 1.5 0 0 1 1.5-1.5z"/><circle cx="12" cy="13" r="3.5"/>');
    }
  }

  /** Pipe colour code (BS 1710 / ISO 14726 style). First match wins; tested against fluid, line number and type. */
  const FLUIDS = [
    { key: 'fire', label: 'Fire water', color: '#c8382d', re: /fire/i },
    { key: 'steam', label: 'Steam', color: '#aeb5bd', re: /steam|^(ls|ms|hs|lps|mps|hps|st)$/i },
    { key: 'water', label: 'Water / condensate', color: '#2f9a5c', re: /water|condensate|^(cw|cws|cwr|bfw|pw|dw|ww|sc|cond|w)$/i },
    { key: 'air', label: 'Air', color: '#5aaee0', re: /\bair\b|^(ia|pa|sa|aa)$/i },
    { key: 'acid', label: 'Acids & alkalis', color: '#8a5ac2', re: /acid|alkal|caustic|naoh|hcl|h2so4|ammonia|^(ac|al|ca)$/i },
    { key: 'gas', label: 'Gases & vapours', color: '#d1a933', re: /gas|vapou?r|nitrogen|oxygen|hydrogen|flare|methane|propane|^(n2|o2|co2|h2|og|fg|ng|vg|g)$/i },
    { key: 'oil', label: 'Oils & solvents', color: '#946338', re: /oil|solvent|fuel|diesel|gasoline|petrol|naphtha|hydrocarbon|lube|crude|^(fo|lo|so|hc)$/i },
    { key: 'drain', label: 'Drains & waste', color: '#33373e', re: /drain|sewer|waste|effluent|^(dr|ww|ed|od)$/i },
    { key: 'utility', label: 'Utilities', color: '#3e9aa3', re: null },
    { key: 'process', label: 'Process', color: '#5b6577', re: null },
  ];
  const FLUID_BY_KEY = Object.fromEntries(FLUIDS.map(f => [f.key, f]));

  const SIGNAL_COLORS = {
    pneumatic: '#2f9fd8', electric: '#e3802a', hydraulic: '#8d6fd1', capillary: '#c9a227', electromagnetic: '#d14b8f',
    software: '#7c5cd6', mechanical: '#7a828e', connection: '#9aa3ae',
  };

  /* ================================================================================================================
   * Small helpers
   * ============================================================================================================== */

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lineGroup = lt => (PID.LineTypes && PID.LineTypes[lt] && PID.LineTypes[lt].group) || 'process';
  const isSignal = pipe => lineGroup(pipe.lineType) === 'signal';
  const safe = (fn, fb) => { try { return fn(); } catch (e) { console.warn('[PID.View3D]', e); return fb; } };

  function T() { return window.THREE; }

  /* ---------------------------------------------------------------- materials */

  const MAT = {};
  const MAT_SPEC = {
    vessel: ['#e3e6ea', 0.42, 0.18], stainless: ['#c7ccd2', 0.3, 0.55], tank: ['#e9e7e1', 0.5, 0.12],
    head: ['#d9dde2', 0.4, 0.22], jacket: ['#aeb8c3', 0.38, 0.45], insul: ['#d3d9df', 0.3, 0.75],
    steelDark: ['#596370', 0.5, 0.5], steel: ['#8a939e', 0.45, 0.55], pump: ['#2d6cb5', 0.38, 0.25],
    motor: ['#3c4a5e', 0.45, 0.35], guard: ['#e0a91f', 0.5, 0.1], struct: ['#d9a521', 0.55, 0.15],
    grating: ['#8d8a7f', 0.8, 0.2], concrete: ['#b9b6ae', 0.92, 0.0], hx: ['#7f97a6', 0.4, 0.35],
    channel: ['#5f7686', 0.4, 0.4], valve: ['#4a5059', 0.45, 0.45], wheel: ['#c63b2f', 0.45, 0.2],
    actuator: ['#2f7ea3', 0.4, 0.25], inst: ['#e4e7eb', 0.4, 0.15], instHead: ['#2e3644', 0.4, 0.3],
    panel: ['#33508a', 0.45, 0.2], dcs: ['#6a4c9c', 0.45, 0.2], glass: ['#8fd0ee', 0.15, 0.1],
    refractory: ['#9c6b55', 0.85, 0.05], dial: ['#f4f5f6', 0.3, 0.0], rubber: ['#24272c', 0.9, 0.0],
    sign: ['#f2f2ef', 0.6, 0.0], support: ['#7d858f', 0.6, 0.4], skirt: ['#8f979f', 0.55, 0.35], blpost: ['#8a929c', 0.5, 0.45], cab: ['#c9472f', 0.5, 0.2], brass: ['#b8913a', 0.35, 0.7],
  };

  function mat(name) {
    if (MAT[name]) return MAT[name];
    const THREE = T();
    const s = MAT_SPEC[name];
    let m;
    if (s) m = new THREE.MeshStandardMaterial({ color: new THREE.Color(s[0]), roughness: s[1], metalness: s[2] });
    else if (/^#/.test(name)) m = new THREE.MeshStandardMaterial({ color: new THREE.Color(name), roughness: 0.45, metalness: 0.3 });
    else m = new THREE.MeshStandardMaterial({ color: 0xaaaaaa });
    m.name = name;
    MAT[name] = m;
    return m;
  }
  function pipeMat(fluidKey, insulated) {
    const f = FLUID_BY_KEY[fluidKey] || FLUID_BY_KEY.process;
    const key = `pipe:${f.key}:${insulated ? 1 : 0}`;
    if (MAT[key]) return MAT[key];
    const THREE = T();
    const c = new THREE.Color(f.color);
    if (insulated) c.lerp(new THREE.Color('#d6dce2'), 0.55);
    const m = new THREE.MeshStandardMaterial({ color: c, roughness: insulated ? 0.32 : 0.42, metalness: insulated ? 0.6 : 0.3 });
    m.name = key;
    MAT[key] = m;
    return m;
  }

  // highlight variants: hover / selected (+ both); cached per base material
  const HL = new Map();
  function hlMat(base, state) {
    const key = base.uuid + state;
    let m = HL.get(key);
    if (m) return m;
    const THREE = T();
    m = base.clone();
    if (state === 'sel') { m.emissive = new THREE.Color(accentColor()); m.emissiveIntensity = 0.42; }
    else if (state === 'selhover') { m.emissive = new THREE.Color(accentColor()); m.emissiveIntensity = 0.6; }
    else { m.emissive = new THREE.Color('#ffffff'); m.emissiveIntensity = 0.22; }
    HL.set(key, m);
    return m;
  }
  function clearHlCache() { HL.forEach(m => m.dispose()); HL.clear(); }
  function accentColor() {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--selection').trim();
    return v || '#2563eb';
  }

  /* ---------------------------------------------------------------- shared geometries */

  const GEO = new Map();
  function geo(key, make) {
    let g = GEO.get(key);
    if (!g) { g = make(); GEO.set(key, g); }
    return g;
  }
  const G = {
    cyl: seg => geo('cyl' + (seg || 28), () => new (T().CylinderGeometry)(1, 1, 1, seg || 28, 1)),
    frustum: (ratio, seg) => {
      const r = Math.round(ratio * 100) / 100;
      return geo(`fr${r}:${seg || 28}`, () => new (T().CylinderGeometry)(r, 1, 1, seg || 28, 1));
    },
    box: () => geo('box', () => new (T().BoxGeometry)(1, 1, 1)),
    sph: seg => geo('sph' + (seg || 24), () => new (T().SphereGeometry)(1, seg || 24, Math.max(6, Math.round((seg || 24) * 0.6)))),
    hemi: () => geo('hemi', () => new (T().SphereGeometry)(1, 28, 10, 0, Math.PI * 2, 0, Math.PI / 2)),
    torus: (R, r, arc, ts) => {
      const k = `to${R.toFixed(3)}:${r.toFixed(3)}:${arc.toFixed(3)}:${ts || 0}`;
      return geo(k, () => new (T().TorusGeometry)(R, r, 10, ts || Math.max(6, Math.round(arc / (Math.PI * 2) * 40)), arc));
    },
  };

  /* ---------------------------------------------------------------- kit: collects parts, merges per material */

  /** A Kit collects primitive parts (geometry + material + matrix) in a local frame, then merges them into one
   *  mesh per material (few draw calls). */
  class Kit {
    constructor() { this.parts = []; }
    add(g, m, pos, quat, scale) {
      const THREE = T();
      const mx = new THREE.Matrix4().compose(pos, quat || new THREE.Quaternion(), scale || new THREE.Vector3(1, 1, 1));
      this.parts.push({ g, m: typeof m === 'string' ? mat(m) : m, mx });
      return this;
    }
    /** Cylinder of radius r and length h centred at (x,y,z) along axis 'x'|'y'|'z'. */
    cyl(m, r, h, x, y, z, axis, seg) {
      const THREE = T();
      return this.add(G.cyl(seg), m, new THREE.Vector3(x, y, z), axisQuat(axis), new THREE.Vector3(r, Math.max(h, 1e-4), r));
    }
    /** Frustum: bottom radius rb, top radius rt (top = +axis end). */
    frustum(m, rb, rt, h, x, y, z, axis, seg) {
      const THREE = T();
      if (rb <= 1e-6) return this.add(G.frustum(1e-3, seg), m, new THREE.Vector3(x, y, z), axisQuat(axis, true), new THREE.Vector3(rt, h, rt));
      return this.add(G.frustum(rt / rb, seg), m, new THREE.Vector3(x, y, z), axisQuat(axis), new THREE.Vector3(rb, Math.max(h, 1e-4), rb));
    }
    /** Cylinder between two points. */
    rod(m, r, a, b, seg) {
      const THREE = T();
      const d = new THREE.Vector3().subVectors(b, a);
      const len = d.length();
      if (len < 1e-5) return this;
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
      return this.add(G.cyl(seg || 10), m, new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5), q, new THREE.Vector3(r, len, r));
    }
    box(m, w, h, d, x, y, z, quat) {
      const THREE = T();
      return this.add(G.box(), m, new THREE.Vector3(x, y, z), quat, new THREE.Vector3(Math.max(w, 1e-4), Math.max(h, 1e-4), Math.max(d, 1e-4)));
    }
    sphere(m, rx, ry, rz, x, y, z, seg) {
      const THREE = T();
      return this.add(G.sph(seg), m, new THREE.Vector3(x, y, z), null, new THREE.Vector3(rx, ry, rz));
    }
    /** Ellipsoidal dished head of radius r and depth hh, base at (x,y,z), bulging toward +axis (dir=1) or -axis (-1). */
    head(m, r, hh, x, y, z, axis, dir) {
      const THREE = T();
      const q = new THREE.Quaternion();
      const flip = dir < 0;
      if ((axis || 'y') === 'y') { if (flip) q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI); }
      else if (axis === 'x') q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), flip ? Math.PI / 2 : -Math.PI / 2);
      else q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), flip ? -Math.PI / 2 : Math.PI / 2);
      return this.add(G.hemi(), m, new THREE.Vector3(x, y, z), q, new THREE.Vector3(r, Math.max(hh, 1e-3), r));
    }
    /** Full ring (torus) of radius R, tube r, around axis at (x,y,z). */
    ring(m, R, r, x, y, z, axis) {
      const THREE = T();
      const q = new THREE.Quaternion();
      if ((axis || 'y') === 'y') q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
      else if (axis === 'x') q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
      return this.add(G.torus(R, r, Math.PI * 2, 32), m, new THREE.Vector3(x, y, z), q);
    }
    /** Append another kit transformed by matrix. */
    merge(kit, mx) {
      for (const p of kit.parts) this.parts.push({ g: p.g, m: p.m, mx: mx ? mx.clone().multiply(p.mx) : p.mx.clone() });
      return this;
    }
    /** Build a THREE.Group with one merged mesh per material. */
    build(opts = {}) {
      const THREE = T();
      const group = new THREE.Group();
      const byMat = new Map();
      for (const p of this.parts) {
        if (!byMat.has(p.m)) byMat.set(p.m, []);
        byMat.get(p.m).push(p);
      }
      byMat.forEach((parts, m) => {
        const g = mergeParts(parts);
        if (!g) return;
        const mesh = new THREE.Mesh(g, m);
        mesh.castShadow = opts.cast !== false;
        mesh.receiveShadow = opts.receive !== false;
        mesh.userData.baseMat = m;
        group.add(mesh);
      });
      return group;
    }
  }

  function axisQuat(axis, flip) {
    const THREE = T();
    const q = new THREE.Quaternion();
    if (axis === 'x') q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), flip ? Math.PI / 2 : -Math.PI / 2);
    else if (axis === 'z') q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), flip ? -Math.PI / 2 : Math.PI / 2);
    else if (flip) q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
    return q;
  }

  /** Merge parts (same material) into one non-indexed BufferGeometry with positions + normals. */
  function mergeParts(parts) {
    const THREE = T();
    let count = 0;
    for (const p of parts) count += p.g.index ? p.g.index.count : p.g.attributes.position.count;
    if (!count) return null;
    const pos = new Float32Array(count * 3);
    const nor = new Float32Array(count * 3);
    const v = new THREE.Vector3(), n = new THREE.Vector3(), nm = new THREE.Matrix3();
    let o = 0;
    for (const p of parts) {
      const P = p.g.attributes.position.array, N = p.g.attributes.normal.array;
      const idx = p.g.index ? p.g.index.array : null;
      const cnt = idx ? idx.length : P.length / 3;
      nm.getNormalMatrix(p.mx);
      const flip = p.mx.determinant() < 0;
      for (let t = 0; t + 2 < cnt; t += 3) {
        for (let k = 0; k < 3; k++) {
          const kk = flip && k ? 3 - k : k;
          const i = idx ? idx[t + kk] : t + kk;
          v.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).applyMatrix4(p.mx);
          n.set(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]).applyMatrix3(nm).normalize();
          pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z;
          nor[o] = n.x; nor[o + 1] = n.y; nor[o + 2] = n.z;
          o += 3;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(o === pos.length ? pos : pos.slice(0, o), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(o === nor.length ? nor : nor.slice(0, o), 3));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  /* ================================================================================================================
   * Equipment models
   * Local frame: origin = plan centre on the ground, +y up, +x = P&ID right, +z = towards the P&ID bottom (front).
   * Each builder returns {kit, W, H, D, base, nozzle?(port, rel) -> {pos, dir}, mirror?}.
   *   W/H: body width / height used to project symbol ports (P&ID x -> x, P&ID y -> elevation), D: depth,
   *   base: elevation of the body bottom. The default nozzle mapping projects ports onto the body box.
   * ============================================================================================================== */

  /** Parse real dimensions from the equipment data text ("DIAMETER: 1000 mm", "HEIGHT: 3 m", "LENGTH 6000"). */
  function dataDims(props) {
    const txt = props ? `${props.data || ''} ${props.dims || ''}` : '';
    if (!txt.trim()) return {};
    const num = re => {
      const m = txt.match(re);
      if (!m) return null;
      let v = parseFloat(String(m[1]).replace(',', '.'));
      if (!(v > 0)) return null;
      const unit = (m[2] || '').toLowerCase();
      if (unit === 'mm' || (!unit && v > 60)) v /= 1000;
      else if (unit === 'cm') v /= 100;
      return v;
    };
    return {
      dia: num(/(?:DIAMETER|DIA\.?|ID|OD|Ø)\s*[:=]?\s*([\d.,]+)\s*(mm|cm|m)?\b/i),
      height: num(/(?:HEIGHT|H\b|T\/T|TL-TL|TAN-TAN)\s*[:=]?\s*([\d.,]+)\s*(mm|cm|m)?\b/i),
      length: num(/(?:LENGTH|LEN\.?|L\b)\s*[:=]?\s*([\d.,]+)\s*(mm|cm|m)?\b/i),
    };
  }

  /** Capacity in litres: the Capacity field, else what the data text says ("CAPACITY: 2.4 m³", "500 L", or only a number). */
  function litresOf(item) {
    const own = PID.Model.capacityOf ? PID.Model.capacityOf(item) : null;
    if (own) return own;
    const txt = String((item.props && item.props.data) || '').trim();
    const m = txt.match(/(?:CAPACITY|CAP\.?|VOLUME|VOL\.?)\s*[:=]?\s*(\d[\d.,]*)\s*(m3|m³|kl|l|lit\w*|ltr\w*)?(?![\w³])/i)
      || txt.match(/^(\d[\d.,]*)\s*(m3|m³|kl|l|lit\w*|ltr\w*)?$/i);
    if (!m) return null;
    const v = parseFloat(m[1].replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    return v > 0 ? v * (/^(m3|m³|kl)$/i.test(m[2] || '') ? 1000 : 1) : null;
  }

  /** Start of an equipment label: '8,000 L · ', or a hint when the body has its default size. */
  function capText(r) {
    const l = litresOf(r.item);
    if (l) return `${PID.Model.fmtCapacity(l)} · `;
    const d = r.ctx.dims || {};
    return PID.Symbols.hasCapacity(r.def) && !d.dia && !d.height && !d.length ? 'Capacity not set · ' : '';
  }

  /** Body dimensions (m) that hold the equipment's capacity: {dia, height} or {dia, length}, or null when no capacity
   *  is given or the kind has no volume. The proportions follow the symbol, within what such equipment really has. */
  function capacityDims(kind, id, item, ww, hw) {
    const litres = litresOf(item);
    if (!litres) return null;
    const V = litres / 1000, tall = hw / Math.max(1, ww);
    if (kind === 'sphere') return { dia: Math.cbrt(6 * V / Math.PI) };
    const lying = (kind === 'hdrum' && hw <= ww * 1.35) || (kind === 'vvessel' && ww > hw * 1.35);
    const range = { reactor: [1.3, 1.3] /* same for reactors and mixing tanks: more litres is always wider and taller */, vvessel: [1.1, 3], hdrum: [1.4, 3], cone: [1.1, 2.5], column: [5, 14], tank: [0.8, 1.5] }[kind];
    if (!range) return null;
    const k = lying ? clamp(ww / Math.max(1, hw), 1.5, 4) : clamp(tall * (kind === 'column' ? 1.5 : 1), range[0], range[1]);   // height (length) : diameter
    // volume of a body of diameter 1 with these proportions (same heads / cone as the builders draw)
    const area = Math.PI / 4, hh = lying ? 0.25 : Math.min(0.25, k * 0.22);
    let v1;
    if (kind === 'tank') v1 = area * k * (/^(tank\.(coneroof|domeroof)|vessel\.gasholder)$/.test(id) ? 0.86 : 1);
    else if (kind === 'cone') { const cone = Math.min(0.7, k * 0.35); v1 = area * (k - hh - cone + hh * 2 / 3 + cone / 3); }
    else v1 = area * (k - 2 * hh + 2 * hh * 2 / 3);
    const dia = Math.cbrt(V / v1);
    return lying ? { dia, length: k * dia } : { dia, height: k * dia };
  }

  /** A user-made copy of a built-in symbol is modelled as that symbol (own size, ports and name are kept). */
  function modelDef(def) {
    const b = def && def.custom ? PID.Symbols.baseOf(def) : null;
    return b ? Object.assign({}, def, { id: b.id, category: b.category }) : def;
  }

  /** Model kind of a symbol definition. */
  function modelKind(def) {
    const id = def.id || '';
    const has = re => re.test(id);
    if (has(/^tank\./) || id === 'vessel.gasholder') return 'tank';
    if (id === 'clarifier') return 'clarifier';
    if (has(/^column\./)) return 'column';
    if (has(/^reactor\.(stirred|bioreactor|jacketed|jacketedplain|stirredplain|limpet|glasslined)$/) || id === 'mixer.tank' || id === 'crystallizer' || id === 'vessel.jacketed') return 'reactor';
    if (id === 'vessel.sphere') return 'sphere';
    if (id === 'vessel.cylinder') return 'gascyl';
    if (id === 'vessel.ibc') return 'ibc';
    if (has(/^(vessel\.horizontal|vessel\.drum|separator\.threephase|separator\.decanter)$/)) return 'hdrum';
    if (has(/^(bin\.hopper|silo|separator\.cyclone|dryer\.spray)$/)) return 'cone';
    if (has(/^(vessel\.vertical|vessel\.reservoir|separator\.gasliquid|scrubber|reactor\.fixedbed|reactor\.fluidized|evaporator|filter\.bag|filter\.cartridge|filter\.generic|filter\.anfd|separator\.centrifuge|mixer\.agitator)$/)) return 'vvessel';
    if (has(/^hx\.(plate|spiral)$/)) return 'plate';
    if (id === 'hx.aircooler') return 'aircooler';
    if (has(/^tower\.cooling/)) return 'ctower';
    if (has(/^hx\.(hairpin|doublepipe|coil)$/) || id === 'reactor.tubular') return 'hairpin';
    if (has(/^hx\./)) return 'shelltube';
    if (id === 'furnace') return 'furnace';
    if (id === 'boiler') return 'boiler';
    if (id === 'pump.vertical') return 'pumpv';
    if (id === 'pump.submersible') return 'pumpsub';
    if (id === 'pump.jet' || id === 'ejector.steam') return 'ejector';
    if (has(/^pump\.(reciprocating|diaphragm|metering)$/)) return 'pumprecip';
    if (has(/^pump\./)) return id === 'pump.centrifugal' ? 'pump' : 'pumppd';
    if (id === 'comp.reciprocating') return 'comprecip';
    if (id === 'comp.silencer' || id === 'mixer.static') return 'inlinecyl';
    if (has(/^comp\./)) return 'compressor';
    if (has(/^fan\./)) return 'fan';
    if (has(/^driver\./)) return id === 'driver.motor' ? 'motor' : 'driver';
    if (has(/^(dryer\.rotary|mill\.ball|filter\.rotarydrum|conveyor\.screw)$/)) return 'drum';
    if (id === 'filter.press') return 'press';
    if (id === 'truck') return 'truck';
    if (has(/^conveyor\.(belt|bucket)$/)) return 'conveyor';
    // custom / unknown equipment: by category, then by aspect
    const cat = def.category || '';
    if (/Pump/.test(cat)) return 'pump';
    if (/Compressor/.test(cat)) return 'compressor';
    if (/Heat Exchanger/.test(cat)) return 'shelltube';
    if (/Vessel|Tank|Column|Reactor|Separator/.test(cat)) return (def.h || 1) >= (def.w || 1) ? 'vvessel' : 'hdrum';
    return 'box';
  }

  /** Builders: (ctx) -> model. ctx = {item, def, ww, hw, dims, kind, ports} (ww/hw = world symbol box in P&ID units). */
  const B = {};

  /** Concrete foundation pad. */
  function pad(kit, w, d, h, x, z) { kit.box('concrete', w, h || 0.15, d, x || 0, (h || 0.15) / 2, z || 0); }

  /** Platform (grating disc + toe ring + handrail) around a vertical vessel at elevation y. */
  function platformRing(kit, R, y, width, arcFront) {
    const Ro = R + (width || 0.9);
    kit.cyl('grating', Ro, 0.05, 0, y, 0, 'y', 32);
    kit.ring('struct', Ro, 0.025, 0, y + 1.05, 0, 'y');
    kit.ring('struct', Ro, 0.02, 0, y + 0.55, 0, 'y');
    const n = Math.max(6, Math.round(Ro * 4));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      if (arcFront && Math.abs(Math.sin(a) - 1) < 0.05) continue;
      kit.cyl('struct', 0.022, 1.05, Math.cos(a) * Ro, y + 0.525, Math.sin(a) * Ro, 'y', 6);
    }
  }

  /** Vertical cage ladder on the back side (-z) of a vertical vessel from y0 to y1. */
  function ladder(kit, R, y0, y1, ang) {
    const a = ang === undefined ? -Math.PI / 2 : ang;
    const cx = Math.cos(a) * (R + 0.25), cz = Math.sin(a) * (R + 0.25);
    const tx = -Math.sin(a), tz = Math.cos(a);
    const THREE = T();
    const h = y1 - y0;
    if (h <= 0.2) return;
    for (const s of [-0.22, 0.22]) {
      kit.rod('struct', 0.02, new THREE.Vector3(cx + tx * s, y0, cz + tz * s), new THREE.Vector3(cx + tx * s, y1, cz + tz * s), 6);
    }
    for (let y = y0 + 0.3; y < y1; y += 0.3) {
      kit.rod('struct', 0.012, new THREE.Vector3(cx - tx * 0.22, y, cz - tz * 0.22), new THREE.Vector3(cx + tx * 0.22, y, cz + tz * 0.22), 5);
    }
    // safety cage (hoops + vertical bars) on ladders taller than 3 m, starting 2.2 m above the base
    if (h > 3) {
      const ox = Math.cos(a), oz = Math.sin(a);
      const ccx = cx + ox * 0.36, ccz = cz + oz * 0.36, cr = 0.36;
      const at = (th, y) => new THREE.Vector3(ccx + (ox * Math.cos(th) + tx * Math.sin(th)) * cr, y, ccz + (oz * Math.cos(th) + tz * Math.sin(th)) * cr);
      const ys = y0 + 2.2;
      for (let y = ys; y <= y1 + 0.01; y += 0.9) {
        for (let i = 0; i < 6; i++) kit.rod('struct', 0.012, at(-Math.PI / 2 + i * Math.PI / 6, y), at(-Math.PI / 2 + (i + 1) * Math.PI / 6, y), 4);
      }
      for (const th of [-Math.PI / 3, 0, Math.PI / 3]) kit.rod('struct', 0.01, at(th, ys), at(th, y1), 4);
    }
  }

  /** Legs (4) from the ground to the shell. */
  function legs(kit, R, top, n) {
    const k = n || 4;
    for (let i = 0; i < k; i++) {
      const a = Math.PI / 4 + (i / k) * Math.PI * 2;
      const x = Math.cos(a) * R * 0.86, z = Math.sin(a) * R * 0.86;
      kit.cyl('steelDark', Math.max(0.045, R * 0.07), top, x, top / 2, z, 'y', 10);
      kit.box('concrete', 0.32, 0.12, 0.32, x, 0.06, z);
    }
  }

  /** Manhole on the front (+z) of a vertical shell. */
  function manhole(kit, R, y, m) {
    kit.cyl(m || 'vessel', 0.26, 0.24, 0, y, R + 0.08, 'z', 20);
    kit.cyl('steelDark', 0.32, 0.05, 0, y, R + 0.21, 'z', 20);
  }

  /** Top-mounted agitator drive (gearbox + vertical motor). */
  function agitatorDrive(kit, y, s) {
    const k = s || 1;
    kit.cyl('steelDark', 0.28 * k, 0.08, 0, y + 0.04, 0, 'y', 20);
    kit.box('motor', 0.42 * k, 0.32 * k, 0.42 * k, 0, y + 0.08 + 0.16 * k, 0);
    kit.cyl('motor', 0.2 * k, 0.55 * k, 0, y + 0.4 * k + 0.08 + 0.275 * k, 0, 'y', 20);
    kit.cyl('steelDark', 0.16 * k, 0.1 * k, 0, y + 0.95 * k + 0.13, 0, 'y', 16);
    kit.box('motor', 0.14 * k, 0.12 * k, 0.12 * k, 0.24 * k, y + 0.62 * k, 0);
  }

  /** Vertical vessel: shell + 2:1 heads (or cone bottom) on legs or skirt. */
  function verticalVessel(c, o) {
    const kit = new Kit();
    const W = o.W, H = o.H, R = W / 2;
    const hh = Math.min(R * 0.5, H * 0.22);
    const coneH = o.cone ? Math.min(R * 1.4, H * 0.35) : 0;
    const base = o.base;
    const y0 = base + (o.cone ? coneH : hh), y1 = base + H - hh;
    const m = o.mat || 'vessel';
    kit.cyl(m, R, y1 - y0, 0, (y0 + y1) / 2, 0, 'y', 36);
    kit.head(o.headMat || m, R, hh, 0, y1, 0, 'y', 1);
    if (o.cone) {
      kit.frustum(m, 0.08 * W + 0.06, R, coneH, 0, base + coneH / 2, 0, 'y', 36);
    } else {
      kit.head(o.headMat || m, R, hh, 0, y0, 0, 'y', -1);
    }
    // weld seams / girth rings
    kit.ring('steel', R + 0.004, 0.012, 0, y1, 0, 'y');
    kit.ring('steel', R + 0.004, 0.012, 0, y0, 0, 'y');
    let jacketAt = null;                     // {r, y0, y1} of the jacket: side nozzles in its height start on it
    if (o.jacket) {
      const jy0 = y0 + 0.05, jy1 = y0 + (y1 - y0) * 0.62;
      kit.cyl('jacket', R * 1.06 + 0.02, jy1 - jy0, 0, (jy0 + jy1) / 2, 0, 'y', 36);
      kit.ring('steel', R * 1.06 + 0.03, 0.02, 0, jy1, 0, 'y');
      jacketAt = { r: R * 1.06 + 0.02, y0: jy0, y1: jy1 };
    }
    if (o.skirt) {
      kit.cyl('skirt', R * 0.98, y0 - hh * 0.4, 0, (y0 - hh * 0.4) / 2, 0, 'y', 32);
      kit.cyl('concrete', R + 0.35, 0.3, 0, 0.15, 0, 'y', 32);
      kit.box('steelDark', 0.5, 0.6, 0.06, 0, 0.6, R * 0.98, null); // skirt access opening frame
    } else if (base > 0.05) {
      legs(kit, R, y0 + Math.min(0.25, (y1 - y0) * 0.1), o.legCount);
    }
    if (H > 1.6 && W > 0.7) manhole(kit, R, y0 + Math.min(0.9, (y1 - y0) * 0.35), m);
    const driveK = clamp(W / 1.8, c.sized ? 0.25 : 0.7, 1.4);
    if (o.agitator) agitatorDrive(kit, y1 + hh * 0.92, driveK);
    if (o.platforms) {
      const top = y1 + hh * 0.3;
      if (base + H > 5) {
        const step = 3.5;
        for (let y = top; y > base + 2.5; y -= step) platformRing(kit, R, y, 0.85, true);
        ladder(kit, R + 0.85, 0.15, top + 1.0);
      }
    } else if (base + H > 4.5 && !o.noTopPlatform) {
      // small top platform with ladder for tall vessels
      kit.box('grating', W * 0.7, 0.05, 0.9, 0, y1 + hh + 0.02, -R - 0.2);
      ladder(kit, R, 0.15, y1 + hh + 1.0);
    }
    if (o.insulated) kit.cyl('insul', R + 0.06, (y1 - y0) * 0.98, 0, (y0 + y1) / 2, 0, 'y', 36);
    // driveR: radius the agitator drive takes up in the middle of the top head (nozzles stay outside it)
    return { kit, W, H, D: W, base, R, driveR: o.agitator ? 0.31 * driveK : 0, jacketAt };
  }

  function vesselDims(c, fallbackW, fallbackH, kw, kh) {
    const d = c.dims;
    const W = clamp(d.dia || c.ww * (kw || SIZE), c.sized ? 0.12 : 0.35, 12);
    const H = clamp(d.height || c.hw * (kh || SIZE), c.sized ? 0.15 : 0.5, 60);
    return { W, H };
  }

  B.vvessel = c => {
    // shallow aspect or rotated: horizontal drum
    if (c.ww > c.hw * 1.35) return B.hdrum(c);
    const { W, H } = vesselDims(c);
    const small = H < 1.6;
    const id = c.def.id;
    return verticalVessel(c, {
      W, H, base: small ? 0.45 : clamp(H * 0.22, 0.7, 1.6), mat: /filter|centrifuge/.test(id) ? 'stainless' : 'vessel',
      jacket: id === 'vessel.jacketed' || (id === 'filter.anfd' && (c.item.props || {}).jacket !== false),
      agitator: id === 'mixer.agitator' || id === 'separator.centrifuge' || id === 'filter.anfd',
      noTopPlatform: small, insulated: c.insulated && settings.insulation,
    });
  };
  B.cone = c => {
    const { W, H } = vesselDims(c);
    const tall = c.def.id === 'silo';
    // a hopper stacked on the equipment it feeds has no legs: it sits on the nozzle valves (close-coupled)
    return verticalVessel(c, { W, H, cone: true, base: c.stacked ? 0.02 : tall ? 2.2 : clamp(H * 0.15, 0.8, 1.6), mat: tall ? 'tank' : 'vessel' });
  };
  B.column = c => {
    const d = c.dims;
    const W = clamp(d.dia || c.ww * SIZE * 1.1, c.sized ? 0.12 : 0.5, 8);
    const H = clamp(d.height || c.hw * SIZE * 1.6, c.sized ? 0.6 : 3, 80);
    const r = verticalVessel(c, { W, H, base: 2.0, skirt: true, platforms: true, mat: 'vessel', insulated: c.insulated && settings.insulation });
    // davit at top
    const THREE = T();
    const top = r.base + H + 0.4;
    r.kit.rod('struct', 0.04, new THREE.Vector3(W / 2 + 0.2, top - 1.2, 0), new THREE.Vector3(W / 2 + 0.2, top + 0.8, 0), 8);
    r.kit.rod('struct', 0.035, new THREE.Vector3(W / 2 + 0.2, top + 0.8, 0), new THREE.Vector3(W / 2 + 1.1, top + 0.8, 0), 8);
    return r;
  };
  B.reactor = c => {
    const { W, H } = vesselDims(c);
    const id = c.def.id;
    const r = verticalVessel(c, {
      W, H, base: clamp(H * 0.28, 1.0, 2.2), mat: id === 'reactor.bioreactor' ? 'stainless' : 'vessel', headMat: id === 'reactor.bioreactor' ? 'stainless' : null,
      jacket: id !== 'mixer.tank' && (c.item.props || {}).jacket !== false, agitator: true, noTopPlatform: true, legCount: W > 2 ? 4 : 3,
    });
    const R = W / 2, hh0 = Math.min(R * 0.5, H * 0.22), yb = r.base + hh0, yt = r.base + H - hh0;
    // limpet (half pipe) coil welded round the shell
    if ((c.item.props || {}).coil === 'limpet') {
      const pr = clamp(R * 0.05, 0.015, 0.06), rc = r.jacketAt ? r.jacketAt.r : R, top = r.jacketAt ? r.jacketAt.y1 : yb + (yt - yb) * 0.85;
      for (let y = yb + pr * 2; y < top; y += pr * 3.2) r.kit.ring('steel', rc + pr * 0.4, pr, 0, y, 0, 'y');
    }
    // body flange with clamps between head and shell
    if (id === 'reactor.glasslined') {
      const t = clamp(R * 0.05, 0.02, 0.08), n = Math.max(12, Math.round(R * 20));
      for (const s of [-1, 1]) r.kit.cyl('steel', R * 1.08, t, 0, yt + s * t * 0.55, 0, 'y', 36);
      for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; r.kit.cyl('steelDark', t * 0.45, t * 3.4, Math.cos(a) * R * 1.06, yt, Math.sin(a) * R * 1.06, 'y', 6); }
    }
    // operator platform at the top tangent line with ladder (behind)
    const topY = r.base + H - Math.min(R * 0.5, H * 0.22);
    if (r.base + H > 3.2) {
      const py = topY - 0.2;
      r.kit.box('grating', W + 1.6, 0.05, 1.2, 0, py, -R - 0.45);
      r.kit.box('struct', W + 1.6, 0.04, 0.04, 0, py + 1.05, -R - 1.03);
      r.kit.box('struct', 0.04, 0.04, 1.2, -(W + 1.6) / 2, py + 1.05, -R - 0.45);
      r.kit.box('struct', 0.04, 0.04, 1.2, (W + 1.6) / 2, py + 1.05, -R - 0.45);
      for (const sx of [-1, 1]) {
        r.kit.cyl('struct', 0.05, py, sx * (W + 1.5) / 2, py / 2, -R - 1.0, 'y', 8);
        r.kit.cyl('struct', 0.03, 1.05, sx * (W + 1.5) / 2, py + 0.52, -R - 1.03, 'y', 6);
      }
      ladder(r.kit, R + 0.8, 0.15, py + 1.0, -Math.PI / 2);
    }
    return r;
  };
  B.tank = c => {
    const d = c.dims;
    const id = c.def.id;
    const W = clamp(d.dia || c.ww * SIZE * 1.6, c.sized ? 0.3 : 1.2, 80);
    const H = clamp(d.height || c.hw * SIZE * 1.4, c.sized ? 0.3 : 1.0, 30);
    const R = W / 2;
    const kit = new Kit();
    const base = 0.3;
    kit.cyl('concrete', R + 0.35, base, 0, base / 2, 0, 'y', 40);
    const shellH = id === 'tank.coneroof' || id === 'tank.domeroof' || id === 'vessel.gasholder' ? H * 0.86 : H;
    const m = 'tank';
    kit.cyl(m, R, shellH, 0, base + shellH / 2, 0, 'y', 48);
    for (let y = base + 1.8; y < base + shellH - 0.3; y += 1.8) kit.ring('head', R + 0.004, 0.012, 0, y, 0, 'y');
    const top = base + shellH;
    if (id === 'tank.coneroof') kit.frustum(m, R + 0.03, 0.25, H - shellH, 0, top + (H - shellH) / 2, 0, 'y', 48);
    else if (id === 'tank.domeroof' || id === 'vessel.gasholder') kit.head(m, R + 0.02, H - shellH, 0, top, 0, 'y', 1);
    else if (id === 'tank.floatingroof') {
      kit.cyl('head', R - 0.08, 0.15, 0, top - 0.6, 0, 'y', 40);
      kit.ring('struct', R + 0.25, 0.04, 0, top - 0.25, 0, 'y');
    }
    // roof handrail and stair tower (straight ladder) on the back
    const hr = Math.max(0.3, R - 0.15), hy = top + (id === 'tank.coneroof' ? 0.95 : 1.0);
    kit.ring('struct', hr, 0.022, 0, hy, 0, 'y');
    kit.ring('struct', hr, 0.016, 0, hy - 0.5, 0, 'y');
    const np = Math.max(8, Math.round(hr * 3));
    for (let i = 0; i < np; i++) {
      const a = (i / np) * Math.PI * 2;
      kit.cyl('struct', 0.018, 1.0, Math.cos(a) * hr, hy - 0.5, Math.sin(a) * hr, 'y', 6);
    }
    ladder(kit, R, base, top + 1.0, -Math.PI / 2 - 0.5);
    manhole(kit, R, base + 0.75, m);
    return { kit, W, H: H + base - base, D: W, base, R };
  };
  B.clarifier = c => {
    const W = clamp(c.ww * SIZE * 1.6, 3, 60), H = clamp(c.hw * SIZE * 1.4, 1, 6);
    const kit = new Kit();
    kit.cyl('concrete', W / 2, H, 0, H / 2, 0, 'y', 48);
    kit.cyl('#5d7f8c', W / 2 - 0.15, 0.02, 0, H - 0.25, 0, 'y', 48);
    kit.box('struct', W, 0.2, 0.8, 0, H + 0.15, 0);
    kit.box('motor', 0.8, 0.6, 0.8, 0, H + 0.55, 0);
    return { kit, W, H, D: W, base: 0 };
  };
  B.sphere = c => {
    const W = clamp(c.dims.dia || c.ww * SIZE * 1.4, c.sized ? 0.3 : 1, 30);
    const R = W / 2, cy = R + Math.max(1.2, R * 0.6);
    const kit = new Kit();
    kit.sphere('vessel', R, R, R, 0, cy, 0, 40);
    const n = Math.max(4, Math.round(W * 1.2));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      kit.cyl('steelDark', Math.max(0.06, R * 0.05), cy, Math.cos(a) * R * 0.98, cy / 2, Math.sin(a) * R * 0.98, 'y', 10);
      kit.box('concrete', 0.4, 0.15, 0.4, Math.cos(a) * R * 0.98, 0.075, Math.sin(a) * R * 0.98);
    }
    kit.ring('steel', R + 0.005, 0.03, 0, cy, 0, 'y');
    return { kit, W, H: W, D: W, base: cy - R };
  };
  B.gascyl = c => {
    const kit = new Kit();
    const W = 0.24, H = clamp(c.hw * SIZE, 0.9, 1.7);
    kit.cyl('#3f6b9e', W / 2, H - 0.12, 0, (H - 0.12) / 2 + 0.02, 0, 'y', 18);
    kit.head('#3f6b9e', W / 2, 0.1, 0, H - 0.1, 0, 'y', 1);
    kit.cyl('brass', 0.03, 0.1, 0, H + 0.03, 0, 'y', 10);
    kit.box('steelDark', 0.4, 0.04, 0.4, 0, 0.02, 0);
    return { kit, W, H, D: W, base: 0.02 };
  };
  B.ibc = c => {
    const kit = new Kit();
    const s = 1.1;
    kit.box('#f2f2ee', s * 0.95, s * 0.85, s * 0.95, 0, 0.15 + s * 0.45, 0);
    kit.box('#b9a16a', s, 0.15, s, 0, 0.075, 0);
    for (const x of [-1, 1]) for (const z of [-1, 1]) kit.cyl('steel', 0.015, s, x * s / 2, 0.15 + s / 2, z * s / 2, 'y', 5);
    for (const y of [0.4, 0.75, 1.1]) kit.box('steel', s + 0.02, 0.02, s + 0.02, 0, y, 0);
    return { kit, W: s, H: s, D: s, base: 0.15 };
  };

  /** Horizontal drum on two saddles; long axis along x (or upright when drawn upright). */
  B.hdrum = c => {
    if (c.hw > c.ww * 1.35) return B.vvessel(Object.assign({}, c, { ww: c.ww, hw: c.hw }));
    const d = c.dims;
    const L = clamp(d.length || c.ww * SIZE * 1.15, c.sized ? 0.3 : 1, 40);
    const D = clamp(d.dia || c.hw * SIZE * 1.15, c.sized ? 0.15 : 0.4, 8);
    const R = D / 2, hh = R * 0.5;
    const base = clamp(0.8 + R * 0.25, 0.8, 1.8);
    const cy = base + R;
    const kit = new Kit();
    const m = c.def.id === 'separator.decanter' ? 'stainless' : 'vessel';
    const shell = L - 2 * hh;
    kit.cyl(m, R, shell, 0, cy, 0, 'x', 36);
    kit.head(m, R, hh, shell / 2, cy, 0, 'x', 1);
    kit.head(m, R, hh, -shell / 2, cy, 0, 'x', -1);
    for (const sx of [-1, 1]) {
      const x = sx * shell * 0.32;
      kit.box('steelDark', 0.22, cy - R * 0.4, D * 0.82, x, (cy - R * 0.4) / 2, 0);
      kit.box('steelDark', 0.36, 0.05, D * 0.9, x, cy - R * 0.4, 0);
      kit.box('concrete', 0.6, 0.3, D + 0.2, x, 0.15, 0);
      kit.ring('steel', R + 0.004, 0.01, x, cy, 0, 'x');
    }
    const boot = (c.ports || []).find(p => p.id === 'boot');
    if (boot) {
      const bx = (boot.dx / (c.ww / 2)) * (L / 2);
      kit.cyl(m, R * 0.32, R * 0.9, bx, cy - R - R * 0.35, 0, 'y', 20);
      kit.head(m, R * 0.32, R * 0.16, bx, cy - R - R * 0.8, 0, 'y', -1);
    }
    if (c.insulated && settings.insulation) kit.cyl('insul', R + 0.06, shell * 0.98, 0, cy, 0, 'x', 36);
    return { kit, W: L, H: D, D, base, R };
  };

  /** Shell-and-tube exchanger: shell, channel head with flanges, rear head, saddles. Channel at -x canonically. */
  B.shelltube = c => {
    if (c.hw > c.ww * 1.35) {
      const r = B.vvessel(Object.assign({}, c));
      return r;
    }
    const L = clamp(c.dims.length || c.ww * SIZE * 1.9, 1.2, 14);
    const D = clamp(c.dims.dia || Math.min(c.hw * SIZE * 1.6, L * 0.4), 0.3, 3);
    const R = D / 2;
    const base = 0.6;
    const cy = base + R;
    const kit = new Kit();
    const kettle = c.def.id === 'hx.kettle';
    const ch = Math.min(0.6, L * 0.12);
    kit.cyl('channel', R * 0.98, ch, -L / 2 + ch / 2, cy, 0, 'x', 32);
    kit.head('channel', R * 0.98, R * 0.35, -L / 2, cy, 0, 'x', -1);
    kit.cyl('steelDark', R * 1.12, 0.06, -L / 2 + ch, cy, 0, 'x', 32);
    kit.cyl('steelDark', R * 1.12, 0.06, -L / 2 + ch + 0.07, cy, 0, 'x', 32);
    const sx0 = -L / 2 + ch + 0.1, sx1 = L / 2 - R * 0.4;
    if (kettle) {
      const Rk = R * 1.6;
      kit.cyl('hx', R, (sx1 - sx0) * 0.25, sx0 + (sx1 - sx0) * 0.125, cy, 0, 'x', 32);
      kit.frustum('hx', R, Rk, R * 0.8, sx0 + (sx1 - sx0) * 0.25 + R * 0.4, cy + (Rk - R) * 0.0, 0, 'x', 32);
      kit.cyl('hx', Rk, (sx1 - sx0) * 0.75 - R * 0.8, sx0 + (sx1 - sx0) * 0.25 + R * 0.8 + ((sx1 - sx0) * 0.75 - R * 0.8) / 2, cy, 0, 'x', 32);
      kit.head('hx', Rk, Rk * 0.4, sx1, cy, 0, 'x', 1);
    } else {
      kit.cyl('hx', R, sx1 - sx0, (sx0 + sx1) / 2, cy, 0, 'x', 32);
      kit.cyl('steelDark', R * 1.12, 0.06, sx1, cy, 0, 'x', 32);
      kit.head('hx', R, R * 0.4, sx1 + 0.03, cy, 0, 'x', 1);
    }
    for (const t of [0.2, 0.78]) {
      const x = sx0 + (sx1 - sx0) * t;
      const top = cy - R * 0.5;
      kit.box('steelDark', 0.2, top, D * 0.85, x, top / 2, 0);
      kit.box('concrete', 0.5, 0.25, D + 0.25, x, 0.125, 0);
    }
    if (c.insulated && settings.insulation) kit.cyl('insul', R + 0.05, (sx1 - sx0) * 0.95, (sx0 + sx1) / 2, cy, 0, 'x', 32);
    const mirror = c.ports.some(p => /^tube(in|out)$/i.test(p.id)) && avgX(c.ports.filter(p => /^tube/i.test(p.id))) > 0;
    return { kit, W: L, H: D, D, base, R, mirror };
  };
  function avgX(ports) { return ports.length ? ports.reduce((s, p) => s + p.dx, 0) / ports.length : 0; }

  B.hairpin = c => {
    const L = clamp(c.ww * SIZE * 1.9, 1.2, 12);
    const D = clamp(c.hw * SIZE * 0.6, 0.15, 0.6);
    const kit = new Kit();
    const cy = 0.8;
    const hair = c.def.id === 'hx.hairpin';
    const zs = hair ? [-D * 0.7, D * 0.7] : [0];
    for (const z of zs) {
      kit.cyl('hx', D / 2, L, 0, cy, z, 'x', 24);
      kit.cyl('steelDark', D * 0.62, 0.05, -L / 2, cy, z, 'x', 24);
      kit.cyl('steelDark', D * 0.62, 0.05, L / 2, cy, z, 'x', 24);
    }
    if (hair) kit.add(G.torus(D * 0.7, D / 2, Math.PI, 16), mat('hx'), new (T().Vector3)(L / 2, cy, 0), new (T().Quaternion)().setFromAxisAngle(new (T().Vector3)(1, 0, 0), Math.PI / 2).multiply(new (T().Quaternion)().setFromAxisAngle(new (T().Vector3)(0, 0, 1), -Math.PI / 2)));
    for (const t of [-0.35, 0.35]) {
      kit.box('steelDark', 0.12, cy - D / 2, D * 2.2, t * L, (cy - D / 2) / 2, 0);
      kit.box('concrete', 0.4, 0.2, D * 2.5, t * L, 0.1, 0);
    }
    return { kit, W: L, H: D, D: hair ? D * 2.4 : D, base: cy - D / 2 };
  };

  B.plate = c => {
    const s = clamp(Math.max(c.ww, c.hw) * SIZE * 1.6, 0.8, 4);
    const H = s * 1.15, L = s * 1.1, D = s * 0.55;
    const kit = new Kit();
    const base = 0.15;
    pad(kit, L + 0.5, D + 0.4, base);
    kit.box('channel', 0.14, H, D, -L / 2 + 0.07, base + H / 2, 0);
    kit.box('channel', 0.1, H * 0.92, D * 0.95, L / 2 - 0.05, base + H * 0.46, 0);
    kit.box('stainless', L * 0.55, H * 0.82, D * 0.82, -L / 2 + 0.14 + L * 0.3, base + H * 0.46, 0);
    for (let i = 0; i < 10; i++) kit.box('steel', 0.008, H * 0.83, D * 0.83, -L / 2 + 0.16 + (i / 9) * L * 0.55, base + H * 0.46, 0);
    kit.cyl('steelDark', 0.04, L, 0, base + H - 0.04, 0, 'x', 10);
    kit.cyl('steelDark', 0.04, L, 0, base + 0.12, 0, 'x', 10);
    kit.box('steelDark', 0.08, H, 0.08, L / 2, base + H / 2, 0);
    return { kit, W: L, H, D, base };
  };

  B.aircooler = c => {
    const L = clamp(c.ww * SIZE * 3.5, 3, 18), Wd = clamp(L * 0.45, 2, 6);
    const elev = 3.5;
    const kit = new Kit();
    kit.box('hx', L, 0.35, Wd, 0, elev + 0.6, 0);
    kit.box('channel', 0.35, 0.5, Wd, -L / 2 - 0.17, elev + 0.6, 0);
    kit.box('channel', 0.35, 0.5, Wd, L / 2 + 0.17, elev + 0.6, 0);
    kit.box('steel', L, 0.6, Wd, 0, elev, 0);
    const nf = Math.max(1, Math.round(L / 3.5));
    for (let i = 0; i < nf; i++) {
      const x = -L / 2 + (i + 0.5) * (L / nf);
      kit.cyl('steelDark', Math.min(Wd, L / nf) * 0.42, 0.5, x, elev - 0.5, 0, 'y', 28);
      kit.box('motor', 0.3, 0.5, 0.3, x, elev - 1.0, 0);
    }
    for (const x of [-L / 2, L / 2]) for (const z of [-Wd / 2, Wd / 2]) kit.box('struct', 0.16, elev, 0.16, x, elev / 2, z);
    return { kit, W: L, H: 1.2, D: Wd, base: elev };
  };

  B.ctower = c => {
    const s = clamp(c.ww * SIZE * 4, 3, 20);
    const H = s * 0.9;
    const kit = new Kit();
    kit.box('concrete', s + 0.6, 0.8, s + 0.6, 0, 0.4, 0);
    kit.box('#a9b6bd', s, H, s, 0, 0.8 + H / 2, 0);
    for (let y = 1.4; y < H * 0.4; y += 0.35) kit.box('steel', s + 0.02, 0.05, s + 0.02, 0, y, 0);
    kit.frustum('#7f909a', s * 0.36, s * 0.3, s * 0.35, 0, 0.8 + H + s * 0.175, 0, 'y', 32);
    kit.box('struct', s + 0.04, 0.04, s + 0.04, 0, 0.8 + H + 1.0, 0);
    return { kit, W: s, H, D: s, base: 0.8 };
  };

  B.furnace = c => {
    const W = clamp(c.ww * SIZE * 3, 2, 14), H = clamp(c.hw * SIZE * 3, 3, 30), D = W * 0.7;
    const kit = new Kit();
    pad(kit, W + 0.8, D + 0.8, 0.3);
    kit.box('refractory', W, H * 0.6, D, 0, 0.3 + 1.2 + H * 0.3, 0);
    for (const x of [-W / 2 + 0.2, W / 2 - 0.2]) for (const z of [-D / 2 + 0.2, D / 2 - 0.2]) kit.box('steelDark', 0.2, 1.2, 0.2, x, 0.3 + 0.6, z);
    kit.frustum('refractory', W * 0.45, W * 0.2, H * 0.15, 0, 0.3 + 1.2 + H * 0.6 + H * 0.075, 0, 'y', 4);
    kit.box('steel', W * 0.4, H * 0.18, D * 0.5, 0, 0.3 + 1.2 + H * 0.75 + H * 0.09 - H * 0.075, 0);
    kit.cyl('steelDark', W * 0.12, H * 0.5, 0, 0.3 + 1.2 + H * 0.84 + H * 0.25, 0, 'y', 20);
    return { kit, W, H: H * 0.6, D, base: 1.5 };
  };
  B.boiler = c => {
    const L = clamp(c.ww * SIZE * 3, 2.5, 12), D = clamp(c.hw * SIZE * 1.4, 1.2, 4);
    const kit = new Kit();
    const cy = 0.4 + D / 2;
    pad(kit, L + 0.6, D + 0.6, 0.3);
    kit.cyl('#b33b2c', D / 2, L, 0, cy, 0, 'x', 32);
    kit.cyl('steelDark', D / 2 * 1.04, 0.1, -L / 2, cy, 0, 'x', 32);
    kit.cyl('steelDark', D / 2 * 1.04, 0.1, L / 2, cy, 0, 'x', 32);
    kit.box('steelDark', 0.8, 0.8, 0.8, -L / 2 - 0.4, cy, 0);
    kit.cyl('steelDark', D * 0.15, D * 2.2, L / 2 - D * 0.3, cy + D / 2 + D * 1.1, 0, 'y', 20);
    return { kit, W: L, H: D, D, base: 0.4 };
  };

  /** Horizontal pump set: plinth, baseplate, casing, bearing frame, coupling guard, motor. Suction at -x. */
  function pumpSet(c, o) {
    const s = clamp(Math.sqrt((c.item.scale || 1)) * (o.size || 1), 0.7, 2.2);
    const kit = new Kit();
    const plinth = 0.2, plate = 0.08;
    const L = 1.75 * s, Wd = 0.55 * s;
    const x0 = -L / 2;
    const shaftY = plinth + plate + 0.3 * s;
    kit.box('concrete', L + 0.3, plinth, Wd + 0.3, 0, plinth / 2, 0);
    kit.box('steelDark', L, plate, Wd, 0, plinth + plate / 2, 0);
    const casX = x0 + 0.3 * s;
    let disch;
    if (o.casing === 'volute') {
      const r = 0.26 * s;
      kit.cyl('pump', r, 0.22 * s, casX, shaftY, 0, 'x', 28);
      kit.cyl('pump', r * 0.42, 0.18 * s, casX - 0.2 * s, shaftY, 0, 'x', 20);       // suction nozzle
      kit.cyl('steelDark', r * 0.62, 0.035, casX - 0.29 * s, shaftY, 0, 'x', 20);    // suction flange
      kit.box('pump', 0.16 * s, r * 1.1, 0.16 * s, casX, shaftY + r * 0.75, r * 0.45);  // volute discharge throat
      kit.cyl('pump', r * 0.36, r * 0.5, casX, shaftY + r + 0.08 * s, r * 0.45 * 0, 'y', 18);
      kit.box('steelDark', 0.1 * s, shaftY - plinth - plate, 0.4 * s, casX, (shaftY + plinth + plate) / 2 - 0.05, 0);
      disch = { pos: [casX, shaftY + r + 0.08 * s + r * 0.25 + 0.04, 0], dir: [0, 1, 0] };
    } else if (o.casing === 'pd') {
      kit.cyl('pump', 0.18 * s, 0.5 * s, casX + 0.05 * s, shaftY, 0, 'x', 24);
      kit.box('pump', 0.34 * s, 0.26 * s, 0.3 * s, casX + 0.05 * s, shaftY - 0.08 * s, 0);
      kit.cyl('pump', 0.07 * s, 0.22 * s, casX - 0.27 * s, shaftY, 0, 'x', 16);
      kit.cyl('pump', 0.07 * s, 0.18 * s, casX + 0.05 * s, shaftY + 0.22 * s, 0, 'y', 16);
      disch = { pos: [casX + 0.05 * s, shaftY + 0.31 * s + 0.03, 0], dir: [0, 1, 0] };
    } else { // reciprocating / diaphragm head
      kit.box('pump', 0.36 * s, 0.34 * s, 0.38 * s, casX + 0.05 * s, shaftY + 0.02 * s, 0);
      kit.cyl('steel', 0.13 * s, 0.16 * s, casX + 0.05 * s, shaftY + 0.02 * s, 0.27 * s, 'z', 20);
      kit.cyl('pump', 0.06 * s, 0.22 * s, casX - 0.24 * s, shaftY, 0, 'x', 14);
      kit.cyl('pump', 0.06 * s, 0.2 * s, casX + 0.05 * s, shaftY + 0.28 * s, 0, 'y', 14);
      disch = { pos: [casX + 0.05 * s, shaftY + 0.38 * s + 0.03, 0], dir: [0, 1, 0] };
    }
    // bearing frame + coupling guard + motor
    const bx0 = casX + 0.15 * s, bx1 = x0 + 0.85 * s;
    kit.cyl('pump', 0.1 * s, bx1 - bx0, (bx0 + bx1) / 2, shaftY, 0, 'x', 16);
    kit.box('guard', 0.22 * s, 0.24 * s, 0.24 * s, bx1 + 0.11 * s, shaftY, 0);
    const mx0 = bx1 + 0.22 * s, mx1 = x0 + L - 0.08 * s;
    const mr = 0.19 * s;
    kit.cyl('motor', mr, mx1 - mx0 - 0.08 * s, (mx0 + mx1 - 0.08 * s) / 2, shaftY, 0, 'x', 24);
    for (let i = 1; i < 6; i++) kit.ring('motor', mr + 0.004, 0.012 * s, mx0 + (i / 6) * (mx1 - mx0 - 0.08 * s), shaftY, 0, 'x');
    kit.cyl('steelDark', mr * 0.95, 0.1 * s, mx1 - 0.05 * s, shaftY, 0, 'x', 24);   // fan cowl
    kit.box('motor', 0.14 * s, 0.1 * s, 0.14 * s, (mx0 + mx1) / 2, shaftY + mr + 0.04 * s, 0);  // terminal box
    kit.box('motor', (mx1 - mx0) * 0.7, shaftY - mr - plinth - plate + 0.02, mr * 1.6, (mx0 + mx1) / 2, (shaftY - mr + plinth + plate) / 2, 0);
    const suction = { pos: [casX - 0.31 * s, shaftY, 0], dir: [-1, 0, 0] };
    const motorPos = [(mx0 + mx1) / 2, shaftY + mr + 0.1 * s, 0];
    const mirror = c.ports.length ? (c.ports.find(p => isSuctionPort(p, c)) || c.ports[0]).dx > 0.5 : false;
    return {
      kit, W: L, H: shaftY + 0.3 * s, D: Wd, base: 0, mirror, motorPos,
      nozzle(p) {
        if (isSuctionPort(p, c)) return suction;
        if (isDischargePort(p, c)) return disch;
        return null;
      },
    };
  }
  function isSuctionPort(p, c) {
    if (/^(in|suction|inlet)$/i.test(p.id)) return true;
    const proc = c.ports.filter(q => q.kind !== 'signal');
    return !proc.some(q => /^(in|suction|inlet)$/i.test(q.id)) && proc[0] === p;
  }
  function isDischargePort(p, c) {
    if (/^(out|discharge|outlet)$/i.test(p.id)) return true;
    const proc = c.ports.filter(q => q.kind !== 'signal');
    return !proc.some(q => /^(out|discharge|outlet)$/i.test(q.id)) && proc[1] === p;
  }

  B.pump = c => pumpSet(c, { casing: 'volute' });
  B.pumppd = c => pumpSet(c, { casing: 'pd' });
  B.pumprecip = c => pumpSet(c, { casing: 'recip', size: 0.9 });
  B.pumpv = c => {
    const s = clamp(Math.sqrt(c.item.scale || 1), 0.7, 2);
    const kit = new Kit();
    const cy = 0.35 * s;
    kit.box('concrete', 0.7 * s, 0.12, 0.7 * s, 0, 0.06, 0);
    kit.cyl('pump', 0.2 * s, 0.3 * s, 0, cy, 0, 'y', 24);
    kit.cyl('pump', 0.08 * s, 0.7 * s, 0, cy, 0, 'x', 16);
    kit.cyl('steelDark', 0.13 * s, 0.03, -0.35 * s, cy, 0, 'x', 16);
    kit.cyl('steelDark', 0.13 * s, 0.03, 0.35 * s, cy, 0, 'x', 16);
    kit.cyl('pump', 0.12 * s, 0.25 * s, 0, cy + 0.27 * s, 0, 'y', 16);
    kit.box('guard', 0.2 * s, 0.14 * s, 0.2 * s, 0, cy + 0.46 * s, 0);
    kit.cyl('motor', 0.18 * s, 0.5 * s, 0, cy + 0.78 * s, 0, 'y', 24);
    kit.cyl('steelDark', 0.17 * s, 0.08 * s, 0, cy + 1.07 * s, 0, 'y', 24);
    return {
      kit, W: 0.8 * s, H: 1.2 * s, D: 0.5 * s, base: 0, motorPos: [0, cy + 1.1 * s, 0],
      nozzle(p) {
        if (p.dir === 'W') return { pos: [-0.37 * s, cy, 0], dir: [-1, 0, 0] };
        if (p.dir === 'E') return { pos: [0.37 * s, cy, 0], dir: [1, 0, 0] };
        return null;
      },
    };
  };
  B.pumpsub = c => {
    const kit = new Kit();
    kit.cyl('concrete', 0.6, 0.1, 0, 0.05, 0, 'y', 24);
    kit.cyl('pump', 0.16, 0.7, 0, 0.45, 0, 'y', 20);
    kit.cyl('motor', 0.14, 0.15, 0, 0.88, 0, 'y', 20);
    return { kit, W: 0.35, H: 1.0, D: 0.35, base: 0.1, nozzle: p => (p.dir === 'N' ? { pos: [0, 1.0, 0], dir: [0, 1, 0] } : null) };
  };
  B.ejector = c => {
    const L = clamp(c.ww * SIZE * 1.6, 0.8, 4);
    const kit = new Kit();
    const cy = 1.0, r = 0.09;
    kit.frustum('stainless', r * 1.3, r * 0.6, L * 0.3, -L * 0.3, cy, 0, 'x', 20);
    kit.cyl('stainless', r * 0.6, L * 0.2, -L * 0.05, cy, 0, 'x', 16);
    kit.frustum('stainless', r * 0.6, r * 1.4, L * 0.5, L * 0.25, cy, 0, 'x', 20);
    kit.cyl('stainless', r * 0.9, 0.25, -L * 0.25, cy + 0.15, 0, 'y', 16);
    for (const x of [-0.3, 0.3]) kit.box('steelDark', 0.06, cy, 0.06, x * L, cy / 2, 0);
    return { kit, W: L, H: 2 * r * 1.4, D: 0.3, base: cy - r * 1.4 };
  };
  B.compressor = c => {
    const s = clamp(Math.sqrt(c.item.scale || 1) * clamp(c.ww / 60, 0.8, 1.6), 0.8, 2.5);
    const kit = new Kit();
    const L = 3.0 * s, Wd = 1.2 * s, base = 0.35;
    kit.box('concrete', L + 0.4, base, Wd + 0.4, 0, base / 2, 0);
    kit.box('steelDark', L, 0.12, Wd, 0, base + 0.06, 0);
    const cy = base + 0.12 + 0.55 * s;
    const id = c.def.id;
    if (/screw|rotary|liquidring/.test(id)) {
      kit.box('#6c8aa6', L * 0.45, 0.9 * s, Wd * 0.85, -L * 0.22, base + 0.12 + 0.45 * s, 0);
      kit.box('#58748f', L * 0.45, 0.06, Wd * 0.87, -L * 0.22, base + 0.12 + 0.9 * s, 0);
    } else {
      kit.cyl('#6c8aa6', 0.48 * s, L * 0.38, -L * 0.24, cy, 0, 'x', 28);
      kit.frustum('#6c8aa6', 0.48 * s, 0.3 * s, 0.3 * s, -L * 0.48, cy, 0, 'x', 28);
      kit.cyl('steelDark', 0.52 * s, 0.06, -L * 0.05, cy, 0, 'x', 28);
    }
    kit.box('guard', 0.3 * s, 0.4 * s, 0.4 * s, L * 0.0 + 0.05, cy, 0);
    kit.cyl('motor', 0.42 * s, L * 0.4, L * 0.28, cy, 0, 'x', 28);
    kit.box('motor', 0.3 * s, 0.22 * s, 0.3 * s, L * 0.28, cy + 0.5 * s, 0);
    if (id === 'comp.turbinedriven') kit.box('#7b6b5b', L * 0.3, 0.9 * s, Wd * 0.8, L * 0.28, cy, 0);
    return { kit, W: L, H: cy + 0.6 * s - base, D: Wd, base, motorPos: [L * 0.28, cy + 0.5 * s, 0], mirror: (c.ports.find(p => /in/i.test(p.id)) || { dx: 0 }).dx > 0.5 };
  };
  B.comprecip = c => {
    const s = clamp(Math.sqrt(c.item.scale || 1), 0.8, 2);
    const kit = new Kit();
    const base = 0.35, L = 3.0 * s, Wd = 1.6 * s;
    kit.box('concrete', L + 0.4, base, Wd + 0.4, 0, base / 2, 0);
    kit.box('#6c8aa6', L * 0.45, 0.8 * s, 0.8 * s, -L * 0.2, base + 0.4 * s, 0);
    for (const z of [-1, 1]) {
      kit.cyl('#58748f', 0.3 * s, 0.6 * s, -L * 0.2, base + 0.55 * s, z * 0.7 * s, 'z', 24);
      kit.cyl('steelDark', 0.34 * s, 0.08, -L * 0.2, base + 0.55 * s, z * 1.0 * s, 'z', 24);
    }
    kit.box('guard', 0.3 * s, 0.4 * s, 0.4 * s, L * 0.07, base + 0.45 * s, 0);
    kit.cyl('motor', 0.4 * s, L * 0.36, L * 0.3, base + 0.45 * s, 0, 'x', 28);
    return { kit, W: L, H: 1.1 * s, D: Wd, base, motorPos: [L * 0.3, base + 0.9 * s, 0] };
  };
  B.fan = c => {
    const s = clamp(Math.sqrt(c.item.scale || 1) * 1.1, 0.8, 2.5);
    const kit = new Kit();
    const base = 0.2, r = 0.55 * s, cy = base + 0.12 + r;
    kit.box('concrete', 2.4 * s, base, 1.1 * s, 0, base / 2, 0);
    if (c.def.id === 'fan.axial') {
      kit.cyl('#6c8aa6', r * 0.8, 1.2 * s, -0.3 * s, cy, 0, 'x', 28);
      kit.cyl('steelDark', r * 0.9, 0.06, -0.9 * s, cy, 0, 'x', 28);
    } else {
      kit.cyl('#6c8aa6', r, 0.45 * s, -0.4 * s, cy, 0, 'z', 28);
      kit.box('#6c8aa6', 0.5 * s, r, 0.45 * s, -0.4 * s + r * 0.55, cy + r * 0.5, 0);
      kit.cyl('#6c8aa6', r * 0.4, 0.3 * s, -0.4 * s, cy, 0.3 * s, 'z', 20);
    }
    kit.cyl('motor', 0.25 * s, 0.7 * s, 0.6 * s, cy - r * 0.3, 0, 'x', 24);
    kit.box('steelDark', 0.7 * s, cy - r * 0.3 - base - 0.2 * s, 0.4 * s, 0.6 * s, (cy - r * 0.3 + base) / 2 - 0.1 * s, 0);
    return { kit, W: 2.2 * s, H: 2 * r + 0.12, D: 0.9 * s, base, motorPos: [0.6 * s, cy, 0] };
  };
  B.motor = c => {
    const s = clamp(Math.sqrt(c.item.scale || 1), 0.7, 2);
    const kit = new Kit();
    const cy = 0.2 + 0.28 * s;
    kit.box('concrete', 1.0 * s, 0.2, 0.6 * s, 0, 0.1, 0);
    kit.cyl('motor', 0.22 * s, 0.65 * s, 0, cy, 0, 'x', 24);
    for (let i = 1; i < 5; i++) kit.ring('motor', 0.224 * s, 0.012 * s, -0.32 * s + i * 0.13 * s, cy, 0, 'x');
    kit.cyl('steelDark', 0.21 * s, 0.1 * s, 0.37 * s, cy, 0, 'x', 24);
    kit.cyl('steel', 0.035 * s, 0.15 * s, -0.4 * s, cy, 0, 'x', 10);
    kit.box('motor', 0.16 * s, 0.12 * s, 0.16 * s, 0, cy + 0.26 * s, 0);
    kit.box('motor', 0.5 * s, cy - 0.2 * s - 0.2, 0.36 * s, 0, (cy - 0.2 * s + 0.2) / 2, 0);
    return { kit, W: 0.9 * s, H: 0.6 * s, D: 0.5 * s, base: 0.2, motorPos: [0, cy + 0.3 * s, 0] };
  };
  B.driver = c => {
    const kit = new Kit();
    const s = clamp(Math.sqrt(c.item.scale || 1), 0.7, 2);
    kit.box('concrete', 1.6 * s, 0.25, 1.0 * s, 0, 0.125, 0);
    const col = c.def.id === 'driver.gearbox' ? 'guard' : '#6f7d8c';
    kit.box(col, 1.1 * s, 0.8 * s, 0.75 * s, 0, 0.25 + 0.4 * s, 0);
    kit.cyl('steelDark', 0.06 * s, 0.3 * s, -0.7 * s, 0.25 + 0.4 * s, 0, 'x', 10);
    if (c.def.id === 'driver.engine') kit.cyl('steelDark', 0.08 * s, 0.6 * s, 0.3 * s, 0.25 + 1.1 * s, 0, 'y', 12);
    return { kit, W: 1.2 * s, H: 0.8 * s, D: 0.75 * s, base: 0.25 };
  };
  B.drum = c => {
    const L = clamp(c.ww * SIZE * 2.2, 2, 30), D = clamp(c.hw * SIZE * 1.6, 0.6, 5);
    const kit = new Kit();
    const cy = 0.6 + D / 2 + 0.3;
    kit.cyl('#8c8f73', D / 2, L, 0, cy, 0, 'x', 32);
    for (const t of [-0.32, 0.32]) {
      kit.ring('steelDark', D / 2 + 0.06, 0.07, t * L, cy, 0, 'x');
      kit.box('concrete', 0.6, cy - D / 2, D * 0.9, t * L, (cy - D / 2) / 2, 0);
    }
    kit.ring('guard', D / 2 + 0.12, 0.05, 0.05 * L, cy, 0, 'x');
    kit.box('motor', 0.7, 0.6, 0.5, 0.05 * L, 0.5, D / 2 + 0.5);
    kit.box('steelDark', 0.6, 1.1 * D, D * 1.1, -L / 2 - 0.3, cy, 0);
    return { kit, W: L, H: D, D: D + 0.8, base: cy - D / 2 };
  };
  B.press = c => {
    const L = clamp(c.ww * SIZE * 2.4, 2, 12), H = 1.4, D = 1.2;
    const kit = new Kit();
    const base = 0.9;
    kit.box('channel', 0.3, H, D, -L / 2 + 0.15, base + H / 2, 0);
    kit.box('channel', 0.3, H, D, L / 2 - 0.15, base + H / 2, 0);
    kit.box('#9aa7b1', L * 0.6, H * 0.85, D * 0.85, -L * 0.1, base + H / 2, 0);
    for (const z of [-D / 2, D / 2]) kit.cyl('steelDark', 0.06, L, 0, base + H - 0.1, z, 'x', 10);
    for (const x of [-L / 2 + 0.15, L / 2 - 0.15]) for (const z of [-D / 2 + 0.1, D / 2 - 0.1]) kit.box('steelDark', 0.12, base, 0.12, x, base / 2, z);
    return { kit, W: L, H, D, base };
  };
  B.truck = c => {
    const kit = new Kit();
    const L = 8, D = 2.4;
    kit.box('steelDark', L, 0.3, 1.0, 0, 0.9, 0);
    kit.box('cab', 1.8, 2.0, D, L / 2 - 0.9, 1.9, 0);
    kit.box('glass', 0.05, 0.8, D * 0.85, L / 2, 2.4, 0);
    kit.cyl('stainless', 1.05, L - 2.4, -0.9, 2.15, 0, 'x', 32);
    kit.head('stainless', 1.05, 0.35, -0.9 - (L - 2.4) / 2, 2.15, 0, 'x', -1);
    kit.head('stainless', 1.05, 0.35, -0.9 + (L - 2.4) / 2, 2.15, 0, 'x', 1);
    for (const x of [L / 2 - 1.2, -L / 2 + 1.5, -L / 2 + 0.5]) for (const z of [-1, 1]) kit.cyl('rubber', 0.5, 0.35, x, 0.5, z * 1.0, 'z', 20);
    return { kit, W: L, H: 3.2, D, base: 0 };
  };
  B.conveyor = c => {
    const vertical = c.def.id === 'conveyor.bucket';
    const kit = new Kit();
    if (vertical) {
      const H = clamp(c.hw * SIZE * 3, 4, 40);
      kit.box('#8c8f73', 0.8, H, 0.5, 0, H / 2 + 0.2, 0);
      kit.box('concrete', 1.2, 0.2, 0.9, 0, 0.1, 0);
      kit.box('motor', 0.5, 0.4, 0.5, 0.5, H + 0.1, 0);
      return { kit, W: 0.8, H, D: 0.5, base: 0.2 };
    }
    const L = clamp(c.ww * SIZE * 3, 3, 60);
    kit.box('#8c8f73', L, 0.25, 0.9, 0, 1.0, 0);
    kit.box('rubber', L, 0.03, 0.7, 0, 1.14, 0);
    for (let x = -L / 2 + 0.3; x <= L / 2 - 0.3; x += 2.5) for (const z of [-0.4, 0.4]) kit.box('steelDark', 0.08, 0.9, 0.08, x, 0.45, z);
    kit.box('motor', 0.5, 0.4, 0.4, L / 2 - 0.3, 1.0, 0.7);
    return { kit, W: L, H: 0.3, D: 0.9, base: 0.85 };
  };
  B.inlinecyl = c => {
    const L = clamp(c.ww * SIZE * 1.6, 0.6, 6), D = clamp(c.hw * SIZE * 2, 0.2, 1.6);
    const kit = new Kit();
    const cy = Math.max(0.9, D / 2 + 0.5);
    kit.cyl(c.def.id === 'mixer.static' ? 'stainless' : 'vessel', D / 2, L, 0, cy, 0, 'x', 28);
    kit.cyl('steelDark', D / 2 * 1.15, 0.05, -L / 2, cy, 0, 'x', 28);
    kit.cyl('steelDark', D / 2 * 1.15, 0.05, L / 2, cy, 0, 'x', 28);
    for (const x of [-0.3, 0.3]) kit.box('steelDark', 0.1, cy - D / 2, 0.1, x * L, (cy - D / 2) / 2, 0);
    return { kit, W: L, H: D, D, base: cy - D / 2 };
  };
  B.box = c => {
    const W = clamp(c.ww * SIZE * 1.6, 0.6, 20), H = clamp(c.hw * SIZE * 1.6, 0.5, 20), D = clamp(Math.min(W, 3), 0.5, 6);
    const kit = new Kit();
    pad(kit, W + 0.3, D + 0.3, 0.15);
    kit.box('#8796a5', W, H, D, 0, 0.15 + H / 2, 0);
    kit.box('steelDark', W + 0.02, 0.06, D + 0.02, 0, 0.15 + H, 0);
    return { kit, W, H, D, base: 0.15 };
  };

  /** Header (manifold) on a nozzle: {mid, axis, dir, sp, half, r, from (nozzle root)} in model space, or null.
   *  model.headers[base id] = {n, sp, lift, r}. On a round head the cross pipe follows the head, clear of the drive. */
  function headerAt(model, c, baseId) {
    const h = model.headers && model.headers[baseId];
    const bp = h && c.ports.find(q => q.id === baseId);
    if (!bp) return null;
    const n = projectNozzle(model, c, bp);
    let axis = [1, 0, 0];
    if (n.dir[1] === 0) axis = [0, -1, 0];
    else {
      const l = Math.hypot(n.pos[0], n.pos[2]);
      if (n.dir[1] > 0 && (model.driveR || model.topAt) && l > 0.05) axis = [-n.pos[2] / l, 0, n.pos[0] / l];
      if (axis[0] < -1e-6) axis = V.mul(axis, -1);
    }
    if (h.axis) axis = h.axis;
    const one = h.side === 'left' || h.side === 'right', half = (h.n - 1) * h.sp / 2 + h.r * 1.5 + 0.06;
    const z = one ? (h.side === 'left' ? -1 : 1) * (h.n * h.sp + h.r * 1.5 + 0.06) : half;
    return { mid: V.add(n.pos, V.mul(n.dir, NECK + h.lift)), axis, dir: n.dir, sp: h.sp, side: h.side, a: one ? 0 : -half, z, r: h.r, from: n.pos };
  }

  /** Default nozzle: project the symbol port onto the model body box. rel = {dx, dy, dir} in P&ID units. */
  function projectNozzle(model, c, p) {
    if (p.header) {
      const H = headerAt(model, c, p.header.base);
      if (H && p.header.end) return { pos: V.add(H.mid, V.mul(H.axis, H.z)), dir: V.mul(H.axis, H.z < 0 ? -1 : 1) };
      if (H) return { pos: V.add(H.mid, V.mul(H.axis, H.side === 'left' ? (p.header.i - p.header.n) * H.sp : H.side === 'right' ? (p.header.i + 1) * H.sp : (p.header.i - (p.header.n - 1) / 2) * H.sp)), dir: H.dir.slice() };
    }
    const W = model.W, H = model.H, base = model.base;
    const hx = c.ww / 2 || 1, hy = c.hw / 2 || 1;
    let x = clamp(p.dx / hx, -1, 1) * W / 2;
    let y = base + H * (0.5 - clamp(p.dy / hy, -1, 1) / 2);
    let dir = [0, 0, 0];
    const R = model.R || W / 2;
    switch (p.dir) {
      case 'W': dir = [-1, 0, 0]; x = -(model.R && model.kindRound ? R : W / 2); break;
      case 'E': dir = [1, 0, 0]; x = (model.R && model.kindRound ? R : W / 2); break;
      case 'N': dir = [0, 1, 0]; y = base + H; break;
      case 'S': dir = [0, -1, 0]; y = base; break;
      default: {
        // 'any': outward from the centre
        if (Math.abs(p.dx / hx) > Math.abs(p.dy / hy)) { dir = [Math.sign(p.dx) || 1, 0, 0]; x = dir[0] * W / 2; }
        else { dir = [0, p.dy < 0 ? 1 : -1, 0]; y = p.dy < 0 ? base + H : base; }
      }
    }
    // jacket nozzles sit on the jacket (never above it, on the bare shell or the head)
    const J = model.jacketAt;
    if (J && dir[0] !== 0) {
      const m = Math.min(0.18, (J.y1 - J.y0) / 4);
      if (/^jacket/i.test(p.id)) y = clamp(y, J.y0 + m, J.y1 - m);
      if (y > J.y0 && y < J.y1) x = dir[0] * J.r;
    }
    // keep top/bottom nozzles inside the head footprint
    if (dir[1] !== 0) x = clamp(x, -W / 2 * 0.8, W / 2 * 0.8);
    if (dir[1] > 0 && p.kind !== 'signal') {
      const at = model.topAt && model.topAt[p.id];       // nozzle moved for the hopper standing on it
      if (at) return { pos: [at[0], at[2] != null ? at[2] : y, at[1]], dir };
      if (model.driveR) {
        // spread the top nozzles over the ring between the drive and the edge of the head, in their P&ID order
        const hi = W / 2 * 0.8, lo = Math.min(model.driveR + 0.14, W / 2 * 0.9);
        x = (x > 0 ? 1 : -1) * (hi > lo ? lo + Math.abs(x) / hi * (hi - lo) : lo);
      }
    }
    return { pos: [x, y, 0], dir };
  }

  /* ================================================================================================================
   * In-line items (valves, fittings, in-line elements) — built along +x, stem +y, centred at the origin.
   * ============================================================================================================== */

  function inlineSpec(def) {
    const id = def.id || '';
    const cat = def.category || '';
    if (/^valve\.(control|pneumatic|piston|diaphragm|butterfly\.pneumatic|ball\.pneumatic)/.test(id) || (cat === 'Actuated Valves' && !/motor|solenoid|hydraulic|electro/.test(id))) return { kind: 'cv', len: 0.55 };
    if (cat === 'Actuated Valves') return { kind: /solenoid/.test(id) ? 'sov' : 'mov', len: 0.5 };
    if (/^relief\.rupture/.test(id)) return { kind: 'rupture', len: 0.16 };
    if (/^(relief|reg)\./.test(id)) return { kind: /^reg/.test(id) ? 'reg' : 'psv', len: 0.45 };
    if (/check|foot/.test(id)) return { kind: 'check', len: 0.36 };
    if (/ball|plug/.test(id) && /^valve/.test(id)) return { kind: 'ball', len: 0.32 };
    if (/butterfly/.test(id)) return { kind: 'butterfly', len: 0.14 };
    if (/^valve\.(threeway|fourway)/.test(id)) return { kind: 'ball', len: 0.36 };
    if (/^valve\./.test(id)) return { kind: /globe|needle|angle|stopcheck|manual/.test(id) ? 'globe' : 'gate', len: id === 'valve.gauge' || id === 'valve.needle' ? 0.2 : 0.4 };
    if (/reducer/.test(id)) return { kind: 'reducer', len: 0.3 };
    if (/strainer\.y/.test(id)) return { kind: 'ystrainer', len: 0.4 };
    if (/strainer\.basket/.test(id)) return { kind: 'basket', len: 0.45 };
    if (/steamtrap/.test(id)) return { kind: 'trap', len: 0.3 };
    if (/sightglass/.test(id)) return { kind: 'sight', len: 0.28 };
    if (/flamearrestor/.test(id)) return { kind: 'arrestor', len: 0.42 };
    if (/expansion|hose/.test(id)) return { kind: 'bellows', len: 0.4 };
    if (/flange|union|spectacle|specbreak|restriction|strainer\.temporary|orifice|batterylimit/.test(id)) return { kind: 'flanges', len: 0.12 };
    if (/^elem\.flow/.test(id)) return { kind: 'flowmeter', len: 0.42 };
    if (/thermowell|analyzer\.probe/.test(id)) return { kind: 'probe', len: 0.24 };
    if (/rotameter/.test(id)) return { kind: 'rotameter', len: 0.4 };
    if (/level\.gauge/.test(id)) return { kind: 'sight', len: 0.6 };
    if (/mixingtee/.test(id)) return { kind: 'tee', len: 0.3 };
    return { kind: 'body', len: 0.3 };
  }

  /** Kit for an in-line item of pipe radius r. Frame: flow +x, stem +y, centred. */
  function inlineKit(spec, r, opts = {}) {
    const kit = new Kit();
    const L = spec.len;
    const fr = r * 1.75, ft = 0.035;
    const flanges = (m) => {
      kit.cyl(m || 'steelDark', fr, ft, -L / 2 + ft / 2, 0, 0, 'x', 18);
      kit.cyl(m || 'steelDark', fr, ft, L / 2 - ft / 2, 0, 0, 'x', 18);
    };
    const v = 'valve';
    const THREE = T();
    switch (spec.kind) {
      case 'gate':
      case 'globe': {
        flanges();
        if (spec.kind === 'globe') kit.sphere(v, L * 0.36, r * 1.7, r * 1.6, 0, 0, 0, 18);
        else kit.cyl(v, r * 1.35, L - ft * 2, 0, 0, 0, 'x', 18);
        kit.cyl(v, r * 1.25, r * 2.4, 0, r * 1.6, 0, 'y', 14);
        kit.cyl('steelDark', r * 1.6, 0.03, 0, r * 2.8, 0, 'y', 14);
        kit.cyl('steel', 0.012, 0.22 + r * 2, 0, r * 2.8 + 0.11 + r, 0, 'y', 6);
        const wy = r * 3.8 + 0.16;
        const wr = Math.max(0.09, r * 2.3);
        kit.ring('wheel', wr, 0.014, 0, wy, 0, 'y');
        for (let i = 0; i < 3; i++) { // three spokes + hub (handwheel)
          const th = i * Math.PI * 2 / 3 + Math.PI / 6;
          kit.rod('wheel', 0.008, new THREE.Vector3(0, wy, 0), new THREE.Vector3(Math.cos(th) * wr, wy, Math.sin(th) * wr), 5);
        }
        kit.cyl('wheel', 0.026, 0.035, 0, wy, 0, 'y', 10);
        break;
      }
      case 'ball': {
        flanges();
        kit.cyl(v, r * 1.4, L - ft * 2, 0, 0, 0, 'x', 18);
        kit.sphere(v, r * 1.75, r * 1.75, r * 1.75, 0, 0, 0, 16);
        kit.cyl('steel', 0.015, r * 2.2, 0, r * 2.6, 0, 'y', 6);
        kit.box('wheel', Math.max(0.22, r * 5), 0.02, 0.035, Math.max(0.11, r * 2.5) - 0.02, r * 3.6, 0);
        break;
      }
      case 'butterfly': {
        kit.cyl(v, fr * 1.02, L, 0, 0, 0, 'x', 20);
        kit.cyl(v, r * 0.6, r * 1.8, 0, fr + r * 0.6, 0, 'y', 10);
        kit.box('wheel', Math.max(0.2, r * 4), 0.02, 0.035, Math.max(0.1, r * 2), fr + r * 1.6, 0);
        break;
      }
      case 'check': {
        flanges();
        kit.cyl(v, r * 1.4, L - ft * 2, 0, 0, 0, 'x', 18);
        kit.sphere(v, L * 0.32, r * 1.9, r * 1.5, 0, r * 0.25, 0, 16);
        kit.cyl('steelDark', r * 1.2, 0.03, 0, r * 2.1, 0, 'y', 14);
        break;
      }
      case 'cv':
      case 'mov':
      case 'sov': {
        flanges();
        kit.sphere(v, L * 0.34, r * 1.8, r * 1.7, 0, 0, 0, 18);
        kit.cyl(v, r * 1.3, r * 2.2, 0, r * 1.7, 0, 'y', 14);
        const yy = r * 2.8;
        if (spec.kind === 'cv') {
          const yh = 0.32;
          for (const sx of [-1, 1]) kit.box('steelDark', 0.025, yh, 0.025, sx * 0.06, yy + yh / 2, 0);
          kit.cyl('steel', 0.012, yh, 0, yy + yh / 2, 0, 'y', 6);
          const ar = Math.max(0.17, r * 3);
          kit.frustum('actuator', ar, ar * 0.55, 0.1, 0, yy + yh + 0.05, 0, 'y', 24);
          kit.frustum('actuator', ar * 0.55, ar, 0.1, 0, yy + yh - 0.05, 0, 'y', 24);
          kit.cyl('steelDark', ar * 1.02, 0.025, 0, yy + yh, 0, 'y', 24);
          kit.box('inst', 0.1, 0.12, 0.08, 0.12, yy + 0.12, 0.08); // positioner
        } else if (spec.kind === 'mov') {
          kit.box('actuator', 0.3, 0.26, 0.24, 0, yy + 0.15, 0);
          kit.ring('wheel', 0.1, 0.01, 0, yy + 0.15, 0.14, 'z');
        } else {
          kit.cyl('#2d3a4d', 0.07, 0.16, 0, yy + 0.08, 0, 'y', 14);
          kit.box('#2d3a4d', 0.08, 0.06, 0.08, 0.08, yy + 0.08, 0);
        }
        break;
      }
      case 'psv':
      case 'reg': {
        flanges();
        kit.sphere(v, L * 0.32, r * 1.7, r * 1.6, 0, 0, 0, 16);
        if (spec.kind === 'psv') {
          kit.frustum('wheel', r * 1.7, r * 1.0, 0.36, 0, r * 1.5 + 0.18, 0, 'y', 16);
          kit.cyl('wheel', r * 0.7, 0.1, 0, r * 1.5 + 0.41, 0, 'y', 10);
        } else {
          kit.cyl('steelDark', r * 1.1, 0.12, 0, r * 1.5 + 0.06, 0, 'y', 14);
          kit.head('actuator', Math.max(0.12, r * 2.4), 0.09, 0, r * 1.5 + 0.12, 0, 'y', 1);
          kit.head('actuator', Math.max(0.12, r * 2.4), 0.05, 0, r * 1.5 + 0.12, 0, 'y', -1);
        }
        break;
      }
      case 'rupture':
        kit.cyl('steelDark', fr * 1.05, L, 0, 0, 0, 'x', 18);
        kit.box('wheel', 0.02, fr * 1.2, 0.08, 0, fr * 1.6, 0);
        break;
      case 'reducer':
        kit.frustum(opts.mat || 'steel', r * 1.0, r * 0.7, L * 0.8, 0, 0, 0, 'x', 18);
        kit.cyl('steelDark', fr, ft, -L / 2 + ft / 2, 0, 0, 'x', 18);
        kit.cyl('steelDark', fr * 0.8, ft, L / 2 - ft / 2, 0, 0, 'x', 18);
        break;
      case 'ystrainer':
        flanges();
        kit.cyl(v, r * 1.3, L - ft * 2, 0, 0, 0, 'x', 16);
        kit.rod(v, r * 1.0, new THREE.Vector3(-L * 0.1, 0, 0), new THREE.Vector3(L * 0.22, -r * 3.2, 0), 14);
        kit.rod('steelDark', r * 1.2, new THREE.Vector3(L * 0.2, -r * 3.0, 0), new THREE.Vector3(L * 0.24, -r * 3.5, 0), 14);
        break;
      case 'basket':
        flanges();
        kit.cyl(v, r * 1.25, L - ft * 2, 0, 0, 0, 'x', 16);
        kit.cyl(v, r * 2.0, r * 6, 0, -r * 1.5, 0, 'y', 18);
        kit.cyl('steelDark', r * 2.3, 0.04, 0, r * 1.5 + 0.02, 0, 'y', 18);
        break;
      case 'trap':
        flanges();
        kit.cyl(v, r * 0.9, L - ft * 2, 0, 0, 0, 'x', 14);
        kit.box('steel', L * 0.45, r * 3, r * 2.6, 0, -r * 0.6, 0);
        break;
      case 'sight':
        flanges();
        kit.cyl(v, r * 1.4, L * 0.7, 0, 0, 0, 'x', 16);
        kit.cyl('glass', r * 1.45, L * 0.3, 0, 0, 0, 'x', 16);
        break;
      case 'arrestor':
        flanges();
        kit.cyl(v, r * 2.0, L * 0.6, 0, 0, 0, 'x', 18);
        for (let i = -2; i <= 2; i++) kit.cyl('steelDark', r * 2.15, 0.012, i * L * 0.1, 0, 0, 'x', 18);
        break;
      case 'bellows':
        flanges();
        for (let i = -3; i <= 3; i++) kit.ring('steel', r * 1.15, r * 0.28, i * L * 0.1, 0, 0, 'x');
        kit.cyl('steel', r * 1.05, L * 0.7, 0, 0, 0, 'x', 14);
        break;
      case 'flanges':
        kit.cyl('steelDark', fr, L * 0.45, -L * 0.25, 0, 0, 'x', 18);
        kit.cyl('steelDark', fr, L * 0.45, L * 0.25, 0, 0, 'x', 18);
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          kit.cyl('steel', 0.008, L * 1.05, 0, Math.cos(a) * fr * 0.8, Math.sin(a) * fr * 0.8, 'x', 5);
        }
        if (opts.tap) kit.cyl('steel', 0.012, 0.12, 0, fr + 0.06, 0, 'y', 6);
        break;
      case 'flowmeter':
        flanges();
        kit.cyl('#4f6f8f', r * 1.5, L - ft * 2, 0, 0, 0, 'x', 18);
        kit.cyl('#4f6f8f', 0.03, 0.14, 0, r * 1.5 + 0.07, 0, 'y', 8);
        kit.box('inst', 0.13, 0.13, 0.13, 0, r * 1.5 + 0.2, 0);
        kit.cyl('glass', 0.045, 0.01, 0, r * 1.5 + 0.2, 0.07, 'z', 14);
        break;
      case 'probe':
        flanges();
        kit.cyl('steel', r * 1.05, L - ft * 2, 0, 0, 0, 'x', 14);
        kit.cyl('steel', r * 0.8, r * 2.2, 0, r * 1.6, 0, 'y', 12);
        kit.cyl('instHead', 0.05, 0.08, 0, r * 2.7 + 0.04, 0, 'y', 14);
        break;
      case 'rotameter':
        flanges();
        kit.cyl('glass', r * 1.1, L * 0.75, 0, 0, 0, 'x', 14);
        kit.box('steelDark', L * 0.8, r * 0.6, 0.02, 0, 0, r * 1.2);
        break;
      case 'tee':
        kit.cyl('steel', r * 1.05, L, 0, 0, 0, 'x', 14);
        kit.cyl('steel', r * 1.05, L * 0.5, 0, L * 0.25, 0, 'y', 14);
        break;
      default:
        flanges();
        kit.cyl(v, r * 1.3, L - ft * 2, 0, 0, 0, 'x', 14);
    }
    return kit;
  }

  /* ================================================================================================================
   * Scene graph builder: P&ID doc -> layout (pure data + THREE objects)
   * ============================================================================================================== */

  function pipeRadius(pipe) {
    const lt = pipe.lineType;
    const sz = parseFloat(String((pipe.props && pipe.props.size) || '').replace(/[^\d.]/g, ''));
    if (lineGroup(lt) === 'signal') return 0.012;
    let r;
    if (sz > 0) {
      const dn = sz < 40 && /"|in|inch/i.test(String(pipe.props.size)) ? sz * 25 : sz;
      r = clamp(0.028 + dn * 0.00055, 0.035, 0.32);
    } else r = lt === 'processMinor' || lt === 'utility' ? 0.042 : 0.055;
    return r;
  }

  /** Pipe radius of an equipment nozzle from its size text ("150NB", '2"'); 0 when no size is given. */
  function nozzleRadius(item, portId) {
    const size = PID.Symbols.nozzleSize(item, portId);
    return parseFloat(size.replace(/[^\d.]/g, '')) > 0 ? pipeRadius({ lineType: 'process', props: { size } }) : 0;
  }

  function fluidCode(pipe) {
    const f = (pipe.props && pipe.props.fluid) || '';
    if (f) return f;
    const parts = String(pipe.lineNo || '').toUpperCase().split(/[-\s/]+/);
    return parts.find(p => /^[A-Z]{1,4}$/.test(p)) || '';
  }
  function classifyFluid(text, lineType) {
    const t = String(text || '').trim();
    if (t) {
      for (const f of FLUIDS) if (f.re && (f.re.test(t) || t.split(/[\s/,+-]+/).some(w => f.re.test(w)))) return f.key;
    }
    if (lineType === 'utility') return 'utility';
    return t ? 'process' : null;
  }
  const isInsulated = pipe => {
    const v = String((pipe.props && pipe.props.insulation) || '').trim();
    return (!!v && !/^(n|no|none|-|0|nil)$/i.test(v)) || !!(pipe.props && +pipe.props.insThk > 0);
  };

  /** Vector helpers on plain arrays [x,y,z]. */
  const V = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    len: a => Math.hypot(a[0], a[1], a[2]),
    norm: a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
    eq: (a, b, e) => Math.abs(a[0] - b[0]) < (e || 1e-4) && Math.abs(a[1] - b[1]) < (e || 1e-4) && Math.abs(a[2] - b[2]) < (e || 1e-4),
    lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
  };
  const DIR3 = { W: [-1, 0, 0], E: [1, 0, 0], N: [0, 1, 0], S: [0, -1, 0] };
  const PLANDIR = { W: [-1, 0, 0], E: [1, 0, 0], N: [0, 0, -1], S: [0, 0, 1] };

  function polyLen(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += V.len(V.sub(pts[i], pts[i - 1])); return s; }
  function simplify3(pts) {
    const out = [];
    for (const p of pts) if (!out.length || !V.eq(out[out.length - 1], p, 1e-3)) out.push(p);
    for (let i = out.length - 2; i >= 1; i--) {
      const a = V.norm(V.sub(out[i], out[i - 1])), b = V.norm(V.sub(out[i + 1], out[i]));
      if (Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) > 0.9999) out.splice(i, 1);
    }
    return out;
  }
  /** Point and direction at arc length s along a polyline. */
  function atArc(pts, s) {
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const d = V.sub(pts[i], pts[i - 1]), l = V.len(d);
      if (acc + l >= s || i === pts.length - 1) {
        const t = l ? clamp((s - acc) / l, 0, 1) : 0;
        return { p: V.lerp(pts[i - 1], pts[i], t), dir: V.norm(d), seg: i - 1 };
      }
      acc += l;
    }
    return { p: pts[0].slice(), dir: [1, 0, 0], seg: 0 };
  }
  /** Sub-polyline between arc lengths s0 and s1. */
  function subPoly(pts, s0, s1) {
    if (s1 <= s0) return [atArc(pts, s0).p, atArc(pts, s0).p];
    const out = [atArc(pts, s0).p];
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      acc += V.len(V.sub(pts[i], pts[i - 1]));
      if (acc > s0 + 1e-6 && acc < s1 - 1e-6) out.push(pts[i].slice());
    }
    out.push(atArc(pts, s1).p);
    return out;
  }
  function polyLen2(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; }
  /** Arc fraction of the projection of point p on a 2D polyline. */
  function fractionOn2(pts, p) {
    let best = { d: Infinity, s: 0 }, acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      const t = l2 ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2, 0, 1) : 0;
      const d = Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
      const l = Math.sqrt(l2);
      if (d < best.d) best = { d, s: acc + l * t };
      acc += l;
    }
    return acc ? best.s / acc : 0;
  }

  /** Axis-aligned box helpers ({x0,x1,y0,y1,z0,z1}). */
  function segHitsBox(a, b, box, pad) {
    const p = pad || 0;
    return Math.max(Math.min(a[0], b[0]), box.x0 - p) <= Math.min(Math.max(a[0], b[0]), box.x1 + p) &&
      Math.max(Math.min(a[1], b[1]), box.y0 - p) <= Math.min(Math.max(a[1], b[1]), box.y1 + p) &&
      Math.max(Math.min(a[2], b[2]), box.z0 - p) <= Math.min(Math.max(a[2], b[2]), box.z1 + p);
  }
  function pointInBox(p, box, pad) {
    const q = pad || 0;
    return p[0] > box.x0 - q && p[0] < box.x1 + q && p[1] > box.y0 - q && p[1] < box.y1 + q && p[2] > box.z0 - q && p[2] < box.z1 + q;
  }

  /** Build the full plant model for a doc. Returns {root (THREE.Group), objects: Map id -> {group, meshes, center, kind,
   *  label}, labels: [...], fluids: Set, bounds, stats}. */
  function buildPlant(doc) {
    const THREE = T();
    const root = new THREE.Group();
    root.name = 'plant';
    const comps = doc.components();
    const pipes = doc.pipes();
    const objects = new Map();
    const labels = [];
    const fluidsUsed = new Set();
    const signalTypes = new Set();
    const rec = {}; // item id -> node record
    if (!comps.length && !pipes.length) return { root, objects, labels, fluidsUsed, signalTypes, bounds: null, stats: { equipment: 0, pipes: 0 } };

    // plan centre
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const c of comps) { bx0 = Math.min(bx0, c.x); bx1 = Math.max(bx1, c.x); by0 = Math.min(by0, c.y); by1 = Math.max(by1, c.y); }
    for (const p of pipes) for (const q of p.points) { bx0 = Math.min(bx0, q[0]); bx1 = Math.max(bx1, q[0]); by0 = Math.min(by0, q[1]); by1 = Math.max(by1, q[1]); }
    const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
    const plan = (x, y) => [(x - cx) * PLAN, 0, (y - cy) * PLAN];

    // adjacency: item id -> [{pipe, end}]
    const adj = new Map();
    const addAdj = (id, pipe, end) => { if (!adj.has(id)) adj.set(id, []); adj.get(id).push({ pipe, end }); };
    for (const p of pipes) {
      if (p.from && p.from.item) addAdj(p.from.item, p, 0);
      if (p.to && p.to.item) addAdj(p.to.item, p, 1);
    }
    const procAdj = id => (adj.get(id) || []).filter(a => !isSignal(a.pipe));

    /* ---------- classify components */
    for (const it of comps) {
      const def = modelDef(doc.symbolDef(it));
      const ports = safe(() => PID.Symbols.portsWorld(it, def, { all: true }), []) || [];
      const bb = safe(() => PID.Symbols.bboxWorld(it, def), null) || { x: it.x - 20, y: it.y - 20, w: 40, h: 40 };
      const r = { id: it.id, item: it, def, ports, bb, ww: bb.w, hw: bb.h };
      r.ports = ports.map(p => Object.assign({}, p, { dx: p.x - it.x, dy: p.y - it.y }));
      const cat = def.category || '';
      const nproc = procAdj(it.id).length;
      if (def.instrument) r.role = 'instrument';
      else if (def.equipment) r.role = 'equipment';
      else if (/Connectors/.test(cat) || /^(conn|label)\./.test(def.id || '')) r.role = r.ports.length ? 'connector' : 'none';
      else if (!r.ports.length) r.role = 'none';
      else if (nproc === 2 && r.ports.filter(p => p.kind !== 'signal').length >= 2) r.role = 'inline';
      else if (nproc >= 3) r.role = 'junction';
      else r.role = 'terminal';
      rec[it.id] = r;
    }

    // merge drivers sitting on a pump / compressor / fan (no own model, alias to the driven machine)
    const drivenKinds = /^(pump|pumppd|pumprecip|pumpv|compressor|comprecip|fan)$/;
    for (const r of Object.values(rec)) {
      if (r.role !== 'equipment' || !/^driver\./.test(r.def.id || '')) continue;
      let best = null, bd = Infinity;
      for (const q of Object.values(rec)) {
        if (q === r || q.role !== 'equipment' || !drivenKinds.test(modelKind(q.def))) continue;
        const d = Math.hypot(q.item.x - r.item.x, q.item.y - r.item.y);
        const shaft = (adj.get(r.id) || []).some(a => { const o = a.end === 0 ? a.pipe.to : a.pipe.from; return o && o.item === q.id; });
        if ((d < 90 || shaft) && d < bd) { best = q; bd = d; }
      }
      if (best) { r.role = 'alias'; r.aliasOf = best.id; }
    }

    /* ---------- hoppers stack on top of the equipment they feed
     * A hopper's outlet (bottom nozzle) is followed through valves, fittings and other in-line items to the first
     * piece of equipment: in 3D the hopper sits on top of that equipment, over the nozzle it feeds. */
    const pipeMap = new Map(pipes.map(p => [p.id, p]));
    const isHopperDef = def => (def && def.id) === 'bin.hopper';
    function fedBy(h) {
      const starts = procAdj(h.id).filter(a => { const own = a.end === 0 ? a.pipe.from : a.pipe.to; return own && own.port === 'bottom'; });
      for (const s0 of starts) {
        const seen = new Set([h.id]);
        let q = [{ conn: s0.end === 0 ? s0.pipe.to : s0.pipe.from, n: 0 }];
        for (let depth = 0; depth < 10 && q.length; depth++) {
          const nq = [];
          for (const { conn, n } of q) {
            if (!conn || !conn.item || seen.has(conn.item)) continue;
            seen.add(conn.item);
            const r = rec[conn.item];
            if (r && r.role === 'equipment') {
              if (!isHopperDef(r.def) && !/^driver\./.test(r.def.id || '')) return { id: r.id, port: conn.port, drop: n };
              continue;
            }
            if (r && r.role === 'alias') continue;
            const n2 = n + (r && r.role === 'inline' ? inlineSpec(r.def).len + 0.12 : 0);   // length of the valves / fittings between hopper and nozzle
            for (const a of procAdj(conn.item)) nq.push({ conn: a.end === 0 ? a.pipe.to : a.pipe.from, n: n2 });
            const hp = pipeMap.get(conn.item);                 // a branch teed into a pipe: carry on along it
            if (hp && !isSignal(hp)) nq.push({ conn: hp.from, n: n2 }, { conn: hp.to, n: n2 });
          }
          q = nq;
        }
      }
      return null;
    }
    const stackOn = new Map();
    for (const r of Object.values(rec)) if (r.role === 'equipment' && isHopperDef(r.def)) { const t = fedBy(r); if (t) stackOn.set(r.id, t); }

    /* ---------- equipment models */
    const eqs = [];
    for (const r of Object.values(rec)) {
      if (r.role !== 'equipment') continue;
      const kind = modelKind(r.def);
      const connected = (adj.get(r.id) || []).map(a => a.pipe);
      const ctx = {
        item: r.item, def: r.def, ww: r.ww, hw: r.hw, ports: r.ports, kind,
        dims: dataDims(r.item.props), insulated: connected.some(isInsulated), stacked: stackOn.has(r.id),
      };
      // no dimensions in the data text: size the body from the capacity, so a small reactor is smaller than a big one
      if (!ctx.dims.dia && !ctx.dims.height && !ctx.dims.length) {
        const cd = capacityDims(kind, r.def.id || '', r.item, r.ww, r.hw);
        if (cd) { ctx.dims = cd; ctx.sized = true; }
      }
      const builder = B[kind] || B.box;
      const model = safe(() => builder(ctx), null) || B.box(ctx);
      model.kindRound = /vvessel|cone|column|reactor|tank|sphere/.test(kind) || (kind === 'shelltube' && ctx.hw > ctx.ww * 1.35) || (kind === 'hdrum' && ctx.hw > ctx.ww * 1.35);
      r.model = model;
      r.ctx = ctx;
      // headers: branch spacing from the biggest flange on them
      for (const p of r.ports) if (p.header) {
        const H = (model.headers = model.headers || {}), b = p.header.base;
        const h = H[b] = H[b] || { n: p.header.n, side: p.header.side, sp: 0.32, lift: 0.3, r: Math.max(0.07, nozzleRadius(r.item, b)) };
        const pr = nozzleRadius(r.item, p.id) || 0.055;
        h.sp = Math.max(h.sp, pr * 3.7 + 0.08);
        h.r = Math.max(h.r, pr * 1.1);
        h.lift = Math.max(h.lift, h.r * 1.5 + 0.12);
      }
      r.kind = kind;
      r.pos = plan(r.item.x, r.item.y);
      // floor (level) the equipment stands on: its elevation lifts the whole model
      r.floor = PID.Model && PID.Model.floorOf ? PID.Model.floorOf(r.item, doc.settings) : { index: 0, elev: 0 };
      r.pos[1] = r.floor.elev;
      const g = model.kit.build();
      g.updateMatrixWorld(true);
      const bbox = new THREE.Box3().setFromObject(g);
      if (model.mirror) { const x0 = bbox.min.x; bbox.min.x = -bbox.max.x; bbox.max.x = -x0; }
      r.local = { x0: bbox.min.x, x1: bbox.max.x, y0: bbox.min.y, y1: bbox.max.y, z0: bbox.min.z, z1: bbox.max.z };
      g.traverse(o => { if (o.geometry) o.geometry.dispose(); });
      eqs.push(r);
    }

    // resolve footprint overlaps (push apart, keep the P&ID arrangement)
    const fp = r => ({ x0: r.pos[0] + r.local.x0, x1: r.pos[0] + r.local.x1, z0: r.pos[2] + r.local.z0, z1: r.pos[2] + r.local.z1 });
    for (let iter = 0; iter < 60; iter++) {
      let moved = false;
      for (let i = 0; i < eqs.length; i++) {
        for (let j = i + 1; j < eqs.length; j++) {
          if (eqs[i].floor.index !== eqs[j].floor.index) continue; // different floors may share a plan position
          if (eqs[i].stackOn || eqs[j].stackOn) continue;           // stacked hoppers are placed on their equipment below
          const a = fp(eqs[i]), b = fp(eqs[j]);
          const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + CLEAR;
          const oz = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) + CLEAR;
          if (ox <= 0 || oz <= 0) continue;
          moved = true;
          const acx = (a.x0 + a.x1) / 2, bcx = (b.x0 + b.x1) / 2, acz = (a.z0 + a.z1) / 2, bcz = (b.z0 + b.z1) / 2;
          if (ox < oz) {
            const s = (acx <= bcx ? -1 : 1) * (ox / 2 + 0.01);
            eqs[i].pos[0] += s; eqs[j].pos[0] -= s;
          } else {
            const s = (acz <= bcz ? -1 : 1) * (oz / 2 + 0.01);
            eqs[i].pos[2] += s; eqs[j].pos[2] -= s;
          }
        }
      }
      if (!moved) break;
    }

    // stacked hoppers: close-coupled on the nozzle they feed, the valves of the P&ID stacked in between, no legs and
    // no own floor. Kept clear of a drive (motor / gearbox) in the middle of the top head.
    const eqById = new Map(eqs.map(r => [r.id, r]));
    for (const h of eqs) {                       // room for a hopper standing on a header branch
      const s = stackOn.get(h.id), t = s && eqById.get(s.id), p = t && t.ports.find(q => q.id === s.port);
      if (p && p.header) t.model.headers[p.header.base].sp = Math.max(t.model.headers[p.header.base].sp, Math.max(h.local.x1 - h.local.x0, h.local.z1 - h.local.z0) / 2 + 0.2);
    }
    for (const t of eqs) if (/^(reactor|vvessel)$/.test(t.kind) && t.model.R) ringNozzles(t);
    /** Top nozzles of a reactor / vertical vessel: spread on a pitch circle all round the head, outside the drive.
     *  From left to right they keep their P&ID order, taking turns at the front and the back. */
    function ringNozzles(t) {
      const m = t.model;
      const tops = t.ports.filter(p => p.dir === 'N' && p.kind !== 'signal' && !p.header).sort((a, b) => a.dx - b.dx);
      if (tops.length < 2) return;
      const R = m.R, hh = Math.min(R * 0.5, m.H * 0.22);
      const rho = Math.min(Math.max(R * 0.7, (m.driveR || 0) + 0.2), R * 0.88);
      const y = m.base + m.H - hh * (1 - Math.sqrt(1 - (rho / R) * (rho / R)));    // on the dished head
      const need = tops.map(p => {                                                  // half width each one takes up
        let w = (nozzleRadius(t.item, p.id) || 0.055) * 1.9 + 0.03;
        const hd = m.headers && m.headers[p.id];
        if (hd && hd.side !== 'left' && hd.side !== 'right') w = Math.max(w, (hd.n - 1) * hd.sp / 2 + hd.r * 1.5 + 0.2);
        for (const h of eqs) {
          const s = stackOn.get(h.id);
          if (s && s.id === t.id && s.port === p.id) w = Math.max(w, Math.max(h.local.x1 - h.local.x0, h.local.z1 - h.local.z0) / 2 + 0.05);
        }
        return 2 * Math.asin(Math.min(1, w / rho));
      });
      const idx = tops.map((_, i) => i);
      const order = idx.filter(i => i % 2 === 0).concat(idx.filter(i => i % 2 === 1).reverse()); // round the circle
      // a one-sided header leaves the head along a tangent: keep the arc it passes over free on that side
      const pre = tops.map(() => 0), post = tops.map(() => 0);
      tops.forEach((p, i) => {
        const hd = m.headers && m.headers[p.id];
        if (!hd || (hd.side !== 'left' && hd.side !== 'right')) return;
        const arc = Math.min(0.95, Math.atan(hd.n * hd.sp / rho));
        ((hd.side === 'left') === (i % 2 === 0) ? pre : post)[i] = arc;        // front nozzles: left = back along the circle
      });
      const own = need.slice();
      need.forEach((_, i) => { need[i] += pre[i] + post[i]; });
      const sum = need.reduce((a, b) => a + b, 0), full = Math.PI * 2;
      const k = sum > full ? full / sum : 1, free = Math.max(0, full - sum) / tops.length;
      let th = Math.PI - (pre[order[0]] + own[order[0]] / 2) * k;
      m.topAt = m.topAt || {};
      for (const i of order) {
        th += (pre[i] + own[i] / 2) * k;
        m.topAt[tops[i].id] = [Math.cos(th) * rho, -Math.sin(th) * rho, y];          // left -> front -> right -> back
        const hd = m.headers && m.headers[tops[i].id], s = i % 2 === 0 ? 1 : -1;
        if (hd && (pre[i] || post[i])) hd.axis = [-Math.sin(th) * s, 0, -Math.cos(th) * s];
        th += (post[i] + own[i] / 2) * k + free;
      }
    }
    for (const h of eqs) {
      const s = stackOn.get(h.id);
      const t = s && eqById.get(s.id);
      if (!t) continue;
      h.stackOn = t.id;
      const head = (t.model.base || 0) + (t.model.H || 0);           // local top of the body
      const hr = Math.max(h.local.x1 - h.local.x0, h.local.z1 - h.local.z0) / 2;
      let nx = 0, nz = 0, ny = head;
      const p = t.ports.find(q => q.id === s.port);
      const custom = p && t.model.nozzle ? safe(() => t.model.nozzle(p), null) : null;
      const n = p ? (custom || safe(() => projectNozzle(t.model, t.ctx, p), null)) : null;
      const onTop = !!(n && n.dir && n.dir[1] > 0.7);
      if (onTop) { nx = custom && t.model.mirror ? -n.pos[0] : n.pos[0]; nz = n.pos[2]; ny = n.pos[1]; }
      let gap = 2 * NECK + 0.06 + (s.drop || 0);                      // both necks + the valves on the drop
      const dr = t.model.driveR || 0;
      if (onTop && p.header) {
        // on a header the hopper stays over its flange; above the drive when that is in the way
        if (dr && Math.hypot(nx, nz) < dr + hr + 0.05) gap = Math.max(gap, t.local.y1 - ny + 0.15);
      } else if (onTop && !custom && t.model.kindRound) {
        // The nozzle itself moves out until hopper and valves are clear of the drive, so the drop stays straight.
        // On a head too small for that it stays on the head and the hopper goes above the drive instead.
        const edge = t.model.R * 0.85, d0 = Math.hypot(nx, nz);
        let d = d0;
        if (dr) {
          d = Math.max(d0, Math.min(dr + Math.max(hr, 0.2) + 0.12, Math.max(edge, dr + 0.2)));
          if (d < dr + hr + 0.05) gap = Math.max(gap, t.local.y1 - ny + 0.15);
        }
        // several hoppers on one head: turn round the head (to the front) until they are clear of each other
        const others = t.hoppers || (t.hoppers = []);
        const th0 = d0 > 1e-3 ? Math.atan2(nz, nx) : Math.PI;
        let x = Math.cos(th0) * d, z = Math.sin(th0) * d;
        if (dr || others.length) for (let k = 0; k <= 9; k++) {
          const th = th0 + (nx > 0 ? 1 : -1) * k * Math.PI / 18;
          const cx = d * Math.cos(th), cz = d * Math.sin(th);
          if (others.every(q => Math.hypot(q.x - cx, q.z - cz) > q.r + hr + 0.08)) { x = cx; z = cz; break; }
        }
        if (!dr && !others.length) { x = nx; z = nz; }
        others.push({ x, z, r: hr });
        nx = x; nz = z;
        (t.model.topAt || (t.model.topAt = {}))[p.id] = [nx, nz, ny];
      }
      h.pos[0] = t.pos[0] + nx - (h.local.x0 + h.local.x1) / 2;
      h.pos[2] = t.pos[2] + nz - (h.local.z0 + h.local.z1) / 2;
      h.pos[1] = t.pos[1] + ny + gap - h.local.y0;
      h.floor = t.floor;
    }

    const obstacles = [];
    for (const r of eqs) {
      const b = fp(r);
      r.box = { x0: b.x0, x1: b.x1, z0: b.z0, z1: b.z1, y0: Math.max(r.pos[1] + r.model.base - 0.05, 0.05), y1: r.pos[1] + r.local.y1 };
      obstacles.push(Object.assign({ id: r.id, kind: r.kind, round: !!r.model.kindRound, R: r.model.R || r.model.W / 2, W: r.model.W, D: r.model.D || r.model.W, cx: r.pos[0], cz: r.pos[2] }, r.box)); // shape info: js/walk3d.js plot plan / clash check
    }
    const maxTop = obstacles.reduce((m, b) => Math.max(m, b.y1), 3);

    /** World nozzle {pos, dir} of an equipment port. */
    function eqNozzle(r, portId) {
      const p = r.ports.find(q => q.id === portId);
      if (!p) return { pos: V.add(r.pos, [0, r.model.base + r.model.H / 2, 0]), dir: null };
      // custom nozzles are canonical (e.g. pump suction at -x) and follow the model mirror;
      // projected nozzles come from the world ports and need no mirroring
      const custom = r.model.nozzle ? r.model.nozzle(p) : null;
      const n = custom || projectNozzle(r.model, r.ctx, p);
      const pos = n.pos.slice(), dir = n.dir.slice();
      if (custom && r.model.mirror) { pos[0] = -pos[0]; dir[0] = -dir[0]; }
      const out = V.add(V.add(r.pos, pos), V.mul(dir, NECK));
      return { pos: out, dir, base: V.add(r.pos, pos), vessel: r };
    }

    /* ---------- runs: chains of process pipes through in-line items */
    const procPipes = pipes.filter(p => !isSignal(p));
    const pipeById = new Map(pipes.map(p => [p.id, p]));
    const passThrough = id => rec[id] && rec[id].role === 'inline';
    const visited = new Set();
    const runs = [];
    const otherPipeAt = (itemId, pipe) => {
      const list = (adj.get(itemId) || []).filter(a => !isSignal(a.pipe) && a.pipe !== pipe);
      return list.length === 1 ? list[0] : null;
    };
    for (const p0 of procPipes) {
      if (visited.has(p0.id)) continue;
      // walk backwards from p0.from
      let pieces = [{ pipe: p0, rev: false }];
      visited.add(p0.id);
      let cur = p0, curEnd = 0; // extend at the 'from' side
      for (let guard = 0; guard < 200; guard++) {
        const conn = curEnd === 0 ? cur.from : cur.to;
        if (!conn || !passThrough(conn.item)) break;
        const nx = otherPipeAt(conn.item, cur);
        if (!nx || visited.has(nx.pipe.id)) break;
        visited.add(nx.pipe.id);
        // nx.end is the end of nx attached to the item; the piece runs toward the item -> rev if attached at its 'from'
        pieces.unshift({ pipe: nx.pipe, rev: nx.end === 0, via: conn.item });
        cur = nx.pipe; curEnd = nx.end === 0 ? 1 : 0;
      }
      cur = p0; curEnd = 1;
      for (let guard = 0; guard < 200; guard++) {
        const conn = curEnd === 0 ? cur.from : cur.to;
        if (!conn || !passThrough(conn.item)) break;
        const nx = otherPipeAt(conn.item, cur);
        if (!nx || visited.has(nx.pipe.id)) break;
        visited.add(nx.pipe.id);
        pieces.push({ pipe: nx.pipe, rev: nx.end === 1, viaBefore: conn.item });
        cur = nx.pipe; curEnd = nx.end === 0 ? 1 : 0;
      }
      // normalise: list of pieces with oriented 2D points and the in-line items between them
      const run = { pieces: [], items: [] };
      pieces.forEach((pc, i) => {
        const pts = pc.rev ? pc.pipe.points.slice().reverse() : pc.pipe.points.slice();
        const a = pc.rev ? pc.pipe.to : pc.pipe.from, b = pc.rev ? pc.pipe.from : pc.pipe.to;
        run.pieces.push({ pipe: pc.pipe, pts2: pts, a, b, len2: polyLen2(pts) });
        if (i < pieces.length - 1 && b) run.items.push(b.item);
      });
      run.start = run.pieces[0].a;
      run.end = run.pieces[run.pieces.length - 1].b;
      run.startPt2 = run.pieces[0].pts2[0];
      run.endPt2 = run.pieces[run.pieces.length - 1].pts2.slice(-1)[0];
      run.r = Math.max(...run.pieces.map(pc => pipeRadius(pc.pipe)));
      run.insulated = run.pieces.some(pc => isInsulated(pc.pipe));
      let fl = null;
      for (const pc of run.pieces) { fl = classifyFluid(fluidCode(pc.pipe), pc.pipe.lineType); if (fl) break; }
      run.fluid = fl;
      run.lineType = run.pieces[0].pipe.lineType;
      runs.push(run);
    }
    // tee runs inherit the host fluid
    const runOfPipe = new Map();
    runs.forEach(r => r.pieces.forEach(pc => runOfPipe.set(pc.pipe.id, r)));
    for (let k = 0; k < 4; k++) {
      for (const r of runs) {
        if (r.fluid) continue;
        for (const e of [r.start, r.end]) {
          if (e && e.port === 'tee' && runOfPipe.get(e.item) && runOfPipe.get(e.item).fluid) { r.fluid = runOfPipe.get(e.item).fluid; break; }
        }
      }
    }
    runs.forEach(r => { if (!r.fluid) r.fluid = r.lineType === 'utility' ? 'utility' : 'process'; });

    /* ---------- placement of connectors, terminals and junctions */
    const nodePos = {}; // item id -> {pos, dir(by port), plan}
    function runOther(run, atStart) { return atStart ? run.end : run.start; }
    function endElevationGuess(e) {
      if (!e) return null;
      const r = rec[e.item];
      if (r && r.role === 'equipment') return eqNozzle(r, e.port).pos[1];
      if (r && r.role === 'alias' && rec[r.aliasOf]) return rec[r.aliasOf].model.base + rec[r.aliasOf].model.H * 0.5;
      return null;
    }
    /** Valve at the open end of a line: drawn as a real valve on the nozzle. */
    const isEndValve = r => r.role === 'terminal' && /^valve\./.test(r.def.id || '');
    const pushOut = p => {
      for (let k = 0; k < 6; k++) {
        const hit = obstacles.find(b => p[0] > b.x0 - 0.4 && p[0] < b.x1 + 0.4 && p[2] > b.z0 - 0.4 && p[2] < b.z1 + 0.4 && p[1] < b.y1 + 0.3);
        if (!hit) break;
        const dl = p[0] - (hit.x0 - 0.45), dr = (hit.x1 + 0.45) - p[0], df = (hit.z1 + 0.45) - p[2], db = p[2] - (hit.z0 - 0.45);
        const m = Math.min(dl, dr, df, db);
        if (m === dl) p[0] = hit.x0 - 0.45; else if (m === dr) p[0] = hit.x1 + 0.45; else if (m === df) p[2] = hit.z1 + 0.45; else p[2] = hit.z0 - 0.45;
      }
      return p;
    };
    for (const r of Object.values(rec)) {
      if (r.role !== 'connector' && r.role !== 'terminal' && r.role !== 'junction') continue;
      const p2 = plan(r.item.x, r.item.y);
      let elev = null;
      const myRuns = runs.filter(run => (run.start && run.start.item === r.id) || (run.end && run.end.item === r.id));
      if (r.role === 'terminal' && myRuns.length === 1) {
        const run = myRuns[0];
        const atStart = run.start && run.start.item === r.id;
        const other = runOther(run, atStart);
        const orec = other && rec[other.item];
        if (orec && orec.role === 'equipment') {
          const n = eqNozzle(orec, other.port);
          const need = run.items.reduce((s, id) => s + inlineSpec(rec[id].def).len + 0.15, 0) + (isEndValve(r) ? 0.12 : 0.55);          // a valve sits right on its nozzle
          let pos = V.add(n.pos, V.mul(n.dir || [0, 1, 0], need));
          const isVent = /vent|pvrv|silencer|flamearrestor|relief/.test(r.def.id || '');
          if (isVent && n.dir && n.dir[1] === 0) pos = V.add(pos, [0, 0.5, 0]);
          pos[1] = Math.max(0.2, pos[1]);
          r.pos = pos;
          r.dirOut = V.mul(V.norm(V.sub(n.pos, pos)), 1);
          continue;
        }
      }
      for (const run of myRuns) {
        const atStart = run.start && run.start.item === r.id;
        const e = endElevationGuess(runOther(run, atStart));
        if (e !== null) { elev = e; break; }
      }
      if (elev === null) elev = r.role === 'connector' ? 1.2 : 1.0;
      r.pos = pushOut([p2[0], clamp(elev, 0.6, 6), p2[2]]);
    }
    // aliases (merged drivers) share the machine position
    for (const r of Object.values(rec)) {
      if (r.role === 'alias') {
        const m = rec[r.aliasOf];
        const mp = m.model.motorPos ? m.model.motorPos.slice() : [0, m.model.base + m.model.H, 0];
        if (m.model.mirror) mp[0] = -mp[0];
        r.pos = V.add(m.pos, mp);
      }
    }

    /** {pos, dir} of a run end (component port or free end); tees resolved later. */
    function endPoint(e, pt2, otherHint) {
      if (!e) {
        const p = plan(pt2[0], pt2[1]);
        return { pos: [p[0], otherHint != null ? otherHint : 1.0, p[2]], dir: null };
      }
      const r = rec[e.item];
      if (!r) return { pos: plan(pt2[0], pt2[1]).map((v, i) => (i === 1 ? 1 : v)), dir: null };
      if (r.role === 'equipment') return eqNozzle(r, e.port);
      if (r.role === 'alias') return { pos: r.pos.slice(), dir: [0, 1, 0] };
      if (r.pos) {
        const port = r.ports.find(q => q.id === e.port);
        let dir = r.dirOut || (port && PLANDIR[port.dir]) || null;
        if (r.role === 'connector' && port) dir = PLANDIR[port.dir] || null;
        const off = dir && r.role !== 'terminal' ? V.mul(dir, 0.15) : [0, 0, 0];
        return { pos: V.add(r.pos, off), dir, node: r };
      }
      const p = plan(r.item.x, r.item.y);
      return { pos: [p[0], 1.2, p[2]], dir: null };
    }

    /* ---------- routing */
    const placedSegs = []; // {a, b, r}
    function laneConflicts(a, b, r) {
      let n = 0;
      const axis = Math.abs(a[0] - b[0]) > 1e-4 ? 0 : Math.abs(a[1] - b[1]) > 1e-4 ? 1 : 2;
      for (const s of placedSegs) {
        const sAxis = Math.abs(s.a[0] - s.b[0]) > 1e-4 ? 0 : Math.abs(s.a[1] - s.b[1]) > 1e-4 ? 1 : 2;
        if (sAxis !== axis) continue;
        const tol = r + s.r + 0.06;
        let ok = true;
        for (let k = 0; k < 3; k++) {
          if (k === axis) continue;
          if (Math.abs(a[k] - s.a[k]) > tol) { ok = false; break; }
        }
        if (!ok) continue;
        const lo = Math.max(Math.min(a[axis], b[axis]), Math.min(s.a[axis], s.b[axis]));
        const hi = Math.min(Math.max(a[axis], b[axis]), Math.max(s.a[axis], s.b[axis]));
        if (hi - lo > 0.05) n++;
      }
      return n;
    }
    // solid bodies of round equipment (shell + drive) and the platform / ladder zone behind a reactor
    const bodies = [];
    for (const q of eqs) {
      if (!q.model.R || !/^(reactor|vvessel|column|cone|tank)$/.test(q.kind)) continue;
      const b = q.model.base || 0, top = b + q.model.H, j = q.model.jacketAt;
      bodies.push({ x: q.pos[0], z: q.pos[2], R: j ? j.r : q.model.R, y0: q.pos[1] + b, y1: q.pos[1] + top });
      if (q.model.driveR) bodies.push({ x: q.pos[0], z: q.pos[2], R: q.model.driveR, y0: q.pos[1] + top, y1: q.pos[1] + q.local.y1 });
    }
    function hitsBody(a, b, c, m) {
      if (Math.max(a[1], b[1]) < c.y0 - m || Math.min(a[1], b[1]) > c.y1 + m) return false;
      const dx = b[0] - a[0], dz = b[2] - a[2], l2 = dx * dx + dz * dz;
      const t = l2 > 1e-9 ? clamp(((c.x - a[0]) * dx + (c.z - a[2]) * dz) / l2, 0, 1) : 0;
      return Math.hypot(a[0] + dx * t - c.x, a[2] + dz * t - c.z) < c.R + m;
    }
    /** Number of solid bodies a path runs through. The stub of a top / bottom nozzle stands on its own head. */
    function bodyHits(pts, r, A, B2) {
      let n = 0;
      for (let i = 1; i < pts.length; i++) {
        if ((i === 1 && A.dir && Math.abs(A.dir[1]) > 0.5) || (i === pts.length - 1 && B2.dir && Math.abs(B2.dir[1]) > 0.5)) continue;
        for (const c of bodies) if (hitsBody(pts[i - 1], pts[i], c, r + 0.02)) n++;
      }
      return n;
    }
    /** Vessel a horizontal nozzle belongs to. */
    const ownVessel = P => (P.dir && P.dir[1] === 0 && P.base ? eqs.find(q => q.model.R && /^(reactor|vvessel)$/.test(q.kind) && q === P.vessel) : null);
    function scorePath(pts, r, skipFirst, skipLast) {
      let len = 0, hits = 0, lanes = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const l = V.len(V.sub(b, a));
        len += l;
        if (l < 1e-4) continue;
        if (!(i === 1 && skipFirst) && !(i === pts.length - 1 && skipLast)) {
          for (const ob of obstacles) if (segHitsBox(a, b, ob, r + 0.04)) hits++;
        }
        lanes += laneConflicts(a, b, r);
      }
      return len + (pts.length - 2) * 0.35 + hits * 40 + lanes * 6;
    }
    function route(A, B2, r) {
      const a = A.pos, b = B2.pos;
      // a fitting straight in front of its nozzle (also on a header that runs at an angle)
      if (A.dir && B2.dir) {
        const ab = V.sub(b, a), l = V.len(ab), u = l > 1e-4 ? V.mul(ab, 1 / l) : null;
        if (u && l < 1.5 && u[0] * A.dir[0] + u[1] * A.dir[1] + u[2] * A.dir[2] > 0.999 && u[0] * B2.dir[0] + u[1] * B2.dir[1] + u[2] * B2.dir[2] < -0.999) return [a.slice(), b.slice()];
      }
      const a1 = A.dir ? V.add(a, V.mul(A.dir, STUB)) : a.slice();
      const b1 = B2.dir ? V.add(b, V.mul(B2.dir, STUB)) : b.slice();
      const cands = new Set([a1[1], b1[1]]);
      for (let e = 0.6; e <= maxTop + 1.6; e += 0.4) cands.add(Math.round(e * 100) / 100);
      cands.add(maxTop + 1.0);
      let best = null;
      const around = [ownVessel(A), ownVessel(B2)].filter((v, i, l) => v && l.indexOf(v) === i);
      for (const E of cands) {
        if (A.dir && A.dir[1] > 0.5 && E < a1[1] - 1e-6) continue;
        if (A.dir && A.dir[1] < -0.5 && E > a1[1] + 1e-6) continue;
        if (B2.dir && B2.dir[1] > 0.5 && E < b1[1] - 1e-6) continue;
        if (B2.dir && B2.dir[1] < -0.5 && E > b1[1] + 1e-6) continue;
        const p1 = [a1[0], E, a1[2]], p2 = [b1[0], E, b1[2]];
        const tryPath = (mids, extra) => {
          const pts = simplify3([a, a1, p1, ...mids, p2, b1, b]);
          const s = scorePath(pts, r, !!A.dir, !!B2.dir) + extra + bodyHits(pts, r, A, B2) * 300;
          if (!best || s < best.s) best = { s, pts };
        };
        for (const xFirst of [true, false]) {
          // prefer leaving along a horizontal nozzle direction
          tryPath([xFirst ? [b1[0], E, a1[2]] : [a1[0], E, b1[2]]], A.dir && A.dir[1] === 0 && xFirst !== (Math.abs(A.dir[0]) > 0.5) ? 0.6 : 0);
        }
        // side nozzles: ways round their vessel, in front of it or behind its platform
        for (const v of around) {
          const zs = [v.pos[2] + v.model.R * 1.06 + 0.45 + r, Math.min(v.box.z0, v.pos[2] - v.model.R * 1.06) - 0.3 - r];
          for (const z of zs) tryPath([[a1[0], E, z], [b1[0], E, z]], 0);
        }
      }
      return best ? best.pts : simplify3([a, a1, b1, b]);
    }
    function registerSegs(pts, r) { for (let i = 1; i < pts.length; i++) placedSegs.push({ a: pts[i - 1], b: pts[i], r }); }

    /* ---------- route runs in dependency order (tee hosts first) */
    const pieceGeo = new Map(); // pipe id -> {pts3, r, run}
    const inlineOn = {};        // item id -> {pos, dir}
    const runNeedsTee = run => [run.start, run.end].some(e => e && e.port === 'tee');
    const teeReady = e => !e || e.port !== 'tee' || pieceGeo.has(e.item) || !pipeById.has(e.item);
    const pending = runs.slice().sort((x, y) => (runNeedsTee(x) ? 1 : 0) - (runNeedsTee(y) ? 1 : 0));
    function teePoint(e, pt2, toward) {
      const host = pieceGeo.get(e.item);
      const hp = pipeById.get(e.item);
      if (!host || !hp) {
        const p = plan(pt2[0], pt2[1]);
        return { pos: [p[0], 1.0, p[2]], dir: null };
      }
      const f = fractionOn2(host.pts2, pt2);
      const at = atArc(host.pts3, f * polyLen(host.pts3));
      // leave perpendicular to the host segment, toward the other end
      const d = at.dir;
      const opts = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].filter(v => Math.abs(v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) < 0.5);
      let best = opts[0], bs = -Infinity;
      const tv = V.sub(toward, at.p);
      for (const o of opts) { const s = o[0] * tv[0] + o[1] * tv[1] + o[2] * tv[2]; if (s > bs) { bs = s; best = o; } }
      return { pos: at.p, dir: best, tee: true, hostR: host.r };
    }
    let guardLoop = 0;
    while (pending.length && guardLoop++ < 1000) {
      let idx = pending.findIndex(run => teeReady(run.start) && teeReady(run.end));
      if (idx < 0) idx = 0; // cycle: resolve with a fallback
      const run = pending.splice(idx, 1)[0];
      const r = run.r;
      // ends (non-tee first so tees can aim at them)
      const guessS = endElevationGuess(run.end), guessE = endElevationGuess(run.start);
      let A = run.start && run.start.port === 'tee' ? null : endPoint(run.start, run.startPt2, guessS);
      let Bn = run.end && run.end.port === 'tee' ? null : endPoint(run.end, run.endPt2, guessE);
      const fallbackPos = pt2 => { const p = plan(pt2[0], pt2[1]); return [p[0], 1.0, p[2]]; };
      if (!A) A = teePoint(run.start, run.startPt2, Bn ? Bn.pos : fallbackPos(run.endPt2));
      if (!Bn) Bn = teePoint(run.end, run.endPt2, A.pos);
      if (A.tee && Bn && !Bn.tee && A.pos[1] === 1.0 && !pieceGeo.has(run.start.item)) A.pos[1] = Bn.pos[1];
      const pts = route(A, Bn, r);
      registerSegs(pts, r);
      const total = polyLen(pts);
      // in-line items along the route at the fractions they have on the P&ID
      const len2 = run.pieces.reduce((s, pc) => s + pc.len2, 0) || 1;
      let acc2 = 0;
      const slots = [];
      run.items.forEach((id, i) => {
        acc2 += run.pieces[i].len2;
        const spec = inlineSpec(rec[id].def);
        slots.push({ id, f: acc2 / len2, len: spec.len, spec });
      });
      const segs = [];
      { let s = 0; for (let i = 1; i < pts.length; i++) { const l = V.len(V.sub(pts[i], pts[i - 1])); segs.push({ s0: s, s1: s + l }); s += l; } }
      const bendM = r * 3 + 0.04;
      let prevEnd = 0.02;
      const placed = [];
      slots.forEach((sl, k) => {
        const remaining = slots.slice(k + 1).reduce((s, q) => s + q.len + 0.08, 0);
        let want = Math.max(sl.f * total, prevEnd + sl.len / 2 + 0.06);
        want = Math.min(want, total - remaining - sl.len / 2 - 0.02);
        let pos = null;
        for (const sg of segs) {
          const lo = Math.max(sg.s0 + (sg.s0 > 0 ? bendM : 0.02) + sl.len / 2, prevEnd + sl.len / 2 + 0.04);
          const hi = sg.s1 - (sg.s1 < total - 1e-6 ? bendM : 0.02) - sl.len / 2;
          if (hi < lo) continue;
          if (want <= hi) { pos = Math.max(want, lo); break; }
        }
        if (pos === null) {
          // fall back: the latest fitting position before `want`, else just `want`
          for (let i = segs.length - 1; i >= 0; i--) {
            const sg = segs[i];
            const lo = Math.max(sg.s0 + (sg.s0 > 0 ? bendM : 0.02) + sl.len / 2, prevEnd + sl.len / 2 + 0.04);
            const hi = sg.s1 - (sg.s1 < total - 1e-6 ? bendM : 0.02) - sl.len / 2;
            if (hi >= lo && lo <= total - remaining) { pos = Math.min(hi, Math.max(lo, want)); break; }
          }
        }
        if (pos === null) pos = clamp(want, prevEnd + sl.len / 2, Math.max(prevEnd + sl.len / 2, total - sl.len / 2));
        prevEnd = pos + sl.len / 2;
        const at = atArc(pts, pos);
        placed.push({ id: sl.id, s: pos, len: sl.len, p: at.p, dir: at.dir, spec: sl.spec });
        inlineOn[sl.id] = { pos: at.p, dir: at.dir, spec: sl.spec, r, fluid: run.fluid };
      });
      // pieces between the items
      let s0 = 0;
      run.pieces.forEach((pc, i) => {
        const s1 = i < placed.length ? placed[i].s - placed[i].len / 2 : total;
        const sub = simplify3(subPoly(pts, s0, Math.max(s0, s1)));
        pieceGeo.set(pc.pipe.id, { pts3: sub, pts2: pc.pts2, r, run, fluid: run.fluid, insulated: isInsulated(pc.pipe) || run.insulated });
        if (i < placed.length) s0 = placed[i].s + placed[i].len / 2;
      });
      run.pts3 = pts;
      run.A = A; run.B = Bn;
    }

    /* ---------- THREE objects */
    const registerObject = (id, group, kind, center, label) => {
      group.userData.itemId = id;
      root.add(group);
      const meshes = [];
      group.traverse(o => { if (o.isMesh) { o.userData.itemId = id; meshes.push(o); } });
      const prev = objects.get(id);
      if (prev) { prev.groups.push(group); prev.meshes.push(...meshes); return prev; }
      const o = { id, groups: [group], meshes, kind, center, label };
      objects.set(id, o);
      return o;
    };

    // equipment (+ nozzle necks for connected ports)
    for (const r of eqs) {
      const kit = r.model.kit;
      const used = new Set((adj.get(r.id) || []).filter(a => !isSignal(a.pipe)).map(a => (a.end === 0 ? a.pipe.from : a.pipe.to).port));
      // reactors and vertical vessels show every nozzle of the P&ID; the ones without a pipe get a blind flange
      const all = new Set(used);
      if (/^(reactor|vvessel)$/.test(r.kind)) r.ports.forEach(p => { if (p.kind !== 'signal') all.add(p.id); });
      for (const p of r.ports) if (p.header) { all.add(p.header.base); used.add(p.header.base); all.add(p.id); }
      const vec = v => new THREE.Vector3(...(r.model.mirror ? [-v[0], v[1], v[2]] : v));
      for (const baseId of Object.keys(r.model.headers || {})) {
        // riser from the nozzle flange and the cross pipe with end caps
        const H = headerAt(r.model, r.ctx, baseId);
        if (!H) continue;
        const face = V.add(H.from, V.mul(H.dir, NECK));
        kit.rod('steel', H.r, vec(face), vec(H.mid), 16);
        kit.rod('steelDark', H.r * 1.7, vec(V.add(face, V.mul(H.dir, 0.018))), vec(V.add(face, V.mul(H.dir, 0.053))), 18);
        kit.rod('steel', H.r, vec(V.add(H.mid, V.mul(H.axis, H.a))), vec(V.add(H.mid, V.mul(H.axis, H.z))), 18);
        for (const e of [H.a, H.z]) { const c = V.add(H.mid, V.mul(H.axis, e)); kit.sphere('steel', H.r, H.r, H.r, c[0] * (r.model.mirror ? -1 : 1), c[1], c[2], 14); }
      }
      for (const portId of all) {
        const n = eqNozzle(r, portId);
        if (!n.dir) continue;
        const onHeader = (r.ports.find(q => q.id === portId) || {}).header;
        const isBase = r.model.headers && r.model.headers[portId];
        const pr = Math.max(0.04, nozzleRadius(r.item, portId), ...((adj.get(r.id) || []).filter(a => (a.end === 0 ? a.pipe.from : a.pipe.to).port === portId).map(a => pipeRadius(a.pipe))), isBase ? isBase.r / 1.08 : 0) * 1.08;
        const loc = V.sub(n.pos, r.pos);
        if (r.model.mirror) loc[0] = -loc[0];
        const dirL = n.dir.slice(); if (r.model.mirror) dirL[0] = -dirL[0];
        const inner = V.sub(loc, V.mul(dirL, NECK + (onHeader ? 0 : Math.min(r.model.W, r.model.H) * 0.3)));
        kit.rod(r.kind === 'pump' || r.kind === 'pumppd' || r.kind === 'pumprecip' ? 'pump' : 'steel', pr, new THREE.Vector3(...inner), new THREE.Vector3(...loc), 16);
        const fl = V.sub(loc, V.mul(dirL, 0.02));
        kit.rod('steelDark', pr * 1.7, new THREE.Vector3(...fl), new THREE.Vector3(...V.add(fl, V.mul(dirL, 0.035))), 18);
        if (!used.has(portId)) {
          const at = d => new THREE.Vector3(...V.add(fl, V.mul(dirL, d)));
          kit.rod('steel', pr * 1.7, at(0.04), at(0.07), 18);
          kit.rod('steelDark', pr * 0.5, at(0.07), at(0.085), 12);
        }
      }
      const g = kit.build();
      g.position.set(r.pos[0], r.pos[1], r.pos[2]);
      if (r.model.mirror) g.scale.x = -1;
      const top = r.box.y1;
      const center = [(r.box.x0 + r.box.x1) / 2, (r.box.y0 + top) / 2, (r.box.z0 + r.box.z1) / 2];
      registerObject(r.id, g, 'equipment', center, {
        tag: r.item.tag || '', desc: capText(r) + (r.item.desc || (r.item.props && r.item.props.service) || r.def.name), major: true,
        pos: [center[0], top + 0.45, center[2]],
      });
    }
    // building floors: steel structure + grating slab under equipment above ground
    const floorsBuilt = safe(() => floorStructures(eqs, doc.settings), null);
    if (floorsBuilt) { root.add(floorsBuilt.group); labels.push(...floorsBuilt.labels); }

    // aliases (merged drivers) highlight with their machine
    for (const r of Object.values(rec)) {
      if (r.role === 'alias' && objects.has(r.aliasOf)) objects.set(r.id, Object.assign({}, objects.get(r.aliasOf), { id: r.id, alias: r.aliasOf }));
    }

    // pipes
    let pipeCount = 0;
    const labelledLines = new Set();
    for (const [pid, pg] of pieceGeo) {
      const pipe = pipeById.get(pid);
      if (!pipe || pg.pts3.length < 2 || polyLen(pg.pts3) < 0.01) continue;
      const ins = pg.insulated && settings.insulation;
      const kit = new Kit();
      const rr = ins ? pg.r + 0.035 : pg.r;
      tubeInto(kit, pg.pts3, rr, pipeMat(pg.fluid, ins), pg.run && pg.run.A && pg.run.A.tee && pg.pts3 === pg.pts3);
      // tee junction ball at tee starts / ends
      for (const e of [pg.run.A, pg.run.B]) {
        if (e && e.tee && (V.eq(e.pos, pg.pts3[0], 0.02) || V.eq(e.pos, pg.pts3[pg.pts3.length - 1], 0.02))) {
          kit.sphere(pipeMat(pg.fluid, ins), Math.max(rr, e.hostR || 0) * 1.12, Math.max(rr, e.hostR || 0) * 1.12, Math.max(rr, e.hostR || 0) * 1.12, ...e.pos, 14);
        }
      }
      if (settings.supports && !(PID.Walk3D && PID.Walk3D.ownsSupports && PID.Walk3D.ownsSupports())) supportsInto(kit, pg.pts3, rr, obstacles); // js/walk3d.js builds racks + supports itself
      const g = kit.build();
      fluidsUsed.add(pg.fluid);
      const mid = atArc(pg.pts3, polyLen(pg.pts3) / 2).p;
      const lbl = pipe.lineNo && pipe.showLabel !== false && !labelledLines.has(pipe.lineNo);
      if (lbl) labelledLines.add(pipe.lineNo);
      registerObject(pid, g, 'pipe', mid, lbl ? { tag: pipe.lineNo, minor: true, pipe: true, pos: V.add(mid, [0, pg.r + 0.18, 0]) } : null);
      pipeCount++;
    }

    /** Turn / move an in-line item model (flow +x, stem +y) to pos along dir. Returns its stem direction. */
    const orientItem = (g, pos, dir) => {
      const d = new THREE.Vector3(...dir);
      const up = Math.abs(d.y) > 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
      if (up.z) {
        // on a reactor head the stem / handwheel points outward, away from the drive
        const e = eqs.find(q => q.model.driveR && Math.hypot(pos[0] - q.pos[0], pos[2] - q.pos[2]) < q.model.R * 1.2 && pos[1] > q.pos[1] + q.model.base + q.model.H * 0.7);
        const ox = e ? pos[0] - e.pos[0] : 0, oz = e ? pos[2] - e.pos[2] : 0, l = Math.hypot(ox, oz);
        if (l > 0.05) up.set(ox / l, 0, oz / l);
      }
      const zz = new THREE.Vector3().crossVectors(d, up).normalize();
      const yy = new THREE.Vector3().crossVectors(zz, d).normalize();
      const m = new THREE.Matrix4().makeBasis(d, yy, zz);
      g.quaternion.setFromRotationMatrix(m);
      g.position.set(...pos);
      return [yy.x, yy.y, yy.z];
    };

    // in-line items
    for (const [id, on] of Object.entries(inlineOn)) {
      const r = rec[id];
      const kit = inlineKit(on.spec, on.r, { tap: /orifice|venturi|pitot/.test(r.def.id || ''), mat: pipeMat(on.fluid, false) });
      const g = kit.build();
      const up = orientItem(g, on.pos, on.dir);
      registerObject(id, g, 'inline', on.pos, r.item.showTag !== false && r.item.tag ? { tag: r.item.tag, minor: true, pos: V.add(on.pos, [0, on.r * 3 + 0.45, 0]) } : null);
      r.pos = on.pos;
      r.up = up;
    }
    // items that should have been in-line but were not reached (isolated loops): place by plan
    for (const r of Object.values(rec)) {
      if (r.role === 'inline' && !r.pos) { const p = plan(r.item.x, r.item.y); r.pos = pushOut([p[0], 1.0, p[2]]); r.role = 'terminal'; }
    }

    // connectors, terminals, junctions
    for (const r of Object.values(rec)) {
      if (!r.pos || (r.role !== 'connector' && r.role !== 'terminal' && r.role !== 'junction')) continue;
      const kit = new Kit();
      const id = r.def.id || '';
      if (r.role === 'connector') {
        // battery limit marker: post + sign; the pipe ends at a blind flange
        const p = r.pos;
        const runs1 = runs.filter(run => (run.start && run.start.item === r.id) || (run.end && run.end.item === r.id));
        const rr = runs1.length ? runs1[0].r : 0.05;
        const port = r.ports.find(q => q.kind !== 'signal') || r.ports[0];
        const dir = port ? (PLANDIR[port.dir] || [1, 0, 0]) : [1, 0, 0];
        const back = V.sub(p, V.mul(dir, 0.15));
        kit.rod('steelDark', rr * 1.8, new THREE.Vector3(...back), new THREE.Vector3(...V.add(back, V.mul(dir, 0.05))), 18);
        kit.rod(pipeMat(runs1.length ? runs1[0].fluid : 'process', false), rr, new THREE.Vector3(...back), new THREE.Vector3(...V.add(back, V.mul(dir, 0.15))), 14);
        const sx = back[0] - dir[2] * 0.35, sz = back[2] + dir[0] * 0.35;
        const sy = Math.max(1.3, p[1] + 0.6);
        kit.cyl('blpost', 0.025, sy, sx, sy / 2, sz, 'y', 8);
        kit.box('concrete', 0.2, 0.06, 0.2, sx, 0.03, sz);
        kit.box('sign', 0.5, 0.28, 0.025, sx, sy, sz + 0.015);
        kit.box('guard', 0.54, 0.32, 0.02, sx, sy, sz);
        const txt = (r.item.props && (r.item.props.text || r.item.props.stream || r.item.props.ref)) || r.item.tag || 'BATTERY LIMIT';
        const ref = r.item.props && r.item.props.ref && r.item.props.ref !== txt ? r.item.props.ref : '';
        const g = kit.build();
        registerObject(r.id, g, 'connector', p, { tag: txt, desc: ref, connector: true, pos: [sx, sy + 0.3, sz] });
        continue;
      }
      const p = r.pos;
      const d = r.dirOut || [0, -1, 0];
      if (r.dirOut && isEndValve(r)) {
        const run = runs.find(q => (q.start && q.start.item === r.id) || (q.end && q.end.item === r.id));
        const spec = inlineSpec(r.def), out = V.mul(d, -1), pos = V.add(p, V.mul(out, spec.len / 2));
        const g = inlineKit(spec, run ? run.r : 0.05, { mat: pipeMat(run ? run.fluid : 'process', false) }).build();
        r.up = orientItem(g, pos, out);
        registerObject(r.id, g, 'terminal', pos, r.item.tag && r.item.showTag !== false ? { tag: r.item.tag, minor: true, pos: V.add(pos, [0, 0.45, 0]) } : null);
        continue;
      }
      if (/vent/.test(id)) {
        kit.cyl('steel', 0.04, 0.3, p[0], p[1] + 0.15, p[2], 'y', 12);
        kit.add(G.torus(0.09, 0.04, Math.PI, 12), mat('steel'), new THREE.Vector3(p[0] + 0.09, p[1] + 0.3, p[2]), new THREE.Quaternion());
        kit.cyl('steel', 0.04, 0.08, p[0] + 0.18, p[1] + 0.26, p[2], 'y', 12);
      } else if (/drain/.test(id)) {
        kit.frustum('steelDark', 0.05, 0.14, 0.16, p[0], Math.max(0.08, p[1] - 0.08), p[2], 'y', 16);
      } else if (/gauge|sample/.test(id)) {
        kit.cyl('steel', 0.015, 0.12, p[0], p[1], p[2], 'y', 6);
        kit.cyl('dial', 0.07, 0.04, p[0], p[1] + 0.12, p[2], 'z', 18);
        kit.cyl('steelDark', 0.075, 0.035, p[0], p[1] + 0.12, p[2] - 0.01, 'z', 18);
      } else if (/relief|pvrv|silencer|flamearrestor/.test(id)) {
        kit.sphere('valve', 0.12, 0.12, 0.12, p[0], p[1], p[2], 14);
        kit.frustum('wheel', 0.1, 0.06, 0.3, p[0], p[1] + 0.2, p[2], 'y', 14);
      } else if (r.role === 'junction') {
        kit.sphere('valve', 0.14, 0.14, 0.14, p[0], p[1], p[2], 16);
        kit.cyl('steel', 0.015, 0.2, p[0], p[1] + 0.2, p[2], 'y', 6);
        kit.box('wheel', 0.22, 0.02, 0.03, p[0] + 0.1, p[1] + 0.3, p[2]);
      } else {
        kit.cyl('steelDark', 0.08, 0.05, p[0], p[1], p[2], Math.abs(d[0]) > 0.5 ? 'x' : Math.abs(d[2]) > 0.5 ? 'z' : 'y', 16);
      }
      const g = kit.build();
      registerObject(r.id, g, r.role, p, r.item.tag && r.item.showTag !== false ? { tag: r.item.tag, minor: true, pos: V.add(p, [0, 0.45, 0]) } : null);
    }

    /* ---------- instruments */
    const sigPipes = pipes.filter(isSignal);
    const instr = Object.values(rec).filter(r => r.role === 'instrument');
    const placedInst = [];
    function anchorOf(r, conn, pt2) {
      // 3D point + 2D reference of the item at the other end of a signal line
      if (!conn) return null;
      if (conn.port === 'tee') {
        const host = pieceGeo.get(conn.item);
        if (!host) return null;
        const f = fractionOn2(host.pts2, pt2);
        return { p: atArc(host.pts3, f * polyLen(host.pts3)).p, p2: pt2, process: true };
      }
      const o = rec[conn.item];
      if (!o) return null;
      if (o.role === 'equipment') {
        const n = eqNozzle(o, conn.port);
        const port = o.ports.find(q => q.id === conn.port);
        if (port && port.kind === 'signal' && o.model.motorPos) {
          const mp = o.model.motorPos.slice(); if (o.model.mirror) mp[0] = -mp[0];
          return { p: V.add(o.pos, mp), p2: [o.item.x, o.item.y], equip: o };
        }
        return { p: n.pos, dir: n.dir, p2: port ? [port.x, port.y] : [o.item.x, o.item.y], process: !port || port.kind !== 'signal', equip: o };
      }
      if (!o.pos) return null;
      const top = o.role === 'inline' && o.up ? V.add(o.pos, V.mul(o.up, inlineSpec(o.def).kind === 'cv' ? 0.62 : 0.25)) : o.pos;
      return { p: top, p2: [o.item.x, o.item.y], process: o.role !== 'instrument', inst: o.role === 'instrument', node: o };
    }
    const sigOf = id => sigPipes.filter(p => (p.from && p.from.item === id) || (p.to && p.to.item === id));
    for (let pass = 0; pass < 4; pass++) {
      for (const r of instr) {
        if (r.pos) continue;
        let best = null, rank = 9;
        for (const sp of sigOf(r.id)) {
          const atFrom = sp.from && sp.from.item === r.id;
          const other = atFrom ? sp.to : sp.from;
          const pt2 = atFrom ? sp.points[sp.points.length - 1] : sp.points[0];
          const a = anchorOf(r, other, pt2);
          if (!a) continue;
          const k = sp.lineType === 'connection' && a.process ? 0 : a.process ? 1 : a.inst ? 3 : 2;
          if (k < rank) { rank = k; best = a; }
        }
        if (!best && pass < 3) continue;
        let p;
        if (best) {
          const d2 = [r.item.x - best.p2[0], r.item.y - best.p2[1]];
          if (best.dir && best.dir[1] > 0.5) p = V.add(best.p, [clamp(d2[0] * 0.006, -0.5, 0.5), 0.45, 0]);
          else p = V.add(best.p, [clamp(d2[0] * 0.012, -1.6, 1.6), clamp(-d2[1] * 0.01, -0.9, 1.4), 0.6]);
          if (best.equip && best.dir && best.dir[1] === 0) p = V.add(best.p, [best.dir[0] * 0.55, clamp(-d2[1] * 0.004, -0.4, 0.4), 0.25]);
        } else {
          const q = plan(r.item.x, r.item.y);
          p = [q[0], 1.4, q[2]];
        }
        p[1] = Math.max(0.6, p[1]);
        p = pushOut(p);
        for (let k = 0; k < 8 && placedInst.some(o => V.len(V.sub(o, p)) < 0.32); k++) p = V.add(p, [0.34, 0, 0]);
        placedInst.push(p);
        r.pos = p;
        r.anchor = best;
      }
    }
    for (const r of instr) {
      if (!r.pos) continue;
      const kit = new Kit();
      const p = r.pos;
      const loc = (r.item.props && r.item.props.loc) || 'field';
      const fn = String((r.item.props && r.item.props.fn) || '');
      const field = loc === 'field' || loc === 'local' || loc === 'localBehind';
      const gauge = field && /^[A-Z]I$|^[A-Z]G$/.test(fn);
      if (gauge) {
        kit.cyl('dial', 0.085, 0.05, p[0], p[1], p[2], 'z', 20);
        kit.cyl('steelDark', 0.092, 0.045, p[0], p[1], p[2] - 0.012, 'z', 20);
        kit.cyl('steel', 0.014, 0.1, p[0], p[1] - 0.12, p[2], 'y', 6);
      } else if (field) {
        kit.box('inst', 0.15, 0.17, 0.12, p[0], p[1], p[2]);
        kit.cyl('instHead', 0.06, 0.08, p[0], p[1] + 0.1, p[2] + 0.02, 'z', 16);
        kit.cyl('glass', 0.035, 0.01, p[0], p[1] + 0.1, p[2] + 0.065, 'z', 14);
      } else {
        kit.box(/dcs|computer|plc/.test(loc) ? 'dcs' : 'panel', 0.22, 0.2, 0.14, p[0], p[1], p[2]);
        kit.box('glass', 0.15, 0.08, 0.01, p[0], p[1] + 0.03, p[2] + 0.072);
      }
      // stand (2" post) for low field instruments that are not hung on a pipe
      if (field && p[1] < 2.2 && !obstacles.some(b => pointInBox([p[0], p[1] - 0.3, p[2]], b, 0.05))) {
        kit.cyl('steel', 0.022, p[1] - 0.1, p[0], (p[1] - 0.1) / 2, p[2] - 0.08, 'y', 8);
        kit.box('steelDark', 0.18, 0.02, 0.18, p[0], 0.01, p[2] - 0.08);
        kit.box('steel', 0.04, 0.04, 0.1, p[0], p[1] - 0.1, p[2] - 0.04);
      }
      const g = kit.build();
      registerObject(r.id, g, 'instrument', p, { tag: r.item.tag || fn, minor: true, inst: true, pos: V.add(p, [0, 0.3, 0]) });
    }

    /* ---------- signal / impulse lines */
    const sigGroup = new THREE.Group();
    sigGroup.name = 'signals';
    const sigPoint = (conn, pt2, toward) => {
      if (!conn) { const p = plan(pt2[0], pt2[1]); return [p[0], 1.4, p[2]]; }
      const o = rec[conn.item];
      if (conn.port === 'tee') {
        const host = pieceGeo.get(conn.item);
        if (host) return atArc(host.pts3, fractionOn2(host.pts2, pt2) * polyLen(host.pts3)).p;
        const hp = pipeById.get(conn.item);
        if (hp && hp._sig3) return atArc(hp._sig3, fractionOn2(hp.points, pt2) * polyLen(hp._sig3)).p;
        const p = plan(pt2[0], pt2[1]); return [p[0], 1.4, p[2]];
      }
      if (!o) { const p = plan(pt2[0], pt2[1]); return [p[0], 1.4, p[2]]; }
      const a = anchorOf(o, conn, pt2);
      if (o.role === 'instrument' && o.pos) return o.pos;
      return a ? a.p : (o.pos || toward);
    };
    for (const sp of sigPipes) {
      const a0 = sigPoint(sp.from, sp.points[0], null);
      const b0 = sigPoint(sp.to, sp.points[sp.points.length - 1], a0);
      if (!a0 || !b0) continue;
      const impulse = sp.lineType === 'connection';
      let pts;
      if (impulse) pts = simplify3([a0, [a0[0], b0[1], a0[2]], [b0[0], b0[1], a0[2]], b0]);
      else {
        const h = Math.max(a0[1], b0[1]) + 0.25;
        pts = simplify3([a0, [a0[0], h, a0[2]], [b0[0], h, a0[2]], [b0[0], h, b0[2]], b0]);
      }
      sp._sig3 = pts;
      signalTypes.add(sp.lineType);
      if (impulse) {
        const kit = new Kit();
        tubeInto(kit, pts, 0.011, mat('stainless'));
        const g = kit.build({ cast: false });
        registerObject(sp.id, g, 'signal', atArc(pts, polyLen(pts) / 2).p, null);
      } else {
        const geom = new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(...p)));
        const col = new THREE.Color(SIGNAL_COLORS[sp.lineType] || '#9aa3ae');
        const dashed = sp.lineType === 'electric' || sp.lineType === 'software';
        const m = dashed ? new THREE.LineDashedMaterial({ color: col, dashSize: 0.18, gapSize: 0.1 }) : new THREE.LineBasicMaterial({ color: col });
        const line = new THREE.Line(geom, m);
        if (dashed) line.computeLineDistances();
        line.userData.itemId = sp.id;
        line.userData.signal = true;
        sigGroup.add(line);
        objects.set(sp.id, { id: sp.id, groups: [], meshes: [], lines: [line], kind: 'signal', center: atArc(pts, polyLen(pts) / 2).p, label: null });
      }
    }
    sp_cleanup(sigPipes);
    sigGroup.visible = settings.signals;
    root.add(sigGroup);

    // collect labels
    objects.forEach(o => { if (o.label && !o.alias) labels.push(Object.assign({ id: o.id }, o.label)); });

    const box = new THREE.Box3();
    root.children.forEach(ch => { if (ch !== sigGroup) box.expandByObject(ch); });
    return {
      root, objects, labels, fluidsUsed, signalTypes, sigGroup, bounds: box.isEmpty() ? null : box,
      pipes3: pieceGeo, obstacles, // routed process pipe pieces (id -> {pts3, r, fluid}) + equipment boxes: js/walk3d.js
      stats: { equipment: eqs.length, pipes: pipeCount, inline: Object.keys(inlineOn).length, instruments: instr.length },
    };
  }
  /** Floor structures for equipment standing on floors above ground: per floor one grating slab covering its
   *  equipment (+ walkway margin), edge beams, columns down to grade, handrails and a ladder. Not pickable. */
  function floorStructures(eqs, settings) {
    const byFloor = new Map();
    for (const r of eqs) {
      if (!r.floor || r.floor.elev < 0.5 || r.stackOn) continue;   // a hopper on its equipment needs no floor of its own
      if (!byFloor.has(r.floor.index)) byFloor.set(r.floor.index, []);
      byFloor.get(r.floor.index).push(r);
    }
    if (!byFloor.size) return null;
    const THREE = T();
    const floors = PID.Model.floorsOf(settings);
    const kit = new Kit();
    const labels = [];
    const M = 1.2; // walkway around the equipment
    const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
    byFloor.forEach((list, fi) => {
      const E = list[0].floor.elev;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const r of list) {
        x0 = Math.min(x0, r.pos[0] + r.local.x0); x1 = Math.max(x1, r.pos[0] + r.local.x1);
        z0 = Math.min(z0, r.pos[2] + r.local.z0); z1 = Math.max(z1, r.pos[2] + r.local.z1);
      }
      x0 -= M; x1 += M; z0 -= M; z1 += M;
      const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      // slab (top at the floor elevation) + edge beams
      kit.box('grating', w, 0.08, d, cx, E - 0.04, cz);
      kit.box('struct', w, 0.25, 0.18, cx, E - 0.205, z0 + 0.09); kit.box('struct', w, 0.25, 0.18, cx, E - 0.205, z1 - 0.09);
      kit.box('struct', 0.18, 0.25, d, x0 + 0.09, E - 0.205, cz); kit.box('struct', 0.18, 0.25, d, x1 - 0.09, E - 0.205, cz);
      // columns on the perimeter (max ~6 m apart) down to grade, with base plates on concrete pads
      const nx = Math.max(1, Math.ceil(w / 6)), nz = Math.max(1, Math.ceil(d / 6));
      const cols = [];
      for (let i = 0; i <= nx; i++) { const x = x0 + 0.12 + (w - 0.24) * i / nx; cols.push([x, z0 + 0.12], [x, z1 - 0.12]); }
      for (let k = 1; k < nz; k++) { const z = z0 + 0.12 + (d - 0.24) * k / nz; cols.push([x0 + 0.12, z], [x1 - 0.12, z]); }
      for (const [x, z] of cols) {
        kit.box('struct', 0.2, E - 0.08, 0.2, x, (E - 0.08) / 2, z);
        kit.box('concrete', 0.55, 0.15, 0.55, x, 0.075, z);
      }
      // handrails (knee + top rail) with posts
      const rail = (a, b) => {
        kit.rod('struct', 0.022, V3(a[0], E + 1.05, a[1]), V3(b[0], E + 1.05, b[1]), 6);
        kit.rod('struct', 0.018, V3(a[0], E + 0.55, a[1]), V3(b[0], E + 0.55, b[1]), 6);
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / 1.8));
        for (let i = 0; i <= n; i++) {
          const x = a[0] + (b[0] - a[0]) * i / n, z = a[1] + (b[1] - a[1]) * i / n;
          kit.rod('struct', 0.022, V3(x, E, z), V3(x, E + 1.05, z), 6);
        }
      };
      const xi = x0 + 0.05, xa = x1 - 0.05, zi = z0 + 0.05, za = z1 - 0.05;
      // front edge stops short of the left corner: gap for the ladder
      rail([xi, zi], [xa, zi]); rail([xa, zi], [xa, za]); rail([xa, za], [xi + 1.0, za]); rail([xi, za], [xi, zi]);
      // ladder up the front-left edge
      const lx = xi + 0.5, lz = za + 0.25;
      kit.rod('struct', 0.02, V3(lx - 0.22, 0, lz), V3(lx - 0.22, E + 1.05, lz), 6);
      kit.rod('struct', 0.02, V3(lx + 0.22, 0, lz), V3(lx + 0.22, E + 1.05, lz), 6);
      for (let y = 0.3; y < E; y += 0.3) kit.rod('struct', 0.012, V3(lx - 0.22, y, lz), V3(lx + 0.22, y, lz), 5);
      const f = floors[fi] || { name: `Floor ${fi}`, elev: E };
      labels.push({ id: `floor:${fi}`, tag: f.name, desc: PID.Model.fmtElev(E), major: true, connector: true, pos: [x0 + 0.3, E + 1.3, z1 - 0.1] });
    });
    const group = kit.build();
    group.name = 'floors';
    return { group, labels };
  }

  function sp_cleanup(list) { for (const p of list) delete p._sig3; }

  /** Tube along an orthogonal polyline with elbows. */
  function tubeInto(kit, pts, r, m) {
    const THREE = T();
    const n = pts.length;
    if (n < 2) return;
    const dirs = [], lens = [];
    for (let i = 1; i < n; i++) { const d = V.sub(pts[i], pts[i - 1]); lens.push(V.len(d)); dirs.push(V.norm(d)); }
    const bend = new Array(n).fill(0);
    for (let i = 1; i < n - 1; i++) bend[i] = Math.max(0, Math.min(r * 3, lens[i - 1] / 2, lens[i] / 2));
    for (let i = 0; i < n - 1; i++) {
      const a = V.add(pts[i], V.mul(dirs[i], bend[i]));
      const b = V.sub(pts[i + 1], V.mul(dirs[i], bend[i + 1]));
      if (V.len(V.sub(b, a)) > 1e-4) kit.rod(m, r, new THREE.Vector3(...a), new THREE.Vector3(...b), 14);
    }
    for (let i = 1; i < n - 1; i++) {
      const R = bend[i];
      const d1 = dirs[i - 1], d2 = dirs[i];
      const dot = d1[0] * d2[0] + d1[1] * d2[1] + d1[2] * d2[2];
      if (R < r * 1.05 || Math.abs(dot) > 0.01) { kit.sphere(m, r, r, r, ...pts[i], 12); continue; }
      const C = pts[i];
      const O = V.add(V.sub(C, V.mul(d1, R)), V.mul(d2, R));
      const u = new THREE.Vector3(-d2[0], -d2[1], -d2[2]);
      const v = new THREE.Vector3(d1[0], d1[1], d1[2]);
      const w = new THREE.Vector3().crossVectors(u, v);
      const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, v, w));
      const Rq = Math.round(R * 1000) / 1000, rq = Math.round(r * 1000) / 1000;
      kit.add(G.torus(Rq, rq, Math.PI / 2, 8), m, new THREE.Vector3(...O), q);
    }
  }

  /** Simple T-post pipe supports under long elevated horizontal runs. */
  function supportsInto(kit, pts, r, obstacles) {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (Math.abs(a[1] - b[1]) > 1e-3 || a[1] < 1.8) continue;
      const L = V.len(V.sub(b, a));
      if (L < 4.5) continue;
      const n = Math.max(1, Math.floor(L / 6.5));
      for (let k = 1; k <= n; k++) {
        const p = V.lerp(a, b, k / (n + 1));
        const y = p[1] - r;
        // the risers already carry the pipe near the ends; keep clear of equipment
        if (Math.min(V.len(V.sub(p, a)), V.len(V.sub(p, b))) < 2.2) continue;
        if (obstacles.some(o => segHitsBox([p[0], 0.05, p[2]], [p[0], y - 0.05, p[2]], o, 0.5))) continue;
        kit.box('support', 0.09, y, 0.09, p[0], y / 2, p[2]);
        const horiz = Math.abs(a[0] - b[0]) > 1e-3;
        kit.box('support', horiz ? 0.07 : 0.45, 0.07, horiz ? 0.45 : 0.07, p[0], y - 0.035, p[2]);
        kit.box('concrete', 0.3, 0.1, 0.3, p[0], 0.05, p[2]);
      }
    }
  }

  /* ================================================================================================================
   * Viewer
   * ============================================================================================================== */

  const st = {
    inited: false, active: false, ready: false, failed: false,
    el: null, canvasHost: null, labelsEl: null, tooltip: null, legendEl: null, toggleEl: null, barEl: null, emptyEl: null,
    renderer: null, scene: null, camera: null, plant: null, ground: null, grid: null, sun: null, hemi: null,
    stale: true, rebuildTimer: 0, rafId: 0, needsRender: false,
    orbit: null, hoverId: null, selIds: new Set(), labelNodes: new Map(),
    raycaster: null, pointer: null, docRev: -1, lastFitKey: '', fpsProbe: null,
    frameHooks: [], clickHook: null,
  };

  function doc() { return PID.app && PID.app.doc; }
  function editor() { return PID.Editor; }

  /* ---------------------------------------------------------------- DOM */

  function buildDOM() {
    const center = document.getElementById('center');
    if (!center) return false;
    // the P&ID | 3D toggle (visible in both modes)
    const tg = UI.el('div', { class: 'seg v3d-toggle', role: 'tablist', 'aria-label': 'View' });
    const b2 = UI.el('button', { type: 'button', role: 'tab', 'aria-selected': 'true', dataset: { mode: 'pid' }, html: UI.icon('layers', 14) + '<span>P&amp;ID</span>' });
    const b3 = UI.el('button', { type: 'button', role: 'tab', 'aria-selected': 'false', dataset: { mode: '3d' }, html: UI.icon('cube', 14) + '<span>3D</span>' });
    b2.setAttribute('data-tip', 'P&ID drawing');
    b3.setAttribute('data-tip', `3D plant layout (${PID.Commands.format('Ctrl+3')} or ${PID.Commands.format('Alt+3')})`);
    b2.addEventListener('click', () => { hide(); });
    b3.addEventListener('click', () => { show(); });
    b2.addEventListener('mousedown', e => e.preventDefault());
    b3.addEventListener('mousedown', e => e.preventDefault());
    tg.appendChild(b2); tg.appendChild(b3);
    center.appendChild(tg);
    st.toggleEl = tg;

    const el = UI.el('div', { id: 'view3d', class: 'v3d', hidden: true, 'aria-label': '3D plant layout' });
    const host = UI.el('div', { class: 'v3d-canvas', tabindex: '0' });
    const labels = UI.el('div', { class: 'v3d-labels', 'aria-hidden': 'true' });
    const tip = UI.el('div', { class: 'v3d-tip', hidden: true });
    el.appendChild(host);
    el.appendChild(labels);
    el.appendChild(tip);
    el.appendChild(buildBar());
    el.appendChild(buildNav());
    const legend = UI.el('div', { class: 'v3d-legend' });
    el.appendChild(legend);
    const empty = UI.el('div', { class: 'v3d-empty', hidden: true });
    el.appendChild(empty);
    el.appendChild(UI.el('div', { class: 'v3d-hint' }, 'Drag to orbit · Right-drag to pan · Wheel to zoom · Double-click to focus'));
    center.appendChild(el);
    Object.assign(st, { el, canvasHost: host, labelsEl: labels, tooltip: tip, legendEl: legend, emptyEl: empty });
    labels.addEventListener('dblclick', e => {
      const n = e.target.closest('.v3d-label');
      if (n && n.dataset.id) focusOn(n.dataset.id);
    });
    return true;
  }

  function iconBtn(icon, tip, onClick, cls) {
    const b = UI.el('button', { type: 'button', class: `icon-btn sm ${cls || ''}`, 'aria-label': tip, html: UI.icon(icon, 15) });
    b.setAttribute('data-tip', tip);
    b.addEventListener('click', onClick);
    b.addEventListener('mousedown', e => e.preventDefault());
    return b;
  }

  function buildBar() {
    const bar = UI.el('div', { class: 'v3d-bar', role: 'toolbar', 'aria-label': '3D view' });
    bar.appendChild(iconBtn('fit', 'Fit view', () => fit(true)));
    const seg = UI.el('div', { class: 'seg v3d-views' });
    for (const [k, label, tip] of [['iso', 'Iso', 'Isometric view'], ['top', 'Top', 'Plan view (top)'], ['front', 'Front', 'Front elevation'], ['side', 'Side', 'Side elevation']]) {
      const b = UI.el('button', { type: 'button', dataset: { view: k } }, label);
      b.setAttribute('data-tip', tip);
      b.addEventListener('click', () => setView(k));
      b.addEventListener('mousedown', e => e.preventDefault());
      seg.appendChild(b);
    }
    bar.appendChild(seg);
    bar.appendChild(UI.el('span', { class: 'v3d-sep' }));
    const disp = iconBtn('sliders', 'Display options', () => openDisplayMenu(disp));
    disp.setAttribute('aria-haspopup', 'menu');
    bar.appendChild(disp);
    const leg = iconBtn('list', 'Legend', () => { settings.legend = !settings.legend; saveSettings(); refreshLegend(); syncBar(); }, 'v3d-leg-btn');
    bar.appendChild(leg);
    bar.appendChild(iconBtn('camera', 'Save screenshot (PNG)', () => screenshot()));
    st.barEl = bar;
    return bar;
  }

  function buildNav() {
    const nav = UI.el('div', { class: 'v3d-nav', role: 'group', 'aria-label': 'Zoom' });
    nav.appendChild(iconBtn('minus', 'Zoom out', () => zoomBy(1.25)));
    nav.appendChild(iconBtn('plus', 'Zoom in', () => zoomBy(0.8)));
    return nav;
  }

  function syncBar() {
    if (!st.barEl) return;
    const lb = st.barEl.querySelector('.v3d-leg-btn');
    if (lb) lb.setAttribute('aria-pressed', String(!!settings.legend));
  }

  function openDisplayMenu(anchor) {
    const set = (k, v) => { settings[k] = v; saveSettings(); applyDisplay(k); };
    const items = [
      { type: 'header', label: 'Labels' },
      { label: 'All tags', checked: settings.labels === 'all', onClick: () => set('labels', 'all') },
      { label: 'Equipment only', checked: settings.labels === 'equipment', onClick: () => set('labels', 'equipment') },
      { label: 'None', checked: settings.labels === 'none', onClick: () => set('labels', 'none') },
      '-',
      { label: 'Signal lines', checked: !!settings.signals, onClick: () => set('signals', !settings.signals) },
      { label: 'Insulation', checked: !!settings.insulation, onClick: () => set('insulation', !settings.insulation) },
      { label: 'Pipe supports', checked: !!settings.supports, onClick: () => set('supports', !settings.supports) },
      { label: 'Shadows', checked: !!settings.shadows, onClick: () => set('shadows', !settings.shadows) },
      { label: 'Ground grid', checked: !!settings.grid, onClick: () => set('grid', !settings.grid) },
    ];
    UI.dropdown(anchor, items, { align: 'left' });
  }

  function applyDisplay(k) {
    if (k === 'signals' && st.plant && st.plant.sigGroup) st.plant.sigGroup.visible = settings.signals;
    if (k === 'grid' && st.grid) st.grid.visible = settings.grid;
    if (k === 'shadows' && st.renderer) {
      st.renderer.shadowMap.enabled = settings.shadows;
      if (st.sun) st.sun.castShadow = settings.shadows;
      st.renderer.shadowMap.needsUpdate = true;
      st.scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
    }
    if (k === 'insulation' || k === 'supports') { rebuild(); return; }
    if (k === 'labels') layoutLabels();
    requestRender();
  }

  /* ---------------------------------------------------------------- three setup */

  function setupThree() {
    const THREE = T();
    if (!THREE) { failWith('The 3D library (vendor/three.min.js) is not loaded.'); return false; }
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    } catch (e) {
      failWith('WebGL is not available in this browser, so the 3D view cannot be shown.');
      return false;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.shadowMap.enabled = settings.shadows;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false; // the light is fixed to the plant: re-render shadows only after a rebuild
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    st.canvasHost.appendChild(renderer.domElement);
    renderer.domElement.addEventListener('webglcontextlost', e => { e.preventDefault(); failWith('The 3D view lost its graphics context. Switch views to try again.'); });

    const scene = new THREE.Scene();
    safe(() => { scene.environment = makeEnvironment(renderer); });
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 5000);
    const hemi = new THREE.HemisphereLight(0xf1f5fb, 0x8a7f6c, 1.35);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff6e8, 2.4);
    sun.position.set(-30, 60, 40);
    sun.castShadow = settings.shadows;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    scene.add(sun);
    scene.add(sun.target);
    const fill = new THREE.DirectionalLight(0xdfe8ff, 0.55);
    fill.position.set(40, 25, -30);
    scene.add(fill);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ color: 0xd7dad6, roughness: 0.95, metalness: 0 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.userData.ground = true;
    scene.add(ground);

    Object.assign(st, { renderer, scene, camera, sun, hemi, ground, raycaster: new THREE.Raycaster(), pointer: new THREE.Vector2() });
    st.orbit = new Orbit(camera, renderer.domElement);
    applyTheme();
    bindPointer(renderer.domElement);
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => resize()).observe(st.el);
    window.addEventListener('resize', () => resize());
    resize();
    return true;
  }

  /** Soft studio environment (sky gradient + two soft boxes) prefiltered for image based lighting, so painted and
   *  metallic surfaces get believable reflections without any external HDR file. */
  function makeEnvironment(renderer) {
    const THREE = T();
    const pm = new THREE.PMREMGenerator(renderer);
    const env = new THREE.Scene();
    const g = new THREE.SphereGeometry(50, 32, 16);
    const top = new THREE.Color('#f4f7fb'), mid = new THREE.Color('#c9d3de'), bot = new THREE.Color('#6f6858');
    const pos = g.attributes.position;
    const cols = [];
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 50;
      const c = y > 0 ? mid.clone().lerp(top, Math.pow(y, 0.55)) : mid.clone().lerp(bot, Math.pow(-y, 0.45));
      cols.push(c.r, c.g, c.b);
    }
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    const sky = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
    env.add(sky);
    const box = (w, h, x, y, z, k) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k, k * 0.97), side: THREE.DoubleSide }));
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      env.add(m);
    };
    box(36, 14, -22, 34, 22, 3.2);
    box(20, 10, 30, 18, -18, 1.6);
    const tex = pm.fromScene(env, 0.035).texture;
    env.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    pm.dispose();
    return tex;
  }

  function failWith(msg) {
    st.failed = true;
    if (st.emptyEl) {
      st.emptyEl.hidden = false;
      st.emptyEl.innerHTML = '';
      st.emptyEl.appendChild(UI.el('div', { class: 'v3d-empty-card' },
        UI.el('div', { class: 'v3d-empty-icon', html: UI.icon('alert', 22) }),
        UI.el('div', { class: 'v3d-empty-title' }, '3D view unavailable'),
        UI.el('div', { class: 'v3d-empty-text' }, msg)));
    }
  }

  function themeColors() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    return dark
      ? { ground: '#22262d', grid1: '#3b424d', grid2: '#2c323a', fog: '#171a1f', hemiSky: 0xc9d6ea, hemiGnd: 0x3a362f, hemiI: 0.45, sunI: 2.0 }
      : { ground: '#d9dcd8', grid1: '#aab2bb', grid2: '#c4cad0', fog: '#e4e8ed', hemiSky: 0xf1f5fb, hemiGnd: 0x8a7f6c, hemiI: 0.55, sunI: 2.2 };
  }

  function applyTheme() {
    if (!st.scene) return;
    const THREE = T();
    const c = themeColors();
    st.ground.material.color = new THREE.Color(c.ground);
    st.hemi.color = new THREE.Color(c.hemiSky);
    st.hemi.groundColor = new THREE.Color(c.hemiGnd);
    st.hemi.intensity = c.hemiI;
    st.sun.intensity = c.sunI;
    st.scene.fog = new THREE.Fog(new THREE.Color(c.fog), 120, 400);
    rebuildGrid();
    clearHlCache();
    applyHighlights();
    requestRender();
  }

  function rebuildGrid() {
    const THREE = T();
    if (st.grid) { st.scene.remove(st.grid); st.grid.geometry.dispose(); st.grid.material.dispose(); st.grid = null; }
    const b = st.plant && st.plant.bounds;
    const size = b ? Math.ceil(Math.max(b.max.x - b.min.x, b.max.z - b.min.z) / 10) * 10 + 40 : 60;
    const c = themeColors();
    const grid = new THREE.GridHelper(size, size, new THREE.Color(c.grid1), new THREE.Color(c.grid2));
    grid.position.y = 0.004;
    if (b) grid.position.set(Math.round((b.min.x + b.max.x) / 2), 0.004, Math.round((b.min.z + b.max.z) / 2));
    grid.material.transparent = true;
    grid.material.opacity = 0.55;
    grid.material.depthWrite = false;
    grid.visible = settings.grid;
    st.scene.add(grid);
    st.grid = grid;
    st.ground.scale.set(size * 6, size * 6, 1);
    st.ground.position.set(grid.position.x, 0, grid.position.z);
  }

  function resize() {
    if (!st.renderer || !st.el || st.el.hidden) return;
    const w = st.el.clientWidth, h = st.el.clientHeight;
    if (!w || !h) return;
    st.renderer.setSize(w, h, false);
    st.renderer.domElement.style.width = w + 'px';
    st.renderer.domElement.style.height = h + 'px';
    st.camera.aspect = w / h;
    st.camera.updateProjectionMatrix();
    requestRender();
  }

  /* ---------------------------------------------------------------- orbit controls */

  class Orbit {
    constructor(camera, dom) {
      const THREE = T();
      this.camera = camera;
      this.dom = dom;
      this.target = new THREE.Vector3();
      this.goal = { target: new THREE.Vector3(), r: 40, theta: 0.6, phi: 1.0 };
      this.cur = { target: new THREE.Vector3(), r: 40, theta: 0.6, phi: 1.0 };
      this.minR = 1.5; this.maxR = 2000;
    }
    set(target, r, theta, phi, instant) {
      if (target) this.goal.target.copy(target);
      if (r != null) this.goal.r = clamp(r, this.minR, this.maxR);
      if (theta != null) this.goal.theta = theta;
      if (phi != null) this.goal.phi = clamp(phi, 0.001, Math.PI / 2 - 0.005);
      if (instant) { this.cur.target.copy(this.goal.target); Object.assign(this.cur, { r: this.goal.r, theta: this.goal.theta, phi: this.goal.phi }); }
      this.apply();
      requestRender();
    }
    rotate(dx, dy) {
      const h = this.dom.clientHeight || 600;
      this.goal.theta -= dx / h * Math.PI * 1.1;
      this.goal.phi = clamp(this.goal.phi - dy / h * Math.PI * 0.9, 0.001, Math.PI / 2 - 0.005);
      requestRender();
    }
    pan(dx, dy) {
      const THREE = T();
      const h = this.dom.clientHeight || 600;
      const scale = 2 * this.cur.r * Math.tan((this.camera.fov * Math.PI / 180) / 2) / h;
      const m = this.camera.matrix.elements;
      const right = new THREE.Vector3(m[0], m[1], m[2]);
      const up = new THREE.Vector3(m[4], m[5], m[6]);
      this.goal.target.addScaledVector(right, -dx * scale).addScaledVector(up, dy * scale);
      this.cur.target.addScaledVector(right, -dx * scale).addScaledVector(up, dy * scale);
      requestRender();
    }
    zoom(factor, toward) {
      const r0 = this.goal.r;
      const r1 = clamp(r0 * factor, this.minR, this.maxR);
      if (toward) this.goal.target.lerp(toward, 1 - r1 / r0);
      this.goal.r = r1;
      requestRender();
    }
    /** Ease the current view toward the goal; returns true while still moving. */
    step() {
      const k = 0.28;
      const c = this.cur, g = this.goal;
      c.target.lerp(g.target, k);
      c.r += (g.r - c.r) * k;
      c.theta += (g.theta - c.theta) * k;
      c.phi += (g.phi - c.phi) * k;
      const moving = c.target.distanceTo(g.target) > 1e-3 * c.r || Math.abs(g.r - c.r) > 1e-3 * c.r || Math.abs(g.theta - c.theta) > 1e-4 || Math.abs(g.phi - c.phi) > 1e-4;
      if (!moving) { c.target.copy(g.target); c.r = g.r; c.theta = g.theta; c.phi = g.phi; }
      this.apply();
      return moving;
    }
    apply() {
      const c = this.cur;
      const s = Math.sin(c.phi);
      this.camera.position.set(c.target.x + c.r * s * Math.sin(c.theta), c.target.y + c.r * Math.cos(c.phi), c.target.z + c.r * s * Math.cos(c.theta));
      this.camera.up.set(0, 1, 0);
      if (c.phi < 0.01) this.camera.up.set(-Math.sin(c.theta), 0, -Math.cos(c.theta));
      this.camera.lookAt(c.target);
      this.camera.near = Math.max(0.05, c.r / 400);
      this.camera.far = Math.max(500, c.r * 20);
      this.camera.updateProjectionMatrix();
      this.camera.updateMatrixWorld();
    }
  }

  /* ---------------------------------------------------------------- pointer */

  function bindPointer(dom) {
    let drag = null;
    dom.addEventListener('contextmenu', e => e.preventDefault());
    // pressing on a tag label also orbits / pans (a click without moving selects the label's item)
    const down = e => {
      dom.focus({ preventScroll: true });
      const mode = e.button === 0 && !(e.shiftKey && e.altKey) ? 'rotate' : 'pan';
      const lbl = e.target && e.target.closest ? e.target.closest('.v3d-label') : null;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, mode, moved: false, button: e.button,
        shift: e.shiftKey || e.ctrlKey || e.metaKey, label: lbl ? lbl.dataset.id : null };
      try { dom.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault();
    };
    dom.addEventListener('pointerdown', down);
    st.labelsEl.addEventListener('pointerdown', down);
    st.labelsEl.addEventListener('contextmenu', e => e.preventDefault());
    dom.addEventListener('pointermove', e => {
      if (drag && drag.id === e.pointerId) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.x = e.clientX; drag.y = e.clientY;
        if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 3) { drag.moved = true; st.el.classList.add('dragging'); setHover(null); }
        if (drag.moved) { if (drag.mode === 'rotate') st.orbit.rotate(dx, dy); else st.orbit.pan(dx, dy); }
        return;
      }
      hoverAt(e.clientX, e.clientY);
    });
    const end = e => {
      if (!drag || drag.id !== e.pointerId) return;
      const d = drag;
      drag = null;
      st.el.classList.remove('dragging');
      try { dom.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (!d.moved && d.button === 0 && e.type === 'pointerup' && st.clickHook && safe(() => st.clickHook(e, d), false)) return; // js/walk3d.js measure / walk
      if (!d.moved && d.button === 0 && e.type === 'pointerup') {
        const hit = d.label || pick(e.clientX, e.clientY);
        if (hit) pickSelect(hit, d.shift);
        else if (!d.shift && editor() && editor().clearSelection) editor().clearSelection();
      }
    };
    dom.addEventListener('pointerup', end);
    dom.addEventListener('pointercancel', end);
    dom.addEventListener('pointerleave', () => { if (!drag) setHover(null); });
    dom.addEventListener('dblclick', e => {
      const hit = pick(e.clientX, e.clientY);
      if (hit) focusOn(hit);
      else { const p = groundPoint(e.clientX, e.clientY); if (p) st.orbit.set(p, st.orbit.goal.r * 0.7); }
    });
    const wheel = e => {
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      const f = Math.exp(clamp(dy, -300, 300) * 0.0016);
      const toward = surfacePoint(e.clientX, e.clientY);
      st.orbit.zoom(f, toward);
    };
    dom.addEventListener('wheel', wheel, { passive: false });
    st.labelsEl.addEventListener('wheel', wheel, { passive: false });
    dom.addEventListener('keydown', e => {
      if (UI.isTyping && UI.isTyping(e)) return;
      const k = e.key;
      const step = 40;
      if (k === 'ArrowLeft' && e.altKey) { st.orbit.rotate(-step, 0); e.preventDefault(); e.stopPropagation(); }
      else if (k === 'ArrowRight' && e.altKey) { st.orbit.rotate(step, 0); e.preventDefault(); e.stopPropagation(); }
    });
  }

  function ndc(cx, cy) {
    const r = st.renderer.domElement.getBoundingClientRect();
    st.pointer.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    st.raycaster.setFromCamera(st.pointer, st.camera);
    return st.raycaster;
  }
  function pickables() {
    const list = [];
    if (!st.plant) return list;
    st.plant.objects.forEach(o => { if (!o.alias) for (const m of o.meshes) list.push(m); });
    return list;
  }
  function pick(cx, cy) {
    if (!st.plant) return null;
    const rc = ndc(cx, cy);
    const hits = rc.intersectObjects(pickables(), false);
    for (const h of hits) { const id = h.object.userData.itemId; if (id) return id; }
    // signal lines (thin): pick by screen distance
    if (settings.signals && st.plant.sigGroup) {
      rc.params.Line = { threshold: 0.12 };
      const lh = rc.intersectObjects(st.plant.sigGroup.children, false);
      if (lh.length) return lh[0].object.userData.itemId;
    }
    return null;
  }
  function surfacePoint(cx, cy) {
    if (!st.plant) return null;
    const rc = ndc(cx, cy);
    const hits = rc.intersectObjects(pickables(), false);
    if (hits.length) return hits[0].point.clone();
    return groundPoint(cx, cy);
  }
  function groundPoint(cx, cy) {
    const THREE = T();
    const rc = ndc(cx, cy);
    const p = new THREE.Vector3();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    return rc.ray.intersectPlane(plane, p) ? p : null;
  }

  const hoverAt = PID.throttle ? PID.throttle((cx, cy) => { if (st.active) setHover(pick(cx, cy), cx, cy); }, 40) : (cx, cy) => setHover(pick(cx, cy), cx, cy);

  function setHover(id, cx, cy) {
    if (id !== st.hoverId) {
      st.hoverId = id;
      applyHighlights();
      requestRender();
    }
    const tip = st.tooltip;
    if (!tip) return;
    if (!id || cx == null) { tip.hidden = true; st.el && st.el.classList.remove('hovering'); return; }
    st.el.classList.add('hovering');
    const d = doc();
    const it = d && d.get(id);
    if (!it) { tip.hidden = true; return; }
    const lines = describe(it);
    tip.innerHTML = '';
    tip.appendChild(UI.el('div', { class: 'v3d-tip-title' }, lines[0]));
    if (lines[1]) tip.appendChild(UI.el('div', { class: 'v3d-tip-sub' }, lines[1]));
    tip.hidden = false;
    const r = st.el.getBoundingClientRect();
    let x = cx - r.left + 14, y = cy - r.top + 16;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    if (x + w > r.width - 8) x = cx - r.left - w - 12;
    if (y + h > r.height - 8) y = cy - r.top - h - 12;
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function describe(it) {
    if (it.type === 'pipe') {
      const lt = PID.LineTypes[it.lineType];
      const fl = (it.props && it.props.fluid) || '';
      const sz = (it.props && it.props.size) || '';
      return [it.lineNo || (lt ? lt.name : 'Pipe'), [lt && it.lineNo ? lt.name : '', fl, sz ? `DN ${sz}` : ''].filter(Boolean).join(' · ')];
    }
    const def = PID.app.doc.symbolDef(it);
    const title = it.tag || def.name;
    const sub = [it.desc || (it.props && it.props.service) || '', it.tag ? def.name : ''].filter(Boolean);
    return [title, Array.from(new Set(sub)).join(' · ')];
  }

  function pickSelect(id, additive) {
    const ed = editor();
    if (!ed || typeof ed.select !== 'function') return;
    if (PID.Sheets && PID.Sheets.select3D && PID.Sheets.select3D(id)) return; // an item of another sheet
    const o = st.plant && st.plant.objects.get(id);
    const target = o && o.alias ? o.alias : id;
    ed.select([target], additive ? { toggle: true } : {});
  }

  /* ---------------------------------------------------------------- highlight */

  function applyHighlights() {
    if (!st.plant) return;
    st.plant.objects.forEach(o => {
      if (o.alias) return;
      const sel = st.selIds.has(o.id) || (o.aliasIds && o.aliasIds.some(a => st.selIds.has(a)));
      const hov = st.hoverId === o.id;
      const state = sel && hov ? 'selhover' : sel ? 'sel' : hov ? 'hover' : null;
      for (const m of o.meshes) m.material = state ? hlMat(m.userData.baseMat, state) : m.userData.baseMat;
      if (o.lines) for (const l of o.lines) { l.material.linewidth = 1; l.material.opacity = 1; l.renderOrder = state ? 2 : 0; if (state) l.material.color.set(accentColor()); else l.material.color.set(SIGNAL_COLORS[(doc().get(o.id) || {}).lineType] || '#9aa3ae'); }
    });
    st.labelNodes.forEach((n, id) => {
      const sel = st.selIds.has(id);
      n.el.classList.toggle('selected', sel);
      n.el.classList.toggle('hover', st.hoverId === id);
    });
  }

  function onSelection(ids) {
    const set = new Set(ids || []);
    // merged drivers: selecting the motor highlights the machine
    if (st.plant) st.plant.objects.forEach(o => { if (o.alias && set.has(o.id)) set.add(o.alias); });
    st.selIds = set;
    if (!st.active) return;
    applyHighlights();
    requestRender();
  }

  /* ---------------------------------------------------------------- labels */

  function buildLabels() {
    st.labelsEl.textContent = '';
    st.labelNodes.clear();
    if (!st.plant) return;
    for (const l of st.plant.labels) {
      const cls = ['v3d-label', l.major ? 'major' : 'minor', l.connector ? 'conn' : '', l.inst ? 'inst' : '', l.pipe ? 'line' : ''].filter(Boolean).join(' ');
      const el = UI.el('div', { class: cls, dataset: { id: l.id } });
      el.appendChild(UI.el('span', { class: 'v3d-label-tag' }, l.tag));
      if (l.desc && (l.major || l.connector)) el.appendChild(UI.el('span', { class: 'v3d-label-desc' }, String(l.desc).split('\n')[0]));
      st.labelsEl.appendChild(el);
      st.labelNodes.set(l.id, { el, l, w: 0, h: 0, vis: null });
    }
    applyHighlights();
  }

  function layoutLabels() {
    if (!st.plant || !st.camera) return;
    const THREE = T();
    const w = st.el.clientWidth, h = st.el.clientHeight;
    const mode = settings.labels;
    const v = new THREE.Vector3();
    const camPos = st.camera.position;
    const placed = [];
    const list = [];
    st.labelNodes.forEach(n => {
      const l = n.l;
      let show = mode !== 'none' && (mode === 'all' || l.major || l.connector);
      if (show) {
        v.set(l.pos[0], l.pos[1], l.pos[2]);
        const dist = camPos.distanceTo(v);
        if (!l.major && !l.connector && dist > (l.pipe ? 45 : 60)) show = false;
        v.project(st.camera);
        if (v.z > 1 || v.z < -1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) show = false;
        if (show) list.push({ n, x: (v.x + 1) / 2 * w, y: (1 - v.y) / 2 * h, dist, pri: (l.major ? 0 : l.connector ? 1 : l.inst ? 2 : 3) + (st.selIds.has(l.id) ? -5 : 0) });
      }
      if (!show) setVis(n, false);
    });
    list.sort((a, b) => a.pri - b.pri || a.dist - b.dist);
    for (const it of list) {
      const n = it.n;
      if (!n.w) { n.el.style.display = ''; n.w = n.el.offsetWidth || 60; n.h = n.el.offsetHeight || 18; }
      const r = { x0: it.x - n.w / 2, x1: it.x + n.w / 2, y0: it.y - n.h, y1: it.y };
      const clash = placed.some(p => r.x0 < p.x1 + 2 && r.x1 > p.x0 - 2 && r.y0 < p.y1 + 1 && r.y1 > p.y0 - 1);
      if (clash && !st.selIds.has(n.l.id)) { setVis(n, false); continue; }
      placed.push(r);
      setVis(n, true);
      n.el.style.transform = `translate(${Math.round(it.x - n.w / 2)}px, ${Math.round(it.y - n.h)}px)`;
    }
  }
  function setVis(n, on) {
    if (n.vis === on) return;
    n.vis = on;
    n.el.style.display = on ? '' : 'none';
  }

  /* ---------------------------------------------------------------- legend */

  function refreshLegend() {
    const el = st.legendEl;
    if (!el) return;
    el.textContent = '';
    el.hidden = !settings.legend || !st.plant || !st.plant.objects.size;
    syncBar();
    if (el.hidden) return;
    el.appendChild(UI.el('div', { class: 'v3d-legend-title' }, 'Pipe colours'));
    const fl = FLUIDS.filter(f => st.plant.fluidsUsed.has(f.key));
    for (const f of fl) {
      el.appendChild(UI.el('div', { class: 'v3d-legend-row' }, UI.el('span', { class: 'v3d-sw', style: { background: f.color } }), f.label));
    }
    if (settings.signals && st.plant.signalTypes.size) {
      el.appendChild(UI.el('div', { class: 'v3d-legend-title' }, 'Signals'));
      for (const lt of PID.LineTypes.order.filter(k => st.plant.signalTypes.has(k))) {
        const dashed = lt === 'electric' || lt === 'software';
        el.appendChild(UI.el('div', { class: 'v3d-legend-row' }, UI.el('span', { class: `v3d-sw line${dashed ? ' dashed' : ''}`, style: { color: lt === 'connection' ? '#a7b0bb' : (SIGNAL_COLORS[lt] || '#9aa3ae') } }), PID.LineTypes[lt].name));
      }
    }
    const s = st.plant.stats;
    el.appendChild(UI.el('div', { class: 'v3d-legend-foot' }, `${s.equipment} equipment · ${s.pipes} pipes · ${s.inline} in-line · ${s.instruments} instruments`));
  }

  /* ---------------------------------------------------------------- build / render */

  function disposePlant() {
    if (!st.plant) return;
    st.scene.remove(st.plant.root);
    st.plant.root.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.isLine && o.material) o.material.dispose();
    });
    st.plant = null;
  }

  function rebuild(opts = {}) {
    clearTimeout(st.rebuildTimer);
    st.rebuildTimer = 0;
    if (!st.ready || !doc()) { st.stale = true; return; }
    const t0 = performance.now();
    const first = !st.plant;
    disposePlant();
    let plant = null;
    // js/sheets.js: a multi-sheet project shows every sheet side by side
    try { plant = buildPlant(PID.Sheets && PID.Sheets.plantDoc ? PID.Sheets.plantDoc(doc()) : doc()); } catch (e) {
      console.warn('[PID.View3D] build failed:', e);
      plant = null;
    }
    st.plant = plant;
    st.stale = false;
    st.docRev = doc().rev;
    if (plant) {
      st.scene.add(plant.root);
      const b = plant.bounds;
      if (b) {
        const c = b.getCenter(new (T().Vector3)());
        const size = b.getSize(new (T().Vector3)());
        const ext = Math.max(size.x, size.z, size.y) * 0.75 + 10;
        const sun = st.sun;
        sun.target.position.copy(c);
        sun.position.set(c.x - ext * 0.6, c.y + ext * 1.4, c.z + ext * 0.9);
        const sc = sun.shadow.camera;
        sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext; sc.near = 1; sc.far = ext * 5;
        sc.updateProjectionMatrix();
      }
    }
    rebuildGrid();
    buildLabels();
    refreshLegend();
    st.renderer.shadowMap.needsUpdate = true;
    const empty = !plant || !plant.objects.size;
    if (!st.failed) {
      st.emptyEl.hidden = !empty;
      if (empty) {
        st.emptyEl.innerHTML = '';
        st.emptyEl.appendChild(UI.el('div', { class: 'v3d-empty-card' },
          UI.el('div', { class: 'v3d-empty-icon', html: UI.icon('cube', 22) }),
          UI.el('div', { class: 'v3d-empty-title' }, 'Nothing to show yet'),
          UI.el('div', { class: 'v3d-empty-text' }, 'Add equipment and pipes to the P&ID — the 3D plant layout is built from the drawing automatically.')));
      }
    }
    st.selIds = new Set(editor() && editor().selection ? editor().selection : []);
    onSelection(Array.from(st.selIds));
    if (first || opts.fit) { fit(false); st.fitPending = false; }
    st.lastBuildMs = performance.now() - t0;
    bus.emit('view3d:rebuilt', { plant });
    requestRender();
  }

  function scheduleRebuild() {
    st.stale = true;
    if (!st.active) return;
    clearTimeout(st.rebuildTimer);
    st.rebuildTimer = setTimeout(() => rebuild(), 220);
  }

  function requestRender() {
    st.needsRender = true;
    if (!st.rafId && st.active) st.rafId = requestAnimationFrame(frame);
  }
  function frame() {
    st.rafId = 0;
    if (!st.active || !st.renderer) return;
    const moving = st.orbit.step();
    st.renderer.render(st.scene, st.camera);
    layoutLabels();
    st.needsRender = false;
    if (st.fpsProbe) st.fpsProbe.frames++;
    let more = false; // per-frame hooks (js/walk3d.js: walk movement, minimap, measure labels); true = keep animating
    for (const fn of st.frameHooks) if (safe(() => fn(), false)) more = true;
    if (moving || more || (st.fpsProbe && st.fpsProbe.running)) st.rafId = requestAnimationFrame(frame);
  }

  /* ---------------------------------------------------------------- camera views */

  function sceneSphere() {
    const THREE = T();
    const b = st.plant && st.plant.bounds;
    if (!b) return { c: new THREE.Vector3(0, 1, 0), r: 12 };
    const s = b.getBoundingSphere(new THREE.Sphere());
    return { c: s.center, r: Math.max(3, s.radius) };
  }
  function fitDistance(r) {
    const fov = st.camera.fov * Math.PI / 180;
    const fovH = 2 * Math.atan(Math.tan(fov / 2) * st.camera.aspect);
    return r / Math.sin(Math.min(fov, fovH) / 2) * 0.86;
  }
  const VIEWS = { iso: [0.62, 0.98], top: [0, 0.001], front: [0, Math.PI / 2 - 0.02], side: [Math.PI / 2, Math.PI / 2 - 0.02] };
  let currentView = 'iso';
  function setView(name, instant) {
    if (!st.orbit) return;
    const v = VIEWS[name] || VIEWS.iso;
    currentView = name;
    const { c, r } = sceneSphere();
    let theta = v[0];
    // shortest way round
    const cur = st.orbit.goal.theta;
    while (theta - cur > Math.PI) theta -= Math.PI * 2;
    while (theta - cur < -Math.PI) theta += Math.PI * 2;
    st.orbit.set(c, fitDistance(r), theta, v[1], instant);
    syncViewSeg();
  }
  function syncViewSeg() {
    if (!st.barEl) return;
    st.barEl.querySelectorAll('.v3d-views button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === currentView)));
  }
  function fit(animate) {
    if (!st.orbit) return;
    const { c, r } = sceneSphere();
    st.orbit.set(c, fitDistance(r), null, null, !animate);
  }
  function zoomBy(f) { if (st.orbit) st.orbit.zoom(f, null); }
  function focusOn(id) {
    const o = st.plant && st.plant.objects.get(id);
    if (!o) return;
    const THREE = T();
    const b = new THREE.Box3();
    for (const g of o.groups) b.expandByObject(g);
    let c, r;
    if (b.isEmpty()) { c = new THREE.Vector3(...o.center); r = 1.5; }
    else { const s = b.getBoundingSphere(new THREE.Sphere()); c = s.center; r = Math.max(0.8, s.radius); }
    st.orbit.set(c, clamp(fitDistance(r) * 1.4, 3, 400));
  }

  /* ---------------------------------------------------------------- screenshot */

  function screenshot() {
    if (!st.renderer || !st.active) return;
    st.orbit.step();
    st.renderer.render(st.scene, st.camera);
    const src = st.renderer.domElement;
    const out = document.createElement('canvas');
    out.width = src.width; out.height = src.height;
    const ctx = out.getContext('2d');
    const css = getComputedStyle(st.el);
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const grad = ctx.createLinearGradient(0, 0, 0, out.height);
    grad.addColorStop(0, dark ? '#1d2128' : '#f5f7fa');
    grad.addColorStop(1, dark ? '#121418' : '#dde2e8');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(src, 0, 0);
    // labels
    const k = out.width / (st.el.clientWidth || out.width);
    const font = css.fontFamily || 'sans-serif';
    st.labelNodes.forEach(n => {
      if (!n.vis) return;
      const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(n.el.style.transform || '');
      if (!m) return;
      const x = +m[1] * k, y = +m[2] * k, w = n.w * k, h = n.h * k;
      ctx.fillStyle = n.l.major ? (dark ? 'rgba(27,30,36,0.92)' : 'rgba(255,255,255,0.94)') : (dark ? 'rgba(27,30,36,0.82)' : 'rgba(255,255,255,0.86)');
      roundRect(ctx, x, y, w, h, 4 * k);
      ctx.fill();
      ctx.fillStyle = dark ? '#e5e8ec' : '#1b2130';
      ctx.font = `${n.l.major ? 600 : 500} ${(n.l.major ? 12 : 10.5) * k}px ${font}`;
      ctx.textBaseline = 'middle';
      const tag = n.el.querySelector('.v3d-label-tag');
      const desc = n.el.querySelector('.v3d-label-desc');
      ctx.fillText(tag ? tag.textContent : '', x + 6 * k, y + (desc ? h * 0.32 : h / 2));
      if (desc) {
        ctx.fillStyle = dark ? '#a3aab5' : '#586172';
        ctx.font = `400 ${9.5 * k}px ${font}`;
        ctx.fillText(desc.textContent, x + 6 * k, y + h * 0.72);
      }
    });
    const name = ((PID.app.project && PID.app.project.name) || 'plant').replace(/[\\/:*?"<>|]+/g, '_');
    out.toBlob(blob => {
      if (!blob) { UI.toast('Could not create the screenshot.', { type: 'error' }); return; }
      UI.download(`${name} - 3D.png`, blob, 'image/png');
      UI.toast('3D screenshot saved', { type: 'success' });
      if (PID.History && typeof PID.History.log === 'function') safe(() => PID.History.log('export', 'Exported 3D view screenshot (PNG)'));
    }, 'image/png');
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  /* ---------------------------------------------------------------- show / hide */

  function show() {
    if (!st.inited) init();
    if (!st.el) return;
    if (st.active) return;
    st.active = true;
    st.el.hidden = false;
    const center = document.getElementById('center');
    if (center) center.classList.add('v3d-on');
    syncToggle();
    if (!st.ready && !st.failed) {
      st.ready = setupThree();
      if (st.ready) { rebuild({ fit: true }); setView('iso', true); }
    } else if (st.ready) {
      resize();
      if (st.stale || st.fitPending || (doc() && doc().rev !== st.docRev)) rebuild({ fit: st.fitPending });
      onSelection(editor() && editor().selection ? editor().selection : []);
    }
    requestRender();
    setTimeout(() => { if (st.renderer && st.active) st.renderer.domElement.focus({ preventScroll: true }); }, 0);
    bus.emit('view3d:change', { active: true });
    bus.emit('status', '3D plant layout — drag to orbit, right-drag to pan, wheel to zoom, click to select');
  }

  function hide() {
    if (!st.active) return;
    st.active = false;
    if (st.el) st.el.hidden = true;
    const center = document.getElementById('center');
    if (center) center.classList.remove('v3d-on');
    setHover(null);
    syncToggle();
    if (st.rafId) { cancelAnimationFrame(st.rafId); st.rafId = 0; }
    bus.emit('view3d:change', { active: false });
    const ed = editor();
    const tool = ed && typeof ed.getTool === 'function' ? safe(() => ed.getTool(), null) : null;
    bus.emit('status', tool ? (typeof tool.hint === 'function' ? safe(() => tool.hint(), '') : (tool.hint || '')) : '');
    if (ed && typeof ed.focus === 'function') safe(() => ed.focus());
  }

  function toggle() { if (st.active) hide(); else show(); }

  function syncToggle() {
    if (!st.toggleEl) return;
    const mode = !st.active ? 'pid' : st.touring ? 'tour' : '3d'; // 'tour': js/tour3d.js
    st.toggleEl.querySelectorAll('button').forEach(b => {
      const on = b.dataset.mode === mode;
      b.setAttribute('aria-selected', String(on));
      b.classList.toggle('active', on);
    });
  }

  /* ---------------------------------------------------------------- init */

  function init() {
    if (st.inited) return;
    st.inited = true;
    if (!buildDOM()) return;
    PID.Commands.register('view.toggle3d', {
      label: '3D plant layout', icon: 'cube', group: 'view', shortcut: ['Ctrl+3', 'Alt+3'],
      checked: () => st.active, run: () => toggle(),
    });
    PID.Commands.register('view.fit3d', {
      label: 'Fit 3D view', icon: 'fit', group: 'view', enabled: () => st.active, run: () => fit(true),
    });
    routeViewCommands();
    bus.on('doc:change', () => scheduleRebuild());
    bus.on('doc:loaded', e => {
      st.stale = true;
      const refit = !e || e.reason === 'open' || e.reason === 'new' || e.reason === 'import';
      if (st.active) { clearTimeout(st.rebuildTimer); rebuild({ fit: refit }); }
      else if (refit) st.fitPending = true;
    });
    bus.on('selection:change', ids => onSelection(ids));
    bus.on('theme:change', () => applyTheme());
    bus.on('library:change', () => scheduleRebuild());
    syncToggle();
    syncBar();
  }

  /** While the 3D view is shown, the shared zoom commands (toolbar, keys, menus) act on the 3D camera. */
  function routeViewCommands() {
    const C = PID.Commands;
    const route = (name, fn3d) => {
      const orig = C.get(name);
      if (!orig || orig._v3d) return;
      C.register(name, Object.assign({}, orig, {
        _v3d: true,
        enabled: () => (st.active ? true : (!orig.enabled || orig.enabled())),
        run: args => (st.active ? fn3d(args) : orig.run(args)),
      }));
    };
    route('view.zoomIn', () => zoomBy(0.8));
    route('view.zoomOut', () => zoomBy(1.25));
    route('view.zoomFit', () => fit(true));
    route('view.zoomSelection', () => {
      const ids = Array.from(st.selIds);
      if (ids.length) focusOn(ids[0]); else fit(true);
    });
  }

  /** Test / diagnostics helpers. */
  function stats() {
    const info = st.renderer ? st.renderer.info : null;
    return {
      active: st.active, ready: st.ready, failed: st.failed,
      objects: st.plant ? st.plant.objects.size : 0,
      build: st.plant ? Object.assign({}, st.plant.stats) : null,
      buildMs: Math.round(st.lastBuildMs || 0),
      drawCalls: info ? info.render.calls : 0, triangles: info ? info.render.triangles : 0,
      geometries: info ? info.memory.geometries : 0,
      labels: st.labelNodes.size,
      visibleLabels: Array.from(st.labelNodes.values()).filter(n => n.vis).length,
    };
  }
  /** Render n frames back to back while orbiting; resolves with the average frame time (ms). */
  function benchmark(n = 120) {
    return new Promise(resolve => {
      if (!st.active || !st.renderer) { resolve(null); return; }
      let i = 0, work = 0;
      const t0 = performance.now();
      const step = () => {
        const w0 = performance.now();
        st.orbit.rotate(6, 0);
        st.orbit.step();
        st.renderer.render(st.scene, st.camera);
        layoutLabels();
        work += performance.now() - w0;
        if (++i < n) requestAnimationFrame(step);
        else {
          const ms = (performance.now() - t0) / n;
          resolve({ frames: n, avgMs: Math.round(ms * 100) / 100, fps: Math.round(1000 / ms), cpuMsPerFrame: Math.round(work / n * 100) / 100 });
        }
      };
      requestAnimationFrame(step);
    });
  }
  function screenPos(id) {
    const o = st.plant && st.plant.objects.get(id);
    if (!o || !st.camera) return null;
    const THREE = T();
    const v = new THREE.Vector3(...o.center).project(st.camera);
    const r = st.renderer.domElement.getBoundingClientRect();
    return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
  }

  PID.View3D = {
    init, show, hide, toggle, rebuild: () => rebuild(), fit: () => fit(true), setView, screenshot, stats, benchmark,
    isActive: () => st.active, screenPos, syncToggle,
    requestRender, refreshHighlights: () => { applyHighlights(); requestRender(); }, pick, surfacePoint, focusOn, VIEWS,
    _state: () => st, _buildPlant: buildPlant, _settings: settings,
  };
})(window.PID);
