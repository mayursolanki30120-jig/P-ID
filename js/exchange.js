/* P&ID Designer — exchange.js
 * Data exchange shell: PID.Exchange.
 *   - commands, File ▸ Export / Import menu items, toolbar export dropdown items (via app.js exportItems hook)
 *   - built-in ZIP writer / reader (stored or deflate through CompressionStream, CRC-32, UTF-8 names)
 *   - XML helpers shared by the DEXPI writer / reader
 *   - project backup (.zip of every project with versions + activity + component library) and restore
 *   - export / import dialogs for the format modules:
 *       js/exchange-dexpi.js  PID.Exchange.DEXPI   DEXPI 1.3 / Proteus XML export + import
 *       js/exchange-dxf.js    PID.Exchange.DXF     AutoCAD R12 ASCII DXF export (+ structure validator / reader)
 *       js/exchange-3d.js     PID.Exchange.Model3D glTF 2.0 (.gltf embedded / .glb) and OBJ + MTL export of the 3D plant
 *       js/exchange-underlay.js PID.Underlay       SVG / raster underlay for tracing old drawings
 * Every format module is optional: commands are disabled when the module (or THREE for 3D) is missing.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const bus = PID.bus;
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const doc = () => (PID.app && PID.app.doc) || null;
  const project = () => (PID.Projects && typeof PID.Projects.current === 'function' ? PID.Projects.current() : (PID.app && PID.app.project)) || null;
  const toast = (msg, type = 'info', opts = {}) => UI.toast(msg, Object.assign({ type }, opts));
  const el = (...a) => UI.el(...a);

  /* ================================================================================================================
   * Icons
   * ============================================================================================================== */
  if (UI && UI.registerIcon && UI.hasIcon) {
    const add = (n, svg) => { if (!UI.hasIcon(n)) UI.registerIcon(n, svg); };
    add('archive', '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/>');
    add('xml', '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M10 12l-2 2.5 2 2.5M14 12l2 2.5-2 2.5"/>');
    add('cad', '<path d="M3 21h18"/><path d="M5 21V8l7-5 7 5v13"/><path d="M9 21v-6h6v6"/><path d="M3 8h2M19 8h2"/>');
    add('cube', '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 22V12M21 7l-9 5-9-5"/>');
    add('trace', '<rect x="3" y="3" width="18" height="18" rx="2" stroke-dasharray="3 2.5"/><path d="M7 16l3-4 3 3 4-6"/>');
  }

  /* ================================================================================================================
   * Small helpers
   * ============================================================================================================== */

  const enc = new TextEncoder();
  const dec = new TextDecoder('utf-8');
  const utf8 = s => enc.encode(String(s));
  const fromUtf8 = b => dec.decode(b);

  /** File name stem from the drawing number / project name. */
  function fileBase(d) {
    d = d || doc();
    const tb = (d && d.sheet && d.sheet.titleBlock) || {};
    const p = project();
    const raw = tb.drawingNo || (p && p.name) || 'drawing';
    return String(raw).replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'drawing';
  }
  const safeName = s => String(s || 'project').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'project';

  function fmtBytes(n) {
    n = +n || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
  }
  const plural = (n, w, pl) => `${n} ${n === 1 ? w : (pl || w + 's')}`;

  async function logActivity(kind, text, data) {
    try {
      const H = PID.History;
      if (H && typeof H.log === 'function') return await H.log(kind, text, data);
    } catch (e) { /* activity is best effort */ }
    return null;
  }

  /* ================================================================================================================
   * XML helpers
   * ============================================================================================================== */

  const XML = {
    esc(s) {
      return String(s === undefined || s === null ? '' : s)
        // characters not allowed in XML 1.0
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
        .replace(/\r/g, '&#13;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
    },
    /** Tiny streaming writer with indentation. */
    writer() {
      const out = ['<?xml version="1.0" encoding="UTF-8"?>'];
      const stack = [];
      const ind = () => '  '.repeat(stack.length);
      const attrs = a => {
        let s = '';
        if (!a) return s;
        for (const k of Object.keys(a)) {
          const v = a[k];
          if (v === undefined || v === null || v === '') continue;
          s += ` ${k}="${XML.esc(v)}"`;
        }
        return s;
      };
      const w = {
        open(tag, a) { out.push(`${ind()}<${tag}${attrs(a)}>`); stack.push(tag); return w; },
        close() { const t = stack.pop(); out.push(`${ind()}</${t}>`); return w; },
        leaf(tag, a, text) {
          if (text === undefined || text === null || text === '') out.push(`${ind()}<${tag}${attrs(a)}/>`);
          else out.push(`${ind()}<${tag}${attrs(a)}>${XML.esc(text)}</${tag}>`);
          return w;
        },
        comment(t) { out.push(`${ind()}<!-- ${String(t).replace(/--/g, '- -')} -->`); return w; },
        raw(s) { out.push(s); return w; },
        depth: () => stack.length,
        toString() { while (stack.length) w.close(); return out.join('\n') + '\n'; },
      };
      return w;
    },
    parse(text) {
      const d = new DOMParser().parseFromString(String(text), 'application/xml');
      const err = d.getElementsByTagName('parsererror')[0];
      if (err) {
        const msg = (err.textContent || 'XML could not be parsed').replace(/\s+/g, ' ').trim().slice(0, 240);
        const e = new Error(msg);
        e.code = 'xml';
        throw e;
      }
      return d;
    },
    /** Direct element children (optionally of one tag name, case sensitive). */
    kids(node, tag) {
      const r = [];
      if (!node) return r;
      for (let c = node.firstElementChild; c; c = c.nextElementSibling) if (!tag || c.localName === tag) r.push(c);
      return r;
    },
    kid(node, tag) {
      if (!node) return null;
      for (let c = node.firstElementChild; c; c = c.nextElementSibling) if (c.localName === tag) return c;
      return null;
    },
  };

  /* ================================================================================================================
   * ZIP (PKWARE APPNOTE 6.3: local headers + central directory, no zip64, UTF-8 names)
   * ============================================================================================================== */

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  /** limit: stop when the result is longer (a small file can unpack to an enormous one). */
  async function streamBytes(bytes, Ctor, kind, limit = Infinity) {
    if (typeof Ctor === 'undefined') return null;
    try {
      const s = new Blob([bytes]).stream().pipeThrough(new Ctor(kind));
      if (limit === Infinity) return new Uint8Array(await new Response(s).arrayBuffer());
      const r = s.getReader(), out = new Uint8Array(limit);
      let n = 0;
      for (;;) {
        const { done, value } = await r.read();
        if (done) return out.subarray(0, n);
        if (n + value.length > limit) { await r.cancel(); return new Uint8Array(0); } // longer than the file says: a checksum error
        out.set(value, n);
        n += value.length;
      }
    } catch (e) { return null; }
  }
  const deflateRaw = bytes => streamBytes(bytes, window.CompressionStream, 'deflate-raw');
  const inflateRaw = (bytes, size) => streamBytes(bytes, window.DecompressionStream, 'deflate-raw', size);

  function dosTime(date) {
    const d = date instanceof Date ? date : new Date();
    const y = Math.max(1980, d.getFullYear());
    return {
      time: ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31),
      date: (((y - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31),
    };
  }

  const Zip = {
    crc32,
    /** files: [{name, data: string|Uint8Array|ArrayBuffer, date?}] -> Promise<Blob> (application/zip).
     *  opts.compress (default true) deflates entries when the browser has CompressionStream and it saves space. */
    async create(files, opts = {}) {
      const compress = opts.compress !== false;
      const parts = [], central = [];
      let offset = 0;
      for (const f of files) {
        const name = utf8(String(f.name).replace(/\\/g, '/').replace(/^\/+/, ''));
        const raw = typeof f.data === 'string' ? utf8(f.data) : f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data || []);
        const crc = crc32(raw);
        let method = 0, body = raw;
        if (compress && raw.length > 64) {
          const z = await deflateRaw(raw);
          if (z && z.length < raw.length) { method = 8; body = z; }
        }
        const { time, date } = dosTime(f.date);
        const lh = new DataView(new ArrayBuffer(30));
        lh.setUint32(0, 0x04034b50, true);
        lh.setUint16(4, 20, true);
        lh.setUint16(6, 0x0800, true);              // bit 11: UTF-8 file name
        lh.setUint16(8, method, true);
        lh.setUint16(10, time, true);
        lh.setUint16(12, date, true);
        lh.setUint32(14, crc, true);
        lh.setUint32(18, body.length, true);
        lh.setUint32(22, raw.length, true);
        lh.setUint16(26, name.length, true);
        lh.setUint16(28, 0, true);
        parts.push(new Uint8Array(lh.buffer), name, body);
        const ch = new DataView(new ArrayBuffer(46));
        ch.setUint32(0, 0x02014b50, true);
        ch.setUint16(4, 0x0314, true);              // made by: UNIX, spec 2.0 (keeps external attributes meaningful)
        ch.setUint16(6, 20, true);
        ch.setUint16(8, 0x0800, true);
        ch.setUint16(10, method, true);
        ch.setUint16(12, time, true);
        ch.setUint16(14, date, true);
        ch.setUint32(16, crc, true);
        ch.setUint32(20, body.length, true);
        ch.setUint32(24, raw.length, true);
        ch.setUint16(28, name.length, true);
        ch.setUint16(30, 0, true);
        ch.setUint16(32, 0, true);
        ch.setUint16(34, 0, true);
        ch.setUint16(36, 0, true);
        ch.setUint32(38, (0o100644 << 16) >>> 0, true); // -rw-r--r--
        ch.setUint32(42, offset, true);
        central.push(new Uint8Array(ch.buffer), name);
        offset += 30 + name.length + body.length;
      }
      const cdSize = central.reduce((s, p) => s + p.length, 0);
      const eo = new DataView(new ArrayBuffer(22));
      eo.setUint32(0, 0x06054b50, true);
      eo.setUint16(8, files.length, true);
      eo.setUint16(10, files.length, true);
      eo.setUint32(12, cdSize, true);
      eo.setUint32(16, offset, true);
      eo.setUint16(20, 0, true);
      return new Blob(parts.concat(central, [new Uint8Array(eo.buffer)]), { type: 'application/zip' });
    },

    /** Read a zip (Blob | ArrayBuffer | Uint8Array) -> Promise<[{name, size, data: Uint8Array, text()}]>. Throws on
     *  damaged archives, unsupported methods or CRC mismatches. opts.only(name) picks files, opts.max limits their size. */
    async read(src, opts = {}) {
      const buf = src instanceof Uint8Array ? src : new Uint8Array(src instanceof Blob ? await src.arrayBuffer() : src);
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      let eocd = -1;
      for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
        if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
      }
      if (eocd < 0) throw new Error('not a zip archive');
      const count = dv.getUint16(eocd + 10, true);
      let p = dv.getUint32(eocd + 16, true);
      const out = [];
      let total = 0;
      for (let n = 0; n < count; n++) {
        if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error('damaged zip directory');
        const flags = dv.getUint16(p + 8, true);
        const method = dv.getUint16(p + 10, true);
        const crc = dv.getUint32(p + 16, true);
        const csize = dv.getUint32(p + 20, true);
        const usize = dv.getUint32(p + 24, true);
        const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
        const lho = dv.getUint32(p + 42, true);
        const nameBytes = buf.subarray(p + 46, p + 46 + nl);
        const name = flags & 0x0800 ? fromUtf8(nameBytes) : Array.from(nameBytes, b => String.fromCharCode(b)).join('');
        p += 46 + nl + xl + cl;
        if (/\/$/.test(name)) continue; // directory entry
        if (opts.only && !opts.only(name)) continue;
        total += usize;
        if (opts.max && total > opts.max) throw new Error('too much data');
        if (dv.getUint32(lho, true) !== 0x04034b50) throw new Error(`damaged entry ${name}`);
        const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
        const body = buf.subarray(start, start + csize);
        let data;
        if (method === 0) data = body;
        else if (method === 8) {
          data = await inflateRaw(body, usize);
          if (!data) throw new Error('this browser cannot decompress zip entries');
        } else throw new Error(`unsupported compression in ${name}`);
        if (data.length !== usize || crc32(data) !== crc) throw new Error(`checksum error in ${name}`);
        out.push({ name, size: usize, data, text: () => fromUtf8(data) });
      }
      return out;
    },
  };

  /* ================================================================================================================
   * Commands
   * ============================================================================================================== */

  const C = PID.Commands;
  const has = k => !!(PID.Exchange && PID.Exchange[k]);
  const hasDoc = () => !!doc();
  const has3D = () => has('Model3D') && typeof window.THREE !== 'undefined' && !!(PID.View3D && PID.View3D._buildPlant);

  const COMMANDS = [
    ['exchange.exportDEXPI', { label: 'Export DEXPI / Proteus XML…', icon: 'xml', shortcut: 'Alt+Shift+X', enabled: () => hasDoc() && has('DEXPI'), run: () => exportDEXPIDialog() }],
    ['exchange.exportDXF', { label: 'Export AutoCAD DXF…', icon: 'cad', shortcut: 'Alt+Shift+D', enabled: () => hasDoc() && has('DXF'), run: () => exportDXFDialog() }],
    ['exchange.export3D', { label: '3D model (glTF / OBJ)…', icon: 'cube', enabled: () => hasDoc() && has3D(), run: a => export3DDialog(a) }],
    ['exchange.exportGLTF', { label: '3D model glTF (.gltf)', icon: 'cube', enabled: () => hasDoc() && has3D(), run: () => quick3D('gltf') }],
    ['exchange.exportOBJ', { label: '3D model OBJ (.zip)', icon: 'cube', enabled: () => hasDoc() && has3D(), run: () => quick3D('obj') }],
    ['exchange.importDEXPI', { label: 'Import DEXPI / Proteus XML…', icon: 'xml', shortcut: 'Alt+Shift+I', enabled: () => hasDoc() && has('DEXPI'), run: a => importDEXPI(a) }],
    ['exchange.backup', { label: 'Back up all projects (.zip)…', icon: 'archive', shortcut: 'Alt+Shift+K', enabled: () => !!PID.Store, run: () => backupDialog() }],
    ['exchange.restore', { label: 'Restore backup (.zip)…', icon: 'archive', enabled: () => !!PID.Store, run: a => restoreBackup(a) }],
  ];

  function shortcutTaken(sc, except) {
    if (!C || typeof C.parse !== 'function') return false;
    const p = C.parse(sc);
    return C.all().some(c => c.name !== except && (c.shortcut || []).some(s => {
      const q = C.parse(s);
      return q.key === p.key && q.ctrl === p.ctrl && q.shift === p.shift && q.alt === p.alt;
    }));
  }
  /** Register commands; a shortcut another module already owns is left out (no double bindings). */
  function registerCommands(list) {
    for (const [name, def] of list) {
      const d = Object.assign({ group: 'file' }, def);
      if (d.shortcut) {
        const free = [].concat(d.shortcut).filter(s => !shortcutTaken(s, name));
        if (free.length) d.shortcut = free; else delete d.shortcut;
      }
      C.register(name, d);
    }
  }
  /** After every module has started: drop any of our shortcuts that another command claimed later. */
  function dedupeShortcuts(names) {
    for (const name of names) {
      const c = C.get(name);
      if (!c || !c.shortcut || !c.shortcut.length) continue;
      const free = c.shortcut.filter(s => !shortcutTaken(s, name));
      if (free.length !== c.shortcut.length) {
        const def = Object.assign({}, c);
        delete def.name;
        if (free.length) def.shortcut = free; else delete def.shortcut;
        C.register(name, def);
      }
    }
  }

  /** Menu hooks used by app.js (File ▸ Export submenu / toolbar Export dropdown and File ▸ Import submenu). */
  function exportMenuItems(cmd) {
    return [
      '-',
      cmd('exchange.exportDEXPI', 'DEXPI / Proteus XML…', 'xml'),
      cmd('exchange.exportDXF', 'AutoCAD DXF (R12)…', 'cad'),
      cmd('exchange.export3D', '3D model (glTF / GLB / OBJ)…', 'cube'),
      '-',
      cmd('exchange.backup', 'Backup of all projects (.zip)…', 'archive'),
    ];
  }
  function importMenuItems(cmd) {
    const items = [
      cmd('file.importJSON', 'Project file (.pid.json)…', 'file-text'),
      '-',
      cmd('exchange.importDEXPI', 'DEXPI / Proteus XML…', 'xml'),
      cmd('excel.import', 'Excel table (.xlsx)…', 'table'), // js/excel.js
      cmd('share.mergeFile', 'Changes from a copy of this project…', 'git-branch'), // js/share.js
    ];
    if (PID.Underlay) items.push(cmd('underlay.import', 'Underlay to trace (SVG / PNG / JPG)…', 'trace'));
    items.push('-', cmd('exchange.restore', 'Restore backup (.zip)…', 'archive'));
    return items;
  }

  /* ================================================================================================================
   * Dialog building blocks
   * ============================================================================================================== */

  function seg(options, value, onChange) {
    const wrap = el('div', { class: 'seg xch-seg', role: 'radiogroup' });
    let cur = value;
    const btns = options.map(([v, label, tip]) => {
      const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(v === cur), class: v === cur ? 'active' : '', 'data-value': v, title: tip || null }, label);
      b.addEventListener('click', () => {
        cur = v;
        btns.forEach(x => { const on = x.dataset.value === String(v); x.classList.toggle('active', on); x.setAttribute('aria-checked', String(on)); });
        if (onChange) onChange(v);
      });
      return b;
    });
    btns.forEach(b => wrap.appendChild(b));
    wrap.value = () => cur;
    return wrap;
  }
  function check(label, on, hint, onChange) {
    const id = PID.uid('xc');
    const box = el('input', { type: 'checkbox', class: 'checkbox', id });
    box.checked = !!on;
    if (onChange) box.addEventListener('change', () => onChange(box.checked));
    const row = el('label', { class: 'checkbox-label xch-check', for: id }, box, el('span', {}, label));
    const wrap = el('div', { class: 'xch-opt' }, row, hint ? el('div', { class: 'field-hint' }, hint) : null);
    wrap.input = box;
    return wrap;
  }
  function optRow(label, control, hint) {
    return el('div', { class: 'xch-row' }, el('div', { class: 'xch-row-label' }, label), el('div', { class: 'xch-row-ctl' }, control, hint ? el('div', { class: 'field-hint' }, hint) : null));
  }
  function stats(pairs) {
    return el('div', { class: 'xch-stats' }, pairs.filter(Boolean).map(([k, v]) => el('div', { class: 'xch-stat' }, el('div', { class: 'xch-stat-v' }, String(v)), el('div', { class: 'xch-stat-k' }, k))));
  }
  function notes(list, kind) {
    const l = (list || []).filter(Boolean);
    if (!l.length) return null;
    return el('ul', { class: `xch-notes ${kind ? 'xch-notes-' + kind : ''}` }, l.slice(0, 8).map(t => el('li', {}, t)), l.length > 8 ? el('li', { class: 'dim' }, `… and ${l.length - 8} more`) : null);
  }
  function intro(text) { return el('p', { class: 'xch-intro' }, text); }
  /** DEXPI and 3D files do not look at layers; say so when one is hidden or does not print (js/layers-lib.js). */
  function allLayersNote(d) {
    const LL = PID.LayerLib;
    return LL.all(LL.rules(d)).some(l => !l.special && !LL.isPrinted(l)) ? el('div', { class: 'field-hint' }, 'Layers that are hidden or do not print are exported like all others.') : null;
  }

  /* ================================================================================================================
   * DEXPI export / import
   * ============================================================================================================== */

  async function exportDEXPIDialog() {
    const X = PID.Exchange.DEXPI, d = doc();
    if (!X || !d) return false;
    const opts = { extensions: true, annotations: true };
    let res;
    try { res = X.build(d, opts); } catch (e) { console.error('[PID.Exchange] DEXPI build failed:', e); toast('The DEXPI file could not be created.', 'error'); return false; }
    const statsBox = el('div');
    const refresh = () => {
      try { res = X.build(d, opts); } catch (e) { return; }
      statsBox.textContent = '';
      const s = res.stats;
      statsBox.appendChild(stats([['Equipment', s.equipment], ['Nozzles', s.nozzles], ['Segments', s.segments], ['Piping items', s.pipingComponents], ['Instruments', s.instruments], ['Loops', s.loops], ['Signals', s.signals]]));
      const w = notes(res.warnings, 'warn');
      if (w) statsBox.appendChild(w);
    };
    refresh();
    const body = el('div', { class: 'xch-dialog' },
      intro('DEXPI 1.3 plant model in Proteus XML (ProteusPIDSchema 4.1): equipment with nozzles, piping network systems and segments with their piping components and centre lines, instrumentation functions and loops, signal lines, connections and attributes. Coordinates in millimetres, y up.'),
      statsBox,
      el('div', { class: 'xch-opts' },
        check('Include P&ID Designer attributes', opts.extensions, 'Symbol, orientation, label and line style per object (set "PIDDesigner"), so this app re-opens the file unchanged. Other DEXPI tools ignore them.', v => { opts.extensions = v; refresh(); }),
        check('Include texts, notes and annotation shapes', opts.annotations, null, v => { opts.annotations = v; refresh(); })),
      d.data && d.data.sheets && d.data.sheets.list && d.data.sheets.list.length > 1 ? el('div', { class: 'field-hint' }, 'Only the active sheet is exported (one DEXPI drawing per file).') : null,
      allLayersNote(d));
    return new Promise(resolve => {
      UI.modal({
        title: 'Export DEXPI / Proteus XML', body, width: 560, className: 'xch-modal',
        onClose: () => resolve(false),
        buttons: [
          { label: 'Cancel' },
          {
            label: 'Export', primary: true, icon: 'download', onClick: () => {
              const name = `${fileBase(d)}.dexpi.xml`;
              UI.download(name, new Blob([res.xml], { type: 'application/xml' }), 'application/xml');
              toast(`Exported ${name} (${fmtBytes(res.xml.length)})`, 'success');
              logActivity('export', `Exported DEXPI XML "${name}"`, { format: 'dexpi', stats: res.stats });
              resolve(true);
            },
          },
        ],
      });
    });
  }

  /** Import a DEXPI / Proteus XML file. args: {file, text, mode:'new'|'replace', layout:'auto'|'file'|'autodraw', silent} */
  async function importDEXPI(args) {
    args = isObj(args) ? args : {};
    const X = PID.Exchange.DEXPI;
    if (!X) return null;
    let text = args.text, fileName = args.name || '';
    if (!text) {
      const file = args.file || await UI.pickFile('.xml,.dexpi,.dexpi.xml,application/xml,text/xml');
      if (!file) return null;
      fileName = file.name || '';
      try { text = await UI.readText(file); } catch (e) { toast('The file could not be read.', 'error'); return null; }
    }
    let model;
    try { model = X.parse(text); } catch (e) {
      toast(`This is not a readable DEXPI / Proteus XML file: ${e.message}`, 'error', { timeout: 7000 });
      return null;
    }
    const st = model.stats;
    if (!st.equipment && !st.pipingComponents && !st.segments && !st.instruments) {
      toast('The XML file contains no DEXPI equipment, piping or instrumentation.', 'warn', { timeout: 5000 });
      return null;
    }
    const canFile = model.hasGeometry;
    const choice = args.silent ? { mode: args.mode || 'new', layout: args.layout || 'auto' } : await importDialog(model, fileName, canFile);
    if (!choice) return null;
    let layout = choice.layout;
    if (layout === 'auto') layout = model.native && canFile ? 'file' : (canFile && model.geometryQuality > 0.6 ? 'file' : 'autodraw');
    let built;
    try { built = X.toDoc(model, { layout }); } catch (e) {
      console.error('[PID.Exchange] DEXPI import failed:', e);
      toast('The drawing could not be built from this file.', 'error');
      return null;
    }
    if (!built || !built.doc) { toast((built && built.error) || 'Nothing could be imported.', 'error'); return null; }
    const name = model.name || fileName.replace(/\.(dexpi\.)?xml$/i, '') || 'DEXPI import';
    const msg = `Imported ${plural(built.stats.components, 'item')} and ${plural(built.stats.pipes, 'line')} from DEXPI${built.layout === 'autodraw' ? ' (laid out automatically)' : ''}`;
    if (choice.mode === 'replace' || !PID.Export || !PID.Store || !PID.Store.backend) {
      const d = doc();
      d.load(built.doc, 'import');
      d.commit && d.commit('Import DEXPI');
      if (PID.Editor && PID.Editor.zoomFit) try { PID.Editor.zoomFit(); } catch (e) { /* ignore */ }
      logActivity('import', `${msg} "${fileName || name}"`, { format: 'dexpi', stats: built.stats });
    } else {
      const rec = await PID.Export.importProject({ format: 'pid-designer-project', version: 1, project: { name, description: `Imported from DEXPI ${fileName}`.trim() }, doc: built.doc });
      if (!rec) return null;
    }
    if (!args.silent) {
      toast(msg + (built.warnings.length ? ` · ${plural(built.warnings.length, 'note')}` : ''), built.warnings.length ? 'warn' : 'success', { timeout: 5000 });
      if (built.warnings.length) console.info('[PID.Exchange] DEXPI import notes:\n' + built.warnings.join('\n'));
    }
    return built;
  }

  function importDialog(model, fileName, canFile) {
    const s = model.stats;
    const state = { mode: 'new', layout: 'auto' };
    const layoutSeg = seg([
      ['auto', 'Automatic', 'Use the file geometry when it is complete, otherwise lay out the drawing'],
      ['file', 'Keep file geometry', 'Positions and centre lines from the file'],
      ['autodraw', 'Lay out again', 'Ignore coordinates: AutoDraw places equipment and routes all lines'],
    ], state.layout, v => { state.layout = v; });
    if (!canFile) layoutSeg.querySelector('[data-value="file"]').disabled = true;
    const body = el('div', { class: 'xch-dialog' },
      el('div', { class: 'xch-file' }, el('span', { class: 'xch-file-icon', html: UI.icon('xml', 18) }), el('div', {},
        el('div', { class: 'bold' }, fileName || 'DEXPI file'),
        el('div', { class: 'dim small' }, [model.origin ? `From ${model.origin}` : 'Proteus XML', model.schema ? `schema ${model.schema}` : '', model.native && !model.titleBlock ? 'P&ID Designer attributes found' : ''].filter(Boolean).join(' · ')))),
      stats([['Equipment', s.equipment], ['Segments', s.segments], ['Piping items', s.pipingComponents], ['Instruments', s.instruments], ['Loops', s.loops], ['Signals', s.signals]]),
      optRow('Open as', seg([['new', 'New project'], ['replace', 'Replace current drawing']], state.mode, v => { state.mode = v; })),
      optRow('Layout', layoutSeg, canFile ? null : 'The file has no usable coordinates — the drawing will be laid out automatically.'),
      notes(model.warnings, 'warn'));
    return new Promise(resolve => {
      UI.modal({
        title: 'Import DEXPI / Proteus XML', body, width: 580, className: 'xch-modal', onClose: () => resolve(null),
        buttons: [{ label: 'Cancel' }, { label: 'Import', primary: true, icon: 'upload', onClick: () => resolve(Object.assign({}, state)) }],
      });
    });
  }

  /* ================================================================================================================
   * DXF export
   * ============================================================================================================== */

  const DXF_PREFS = 'pid.exchange.dxf';
  function loadPrefs(key, defs) {
    try { return Object.assign({}, defs, JSON.parse(localStorage.getItem(key) || '{}')); } catch (e) { return Object.assign({}, defs); }
  }
  function savePrefs(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* ignore */ } }

  async function exportDXFDialog() {
    const X = PID.Exchange.DXF, d = doc();
    if (!X || !d) return false;
    const opts = loadPrefs(DXF_PREFS, { symbols: 'blocks', sheet: true, colors: false, widths: true, attributes: true });
    let res = null;
    const info = el('div', { class: 'xch-live' });
    const build = () => {
      try { res = X.build(d.toJSON(), opts); } catch (e) { console.error('[PID.Exchange] DXF build failed:', e); res = null; }
      info.textContent = '';
      if (!res) { info.appendChild(el('div', { class: 'danger-text' }, 'The DXF file could not be created.')); return; }
      const v = X.validate(res.text);
      info.appendChild(stats([['Entities', res.stats.entities], ['Blocks', res.stats.blocks], ['Inserts', res.stats.inserts], ['Layers', res.stats.layers], ['Line types', res.stats.ltypes], ['Size', fmtBytes(res.text.length)]]));
      info.appendChild(el('div', { class: `xch-valid ${v.ok ? 'ok' : 'bad'}`, html: UI.icon(v.ok ? 'check-circle' : 'alert', 14) + `<span>${v.ok ? 'Structure check passed: sections, tables, blocks, polylines and references are consistent.' : PID.escapeHTML('Structure check: ' + v.errors.slice(0, 3).join('; '))}</span>` }));
      const warn = notes(res.warnings, 'warn');
      if (warn) info.appendChild(warn);
      const layers = el('div', { class: 'xch-layers' }, res.layers.map(L => el('span', { class: 'xch-layer', title: `${L.count} entities` }, el('i', { style: { background: L.rgb } }), L.name, el('b', {}, String(L.count)))));
      info.appendChild(layers);
    };
    const body = el('div', { class: 'xch-dialog' },
      intro('AutoCAD R12 ASCII DXF of the active sheet in millimetres (1:1 on paper), one layer per item type — opens in AutoCAD, LibreCAD, DraftSight, BricsCAD, QCAD and most CAD viewers.'),
      optRow('Symbols', seg([['blocks', 'Blocks (INSERT)', 'One block definition per symbol, inserted with rotation / mirroring; tags as attributes'], ['exploded', 'Exploded geometry', 'Plain lines, arcs and polylines']], opts.symbols, v => { opts.symbols = v; build(); })),
      el('div', { class: 'xch-opts' },
        check('Sheet frame, title block and legend', opts.sheet, null, v => { opts.sheet = v; build(); }),
        check('Line widths as polyline widths', opts.widths, 'Process lines keep their drawn thickness in every viewer.', v => { opts.widths = v; build(); }),
        check('Colour-code layers', opts.colors, 'Off: every layer is colour 7 (black on white paper, white on black).', v => { opts.colors = v; build(); }),
        check('Tag / symbol attributes on blocks', opts.attributes, 'Invisible TAG, SYMBOL, DESCRIPTION attributes — usable for CAD data extraction.', v => { opts.attributes = v; build(); })),
      info);
    build();
    return new Promise(resolve => {
      UI.modal({
        title: 'Export AutoCAD DXF', body, width: 600, className: 'xch-modal', onClose: () => resolve(false),
        buttons: [
          { label: 'Cancel' },
          {
            label: 'Export', primary: true, icon: 'download', onClick: () => {
              if (!res) return false;
              savePrefs(DXF_PREFS, opts);
              const name = `${fileBase(d)}.dxf`;
              // DXF R12 is 8-bit; non-ASCII characters are already written as \U+XXXX escapes
              UI.download(name, new Blob([res.text.replace(/\n/g, '\r\n')], { type: 'application/dxf' }), 'application/dxf');
              toast(`Exported ${name}`, 'success');
              logActivity('export', `Exported DXF "${name}"`, { format: 'dxf', stats: res.stats });
              resolve(true);
            },
          },
        ],
      });
    });
  }

  /* ================================================================================================================
   * 3D export
   * ============================================================================================================== */

  const M3D_PREFS = 'pid.exchange.3d';
  function plantDoc() {
    const d = doc();
    return PID.Sheets && PID.Sheets.plantDoc ? PID.Sheets.plantDoc(d) : d;
  }
  async function make3D(format, opts) {
    const M = PID.Exchange.Model3D;
    const pd = plantDoc();
    const plant = PID.View3D._buildPlant(pd);
    if (!plant || !plant.root || !plant.root.children.length) throw Object.assign(new Error('empty'), { code: 'empty' });
    const meta = { title: fileBase(), generator: `P&ID Designer ${PID.version || ''}`.trim(), objects: plant.objects, doc: pd };
    if (format === 'obj') return M.obj(plant.root, Object.assign({ name: fileBase() }, opts, meta));
    if (format === 'glb') return M.glb(plant.root, Object.assign({}, opts, meta));
    return M.gltf(plant.root, Object.assign({}, opts, meta));
  }
  async function save3D(format, opts) {
    let out;
    try { out = await make3D(format, opts); } catch (e) {
      if (e && e.code === 'empty') { toast('The drawing has no equipment or lines to build a 3D model from.', 'warn'); return false; }
      console.error('[PID.Exchange] 3D export failed:', e); toast('The 3D model could not be exported.', 'error'); return false;
    }
    const base = fileBase();
    let name, blob;
    if (format !== 'obj' && PID.Exchange.Model3D.validateGLTF) {
      // self-check of what was written (accessor ranges, indices, references) before it leaves the app
      let v = null;
      try {
        v = format === 'glb' ? (() => { const g = PID.Exchange.Model3D.parseGLB(out.glb); return PID.Exchange.Model3D.validateGLTF(g.json, g.bin); })() : PID.Exchange.Model3D.validateGLTF(out.json);
      } catch (e) { v = { ok: false, errors: [String(e && e.message || e)] }; }
      if (!v.ok) { console.warn('[PID.Exchange] glTF check:', v.errors); toast('The 3D file failed its consistency check — it is saved anyway; see the console for details.', 'warn', { timeout: 6000 }); }
    }
    if (format === 'obj') {
      name = `${base}-3d.zip`;
      blob = await Zip.create([{ name: `${base}.obj`, data: out.obj }, { name: `${base}.mtl`, data: out.mtl }]);
    } else if (format === 'glb') {
      name = `${base}.glb`;
      blob = new Blob([out.glb], { type: 'model/gltf-binary' });
    } else {
      name = `${base}.gltf`;
      blob = new Blob([out.text], { type: 'model/gltf+json' });
    }
    UI.download(name, blob, blob.type);
    toast(`Exported ${name} (${fmtBytes(blob.size)})`, 'success');
    logActivity('export', `Exported 3D model "${name}"`, { format, stats: out.stats });
    return true;
  }
  const quick3D = fmt => save3D(fmt, loadPrefs(M3D_PREFS, { signals: true, merge: false }));

  async function export3DDialog(args) {
    if (!has3D()) return false;
    if (isObj(args) && args.format) return save3D(args.format, Object.assign(loadPrefs(M3D_PREFS, { signals: true }), args));
    const opts = loadPrefs(M3D_PREFS, { format: 'gltf', signals: true });
    const info = el('div', { class: 'xch-live' });
    const refresh = async () => {
      info.textContent = '';
      try {
        const out = await make3D(opts.format === 'obj' ? 'obj' : 'gltf', opts);
        const s = out.stats;
        info.appendChild(stats([['Objects', s.nodes], ['Meshes', s.meshes], ['Triangles', s.triangles.toLocaleString()], ['Materials', s.materials], ['Lines', s.lines]]));
      } catch (e) {
        info.appendChild(el('div', { class: 'warn-text' }, e && e.code === 'empty' ? 'The drawing has no equipment or lines to build a 3D model from.' : 'The 3D model could not be built.'));
      }
    };
    const body = el('div', { class: 'xch-dialog' },
      intro('The 3D plant layout (the same model as View ▸ 3D plant layout) for Blender, SketchUp, Navisworks, Unity, three.js or any glTF / OBJ viewer. Y up, metres; objects are named by tag.'),
      optRow('Format', seg([
        ['gltf', 'glTF 2.0 (.gltf)', 'JSON with the binary buffer embedded (base64)'],
        ['glb', 'Binary glTF (.glb)', 'Single binary file, smallest'],
        ['obj', 'OBJ + MTL (.zip)', 'Wavefront OBJ with materials'],
      ], opts.format, v => { opts.format = v; refresh(); })),
      el('div', { class: 'xch-opts' }, check('Include signal lines', opts.signals, 'Instrument signal lines as line primitives (OBJ: thin polylines).', v => { opts.signals = v; refresh(); })),
      info, allLayersNote(doc()));
    refresh();
    return new Promise(resolve => {
      UI.modal({
        title: 'Export 3D model', body, width: 580, className: 'xch-modal', onClose: () => resolve(false),
        buttons: [{ label: 'Cancel' }, { label: 'Export', primary: true, icon: 'download', onClick: async () => { savePrefs(M3D_PREFS, opts); resolve(await save3D(opts.format, opts)); } }],
      });
    });
  }

  /* ================================================================================================================
   * Backup / restore
   * ============================================================================================================== */

  const BACKUP_FORMAT = 'pid-designer-backup';
  const BACKUP_VERSION = 1;

  /** Collect every project (+ versions + activity) and the component library. Pure data, no download. */
  async function collectBackup(opts = {}) {
    const S = PID.Store;
    if (PID.History && typeof PID.History.flush === 'function') { try { await PID.History.flush(); } catch (e) { /* ignore */ } }
    const list = (await S.listProjects()) || [];
    const ids = Array.isArray(opts.ids) ? new Set(opts.ids) : null;
    const projects = [], missing = [];
    for (const p of list) {
      if (ids && !ids.has(p.id)) continue;
      // eslint-disable-next-line no-await-in-loop
      const rec = await S.getProject(p.id);
      if (!rec || !rec.doc) { missing.push(p.name); continue; }
      const entry = {
        format: 'pid-designer-project', version: (PID.Export && PID.Export.FORMAT_VERSION) || 1, app: PID.version || '1.0.0',
        exportedAt: new Date().toISOString(),
        project: { id: rec.id, name: rec.name, description: rec.description || '', createdAt: rec.createdAt || null, updatedAt: rec.updatedAt || null, thumb: typeof rec.thumb === 'string' && rec.thumb.length < 400000 ? rec.thumb : '' },
        sync: null,
        doc: rec.doc,
      };
      // restored on another computer it is still the same project, and can take the changes in a shared file (js/share.js)
      if (project() && project().id === rec.id) entry.doc = PID.app.doc.toJSON();
      if (PID.Share) await PID.Share.stamp(rec.id, entry, { share: rec.share }); // eslint-disable-line no-await-in-loop
      if (opts.versions !== false) {
        // eslint-disable-next-line no-await-in-loop
        const vs = (await S.listVersions(rec.id)) || [];
        // eslint-disable-next-line no-await-in-loop
        const full = await Promise.all(vs.map(v => S.getVersion(v.id).catch(() => null)));
        entry.versions = full.filter(v => v && v.doc).map(v => ({ key: v.local ? undefined : v.key || v.id, edited: v.edited || 0, by: v.by || '', name: v.name, note: v.note || '', createdAt: v.createdAt, auto: !!v.auto, revision: v.revision || null, doc: v.doc, thumb: typeof v.thumb === 'string' && v.thumb.length < 400000 ? v.thumb : '' }));
      }
      if (opts.underlays !== false && PID.Underlay && PID.Underlay.getProjectData) {
        // eslint-disable-next-line no-await-in-loop
        const ul = await PID.Underlay.getProjectData(rec.id);
        if (ul && ul.sheets && Object.keys(ul.sheets).length) entry.underlay = ul;
      }
      if (opts.activity !== false) {
        // eslint-disable-next-line no-await-in-loop
        const acts = (await S.listActivity(rec.id, { limit: 100000 })) || [];
        entry.activity = acts.map(r => ({ time: r.time, kind: r.kind, text: r.text, data: r.data || {} }));
      }
      projects.push(entry);
    }
    let library = [];
    if (opts.library !== false && typeof S.listLibrary === 'function') library = ((await S.listLibrary()) || []).map(r => (r && r.def && r.def.id ? r.def : r)).filter(d => d && d.id);
    let titleBlocks = [];
    if (opts.library !== false && PID.TitleBlocks) { try { titleBlocks = (await PID.TitleBlocks.library()).templates; } catch (e) { titleBlocks = []; } }
    return { projects, library, titleBlocks, missing };
  }

  async function buildBackup(opts = {}) {
    const data = await collectBackup(opts);
    const files = [];
    const used = new Set();
    const manifest = {
      format: BACKUP_FORMAT, version: BACKUP_VERSION, app: `P&ID Designer ${PID.version || ''}`.trim(), exportedAt: new Date().toISOString(),
      projects: [], library: null,
    };
    for (const p of data.projects) {
      let base = `projects/${safeName(p.project.name)}`;
      let file = `${base}.pid.json`;
      for (let n = 2; used.has(file.toLowerCase()); n++) file = `${base} (${n}).pid.json`;
      used.add(file.toLowerCase());
      files.push({ name: file, data: JSON.stringify(p), date: p.project.updatedAt ? new Date(p.project.updatedAt) : new Date() });
      manifest.projects.push({ id: p.project.id, name: p.project.name, file, updatedAt: p.project.updatedAt, items: (p.doc.items || []).length, versions: (p.versions || []).length, activity: (p.activity || []).length });
    }
    if (data.library.length) {
      const lib = { format: 'pid-designer-library', version: 1, exportedAt: manifest.exportedAt, app: manifest.app, symbols: data.library };
      files.push({ name: 'library/components.json', data: JSON.stringify(lib, null, 1) });
      manifest.library = { file: 'library/components.json', count: data.library.length };
    }
    if (data.titleBlocks.length) files.push({ name: 'library/title-blocks.json', data: JSON.stringify({ format: 'pid-designer.title-blocks', v: 1, templates: data.titleBlocks }, null, 1) });
    files.unshift({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) });
    files.push({
      name: 'README.txt',
      data: [
        'P&ID Designer backup',
        `Created ${manifest.exportedAt} with ${manifest.app}.`,
        '',
        `projects/*.pid.json   ${manifest.projects.length} project file(s) (drawing, saved versions, activity log).`,
        '                      Each one can also be opened alone with File > Import > Project file.',
        `library/components.json  ${data.library.length} custom component(s) (Tools > Import component library).`,
        ...(data.titleBlocks.length ? [`library/title-blocks.json  ${data.titleBlocks.length} title block template(s) (Sheets > Title block templates > Import).`] : []),
        'Restore everything with File > Import > Restore backup (.zip).',
        ...(data.missing.length ? ['', `NOT in this backup, because they could not be read: ${data.missing.join(', ')}.`] : []),
        '',
      ].join('\r\n'),
    });
    const blob = await Zip.create(files, { compress: opts.compress !== false });
    return { blob, manifest, files: files.length, missing: data.missing };
  }

  async function backupDialog() {
    const S = PID.Store;
    if (!S) return false;
    let list = [];
    try { list = (await S.listProjects()) || []; } catch (e) { list = []; }
    if (!list.length) { toast('There are no projects to back up yet.', 'info'); return false; }
    const lib = typeof S.listLibrary === 'function' ? ((await S.listLibrary()) || []).length : 0;
    const opts = { versions: true, activity: true, library: true, underlays: true };
    const body = el('div', { class: 'xch-dialog' },
      intro('One .zip file with every project stored in this browser — drawings (all sheets), saved versions and revisions, activity logs, trace underlays — and your component library. Keep it somewhere safe; restore it here or on another computer with File ▸ Import ▸ Restore backup.'),
      stats([['Projects', list.length], ['Components', lib]]),
      el('div', { class: 'xch-proj-list' }, list.slice(0, 40).map(p => el('div', { class: 'xch-proj' }, el('span', { class: 'truncate' }, p.name), el('span', { class: 'dim small nowrap' }, PID.fmtDate ? PID.fmtDate(p.updatedAt) : '')))),
      el('div', { class: 'xch-opts' },
        check('Saved versions and revisions', opts.versions, null, v => { opts.versions = v; }),
        check('Activity logs', opts.activity, null, v => { opts.activity = v; }),
        check('Component library', opts.library, null, v => { opts.library = v; }),
        PID.Underlay ? check('Trace underlays', opts.underlays, 'Images placed under sheets for tracing (can be large).', v => { opts.underlays = v; }) : null));
    return new Promise(resolve => {
      UI.modal({
        title: 'Back up all projects', body, width: 540, className: 'xch-modal', onClose: () => resolve(false),
        buttons: [
          { label: 'Cancel' },
          {
            label: 'Download backup', primary: true, icon: 'download', onClick: async () => {
              try {
                const r = await buildBackup(opts);
                const stamp = new Date().toISOString().slice(0, 10);
                const name = `pid-designer-backup-${stamp}.zip`;
                UI.download(name, r.blob, 'application/zip');
                PID.bus.emit('backup:done', { file: name, projects: r.manifest.projects.length, size: r.blob.size });
                toast(`Backup ready: ${plural(r.manifest.projects.length, 'project')} · ${fmtBytes(r.blob.size)}`, 'success', { timeout: 4500 });
                if (r.missing.length) toast(`${plural(r.missing.length, 'project')} could not be read and ${r.missing.length === 1 ? 'is' : 'are'} not in the backup: ${r.missing.join(', ')}.`, 'warn', { timeout: 0 });
                resolve(true);
              } catch (e) {
                console.error('[PID.Exchange] backup failed:', e);
                toast('The backup could not be created.', 'error');
                resolve(false);
              }
            },
          },
        ],
      });
    });
  }

  /** Read a backup zip -> {manifest, projects: [{file, data, parsed}], library: [defs], problems} */
  async function readBackup(blob) {
    const entries = await Zip.read(blob);
    const byName = new Map(entries.map(e => [e.name, e]));
    let manifest = null;
    if (byName.has('manifest.json')) { try { manifest = JSON.parse(byName.get('manifest.json').text()); } catch (e) { manifest = null; } }
    const problems = [];
    const projects = [];
    const files = entries.filter(e => /\.json$/i.test(e.name) && !/^manifest\.json$/i.test(e.name) && !/^library\//i.test(e.name));
    for (const f of files) {
      let data;
      try { data = JSON.parse(f.text()); } catch (e) { problems.push(`${f.name}: not valid JSON`); continue; }
      if (data && data.format === 'pid-designer-library') continue;
      const parsed = PID.Export && PID.Export.parseImport ? PID.Export.parseImport(data, f.name.split('/').pop()) : null;
      if (!parsed || parsed.error) { problems.push(`${f.name}: ${(parsed && parsed.error) || 'not a project'}`); continue; }
      if (parsed.dropped) problems.push(`${f.name}: ${plural(parsed.dropped, 'damaged item')} ${parsed.dropped === 1 ? 'is' : 'are'} left out`);
      if (parsed.warning) problems.push(`${f.name}: ${parsed.warning}`);
      projects.push({ file: f.name, data, id: (data.project && data.project.id) || null, thumb: (data.project && data.project.thumb) || '', updatedAt: (data.project && data.project.updatedAt) || null, underlay: isObj(data.underlay) ? data.underlay : null, parsed });
    }
    let library = [];
    let titleBlocks = [];
    const tbEntry = entries.find(e => /^library\/title-blocks\.json$/i.test(e.name));
    if (tbEntry && PID.TitleBlockLib) { try { titleBlocks = PID.TitleBlockLib.normalizeLibrary(JSON.parse(tbEntry.text()), () => PID.uid('tb')).templates; } catch (e) { problems.push(`${tbEntry.name}: not valid JSON`); } }
    const libEntry = entries.find(e => e !== tbEntry && /^library\/.*\.json$/i.test(e.name));
    if (libEntry) {
      try {
        const lib = JSON.parse(libEntry.text());
        library = (Array.isArray(lib.symbols) ? lib.symbols : Array.isArray(lib) ? lib : []).filter(d => d && d.id && Array.isArray(d.shapes));
      } catch (e) { problems.push(`${libEntry.name}: not valid JSON`); }
    }
    if (!manifest && !projects.length && !library.length && !titleBlocks.length) throw new Error('this zip is not a P&ID Designer backup');
    return { manifest, projects, library, titleBlocks, problems };
  }

  /** Restore a parsed backup. opts: {mode:'copy'|'replace', ids?: Set of file names, library: bool}. */
  async function applyRestore(backup, opts = {}) {
    const S = PID.Store, P = PID.Projects;
    const res = { projects: 0, versions: 0, replaced: 0, symbols: 0, symbolsKept: 0, openId: null, reopen: false };
    if (opts.library !== false) {
      for (const def of backup.library) {
        const cur = PID.Symbols.get(def.id);
        if (cur) { res.symbolsKept++; continue; }
        const d = PID.clone(def);
        d.custom = true;
        const reg = PID.Symbols.registerCustom(d, { silent: true });
        if (!reg) continue;
        // eslint-disable-next-line no-await-in-loop
        try { await S.putLibrarySymbol(PID.clone(reg)); } catch (e) { /* ignore */ }
        res.symbols++;
      }
      if (res.symbols) bus.emit('library:change', { action: 'import', count: res.symbols });
      if (backup.titleBlocks && backup.titleBlocks.length && PID.TitleBlocks) { // the ones that are here already stay as they are
        const have = new Set((await PID.TitleBlocks.library()).templates.map(t => t.id));
        for (const t of backup.titleBlocks) if (!have.has(t.id) && await PID.TitleBlocks.store(t)) res.titleBlocks = (res.titleBlocks || 0) + 1; // eslint-disable-line no-await-in-loop
      }
    }
    const existing = new Map(((await S.listProjects()) || []).map(p => [p.id, p]));
    const cur = project();
    if (PID.History && PID.History.flush) await PID.History.flush(); // or it could be stored over what is restored
    for (const p of backup.projects) {
      if (opts.files && !opts.files.has(p.file)) continue;
      const pr = p.parsed;
      const replace = opts.mode === 'replace' && p.id && existing.has(p.id);
      const id = opts.mode === 'replace' && p.id ? p.id : PID.uid('prj');
      // eslint-disable-next-line no-await-in-loop
      const ident = PID.Share ? PID.Share.identity(p.data, !replace && !!(await PID.Share.projectOf(p.data))) : null, was = replace && existing.get(id).share;
      if (was && ident) { // the file it is saved to must not take the restored state for an old one that needs all the changes since then
        ident.share.id = was.id;
        // eslint-disable-next-line no-await-in-loop
        if (PID.FileLink && await PID.FileLink.linkOf(id)) ident.share.seen = {};
      }
      let name = pr.name;
      const shared = ident && (p.data.project || {}).shareId && ident.share.id === p.data.project.shareId; // its name belongs to everybody who has it
      if (!replace && !shared && P && typeof P.uniqueName === 'function') {
        // eslint-disable-next-line no-await-in-loop
        try { name = await P.uniqueName(pr.name); } catch (e) { /* keep */ }
      }
      let thumb = p.thumb || '';
      if (!thumb && PID.History && PID.History.makeThumb) {
        // eslint-disable-next-line no-await-in-loop
        try { thumb = await PID.History.makeThumb(pr.doc); } catch (e) { thumb = ''; }
      }
      const t = Date.now(), at = v => PID.clamp(+v || t, 0, t);
      // eslint-disable-next-line no-await-in-loop
      const rec = await (replace ? S.replaceProject : S.putProject)({ id, name, description: pr.description, createdAt: pr.createdAt || t, updatedAt: replace ? t : at(p.updatedAt), thumb, doc: pr.doc,
        share: ident ? ident.share : was ? Object.assign({}, was, { seen: {}, file: [] }) : null }); // when nobody can tell what is in it, it must not look as if everything since then was deleted
      if (!rec) { res.failed = (res.failed || 0) + 1; continue; } // no room for it: what is here stays
      if (replace) {
        res.replaced++;
        if (cur && cur.id === id) res.reopen = true;
        for (const v of await S.listVersions(id)) await S.deleteVersion(v.id); // eslint-disable-line no-await-in-loop
        await S.clearActivity(id); // eslint-disable-line no-await-in-loop
      }
      if (ident && ident.states.length) await PID.Share.remember(id, ident.states); // eslint-disable-line no-await-in-loop
      res.projects++;
      if (!res.openId) res.openId = id;
      if (p.underlay && PID.Underlay && PID.Underlay.setProjectData) {
        // eslint-disable-next-line no-await-in-loop
        try { if (await PID.Underlay.setProjectData(id, p.underlay)) res.underlays = (res.underlays || 0) + 1; } catch (e) { /* ignore */ }
      }
      for (const v of pr.versions) {
        // one that was deleted since then comes back as a new one, or the file would delete it again
        // eslint-disable-next-line no-await-in-loop
        if (await S.putVersion(Object.assign({}, v, { projectId: id }, was && Array.isArray(was.gone) && was.gone.includes(v.key) ? { key: undefined } : null))) res.versions++;
      }
      if (pr.activity.length && typeof S.updateActivity === 'function') {
        const list = pr.activity.slice().sort((a, b) => (+b.time || 0) - (+a.time || 0)).slice(0, (S.limits && S.limits.activityPerProject) || 5000);
        for (let i = 0; i < list.length; i += 50) {
          // eslint-disable-next-line no-await-in-loop
          await Promise.all(list.slice(i, i + 50).map(r => S.updateActivity({ id: PID.uid('a'), projectId: id, time: at(r.time), kind: String(r.kind), text: String(r.text || ''), data: isObj(r.data) ? r.data : {} }).catch(() => null)));
        }
      }
    }
    if (res.reopen && cur && P && P.open) { try { await P.open(cur.id, { force: true, log: false }); } catch (e) { /* ignore */ } }
    bus.emit('projects:change', { action: 'restore', count: res.projects });
    return res;
  }

  async function restoreBackup(args) {
    args = isObj(args) ? args : {};
    const S = PID.Store;
    if (!S || !S.backend) { toast('Browser storage is not available — a backup cannot be restored here.', 'error'); return null; }
    const file = args.file || await UI.pickFile('.zip,application/zip');
    if (!file) return null;
    let backup;
    try { backup = await readBackup(file); } catch (e) { toast(`This file cannot be restored: ${e.message}`, 'error', { timeout: 6000 }); return null; }
    if (args.silent) return applyRestore(backup, args);
    const existing = new Set(((await S.listProjects()) || []).map(p => p.id));
    const chosen = new Set(backup.projects.map(p => p.file));
    const opts = { mode: 'copy', library: true };
    const rows = backup.projects.map(p => {
      const box = el('input', { type: 'checkbox', class: 'checkbox' });
      box.checked = true;
      box.addEventListener('change', () => { if (box.checked) chosen.add(p.file); else chosen.delete(p.file); });
      const same = p.id && existing.has(p.id);
      return el('label', { class: 'xch-proj xch-proj-pick' }, box, el('span', { class: 'truncate' }, p.parsed.name),
        same ? el('span', { class: 'badge badge-warn', title: 'A project with the same id exists in this browser' }, 'exists') : null,
        el('span', { class: 'dim small nowrap' }, `${plural(p.parsed.versions.length, 'version')}`));
    });
    const mf = backup.manifest;
    const body = el('div', { class: 'xch-dialog' },
      el('div', { class: 'xch-file' }, el('span', { class: 'xch-file-icon', html: UI.icon('archive', 18) }), el('div', {},
        el('div', { class: 'bold' }, file.name || 'backup.zip'),
        el('div', { class: 'dim small' }, [mf && mf.exportedAt ? `Created ${String(mf.exportedAt).slice(0, 16).replace('T', ' ')}` : '', mf && mf.app ? mf.app : ''].filter(Boolean).join(' · ')))),
      stats([['Projects', backup.projects.length], ['Versions', backup.projects.reduce((s, p) => s + p.parsed.versions.length, 0)], ['Components', backup.library.length]]),
      el('div', { class: 'xch-proj-list' }, rows),
      optRow('Projects', seg([['copy', 'Add as copies', 'Existing projects stay untouched'], ['replace', 'Replace same projects', 'Projects with the same id are overwritten (versions and log included)']], opts.mode, v => { opts.mode = v; })),
      backup.library.length ? el('div', { class: 'xch-opts' }, check(`Add ${plural(backup.library.length, 'custom component')} to the library`, true, 'Components already in your library are kept as they are.', v => { opts.library = v; })) : null,
      notes(backup.problems, 'warn'));
    return new Promise(resolve => {
      UI.modal({
        title: 'Restore backup', body, width: 580, className: 'xch-modal', onClose: () => resolve(null),
        buttons: [
          { label: 'Cancel' },
          {
            label: 'Restore', primary: true, icon: 'restore', onClick: async () => {
              if (!chosen.size && !(opts.library && (backup.library.length || backup.titleBlocks.length))) { toast('Select at least one project.', 'warn'); return false; }
              let r;
              try { r = await applyRestore(backup, Object.assign({}, opts, { files: chosen })); } catch (e) {
                console.error('[PID.Exchange] restore failed:', e); toast('The backup could not be restored.', 'error'); resolve(null); return true;
              }
              const parts = [plural(r.projects, 'project') + ' restored'];
              if (r.replaced) parts.push(`${r.replaced} replaced`);
              if (r.symbols) parts.push(plural(r.symbols, 'component') + ' added');
              if (r.titleBlocks) parts.push(plural(r.titleBlocks, 'title block') + ' added');
              if (r.projects || !r.failed) toast(parts.join(' · '), 'success', { timeout: 5000 });
              if (r.failed) toast(`${plural(r.failed, 'project')} could not be restored: this browser has no room left. What is here already has stayed as it was.`, 'error', { timeout: 0 });
              resolve(r);
              if (r.projects && PID.Projects && PID.Projects.showManager) setTimeout(() => { try { PID.Projects.showManager(); } catch (e) { /* ignore */ } }, 50);
              return true;
            },
          },
        ],
      });
    });
  }

  /* ================================================================================================================
   * Init
   * ============================================================================================================== */

  function init() {
    if (!C) return;
    registerCommands(COMMANDS);
    if (PID.Underlay && typeof PID.Underlay.init === 'function') PID.Underlay.init({ registerCommands });
    bus.on('app:ready', () => {
      const names = COMMANDS.map(c => c[0]).concat(PID.Underlay && PID.Underlay.COMMAND_NAMES ? PID.Underlay.COMMAND_NAMES : []);
      dedupeShortcuts(names);
    });
  }

  PID.Exchange = Object.assign(PID.Exchange || {}, {
    init,
    Zip, XML, crc32,
    exportMenuItems, importMenuItems,
    exportDEXPI: exportDEXPIDialog, importDEXPI,
    exportDXF: exportDXFDialog,
    export3D: export3DDialog, make3D, save3D,
    backup: backupDialog, buildBackup, collectBackup, readBackup, applyRestore, restoreBackup,
    BACKUP_FORMAT,
    _ui: { seg, check, optRow, stats, notes, intro, fileBase, fmtBytes, plural, logActivity, registerCommands, loadPrefs, savePrefs },
  });
})(window.PID);
