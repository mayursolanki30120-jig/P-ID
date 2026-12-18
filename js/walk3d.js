/* P&ID Designer — 3D insight tools (PID.Walk3D), on top of the 3D plant layout (js/view3d.js).
 *
 *   - Walk mode: first-person walkthrough at 1.7 m eye height — WASD / arrows to move, drag (or Enter = mouse lock)
 *     to look, Shift to run, Q / E to turn; collides with equipment, rack columns and supports (stairs ignored);
 *     minimap with the walker and the view cone (click it to go there); double-click walks to an item.
 *   - Measure: click two points (surfaces or ground) — distance, horizontal and vertical components; several
 *     measurements, live rubber band.
 *   - Clash check: pipes through equipment (excluding their own nozzle connections and platform penetrations),
 *     pipes through each other (excluding tees / joints), equipment overlaps and spacing below a minimum
 *     clearance; list with numbered 3D markers, click flies to the clash and selects both items, CSV export.
 *   - Realism: pipe racks with steel bents (H-section columns, I-beam tiers, stringers, end-bay bracing,
 *     pedestals, pipe shoes) for elevated pipe corridors, T-post / stanchion supports elsewhere (replaces the
 *     simple posts of view3d.js while on), x-ray (see-through equipment), section cut plane (X / Z / elevation,
 *     draggable slider, flip), tag labels toggle.
 *   - Plot plan: top orthographic view with equipment footprints, centre lines, E / N coordinates, edge-to-edge
 *     spacing dimensions (below minimum in red), overall plot dimensions, rack outlines, north arrow, scale bar;
 *     pan / zoom; export as SVG.
 * Never mutates the drawing. Settings in localStorage 'pid.walk3d'.
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const UI = PID.UI;
  const bus = PID.bus;
  const STORE_KEY = 'pid.walk3d';
  const EYE = 1.7;          // eye height (m)
  const BODY_R = 0.3;       // walker radius (m)
  const WALK = 1.5;         // walking speed (m/s)
  const RUN = 4.2;          // running speed (m/s)

  const cfg = Object.assign({ steel: true, minimap: true, minClear: 1.0, clashPipes: true, clashPipePipe: true, clashSpacing: true, dims: true }, readCfg());
  function readCfg() { try { const s = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); return s && typeof s === 'object' ? s : {}; } catch (e) { return {}; } }
  function saveCfg() { try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch (e) { /* storage unavailable */ } }

  const safe = (fn, fb) => { try { return fn(); } catch (e) { console.warn('[PID.Walk3D]', e); return fb; } };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const T = () => window.THREE;
  const V3 = () => PID.View3D;
  const st3 = () => (V3() && V3()._state ? V3()._state() : null);
  const plant = () => { const s = st3(); return s && s.plant; };
  const doc = () => PID.app && PID.app.doc;
  const el = (...a) => UI.el(...a);
  const fmtM = v => `${(Math.round(v * 100) / 100).toFixed(2)} m`;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  const FLUID_COL = { fire: '#c8382d', steam: '#aeb5bd', water: '#2f9a5c', air: '#5aaee0', acid: '#8a5ac2', gas: '#d1a933', oil: '#946338', drain: '#33373e', utility: '#3e9aa3', process: '#5b6577' };

  if (UI && UI.registerIcon) {
    const reg = (n, svg) => { if (!UI.hasIcon(n)) UI.registerIcon(n, svg); };
    reg('walk', '<circle cx="13" cy="4.2" r="1.9"/><path d="M10 21l2.2-6.2L15 17v4M9.2 11.5l1.6-4.2 3.8.8 2.4 3.4M7 10l3.8-2.7M12.2 14.8l1.3-4.7"/>');
    reg('ruler', '<path d="M3.5 15.5l12-12 5 5-12 12z"/><path d="M7 12l2 2M9.5 9.5l1.5 1.5M12 7l2 2M14.5 4.5l1.5 1.5"/>');
    reg('clash', '<path d="M3 12h7M14 12h7"/><circle cx="12" cy="12" r="3.2"/><path d="M12 3v3.2M12 17.8V21M6 6l2.2 2.2M15.8 15.8L18 18M18 6l-2.2 2.2M8.2 15.8L6 18"/>');
    reg('xray', '<rect x="5" y="3.5" width="14" height="17" rx="3" stroke-dasharray="2.6 2.2"/><path d="M9 12h6M12 9v6"/>');
    reg('section', '<path d="M4 7.5l8-4 8 4v9l-8 4-8-4z" stroke-dasharray="2.4 2"/><path d="M12 3.5v17M5 16l14-8"/>');
    reg('plan', '<rect x="3" y="3" width="18" height="18" rx="1.5"/><rect x="6" y="6" width="5" height="5"/><circle cx="16" cy="15.5" r="2.6"/><path d="M6 15h5M6 18h5M14 7h4"/>');
    reg('tags', '<path d="M3.5 12.5V5a1.5 1.5 0 0 1 1.5-1.5h7.5l8 8-9 9z"/><circle cx="8" cy="8" r="1.4"/>');
    reg('steel', '<path d="M4 21V5M20 21V5M3 5h18M3 11h18M7 5v6M17 5v6M4 21l7-10M20 21l-7-10"/>');
  }

  const W = {
    inited: false, mode: 'orbit', measure: { on: false, a: null, list: [], hover: null }, xray: false,
    section: { on: false, axis: 'x', t: 0.5, flip: false, plane: null, helper: null }, clash: { open: false, list: [], idx: -1, ms: 0 },
    els: {}, keys: new Set(), saved: null, walker: null, planCtl: null, ortho: null, overlay: null, steel: null, racks: [],
    colliders: [], frameN: 0, labelsPrev: 'all',
  };

  /* ================================================================================================================
   * Geometry helpers (plain arrays [x, y, z])
   * ============================================================================================================== */

  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const len = a => Math.hypot(a[0], a[1], a[2]);

  /** Closest points between segments p1q1 and p2q2 -> {d, c1, c2, s, t}. */
  function segSeg(p1, q1, p2, q2) {
    const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2);
    const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
    let s, t;
    if (a <= 1e-9 && e <= 1e-9) { s = t = 0; }
    else if (a <= 1e-9) { s = 0; t = clamp(f / e, 0, 1); }
    else {
      const c = dot(d1, r);
      if (e <= 1e-9) { t = 0; s = clamp(-c / a, 0, 1); }
      else {
        const b = dot(d1, d2), den = a * e - b * b;
        s = den > 1e-12 ? clamp((b * f - c * e) / den, 0, 1) : 0;
        t = (b * s + f) / e;
        if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); } else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
      }
    }
    const c1 = add(p1, mul(d1, s)), c2 = add(p2, mul(d2, t));
    return { d: len(sub(c1, c2)), c1, c2, s, t };
  }
  function pointPolyDist(p, pts) {
    let best = Infinity;
    for (let i = 1; i < pts.length; i++) best = Math.min(best, segSeg(p, p, pts[i - 1], pts[i]).d);
    return best;
  }

  /* ================================================================================================================
   * Steel: pipe racks + supports
   * ============================================================================================================== */

  function ownsSupports() { return !!cfg.steel; }

  /** Collect elevated horizontal pipe runs and turn the dense corridors into racks. */
  function planSteel(p) {
    const segs = [];
    if (!p || !p.pipes3) return { racks: [], supports: [] };
    p.pipes3.forEach((pg, id) => {
      const pts = pg.pts3 || [];
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        if (Math.abs(a[1] - b[1]) > 1e-3) continue;
        const dx = Math.abs(a[0] - b[0]), dz = Math.abs(a[2] - b[2]);
        const axis = dx >= dz ? 'x' : 'z';
        if ((axis === 'x' ? dz : dx) > 0.01) continue;
        const L = Math.max(dx, dz);
        if (L < 2.2) continue;
        const i0 = axis === 'x' ? 0 : 2, ic = axis === 'x' ? 2 : 0;
        segs.push({ id, axis, c: a[ic], y: a[1], lo: Math.min(a[i0], b[i0]), hi: Math.max(a[i0], b[i0]), r: pg.r || 0.05, a, b });
      }
    });
    const racks = [];
    const used = new Set();
    for (const axis of ['x', 'z']) {
      const list = segs.filter(s => s.axis === axis && s.y >= 2.0).sort((p1, p2) => p1.c - p2.c);
      // bands across the corridor (pipes within ~2.6 m of each other)
      const bands = [];
      for (const s of list) {
        const b = bands[bands.length - 1];
        if (b && s.c - b.c0 <= 2.6) b.segs.push(s); else bands.push({ c0: s.c, segs: [s] });
      }
      for (const b of bands) {
        // split along the corridor where there is a gap
        const sorted = b.segs.slice().sort((p1, p2) => p1.lo - p2.lo);
        let cur = null;
        const groups = [];
        for (const s of sorted) {
          if (cur && s.lo <= cur.hi + 3) { cur.segs.push(s); cur.hi = Math.max(cur.hi, s.hi); } else { cur = { lo: s.lo, hi: s.hi, segs: [s] }; groups.push(cur); }
        }
        for (const g of groups) {
          const ids = new Set(g.segs.map(s => s.id));
          const L = g.hi - g.lo;
          if (L < 5 || (ids.size < 2 && L < 12)) continue;
          const cs = g.segs.map(s => s.c);
          const cMin = Math.min(...cs), cMax = Math.max(...cs);
          const rMax = Math.max(...g.segs.map(s => s.r));
          // tiers: distinct pipe elevations (0.3 m bands), beam top just under the pipes
          const ys = g.segs.map(s => s.y - s.r).sort((p1, p2) => p1 - p2);
          const tiers = [];
          for (const y of ys) { if (!tiers.length || y - tiers[tiers.length - 1].y0 > 0.3) tiers.push({ y0: y, y }); else tiers[tiers.length - 1].y = Math.min(tiers[tiers.length - 1].y, y); }
          racks.push({
            axis, lo: g.lo - 0.4, hi: g.hi + 0.4, c: (cMin + cMax) / 2, w: Math.max(1.6, cMax - cMin + 2 * rMax + 0.9),
            tiers: tiers.slice(-5).map(t => t.y), segs: g.segs, pipes: ids.size,
          });
          g.segs.forEach(s => used.add(s));
        }
      }
    }
    const supports = segs.filter(s => !used.has(s) && s.y >= 0.3);
    return { racks, supports };
  }

  /** Build the steel group (instanced boxes: steel, concrete). Returns {group, colliders, racks}. */
  function buildSteel(p) {
    const THREE = T();
    const plan = planSteel(p);
    const steel = [], conc = [], shoes = [];
    const colliders = [];
    const obstacles = (p.obstacles || []);
    const hitsEquip = (x, z, r) => obstacles.some(o => (o.round
      ? Math.hypot(x - o.cx, z - o.cz) < (o.R || 0.5) + r
      : x > o.x0 - r && x < o.x1 + r && z > o.z0 - r && z < o.z1 + r) && o.y0 < 2.2);
    const inRack = (x, z) => plan.racks.some(rk => {
      const al = rk.axis === 'x' ? x : z, ac = rk.axis === 'x' ? z : x;
      return al > rk.lo - 0.3 && al < rk.hi + 0.3 && Math.abs(ac - rk.c) < rk.w / 2 + 0.3;
    });
    const P = (axis, along, across, y) => (axis === 'x' ? [along, y, across] : [across, y, along]);
    const box = (arr, pos, size) => arr.push({ pos, size });
    /** H-section column (flanges along `axis`) from y0 to y1. */
    const hcol = (x, z, y0, y1, s, axis) => {
      const h = y1 - y0, yc = (y0 + y1) / 2, tf = 0.014;
      if (h <= 0.05) return;
      if (axis === 'x') { box(steel, [x, yc, z - s / 2 + tf / 2], [s, h, tf]); box(steel, [x, yc, z + s / 2 - tf / 2], [s, h, tf]); box(steel, [x, yc, z], [0.01, h, s]); }
      else { box(steel, [x - s / 2 + tf / 2, yc, z], [tf, h, s]); box(steel, [x + s / 2 - tf / 2, yc, z], [tf, h, s]); box(steel, [x, yc, z], [s, h, 0.01]); }
    };
    /** I-beam along `dir` ('x'|'z') centred at c with length L, depth d (top at yTop). */
    const ibeam = (c, dir, L, yTop, d, bw) => {
      const tf = 0.014, w = bw || d * 0.6;
      const sz = dir === 'x' ? [L, tf, w] : [w, tf, L];
      box(steel, [c[0], yTop - tf / 2, c[2]], sz);
      box(steel, [c[0], yTop - d + tf / 2, c[2]], sz);
      box(steel, [c[0], yTop - d / 2, c[2]], dir === 'x' ? [L, d, 0.009] : [0.009, d, L]);
    };
    const pedestal = (x, z) => { box(conc, [x, 0.12, z], [0.5, 0.24, 0.5]); box(steel, [x, 0.25, z], [0.34, 0.02, 0.34]); };
    const brace = (a, b, t) => steel.push({ from: a, to: b, t: t || 0.05 });

    const racks = [];
    for (const rk of plan.racks) {
      const L = rk.hi - rk.lo;
      const n = Math.max(1, Math.ceil(L / 6));
      const half = rk.w / 2;
      const top = Math.max(...rk.tiers);
      const colTop = top + 0.05;
      const across = rk.axis === 'x' ? 'z' : 'x';
      const bents = [];
      for (let i = 0; i <= n; i++) {
        let al = rk.lo + (L * i) / n;
        // keep the columns clear of equipment: nudge along the corridor, else drop the bent
        let ok = false;
        for (const dd of [0, 0.5, -0.5, 1, -1, 1.6, -1.6]) {
          const a2 = clamp(al + dd, rk.lo, rk.hi);
          const p1 = P(rk.axis, a2, rk.c - half, 0), p2 = P(rk.axis, a2, rk.c + half, 0);
          if (!hitsEquip(p1[0], p1[2], 0.25) && !hitsEquip(p2[0], p2[2], 0.25)) { al = a2; ok = true; break; }
        }
        if (ok && !bents.some(b => Math.abs(b - al) < 1.2)) bents.push(al);
      }
      if (!bents.length) continue;
      bents.sort((a, b) => a - b);
      for (const al of bents) {
        for (const sgn of [-1, 1]) {
          const c = P(rk.axis, al, rk.c + sgn * half, 0);
          hcol(c[0], c[2], 0.26, colTop, 0.2, across === 'x' ? 'z' : 'x');
          pedestal(c[0], c[2]);
          colliders.push({ x: c[0], z: c[2], r: 0.3 });
        }
        for (const ty of rk.tiers) ibeam(P(rk.axis, al, rk.c, 0), across, rk.w + 0.2, ty, 0.2, 0.12);
        // knee braces under the top beam
        for (const sgn of [-1, 1]) {
          brace(P(rk.axis, al, rk.c + sgn * half, top - 0.75), P(rk.axis, al, rk.c + sgn * (half - 0.55), top - 0.2), 0.045);
        }
        // pipe shoes on each tier where a pipe crosses the bent
        for (const s of rk.segs) {
          if (al < s.lo - 0.05 || al > s.hi + 0.05) continue;
          const pc = P(rk.axis, al, s.c, s.y - s.r - 0.05);
          shoes.push({ pos: pc, size: rk.axis === 'x' ? [0.22, 0.1, Math.max(0.06, s.r * 1.3)] : [Math.max(0.06, s.r * 1.3), 0.1, 0.22] });
        }
      }
      // longitudinal stringers (top) + end-bay X bracing
      for (let i = 1; i < bents.length; i++) {
        const a0 = bents[i - 1], a1 = bents[i], mid = (a0 + a1) / 2, span = a1 - a0;
        for (const sgn of [-1, 1]) {
          ibeam(P(rk.axis, mid, rk.c + sgn * half, 0), rk.axis, span, top, 0.16, 0.1);
          if (i === 1 || i === bents.length - 1) {
            brace(P(rk.axis, a0, rk.c + sgn * half, 0.35), P(rk.axis, a1, rk.c + sgn * half, top - 0.25));
            brace(P(rk.axis, a1, rk.c + sgn * half, 0.35), P(rk.axis, a0, rk.c + sgn * half, top - 0.25));
          }
        }
      }
      racks.push(Object.assign({}, rk, { bents, top }));
    }

    // supports for elevated runs outside racks: T-posts every ~5 m; low runs: stanchions
    let nSup = 0;
    for (const s of plan.supports) {
      const L = s.hi - s.lo;
      if (L < 3.2) continue;
      const n = Math.max(1, Math.floor(L / 5));
      for (let k = 1; k <= n; k++) {
        const al = s.lo + (L * k) / (n + 1);
        if (Math.min(al - s.lo, s.hi - al) < 1.1) continue;
        const pos = P(s.axis, al, s.c, 0);
        if (hitsEquip(pos[0], pos[2], 0.25) || inRack(pos[0], pos[2])) continue;
        if (colliders.some(c => Math.hypot(c.x - pos[0], c.z - pos[2]) < 0.6)) continue;
        const yTop = s.y - s.r - 0.06;
        const across = s.axis === 'x' ? 'z' : 'x';
        if (s.y >= 1.4) {
          hcol(pos[0], pos[2], 0.26, yTop - 0.12, 0.15, across === 'x' ? 'z' : 'x');
          ibeam(P(s.axis, al, s.c, 0), across, 0.7, yTop, 0.12, 0.09);
          pedestal(pos[0], pos[2]);
          brace(P(s.axis, al, s.c + 0.33, yTop - 0.12), P(s.axis, al, s.c + 0.05, yTop - 0.5), 0.035);
        } else {
          box(steel, [pos[0], (yTop + 0.02) / 2 + 0.02, pos[2]], [0.09, yTop - 0.02, 0.09]);
          box(conc, [pos[0], 0.05, pos[2]], [0.3, 0.1, 0.3]);
        }
        shoes.push({ pos: P(s.axis, al, s.c, yTop + 0.01), size: s.axis === 'x' ? [0.2, 0.08, Math.max(0.06, s.r * 1.3)] : [Math.max(0.06, s.r * 1.3), 0.08, 0.2] });
        colliders.push({ x: pos[0], z: pos[2], r: 0.22 });
        nSup++;
      }
    }

    const group = new THREE.Group();
    group.name = 'walk3d-steel';
    const mk = (list, color, rough, metal) => {
      if (!list.length) return null;
      const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: rough, metalness: metal });
      m.name = 'w3:' + color;
      const g = new THREE.BoxGeometry(1, 1, 1);
      const mesh = new THREE.InstancedMesh(g, m, list.length);
      const mx = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
      list.forEach((b, i) => {
        if (b.from) {
          const a = new THREE.Vector3(...b.from), c = new THREE.Vector3(...b.to);
          const d = new THREE.Vector3().subVectors(c, a);
          const L2 = d.length();
          q.setFromUnitVectors(up, d.normalize());
          mx.compose(a.clone().add(c).multiplyScalar(0.5), q, new THREE.Vector3(b.t, L2, b.t));
        } else {
          mx.compose(new THREE.Vector3(...b.pos), new THREE.Quaternion(), new THREE.Vector3(Math.max(b.size[0], 1e-3), Math.max(b.size[1], 1e-3), Math.max(b.size[2], 1e-3)));
        }
        mesh.setMatrixAt(i, mx);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.userData.steel = true;
      mesh.userData.baseMat = m;
      group.add(mesh);
      return mesh;
    };
    mk(steel, '#6f7c8b', 0.55, 0.5);
    mk(conc, '#b9b6ae', 0.92, 0);
    mk(shoes, '#4b5563', 0.5, 0.5);
    return { group, colliders, racks, stats: { racks: racks.length, supports: nSup, bents: racks.reduce((s, r) => s + r.bents.length, 0) } };
  }

  function applySteel() {
    const s = st3();
    const p = plant();
    if (W.steel && W.steel.group.parent) W.steel.group.parent.remove(W.steel.group);
    if (W.steel) W.steel.group.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    W.steel = null; W.racks = []; W.colliders = [];
    if (!s || !p || !cfg.steel) return;
    const t0 = performance.now();
    W.steel = safe(() => buildSteel(p), null);
    if (!W.steel) return;
    W.steel.ms = Math.round(performance.now() - t0);
    p.root.add(W.steel.group);
    W.racks = W.steel.racks;
    W.colliders = W.steel.colliders;
    if (s.renderer) s.renderer.shadowMap.needsUpdate = true;
    if (W.section.on) applySection();
  }

  /* ================================================================================================================
   * Walk controller (replaces the orbit controller of view3d.js while walking)
   * ============================================================================================================== */

  class Walker {
    constructor(camera, dom, pos, yaw) {
      const THREE = T();
      this.camera = camera; this.dom = dom;
      this.pos = new THREE.Vector3(pos[0], EYE, pos[2]);
      this.yaw = yaw || 0; this.pitch = -0.05;
      this.vel = new THREE.Vector3();
      this.last = 0;
      this.glide = null;
      this.goal = { r: 8, target: new THREE.Vector3(), theta: 0, phi: 1 }; // read by view3d.js (dblclick)
      this.cur = this.goal;
      this.minR = 1; this.maxR = 2000;
    }
    forward() { return [-Math.sin(this.yaw), 0, -Math.cos(this.yaw)]; }
    set(target) {
      if (!target) return;
      this.walkTo([target.x, 0, target.z], [target.x, target.y || EYE, target.z]);
    }
    /** Glide to a free standing point ~3.5 m in front of `lookAt` (or to `to`). */
    walkTo(to, lookAt) {
      const THREE = T();
      const tgt = lookAt || to;
      let dir = [this.pos.x - tgt[0], 0, this.pos.z - tgt[2]];
      let dl = Math.hypot(dir[0], dir[2]);
      if (dl < 0.01) { dir = [0, 0, 1]; dl = 1; }
      dir = [dir[0] / dl, 0, dir[2] / dl];
      let dest = lookAt ? [tgt[0] + dir[0] * 3.5, 0, tgt[2] + dir[2] * 3.5] : [to[0], 0, to[2]];
      dest = freeSpot(dest);
      const yaw = Math.atan2(-(tgt[0] - dest[0]), -(tgt[2] - dest[2]));
      const pitch = lookAt ? clamp(Math.atan2((tgt[1] || EYE) - EYE, Math.hypot(tgt[0] - dest[0], tgt[2] - dest[2])), -0.9, 0.9) : this.pitch;
      let dy = yaw - this.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      this.glide = { t: 0, from: this.pos.clone(), to: new THREE.Vector3(dest[0], EYE, dest[2]), yaw0: this.yaw, yaw1: this.yaw + dy, p0: this.pitch, p1: pitch };
      req();
    }
    rotate(dx, dy) {
      this.yaw -= dx * 0.0042;
      this.pitch = clamp(this.pitch - dy * 0.0042, -1.4, 1.4);
      this.glide = null;
      req();
    }
    pan(dx, dy) { this.rotate(dx, dy); }
    zoom(f) {
      // wheel = step forward / back
      const d = clamp((1 - f) * 6, -1.2, 1.2);
      const fw = this.forward();
      this.tryMove(fw[0] * d, fw[2] * d);
      req();
    }
    tryMove(dx, dz) {
      const p = resolve([this.pos.x + dx, 0, this.pos.z + dz]);
      this.pos.x = p[0]; this.pos.z = p[2];
    }
    step() {
      const now = performance.now();
      const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 0.016;
      this.last = now;
      if (this.glide) {
        const g = this.glide;
        g.t = Math.min(1, g.t + dt / 0.7);
        const e = g.t < 0.5 ? 2 * g.t * g.t : 1 - Math.pow(-2 * g.t + 2, 2) / 2;
        this.pos.lerpVectors(g.from, g.to, e);
        this.yaw = g.yaw0 + (g.yaw1 - g.yaw0) * e;
        this.pitch = g.p0 + (g.p1 - g.p0) * e;
        if (g.t >= 1) this.glide = null;
        this.apply();
        return true;
      }
      const k = W.keys;
      let f = 0, s = 0, turn = 0;
      if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
      if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
      if (k.has('KeyD') || k.has('ArrowRight')) s += 1;
      if (k.has('KeyA') || k.has('ArrowLeft')) s -= 1;
      if (k.has('KeyQ')) turn += 1;
      if (k.has('KeyE')) turn -= 1;
      const run = k.has('ShiftLeft') || k.has('ShiftRight');
      const speed = run ? RUN : WALK;
      if (turn) this.yaw += turn * dt * 1.6;
      const fw = this.forward(), rt = [-fw[2], 0, fw[0]];
      const n = Math.hypot(f, s) || 1;
      const tx = (fw[0] * f + rt[0] * s) / n * speed, tz = (fw[2] * f + rt[2] * s) / n * speed;
      const a = Math.min(1, dt * 10);
      this.vel.x += (tx - this.vel.x) * a;
      this.vel.z += (tz - this.vel.z) * a;
      const moving = Math.abs(this.vel.x) + Math.abs(this.vel.z) > 0.01 || !!turn;
      if (moving) this.tryMove(this.vel.x * dt, this.vel.z * dt);
      else this.vel.set(0, 0, 0);
      this.apply();
      return moving || f !== 0 || s !== 0;
    }
    apply() {
      const c = this.camera;
      c.position.copy(this.pos);
      c.up.set(0, 1, 0);
      c.rotation.order = 'YXZ';
      c.rotation.set(this.pitch, this.yaw, 0);
      c.near = 0.05; c.far = 900;
      c.updateProjectionMatrix();
      c.updateMatrixWorld();
      this.goal.target.set(this.pos.x + this.forward()[0] * 5, EYE, this.pos.z + this.forward()[2] * 5);
    }
  }

  /** Obstacles at body height for collisions: equipment shapes + steel columns. */
  function bodyObstacles() {
    const p = plant();
    const list = [];
    if (p && p.obstacles) for (const o of p.obstacles) if (o.y0 < 1.9 && o.y1 > 0.15) list.push(o);
    return list;
  }
  /** Push a ground point out of every obstacle (circle / box / column) -> point. */
  function resolve(pt) {
    let x = pt[0], z = pt[2];
    const obs = bodyObstacles();
    for (let it = 0; it < 4; it++) {
      let moved = false;
      for (const o of obs) {
        if (o.round) {
          const R = (o.R || 0.5) + BODY_R;
          const dx = x - o.cx, dz = z - o.cz, d = Math.hypot(dx, dz);
          if (d < R) { const k = d > 1e-4 ? R / d : 1; x = o.cx + (d > 1e-4 ? dx : R) * (d > 1e-4 ? k : 1); z = o.cz + (d > 1e-4 ? dz * k : 0); moved = true; }
        } else {
          const x0 = o.x0 - BODY_R, x1 = o.x1 + BODY_R, z0 = o.z0 - BODY_R, z1 = o.z1 + BODY_R;
          if (x > x0 && x < x1 && z > z0 && z < z1) {
            const pen = [[x - x0, -1, 0], [x1 - x, 1, 0], [z - z0, 0, -1], [z1 - z, 0, 1]].sort((a, b) => a[0] - b[0])[0];
            if (pen[1]) x = pen[1] < 0 ? x0 : x1; else z = pen[2] < 0 ? z0 : z1;
            moved = true;
          }
        }
      }
      for (const c of W.colliders) {
        const R = c.r + BODY_R;
        const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz);
        if (d < R && d > 1e-4) { x = c.x + dx / d * R; z = c.z + dz / d * R; moved = true; }
      }
      if (!moved) break;
    }
    const b = p => p;
    const pl = plant();
    if (pl && pl.bounds) {
      x = clamp(x, pl.bounds.min.x - 40, pl.bounds.max.x + 40);
      z = clamp(z, pl.bounds.min.z - 40, pl.bounds.max.z + 40);
    }
    return b([x, 0, z]);
  }
  const freeSpot = p => resolve(p);
  function blocked(x, z) { const r = resolve([x, 0, z]); return Math.hypot(r[0] - x, r[2] - z) > 0.01; }

  /* ================================================================================================================
   * Plot plan controller (orthographic top view)
   * ============================================================================================================== */

  class PlanCtl {
    constructor(camera, dom) {
      const THREE = T();
      this.camera = camera; this.dom = dom;
      this.c = new THREE.Vector2(); this.goalC = new THREE.Vector2();
      this.s = 0.05; this.goalS = 0.05;               // metres per screen pixel
      this.goal = { r: 30, target: new THREE.Vector3(), theta: 0, phi: 0 };
      this.cur = this.goal;
      this.minR = 1; this.maxR = 2000;
    }
    fitBounds(b, instant) {
      const w = this.dom.clientWidth || 800, h = this.dom.clientHeight || 600;
      const pad = 80, padTop = 150; // room for the overall dimensions, the HUD and the north arrow
      const bw = Math.max(4, b.max.x - b.min.x), bd = Math.max(4, b.max.z - b.min.z);
      this.goalS = Math.max(bw / Math.max(100, w - 2 * pad - (W.clash.open ? 330 : 0)), bd / Math.max(100, h - pad - padTop));
      this.goalC.set((b.min.x + b.max.x) / 2 + (W.clash.open ? 165 * this.goalS : 0), (b.min.z + b.max.z) / 2 - (padTop - pad) / 2 * this.goalS);
      if (instant) { this.c.copy(this.goalC); this.s = this.goalS; }
      this.apply();
      req();
    }
    set(target) {
      if (target && isFinite(target.x)) { this.goalC.set(target.x, target.z); this.goalS = Math.min(this.goalS, 0.025); }
      else { const p = plant(); if (p && p.bounds) this.fitBounds(p.bounds); }
      req();
    }
    rotate(dx, dy) { this.pan(dx, dy); }
    pan(dx, dy) {
      this.goalC.x -= dx * this.goalS; this.goalC.y -= dy * this.goalS;
      this.c.x -= dx * this.s; this.c.y -= dy * this.s;
      req();
    }
    zoom(f, toward) {
      const s1 = clamp(this.goalS * f, 0.002, 2);
      if (toward) {
        const k = 1 - s1 / this.goalS;
        this.goalC.x += (toward.x - this.goalC.x) * k;
        this.goalC.y += (toward.z - this.goalC.y) * k;
      }
      this.goalS = s1;
      req();
    }
    step() {
      const k = 0.3;
      this.c.lerp(this.goalC, k);
      this.s += (this.goalS - this.s) * k;
      const moving = this.c.distanceTo(this.goalC) > this.s * 0.5 || Math.abs(this.goalS - this.s) > this.s * 1e-3;
      if (!moving) { this.c.copy(this.goalC); this.s = this.goalS; }
      this.apply();
      return moving;
    }
    apply() {
      const c = this.camera;
      const w = this.dom.clientWidth || 800, h = this.dom.clientHeight || 600;
      c.left = -w / 2 * this.s; c.right = w / 2 * this.s; c.top = h / 2 * this.s; c.bottom = -h / 2 * this.s;
      c.near = 0.1; c.far = 2000;
      c.position.set(this.c.x, 400, this.c.y);
      c.up.set(0, 0, -1);
      c.lookAt(this.c.x, 0, this.c.y);
      c.updateProjectionMatrix();
      c.updateMatrixWorld();
      this.goal.r = this.s * h;
      this.goal.target.set(this.c.x, 0, this.c.y);
    }
    /** world (x, z) -> screen px in the view element */
    toScreen(x, z) {
      const w = this.dom.clientWidth || 800, h = this.dom.clientHeight || 600;
      return [(x - this.c.x) / this.s + w / 2, (z - this.c.y) / this.s + h / 2];
    }
  }

  /* ================================================================================================================
   * Modes
   * ============================================================================================================== */

  function req() { if (V3() && V3().requestRender) V3().requestRender(); }

  function ensure3D() {
    const v = V3();
    if (!v) return false;
    if (!v.isActive()) v.show();
    const s = st3();
    return !!(s && s.ready && !s.failed);
  }

  function setMode(m) {
    if (m !== 'orbit' && !ensure3D()) return false;
    const s = st3();
    if (!s || !s.ready) return false;
    if (W.mode === m) return true;
    leaveMode();
    if (m === 'walk') enterWalk(s);
    else if (m === 'plan') enterPlan(s);
    W.mode = m;
    s.el.classList.toggle('w3-walk', m === 'walk');
    s.el.classList.toggle('w3-plan', m === 'plan');
    syncUI();
    req();
    bus.emit('walk3d:mode', { mode: m });
    return true;
  }

  function leaveMode() {
    const s = st3();
    if (!s || W.mode === 'orbit') return;
    if (W.mode === 'walk') {
      if (document.pointerLockElement) safe(() => document.exitPointerLock());
      W.keys.clear();
      s.camera.fov = W.saved.fov;
      s.orbit = W.saved.orbit;
      s.orbit.apply();
      W.walker = null;
    } else if (W.mode === 'plan') {
      s.camera = W.saved.camera;
      s.orbit = W.saved.orbit;
      s.orbit.apply();
      if (W.overlay) W.overlay.textContent = '';
    }
    s.el.classList.remove('w3-walk', 'w3-plan');
    W.mode = 'orbit';
    W.saved = null;
    if (s.renderer) s.renderer.shadowMap.needsUpdate = true;
  }

  function spawnPoint() {
    const p = plant();
    const s = st3();
    if (!p || !p.bounds) return { pos: [0, 0, 8], yaw: 0 };
    const b = p.bounds;
    // from where the orbit camera looks: stand on the ground below the camera target, offset toward the camera
    const o = s.orbit;
    if (o && o.cur && o.cur.target) {
      const t = o.cur.target, cp = s.camera.position;
      let dx = cp.x - t.x, dz = cp.z - t.z;
      const dl = Math.hypot(dx, dz) || 1;
      dx /= dl; dz /= dl;
      const ext = Math.max(b.max.x - b.min.x, b.max.z - b.min.z) / 2;
      const start = [t.x + dx * Math.min(ext + 3, 14), 0, t.z + dz * Math.min(ext + 3, 14)];
      const pos = resolve(start);
      return { pos, yaw: Math.atan2(dx, dz) };
    }
    return { pos: resolve([(b.min.x + b.max.x) / 2, 0, b.max.z + 4]), yaw: 0 };
  }

  function enterWalk(s) {
    W.saved = { orbit: s.orbit, fov: s.camera.fov };
    const sp = spawnPoint();
    W.walker = new Walker(s.camera, s.renderer.domElement, sp.pos, sp.yaw);
    s.camera.fov = 62;
    s.orbit = W.walker;
    W.walker.apply();
    focus3D(s);
    UI.toast('Walk mode — W A S D to move, drag to look, Shift to run, Enter for mouse look, Esc to leave', { timeout: 3500 });
  }

  function enterPlan(s) {
    const THREE = T();
    if (!W.ortho) W.ortho = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 2000);
    W.saved = { orbit: s.orbit, camera: s.camera };
    s.camera = W.ortho;
    W.planCtl = new PlanCtl(W.ortho, s.el);
    s.orbit = W.planCtl;
    const p = plant();
    if (p && p.bounds) W.planCtl.fitBounds(p.bounds, true);
    if (s.renderer) s.renderer.shadowMap.needsUpdate = true;
  }

  /* ================================================================================================================
   * Keyboard (only while the 3D view has focus)
   * ============================================================================================================== */

  const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);
  /** keyboard focus to the 3D view (the focusable host around the WebGL canvas) */
  function focus3D(s) {
    s = s || st3();
    if (!s || !s.el) return;
    const host = s.el.querySelector('.v3d-canvas[tabindex]') || s.renderer.domElement;
    safe(() => host.focus({ preventScroll: true }));
  }
  function in3D() {
    const s = st3();
    if (!s || !s.active || !s.el) return false;
    if (s.renderer && document.pointerLockElement === s.renderer.domElement) return true;
    const a = document.activeElement;
    if (!a || a === document.body || a === document.documentElement) return true;
    if (a.tagName === 'INPUT' && s.el.contains(a) && /^(range|checkbox|radio|button)$/.test(a.type)) return true; // panel controls
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) || a.isContentEditable) return false;
    // inside the 3D view, or on the 2D sheet hidden underneath it (focus left there when the view opened)
    const center = s.el.parentElement;
    return s.el.contains(a) || !!(center && center.contains(a) && !a.closest('.df-dock, [role="dialog"]'));
  }
  function onKeyDown(e) {
    if (e.defaultPrevented || !in3D() || UI.isTyping(e)) return;
    if ((UI.isModalOpen && UI.isModalOpen()) || (UI.isMenuOpen && UI.isMenuOpen())) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const code = e.code, k = (e.key || '').toLowerCase();
    let used = true;
    const onSlider = e.target && e.target.type === 'range';
    if (onSlider && /^Arrow|^Home$|^End$|^Page/.test(e.key)) return; // the slider keeps its own keys
    if (W.mode === 'walk' && MOVE_KEYS.has(code)) { W.keys.add(code); req(); }
    else if (code === 'Escape') used = escape();
    else if (code === 'KeyW' && !e.shiftKey) setMode('walk');
    else if (k === 'm') toggleMeasure();
    else if (k === 'c') toggleClash();
    else if (k === 'x') toggleXray();
    else if (k === 'l') toggleLabels();
    else if (k === 'p') setMode(W.mode === 'plan' ? 'orbit' : 'plan');
    else if (k === 'k') toggleSection();
    else if (code === 'Enter' && W.mode === 'walk') lockMouse();
    else used = false;
    if (used) { e.preventDefault(); e.stopPropagation(); }
  }
  function onKeyUp(e) { if (W.keys.has(e.code)) { W.keys.delete(e.code); req(); } if (e.key === 'Shift') { W.keys.delete('ShiftLeft'); W.keys.delete('ShiftRight'); } }
  function escape() {
    if (W.measure.on && W.measure.a) { W.measure.a = null; drawMeasure(); return true; }
    if (W.measure.on) { toggleMeasure(false); return true; }
    if (W.section.on) { toggleSection(false); return true; }
    if (W.clash.open) { toggleClash(false); return true; }
    if (W.mode !== 'orbit') { setMode('orbit'); return true; }
    return false;
  }

  function lockMouse() {
    const s = st3();
    if (!s || !s.renderer) return;
    const c = s.renderer.domElement;
    if (document.pointerLockElement === c) { document.exitPointerLock(); return; }
    safe(() => { const r = c.requestPointerLock(); if (r && r.catch) r.catch(() => {}); });
  }
  function onMouseMove(e) {
    const s = st3();
    if (!s || !s.renderer || document.pointerLockElement !== s.renderer.domElement || !W.walker) return;
    W.walker.rotate(e.movementX || 0, e.movementY || 0);
  }

  /* ================================================================================================================
   * Measure
   * ============================================================================================================== */

  function toggleMeasure(on) {
    const want = on === undefined ? !W.measure.on : !!on;
    if (want && !ensure3D()) return;
    W.measure.on = want;
    W.measure.a = null;
    if (!want) W.measure.hover = null;
    const s = st3();
    if (s && s.el) s.el.classList.toggle('w3-measuring', want);
    drawMeasure();
    syncUI();
    if (want) bus.emit('status', 'Measure — click two points (surfaces or ground) · Esc to finish');
  }

  function pointAt(e) {
    const s = st3();
    if (!s) return null;
    let cx = e.clientX, cy = e.clientY;
    if (document.pointerLockElement === s.renderer.domElement) { const r = s.renderer.domElement.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; }
    const p = V3().surfacePoint ? V3().surfacePoint(cx, cy) : null;
    if (p) return [p.x, p.y, p.z];
    // steel (not in view3d pickables) and ground
    return null;
  }

  function onClick(e) {
    const s = st3();
    if (W.measure.on) {
      const p = pointAt(e);
      if (!p) return true;
      if (!W.measure.a) W.measure.a = p;
      else {
        W.measure.list.push({ a: W.measure.a, b: p, id: PID.uid('m') });
        W.measure.a = null;
      }
      drawMeasure();
      return true;
    }
    if (W.mode === 'walk' && s && document.pointerLockElement === s.renderer.domElement) {
      // mouse lock: select what the crosshair points at
      const r = s.renderer.domElement.getBoundingClientRect();
      const id = V3().pick ? V3().pick(r.left + r.width / 2, r.top + r.height / 2) : null;
      if (id && PID.Editor && PID.Editor.select) safe(() => PID.Editor.select([id]));
      return true;
    }
    return false;
  }

  const hoverMeasure = PID.throttle ? PID.throttle(e => {
    if (!W.measure.on || !W.measure.a) return;
    W.measure.hover = pointAt(e);
    drawMeasure();
  }, 40) : () => {};

  function measureGroup() {
    const s = st3();
    if (!s || !s.scene) return null;
    if (!W.mGroup) { W.mGroup = new (T().Group)(); W.mGroup.name = 'walk3d-measure'; W.mGroup.renderOrder = 20; }
    if (W.mGroup.parent !== s.scene) s.scene.add(W.mGroup);
    return W.mGroup;
  }
  function drawMeasure() {
    const THREE = T();
    const g = measureGroup();
    if (!g) return;
    g.children.slice().forEach(c => { g.remove(c); if (c.geometry) c.geometry.dispose(); if (c.material) c.material.dispose(); });
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2563eb';
    const line = (a, b, dashed) => {
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
      const m = dashed ? new THREE.LineDashedMaterial({ color: accent, dashSize: 0.12, gapSize: 0.08, depthTest: false, transparent: true }) : new THREE.LineBasicMaterial({ color: accent, depthTest: false, transparent: true });
      const l = new THREE.Line(geo, m);
      if (dashed) l.computeLineDistances();
      l.renderOrder = 20;
      g.add(l);
    };
    const dotAt = p => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), new THREE.MeshBasicMaterial({ color: accent, depthTest: false, transparent: true, opacity: 0.95 }));
      m.position.set(...p); m.renderOrder = 21; g.add(m);
    };
    const list = W.measure.list.slice();
    for (const m of list) {
      line(m.a, m.b);
      // vertical / horizontal components (dashed)
      const corner = [m.b[0], m.a[1], m.b[2]];
      if (Math.abs(m.a[1] - m.b[1]) > 0.05 && Math.hypot(m.a[0] - m.b[0], m.a[2] - m.b[2]) > 0.05) { line(m.a, corner, true); line(corner, m.b, true); }
      dotAt(m.a); dotAt(m.b);
    }
    if (W.measure.a) {
      dotAt(W.measure.a);
      if (W.measure.hover) line(W.measure.a, W.measure.hover, true);
    }
    renderMeasurePanel();
    req();
  }

  function renderMeasurePanel() {
    const host = W.els.stack;
    if (!host) return;
    let p = host.querySelector('.w3-measure');
    if (!W.measure.on && !W.measure.list.length) { if (p) p.remove(); return; }
    if (!p) { p = el('div', { class: 'w3-card w3-measure' }); host.appendChild(p); }
    p.textContent = '';
    p.appendChild(el('div', { class: 'w3-card-head' }, el('span', { class: 'w3-ic', html: UI.icon('ruler', 14) }), el('b', null, 'Measure'),
      el('span', { class: 'spacer' }),
      W.measure.list.length ? btn('Clear', () => { W.measure.list = []; W.measure.a = null; drawMeasure(); }, 'w3-link') : null,
      iconBtn('x', 'Close (Esc)', () => { toggleMeasure(false); W.measure.list = []; drawMeasure(); })));
    const hint = W.measure.on ? (W.measure.a ? 'Click the second point' : 'Click the first point') : 'Measure is off';
    p.appendChild(el('div', { class: 'w3-hint' }, hint));
    W.measure.list.slice(-6).forEach((m, i) => {
      const d = len(sub(m.b, m.a)), hz = Math.hypot(m.b[0] - m.a[0], m.b[2] - m.a[2]), vt = m.b[1] - m.a[1];
      p.appendChild(el('div', { class: 'w3-mrow' },
        el('span', { class: 'w3-mn' }, String(W.measure.list.length - Math.min(6, W.measure.list.length) + i + 1)),
        el('span', { class: 'w3-md mono' }, fmtM(d)),
        el('span', { class: 'w3-mc faint mono' }, `H ${hz.toFixed(2)} · V ${vt >= 0 ? '+' : ''}${vt.toFixed(2)}`)));
    });
    if (W.measure.a && W.measure.hover) {
      p.appendChild(el('div', { class: 'w3-mrow live' }, el('span', { class: 'w3-mn' }, '·'), el('span', { class: 'w3-md mono' }, fmtM(len(sub(W.measure.hover, W.measure.a)))), el('span', { class: 'w3-mc faint' }, 'live')));
    }
  }

  /* ================================================================================================================
   * Clash check
   * ============================================================================================================== */

  function nameOf(id) {
    const p = plant();
    const o = p && p.objects.get(id);
    if (o && o.label && o.label.tag) return o.label.tag;
    const d = doc();
    const it = d && d.get(id);
    if (it) {
      if (it.type === 'pipe') return it.lineNo || ((PID.LineTypes[it.lineType] || {}).name || 'Line');
      return it.tag || d.symbolDef(it).name;
    }
    if (o && o.kind === 'pipe') {
      // a line without its own label: the labelled piece of the same run
      const pg = p.pipes3.get(id);
      if (pg && pg.run && pg.run.pieces) for (const pc of pg.run.pieces) { const q = p.objects.get(pc.pipe.id); if (q && q.label && q.label.tag) return q.label.tag; if (pc.pipe.lineNo) return pc.pipe.lineNo; }
      return 'Line';
    }
    return id;
  }
  function kindName(id) {
    const d = doc(); const it = d && d.get(id);
    if (it && it.type === 'component') return d.symbolDef(it).name;
    const o = plant() && plant().objects.get(id);
    return o ? (o.kind === 'pipe' ? 'line' : o.kind) : '';
  }

  /** Run the clash check on the current 3D plant. */
  function clashCheck() {
    const THREE = T();
    const p = plant();
    const out = [];
    if (!p || !p.pipes3) return out;
    const t0 = performance.now();
    const pieces = [];
    p.pipes3.forEach((pg, id) => { if (pg.pts3 && pg.pts3.length > 1) pieces.push({ id, pts: pg.pts3, r: pg.r || 0.05, run: pg.run }); });
    const eqs = (p.obstacles || []).map(o => {
      const obj = p.objects.get(o.id);
      const box = new THREE.Box3();
      if (obj) for (const g of obj.groups) box.expandByObject(g);
      return { o, obj, box, meshes: obj ? obj.meshes : [] };
    }).filter(e => e.meshes.length);
    const rc = new THREE.Raycaster();
    // pipes through equipment
    if (cfg.clashPipes) {
      for (const pc of pieces) {
        const ends = [];
        const run = pc.run || {};
        if (run.start && run.start.item && run.pts3) ends.push({ item: run.start.item, p: run.pts3[0] });
        if (run.end && run.end.item && run.pts3) ends.push({ item: run.end.item, p: run.pts3[run.pts3.length - 1] });
        const found = new Map();
        for (let i = 1; i < pc.pts.length; i++) {
          const a = pc.pts[i - 1], b = pc.pts[i];
          const L = len(sub(b, a));
          if (L < 0.02) continue;
          const segBox = new THREE.Box3(new THREE.Vector3(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])), new THREE.Vector3(Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2]))).expandByScalar(pc.r);
          const dir = mul(sub(b, a), 1 / L);
          const perp1 = Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
          const perp2 = [dir[1] * perp1[2] - dir[2] * perp1[1], dir[2] * perp1[0] - dir[0] * perp1[2], dir[0] * perp1[1] - dir[1] * perp1[0]];
          const p1n = [dir[1] * perp2[2] - dir[2] * perp2[1], dir[2] * perp2[0] - dir[0] * perp2[2], dir[0] * perp2[1] - dir[1] * perp2[0]];
          for (const e of eqs) {
            if (found.has(e.o.id) || !e.box.intersectsBox(segBox)) continue;
            const own = ends.filter(x => x.item === e.o.id || (e.obj && e.obj.aliasIds && e.obj.aliasIds.indexOf(x.item) >= 0));
            const offs = [[0, 0, 0], mul(perp2, pc.r * 0.85), mul(perp2, -pc.r * 0.85), mul(p1n, pc.r * 0.85), mul(p1n, -pc.r * 0.85)];
            let hit = null;
            for (const off of offs) {
              for (const [o0, dd] of [[add(a, off), dir], [add(b, off), mul(dir, -1)]]) {
                rc.set(new THREE.Vector3(...o0), new THREE.Vector3(...dd));
                rc.near = 0; rc.far = L;
                const hs = rc.intersectObjects(e.meshes, false);
                for (const h of hs) {
                  const hp = [h.point.x, h.point.y, h.point.z];
                  const mname = h.object.material && h.object.material.name;
                  if (own.length) {
                    if (own.some(x => len(sub(hp, x.p)) < 1.6)) continue;          // its own nozzle connection
                    if (/grating|struct|insul/.test(mname || '')) continue;      // platform penetration on its own vessel
                  }
                  hit = hp; break;
                }
                if (hit) break;
              }
              if (hit) break;
            }
            if (hit) found.set(e.o.id, hit);
          }
        }
        found.forEach((pt, eqId) => out.push({
          kind: 'pipe-equipment', sev: 'clash', a: pc.id, b: eqId, point: pt,
          text: `${nameOf(pc.id)} runs through ${nameOf(eqId)}`,
        }));
      }
    }
    // pipe vs pipe
    if (cfg.clashPipePipe) {
      const bb = pieces.map(pc => {
        const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (const q of pc.pts) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], q[k] - pc.r); b[k + 3] = Math.max(b[k + 3], q[k] + pc.r); }
        return b;
      });
      const isJoint = (pa, pb, c, rr) => {
        // contact at an end of one piece that touches the other piece = a tee / joint, not a clash
        for (const [P1, P2] of [[pa, pb], [pb, pa]]) {
          for (const e of [P1.pts[0], P1.pts[P1.pts.length - 1]]) {
            if (len(sub(e, c)) < Math.max(0.35, P1.r * 5) && pointPolyDist(e, P2.pts) < rr + 0.06) return true;
          }
        }
        return false;
      };
      for (let i = 0; i < pieces.length; i++) {
        for (let j = i + 1; j < pieces.length; j++) {
          const A = pieces[i], Bp = pieces[j], ba = bb[i], b2 = bb[j];
          if (ba[0] > b2[3] || b2[0] > ba[3] || ba[1] > b2[4] || b2[1] > ba[4] || ba[2] > b2[5] || b2[2] > ba[5]) continue;
          if (A.run && A.run === Bp.run) continue;
          const rr = A.r + Bp.r;
          let best = null;
          for (let s1 = 1; s1 < A.pts.length; s1++) {
            for (let s2 = 1; s2 < Bp.pts.length; s2++) {
              const q = segSeg(A.pts[s1 - 1], A.pts[s1], Bp.pts[s2 - 1], Bp.pts[s2]);
              if (q.d < rr - 0.004 && (!best || q.d < best.d)) {
                const c = mul(add(q.c1, q.c2), 0.5);
                if (!isJoint(A, Bp, c, rr)) best = { d: q.d, c };
              }
            }
          }
          if (best) out.push({ kind: 'pipe-pipe', sev: 'clash', a: A.id, b: Bp.id, point: best.c, text: `${nameOf(A.id)} crosses ${nameOf(Bp.id)}`, gap: best.d - rr });
        }
      }
    }
    // equipment overlap / spacing
    if (cfg.clashSpacing) {
      const ob = p.obstacles || [];
      const gapOf = (a, b) => {
        if (a.round && b.round) return Math.hypot(a.cx - b.cx, a.cz - b.cz) - a.R - b.R;
        const boxGap = (x0, x1, z0, z1, X0, X1, Z0, Z1) => {
          const gx = Math.max(X0 - x1, x0 - X1, 0), gz = Math.max(Z0 - z1, z0 - Z1, 0);
          if (gx > 0 || gz > 0) return Math.hypot(gx, gz);
          return -Math.min(x1 - X0, X1 - x0, z1 - Z0, Z1 - z0);
        };
        const fp = o => (o.round ? [o.cx - o.R, o.cx + o.R, o.cz - o.R, o.cz + o.R] : [o.x0, o.x1, o.z0, o.z1]);
        if (a.round !== b.round) {
          const c = a.round ? a : b, q = a.round ? b : a;
          const dx = Math.max(q.x0 - c.cx, 0, c.cx - q.x1), dz = Math.max(q.z0 - c.cz, 0, c.cz - q.z1);
          const inside = dx === 0 && dz === 0;
          return inside ? -c.R : Math.hypot(dx, dz) - c.R;
        }
        return boxGap(...fp(a), ...fp(b));
      };
      for (let i = 0; i < ob.length; i++) {
        for (let j = i + 1; j < ob.length; j++) {
          const a = ob[i], b = ob[j];
          const g = gapOf(a, b);
          const vert = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
          const mid = [(a.cx + b.cx) / 2, Math.min(a.y1, b.y1, 1.2), (a.cz + b.cz) / 2];
          if (g < -0.01 && vert > 0) out.push({ kind: 'equipment-overlap', sev: 'clash', a: a.id, b: b.id, point: mid, gap: g, text: `${nameOf(a.id)} overlaps ${nameOf(b.id)} by ${fmtM(-g)}` });
          else if (g < cfg.minClear) out.push({ kind: 'spacing', sev: 'warning', a: a.id, b: b.id, point: mid, gap: g, text: `${nameOf(a.id)} – ${nameOf(b.id)}: ${fmtM(Math.max(0, g))} clear (min. ${fmtM(cfg.minClear)})` });
        }
      }
    }
    out.sort((x, y) => (x.sev === y.sev ? 0 : x.sev === 'clash' ? -1 : 1));
    out.forEach((c, i) => { c.n = i + 1; c.id = `${c.kind}:${c.a}:${c.b}`; });
    W.clash.ms = Math.round(performance.now() - t0);
    return out;
  }

  function toggleClash(on) {
    const want = on === undefined ? !W.clash.open : !!on;
    if (want && !ensure3D()) return;
    W.clash.open = want;
    const s = st3();
    if (s && s.el) s.el.classList.toggle('w3-clash-open', want);
    if (want) runClash(); else { W.clash.list = []; W.clash.idx = -1; drawClashMarkers(); renderClash(); }
    syncUI();
  }
  function runClash() {
    W.clash.list = safe(() => clashCheck(), []);
    W.clash.idx = -1;
    drawClashMarkers();
    renderClash();
    bus.emit('walk3d:clash', { count: W.clash.list.length });
  }

  function drawClashMarkers() {
    const THREE = T();
    const s = st3();
    if (!s || !s.scene) return;
    if (!W.cGroup) { W.cGroup = new THREE.Group(); W.cGroup.name = 'walk3d-clash'; }
    if (W.cGroup.parent !== s.scene) s.scene.add(W.cGroup);
    W.cGroup.children.slice().forEach(c => { W.cGroup.remove(c); if (c.geometry) c.geometry.dispose(); if (c.material) c.material.dispose(); });
    W.clash.list.forEach((c, i) => {
      const cur = i === W.clash.idx;
      const col = c.sev === 'clash' ? '#e11d48' : '#f59e0b';
      const m = new THREE.Mesh(new THREE.SphereGeometry(cur ? 0.32 : 0.22, 18, 12), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: cur ? 0.55 : 0.38, depthTest: false }));
      m.position.set(...c.point);
      m.renderOrder = 18;
      W.cGroup.add(m);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(cur ? 0.42 : 0.3, 0.018, 6, 32), new THREE.MeshBasicMaterial({ color: col, depthTest: false, transparent: true, opacity: 0.9 }));
      ring.position.set(...c.point);
      ring.rotation.x = Math.PI / 2;
      ring.renderOrder = 19;
      W.cGroup.add(ring);
    });
    syncBadges();
    req();
  }

  function focusClash(i) {
    const c = W.clash.list[i];
    if (!c) return;
    W.clash.idx = i;
    drawClashMarkers();
    renderClash();
    const THREE = T();
    const s = st3();
    const pt = new THREE.Vector3(...c.point);
    if (W.mode === 'walk' && W.walker) W.walker.walkTo(null, c.point);
    else if (W.mode === 'plan' && W.planCtl) W.planCtl.set(pt);
    else if (s && s.orbit) s.orbit.set(pt, 7);
    const d = doc();
    const ids = [c.a, c.b].filter(id => d && d.has(id));
    if (ids.length && PID.Editor && PID.Editor.select) safe(() => PID.Editor.select(ids));
    bus.emit('status', `Clash ${c.n} of ${W.clash.list.length}: ${c.text}`);
  }

  function renderClash() {
    const s = st3();
    if (!s || !s.el) return;
    let p = W.els.clash;
    if (!W.clash.open) { if (p) { p.remove(); W.els.clash = null; } return; }
    if (!p) { p = el('aside', { class: 'w3-clash', 'aria-label': 'Clash check' }); s.el.appendChild(p); W.els.clash = p; }
    p.textContent = '';
    const list = W.clash.list;
    const nC = list.filter(c => c.sev === 'clash').length, nW = list.length - nC;
    p.appendChild(el('div', { class: 'w3-clash-head' },
      el('span', { class: 'w3-ic', html: UI.icon('clash', 16) }), el('b', null, 'Clash check'),
      el('span', { class: 'spacer' }),
      iconBtn('refresh', 'Run again', () => runClash()),
      iconBtn('download', 'Export clash report (CSV)', () => exportClashes()),
      iconBtn('x', 'Close (Esc)', () => toggleClash(false))));
    p.appendChild(el('div', { class: 'w3-clash-sum' },
      el('span', { class: `w3-pill ${nC ? 'bad' : 'ok'}` }, el('b', null, String(nC)), ` clash${nC === 1 ? '' : 'es'}`),
      el('span', { class: `w3-pill ${nW ? 'warn' : 'ok'}` }, el('b', null, String(nW)), ` spacing warning${nW === 1 ? '' : 's'}`),
      el('span', { class: 'faint small' }, `${W.clash.ms} ms`)));
    const opt = (key, label) => {
      const cb = el('input', { type: 'checkbox', class: 'checkbox', checked: !!cfg[key] });
      cb.addEventListener('change', () => { cfg[key] = cb.checked; saveCfg(); runClash(); });
      return el('label', { class: 'checkbox-label small' }, cb, el('span', null, label));
    };
    const clr = el('input', { type: 'number', class: 'input input-sm w3-num', min: 0, max: 10, step: 0.1, value: cfg.minClear });
    clr.addEventListener('change', () => { const v = +clr.value; if (v >= 0 && v <= 10) { cfg.minClear = v; saveCfg(); runClash(); } });
    p.appendChild(el('div', { class: 'w3-clash-opts' }, opt('clashPipes', 'Pipe / equipment'), opt('clashPipePipe', 'Pipe / pipe'), opt('clashSpacing', 'Spacing'),
      el('label', { class: 'w3-clr small' }, 'Min. clearance', clr, 'm')));
    const ul = el('div', { class: 'w3-clash-list', role: 'list' });
    if (!list.length) {
      ul.appendChild(el('div', { class: 'w3-empty' }, el('span', { class: 'w3-ok', html: UI.icon('check-circle', 26) }), el('b', null, 'No clashes found'),
        el('span', { class: 'faint small' }, 'Pipes, equipment and spacing are clear for the checks that are on.')));
    }
    list.forEach((c, i) => {
      const row = el('div', { class: `w3-crow ${c.sev}${i === W.clash.idx ? ' cur' : ''}`, role: 'listitem', tabindex: '0', onClick: () => focusClash(i),
        onKeydown: e => { if (e.key === 'Enter') { e.preventDefault(); focusClash(i); } else if (e.key === 'ArrowDown') { e.preventDefault(); focusClash(Math.min(list.length - 1, i + 1)); focusRow(); } else if (e.key === 'ArrowUp') { e.preventDefault(); focusClash(Math.max(0, i - 1)); focusRow(); } } },
      el('span', { class: 'w3-cn' }, String(c.n)),
      el('div', { class: 'w3-cmain' },
        el('div', { class: 'w3-ct' }, c.text),
        el('div', { class: 'w3-cs faint' }, `${{ 'pipe-equipment': 'Pipe / equipment', 'pipe-pipe': 'Pipe / pipe', 'equipment-overlap': 'Equipment overlap', spacing: 'Spacing' }[c.kind]} · E ${c.point[0].toFixed(1)} N ${(-c.point[2]).toFixed(1)} EL ${c.point[1].toFixed(2)}`)));
      ul.appendChild(row);
    });
    p.appendChild(ul);
    if (W.clash.idx >= 0) { const r = ul.querySelector('.w3-crow.cur'); if (r) r.scrollIntoView({ block: 'nearest' }); }
  }
  function focusRow() { const r = W.els.clash && W.els.clash.querySelector('.w3-crow.cur'); if (r) r.focus(); }

  function exportClashes() {
    const rows = [['No', 'Severity', 'Type', 'Item A', 'Item B', 'Description', 'E (m)', 'N (m)', 'EL (m)', 'Gap (m)']];
    W.clash.list.forEach(c => rows.push([c.n, c.sev, c.kind, nameOf(c.a), nameOf(c.b), c.text, c.point[0].toFixed(2), (-c.point[2]).toFixed(2), c.point[1].toFixed(2), c.gap != null ? c.gap.toFixed(3) : '']));
    const csv = rows.map(r => r.map(v => { const s = String(v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n');
    const name = ((PID.app.project && PID.app.project.name) || 'plant').replace(/[\\/:*?"<>|]+/g, '_');
    UI.download(`${name} - clash report.csv`, '﻿' + csv, 'text/csv');
    if (PID.History && PID.History.log) safe(() => PID.History.log('export', `Exported 3D clash report (${plural(W.clash.list.length, 'item')})`));
  }

  /* ================================================================================================================
   * X-ray, section, labels
   * ============================================================================================================== */

  const XR = new Map();
  function xrayMat(base) {
    let m = XR.get(base.uuid);
    if (m) return m;
    m = base.clone();
    m.transparent = true;
    m.opacity = 0.16;
    m.depthWrite = false;
    m.name = (base.name || '') + ':xray';
    XR.set(base.uuid, m);
    return m;
  }
  function applyXray() {
    const p = plant();
    if (!p) return;
    p.objects.forEach(o => {
      if (o.alias || (o.kind !== 'equipment' && o.kind !== 'connector')) return;
      for (const m of o.meshes) {
        if (W.xray) {
          if (!m.userData.w3base) m.userData.w3base = m.userData.baseMat;
          m.userData.baseMat = xrayMat(m.userData.w3base);
          m.castShadow = false;
        } else if (m.userData.w3base) {
          m.userData.baseMat = m.userData.w3base;
          delete m.userData.w3base;
          m.castShadow = true;
        }
      }
    });
    const s = st3();
    if (s && s.renderer) s.renderer.shadowMap.needsUpdate = true;
    if (V3().refreshHighlights) V3().refreshHighlights();
  }
  function toggleXray(on) {
    const want = on === undefined ? !W.xray : !!on;
    if (want && !ensure3D()) return;
    W.xray = want;
    applyXray();
    syncUI();
  }

  function toggleLabels() {
    const set = V3() && V3()._settings;
    if (!set) return;
    if (set.labels === 'none') set.labels = W.labelsPrev && W.labelsPrev !== 'none' ? W.labelsPrev : 'all';
    else { W.labelsPrev = set.labels; set.labels = 'none'; }
    safe(() => localStorage.setItem('pid.view3d', JSON.stringify(set)));
    syncUI();
    req();
  }

  function sectionBounds() {
    const p = plant();
    if (!p || !p.bounds) return null;
    return p.bounds;
  }
  function applySection() {
    const THREE = T();
    const s = st3();
    if (!s || !s.renderer) return;
    const S = W.section;
    const b = sectionBounds();
    s.renderer.localClippingEnabled = true;
    if (!S.plane) S.plane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
    if (S.on && b) {
      const ax = S.axis === 'y' ? 'y' : S.axis;
      const lo = b.min[ax], hi = b.max[ax];
      const v = lo + (hi - lo) * S.t;
      const n = new THREE.Vector3(ax === 'x' ? -1 : 0, ax === 'y' ? -1 : 0, ax === 'z' ? -1 : 0);
      if (S.flip) n.negate();
      S.plane.normal.copy(n);
      S.plane.constant = S.flip ? -v : v;
    }
    const planes = S.on ? [S.plane] : null;
    const seen = new Set();
    const setMat = m => {
      if (!m || seen.has(m)) return;
      seen.add(m);
      if (m.clippingPlanes !== planes) { m.clippingPlanes = planes; m.clipShadows = true; m.side = planes ? THREE.DoubleSide : (m.userData && m.userData.w3side != null ? m.userData.w3side : THREE.FrontSide); m.needsUpdate = true; }
    };
    const p = plant();
    if (p) p.root.traverse(o => { if (o.isMesh) { setMat(o.material); setMat(o.userData.baseMat); setMat(o.userData.w3base); } });
    XR.forEach(setMat);
    // helper: translucent plane + outline at the cut
    if (S.helper) { s.scene.remove(S.helper); S.helper.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); S.helper = null; }
    if (S.on && b) {
      const g = new THREE.Group();
      const ax = S.axis;
      const v = b.min[ax] + (b.max[ax] - b.min[ax]) * S.t;
      const pad = 1.5;
      const wA = ax === 'x' ? b.max.z - b.min.z : b.max.x - b.min.x, hA = ax === 'y' ? b.max.z - b.min.z : b.max.y - b.min.y + 0.5;
      const geo = new THREE.PlaneGeometry(wA + pad * 2, hA + pad * 2);
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2563eb';
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }));
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.8 }));
      g.add(mesh, edge);
      const cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2, cy = (b.min.y + b.max.y) / 2 + 0.25;
      if (ax === 'x') { g.rotation.y = Math.PI / 2; g.position.set(v, cy, cz); }
      else if (ax === 'z') g.position.set(cx, cy, v);
      else { g.rotation.x = -Math.PI / 2; g.position.set(cx, v, cz); }
      g.renderOrder = 15;
      S.helper = g;
      s.scene.add(g);
    }
    if (s.renderer) s.renderer.shadowMap.needsUpdate = true;
    req();
  }
  function toggleSection(on) {
    const want = on === undefined ? !W.section.on : !!on;
    if (want && !ensure3D()) return;
    W.section.on = want;
    applySection();
    renderSectionPanel();
    syncUI();
  }
  function renderSectionPanel() {
    const host = W.els.stack;
    if (!host) return;
    let p = host.querySelector('.w3-section');
    if (!W.section.on) { if (p) p.remove(); return; }
    if (!p) { p = el('div', { class: 'w3-card w3-section' }); host.insertBefore(p, host.firstChild); }
    p.textContent = '';
    const S = W.section;
    const seg = el('div', { class: 'seg w3-seg' });
    [['x', 'X cut'], ['z', 'Z cut'], ['y', 'Elevation']].forEach(([k, label]) => {
      const b = el('button', { type: 'button', 'aria-pressed': String(S.axis === k) }, label);
      b.addEventListener('click', () => { S.axis = k; applySection(); renderSectionPanel(); });
      seg.appendChild(b);
    });
    const b = sectionBounds();
    const pos = b ? b.min[S.axis] + (b.max[S.axis] - b.min[S.axis]) * S.t : 0;
    const val = el('span', { class: 'w3-val mono' }, `${S.axis === 'y' ? 'EL' : S.axis.toUpperCase()} ${pos.toFixed(2)} m`);
    const range = el('input', { type: 'range', class: 'w3-range', min: 0, max: 1000, value: Math.round(S.t * 1000), 'aria-label': 'Section position' });
    range.addEventListener('input', () => {
      S.t = +range.value / 1000;
      applySection();
      const bb = sectionBounds();
      if (bb) val.textContent = `${S.axis === 'y' ? 'EL' : S.axis.toUpperCase()} ${(bb.min[S.axis] + (bb.max[S.axis] - bb.min[S.axis]) * S.t).toFixed(2)} m`;
    });
    p.append(
      el('div', { class: 'w3-card-head' }, el('span', { class: 'w3-ic', html: UI.icon('section', 14) }), el('b', null, 'Section'), el('span', { class: 'spacer' }),
        iconBtn('flip-h', 'Flip the kept side', () => { S.flip = !S.flip; applySection(); }),
        iconBtn('x', 'Remove section (Esc)', () => toggleSection(false))),
      seg, el('div', { class: 'w3-range-row' }, range, val));
  }

  /* ================================================================================================================
   * Plot plan overlay (SVG over the orthographic top view)
   * ============================================================================================================== */

  const SVGNS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, text) {
    const n = document.createElementNS(SVGNS, tag);
    for (const k in attrs) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }

  /** Plot plan data in plant metres: footprints, spacing dims, overall extents, racks. */
  function plotData() {
    const p = plant();
    if (!p || !p.obstacles) return null;
    const eqs = p.obstacles.map(o => {
      const fp = o.round ? { x0: o.cx - o.R, x1: o.cx + o.R, z0: o.cz - o.R, z1: o.cz + o.R } : { x0: o.x0, x1: o.x1, z0: o.z0, z1: o.z1 };
      return Object.assign({ id: o.id, tag: nameOf(o.id), name: kindName(o.id), round: o.round, R: o.R, cx: o.round ? o.cx : (o.x0 + o.x1) / 2, cz: o.round ? o.cz : (o.z0 + o.z1) / 2, h: o.y1 }, fp);
    });
    if (!eqs.length) return null;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    eqs.forEach(e => { x0 = Math.min(x0, e.x0); x1 = Math.max(x1, e.x1); z0 = Math.min(z0, e.z0); z1 = Math.max(z1, e.z1); });
    W.racks.forEach(rk => {
      const a = rk.axis === 'x' ? [rk.lo, rk.hi, rk.c - rk.w / 2, rk.c + rk.w / 2] : [rk.c - rk.w / 2, rk.c + rk.w / 2, rk.lo, rk.hi];
      x0 = Math.min(x0, a[0]); x1 = Math.max(x1, a[1]); z0 = Math.min(z0, a[2]); z1 = Math.max(z1, a[3]);
    });
    const datum = { x: Math.floor(x0) - 2, z: Math.ceil(z1) + 2 }; // SW corner: E = x - datum.x, N = datum.z - z
    // spacing: nearest neighbour to the east and to the south (footprints overlapping in the other direction)
    const dims = [];
    for (const a of eqs) {
      let bestE = null, bestS = null;
      for (const b of eqs) {
        if (a === b) continue;
        const ovZ = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0), ovX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
        if (ovZ > -0.2 && b.x0 >= a.x1 - 0.01) { const g = b.x0 - a.x1; if (!bestE || g < bestE.g) bestE = { b, g, at: (Math.max(a.z0, b.z0) + Math.min(a.z1, b.z1)) / 2 }; }
        if (ovX > -0.2 && b.z0 >= a.z1 - 0.01) { const g = b.z0 - a.z1; if (!bestS || g < bestS.g) bestS = { b, g, at: (Math.max(a.x0, b.x0) + Math.min(a.x1, b.x1)) / 2 }; }
      }
      if (bestE && bestE.g < 25) dims.push({ dir: 'x', a, b: bestE.b, g: bestE.g, from: a.x1, to: bestE.b.x0, at: bestE.at });
      if (bestS && bestS.g < 25) dims.push({ dir: 'z', a, b: bestS.b, g: bestS.g, from: a.z1, to: bestS.b.z0, at: bestS.at });
    }
    return { eqs, dims, ext: { x0, x1, z0, z1 }, datum, racks: W.racks, pipes: p.pipes3 };
  }

  function drawPlan() {
    const s = st3();
    if (!s || W.mode !== 'plan' || !W.planCtl) return;
    let svg = W.overlay;
    if (!svg || !svg.isConnected) {
      svg = svgEl('svg', { class: 'w3-plan-svg', 'aria-hidden': 'true' });
      s.el.appendChild(svg);
      W.overlay = svg;
    }
    svg.textContent = '';
    if (!document.getElementById('w3-plan-css')) document.head.appendChild(el('style', { id: 'w3-plan-css' }, PLAN_CSS));
    const w = s.el.clientWidth, h = s.el.clientHeight;
    svg.setAttribute('width', w); svg.setAttribute('height', h); svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const pd = plotData();
    if (!pd) return;
    buildPlanSVG(svg, pd, (x, z) => W.planCtl.toScreen(x, z), W.planCtl.s, { w, h, screen: true });
  }

  /** Draw the plot plan into an <svg>: map(x, z) -> [px, py]; s = metres per px. */
  function buildPlanSVG(svg, pd, map, s, o) {
    const g = svgEl('g', { class: 'w3-pp' });
    svg.appendChild(g);
    const ink = o.ink || 'currentColor';
    // coordinate grid every 5 m (screen) / labels on the edges
    const step = s * 60 > 5 ? (s * 60 > 10 ? 20 : 10) : 5;
    const ext = pd.ext, dt = pd.datum;
    const gx0 = Math.floor((ext.x0 - 6 - dt.x) / step) * step + dt.x, gx1 = ext.x1 + 6;
    const gz0 = ext.z0 - 6, gz1 = Math.ceil((ext.z1 + 6 - dt.z) / step) * step + dt.z;
    const grid = svgEl('g', { class: 'w3-pp-grid' });
    for (let x = gx0; x <= gx1; x += step) {
      const a = map(x, gz0), b = map(x, gz1);
      grid.appendChild(svgEl('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }));
      grid.appendChild(svgEl('text', { x: a[0] + 3, y: a[1] + 11, class: 'w3-pp-gl' }, `E ${Math.round(x - dt.x)}`));
    }
    for (let z = gz1; z >= gz0; z -= step) {
      const a = map(gx0, z), b = map(gx1, z);
      grid.appendChild(svgEl('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }));
      grid.appendChild(svgEl('text', { x: a[0] + 3, y: a[1] - 3, class: 'w3-pp-gl' }, `N ${Math.round(dt.z - z)}`));
    }
    g.appendChild(grid);
    // pipes (thin, by fluid colour)
    const pipes = svgEl('g', { class: 'w3-pp-pipes' });
    if (pd.pipes) pd.pipes.forEach(pg => {
      const pts = (pg.pts3 || []).map(q => map(q[0], q[2]).map(v => v.toFixed(1)).join(','));
      if (pts.length > 1) pipes.appendChild(svgEl('polyline', { points: pts.join(' '), stroke: FLUID_COL[pg.fluid] || FLUID_COL.process, 'stroke-width': Math.max(1, (pg.r || 0.05) * 2 / s) }));
    });
    g.appendChild(pipes);
    // racks
    pd.racks.forEach((rk, i) => {
      const a = rk.axis === 'x' ? [rk.lo, rk.c - rk.w / 2, rk.hi, rk.c + rk.w / 2] : [rk.c - rk.w / 2, rk.lo, rk.c + rk.w / 2, rk.hi];
      const p0 = map(a[0], a[1]), p1 = map(a[2], a[3]);
      g.appendChild(svgEl('rect', { class: 'w3-pp-rack', x: Math.min(p0[0], p1[0]), y: Math.min(p0[1], p1[1]), width: Math.abs(p1[0] - p0[0]), height: Math.abs(p1[1] - p0[1]) }));
      (rk.bents || []).forEach(al => {
        for (const sg of [-1, 1]) {
          const q = rk.axis === 'x' ? map(al, rk.c + sg * rk.w / 2) : map(rk.c + sg * rk.w / 2, al);
          g.appendChild(svgEl('rect', { class: 'w3-pp-col', x: q[0] - 3, y: q[1] - 3, width: 6, height: 6 }));
        }
      });
      const c = rk.axis === 'x' ? map((rk.lo + rk.hi) / 2, rk.c) : map(rk.c, (rk.lo + rk.hi) / 2);
      const t = svgEl('text', { class: 'w3-pp-racklbl', x: c[0], y: c[1] + 3.5, 'text-anchor': 'middle', transform: rk.axis === 'z' ? `rotate(-90 ${c[0]} ${c[1]})` : null }, `PIPE RACK PR-${i + 1} · ${plural(rk.tiers.length, 'tier')} · TOS EL ${rk.top.toFixed(2)}`);
      g.appendChild(t);
    });
    // footprints
    for (const e of pd.eqs) {
      const fg = svgEl('g', { class: 'w3-pp-eq' });
      if (e.round) {
        const c = map(e.cx, e.cz);
        fg.appendChild(svgEl('circle', { cx: c[0], cy: c[1], r: e.R / s }));
      } else {
        const a = map(e.x0, e.z0), b = map(e.x1, e.z1);
        fg.appendChild(svgEl('rect', { x: a[0], y: a[1], width: b[0] - a[0], height: b[1] - a[1] }));
      }
      const c = map(e.cx, e.cz);
      const cl = Math.min(14, Math.max(6, (e.x1 - e.x0) / s * 0.62));
      fg.appendChild(svgEl('path', { class: 'w3-pp-cl', d: `M${c[0] - cl} ${c[1]}H${c[0] + cl}M${c[0]} ${c[1] - cl}V${c[1] + cl}` }));
      const below = map(e.cx, e.z1);
      fg.appendChild(svgEl('text', { class: 'w3-pp-tag', x: c[0], y: below[1] + 13, 'text-anchor': 'middle' }, e.tag));
      fg.appendChild(svgEl('text', { class: 'w3-pp-co', x: c[0], y: below[1] + 24, 'text-anchor': 'middle' }, `E ${(e.cx - dt.x).toFixed(2)}  N ${(dt.z - e.cz).toFixed(2)}`));
      g.appendChild(fg);
    }
    // spacing dimensions
    if (cfg.dims) {
      const dg = svgEl('g', { class: 'w3-pp-dims' });
      for (const d of pd.dims) {
        const low = d.g < cfg.minClear;
        const a = d.dir === 'x' ? map(d.from, d.at) : map(d.at, d.from);
        const b = d.dir === 'x' ? map(d.to, d.at) : map(d.at, d.to);
        const pxLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (pxLen < 4) continue;
        const cls = `w3-pp-dim${low ? ' low' : ''}`;
        const gg = svgEl('g', { class: cls });
        gg.appendChild(svgEl('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], 'marker-start': 'url(#w3arr)', 'marker-end': 'url(#w3arr)' }));
        const tk = 5;
        if (d.dir === 'x') { gg.appendChild(svgEl('path', { d: `M${a[0]} ${a[1] - tk}v${2 * tk}M${b[0]} ${b[1] - tk}v${2 * tk}` })); }
        else { gg.appendChild(svgEl('path', { d: `M${a[0] - tk} ${a[1]}h${2 * tk}M${b[0] - tk} ${b[1]}h${2 * tk}` })); }
        const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
        const txt = d.g.toFixed(2);
        const tw = txt.length * 6.2 + 6;
        if (d.dir === 'x') {
          gg.appendChild(svgEl('rect', { class: 'w3-pp-dimbg', x: mx - tw / 2, y: my - 15, width: tw, height: 12, rx: 2 }));
          gg.appendChild(svgEl('text', { x: mx, y: my - 5.5, 'text-anchor': 'middle' }, txt));
        } else {
          gg.appendChild(svgEl('rect', { class: 'w3-pp-dimbg', x: mx + 3, y: my - 6, width: tw, height: 12, rx: 2 }));
          gg.appendChild(svgEl('text', { x: mx + 6, y: my + 3.5 }, txt));
        }
        dg.appendChild(gg);
      }
      // overall plot dimensions (top + left)
      const top = map(ext.x0, ext.z0), topR = map(ext.x1, ext.z0), botL = map(ext.x0, ext.z1);
      const oy = top[1] - 34, ox = top[0] - 34;
      const og = svgEl('g', { class: 'w3-pp-dim overall' });
      og.appendChild(svgEl('line', { x1: top[0], y1: oy, x2: topR[0], y2: oy, 'marker-start': 'url(#w3arr)', 'marker-end': 'url(#w3arr)' }));
      og.appendChild(svgEl('path', { d: `M${top[0]} ${oy - 6}V${top[1] - 4}M${topR[0]} ${oy - 6}V${top[1] - 4}` }));
      og.appendChild(svgEl('text', { x: (top[0] + topR[0]) / 2, y: oy - 5, 'text-anchor': 'middle' }, `${(ext.x1 - ext.x0).toFixed(2)} m`));
      og.appendChild(svgEl('line', { x1: ox, y1: top[1], x2: ox, y2: botL[1], 'marker-start': 'url(#w3arr)', 'marker-end': 'url(#w3arr)' }));
      og.appendChild(svgEl('path', { d: `M${ox - 6} ${top[1]}H${top[0] - 4}M${ox - 6} ${botL[1]}H${top[0] - 4}` }));
      const lx = ox - 6, ly = (top[1] + botL[1]) / 2;
      og.appendChild(svgEl('text', { x: lx, y: ly, 'text-anchor': 'middle', transform: `rotate(-90 ${lx} ${ly})` }, `${(ext.z1 - ext.z0).toFixed(2)} m`));
      dg.appendChild(og);
      g.appendChild(dg);
    }
    // arrow marker
    const defs = svgEl('defs', {});
    const mk = svgEl('marker', { id: 'w3arr', viewBox: '0 0 10 10', refX: 5, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
    mk.appendChild(svgEl('path', { d: 'M0 2L5 5L0 8', fill: 'none', stroke: 'context-stroke', 'stroke-width': 1.4 }));
    defs.appendChild(mk);
    svg.insertBefore(defs, svg.firstChild);
    // north arrow + scale bar
    const W0 = o.w, H0 = o.h;
    const na = svgEl('g', { class: 'w3-pp-north', transform: `translate(${W0 - (o.screen && W.clash.open ? 370 : 46)} ${o.screen ? 140 : 46})` });
    na.appendChild(svgEl('circle', { r: 17 }));
    na.appendChild(svgEl('path', { d: 'M0 -13L6 8L0 4L-6 8Z' }));
    na.appendChild(svgEl('text', { y: -21, 'text-anchor': 'middle' }, 'N'));
    g.appendChild(na);
    const nice = [1, 2, 5, 10, 20, 50, 100];
    const target = 120 * s;
    const sl = nice.find(v => v >= target * 0.6) || 100;
    const spx = sl / s;
    const sb = svgEl('g', { class: 'w3-pp-scale', transform: `translate(${o.screen ? 16 : 30} ${H0 - (o.screen ? 22 : 30)})` });
    for (let i = 0; i < 4; i++) sb.appendChild(svgEl('rect', { x: i * spx / 4, y: -5, width: spx / 4, height: 5, class: i % 2 ? 'b' : 'w' }));
    sb.appendChild(svgEl('text', { x: 0, y: -9 }, '0'));
    sb.appendChild(svgEl('text', { x: spx, y: -9, 'text-anchor': 'middle' }, `${sl} m`));
    g.appendChild(sb);
    void ink;
  }

  function exportPlan() {
    const pd = plotData();
    if (!pd) { UI.toast('Nothing to export — the plant has no equipment yet.', { type: 'warn' }); return; }
    const ext = pd.ext;
    const pad = 9; // m
    const s = 0.02; // m per px  (1:… at 96 dpi ≈ 1:75)
    const w = Math.ceil((ext.x1 - ext.x0 + 2 * pad) / s), h = Math.ceil((ext.z1 - ext.z0 + 2 * pad) / s) + 60;
    const map = (x, z) => [(x - ext.x0 + pad) / s, (z - ext.z0 + pad) / s + 20];
    const svg = svgEl('svg', { xmlns: SVGNS, width: w, height: h, viewBox: `0 0 ${w} ${h}`, 'font-family': 'Arial, Helvetica, sans-serif' });
    svg.appendChild(svgEl('style', {}, PLAN_CSS));
    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: w, height: h, fill: '#fff' }));
    buildPlanSVG(svg, pd, map, s, { w, h, screen: false });
    const p = PID.app.project;
    const tb = doc() ? doc().sheet.titleBlock || {} : {};
    const title = svgEl('g', { class: 'w3-pp-title', transform: `translate(${w - 330} ${h - 58})` });
    title.appendChild(svgEl('rect', { x: 0, y: 0, width: 316, height: 46 }));
    title.appendChild(svgEl('text', { x: 10, y: 18, class: 't1' }, 'PLOT PLAN'));
    title.appendChild(svgEl('text', { x: 10, y: 35, class: 't2' }, `${tb.project || (p && p.name) || ''}  ·  ${tb.drawingNo || ''}  ·  dimensions in m (clear spacing)`));
    svg.appendChild(title);
    const txt = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(svg);
    const name = ((p && p.name) || 'plant').replace(/[\\/:*?"<>|]+/g, '_');
    UI.download(`${name} - plot plan.svg`, txt, 'image/svg+xml');
    UI.toast('Plot plan exported (SVG)', { type: 'success' });
    if (PID.History && PID.History.log) safe(() => PID.History.log('export', 'Exported 3D plot plan (SVG)'));
  }
  const PLAN_CSS = `.w3-pp{color:#1b2130;font-size:11px}.w3-pp-grid line{stroke:#d5dae0;stroke-width:.6}.w3-pp-gl{fill:#8a92a0;font-size:9px}
.w3-pp-pipes polyline{fill:none;stroke-linecap:round;stroke-linejoin:round;opacity:.55}.w3-pp-rack{fill:rgba(111,124,139,.12);stroke:#6f7c8b;stroke-width:1;stroke-dasharray:6 3}
.w3-pp-col{fill:#6f7c8b}.w3-pp-racklbl{fill:#4b5563;font-size:9px;letter-spacing:.04em}.w3-pp-eq circle,.w3-pp-eq rect{fill:#fff;fill-opacity:.85;stroke:#1b2130;stroke-width:1.4}
.w3-pp-cl{stroke:#1b2130;stroke-width:.7;stroke-dasharray:6 2 1.5 2;fill:none}.w3-pp-tag{font-weight:700;font-size:11px;fill:#1b2130}.w3-pp-co{font-size:8.5px;fill:#586172}
.w3-pp-dim line,.w3-pp-dim path{stroke:#2563eb;stroke-width:.9;fill:none}.w3-pp-dim text{fill:#1d4ed8;font-size:10px;font-weight:600}.w3-pp-dimbg{fill:#fff;fill-opacity:.9;stroke:none}
.w3-pp-dim.low line,.w3-pp-dim.low path{stroke:#dc2626}.w3-pp-dim.low text{fill:#dc2626}.w3-pp-dim.overall line,.w3-pp-dim.overall path{stroke:#1b2130}.w3-pp-dim.overall text{fill:#1b2130}
.w3-pp-north circle{fill:#fff;stroke:#1b2130}.w3-pp-north path{fill:#1b2130}.w3-pp-north text{font-weight:700;font-size:11px;fill:#1b2130}
.w3-pp-scale rect{stroke:#1b2130;stroke-width:.8}.w3-pp-scale .w{fill:#fff}.w3-pp-scale .b{fill:#1b2130}.w3-pp-scale text{font-size:9px;fill:#1b2130}
.w3-pp-title rect{fill:#fff;stroke:#1b2130}.w3-pp-title .t1{font-weight:700;font-size:13px}.w3-pp-title .t2{font-size:9px;fill:#586172}`;

  /* ================================================================================================================
   * Minimap (walk mode)
   * ============================================================================================================== */

  function drawMinimap() {
    const s = st3();
    const cv = W.els.mini;
    if (!cv || !s || W.mode !== 'walk' || !cfg.minimap) return;
    const p = plant();
    if (!p || !p.bounds) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const S = 190;
    if (cv.width !== S * dpr) { cv.width = S * dpr; cv.height = S * dpr; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, S, S);
    const b = p.bounds;
    const pad = 4;
    // plant extents, grown to keep the walker on the map when walking outside the plot
    let bx0 = b.min.x, bx1 = b.max.x, bz0 = b.min.z, bz1 = b.max.z;
    if (W.walker) { const q = W.walker.pos; bx0 = Math.min(bx0, q.x - 2); bx1 = Math.max(bx1, q.x + 2); bz0 = Math.min(bz0, q.z - 2); bz1 = Math.max(bz1, q.z + 2); }
    const ext = Math.max(bx1 - bx0, bz1 - bz0) + pad * 2;
    const k = (S - 12) / ext;
    const cx = (bx0 + bx1) / 2, cz = (bz0 + bz1) / 2;
    const m = (x, z) => [S / 2 + (x - cx) * k, S / 2 + (z - cz) * k];
    W.miniMap = { m, k, cx, cz, S };
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    ctx.fillStyle = dark ? 'rgba(26,29,35,0.92)' : 'rgba(255,255,255,0.94)';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.05)';
    ctx.lineWidth = 1;
    for (let gx = Math.ceil((cx - ext / 2) / 5) * 5; gx < cx + ext / 2; gx += 5) { const a = m(gx, 0)[0]; ctx.beginPath(); ctx.moveTo(a, 0); ctx.lineTo(a, S); ctx.stroke(); }
    for (let gz = Math.ceil((cz - ext / 2) / 5) * 5; gz < cz + ext / 2; gz += 5) { const a = m(0, gz)[1]; ctx.beginPath(); ctx.moveTo(0, a); ctx.lineTo(S, a); ctx.stroke(); }
    // racks
    ctx.fillStyle = dark ? 'rgba(148,163,184,0.18)' : 'rgba(111,124,139,0.16)';
    W.racks.forEach(rk => {
      const a = rk.axis === 'x' ? [rk.lo, rk.c - rk.w / 2, rk.hi, rk.c + rk.w / 2] : [rk.c - rk.w / 2, rk.lo, rk.c + rk.w / 2, rk.hi];
      const p0 = m(a[0], a[1]), p1 = m(a[2], a[3]);
      ctx.fillRect(p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]);
    });
    // pipes
    ctx.lineCap = 'round';
    p.pipes3.forEach(pg => {
      const pts = pg.pts3 || [];
      if (pts.length < 2) return;
      ctx.strokeStyle = FLUID_COL[pg.fluid] || FLUID_COL.process;
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      pts.forEach((q, i) => { const a = m(q[0], q[2]); if (i) ctx.lineTo(a[0], a[1]); else ctx.moveTo(a[0], a[1]); });
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
    // equipment
    for (const o of p.obstacles || []) {
      ctx.fillStyle = dark ? '#3a414c' : '#dfe3e8';
      ctx.strokeStyle = dark ? '#7b8594' : '#7b8594';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (o.round) { const c = m(o.cx, o.cz); ctx.arc(c[0], c[1], Math.max(2, o.R * k), 0, Math.PI * 2); }
      else { const a = m(o.x0, o.z0), c = m(o.x1, o.z1); ctx.rect(a[0], a[1], c[0] - a[0], c[1] - a[1]); }
      ctx.fill(); ctx.stroke();
    }
    // clash markers
    W.clash.list.forEach(c => { const a = m(c.point[0], c.point[2]); ctx.fillStyle = c.sev === 'clash' ? '#e11d48' : '#f59e0b'; ctx.beginPath(); ctx.arc(a[0], a[1], 2.6, 0, Math.PI * 2); ctx.fill(); });
    // walker + view cone
    const wk = W.walker;
    if (wk) {
      const a = m(wk.pos.x, wk.pos.z);
      const fw = wk.forward();
      const ang = Math.atan2(fw[2], fw[0]);
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2563eb';
      const grad = ctx.createRadialGradient(a[0], a[1], 2, a[0], a[1], 46);
      grad.addColorStop(0, accent + '66'); grad.addColorStop(1, accent + '00');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.arc(a[0], a[1], 46, ang - 0.55, ang + 0.55); ctx.closePath(); ctx.fill();
      ctx.fillStyle = accent; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(a[0], a[1], 4.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.fillStyle = dark ? '#a3aab5' : '#586172';
    ctx.font = '600 9px system-ui, sans-serif';
    ctx.fillText('N ↑', S - 24, 12);
  }

  function onMiniClick(e) {
    const mm = W.miniMap;
    if (!mm || !W.walker) return;
    const r = W.els.mini.getBoundingClientRect();
    const x = (e.clientX - r.left - mm.S / 2) / mm.k + mm.cx, z = (e.clientY - r.top - mm.S / 2) / mm.k + mm.cz;
    W.walker.walkTo([x, 0, z], null);
  }

  /* ================================================================================================================
   * Frame hook (labels of clash markers, minimap, plan overlay, section consistency)
   * ============================================================================================================== */

  function frameHook() {
    W.frameN++;
    const s = st3();
    if (!s || !s.active) return false;
    if (W.mode === 'walk' && (W.frameN % 2 === 0 || !W.walker || W.walker.glide)) drawMinimap();
    if (W.mode === 'plan') drawPlan();
    if (W.section.on && W.frameN % 10 === 0) {
      // highlight materials created by view3d.js after the section was applied
      const p = plant();
      if (p) p.root.traverse(o => { if (o.isMesh && o.material && o.material.clippingPlanes !== (W.section.on ? o.material.clippingPlanes : null)) { /* noop */ } if (o.isMesh && o.material && !o.material.clippingPlanes) { o.material.clippingPlanes = [W.section.plane]; o.material.clipShadows = true; o.material.side = T().DoubleSide; o.material.needsUpdate = true; } });
    }
    layoutBadges();
    return false;
  }

  /** numbered clash badges (HTML) projected over the 3D markers */
  function syncBadges() {
    const host = W.els.badges;
    if (!host) return;
    host.textContent = '';
    W.clash.list.forEach((c, i) => {
      const b = el('div', { class: `w3-badge ${c.sev}${i === W.clash.idx ? ' cur' : ''}`, dataset: { i: String(i) } }, String(c.n));
      b.addEventListener('pointerdown', e => { e.stopPropagation(); });
      b.addEventListener('click', e => { e.stopPropagation(); focusClash(i); });
      host.appendChild(b);
    });
    layoutBadges();
  }
  function layoutBadges() {
    const s = st3();
    const host = W.els.badges;
    if (!host || !s || !s.camera || !host.children.length) return;
    const THREE = T();
    const v = new THREE.Vector3();
    const w = s.el.clientWidth, h = s.el.clientHeight;
    Array.from(host.children).forEach(n => {
      const c = W.clash.list[+n.dataset.i];
      if (!c) return;
      v.set(...c.point).project(s.camera);
      const vis = v.z < 1 && v.z > -1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
      n.style.display = vis ? '' : 'none';
      if (vis) n.style.transform = `translate(${Math.round((v.x + 1) / 2 * w) + 8}px, ${Math.round((1 - v.y) / 2 * h) - 22}px)`;
    });
  }

  /* ================================================================================================================
   * UI: tool bar buttons, HUDs
   * ============================================================================================================== */

  function iconBtn(icon, tip, onClick, cls) {
    const b = el('button', { type: 'button', class: `icon-btn sm ${cls || ''}`, 'aria-label': tip, html: UI.icon(icon, 15) });
    b.setAttribute('data-tip', tip);
    b.addEventListener('click', e => { onClick(e); if (b.closest('.w3-bar')) focus3D(); });
    b.addEventListener('mousedown', e => e.preventDefault());
    return b;
  }
  function btn(label, onClick, cls) {
    const b = el('button', { type: 'button', class: `btn btn-sm ${cls || ''}` }, label);
    b.addEventListener('click', onClick);
    b.addEventListener('mousedown', e => e.preventDefault());
    return b;
  }

  function buildUI() {
    const s = st3();
    if (!s || !s.el || W.els.bar) return !!W.els.bar;
    const bar = s.barEl;
    if (!bar) return false;
    const grp = el('div', { class: 'w3-tools', role: 'group', 'aria-label': 'Insight tools' });
    const B = (k, icon, tip, fn) => { const b = iconBtn(icon, tip, fn, `w3-b-${k}`); grp.appendChild(b); return b; };
    B('walk', 'walk', 'Walk through (W)', () => setMode(W.mode === 'walk' ? 'orbit' : 'walk'));
    B('plan', 'plan', 'Plot plan with dimensions (P)', () => setMode(W.mode === 'plan' ? 'orbit' : 'plan'));
    grp.appendChild(el('span', { class: 'v3d-sep' }));
    B('measure', 'ruler', 'Measure distance (M)', () => toggleMeasure());
    B('clash', 'clash', 'Clash check (C)', () => toggleClash());
    grp.appendChild(el('span', { class: 'v3d-sep' }));
    B('xray', 'xray', 'X-ray equipment (X)', () => toggleXray());
    B('section', 'section', 'Section cut (K)', () => toggleSection());
    B('labels', 'tags', 'Tag labels (L)', () => toggleLabels());
    B('steel', 'steel', 'Pipe racks & supports', () => { cfg.steel = !cfg.steel; saveCfg(); V3().rebuild(); syncUI(); });
    // own floating bar (top right): the view3d bar is already wide and the P&ID | 3D switch sits top centre
    const wbar = el('div', { class: 'w3-bar' }, grp);
    wbar.addEventListener('pointerdown', e => e.stopPropagation());
    s.el.appendChild(wbar);
    // leaving walk / plan when one of view3d's own view buttons is used
    bar.addEventListener('click', e => {
      const t = e.target.closest && e.target.closest('.v3d-views button, .v3d-bar > .icon-btn');
      if (t && !t.closest('.w3-tools') && W.mode !== 'orbit' && (t.closest('.v3d-views') || /Fit/.test(t.getAttribute('aria-label') || ''))) setMode('orbit');
    }, true);
    const stack = el('div', { class: 'w3-stack' });
    const hud = el('div', { class: 'w3-hud', role: 'status' });
    const cross = el('div', { class: 'w3-cross', 'aria-hidden': 'true' });
    const mini = el('canvas', { class: 'w3-mini', width: 190, height: 190, 'aria-label': 'Minimap — click to walk there' });
    mini.addEventListener('pointerdown', e => { e.stopPropagation(); e.preventDefault(); onMiniClick(e); });
    const badges = el('div', { class: 'w3-badges' });
    s.el.append(stack, hud, cross, mini, badges);
    Object.assign(W.els, { bar: grp, stack, hud, cross, mini, badges });
    // hover rubber band for measure
    s.renderer && s.renderer.domElement.addEventListener('pointermove', e => hoverMeasure(e));
    syncUI();
    return true;
  }

  function syncUI() {
    const E = W.els;
    if (!E.bar) return;
    const set = (k, on) => { const b = E.bar.querySelector(`.w3-b-${k}`); if (b) { b.setAttribute('aria-pressed', String(!!on)); b.classList.toggle('active', !!on); } };
    set('walk', W.mode === 'walk'); set('plan', W.mode === 'plan'); set('measure', W.measure.on); set('clash', W.clash.open);
    set('xray', W.xray); set('section', W.section.on); set('steel', cfg.steel);
    const ls = V3() && V3()._settings;
    set('labels', ls && ls.labels !== 'none');
    // HUD
    E.hud.textContent = '';
    E.hud.hidden = W.mode === 'orbit';
    if (W.mode === 'walk') {
      E.hud.append(el('span', { class: 'w3-hud-t' }, el('span', { class: 'w3-ic', html: UI.icon('walk', 14) }), 'Walk'),
        el('span', { class: 'w3-keys' }, kbd('W'), kbd('A'), kbd('S'), kbd('D'), ' move · drag look · ', kbd('Shift'), ' run · ', kbd('Enter'), ' mouse look'),
        el('label', { class: 'w3-tog' }, (() => { const c = el('input', { type: 'checkbox', class: 'checkbox', checked: !!cfg.minimap }); c.addEventListener('change', () => { cfg.minimap = c.checked; saveCfg(); syncUI(); req(); }); return c; })(), 'Minimap'),
        btn('Exit', () => setMode('orbit'), 'btn-ghost'));
    } else if (W.mode === 'plan') {
      const dims = el('input', { type: 'checkbox', class: 'checkbox', checked: !!cfg.dims });
      dims.addEventListener('change', () => { cfg.dims = dims.checked; saveCfg(); req(); });
      E.hud.append(el('span', { class: 'w3-hud-t' }, el('span', { class: 'w3-ic', html: UI.icon('plan', 14) }), 'Plot plan'),
        el('label', { class: 'w3-tog' }, dims, 'Spacing dimensions'),
        el('span', { class: 'faint small' }, `min. ${cfg.minClear.toFixed(1)} m (red below)`),
        btn('Export SVG', () => exportPlan()),
        btn('Exit', () => setMode('orbit'), 'btn-ghost'));
    }
    E.mini.hidden = !(W.mode === 'walk' && cfg.minimap);
    if (!E.mini.hidden) drawMinimap();
    renderMeasurePanel();
    renderSectionPanel();
  }
  function kbd(t) { return el('kbd', { class: 'kbd' }, t); }

  function onPointerLock() {
    const s = st3();
    const locked = !!(s && s.renderer && document.pointerLockElement === s.renderer.domElement);
    if (s && s.el) s.el.classList.toggle('w3-locked', locked);
  }

  /* ================================================================================================================
   * Commands, menus, init
   * ============================================================================================================== */

  function menuItems(cmd) {
    const c = cmd || ((name, label, ic) => ({ label, icon: ic, onClick: () => PID.Commands.run(name) }));
    return [
      c('view3d.walk', 'Walk through', 'walk'),
      c('view3d.plotPlan', 'Plot plan with dimensions', 'plan'),
      '-',
      c('view3d.measure', 'Measure distance', 'ruler'),
      c('view3d.clash', 'Clash check', 'clash'),
      '-',
      c('view3d.xray', 'X-ray equipment', 'xray'),
      c('view3d.section', 'Section cut', 'section'),
      c('view3d.labels', 'Tag labels', 'tags'),
      c('view3d.steel', 'Pipe racks & supports', 'steel'),
      '-',
      c('view3d.exportPlotPlan', 'Export plot plan (SVG)…', 'download'),
    ];
  }

  function registerCommands() {
    const C = PID.Commands;
    const reg = (name, def, want) => {
      C.register(name, Object.assign({ group: 'view' }, def));
      if (want) WANT[name] = want;
    };
    const WANT = {};
    const avail = () => !!(window.THREE && V3());
    reg('view3d.walk', { label: '3D walkthrough', icon: 'walk', enabled: avail, checked: () => W.mode === 'walk', run: () => setMode(W.mode === 'walk' ? 'orbit' : 'walk') }, 'Alt+Shift+W');
    reg('view3d.plotPlan', { label: 'Plot plan with dimensions', icon: 'plan', enabled: avail, checked: () => W.mode === 'plan', run: () => setMode(W.mode === 'plan' ? 'orbit' : 'plan') }, 'Alt+Shift+P');
    reg('view3d.measure', { label: 'Measure distance (3D)', icon: 'ruler', enabled: avail, checked: () => W.measure.on, run: () => toggleMeasure() }, 'Alt+Shift+M');
    reg('view3d.clash', { label: 'Clash check (3D)', icon: 'clash', enabled: avail, checked: () => W.clash.open, run: () => toggleClash() }, 'Alt+Shift+J');
    reg('view3d.xray', { label: 'X-ray equipment', icon: 'xray', enabled: avail, checked: () => W.xray, run: () => toggleXray() });
    reg('view3d.section', { label: 'Section cut', icon: 'section', enabled: avail, checked: () => W.section.on, run: () => toggleSection() });
    reg('view3d.labels', { label: '3D tag labels', icon: 'tags', enabled: avail, checked: () => !!(V3() && V3()._settings && V3()._settings.labels !== 'none'), run: () => { if (ensure3D()) toggleLabels(); } });
    reg('view3d.steel', { label: 'Pipe racks & supports', icon: 'steel', enabled: avail, checked: () => !!cfg.steel, run: () => { cfg.steel = !cfg.steel; saveCfg(); if (V3()) V3().rebuild(); syncUI(); } });
    reg('view3d.exportPlotPlan', { label: 'Export plot plan (SVG)', icon: 'download', enabled: avail, run: () => { if (ensure3D()) { if (!plant()) V3().rebuild(); exportPlan(); } } });
    // shortcuts only where no other command owns them (checked again once every module is up)
    const owner = sc => C.all().find(x => [].concat(x.shortcut || []).some(s => String(s).toLowerCase() === sc.toLowerCase()));
    const assign = () => {
      for (const name in WANT) {
        const cur = C.get(name);
        if (!cur) continue;
        const o = owner(WANT[name]);
        if (!o) C.register(name, Object.assign({}, cur, { shortcut: WANT[name] }));
        else if (o.name !== name && cur.shortcut) C.register(name, Object.assign({}, cur, { shortcut: undefined }));
      }
    };
    assign();
    bus.on('app:ready', assign);
  }

  function init() {
    if (W.inited) return Walk3D;
    W.inited = true;
    registerCommands();
    const s = st3();
    if (s) {
      s.frameHooks = s.frameHooks || [];
      if (s.frameHooks.indexOf(frameHook) < 0) s.frameHooks.push(frameHook);
      s.clickHook = (e) => onClick(e);
    }
    if (s && s.barEl) buildUI();
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', () => { W.keys.clear(); });
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('pointerlockchange', onPointerLock);
    bus.on('view3d:rebuilt', () => {
      applySteel();
      if (W.xray) applyXray();
      if (W.section.on) applySection();
      if (W.clash.open) runClash();
      if (W.mode === 'walk' && W.walker) { const p = resolve([W.walker.pos.x, 0, W.walker.pos.z]); W.walker.pos.x = p[0]; W.walker.pos.z = p[2]; }
      syncUI();
    });
    bus.on('view3d:change', e => {
      if (e && e.active) { buildUI(); syncUI(); return; }
      if (W.mode !== 'orbit') leaveMode();
      W.keys.clear();
      if (document.pointerLockElement) safe(() => document.exitPointerLock());
      syncUI();
    });
    bus.on('theme:change', () => { if (W.mode === 'walk') drawMinimap(); });
    // steel for a plant that was built before this module started
    if (plant()) applySteel();
    return Walk3D;
  }

  const Walk3D = {
    init, setMode, mode: () => W.mode, toggleMeasure, toggleClash, toggleXray, toggleSection, toggleLabels, clashCheck, runClash,
    focusClash, clashes: () => W.clash.list.slice(), measurements: () => W.measure.list.slice(), exportPlan, plotData, planSteel,
    ownsSupports, menuItems, resolve, steelStats: () => (W.steel ? Object.assign({ ms: W.steel.ms }, W.steel.stats) : null),
    walker: () => W.walker, setSection(opts) { Object.assign(W.section, opts || {}); applySection(); renderSectionPanel(); syncUI(); },
    _state: W, _cfg: cfg,
  };
  PID.Walk3D = Walk3D;
})(window.PID);
