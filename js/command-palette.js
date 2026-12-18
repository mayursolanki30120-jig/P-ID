/* P&ID Designer — command-palette.js: PID.CommandPalette
 * One searchable list of every command of every feature (drawing, sheets, process data, documents, data exchange,
 * simulation, 3D insight, AI tools …), with its menu group, shortcut and on/off state. Opens with Ctrl+K (or
 * Ctrl+Shift+P, or Help ▸ Command palette…). Type a few letters of any word ("dxf", "size lines", "hazop", "walk"),
 * move with ↑ / ↓, run with Enter. Recently used commands are listed first.
 * Reads PID.Commands only; it adds no document data. Recent commands: localStorage 'pid.cmdk'.
 * Public API: PID.CommandPalette = { open(query?), close(), isOpen(), entries(query) }
 */
(function (PID) {
  'use strict';
  if (!PID || !PID.Commands || !PID.UI) return;

  const UI = PID.UI;
  const C = PID.Commands;
  const KEY = 'pid.cmdk';
  const MAX_RECENT = 8;
  const GROUPS = {
    file: 'File', edit: 'Edit', tool: 'Drawing tools', view: 'View', insert: 'Insert', pipe: 'Pipe', history: 'Versions',
    tools: 'Tools', help: 'Help', docs: 'Documents', sim: 'Simulation', sheets: 'Sheets', process: 'Process',
    palette: 'Components', templates: 'Templates', ai: 'AI tools', exchange: 'Data exchange', underlay: 'Underlay',
    view3d: '3D', diff: 'Compare', proc: 'Process',
  };
  // menu-bar order, used to list commands when nothing is typed
  const ORDER = ['File', 'Edit', 'Drawing tools', 'View', 'Insert', 'Sheets', 'Tools', 'AI tools', 'Templates', 'Process',
    'Documents', 'Simulation', '3D', 'Versions', 'Compare', 'Pipe', 'Components', 'Data exchange', 'Underlay', 'Help'];
  // commands that only make sense from their own context (they need arguments or a selection inside a dialog)
  const SKIP = new Set(['edit.deselect', 'help.commandPalette']);

  const st = { handle: null, input: null, list: null, rows: [], active: 0 };

  function recent() {
    try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.filter(n => typeof n === 'string') : []; } catch (e) { return []; }
  }
  function remember(name) {
    try { localStorage.setItem(KEY, JSON.stringify([name].concat(recent().filter(n => n !== name)).slice(0, MAX_RECENT))); } catch (e) { /* storage unavailable */ }
  }

  const groupOf = c => {
    const g = c.group || String(c.name).split('.')[0];
    return GROUPS[g] || GROUPS[String(c.name).split('.')[0]] || (g.charAt(0).toUpperCase() + g.slice(1));
  };
  const labelOf = c => {
    if (c.name === 'edit.undo') return 'Undo';
    if (c.name === 'edit.redo') return 'Redo';
    return String(typeof c.label === 'function' ? c.label() : (c.label || c.name)).replace(/…$/, '');
  };

  /** Score a candidate against the query words: every word must match a word start or substring. Higher = better. */
  function score(text, words) {
    if (!words.length) return 1;
    const t = text.toLowerCase();
    let s = 0;
    for (const w of words) {
      const i = t.indexOf(w);
      if (i < 0) {
        // initials: "sal" -> "Size All Lines"
        const initials = t.split(/[^a-z0-9]+/).filter(Boolean).map(x => x[0]).join('');
        if (w.length > 1 && initials.indexOf(w) >= 0) { s += 3; continue; }
        return 0;
      }
      s += (i === 0 ? 12 : /[^a-z0-9]/.test(t[i - 1]) ? 8 : 2) + Math.min(w.length, 6);
    }
    return s;
  }

  /** Commands matching the query, best first; recent ones first when the query is empty. */
  function entries(query) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const rec = recent();
    const out = [];
    for (const c of C.all()) {
      if (!c || c.hidden || SKIP.has(c.name) || typeof c.run !== 'function') continue;
      const label = labelOf(c);
      const group = groupOf(c);
      const sc = score(`${label} ${group} ${c.name.replace(/[._]/g, ' ')}`, words);
      if (!sc) continue;
      const r = rec.indexOf(c.name);
      out.push({
        name: c.name, label, group, icon: c.icon || null,
        shortcut: c.shortcut && c.shortcut.length ? C.format(c.shortcut) : '',
        enabled: C.isEnabled(c.name), checked: !!c.checked && C.isChecked(c.name),
        recent: r >= 0, score: sc + (r >= 0 ? (words.length ? 4 : 100 - r) : 0),
      });
    }
    const rank = g => { const i = ORDER.indexOf(g); return i < 0 ? ORDER.length : i; };
    out.sort((a, b) => (b.enabled - a.enabled) || (b.score - a.score) || (rank(a.group) - rank(b.group)) || a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
    return out;
  }

  function render() {
    const list = st.list;
    if (!list) return;
    const q = st.input.value;
    st.rows = entries(q);
    list.textContent = '';
    if (!st.rows.length) {
      list.appendChild(UI.el('div', { class: 'cmdk-empty' }, `No command matches “${q.trim()}”.`));
      return;
    }
    let lastHead = null;
    st.rows.forEach((e, i) => {
      const head = !q.trim() ? (e.recent ? 'Recently used' : 'All commands') : null;
      if (head && head !== lastHead) { list.appendChild(UI.el('div', { class: 'cmdk-head' }, head)); lastHead = head; }
      const row = UI.el('div', {
        class: ['cmdk-row', e.enabled ? '' : 'disabled'], role: 'option', id: `cmdk-opt-${i}`,
        'aria-selected': String(i === st.active), 'aria-disabled': String(!e.enabled), dataset: { i: String(i) },
      },
      UI.el('span', { class: 'cmdk-ic', html: e.checked ? UI.icon('check', 14) : (e.icon && UI.hasIcon(e.icon) ? UI.icon(e.icon, 14) : '') }),
      UI.el('span', { class: 'cmdk-label' }, e.label),
      UI.el('span', { class: 'cmdk-group' }, e.group),
      e.shortcut ? UI.el('kbd', { class: 'kbd cmdk-kbd' }, e.shortcut) : null);
      row.addEventListener('mousemove', () => { if (st.active !== i) setActive(i, false); });
      row.addEventListener('click', () => runAt(i));
      list.appendChild(row);
    });
    setActive(Math.min(st.active, st.rows.length - 1), true);
  }

  function setActive(i, scroll) {
    if (!st.rows.length) return;
    st.active = Math.max(0, Math.min(st.rows.length - 1, i));
    st.list.querySelectorAll('.cmdk-row').forEach(r => r.setAttribute('aria-selected', String(+r.dataset.i === st.active)));
    st.input.setAttribute('aria-activedescendant', `cmdk-opt-${st.active}`);
    const el = st.list.querySelector(`#cmdk-opt-${st.active}`);
    if (scroll && el) el.scrollIntoView({ block: 'nearest' });
  }

  function runAt(i) {
    const e = st.rows[i];
    if (!e) return;
    if (!e.enabled) { UI.toast(`“${e.label}” is not available right now.`, { type: 'info', timeout: 2500 }); return; }
    remember(e.name);
    close();
    // after the palette has closed and focus is back on the sheet
    setTimeout(() => C.run(e.name), 0);
  }

  function onKey(ev) {
    if (ev.key === 'ArrowDown' || (ev.key === 'n' && ev.ctrlKey)) { ev.preventDefault(); setActive(st.active + 1, true); }
    else if (ev.key === 'ArrowUp' || (ev.key === 'p' && ev.ctrlKey)) { ev.preventDefault(); setActive(st.active - 1, true); }
    else if (ev.key === 'PageDown') { ev.preventDefault(); setActive(st.active + 8, true); }
    else if (ev.key === 'PageUp') { ev.preventDefault(); setActive(st.active - 8, true); }
    else if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); ev.stopPropagation(); runAt(st.active); }
  }

  function open(query) {
    if (st.handle) { st.input.focus(); return st.handle; }
    st.active = 0;
    st.input = UI.el('input', {
      class: 'input cmdk-input', type: 'search', placeholder: 'Type a command — e.g. “dxf”, “size lines”, “hazop”, “walk”…',
      'aria-label': 'Search commands', spellcheck: 'false', autocomplete: 'off', role: 'combobox', 'aria-expanded': 'true',
      'aria-controls': 'cmdk-list', autofocus: true,
    });
    st.list = UI.el('div', { class: 'cmdk-list', id: 'cmdk-list', role: 'listbox', 'aria-label': 'Commands' });
    const foot = UI.el('div', { class: 'cmdk-foot' },
      UI.el('span', null, UI.el('kbd', { class: 'kbd' }, '↑'), UI.el('kbd', { class: 'kbd' }, '↓'), ' move'),
      UI.el('span', null, UI.el('kbd', { class: 'kbd' }, 'Enter'), ' run'),
      UI.el('span', null, UI.el('kbd', { class: 'kbd' }, 'Esc'), ' close'),
      UI.el('span', { class: 'cmdk-count' }));
    st.input.addEventListener('input', () => { st.active = 0; render(); updateCount(foot); });
    st.input.addEventListener('keydown', onKey);
    st.handle = UI.modal({
      title: 'Command palette', width: 640, className: 'cmdk-modal',
      body: [UI.el('div', { class: 'cmdk-search', html: UI.icon('search', 16) }, st.input), st.list, foot],
      onClose: () => { st.handle = null; st.input = null; st.list = null; st.rows = []; },
    });
    if (query) st.input.value = String(query);
    render(); updateCount(foot);
    return st.handle;
  }
  function updateCount(foot) {
    const n = foot.querySelector('.cmdk-count');
    if (n) n.textContent = `${st.rows.length} command${st.rows.length === 1 ? '' : 's'}`;
  }
  function close() { if (st.handle) st.handle.close('done'); }

  C.register('help.commandPalette', {
    label: 'Command palette…', icon: 'search', group: 'help', shortcut: ['Ctrl+K', 'Ctrl+Shift+P'],
    run: () => { open(); },
  });

  PID.CommandPalette = { open, close, isOpen: () => !!st.handle, entries };
})(window.PID);
