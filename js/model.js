/* P&ID Designer — model.js (foundation)
 * Document model: PID.Doc (the drawing), item factories, tag / loop numbering, schema migration. See ARCHITECTURE.md §3.
 *
 * Event forwarding: a Doc always emits its own events ('change', 'commit'). They are forwarded to PID.bus
 * ('doc:change', 'doc:commit', 'doc:loaded') only while the Doc is the application document (PID.app.doc === doc)
 * or when it was created with {bus:true}. Docs created with {silent:true} never touch PID.bus nor the symbol
 * library — use that for throw-away documents (export, thumbnails, version previews).
 */
(function (PID) {
  'use strict';

  /** Current drawing schema. Raising it means adding MIGRATIONS[SCHEMA - 1] (see below) and a fixture in tests/. */
  const SCHEMA = 1;
  /**
   * Numbered upgrade chain: MIGRATIONS[n](json) turns a schema-n document (plain JSON, already cloned) into schema n + 1
   * in place. migrate() runs every step from the document's schema up to SCHEMA, then normalises the result.
   * Feature modules that only add optional data keep using Model.migrateHooks instead (they need no schema bump).
   */
  const MIGRATIONS = {};
  const ITEM_TYPES = ['component', 'pipe', 'text', 'shape', 'block'];
  const ID_PREFIX = { component: 'c', pipe: 'p', text: 't', shape: 's', block: 'b' };
  const ARROWS = ['none', 'start', 'end', 'both', 'mid'];
  const LABEL_POS = ['bottom', 'top', 'left', 'right'];

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : (v !== null && v !== '' && isFinite(+v) ? +v : d));
  const str = (v, d = '') => (v === null || v === undefined ? d : String(v));
  const bool = (v, d = false) => (v === undefined || v === null ? d : !!v);
  const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

  /* ================================================================================================================
   * Defaults
   * ============================================================================================================== */

  function defaultSheet() {
    const dims = PID.SheetSizes.dims('A3', 'landscape');
    return {
      size: 'A3', orientation: 'landscape', width: dims[0], height: dims[1],
      showBorder: true, showZones: true, showTitleBlock: true, showLegend: false, showEquipmentHeader: false,
      titleBlock: {
        company: '', project: '', title: 'PIPING & INSTRUMENT DIAGRAM', subtitle: '', drawingNo: 'PID-001',
        rev: '0', scale: 'NTS', date: PID.fmtDay(), sheetNo: '1 OF 1', drawnBy: '', checkedBy: '', approvedBy: '', client: '',
      },
      revisions: [],
      abbreviations: [['FC', 'Fail Closed'], ['FO', 'Fail Open'], ['NC', 'Normally Closed'], ['NO', 'Normally Open'],
        ['SP', 'Set Point'], ['M', 'Motor']],
      notes: ['ALL DIMENSIONS IN MM UNLESS NOTED.'],
    };
  }

  function defaultSettings() {
    return {
      gridSize: 10, snap: true, showGrid: true, lineJumps: 'arc', tagStart: 101,
      defaultLineType: 'process', wheel: 'zoom', healOnDelete: true,
      floors: defaultFloors(),
    };
  }

  /** Building floors (levels) equipment can stand on: name + elevation of the floor top in metres. */
  function defaultFloors() {
    return [{ name: 'Ground floor', elev: 0 }, { name: 'First floor', elev: 5 }, { name: 'Second floor', elev: 10 }];
  }
  /** Clean floor list (array of {name, elev}); falls back to the defaults. */
  function normFloors(list) {
    const ok = Array.isArray(list) ? list.filter(isObj) : [];
    if (!ok.length) return defaultFloors();
    return ok.map((f, i) => ({ name: str(f.name).trim() || `Floor ${i}`, elev: num(f.elev, i * 5) }));
  }
  /** Elevation as drawn on P&IDs: 'EL ±0.000' / 'EL +5.000' / 'EL -1.200'. */
  function fmtElev(m) {
    const v = Math.round(num(m) * 1000) / 1000;
    return 'EL ' + (v === 0 ? '\u00b1' : v > 0 ? '+' : '-') + Math.abs(v).toFixed(3);
  }
  /** Capacity in litres of a component (props.capacity), or null when not set. */
  function capacityOf(it) {
    const v = it && it.props ? it.props.capacity : null;
    if (v === '' || v === null || v === undefined) return null;
    const n = num(String(v).replace(/,/g, ''), NaN);
    return isFinite(n) && n > 0 ? n : null;
  }
  /** '2,500 L' (up to 3 decimals for small volumes). */
  function fmtCapacity(l) {
    if (l === null || l === undefined || !isFinite(+l)) return '';
    return (+l).toLocaleString('en-US', { maximumFractionDigits: +l < 10 ? 3 : +l < 1000 ? 1 : 0 }) + ' L';
  }

  /** Common materials of construction (suggestions; any text is allowed). */
  const MOC_OPTIONS = [
    'SS316L', 'SS316', 'SS304L', 'SS304', 'MSGL (glass-lined MS)', 'MS (carbon steel)', 'CS (IS 2062)', 'CS (SA 516 Gr. 70)',
    'Hastelloy C-276', 'Hastelloy C-22', 'Alloy 20', 'Duplex SS 2205', 'Super duplex 2507', 'Inconel 625', 'Monel 400',
    'Titanium Gr. 2', 'Tantalum', 'Nickel 200', 'Copper', 'Aluminium', 'Cast iron', 'PP', 'HDPE', 'PVDF', 'PVC', 'CPVC',
    'FRP', 'PP/FRP', 'Borosilicate glass', 'Graphite', 'Concrete',
  ];
  const LINING_OPTIONS = ['None', 'Glass lined', 'PTFE lined', 'PFA lined', 'Rubber lined', 'Halar (ECTFE) coated', 'Epoxy coated', 'FRP lined', 'Brick lined', 'Electropolished'];
  /** 'SS316L' / 'MS + PTFE LINED' (uppercase) or '' when no material is set. */
  function mocText(it) {
    const p = (it && it.props) || {};
    const m = str(p.material).trim(), l = str(p.lining).trim();
    const lin = l && !/^none$/i.test(l) ? l : '';
    return [m, lin].filter(Boolean).join(' + ').toUpperCase();
  }

  /** Floor index of a component (props.floor), or -1 when none is set. */
  function floorIndex(it, floors) {
    const raw = it && it.props ? it.props.floor : '';
    if (raw === '' || raw === null || raw === undefined) return -1;
    const i = Math.floor(num(raw, -1));
    return i >= 0 && i < floors.length ? i : -1;
  }
  /** Floors of a document's settings (or of the open document). */
  function floorsOf(settings) {
    if (!settings && PID.app && PID.app.doc) settings = PID.app.doc.settings;
    return normFloors(settings && settings.floors);
  }
  /** {index, name, elev} of the floor a component stands on (ground / first floor when none is set). */
  function floorOf(it, settings) {
    const floors = floorsOf(settings);
    const i = floorIndex(it, floors);
    if (i < 0) {
      // not set: the lowest floor at or above 0 m (the ground floor)
      let g = 0;
      floors.forEach((f, k) => { if (Math.abs(f.elev) < Math.abs(floors[g].elev)) g = k; });
      return { index: g, name: floors[g].name, elev: floors[g].elev, set: false };
    }
    return { index: i, name: floors[i].name, elev: floors[i].elev, set: true };
  }

  function defaultDoc() {
    const now = Date.now();
    return {
      schema: SCHEMA,
      sheet: defaultSheet(),
      settings: defaultSettings(),
      items: [],
      customSymbols: {},
      meta: { createdAt: now, updatedAt: now },
    };
  }

  /* ================================================================================================================
   * Factories (plain objects; ids assigned here, the rest is completed by normalizeItem / doc.add)
   * ============================================================================================================== */

  function symbolDef(symbolId, doc) {
    if (doc && typeof doc.symbolDef === 'function') return doc.symbolDef(symbolId);
    return PID.Symbols.get(symbolId) || PID.Symbols.missing(symbolId);
  }

  /** Default props of a symbol: field defaults < def.defaults. */
  function defaultProps(def) {
    return PID.Symbols.mergedProps(def, {});
  }

  const Model = {
    SCHEMA,
    ITEM_TYPES,

    component(symbolId, x = 0, y = 0, overrides = {}) {
      const def = symbolDef(symbolId);
      const o = overrides || {};
      const item = {
        id: PID.uid('c'), type: 'component', symbol: symbolId, x: num(x), y: num(y), rot: 0, flipX: false, flipY: false, scale: 1,
        tag: '', desc: '', showTag: def.showTag !== undefined ? !!def.showTag : true, showDesc: false,
        labelPos: def.labelPos || 'bottom', labelDx: 0, labelDy: 0, color: null, locked: false,
        props: Object.assign(defaultProps(def), PID.clone(o.props) || {}),
      };
      for (const k in o) if (k !== 'props') item[k] = PID.clone(o[k]);
      return item;
    },

    pipe(points, lineType, overrides = {}) {
      const lt = lineType && PID.LineTypes[lineType] ? lineType : 'process';
      const o = overrides || {};
      const item = {
        id: PID.uid('p'), type: 'pipe', lineType: lt,
        points: (points || []).map(p => [num(Array.isArray(p) ? p[0] : p.x), num(Array.isArray(p) ? p[1] : p.y)]),
        from: null, to: null,
        arrow: PID.LineTypes.get(lt).group === 'signal' ? 'none' : 'end',
        lineNo: '', showLabel: true, labelPos: null, color: null, width: null, locked: false,
        props: Object.assign({ size: '', spec: '', fluid: '', insulation: '' }, PID.clone(o.props) || {}),
      };
      for (const k in o) if (k !== 'props') item[k] = PID.clone(o[k]);
      return item;
    },

    text(x = 0, y = 0, text = 'TEXT', overrides = {}) {
      return Object.assign({
        id: PID.uid('t'), type: 'text', x: num(x), y: num(y), text: str(text, 'TEXT'), size: 12, bold: false, italic: false,
        anchor: 'start', rot: 0, color: null, box: false, locked: false,
      }, PID.clone(overrides) || {});
    },

    shape(kind = 'rect', x = 0, y = 0, w = 100, h = 60, overrides = {}) {
      return Object.assign({
        id: PID.uid('s'), type: 'shape', shape: ['rect', 'ellipse', 'line'].indexOf(kind) >= 0 ? kind : 'rect',
        x: num(x), y: num(y), w: num(w, 100), h: num(h, 60), dash: 'dashdot', sw: 1, fill: null, color: null, label: '', locked: false,
      }, PID.clone(overrides) || {});
    },

    block(kind = 'note', x = 0, y = 0, overrides = {}) {
      const isTable = kind === 'equipmentTable';
      return Object.assign({
        id: PID.uid('b'), type: 'block', kind: isTable ? 'equipmentTable' : (kind || 'note'), x: num(x), y: num(y),
        w: isTable ? null : 260, title: isTable ? 'EQUIPMENT LIST' : 'NOTES', text: '', props: {}, locked: false,
      }, PID.clone(overrides) || {});
    },

    SCHEMA,
    MIGRATIONS,
    schemaOf,
    defaultDoc,
    defaultSheet,
    defaultSettings,
    migrate,
    inspect,
    normalizeItem,
    itemBBox,
    instrumentTag,
  };

  /* ================================================================================================================
   * Normalisation & migration
   * ============================================================================================================== */

  /** Instrument tag from function letters + loop number: 'FIC' + '101' -> 'FIC-101'. */
  function instrumentTag(fn, loop) {
    fn = str(fn).trim(); loop = str(loop).trim();
    return fn && loop ? `${fn}-${loop}` : (fn || loop);
  }

  /** Complete an item in place with all required fields (no id/tag assignment beyond a missing id). Returns the item
   *  or null when it cannot be repaired (unknown type, pipe with < 2 points). */
  function normalizeItem(it, doc) {
    if (!isObj(it) || ITEM_TYPES.indexOf(it.type) < 0) return null;
    if (!it.id || typeof it.id !== 'string') it.id = PID.uid(ID_PREFIX[it.type]);
    it.locked = bool(it.locked);
    if (!it.layer || typeof it.layer !== 'string') delete it.layer; // js/layers-lib.js: absent = automatic discipline layer
    if (it.color === undefined || it.color === '') it.color = null;
    switch (it.type) {
      case 'component': {
        it.symbol = str(it.symbol);
        const def = symbolDef(it.symbol, doc);
        it.x = num(it.x); it.y = num(it.y); it.rot = num(it.rot); it.scale = num(it.scale, 1) || 1;
        it.flipX = bool(it.flipX); it.flipY = bool(it.flipY);
        it.tag = str(it.tag); it.desc = str(it.desc);
        it.showTag = bool(it.showTag, def.showTag !== undefined ? !!def.showTag : true);
        it.showDesc = bool(it.showDesc);
        it.labelPos = LABEL_POS.indexOf(it.labelPos) >= 0 ? it.labelPos : (def.labelPos || 'bottom');
        it.labelDx = num(it.labelDx); it.labelDy = num(it.labelDy);
        it.props = Object.assign(defaultProps(def), isObj(it.props) ? it.props : {});
        // extra / sized nozzles (see Symbols.nozzleShapes)
        if (Array.isArray(it.nozzles)) {
          // header (manifold) on a nozzle: several flanged branches
          const header = n => {
            const h = isObj(n.header) && Array.isArray(n.header.branches) ? n.header : null;
            const br = h ? h.branches.filter(b => isObj(b) && b.id).map(b => ({ id: str(b.id), size: str(b.size), flange: b.flange !== false })) : [];
            return br.length ? { header: Object.assign({ height: PID.clamp(num(h.height, 10), 6, 300), spacing: PID.clamp(num(h.spacing, 20), 8, 60), branches: br },
              h.side === 'left' || h.side === 'right' ? { side: h.side } : {},
              isObj(h.end) && h.end.id ? { end: { id: str(h.end.id), size: str(h.end.size), flange: h.end.flange !== false } } : {}) } : {};
          };
          it.nozzles = it.nozzles.filter(n => isObj(n) && n.id).map(n => n.port
            ? Object.assign({ id: str(n.id), port: str(n.port), size: str(n.size), flange: n.flange !== false }, header(n))
            : Object.assign({ id: str(n.id), x: num(n.x), y: num(n.y), dir: ['N', 'E', 'S', 'W'].indexOf(n.dir) >= 0 ? n.dir : 'N', size: str(n.size), flange: n.flange !== false },
              num(n.len) > 0 ? { len: num(n.len) } : {}, header(n)));
          if (!it.nozzles.length) delete it.nozzles;
        } else delete it.nozzles;
        break;
      }
      case 'pipe': {
        if (!Array.isArray(it.points)) return null;
        it.points = it.points.filter(p => p && (Array.isArray(p) || isObj(p)))
          .map(p => [num(Array.isArray(p) ? p[0] : p.x), num(Array.isArray(p) ? p[1] : p.y)]);
        if (it.points.length < 2) return null;
        it.lineType = it.lineType && PID.LineTypes[it.lineType] ? it.lineType : 'process';
        const end = e => (isObj(e) && e.item ? { item: String(e.item), port: str(e.port) } : null);
        it.from = end(it.from); it.to = end(it.to);
        if (ARROWS.indexOf(it.arrow) < 0) it.arrow = it.arrow === undefined && PID.LineTypes.get(it.lineType).group === 'process' ? 'end' : 'none';
        it.lineNo = str(it.lineNo);
        it.showLabel = bool(it.showLabel, true);
        it.labelPos = it.labelPos === null || it.labelPos === undefined || it.labelPos === '' ? null : PID.clamp(num(it.labelPos, 0.5), 0, 1);
        it.width = it.width === null || it.width === undefined || it.width === '' || !(+it.width > 0) ? null : +it.width;
        it.props = Object.assign({ size: '', spec: '', fluid: '', insulation: '' }, isObj(it.props) ? it.props : {});
        if (PID.LineDataLib) PID.LineDataLib.normalize(it.props); // '10 barg' -> 10
        break;
      }
      case 'text':
        it.x = num(it.x); it.y = num(it.y); it.text = str(it.text); it.size = num(it.size, 12) || 12;
        it.bold = bool(it.bold); it.italic = bool(it.italic);
        it.anchor = ['start', 'middle', 'end'].indexOf(it.anchor) >= 0 ? it.anchor : 'start';
        it.rot = num(it.rot); it.box = bool(it.box);
        break;
      case 'shape':
        it.shape = ['rect', 'ellipse', 'line'].indexOf(it.shape) >= 0 ? it.shape : 'rect';
        it.x = num(it.x); it.y = num(it.y); it.w = num(it.w, 100); it.h = num(it.h, 60);
        it.dash = it.dash === undefined || it.dash === null ? 'dashdot' : String(it.dash);
        it.sw = num(it.sw, 1) || 1;
        if (it.fill === undefined || it.fill === '') it.fill = null;
        it.label = str(it.label);
        break;
      case 'block':
        it.kind = str(it.kind, 'note') || 'note';
        it.x = num(it.x); it.y = num(it.y);
        it.w = it.w === null || it.w === undefined || it.w === '' ? null : num(it.w, null);
        it.title = str(it.title); it.text = str(it.text);
        it.props = isObj(it.props) ? it.props : {};
        break;
      default: break;
    }
    return it;
  }

  /** Bring any (older or partial) document JSON up to the current schema. Returns a new, complete object. */
  function migrate(json) {
    let src = json;
    if (typeof src === 'string') { try { src = JSON.parse(src); } catch (e) { src = null; } }
    src = isObj(src) ? PID.clone(src) : {};
    // a wrapped project/version record { doc: {...} }
    if (!Array.isArray(src.items) && isObj(src.doc) && Array.isArray(src.doc.items)) src = src.doc;
    const from = schemaOf(src);
    for (let v = from; v < SCHEMA; v++) {
      if (typeof MIGRATIONS[v] !== 'function') throw new Error(`[PID.Model] no migration from schema ${v} to ${v + 1}`);
      MIGRATIONS[v](src);
    }
    const base = defaultDoc();
    const out = {
      schema: SCHEMA,
      sheet: Object.assign(base.sheet, isObj(src.sheet) ? src.sheet : {}),
      settings: Object.assign(base.settings, isObj(src.settings) ? src.settings : {}),
      items: [],
      customSymbols: isObj(src.customSymbols) ? src.customSymbols : {},
      meta: Object.assign(base.meta, isObj(src.meta) ? src.meta : {}),
    };
    // keep unknown top-level keys (forward compatibility)
    for (const k in src) if (!(k in out)) out[k] = src[k];
    // a drawing from a newer version of the app: open it as well as we can, and remember that it was newer
    if (from > SCHEMA) out.meta.newerSchema = from; else delete out.meta.newerSchema;

    const sh = out.sheet;
    sh.titleBlock = Object.assign(defaultSheet().titleBlock, isObj(src.sheet && src.sheet.titleBlock) ? src.sheet.titleBlock : {});
    if (sh.tbTemplate !== undefined) { // js/titleblock-lib.js
      const t = PID.TitleBlockLib ? PID.TitleBlockLib.normalize(sh.tbTemplate) : sh.tbTemplate;
      if (t) sh.tbTemplate = t; else delete sh.tbTemplate;
    }
    if (!Array.isArray(sh.revisions)) sh.revisions = [];
    if (!Array.isArray(sh.abbreviations)) sh.abbreviations = defaultSheet().abbreviations;
    if (!Array.isArray(sh.notes)) sh.notes = typeof sh.notes === 'string' ? sh.notes.split('\n').filter(Boolean) : [];
    if (sh.orientation !== 'portrait') sh.orientation = 'landscape';
    const dims = PID.SheetSizes.dims(sh.size, sh.orientation);
    if (dims) { sh.width = dims[0]; sh.height = dims[1]; } else {
      sh.size = 'Custom';
      sh.width = Math.max(100, num(sh.width, 1587));
      sh.height = Math.max(100, num(sh.height, 1123));
    }
    const st = out.settings;
    st.gridSize = num(st.gridSize, 10) > 0 ? num(st.gridSize, 10) : 10;
    st.tagStart = Math.max(0, Math.floor(num(st.tagStart, 101)));
    if (['arc', 'gap', 'none'].indexOf(st.lineJumps) < 0) st.lineJumps = st.lineJumps === false ? 'none' : 'arc';
    if (!PID.LineTypes[st.defaultLineType]) st.defaultLineType = 'process';
    st.floors = normFloors(st.floors);

    const ids = new Set();
    const ctx = { symbolDef: id => PID.Symbols.get(id) || embeddedDef(out.customSymbols, id) || PID.Symbols.missing(id) };
    for (const raw of Array.isArray(src.items) ? src.items : []) {
      const it = normalizeItem(raw, ctx);
      if (!it) continue;
      if (ids.has(it.id)) it.id = PID.uid(ID_PREFIX[it.type]);
      ids.add(it.id);
      if (it.type === 'component') {
        const def = ctx.symbolDef(it.symbol);
        if (def && def.instrument) it.tag = instrumentTag(it.props.fn, it.props.loop) || it.tag;
      }
      out.items.push(it);
    }
    // drop pipe connections to items that do not exist
    for (const it of out.items) {
      if (it.type !== 'pipe') continue;
      if (it.from && !ids.has(it.from.item)) it.from = null;
      if (it.to && !ids.has(it.to.item)) it.to = null;
    }
    migrateSheets(out);
    // feature modules normalise their own data (e.g. js/procdata.js: pipe/component props.proc)
    for (const hook of Model.migrateHooks || []) { try { hook(out); } catch (e) { console.error('[PID.Model] migrate hook', e); } }
    return out;
  }

  /** Schema number a document JSON claims (documents without one are schema 1). */
  function schemaOf(json) {
    const n = isObj(json) ? Math.floor(num(json.schema, 1)) : 1;
    return n >= 1 ? n : 1;
  }

  /** What normalizeItem() can keep. */
  const readable = it => isObj(it) && ITEM_TYPES.indexOf(it.type) >= 0 && (it.type !== 'pipe' || (Array.isArray(it.points) && it.points.filter(p => Array.isArray(p) || isObj(p)).length > 1));

  /** Can a stored drawing be read in full? migrate() makes the best of anything: a damaged drawing would open as an emptier
   *  one, and the next autosave would write that over what is left of it. `count` = the items its open sheet had when it was
   *  stored (Store.docStats), when known. -> {ok, broken, items, lost, problems: [text]}; broken = more is wrong than single
   *  items, items = how many can be read, lost = how many cannot. */
  function inspect(json, count) {
    let src = json;
    if (typeof src === 'string') { try { src = JSON.parse(src); } catch (e) { src = null; } }
    if (!isObj(src)) return { ok: false, broken: true, items: 0, lost: num(count), problems: ['there is no drawing in it'] };
    if (!Array.isArray(src.items) && isObj(src.doc) && Array.isArray(src.doc.items)) src = src.doc; // a wrapped record, as in migrate()
    const problems = [], list = isObj(src.sheets) && Array.isArray(src.sheets.list) ? src.sheets.list : null;
    if (src.sheets !== undefined && src.sheets !== null && !list) problems.push('its list of sheets is missing');
    const open = list && (list.find(e => isObj(e) && e.id === src.sheets.active) || list.find(e => isObj(e) && !e.items));
    const pages = [{ name: list && list.length > 1 ? `sheet "${(open && open.name) || 1}"` : 'the sheet', sheet: src.sheet, items: src.items, count: num(count) }];
    for (const [i, e] of (list || []).entries()) {
      if (!isObj(e)) problems.push(`sheet ${i + 1} is missing`);
      else if (e !== open) pages.push({ name: `sheet "${e.name || i + 1}"`, sheet: e.sheet, items: e.items, count: 0 });
    }
    for (const p of pages) if (!isObj(p.sheet) || !Array.isArray(p.items)) problems.push(`the ${isObj(p.sheet) ? 'items' : Array.isArray(p.items) ? 'format and title block' : 'contents'} of ${p.name} are missing`);
    const broken = problems.length > 0;
    let items = 0, lost = 0;
    for (const p of pages) {
      const all = Array.isArray(p.items) ? p.items : [], good = all.filter(readable).length;
      items += good;
      lost += Math.max(all.length, p.count) - good;
    }
    if (lost) problems.push(`${lost} of ${items + lost} items cannot be read`);
    return { ok: !problems.length, broken, items, lost, problems };
  }

  /** Multi-sheet projects (js/sheets.js): doc.data.sheets = {v, active, list:[{id, name, sheet, items}]}. The active
   *  sheet lives in data.sheet / data.items (its list entry holds null); other entries keep their own sheet + items.
   *  Absent = a single-sheet drawing (all older documents). Repairs a damaged structure or drops it. */
  function migrateSheets(out) {
    const s = out.sheets;
    if (s === undefined) return;
    if (!isObj(s) || !Array.isArray(s.list)) { delete out.sheets; return; }
    const seen = new Set();
    s.list = s.list.filter(isObj).map((e, i) => {
      let id = str(e.id);
      if (!id || seen.has(id)) id = PID.uid('sh');
      seen.add(id);
      return Object.assign({}, e, { id, name: str(e.name, `Sheet ${i + 1}`) || `Sheet ${i + 1}`,
        sheet: isObj(e.sheet) ? e.sheet : null, items: Array.isArray(e.items) ? e.items : null });
    });
    const act = s.list.find(e => e.id === s.active) || s.list.find(e => !e.items) || s.list[0];
    if (!act) { delete out.sheets; return; }
    s.v = 1;
    s.active = act.id;
    act.sheet = null; act.items = null;
    for (const e of s.list) {
      if (e === act) continue;
      if (!e.sheet) e.sheet = defaultSheet();
      e.items = (e.items || []).filter(readable); // as on the open sheet; the rest is put right when it is opened
    }
  }

  // Numeric fields per item type. Values typed into form fields arrive as strings; they are stored as numbers.
  const NUM_KEYS = {
    component: ['x', 'y', 'rot', 'scale', 'labelDx', 'labelDy'],
    pipe: [],
    text: ['x', 'y', 'size', 'rot'],
    shape: ['x', 'y', 'w', 'h', 'sw'],
    block: ['x', 'y'],
  };
  const NULLABLE_NUM_KEYS = { pipe: ['width', 'labelPos'], block: ['w'] }; // '' / null -> null
  const isNumStr = v => typeof v === 'string' && v.trim() !== '' && isFinite(+v);

  /** Coerce numeric-string values of a patch in place (x: '130' -> 130, pipe width: '' -> null). */
  function coercePatch(type, p) {
    for (const k of NUM_KEYS[type] || []) if (k in p && isNumStr(p[k])) p[k] = +p[k];
    for (const k of NULLABLE_NUM_KEYS[type] || []) {
      if (!(k in p)) continue;
      if (p[k] === '' || p[k] === undefined) p[k] = null;
      else if (isNumStr(p[k])) p[k] = +p[k];
    }
    return p;
  }

  const embeddedCache = new WeakMap();
  /** Normalised definition of a custom symbol embedded in a document's customSymbols map. */
  function embeddedDef(map, id) {
    if (!isObj(map) || !isObj(map[id])) return null;
    let cache = embeddedCache.get(map);
    if (!cache) embeddedCache.set(map, (cache = new Map()));
    const raw = map[id];
    let hit = cache.get(id);
    if (!hit || hit.raw !== raw) {
      hit = { raw, def: PID.Symbols.normalize(Object.assign({}, raw, { id, custom: true, category: raw.category || 'My Components' })) };
      cache.set(id, hit);
    }
    return hit.def;
  }

  /* ================================================================================================================
   * Bounding boxes without the DOM (approximate; labels included for components and texts)
   * ============================================================================================================== */

  /** Text block metrics for a text item: {lines, size, lineHeight, width, height, x, y} (unrotated box). */
  function textBox(it) {
    const size = num(it.size, 12) || 12;
    const lines = str(it.text).split('\n');
    const lh = size * 1.25;
    const w = Math.max(size * 0.3, ...lines.map(l => PID.textWidth(l, size, it.bold)));
    const h = lines.length * lh;
    const x = it.anchor === 'middle' ? it.x - w / 2 : it.anchor === 'end' ? it.x - w : it.x;
    return { lines, size, lineHeight: lh, width: w, height: h, x, y: it.y };
  }
  Model.textBox = textBox;

  /** Label metrics of a component: {lines, size, lineHeight, x, y, anchor, box} or null when no label is shown. */
  function componentLabel(it, def) {
    const lines = [];
    if (it.showTag !== false && it.tag) lines.push(String(it.tag));
    if (it.showDesc && it.desc) String(it.desc).split('\n').forEach(l => lines.push(l));
    // capacity line for vessels / reactors / filters / tanks (props.capacity set)
    if (it.showCapacity !== false) {
      const cap = capacityOf(it);
      if (cap !== null) lines.push(`CAP. ${fmtCapacity(cap)}`);
    }
    // material of construction line (opt-in per item)
    if (it.showMoc) {
      const moc = mocText(it);
      if (moc) lines.push(`MOC: ${moc}`);
    }
    // floor / elevation line for equipment placed on a floor (props.floor set)
    if (it.showFloor !== false && it.props && it.props.floor !== undefined && it.props.floor !== '' && it.props.floor !== null) {
      const f = floorOf(it);
      if (f.set) lines.push(`${f.name.toUpperCase()} ${fmtElev(f.elev)}`);
    }
    if (!lines.length) return null;
    def = def || symbolDef(it.symbol);
    const b = PID.Symbols.bboxWorld(it, def);
    const size = 10, lh = 12, gap = 4;
    const n = lines.length, blockH = n * lh;
    let pos = LABEL_POS.indexOf(it.labelPos) >= 0 ? it.labelPos : 'bottom';
    // In-line items turned onto a vertical line: 'bottom'/'top' would sit on the pipe. They mean "below/above the
    // pipe" in the symbol's own frame, so they move beside the line (bottom stays opposite an actuator).
    if (def && def.inline && (pos === 'bottom' || pos === 'top')) {
      const r = ((num(it.rot) % 360) + 360) % 360;
      if (Math.abs(r - 90) < 1 || Math.abs(r - 270) < 1) {
        const s = (r < 180 ? 1 : -1) * (it.flipY ? -1 : 1) * (pos === 'bottom' ? 1 : -1);
        pos = s > 0 ? 'left' : 'right';
      }
    }
    let x, top, anchor;
    if (pos === 'top') { x = b.x + b.w / 2; top = b.y - gap - blockH; anchor = 'middle'; }
    else if (pos === 'left') { x = b.x - gap - 2; top = b.y + b.h / 2 - blockH / 2; anchor = 'end'; }
    else if (pos === 'right') { x = b.x + b.w + gap + 2; top = b.y + b.h / 2 - blockH / 2; anchor = 'start'; }
    else { x = b.x + b.w / 2; top = b.y + b.h + gap; anchor = 'middle'; }
    x += num(it.labelDx); top += num(it.labelDy);
    const w = Math.max(...lines.map(l => PID.textWidth(l, size)));
    const bx = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    return { lines, size, lineHeight: lh, x, y: top, anchor, box: { x: bx, y: top, w, h: blockH } };
  }
  Model.componentLabel = componentLabel;
  Model.defaultFloors = defaultFloors;
  Model.normFloors = normFloors;
  Model.fmtElev = fmtElev;
  Model.floorsOf = floorsOf;
  Model.floorOf = floorOf;
  Model.capacityOf = capacityOf;
  Model.MOC_OPTIONS = MOC_OPTIONS;
  Model.LINING_OPTIONS = LINING_OPTIONS;
  Model.mocText = mocText;
  Model.fmtCapacity = fmtCapacity;

  /** Approximate world bbox of an item {x,y,w,h}. opts.label=false excludes component labels. */
  function itemBBox(it, doc, opts = {}) {
    if (!it) return null;
    const G = PID.Geom;
    switch (it.type) {
      case 'component': {
        const def = symbolDef(it.symbol, doc);
        let b = PID.Symbols.bboxWorld(it, def);
        if (opts.label !== false) { const L = componentLabel(it, def); if (L) b = G.unionBox(b, L.box); }
        return b;
      }
      case 'pipe': {
        const lt = PID.LineTypes.get(it.lineType);
        const w = (+it.width || lt.width) / 2 + (lt.deco ? 4 : 0);
        return G.expandBox(G.bboxOfPoints(it.points || []), w);
      }
      case 'text': {
        const t = textBox(it);
        let b = { x: t.x, y: t.y, w: t.width, h: t.height };
        if (it.box) b = G.expandBox(b, 4);
        if (num(it.rot)) b = G.transformBox(b, G.rotate(num(it.rot), it.x, it.y));
        return b;
      }
      case 'shape': {
        const b = G.bboxOfPoints([[it.x, it.y], [it.x + it.w, it.y + it.h]]);
        return G.expandBox(b, (+it.sw || 1) / 2);
      }
      case 'block': {
        const el = PID.Render && PID.Render.elementFor && PID.Render.elementFor(it.id);
        if (el && el.isConnected && typeof el.getBBox === 'function') {
          try { const r = el.getBBox(); if (r.width || r.height) return { x: r.x, y: r.y, w: r.width, h: r.height }; } catch (e) { /* not rendered */ }
        }
        return { x: it.x, y: it.y, w: +it.w || 260, h: 120 };
      }
      default: return null;
    }
  }

  /* ================================================================================================================
   * Doc
   * ============================================================================================================== */

  class Doc extends PID.Emitter {
    /** new PID.Doc(json?, {silent?: bool, bus?: bool}) — never emits from the constructor. */
    constructor(json, opts = {}) {
      super();
      this._silent = !!(opts && opts.silent);
      this._busForced = !!(opts && opts.bus);
      this._index = new Map();
      this.dirty = false;
      this.rev = 0; // increments on every mutation (cheap change detection for caches)
      this.fresh = new Set(); // ids added since the last commit: a layer lock does not hold them yet (js/layers-lib.js)
      this._setData(migrate(json === undefined || json === null ? defaultDoc() : json));
    }

    /* ---------------- accessors ---------------- */
    get items() { return this.data.items; }
    get sheet() { return this.data.sheet; }
    get settings() { return this.data.settings; }
    get silent() { return this._silent; }

    get(id) { return this._index.get(id); }
    has(id) { return this._index.has(id); }
    components() { return this.data.items.filter(i => i.type === 'component'); }
    pipes() { return this.data.items.filter(i => i.type === 'pipe'); }
    byType(t) { return this.data.items.filter(i => i.type === t); }
    indexOf(id) { const it = this._index.get(id); return it ? this.data.items.indexOf(it) : -1; }
    /** Symbol definition for a component item or symbol id: registry, else the embedded custom def, else placeholder. */
    symbolDef(itemOrId) {
      const id = typeof itemOrId === 'string' ? itemOrId : itemOrId && itemOrId.symbol;
      return PID.Symbols.get(id) || embeddedDef(this.data.customSymbols, id) || PID.Symbols.missing(id);
    }

    /* ---------------- mutations ---------------- */

    /** Add one item or an array. Fills defaults, assigns ids (a new id when the id is taken), auto-tags.
     *  Items added together keep their connections: when a batch item gets a new id (e.g. pasted copies), pipe
     *  from/to in the same batch that referenced its old id are remapped to the new one. Pipe ends that reference
     *  neither a batch item nor an existing item are set to null. opts.index = insert position (z-order). */
    add(itemOrItems, opts = {}) {
      const many = Array.isArray(itemOrItems);
      const list = (many ? itemOrItems : [itemOrItems]).filter(Boolean);
      const prepared = [];
      const remap = new Map(); // id as given -> final id, for items of this batch
      const taken = new Set();
      for (const raw of list) {
        const given = isObj(raw) && raw.id ? String(raw.id) : null;
        const it = normalizeItem(PID.clone(raw), this);
        if (!it) { console.warn('[PID.Doc] add: invalid item ignored', raw); continue; }
        if (this._index.has(it.id) || taken.has(it.id)) it.id = PID.uid(ID_PREFIX[it.type]);
        taken.add(it.id);
        if (given && !remap.has(given)) remap.set(given, it.id);
        prepared.push(it);
      }
      for (const it of prepared) {
        if (it.type !== 'pipe') continue;
        for (const end of ['from', 'to']) {
          const e = it[end];
          if (!e) continue;
          if (remap.has(e.item)) e.item = remap.get(e.item);
          else if (!this._index.has(e.item)) it[end] = null;
        }
      }
      const added = [];
      let at = opts && Number.isInteger(opts.index) ? PID.clamp(opts.index, 0, this.data.items.length) : null;
      for (const it of prepared) {
        if (it.type === 'component') this._autoTag(it);
        if (at === null) this.data.items.push(it);
        else this.data.items.splice(at++, 0, it);
        this._index.set(it.id, it);
        this.fresh.add(it.id);
        added.push(it);
      }
      if (added.length) this._changed({ kind: 'add', ids: added.map(i => i.id) });
      return many ? added : (added[0] || null);
    }

    /** Add items that are new in the drawing: they go on the layer chosen under "New items go on" (js/layers-lib.js).
     *  add() alone is for copies, for the pieces of a line that is cut and for whole drawings. */
    addNew(itemOrItems) {
      for (const it of [].concat(itemOrItems)) if (it) PID.LayerLib.onActive(it, this);
      return this.add(itemOrItems);
    }

    /** Shallow-merge `patch` into an item (patch.props merged into props). Instrument tags are re-derived. */
    update(id, patch) {
      const changed = this._applyPatch(id, patch);
      if (changed) this._changed({ kind: 'update', ids: [changed.item.id], keys: changed.keys });
      return this._index.get(typeof id === 'object' && id ? id.id : id) || null;
    }

    /** Several updates, one 'change' event. */
    updateMany(list) {
      const ids = [], keys = new Set();
      for (const u of list || []) {
        if (!u) continue;
        const r = this._applyPatch(u.id, u.patch);
        if (r) { if (ids.indexOf(r.item.id) < 0) ids.push(r.item.id); r.keys.forEach(k => keys.add(k)); }
      }
      if (ids.length) this._changed({ kind: 'update', ids, keys: Array.from(keys) });
      return ids.map(id => this._index.get(id));
    }

    /** Remove items by id(s). Pipes that referenced removed items get their from/to set to null ('update' event). */
    remove(ids) {
      const list = (Array.isArray(ids) ? ids : [ids]).map(x => (x && typeof x === 'object' ? x.id : x)).filter(id => this._index.has(id));
      if (!list.length) return [];
      const gone = new Set(list);
      const items = this.data.items; // mutate in place: references to doc.items stay valid
      for (let i = items.length - 1; i >= 0; i--) if (gone.has(items[i].id)) items.splice(i, 1);
      list.forEach(id => this._index.delete(id));
      const detached = [];
      for (const p of this.data.items) {
        if (p.type !== 'pipe') continue;
        let hit = false;
        if (p.from && gone.has(p.from.item)) { p.from = null; hit = true; }
        if (p.to && gone.has(p.to.item)) { p.to = null; hit = true; }
        if (hit) detached.push(p.id);
      }
      this._changed({ kind: 'remove', ids: list });
      if (detached.length) this._changed({ kind: 'update', ids: detached, keys: ['from', 'to'] });
      return list;
    }

    /** Change z-order: 'front' | 'back' | 'forward' | 'backward'. */
    reorder(ids, mode = 'front') {
      const set = new Set((Array.isArray(ids) ? ids : [ids]).filter(id => this._index.has(id)));
      if (!set.size) return false;
      const items = this.data.items;
      const before = items.map(i => i.id).join('|');
      let next;
      if (mode === 'front' || mode === 'back') {
        const sel = items.filter(i => set.has(i.id)), rest = items.filter(i => !set.has(i.id));
        next = mode === 'front' ? rest.concat(sel) : sel.concat(rest);
      } else if (mode === 'forward') {
        next = items.slice();
        for (let i = next.length - 2; i >= 0; i--) {
          if (set.has(next[i].id) && !set.has(next[i + 1].id)) { const t = next[i]; next[i] = next[i + 1]; next[i + 1] = t; }
        }
      } else if (mode === 'backward') {
        next = items.slice();
        for (let i = 1; i < next.length; i++) {
          if (set.has(next[i].id) && !set.has(next[i - 1].id)) { const t = next[i]; next[i] = next[i - 1]; next[i - 1] = t; }
        }
      } else return false;
      if (next.map(i => i.id).join('|') === before) return false;
      items.length = 0;
      for (const it of next) items.push(it);
      this._changed({ kind: 'reorder', ids: Array.from(set), mode });
      return true;
    }

    /** Patch sheet settings. titleBlock is deep-merged; width/height follow size + orientation (except size 'Custom'). */
    setSheet(patch) {
      if (!isObj(patch)) return this.sheet;
      const sh = this.data.sheet;
      const before = JSON.stringify(sh);
      const p = PID.clone(patch);
      const keys = Object.keys(p);
      if (isObj(p.titleBlock)) { sh.titleBlock = Object.assign({}, sh.titleBlock, p.titleBlock); delete p.titleBlock; }
      Object.assign(sh, p);
      if (sh.orientation !== 'portrait') sh.orientation = 'landscape';
      const dims = PID.SheetSizes.dims(sh.size, sh.orientation);
      if (dims) { sh.width = dims[0]; sh.height = dims[1]; } else {
        sh.size = 'Custom';
        sh.width = Math.max(100, num(sh.width, 1587));
        sh.height = Math.max(100, num(sh.height, 1123));
      }
      if (JSON.stringify(sh) !== before) this._changed({ kind: 'sheet', ids: [], keys });
      return sh;
    }

    setSettings(patch) {
      if (!isObj(patch)) return this.settings;
      const st = this.data.settings;
      const keys = Object.keys(patch).filter(k => !same(st[k], patch[k]));
      if (!keys.length) return st;
      keys.forEach(k => { st[k] = PID.clone(patch[k]); });
      this._changed({ kind: 'settings', ids: [], keys });
      return st;
    }

    /** Replace the whole document (open, undo/redo, restore). Registers embedded custom symbols. */
    load(json, reason = 'open') {
      const data = migrate(json);
      if (!this._silent && PID.Symbols && PID.Symbols.registerCustom) {
        for (const id in data.customSymbols) {
          if (!PID.Symbols.has(id) && isObj(data.customSymbols[id])) {
            try { PID.Symbols.registerCustom(Object.assign({}, data.customSymbols[id], { id })); } catch (e) { console.error('[PID.Doc] custom symbol', id, e); }
          }
        }
      }
      this._setData(data);
      this.dirty = false;
      this.fresh.clear();
      this.rev++;
      const e = { kind: 'reset', ids: [], reason };
      this.emit('change', e);
      if (this._forwarding()) {
        PID.bus.emit('doc:change', e);
        PID.bus.emit('doc:loaded', { reason });
      }
      return this;
    }

    /** A point to come back to inside a step: `const back = doc.mark()`, and `back()` when a try has failed. What the step
     *  changed before the mark is still to commit. load() alone would count it as recorded: the step would end without an
     *  undo entry and without autosave. */
    mark() {
      const json = this.toJSON(), fresh = Array.from(this.fresh), pending = this.dirty && this._signature() !== this._committedSig;
      return () => {
        const sig = this._committedSig;
        this.load(PID.clone(json), 'undo');
        fresh.forEach(id => this.fresh.add(id));
        if (pending) { this._committedSig = sig; this.dirty = true; }
      };
    }

    /** Deep clone of the document incl. definitions of the custom symbols used by components. */
    toJSON() {
      const out = PID.clone(this.data);
      const custom = {};
      // components of every sheet of a multi-sheet project (js/sheets.js) keep their custom symbol defs
      const others = isObj(this.data.sheets) && Array.isArray(this.data.sheets.list)
        ? [].concat(...this.data.sheets.list.map(e => (e && Array.isArray(e.items) ? e.items : []))) : [];
      for (const it of this.data.items.concat(others)) {
        if (!it || it.type !== 'component' || custom[it.symbol]) continue;
        const reg = PID.Symbols.get(it.symbol);
        if (reg && reg.custom) custom[it.symbol] = PID.clone(reg);
        else if (!reg && isObj(this.data.customSymbols[it.symbol])) custom[it.symbol] = PID.clone(this.data.customSymbols[it.symbol]);
      }
      out.customSymbols = custom;
      out.meta = Object.assign({}, out.meta, { updatedAt: Date.now() });
      return out;
    }

    /** Close the current user action: emits 'commit' {label} and returns true when the drawing (items, sheet,
     *  settings) differs from the state at the last commit / load. Changes that cancel out (move and move back)
     *  do not create a commit. */
    commit(label = 'Edit') {
      if (!this.dirty) return false;
      if (this._forwarding()) PID.bus.emit('doc:precommit', { label }); // last chance to add to this undo step (js/tags.js)
      this.dirty = false;
      this.fresh.clear();
      const sig = this._signature();
      if (sig === this._committedSig) return false;
      this._committedSig = sig;
      this.data.meta.updatedAt = Date.now();
      const e = { label: String(label || 'Edit') };
      this.emit('commit', e);
      if (this._forwarding()) PID.bus.emit('doc:commit', e);
      return true;
    }

    /* ---------------- queries ---------------- */

    connectedPipes(itemId) {
      return this.data.items.filter(p => p.type === 'pipe' && ((p.from && p.from.item === itemId) || (p.to && p.to.item === itemId)));
    }

    /** Items whose tags and loop numbers count as used (js/sheets.js adds the other sheets of the project). */
    tagItems() { return this.data.items; }

    /** Next free tag for a prefix under the project's tag rules (js/tags-lib.js): highest number + 1, at least
     *  settings.tagStart. 'P' -> 'P-102'. opts.skip: an item whose own tag does not count. */
    nextTag(prefix, opts) {
      const skip = opts && opts.skip;
      return PID.TagLib.nextTag(this.settings.tags, prefix, this.tagItems().filter(i => i && i.tag && !(skip && i.id === skip.id)).map(i => i.tag), this.settings.tagStart);
    }

    /** Next free instrument loop number (string), at least settings.tagStart. */
    nextLoop(opts) {
      const skip = opts && opts.skip;
      const loops = this.tagItems().filter(i => i && i.type === 'component' && !(skip && i.id === skip.id) && this.symbolDef(i).instrument)
        .map(i => i.props && i.props.loop);
      return PID.TagLib.nextLoop(this.settings.tags, loops, this.settings.tagStart);
    }

    /** First item whose tag equals `tag` (exact match preferred, then case-insensitive). */
    findByTag(tag) {
      const t = str(tag).trim();
      if (!t) return null;
      const items = this.data.items;
      return items.find(i => i.tag === t) || items.find(i => i.tag && String(i.tag).toLowerCase() === t.toLowerCase()) || null;
    }

    /** Approximate bbox of all items (null for an empty drawing). */
    bounds(opts) {
      let b = null;
      for (const it of this.data.items) b = PID.Geom.unionBox(b, itemBBox(it, this, opts));
      return b;
    }
    /** Approximate world bbox of one item (or id). */
    itemBounds(itemOrId, opts) {
      const it = typeof itemOrId === 'string' ? this.get(itemOrId) : itemOrId;
      return itemBBox(it, this, opts);
    }

    /* ---------------- internals ---------------- */

    _setData(data) {
      this.data = data;
      this._index = new Map();
      for (const it of data.items) this._index.set(it.id, it);
      this._committedSig = this._signature();
    }

    /** Serialised drawing state used to detect net changes between commits. */
    _signature() {
      const d = this.data;
      return JSON.stringify([d.items, d.sheet, d.settings, d.sheets]); // sheets: other sheets of the project
    }

    _forwarding() {
      return !this._silent && (this._busForced || (PID.app && PID.app.doc === this));
    }

    _changed(e) {
      this.dirty = true;
      this.rev++;
      this.emit('change', e);
      if (this._forwarding()) PID.bus.emit('doc:change', e);
    }

    _autoTag(it) {
      const def = this.symbolDef(it);
      if (def.instrument) {
        if (!str(it.props.loop).trim()) it.props.loop = this.nextLoop();
        it.tag = instrumentTag(it.props.fn, it.props.loop);
      } else if (def.tagPrefix && !str(it.tag).trim()) {
        it.tag = this.nextTag(def.tagPrefix);
      }
    }

    /** Apply a patch; returns {item, keys} when something changed, else null. */
    _applyPatch(id, patch) {
      const it = this._index.get(typeof id === 'object' && id ? id.id : id);
      if (!it || !isObj(patch)) return null;
      const p = PID.clone(patch);
      delete p.id; delete p.type;
      coercePatch(it.type, p);
      const keys = [];
      for (const k in p) {
        if (k === 'props') continue;
        if (!same(it[k], p[k])) { it[k] = p[k]; keys.push(k); }
      }
      if (!it.layer) delete it.layer;
      if (isObj(p.props)) {
        if (!isObj(it.props)) it.props = {};
        let pc = false;
        for (const k in p.props) if (!same(it.props[k], p.props[k])) { it.props[k] = p.props[k]; pc = true; }
        if (pc) keys.push('props');
      }
      if (it.type === 'component') {
        const def = this.symbolDef(it);
        if (keys.indexOf('symbol') >= 0) it.props = Object.assign(defaultProps(def), it.props);
        if (def.instrument) {
          // a typed tag 'FIC-102' is split into function letters + loop unless those were patched explicitly
          if (keys.indexOf('tag') >= 0 && !(isObj(p.props) && ('fn' in p.props || 'loop' in p.props))) {
            const m = /^\s*([A-Za-z]*)\s*-?\s*(.*?)\s*$/.exec(str(it.tag));
            if (m) { it.props.fn = m[1].toUpperCase(); it.props.loop = m[2]; if (keys.indexOf('props') < 0) keys.push('props'); }
          }
          const tag = instrumentTag(it.props.fn, it.props.loop);
          if (it.tag !== tag) { it.tag = tag; if (keys.indexOf('tag') < 0) keys.push('tag'); }
        }
      } else if (it.type === 'pipe' && keys.indexOf('points') >= 0) {
        it.points = (it.points || []).map(q => [num(Array.isArray(q) ? q[0] : q.x), num(Array.isArray(q) ? q[1] : q.y)]);
      }
      return keys.length ? { item: it, keys } : null;
    }
  }

  PID.Doc = Doc;
  PID.Model = Model;
})(window.PID);
