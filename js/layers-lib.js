/* P&ID Designer — layers-lib.js: PID.LayerLib (drawing layers; ROADMAP B4). Pure, loaded before model.js.
 * - Automatic discipline layers: every item belongs to one by what it is. User layers: an item is put on one by hand (item.layer).
 * - Rules live in doc.settings.layers = {v: 1, auto: {<id>: {visible, locked, print, color}}, list: [{id, name, visible, locked, print, color}]}.
 * - Printed / exported = visible and print. Anything that asks "may this item be edited?" calls PID.isLocked(item, doc).
 */
(function (PID) {
  'use strict';

  const AUTO = [
    { id: 'process', name: 'Process', desc: 'Equipment, valves, fittings, connectors and process lines' },
    { id: 'utility', name: 'Utility', desc: 'Utility and future lines and the valves and fittings on them' },
    { id: 'instrument', name: 'Instruments', desc: 'Instrument bubbles, sensors and signal lines (elements in the middle of a line stay with the line)' },
    { id: 'annotation', name: 'Annotation', desc: 'Free text, shapes, notes and tables' },
    { id: 'revision', name: 'Revision clouds', desc: 'Revision clouds and triangles', special: true },
    { id: 'underlay', name: 'Trace underlay', desc: 'The image under the sheet; never printed or exported', special: true },
  ];
  const AUTO_IDS = AUTO.map(a => a.id);
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const str = v => (v === null || v === undefined ? '' : String(v)).replace(/\s+/g, ' ').trim();
  const MAX = 60;
  const cleanName = v => str(Array.from(str(v)).slice(0, MAX).join(''));

  const flags = o => ({
    visible: !isObj(o) || o.visible !== false,
    locked: isObj(o) && o.locked === true,
    print: !isObj(o) || o.print !== false,
    color: isObj(o) && typeof o.color === 'string' && /^#[0-9a-f]{6}$/i.test(o.color) ? o.color.toLowerCase() : null,
  });

  const cache = new WeakMap(); // settings.layers object -> normalized rules (Doc.setSettings always stores a new object)
  const EMPTY = build(null);
  function build(raw) {
    const r = { v: 1, auto: {}, list: [] };
    const seen = new Set(AUTO_IDS), names = new Set(AUTO.map(a => a.name.toLowerCase()));
    for (const id of AUTO_IDS) r.auto[id] = flags(isObj(raw) && isObj(raw.auto) ? raw.auto[id] : null);
    for (const l of (isObj(raw) && Array.isArray(raw.list) ? raw.list : []).slice(0, 200)) {
      const id = isObj(l) ? str(l.id) : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name = uniqueName(cleanName(l.name) || 'Layer', names);
      names.add(name.toLowerCase());
      r.list.push(Object.assign({ id, name }, flags(l)));
    }
    return r;
  }
  function uniqueName(name, taken) {
    let n = name;
    for (let i = 2; taken.has(n.toLowerCase()); i++) n = `${str(name.slice(0, MAX - String(i).length - 1))} ${i}`;
    return n;
  }
  /** Complete rules of settings.layers (shared object: do not change it, clone first). */
  function normalize(raw) {
    if (!isObj(raw)) return EMPTY;
    let r = cache.get(raw);
    if (!r) cache.set(raw, r = build(raw));
    return r;
  }
  const rules = doc => normalize(doc && doc.settings && doc.settings.layers);

  /** All layers in panel order: automatic first, then the project's own. */
  function all(r) {
    return AUTO.map(a => Object.assign({ auto: true }, a, r.auto[a.id])).concat(r.list.map(l => Object.assign({ auto: false, desc: '' }, l)));
  }
  const find = (r, id) => (AUTO_IDS.includes(id) ? r.auto[id] : r.list.find(l => l.id === id)) || null;
  const assignable = (r, id) => id !== 'revision' && id !== 'underlay' && !!find(r, id);
  /** May new items go on this layer? They must stay visible and editable. */
  const takesNew = l => !!l && l.visible && !l.locked;

  const isUtility = p => p.lineType === 'utility' || p.lineType === 'future';
  function lineLayer(p) {
    const lt = PID.LineTypes && PID.LineTypes[p.lineType];
    return lt && lt.group === 'signal' ? 'instrument' : isUtility(p) ? 'utility' : 'process';
  }

  /** Discipline layer of an item. linesOf(id) gives the pipes connected to a component. */
  function autoLayer(it, doc, linesOf) {
    if (it.type === 'pipe') return lineLayer(it);
    if (it.type !== 'component') return 'annotation';
    const def = (doc && doc.symbolDef ? doc.symbolDef(it) : PID.Symbols && PID.Symbols.get(it.symbol)) || {};
    const lines = (linesOf ? linesOf(it.id) : doc && doc.connectedPipes ? doc.connectedPipes(it.id) : []).filter(p => lineLayer(p) !== 'instrument');
    // a flow element in the middle of a line stays with the line: hiding the instruments must not leave a gap in the pipe
    if ((def.instrument || def.category === 'Instruments' || def.category === 'Primary Elements') && lines.length < 2) return 'instrument';
    if (def.equipment) return 'process';
    // a valve or fitting whose lines are all utility lines belongs to the utility
    return lines.length && lines.every(isUtility) ? 'utility' : 'process';
  }
  /** Layer id of an item: the one it was put on (when that still exists), else its discipline layer. */
  function layerOf(it, doc, linesOf) {
    return it.layer && assignable(rules(doc), it.layer) ? it.layer : autoLayer(it, doc, linesOf);
  }

  function lineIndex(doc) {
    const m = new Map();
    const put = (e, p) => { if (e && e.item) { const a = m.get(e.item); if (a) a.push(p); else m.set(e.item, [p]); } };
    for (const p of doc.items) if (p.type === 'pipe') { put(p.from, p); put(p.to, p); }
    return id => m.get(id) || [];
  }
  /** Map item id -> layer id for a whole document. */
  function assignments(doc) {
    const linesOf = lineIndex(doc);
    return new Map(doc.items.map(it => [it.id, layerOf(it, doc, linesOf)]));
  }

  const plain = l => l.visible && !l.locked && l.print && !l.color;
  let lastStates = new WeakMap(); // Doc -> {rev, r, map}: the checks below ask item by item
  if (PID.bus) PID.bus.on('library:change', () => { lastStates = new WeakMap(); }); // a symbol of another category: another discipline
  /** Map item id -> its layer's {visible, locked, print, color}, or null while every layer is in its default state.
   *  Shared until the document changes: read only. */
  function states(doc) {
    if (!doc) return null;
    const r = rules(doc);
    if (r === EMPTY || (AUTO_IDS.every(id => plain(r.auto[id])) && r.list.every(plain))) return null;
    const rev = typeof doc.rev === 'number' ? doc.rev : null, last = rev === null ? null : lastStates.get(doc);
    if (last && last.rev === rev && last.r === r) return last.map;
    const map = new Map();
    for (const [id, layer] of assignments(doc)) map.set(id, find(r, layer));
    if (rev !== null) lastStates.set(doc, { rev, r, map });
    return map;
  }
  const isPrinted = l => l.visible && l.print;
  /** Number of items that are not printed because their layer is hidden or does not print. */
  function leftOut(doc) {
    const m = states(doc);
    return m ? doc.items.filter(it => !isPrinted(m.get(it.id))).length : 0;
  }
  /** The same for the revision clouds of the sheet. */
  function cloudsLeftOut(doc) {
    return doc.sheet.showRevClouds === false || isPrinted(rules(doc).auto.revision) ? 0 : (doc.sheet.revClouds || []).length;
  }

  function stateOf(it, doc) {
    const m = it ? states(doc) : null;
    if (!m) return null;
    return (doc.get && doc.get(it.id) === it && m.get(it.id)) || find(rules(doc), layerOf(it, doc));
  }
  function isHidden(it, doc) { const l = stateOf(it, doc); return !!l && !l.visible; }
  /** A lock protects what was there: items added since the last commit are free, so that a command can finish what it draws
   *  (a new bypass takes its valve). */
  function layerLocked(it, doc) {
    if (!it || (doc && doc.fresh && doc.fresh.has(it.id))) return false;
    const l = stateOf(it, doc);
    return !!l && l.locked;
  }

  /** Names of the discipline layers of some items, each once ("Automatic (…)" in Properties). */
  function autoNames(doc, items) {
    const linesOf = lineIndex(doc), ids = new Set(items.map(it => autoLayer(it, doc, linesOf)));
    return AUTO.filter(a => ids.has(a.id)).map(a => a.name);
  }
  function boundsWhere(doc, keep, opts) {
    const m = states(doc);
    if (!m) return doc.bounds(opts);
    return doc.items.reduce((b, it) => (keep(m.get(it.id)) ? PID.Geom.unionBox(b, doc.itemBounds(it, opts)) : b), null);
  }
  /** Bounds of what is on the screen, and of what is printed and exported (doc.bounds() counts every item); null: nothing. */
  const visibleBounds = (doc, opts) => boundsWhere(doc, l => l.visible, opts);
  const printedBounds = (doc, opts) => boundsWhere(doc, isPrinted, opts);

  /** New rules with one layer changed / added / removed (the input is not modified). */
  function patch(r, id, p) {
    const n = JSON.parse(JSON.stringify(r));
    const l = find(n, id);
    if (l) {
      const old = l.name;
      Object.assign(l, p);
      // a name that is taken: the renamed layer gets the number, not the layer that had the name first
      if (old !== undefined) l.name = p.name === undefined ? old : uniqueName(cleanName(p.name) || old, namesIn(n, id));
    }
    return build(n);
  }
  const namesIn = (r, except) => new Set(AUTO.concat(r.list.filter(l => l.id !== except)).map(l => l.name.toLowerCase()));
  function add(r, id, name) {
    const n = JSON.parse(JSON.stringify(r)), taken = namesIn(n);
    let i = 1;
    while (taken.has(`layer ${i}`)) i++;
    n.list.push({ id, name: name || `Layer ${i}` });
    return build(n);
  }
  function remove(r, id) {
    const n = JSON.parse(JSON.stringify(r));
    n.list = n.list.filter(l => l.id !== id);
    return build(n);
  }

  /** DXF layer names of the user layers (R12: A-Z 0-9 $ - _, at most 31 characters, unique): Map id -> name. */
  function dxfNames(r) {
    const out = new Map(), taken = new Set();
    for (const l of r.list) {
      const base = ('PID-U-' + l.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9$_-]+/g, '-').replace(/^-+|-+$/g, '')).slice(0, 31).replace(/-+$/, '');
      let n = base;
      for (let i = 2; taken.has(n); i++) n = `${base.slice(0, 31 - String(i).length - 1)}-${i}`;
      taken.add(n);
      out.set(l.id, n);
    }
    return out;
  }

  PID.LayerLib = {
    AUTO, normalize, rules, all, find, assignable, takesNew, autoLayer, layerOf, assignments, states, isPrinted, leftOut, cloudsLeftOut, isHidden, layerLocked,
    autoNames, visibleBounds, printedBounds, patch, add, remove, dxfNames,
    /** Layer that newly drawn items go on (set by js/layers.js); null = automatic. */
    active: null,
    /** Put a new item on the active layer, unless that layer is gone, hidden or locked. */
    onActive(it, doc) {
      if (this.active && takesNew(find(rules(doc), this.active))) it.layer = this.active;
      return it;
    },
  };

  /** May this item not be moved, reshaped or deleted? Its own lock or its layer's. */
  PID.isLocked = (it, doc) => !!it && (!!it.locked || layerLocked(it, doc || (PID.app && PID.app.doc)));
})(window.PID);
