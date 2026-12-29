/* P&ID Designer — properties.js
 * The Properties tab (#props). One selected item -> its editor (component, pipe, text, shape, block); several ->
 * shared properties + arrange commands; nothing selected -> the drawing itself (sheet, display, title block,
 * revisions, abbreviations, notes, settings) and drawing statistics.
 *
 * Editing model (ARCHITECTURE §0): typing previews live through the Doc API (doc.update / setSheet / setSettings,
 * no commit) and every field edit ends with exactly ONE doc.commit('Edit <field>') — on 'change', Enter, blur or
 * when the user clicks anywhere else. Escape reverts the field to its value at focus. Buttons, switches, segmented
 * controls and swatches commit immediately.
 * The panel is rebuilt only when the selection or the structure of the shown item changes (symbol, shape kind ...),
 * on undo / redo / load and on library changes. Every other change re-syncs the controls in place and never touches
 * the field that has keyboard focus, so typing is never interrupted.
 *
 * Public API: PID.Properties = { init(), refresh(), current() -> {mode, ids}, isaMeaning(fn) -> string }.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const el = UI.el;
  const esc = PID.escapeHTML;
  const MM = PID.MM;

  const LS_COLLAPSED = 'pid.props.collapsed';
  const INSTRUMENT_KEYS = ['fn', 'loop', 'loc'];
  const EQUIPMENT_KEYS = ['service', 'data', 'designPressure', 'designTemp', 'material'];
  const STRUCTURE_KEYS = ['symbol', 'shape', 'kind', 'type'];

  const INKS = [
    { value: null, name: 'Black (default)', css: '#000000' },
    { value: '#d32f2f', name: 'Red' },
    { value: '#1565c0', name: 'Blue' },
    { value: '#2e7d32', name: 'Green' },
    { value: '#ef6c00', name: 'Orange' },
    { value: '#757575', name: 'Grey' },
  ];
  const FILLS = [
    { value: null, name: 'No fill', none: true },
    { value: '#ffffff', name: 'White' },
    { value: '#eceff1', name: 'Light grey' },
    { value: '#fff8e1', name: 'Light yellow' },
    { value: '#e3f2fd', name: 'Light blue' },
    { value: '#e8f5e9', name: 'Light green' },
    { value: '#fdecea', name: 'Light red' },
  ];

  /* ================================================================================================================
   * ISA-5.1 instrument identification letters
   * ============================================================================================================== */

  const ISA_FIRST = {
    A: 'Analysis', B: 'Burner', C: 'Conductivity', D: 'Density', E: 'Voltage', F: 'Flow', G: 'Gauging', H: 'Hand',
    I: 'Current', J: 'Power', K: 'Time', L: 'Level', M: 'Moisture', N: 'User-defined', O: 'User-defined', P: 'Pressure',
    Q: 'Quantity', R: 'Radiation', S: 'Speed', T: 'Temperature', U: 'Multivariable', V: 'Vibration', W: 'Weight',
    X: 'Unclassified', Y: 'Event', Z: 'Position',
  };
  // succeeding (readout / output) function letters: [noun, adjective]
  const ISA_FN = {
    A: ['Alarm', 'Alarm'], B: ['User Function', 'User'], C: ['Controller', 'Controlling'], E: ['Element', 'Element'],
    G: ['Gauge', 'Gauge'], I: ['Indicator', 'Indicating'], K: ['Control Station', 'Control Station'], L: ['Light', 'Light'],
    N: ['User Function', 'User'], O: ['Orifice', 'Orifice'], P: ['Test Point', 'Test Point'], Q: ['Totalizer', 'Totalizing'],
    R: ['Recorder', 'Recording'], S: ['Switch', 'Switching'], T: ['Transmitter', 'Transmitting'], U: ['Multifunction', 'Multifunction'],
    V: ['Valve', 'Valve'], W: ['Well', 'Well'], X: ['Unclassified', 'Unclassified'], Y: ['Relay', 'Relay'], Z: ['Actuator', 'Actuating'],
  };
  const ISA_LEVEL = { H: 'High', L: 'Low', M: 'Middle' };

  /** Plain-English meaning of ISA function letters: 'FIC' -> 'Flow Indicating Controller', 'PDT' -> 'Differential
   *  Pressure Transmitter', 'PSV' -> 'Pressure Safety Valve', 'LSHH' -> 'Level Switch High High'. '' for empty input. */
  function isaMeaning(fn) {
    const s = String(fn || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (!s) return '';
    const first = ISA_FIRST[s[0]] || '?';
    const before = [], after = [], fns = [], levels = [];
    let i = 1;
    // variable modifiers directly after the first letter
    for (; i < s.length; i++) {
      const c = s[i], next = s[i + 1], last = i === s.length - 1;
      if (c === 'D') before.push('Differential');
      else if (c === 'F') after.push('Ratio');
      else if (c === 'J') after.push('Scanning');
      else if (c === 'M') after.push('Momentary');
      else if (c === 'K' && !last) after.push('Rate-of-Change');
      else if (c === 'Q' && !last) after.push('Totalizing');
      else if (c === 'S' && (next === 'V' || next === 'E')) after.push('Safety');
      else break;
    }
    for (; i < s.length; i++) {
      const c = s[i];
      if (fns.length && ISA_LEVEL[c] && !(c === 'L' && !fns.length)) { levels.push(ISA_LEVEL[c]); continue; }
      if (s[0] === 'Z' && fns.length && fns[fns.length - 1] === 'S' && (c === 'C' || c === 'O') && i === s.length - 1) {
        levels.push(c === 'C' ? 'Closed' : 'Open');
        continue;
      }
      fns.push(ISA_FN[c] ? c : '?');
    }
    const words = before.concat([first], after);
    fns.forEach((c, k) => {
      if (c === '?') { words.push('?'); return; }
      const lastFn = k === fns.length - 1;
      if (c === 'C' && fns[k + 1] === 'V') { words.push('Control'); return; }
      words.push(ISA_FN[c][lastFn ? 0 : 1]);
    });
    if (!fns.length && !after.length && !before.length && s.length > 1) words.push('?');
    return words.concat(levels).join(' ');
  }

  /* ================================================================================================================
   * State & small helpers
   * ============================================================================================================== */

  const S = {
    inited: false,
    root: null,
    target: null,      // {key, mode, ids}
    bindings: [],      // bound controls of the current panel: {sync(force)}
    session: null,     // live text edit: {b, start, dirty}
    localSel: [],      // selection when no editor is present
    collapsed: {},
    syncQueued: false,
    ltMenu: null,
    mode: 'doc',
  };
  let scope = null; // binding list that receives new bindings while a sub-editor is being built

  const doc = () => (PID.app && PID.app.doc) || null;
  const editor = () => PID.Editor || null;
  const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const norm360 = v => { const r = ((+v % 360) + 360) % 360; return Math.abs(r - 360) < 1e-9 ? 0 : PID.round(r, 0.001); };
  const str = v => (v === null || v === undefined ? '' : String(v));
  const isText = c => !!c && (c.tagName === 'TEXTAREA' || (c.tagName === 'INPUT' && /^(text|search|number|range|)$/.test(c.type || '')));
  const isEditing = c => !!c && document.activeElement === c && isText(c);

  function lsGet(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage blocked or full */ }
  }
  function guard(fn, what) {
    try { return fn(); } catch (e) { console.error(`[PID.Properties] ${what || 'edit'} failed:`, e); return undefined; }
  }
  function toast(msg, type = 'info') { if (UI.toast) UI.toast(msg, { type }); }
  function iconHTML(name, size = 14) { return UI.icon(name, size); }
  function iconSpan(name, size = 14, cls = '') { return el('span', { class: ['pp-ic', cls], html: iconHTML(name, size), 'aria-hidden': 'true' }); }
  function defOf(item) {
    const d = doc();
    return d ? d.symbolDef(item) : (PID.Symbols.get(item.symbol) || PID.Symbols.missing(item.symbol));
  }
  function bind(b) { (scope || S.bindings).push(b); return b; }
  function inScope(list, fn) { const prev = scope; scope = list; try { return fn(); } finally { scope = prev; } }
  function fmtLen(units) {
    const mm = units / MM;
    return mm >= 1000 ? `${PID.fmt(mm / 1000, 2)} m` : `${PID.fmt(mm, 0)} mm`;
  }
  /** Natural sort for tags: 'P-9' < 'P-10'. */
  const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });

  /* ---------------------------------------------- selection ------------------------------------------------- */

  function getSelection() {
    const E = editor();
    if (E) {
      let s = E.selection;
      if (typeof s === 'function') s = guard(() => s.call(E), 'selection');
      if (Array.isArray(s)) return s.slice();
    }
    return S.localSel.slice();
  }
  function selectIds(ids) {
    ids = (ids || []).filter(Boolean);
    const E = editor();
    if (E && typeof E.select === 'function') {
      guard(() => E.select(ids), 'select');
      if (!S.target || S.target.ids.join(',') !== currentIds().join(',')) rebuild();
      return;
    }
    S.localSel = ids;
    PID.bus.emit('selection:change', ids.slice());
  }
  function currentIds() {
    const d = doc();
    return d ? getSelection().filter(id => d.has(id)) : [];
  }

  /* ---------------------------------------------- live edit sessions ---------------------------------------- */

  function sessionFor(b) {
    if (!S.session || S.session.b !== b) {
      if (S.session) commitSession();
      S.session = { b, start: guard(() => b.read(), 'read'), dirty: false };
    }
    return S.session;
  }
  /** Close the current field edit with one commit (if it changed anything). */
  function commitSession() {
    const s = S.session;
    if (!s) return false;
    let done = false;
    if (s.dirty) {
      s.dirty = false;
      const d = doc();
      done = d ? d.commit(s.b.label || 'Edit') : false;
    }
    s.start = guard(() => s.b.read(), 'read');
    return done;
  }
  function endSession(b) {
    if (!S.session || (b && S.session.b !== b)) return;
    commitSession();
    S.session = null;
  }
  function revertSession(b) {
    const s = S.session;
    if (!s || s.b !== b) return;
    if (s.dirty) {
      guard(() => b.write(s.start), 'revert');
      s.dirty = false;
      const d = doc();
      if (d) d.commit(b.label || 'Edit'); // net no change: no history entry
    }
    b.sync(true);
  }
  function liveWrite(b, value) {
    const s = sessionFor(b);
    guard(() => b.write(value), b.label);
    s.dirty = true;
  }
  /** Apply a discrete change (button, switch, swatch ...) and commit it as one step. */
  function act(label, fn) {
    if (S.session) commitSession();
    const d = doc();
    if (!d) return false;
    guard(fn, label);
    const ok = d.commit(label);
    scheduleSync();
    return ok;
  }

  /* ---------------------------------------------- sync ------------------------------------------------------ */

  function syncList(list, force) {
    for (const b of list) guard(() => b.sync(force), 'sync');
  }
  function scheduleSync() {
    if (S.syncQueued) return;
    S.syncQueued = true;
    Promise.resolve().then(() => {
      S.syncQueued = false;
      if (S.root) syncList(S.bindings, false);
    });
  }

  /* ================================================================================================================
   * Control builders. Each returns an element; its binding keeps it in sync with the model.
   * ============================================================================================================== */

  let idSeq = 0;
  const nextId = () => `pp-${++idSeq}`;

  /** Single-line or multi-line text field. o: {key, label (commit label), get, set, placeholder, multiline, rows, cls,
   *  aria, maxlength} */
  function textInput(o) {
    const c = el(o.multiline ? 'textarea' : 'input', {
      class: ['input', 'input-sm', 'pp-input', o.cls], id: nextId(), type: o.multiline ? null : 'text',
      rows: o.multiline ? (o.rows || 3) : null, placeholder: o.placeholder || '', spellcheck: 'false', autocomplete: 'off',
      maxlength: o.maxlength || null, 'data-pkey': o.key, 'aria-label': o.aria || null,
    });
    const b = bind({
      key: o.key, control: c, label: o.label,
      read: () => str(o.get()),
      write: v => o.set(v),
      sync(force) {
        if (!force && isEditing(c)) return;
        const v = str(o.get());
        if (c.value !== v) c.value = v;
        if (o.placeholderFn) c.placeholder = o.placeholderFn();
      },
    });
    c.addEventListener('focus', () => sessionFor(b));
    c.addEventListener('input', () => liveWrite(b, c.value));
    c.addEventListener('change', () => { if (S.session && S.session.b === b) commitSession(); });
    c.addEventListener('blur', () => { endSession(b); b.sync(true); });
    c.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing && (!o.multiline || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        commitSession();
        b.sync(true);
      } else if (e.key === 'Escape') {
        revertSession(b); // the app shell then moves focus back to the canvas
      }
    });
    b.sync(true);
    c.ppBinding = b;
    return c;
  }

  /** Numeric field (text input with arrow-key stepping, units, validation). o: {key, label, get -> number|null,
   *  set(number|null), min, max, step, decimals, unit, placeholder, allowEmpty, integer, cls, aria} */
  function numberInput(o) {
    const step = o.step || 1, dec = o.decimals !== undefined ? o.decimals : 3;
    const c = el('input', {
      class: ['input', 'input-sm', 'pp-input', 'pp-num', o.cls], id: nextId(), type: 'text', inputmode: 'decimal',
      spellcheck: 'false', autocomplete: 'off', placeholder: o.placeholder || '', 'data-pkey': o.key, 'aria-label': o.aria || null,
    });
    const wrap = el('div', { class: ['pp-num-wrap', o.unit ? 'has-unit' : ''] }, c, o.unit ? el('span', { class: 'pp-unit', 'aria-hidden': 'true' }, o.unit) : null);
    const show = v => (v === null || v === undefined || v === '' || !isFinite(+v) ? '' : PID.fmt(+v, dec));
    const inRange = v => (o.min === undefined || v >= o.min) && (o.max === undefined || v <= o.max);
    const clamp = v => PID.clamp(v, o.min !== undefined ? o.min : -Infinity, o.max !== undefined ? o.max : Infinity);
    /** -> number, null (empty and allowed) or undefined (invalid) */
    const parse = s => {
      const t = String(s).trim().replace(',', '.');
      if (!t) return o.allowEmpty ? null : undefined;
      if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return undefined;
      let v = +t;
      if (o.integer) v = Math.round(v);
      return isFinite(v) ? v : undefined;
    };
    const b = bind({
      key: o.key, control: c, label: o.label,
      read: () => o.get(),
      write: v => o.set(v),
      sync(force) {
        if (o.placeholderFn) c.placeholder = o.placeholderFn();
        if (!force && isEditing(c)) return;
        const v = show(o.get());
        if (c.value !== v) c.value = v;
        c.classList.remove('invalid');
      },
    });
    const onEdit = () => {
      const v = parse(c.value);
      const ok = v === null || (v !== undefined && inRange(v));
      c.classList.toggle('invalid', !ok);
      if (ok) liveWrite(b, v);
    };
    const finish = () => {
      const v = parse(c.value);
      if (v !== undefined && v !== null && !inRange(v)) liveWrite(b, clamp(v)); // out of range: clamp on commit
      if (S.session && S.session.b === b) commitSession();
      b.sync(true);
    };
    c.addEventListener('focus', () => sessionFor(b));
    c.addEventListener('input', onEdit);
    c.addEventListener('change', finish);
    c.addEventListener('blur', () => { endSession(b); b.sync(true); });
    c.addEventListener('keydown', e => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const cur = parse(c.value);
        const base = typeof cur === 'number' ? cur : (+o.get() || 0);
        const k = e.shiftKey ? 10 : (e.altKey ? 0.1 : 1);
        let v = base + (e.key === 'ArrowUp' ? 1 : -1) * step * k;
        v = clamp(PID.round(v, Math.min(step * k, step)));
        if (o.integer) v = Math.round(v);
        c.value = show(v);
        c.classList.remove('invalid');
        liveWrite(b, v);
      } else if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        finish();
      } else if (e.key === 'Escape') {
        revertSession(b);
      }
    });
    b.sync(true);
    wrap.ppControl = c;
    return wrap;
  }

  /** On/off switch. o: {key, label, get -> bool|null (null = mixed), set(bool), text} */
  function toggle(o) {
    const input = el('input', { type: 'checkbox', class: 'pp-switch-input', id: nextId(), role: 'switch', 'data-pkey': o.key, 'aria-label': o.aria || null });
    const wrap = el('label', { class: 'pp-switch', for: input.id }, input, el('span', { class: 'pp-switch-track', 'aria-hidden': 'true' }),
      o.text ? el('span', { class: 'pp-switch-text' }, o.text) : null);
    const b = bind({
      key: o.key,
      sync() {
        const v = o.get();
        input.indeterminate = v === null;
        input.checked = v === true;
        input.setAttribute('aria-checked', v === null ? 'mixed' : String(!!v));
        if (o.disabled) input.disabled = !!o.disabled();
      },
    });
    input.addEventListener('change', () => { act(o.label, () => o.set(input.checked)); b.sync(); });
    b.sync();
    wrap.ppControl = input;
    return wrap;
  }

  /** Segmented control. o: {key, label, options: [{value, label?, icon?, svg?, tip?}], get -> value|undefined (mixed),
   *  set(value), block, small} */
  function segmented(o) {
    const seg = el('div', { class: ['seg', 'pp-seg', o.block ? 'block' : '', o.cls], role: 'group', 'aria-label': o.aria || null, 'data-pkey': o.key });
    const btns = o.options.map(opt => {
      const btn = el('button', {
        type: 'button', class: ['pp-seg-btn', opt.label ? '' : 'icon-only'], 'aria-pressed': 'false',
        title: opt.tip || opt.label || null, 'aria-label': opt.tip || opt.label || null,
        'data-pkey': `${o.key}:${opt.value === null ? 'null' : opt.value}`,
        html: (opt.icon ? iconHTML(opt.icon, 14) : (opt.svg || '')) + (opt.label ? `<span>${esc(opt.label)}</span>` : ''),
      });
      btn.addEventListener('click', () => {
        if (same(o.get(), opt.value)) return;
        act(o.label, () => o.set(opt.value));
      });
      seg.appendChild(btn);
      return { btn, opt };
    });
    bind({
      key: o.key,
      sync() {
        const v = o.get();
        for (const { btn, opt } of btns) {
          const on = same(v, opt.value);
          btn.classList.toggle('active', on);
          btn.setAttribute('aria-pressed', String(on));
          if (opt.disabled) btn.disabled = !!opt.disabled();
        }
      },
    }).sync();
    return seg;
  }

  /** Native select. o: {key, label, options: [[value, label]], get, set} */
  function selectInput(o) {
    const opts = UI.normOptions(o.options);
    const c = el('select', { class: ['select', 'input-sm', 'pp-select', o.cls], id: nextId(), 'data-pkey': o.key, 'aria-label': o.aria || null });
    opts.forEach((op, i) => c.appendChild(el('option', { value: String(i), disabled: !!op.disabled }, op.label)));
    const extra = el('option', { value: 'x', hidden: true }, '');
    c.appendChild(extra);
    bind({
      key: o.key,
      sync() {
        const v = o.get();
        const i = opts.findIndex(op => String(op.value) === String(v === null || v === undefined ? '' : v) || same(op.value, v));
        if (i >= 0) c.value = String(i);
        else { extra.textContent = v === undefined ? '— mixed —' : str(v) || '—'; c.value = 'x'; }
      },
    }).sync();
    c.addEventListener('change', () => {
      const op = opts[+c.value];
      if (op) act(o.label, () => o.set(op.value));
    });
    return c;
  }

  /** The colour that their layers give to these items, when it is the same for all (js/layers-lib.js), else null. */
  function layerInk(ids) {
    const states = PID.LayerLib.states(doc()), inks = new Set(ids.map(id => (states && states.get(id) || {}).color || null));
    return inks.size === 1 ? Array.from(inks)[0] : null;
  }

  /** Colour swatches + custom colour. o: {key, label, list, get -> value|undefined (mixed), set(value)} */
  function swatches(o) {
    const list = o.list || INKS, ids = o.list ? null : currentIds();
    const box = el('div', { class: 'pp-swatches', role: 'group', 'aria-label': o.aria || null, 'data-pkey': o.key });
    const btns = list.map(sw => {
      const css = sw.css || sw.value || 'transparent';
      const btn = el('button', {
        type: 'button', class: ['pp-swatch', sw.none ? 'is-none' : ''], title: sw.name, 'aria-label': sw.name, 'aria-pressed': 'false',
        style: { '--sw': css }, 'data-pkey': `${o.key}:${sw.value || 'none'}`,
      });
      btn.addEventListener('click', () => { if (!same(o.get(), sw.value)) act(o.label, () => o.set(sw.value)); });
      box.appendChild(btn);
      return { btn, sw };
    });
    const picker = el('input', { type: 'color', class: 'pp-swatch-picker', 'data-pkey': `${o.key}:custom`, title: 'Custom colour…', 'aria-label': 'Custom colour', tabindex: '0' });
    const custom = el('label', { class: 'pp-swatch pp-swatch-custom', title: 'Custom colour…' }, picker);
    box.appendChild(custom);
    let pickDirty = false;
    picker.addEventListener('input', () => {
      if (S.session) commitSession();
      guard(() => o.set(picker.value), o.label);
      pickDirty = true;
    });
    picker.addEventListener('change', () => {
      if (pickDirty) { pickDirty = false; const d = doc(); if (d) d.commit(o.label); }
    });
    bind({
      key: o.key,
      sync() {
        const v = o.get();
        if (ids) { // no colour of its own: black, or the colour of the layer
          const c = layerInk(ids), b = btns[0].btn, name = c ? 'Colour of the layer' : INKS[0].name;
          b.style.setProperty('--sw', c || INKS[0].css);
          b.title = name;
          b.setAttribute('aria-label', name);
        }
        let hit = false;
        for (const { btn, sw } of btns) {
          const on = v !== undefined && same(v || null, sw.value);
          if (on) hit = true;
          btn.classList.toggle('active', on);
          btn.setAttribute('aria-pressed', String(on));
        }
        const isCustom = !hit && typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
        custom.classList.toggle('active', isCustom);
        custom.style.setProperty('--sw', isCustom ? v : '');
        if (isCustom && document.activeElement !== picker) picker.value = v;
      },
    }).sync();
    return box;
  }

  /** Line type picker: a button showing the type's preview that opens a list of all line types with previews.
   *  o: {key, label, get -> type|undefined (mixed), set(type)} */
  function lineTypeSelect(o) {
    const btn = el('button', { type: 'button', class: 'pp-ltsel', id: nextId(), 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'data-pkey': o.key });
    const b = bind({
      key: o.key,
      sync() {
        const t = o.get();
        const lt = t && PID.LineTypes[t];
        btn.innerHTML = (lt ? `<span class="pp-ltsel-prev">${PID.LineTypes.preview(t, 44, 12)}</span>` : '<span class="pp-ltsel-prev pp-mixed">—</span>') +
          `<span class="pp-ltsel-name">${esc(lt ? lt.name : 'Mixed')}</span>${iconHTML('chevron-down', 13)}`;
        btn.title = lt ? lt.name : 'Several line types';
      },
    });
    btn.addEventListener('click', () => {
      if (S.ltMenu && S.ltMenu.anchor === btn) { closeLtMenu(); return; }
      openLtMenu(btn, o.get(), type => { if (type !== o.get()) act(o.label, () => o.set(type)); b.sync(); });
    });
    btn.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); btn.click(); }
    });
    b.sync();
    return btn;
  }

  function openLtMenu(anchor, current, onPick) {
    closeLtMenu();
    if (UI.closeMenus) UI.closeMenus();
    const list = el('div', { class: 'menu pp-ltmenu', role: 'listbox', tabindex: '-1', 'aria-label': 'Line types' });
    for (const [group, title] of [['process', 'Process lines'], ['signal', 'Signal lines']]) {
      list.appendChild(el('div', { class: 'menu-header' }, title));
      for (const key of PID.LineTypes.order) {
        const lt = PID.LineTypes[key];
        if ((lt.group || 'process') !== group) continue;
        const on = key === current;
        list.appendChild(el('div', {
          class: ['menu-item', 'pp-lt-opt', on ? 'checked' : ''], role: 'option', tabindex: '-1', 'aria-selected': String(on), dataset: { lt: key },
        },
        el('span', { class: 'menu-icon', html: on ? iconHTML('check', 14) : '' }),
        el('span', { class: 'pp-lt-opt-prev', html: PID.LineTypes.preview(key, 56, 12) }),
        el('span', { class: 'menu-label' }, lt.name)));
      }
    }
    (document.getElementById('menu-root') || document.body).appendChild(list);
    const r = anchor.getBoundingClientRect();
    const w = Math.max(r.width, 256);
    list.style.width = `${Math.round(w)}px`;
    const h = list.offsetHeight;
    let x = Math.min(r.left, window.innerWidth - w - 6), y = r.bottom + 3;
    if (y + h > window.innerHeight - 6) y = Math.max(6, r.top - h - 3);
    list.style.left = `${Math.round(Math.max(6, x))}px`;
    list.style.top = `${Math.round(y)}px`;

    const rows = () => Array.from(list.querySelectorAll('.pp-lt-opt'));
    const focusRow = row => {
      rows().forEach(x2 => x2.classList.toggle('focused', x2 === row));
      if (row) { try { row.focus({ preventScroll: true }); } catch (e) { row.focus(); } row.scrollIntoView({ block: 'nearest' }); }
    };
    const close = () => {
      if (!S.ltMenu || S.ltMenu.el !== list) return;
      S.ltMenu = null;
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      if (S.root) S.root.removeEventListener('scroll', close);
      list.remove();
      anchor.setAttribute('aria-expanded', 'false');
      anchor.classList.remove('open');
    };
    const pick = key => {
      close();
      try { anchor.focus({ preventScroll: true }); } catch (e) { /* gone */ }
      guard(() => onPick(key), 'line type');
    };
    const onDown = e => { if (!list.contains(e.target) && !anchor.contains(e.target)) close(); };
    list.addEventListener('click', e => { const row = e.target.closest('.pp-lt-opt'); if (row) pick(row.dataset.lt); });
    list.addEventListener('mousemove', e => { const row = e.target.closest('.pp-lt-opt'); if (row && !row.classList.contains('focused')) focusRow(row); });
    list.addEventListener('keydown', e => {
      const all = rows();
      const cur = list.querySelector('.pp-lt-opt.focused');
      const i = all.indexOf(cur);
      let handled = true;
      switch (e.key) {
        case 'ArrowDown': focusRow(all[(i + 1) % all.length]); break;
        case 'ArrowUp': focusRow(all[(i - 1 + all.length) % all.length]); break;
        case 'Home': focusRow(all[0]); break;
        case 'End': focusRow(all[all.length - 1]); break;
        case 'Enter': case ' ': if (cur) pick(cur.dataset.lt); break;
        case 'Escape': close(); try { anchor.focus({ preventScroll: true }); } catch (err) { /* gone */ } break;
        case 'Tab': close(); handled = false; break;
        default:
          if (e.ctrlKey || e.metaKey || e.altKey) { close(); return; }
          if (e.key && e.key.length === 1) {
            const ch = e.key.toLowerCase();
            for (let k = 1; k <= all.length; k++) {
              const row = all[(i + k) % all.length];
              if (row.textContent.trim().toLowerCase().startsWith(ch)) { focusRow(row); break; }
            }
          }
      }
      if (handled) { e.preventDefault(); e.stopPropagation(); }
    });
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    if (S.root) S.root.addEventListener('scroll', close, { passive: true });
    anchor.setAttribute('aria-expanded', 'true');
    anchor.classList.add('open');
    S.ltMenu = { el: list, anchor, close };
    focusRow(rows().find(x2 => x2.dataset.lt === current) || rows()[0]);
  }
  function closeLtMenu() { if (S.ltMenu) S.ltMenu.close(); }

  /** Small icon button. */
  function iconBtn(icon, title, onClick, opts = {}) {
    const b = el('button', {
      type: 'button', class: ['icon-btn', 'sm', 'pp-ibtn', opts.cls], title, 'aria-label': title, html: iconHTML(icon, opts.size || 14),
      'data-pkey': opts.key || null, 'aria-pressed': opts.pressed !== undefined ? String(!!opts.pressed) : null,
    });
    b.addEventListener('click', e => { e.preventDefault(); onClick(e, b); });
    return b;
  }
  /** Small text button with optional icon. */
  function smallBtn(label, icon, onClick, opts = {}) {
    const b = el('button', { type: 'button', class: ['btn', 'btn-sm', 'pp-btn', opts.cls], title: opts.title || null, 'data-pkey': opts.key || null },
      icon ? el('span', { class: 'btn-icon', html: iconHTML(icon, 13) }) : null, el('span', null, label));
    b.addEventListener('click', e => { e.preventDefault(); onClick(e, b); });
    return b;
  }
  /** Button bound to a command: disabled when the command is missing or disabled. */
  function cmdBtn(command, icon, label, opts = {}) {
    const C = PID.Commands;
    const tip = () => {
      const c = C.get(command);
      const sc = c && c.shortcut ? C.format(c.shortcut) : '';
      return sc ? `${label} (${sc})` : label;
    };
    const b = opts.text
      ? smallBtn(label, icon, () => { if (!C.run(command)) toast(`${label} is not available.`, 'warn'); scheduleSync(); }, { key: 'cmd:' + command })
      : iconBtn(icon, label, () => { if (!C.run(command)) toast(`${label} is not available.`, 'warn'); scheduleSync(); }, { key: 'cmd:' + command });
    bind({
      sync() {
        const ok = C.isEnabled(command) || (opts.fallback ? !!opts.fallback.enabled() : false);
        b.disabled = !ok;
        b.title = tip();
      },
    }).sync();
    if (opts.fallback) {
      b.addEventListener('click', e => {
        if (C.isEnabled(command)) return;
        e.stopImmediatePropagation();
        guard(opts.fallback.run, label);
      }, true);
    }
    return b;
  }

  /* ---------------------------------------------- layout helpers -------------------------------------------- */

  /** Two-column field row: label | control. */
  function row(label, control, opts = {}) {
    const controls = Array.isArray(control) ? control.filter(Boolean) : [control];
    const first = controls[0];
    const target = first && (first.ppControl || first);
    return el('div', { class: ['pp-row', opts.top ? 'top' : '', opts.cls], hidden: opts.hidden || null, 'data-row': opts.name || null },
      el('label', { class: 'pp-label', for: target && target.id ? target.id : null, title: opts.tip || label }, label),
      el('div', { class: ['pp-ctl', opts.ctlCls] }, controls));
  }
  /** Layer of the selected item(s): automatic by discipline, or one of the project's layers (js/layers-lib.js). */
  function layerRow(get, set) {
    const d = doc(), LL = PID.LayerLib, r = LL.rules(d), ids = currentIds(); // new rules rebuild the panel
    const options = [{ value: '', label: 'Automatic' }].concat(LL.all(r).filter(l => LL.assignable(r, l.id)).map(l => ({ value: l.id, label: l.name })));
    const known = v => (v && LL.assignable(r, v) ? v : '');
    const sel = selectInput({ key: 'layer', label: 'Change layer', aria: 'Layer', options, get: () => { const v = get(); return v === undefined ? v : known(v); }, set: v => set(v || null) });
    const note = hint('');
    bind({
      sync() {
        const items = ids.map(id => d.get(id)).filter(Boolean), autos = LL.autoNames(d, items), states = LL.states(d);
        sel.options[0].textContent = `Automatic${autos.length === 1 ? ` (${autos[0]})` : ''}`;
        const n = states ? items.filter(it => (states.get(it.id) || {}).locked).length : 0;
        note.hidden = !n;
        note.textContent = `${items.length > 1 ? `${n} of ${items.length} are on a locked layer` : 'Its layer is locked'}: no moving, reshaping or deleting. Unlock the layer in View ▸ Layers.`;
      },
    }).sync();
    return [row('Layer', sel), note];
  }
  /** Controls that move, turn or reshape an item: off while the item or its layer is locked. */
  function unlockedOnly(box, locked) {
    bind({
      sync() {
        const off = locked();
        for (const c of box.querySelectorAll('input, select, button')) if (!c.classList.contains('pp-sec-toggle')) c.disabled = off;
        box.title = off ? 'Locked. Unlock the item or its layer first.' : '';
      },
    }).sync();
    return box;
  }
  /** Row with a switch on the right. */
  function trow(label, sw, opts = {}) {
    const ctl = sw.ppControl;
    return el('div', { class: ['pp-trow', opts.cls], title: opts.tip || null },
      el('label', { class: 'pp-label', for: ctl ? ctl.id : null }, label), sw);
  }
  /** Full-width field: label above the control. */
  function block(label, control, opts = {}) {
    const target = control && (control.ppControl || control);
    return el('div', { class: ['pp-block', opts.cls] },
      label ? el('div', { class: 'pp-block-head' },
        el('label', { class: 'pp-label', for: target && target.id ? target.id : null }, label), opts.aside || null) : null,
      control, opts.hint ? el('div', { class: 'pp-hint' }, opts.hint) : null);
  }
  function hint(text, cls) { return el('div', { class: ['pp-hint', cls] }, text); }

  /** Collapsible section; collapsed state persisted per panel mode. */
  function section(key, title, children, opts = {}) {
    const k = `${S.mode}.${key}`;
    const collapsed = S.collapsed[k] !== undefined ? !!S.collapsed[k] : !!opts.collapsed;
    const sec = el('section', { class: ['pp-sec', collapsed ? 'collapsed' : '', opts.cls], 'data-sec': key });
    const countEl = opts.count !== undefined && opts.count !== null ? el('span', { class: 'pp-sec-count' }, String(opts.count)) : null;
    const tog = el('button', { type: 'button', class: 'pp-sec-toggle', 'data-pkey': `sec.${key}`, 'aria-expanded': String(!collapsed) },
      el('span', { class: 'pp-chev', html: iconHTML('chevron-down', 13) }), el('span', { class: 'pp-sec-title' }, title), countEl);
    tog.addEventListener('click', () => {
      const now = !sec.classList.contains('collapsed');
      sec.classList.toggle('collapsed', now);
      tog.setAttribute('aria-expanded', String(!now));
      S.collapsed[k] = now;
      lsSet(LS_COLLAPSED, S.collapsed);
    });
    sec.appendChild(el('div', { class: 'pp-sec-head' }, tog, opts.actions ? el('div', { class: 'pp-sec-actions' }, opts.actions) : null));
    sec.appendChild(el('div', { class: 'pp-sec-body' }, (Array.isArray(children) ? children : [children]).filter(Boolean)));
    if (opts.countFn && countEl) bind({ sync() { countEl.textContent = String(opts.countFn()); } });
    return sec;
  }

  /** Sticky panel header. o: {thumb (svg markup), icon, title, sub, actions, paper} */
  function header(o) {
    const pic = el('div', { class: ['pp-head-pic', o.paper ? 'paper' : ''], html: o.thumb || iconHTML(o.icon || 'info', 20) });
    const title = el('div', { class: 'pp-head-title' }, o.title || '');
    const sub = el('div', { class: 'pp-head-sub' }, o.sub || '');
    const head = el('div', { class: 'pp-head' }, pic, el('div', { class: 'pp-head-text' }, title, sub),
      o.actions ? el('div', { class: 'pp-head-actions' }, o.actions) : null);
    if (o.sync) bind({ sync: () => o.sync({ pic, title, sub }) }).sync();
    return head;
  }

  function notice(icon, text, kind = 'warn') {
    return el('div', { class: ['pp-notice', `pp-notice-${kind}`] }, iconSpan(icon, 15), el('div', null, text));
  }

  /* ---------------------------------------------- inline SVG glyphs ----------------------------------------- */

  const svg = (w, h, body) => `<svg class="pp-glyph" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  function arrowGlyph(kind) {
    const head = (x, dir) => `<path d="M${x} 5l${-dir * 6} -3.4v6.8z" fill="currentColor" stroke="none"/>`;
    const line = (a, b) => `<path d="M${a} 5H${b}" stroke-width="1.5"/>`;
    switch (kind) {
      case 'start': return svg(26, 10, line(8, 24) + head(2, -1));
      case 'end': return svg(26, 10, line(2, 18) + head(24, 1));
      case 'both': return svg(26, 10, line(8, 18) + head(2, -1) + head(24, 1));
      case 'mid': return svg(26, 10, line(2, 24) + head(16, 1));
      default: return svg(26, 10, line(2, 24));
    }
  }
  function labelPosGlyph(pos) {
    const box = { bottom: [5, 2], top: [5, 8], left: [10, 5], right: [1, 5] }[pos];
    const bar = { bottom: 'M4 14H12', top: 'M4 2H12', left: 'M1 8H6', right: 'M10 8H15' }[pos];
    return svg(16, 16, `<rect x="${box[0]}" y="${box[1]}" width="6" height="6" rx="1" stroke-width="1.3"/><path d="${bar}" stroke-width="2.2"/>`);
  }
  function alignGlyph(anchor) {
    const rows = anchor === 'start' ? ['M2 4H14', 'M2 8H10', 'M2 12H12'] : anchor === 'end' ? ['M2 4H14', 'M6 8H14', 'M4 12H14'] : ['M2 4H14', 'M4 8H12', 'M3 12H13'];
    return svg(16, 16, `<path d="${rows.join('')}" stroke-width="1.6"/>`);
  }
  function dashGlyph(dash) {
    const da = PID.Symbols.dashArray(dash);
    return svg(30, 10, `<path d="M2 5H28" stroke-width="1.6"${da ? ` stroke-dasharray="${da}"` : ''} stroke-linecap="${dash === 'dotted' ? 'round' : 'butt'}"/>`);
  }
  function pageGlyph(landscape) {
    return landscape ? svg(18, 14, '<rect x="2" y="3" width="14" height="9" rx="1" stroke-width="1.4"/>') : svg(18, 14, '<rect x="5" y="1" width="8" height="12" rx="1" stroke-width="1.4"/>');
  }
  const DIR_ARROW = { N: '↑', E: '→', S: '↓', W: '←', any: '•' };

  /* ================================================================================================================
   * Panel orchestration
   * ============================================================================================================== */

  function modeFor(ids) {
    const d = doc();
    if (!d || !ids.length) return 'doc';
    if (ids.length > 1) return 'multi';
    const it = d.get(ids[0]);
    return it ? it.type : 'doc';
  }

  function captureFocus() {
    const ae = document.activeElement;
    if (!ae || !S.root || !S.root.contains(ae)) return null;
    const key = ae.getAttribute('data-pkey');
    if (!key) return null;
    let start = null, end = null;
    try { start = ae.selectionStart; end = ae.selectionEnd; } catch (e) { /* not a text control */ }
    return { key, start, end };
  }
  function restoreFocus(f) {
    if (!f) return;
    const c = S.root.querySelector(`[data-pkey="${CSS.escape(f.key)}"]`);
    if (!c) return;
    try { c.focus({ preventScroll: true }); } catch (e) { c.focus(); }
    if (f.start !== null && f.start !== undefined && typeof c.setSelectionRange === 'function') {
      try { c.setSelectionRange(Math.min(f.start, c.value.length), Math.min(f.end, c.value.length)); } catch (e) { /* ignore */ }
    }
  }

  /** Build the panel for the current selection. */
  function rebuild() {
    if (!S.root) return;
    const d = doc();
    const ids = currentIds();
    const mode = modeFor(ids);
    const key = `${mode}:${ids.join(',')}`;
    const sameTarget = !!S.target && S.target.key === key;
    const focus = sameTarget ? captureFocus() : null;
    const scroll = sameTarget ? S.root.scrollTop : 0;
    if (S.session) endSession(); // the edited control is about to disappear: close its edit with one commit
    closeLtMenu();
    S.bindings = [];
    S.mode = mode;
    let parts;
    try {
      if (!d) parts = [el('div', { class: 'empty-state' }, 'No drawing is open.')];
      else if (mode === 'doc') parts = buildDocPanel(d);
      else if (mode === 'multi') parts = buildMultiPanel(d, ids);
      else {
        const it = d.get(ids[0]);
        parts = mode === 'component' ? buildComponentPanel(d, it)
          : mode === 'pipe' ? buildPipePanel(d, it)
            : mode === 'text' ? buildTextPanel(d, it)
              : mode === 'shape' ? buildShapePanel(d, it)
                : mode === 'block' ? buildBlockPanel(d, it) : buildDocPanel(d);
      }
    } catch (e) {
      console.error('[PID.Properties] panel failed to build:', e);
      S.bindings = [];
      parts = [el('div', { class: 'empty-state' }, iconSpan('alert', 22), el('div', null, 'The properties of this item could not be displayed.'))];
    }
    const panel = el('div', { class: ['pp', `pp-mode-${mode}`], 'data-mode': mode }, parts);
    S.root.replaceChildren(panel);
    S.target = { key, mode, ids };
    S.root.scrollTop = scroll;
    restoreFocus(focus);
  }

  /* ---------------------------------------------- events ---------------------------------------------------- */

  function onSelection(ids) {
    if (!editor() && Array.isArray(ids)) S.localSel = ids.slice();
    rebuild();
  }

  function onDocChange(e) {
    if (!e || !S.root) return;
    if (e.kind === 'reset' || (e.kind === 'settings' && e.keys && e.keys.indexOf('layers') >= 0) || (e.kind === 'sheet' && e.keys && e.keys.indexOf('tbTemplate') >= 0)) { rebuild(); return; }
    const shown = S.target ? S.target.ids : [];
    const ids = e.ids || [];
    if (e.kind === 'remove' && ids.some(id => shown.indexOf(id) >= 0)) { rebuild(); return; }
    if (e.kind === 'update' && (!e.keys || e.keys.some(k => STRUCTURE_KEYS.indexOf(k) >= 0)) && ids.some(id => shown.indexOf(id) >= 0)) {
      if (e.keys) { rebuild(); return; }
    }
    if (e.kind === 'add' && !shown.length) { scheduleSync(); return; }
    scheduleSync();
  }

  function onLibrary(e) {
    const d = doc();
    if (!d || !S.target) return;
    const id = e && e.id;
    const hit = S.target.ids.some(x => { const it = d.get(x); return it && it.type === 'component' && (!id || it.symbol === id); });
    if (hit) rebuild(); else scheduleSync();
  }

  /** Clicking anywhere outside the field being edited closes its edit first (before the click does anything). */
  function onPointerDownCapture(e) {
    const s = S.session;
    if (!s || !s.dirty) return;
    const c = s.b.control;
    if (c && (c === e.target || c.contains(e.target))) return;
    commitSession();
  }

  /* ================================================================================================================
   * Document panel (nothing selected)
   * ============================================================================================================== */

  function sizeLabel(k) {
    if (k === 'Custom') return 'Custom size';
    const dims = PID.SheetSizes[k];
    if (!dims) return k;
    if (/^ANSI/.test(k)) return `${k} — ${PID.fmt(dims[0] / 96, 1)} × ${PID.fmt(dims[1] / 96, 1)} in`;
    return `${k} — ${Math.round(dims[0] / MM)} × ${Math.round(dims[1] / MM)} mm`;
  }

  function buildDocPanel(d) {
    const sh = () => d.sheet, st = () => d.settings;
    const setSheet = p => d.setSheet(p);
    const setSet = p => d.setSettings(p);
    const parts = [];

    parts.push(header({
      icon: 'file-text', title: 'Drawing',
      sync: ({ title, sub }) => {
        const p = PID.app && PID.app.project;
        title.textContent = (p && p.name) || 'Drawing';
        const s = sh();
        const n = d.items.length;
        sub.textContent = `${s.size === 'Custom' ? 'Custom' : s.size} ${s.orientation === 'portrait' ? 'portrait' : 'landscape'} · ${plural(n, 'item')}`;
      },
    }));
    parts.push(hint('Nothing selected — these settings apply to the whole drawing. Select an item on the sheet to edit it.', 'pp-intro'));

    /* sheet */
    const sizes = Object.keys(PID.SheetSizes).concat(['Custom']);
    const sizeSel = selectInput({
      key: 'sheet.size', label: 'Edit sheet size', options: sizes.map(k => [k, sizeLabel(k)]), get: () => sh().size,
      set: k => (k === 'Custom' ? setSheet({ size: 'Custom', width: sh().width, height: sh().height }) : setSheet({ size: k })),
    });
    const orient = segmented({
      key: 'sheet.orientation', label: 'Edit sheet orientation', block: true,
      options: [{ value: 'landscape', label: 'Landscape', svg: pageGlyph(true) }, { value: 'portrait', label: 'Portrait', svg: pageGlyph(false) }],
      get: () => sh().orientation,
      set: o => {
        const s = sh();
        if (s.size === 'Custom') {
          const swap = o === 'landscape' ? s.height > s.width : s.width > s.height;
          setSheet(swap ? { orientation: o, width: s.height, height: s.width } : { orientation: o });
        } else setSheet({ orientation: o });
      },
    });
    const wIn = numberInput({ key: 'sheet.w', label: 'Edit sheet width', unit: 'mm', min: 30, max: 5000, step: 1, decimals: 1, get: () => sh().width / MM, set: v => setSheet({ size: 'Custom', width: v * MM }) });
    const hIn = numberInput({ key: 'sheet.h', label: 'Edit sheet height', unit: 'mm', min: 30, max: 5000, step: 1, decimals: 1, get: () => sh().height / MM, set: v => setSheet({ size: 'Custom', height: v * MM }) });
    const customRow = row('Size (mm)', [wIn, el('span', { class: 'pp-times' }, '×'), hIn], { ctlCls: 'pp-pair' });
    const paperInfo = el('span', { class: 'pp-value' });
    bind({
      sync() {
        const s = sh();
        customRow.hidden = s.size !== 'Custom';
        paperInfo.textContent = `${PID.fmt(s.width / MM, 0)} × ${PID.fmt(s.height / MM, 0)} mm`;
      },
    }).sync();
    parts.push(section('sheet', 'Sheet', [row('Size', sizeSel), row('Orientation', orient), customRow, row('Paper', paperInfo)]));

    /* display */
    const tg = (label, key, getter, setter, tip) => trow(label, toggle({ key, label: `${label} ${getter() ? 'off' : 'on'}`, get: getter, set: setter }), { tip });
    const sheetToggle = (label, key) => {
      const t = toggle({ key: `sheet.${key}`, label: `Toggle ${label.toLowerCase()}`, get: () => !!sh()[key], set: v => setSheet({ [key]: v }) });
      return trow(label, t);
    };
    const settingToggle = (label, key) => {
      const t = toggle({ key: `settings.${key}`, label: `Toggle ${label.toLowerCase()}`, get: () => !!st()[key], set: v => setSet({ [key]: v }) });
      return trow(label, t);
    };
    void tg;
    const jumps = segmented({
      key: 'settings.lineJumps', label: 'Edit line jump style', block: true,
      options: [{ value: 'arc', label: 'Arc' }, { value: 'gap', label: 'Gap' }, { value: 'none', label: 'None' }],
      get: () => st().lineJumps, set: v => setSet({ lineJumps: v }),
    });
    parts.push(section('display', 'Display', [
      sheetToggle('Border', 'showBorder'), sheetToggle('Zone markers', 'showZones'), sheetToggle('Title block', 'showTitleBlock'),
      sheetToggle('Legend panel', 'showLegend'), sheetToggle('Equipment header', 'showEquipmentHeader'),
      el('div', { class: 'pp-sep' }),
      settingToggle('Grid', 'showGrid'), settingToggle('Snap to grid', 'snap'),
      row('Line jumps', jumps),
    ]));

    /* title block */
    const TB = [
      ['company', 'Company'], ['client', 'Client'], ['project', 'Project'], ['title', 'Title'], ['subtitle', 'Subtitle'],
      ['drawingNo', 'Drawing no.'], ['sheetNo', 'Sheet'], ['rev', 'Revision'], ['date', 'Date'], ['scale', 'Scale'],
      ['drawnBy', 'Drawn by'], ['checkedBy', 'Checked by'], ['approvedBy', 'Approved by'],
    ];
    const tbRows = TB.map(([key, label]) => {
      const input = textInput({
        key: `tb.${key}`, label: 'Edit title block', get: () => (sh().titleBlock || {})[key], set: v => setSheet({ titleBlock: { [key]: v } }),
        placeholder: key === 'date' ? 'YYYY-MM-DD' : '', cls: /^(drawingNo|sheetNo|rev|date|scale)$/.test(key) ? 'mono' : '',
      });
      if (key === 'date') {
        const today = iconBtn('clock', 'Set to today', () => act('Edit title block', () => setSheet({ titleBlock: { date: PID.fmtDay() } })), { key: 'tb.date.today' });
        return row(label, [input, today]);
      }
      return row(label, input);
    });
    if (PID.TitleBlocks) tbRows.unshift(...PID.TitleBlocks.propsRows({ d, row, textInput, setSheet, smallBtn }));
    parts.push(section('titleBlock', 'Title block', tbRows));

    /* revisions, abbreviations, notes */
    parts.push(revisionsSection(d));
    parts.push(abbreviationsSection(d));
    const notes = textInput({
      key: 'sheet.notes', label: 'Edit notes', multiline: true, rows: 4, placeholder: 'One note per line',
      get: () => (sh().notes || []).join('\n'),
      set: v => setSheet({ notes: String(v).split('\n').map(l => l.replace(/\s+$/, '')).filter(l => l.trim()) }),
    });
    parts.push(section('notes', 'Notes', [block(null, notes, { hint: 'One note per line. Notes are listed in the legend panel.' })], { countFn: () => (sh().notes || []).length, count: (sh().notes || []).length }));

    /* floors */
    parts.push(floorsSection(d));

    /* settings */
    const grid = numberInput({ key: 'settings.gridSize', label: 'Edit grid size', unit: 'px', min: 1, max: 100, step: 5, decimals: 2, get: () => st().gridSize, set: v => setSet({ gridSize: v }) });
    const tagStart = numberInput({ key: 'settings.tagStart', label: 'Edit tag start number', min: 0, max: 99999, step: 1, integer: true, get: () => st().tagStart, set: v => setSet({ tagStart: v }) });
    const defLt = lineTypeSelect({ key: 'settings.defaultLineType', label: 'Edit default line type', get: () => st().defaultLineType, set: t => setSet({ defaultLineType: t }) });
    const wheel = segmented({
      key: 'settings.wheel', label: 'Edit mouse wheel', block: true,
      options: [{ value: 'zoom', label: 'Zoom' }, { value: 'pan', label: 'Pan' }], get: () => st().wheel, set: v => setSet({ wheel: v }),
    });
    parts.push(section('settings', 'Settings', [
      row('Grid size', grid, { tip: 'Grid spacing in drawing units (1 px = 0.26 mm at 100 %)' }),
      row('Tag start', tagStart, { tip: 'First number used for automatic tags (P-101 …)' }),
      row('Default line', defLt, { tip: 'Line type used by the pipe tool' }),
      row('Mouse wheel', wheel),
      trow('Heal pipes on delete', toggle({ key: 'settings.healOnDelete', label: 'Toggle heal on delete', get: () => !!st().healOnDelete, set: v => setSet({ healOnDelete: v }) }),
        { tip: 'Deleting an in-line valve joins the two pipe pieces again' }),
    ]));

    /* statistics */
    parts.push(section('stats', 'Statistics', statisticsBox(d)));
    return parts;
  }

  /* ---------------------------------------------- revisions ------------------------------------------------- */

  function nextRev(r) {
    const s = String(r || '').trim().toUpperCase();
    if (!s) return 'A';
    if (/^\d+$/.test(s)) return String(+s + 1);
    if (/^[A-Z]+$/.test(s)) {
      const a = s.split('');
      let i = a.length - 1;
      while (i >= 0) {
        if (a[i] !== 'Z') { a[i] = String.fromCharCode(a[i].charCodeAt(0) + 1); return a.join(''); }
        a[i] = 'A'; i--;
      }
      return 'A' + a.join('');
    }
    const m = /^(.*?)(\d+)$/.exec(s);
    if (m) return m[1] + String(+m[2] + 1).padStart(m[2].length, '0');
    return s + '1';
  }

  /** Editable list (revisions / abbreviations) that rebuilds its rows only when their number changes. */
  function listEditor(o) {
    const listEl = el('div', { class: ['pp-list', o.cls] });
    let rows = [], count = -1;
    const rebuildRows = () => {
      const keep = captureFocus();
      const data = o.items();
      rows = [];
      listEl.textContent = '';
      inScope(rows, () => data.forEach((entry, i) => listEl.appendChild(o.row(entry, i, data.length))));
      if (!data.length && o.empty) listEl.appendChild(el('div', { class: 'pp-list-empty' }, o.empty));
      count = data.length;
      if (keep) restoreFocus(keep);
    };
    bind({
      sync(force) {
        const data = o.items();
        if (data.length !== count) rebuildRows();
        else syncList(rows, force);
      },
    });
    rebuildRows();
    listEl.ppFocus = (i, field) => {
      const c = listEl.querySelector(`[data-pkey="${CSS.escape(`${o.prefix}.${i}.${field}`)}"]`);
      if (c) { try { c.focus(); } catch (e) { /* ignore */ } }
    };
    return listEl;
  }

  /** Building floors (levels): name + elevation (m). Equipment picks one in its Floor field. */
  function floorsSection(d) {
    const floors = () => PID.Model.floorsOf(d.settings);
    const setFloors = list => d.setSettings({ floors: list });
    const list = listEditor({
      prefix: 'floor', cls: 'pp-floors', items: floors, empty: 'No floors.',
      row: (f, i, n) => {
        const name = textInput({
          key: `floor.${i}.name`, label: 'Rename floor', aria: 'Floor name', placeholder: 'Floor name',
          get: () => (floors()[i] || {}).name, set: v => { const l = PID.clone(floors()); if (!l[i]) return; l[i].name = String(v); setFloors(l); },
        });
        const elev = numberInput({
          key: `floor.${i}.elev`, label: 'Edit floor elevation', aria: 'Elevation', unit: 'm', step: 0.5, decimals: 3, min: -50, max: 500,
          get: () => (floors()[i] || {}).elev, set: v => { const l = PID.clone(floors()); if (!l[i]) return; l[i].elev = +v || 0; setFloors(l); },
        });
        const used = () => d.components().filter(c => String((c.props || {}).floor) === String(i)).length;
        const del = iconBtn('trash', 'Delete floor', () => act('Delete floor', () => {
          const l = PID.clone(floors());
          if (l.length <= 1) return;
          l.splice(i, 1);
          // keep equipment on the same floor: re-index the floors above, clear the deleted one
          const moved = c => { // new floor of a component, or null when it stays as it is
            const v = c && c.type === 'component' ? (c.props || {}).floor : '';
            if (v === undefined || v === null || v === '' || !(+v >= i)) return null;
            return +v === i ? '' : String(+v - 1);
          };
          for (const c of d.components()) { const v = moved(c); if (v !== null) d.update(c.id, { props: { floor: v } }); }
          // the floors belong to the project: the closed sheets follow (their items are in the list of sheets)
          for (const e of (d.data.sheets && d.data.sheets.list) || []) {
            if (!e || !Array.isArray(e.items)) continue;
            e.items = e.items.map(c => { const v = moved(c); return v === null ? c : Object.assign({}, c, { props: Object.assign({}, c.props, { floor: v }) }); });
          }
          setFloors(l);
        }), { cls: 'danger', key: `floor.${i}.del` });
        del.disabled = n <= 1;
        const count = el('span', { class: 'pp-floor-n', title: 'Equipment on this floor' });
        bind({ sync() { const k = used(); count.textContent = k ? String(k) : ''; } }).sync();
        return el('div', { class: 'pp-floor', 'data-index': String(i) }, name, elev, count, del);
      },
    });
    const add = () => {
      const l = PID.clone(floors());
      const last = l[l.length - 1];
      const ord = ['Ground', 'First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth'][l.length];
      l.push({ name: ord ? `${ord} floor` : `Floor ${l.length}`, elev: last ? last.elev + 5 : 0 });
      act('Add floor', () => setFloors(l));
      syncList(S.bindings, false);
      list.ppFocus(l.length - 1, 'name');
    };
    return section('floors', 'Floors', [
      list,
      smallBtn('Add floor', 'plus', add, { cls: 'pp-add', key: 'floor.addBtn' }),
      hint('Pick a floor for each piece of equipment (Equipment data › Floor). The floor is shown under its tag and sets its elevation in the 3D view.'),
    ], { actions: [iconBtn('plus', 'Add floor', add, { key: 'floor.add' })], count: floors().length, countFn: () => floors().length });
  }

  function revisionsSection(d) {
    const revs = () => (Array.isArray(d.sheet.revisions) ? d.sheet.revisions : []);
    const setRevs = list => d.setSheet({ revisions: list });
    const cell = (i, key, label, cls) => {
      const input = textInput({
        key: `rev.${i}.${key}`, label: 'Edit revision', aria: label, placeholder: label, cls,
        get: () => (revs()[i] || {})[key], set: v => { const l = PID.clone(revs()); if (!l[i]) return; l[i] = Object.assign({}, l[i], { [key]: v }); setRevs(l); },
      });
      return el('label', { class: 'pp-mini' }, el('span', null, label), input);
    };
    const list = listEditor({
      prefix: 'rev', cls: 'pp-revs', items: revs, empty: 'No revisions yet. Add the first issue of this drawing.',
      row: (r, i, n) => {
        const move = (dir) => act('Reorder revisions', () => { const l = PID.clone(revs()); const j = i + dir; if (j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; setRevs(l); });
        const up = iconBtn('arrow-up', 'Move up', () => move(-1), { key: `rev.${i}.up` });
        const down = iconBtn('arrow-down', 'Move down', () => move(1), { key: `rev.${i}.down` });
        const del = iconBtn('trash', 'Delete revision', () => act('Delete revision', () => { const l = PID.clone(revs()); l.splice(i, 1); setRevs(l); }), { cls: 'danger', key: `rev.${i}.del` });
        up.disabled = i === 0; down.disabled = i === n - 1;
        return el('div', { class: 'pp-rev', 'data-index': String(i) },
          el('div', { class: 'pp-rev-top' }, cell(i, 'rev', 'Rev', 'mono pp-rev-rev'), cell(i, 'date', 'Date', 'mono'),
            el('div', { class: 'pp-rev-tools' }, up, down, del)),
          cell(i, 'description', 'Description'),
          el('div', { class: 'pp-rev-people' }, cell(i, 'by', 'By'), cell(i, 'checked', 'Checked'), cell(i, 'approved', 'Approved')));
      },
    });
    const add = () => {
      const l = PID.clone(revs());
      const tb = d.sheet.titleBlock || {};
      const last = l[l.length - 1];
      const rev = last ? nextRev(last.rev) : 'A';
      l.push({ rev, date: PID.fmtDay(), description: l.length ? '' : 'ISSUED FOR REVIEW', by: tb.drawnBy || '', checked: tb.checkedBy || '', approved: tb.approvedBy || '' });
      act('Add revision', () => d.setSheet({ revisions: l, titleBlock: { rev } }));
      syncList(S.bindings, false);
      list.ppFocus(l.length - 1, 'description');
    };
    const actions = [iconBtn('plus', 'Add revision', add, { key: 'rev.add' })];
    if (PID.Commands.has('history.issueRevision')) {
      actions.unshift(iconBtn('git-branch', 'Issue revision… (saves a version)', () => PID.Commands.run('history.issueRevision'), { key: 'rev.issue' }));
    }
    return section('revisions', 'Revisions', [list, smallBtn('Add revision', 'plus', add, { cls: 'pp-add', key: 'rev.addBtn' })],
      { actions, count: revs().length, countFn: () => revs().length });
  }

  function abbreviationsSection(d) {
    const list = () => (Array.isArray(d.sheet.abbreviations) ? d.sheet.abbreviations : []);
    const setList = l => d.setSheet({ abbreviations: l });
    const editor = listEditor({
      prefix: 'abbr', cls: 'pp-abbrs', items: list, empty: 'No abbreviations.',
      row: (pair, i) => {
        const cellInput = (k, label, cls) => textInput({
          key: `abbr.${i}.${k}`, label: 'Edit abbreviation', aria: label, placeholder: label, cls,
          get: () => (list()[i] || [])[k], set: v => { const l = PID.clone(list()); if (!l[i]) return; l[i][k] = v; setList(l); },
        });
        const del = iconBtn('x', 'Remove abbreviation', () => act('Delete abbreviation', () => { const l = PID.clone(list()); l.splice(i, 1); setList(l); }), { cls: 'danger', key: `abbr.${i}.del` });
        return el('div', { class: 'pp-abbr' }, cellInput(0, 'Abbr.', 'mono pp-abbr-key'), cellInput(1, 'Meaning'), del);
      },
    });
    const add = () => {
      act('Add abbreviation', () => setList(PID.clone(list()).concat([['', '']])));
      syncList(S.bindings, false);
      editor.ppFocus(list().length - 1, 0);
    };
    const sort = () => act('Sort abbreviations', () => setList(PID.clone(list()).sort((a, b) => natural(a[0], b[0]))));
    return section('abbreviations', 'Abbreviations', [editor, smallBtn('Add abbreviation', 'plus', add, { cls: 'pp-add', key: 'abbr.addBtn' })], {
      actions: [iconBtn('list', 'Sort A–Z', sort, { key: 'abbr.sort' }), iconBtn('plus', 'Add abbreviation', add, { key: 'abbr.add' })],
      count: list().length, countFn: () => list().length, collapsed: false,
    });
  }

  /* ---------------------------------------------- statistics ------------------------------------------------ */

  function computeStats(d) {
    const out = { comps: 0, instruments: 0, equipment: 0, byCat: new Map(), custom: new Map(), process: 0, signal: 0, processLen: 0, signalLen: 0, lineNos: new Set(), texts: 0, shapes: 0, blocks: 0, unconnected: 0 };
    for (const it of d.items) {
      if (it.type === 'component') {
        out.comps++;
        const def = d.symbolDef(it);
        const cat = def.missing ? 'Missing symbols' : (def.category || 'Other');
        out.byCat.set(cat, (out.byCat.get(cat) || 0) + 1);
        if (def.instrument) out.instruments++;
        if (def.equipment) out.equipment++;
        if (def.custom) out.custom.set(def.name || it.symbol, (out.custom.get(def.name || it.symbol) || 0) + 1);
      } else if (it.type === 'pipe') {
        const len = PID.Geom.polylineLength(it.points || []);
        if (PID.LineTypes.get(it.lineType).group === 'signal') { out.signal++; out.signalLen += len; } else { out.process++; out.processLen += len; }
        if (it.lineNo) out.lineNos.add(String(it.lineNo).trim());
        if (!it.from || !it.to) out.unconnected++;
      } else if (it.type === 'text') out.texts++;
      else if (it.type === 'shape') out.shapes++;
      else if (it.type === 'block') out.blocks++;
    }
    return out;
  }

  function statisticsBox(d) {
    const box = el('div', { class: 'pp-stats' });
    let last = '';
    const render = () => {
      if (!box.isConnected && last) return;
      const s = computeStats(d);
      const order = PID.Symbols.CATEGORIES;
      const cats = Array.from(s.byCat.entries()).sort((a, b) => {
        const ia = order.indexOf(a[0]), ib = order.indexOf(b[0]);
        return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || natural(a[0], b[0]);
      });
      const sig = JSON.stringify([cats, Array.from(s.custom), s.process, s.signal, Math.round(s.processLen), Math.round(s.signalLen), s.lineNos.size, s.texts, s.shapes, s.blocks, s.instruments, s.equipment, s.unconnected]);
      if (sig === last) return;
      last = sig;
      const kv = (k, v, cls) => el('div', { class: ['pp-stat', cls] }, el('span', { class: 'pp-stat-k' }, k), el('span', { class: 'pp-stat-v' }, String(v)));
      const kids = [
        el('div', { class: 'pp-stat-cards' },
          el('div', { class: 'pp-stat-card' }, el('div', { class: 'pp-stat-num' }, String(s.comps)), el('div', { class: 'pp-stat-cap' }, s.comps === 1 ? 'component' : 'components')),
          el('div', { class: 'pp-stat-card' }, el('div', { class: 'pp-stat-num' }, String(s.process + s.signal)), el('div', { class: 'pp-stat-cap' }, s.process + s.signal === 1 ? 'line' : 'lines')),
          el('div', { class: 'pp-stat-card' }, el('div', { class: 'pp-stat-num' }, PID.fmt((s.processLen + s.signalLen) / MM / 1000, 2)), el('div', { class: 'pp-stat-cap' }, 'm drawn'))),
      ];
      if (cats.length) {
        kids.push(el('div', { class: 'pp-stat-head' }, 'Components by category'));
        kids.push(el('div', { class: 'pp-stat-list' }, cats.map(([k, v]) => kv(k, v))));
      }
      kids.push(el('div', { class: 'pp-stat-head' }, 'Drawing'));
      kids.push(el('div', { class: 'pp-stat-list' },
        kv('Instruments', s.instruments), kv('Equipment', s.equipment),
        kv('Process lines', `${s.process} · ${PID.fmt(s.processLen / MM / 1000, 2)} m`),
        kv('Signal lines', `${s.signal} · ${PID.fmt(s.signalLen / MM / 1000, 2)} m`),
        kv('Line numbers', s.lineNos.size),
        s.unconnected ? kv('Lines with a free end', s.unconnected, 'warn') : null,
        kv('Texts · shapes · blocks', `${s.texts} · ${s.shapes} · ${s.blocks}`)));
      kids.push(el('div', { class: 'pp-stat-head' }, 'Custom symbols used'));
      kids.push(s.custom.size
        ? el('div', { class: 'pp-stat-list' }, Array.from(s.custom.entries()).sort((a, b) => natural(a[0], b[0])).map(([k, v]) => kv(k, `× ${v}`)))
        : el('div', { class: 'pp-hint' }, 'None — create your own in Tools › Component designer.'));
      box.replaceChildren(...kids.filter(Boolean));
    };
    const later = PID.debounce(render, 200);
    bind({ sync: () => later() });
    render();
    return box;
  }

  /* ================================================================================================================
   * Component panel
   * ============================================================================================================== */

  function duplicatesOf(d, it) {
    const t = String(it.tag || '').trim().toLowerCase();
    if (!t) return [];
    return d.items.filter(i => i !== it && i.type === 'component' && String(i.tag || '').trim().toLowerCase() === t);
  }
  function tagStart(d) {
    const v = d && d.settings ? +d.settings.tagStart : NaN;
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 101;
  }
  /** Next free tag for a component, ignoring its own current tag. */
  function nextFreeTag(d, it, def) {
    let prefix = String(def.tagPrefix || '').trim();
    if (!prefix) { const m = /^([A-Za-z]+)-?\d*/.exec(String(it.tag || '')); prefix = m ? m[1] : ''; }
    if (!prefix) return '';
    return d.nextTag(prefix, { skip: it });
  }
  const nextFreeLoop = (d, it) => d.nextLoop({ skip: it });

  function symbolMenu(d, it, def, anchor) {
    const D = PID.Designer;
    const designer = (mode) => {
      if (D && typeof D.open === 'function') guard(() => D.open(def, { mode }), 'Designer');
      else if (!PID.Commands.run('tools.editSymbol', { id: def.id, mode })) toast('The Component Designer is not available.', 'warn');
    };
    const items = [
      { type: 'header', label: def.name },
      def.custom
        ? { label: 'Edit symbol in Designer…', icon: 'edit', disabled: def.missing, onClick: () => designer('edit') }
        : { label: 'Customize a copy in Designer…', icon: 'pen-tool', disabled: def.missing, onClick: () => designer('copy') },
      { label: 'Show in palette', icon: 'component', disabled: !(PID.Palette && PID.Palette.reveal) || def.missing, onClick: () => PID.Palette.reveal(def.id) },
      '-',
      { label: 'Select connected lines', icon: 'pipe', disabled: !d.connectedPipes(it.id).length, onClick: () => selectIds(d.connectedPipes(it.id).map(p => p.id)) },
      { command: 'view.zoomSelection', label: 'Zoom to selection', icon: 'zoom-in' },
      '-',
      { label: 'Delete', icon: 'trash', danger: true, onClick: () => deleteItems([it.id]) },
    ];
    const r = anchor.getBoundingClientRect();
    UI.contextMenu(r.right, r.bottom + 2, items, { focusFirst: false });
  }

  function deleteItems(ids) {
    if (PID.Commands.isEnabled('edit.delete')) { PID.Commands.run('edit.delete'); return; }
    const d = doc();
    if (!d) return;
    ids = ids.filter(id => d.has(id) && !PID.isLocked(d.get(id), d));
    if (!ids.length) { toast('Locked items cannot be deleted. Unlock the item or its layer first.', 'warn'); return; }
    if (PID.Pipes && typeof PID.Pipes.beforeDelete === 'function') guard(() => PID.Pipes.beforeDelete(ids), 'heal');
    d.remove(ids);
    d.commit(ids.length === 1 ? 'Delete item' : `Delete ${ids.length} items`);
    selectIds([]);
  }

  function buildComponentPanel(d, item) {
    const id = item.id;
    const cur = () => d.get(id) || item;
    const def0 = d.symbolDef(item);
    const upd = patch => d.update(id, patch);
    const updProps = p => d.update(id, { props: p });
    const prop = (k, f) => { const p = cur().props || {}; return p[k] !== undefined ? p[k] : (f && f.default !== undefined ? f.default : ''); };
    const fieldDef = k => (def0.fields || []).find(f => f && f.key === k) || { key: k, label: k };
    const locked = () => PID.isLocked(cur(), d);
    const move = patch => { if (locked()) return; upd(patch); follow([id]); };
    const parts = [];

    /* header */
    const more = iconBtn('more-vertical', 'More actions', (e, btn) => symbolMenu(d, cur(), d.symbolDef(cur()), btn), { key: 'comp.more' });
    let thumbSig = '';
    parts.push(header({
      paper: true, actions: [more],
      sync: ({ pic, title, sub }) => {
        const it = cur(), def = d.symbolDef(it);
        const sig = JSON.stringify([def.id, def.updatedAt || '', it.props]);
        if (sig !== thumbSig) { thumbSig = sig; pic.innerHTML = PID.Symbols.thumbnail(def, 40, { padding: 3, props: it.props }); }
        title.textContent = it.tag ? `${it.tag}` : def.name;
        sub.textContent = it.tag ? `${def.name} · ${def.category || 'Other'}` : (def.category || 'Other');
        title.title = def.name;
      },
    }));
    if (def0.missing) parts.push(notice('alert', `The symbol “${item.symbol}” is not in the library. It is drawn as a placeholder; its connections and data are kept.`));

    /* instrument */
    if (def0.instrument) {
      const fn = textInput({
        key: 'fn', label: 'Edit function letters', aria: 'Function letters', cls: 'pp-fn mono', placeholder: 'FIC', maxlength: 8,
        get: () => prop('fn'), set: v => updProps({ fn: String(v).toUpperCase().replace(/[^A-Z]/g, '') }),
      });
      const loop = textInput({ key: 'loop', label: 'Edit loop number', aria: 'Loop number', cls: 'pp-loop mono', placeholder: '101', get: () => prop('loop'), set: v => updProps({ loop: String(v).trim() }) });
      const nextLoop = iconBtn('refresh', 'Assign the next free loop number', () => act('Assign loop number', () => updProps({ loop: nextFreeLoop(d, cur()) })), { key: 'loop.next' });
      const meaning = el('div', { class: 'pp-isa', 'aria-live': 'polite' });
      bind({
        sync() {
          const f = String(prop('fn') || '');
          const m = isaMeaning(f);
          meaning.classList.toggle('empty', !m);
          meaning.replaceChildren(iconSpan('instrument', 14), el('span', { class: 'pp-isa-text' }, m || 'Type ISA letters, e.g. FIC, PT, LSH, TCV'));
          meaning.title = m ? `ISA-5.1: ${f} = ${m}` : '';
          nextLoop.title = `Assign the next free loop number (${nextFreeLoop(d, cur())})`;
        },
      }).sync();
      const locField = fieldDef('loc');
      const loc = selectInput({ key: 'loc', label: 'Edit instrument location', options: locField.options || PID.Symbols.LOCATIONS, get: () => prop('loc', locField), set: v => updProps({ loc: v }) });
      parts.push(section('instrument', 'Instrument', [
        el('div', { class: 'pp-instr' },
          el('label', { class: 'pp-mini pp-instr-fn' }, el('span', null, 'Function'), fn),
          el('label', { class: 'pp-mini pp-instr-loop' }, el('span', null, 'Loop no.'), el('div', { class: 'pp-inline' }, loop, nextLoop))),
        meaning,
        row('Location', loc),
      ], { cls: 'pp-sec-instr' }));
    }

    /* identification */
    const tag = textInput({
      key: 'tag', label: 'Edit tag', aria: 'Tag', cls: 'mono',
      placeholder: def0.instrument ? 'FIC-101' : def0.tagPrefix ? `${def0.tagPrefix}-${tagStart(d)}` : 'No tag',
      get: () => cur().tag, set: v => upd({ tag: String(v).trim() }),
    });
    // instruments: the tag is function letters + loop number, so "next free" means the next free loop number
    const nextTag = iconBtn('tag', 'Assign the next free tag', () => {
      const it = cur();
      if (d.symbolDef(it).instrument) { act('Assign loop number', () => updProps({ loop: nextFreeLoop(d, it) })); return; }
      const t = nextFreeTag(d, it, d.symbolDef(it));
      if (t) act('Assign tag', () => upd({ tag: t }));
    }, { key: 'tag.next' });
    const dupWarn = el('div', { class: 'pp-warn', hidden: true });
    bind({
      sync() {
        const it = cur();
        const dups = duplicatesOf(d, it);
        dupWarn.hidden = !dups.length;
        if (dups.length) {
          const sel = el('button', { type: 'button', class: 'pp-link' }, 'Select');
          sel.addEventListener('click', () => selectIds(dups.map(x => x.id)));
          dupWarn.replaceChildren(iconSpan('alert', 13), el('span', null, `Tag also used by ${dups.length === 1 ? 'another component' : dups.length + ' other components'}.`), sel);
        }
        const def = d.symbolDef(it);
        if (def.instrument) {
          const loop = nextFreeLoop(d, it);
          nextTag.disabled = String((it.props || {}).loop || '') === loop;
          nextTag.title = `Assign the next free loop number (${loop})`;
        } else {
          const t = nextFreeTag(d, it, def);
          nextTag.disabled = !t || t === it.tag;
          nextTag.title = t ? `Assign the next free tag (${t})` : 'This symbol has no tag prefix';
        }
      },
    }).sync();
    const desc = textInput({
      key: 'desc', label: 'Edit description', aria: 'Description', multiline: true, rows: 2,
      placeholder: def0.equipment ? 'e.g. FEED PUMP' : 'Optional — shown under the tag',
      get: () => cur().desc, set: v => upd({ desc: v }),
    });
    const labelPos = segmented({
      key: 'labelPos', label: 'Edit label position', options: ['bottom', 'top', 'left', 'right'].map(p => ({ value: p, svg: labelPosGlyph(p), tip: `Label ${p === 'bottom' ? 'below' : p === 'top' ? 'above' : 'on the ' + p}` })),
      get: () => cur().labelPos || 'bottom', set: v => upd({ labelPos: v, labelDx: 0, labelDy: 0 }),
    });
    const resetOffset = iconBtn('restore', 'Reset label offset', () => act('Reset label offset', () => upd({ labelDx: 0, labelDy: 0 })), { key: 'label.reset' });
    bind({ sync() { const it = cur(); resetOffset.disabled = !(+it.labelDx || +it.labelDy); } }).sync();
    parts.push(section('ident', 'Identification', [
      row('Tag', [tag, nextTag]),
      dupWarn,
      row('Description', desc, { top: true }),
      trow('Show tag', toggle({ key: 'showTag', label: 'Toggle tag label', get: () => cur().showTag !== false, set: v => upd({ showTag: v }) })),
      trow('Show description', toggle({ key: 'showDesc', label: 'Toggle description label', get: () => !!cur().showDesc, set: v => upd({ showDesc: v }) })),
      row('Label', [labelPos, resetOffset]),
    ]));

    /* equipment data */
    if (def0.equipment) {
      const eqRows = EQUIPMENT_KEYS.filter(k => k !== 'material').map(k => {
        const f = fieldDef(k);
        const label = f.label || k;
        if (k === 'data') {
          return row(label, textInput({ key: `prop:${k}`, label: `Edit ${label.toLowerCase()}`, multiline: true, rows: 3, placeholder: 'CAPACITY: 2.4 m³', get: () => prop(k, f), set: v => updProps({ [k]: v }) }), { top: true });
        }
        const ph = { service: 'e.g. FEED PUMP', designPressure: 'e.g. 10 barg', designTemp: 'e.g. 50 °C', material: 'e.g. SS316' }[k] || '';
        return row(label, textInput({ key: `prop:${k}`, label: `Edit ${label.toLowerCase()}`, placeholder: ph, get: () => prop(k, f), set: v => updProps({ [k]: v }) }));
      });
      // floor (level) the equipment stands on: shown under the tag on the sheet, sets its elevation in 3D
      const floorOpts = () => [['', 'Not set (ground)']].concat(PID.Model.floorsOf(d.settings).map((f, i) => [String(i), `${f.name} — ${PID.Model.fmtElev(f.elev)}`]));
      eqRows.unshift(row('Floor', selectInput({
        key: 'prop:floor', label: 'Set floor', options: floorOpts(),
        get: () => { const v = (cur().props || {}).floor; return v === undefined || v === null ? '' : String(v); },
        set: v => updProps({ floor: v }),
      }), { tip: 'Floor (level) the equipment stands on. Shown under the tag; places it at that elevation in the 3D view.' }));
      // capacity (litres) for reactors, filters, vessels and tanks
      if (PID.Symbols.hasCapacity && PID.Symbols.hasCapacity(def0)) {
        const capIn = numberInput({
          key: 'prop:capacity', label: 'Edit capacity', aria: 'Capacity in litres', unit: 'L', min: 0, max: 1e9, step: 100, decimals: 3, allowEmpty: true,
          placeholder: 'e.g. 2500',
          get: () => PID.Model.capacityOf(cur()), set: v => updProps({ capacity: v === null || v === undefined ? '' : v }),
        });
        const m3 = el('span', { class: 'pp-value pp-cap-m3' });
        bind({ sync() { const c = PID.Model.capacityOf(cur()); m3.textContent = c === null ? '' : `= ${PID.fmt(c / 1000, 3)} m³`; } }).sync();
        eqRows.splice(1, 0,
          row('Capacity', [capIn, m3], { tip: 'Capacity (volume) in litres. Shown under the tag and in the equipment table.' }),
          trow('Show capacity on sheet', toggle({ key: 'showCapacity', label: 'Toggle capacity label', get: () => cur().showCapacity !== false, set: v => upd({ showCapacity: v }) })));
      }
      parts.push(section('equipment', 'Equipment data', eqRows));

      /* material of construction */
      const suggest = (input, list) => {
        const dl = el('datalist', { id: nextId() }, list.map(v => el('option', { value: v })));
        input.setAttribute('list', dl.id);
        return [input, dl];
      };
      const mocIn = textInput({ key: 'prop:material', label: 'Edit material of construction', aria: 'Material of construction', placeholder: 'e.g. SS316L, MSGL, Hastelloy C-276', get: () => prop('material'), set: v => updProps({ material: v }) });
      const linIn = textInput({ key: 'prop:lining', label: 'Edit lining / coating', aria: 'Lining or coating', placeholder: 'e.g. PTFE lined', get: () => prop('lining'), set: v => updProps({ lining: v }) });
      parts.push(section('moc', 'Material of construction (MOC)', [
        row('Body MOC', suggest(mocIn, PID.Model.MOC_OPTIONS), { tip: 'Material of the main body / wetted parts. Pick from the list or type any material.' }),
        row('Lining', suggest(linIn, PID.Model.LINING_OPTIONS), { tip: 'Lining or coating of the wetted surface, if any' }),
        trow('Show MOC on sheet', toggle({ key: 'showMoc', label: 'Toggle MOC label', get: () => !!cur().showMoc, set: v => upd({ showMoc: v }) }), { tip: 'Adds a “MOC: …” line under the tag' }),
      ]));
    }

    /* nozzles: flange + NB size on the symbol's own nozzles, and extra nozzles placed on the outline */
    if (def0.equipment) parts.push(unlockedOnly(nozzleSection(d, id, cur, upd), locked));

    /* ball valve sizing */
    const ball = !!(PID.ValveData && PID.ValveData.isBall(def0));
    if (ball) parts.push(ballValveSection(d, cur, def0, prop, updProps));

    /* remaining symbol fields */
    const skip = new Set((ball ? ['size'] : []).concat(def0.instrument ? INSTRUMENT_KEYS : []).concat(def0.equipment ? EQUIPMENT_KEYS.concat(['capacity', 'floor', 'lining']) : []));
    const extra = (def0.fields || []).filter(f => f && f.key && !skip.has(f.key));
    if (extra.length) parts.push(section('fields', 'Symbol properties', extra.map(f => fieldRow(f, k => prop(k, f), (k, v) => updProps({ [k]: v })))));

    /* transform */
    const rot = numberInput({ key: 'rot', label: 'Rotate', aria: 'Rotation', unit: '°', step: 15, decimals: 2, get: () => +cur().rot || 0, set: v => move({ rot: norm360(v) }) });
    const rotBy = deg => act('Rotate', () => move({ rot: norm360((+cur().rot || 0) + deg) }));
    const flipBtn = (axis, icon, title) => {
      const k = axis === 'x' ? 'flipX' : 'flipY';
      const b = iconBtn(icon, title, () => act(axis === 'x' ? 'Flip horizontal' : 'Flip vertical', () => move({ [k]: !cur()[k] })), { key: k, pressed: false, cls: 'pp-tbtn' });
      bind({ sync() { const on = !!cur()[k]; b.setAttribute('aria-pressed', String(on)); b.classList.toggle('active', on); } }).sync();
      return b;
    };
    const scale = numberInput({ key: 'scale', label: 'Edit scale', aria: 'Scale', unit: '×', min: 0.25, max: 4, step: 0.25, decimals: 3, get: () => +cur().scale || 1, set: v => move({ scale: v }) });
    const px = numberInput({ key: 'x', label: 'Move', aria: 'X position', unit: 'mm', step: 1, decimals: 1, get: () => (+cur().x || 0) / MM, set: v => move({ x: PID.round(v * MM, 0.01) }) });
    const py = numberInput({ key: 'y', label: 'Move', aria: 'Y position', unit: 'mm', step: 1, decimals: 1, get: () => (+cur().y || 0) / MM, set: v => move({ y: PID.round(v * MM, 0.01) }) });
    parts.push(unlockedOnly(section('transform', 'Transform', [
      row('Rotation', [iconBtn('rotate-ccw', 'Rotate 90° counter-clockwise', () => rotBy(-90), { key: 'rot.ccw' }), rot, iconBtn('rotate-cw', 'Rotate 90° clockwise', () => rotBy(90), { key: 'rot.cw' })], { ctlCls: 'pp-rot' }),
      row('Flip', [flipBtn('x', 'flip-h', 'Flip horizontally'), flipBtn('y', 'flip-v', 'Flip vertically')]),
      row('Scale', scale),
      row('Position', [el('span', { class: 'pp-axis' }, 'X'), px, el('span', { class: 'pp-axis' }, 'Y'), py], { ctlCls: 'pp-pair', tip: 'Centre of the symbol, in mm from the sheet origin' }),
    ]), locked));

    /* appearance */
    parts.push(section('style', 'Appearance', [
      row('Colour', swatches({ key: 'color', label: 'Edit colour', get: () => cur().color || null, set: v => upd({ color: v }) })),
      layerRow(() => cur().layer || '', v => upd({ layer: v })),
      trow('Locked', toggle({ key: 'locked', label: 'Toggle lock', get: () => !!cur().locked, set: v => upd({ locked: v }) }), { tip: 'Locked items cannot be moved or deleted on the sheet' }),
    ]));

    /* off-page connector link to another sheet (js/sheets.js) */
    if (PID.Sheets && PID.Sheets.propsSection) {
      const sl = guard(() => PID.Sheets.propsSection(d, cur(), { section, row, smallBtn, hint }), 'sheet link');
      if (sl) parts.push(sl);
    }
    /* process data summary (js/procdata-ui.js) */
    if (PID.Specs && PID.Specs.propsSection) { const ss = guard(() => PID.Specs.propsSection(d, cur(), { section, row, numberInput, bind, act }), 'piping class'); if (ss) parts.push(ss); } // js/specs.js
    if (PID.ProcUI && PID.ProcUI.propsSection) { const ps = guard(() => PID.ProcUI.propsSection(d, cur(), { section }), 'process data'); if (ps) parts.push(ps); }

    /* connections */
    if ((def0.ports || []).length) parts.push(section('connections', 'Connections', connectionsBox(d, id), { count: def0.ports.length }));
    return parts;
  }

  /** Ball valve sizing: selection data + the standard dimensions that follow from it (js/valvedata.js). */
  function ballValveSection(d, cur, def0, prop, updProps) {
    const VD = PID.ValveData;
    const txt = (key, label, ph, list) => {
      const inp = textInput({ key: `prop:${key}`, label: `Edit ${label.toLowerCase()}`, aria: label, placeholder: ph, get: () => prop(key), set: v => updProps({ [key]: v }) });
      const dl = el('datalist', { id: nextId() }, list.map(v => el('option', { value: v })));
      inp.setAttribute('list', dl.id);
      return row(label, [inp, dl]);
    };
    const sel = (key, label, tip) => row(label, selectInput({ key: `prop:${key}`, label: `Edit ${label.toLowerCase()}`, options: VD.OPTIONS[key], get: () => prop(key) || '', set: v => updProps({ [key]: v }) }), { tip });
    const from = el('div', { class: 'pp-hint' });
    const table = el('dl', { class: 'pp-vd' });
    const notes = el('div', { class: 'pp-hint' });
    let sig = null;
    bind({
      sync() {
        const it = cur();
        if (!it) return;
        const s = VD.sizeOf(d, it), r = VD.results(VD.parseDN(s.text), it.props);
        const k = JSON.stringify([s, r]);
        if (k === sig) return;
        sig = k;
        from.hidden = !s.text || s.from === 'valve';
        from.textContent = `Using ${s.text} from the ${s.from}. Type a size to change it for this valve.`;
        table.replaceChildren(...r.rows.map(q => el('div', null, el('dt', null, q.label), el('dd', { class: 'mono' }, q.value))));
        table.hidden = !r.rows.length;
        notes.replaceChildren(...r.notes.map(n => el('div', null, n)));
      },
    }).sync();
    return section('ballvalve', 'Ball valve sizing', [
      txt('size', 'Size', 'e.g. 25NB', VD.SIZES.map(n => `${n}NB`)), from,
      sel('bore', 'Bore'), sel('vclass', 'Pressure class', 'ASME pressure class'), sel('ends', 'End connection'), sel('construction', 'Construction'),
      txt('material', 'Body MOC', 'e.g. SS316', PID.Model.MOC_OPTIONS), txt('ballMoc', 'Ball / stem', 'e.g. SS316', VD.TRIM), txt('seat', 'Seat', 'e.g. PTFE', VD.SEATS),
      def0.category === 'Actuated Valves' ? null : sel('actuator', 'Operation'),
      row('Flow rate', numberInput({
        key: 'prop:flow', label: 'Edit flow rate', aria: 'Flow rate', unit: 'm³/h', min: 0, step: 1, decimals: 3, allowEmpty: true,
        get: () => { const v = prop('flow'); return v === '' || v === null || v === undefined || !isFinite(+v) ? null : +v; }, set: v => updProps({ flow: v === null || v === undefined ? '' : v }),
      }), { tip: 'Actual flow through the valve; gives the velocity in the bore' }),
      table, notes,
    ]);
  }

  /** Field row for a symbol field definition (text | number | select | checkbox | textarea | color). */
  function fieldRow(f, get, set) {
    const label = f.label || f.key;
    const key = `prop:${f.key}`;
    const lbl = `Edit ${label.toLowerCase()}`;
    switch (f.type) {
      case 'checkbox':
        return trow(label, toggle({ key, label: lbl, get: () => { const v = get(f.key); return !(v === false || v === undefined || v === null || v === '' || v === 0 || v === 'false' || v === '0'); }, set: v => set(f.key, v) }));
      case 'select':
        return row(label, selectInput({ key, label: lbl, options: f.options || [], get: () => get(f.key), set: v => set(f.key, v) }));
      case 'number':
        return row(label, numberInput({
          key, label: lbl, min: f.min, max: f.max, step: f.step || 1, unit: f.unit, allowEmpty: true, decimals: 4,
          get: () => { const v = get(f.key); return v === '' || v === null || v === undefined || !isFinite(+v) ? null : +v; }, set: v => set(f.key, v),
        }));
      case 'textarea':
        return row(label, textInput({ key, label: lbl, multiline: true, rows: f.rows || 3, placeholder: f.placeholder, get: () => get(f.key), set: v => set(f.key, v) }), { top: true });
      case 'color':
        return row(label, swatches({ key, label: lbl, list: [{ value: '', name: 'None', none: true }].concat(INKS.slice(1)), get: () => get(f.key) || '', set: v => set(f.key, v || '') }));
      default:
        return row(label, textInput({ key, label: lbl, placeholder: f.placeholder, get: () => get(f.key), set: v => set(f.key, v) }));
    }
  }

  function follow(ids) {
    if (PID.Pipes && typeof PID.Pipes.followComponents === 'function') guard(() => PID.Pipes.followComponents(ids), 'followComponents');
  }

  function pipeName(p) {
    return p.lineNo ? String(p.lineNo) : PID.LineTypes.get(p.lineType).name;
  }
  function endLabel(d, end) {
    if (!end) return null;
    const c = d.get(end.item);
    if (!c) return null;
    const def = d.symbolDef(c);
    return { id: c.id, text: c.tag || def.name, port: end.port };
  }

  function connectionsBox(d, id) {
    const box = el('div', { class: 'pp-conns' });
    let sig = null;
    bind({
      sync() {
        const it = d.get(id);
        if (!it) return;
        const def = d.symbolDef(it);
        const world = PID.Symbols.portsWorld(it, def);
        const pipes = d.connectedPipes(id);
        const rows = (def.ports || []).map(p => {
          const w = world.find(x => x.id === p.id);
          const list = pipes.filter(q => (q.from && q.from.item === id && q.from.port === p.id) || (q.to && q.to.item === id && q.to.port === p.id)).map(q => {
            const otherEnd = q.from && q.from.item === id && q.from.port === p.id ? q.to : q.from;
            const other = endLabel(d, otherEnd);
            return { id: q.id, name: pipeName(q), type: q.lineType, other: other ? other.text : null };
          });
          return { port: p.id, dir: w ? w.dir : p.dir, kind: p.kind, pipes: list };
        });
        const known = new Set((def.ports || []).map(p => p.id));
        const stray = pipes.filter(q => !((q.from && q.from.item === id && known.has(q.from.port)) || (q.to && q.to.item === id && known.has(q.to.port))));
        const s = JSON.stringify([rows, stray.map(q => q.id)]);
        if (s === sig) return;
        sig = s;
        const kids = rows.map(r => el('div', { class: 'pp-conn' },
          el('span', { class: 'pp-conn-port', title: `Port “${r.port}” — leaves ${r.dir === 'any' ? 'in any direction' : 'towards ' + r.dir}` },
            el('span', { class: 'pp-conn-dir' }, DIR_ARROW[r.dir] || '•'), el('span', { class: 'mono' }, r.port)),
          r.pipes.length
            ? el('div', { class: 'pp-conn-lines' }, r.pipes.map(q => pipeLink(q)))
            : el('span', { class: 'pp-conn-none' }, 'not connected')));
        if (stray.length) kids.push(el('div', { class: 'pp-conn' }, el('span', { class: 'pp-conn-port' }, el('span', { class: 'pp-conn-dir' }, '?'), el('span', { class: 'mono' }, 'other')), el('div', { class: 'pp-conn-lines' }, stray.map(q => pipeLink({ id: q.id, name: pipeName(q), type: q.lineType, other: null })))));
        box.replaceChildren(...kids);
      },
    }).sync();
    return box;
  }

  function pipeLink(q) {
    const b = el('button', { type: 'button', class: 'pp-conn-link', title: `Select line ${q.name}` },
      el('span', { class: 'pp-conn-prev', html: PID.LineTypes.preview(q.type, 22, 8) }),
      el('span', { class: 'pp-conn-name truncate' }, q.name),
      q.other ? el('span', { class: 'pp-conn-other truncate' }, `→ ${q.other}`) : null);
    b.addEventListener('click', () => selectIds([q.id]));
    return b;
  }

  /* ================================================================================================================
   * Nozzles & flanges (component panel)
   * ============================================================================================================== */

  const NB_SIZES = ['15NB', '20NB', '25NB', '40NB', '50NB', '65NB', '80NB', '100NB', '150NB', '200NB', '250NB', '300NB'];
  const nzLabel = id => String(id).replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/^./, c => c.toUpperCase());

  /** The detailed jacketed reactor (and copies of it) is placed with these headers. */
  const DEFAULT_HEADERS = ['top1', 'top2', 'top3'];
  function hasDefaultHeaders(def) {
    const base = def && (def.custom ? PID.Symbols.baseOf(def) : def);
    return !!base && base.id === 'reactor.jacketed' && DEFAULT_HEADERS.every(k => (def.ports || []).some(p => p.id === k));
  }
  function dressReactor(id) {
    const d = doc(), it = d && d.get(id);
    if (!it || !hasDefaultHeaders(d.symbolDef(it)) || d.connectedPipes(id).length) return false;
    const api = {};
    inScope([], () => nozzleSection(d, id, () => d.get(id), patch => d.update(id, patch), api));
    return api.addHeaders(DEFAULT_HEADERS);
  }

  function nozzleSection(d, id, cur, upd, api) {
    const list = el('div', { class: 'pp-nz-list' });
    const sizes = el('datalist', { id: nextId() }, NB_SIZES.map(v => el('option', { value: v })));
    const nozzles = () => (Array.isArray(cur().nozzles) ? cur().nozzles.map(n => Object.assign({}, n)) : []);
    const save = (label, arr) => act(label, () => upd({ nozzles: arr }));
    const procPorts = () => (d.symbolDef(cur()).ports || []).filter(p => p.kind !== 'signal' && p.id !== 'power');
    const nextNo = arr => { let i = 1; const used = new Set(arr.map(n => n.id)); while (used.has('N' + i)) i++; return 'N' + i; };

    /** Set size / flange of a nozzle; a built-in one is added to item.nozzles on first edit, removed when cleared. */
    function setNz(key, patch, label) {
      const arr = nozzles();
      let n = arr.find(x => x.id === key || (x.port && x.port === key));
      if (!n) { n = { id: 'p:' + key, port: key, size: '', flange: false }; arr.push(n); }
      Object.assign(n, patch);
      const keep = arr.filter(x => !x.port || x.header || String(x.size || '').trim() || x.flange !== false);
      save(label, keep);
    }
    function sizeInput(key, value, label, onSize) {
      const inp = el('input', { class: 'input mono pp-nz-size', type: 'text', value: value || '', placeholder: 'size', list: sizes.id, spellcheck: 'false', 'aria-label': `Size of nozzle ${label}` });
      inp.addEventListener('change', () => {
        let v = inp.value.trim().toUpperCase();
        if (/^\d+(\s*[xX]\s*\d+)?$/.test(v)) v += 'NB';   // 25 -> 25NB
        if (onSize) onSize(v); else setNz(key, { size: v }, 'Nozzle size');
      });
      return inp;
    }
    function flangeBox(key, on, label, onFlange) {
      const cb = el('input', { type: 'checkbox', 'aria-label': `Flange on nozzle ${label}`, title: 'Flange' });
      cb.checked = !!on;
      cb.addEventListener('change', () => { if (onFlange) onFlange(cb.checked); else setNz(key, { flange: cb.checked }, cb.checked ? 'Add flange' : 'Remove flange'); });
      return el('label', { class: 'pp-nz-fl', title: 'Flanged' }, cb, el('span', null, 'Flange'));
    }

    /* header (manifold): several flanges on one nozzle */
    const keyOf = n => n.port || n.id;
    const attached = port => d.connectedPipes(id).filter(p => (p.from && p.from.item === id && p.from.port === port) || (p.to && p.to.item === id && p.to.port === port));
    /** Move the lines on one connection to another; to = null leaves them with an open end. */
    function repipe(from, to) {
      for (const p of attached(from)) {
        const patch = {};
        for (const e of ['from', 'to']) if (p[e] && p[e].item === id && p[e].port === from) patch[e] = to ? { item: id, port: to } : null;
        d.update(p.id, patch);
      }
    }
    /** Run fn (changes nozzles / headers), then move the valves and hoppers standing on a connection along with it. */
    function carrying(fn) {
      const portAt = e => PID.Symbols.portsWorld(cur(), d.symbolDef(cur())).find(p => p.id === e.port);
      const endOf = p => (p.from && p.from.item === id ? p.from : p.to && p.to.item === id ? p.to : null);
      const was = new Map();
      for (const p of d.connectedPipes(id)) { const e = endOf(p), w = e && portAt(e); if (w) was.set(p.id, w); }
      fn();
      const moved = new Set([id]);
      for (const [pid, w0] of was) {
        const p = d.get(pid), e = p && endOf(p), w1 = e && portAt(e);
        if (!w1) continue;
        const dx = w1.x - w0.x, dy = w1.y - w0.y;
        if (Math.abs(dx) + Math.abs(dy) < 0.01) continue;
        // everything in line on this connection, up to other equipment (a hopper counts as standing on it)
        const chain = new Set(), queue = [p], lines = new Set();
        let ok = true;
        while (queue.length && ok) {
          const q = queue.pop();
          if (lines.has(q.id)) continue;
          lines.add(q.id);
          for (const z of [q.from, q.to]) {
            if (!z || z.item === id || chain.has(z.item)) continue;
            const c = d.get(z.item);
            if (!c || c.type !== 'component') { ok = false; break; }
            const cd = d.symbolDef(c), base = PID.Symbols.baseOf(cd) || cd;
            const along = w0.dir === 'N' || w0.dir === 'S' ? Math.abs(c.x - w0.x) : Math.abs(c.y - w0.y);
            if ((cd.equipment && base.id !== 'bin.hopper') || PID.isLocked(c, d) || along > 20 || chain.size > 7) { ok = false; break; }
            chain.add(c.id);
            queue.push(...d.connectedPipes(c.id));
          }
        }
        // the end of a header that changed sides points the other way: turn what stands on it round
        const turned = { N: 'S', S: 'N', E: 'W', W: 'E' }[w0.dir] === w1.dir;
        if (ok) for (const c of chain) if (!moved.has(c)) {
          const it = d.get(c);
          d.update(c, turned
            ? { x: PID.round(w1.x - (it.x - w0.x), 0.01), y: PID.round(w1.y - (it.y - w0.y), 0.01), rot: ((+it.rot || 0) + 180) % 360 }
            : { x: PID.round(it.x + dx, 0.01), y: PID.round(it.y + dy, 0.01) });
          moved.add(c);
        }
      }
      follow([...moved]);
    }
    const newBranch = (n, size) => { let i = 1; const used = new Set(((n.header || {}).branches || []).map(b => b.id)); while (used.has(`${keyOf(n)}-${i}`)) i++; return { id: `${keyOf(n)}-${i}`, size: size || '', flange: true }; };
    /** Move headers apart when they overlap (always, unless onlyIfClash). Returns false when there is no room. */
    function layoutHeaders(onlyIfClash) {
      const HL = PID.HeaderLayout;
      if (!HL || (onlyIfClash && !HL.clash(d, id))) return true;
      const r = HL.plan(d, id);
      if (r.changed) carrying(() => upd({ nozzles: r.nozzles }));
      HL.placeTags(d, id);
      return r.ok;
    }
    const OUT = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
    /** Connect loose fittings (valve, gauge …) left right in front of a free header flange. Returns their number. */
    function connectLoose() {
      const S = PID.Symbols, pairs = [];
      const free = S.portsWorld(cur(), d.symbolDef(cur()), { all: true }).filter(p => p.header && !attached(p.id).length);
      for (const c of d.components()) {
        const cd = d.symbolDef(c);
        if (c.id === id || cd.equipment || PID.isLocked(c, d)) continue;
        const pipes = d.connectedPipes(c.id);
        // loose = nothing connected but, at most, a short line with an open end
        if (pipes.length > 1 || pipes.some(p => p.from && p.to)) continue;
        for (const q of S.portsWorld(c, cd)) for (const b of free) {
          const v = OUT[b.dir], w = OUT[q.dir];
          if (!v || !w || v[0] + w[0] || v[1] + w[1]) continue;
          if (pipes.length && ![pipes[0].from, pipes[0].to].some(e => e && e.item === c.id && e.port === q.id)) continue;
          const dx = q.x - b.x, dy = q.y - b.y, off = dx * v[0] + dy * v[1], aside = Math.abs(dx * v[1]) + Math.abs(dy * v[0]);
          if (aside > 14 || off < -14 || off > 40) continue;
          // a line drawn between them without being connected to either is used for the connection
          const near = (pt, t) => Math.hypot(pt[0] - t.x, pt[1] - t.y) <= 14;
          const stray = pipes[0] || d.pipes().find(p => !p.from && !p.to && p.points.length && [[0, -1], [-1, 0]].some(([i, j]) => near(p.points.at(i), q) && near(p.points.at(j), b)));
          pairs.push({ c: c.id, q, b, dist: Math.hypot(dx, dy), pipe: stray });
        }
      }
      const done = new Set(), used = new Set();
      for (const m of pairs.sort((x, y) => x.dist - y.dist)) {
        if (done.has(m.c) || done.has(m.b.id)) continue;
        done.add(m.c); done.add(m.b.id);
        const v = OUT[m.b.dir], c = d.get(m.c), to = { item: id, port: m.b.id }, end = { x: m.b.x + v[0] * 10, y: m.b.y + v[1] * 10 };
        d.update(m.c, { x: PID.round(c.x + end.x - m.q.x, 0.01), y: PID.round(c.y + end.y - m.q.y, 0.01) });
        const line = { points: [[end.x, end.y], [m.b.x, m.b.y]], from: { item: m.c, port: m.q.id }, to };
        if (m.pipe && !used.has(m.pipe.id)) { d.update(m.pipe.id, line); used.add(m.pipe.id); }
        else d.addNew(Object.assign({ type: 'pipe', lineType: 'processMinor', arrow: 'none' }, line));
      }
      return done.size / 2;
    }
    /** Fittings pushed into each other on a connection (their line loops back): move the outer ones out. */
    function openOverlaps() {
      const S = PID.Symbols, portOf = e => S.port(d.get(e.item), e.port, d.symbolDef(d.get(e.item)));
      for (const b of S.portsWorld(cur(), d.symbolDef(cur()))) {
        const v = OUT[b.dir];
        if (!v) continue;
        const inLine = PID.HeaderLayout.standing(d, id, b.id), seen = new Set([id]);
        const step = item => {
          for (const p of d.connectedPipes(item)) {
            const near = p.from && p.from.item === item ? p.from : p.to, far = near === p.from ? p.to : p.from;
            if (!near || !far || seen.has(far.item) || !inLine.has(far.item) || (item === id && near.port !== b.id)) continue;
            seen.add(far.item);
            const q = portOf(near), r = portOf(far), gap = (r.x - q.x) * v[0] + (r.y - q.y) * v[1];
            const aside = Math.abs((r.x - q.x) * v[1]) + Math.abs((r.y - q.y) * v[0]);
            if (gap < 0 && gap > -30 && aside < 1) {
              const m = 6 - gap, rest = [far.item];
              for (let i = 0; i < rest.length; i++) for (const z of d.connectedPipes(rest[i])) for (const e of [z.from, z.to]) if (e && inLine.has(e.item) && !seen.has(e.item) && !rest.includes(e.item)) rest.push(e.item);
              for (const c of rest) { const it = d.get(c); d.update(c, { x: PID.round(it.x + v[0] * m, 0.01), y: PID.round(it.y + v[1] * m, 0.01) }); }
              const ends = [[q.x, q.y], [r.x + v[0] * m, r.y + v[1] * m]];
              d.update(p.id, { points: near === p.from ? ends : ends.reverse() });
              follow(rest);
            }
            step(far.item);
          }
        };
        step(id);
      }
    }
    /** Added header nozzles standing nearly on top of a neighbour move along the outline to the closest free spot;
     *  their flanges stay in the same row. Null when nothing is crowded. */
    function spreadCrowded() {
      const S = PID.Symbols, def = d.symbolDef(cur()), arr = nozzles(), pts = bodyPoints(id), GAP = 14;
      if (!pts) return null;
      const vert = g => g.dir === 'N' || g.dir === 'S', along = g => (vert(g) ? g.px : g.py);
      const others = n => arr.filter(x => x !== n && !x.port).map(x => S.nozzleGeom(x, def))
        .concat((def.ports || []).filter(p => p.kind !== 'signal').map(p => ({ px: +p.x, py: +p.y, dir: p.dir })));
      let moved = false;
      for (const n of arr) {
        const g = !n.port && n.header && S.nozzleGeom(n, def);
        if (!g) continue;
        const same = others(n).filter(q => q.dir === g.dir).map(along), c0 = along(g);
        const room = c => Math.min(...same.map(v => Math.abs(v - c)));
        if (!same.length || room(c0) >= 10) continue;
        const V = vert(g), out = g.dir === 'S' || g.dir === 'E' ? 1 : -1, port = V ? g.py : g.px;
        const blocked = c => (pts.parts || []).some(b => (V ? c > b.x - 5 && c < b.x + b.width + 5 : c > b.y - 5 && c < b.y + b.height + 5));
        let best = null;
        for (let c = c0 - 25; c <= c0 + 25; c += 0.5) {
          const on = pts.filter(q => Math.abs((V ? q.x : q.y) - c) <= 0.6).map(q => (V ? q.y : q.x) * out);
          if (!on.length || blocked(c)) continue;
          const e = Math.max(...on) * out, len = (port - e) * out;
          if (len < 6 || len > 60) continue;
          const score = Math.min(room(c), GAP) * 10 - Math.abs(c - c0);
          if (!best || score > best.score) best = { score, c, e, len };
        }
        if (!best || best.c === c0) continue;
        n[V ? 'x' : 'y'] = PID.round(best.c, 0.1); n[V ? 'y' : 'x'] = PID.round(best.e, 0.1); n.len = PID.round(best.len, 0.1);
        moved = true;
      }
      return moved ? arr : null;
    }
    /** "Arrange headers": spread crowded nozzles, connect loose fittings, then place all headers clear of each other. */
    function tidyHeaders() {
      let joined = 0, ok = true;
      act('Arrange headers', () => {
        joined = connectLoose();
        openOverlaps();
        const arr = spreadCrowded();
        if (arr) carrying(() => upd({ nozzles: arr }));
        ok = layoutHeaders(false);
      });
      UI.toast(ok ? `Headers arranged${joined ? ` · ${joined} loose fitting${joined > 1 ? 's' : ''} connected` : ''}` : 'Not enough room for all headers. Move this equipment away from its neighbours or the sheet edge, then try again.', { type: ok ? 'success' : 'warn' });
    }
    /** keepClear: afterwards move headers apart if this made them overlap. */
    function editHeader(key, label, fn, after, keepClear) {
      const arr = nozzles().map(n => (n.header ? Object.assign(n, { header: PID.clone(n.header) }) : n));
      const n = arr.find(x => keyOf(x) === key);
      if (!n) return;
      act(label, () => { carrying(() => { fn(n); upd({ nozzles: arr }); if (after) after(n); }); if (keepClear) layoutHeaders(true); });
    }
    /** style: 'plant' = one-sided header with valves, gauge and PSV as on a plant P&ID; 'side' = the same line without
     *  fittings; 'center' = cross pipe centred over the nozzle. */
    function addHeader(key, count, style, bare) {
      const arr = nozzles(), plant = style === 'plant', S0 = PID.Symbols;
      let n = arr.find(x => keyOf(x) === key);
      if (!n) { n = { id: 'p:' + key, port: key, size: '', flange: true }; arr.push(n); }
      if (n.header) return;
      const old = n.size;
      if (plant && !old) n.size = '100NB';
      n.header = { height: 10, spacing: plant ? 26 : 20, branches: [] };
      for (let i = 0; i < count; i++) n.header.branches.push(newBranch(n, plant ? '25NB' : i === 0 ? old : ''));
      if (style !== 'center') n.header.end = { id: `${key}-E`, size: plant ? '50NB' : '', flange: true };
      // height that clears whatever stands on the neighbouring nozzles; one-sided headers take the side with more room
      const it = cur(), def = d.symbolDef(it), inv = PID.Geom.invert(PID.Geom.itemMatrix(it, def));
      const own = new Set([id]);
      const walk = pipes => pipes.forEach(p => [p.from, p.to].forEach(e => { if (e && !own.has(e.item) && (d.get(e.item) || {}).type === 'component') { own.add(e.item); if (own.size < 9) walk(d.connectedPipes(e.item)); } }));
      walk(attached(key));
      const boxes = d.components().filter(c => !own.has(c.id)).map(c => {
        const b = S0.bboxWorld(c, d.symbolDef(c));
        return [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].map(q => PID.Geom.apply(inv, q[0], q[1]));
      }).concat((def.ports || []).filter(p => p.id !== key).map(p => [p]), arr.filter(x => !x.port && x !== n).map(x => { const g = S0.nozzleGeom(x, def); return [{ x: g.px, y: g.py }]; }));
      const heightFor = side => {
        n.header.side = side;
        const H = S0.headerGeom(n, def), pad = plant ? 30 : 8, lo = Math.min(H.a, H.z) - pad, hi = Math.max(H.a, H.z) + pad;
        let need = side === 'center' ? 10 : 24;
        for (const pts of boxes) {
          const u = pts.map(q => (q.x - H.g.px) * H.ux + (q.y - H.g.py) * H.uy), v = pts.map(q => (q.x - H.g.px) * H.g.dx + (q.y - H.g.py) * H.g.dy);
          if (Math.max(...u) < lo || Math.min(...u) > hi || Math.max(...v) < -2 || Math.min(...v) > need + 40) continue;
          need = Math.max(need, Math.max(...v) + 10);
        }
        return Math.min(120, Math.round(need));
      };
      if (style === 'center') n.header.height = heightFor('center');
      else {
        const g = S0.nozzleGeom(n, def), out = (Math.abs(g.dy) ? g.px < def.w / 2 : g.py < def.h / 2) ? 'left' : 'right', other = out === 'left' ? 'right' : 'left';
        const h1 = heightFor(out), h2 = heightFor(other);
        n.header.side = h2 < h1 - 30 ? other : out;
        n.header.height = n.header.side === out ? h1 : h2;
      }
      const build = () => {
        carrying(() => { upd({ nozzles: arr }); repipe(key, n.header.branches[0].id); });
        if (plant) dressHeader(n);
      };
      if (bare) build();                 // part of a bigger step, which does the layout itself
      else act('Add header', () => { build(); layoutHeaders(true); });
    }
    /** Fittings on a plant-style header: valves, a valve with pressure gauge, a safety valve, and a valve at the end. */
    function dressHeader(n) {
      const it = cur(), def = d.symbolDef(it), k = n.header.branches.length, sc = PID.clamp((+it.scale || 1) * 0.5, 0.25, 4);
      const V = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
      const ROT = { gauge: { N: 0, E: 90, S: 180, W: 270 }, valve: { E: 0, S: 90, W: 180, N: 270 } };
      /** Add a symbol whose port sits `gap` beyond `from`, piped to it. Returns the item id. */
      const put = (symbol, portId, from, conn, gap, rot, arrow) => {
        const v = V[from.dir] || V.N;
        const sd = PID.Symbols.get(symbol);
        const c = d.addNew({ type: 'component', symbol, x: 0, y: 0, rot, scale: sc, showTag: sd.showTag });
        const cid = c && c.id ? c.id : c;
        const p = PID.Symbols.port(d.get(cid), portId, sd);
        d.update(cid, { x: PID.round(from.x + v[0] * gap - p.x, 0.01), y: PID.round(from.y + v[1] * gap - p.y, 0.01) });
        const q = PID.Symbols.port(d.get(cid), portId, sd);
        d.addNew({ type: 'pipe', lineType: 'processMinor', points: [[q.x, q.y], [from.x, from.y]], from: { item: cid, port: portId }, to: conn, arrow });
        return cid;
      };
      const conns = PID.Symbols.headerConns(n);
      for (let i = 0; i < conns.length; i++) {
        const b = conns[i];
        if (attached(b.id).length) continue;                       // the valve that was on the nozzle already
        const w = PID.Symbols.port(it, b.id, def), at = { item: id, port: b.id };
        if (!w) continue;
        const right = n.header.side === 'right', j = right ? k - 1 - i : i;      // counted towards the nozzle
        const isEnd = i >= k, psv = !isEnd && k >= 3 && j === k - 1, gauge = !isEnd && k >= 4 && j === k - 2;
        if (psv) { d.update(put('relief.psv', 'in', w, at, 12, ROT.gauge[w.dir] || 0, 'none'), { labelPos: right ? 'left' : 'right' }); continue; }
        const v = put('valve.ball', 'in', w, at, isEnd ? 4 : 10, ROT.valve[w.dir] || 0, isEnd || gauge ? 'none' : 'end');
        if (gauge) {
          const o = PID.Symbols.port(d.get(v), 'out', PID.Symbols.get('valve.ball'));
          d.update(put('elem.gauge.pressure', 'proc', o, { item: v, port: 'out' }, 6, ROT.gauge[w.dir] || 0, 'none'), { labelPos: right ? 'right' : 'left' });
        }
      }
    }
    function headerRows(n) {
      const key = keyOf(n), h = n.header, out = [];
      const br = (b, label, patch) => editHeader(key, label, x => Object.assign(PID.Symbols.headerConns(x).find(q => q.id === b.id), patch));
      for (const b of PID.Symbols.headerConns(n)) {
        const isEnd = b === h.end;
        const del = el('button', { type: 'button', class: 'icon-btn sm danger', title: `Remove flange ${b.id}`, html: iconHTML('trash', 13) });
        del.addEventListener('click', () => (isEnd ? editHeader(key, 'Remove end flange', x => { delete x.header.end; }, () => repipe(b.id, null)) : h.branches.length > 1
          ? editHeader(key, 'Remove header flange', x => { x.header.branches = x.header.branches.filter(q => q.id !== b.id); }, () => repipe(b.id, null))
          : removeHeader(key)));
        out.push(el('div', { class: 'pp-nz-row branch' },
          el('span', { class: 'pp-nz-name', title: `Flange ${b.id} on the header` }, isEnd ? '↳ End' : `↳ No. ${b.id.slice(key.length + 1)}`),
          sizeInput(b.id, b.size, b.id, v => br(b, 'Header flange size', { size: v })), flangeBox(b.id, b.flange !== false, b.id, v => br(b, v ? 'Add flange' : 'Remove flange', { flange: v })), el('span'), del));
      }
      const numIn = (k, label, min, max) => {
        const inp = el('input', { class: 'input mono pp-nz-size', type: 'number', min, max, step: 1, value: h[k], 'aria-label': `Header ${label.toLowerCase()}` });
        inp.addEventListener('change', () => { const v = PID.clamp(+inp.value || min, min, max); editHeader(key, `Header ${label.toLowerCase()}`, x => { x.header[k] = v; }); });
        return el('label', { class: 'pp-nz-hnum' }, label, inp);
      };
      const more = el('button', { type: 'button', class: 'btn btn-sm', title: 'One more flange on this header' }, '+ Flange');
      more.addEventListener('click', () => editHeader(key, 'Add header flange', x => { x.header.branches.push(newBranch(x)); }, null, true));
      const rm = el('button', { type: 'button', class: 'btn btn-sm', title: 'Back to a single flange' }, 'Remove header');
      rm.addEventListener('click', () => removeHeader(key));
      const sideSel = el('select', { class: 'input pp-nz-dir', 'aria-label': 'Header runs to' }, [['left', 'Runs left'], ['center', 'Centred'], ['right', 'Runs right']].map(([v, t]) => el('option', { value: v, selected: v === (h.side || 'center') || null }, t)));
      sideSel.addEventListener('change', () => editHeader(key, 'Header side', x => { if (sideSel.value === 'center') delete x.header.side; else x.header.side = sideSel.value; }));
      const endBtn = h.end ? null : el('button', { type: 'button', class: 'btn btn-sm', title: 'Connection at the end of the header' }, '+ End flange');
      if (endBtn) endBtn.addEventListener('click', () => editHeader(key, 'Add end flange', x => { x.header.end = { id: `${key}-E`, size: '', flange: true }; }, null, true));
      out.push(el('div', { class: 'pp-nz-hdr' }, numIn('height', 'Height', 6, 300), numIn('spacing', 'Spacing', 8, 60), sideSel, more, endBtn, rm));
      return out;
    }
    function removeHeader(key) {
      const n = nozzles().find(x => keyOf(x) === key);
      if (!n || !n.header) return;
      const ids = PID.Symbols.headerConns(n).map(b => b.id), first = ids.find(b => attached(b).length);
      editHeader(key, 'Remove header', x => { delete x.header; }, () => ids.forEach(b => repipe(b, b === first ? key : null)));
    }
    const hdrSel = el('select', { class: 'input pp-nz-dir', 'aria-label': 'Nozzle that gets the header' });
    const hdrCount = el('select', { class: 'input pp-nz-dir', 'aria-label': 'Number of flanges on the header' }, [2, 3, 4, 5, 6].map(v => el('option', { value: v, selected: v === 4 || null }, `${v} flanges`)));
    const hdrBtn = el('button', { type: 'button', class: 'btn btn-sm', title: 'Put a header with several flanges on this nozzle' }, 'Add header');
    hdrBtn.addEventListener('click', () => { if (hdrSel.value) addHeader(hdrSel.value, +hdrCount.value, hdrStyle.value); });
    const tidyBtn = el('button', { type: 'button', class: 'btn btn-sm', title: 'Move the headers apart so that no pipe, valve or tag overlaps' }, 'Arrange headers');
    tidyBtn.addEventListener('click', tidyHeaders);
    const hdrStyle = el('select', { class: 'input pp-nz-dir', 'aria-label': 'Header style' }, [['plant', 'With valves, gauge and PSV (like R-601)'], ['side', 'To one side, flanges only'], ['center', 'Centred, flanges only']].map(([v, t]) => el('option', { value: v }, t)));

    function render() {
      const arr = nozzles();
      const rows = [];
      const keep = hdrSel.value;
      const free = procPorts().map(p => p.id).concat(arr.filter(x => !x.port).map(x => x.id)).filter(k => !arr.some(x => keyOf(x) === k && x.header));
      hdrSel.replaceChildren(...free.map(k => el('option', { value: k, selected: k === keep || null }, nzLabel(k))));
      hdrBtn.disabled = !free.length;
      tidyBtn.hidden = !arr.some(PID.Symbols.hasHeader);
      for (const p of procPorts()) {
        const n = arr.find(x => x.port === p.id);
        rows.push(el('div', { class: 'pp-nz-row' },
          el('span', { class: 'pp-nz-name', title: `Built-in nozzle “${p.id}”` }, nzLabel(p.id)),
          sizeInput(p.id, n && n.size, p.id), flangeBox(p.id, n && n.flange !== false, p.id), el('span', { class: 'pp-nz-gap' })));
        if (n && n.header) rows.push(...headerRows(n));
      }
      for (const n of arr.filter(x => !x.port)) {
        const dirSel = el('select', { class: 'input pp-nz-dir', 'aria-label': `Direction of nozzle ${n.id}`, title: 'Points to' },
          [['N', '↑'], ['E', '→'], ['S', '↓'], ['W', '←']].map(([v, t]) => el('option', { value: v, selected: n.dir === v || null }, t)));
        dirSel.addEventListener('change', () => { setNz(n.id, { dir: dirSel.value }, 'Nozzle direction'); if (n.header) follow([id]); });
        const del = el('button', { type: 'button', class: 'icon-btn sm danger', title: `Remove nozzle ${n.id}`, html: iconHTML('trash', 13) });
        del.addEventListener('click', () => save('Remove nozzle', nozzles().filter(x => x.id !== n.id)));
        rows.push(el('div', { class: 'pp-nz-row extra' },
          el('span', { class: 'pp-nz-name', title: 'Added nozzle' }, n.id), sizeInput(n.id, n.size, n.id), flangeBox(n.id, n.flange !== false, n.id), dirSel, del));
        if (n.header) rows.push(...headerRows(n));
      }
      list.replaceChildren(...rows);
    }
    let sig = null;
    bind({ sync() { const k = JSON.stringify([cur().symbol, cur().nozzles || null]); if (k !== sig) { sig = k; render(); } } }).sync();

    const addBtn = el('button', { type: 'button', class: 'btn btn-sm pp-nz-add' }, '+ Add nozzle');
    addBtn.addEventListener('click', () => startNozzlePlacement(d, id, (pt) => {
      const arr = nozzles();
      arr.push({ id: nextNo(arr), x: pt.x, y: pt.y, dir: pt.dir, size: '25NB', flange: true });
      save('Add nozzle', arr);
    }));
    const allBtn = el('button', { type: 'button', class: 'btn btn-sm', title: 'Put a flange on every nozzle' }, 'Flange all');
    allBtn.addEventListener('click', () => {
      const arr = nozzles();
      for (const p of procPorts()) if (!arr.some(x => x.port === p.id)) arr.push({ id: 'p:' + p.id, port: p.id, size: '', flange: true });
      arr.forEach(x => { x.flange = true; });
      save('Flange all nozzles', arr);
    });
    const arrBtn = el('button', { type: 'button', class: 'btn btn-sm', title: 'Space the added nozzles evenly on each side, flanges in one straight row' }, 'Arrange');
    arrBtn.addEventListener('click', () => {
      const arr = arrangeNozzles(d, id);
      if (arr) save('Arrange nozzles', arr);
      else UI.toast('No added nozzles to arrange', { type: 'info' });
    });
    const wideBtn = el('button', { type: 'button', class: 'btn btn-sm', title: 'Turn this reactor into the wide, detailed P&ID-style reactor (keeps its connections), then arrange the nozzles' }, 'Make wide (P&ID style)');
    wideBtn.addEventListener('click', () => makeWideReactor(d, id));
    bind({ sync() { wideBtn.hidden = cur().symbol !== 'reactor.stirred'; } }).sync();
    /** Plant-style headers on several nozzles in one step. Returns false when there is no room for them. */
    function addHeaders(keys) {
      let ok = true;
      act('Add headers', () => {
        // keep the headers on the sheet: they reach this far above / beside a reactor standing upright
        const it = cur(), s = d.sheet || {}, k = +it.scale || 1, b = PID.Symbols.bboxWorld(it, d.symbolDef(it));
        if (!(+it.rot || 0) && s.width) {
          const x = PID.clamp(it.x, 30 + 215 * k, Math.max(30 + 215 * k, s.width - 30 - 215 * k));
          const y = Math.max(it.y, 30 + 215 * k + b.h / 2);
          if ((x !== it.x || y !== it.y) && y + b.h / 2 < s.height - 30) { upd({ x: PID.round(x, 10), y: Math.ceil(y / 10) * 10 }); follow([id]); }
        }
        keys.forEach(key => addHeader(key, 4, 'plant', true));
        ok = layoutHeaders(true);
      });
      if (!ok) UI.toast('Not enough room for all headers here. Move the reactor, then click “Arrange headers” in Nozzles & flanges.', { type: 'warn' });
      return ok;
    }
    if (api) api.addHeaders = addHeaders;
    return section('nozzles', 'Nozzles & flanges', [
      el('div', { class: 'dialog-message dim small' }, 'Give each nozzle a size (e.g. 25NB) and a flange. “Add nozzle”, then click on the equipment outline, adds a new connection point there. “Arrange” spaces them evenly in a neat row.'),
      list, sizes,
      el('div', { class: 'pp-nz-actions' }, addBtn, arrBtn, allBtn),
      el('div', { class: 'pp-nz-actions' }, wideBtn),
      el('div', { class: 'pp-hint' }, 'Several flanges on one nozzle: choose the nozzle, then “Add header”.'),
      el('div', { class: 'pp-nz-actions pp-nz-mk' }, hdrSel, hdrCount),
      el('div', { class: 'pp-nz-actions pp-nz-mk' }, hdrStyle, hdrBtn),
      el('div', { class: 'pp-nz-actions' }, tidyBtn),
      trow('Show nozzle sizes', toggle({ key: 'showNozzleSizes', label: 'Toggle nozzle size labels', get: () => cur().showNozzleSizes !== false, set: v => upd({ showNozzleSizes: v }) })),
    ]);
  }

  /** One-shot placement: the next click on the item's outline gives {x, y, dir} in its local symbol units
   *  (snapped to the nearest drawn edge, direction = outward normal rounded to N/E/S/W). Esc or a click elsewhere cancels. */
  function startNozzlePlacement(d, id, done) {
    const wrap = document.getElementById('canvas-wrap');
    const E = PID.Editor;
    if (!wrap || !E || typeof E.screenToWorld !== 'function') return;
    UI.toast('Click on the equipment outline where the new nozzle goes (Esc cancels)', { type: 'info' });
    wrap.classList.add('pp-nz-placing');
    const stop = () => {
      wrap.classList.remove('pp-nz-placing');
      wrap.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stop(); } };
    const onDown = e => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      stop();
      const it = d.get(id);
      if (!it) return;
      const def = d.symbolDef(it);
      const w = E.screenToWorld(e.clientX, e.clientY);
      const m = PID.Geom.invert(PID.Geom.itemMatrix(it, def));
      const loc = PID.Geom.apply(m, w.x, w.y);
      const snap = snapToOutline(id, loc) || { x: loc.x, y: loc.y, nx: loc.x - def.w / 2, ny: loc.y - def.h / 2 };
      if (Math.hypot(snap.x - loc.x, snap.y - loc.y) > 25 || loc.x < -20 || loc.y < -20 || loc.x > def.w + 20 || loc.y > def.h + 20) {
        UI.toast('That click was not on the selected equipment: no nozzle added', { type: 'warn' });
        return;
      }
      const dir = Math.abs(snap.nx) >= Math.abs(snap.ny) ? (snap.nx < 0 ? 'W' : 'E') : (snap.ny < 0 ? 'N' : 'S');
      done({ x: Math.round(snap.x * 10) / 10, y: Math.round(snap.y * 10) / 10, dir });
    };
    wrap.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
  }

  /** Body outline points of item `id` in local units: filled shapes only (shell, heads, jacket), not the motor circle. */
  function bodyPoints(id) {
    const sym = document.querySelector(`#canvas-wrap [data-id="${CSS.escape(id)}"] .sym`);
    if (!sym) return null;
    const pts = [], parts = [];
    const all = sym.getBBox();
    sym.querySelectorAll('path, polygon, rect, ellipse').forEach(g => {
      if (typeof g.getTotalLength !== 'function' || (getComputedStyle(g).fill || 'none') === 'none') return;
      // the body only: small filled parts (manhole flange, gearbox, lugs, nozzle caps) are not the outline
      const b = g.getBBox();
      if (b.width < all.width * 0.4 && b.height < all.height * 0.4) { parts.push(b); return; }
      let L = 0;
      try { L = g.getTotalLength(); } catch (e) { return; }
      if (!(L > 0)) return;
      const toSym = g.getCTM && sym.getCTM ? sym.getCTM().inverse().multiply(g.getCTM()) : null;
      const n = Math.min(1500, Math.ceil(L / 0.4));
      for (let i = 0; i <= n; i++) { const q = g.getPointAtLength((i / n) * L); pts.push(toSym ? q.matrixTransform(toSym) : q); }
    });
    if (!pts.length) return null;
    pts.parts = parts;   // small attachments (manhole, gearbox, lugs): kept clear of when arranging
    return pts;
  }

  /** New nozzle list with the added nozzles of every side spaced evenly along the body outline (clear of the
   *  symbol's own nozzles and the drive), each side's flanges ending in one straight row. Null when nothing to do. */
  function arrangeNozzles(d, id) {
    const it = d.get(id);
    if (!it || !Array.isArray(it.nozzles)) return null;
    const def = d.symbolDef(it);
    const pts = bodyPoints(id);
    const arr = it.nozzles.map(n => Object.assign({}, n));
    if (!pts || !arr.some(n => !n.port)) return null;
    const LEN = PID.Symbols.NZ_LEN || 14;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of pts) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
    const vert = dir => dir === 'N' || dir === 'S';
    // outline edge on a side at coordinate c (x for N/S, y for E/W)
    const edge = (dir, c) => {
      let best = null;
      for (const q of pts) {
        if (Math.abs((vert(dir) ? q.x : q.y) - c) > 0.6) continue;
        const v = vert(dir) ? q.y : q.x;
        if (best === null || (dir === 'N' || dir === 'W' ? v < best : v > best)) best = v;
      }
      return best;
    };
    // part of the side that belongs to it (top head for N, …)
    const onSide = (dir, v) => dir === 'N' ? v < y0 + (y1 - y0) * 0.3 : dir === 'S' ? v > y1 - (y1 - y0) * 0.3
      : dir === 'W' ? v < x0 + (x1 - x0) * 0.3 : v > x1 - (x1 - x0) * 0.3;
    for (const dir of ['N', 'S', 'E', 'W']) {
      const mine = arr.filter(n => !n.port && n.dir === dir);
      if (!mine.length) continue;
      const lo = vert(dir) ? x0 : y0, hi = vert(dir) ? x1 : y1;
      // usable stretch of the side, step 0.5
      const ok = [];
      for (let c = lo + 3; c <= hi - 3; c += 0.5) { const e = edge(dir, c); if (e !== null && onSide(dir, e)) ok.push(c); }
      if (!ok.length) continue;
      // keep clear of the symbol's own nozzles on this side and of a drive (power / shaft port)
      const blocks = (def.ports || []).filter(q => q.dir === dir).map(q => ({ c: vert(dir) ? q.x : q.y, r: q.kind === 'signal' ? 6 : 5.5 }));
      // attachments standing out on this side (manhole, gearbox …): their whole width plus a flange's room
      const spans = (pts.parts || []).filter(b => dir === 'N' ? b.y < y0 + 2 : dir === 'S' ? b.y + b.height > y1 - 2
        : dir === 'W' ? b.x < x0 + 2 : b.x + b.width > x1 - 2)
        .map(b => (vert(dir) ? [b.x - 5, b.x + b.width + 5] : [b.y - 5, b.y + b.height + 5]));
      const free = ok.filter(c => blocks.every(b => Math.abs(c - b.c) >= b.r) && spans.every(sp => c < sp[0] || c > sp[1]));
      if (!free.length) continue;
      // free stretch as intervals, then k evenly spaced spots over their total length
      const iv = [];
      for (const c of free) { const last = iv[iv.length - 1]; if (last && c - last[1] <= 0.51) last[1] = c; else iv.push([c, c]); }
      const total = iv.reduce((a, v) => a + (v[1] - v[0]), 0);
      const k = mine.length, step = total / k;
      const spots = [];
      for (let i = 0; i < k; i++) {
        let left = (i + 0.5) * step;
        for (const v of iv) { const L = v[1] - v[0]; if (left <= L || v === iv[iv.length - 1]) { spots.push(v[0] + Math.min(left, L)); break; } left -= L; }
      }
      mine.sort((a, b) => (vert(dir) ? a.x - b.x : a.y - b.y));
      const edges = spots.map(c => edge(dir, c));
      // one row: all port ends on the same line, level with the symbol's own nozzles on that side when they reach further
      const own = (def.ports || []).filter(q => q.dir === dir && q.kind !== 'signal').map(q => (vert(dir) ? q.y : q.x));
      const outer = dir === 'N' || dir === 'W'
        ? Math.min(...edges.map(e => e - LEN), ...own) : Math.max(...edges.map(e => e + LEN), ...own);
      mine.forEach((n, i) => {
        const c = Math.round(spots[i] * 10) / 10, e = Math.round(edges[i] * 10) / 10;
        if (vert(dir)) { n.x = c; n.y = e; } else { n.y = c; n.x = e; }
        n.len = Math.max(6, Math.round(Math.abs(outer - e) * 10) / 10);
      });
    }
    return arr;
  }

  /** Stirred tank reactor -> wide P&ID-style jacketed reactor: same centre, same connections (port ids mapped),
   *  nozzles carried over, then arranged once the new body is drawn. */
  function makeWideReactor(d, id) {
    const it = d.get(id);
    if (!it || it.symbol !== 'reactor.stirred' || !PID.Symbols.get('reactor.jacketed')) return;
    const MAP = { feed1: 'top1', feed2: 'top3', inL: 'inL', inR: 'inR', jacketIn: 'jacketIn', jacketOut: 'jacketOut', bottom: 'bottom', power: 'power' };
    const sx = x => 40 + (x - 20) * (160 / 60);   // old shell 20..80 -> new 40..200
    const nozzles = (it.nozzles || []).map(n => n.port
      ? Object.assign({}, n, { id: 'p:' + (MAP[n.port] || n.port), port: MAP[n.port] || n.port })
      : Object.assign({}, n, { x: n.dir === 'W' ? 40 : n.dir === 'E' ? 200 : sx(+n.x || 50), y: n.dir === 'N' ? 50 : n.dir === 'S' ? 196 : 40 + ((+n.y || 100) - 40) * (156 / 140) }));
    act('Make reactor wide', () => {
      const scale = Math.max(0.5, Math.min(2, (+it.scale || 1) * (100 / 240) * 1.6));
      d.update(id, { symbol: 'reactor.jacketed', scale: Math.round(scale * 100) / 100, nozzles: nozzles.length ? nozzles : undefined });
      for (const p of d.pipes()) {
        const patch = {};
        if (p.from && p.from.item === id && MAP[p.from.port] && MAP[p.from.port] !== p.from.port) patch.from = { item: id, port: MAP[p.from.port] };
        if (p.to && p.to.item === id && MAP[p.to.port] && MAP[p.to.port] !== p.to.port) patch.to = { item: id, port: MAP[p.to.port] };
        if (patch.from || patch.to) d.update(p.id, patch);
      }
      follow([id]);
    });
    // arrange once the wide body is on the canvas
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const arr = arrangeNozzles(d, id);
      if (arr) act('Arrange nozzles', () => d.update(id, { nozzles: arr }));
    }));
  }

  /** Nearest point on the drawn geometry of item `id` (local units) with the outward normal there. */
  function snapToOutline(id, loc) {
    const sym = document.querySelector(`#canvas-wrap [data-id="${CSS.escape(id)}"] .sym`);
    if (!sym) return null;
    let best = null;
    // body outlines (closed, filled shapes: shell, jacket, heads) first, so a click near a nozzle stub still lands on
    // the shell; any drawn line only when no body outline is near
    const filled = g => !/^(line|polyline)$/i.test(g.tagName) && (getComputedStyle(g).fill || 'none') !== 'none';
    const scan = pick => sym.querySelectorAll('path, line, polyline, polygon, circle, ellipse, rect').forEach(g => {
      if (typeof g.getTotalLength !== 'function' || !pick(g)) return;
      let L = 0;
      try { L = g.getTotalLength(); } catch (e) { return; }
      if (!(L > 0)) return;
      // geometry may sit in a nested transform: map into the sym group's units
      const toSym = g.getCTM && sym.getCTM ? sym.getCTM().inverse().multiply(g.getCTM()) : null;
      const at = t => { const q = g.getPointAtLength(Math.max(0, Math.min(L, t))); return toSym ? q.matrixTransform(toSym) : q; };
      const n = Math.min(600, Math.ceil(L / 0.75));
      for (let i = 0; i <= n; i++) {
        const t = (i / n) * L, q = at(t);
        const dd = Math.hypot(q.x - loc.x, q.y - loc.y);
        if (!best || dd < best.d) best = { d: dd, x: q.x, y: q.y, t, at };
      }
    });
    scan(filled);
    if (!best || best.d > 8) scan(() => true);
    if (!best) return null;
    const a = best.at(best.t - 1), b = best.at(best.t + 1);
    let nx = -(b.y - a.y), ny = b.x - a.x;
    // outward: away from the symbol's centre
    const bb = sym.getBBox();
    const cx = bb.x + bb.width / 2, cy = bb.y + bb.height / 2;
    if (nx * (best.x - cx) + ny * (best.y - cy) < 0) { nx = -nx; ny = -ny; }
    return { x: best.x, y: best.y, nx, ny };
  }

  /* ================================================================================================================
   * Pipe panel
   * ============================================================================================================== */

  /** Split a line number composed as sequence-size-spec-insulation. Numbers in another pattern (e.g. the common
   *  size-fluid-sequence-spec '25-GL-101-S1') are not decomposed: `foreign` is set and the fields stay empty. */
  function parseLineNo(s) {
    const str = String(s || '').trim();
    const parts = str.split('-').map(x => x.trim());
    if (parts.length >= 3 && /\d/.test(parts[1]) && /^\d+[A-Z]?$/i.test(parts[0])) return { seq: parts[0], size: parts[1], spec: parts[2], ins: parts.slice(3).join('-') };
    if (parts.length >= 3) return { seq: '', size: '', spec: '', ins: '', foreign: str };
    return { seq: str, size: '', spec: '', ins: '' };
  }
  /** Split an NB-style line number: SIZE NB – SERVICE – MOC – SEQUENCE – INSULATION [– THICKNESS],
   *  e.g. 25NB-P-HC276-1009-H-50, 50NB-CWS-CS-1006-NA, 25x50NB-P-SS316L-1096-SJ-H-50. Null for any other pattern. */
  function parseNbLineNo(s) {
    const parts = String(s || '').trim().split('-').map(x => x.trim());
    if (parts.length < 4) return null;
    const m = /^([0-9X]+(?:\s*[xX]\s*[0-9X]+)?)\s*NB$/i.exec(parts[0]);
    if (!m) return null;
    let rest = parts.slice(4), thk = '';
    if (rest.length > 1 && /^(\d+|XX)$/i.test(rest[rest.length - 1])) thk = rest.pop();
    return { size: m[1], service: parts[1], moc: parts[2], seq: parts[3], ins: rest.join('-'), thk };
  }
  function nextSequence(d, self) {
    let max = 0, width = 2;
    for (const p of d.pipes()) {
      if (p === self || !p.lineNo) continue;
      const m = /^(\d+)/.exec(String(p.lineNo).trim());
      if (m) { max = Math.max(max, parseInt(m[1], 10)); width = Math.max(width, m[1].length); }
    }
    return String(max + 1).padStart(width, '0');
  }
  /** Next sequence for NB-style numbers: one above the highest used, 1001 on a drawing that has none. */
  function nextNbSequence(d, self) {
    let max = 0;
    for (const p of d.pipes()) {
      if (p === self) continue;
      const q = parseNbLineNo(p.lineNo);
      if (q && /^\d+$/.test(q.seq)) max = Math.max(max, parseInt(q.seq, 10));
    }
    return String(max ? max + 1 : 1001);
  }

  /* NB style code lists (suggestions only: any code can be typed) */
  const LINE_SERVICES = [['P', 'Process'], ['V', 'Vent'], ['VC', 'Vacuum'], ['N2', 'Nitrogen'], ['CWS', 'Cooling water supply'],
    ['CWR', 'Cooling water return'], ['CHWS', 'Chilled water supply'], ['CHWR', 'Chilled water return'], ['HOS', 'Hot oil supply'],
    ['HOR', 'Hot oil return'], ['LPS', 'Low pressure steam'], ['MPS', 'Medium pressure steam'], ['STEAM', 'Steam'],
    ['SC', 'Steam condensate'], ['DM', 'DM water'], ['PW', 'Process water'], ['IA', 'Instrument air'], ['PA', 'Plant air'],
    ['BR', 'Brine'], ['D', 'Drain']];
  const LINE_MOCS = ['CS', 'MS', 'SS304', 'SS316', 'SS316L', 'HC276', 'CSPTFE', 'MSPTFE', 'CSGL', 'PPRC', 'PP', 'HDPE', 'FRP', 'GI', 'CU'];
  const LINE_INSULATION = [['NA', 'No insulation'], ['H', 'Hot insulation'], ['C', 'Cold insulation'], ['IH', 'Insulation + heat tracing'],
    ['P', 'Personnel protection'], ['SJ-H', 'Steam jacketed + hot insulation'], ['ST', 'Steam traced']];
  const LNB_STYLE_KEY = 'pid.lineNoStyle';

  function lineNumberBuilder(d, pipe) {
    const props = pipe.props || {};
    const nb0 = parseNbLineNo(pipe.lineNo);
    const p0 = nb0 ? { seq: '', size: '', spec: '', ins: '' } : parseLineNo(pipe.lineNo);
    let style = nb0 ? 'nb' : (pipe.lineNo && !p0.foreign ? 'seq' : (() => { try { return localStorage.getItem(LNB_STYLE_KEY); } catch (e) { return null; } })() || 'nb');
    const sizeNum = v => String(v || '').replace(/\s*(NB|mm|")\s*$/i, '').trim();
    const val = {
      // classic: sequence – size – spec – insulation
      seq: p0.seq, size: props.size || p0.size, spec: props.spec || p0.spec, ins: props.insulation || p0.ins,
      // NB style
      nbSize: nb0 ? nb0.size : sizeNum(props.size), service: nb0 ? nb0.service : (props.service || 'P'), moc: nb0 ? nb0.moc : (props.spec || 'CS'),
      nbSeq: nb0 ? nb0.seq : '', nbIns: nb0 ? nb0.ins : (props.insulation ? String(props.insulation).replace(/-(\d+|XX)$/i, '') : 'NA'),
      thk: nb0 ? nb0.thk : ((/-(\d+|XX)$/i.exec(props.insulation || '') || [])[1] || ''),
    };
    const clean = v => String(v || '').trim();
    const compose = () => style === 'nb'
      ? (clean(val.nbSize) ? clean(val.nbSize).replace(/\s+/g, '') + 'NB' : '') && [clean(val.nbSize).replace(/\s+/g, '') + 'NB', clean(val.service).toUpperCase(),
        clean(val.moc).toUpperCase(), clean(val.nbSeq), clean(val.nbIns).toUpperCase() || 'NA',
        clean(val.nbIns).toUpperCase() !== 'NA' && clean(val.nbIns) ? clean(val.thk) : ''].filter(Boolean).join('-')
      : [val.seq, val.size, val.spec, val.ins].map(clean).filter(Boolean).join('-');
    const preview = el('div', { class: 'pp-lnb-preview mono' });
    const refresh = () => { const t = compose(); preview.textContent = t || '—'; preview.classList.toggle('empty', !t); };
    const field = (k, label, ph, opts = {}) => {
      const input = el('input', { class: 'input mono', type: 'text', value: val[k], placeholder: ph, spellcheck: 'false', autocomplete: 'off' });
      input.addEventListener('input', () => { val[k] = input.value; refresh(); });
      let dl = null;
      if (opts.list) {
        dl = el('datalist', { id: nextId() }, opts.list.map(o => Array.isArray(o) ? el('option', { value: o[0] }, o[1]) : el('option', { value: o })));
        input.setAttribute('list', dl.id);
      }
      const box = el('label', { class: 'pp-lnb-field' }, el('span', null, label), opts.extra ? el('div', { class: 'pp-inline' }, input, opts.extra) : input, dl);
      box._input = input;
      return box;
    };
    const nextBtn = (k, fn) => {
      const b = el('button', { type: 'button', class: 'btn btn-sm', title: 'Next free sequence number' }, 'Next');
      b.addEventListener('click', () => { val[k] = fn(d, pipe); b.parentNode.querySelector('input').value = val[k]; refresh(); });
      return b;
    };
    const seqGrid = el('div', { class: 'pp-lnb-grid' },
      field('seq', 'Sequence', '01', { extra: nextBtn('seq', nextSequence) }), field('size', 'Size', '100'), field('spec', 'Spec / class', 'PE'), field('ins', 'Insulation', 'N'));
    const nbGrid = el('div', { class: 'pp-lnb-grid' },
      field('nbSize', 'Size (NB)', '25  or  25x50'), field('service', 'Service', 'P, CWS, HOS…', { list: LINE_SERVICES }),
      field('moc', 'Pipe MOC', 'CS, SS316L, HC276…', { list: LINE_MOCS }), field('nbSeq', 'Sequence', '1001', { extra: nextBtn('nbSeq', nextNbSequence) }),
      field('nbIns', 'Insulation', 'NA, H, C, IH…', { list: LINE_INSULATION }), field('thk', 'Insulation thk. (mm)', '50'));
    const hint = el('div', { class: 'dialog-message dim' });
    const styleSel = el('select', { class: 'input' },
      el('option', { value: 'nb' }, 'Size NB – service – MOC – sequence – insulation (25NB-P-HC276-1009-H-50)'),
      el('option', { value: 'seq' }, 'Sequence – size – spec – insulation (01-100-PE-N)'));
    const show = () => {
      styleSel.value = style;
      nbGrid.hidden = style !== 'nb'; seqGrid.hidden = style === 'nb';
      hint.textContent = style === 'nb'
        ? 'Insulation thickness is left out when insulation is NA. Size, MOC, service and insulation are also stored on the line.'
        : 'Size, spec and insulation are also stored on the line.';
      refresh();
    };
    styleSel.addEventListener('change', () => { style = styleSel.value; try { localStorage.setItem(LNB_STYLE_KEY, style); } catch (e) { /* private mode */ } show(); });
    const body = el('div', { class: 'pp-lnb' },
      el('label', { class: 'pp-lnb-field' }, el('span', null, 'Style'), styleSel), hint,
      p0.foreign ? el('div', { class: 'dialog-message small' }, `The current number “${p0.foreign}” uses a different pattern, so it is not split into the fields. Apply replaces it.`) : null,
      nbGrid, seqGrid,
      el('div', { class: 'pp-lnb-out' }, el('span', { class: 'dim small' }, 'Line number'), preview));
    show();
    UI.modal({
      title: 'Build line number', body, width: 480, className: 'pp-lnb-modal',
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Apply', primary: true, onClick: () => {
            if (!d.has(pipe.id)) return true;
            const pr = style === 'nb'
              ? { size: clean(val.nbSize), spec: clean(val.moc).toUpperCase(), service: clean(val.service).toUpperCase(),
                insulation: [clean(val.nbIns).toUpperCase(), clean(val.nbIns).toUpperCase() !== 'NA' ? clean(val.thk) : ''].filter(Boolean).join('-') }
              : { size: clean(val.size), spec: clean(val.spec), insulation: clean(val.ins) };
            act('Build line number', () => d.update(pipe.id, { lineNo: compose(), props: pr }));
            return true;
          },
        },
      ],
    });
  }

  function reversePipe(d, id) {
    const p = d.get(id);
    if (!p) return;
    if (PID.Pipes && typeof PID.Pipes.reverse === 'function') { act('Reverse line', () => PID.Pipes.reverse(id)); return; }
    const flip = { start: 'end', end: 'start' };
    act('Reverse line', () => d.update(id, { points: p.points.slice().reverse(), from: p.to, to: p.from, arrow: flip[p.arrow] || p.arrow, labelPos: p.labelPos === null || p.labelPos === undefined ? null : 1 - p.labelPos }));
  }

  function buildPipePanel(d, item) {
    const id = item.id;
    const cur = () => d.get(id) || item;
    const upd = patch => d.update(id, patch);
    const updProps = p => d.update(id, { props: p });
    const lt = () => PID.LineTypes.get(cur().lineType);
    const parts = [];

    parts.push(header({
      actions: [iconBtn('trash', 'Delete line', () => deleteItems([id]), { key: 'pipe.delete', cls: 'danger' })],
      sync: ({ pic, title, sub }) => {
        const p = cur();
        const key = p.lineType + '|' + (p.color || '');
        if (pic.dataset.k !== key) { pic.dataset.k = key; pic.innerHTML = PID.LineTypes.preview(p.lineType, 34, 14); pic.style.color = p.color || ''; }
        title.textContent = p.lineNo || (lt().group === 'signal' ? 'Signal line' : 'Process line');
        sub.textContent = `${lt().name} · ${fmtLen(PID.Geom.polylineLength(p.points || []))}`;
      },
    }));

    const lineNo = textInput({ key: 'lineNo', label: 'Edit line number', aria: 'Line number', cls: 'mono', placeholder: '25NB-P-CS-1001-NA', get: () => cur().lineNo, set: v => upd({ lineNo: String(v).trim() }) });
    const build = smallBtn('Build', null, () => lineNumberBuilder(d, cur()), {
      key: 'lineNo.build', cls: 'pp-build', title: 'Build the line number (e.g. 25NB-P-HC276-1009-H-50)…',
    });
    const propIn = (k, label, ph) => row(label, textInput({ key: `prop:${k}`, label: `Edit ${label.toLowerCase()}`, aria: label, placeholder: ph, get: () => (cur().props || {})[k], set: v => updProps({ [k]: v }) }));
    const specIn = () => {
      const r = propIn('spec', 'Spec', 'class, e.g. A1');
      const inp = r.querySelector('input');
      if (inp && PID.Specs) { inp.setAttribute('list', PID.Specs.datalistId()); inp.addEventListener('focus', () => PID.Specs.datalistId()); }
      return r;
    };
    parts.push(section('line', 'Line', [
      row('Line type', lineTypeSelect({ key: 'lineType', label: 'Change line type', get: () => cur().lineType, set: t => upd({ lineType: t }) })),
      row('Line no.', [lineNo, build]),
      propIn('size', 'Size', 'e.g. 100 or 4"'),
      specIn(),
      propIn('service', 'Service code', 'e.g. P, CWS, HOS'),
      propIn('fluid', 'Fluid', 'e.g. Solvent'),
      propIn('insulation', 'Insulation', 'e.g. NA, H-50, C-25'),
    ]));

    const arrow = segmented({
      key: 'arrow', label: 'Edit flow arrow', cls: 'pp-seg-arrows',
      options: [['none', 'No arrow'], ['start', 'Arrow at start'], ['end', 'Arrow at end'], ['both', 'Arrows at both ends'], ['mid', 'Flow arrow in the middle']]
        .map(([v, tip]) => ({ value: v, svg: arrowGlyph(v), tip })),
      get: () => cur().arrow || 'none', set: v => upd({ arrow: v }),
    });
    const auto = el('button', { type: 'button', class: 'pp-chip', 'aria-pressed': 'false', title: 'Place the label automatically', 'data-pkey': 'labelPos.auto' }, 'Auto');
    const range = el('input', { type: 'range', class: 'pp-range', min: '0', max: '100', step: '1', id: nextId(), 'aria-label': 'Label position along the line', 'data-pkey': 'labelPos' });
    auto.addEventListener('click', () => { if (cur().labelPos !== null && cur().labelPos !== undefined) act('Edit label position', () => upd({ labelPos: null })); });
    let rangeDirty = false;
    range.addEventListener('input', () => { if (S.session) commitSession(); guard(() => upd({ labelPos: (+range.value) / 100 })); rangeDirty = true; });
    range.addEventListener('change', () => { if (rangeDirty) { rangeDirty = false; d.commit('Edit label position'); } scheduleSync(); });
    bind({
      sync() {
        const p = cur();
        const isAuto = p.labelPos === null || p.labelPos === undefined;
        auto.classList.toggle('active', isAuto);
        auto.setAttribute('aria-pressed', String(isAuto));
        range.classList.toggle('is-auto', isAuto);
        if (document.activeElement !== range || !rangeDirty) range.value = String(Math.round((isAuto ? 0.5 : +p.labelPos) * 100));
        const off = p.showLabel === false || !p.lineNo;
        auto.disabled = off; range.disabled = off;
      },
    }).sync();
    const width = numberInput({
      key: 'width', label: 'Edit line width', aria: 'Line width', unit: 'px', min: 0.25, max: 12, step: 0.25, decimals: 2, allowEmpty: true,
      placeholderFn: () => `${PID.fmt(lt().width, 2)} (type)`, get: () => cur().width, set: v => upd({ width: v }),
    });
    parts.push(section('display', 'Display', [
      row('Arrow', arrow),
      trow('Show line number', toggle({ key: 'showLabel', label: 'Toggle line label', get: () => cur().showLabel !== false, set: v => upd({ showLabel: v }) })),
      row('Label position', [auto, range], { ctlCls: 'pp-range-row', tip: 'Where the line number sits along the line' }),
      row('Colour', swatches({ key: 'color', label: 'Edit colour', get: () => cur().color || null, set: v => upd({ color: v }) })),
      row('Width', width, { tip: 'Override the line type width (empty = line type default)' }),
      layerRow(() => cur().layer || '', v => upd({ layer: v })),
      trow('Locked', toggle({ key: 'locked', label: 'Toggle lock', get: () => !!cur().locked, set: v => upd({ locked: v }) })),
    ]));

    const endLinkBox = end => {
      const box = el('div', { class: 'pp-endlink' });
      let sig = null;
      bind({
        sync() {
          const info = endLabel(d, cur()[end]);
          const s = JSON.stringify(info);
          if (s === sig) return;
          sig = s;
          if (!info) { box.replaceChildren(el('span', { class: 'pp-conn-none' }, 'free end')); return; }
          const b = el('button', { type: 'button', class: 'pp-conn-link', title: `Select ${info.text}` },
            el('span', { class: 'pp-conn-name truncate' }, info.text), el('span', { class: 'pp-conn-other mono' }, info.port));
          b.addEventListener('click', () => selectIds([info.id]));
          box.replaceChildren(b);
        },
      }).sync();
      return box;
    };
    const length = el('span', { class: 'pp-value mono' });
    bind({ sync() { const p = cur(); length.textContent = `${PID.fmt(PID.Geom.polylineLength(p.points || []) / MM, 1)} mm · ${Math.max(0, (p.points || []).length - 1)} segment${(p.points || []).length === 2 ? '' : 's'}`; } }).sync();
    if (PID.Specs && PID.Specs.propsSection) { const ss = guard(() => PID.Specs.propsSection(d, cur(), { section, row, numberInput, bind, act }), 'piping class'); if (ss) parts.push(ss); } // js/specs.js
    if (PID.LineData && PID.LineData.propsSection) { const ls = guard(() => PID.LineData.propsSection(d, cur(), { section, row, trow, numberInput, selectInput, toggle, bind }), 'line data'); if (ls) parts.push(ls); } // js/linedata.js
    if (PID.ProcUI && PID.ProcUI.propsSection) { const ps = guard(() => PID.ProcUI.propsSection(d, cur(), { section }), 'process data'); if (ps) parts.push(ps); } // js/procdata-ui.js
    parts.push(section('route', 'Route', [
      row('From', endLinkBox('from')),
      row('To', endLinkBox('to')),
      row('Length', length),
      el('div', { class: 'pp-actions' },
        cmdBtn('pipe.reverse', 'compare', 'Reverse', { text: true, fallback: { enabled: () => !PID.isLocked(cur(), d), run: () => reversePipe(d, id) } }),
        cmdBtn('pipe.reroute', 'refresh', 'Re-route', { text: true }),
        cmdBtn('pipe.straighten', 'minus', 'Straighten', { text: true })),
    ]));
    return parts;
  }

  /* ================================================================================================================
   * Text, shape and block panels
   * ============================================================================================================== */

  function buildTextPanel(d, item) {
    const id = item.id;
    const cur = () => d.get(id) || item;
    const upd = patch => d.update(id, patch);
    const parts = [];
    parts.push(header({
      icon: 'text', actions: [iconBtn('trash', 'Delete text', () => deleteItems([id]), { key: 'text.delete', cls: 'danger' })],
      sync: ({ title, sub }) => {
        const t = String(cur().text || '').split('\n')[0];
        title.textContent = t || 'Text';
        sub.textContent = `Text · ${PID.fmt(+cur().size || 12, 1)} px`;
      },
    }));
    const text = textInput({ key: 'text', label: 'Edit text', aria: 'Text', multiline: true, rows: 3, placeholder: 'Text', get: () => cur().text, set: v => upd({ text: v }) });
    const styleBtn = (k, icon, title) => {
      const b = iconBtn(icon, title, () => act(`Edit text style`, () => upd({ [k]: !cur()[k] })), { key: k, pressed: false, cls: 'pp-tbtn' });
      bind({ sync() { const on = !!cur()[k]; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); } }).sync();
      return b;
    };
    const rot = numberInput({ key: 'rot', label: 'Rotate text', aria: 'Rotation', unit: '°', step: 15, decimals: 2, get: () => +cur().rot || 0, set: v => upd({ rot: norm360(v) }) });
    const rotBy = deg => act('Rotate text', () => upd({ rot: norm360((+cur().rot || 0) + deg) }));
    parts.push(section('text', 'Text', [
      block(null, text, { hint: 'Ctrl+Enter applies. Each line is drawn as a separate row.' }),
      row('Size', numberInput({ key: 'size', label: 'Edit text size', aria: 'Size', unit: 'px', min: 4, max: 200, step: 1, decimals: 1, get: () => +cur().size || 12, set: v => upd({ size: v }) })),
      row('Style', [styleBtn('bold', 'bold', 'Bold'), styleBtn('italic', 'italic', 'Italic')]),
      row('Align', segmented({
        key: 'anchor', label: 'Edit text alignment',
        options: [['start', 'Align left'], ['middle', 'Centre'], ['end', 'Align right']].map(([v, tip]) => ({ value: v, svg: alignGlyph(v), tip })),
        get: () => cur().anchor || 'start', set: v => upd({ anchor: v }),
      })),
      unlockedOnly(row('Rotation', [iconBtn('rotate-ccw', 'Rotate 90° counter-clockwise', () => rotBy(-90), { key: 'rot.ccw' }), rot, iconBtn('rotate-cw', 'Rotate 90° clockwise', () => rotBy(90), { key: 'rot.cw' })], { ctlCls: 'pp-rot' }), () => PID.isLocked(cur(), d)),
      trow('Frame', toggle({ key: 'box', label: 'Toggle text frame', get: () => !!cur().box, set: v => upd({ box: v }) })),
    ]));
    parts.push(section('style', 'Appearance', [
      row('Colour', swatches({ key: 'color', label: 'Edit colour', get: () => cur().color || null, set: v => upd({ color: v }) })),
      layerRow(() => cur().layer || '', v => upd({ layer: v })),
      trow('Locked', toggle({ key: 'locked', label: 'Toggle lock', get: () => !!cur().locked, set: v => upd({ locked: v }) })),
    ]));
    return parts;
  }

  const SHAPE_NAMES = { rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line' };

  function buildShapePanel(d, item) {
    const id = item.id;
    const cur = () => d.get(id) || item;
    const upd = patch => d.update(id, patch);
    const kind = item.shape;
    const locked = () => PID.isLocked(cur(), d);
    const parts = [];
    parts.push(header({
      icon: kind === 'line' ? 'line' : kind === 'ellipse' ? 'ellipse' : 'rect',
      actions: [iconBtn('trash', 'Delete shape', () => deleteItems([id]), { key: 'shape.delete', cls: 'danger' })],
      sync: ({ title, sub }) => {
        const s = cur();
        title.textContent = s.label ? String(s.label).split('\n')[0] : SHAPE_NAMES[s.shape] || 'Shape';
        sub.textContent = `${SHAPE_NAMES[s.shape] || 'Shape'} · ${PID.fmt(Math.abs(+s.w || 0) / MM, 0)} × ${PID.fmt(Math.abs(+s.h || 0) / MM, 0)} mm`;
      },
    }));
    const dims = [];
    if (kind !== 'line') {
      dims.push(unlockedOnly(row('Size', [
        el('span', { class: 'pp-axis' }, 'W'),
        numberInput({ key: 'w', label: 'Resize shape', aria: 'Width', unit: 'mm', min: 1, step: 1, decimals: 1, get: () => Math.abs(+cur().w || 0) / MM, set: v => upd({ w: PID.round(v * MM, 0.01) * Math.sign(+cur().w || 1) }) }),
        el('span', { class: 'pp-axis' }, 'H'),
        numberInput({ key: 'h', label: 'Resize shape', aria: 'Height', unit: 'mm', min: 1, step: 1, decimals: 1, get: () => Math.abs(+cur().h || 0) / MM, set: v => upd({ h: PID.round(v * MM, 0.01) * Math.sign(+cur().h || 1) }) }),
      ], { ctlCls: 'pp-pair' }), locked));
    }
    parts.push(section('shape', 'Shape', [
      unlockedOnly(row('Type', segmented({
        key: 'shape', label: 'Change shape type', options: [['rect', 'Rectangle'], ['ellipse', 'Ellipse'], ['line', 'Line']].map(([v, tip]) => ({ value: v, icon: v, tip })),
        get: () => cur().shape, set: v => upd({ shape: v }),
      })), locked),
      row('Line style', segmented({
        key: 'dash', label: 'Edit line style', cls: 'pp-seg-dash',
        options: [['', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['dashdot', 'Dash-dot']].map(([v, tip]) => ({ value: v, svg: dashGlyph(v), tip })),
        get: () => cur().dash || '', set: v => upd({ dash: v }),
      })),
      row('Stroke', numberInput({ key: 'sw', label: 'Edit stroke width', aria: 'Stroke width', unit: 'px', min: 0.25, max: 10, step: 0.25, decimals: 2, get: () => +cur().sw || 1, set: v => upd({ sw: v }) })),
      kind !== 'line' ? row('Fill', swatches({ key: 'fill', label: 'Edit fill', list: FILLS, get: () => cur().fill || null, set: v => upd({ fill: v }) })) : null,
    ].concat(dims)));
    parts.push(section('label', 'Label', [
      block(null, textInput({ key: 'label', label: 'Edit shape label', aria: 'Label', multiline: true, rows: 2, placeholder: kind === 'line' ? 'Text above the line' : 'Text in the centre, e.g. PACKAGE A', get: () => cur().label, set: v => upd({ label: v }) })),
    ]));
    parts.push(section('style', 'Appearance', [
      row('Colour', swatches({ key: 'color', label: 'Edit colour', get: () => cur().color || null, set: v => upd({ color: v }) })),
      layerRow(() => cur().layer || '', v => upd({ layer: v })),
      trow('Locked', toggle({ key: 'locked', label: 'Toggle lock', get: () => !!cur().locked, set: v => upd({ locked: v }) })),
    ]));
    return parts;
  }

  function equipmentList(d) {
    return d.components().filter(c => { const def = d.symbolDef(c); return def.equipment && !def.missing; })
      .sort((a, b) => natural(a.tag || '~', b.tag || '~'));
  }

  /** Checkbox list of the drawing's equipment for an equipment table block. Stored as block.props.tags:
   *  null / absent = every equipment component (also ones added later), else the listed tags only. */
  function equipmentPicker(d, id) {
    const box = el('div', { class: 'pp-eqpick' });
    let sig = null;
    const cur = () => d.get(id);
    const setTags = tags => d.update(id, { props: { tags } });
    bind({
      sync() {
        const blk = cur();
        if (!blk) return;
        const eq = equipmentList(d);
        const sel = Array.isArray(blk.props && blk.props.tags) ? blk.props.tags : null;
        const s = JSON.stringify([eq.map(c => [c.id, c.tag, d.symbolDef(c).name, (c.props || {}).service]), sel]);
        if (s === sig) return;
        sig = s;
        const tagged = eq.filter(c => c.tag);
        const all = el('input', { type: 'checkbox', class: 'checkbox', 'data-pkey': 'eq.all' });
        all.checked = sel === null;
        all.indeterminate = sel !== null && sel.length > 0 && tagged.some(c => sel.indexOf(c.tag) < 0) && tagged.some(c => sel.indexOf(c.tag) >= 0);
        all.addEventListener('change', () => act('Edit equipment table', () => setTags(all.checked ? null : tagged.map(c => c.tag))));
        const head = el('label', { class: 'pp-eq pp-eq-all' }, all, el('span', { class: 'pp-eq-tag' }, 'All equipment'),
          el('span', { class: 'pp-eq-count' }, sel === null ? `${tagged.length}` : `${tagged.filter(c => sel.indexOf(c.tag) >= 0).length} / ${tagged.length}`));
        const note = el('div', { class: 'pp-hint' }, sel === null
          ? 'Equipment added to the drawing later is listed automatically.'
          : 'Only the ticked equipment is listed. Tick “All equipment” to list everything again.');
        const rows = eq.map(c => {
          const def = d.symbolDef(c);
          const on = c.tag ? (sel === null || sel.indexOf(c.tag) >= 0) : false;
          const cb = el('input', { type: 'checkbox', class: 'checkbox', disabled: !c.tag, 'data-pkey': `eq.${c.id}` });
          cb.checked = on;
          cb.addEventListener('change', () => {
            const current = sel === null ? tagged.map(x => x.tag) : sel.slice();
            let next = cb.checked ? Array.from(new Set(current.concat([c.tag]))) : current.filter(t => t !== c.tag);
            next = tagged.map(x => x.tag).filter(t => next.indexOf(t) >= 0);
            const everything = next.length === tagged.length && sel === null;
            act('Edit equipment table', () => setTags(everything ? null : next));
          });
          return el('label', { class: ['pp-eq', c.tag ? '' : 'disabled'], title: c.tag ? '' : 'Untagged equipment cannot be listed' }, cb,
            el('span', { class: 'pp-eq-tag mono' }, c.tag || '—'), el('span', { class: 'pp-eq-name truncate' }, (c.props && c.props.service) || c.desc || def.name));
        });
        if (rows.length) box.replaceChildren(head, el('div', { class: 'pp-eq-list' }, rows), note);
        else box.replaceChildren(el('div', { class: 'pp-list-empty' }, 'There is no equipment on the drawing yet. Pumps, vessels, exchangers … are listed here automatically.'));
      },
    }).sync();
    return box;
  }

  function buildBlockPanel(d, item) {
    const id = item.id;
    const cur = () => d.get(id) || item;
    const upd = patch => d.update(id, patch);
    const isTable = item.kind === 'equipmentTable';
    const parts = [];
    // stream table / stream flag blocks (js/procdata-ui.js) have their own panel
    const layerAndLock = () => [layerRow(() => cur().layer || '', v => upd({ layer: v })),
      trow('Locked', toggle({ key: 'locked', label: 'Toggle lock', get: () => !!cur().locked, set: v => upd({ locked: v }) }))];
    if (PID.ProcUI && PID.ProcUI.blockPanel) {
      const own = guard(() => PID.ProcUI.blockPanel(d, item, { header, section, iconBtn, deleteItems }), 'process block');
      if (own) return own.concat(section('style', 'Appearance', layerAndLock()));
    }
    parts.push(header({
      icon: isTable ? 'table' : 'note',
      actions: [iconBtn('trash', 'Delete block', () => deleteItems([id]), { key: 'block.delete', cls: 'danger' })],
      sync: ({ title, sub }) => {
        title.textContent = cur().title || (isTable ? 'Equipment list' : 'Note');
        sub.textContent = isTable ? `Equipment table · ${plural(equipmentList(d).filter(c => c.tag && (!Array.isArray((cur().props || {}).tags) || cur().props.tags.indexOf(c.tag) >= 0)).length, 'row')}` : 'Note block';
      },
    }));
    const title = textInput({ key: 'title', label: 'Edit block title', aria: 'Title', placeholder: isTable ? 'EQUIPMENT LIST' : 'NOTES', get: () => cur().title, set: v => upd({ title: v }) });
    const width = numberInput({
      key: 'w', label: 'Edit block width', aria: 'Width', unit: 'px', min: 80, max: 4000, step: 10, decimals: 0, allowEmpty: true,
      placeholder: isTable ? 'auto' : '260', get: () => cur().w, set: v => upd({ w: v }),
    });
    const kids = [row('Title', title)];
    if (isTable) kids.push(block('Equipment listed', equipmentPicker(d, id)));
    else kids.push(block('Text', textInput({ key: 'text', label: 'Edit note', aria: 'Note text', multiline: true, rows: 6, placeholder: '1. ALL DIMENSIONS IN MM.', get: () => cur().text, set: v => upd({ text: v }) })));
    kids.push(unlockedOnly(row('Width', width, { tip: isTable ? 'Empty = fit the columns' : 'Empty = default width' }), () => PID.isLocked(cur(), d)));
    kids.push(...layerAndLock());
    parts.push(section('block', isTable ? 'Equipment table' : 'Note', kids));
    parts.push(section('style', 'Appearance', [row('Colour', swatches({ key: 'color', label: 'Edit colour', get: () => cur().color || null, set: v => upd({ color: v }) }))]));
    return parts;
  }

  /* ================================================================================================================
   * Multi-selection panel
   * ============================================================================================================== */

  const TYPE_NAMES = { component: ['component', 'components'], pipe: ['line', 'lines'], text: ['text', 'texts'], shape: ['shape', 'shapes'], block: ['block', 'blocks'] };

  function buildMultiPanel(d, ids) {
    const items = () => ids.map(id => d.get(id)).filter(Boolean);
    const common = (fn) => { const list = items(); if (!list.length) return undefined; const v = fn(list[0]); return list.every(x => same(fn(x), v)) ? v : undefined; };
    const updAll = patchFn => d.updateMany(items().map(it => ({ id: it.id, patch: typeof patchFn === 'function' ? patchFn(it) : patchFn })));
    const counts = () => { const c = {}; for (const it of items()) c[it.type] = (c[it.type] || 0) + 1; return c; };
    const parts = [];

    parts.push(header({
      icon: 'layers',
      sync: ({ title, sub }) => {
        const list = items();
        title.textContent = `${list.length} items selected`;
        const c = counts();
        sub.textContent = Object.keys(TYPE_NAMES).filter(t => c[t]).map(t => `${c[t]} ${TYPE_NAMES[t][c[t] === 1 ? 0 : 1]}`).join(' · ');
      },
    }));

    const chips = el('div', { class: 'pp-chips' });
    bind({
      sync() {
        const c = counts();
        const types = Object.keys(TYPE_NAMES).filter(t => c[t]);
        chips.replaceChildren(...types.map(t => {
          const b = el('button', { type: 'button', class: 'pp-chip pp-type-chip', title: `Select only the ${TYPE_NAMES[t][1]}`, 'data-pkey': `only.${t}` },
            el('span', { class: 'pp-chip-n' }, String(c[t])), ` ${TYPE_NAMES[t][c[t] === 1 ? 0 : 1]}`);
          b.disabled = types.length === 1;
          b.addEventListener('click', () => selectIds(items().filter(it => it.type === t).map(it => it.id)));
          return b;
        }));
      },
    }).sync();
    parts.push(section('selection', 'Selection', [chips, hint('Click a group to narrow the selection to it.')]));

    const lockedState = () => { const list = items(); const n = list.filter(i => i.locked).length; return n === 0 ? false : n === list.length ? true : null; };
    parts.push(section('common', 'Common', [
      row('Colour', swatches({ key: 'color', label: 'Edit colour', get: () => common(it => it.color || null), set: v => updAll({ color: v }) })),
      layerRow(() => common(it => it.layer || ''), v => updAll({ layer: v })),
      trow('Locked', toggle({ key: 'locked', label: 'Toggle lock', get: lockedState, set: v => updAll({ locked: v }) })),
    ]));

    const c0 = counts();
    if (c0.pipe && Object.keys(c0).length === 1) {
      parts.push(section('lines', 'Lines', [
        row('Line type', lineTypeSelect({ key: 'lineType', label: 'Change line type', get: () => common(it => it.lineType), set: t => updAll({ lineType: t }) })),
        row('Arrow', segmented({
          key: 'arrow', label: 'Edit flow arrow', cls: 'pp-seg-arrows',
          options: [['none', 'No arrow'], ['start', 'Arrow at start'], ['end', 'Arrow at end'], ['both', 'Arrows at both ends'], ['mid', 'Flow arrow in the middle']].map(([v, tip]) => ({ value: v, svg: arrowGlyph(v), tip })),
          get: () => common(it => it.arrow || 'none'), set: v => updAll({ arrow: v }),
        })),
        trow('Show line numbers', toggle({ key: 'showLabel', label: 'Toggle line labels', get: () => { const v = common(it => it.showLabel !== false); return v === undefined ? null : v; }, set: v => updAll({ showLabel: v }) })),
      ]));
    }
    if (c0.component && Object.keys(c0).length === 1) {
      parts.push(section('components', 'Components', [
        trow('Show tags', toggle({ key: 'showTag', label: 'Toggle tag labels', get: () => { const v = common(it => it.showTag !== false); return v === undefined ? null : v; }, set: v => updAll({ showTag: v }) })),
        row('Label', segmented({
          key: 'labelPos', label: 'Edit label position', options: ['bottom', 'top', 'left', 'right'].map(p => ({ value: p, svg: labelPosGlyph(p), tip: `Labels ${p === 'bottom' ? 'below' : p === 'top' ? 'above' : 'on the ' + p}` })),
          get: () => common(it => it.labelPos || 'bottom'), set: v => updAll({ labelPos: v, labelDx: 0, labelDy: 0 }),
        })),
      ]));
    }

    const grid = (list) => el('div', { class: 'pp-cmdgrid' }, list.map(([cmd, icon, label]) => cmdBtn(cmd, icon, label)));
    parts.push(section('arrange', 'Arrange', [
      el('div', { class: 'pp-cmdrow' }, el('span', { class: 'pp-label' }, 'Transform'), grid([
        ['edit.rotateCCW', 'rotate-ccw', 'Rotate 90° counter-clockwise'], ['edit.rotateCW', 'rotate-cw', 'Rotate 90° clockwise'],
        ['edit.flipH', 'flip-h', 'Flip horizontally'], ['edit.flipV', 'flip-v', 'Flip vertically']])),
      el('div', { class: 'pp-cmdrow' }, el('span', { class: 'pp-label' }, 'Align'), grid([
        ['edit.alignLeft', 'align-left', 'Align left'], ['edit.alignCenter', 'align-center', 'Align centres horizontally'], ['edit.alignRight', 'align-right', 'Align right'],
        ['edit.alignTop', 'align-top', 'Align top'], ['edit.alignMiddle', 'align-middle', 'Align middles vertically'], ['edit.alignBottom', 'align-bottom', 'Align bottom']])),
      el('div', { class: 'pp-cmdrow' }, el('span', { class: 'pp-label' }, 'Distribute'), grid([
        ['edit.distributeH', 'distribute-h', 'Distribute horizontally'], ['edit.distributeV', 'distribute-v', 'Distribute vertically']])),
      el('div', { class: 'pp-actions' }, smallBtn(`Delete ${ids.length} items`, 'trash', () => deleteItems(ids.slice()), { cls: 'pp-danger', key: 'multi.delete' })),
    ]));
    return parts;
  }

  /* ================================================================================================================
   * Init & API
   * ============================================================================================================== */

  function init() {
    if (S.inited) return;
    S.root = document.getElementById('props');
    if (!S.root) { console.warn('[PID.Properties] #props not found'); return; }
    S.inited = true;
    S.root.classList.add('pp-pane');
    const col = lsGet(LS_COLLAPSED, {});
    S.collapsed = col && typeof col === 'object' && !Array.isArray(col) ? col : {};
    PID.bus.on('selection:change', onSelection);
    PID.bus.on('doc:change', onDocChange);
    PID.bus.on('doc:loaded', () => { if (!S.target || S.target.ids.some(id => !doc() || !doc().has(id))) rebuild(); });
    PID.bus.on('library:change', onLibrary);
    PID.bus.on('project:opened', () => scheduleSync());
    PID.bus.on('project:renamed', () => scheduleSync());
    document.addEventListener('pointerdown', onPointerDownCapture, true);
    rebuild();
  }

  PID.Properties = {
    init,
    /** Rebuild the panel (e.g. after external changes the panel cannot observe). */
    refresh: () => rebuild(),
    /** What the panel currently shows: {mode: 'doc'|'component'|'pipe'|'text'|'shape'|'block'|'multi', ids}. */
    current: () => (S.target ? { mode: S.target.mode, ids: S.target.ids.slice() } : { mode: null, ids: [] }),
    isaMeaning,
    dressReactor,
    hasDefaultHeaders,
  };
})(window.PID);
