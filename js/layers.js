/* P&ID Designer — layers.js: PID.Layers (Layers panel; ROADMAP I2)
 * View ▸ Layers… (Alt+L): a panel over the sheet with the automatic discipline layers and the project's own layers:
 * show / hide, lock, print, colour, name, number of items, and the layer that new items go on. Rules: layers-lib.js.
 */
(function (PID) {
  'use strict';

  const LL = PID.LayerLib;
  const UI = PID.UI;
  const el = (...a) => UI.el(...a);
  const appDoc = () => PID.app && PID.app.doc;
  let panel = null, parts = null, frame = 0; // parts: the panel's controls and its rows by layer id

  /** Store new rules as one undo step. */
  function save(r, label) {
    const d = appDoc();
    if (!d) return false;
    d.setSettings({ layers: r });
    return d.commit(label);
  }
  function set(id, patch, label) {
    const d = appDoc(), l = d && info(id);
    if (!l) return false;
    const took = LL.active === id && LL.takesNew(l), done = save(LL.patch(LL.rules(d), id, patch), label);
    if (took && !LL.takesNew(info(id))) UI.toast(`“${l.name}” takes no new items now. They go on their automatic layers.`);
    return done;
  }
  function addLayer(name) {
    const d = appDoc();
    if (!d) return null;
    const id = PID.uid('ly');
    save(LL.add(LL.rules(d), id, name), 'Add layer');
    return id;
  }
  function removeLayer(id) {
    const d = appDoc(), l = d && LL.find(LL.rules(d), id);
    if (!l || !l.id) return false;
    if (LL.active === id) LL.active = null;
    save(LL.remove(LL.rules(d), id), `Delete layer ${l.name}`);
    UI.toast(`Layer “${l.name}” deleted. Its items are back on their automatic layers.`);
    return true;
  }
  const allShown = d => LL.all(LL.rules(d)).every(LL.isPrinted);
  /** Every layer visible and printed again; locks and colours stay. */
  function showAll() {
    const d = appDoc();
    if (!d || allShown(d)) return false;
    let r = LL.rules(d);
    for (const l of LL.all(r)) r = LL.patch(r, l.id, { visible: true, print: true });
    return save(r, 'Show all layers');
  }

  /* ---------------------------------------------- panel ---------------------------------------------------- */

  // Every control is made once and then only updated: a click, a name being typed, an open colour picker and the
  // keyboard focus never lose their element because the drawing changed. Handlers ask for the layer when they run.
  const info = id => { const d = appDoc(); return (d && LL.all(LL.rules(d)).find(l => l.id === id)) || null; };
  const attr = (node, k, v) => { if (node.getAttribute(k) !== v) node.setAttribute(k, v); };

  const isOn = m => !!(m && m.isActive && m.isActive());
  /** The simulation and Compare have their own panel in this place. */
  const placeTaken = () => isOn(PID.Sim) || isOn(PID.Diff);
  const shown = () => !!panel && !!panel.offsetParent;

  function open() {
    if (placeTaken()) return;
    if (isOn(PID.View3D)) PID.View3D.hide(); // the layers are those of the drawing
    if (panel) return;
    const host = document.getElementById('center');
    if (!host || !appDoc()) return;
    const all = el('button', { type: 'button', class: 'btn btn-sm', 'data-key': 'all', title: 'Show and print every layer', onClick: () => showAll() }, 'Show all');
    const add = el('button', { type: 'button', class: 'btn btn-sm', 'data-key': 'add', onClick: () => {
      const id = addLayer();
      render();
      const f = panel.querySelector(`[data-key="${id}.name"]`);
      if (f) { f.focus(); f.select(); }
    } }, 'Add layer');
    const list = el('div', { class: 'ly-list', role: 'list' });
    const active = el('select', { class: 'select input-sm', 'data-key': 'active', 'aria-label': 'New items go on' });
    active.addEventListener('change', () => { LL.active = active.value || null; });
    panel = el('section', { class: 'layers-panel', 'aria-label': 'Layers' },
      el('header', { class: 'ly-head' }, el('h3', null, 'Layers'), all, add,
        el('button', { type: 'button', class: 'icon-btn sm', 'data-key': 'close', 'aria-label': 'Close layers', title: 'Close', html: UI.icon('x', 15), onClick: () => close() })),
      list, el('label', { class: 'ly-active' }, el('span', null, 'New items go on'), active));
    panel.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (e.target.matches('input.ly-name')) { e.target.value = e.target.defaultValue; e.target.blur(); } else close();
    });
    parts = { all, add, list, active, options: '', rows: new Map() };
    host.appendChild(panel);
    render();
    add.focus();
  }
  function close() {
    if (!panel) return;
    panel.remove();
    panel = parts = null;
  }

  /** On / off button of a layer; its update(on, icon, title, disabled) redraws only what changed. */
  function flag(id, key, onClick) {
    const node = el('button', { type: 'button', class: 'icon-btn sm ly-flag', 'data-key': `${id}.${key}`, onClick });
    let shown = '';
    node.update = (on, label, icon, title, disabled) => {
      if (shown !== icon) node.innerHTML = UI.icon(shown = icon, 15);
      attr(node, 'aria-pressed', String(on));
      attr(node, 'aria-label', label);
      attr(node, 'title', title);
      node.classList.toggle('is-off', !on);
      node.disabled = !!disabled;
    };
    return node;
  }
  const toggle = (id, key, on, off) => () => { const l = info(id); if (l) set(id, { [key]: !l[key] }, `${l[key] ? off : on} layer ${l.name}`); };

  /** One line of the panel: {el, update(layer, number of items)}. */
  function makeRow({ id, auto, special, desc }) {
    const isUnderlay = id === 'underlay', isCloud = id === 'revision', gap = () => el('span');
    const eye = flag(id, 'visible', isUnderlay ? () => PID.Underlay.toggle() : toggle(id, 'visible', 'Show', 'Hide'));
    const lock = special ? null : flag(id, 'locked', toggle(id, 'locked', 'Lock', 'Unlock'));
    const print = isUnderlay ? null : flag(id, 'print', toggle(id, 'print', 'Print', 'Do not print'));

    let color = null, pick = null, none = null;
    if (!isUnderlay) {
      const paint = c => { const l = info(id); if (l) set(id, { color: c }, `Colour layer ${l.name}`); };
      pick = el('input', { type: 'color', 'data-key': `${id}.color` });
      pick.addEventListener('change', () => paint(pick.value));
      none = el('button', { type: 'button', class: 'ly-nocolor', 'data-key': `${id}.nocolor`, title: 'Remove the layer colour', onClick: () => paint(null) }, '×');
      color = el('span', { class: 'ly-color' }, pick, none);
    }

    let name;
    if (auto) name = el('span', { class: 'ly-name', title: desc });
    else {
      name = el('input', { type: 'text', class: 'input input-sm ly-name', maxlength: '60', 'data-key': `${id}.name`, 'aria-label': 'Layer name' });
      name.addEventListener('keydown', e => { if (e.key === 'Enter') name.blur(); });
      name.addEventListener('change', () => {
        const l = info(id);
        if (!l) return;
        if (name.value.trim() && name.value.trim() !== l.name) set(id, { name: name.value }, 'Rename layer');
        name.value = info(id).name; // blank: the old name; taken: with a number
      });
    }

    let count = null;
    if (isCloud) count = el('span', { class: 'ly-count' });
    else if (!isUnderlay) {
      count = el('button', { type: 'button', class: 'ly-count', 'data-key': `${id}.count`, title: 'Select these items', onClick: () => {
        const d = appDoc(), at = LL.assignments(d);
        PID.Editor.select(d.items.filter(i => at.get(i.id) === id).map(i => i.id));
      } });
    }
    const del = auto ? null : el('button', { type: 'button', class: 'icon-btn sm', 'data-key': `${id}.del`, title: 'Delete layer (its items stay)', html: UI.icon('trash', 14), onClick: e => { if (e.detail < 2) removeLayer(id); } });
    const row = el('div', { class: 'ly-row', role: 'listitem', 'data-layer': id }, eye, lock || gap(), print || gap(), color || gap(), name, count || gap(), del || gap());

    function update(l, n) {
      const d = appDoc(), u = isUnderlay && PID.Underlay ? PID.Underlay.current() : null, visible = isUnderlay ? !!(u && u.visible) : l.visible;
      row.classList.toggle('is-hidden', !visible);
      eye.update(visible, `Show ${l.name}`, visible ? 'eye' : 'eye-off', isUnderlay ? `${visible ? 'Hide' : 'Show'} the underlay of this sheet (not an undo step)` : visible ? 'Hide' : 'Show', isUnderlay && !u);
      if (lock) lock.update(l.locked, `Lock ${l.name}`, l.locked ? 'lock' : 'unlock', l.locked ? 'Unlock' : 'Lock: items cannot be moved, reshaped or deleted');
      if (print) print.update(l.print, `Print ${l.name}`, 'printer', l.print ? 'Printed and exported' : 'Left out of print and export');
      if (pick) {
        const c = l.color || '#000000';
        if (pick.value !== c) pick.value = c;
        attr(pick, 'aria-label', `Colour of ${l.name}`);
        attr(pick, 'title', l.color ? 'Colour of items without their own colour' : 'No layer colour (black)');
        color.classList.toggle('is-none', !l.color);
        none.hidden = !l.color;
        attr(none, 'aria-label', `Remove the colour of ${l.name}`);
      }
      if (auto) { if (name.textContent !== l.name) name.textContent = l.name; } else if (name.defaultValue !== l.name || document.activeElement !== name) {
        const typing = document.activeElement === name && name.value !== name.defaultValue;
        const value = name.value;
        name.defaultValue = l.name;
        name.value = typing ? value : l.name;
      }
      if (isCloud) {
        const c = (d.sheet.revClouds || []).length, off = !!c && d.sheet.showRevClouds === false;
        count.textContent = off ? 'off' : String(c);
        attr(count, 'title', off ? 'Switched off for this sheet in Compare versions' : 'Clouds on this sheet');
      } else if (count) {
        count.textContent = String(n);
        count.disabled = !n || !l.visible;
        attr(count, 'aria-label', `Select the ${n} items on ${l.name}`);
      }
      if (del) attr(del, 'aria-label', `Delete layer ${l.name}`);
    }
    return { el: row, update };
  }

  function render() {
    frame = 0;
    const d = appDoc();
    if (!panel) return;
    if (!d) { close(); return; }
    const focused = panel.contains(document.activeElement) ? document.activeElement : null;
    const r = LL.rules(d), list = LL.all(r), n = new Map();
    for (const id of LL.assignments(d).values()) n.set(id, (n.get(id) || 0) + 1);
    for (const [id, row] of parts.rows) if (!list.some(l => l.id === id)) { row.el.remove(); parts.rows.delete(id); }
    let prev = null;
    for (const l of list) {
      let row = parts.rows.get(l.id);
      if (!row) parts.rows.set(l.id, row = makeRow(l));
      row.update(l, n.get(l.id) || 0);
      const at = prev ? prev.nextSibling : parts.list.firstChild;
      if (at !== row.el) parts.list.insertBefore(row.el, at);
      prev = row.el;
    }
    parts.all.disabled = allShown(d);
    const usable = list.filter(l => LL.assignable(r, l.id)), options = JSON.stringify(usable.map(l => [l.id, l.name, LL.takesNew(l)]));
    if (parts.options !== options) {
      parts.options = options;
      parts.active.replaceChildren(el('option', { value: '' }, 'Automatic (by type)'), ...usable.map(l => el('option', { value: l.id, disabled: !LL.takesNew(l) }, l.name)));
    }
    // a hidden or locked layer takes no new items (PID.LayerLib.onActive); it is the active one again when it is shown and unlocked
    const value = LL.active && LL.takesNew(LL.find(r, LL.active)) ? LL.active : '';
    if (parts.active.value !== value) parts.active.value = value;
    if (focused && focused.hidden) focused.previousSibling.focus(); // the × went with the colour: on to the colour field
    else if (focused && (focused.disabled || !focused.isConnected)) parts.add.focus();
  }
  const schedule = () => { if (panel && !frame) frame = requestAnimationFrame(render); };

  /* ---------------------------------------------- drawing check -------------------------------------------- */

  const RULES = [{
    id: 'layer.output', title: 'Layer left out of print and export', severity: 'info',
    description: 'Layers that are hidden or do not print although they have items or revision clouds on this sheet (View ▸ Layers…).',
    open: () => open(),
    check(ctx, add) {
      const doc = ctx.doc, states = LL.states(doc);
      if (!states) return;
      const by = new Map();
      for (const [id, layer] of LL.assignments(doc)) {
        if (LL.isPrinted(states.get(id))) continue;
        if (!by.has(layer)) by.set(layer, []);
        by.get(layer).push(id);
      }
      for (const l of LL.all(LL.rules(doc))) {
        const cloud = l.id === 'revision', ids = by.get(l.id) || [], n = cloud ? LL.cloudsLeftOut(doc) : ids.length;
        if (n) add({ items: ids, key: l.id, message: `Layer “${l.name}” ${l.visible ? 'does not print' : 'is hidden'}: ${n} ${cloud ? 'cloud' : 'item'}${n === 1 ? ' is' : 's are'} left out of print and export` });
      }
    },
  }];
  function registerLint() {
    const L = PID.Lint;
    if (!L || !Array.isArray(L.RULES) || L.RULES.some(r => r.id === 'layer.output')) return;
    L.RULES.push(...RULES);
    const R = PID.AIReview && PID.AIReview.LINT_INFO;
    if (R) R['layer.output'] = { cat: 'standards', sev: 'low', why: 'Items on a layer that does not print are missing from the issued drawing.', fix: 'Show and print the layer before issue, or confirm that it is left out on purpose.' };
  }

  /* ---------------------------------------------- messages ------------------------------------------------- */

  let told = null, added = [], gone = new Set();
  /** One message about hidden or locked layers at a time: several items or commands do not pile it up. */
  function tell(message) {
    if (told && told.el.isConnected) return;
    told = UI.toast(message, { type: 'warn', timeout: 5000, action: placeTaken() ? null : { label: 'Layers…', onClick: () => open() } });
  }
  /** Somebody asked for items that are not drawn (a jump from the check, the tag list, find…). */
  const tellHidden = () => tell(`That is on a hidden layer. Show the layer to ${isOn(PID.View3D) ? 'select' : 'see'} it.`);

  function onChange(e) {
    schedule();
    // an item that Tidy takes out and puts back is not new; what a reset took away again is not there at the commit
    if (e.kind === 'add') added = added.concat(e.ids.filter(id => !gone.has(id)));
    else if (e.kind === 'remove') e.ids.forEach(id => gone.add(id));
  }
  /** New items that landed on a hidden or locked layer. Asked at the end of the action: by then a fitting is in its line. */
  function onCommit() {
    const ids = added, d = appDoc(), m = ids.length && d ? LL.states(d) : null;
    added = []; gone.clear();
    if (!m) return;
    const on = ids.map(id => m.get(id)).filter(Boolean);
    if (on.some(l => !l.visible)) tell('Some of the new items are on a hidden layer.');
    else if (on.some(l => l.locked)) tell('Some of the new items are on a locked layer and cannot be moved.');
  }

  function init() {
    registerLint();
    PID.Commands.register('view.layers', { label: 'Layers…', icon: 'layers', group: 'view', shortcut: 'Alt+L', enabled: () => !!appDoc() && !placeTaken(), checked: shown, run: () => (shown() ? close() : open()) });
    PID.Commands.register('view.showAllLayers', { label: 'Show all layers', icon: 'eye', group: 'view', enabled: () => !!appDoc() && !allShown(appDoc()), run: () => showAll() });
    PID.bus.on('doc:change', onChange);
    PID.bus.on('doc:commit', onCommit);
    PID.bus.on('underlay:change', schedule);
    PID.bus.on('library:change', schedule); // a custom symbol of another category moves to another discipline layer
    PID.bus.on('doc:loaded', e => { if (e && (e.reason === 'open' || e.reason === 'new' || e.reason === 'import')) LL.active = null; schedule(); });
  }

  PID.Layers = { init, open, close, set, addLayer, removeLayer, showAll, tellHidden, RULES };
})(window.PID);
