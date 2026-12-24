/* P&ID Designer — visual version diff + revision clouds (PID.Diff).
 *
 * Compare any two states of the drawing as an overlay on the sheet:
 *   - From / To = the current drawing, any saved version or issued revision, or a project file (.pid.json);
 *   - added items are drawn green, removed items as red ghosts, changed items orange (pure moves / reroutes dashed),
 *     unchanged items are faded; a dock lists every change with its property changes (before -> after) per tag;
 *   - step through the changes (N / P, arrows, buttons) — each step zooms to the change and pulses it;
 *   - when To is not the current drawing it is rendered statically in place of the live sheet (read-only).
 * Revision clouds + delta triangles:
 *   - `sheet.revClouds = [{id, rev, x, y, w, h}]` (per sheet, part of the drawing: undo, versions, export, print),
 *     `sheet.showRevClouds` (false hides them); normalised by a PID.Model.migrateHooks entry;
 *   - drawn into the sheet layer (live: on 'sheet:render'; export / thumbnails: PID.Sheet.render is wrapped);
 *   - "Cloud these changes" (one commit) and "Issue revision with clouds…" (clouds + History.issueRevision in one
 *     undo step; the saved revision version contains the clouds).
 * Read-only editor tool 'diff' while comparing (drag = pan, click = inspect, double-click = edit the item).
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const UI = PID.UI;
  const bus = PID.bus;
  const G = PID.Geom;
  const LL = PID.LayerLib;
  const S = (tag, attrs, kids) => PID.svg(tag, attrs, kids);

  const COL = { added: '#16a34a', removed: '#dc2626', changed: '#ea7a0c', moved: '#d97706' };
  const PREF_KEY = 'pid.diff';
  const prefs = Object.assign({ fade: true, ghosts: true, show: { added: true, removed: true, changed: true, moved: true } }, readPrefs());
  function readPrefs() { try { const p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); return p && typeof p === 'object' ? p : {}; } catch (e) { return {}; } }
  function savePrefs() { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch (e) { /* storage unavailable */ } }

  const safe = (fn, fb) => { try { return fn(); } catch (e) { console.warn('[PID.Diff]', e); return fb; } };
  const doc = () => PID.app && PID.app.doc;
  const ed = () => PID.Editor;
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  if (UI && UI.registerIcon) {
    if (!UI.hasIcon('diff')) UI.registerIcon('diff', '<rect x="3" y="4" width="7.5" height="16" rx="1.5"/><rect x="13.5" y="4" width="7.5" height="16" rx="1.5"/><path d="M6.75 9v4M4.75 11h4M15.5 11h4"/>');
    if (!UI.hasIcon('cloud-rev')) UI.registerIcon('cloud-rev', '<path d="M5 17.5a3 3 0 0 1-.4-6 4 4 0 0 1 7.6-2.2A3.5 3.5 0 0 1 18.8 11a3.2 3.2 0 0 1 .2 6.5z"/><path d="M12 11.5l2.2 3.8H9.8z"/>');
  }

  /* ================================================================================================================
   * Sheet slices (multi-sheet projects: compare the sheet that is shown)
   * ============================================================================================================== */

  function sheetsOf(json) { const s = json && json.sheets; return isObj(s) && Array.isArray(s.list) ? s : null; }
  function currentSheetId() { const s = sheetsOf(doc() && doc().data); return s ? s.active : null; }
  function firstSheetId() { const s = sheetsOf(doc() && doc().data); return s && s.list[0] ? s.list[0].id : null; }

  /** One sheet of a document JSON as a plain single-sheet doc JSON ({missing:true} when the sheet did not exist). */
  function slice(json, sheetId) {
    const src = isObj(json) && !Array.isArray(json.items) && isObj(json.doc) ? json.doc : json;
    const out = Object.assign({}, src);
    delete out.sheets;
    const s = sheetsOf(src);
    if (!sheetId) return out;
    if (s) {
      if (sheetId === s.active) return out;
      const e = s.list.find(x => x.id === sheetId);
      if (e) { out.sheet = e.sheet || out.sheet; out.items = e.items || []; return out; }
      out.items = []; out.missing = true; return out;
    }
    // single-sheet state of a project that has several sheets now: it is the first sheet
    if (sheetId === firstSheetId()) return out;
    out.items = []; out.missing = true;
    return out;
  }

  /* ================================================================================================================
   * Diff (pure)
   * ============================================================================================================== */

  const GRAPHIC = new Set(['x', 'y', 'rot', 'flipX', 'flipY', 'scale', 'points', 'labelDx', 'labelDy', 'labelPos', 'w', 'h',
    'anchor', 'showTag', 'showDesc', 'showLabel', 'color', 'width', 'arrow', 'box', 'bold', 'italic', 'dash', 'sw', 'fill']);
  const IGNORE = new Set(['id', 'locked', 'layer', 'type']);
  const KEY_LABELS = {
    tag: 'Tag', desc: 'Description', symbol: 'Symbol', lineNo: 'Line no.', lineType: 'Line type', text: 'Text', label: 'Label',
    title: 'Title', kind: 'Kind', from: 'From', to: 'To', rot: 'Rotation', flipX: 'Mirror', flipY: 'Flip', scale: 'Scale',
    labelDx: 'Label offset', labelDy: 'Label offset', labelPos: 'Label position', showTag: 'Tag shown', showDesc: 'Description shown',
    showLabel: 'Label shown', color: 'Colour', width: 'Line width', arrow: 'Flow arrow', box: 'Box', bold: 'Bold', italic: 'Italic',
    size: 'Size', w: 'Size', h: 'Size', shape: 'Shape', dash: 'Dash', sw: 'Stroke', fill: 'Fill', anchor: 'Alignment',
  };
  const PIPE_PROPS = { size: 'Size', spec: 'Pipe spec', fluid: 'Fluid', insulation: 'Insulation', proc: 'Process data', service: 'Service', ...(PID.LineDataLib && PID.LineDataLib.LABELS) };

  function trunc(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function fmt(v) {
    if (v === undefined || v === null || v === '') return '—';
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
    if (typeof v === 'number') return String(Math.round(v * 100) / 100);
    if (Array.isArray(v) || isObj(v)) return trunc(JSON.stringify(v), 40);
    return trunc(String(v).replace(/\s*\n\s*/g, ' / '), 48);
  }
  const mm = v => Math.round(v / (PID.MM || 3.7795));

  function itemInfo(it, d) {
    switch (it.type) {
      case 'component': {
        const def = d.symbolDef(it);
        const cat = def.category || '';
        const icon = def.instrument ? 'instrument' : /Pump|Compress/.test(cat) ? 'pump' : def.equipment ? 'vessel' : /Valve|Relief/.test(cat) ? 'valve' : 'component';
        return { title: it.tag || def.name, sub: it.tag ? def.name : cat, icon };
      }
      case 'pipe': {
        const lt = PID.LineTypes[it.lineType];
        const ltn = lt ? lt.name : 'Line';
        return { title: it.lineNo || ltn, sub: it.lineNo ? ltn : (it.props && it.props.fluid) || 'Line', icon: 'pipe' };
      }
      case 'text': return { title: `“${trunc(String(it.text || '').split('\n')[0], 28)}”`, sub: 'Text', icon: 'text' };
      case 'shape': return { title: it.label || (it.shape ? it.shape[0].toUpperCase() + it.shape.slice(1) : 'Shape'), sub: 'Annotation', icon: it.shape === 'ellipse' ? 'ellipse' : it.shape === 'line' ? 'line' : 'rect' };
      case 'block': return { title: it.title || (it.kind === 'equipmentTable' ? 'Equipment table' : it.kind || 'Block'), sub: 'Block', icon: it.kind === 'note' ? 'note' : 'table' };
      default: return { title: it.id, sub: it.type, icon: 'component' };
    }
  }

  function endText(e, d) {
    if (!e || !e.item) return 'open end';
    const o = d.get(e.item);
    if (!o) return 'missing item';
    if (e.port === 'tee') return `tee on ${o.lineNo || 'line'}`;
    const name = o.type === 'component' ? (o.tag || d.symbolDef(o).name) : (o.lineNo || o.type);
    return `${name}.${e.port}`;
  }

  function boxOf(it, d) {
    let b = safe(() => d.itemBounds(it), null);
    if (!b) return null;
    if (it.type === 'pipe') b = G.expandBox(b, 4);
    return { x: b.x, y: b.y, w: Math.max(b.w, 6), h: Math.max(b.h, 6) };
  }

  /** Property-level comparison of two versions of one item -> [{key, label, before, after, graphic}] */
  function compareItems(a, b, A, B) {
    const out = [];
    const keys = new Set(Object.keys(a).concat(Object.keys(b)));
    let moved = false;
    for (const k of keys) {
      if (IGNORE.has(k) || k === 'props') continue;
      const va = a[k], vb = b[k];
      if (JSON.stringify(va) === JSON.stringify(vb)) continue;
      if (k === 'x' || k === 'y') { moved = true; continue; }
      if (k === 'labelDx' || k === 'labelDy') { if (!out.some(p => p.key === 'label-offset')) out.push({ key: 'label-offset', label: 'Label offset', before: 'moved', after: '', graphic: true, note: 'label moved' }); continue; }
      if (k === 'points') {
        const sa = Math.max(1, (va || []).length - 1), sb = Math.max(1, (vb || []).length - 1);
        const ends = va && vb && va.length && vb.length && (va[0][0] !== vb[0][0] || va[0][1] !== vb[0][1] || va[va.length - 1][0] !== vb[vb.length - 1][0] || va[va.length - 1][1] !== vb[vb.length - 1][1]);
        out.push({ key: 'points', label: 'Route', before: plural(sa, 'segment'), after: plural(sb, 'segment'), graphic: true, note: ends ? 'ends moved' : 'rerouted' });
        continue;
      }
      if (k === 'from' || k === 'to') { out.push({ key: k, label: KEY_LABELS[k], before: endText(va, A), after: endText(vb, B), graphic: false }); continue; }
      let fa = fmt(va), fb = fmt(vb);
      if (k === 'symbol') { fa = A.symbolDef(a).name; fb = B.symbolDef(b).name; }
      if (k === 'lineType') { fa = (PID.LineTypes[va] || {}).name || fa; fb = (PID.LineTypes[vb] || {}).name || fb; }
      if (k === 'rot') { fa = `${va || 0}°`; fb = `${vb || 0}°`; }
      if (k === 'w' || k === 'h') { if (out.some(p => p.key === 'wh')) continue; out.push({ key: 'wh', label: 'Size', before: `${mm(a.w || 0)} × ${mm(a.h || 0)} mm`, after: `${mm(b.w || 0)} × ${mm(b.h || 0)} mm`, graphic: true }); continue; }
      const graphic = GRAPHIC.has(k) || (k === 'size' && a.type === 'text');
      out.push({ key: k, label: KEY_LABELS[k] || k, before: fa, after: fb, graphic });
    }
    if (moved) {
      const dx = mm((b.x || 0) - (a.x || 0)), dy = mm((b.y || 0) - (a.y || 0));
      const parts = [];
      if (dx) parts.push(`${Math.abs(dx)} mm ${dx > 0 ? 'right' : 'left'}`);
      if (dy) parts.push(`${Math.abs(dy)} mm ${dy > 0 ? 'down' : 'up'}`);
      out.unshift({ key: 'pos', label: 'Position', before: '', after: '', graphic: true, note: parts.length ? `moved ${parts.join(', ')}` : 'moved' });
    }
    const pa = a.props || {}, pb = b.props || {};
    const def = b.type === 'component' ? B.symbolDef(b) : null;
    for (const pk of new Set(Object.keys(pa).concat(Object.keys(pb)))) {
      if (JSON.stringify(pa[pk]) === JSON.stringify(pb[pk])) continue;
      if (b.type === 'component' && (pk === 'fn' || pk === 'loop') && a.tag !== b.tag) continue; // covered by the tag change
      let label = pk;
      if (b.type === 'pipe') label = PIPE_PROPS[pk] || pk;
      else if (def && def.fields) { const f = def.fields.find(x => x.key === pk); if (f && f.label) label = f.label; }
      if (pk === 'proc') { out.push({ key: 'props.proc', label: 'Process data', before: 'edited', after: '', graphic: false, note: 'process data edited' }); continue; }
      let fa = fmt(pa[pk]), fb = fmt(pb[pk]);
      if (def && def.fields) {
        const f = def.fields.find(x => x.key === pk);
        if (f && f.type === 'select' && Array.isArray(f.options)) {
          const lab = v => { const o = f.options.find(q => (Array.isArray(q) ? q[0] : (q && q.value)) === v); return o ? (Array.isArray(o) ? o[1] : o.label) : fmt(v); };
          fa = lab(pa[pk]); fb = lab(pb[pk]);
        }
      }
      out.push({ key: 'props.' + pk, label, before: fa, after: fb, graphic: false });
    }
    return out;
  }

  function sheetChanges(a, b) {
    const out = [];
    if (!a || !b) return out;
    if (a.size !== b.size || a.orientation !== b.orientation) out.push({ label: 'Sheet size', before: `${a.size} ${a.orientation}`, after: `${b.size} ${b.orientation}` });
    if (JSON.stringify(a.tbTemplate || null) !== JSON.stringify(b.tbTemplate || null)) {
      const name = s => (s.tbTemplate ? s.tbTemplate.name : 'Standard');
      out.push({ label: 'Title block template', before: name(a), after: name(b) + (name(a) === name(b) ? ' (edited)' : '') });
    }
    const ta = a.titleBlock || {}, tb = b.titleBlock || {};
    const names = { company: 'Company', project: 'Project', title: 'Title', subtitle: 'Subtitle', drawingNo: 'Drawing no.', rev: 'Revision', scale: 'Scale', date: 'Date', sheetNo: 'Sheet no.', drawnBy: 'Drawn by', checkedBy: 'Checked by', approvedBy: 'Approved by', client: 'Client' };
    for (const k of new Set(Object.keys(ta).concat(Object.keys(tb)))) {
      if (String(ta[k] || '') !== String(tb[k] || '')) out.push({ label: `Title block · ${names[k] || k}`, before: fmt(ta[k]), after: fmt(tb[k]) });
    }
    const ra = (a.revisions || []).map(r => r.rev), rb = (b.revisions || []).map(r => r.rev);
    const add = rb.filter(r => ra.indexOf(r) < 0), rem = ra.filter(r => rb.indexOf(r) < 0);
    if (add.length) out.push({ label: 'Revisions issued', before: '', after: add.join(', ') });
    if (rem.length) out.push({ label: 'Revisions removed', before: rem.join(', '), after: '' });
    if (JSON.stringify(a.notes || []) !== JSON.stringify(b.notes || [])) out.push({ label: 'Drawing notes', before: plural((a.notes || []).length, 'note'), after: plural((b.notes || []).length, 'note') });
    if (JSON.stringify(a.abbreviations || []) !== JSON.stringify(b.abbreviations || [])) out.push({ label: 'Abbreviations', before: 'edited', after: '' });
    const flags = { showLegend: 'Legend', showEquipmentHeader: 'Equipment header', showTitleBlock: 'Title block', showBorder: 'Border' };
    for (const k in flags) if (!!a[k] !== !!b[k]) out.push({ label: flags[k], before: a[k] ? 'shown' : 'hidden', after: b[k] ? 'shown' : 'hidden' });
    return out;
  }

  /** Items in both versions that only one of them prints, because a layer was switched or the item was put on another one.
   *  The drawing did not change, but on paper they are new (on) or missing (off). */
  function printSwitch(A, B) {
    const sa = LL.states(A), sb = LL.states(B), on = [], off = [];
    const prints = (m, id) => !m || LL.isPrinted(m.get(id));
    if (sa || sb) for (const b of B.items) if (A.has(b.id) && prints(sa, b.id) !== prints(sb, b.id)) (prints(sb, b.id) ? on : off).push(b);
    return { on, off };
  }
  /** "3 items (Phase 2)" */
  function onLayers(list, d) {
    const at = LL.assignments(d), ids = new Set(list.map(it => at.get(it.id)));
    return `${plural(list.length, 'item')} (${LL.all(LL.rules(d)).filter(l => ids.has(l.id)).map(l => l.name).join(', ')})`;
  }

  /** Compare two documents (Doc instances or JSON; single sheet each). Returns {changes, sheet, print, counts, A, B}. */
  function compute(before, after, opts = {}) {
    const A = before instanceof PID.Doc ? before : new PID.Doc(before, { silent: true });
    const B = after instanceof PID.Doc ? after : new PID.Doc(after, { silent: true });
    const ma = new Map(A.items.map(i => [i.id, i]));
    const mb = new Map(B.items.map(i => [i.id, i]));
    const changes = [];
    const added = [], removed = [];
    const make = (kind, a, b, props, matchedBy) => {
      const it = b || a;
      const info = itemInfo(it, b ? B : A);
      const boxA = a ? boxOf(a, A) : null, boxB = b ? boxOf(b, B) : null;
      const graphicOnly = kind === 'changed' && props.every(p => p.graphic);
      return Object.assign({
        key: (b ? b.id : a.id) + (matchedBy === 'tag' ? '~' + a.id : ''), id: it.id, beforeId: a ? a.id : null, afterId: b ? b.id : null,
        kind, cat: kind === 'changed' && graphicOnly ? 'moved' : kind, type: it.type, props: props || [], matchedBy: matchedBy || 'id',
        box: boxB || boxA, boxBefore: boxA, boxAfter: boxB, before: a || null, after: b || null,
      }, info);
    };
    for (const b of B.items) {
      const a = ma.get(b.id);
      if (!a) { added.push(b); continue; }
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
      const props = compareItems(a, b, A, B);
      if (props.length) changes.push(make('changed', a, b, props));
    }
    for (const a of A.items) if (!mb.has(a.id)) removed.push(a);
    // an item deleted and re-drawn with the same tag is a change, not a removal + addition
    if (opts.matchTags !== false && added.length && removed.length) {
      const key = it => (it.type === 'component' && it.tag ? String(it.tag).trim().toUpperCase() : '');
      const count = list => { const m = new Map(); list.forEach(i => { const k = key(i); if (k) m.set(k, (m.get(k) || 0) + 1); }); return m; };
      const ca = count(removed), cb = count(added);
      for (let i = added.length - 1; i >= 0; i--) {
        const b = added[i], k = key(b);
        if (!k || ca.get(k) !== 1 || cb.get(k) !== 1) continue;
        const j = removed.findIndex(a => key(a) === k);
        if (j < 0) continue;
        const a = removed[j];
        const props = compareItems(Object.assign({}, a, { id: b.id }), b, A, B);
        changes.push(make('changed', a, b, props.length ? props : [{ key: 'id', label: 'Redrawn', before: '', after: '', graphic: true, note: 'deleted and drawn again' }], 'tag'));
        added.splice(i, 1);
        removed.splice(j, 1);
      }
    }
    added.forEach(b => changes.push(make('added', null, b, [])));
    removed.forEach(a => changes.push(make('removed', a, null, [])));
    // reading order: bands top to bottom, then left to right
    const ctr = c => (c.box ? [c.box.x + c.box.w / 2, c.box.y + c.box.h / 2] : [0, 0]);
    changes.sort((p, q) => { const a = ctr(p), b = ctr(q); return Math.floor(a[1] / 140) - Math.floor(b[1] / 140) || a[0] - b[0]; });
    changes.forEach((c, i) => { c.n = i + 1; });
    const counts = { added: 0, removed: 0, changed: 0, moved: 0 };
    changes.forEach(c => { counts[c.cat]++; });
    const sheet = sheetChanges(A.sheet, B.sheet), print = printSwitch(A, B);
    if (print.on.length) sheet.push({ label: 'Layers · printed now', before: '', after: onLayers(print.on, B) });
    if (print.off.length) sheet.push({ label: 'Layers · no longer printed', before: onLayers(print.off, B), after: '' });
    counts.total = changes.length;
    counts.sheet = sheet.length;
    return { changes, sheet, print, counts, A, B, same: !changes.length && !sheet.length };
  }

  /* ================================================================================================================
   * Revision clouds (data + rendering)
   * ============================================================================================================== */

  function normClouds(sh) {
    if (!isObj(sh)) return;
    if (sh.revClouds === undefined) return;
    if (!Array.isArray(sh.revClouds)) { delete sh.revClouds; return; }
    sh.revClouds = sh.revClouds.filter(c => isObj(c) && [c.x, c.y, c.w, c.h].every(v => typeof v === 'number' && isFinite(v)) && c.w > 0 && c.h > 0)
      .map(c => ({ id: String(c.id || PID.uid('rc')), rev: String(c.rev == null ? '' : c.rev).slice(0, 8), x: c.x, y: c.y, w: c.w, h: c.h }));
  }
  function migrateDoc(out) {
    normClouds(out.sheet);
    const s = sheetsOf(out);
    if (s) s.list.forEach(e => { if (e && e.sheet) normClouds(e.sheet); });
  }
  if (PID.Model) {
    if (!Array.isArray(PID.Model.migrateHooks)) PID.Model.migrateHooks = [];
    if (PID.Model.migrateHooks.indexOf(migrateDoc) < 0) PID.Model.migrateHooks.push(migrateDoc);
  }

  /** Scalloped outline around a rectangle (clockwise, arcs bulge outwards). */
  function cloudPath(x, y, w, h, L) {
    const pts = [];
    const edge = (x0, y0, x1, y1) => {
      const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / L));
      for (let i = 1; i <= n; i++) pts.push([x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]);
    };
    edge(x, y, x + w, y); edge(x + w, y, x + w, y + h); edge(x + w, y + h, x, y + h); edge(x, y + h, x, y);
    let d = `M${r2(x)} ${r2(y)}`;
    let p0 = [x, y];
    for (const p of pts) {
      const r = Math.hypot(p[0] - p0[0], p[1] - p0[1]) * 0.6;
      d += `A${r2(r)} ${r2(r)} 0 0 1 ${r2(p[0])} ${r2(p[1])}`;
      p0 = p;
    }
    return d + 'Z';
  }
  const r2 = v => Math.round(v * 100) / 100;

  function sheetK(d) { const L = safe(() => PID.Sheet.layout(d), null); return L && L.k ? L.k : 1; }

  /** Draw the revision clouds of a sheet into the sheet root group. screen: a picture inside the app, not an output. */
  function drawClouds(d, root, screen) {
    if (!root) return;
    const old = root.querySelector(':scope > g.rev-clouds');
    if (old) old.remove();
    const sh = d && d.sheet;
    if (!sh || !Array.isArray(sh.revClouds) || !sh.revClouds.length || sh.showRevClouds === false) return;
    const ly = LL.rules(d).auto.revision; // layer 'Revision clouds'
    if (!(screen || (root.closest && root.closest('#layer-sheet')) ? ly.visible : LL.isPrinted(ly))) return;
    const ink = ly.color || '#000';
    const k = sheetK(d);
    const g = S('g', { class: 'rev-clouds', 'pointer-events': 'none', fill: 'none', stroke: ink, 'stroke-width': r2(1.3 * k), 'stroke-linejoin': 'round' });
    const W = +sh.width || 1587, H = +sh.height || 1123;
    for (const c of sh.revClouds) {
      g.appendChild(S('path', { class: 'rev-cloud', d: cloudPath(c.x, c.y, c.w, c.h, 15 * k), 'data-rev': c.rev }));
      if (c.rev) {
        const s = 20 * k;
        let cx = c.x + c.w + s * 0.15, cy = c.y - s * 0.5;
        cx = PID.clamp(cx, s, W - s); cy = PID.clamp(cy, s, H - s);
        const tri = `${r2(cx)},${r2(cy - s * 0.58)} ${r2(cx + s * 0.5)},${r2(cy + s * 0.29)} ${r2(cx - s * 0.5)},${r2(cy + s * 0.29)}`;
        g.appendChild(S('polygon', { class: 'rev-delta', points: tri, fill: '#fff' }));
        const t = S('text', { x: r2(cx), y: r2(cy + s * 0.2), 'text-anchor': 'middle', 'font-size': r2(9 * k), 'font-weight': 700, fill: ink, stroke: 'none', 'font-family': 'Arial, Helvetica, sans-serif' });
        t.textContent = c.rev;
        g.appendChild(t);
      }
    }
    root.appendChild(g);
  }

  // export / thumbnails / DXF call PID.Sheet.render: wrap it so the clouds are part of every output
  if (PID.Sheet && typeof PID.Sheet.render === 'function' && !PID.Sheet.render._diff) {
    const orig = PID.Sheet.render;
    const wrapped = function (d, layerG, opts) {
      const root = orig.apply(this, arguments);
      safe(() => drawClouds(d instanceof PID.Doc ? d : { sheet: d && d.sheet, settings: d && d.settings }, root, opts && opts.screen));
      return root;
    };
    wrapped._diff = true;
    PID.Sheet.render = wrapped;
  }
  function redrawLiveClouds() {
    const L = ed() && ed().layers;
    const root = L && L.sheet ? L.sheet.querySelector(':scope > g.pid-sheet') : null;
    if (root && doc()) drawClouds(doc(), root);
  }

  /** {list, left, shown}: what gets a cloud; how many changes get none because their layer is hidden or does not print (a
   *  cloud around nothing would only puzzle the reader of the issued drawing); how many items get one because they print now. */
  function cloudable(result, opts = {}) {
    const all = result.changes.filter(c => c.box && (opts.moves !== false || c.cat !== 'moved'));
    const { A, B } = result, known = new Set(all.map(c => c.afterId));
    const shown = result.print.on.filter(b => !known.has(b.id)).map(b => ({ kind: 'added', after: b, box: boxOf(b, B) })).filter(c => c.box);
    const prints = c => { const l = LL.find(LL.rules(B), c.after ? LL.layerOf(c.after, B) : LL.layerOf(c.before, A)); return !l || LL.isPrinted(l); };
    const list = LL.states(B) ? all.filter(prints) : all;
    return { list: list.concat(shown), left: all.length - list.length, shown: shown.length };
  }
  const canCloud = r => !!r && r.changes.length + r.print.on.length > 0;
  /** What the dialogs add about clouds that are missing, or that may be a surprise. */
  function cloudNotes(c) {
    const sh = doc().sheet, ly = LL.rules(doc()).auto.revision, out = [];
    if (c.shown) out.push(`${plural(c.shown, 'item')} ${c.shown === 1 ? 'prints now and did not before: clouded as a change' : 'print now and did not before: clouded as changes'}.`);
    if (c.left) out.push(`${plural(c.left, 'change')} on layers that are hidden or do not print: no cloud.`);
    if (sh.showRevClouds === false) out.push('Revision clouds are switched off for this sheet: they will not be on the drawing.');
    else if (!LL.isPrinted(ly)) out.push(`The layer “Revision clouds” ${ly.visible ? 'does not print' : 'is hidden'}: they will not be on the issued drawing.`);
    return out.map(t => ' ' + t).join('');
  }
  /** Cloud rectangles around the changes of a diff (merged where they are close), inside the drawing frame. */
  function cloudBoxes(result, opts = {}) {
    let boxes = cloudable(result, opts).list.map(c => {
      let b = c.kind === 'removed' ? c.boxBefore : (c.boxAfter || c.box);
      if (c.kind === 'changed' && c.boxBefore && c.cat === 'moved') b = G.unionBox(b, c.boxBefore);
      return G.expandBox(b, 9);
    });
    const near = (a, b, gap) => a.x - gap < b.x + b.w && b.x - gap < a.x + a.w && a.y - gap < b.y + b.h && b.y - gap < a.y + a.h;
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          if (near(boxes[i], boxes[j], opts.gap || 18)) { boxes[i] = G.unionBox(boxes[i], boxes[j]); boxes.splice(j, 1); merged = true; break outer; }
        }
      }
    }
    const fr = safe(() => PID.Sheet.frame(result.B), null);
    if (fr) {
      boxes = boxes.map(b => {
        const x0 = Math.max(b.x, fr.x + 4), y0 = Math.max(b.y, fr.y + 4);
        const x1 = Math.min(b.x + b.w, fr.x + fr.w - 4), y1 = Math.min(b.y + b.h, fr.y + fr.h - 4);
        return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }).filter(b => b.w > 4 && b.h > 4);
    }
    return boxes.map(b => ({ x: r2(b.x), y: r2(b.y), w: r2(b.w), h: r2(b.h) }));
  }

  /** Put clouds for `result` (a diff whose To is the current drawing) on the sheet. No commit. */
  /** The sheet's cloud list after clouding `result` for revision `rev` (not applied). */
  function cloudList(result, rev, opts = {}) {
    const d = doc();
    const list = opts.replace ? [] : (d.sheet.revClouds || []).filter(c => !opts.clearOther || c.rev === rev);
    const kept = list.filter(c => c.rev !== rev);
    const boxes = cloudBoxes(result, opts).map(b => Object.assign({ id: PID.uid('rc'), rev: String(rev || '') }, b));
    return { list: kept.concat(boxes), added: boxes.length };
  }
  function placeClouds(result, rev, opts = {}) {
    const c = cloudList(result, rev, opts);
    doc().setSheet({ revClouds: c.list });
    return c.added;
  }

  /* ================================================================================================================
   * Compare session state
   * ============================================================================================================== */

  const D = {
    inited: false, active: false, base: null, target: null, result: null, idx: -1, hover: -1,
    prevTool: null, els: {}, cache: new Map(), busy: false, raf: 0, dirtyTimer: 0, sheetId: null, staticOn: false,
  };
  const CURRENT = { kind: 'current' };

  function refLabel(ref) {
    if (!ref) return '—';
    if (ref.kind === 'current') return 'Current drawing';
    if (ref.kind === 'file') return ref.name || 'File';
    const v = versionList().find(x => x.id === ref.id);
    if (!v) return ref.name || 'Version';
    return v.revision ? `Rev ${v.revision.rev} · ${v.name}` : v.name;
  }
  function versionList() { return PID.History && PID.History.versions ? PID.History.versions().slice().sort((a, b) => b.createdAt - a.createdAt) : []; }
  function latestRevision() { return versionList().find(v => v.revision) || null; }

  async function resolveRef(ref) {
    if (!ref || ref.kind === 'current') return doc().toJSON();
    if (ref.kind === 'file') return ref.json;
    if (D.cache.has(ref.id)) return D.cache.get(ref.id);
    const v = await PID.Store.getVersion(ref.id);
    if (!v || !v.doc) throw new Error('That version could not be found. It may have been deleted.');
    D.cache.set(ref.id, v.doc);
    return v.doc;
  }

  async function computeFor(base, target) {
    const sid = currentSheetId();
    const [bj, tj] = await Promise.all([resolveRef(base), target.kind === 'current' ? null : resolveRef(target)]);
    const A = new PID.Doc(slice(bj, sid), { silent: true });
    const B = target.kind === 'current' ? doc() : new PID.Doc(slice(tj, sid), { silent: true });
    const r = compute(A, B);
    r.sheetId = sid;
    r.baseMissing = !!slice(bj, sid).missing;
    return r;
  }

  /** Start comparing (opts: {base, target} refs; defaults: latest revision / latest version -> current). */
  async function start(opts = {}) {
    if (!doc() || !ed()) return false;
    if (PID.View3D && PID.View3D.isActive && PID.View3D.isActive()) PID.View3D.hide();
    if (PID.Sim && PID.Sim.isActive && PID.Sim.isActive()) safe(() => PID.Sim.stop());
    let base = opts.base || D.base;
    const target = opts.target || D.target || CURRENT;
    if (!base || (base.kind === 'version' && !versionList().some(v => v.id === base.id))) {
      const v = latestRevision() || versionList().find(x => !x.auto) || versionList()[0];
      if (!v) {
        UI.toast('Save a version first (Ctrl+S) — then you can compare the drawing with it.', { type: 'warn', timeout: 4000 });
        return false;
      }
      base = { kind: 'version', id: v.id };
    }
    D.base = base; D.target = target;
    if (!D.active) {
      D.active = true;
      D.idx = -1;
      buildDock();
      const e = ed();
      D.prevTool = e.tool && e.tool !== 'diff' ? e.tool : 'select';
      if (e.clearSelection) e.clearSelection();
      e.setTool('diff');
      document.getElementById('center').classList.add('df-on');
      bus.emit('diff:change', { active: true });
    }
    await refresh({ fit: true });
    return true;
  }

  function stop() {
    if (!D.active) return;
    D.active = false;
    D.result = null;
    clearOverlay();
    setStatic(null);
    if (D.els.dock) D.els.dock.remove();
    D.els = {};
    const c = document.getElementById('center');
    if (c) c.classList.remove('df-on');
    const e = ed();
    if (e && e.tool === 'diff') e.setTool(D.prevTool && e.getTool && e.getTool(D.prevTool) ? D.prevTool : 'select');
    bus.emit('diff:change', { active: false });
    bus.emit('status', '');
  }

  async function refresh(opts = {}) {
    if (!D.active) return;
    D.busy = true;
    renderDockBusy();
    let r;
    try { r = await computeFor(D.base, D.target); } catch (e) {
      D.busy = false;
      UI.toast(e.message || 'The comparison failed.', { type: 'error' });
      if (!D.result) stop();
      return;
    }
    if (!D.active) return;
    D.busy = false;
    const prevKey = D.result && D.result.changes[D.idx] ? D.result.changes[D.idx].key : null;
    D.result = r;
    D.idx = prevKey ? r.changes.findIndex(c => c.key === prevKey) : -1;
    setStatic(D.target.kind === 'current' ? null : r.B);
    drawOverlay();
    renderDock();
    if (opts.fit) fitAll();
    bus.emit('diff:update', { counts: r.counts });
  }

  /* ================================================================================================================
   * Overlay
   * ============================================================================================================== */

  function layer(id, before) {
    const L = ed().layers;
    const vp = L.overlay.parentNode;
    let g = vp.querySelector(`:scope > #${id}`);
    if (!g) {
      g = S('g', { id, 'pointer-events': 'none', 'aria-hidden': 'true' });
      vp.insertBefore(g, before || L.overlay);
    }
    return g;
  }
  function clearOverlay() {
    const L = ed() && ed().layers;
    if (!L) return;
    const g = L.overlay.parentNode.querySelector(':scope > #layer-diff');
    if (g) g.remove();
  }
  /** Render a non-current To state in place of the live sheet. */
  function setStatic(B) {
    const L = ed() && ed().layers;
    if (!L) return;
    const svg = ed().svg;
    const vp = L.overlay.parentNode;
    const old = vp.querySelector(':scope > #layer-diff-static');
    if (old) old.remove();
    svg.classList.toggle('df-static', !!B);
    D.staticOn = !!B;
    if (!B) return;
    const g = S('g', { id: 'layer-diff-static', 'pointer-events': 'none' });
    vp.insertBefore(g, L.items);
    const gs = S('g', { class: 'df-static-sheet' }), gi = S('g', { class: 'df-static-items' });
    g.append(gs, gi);
    safe(() => PID.Sheet.render(B, gs, { shadow: true, screen: true }));
    safe(() => PID.Render.renderStatic(B, gi, { jumps: true, screen: true }));
  }

  const visible = c => !!prefs.show[c.cat];
  function tinted(item, color, d, cls) {
    const c = PID.clone(item);
    c.color = color;
    const g = safe(() => PID.Render.buildItem(c, d), null);
    if (!g) return null;
    g.setAttribute('class', `df-clone ${cls || ''}`);
    g.removeAttribute('data-id');
    g.querySelectorAll('.hit').forEach(h => h.remove());
    return g;
  }

  function drawOverlay() {
    if (!D.active || !D.result) return;
    const g = layer('layer-diff');
    g.textContent = '';
    const r = D.result;
    const sh = r.B.sheet;
    if (prefs.fade) {
      let b = { x: 0, y: 0, w: +sh.width || 1587, h: +sh.height || 1123 };
      const bb = safe(() => r.B.bounds(), null);
      if (bb) b = G.unionBox(b, bb);
      b = G.expandBox(b, 60);
      g.appendChild(S('rect', { class: 'df-veil', x: b.x, y: b.y, width: b.w, height: b.h }));
    }
    const ghosts = S('g', { class: 'df-ghosts' }), items = S('g', { class: 'df-items' });
    g.append(ghosts, items, S('g', { class: 'df-marks' }));
    for (const c of r.changes) {
      if (!visible(c)) continue;
      if (c.kind === 'removed') {
        const n = tinted(c.before, COL.removed, r.A, 'removed');
        if (n) ghosts.appendChild(n);
      } else if (c.kind === 'added') {
        const n = tinted(c.after, COL.added, r.B, 'added');
        if (n) items.appendChild(n);
      } else {
        const geo = c.props.some(p => p.key === 'pos' || p.key === 'points' || p.key === 'rot' || p.key === 'wh');
        if (geo && prefs.ghosts) { const n = tinted(c.before, '#94a3b8', r.A, 'before'); if (n) ghosts.appendChild(n); }
        const n = tinted(c.after, c.cat === 'moved' ? COL.moved : COL.changed, r.B, c.cat);
        if (n) items.appendChild(n);
      }
    }
    drawMarks();
  }

  /** Halos + numbered badges (screen-sized; redrawn on zoom). */
  function drawMarks() {
    if (!D.active || !D.result) return;
    const g = layer('layer-diff').querySelector('g.df-marks');
    if (!g) return;
    g.textContent = '';
    const z = (ed().view && ed().view.zoom) || 1;
    const px = n => n / z;
    D.result.changes.forEach((c, i) => {
      if (!visible(c) || !c.box) return;
      const b = G.expandBox(c.box, px(5));
      const cur = i === D.idx, hov = i === D.hover;
      const col = COL[c.cat];
      g.appendChild(S('rect', {
        class: `df-halo ${c.cat}${cur ? ' cur' : ''}${hov ? ' hov' : ''}`, x: b.x, y: b.y, width: b.w, height: b.h, rx: px(5),
        stroke: col, fill: col, 'vector-effect': 'non-scaling-stroke', 'data-i': i,
      }));
      if (cur) g.appendChild(S('rect', { class: 'df-pulse', x: b.x, y: b.y, width: b.w, height: b.h, rx: px(5), stroke: col, 'vector-effect': 'non-scaling-stroke' }));
      const rr = px(8.5);
      const cx = b.x, cy = b.y;
      g.appendChild(S('circle', { class: 'df-badge', cx, cy, r: rr, fill: col, stroke: '#fff', 'stroke-width': px(1.5) }));
      const t = S('text', { class: 'df-badge-t', x: cx, y: cy + px(3.4), 'font-size': px(c.n > 99 ? 8 : 9.5), 'text-anchor': 'middle' });
      t.textContent = String(c.n);
      g.appendChild(t);
    });
  }
  function scheduleMarks() {
    if (D.raf || !D.active) return;
    D.raf = requestAnimationFrame(() => { D.raf = 0; drawMarks(); });
  }

  function fitAll() {
    const r = D.result;
    const sh = (r && r.B.sheet) || doc().sheet;
    fitBeside({ x: 0, y: 0, w: +sh.width || 1587, h: +sh.height || 1123 }, { margin: 40 });
  }
  function dockW() { return D.els.dock && !D.els.dock.hidden ? D.els.dock.offsetWidth + 20 : 0; }
  /** Fit a world box into the part of the canvas left of the dock. */
  function fitBeside(box, opts = {}) {
    const e = ed();
    if (!e || !box) return;
    const m = opts.margin || 40;
    const W = (e.svg && e.svg.clientWidth) || 1000, H = (e.svg && e.svg.clientHeight) || 700;
    const dw = Math.min(dockW(), W * 0.6);
    let z = Math.min((W - dw - 2 * m) / Math.max(box.w, 1), (H - 2 * m) / Math.max(box.h, 1));
    if (opts.maxZoom) z = Math.min(z, opts.maxZoom);
    if (!(z > 0)) { e.fitBox(box, opts); return; }
    e.fitBox({ x: box.x, y: box.y, w: box.w + dw / z, h: box.h }, { margin: m, maxZoom: opts.maxZoom });
  }

  /** Step to change i (zoom + pulse + list scroll). */
  function focus(i, opts = {}) {
    const r = D.result;
    if (!r || !r.changes.length) return;
    const list = r.changes;
    i = ((i % list.length) + list.length) % list.length;
    D.idx = i;
    const c = list[i];
    if (!visible(c)) { prefs.show[c.cat] = true; savePrefs(); drawOverlay(); }
    if (opts.zoom !== false && c.box) {
      let b = c.box;
      if (c.boxBefore && c.boxAfter) b = G.unionBox(c.boxBefore, c.boxAfter);
      fitBeside(G.expandBox(b, 40), { margin: 70, maxZoom: 2.2 });
    }
    drawMarks();
    renderDock();
    const row = D.els.list && D.els.list.querySelector(`.df-row[data-i="${i}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
    bus.emit('status', `Change ${c.n} of ${list.length} · ${c.title} — ${describe(c)}`);
  }
  function step(dir) {
    const r = D.result;
    if (!r || !r.changes.length) return;
    const n = r.changes.length;
    let i = D.idx < 0 ? (dir > 0 ? -1 : 0) : D.idx;
    for (let k = 0; k < n; k++) { i = (i + dir + n) % n; if (visible(r.changes[i])) break; }
    focus(i);
  }
  function describe(c) {
    if (c.kind === 'added') return 'added';
    if (c.kind === 'removed') return 'removed';
    const t = c.props.slice(0, 3).map(p => p.note || `${p.label}: ${p.before} → ${p.after}`).join('; ');
    return t + (c.props.length > 3 ? ` (+${c.props.length - 3})` : '');
  }

  function hitChange(world) {
    const r = D.result;
    if (!r) return -1;
    const z = (ed().view && ed().view.zoom) || 1;
    let best = -1, area = Infinity;
    r.changes.forEach((c, i) => {
      if (!visible(c) || !c.box) return;
      const b = G.expandBox(c.box, 6 / z);
      if (G.boxContains(b, world) && b.w * b.h < area) { best = i; area = b.w * b.h; }
    });
    return best;
  }

  /* ================================================================================================================
   * Editor tool 'diff' (read-only while comparing)
   * ============================================================================================================== */

  const T = { down: null };
  const DiffTool = {
    cursor: 'default',
    hint: () => 'Compare · click a highlighted change to inspect it · N / P (or ↓ / ↑) step through changes · drag to pan · double-click to edit · Esc closes',
    activate() { T.down = null; },
    deactivate() { T.down = null; setHover(-1); },
    pointerDown(ev) { T.down = { x: ev.clientX, y: ev.clientY, lx: ev.clientX, ly: ev.clientY, moved: false }; return true; },
    pointerMove(ev, ctx) {
      const d = T.down;
      if (d && (ev.buttons & 1)) {
        if (!d.moved && Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 4) { d.moved = true; ed().setCursor('grabbing'); }
        if (d.moved) { ed().panBy(ev.clientX - d.lx, ev.clientY - d.ly); d.lx = ev.clientX; d.ly = ev.clientY; }
        return true;
      }
      if (ctx && ctx.world) setHover(hitChange(ctx.world));
      return true;
    },
    pointerUp(ev, ctx) {
      const d = T.down;
      T.down = null;
      if (!d) return true;
      if (d.moved) { ed().setCursor(null); return true; }
      const i = ctx && ctx.world ? hitChange(ctx.world) : -1;
      if (i >= 0) focus(i, { zoom: false });
      return true;
    },
    pointerLeave() { setHover(-1); },
    dblClick(ev, ctx) {
      const i = ctx && ctx.world ? hitChange(ctx.world) : -1;
      if (i >= 0) editChange(D.result.changes[i]);
      return true;
    },
    contextMenu(ev, ctx) {
      const i = ctx && ctx.world ? hitChange(ctx.world) : -1;
      const c = i >= 0 ? D.result.changes[i] : null;
      UI.contextMenu(ev.clientX, ev.clientY, [
        c ? { label: `Inspect change ${c.n}`, icon: 'search', onClick: () => focus(i) } : null,
        c && canEdit(c) ? { label: 'Edit this item', icon: 'edit', onClick: () => editChange(c) } : null,
        c ? '-' : null,
        { label: 'Next change', shortcut: 'N', icon: 'arrow-down', onClick: () => step(1) },
        { label: 'Previous change', shortcut: 'P', icon: 'arrow-up', onClick: () => step(-1) },
        { label: 'Fit sheet', icon: 'fit', onClick: () => fitAll() },
        '-',
        { label: 'Close compare', shortcut: 'Esc', icon: 'x', onClick: () => stop() },
      ].filter(Boolean));
      return true;
    },
    keyDown(ev) {
      if (ev.ctrlKey || ev.metaKey) {
        if (/^[xvdz]$/i.test(ev.key) && !(ev.key.toLowerCase() === 'z' && D.target.kind === 'current')) { blocked(); return true; }
        return false;
      }
      if (ev.altKey) return false;
      const k = ev.key;
      if (k === 'Escape') { stop(); return true; }
      if (k === 'n' || k === 'N' || k === 'ArrowDown' || k === 'ArrowRight' || k === ']') { step(ev.shiftKey && (k === 'n' || k === 'N') ? -1 : 1); return true; }
      if (k === 'p' || k === 'P' || k === 'ArrowUp' || k === 'ArrowLeft' || k === '[') { step(-1); return true; }
      if (k === 'f' || k === 'F' || k === '0') { fitAll(); return true; }
      if (k === 'Enter' && D.idx >= 0) { editChange(D.result.changes[D.idx]); return true; }
      if (k === 'Delete' || k === 'Backspace' || /^[rRxXyYtTbBeElL]$/.test(k)) { blocked(); return true; }
      return false;
    },
  };
  function blocked() { ed().setStatus('Comparing — the drawing is read-only here. Double-click a change to edit it, or press Esc to close the comparison.'); }
  function setHover(i) {
    if (i === D.hover) return;
    D.hover = i;
    if (ed()) ed().setCursor(i >= 0 ? 'pointer' : null);
    scheduleMarks();
    if (D.els.list) D.els.list.querySelectorAll('.df-row.hov').forEach(r => r.classList.remove('hov'));
    if (i >= 0 && D.els.list) { const row = D.els.list.querySelector(`.df-row[data-i="${i}"]`); if (row) row.classList.add('hov'); }
  }
  function canEdit(c) { return D.target.kind === 'current' && c.afterId && doc().has(c.afterId); }
  function editChange(c) {
    if (!c) return;
    if (!canEdit(c)) { UI.toast(c.kind === 'removed' ? 'This item was removed — it is not on the drawing any more.' : 'Compare with the current drawing to edit items.', { type: 'info' }); return; }
    const id = c.afterId;
    stop();
    ed().select([id]);
    if (PID.Commands.has('view.zoomSelection')) PID.Commands.run('view.zoomSelection');
    bus.emit('panel:show', 'props');
  }

  /* ================================================================================================================
   * Dock (right side of the sheet)
   * ============================================================================================================== */

  const el = (...a) => UI.el(...a);
  const icon = (n, s) => el('span', { class: 'df-ic', html: UI.icon(n, s || 14) });

  function buildDock() {
    const center = document.getElementById('center');
    if (!center) return;
    const dock = el('aside', { class: 'df-dock', role: 'complementary', 'aria-label': 'Compare versions' });
    const head = el('div', { class: 'df-head' },
      icon('diff', 16), el('span', { class: 'df-title' }, 'Compare'),
      el('span', { class: 'spacer' }),
      iconBtn('fit', 'Fit sheet (F)', () => fitAll()),
      iconBtn('x', 'Close compare (Esc)', () => stop()));
    const pick = el('div', { class: 'df-pick' });
    const legend = el('div', { class: 'df-chips', role: 'group', 'aria-label': 'Show changes' });
    const nav = el('div', { class: 'df-nav' });
    const list = el('div', { class: 'df-list', role: 'list', tabindex: '-1' });
    const foot = el('div', { class: 'df-foot' });
    dock.append(head, pick, legend, nav, list, foot);
    dock.addEventListener('keydown', e => {
      if (UI.isTyping(e)) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stop(); }
    });
    center.appendChild(dock);
    D.els = { dock, pick, legend, nav, list, foot };
  }
  function iconBtn(ic, tip, fn, cls) {
    const b = el('button', { type: 'button', class: `icon-btn sm ${cls || ''}`, 'aria-label': tip, html: UI.icon(ic, 15) });
    b.setAttribute('data-tip', tip);
    b.setAttribute('data-tip-pos', 'bottom');
    b.addEventListener('click', fn);
    return b;
  }

  function refSelect(which) {
    const cur = which === 'base' ? D.base : D.target;
    const sel = el('select', { class: 'select df-select', 'aria-label': which === 'base' ? 'Compare from' : 'Compare to' });
    const opt = (value, label) => el('option', { value }, label);
    const key = r => (!r ? '' : r.kind === 'current' ? 'current' : r.kind === 'file' ? 'file:' + r.name : 'v:' + r.id);
    const ck = key(cur);
    sel.appendChild(opt('current', 'Current drawing', ck === 'current'));
    const vs = versionList();
    const revs = vs.filter(v => v.revision), named = vs.filter(v => !v.revision && !v.auto), auto = vs.filter(v => v.auto && !v.revision);
    const group = (label, arr) => {
      if (!arr.length) return;
      const og = el('optgroup', { label });
      arr.forEach(v => og.appendChild(opt('v:' + v.id, `${v.revision ? `Rev ${v.revision.rev} — ` : ''}${v.name} · ${PID.fmtDate(v.createdAt)}`, ck === 'v:' + v.id)));
      sel.appendChild(og);
    };
    group('Issued revisions', revs);
    group('Saved versions', named);
    group('Automatic versions', auto.slice(0, 20));
    if (cur && cur.kind === 'file') sel.appendChild(opt(ck, cur.name, true));
    sel.appendChild(opt('pick-file', 'Project file…', false));
    sel.value = ck;
    if (sel.value !== ck) sel.value = 'current';
    sel.addEventListener('change', async () => {
      const v = sel.value;
      let ref;
      if (v === 'current') ref = CURRENT;
      else if (v === 'pick-file') { ref = await pickFileRef(); if (!ref) { sel.value = ck; return; } }
      else if (v.startsWith('v:')) ref = { kind: 'version', id: v.slice(2) };
      else return;
      if (which === 'base') D.base = ref; else D.target = ref;
      D.idx = -1;
      await refresh({ fit: false });
    });
    return sel;
  }

  async function pickFileRef() {
    const f = await UI.pickFile('.json,.pid.json');
    if (!f) return null;
    try {
      const txt = await UI.readText(f);
      let j = JSON.parse(txt);
      if (j && isObj(j.project) && isObj(j.project.doc)) j = j.project.doc;
      else if (j && isObj(j.doc)) j = j.doc;
      if (!j || !Array.isArray(j.items)) throw new Error('not a drawing');
      return { kind: 'file', name: f.name.replace(/\.json$/i, ''), json: j };
    } catch (e) {
      UI.toast('That file is not a P&ID Designer project or drawing.', { type: 'error' });
      return null;
    }
  }

  function renderDockBusy() {
    if (!D.els.list || D.result) return;
    D.els.list.textContent = '';
    D.els.list.appendChild(el('div', { class: 'df-empty' }, el('span', { class: 'spin' }), ' Comparing…'));
  }

  function renderDock() {
    const E = D.els;
    if (!E.dock || !D.result) return;
    const r = D.result;
    // From / To
    E.pick.textContent = '';
    const swap = iconBtn('compare', 'Swap From and To', async () => { const b = D.base; D.base = D.target; D.target = b; D.idx = -1; await refresh(); });
    E.pick.append(
      el('label', { class: 'df-pick-row' }, el('span', { class: 'df-pick-l' }, 'From'), refSelect('base')),
      el('label', { class: 'df-pick-row' }, el('span', { class: 'df-pick-l' }, 'To'), refSelect('target')),
      swap);
    swap.classList.add('df-swap');
    if (r.sheetId && PID.Sheets && PID.Sheets.isMulti && PID.Sheets.isMulti()) {
      const sh = (PID.Sheets.list() || []).find(s => s.active);
      E.pick.appendChild(el('div', { class: 'df-sheetnote' }, icon('file', 12), `Sheet: ${sh ? sh.name : ''}${r.baseMissing ? ' (new since From)' : ''}`));
    }
    if (D.staticOn) E.pick.appendChild(el('div', { class: 'df-sheetnote warn' }, icon('eye', 12), 'Showing the To state read-only'));
    // chips (filters)
    E.legend.textContent = '';
    const chip = (cat, label) => {
      const n = r.counts[cat];
      const b = el('button', { type: 'button', class: `df-chip ${cat}${prefs.show[cat] ? ' on' : ''}${n ? '' : ' zero'}`, 'aria-pressed': String(!!prefs.show[cat]) },
        el('span', { class: 'df-dot' }), el('b', null, String(n)), ` ${label}`);
      b.setAttribute('data-tip', `${prefs.show[cat] ? 'Hide' : 'Show'} ${label.toLowerCase()} items`);
      b.addEventListener('click', () => { prefs.show[cat] = !prefs.show[cat]; savePrefs(); drawOverlay(); renderDock(); });
      return b;
    };
    E.legend.append(chip('added', 'Added'), chip('removed', 'Removed'), chip('changed', 'Changed'), chip('moved', 'Moved'));
    // nav
    E.nav.textContent = '';
    const shown = r.changes.filter(visible).length;
    const pos = D.idx >= 0 ? `${D.result.changes[D.idx].n} / ${r.changes.length}` : `${shown} change${shown === 1 ? '' : 's'}`;
    E.nav.append(
      iconBtn('chevron-up', 'Previous change (P)', () => step(-1)),
      iconBtn('chevron-down', 'Next change (N)', () => step(1)),
      el('span', { class: 'df-pos mono' }, pos),
      el('span', { class: 'spacer' }),
      toggle('Fade unchanged', 'fade'),
      toggle('Ghosts', 'ghosts'));
    // list
    E.list.textContent = '';
    if (r.same) {
      E.list.appendChild(el('div', { class: 'df-empty' }, el('span', { class: 'empty-icon', html: UI.icon('check-circle', 26) }),
        el('div', { class: 'df-empty-t' }, 'No differences'), el('div', null, `${refLabel(D.base)} and ${refLabel(D.target)} are identical on this sheet.`)));
    }
    const frag = document.createDocumentFragment();
    r.changes.forEach((c, i) => {
      if (!visible(c)) return;
      frag.appendChild(row(c, i));
    });
    if (r.sheet.length) {
      frag.appendChild(el('div', { class: 'df-group' }, 'Sheet, title block and layers'));
      r.sheet.forEach(s => frag.appendChild(el('div', { class: 'df-row sheet' },
        el('div', { class: 'df-row-head' }, icon('file-text'), el('span', { class: 'df-row-t' }, s.label)),
        el('div', { class: 'df-props' }, propLine(s.before, s.after)))));
    }
    E.list.appendChild(frag);
    // footer: clouds
    renderFoot();
  }
  function toggle(label, key) {
    const b = el('button', { type: 'button', class: `df-tog${prefs[key] ? ' on' : ''}`, 'aria-pressed': String(!!prefs[key]) }, label);
    b.addEventListener('click', () => { prefs[key] = !prefs[key]; savePrefs(); drawOverlay(); renderDock(); });
    return b;
  }
  function propLine(before, after) {
    return el('div', { class: 'df-prop' },
      before ? el('span', { class: 'df-before' }, before) : null,
      before && after ? el('span', { class: 'df-arrow' }, '→') : null,
      after ? el('span', { class: 'df-after' }, after) : null);
  }
  function row(c, i) {
    const kindText = { added: 'Added', removed: 'Removed', changed: 'Changed', moved: c.props.some(p => p.key === 'points') && c.type === 'pipe' ? 'Rerouted' : 'Moved' }[c.cat];
    const props = c.kind === 'changed' ? el('div', { class: 'df-props' }, c.props.slice(0, 8).map(p => el('div', { class: `df-prop${p.graphic ? ' g' : ''}` },
      el('span', { class: 'df-pl' }, p.label),
      p.note && !p.before ? el('span', { class: 'df-note' }, p.note) : [
        el('span', { class: 'df-before' }, p.before), el('span', { class: 'df-arrow' }, '→'), el('span', { class: 'df-after' }, p.after),
        p.note ? el('span', { class: 'df-note' }, p.note) : null]))) : null;
    const more = c.props.length > 8 ? el('div', { class: 'df-more faint' }, `+${c.props.length - 8} more`) : null;
    const r = el('div', {
      class: `df-row ${c.cat}${i === D.idx ? ' cur' : ''}`, role: 'listitem', tabindex: '0', dataset: { i: String(i) },
      onClick: () => focus(i), onDblclick: () => editChange(c),
      onMouseenter: () => setHover(i), onMouseleave: () => setHover(-1),
      onKeydown: e => {
        if (e.key === 'Enter') { e.preventDefault(); focus(i); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); step(1); focusRow(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); focusRow(); }
      },
    },
    el('div', { class: 'df-row-head' },
      el('span', { class: 'df-n', style: { background: COL[c.cat] } }, String(c.n)),
      icon(c.icon),
      el('span', { class: 'df-row-t truncate', title: c.title }, c.title),
      el('span', { class: 'df-row-s truncate' }, c.sub || ''),
      el('span', { class: `df-kind ${c.cat}` }, kindText),
      c.matchedBy === 'tag' ? el('span', { class: 'df-kind tag', title: 'Deleted and drawn again — matched by its tag' }, 'redrawn') : null),
    props, more);
    return r;
  }
  function focusRow() { const r = D.els.list && D.els.list.querySelector('.df-row.cur'); if (r) r.focus({ preventScroll: false }); }

  function renderFoot() {
    const E = D.els;
    E.foot.textContent = '';
    const d = doc();
    const clouds = (d.sheet.revClouds || []);
    const revs = Array.from(new Set(clouds.map(c => c.rev)));
    const can = D.target.kind === 'current' && canCloud(D.result);
    const info = clouds.length
      ? el('span', { class: 'df-foot-t' }, icon('cloud-rev'), `${plural(clouds.length, 'revision cloud')}${revs.length ? ` (rev ${revs.join(', ')})` : ''}`)
      : el('span', { class: 'df-foot-t faint' }, icon('cloud-rev'), 'No revision clouds on this sheet');
    const b1 = el('button', { type: 'button', class: 'btn btn-sm', disabled: !can }, el('span', { class: 'btn-icon', html: UI.icon('cloud-rev', 13) }), 'Cloud changes…');
    b1.setAttribute('data-tip', can ? 'Draw revision clouds with a delta triangle around the changed areas' : 'Compare against the current drawing to cloud its changes');
    b1.addEventListener('click', () => cloudDialog());
    const b2 = el('button', { type: 'button', class: 'btn btn-sm btn-primary' }, el('span', { class: 'btn-icon', html: UI.icon('git-branch', 13) }), 'Issue revision…');
    b2.setAttribute('data-tip', 'Issue a revision with clouds around these changes');
    b2.addEventListener('click', () => issueRevision());
    const more = iconBtn('more', 'Revision cloud options', ev => UI.dropdown(ev.currentTarget, cloudMenuItems(), { align: 'right' }));
    E.foot.append(info, el('div', { class: 'df-foot-btns' }, b1, b2, more));
  }

  function cloudMenuItems() {
    const d = doc();
    const clouds = d.sheet.revClouds || [];
    const revs = Array.from(new Set(clouds.map(c => c.rev)));
    return [
      { label: d.sheet.showRevClouds === false ? 'Show revision clouds' : 'Hide revision clouds', icon: d.sheet.showRevClouds === false ? 'eye' : 'eye-off', disabled: !clouds.length, onClick: () => toggleClouds() },
      '-',
      ...revs.map(rv => ({ label: `Remove clouds of rev ${rv || '—'}`, icon: 'trash', onClick: () => clearClouds(rv) })),
      { label: 'Remove all revision clouds', icon: 'trash', danger: true, disabled: !clouds.length, onClick: () => clearClouds() },
    ];
  }

  /* ================================================================================================================
   * Cloud / revision actions (one commit each)
   * ============================================================================================================== */

  function commit(label, fn) {
    const d = doc();
    fn(d);
    d.commit(label);
  }
  function clearClouds(rev) {
    const d = doc();
    const list = d.sheet.revClouds || [];
    const keep = rev === undefined ? [] : list.filter(c => c.rev !== rev);
    if (keep.length === list.length) return 0;
    commit(rev === undefined ? 'Remove revision clouds' : `Remove revision clouds (rev ${rev})`, x => x.setSheet({ revClouds: keep }));
    if (D.active) renderFoot();
    UI.toast(`${plural(list.length - keep.length, 'revision cloud')} removed`, { type: 'success' });
    return list.length - keep.length;
  }
  function toggleClouds() {
    const d = doc();
    const on = d.sheet.showRevClouds === false;
    commit(on ? 'Show revision clouds' : 'Hide revision clouds', x => x.setSheet({ showRevClouds: on }));
    if (D.active) renderFoot();
  }

  function nextRev() {
    const sh = doc().sheet;
    return PID.History && PID.History.nextRevisionCode ? PID.History.nextRevisionCode(sh) : 'A';
  }

  async function cloudDialog() {
    if (!D.result || D.target.kind !== 'current') return;
    const r = D.result;
    const f = {
      rev: UI.fieldControl({ key: 'rev', label: 'Revision in the delta triangle', half: true }, nextRev()),
      moves: UI.fieldControl({ key: 'moves', label: 'Include moved / rerouted items', type: 'checkbox' }, true),
      clear: UI.fieldControl({ key: 'clear', label: 'Remove clouds of earlier revisions', type: 'checkbox' }, true),
    };
    f.rev.control.classList.add('mono');
    const preview = el('div', { class: 'df-dlg-note' });
    const upd = () => { const o = { moves: f.moves.get() }, c = cloudable(r, o); preview.textContent = `${plural(cloudBoxes(r, o).length, 'cloud')} around ${plural(c.list.length, 'change')}.${cloudNotes(c)}`; };
    f.moves.control.addEventListener('change', upd);
    upd();
    UI.modal({
      title: 'Cloud the changes', width: 440, className: 'modal-form df-dlg',
      body: el('div', { class: 'stack' }, el('div', { class: 'dialog-message dim' }, `Draws revision clouds with a delta triangle around the changes since ${refLabel(D.base)}.`),
        el('div', { class: 'form-grid' }, f.rev.el), f.moves.el, f.clear.el, preview),
      buttons: [{ label: 'Cancel' }, {
        label: 'Draw clouds', primary: true, icon: 'cloud-rev', onClick: () => {
          const rev = String(f.rev.get() || '').trim();
          if (!rev) { f.rev.setError('Enter a revision code.'); return false; }
          let n = 0;
          commit(`Revision clouds (rev ${rev})`, () => { n = placeClouds(r, rev, { moves: f.moves.get(), clearOther: f.clear.get() }); });
          UI.toast(`${plural(n, 'revision cloud')} drawn`, { type: 'success' });
          if (D.active) renderFoot();
          return true;
        },
      }],
    });
  }

  const REV_DESC = ['ISSUED FOR REVIEW', 'ISSUED FOR APPROVAL', 'ISSUED FOR DESIGN', 'ISSUED FOR CONSTRUCTION', 'REVISED AS PER COMMENTS', 'ISSUED FOR HAZOP', 'ISSUED FOR INFORMATION', 'AS BUILT'];

  /** Issue a revision with clouds around everything changed since the last issued revision (one undo step; the
   *  saved revision version contains the clouds). Resolves the revision row or null. */
  async function issueRevision() {
    const d = doc();
    if (!d || !PID.History || !PID.History.issueRevision) return null;
    if (!PID.app.project) { UI.toast('Open or create a project first.', { type: 'warn' }); return null; }
    // compare with: the From version of an open compare, else the last issued revision, else the last named version
    const baseV = (D.active && D.base && D.base.kind === 'version') ? versionList().find(v => v.id === D.base.id) : (latestRevision() || versionList().find(v => !v.auto) || null);
    if (!baseV) {
      UI.toast('No earlier revision or saved version to compare with — this issues the first revision without clouds.', { type: 'info', timeout: 3500 });
      return PID.History.issueRevision();
    }
    let r;
    try { r = await computeFor({ kind: 'version', id: baseV.id }, CURRENT); } catch (e) { UI.toast(e.message, { type: 'error' }); return null; }
    const sh = d.sheet;
    const revs = sh.revisions || [];
    const prev = revs[revs.length - 1] || {};
    const tb = sh.titleBlock || {};
    const listId = PID.uid('dfrev');
    const lastDesc = String(prev.description || '').toUpperCase();
    const sugg = !lastDesc ? 'ISSUED FOR REVIEW' : /REVIEW|COMMENT/.test(lastDesc) ? 'ISSUED FOR APPROVAL' : /APPROVAL/.test(lastDesc) ? 'ISSUED FOR CONSTRUCTION' : 'REVISED AS PER COMMENTS';
    const f = {
      rev: UI.fieldControl({ key: 'rev', label: 'Revision', required: true, half: true }, nextRev()),
      date: UI.fieldControl({ key: 'date', label: 'Date', type: 'date', half: true }, PID.fmtDay ? PID.fmtDay(Date.now()) : new Date().toISOString().slice(0, 10)),
      description: UI.fieldControl({ key: 'description', label: 'Description', required: true }, sugg),
      by: UI.fieldControl({ key: 'by', label: 'By', half: true, placeholder: 'Initials' }, prev.by || tb.drawnBy || ''),
      checked: UI.fieldControl({ key: 'checked', label: 'Checked', half: true, placeholder: 'Initials' }, prev.checked || tb.checkedBy || ''),
      clouds: UI.fieldControl({ key: 'clouds', label: 'Draw revision clouds around the changes', type: 'checkbox' }, canCloud(r)),
      moves: UI.fieldControl({ key: 'moves', label: 'Include moved / rerouted items', type: 'checkbox' }, true),
      clear: UI.fieldControl({ key: 'clear', label: 'Remove clouds of earlier revisions', type: 'checkbox' }, true),
    };
    f.rev.control.classList.add('mono');
    f.description.control.setAttribute('list', listId);
    f.description.control.addEventListener('blur', () => f.description.set(String(f.description.get() || '').toUpperCase()));
    const c = r.counts;
    const summary = el('div', { class: 'df-dlg-sum' },
      el('div', { class: 'df-dlg-sum-t' }, `Changes since ${refLabel({ kind: 'version', id: baseV.id })}`),
      el('div', { class: 'df-chips static' },
        ['added', 'removed', 'changed', 'moved'].map(k => el('span', { class: `df-chip ${k} on${c[k] ? '' : ' zero'}` }, el('span', { class: 'df-dot' }), el('b', null, String(c[k])), ` ${k}`))),
      c.sheet ? el('div', { class: 'faint small' }, `+ ${plural(c.sheet, 'sheet, title block or layer change')}`) : null);
    const preview = el('div', { class: 'df-dlg-note' });
    const upd = () => {
      const on = f.clouds.get();
      f.moves.control.disabled = !on; f.clear.control.disabled = !on;
      const o = { moves: f.moves.get() };
      preview.textContent = on ? `${plural(cloudBoxes(r, o).length, 'cloud')} will be drawn.${cloudNotes(cloudable(r, o))}` : 'No clouds will be drawn.';
    };
    [f.clouds, f.moves].forEach(x => x.control.addEventListener('change', upd));
    upd();
    const showBtn = el('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, el('span', { class: 'btn-icon', html: UI.icon('diff', 13) }), 'Review changes first');
    let modal = null;
    showBtn.addEventListener('click', () => { modal.close(); start({ base: { kind: 'version', id: baseV.id }, target: CURRENT }); });
    const body = el('div', { class: 'stack loose df-rev-dialog' },
      el('div', { class: 'dialog-message dim' }, 'Adds the revision-table row, sets the title-block revision and saves a version flagged with it — with revision clouds and delta triangles around what changed.'),
      summary,
      el('div', { class: 'form-grid' }, f.rev.el, f.date.el, f.description.el, f.by.el, f.checked.el, el('datalist', { id: listId }, REV_DESC.map(x => el('option', { value: x })))),
      f.clouds.el, el('div', { class: 'df-sub' }, f.moves.el, f.clear.el), preview, showBtn);
    return new Promise(resolve => {
      let out = null;
      modal = UI.modal({
        title: 'Issue revision with clouds', body, width: 540, className: 'modal-form df-dlg',
        buttons: [{ label: 'Cancel' }, {
          label: 'Issue revision', primary: true, icon: 'git-branch', onClick: () => {
            const code = String(f.rev.get() || '').trim();
            let bad = null;
            f.rev.setError(''); f.description.setError('');
            if (!code) { f.rev.setError('Enter a revision code.'); bad = f.rev; }
            else if (revs.some(x => String(x.rev).trim().toLowerCase() === code.toLowerCase())) { f.rev.setError(`Revision ${code} already exists.`); bad = f.rev; }
            if (!String(f.description.get() || '').trim()) { f.description.setError('Enter a description.'); bad = bad || f.description; }
            if (bad) { bad.control.focus(); return false; }
            out = { rev: code, date: f.date.get(), description: f.description.get(), by: f.by.get(), checked: f.checked.get(), approved: prev.approved || tb.approvedBy || '', clouds: f.clouds.get(), moves: f.moves.get(), clear: f.clear.get() };
            return true;
          },
        }],
        onClose: async () => {
          if (!out) { resolve(null); return; }
          // clouds go into the revision's own commit (one undo step, part of the saved revision version)
          let revClouds = null;
          if (out.clouds) revClouds = cloudList(r, out.rev, { moves: out.moves, clearOther: out.clear }).list;
          else if (out.clear) revClouds = (d.sheet.revClouds || []).filter(x => x.rev === out.rev);
          const row = await PID.History.issueRevision({ rev: out.rev, date: out.date, description: out.description, by: out.by, checked: out.checked, approved: out.approved,
            sheetPatch: revClouds ? { revClouds } : null });
          if (row && revClouds && JSON.stringify(d.sheet.revClouds || []) !== JSON.stringify(revClouds)) { d.setSheet({ revClouds }); d.commit(`Revision clouds ${out.rev}`); } // older History
          if (D.active) { D.base = latestRevision() ? { kind: 'version', id: latestRevision().id } : D.base; await refresh(); }
          resolve(row);
        },
      });
    });
  }

  /* ================================================================================================================
   * Menus, commands, init
   * ============================================================================================================== */

  function menuItems(cmd) {
    const c = cmd || ((name, label, ic) => ({ label, icon: ic, onClick: () => PID.Commands.run(name) }));
    return [
      c('diff.compare', 'Compare versions on the sheet…', 'diff'),
      c('diff.compareRevision', 'Changes since last revision', 'git-branch'),
      c('diff.issueRevision', 'Issue revision with clouds…', 'cloud-rev'),
      c('diff.toggleClouds', 'Show revision clouds', 'cloud-rev'),
      c('diff.clearClouds', 'Remove revision clouds…', 'trash'),
    ];
  }

  function registerCommands() {
    const C = PID.Commands;
    const reg = (name, def) => C.register(name, Object.assign({ group: 'history' }, def));
    const hasVersions = () => !!(doc() && versionList().length);
    reg('diff.compare', { label: 'Compare versions on the sheet…', icon: 'diff', checked: () => D.active, enabled: () => D.active || hasVersions(), run: () => (D.active ? stop() : start()) });
    reg('diff.compareRevision', {
      label: 'Changes since last revision', icon: 'git-branch', enabled: () => !!latestRevision(),
      run: () => { const v = latestRevision(); if (v) start({ base: { kind: 'version', id: v.id }, target: CURRENT }); },
    });
    reg('diff.next', { label: 'Next change', icon: 'chevron-down', enabled: () => D.active, run: () => step(1) });
    reg('diff.prev', { label: 'Previous change', icon: 'chevron-up', enabled: () => D.active, run: () => step(-1) });
    reg('diff.close', { label: 'Close compare', icon: 'x', enabled: () => D.active, run: () => stop() });
    reg('diff.issueRevision', { label: 'Issue revision with clouds…', icon: 'cloud-rev', enabled: () => !!PID.app.project, run: () => issueRevision() });
    reg('diff.toggleClouds', {
      label: 'Show revision clouds', icon: 'cloud-rev', enabled: () => !!(doc() && (doc().sheet.revClouds || []).length),
      checked: () => !!(doc() && (doc().sheet.revClouds || []).length && doc().sheet.showRevClouds !== false), run: () => toggleClouds(),
    });
    reg('diff.clearClouds', {
      label: 'Remove revision clouds…', icon: 'trash', enabled: () => !!(doc() && (doc().sheet.revClouds || []).length),
      run: async () => {
        const n = (doc().sheet.revClouds || []).length;
        if (await UI.confirm(`Remove all ${plural(n, 'revision cloud')} from this sheet? (You can undo this.)`, { title: 'Remove revision clouds', okLabel: 'Remove', danger: true })) clearClouds();
      },
    });
    // a free shortcut for compare (checked again once every module has registered its own)
    const want = 'Alt+Shift+F';
    const owned = () => C.all().some(x => x.name !== 'diff.compare' && [].concat(x.shortcut || []).some(s => String(s).toLowerCase() === want.toLowerCase()));
    const assign = () => { const cur = C.get('diff.compare'); if (cur && !owned() && !cur.shortcut) C.register('diff.compare', Object.assign({}, cur, { shortcut: want })); };
    assign();
    bus.on('app:ready', () => {
      const cur = C.get('diff.compare');
      if (cur && cur.shortcut && owned()) C.register('diff.compare', Object.assign({}, cur, { shortcut: undefined }));
    });
  }

  function init() {
    if (D.inited) return Diff;
    D.inited = true;
    registerCommands();
    if (ed() && ed().registerTool) ed().registerTool('diff', DiffTool);
    redrawLiveClouds();
    bus.on('sheet:render', e => {
      const L = ed() && ed().layers;
      if (e && L && e.layer === L.sheet) redrawLiveClouds();
    });
    // the layer 'Revision clouds' was changed, by hand or by undo / redo
    bus.on('doc:change', e => { if (e && (e.kind === 'reset' || (e.kind === 'settings' && e.keys && e.keys.includes('layers')))) redrawLiveClouds(); });
    bus.on('view:change', () => { if (D.active) scheduleMarks(); });
    bus.on('doc:commit', () => {
      if (!D.active) return;
      clearTimeout(D.dirtyTimer);
      D.dirtyTimer = setTimeout(() => { if (D.active && (D.target.kind === 'current' || D.base.kind === 'current')) refresh(); else renderFoot(); }, 150);
    });
    bus.on('doc:loaded', e => {
      if (!D.active) return;
      const reason = e && e.reason;
      if (reason === 'open' || reason === 'new' || reason === 'import') { stop(); return; }
      clearTimeout(D.dirtyTimer);
      D.dirtyTimer = setTimeout(() => refresh({ fit: reason === 'sheet' }), 60);
    });
    bus.on('project:opened', () => { D.cache.clear(); if (D.active) stop(); D.base = null; D.target = null; });
    bus.on('tool:change', e => {
      if (!D.active || !e || e.name === 'diff') return;
      // leaving the read-only compare tool: a static To state cannot stay on screen while editing
      if (D.staticOn) stop();
      else if (D.els.dock) D.els.dock.classList.add('editing');
    });
    bus.on('view3d:change', e => { if (e && e.active && D.active) stop(); });
    return Diff;
  }

  const Diff = {
    init, start, stop, refresh, step, focus, next: () => step(1), prev: () => step(-1),
    isActive: () => D.active, result: () => D.result, compute, slice, issueRevision, cloudBoxes, placeClouds, clearClouds,
    toggleClouds, cloudPath, drawClouds, menuItems, COLORS: COL, _state: D,
  };
  PID.Diff = Diff;
})(window.PID);
