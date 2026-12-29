/* P&ID Designer — sheets.js
 * Multi-sheet projects: a project holds several drawing sheets shown as tabs under the canvas (add, rename, reorder by
 * drag, duplicate, delete). Each sheet has its own sheet frame / title block (drawing number, "1 OF 3" sheet number,
 * revisions). Off-page connectors link across sheets (TO / FROM <drawing no.> (ZONE C4) kept up to date), a
 * double-click on a linked connector jumps to its partner. Project-wide reports, navigator / find, multi-page print
 * (PDF), whole-project 3D, Check rules for connector links, and AutoDraw splitting a too-large process onto sheets.
 *
 * Data model (doc.data.sheets, see model.js migrateSheets):
 *   { v: 1, active: 'sh_…', list: [{ id, name, sheet: null|{…}, items: null|[…] }] }
 * The ACTIVE sheet lives in doc.data.sheet / doc.data.items (so every other module keeps working unchanged); its
 * list entry holds null. Other entries keep their own sheet + items. No `sheets` key = a single-sheet drawing.
 * Switching sheets = doc.load(json, 'sheet') (History ignores that reason: navigation is not an undo step); every
 * structural change (add / delete / rename / move / link) is one doc.commit.
 *
 * Public API: PID.Sheets = { init, list, count, isMulti, activeId, switchTo, next, prev, add, duplicate, remove,
 *   rename, move, properties, link, unlink, partnerOf, jumpToPartner, sheetJSON, zoneOf, navigator, reports,
 *   printDialog, printAll, plantDoc, select3D, propsSection, contextItems, splitTopology, LINKABLE }
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const C = PID.Commands;
  const bus = PID.bus;
  const G = PID.Geom;
  const MM = PID.MM;

  /** Connector symbols that can link to a partner on another sheet. dir: 'out' (TO) | 'in' (FROM) | 'any'. */
  const LINKABLE = {
    'conn.offpage.to': { dir: 'out', field: 'ref', word: 'TO' },
    'conn.offpage.from': { dir: 'in', field: 'ref', word: 'FROM' },
    'conn.continuation': { dir: 'any', field: 'dwg', word: '' },
  };
  const AUTO_SHEETNO = /^\s*\d+\s*(OF|\/)\s*\d+\s*$/i;
  const ZONE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // as sheet.js (ISO 5457 omits I and O)
  const SHARED_TB = ['company', 'project', 'client'];
  const LS_PREFS = 'pid.sheets';
  const LS_ACTIVE = 'pid.sheets.active.';
  const ID_PREFIX = { component: 'c', pipe: 'p', text: 't', shape: 's', block: 'b' };

  const st = {
    inited: false,
    bar: null, tabsEl: null, infoEl: null, prevBtn: null, nextBtn: null,
    views: new Map(),          // sheet id -> visible world box (per session)
    sigs: null,                // sheet id -> content signature at the last commit / load (multi-sheet only)
    lastActive: null,
    lastTB: null,              // shared title-block fields of the active sheet at the last commit / load
    wrapped: new WeakSet(),
    syncing: false,
    switching: false,
    ringTimer: 0,
    drag: null,
    renaming: null,
    plant: null,               // {rev, doc} cache for the whole-project 3D
    prefs: { three: true, split: true },
  };

  /* ================================================================================================================
   * Small helpers
   * ============================================================================================================== */

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v, d = '') => (v === null || v === undefined ? d : String(v));
  const doc = () => (PID.app && PID.app.doc) || null;
  const editor = () => (PID.Editor && PID.Editor.svg ? PID.Editor : null);
  const project = () => (PID.app && PID.app.project) || null;
  const esc = s => PID.escapeHTML(str(s));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function safe(fn, fallback) {
    try { return fn(); } catch (e) { console.error('[PID.Sheets]', e); return fallback; }
  }
  function toast(message, type = 'info', timeout) {
    if (UI && UI.toast) UI.toast(message, timeout ? { type, timeout } : { type });
  }
  function lsGet(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage blocked */ }
  }
  function logActivity(kind, text, data) {
    const H = PID.History;
    if (H && typeof H.log === 'function') safe(() => H.log(kind, text, data));
  }
  function svgNode(markup) {
    const t = document.createElement('template');
    t.innerHTML = markup;
    return t.content.firstChild;
  }
  const icon = (name, size = 14) => svgNode(UI.icon(name, size));
  const linkSpec = it => (it && it.type === 'component' ? LINKABLE[it.symbol] || null : null);
  const tbOf = sh => (sh && isObj(sh.titleBlock) ? sh.titleBlock : {});

  /* ================================================================================================================
   * Model
   * ============================================================================================================== */

  function store(d) {
    d = d || doc();
    const s = d && d.data && d.data.sheets;
    return isObj(s) && Array.isArray(s.list) && s.list.length ? s : null;
  }
  function count(d) { const s = store(d); return s ? s.list.length : 1; }
  function isMulti(d) { return count(d) > 1; }
  function activeId(d) { const s = store(d); return s ? s.active : null; }

  /** Sheets of the project in tab order: [{id, name, index, active, sheet, items, entry}] (the active one is live). */
  function list(d) {
    d = d || doc();
    if (!d) return [];
    const s = store(d);
    if (!s) return [{ id: null, name: 'Sheet 1', index: 0, active: true, sheet: d.sheet, items: d.items, entry: null }];
    return s.list.map((e, i) => {
      const live = e.id === s.active;
      return { id: e.id, name: e.name, index: i, active: live, sheet: live ? d.sheet : (e.sheet || {}), items: live ? d.items : (e.items || []), entry: e };
    });
  }
  function infoOf(d, id) {
    const all = list(d);
    return all.find(s => (id ? s.id === id : s.active)) || null;
  }
  const dwgNo = sh => str(tbOf(sh.sheet).drawingNo).trim() || sh.name;
  const sheetLabel = sh => (str(tbOf(sh.sheet).drawingNo).trim() ? `${sh.name} · ${tbOf(sh.sheet).drawingNo}` : sh.name);

  /** Create the multi-sheet structure for a single-sheet drawing (no event; the caller commits). */
  function ensure(d) {
    let s = store(d);
    if (s) return s;
    const id = 'sh_1'; // not a random one: every computer that has the drawing gives its only sheet the same
    d.data.sheets = { v: 1, active: id, list: [{ id, name: 'Sheet 1', sheet: null, items: null }] };
    return d.data.sheets;
  }

  /** doc.toJSON() with the active sheet's content also stored in its list entry (every entry complete). */
  function packedJSON(d) {
    const json = d.toJSON();
    const s = json.sheets;
    if (isObj(s) && Array.isArray(s.list)) {
      const cur = s.list.find(e => e.id === s.active);
      if (cur) { cur.sheet = json.sheet; cur.items = json.items; }
    }
    return json;
  }
  /** Make entry `id` of a packed JSON the active sheet. */
  function activate(json, id) {
    const s = json.sheets;
    const e = s.list.find(x => x.id === id) || s.list[0];
    json.sheet = e.sheet || PID.Model.defaultSheet();
    json.items = e.items || [];
    e.sheet = null; e.items = null;
    s.active = e.id;
    return json;
  }

  /** Single-sheet document JSON of one sheet (export, thumbnails, reports). `base` = a doc.toJSON() to reuse. */
  function sheetJSON(d, id, base) {
    d = d || doc();
    base = base || d.toJSON();
    const out = Object.assign({}, base);
    delete out.sheets;
    const s = base.sheets;
    if (isObj(s) && id && id !== s.active) {
      const e = s.list.find(x => x.id === id);
      if (e) { out.sheet = e.sheet; out.items = e.items || []; }
    }
    return out;
  }

  /** Grid zone ('C4') of a world point on a sheet, as drawn by sheet.js; '' when the zones are hidden. */
  function zoneOf(sh, x, y) {
    if (!sh || sh.showZones === false) return '';
    const W = +sh.width || 1587, H = +sh.height || 1123;
    const fr = PID.Sheet && PID.Sheet.frame ? PID.Sheet.frame({ sheet: sh }) : { x: 0, y: 0, w: W, h: H };
    const nx = Math.max(2, Math.round(W / (50 * MM) / 2) * 2);
    const ny = Math.max(2, Math.round(H / (50 * MM) / 2) * 2);
    const i = PID.clamp(Math.floor((x - fr.x) / (fr.w / nx)), 0, nx - 1);
    const j = PID.clamp(Math.floor((y - fr.y) / (fr.h / ny)), 0, ny - 1);
    const letter = ZONE_LETTERS[j % ZONE_LETTERS.length] + (j >= ZONE_LETTERS.length ? String(Math.floor(j / ZONE_LETTERS.length)) : '');
    return letter + (i + 1);
  }

  /** Next drawing number after `base` that is not taken: 'PID-001' -> 'PID-002' (padding kept). */
  function bumpNo(base, taken) {
    base = str(base).trim() || 'PID-001';
    const m = /^(.*?)(\d+)(\D*)$/.exec(base);
    if (!m) {
      let k = 2;
      while (taken.has(`${base}-${k}`.toUpperCase())) k++;
      return `${base}-${k}`;
    }
    let max = +m[2];
    for (const t of taken) {
      const q = /^(.*?)(\d+)(\D*)$/.exec(t);
      if (q && q[1].toUpperCase() === m[1].toUpperCase() && q[3].toUpperCase() === m[3].toUpperCase()) max = Math.max(max, +q[2]);
    }
    return m[1] + String(max + 1).padStart(m[2].length, '0') + m[3];
  }
  function uniqueName(names, base) {
    const set = new Set(names.map(n => n.toLowerCase()));
    if (!set.has(base.toLowerCase())) return base;
    for (let k = 2; ; k++) if (!set.has(`${base} ${k}`.toLowerCase())) return `${base} ${k}`;
  }

  /** "1 OF 3" sheet numbers on every sheet whose number is automatic (empty or 'n OF m'). Works on packed JSON. */
  function renumberJSON(json) {
    const L = json.sheets.list;
    L.forEach((e, i) => {
      const sh = e.sheet;
      if (!sh) return;
      const tb = isObj(sh.titleBlock) ? sh.titleBlock : (sh.titleBlock = {});
      const want = `${i + 1} OF ${L.length}`;
      if (!str(tb.sheetNo).trim() || AUTO_SHEETNO.test(tb.sheetNo)) tb.sheetNo = want;
    });
  }
  /** Same on the live doc (active sheet through setSheet so it re-renders). */
  function renumberLive(d) {
    const all = list(d);
    all.forEach((sh, i) => {
      const tb = tbOf(sh.sheet);
      const want = `${i + 1} OF ${all.length}`;
      if (str(tb.sheetNo) === want || !(!str(tb.sheetNo).trim() || AUTO_SHEETNO.test(tb.sheetNo))) return;
      if (sh.active) d.setSheet({ titleBlock: { sheetNo: want } });
      else sh.entry.sheet.titleBlock = Object.assign({}, tb, { sheetNo: want });
    });
  }

  /** Deep copy of items with fresh ids (pipe ends and tees remapped, cross-sheet links dropped). */
  function cloneItemsFresh(items) {
    const map = new Map();
    const out = PID.clone(items || []).filter(isObj);
    for (const it of out) {
      const id = PID.uid(ID_PREFIX[it.type] || 'i');
      map.set(it.id, id);
      it.id = id;
    }
    for (const it of out) {
      if (it.type === 'pipe') {
        for (const end of ['from', 'to']) if (it[end] && it[end].item) it[end] = map.has(it[end].item) ? Object.assign({}, it[end], { item: map.get(it[end].item) }) : null;
      }
      if (linkSpec(it) && it.props) { it.props.linkSheet = ''; it.props.linkItem = ''; }
    }
    return out;
  }

  /** Content signature per sheet (undo / redo: find the sheet a step changed). */
  function sheetSigs(d) {
    const m = new Map();
    for (const sh of list(d)) m.set(sh.id || '_', JSON.stringify([sh.items, sh.sheet]));
    return m;
  }
  // the own fields of a title block template (contract no. …) go with company, client and project
  const sharedKeys = sh => SHARED_TB.concat(((sh && sh.tbTemplate && sh.tbTemplate.fields) || []).map(f => f.key));
  const pickTB = sh => { const tb = tbOf(sh); const o = {}; sharedKeys(sh).forEach(k => { o[k] = str(tb[k]); }); return o; };

  function noteState(d) {
    st.lastActive = activeId(d);
    st.sigs = isMulti(d) ? sheetSigs(d) : null;
    st.lastTB = pickTB(d.sheet);
  }

  /* ================================================================================================================
   * Commit wrapper: cross-sheet bookkeeping just before every commit of the app document
   * ============================================================================================================== */

  function wrapDoc(d) {
    if (!d || st.wrapped.has(d)) return;
    st.wrapped.add(d);
    const commit = d.commit;
    d.commit = function () {
      if (this.dirty && store(this) && !st.syncing) {
        st.syncing = true;
        try { syncShared(this); syncLinks(this); } catch (e) { console.error('[PID.Sheets] sync failed:', e); } finally { st.syncing = false; }
      }
      return commit.apply(this, arguments);
    };
    // tags and loop numbers are unique across the project: new numbers continue after every sheet's highest
    d.tagItems = function () { return [].concat(...list(this).map(s => s.items)); };
  }

  /** Company / project / client typed on one sheet follow on the sheets that had the same value. */
  function syncShared(d) {
    const s = store(d);
    if (!s || !st.lastTB || st.lastActive !== s.active) return;
    const now = pickTB(d.sheet);
    for (const k of Object.keys(now)) {
      if (now[k] === str(st.lastTB[k])) continue;
      for (const e of s.list) {
        if (e.id === s.active || !e.sheet) continue;
        const tb = isObj(e.sheet.titleBlock) ? e.sheet.titleBlock : (e.sheet.titleBlock = {});
        if (str(tb[k]) === str(st.lastTB[k]) || !str(tb[k]).trim()) tb[k] = now[k];
      }
    }
  }

  /** Item + sheet info for a {sheet, item} reference. */
  function findRef(d, sheetId, itemId) {
    const sh = infoOf(d, sheetId);
    if (!sh || (sheetId && sh.id !== sheetId)) return null;
    const it = (sh.items || []).find(x => x && x.id === itemId);
    return it ? { sh, it } : null;
  }

  /** Partner of a linked connector: {sh, it, ok, problem} | null when not linked. ok = partner links back. */
  function partnerOf(d, it, ownSheetId) {
    d = d || doc();
    return partnerIn(list(d), it, ownSheetId || activeId(d));
  }
  function partnerIn(all, it, own) {
    const p = it && it.props;
    if (!p || !str(p.linkSheet) || !str(p.linkItem)) return null;
    const sh = all.find(s => s.id === p.linkSheet);
    if (!sh) return { sh: null, it: null, ok: false, problem: 'sheet' };
    const other = (sh.items || []).find(x => x && x.id === p.linkItem);
    if (!other || !linkSpec(other)) return { sh, it: null, ok: false, problem: 'item' };
    const back = other.props || {};
    const ok = back.linkSheet === own && back.linkItem === it.id;
    return { sh, it: other, ok, problem: ok ? null : 'oneway' };
  }

  /** Text a linked connector shows: 'TO PID-002 (ZONE C4)'. */
  function refText(it, sh, partner) {
    const spec = linkSpec(it);
    const z = zoneOf(sh.sheet, partner.x, partner.y);
    const core = z ? `${dwgNo(sh)} (ZONE ${z})` : dwgNo(sh);
    return spec && spec.word ? `${spec.word} ${core}` : core;
  }

  function setProps(d, sh, it, patch) {
    if (sh.active) d.update(it.id, { props: patch });
    else { it.props = Object.assign({}, it.props || {}, patch); d.dirty = true; }
  }

  /** Line number of the pipe attached to a component (for continuation arrows). */
  function attachedLineNo(items, id) {
    const p = (items || []).find(x => x && x.type === 'pipe' && ((x.from && x.from.item === id) || (x.to && x.to.item === id)) && str(x.lineNo).trim());
    return p ? str(p.lineNo).trim() : '';
  }

  /** What the texts of the linked connectors have to be (partner drawing no. + zone): [{sh, it, patch}]. all = sheets as list() gives
   *  them. Also for a merged drawing, so that every computer comes to the same (js/merge-lib.js). */
  function linkTexts(all) {
    const out = [];
    for (const sh of all) {
      for (const it of sh.items || []) {
        const spec = linkSpec(it);
        if (!spec) continue;
        const pr = partnerIn(all, it, sh.id);
        if (!pr || !pr.it) continue;
        const p = it.props || {};
        const patch = {};
        const want = refText(it, pr.sh, pr.it);
        if (str(p[spec.field]) !== want) patch[spec.field] = want;
        const q = pr.it.props || {};
        if (spec.field === 'ref' && !str(p.stream).trim() && str(q.stream).trim()) patch.stream = q.stream;
        if (it.symbol === 'conn.continuation' && !str(p.line).trim()) {
          const ln = attachedLineNo(sh.items, it.id) || str(q.line).trim() || attachedLineNo(pr.sh.items, pr.it.id);
          if (ln) patch.line = ln;
        }
        if (Object.keys(patch).length) out.push({ sh, it, patch });
      }
    }
    return out;
  }
  /** Bring every linked connector's reference text up to date. */
  function syncLinks(d) {
    if (!isMulti(d)) return 0;
    let n = 0;
    for (let turn = 0; turn < 3; turn++) { // a name that was filled in may be missing at the other end
      const l = linkTexts(list(d));
      if (!l.length) break;
      for (const x of l) setProps(d, x.sh, x.it, x.patch);
      n += l.length;
    }
    return n;
  }

  /* ================================================================================================================
   * Loading a sheet into the app document
   * ============================================================================================================== */

  function settle(d) {
    const E = editor();
    if (E && E.editing) safe(() => E.closeEditor(true));
    if (E && E.dragging && typeof E.cancelDrag === 'function') safe(() => E.cancelDrag());
    if (d && d.dirty) d.commit('Edit');
  }

  /** doc.load(json, 'sheet'); with a label the change is committed as one undo step (structural operations). */
  function loadJSON(d, json, label) {
    const prevSig = d._committedSig;
    st.switching = true;
    try { d.load(json, 'sheet'); } finally { st.switching = false; }
    if (label) {
      d._committedSig = prevSig; // the commit compares with the state before the operation
      d.dirty = true;
      d.commit(label);
    }
  }

  function saveView(id) {
    const E = editor();
    if (!E || !id) return;
    const b = safe(() => E.visibleBounds(), null);
    if (b && b.w > 0 && b.h > 0) st.views.set(id, b);
  }
  function restoreView(id) {
    const E = editor();
    if (!E) return;
    const b = st.views.get(id);
    if (b) safe(() => E.fitBox(b, { margin: 0 }));
    else safe(() => E.zoomFit());
  }

  function rememberActive() {
    const p = project(), d = doc();
    if (p && p.id && d) lsSet(LS_ACTIVE + p.id, activeId(d));
  }

  /** Show another sheet. opts: {quiet, noSave (do not store the current view), fit} */
  function switchTo(id, opts = {}) {
    const d = doc();
    const s = store(d);
    if (!d || !s || !id || id === s.active || !s.list.some(e => e.id === id)) return false;
    settle(d);
    if (!opts.noSave) saveView(s.active);
    const json = activate(packedJSON(d), id);
    loadJSON(d, json, null);
    afterSwitch(id, opts);
    return true;
  }
  function afterSwitch(id, opts = {}) {
    const d = doc();
    const E = editor();
    if (E) safe(() => E.clearSelection());
    if (opts.fit) { st.views.delete(id); safe(() => E && E.zoomFit()); } else restoreView(id);
    rememberActive();
    renderBar();
    revealActiveTab();
    bus.emit('sheets:change', { active: id, reason: opts.reason || 'switch' });
    if (!opts.quiet && d) {
      const sh = infoOf(d, id);
      if (sh && E) E.setStatus(`${sh.name} — sheet ${sh.index + 1} of ${count(d)}${str(tbOf(sh.sheet).drawingNo) ? ' · ' + tbOf(sh.sheet).drawingNo : ''}`);
    }
  }

  function step(delta) {
    const d = doc();
    const all = list(d);
    if (all.length < 2) return false;
    const i = all.findIndex(s => s.active);
    return switchTo(all[(i + delta + all.length) % all.length].id);
  }
  const next = () => step(1);
  const prev = () => step(-1);

  /* ================================================================================================================
   * Structural operations (one undo step each)
   * ============================================================================================================== */

  function newSheetFrom(cur, taken) {
    const sh = PID.clone(cur || PID.Model.defaultSheet());
    const tb = isObj(sh.titleBlock) ? sh.titleBlock : (sh.titleBlock = {});
    tb.drawingNo = bumpNo(tb.drawingNo, taken);
    tb.subtitle = '';
    tb.sheetNo = '';
    sh.revisions = [];
    delete sh.revClouds; // revision clouds and notes belong to the drawing they were made on
    delete sh.showRevClouds;
    if (Array.isArray(sh.notes)) sh.notes = [];
    return sh;
  }

  /** Add a sheet after the current one (or `opts.after`). opts: {name, duplicate: sheetId|true, sheet, items, quiet} */
  function add(opts = {}) {
    const d = doc();
    if (!d) return null;
    settle(d);
    ensure(d);
    saveView(activeId(d));
    const json = packedJSON(d);
    const L = json.sheets.list;
    const cur = L.find(e => e.id === json.sheets.active);
    const at = opts.after ? Math.max(0, L.findIndex(e => e.id === opts.after)) : L.indexOf(cur);
    const taken = new Set(L.map(e => str(tbOf(e.sheet).drawingNo).trim().toUpperCase()).filter(Boolean));
    const dupId = opts.duplicate === true ? cur.id : opts.duplicate;
    const src = dupId ? L.find(e => e.id === dupId) : null;
    let sheet, items, name;
    if (src) {
      sheet = PID.clone(src.sheet);
      const tb = isObj(sheet.titleBlock) ? sheet.titleBlock : (sheet.titleBlock = {});
      tb.drawingNo = bumpNo(tb.drawingNo, taken);
      tb.sheetNo = '';
      items = cloneItemsFresh(src.items);
      name = uniqueName(L.map(e => e.name), `${src.name} copy`);
    } else {
      sheet = opts.sheet ? PID.clone(opts.sheet) : newSheetFrom(cur.sheet, taken);
      items = opts.items ? PID.clone(opts.items) : [];
      name = uniqueName(L.map(e => e.name), opts.name || `Sheet ${L.length + 1}`);
    }
    const e = { id: PID.uid('sh'), name, sheet, items };
    L.splice(at + 1, 0, e);
    renumberJSON(json);
    activate(json, e.id);
    loadJSON(d, json, src ? `Duplicate sheet “${src.name}”` : `Add sheet “${name}”`);
    afterSwitch(e.id, { fit: true, quiet: true, reason: 'add' });
    if (!opts.quiet) toast(src ? `Duplicated “${src.name}” as ${name} (${tbOf(d.sheet).drawingNo})` : `Added ${name} — ${tbOf(d.sheet).drawingNo}`, 'success');
    return e.id;
  }
  const duplicate = id => add({ duplicate: id || true });

  /** Delete a sheet (asks first). Links pointing at it are removed. */
  async function remove(id, opts = {}) {
    const d = doc();
    if (!d || !isMulti(d)) { toast('A project needs at least one sheet.', 'warn'); return false; }
    const sh = infoOf(d, id || activeId(d));
    if (!sh) return false;
    const n = (sh.items || []).length;
    if (!opts.force) {
      const ok = await UI.confirm(
        `Delete ${sh.name}${str(tbOf(sh.sheet).drawingNo) ? ' (' + tbOf(sh.sheet).drawingNo + ')' : ''}${n ? ` and its ${plural(n, 'item')}` : ''}? Off-page connectors linked to it are unlinked. You can undo this.`,
        { title: 'Delete sheet', okLabel: 'Delete sheet', danger: true });
      if (!ok) return false;
    }
    settle(d);
    saveView(activeId(d));
    const json = packedJSON(d);
    const L = json.sheets.list;
    const idx = L.findIndex(e => e.id === sh.id);
    if (idx < 0) return false;
    L.splice(idx, 1);
    for (const e of L) {
      for (const it of e.items || []) {
        if (linkSpec(it) && it.props && it.props.linkSheet === sh.id) { it.props.linkSheet = ''; it.props.linkItem = ''; }
      }
    }
    const nextActive = json.sheets.active === sh.id ? L[Math.min(idx, L.length - 1)].id : json.sheets.active;
    renumberJSON(json);
    activate(json, nextActive);
    st.views.delete(sh.id);
    loadJSON(d, json, `Delete sheet “${sh.name}”`);
    afterSwitch(nextActive, { quiet: true, reason: 'remove' });
    toast(`Deleted ${sh.name}`, 'info');
    return true;
  }

  function rename(id, name) {
    const d = doc();
    name = str(name).trim();
    if (!d || !name) return false;
    const s = ensure(d);
    const e = s.list.find(x => x.id === (id || s.active));
    if (!e || e.name === name) return false;
    const old = e.name;
    e.name = name.slice(0, 60);
    d.dirty = true;
    d.commit(`Rename sheet “${old}” to “${e.name}”`);
    renderBar();
    return true;
  }

  /** Move a sheet to index `to` (tab order). */
  function move(id, to) {
    const d = doc();
    const s = store(d);
    if (!s) return false;
    const from = s.list.findIndex(e => e.id === id);
    to = PID.clamp(Math.round(+to), 0, s.list.length - 1);
    if (from < 0 || from === to) return false;
    settle(d);
    const [e] = s.list.splice(from, 1);
    s.list.splice(to, 0, e);
    renumberLive(d);
    d.dirty = true;
    d.commit(`Move sheet “${e.name}”`);
    renderBar();
    revealActiveTab();
    return true;
  }
  function moveBy(id, delta) {
    const s = store(doc());
    if (!s) return false;
    id = id || s.active;
    return move(id, s.list.findIndex(e => e.id === id) + delta);
  }

  /** Sheet properties dialog: name, drawing number, sheet number, title, subtitle. */
  async function properties(id) {
    const d = doc();
    if (!d) return false;
    const sh = infoOf(d, id || activeId(d)) || infoOf(d);
    const tb = tbOf(sh.sheet);
    const vals = await UI.form({
      title: 'Sheet properties',
      okLabel: 'Apply',
      fields: [
        { key: 'name', label: 'Tab name', required: true, placeholder: 'Sheet 1' },
        { key: 'drawingNo', label: 'Drawing number', placeholder: 'PID-001' },
        { key: 'sheetNo', label: 'Sheet number (empty = automatic “1 OF 3”)', placeholder: 'automatic' },
        { key: 'title', label: 'Drawing title', placeholder: 'PIPING & INSTRUMENT DIAGRAM' },
        { key: 'subtitle', label: 'Subtitle (unit / area)', placeholder: 'e.g. FEED SECTION' },
      ],
      values: { name: sh.name, drawingNo: str(tb.drawingNo), sheetNo: AUTO_SHEETNO.test(str(tb.sheetNo)) ? '' : str(tb.sheetNo), title: str(tb.title), subtitle: str(tb.subtitle) },
    });
    if (!vals) return false;
    settle(d);
    const s = ensure(d);
    const live = infoOf(d, sh.id || s.active);
    const patch = { drawingNo: str(vals.drawingNo).trim(), title: str(vals.title), subtitle: str(vals.subtitle), sheetNo: str(vals.sheetNo).trim() };
    const taken = list(d).filter(x => x.id !== live.id).map(x => str(tbOf(x.sheet).drawingNo).trim().toUpperCase());
    if (patch.drawingNo && taken.indexOf(patch.drawingNo.toUpperCase()) >= 0) toast(`Drawing number ${patch.drawingNo} is also used by another sheet.`, 'warn', 4000);
    if (live.active) d.setSheet({ titleBlock: patch });
    else { live.entry.sheet.titleBlock = Object.assign({}, tbOf(live.sheet), patch); d.dirty = true; }
    const name = str(vals.name).trim();
    if (name) live.entry.name = name.slice(0, 60);
    renumberLive(d);
    d.dirty = true;
    d.commit(`Sheet properties “${live.entry.name}”`);
    renderBar();
    return true;
  }

  /* ================================================================================================================
   * Off-page connector links
   * ============================================================================================================== */

  /** Link connector a to connector b ({sheet, item} refs; sheet null = active). One commit unless opts.noCommit. */
  function link(a, b, opts = {}) {
    const d = doc();
    if (!d) return false;
    settle(d);
    ensure(d);
    const A = findRef(d, a.sheet || activeId(d), a.item), B = findRef(d, b.sheet || activeId(d), b.item);
    if (!A || !B || A.sh.id === B.sh.id) return false;
    if (!linkSpec(A.it) || !linkSpec(B.it)) return false;
    for (const X of [A, B]) {
      const pr = partnerOf(d, X.it, X.sh.id);
      if (pr && pr.it && !(pr.it.id === (X === A ? B : A).it.id)) setProps(d, pr.sh, pr.it, { linkSheet: '', linkItem: '' }); // old partner
    }
    setProps(d, A.sh, A.it, { linkSheet: B.sh.id, linkItem: B.it.id });
    setProps(d, B.sh, B.it, { linkSheet: A.sh.id, linkItem: A.it.id });
    syncLinks(d);
    if (!opts.noCommit) { d.dirty = true; d.commit(`Link connector to ${dwgNo(B.sh)}`); }
    renderBar();
    return true;
  }

  function unlink(itemId, opts = {}) {
    const d = doc();
    const it = d && d.get(itemId);
    if (!it || !linkSpec(it)) return false;
    const pr = partnerOf(d, it);
    if (!pr && !str(it.props && it.props.linkSheet)) return false;
    settle(d);
    if (pr && pr.it && pr.ok) setProps(d, pr.sh, pr.it, { linkSheet: '', linkItem: '' });
    d.update(it.id, { props: { linkSheet: '', linkItem: '' } });
    if (!opts.noCommit) { d.dirty = true; d.commit('Unlink off-page connector'); }
    renderBar();
    return true;
  }

  /** Connectors of a sheet that can be linked: [{it, spec, text, zone, linked}] */
  function connectorsOf(d, sh) {
    return (sh.items || []).filter(linkSpec).map(it => {
      const p = it.props || {};
      return { it, spec: linkSpec(it), text: str(p.stream || p.line || '').trim(), ref: str(p.ref || p.dwg || '').trim(), zone: zoneOf(sh.sheet, it.x, it.y), linked: !!str(p.linkSheet) };
    });
  }
  const dirOk = (a, b) => a.dir === 'any' || b.dir === 'any' || a.dir !== b.dir;

  /** Best unlinked partner candidate for a connector on other sheets: {sh, it, score} | null */
  function suggestPartner(d, it, ownId, onlySheet) {
    const spec = linkSpec(it);
    const p = it.props || {};
    const text = str(p.stream || p.line).trim().toUpperCase();
    const own = infoOf(d, ownId);
    const ownNo = own ? dwgNo(own).toUpperCase() : '';
    let best = null;
    for (const sh of list(d)) {
      if (sh.id === ownId || (onlySheet && sh.id !== onlySheet)) continue;
      const shNo = dwgNo(sh).toUpperCase();
      for (const c of connectorsOf(d, sh)) {
        if (c.linked || !dirOk(spec, c.spec)) continue;
        let score = 0;
        if (text && c.text.toUpperCase() === text) score += 5;
        const cref = c.ref.toUpperCase();
        const myRef = str(p.ref || p.dwg).toUpperCase();
        if (ownNo && cref.indexOf(ownNo) >= 0) score += 3;
        if (shNo && myRef.indexOf(shNo) >= 0) score += 3;
        if (spec.dir !== 'any' && c.spec.dir !== 'any') score += 1;
        if (score >= 4 && (!best || score > best.score)) best = { sh, it: c.it, score };
      }
    }
    return best;
  }

  /** Place a new partner connector on another sheet (opposite type, same stream) and link it. */
  function createPartner(itemId, targetSheetId) {
    const d = doc();
    const it = d && d.get(itemId);
    const spec = linkSpec(it);
    if (!spec) return false;
    const tgt = infoOf(d, targetSheetId);
    if (!tgt || tgt.active) return false;
    settle(d);
    ensure(d);
    const symbol = it.symbol === 'conn.offpage.to' ? 'conn.offpage.from' : it.symbol === 'conn.offpage.from' ? 'conn.offpage.to' : it.symbol;
    const sheet = tgt.sheet;
    const fr = PID.Sheet && PID.Sheet.frame ? PID.Sheet.frame({ sheet }) : { x: 40, y: 40, w: (+sheet.width || 1587) - 80, h: (+sheet.height || 1123) - 80 };
    const def = PID.Symbols.get(symbol);
    const w = def ? def.w : 140, h = def ? def.h : 40;
    const cur = d.sheet;
    const relY = (it.y - 0) / (+cur.height || 1587);
    // an outgoing connector on this sheet arrives at the left edge of the target sheet, an incoming one leaves on the right
    const left = symbol === 'conn.offpage.from' || (symbol === 'conn.continuation' && it.x > (+cur.width || 1587) / 2);
    let x = PID.round(left ? fr.x + 40 + w / 2 : fr.x + fr.w - 40 - w / 2, 10);
    let y = PID.round(PID.clamp(relY * (+sheet.height || 1123), fr.y + 60, fr.y + fr.h - 60), 10);
    const others = (tgt.items || []).map(o => safe(() => PID.Model.itemBBox(o, d), null)).filter(Boolean);
    const free = yy => { const b = { x: x - w / 2 - 6, y: yy - h / 2 - 6, w: w + 12, h: h + 12 }; return !others.some(o => G.boxesIntersect(b, o)); };
    for (let k = 0; k < 40 && !free(y); k++) y = PID.round(y + (k % 2 ? -1 : 1) * 60 * Math.ceil((k + 1) / 2), 10);
    y = PID.clamp(y, fr.y + 30, fr.y + fr.h - 30);
    const p = it.props || {};
    const props = symbol === 'conn.continuation' ? { line: str(p.line) } : { stream: str(p.stream) };
    const comp = PID.Model.component(symbol, x, y, { props });
    tgt.entry.items.push(PID.LayerLib.onActive(comp, d));
    link({ sheet: activeId(d), item: it.id }, { sheet: tgt.id, item: comp.id }, { noCommit: true });
    d.dirty = true;
    d.commit(`Add linked connector on ${dwgNo(tgt)}`);
    return comp.id;
  }

  /** Jump to the partner of a linked connector (selected one by default) and highlight it. */
  function jumpToPartner(itemId) {
    const d = doc();
    const E = editor();
    if (!d) return false;
    const id = itemId || (E && E.selection.length === 1 ? E.selection[0] : null);
    const it = id && d.get(id);
    const pr = it && partnerOf(d, it);
    if (!pr || !pr.it) {
      toast(it && linkSpec(it) ? (pr ? 'The linked connector no longer exists.' : 'This connector is not linked to another sheet.') : 'Select a linked off-page connector first.', 'warn');
      return false;
    }
    if (!pr.sh.active) switchTo(pr.sh.id, { quiet: true });
    focusItem(pr.it.id);
    const E2 = editor();
    if (E2) E2.setStatus(`${pr.sh.name} (${dwgNo(pr.sh)}) — partner connector in zone ${zoneOf(d.sheet, pr.it.x, pr.it.y) || '–'}`);
    return true;
  }

  /** Select an item on the active sheet, bring it into view and pulse a ring around it. */
  function focusItem(id, opts = {}) {
    const d = doc(), E = editor();
    if (!d || !E || !d.get(id)) return false;
    E.select([id]);
    const b = d.itemBounds(id);
    if (b) {
      if (opts.keepZoom) E.revealBox(b);
      else E.fitBox(G.expandBox(b, 180), { margin: 40, maxZoom: Math.max(1.2, E.view.zoom) });
    }
    ring(id);
    return true;
  }

  function ring(id) {
    const d = doc(), E = editor();
    if (!d || !E) return;
    const g = E.overlayLayer('sheets');
    while (g.firstChild) g.removeChild(g.firstChild);
    clearTimeout(st.ringTimer);
    const b = d.itemBounds(id);
    if (!b) return;
    const r = G.expandBox(b, 10);
    const grp = PID.svg('g', { class: 'sht-ring' });
    grp.appendChild(PID.svg('rect', { class: 'sht-ring-glow', x: r.x, y: r.y, width: r.w, height: r.h, rx: 8 }));
    grp.appendChild(PID.svg('rect', { class: 'sht-ring-line', x: r.x, y: r.y, width: r.w, height: r.h, rx: 8 }));
    g.appendChild(grp);
    st.ringTimer = setTimeout(() => { while (g.firstChild) g.removeChild(g.firstChild); }, 2800);
  }

  /** Link dialog: pick the target sheet and connector (or create one there). */
  function linkDialog(itemId) {
    const d = doc(), E = editor();
    if (!d) return null;
    const id = itemId || (E && E.selection.length === 1 ? E.selection[0] : null);
    const it = id && d.get(id);
    if (!it || !linkSpec(it)) { toast('Select an off-page connector or continuation arrow first.', 'warn'); return null; }
    if (!isMulti(d)) {
      UI.confirm('This project has only one sheet. Add a second sheet with a matching connector?', { title: 'Link to another sheet', okLabel: 'Add sheet' }).then(ok => {
        if (!ok) return;
        const src = d.get(id);
        const nid = add({ quiet: true });
        if (!nid) return;
        // back on the original sheet: create the partner on the new sheet
        const first = list(d).find(s => s.id !== nid);
        switchTo(first.id, { quiet: true });
        const cid = createPartner(src.id, nid);
        if (cid) { switchTo(nid, { quiet: true }); focusItem(cid); toast('Added a sheet with a linked connector.', 'success'); }
      });
      return null;
    }
    const ownId = activeId(d);
    const sugg = suggestPartner(d, it, ownId);
    const sheets = list(d).filter(s => s.id !== ownId);
    const pr = partnerOf(d, it);
    let target = (pr && pr.sh && pr.sh.id !== ownId ? pr.sh.id : null) || (sugg ? sugg.sh.id : sheets[0].id);
    let chosen = pr && pr.it ? pr.it.id : sugg ? sugg.it.id : null;

    const sel = UI.el('select', { class: 'input sht-ld-sheet', 'aria-label': 'Target sheet' });
    for (const s of sheets) sel.appendChild(UI.el('option', { value: s.id, selected: s.id === target }, `${s.index + 1}. ${sheetLabel(s)}`));
    const listEl = UI.el('div', { class: 'sht-ld-list', role: 'listbox', 'aria-label': 'Connectors on the target sheet' });
    const spec = linkSpec(it);
    function fill() {
      listEl.textContent = '';
      const sh = infoOf(d, target);
      const conns = connectorsOf(d, sh).filter(c => dirOk(spec, c.spec));
      const best = suggestPartner(d, it, ownId, target);
      if (!conns.length) {
        listEl.appendChild(UI.el('div', { class: 'sht-ld-empty' }, `${sh.name} has no ${spec.dir === 'out' ? 'incoming' : spec.dir === 'in' ? 'outgoing' : ''} off-page connectors yet. Create one below.`));
        chosen = null;
      }
      if (chosen && !conns.some(c => c.it.id === chosen)) chosen = best ? best.it.id : null;
      for (const c of conns) {
        const mine = c.linked && c.it.props.linkItem === it.id;
        const row = UI.el('button', {
          type: 'button', class: ['sht-ld-row', chosen === c.it.id ? 'active' : ''], role: 'option', 'aria-selected': String(chosen === c.it.id), dataset: { id: c.it.id },
        },
        UI.el('span', { class: 'sht-ld-thumb', html: PID.Symbols.thumbnail(PID.Symbols.get(c.it.symbol) || PID.Symbols.missing(c.it.symbol), 34, { padding: 2, props: c.it.props }) }),
        UI.el('span', { class: 'sht-ld-main' },
          UI.el('span', { class: 'sht-ld-title' }, c.text || '(no stream text)'),
          UI.el('span', { class: 'sht-ld-sub' }, [c.spec.dir === 'out' ? 'Outgoing' : c.spec.dir === 'in' ? 'Incoming' : 'Continuation', c.zone ? `zone ${c.zone}` : '', c.ref].filter(Boolean).join(' · '))),
        best && best.it.id === c.it.id ? UI.el('span', { class: 'badge sht-ld-badge' }, 'Suggested') : null,
        c.linked ? UI.el('span', { class: ['badge', mine ? 'sht-ld-badge' : 'sht-ld-busy'] }, mine ? 'Linked' : 'Linked elsewhere') : null);
        row.addEventListener('click', () => { chosen = c.it.id; fill(); });
        row.addEventListener('dblclick', () => { chosen = c.it.id; done(); });
        listEl.appendChild(row);
      }
    }
    sel.addEventListener('change', () => { target = sel.value; chosen = null; fill(); });
    const createBtn = UI.el('button', { type: 'button', class: 'btn btn-sm' }, icon('plus', 13), UI.el('span', null, 'Create matching connector on that sheet'));
    createBtn.addEventListener('click', () => {
      m.close();
      const cid = createPartner(it.id, target);
      if (cid) toast(`Linked to a new connector on ${dwgNo(infoOf(d, target))}`, 'success');
    });
    const body = UI.el('div', { class: 'stack sht-ld' },
      UI.el('div', { class: 'dim small' }, `Link “${str((it.props || {}).stream || (it.props || {}).line) || PID.Symbols.get(it.symbol).name}” on ${dwgNo(infoOf(d, ownId))} to its partner. Both connectors then show TO / FROM <drawing no.> (ZONE …) automatically, and a double-click jumps between them.`),
      UI.el('label', { class: 'field' }, UI.el('span', { class: 'field-label' }, 'Sheet'), sel),
      listEl,
      UI.el('div', { class: 'sht-ld-foot' }, createBtn));
    function done() {
      if (!chosen) { toast('Pick a connector, or create a matching one.', 'warn'); return false; }
      m.close();
      if (link({ sheet: ownId, item: it.id }, { sheet: target, item: chosen })) toast(`Linked to ${dwgNo(infoOf(d, target))}`, 'success');
      return true;
    }
    const m = UI.modal({
      title: 'Link off-page connector', body, width: 540, className: 'modal-sheets-link',
      buttons: [{ label: 'Cancel' }, { label: 'Link', primary: true, onClick: () => { done(); return false; } }],
    });
    fill();
    setTimeout(() => safe(() => sel.focus()), 30);
    return m;
  }

  /* ================================================================================================================
   * Hooks used by other modules (properties.js, editor.js context menu, view3d.js)
   * ============================================================================================================== */

  /** Properties panel section for a linkable connector (h = Properties helpers {section, row, smallBtn, hint}). */
  function propsSection(d, item, h) {
    if (!item || !linkSpec(item) || !h || !h.section) return null;
    const pr = partnerOf(d, item);
    const children = [];
    const btns = [];
    const btn = (label, ic, fn, cls) => {
      const b = h.smallBtn ? h.smallBtn(label, ic, fn, { cls }) : UI.el('button', { type: 'button', class: 'btn btn-sm', onclick: fn }, label);
      btns.push(b);
      return b;
    };
    if (pr && pr.it) {
      const z = zoneOf(pr.sh.sheet, pr.it.x, pr.it.y);
      children.push(UI.el('div', { class: ['sht-pp-status', pr.ok ? 'ok' : 'warn'] }, icon(pr.ok ? 'link' : 'alert', 14),
        UI.el('div', null, UI.el('div', { class: 'sht-pp-title' }, `${pr.sh.name} · ${dwgNo(pr.sh)}${z ? ' · zone ' + z : ''}`),
          UI.el('div', { class: 'sht-pp-sub' }, pr.ok ? 'Linked — double-click the connector or press Alt+J to go there.' : 'Its partner links somewhere else (see Check).'))));
      btn('Go to partner', 'arrow-right', () => jumpToPartner(item.id), 'sht-pp-go');
      btn('Change…', 'link', () => linkDialog(item.id));
      btn('Unlink', 'unlink', () => unlink(item.id));
    } else if (pr) {
      children.push(UI.el('div', { class: 'sht-pp-status warn' }, icon('alert', 14), UI.el('div', null, UI.el('div', { class: 'sht-pp-title' }, 'Broken link'), UI.el('div', { class: 'sht-pp-sub' }, 'The linked sheet or connector was deleted.'))));
      btn('Re-link…', 'link', () => linkDialog(item.id));
      btn('Remove link', 'unlink', () => unlink(item.id));
    } else {
      children.push(UI.el('div', { class: 'sht-pp-status' }, icon('unlink', 14), UI.el('div', null, UI.el('div', { class: 'sht-pp-title' }, 'Not linked'),
        UI.el('div', { class: 'sht-pp-sub' }, isMulti(d) ? 'Link it to a connector on another sheet of this project.' : 'Add a sheet to continue this line on another drawing.'))));
      btn(isMulti(d) ? 'Link to sheet…' : 'Continue on new sheet…', 'link', () => linkDialog(item.id), 'sht-pp-go');
    }
    children.push(UI.el('div', { class: 'sht-pp-btns' }, btns));
    return h.section('sheetlink', 'Sheet link', children, { cls: 'sht-pp' });
  }

  /** Extra editor context-menu items for one item. */
  function contextItems(it) {
    if (!it || !linkSpec(it)) return [];
    const d = doc();
    const pr = partnerOf(d, it);
    if (pr && pr.it) {
      return ['-', { label: `Go to ${dwgNo(pr.sh)}`, icon: 'arrow-right', shortcut: C.get('sheets.jump') && C.get('sheets.jump').shortcut ? C.format(C.get('sheets.jump').shortcut) : '', onClick: () => jumpToPartner(it.id) },
        { label: 'Change sheet link…', icon: 'link', onClick: () => linkDialog(it.id) },
        { label: 'Unlink', icon: 'unlink', onClick: () => unlink(it.id) }];
    }
    return ['-', { label: isMulti(d) ? 'Link to connector on another sheet…' : 'Continue on a new sheet…', icon: 'link', onClick: () => linkDialog(it.id) }];
  }

  /** Whole-project document for the 3D view: every sheet's items side by side (other sheets' ids prefixed). */
  function plantDoc(d) {
    d = d || doc();
    if (!d || !st.prefs.three || !isMulti(d)) return d;
    if (st.plant && st.plant.doc && st.plant.rev === d.rev && st.plant.src === d) return st.plant.doc;
    const base = d.toJSON();
    const s = base.sheets;
    const n = s.list.length;
    const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
    const GAP = 360;
    const items = [];
    let x = 0, y = 0, rowH = 0;
    s.list.forEach((e, i) => {
      const live = e.id === s.active;
      const sh = live ? base.sheet : (e.sheet || {});
      const its = live ? base.items : (e.items || []);
      if (i && i % cols === 0) { x = 0; y += rowH + GAP; rowH = 0; }
      const dx = x, dy = y;
      x += (+sh.width || 1587) + GAP;
      rowH = Math.max(rowH, +sh.height || 1123);
      const pid = id => (live ? id : `${e.id}~${id}`);
      for (const raw of its) {
        if (!raw) continue;
        const it = PID.clone(raw);
        it.id = pid(it.id);
        if (it.type === 'pipe') {
          it.points = (it.points || []).map(q => [(+q[0] || 0) + dx, (+q[1] || 0) + dy]);
          for (const end of ['from', 'to']) if (it[end] && it[end].item) it[end] = Object.assign({}, it[end], { item: pid(it[end].item) });
        } else if (it.x !== undefined) { it.x = (+it.x || 0) + dx; it.y = (+it.y || 0) + dy; }
        items.push(it);
      }
    });
    const json = Object.assign({}, base, { items });
    delete json.sheets;
    const pd = new PID.Doc(json, { silent: true });
    st.plant = { rev: d.rev, src: d, doc: pd };
    return pd;
  }

  /** 3D click on an item of another sheet ('<sheet>~<item>'): show that sheet and select the item. */
  function select3D(id) {
    const m = /^(sh_[^~]+|[^~]+)~(.+)$/.exec(str(id));
    if (!m) return false;
    const d = doc();
    if (!store(d) || !store(d).list.some(e => e.id === m[1])) return false;
    switchTo(m[1], { quiet: true });
    const E = editor();
    if (E && d.get(m[2])) E.select([m[2]]);
    return true;
  }

  /* ================================================================================================================
   * Tab bar
   * ============================================================================================================== */

  function brokenCount(d, sh) {
    let n = 0;
    for (const it of sh.items || []) { if (!linkSpec(it)) continue; const pr = partnerOf(d, it, sh.id); if (pr && !pr.ok) n++; }
    return n;
  }
  function linkCount(sh) {
    return (sh.items || []).filter(it => linkSpec(it) && str(it.props && it.props.linkSheet)).length;
  }

  function buildBar() {
    const ws = document.getElementById('workspace');
    if (!ws || st.bar) return;
    const menuBtn = UI.el('button', { type: 'button', class: 'icon-btn sm sht-menu', 'aria-label': 'All sheets', 'aria-haspopup': 'menu', 'data-tip': 'All sheets', 'data-tip-pos': 'top' });
    menuBtn.appendChild(icon('menu', 15));
    menuBtn.addEventListener('click', () => UI.dropdown(menuBtn, sheetMenuItems(), { className: 'sht-dropdown' }));
    st.prevBtn = UI.el('button', { type: 'button', class: 'icon-btn sm sht-nav', 'aria-label': 'Previous sheet', 'data-tip': 'Previous sheet (Alt+PgUp)', 'data-tip-pos': 'top' }, icon('chevron-left', 15));
    st.nextBtn = UI.el('button', { type: 'button', class: 'icon-btn sm sht-nav', 'aria-label': 'Next sheet', 'data-tip': 'Next sheet (Alt+PgDn)', 'data-tip-pos': 'top' }, icon('chevron-right', 15));
    st.prevBtn.addEventListener('click', () => prev());
    st.nextBtn.addEventListener('click', () => next());
    st.tabsEl = UI.el('div', { class: 'sht-tabs', role: 'tablist', 'aria-label': 'Sheets' });
    const addBtn = UI.el('button', { type: 'button', class: 'icon-btn sm sht-add', 'aria-label': 'Add sheet', 'data-tip': 'Add sheet (Alt+Shift+N)', 'data-tip-pos': 'top' }, icon('plus', 15));
    addBtn.addEventListener('click', () => add());
    st.infoEl = UI.el('button', { type: 'button', class: 'sht-info', 'data-tip': 'Project navigator — every sheet, find across sheets (Ctrl+Shift+F)', 'data-tip-pos': 'top-left' });
    st.infoEl.addEventListener('click', () => navigator());
    st.bar = UI.el('div', { class: 'sht-bar', role: 'toolbar', 'aria-label': 'Sheets' }, menuBtn, st.prevBtn, st.nextBtn, st.tabsEl, addBtn, UI.el('div', { class: 'sht-spacer' }), st.infoEl);
    ws.appendChild(st.bar);
    document.getElementById('app').classList.add('sht-on');

    st.tabsEl.addEventListener('wheel', e => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { st.tabsEl.scrollLeft += e.deltaY; e.preventDefault(); }
    }, { passive: false });
    st.tabsEl.addEventListener('keydown', onTabKey);
    st.tabsEl.addEventListener('pointerdown', onTabPointerDown);
    st.tabsEl.addEventListener('dblclick', e => {
      const t = e.target.closest('.sht-tab');
      if (t) { e.preventDefault(); startRename(t.dataset.id || null); }
    });
    st.tabsEl.addEventListener('contextmenu', e => {
      const t = e.target.closest('.sht-tab');
      if (!t) return;
      e.preventDefault();
      UI.contextMenu(e.clientX, e.clientY, tabMenuItems(t.dataset.id || null));
    });
    st.bar.addEventListener('contextmenu', e => {
      if (e.target.closest('.sht-tab') || e.defaultPrevented) return;
      e.preventDefault();
      UI.contextMenu(e.clientX, e.clientY, sheetMenuItems());
    });
  }

  function renderBar() {
    if (!st.bar || !st.tabsEl || st.drag || st.renaming) return;
    const focused = st.tabsEl.contains(document.activeElement);
    const d = doc();
    const all = list(d);
    const scroll = st.tabsEl.scrollLeft;
    st.tabsEl.textContent = '';
    for (const sh of all) {
      const broken = brokenCount(d, sh);
      const links = linkCount(sh);
      const no = str(tbOf(sh.sheet).drawingNo).trim();
      const tab = UI.el('button', {
        type: 'button', class: ['sht-tab', sh.active ? 'active' : ''], role: 'tab', 'aria-selected': String(sh.active),
        tabindex: sh.active ? '0' : '-1', dataset: { id: sh.id || '' },
        title: `${sh.name}${no ? ' — ' + no : ''} · ${str(sh.sheet.size || '')} · ${plural((sh.items || []).length, 'item')}${links ? ' · ' + plural(links, 'linked connector') : ''}${broken ? ' · ' + plural(broken, 'broken link') : ''}\nDouble-click to rename · drag to reorder · right-click for more`,
      },
      UI.el('span', { class: 'sht-tab-name' }, sh.name),
      no ? UI.el('span', { class: 'sht-tab-no' }, no) : null,
      broken ? UI.el('span', { class: 'sht-tab-dot', 'aria-label': plural(broken, 'broken link') }) : null);
      st.tabsEl.appendChild(tab);
    }
    st.tabsEl.scrollLeft = scroll;
    if (focused) { const t = st.tabsEl.querySelector('.sht-tab.active'); if (t) t.focus({ preventScroll: true }); }
    const cur = all.find(s => s.active) || all[0];
    st.infoEl.textContent = '';
    st.infoEl.appendChild(icon('layers', 13));
    st.infoEl.appendChild(UI.el('span', null, all.length > 1 ? `Sheet ${cur.index + 1} of ${all.length}` : '1 sheet'));
    if (cur.sheet && cur.sheet.size) st.infoEl.appendChild(UI.el('span', { class: 'sht-info-dim' }, `${cur.sheet.size}${cur.sheet.orientation === 'portrait' ? ' portrait' : ''}`));
    st.prevBtn.disabled = st.nextBtn.disabled = all.length < 2;
  }

  function revealActiveTab() {
    if (!st.tabsEl) return;
    const t = st.tabsEl.querySelector('.sht-tab.active');
    if (t && t.scrollIntoView) safe(() => t.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }

  function tabId(el) { return el && el.dataset ? el.dataset.id || null : null; }

  function activateTab(id) {
    const d = doc();
    if (!id) return;
    if (id !== activeId(d)) switchTo(id);
  }

  function onTabKey(e) {
    const t = e.target.closest && e.target.closest('.sht-tab');
    if (!t || st.renaming) return;
    const tabs = Array.from(st.tabsEl.querySelectorAll('.sht-tab'));
    const i = tabs.indexOf(t);
    let j = null;
    if (e.key === 'ArrowRight') j = Math.min(tabs.length - 1, i + 1);
    else if (e.key === 'ArrowLeft') j = Math.max(0, i - 1);
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = tabs.length - 1;
    else if (e.key === 'F2') { e.preventDefault(); e.stopPropagation(); startRename(tabId(t)); return; }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); activateTab(tabId(t)); return; }
    if (j === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.ctrlKey && e.shiftKey && isMulti()) { move(tabId(t), j); const n = st.tabsEl.querySelector(`.sht-tab[data-id="${tabId(t)}"]`); if (n) n.focus(); return; }
    tabs.forEach((x, k) => { x.tabIndex = k === j ? 0 : -1; });
    tabs[j].focus();
  }

  /* drag to reorder (real pointer events; a press without movement is a click = switch) */
  function onTabPointerDown(e) {
    const t = e.target.closest('.sht-tab');
    if (!t || e.button !== 0 || st.renaming) return;
    const id = tabId(t);
    const tabs = Array.from(st.tabsEl.querySelectorAll('.sht-tab'));
    st.drag = { id, el: t, x0: e.clientX, moved: false, from: tabs.indexOf(t), to: tabs.indexOf(t), pointerId: e.pointerId, rects: tabs.map(x => x.getBoundingClientRect()) };
    const onMove = ev => {
      const g = st.drag;
      if (!g) return;
      const dx = ev.clientX - g.x0;
      if (!g.moved && Math.abs(dx) < 5) return;
      if (!g.moved) {
        if (!isMulti()) return;
        g.moved = true;
        safe(() => t.setPointerCapture(g.pointerId));
        t.classList.add('dragging');
        st.bar.classList.add('sht-dragging');
      }
      t.style.transform = `translateX(${dx}px)`;
      const r = g.rects[g.from];
      const cx = r.left + r.width / 2 + dx;
      let to = 0;
      g.rects.forEach((q, k) => { if (k !== g.from && cx > q.left + q.width / 2) to = k >= g.from ? k : k + 1; });
      // index among the others
      let idx = 0;
      for (let k = 0; k < g.rects.length; k++) { if (k === g.from) continue; if (cx > g.rects[k].left + g.rects[k].width / 2) idx++; }
      g.to = idx;
      tabs.forEach((x, k) => {
        if (k === g.from) return;
        let shift = 0;
        if (g.from < k && k <= g.to) shift = -g.rects[g.from].width - 2;
        else if (g.to <= k && k < g.from) shift = g.rects[g.from].width + 2;
        x.style.transform = shift ? `translateX(${shift}px)` : '';
      });
      void to;
    };
    const onUp = ev => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      const g = st.drag;
      st.drag = null;
      if (!g) return;
      tabs.forEach(x => { x.style.transform = ''; x.classList.remove('dragging'); });
      if (st.bar) st.bar.classList.remove('sht-dragging');
      if (g.moved) {
        if (ev.type === 'pointerup' && g.to !== g.from) move(g.id, g.to);
        else renderBar();
      } else if (ev.type === 'pointerup') activateTab(g.id);
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
  }

  function startRename(id) {
    const d = doc();
    if (!d || !st.tabsEl) return;
    const sel = id ? `.sht-tab[data-id="${id}"]` : '.sht-tab';
    const t = st.tabsEl.querySelector(sel) || st.tabsEl.querySelector('.sht-tab.active');
    if (!t) return;
    const sh = infoOf(d, id) || infoOf(d);
    const nameEl = t.querySelector('.sht-tab-name');
    const input = UI.el('input', { type: 'text', class: 'sht-rename', value: sh.name, maxlength: '60', 'aria-label': 'Sheet name', spellcheck: 'false' });
    input.style.width = Math.max(60, nameEl.offsetWidth + 24) + 'px';
    nameEl.replaceWith(input);
    t.classList.add('renaming');
    st.renaming = { id: sh.id, input };
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      st.renaming = null;
      const v = input.value.trim();
      if (!(ok && v && v !== sh.name && rename(sh.id, v))) renderBar();
      const E = editor();
      if (E) E.focus();
    };
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('pointerdown', e => e.stopPropagation());
    input.addEventListener('dblclick', e => e.stopPropagation());
    input.focus();
    input.select();
  }

  function tabMenuItems(id) {
    const d = doc();
    const sh = infoOf(d, id) || infoOf(d);
    const multi = isMulti(d);
    const i = sh.index, n = count(d);
    return [
      { label: sh.active ? 'Current sheet' : 'Open sheet', icon: 'file', disabled: sh.active, onClick: () => activateTab(sh.id) },
      '-',
      { label: 'Rename', icon: 'edit', shortcut: 'F2', onClick: () => startRename(sh.id) },
      { label: 'Sheet properties…', icon: 'settings', onClick: () => properties(sh.id) },
      { label: 'Duplicate sheet', icon: 'duplicate', onClick: () => duplicate(sh.id || true) },
      { label: 'Insert new sheet after', icon: 'file-plus', onClick: () => add({ after: sh.id }) },
      '-',
      { label: 'Move left', icon: 'arrow-left', disabled: !multi || i === 0, onClick: () => move(sh.id, i - 1) },
      { label: 'Move right', icon: 'arrow-right', disabled: !multi || i >= n - 1, onClick: () => move(sh.id, i + 1) },
      '-',
      { label: 'Print this sheet…', icon: 'printer', onClick: () => printAll({ ids: [sh.id] }) },
      '-',
      { label: 'Delete sheet…', icon: 'trash', danger: true, disabled: !multi, onClick: () => remove(sh.id) },
    ];
  }

  function sheetMenuItems() {
    const d = doc();
    const all = list(d);
    const items = all.map(sh => ({ label: `${sh.index + 1}. ${sheetLabel(sh)}`, checked: sh.active, onClick: () => activateTab(sh.id) }));
    return items.concat(['-',
      { command: 'sheets.add', label: 'New sheet', icon: 'file-plus' },
      { command: 'sheets.duplicate', label: 'Duplicate sheet', icon: 'duplicate' },
      { command: 'sheets.navigator', label: 'Project navigator…', icon: 'layers' },
    ]);
  }

  /** Items of the menubar 'Sheets' menu (app.js renders them with its cmd() helper). */
  function menuItems(cmd) {
    cmd = cmd || ((command, label, ic) => ({ command, label, icon: ic }));
    const d = doc();
    const all = list(d);
    const goto = all.length > 1 ? [{ label: 'Go to sheet', icon: 'layers', children: all.map(sh => ({ label: `${sh.index + 1}. ${sheetLabel(sh)}`, checked: sh.active, onClick: () => activateTab(sh.id) })) }] : [];
    return [
      cmd('sheets.add', 'New sheet', 'file-plus'),
      cmd('sheets.duplicate', 'Duplicate sheet', 'duplicate'),
      cmd('sheets.rename', 'Rename sheet…', 'edit'),
      cmd('sheets.properties', 'Sheet properties…', 'settings'),
      cmd('sheets.titleBlocks', 'Title block templates…', 'table'), // js/titleblock.js
      cmd('sheets.delete', 'Delete sheet…', 'trash'),
      '-',
      cmd('sheets.prev', 'Previous sheet', 'chevron-left'),
      cmd('sheets.next', 'Next sheet', 'chevron-right'),
    ].concat(goto, [
      cmd('sheets.moveLeft', 'Move sheet left', 'arrow-left'),
      cmd('sheets.moveRight', 'Move sheet right', 'arrow-right'),
      '-',
      cmd('sheets.link', 'Link off-page connector…', 'link'),
      cmd('sheets.jump', 'Go to linked connector', 'external-link'),
      '-',
      cmd('sheets.navigator', 'Project navigator / find…', 'search'),
      cmd('sheets.reports', 'Project reports…', 'table'),
      cmd('sheets.print', 'Print all sheets / PDF…', 'printer'),
      '-',
      cmd('sheets.toggle3d', '3D view shows all sheets'),
      cmd('sheets.toggleSplit', 'AutoDraw splits large processes onto sheets'),
    ]);
  }

  /* ================================================================================================================
   * Events
   * ============================================================================================================== */

  function onDocChange(e) {
    if (!e || e.kind !== 'reset') return;
    const d = doc();
    if (!d) return;
    const reason = e.reason || 'open';
    if (st.switching || reason === 'sheet') return;
    st.plant = null;
    if (reason === 'undo' || reason === 'redo') {
      const before = st.sigs, prevActive = st.lastActive;
      Promise.resolve().then(() => afterUndo(before, prevActive));
      return;
    }
    if (reason === 'open') {
      st.views.clear();
      const p = project();
      const want = p && p.id ? lsGet(LS_ACTIVE + p.id, null) : null;
      const s = store(d);
      if (want && s && want !== s.active && s.list.some(x => x.id === want)) {
        Promise.resolve().then(() => { if (doc() === d && store(d) && store(d).active !== want) switchTo(want, { quiet: true, fit: true }); });
      }
    }
    if (reason === 'new') st.views.clear();
  }

  function afterUndo(before, prevActive) {
    const d = doc();
    const s = store(d);
    if (!d) return;
    if (s) {
      const after = sheetSigs(d);
      const changed = s.list.filter(e => !before || !before.has(e.id) || before.get(e.id) !== after.get(e.id)).map(e => e.id);
      let target = prevActive && s.list.some(e => e.id === prevActive) ? prevActive : s.active;
      if (changed.length && changed.indexOf(target) < 0) target = changed.indexOf(s.active) >= 0 ? s.active : changed[0];
      if (target !== s.active) switchTo(target, { quiet: true, noSave: true, reason: 'undo' });
      else if (prevActive && prevActive !== s.active) { restoreView(s.active); }
    }
    noteState(d);
    renderBar();
  }

  function onLoaded() {
    const d = doc();
    if (!d) return;
    wrapDoc(d);
    noteState(d);
    st.plant = null;
    renderBar();
    revealActiveTab();
  }
  function onCommit() {
    const d = doc();
    if (!d) return;
    noteState(d);
    st.plant = null;
    renderBar();
  }

  /* ================================================================================================================
   * Commands
   * ============================================================================================================== */

  function shortcutFree(sc, self) {
    const p = C.parse(sc);
    return !C.all().some(c => c.name !== self && (c.shortcut || []).some(s => {
      const q = C.parse(s);
      return q.key === p.key && q.ctrl === p.ctrl && q.shift === p.shift && q.alt === p.alt;
    }));
  }
  function reg(name, def) {
    if (def.shortcut) {
      const free = (Array.isArray(def.shortcut) ? def.shortcut : [def.shortcut]).filter(sc => shortcutFree(sc, name));
      if (free.length) def.shortcut = free; else delete def.shortcut;
    }
    C.register(name, Object.assign({ group: 'sheets' }, def));
  }

  const hasDoc = () => !!doc();
  const selectedConnector = () => {
    const E = editor(), d = doc();
    if (!E || !d || E.selection.length !== 1) return null;
    const it = d.get(E.selection[0]);
    return linkSpec(it) ? it : null;
  };

  function registerCommands() {
    reg('sheets.add', { label: 'New sheet', icon: 'file-plus', shortcut: 'Alt+Shift+N', enabled: hasDoc, run: () => add() });
    reg('sheets.duplicate', { label: 'Duplicate sheet', icon: 'duplicate', enabled: hasDoc, run: a => duplicate(a && a.id) });
    reg('sheets.rename', { label: 'Rename sheet…', icon: 'edit', enabled: hasDoc, run: a => startRename(a && a.id) });
    reg('sheets.properties', { label: 'Sheet properties…', icon: 'settings', enabled: hasDoc, run: a => properties(a && a.id) });
    reg('sheets.delete', { label: 'Delete sheet…', icon: 'trash', enabled: () => isMulti(), run: a => remove(a && a.id) });
    reg('sheets.next', { label: 'Next sheet', icon: 'chevron-right', shortcut: 'Alt+PageDown', enabled: () => isMulti(), run: () => next() });
    reg('sheets.prev', { label: 'Previous sheet', icon: 'chevron-left', shortcut: 'Alt+PageUp', enabled: () => isMulti(), run: () => prev() });
    reg('sheets.goto', { label: 'Go to sheet', icon: 'layers', enabled: () => isMulti(), run: a => {
      const all = list();
      const sh = a && a.id ? all.find(s => s.id === a.id) : a && Number.isInteger(a.index) ? all[a.index] : null;
      return sh ? switchTo(sh.id) : false;
    } });
    reg('sheets.moveLeft', { label: 'Move sheet left', icon: 'arrow-left', enabled: () => isMulti() && list().findIndex(s => s.active) > 0, run: () => moveBy(null, -1) });
    reg('sheets.moveRight', { label: 'Move sheet right', icon: 'arrow-right', enabled: () => isMulti() && list().findIndex(s => s.active) < count() - 1, run: () => moveBy(null, 1) });
    reg('sheets.link', { label: 'Link off-page connector…', icon: 'link', enabled: () => !!selectedConnector(), run: a => linkDialog(a && a.id) });
    reg('sheets.jump', { label: 'Go to linked connector', icon: 'external-link', shortcut: 'Alt+J', enabled: () => { const it = selectedConnector(); const pr = it && partnerOf(doc(), it); return !!(pr && pr.it); }, run: a => jumpToPartner(a && a.id) });
    reg('sheets.navigator', { label: 'Project navigator…', icon: 'layers', shortcut: 'Ctrl+Shift+F', enabled: hasDoc, run: a => navigator(a) });
    reg('sheets.reports', { label: 'Project reports…', icon: 'table', enabled: hasDoc, run: a => reports(a) });
    reg('sheets.print', { label: 'Print all sheets / PDF…', icon: 'printer', enabled: hasDoc, run: () => printDialog() });
    reg('sheets.toggle3d', { label: '3D view shows all sheets', checked: () => !!st.prefs.three, run: () => { st.prefs.three = !st.prefs.three; savePrefs(); st.plant = null; refresh3D(); } });
    reg('sheets.toggleSplit', { label: 'AutoDraw splits large processes onto sheets', checked: () => !!st.prefs.split, run: () => { st.prefs.split = !st.prefs.split; savePrefs(); } });
  }

  function savePrefs() { lsSet(LS_PREFS, st.prefs); }
  function refresh3D() {
    const V = PID.View3D;
    if (V && typeof V.isActive === 'function' && V.isActive() && typeof V.rebuild === 'function') safe(() => V.rebuild({ fit: true }));
  }

  /** Multi-sheet projects: File ▸ Print and File ▸ Reports offer every sheet. */
  function wrapCommands() {
    const pr = C.get('file.print');
    if (pr && !pr.__sheets) {
      C.register('file.print', Object.assign({}, pr, { __sheets: true, run: a => (isMulti() ? printDialog() : pr.run(a)) }));
    }
    const rp = C.get('file.reports');
    if (rp && !rp.__sheets) {
      C.register('file.reports', Object.assign({}, rp, { __sheets: true, run: a => (isMulti() ? reports(isObj(a) ? a : { tab: a }) : rp.run(a)) }));
    }
  }

  /* ================================================================================================================
   * Canvas integration: double-click jump, status hint
   * ============================================================================================================== */

  function bindCanvas() {
    const wrap = document.getElementById('canvas-wrap');
    if (!wrap || wrap.__sheets) return;
    wrap.__sheets = true;
    wrap.addEventListener('dblclick', e => {
      const E = editor(), d = doc();
      if (!E || !d || e.altKey || E.tool !== 'select' || E.dragging) return;
      const t = safe(() => E.hitTest(e.clientX, e.clientY), null);
      const it = t && t.item;
      if (!it || !linkSpec(it) || !/^(item|label)$/.test(t.kind)) return;
      const pr = partnerOf(d, it);
      if (!pr || !pr.it) return;
      e.stopPropagation();
      e.preventDefault();
      jumpToPartner(it.id);
    }, true);
  }

  function onSelection(ids) {
    const d = doc(), E = editor();
    if (!d || !E || !ids || ids.length !== 1) return;
    const it = d.get(ids[0]);
    if (!linkSpec(it)) return;
    const pr = partnerOf(d, it);
    if (pr && pr.it) E.setStatus(`Linked to ${pr.sh.name} (${dwgNo(pr.sh)}) — double-click or Alt+J to go there; Alt+double-click edits the text`);
  }

  /* ================================================================================================================
   * Init
   * ============================================================================================================== */

  function init() {
    if (st.inited) return;
    st.inited = true;
    st.prefs = Object.assign({ three: true, split: true }, lsGet(LS_PREFS, {}) || {});
    registerCommands();
    wrapCommands();
    buildBar();
    bindCanvas();
    if (PID.Lint && Array.isArray(PID.Lint.RULES)) installLint(PID.Lint.RULES);
    if (PID.AutoDraw) wrapAutoDraw();
    const d = doc();
    if (d) {
      wrapDoc(d);
      d.on('change', onDocChange);
      noteState(d);
    }
    bus.on('doc:loaded', onLoaded);
    bus.on('doc:commit', onCommit);
    bus.on('selection:change', onSelection);
    bus.on('project:opened', () => { st.views.clear(); renderBar(); });
    bus.on('view:change', PID.throttle ? PID.throttle(() => { const s = store(); if (s && !st.switching) saveView(s.active); }, 250) : () => {});
    renderBar();
  }

  /* placeholders filled by the second half of this file */
  let navigator = () => null, reports = () => null, printDialog = () => null, printAll = () => null;
  let installLint = () => {}, wrapAutoDraw = () => {}, splitTopology = () => null;

  const Sheets = {
    init, list, count, isMulti, activeId, switchTo, next, prev, add, duplicate, remove, rename, move, properties,
    link, unlink, partnerOf, jumpToPartner, linkDialog, createPartner, focusItem, sheetJSON, zoneOf, linkTexts, syncLinks,
    plantDoc, select3D, propsSection, contextItems, menuItems, suggestPartner,
    navigator: a => navigator(a), reports: a => reports(a), printDialog: a => printDialog(a), printAll: a => printAll(a),
    splitTopology: (t, o) => splitTopology(t, o),
    LINKABLE,
    _st: st, _packedJSON: packedJSON,
  };
  PID.Sheets = Sheets;

  /* ================================================================================================================
   * Second half: navigator, project reports, multi-page print, Check rules, AutoDraw split
   * ============================================================================================================== */
  // (defined below)
  Sheets._define = function (impl) {
    if (impl.navigator) navigator = impl.navigator;
    if (impl.reports) reports = impl.reports;
    if (impl.printDialog) printDialog = impl.printDialog;
    if (impl.printAll) printAll = impl.printAll;
    if (impl.installLint) installLint = impl.installLint;
    if (impl.wrapAutoDraw) wrapAutoDraw = impl.wrapAutoDraw;
    if (impl.splitTopology) splitTopology = impl.splitTopology;
  };
  Sheets._h = { store, list, infoOf, dwgNo, sheetLabel, tbOf, linkSpec, partnerOf, suggestPartner, findRef, setProps, safe, toast, icon, str, isObj, plural, logActivity, doc, editor, project, ensure, packedJSON, activate, loadJSON, renumberJSON, renderBar, afterSwitch, settle, saveView, st };
})(window.PID);
