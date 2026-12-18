/* P&ID Designer — exchange-3d.js
 * PID.Exchange.Model3D: hand-written glTF 2.0 (.gltf with the buffer embedded as base64, or binary .glb) and Wavefront
 * OBJ + MTL writers for the 3D plant model built by PID.View3D._buildPlant (three.js r158 scene graph).
 *
 * Every mesh is baked into the plant's coordinate system (Y up, metres) and grouped per drawing item: one glTF node /
 * OBJ object per item, named by its tag (P-101, FV-201, line number …), with its pivot at the item's centre and one
 * primitive per material (MeshStandardMaterial -> metallic-roughness PBR; line materials -> KHR_materials_unlit).
 * Signal lines are exported as LINES primitives (OBJ: 'l' elements).
 *
 * API: gltf(root, opts) -> {text, json, stats}; glb(root, opts) -> {glb: ArrayBuffer, json, stats};
 *      obj(root, opts) -> {obj, mtl, stats}; validateGLTF(json, binChunk?) -> {ok, errors, stats}; parseGLB(arrayBuffer).
 * opts: {signals = true, doc, title, generator, objects}
 */
(function (PID) {
  'use strict';

  const T = () => window.THREE;

  /* ================================================================================================================
   * Gather: root -> [{key, name, extras, prims: [{mode:'tri'|'line', material, pos: Float32Array, nrm?, idx: Uint32Array}]}]
   * ============================================================================================================== */

  function itemName(id, doc) {
    if (!doc || !id) return null;
    const it = typeof doc.get === 'function' ? doc.get(id) : null;
    if (!it) return null;
    if (it.type === 'pipe') return it.lineNo || null;
    if (it.tag) return it.tag;
    const def = doc.symbolDef ? doc.symbolDef(it) : PID.Symbols.get(it.symbol);
    return (def && def.name) || it.symbol || null;
  }
  function itemExtras(id, doc) {
    const it = doc && doc.get ? doc.get(id) : null;
    if (!it) return { itemId: id };
    const ex = { itemId: id, type: it.type };
    if (it.type === 'component') { ex.symbol = it.symbol; if (it.tag) ex.tag = it.tag; if (it.desc) ex.description = it.desc; }
    if (it.type === 'pipe') { ex.lineType = it.lineType; if (it.lineNo) ex.lineNo = it.lineNo; const p = it.props || {}; ['size', 'spec', 'fluid', 'insulation'].forEach(k => { if (p[k]) ex[k] = p[k]; }); }
    return ex;
  }

  function idOf(o, root) {
    for (let n = o; n && n !== root.parent; n = n.parent) if (n.userData && n.userData.itemId) return n.userData.itemId;
    return null;
  }
  function shown(o, root, opts) {
    const signalLine = o.userData && o.userData.signal;
    if (signalLine) return opts.signals !== false;
    for (let n = o; n && n !== root.parent; n = n.parent) if (n.visible === false) return false;
    return true;
  }

  function gather(root, opts = {}) {
    const THREE = T();
    root.updateMatrixWorld(true);
    const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const groups = new Map();
    const m4 = new THREE.Matrix4(), n3 = new THREE.Matrix3(), v = new THREE.Vector3();
    const doc = opts.doc || (PID.app && PID.app.doc) || null;
    const group = id => {
      const key = id || '__structure';
      if (!groups.has(key)) groups.set(key, { key, id, name: id ? (itemName(id, doc) || id) : 'Structure', extras: id ? itemExtras(id, doc) : { kind: 'structure' }, parts: new Map() });
      return groups.get(key);
    };
    const part = (g, mode, material) => {
      const k = `${mode}|${material.uuid}`;
      if (!g.parts.has(k)) g.parts.set(k, { mode, material, pos: [], nrm: [], idx: [] });
      return g.parts.get(k);
    };
    root.traverse(o => {
      if (!(o.isMesh || o.isLine) || !o.geometry || !shown(o, root, opts)) return;
      const geo = o.geometry;
      const posA = geo.getAttribute && geo.getAttribute('position');
      if (!posA || !posA.count) return;
      m4.multiplyMatrices(rootInv, o.matrixWorld);
      const g = group(idOf(o, root));
      if (o.isMesh) {
        let nrmA = geo.getAttribute('normal');
        let gg = geo;
        if (!nrmA) { gg = geo.clone(); gg.computeVertexNormals(); nrmA = gg.getAttribute('normal'); }
        n3.getNormalMatrix(m4);
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const index = gg.index;
        const total = index ? index.count : posA.count;
        const ranges = Array.isArray(o.material) && gg.groups && gg.groups.length ? gg.groups : [{ start: 0, count: total, materialIndex: 0 }];
        const flipWinding = m4.determinant() < 0;
        for (const r of ranges) {
          const mat = mats[r.materialIndex || 0] || mats[0];
          if (!mat || mat.visible === false) continue;
          const P = part(g, 'tri', mat);
          const map = new Map();
          const vid = i => {
            if (map.has(i)) return map.get(i);
            const n = P.pos.length / 3;
            v.fromBufferAttribute(posA, i).applyMatrix4(m4);
            P.pos.push(v.x, v.y, v.z);
            v.fromBufferAttribute(nrmA, i).applyMatrix3(n3).normalize();
            P.nrm.push(v.x || 0, v.y || 0, v.z || 0);
            map.set(i, n);
            return n;
          };
          const end = Math.min(total, r.start + (isFinite(r.count) ? r.count : total));
          for (let k = r.start; k + 2 < end; k += 3) {
            const a = index ? index.getX(k) : k, b = index ? index.getX(k + 1) : k + 1, c = index ? index.getX(k + 2) : k + 2;
            if (flipWinding) P.idx.push(vid(a), vid(c), vid(b)); else P.idx.push(vid(a), vid(b), vid(c));
          }
        }
      } else if (opts.signals !== false || !(o.userData && o.userData.signal)) {
        const mat = Array.isArray(o.material) ? o.material[0] : o.material;
        const P = part(g, 'line', mat);
        const base = P.pos.length / 3;
        for (let i = 0; i < posA.count; i++) { v.fromBufferAttribute(posA, i).applyMatrix4(m4); P.pos.push(v.x, v.y, v.z); }
        const index = geo.index;
        const ids = index ? Array.from({ length: index.count }, (_, k) => index.getX(k)) : Array.from({ length: posA.count }, (_, k) => k);
        if (o.isLineSegments) for (let k = 0; k + 1 < ids.length; k += 2) P.idx.push(base + ids[k], base + ids[k + 1]);
        else {
          for (let k = 0; k + 1 < ids.length; k++) P.idx.push(base + ids[k], base + ids[k + 1]);
          if (o.isLineLoop && ids.length > 2) P.idx.push(base + ids[ids.length - 1], base + ids[0]);
        }
      }
    });
    // finalise: typed arrays, centre pivots, unique names
    const names = new Map();
    const out = [];
    groups.forEach(g => {
      const prims = Array.from(g.parts.values()).filter(p => p.idx.length);
      if (!prims.length) return;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (const p of prims) for (let i = 0; i < p.pos.length; i += 3) {
        const x = p.pos[i], y = p.pos[i + 1], z = p.pos[i + 2];
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      const c = [(x0 + x1) / 2, y0, (z0 + z1) / 2]; // pivot: centre of the footprint at the bottom
      const r6 = n => Math.round(n * 1e6) / 1e6;
      const center = c.map(r6);
      for (const p of prims) {
        const a = new Float32Array(p.pos.length);
        for (let i = 0; i < p.pos.length; i += 3) { a[i] = p.pos[i] - center[0]; a[i + 1] = p.pos[i + 1] - center[1]; a[i + 2] = p.pos[i + 2] - center[2]; }
        p.pos = a;
        p.nrm = p.mode === 'tri' ? new Float32Array(p.nrm) : null;
        p.idx = new Uint32Array(p.idx);
      }
      let name = String(g.name || 'Object');
      const n = names.get(name) || 0;
      names.set(name, n + 1);
      if (n) name = `${name} (${n + 1})`;
      out.push({ name, id: g.id, extras: g.extras, center, prims });
    });
    out.sort((a, b) => (a.extras.type === 'pipe') - (b.extras.type === 'pipe') || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
    return out;
  }

  /* ================================================================================================================
   * Materials
   * ============================================================================================================== */

  function linearRGB(color) {
    const THREE = T();
    const c = color.clone();
    if (THREE.ColorManagement && THREE.ColorManagement.enabled === false && c.convertSRGBToLinear) c.convertSRGBToLinear();
    return [c.r, c.g, c.b];
  }
  function srgbRGB(color) {
    const THREE = T();
    const c = color.clone();
    if (!(THREE.ColorManagement && THREE.ColorManagement.enabled === false) && c.convertLinearToSRGB) c.convertLinearToSRGB();
    return [c.r, c.g, c.b];
  }
  const clamp01 = x => Math.max(0, Math.min(1, +x || 0));
  const r4 = x => Math.round(x * 10000) / 10000;
  function matName(m, i) {
    const raw = String(m.name || '').replace(/^pipe:/, 'pipe_').replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '');
    return raw || `material_${i + 1}`;
  }

  function gltfMaterial(m, name) {
    const THREE = T();
    const col = m.color ? linearRGB(m.color) : [0.8, 0.8, 0.8];
    const opacity = m.transparent ? clamp01(m.opacity) : 1;
    const out = { name, pbrMetallicRoughness: { baseColorFactor: col.map(r4).concat([r4(opacity)]) } };
    if (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial) {
      out.pbrMetallicRoughness.metallicFactor = r4(clamp01(m.metalness));
      out.pbrMetallicRoughness.roughnessFactor = r4(clamp01(m.roughness));
      if (m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b) > 0) {
        const k = m.emissiveIntensity === undefined ? 1 : m.emissiveIntensity;
        out.emissiveFactor = linearRGB(m.emissive).map(x => r4(clamp01(x * k)));
      }
    } else {
      out.pbrMetallicRoughness.metallicFactor = 0;
      out.pbrMetallicRoughness.roughnessFactor = 1;
      out.extensions = { KHR_materials_unlit: {} };
    }
    if (opacity < 1) out.alphaMode = 'BLEND';
    if (m.side === THREE.DoubleSide) out.doubleSided = true;
    return out;
  }

  /* ================================================================================================================
   * glTF
   * ============================================================================================================== */

  function b64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function buildGLTF(root, opts = {}) {
    const objects = gather(root, opts);
    const json = {
      asset: { version: '2.0', generator: opts.generator || 'P&ID Designer', copyright: '' },
      scene: 0,
      scenes: [{ name: opts.title || 'Plant', nodes: [0] }],
      nodes: [{ name: opts.title || 'Plant', children: [], extras: { source: 'P&ID Designer 3D plant layout', units: 'metres', up: 'Y' } }],
      meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [],
    };
    if (!json.asset.copyright) delete json.asset.copyright;
    const chunks = [];
    let offset = 0;
    const view = (typed, target) => {
      const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
      const pad = (4 - (offset % 4)) % 4;
      if (pad) { chunks.push(new Uint8Array(pad)); offset += pad; }
      chunks.push(bytes);
      json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength, target });
      offset += bytes.byteLength;
      return json.bufferViews.length - 1;
    };
    const accessor = (a) => { json.accessors.push(a); return json.accessors.length - 1; };
    const matIndex = new Map();
    const material = m => {
      if (matIndex.has(m.uuid)) return matIndex.get(m.uuid);
      const i = json.materials.length;
      json.materials.push(gltfMaterial(m, matName(m, i)));
      matIndex.set(m.uuid, i);
      return i;
    };
    let triangles = 0, lines = 0, vertices = 0, unlit = false;
    for (const o of objects) {
      const mesh = { name: o.name, primitives: [] };
      for (const p of o.prims) {
        const n = p.pos.length / 3;
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < p.pos.length; i += 3) for (let k = 0; k < 3; k++) { const x = p.pos[i + k]; if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x; }
        const attributes = { POSITION: accessor({ bufferView: view(p.pos, 34962), componentType: 5126, count: n, type: 'VEC3', min, max }) };
        if (p.nrm) attributes.NORMAL = accessor({ bufferView: view(p.nrm, 34962), componentType: 5126, count: n, type: 'VEC3' });
        const small = n <= 65535;
        const idx = small ? Uint16Array.from(p.idx) : p.idx;
        const indices = accessor({ bufferView: view(idx, 34963), componentType: small ? 5123 : 5125, count: idx.length, type: 'SCALAR' });
        const mi = material(p.material);
        if (json.materials[mi].extensions) unlit = true;
        mesh.primitives.push({ attributes, indices, material: mi, mode: p.mode === 'line' ? 1 : 4 });
        vertices += n;
        if (p.mode === 'line') lines += idx.length / 2; else triangles += idx.length / 3;
      }
      json.meshes.push(mesh);
      const node = { name: o.name, mesh: json.meshes.length - 1, extras: o.extras };
      if (o.center.some(x => x !== 0)) node.translation = o.center;
      json.nodes.push(node);
      json.nodes[0].children.push(json.nodes.length - 1);
    }
    if (unlit) json.extensionsUsed = ['KHR_materials_unlit'];
    if (!json.nodes[0].children.length) delete json.nodes[0].children;
    // close the buffer on a 4-byte boundary
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(new Uint8Array(pad)); offset += pad; }
    const bin = new Uint8Array(offset);
    let p = 0;
    for (const c of chunks) { bin.set(c, p); p += c.length; }
    json.buffers.push({ byteLength: bin.length });
    for (const k of ['meshes', 'materials', 'accessors', 'bufferViews']) if (!json[k].length) delete json[k];
    if (!bin.length) delete json.buffers;
    const stats = { nodes: objects.length, meshes: objects.length, triangles, lines, vertices, materials: json.materials ? json.materials.length : 0, bytes: bin.length };
    return { json, bin, stats };
  }

  function gltf(root, opts = {}) {
    const { json, bin, stats } = buildGLTF(root, opts);
    if (json.buffers) json.buffers[0].uri = 'data:application/octet-stream;base64,' + b64(bin);
    const text = JSON.stringify(json);
    return { text, json, stats };
  }

  function glb(root, opts = {}) {
    const { json, bin, stats } = buildGLTF(root, opts);
    const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
    const jPad = (4 - (jsonBytes.length % 4)) % 4;
    const jLen = jsonBytes.length + jPad;
    const hasBin = bin.length > 0;
    const total = 12 + 8 + jLen + (hasBin ? 8 + bin.length : 0);
    const out = new ArrayBuffer(total);
    const dv = new DataView(out);
    const u8 = new Uint8Array(out);
    dv.setUint32(0, 0x46546C67, true); // 'glTF'
    dv.setUint32(4, 2, true);
    dv.setUint32(8, total, true);
    dv.setUint32(12, jLen, true);
    dv.setUint32(16, 0x4E4F534A, true); // 'JSON'
    u8.set(jsonBytes, 20);
    for (let i = 0; i < jPad; i++) u8[20 + jsonBytes.length + i] = 0x20;
    if (hasBin) {
      const o = 20 + jLen;
      dv.setUint32(o, bin.length, true);
      dv.setUint32(o + 4, 0x004E4942, true); // 'BIN\0'
      u8.set(bin, o + 8);
    }
    return { glb: out, json, stats };
  }

  function parseGLB(ab) {
    const dv = new DataView(ab);
    if (dv.getUint32(0, true) !== 0x46546C67) throw new Error('not a GLB file');
    if (dv.getUint32(4, true) !== 2) throw new Error('GLB version is not 2');
    if (dv.getUint32(8, true) !== ab.byteLength) throw new Error('GLB length mismatch');
    let p = 12, json = null, bin = null;
    while (p < ab.byteLength) {
      const len = dv.getUint32(p, true), type = dv.getUint32(p + 4, true);
      const body = new Uint8Array(ab, p + 8, len);
      if (type === 0x4E4F534A) json = JSON.parse(new TextDecoder().decode(body));
      else if (type === 0x004E4942) bin = body;
      p += 8 + len;
    }
    if (!json) throw new Error('GLB has no JSON chunk');
    return { json, bin };
  }

  const COMP_SIZE = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  const TYPE_N = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

  /** Structural validation of a glTF 2.0 document (embedded data URI or GLB BIN chunk). */
  function validateGLTF(json, binChunk) {
    const errors = [];
    const err = m => { if (errors.length < 50) errors.push(m); };
    if (!json || !json.asset || json.asset.version !== '2.0') err('asset.version must be "2.0"');
    const buffers = (json.buffers || []).map((b, i) => {
      if (b.uri) {
        const m = /^data:[^;]*;base64,(.*)$/.exec(b.uri);
        if (!m) { err(`buffer ${i}: only embedded data URIs can be checked`); return null; }
        const s = atob(m[1]);
        const u = new Uint8Array(s.length);
        for (let k = 0; k < s.length; k++) u[k] = s.charCodeAt(k);
        if (u.length !== b.byteLength) err(`buffer ${i}: byteLength ${b.byteLength} but data has ${u.length} bytes`);
        return u;
      }
      if (i === 0 && binChunk) { if (binChunk.length < b.byteLength) err('GLB BIN chunk shorter than buffer 0'); return binChunk; }
      err(`buffer ${i}: no data`);
      return null;
    });
    (json.bufferViews || []).forEach((v, i) => {
      const b = buffers[v.buffer];
      if (!b) { err(`bufferView ${i}: buffer ${v.buffer} missing`); return; }
      if ((v.byteOffset || 0) + v.byteLength > json.buffers[v.buffer].byteLength) err(`bufferView ${i}: out of buffer range`);
    });
    const readAcc = (ai) => {
      const a = json.accessors && json.accessors[ai];
      if (!a) return null;
      const v = json.bufferViews[a.bufferView];
      const b = v && buffers[v.buffer];
      if (!b) return null;
      const size = COMP_SIZE[a.componentType] * TYPE_N[a.type];
      const off = (v.byteOffset || 0) + (a.byteOffset || 0);
      if ((a.byteOffset || 0) + a.count * size > v.byteLength) { err(`accessor ${ai}: exceeds its bufferView`); return null; }
      if (off % COMP_SIZE[a.componentType]) err(`accessor ${ai}: misaligned`);
      const C = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
      if (!C) return null;
      const copy = new Uint8Array(a.count * size);
      copy.set(b.subarray(off, off + a.count * size));
      return new C(copy.buffer);
    };
    let tris = 0, verts = 0;
    (json.accessors || []).forEach((a, i) => {
      if (!COMP_SIZE[a.componentType]) err(`accessor ${i}: bad componentType`);
      if (!TYPE_N[a.type]) err(`accessor ${i}: bad type`);
      if (!(a.count > 0)) err(`accessor ${i}: count must be > 0`);
      if (!json.bufferViews || !json.bufferViews[a.bufferView]) err(`accessor ${i}: bufferView missing`);
    });
    (json.meshes || []).forEach((m, mi) => {
      (m.primitives || []).forEach((p, pi) => {
        const where = `mesh ${mi} primitive ${pi}`;
        const pa = json.accessors && json.accessors[p.attributes && p.attributes.POSITION];
        if (!pa) { err(`${where}: POSITION missing`); return; }
        if (!pa.min || !pa.max) err(`${where}: POSITION needs min / max`);
        const pos = readAcc(p.attributes.POSITION);
        if (pos && pa.min) {
          for (let i = 0; i < pos.length; i++) {
            const k = i % 3;
            if (!isFinite(pos[i])) { err(`${where}: non-finite position`); break; }
            if (pos[i] < pa.min[k] - 1e-5 || pos[i] > pa.max[k] + 1e-5) { err(`${where}: position outside min / max`); break; }
          }
        }
        if (p.attributes.NORMAL !== undefined) {
          const na = json.accessors[p.attributes.NORMAL];
          if (!na || na.count !== pa.count) err(`${where}: NORMAL count differs from POSITION`);
        }
        verts += pa.count;
        if (p.indices !== undefined) {
          const idx = readAcc(p.indices);
          if (idx) {
            for (let i = 0; i < idx.length; i++) if (idx[i] >= pa.count) { err(`${where}: index ${idx[i]} >= vertex count ${pa.count}`); break; }
            if ((p.mode === undefined || p.mode === 4) && idx.length % 3) err(`${where}: triangle index count not a multiple of 3`);
            if (p.mode === 1 && idx.length % 2) err(`${where}: line index count not a multiple of 2`);
            if (p.mode === undefined || p.mode === 4) tris += idx.length / 3;
          }
        }
        if (p.material !== undefined && !(json.materials && json.materials[p.material])) err(`${where}: material ${p.material} missing`);
      });
    });
    const nodes = json.nodes || [];
    nodes.forEach((n, i) => {
      if (n.mesh !== undefined && !(json.meshes && json.meshes[n.mesh])) err(`node ${i}: mesh ${n.mesh} missing`);
      (n.children || []).forEach(c => { if (!nodes[c]) err(`node ${i}: child ${c} missing`); });
    });
    const parents = new Map();
    nodes.forEach((n, i) => (n.children || []).forEach(c => { if (parents.has(c)) err(`node ${c} has two parents`); parents.set(c, i); }));
    (json.scenes || []).forEach((s, si) => (s.nodes || []).forEach(n => { if (!nodes[n]) err(`scene ${si}: node ${n} missing`); if (parents.has(n)) err(`scene ${si}: node ${n} is not a root`); }));
    return { ok: errors.length === 0, errors, stats: { triangles: tris, vertices: verts, nodes: nodes.length, meshes: (json.meshes || []).length } };
  }

  /* ================================================================================================================
   * OBJ + MTL
   * ============================================================================================================== */

  function obj(root, opts = {}) {
    const objects = gather(root, opts);
    const f = n => { const s = (Math.round(n * 100000) / 100000).toString(); return s === '-0' ? '0' : s; };
    const base = String(opts.name || 'plant').replace(/[^A-Za-z0-9_.-]+/g, '_');
    const out = [
      `# ${opts.generator || 'P&ID Designer'} — 3D plant layout`,
      `# ${opts.title || ''}`.trim(),
      '# Units: metres, Y up',
      `mtllib ${base}.mtl`,
    ];
    const mats = new Map();
    const matOf = m => {
      if (mats.has(m.uuid)) return mats.get(m.uuid).name;
      let name = matName(m, mats.size);
      if (Array.from(mats.values()).some(x => x.name === name)) name = `${name}_${mats.size + 1}`;
      mats.set(m.uuid, { name, m });
      return name;
    };
    let vBase = 0, nBase = 0, triangles = 0, lines = 0;
    for (const o of objects) {
      out.push(`o ${String(o.name).replace(/\s+/g, '_')}`);
      for (const p of o.prims) {
        const n = p.pos.length / 3;
        for (let i = 0; i < p.pos.length; i += 3) out.push(`v ${f(p.pos[i] + o.center[0])} ${f(p.pos[i + 1] + o.center[1])} ${f(p.pos[i + 2] + o.center[2])}`);
        if (p.nrm) for (let i = 0; i < p.nrm.length; i += 3) out.push(`vn ${f(p.nrm[i])} ${f(p.nrm[i + 1])} ${f(p.nrm[i + 2])}`);
        out.push(`usemtl ${matOf(p.material)}`);
        if (p.mode === 'tri') {
          for (let i = 0; i < p.idx.length; i += 3) {
            const a = p.idx[i] + 1, b = p.idx[i + 1] + 1, c = p.idx[i + 2] + 1;
            out.push(`f ${a + vBase}//${a + nBase} ${b + vBase}//${b + nBase} ${c + vBase}//${c + nBase}`);
          }
          triangles += p.idx.length / 3;
          nBase += n;
        } else {
          for (let i = 0; i < p.idx.length; i += 2) out.push(`l ${p.idx[i] + 1 + vBase} ${p.idx[i + 1] + 1 + vBase}`);
          lines += p.idx.length / 2;
        }
        vBase += n;
      }
    }
    const mtl = [`# ${opts.generator || 'P&ID Designer'} materials`, ''];
    mats.forEach(({ name, m }) => {
      const kd = m.color ? srgbRGB(m.color) : [0.8, 0.8, 0.8];
      const rough = m.roughness === undefined ? 1 : clamp01(m.roughness);
      const metal = m.metalness === undefined ? 0 : clamp01(m.metalness);
      const op = m.transparent ? clamp01(m.opacity) : 1;
      mtl.push(`newmtl ${name}`, `Ka 0 0 0`, `Kd ${kd.map(f).join(' ')}`,
        `Ks ${[0.04 + metal * 0.5, 0.04 + metal * 0.5, 0.04 + metal * 0.5].map(f).join(' ')}`,
        `Ns ${f(Math.max(2, (1 - rough) * 250))}`, `d ${f(op)}`, `illum ${m.isMeshStandardMaterial ? 2 : 1}`,
        `Pr ${f(rough)}`, `Pm ${f(metal)}`, '');
    });
    return {
      obj: out.join('\n') + '\n', mtl: mtl.join('\n'),
      stats: { nodes: objects.length, meshes: objects.length, triangles, lines, vertices: vBase, materials: mats.size },
    };
  }

  PID.Exchange = PID.Exchange || {};
  PID.Exchange.Model3D = { gltf, glb, obj, validateGLTF, parseGLB, _gather: gather };
})(window.PID);
