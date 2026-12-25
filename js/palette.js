/* P&ID Designer — palette.js
 * The left-hand component palette: line types, recently used symbols, one collapsible section per symbol category
 * and the user's own components ("My Components", with the entry point to the Component Designer).
 * Tiles are click-to-place, draggable onto the sheet ('application/x-pid-symbol'), keyboard navigable (roving
 * tab index, arrow keys, Enter) and have context menus. Search shows a flat ranked result grid.
 * See ARCHITECTURE.md §9.
 */
(function (PID) {
  'use strict';

  const LS = { view: 'pid.palette.view', collapsed: 'pid.palette.collapsed', recent: 'pid.recent' };
  const RECENT_MAX = 10;
  const RECENT_BATCH_MAX = 5;      // larger additions (paste, import, templates) are not counted as "using" a symbol
  const MIME = 'application/x-pid-symbol';
  const THUMB = { grid: 44, list: 24 };
  const LT_PREVIEW = { grid: [38, 12], list: [56, 12] };
  const MY = 'My Components';
  const SEC_LINES = 'Lines';
  const SEC_RECENT = 'Recent';
  const HOVER_DELAY = 450;
  const LT_SHORT = { electromagnetic: 'EM / Sonic Signal', software: 'Software / Data Link', connection: 'Instrument Connection' };

  const esc = s => PID.escapeHTML(s);
  const icon = (name, size = 16) => PID.UI.icon(name, size);

  /* ---------------------------------------------- persistence ------------------------------------------------ */

  function lsGet(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage full or blocked */ }
  }

  /* ---------------------------------------------- state ------------------------------------------------------ */

  const P = {
    inited: false,
    root: null, head: null, body: null, input: null, clearBtn: null, countEl: null, foldBtn: null, viewBtns: {},
    view: 'grid',
    collapsed: {},
    recent: [],
    query: '',
    tool: 'select',
    lineType: 'process',
    placing: null,
    focusKey: null,
    renderTimer: null,
    hoverEl: null, hoverTimer: null, card: null, cardFor: null,
    dragEl: null,
  };
  const thumbCache = new Map(); // `${id}|${updatedAt}|${size}` -> svg string

  /* ---------------------------------------------- helpers ---------------------------------------------------- */

  const doc = () => (PID.app && PID.app.doc) || null;
  const editor = () => PID.Editor || null;

  function listed(def) {
    return def && !def.missing && def.hidden !== true && def.palette !== false;
  }

  function thumbFor(def, size) {
    const key = `${def.id}|${def.updatedAt || ''}|${size}`;
    let svg = thumbCache.get(key);
    if (svg === undefined) {
      try { svg = PID.Symbols.thumbnail(def, size, { padding: size >= 32 ? 3 : 1.5 }); } catch (e) {
        console.error(`[PID.Palette] thumbnail for "${def.id}" failed:`, e);
        svg = '';
      }
      if (thumbCache.size > 2000) thumbCache.clear();
      thumbCache.set(key, svg);
    }
    return svg;
  }

  function purgeThumbs(id) {
    if (!id) { thumbCache.clear(); return; }
    const prefix = id + '|';
    for (const k of Array.from(thumbCache.keys())) if (k.startsWith(prefix)) thumbCache.delete(k);
  }

  function slug(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'component';
  }

  function toast(msg, type = 'info', opts = {}) {
    if (PID.UI && PID.UI.toast) PID.UI.toast(msg, Object.assign({ type }, opts));
  }

  function usageCount(id) {
    const d = doc();
    if (!d) return 0;
    let n = 0;
    for (const it of d.items) if (it.type === 'component' && it.symbol === id) n++;
    return n;
  }

  function registerIcons() {
    const UI = PID.UI;
    // collapse all / expand all: a box with minus / plus (VS Code style)
    if (!UI.hasIcon('fold')) UI.registerIcon('fold', '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8.5 12h7"/>');
    if (!UI.hasIcon('unfold')) UI.registerIcon('unfold', '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8.5 12h7M12 8.5v7"/>');
  }

  /* ---------------------------------------------- skeleton --------------------------------------------------- */

  function buildSkeleton() {
    const UI = PID.UI, el = UI.el;
    P.root.innerHTML = '';
    P.root.classList.add('pal', `pal-view-${P.view}`);

    P.countEl = el('span', { class: 'badge pal-count', title: 'Symbols in the library' });
    const newBtn = el('button', {
      class: 'icon-btn sm', type: 'button', 'aria-label': 'New component', 'data-tip': 'New component…',
      'data-tip-pos': 'bottom', html: icon('plus', 15), onClick: () => openDesigner(null, 'new'),
    });
    P.viewBtns.grid = el('button', {
      class: 'icon-btn sm', type: 'button', 'aria-label': 'Grid view', 'data-tip': 'Grid view', 'data-tip-pos': 'bottom',
      html: icon('grid', 15), onClick: () => setView('grid'),
    });
    P.viewBtns.list = el('button', {
      class: 'icon-btn sm', type: 'button', 'aria-label': 'List view', 'data-tip': 'List view', 'data-tip-pos': 'bottom',
      html: icon('list', 15), onClick: () => setView('list'),
    });
    P.foldBtn = el('button', {
      class: 'icon-btn sm', type: 'button', 'data-tip-pos': 'bottom-left',
      onClick: () => (allCollapsed() ? expandAll() : collapseAll()),
    });

    P.input = el('input', {
      class: 'input pal-search-input', type: 'search', placeholder: 'Search components', spellcheck: 'false',
      autocomplete: 'off', 'aria-label': 'Search components', 'aria-controls': 'pal-body',
    });
    P.clearBtn = el('button', {
      class: 'pal-search-clear', type: 'button', 'aria-label': 'Clear search', title: 'Clear search (Esc)', hidden: true,
      html: icon('x', 13), onClick: () => { setFilter(''); P.input.focus(); },
    });
    const hint = el('kbd', { class: 'pal-search-kbd', 'aria-hidden': 'true', title: 'Press / to search' }, '/');

    P.head = el('div', { class: 'pal-head' },
      el('div', { class: 'pal-titlebar' },
        el('span', { class: 'pal-title' }, 'Components'), P.countEl, el('span', { class: 'spacer' }),
        newBtn,
        el('div', { class: 'pal-viewseg', role: 'group', 'aria-label': 'Palette view' }, P.viewBtns.grid, P.viewBtns.list),
        P.foldBtn),
      el('div', { class: 'pal-search' },
        el('span', { class: 'pal-search-icon', html: icon('search', 14) }), P.input, P.clearBtn, hint));
    P.body = el('div', { class: 'pal-body', id: 'pal-body', role: 'region', 'aria-label': 'Component library' });
    P.root.appendChild(P.head);
    P.root.appendChild(P.body);

    P.input.addEventListener('input', () => {
      P.query = P.input.value.trim();
      P.clearBtn.hidden = !P.input.value;
      render();
    });
    P.input.addEventListener('keydown', onSearchKey);

    P.body.addEventListener('click', onClick);
    P.body.addEventListener('contextmenu', onContextMenu);
    P.body.addEventListener('keydown', onKeyDown);
    P.body.addEventListener('focusin', onFocusIn);
    P.body.addEventListener('dragstart', onDragStart);
    P.body.addEventListener('dragend', onDragEnd);
    P.body.addEventListener('mouseover', onOver);
    P.body.addEventListener('mouseleave', () => { P.hoverEl = null; clearTimeout(P.hoverTimer); hideCard(); });
    P.body.addEventListener('mousedown', () => { clearTimeout(P.hoverTimer); hideCard(); });
    P.body.addEventListener('scroll', () => { clearTimeout(P.hoverTimer); hideCard(); }, { passive: true });
    updateHeader();
  }

  function updateHeader() {
    for (const k in P.viewBtns) {
      const on = P.view === k;
      P.viewBtns[k].classList.toggle('active', on);
      P.viewBtns[k].setAttribute('aria-pressed', String(on));
    }
    P.root.classList.toggle('pal-view-grid', P.view === 'grid');
    P.root.classList.toggle('pal-view-list', P.view === 'list');
    const folded = allCollapsed();
    P.foldBtn.innerHTML = icon(folded ? 'unfold' : 'fold', 15);
    P.foldBtn.setAttribute('aria-label', folded ? 'Expand all sections' : 'Collapse all sections');
    P.foldBtn.setAttribute('data-tip', folded ? 'Expand all' : 'Collapse all');
    P.foldBtn.disabled = !!P.query;
  }

  /* ---------------------------------------------- rendering -------------------------------------------------- */

  function tileHTML(def, ctx) {
    const size = THUMB[P.view];
    const cls = ['pal-tile'];
    if (def.custom) cls.push('custom');
    if (P.placing === def.id) cls.push('placing');
    const meta = P.view === 'list'
      ? (ctx === 'search' ? `<span class="pal-meta">${esc(def.category)}</span>`
        : (def.tagPrefix ? `<span class="pal-meta mono">${esc(def.tagPrefix)}</span>` : ''))
      : '';
    return `<div class="${cls.join(' ')}" role="button" tabindex="-1" draggable="true" data-sym="${esc(def.id)}" ` +
      `data-key="${esc(ctx + ':' + def.id)}" aria-label="${esc(def.name)}">` +
      `<span class="pal-thumb">${thumbFor(def, size)}</span><span class="pal-name">${esc(def.name)}</span>${meta}</div>`;
  }

  function gridHTML(defs, ctx, extra = '') {
    return `<div class="pal-grid">${defs.map(d => tileHTML(d, ctx)).join('')}${extra}</div>`;
  }

  function lineTypeHTML(key) {
    const lt = PID.LineTypes[key];
    const active = P.tool === 'pipe' && P.lineType === key;
    const [w, h] = LT_PREVIEW[P.view];
    // the two-column grid has room for ~2 short lines: use compact names there (full name in aria-label + hover card)
    const grid = P.view === 'grid';
    const name = (grid && LT_SHORT[key]) || lt.name;
    const nameHTML = grid ? esc(name).replace(/\//g, '/<wbr>') : esc(name); // <wbr> breaks even under nowrap
    return `<div class="pal-lt${active ? ' active' : ''}" role="button" tabindex="-1" data-lt="${esc(key)}" ` +
      `data-key="lt:${esc(key)}" aria-pressed="${active}" aria-label="${esc(lt.name)} line">` +
      `<span class="pal-lt-prev">${PID.LineTypes.preview(key, w, h)}</span><span class="pal-lt-name">${nameHTML}</span></div>`;
  }

  function sectionHTML(key, title, count, inner, opts = {}) {
    const collapsed = !P.query && !!P.collapsed[key];
    return `<section class="pal-sec${collapsed ? ' collapsed' : ''}${opts.cls ? ' ' + opts.cls : ''}" data-sec="${esc(key)}">` +
      `<div class="pal-sec-head"><button type="button" class="pal-sec-toggle" data-toggle="${esc(key)}" aria-expanded="${!collapsed}">` +
      `<span class="pal-chev">${icon('chevron-down', 13)}</span><span class="pal-sec-title">${esc(title)}</span>` +
      (count !== null && count !== undefined ? `<span class="pal-sec-count">${count}</span>` : '') +
      `</button>${opts.actions || ''}</div><div class="pal-sec-body">${inner}</div></section>`;
  }

  function recentDefs() {
    return P.recent.map(id => PID.Symbols.get(id)).filter(listed);
  }

  function recentSectionHTML() {
    const defs = recentDefs();
    if (!defs.length) return '';
    const actions = `<div class="pal-sec-actions"><button type="button" class="icon-btn sm" data-action="clear-recent" ` +
      `aria-label="Clear recent" title="Clear recently used">${icon('x', 13)}</button></div>`;
    return sectionHTML(SEC_RECENT, 'Recent', null, gridHTML(defs, 'recent'), { actions, cls: 'pal-sec-recent' });
  }

  function myComponentsHTML() {
    const defs = PID.Symbols.customAll().filter(listed).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const newTile = `<div class="pal-tile pal-new" role="button" tabindex="-1" data-action="new" data-key="new" ` +
      `aria-label="New component"><span class="pal-thumb pal-new-thumb">${icon('plus', 20)}</span>` +
      `<span class="pal-name">New component</span></div>`;
    const actions = `<div class="pal-sec-actions">` +
      `<button type="button" class="icon-btn sm" data-action="new" aria-label="New component" title="New component…">${icon('plus', 14)}</button>` +
      `<button type="button" class="icon-btn sm" data-action="library-menu" aria-label="Library actions" title="Library…">${icon('more', 14)}</button></div>`;
    const hint = defs.length ? '' : `<div class="pal-hint">Draw your own symbols in the Component Designer — they appear here and are saved in your library.</div>`;
    return sectionHTML(MY, MY, defs.length, gridHTML(defs, 'my', newTile) + hint, { actions, cls: 'pal-sec-my' });
  }

  function categoryGroups() {
    const groups = PID.Symbols.byCategory().map(g => ({ name: g.name, symbols: g.symbols.filter(listed) }));
    const out = groups.filter(g => g.name !== MY && g.symbols.length);
    // 'My Components' is always present, at its place in the standard category order
    const order = PID.Symbols.CATEGORIES;
    const myIdx = order.indexOf(MY);
    let at = out.length;
    for (let i = 0; i < out.length; i++) {
      const ci = order.indexOf(out[i].name);
      if (ci < 0 || ci > myIdx) { at = i; break; }
    }
    out.splice(at, 0, { name: MY, symbols: null });
    return out;
  }

  function sectionsHTML() {
    let html = sectionHTML(SEC_LINES, 'Lines', PID.LineTypes.order.length,
      `<div class="pal-lines">${PID.LineTypes.order.map(lineTypeHTML).join('')}</div>`, { cls: 'pal-sec-lines' });
    html += recentSectionHTML();
    if (PID.Templates && PID.Templates.paletteSection) { try { html += PID.Templates.paletteSection({ sectionHTML, view: P.view }) || ''; } catch (e) { console.error('[PID.Palette] templates:', e); } } // js/ai/templates.js
    for (const g of categoryGroups()) {
      if (g.name === MY) html += myComponentsHTML();
      else html += sectionHTML(g.name, g.name, g.symbols.length, gridHTML(g.symbols, 'cat'));
    }
    return html;
  }

  function matchingLineTypes(q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return PID.LineTypes.order.filter(k => {
      const lt = PID.LineTypes[k];
      const hay = `${k} ${lt.name} ${lt.group} line`.toLowerCase();
      return words.every(w => hay.includes(w));
    });
  }

  function searchHTML(q) {
    const defs = PID.Symbols.search(q).filter(listed);
    const lts = matchingLineTypes(q);
    P.resultCount = defs.length;
    let tpl = '';  // js/ai/templates.js: matching control templates
    if (PID.Templates && PID.Templates.searchSection) { try { tpl = PID.Templates.searchSection(q) || ''; } catch (e) { tpl = ''; } }
    if (!defs.length && !lts.length && !tpl) {
      return `<div class="empty-state pal-empty">${icon('search', 26)}<div class="empty-title">No results</div>` +
        `<div>Nothing matches “${esc(q)}”.<br>Try a name, a tag prefix such as <span class="mono">PSV</span>, or a category.</div>` +
        `<button type="button" class="btn btn-sm" data-action="clear-search">Clear search</button></div>`;
    }
    let html = '<div class="pal-results">';
    if (lts.length) html += `<div class="pal-res-head">Lines <span class="pal-sec-count">${lts.length}</span></div><div class="pal-lines">${lts.map(lineTypeHTML).join('')}</div>`;
    if (defs.length) html += `<div class="pal-res-head">Components <span class="pal-sec-count">${defs.length}</span></div>${gridHTML(defs, 'search')}`;
    html += tpl;
    return html + '</div>';
  }

  /** Full re-render of the palette body (keeps scroll position and keyboard focus). */
  function render() {
    if (!P.root) return;
    clearTimeout(P.renderTimer); P.renderTimer = null;
    hideCard();
    const ae = document.activeElement;
    const focusKey = ae && P.body.contains(ae) && ae.dataset ? ae.dataset.key : null;
    const searching = !!P.query;
    const wasSearching = !!P.lastWasSearch;
    const scroll = P.body.scrollTop;
    if (searching && !wasSearching) P.savedScroll = scroll; // restored when the search is cleared
    P.resultCount = null;
    let html;
    try { html = searching ? searchHTML(P.query) : sectionsHTML(); } catch (e) {
      console.error('[PID.Palette] render failed:', e);
      html = `<div class="empty-state">${icon('alert', 24)}<div>The component library could not be displayed.</div></div>`;
    }
    P.body.innerHTML = html;
    P.body.classList.toggle('searching', searching);
    if (searching) P.body.scrollTop = 0;
    else P.body.scrollTop = wasSearching ? (P.savedScroll || 0) : scroll;
    P.lastWasSearch = searching;
    const total = PID.Symbols.all().filter(listed).length;
    P.countEl.textContent = searching ? String(P.resultCount || 0) : String(total);
    P.countEl.classList.toggle('badge-accent', searching);
    P.countEl.title = searching ? `${P.resultCount || 0} of ${total} symbols match` : `${total} symbols in the library`;
    updateHeader();
    roving(focusKey, !!focusKey);
  }

  function scheduleRender(ms = 30) {
    clearTimeout(P.renderTimer);
    P.renderTimer = setTimeout(render, ms);
  }

  /** Replace only the 'Recent' section (after a placement) without disturbing the rest of the palette. */
  function renderRecent() {
    if (!P.body || P.query) return;
    const old = P.body.querySelector(`section[data-sec="${SEC_RECENT}"]`);
    const html = recentSectionHTML();
    if (!old && !html) return;
    if (old && !html) { old.remove(); return; }
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const sec = tmp.firstElementChild;
    if (old) old.replaceWith(sec);
    else {
      const lines = P.body.querySelector(`section[data-sec="${SEC_LINES}"]`);
      if (lines) lines.after(sec); else P.body.prepend(sec);
    }
    roving(P.focusKey, false);
  }

  /** Mark the active line type / the symbol being placed without re-rendering. */
  function markActive() {
    if (!P.body) return;
    P.body.querySelectorAll('.pal-lt').forEach(n => {
      const on = P.tool === 'pipe' && n.dataset.lt === P.lineType;
      n.classList.toggle('active', on);
      n.setAttribute('aria-pressed', String(on));
    });
    P.body.querySelectorAll('.pal-tile[data-sym]').forEach(n => n.classList.toggle('placing', !!P.placing && n.dataset.sym === P.placing));
  }

  /* ---------------------------------------------- roving focus ----------------------------------------------- */

  function focusables() {
    return Array.from(P.body.querySelectorAll('.pal-tile, .pal-lt')).filter(n => n.offsetParent !== null);
  }

  function roving(key, focus) {
    const items = focusables();
    let target = key ? items.find(n => n.dataset.key === key) : null;
    if (!target && P.focusKey) target = items.find(n => n.dataset.key === P.focusKey);
    if (!target) target = items[0] || null;
    P.body.querySelectorAll('[tabindex="0"]').forEach(n => { if (n !== target) n.setAttribute('tabindex', '-1'); });
    if (target) {
      target.setAttribute('tabindex', '0');
      if (focus) { try { target.focus({ preventScroll: false }); } catch (e) { target.focus(); } }
    }
  }

  function focusItem(n) {
    if (!n) return;
    P.focusKey = n.dataset.key;
    roving(P.focusKey, true);
    n.scrollIntoView({ block: 'nearest' });
  }

  function onFocusIn(e) {
    const n = e.target.closest('.pal-tile, .pal-lt');
    if (!n) return;
    if (P.focusKey !== n.dataset.key) {
      P.focusKey = n.dataset.key;
      P.body.querySelectorAll('[tabindex="0"]').forEach(x => { if (x !== n) x.setAttribute('tabindex', '-1'); });
      n.setAttribute('tabindex', '0');
    }
  }

  /** Next item in a direction, using the on-screen layout (works across sections and view modes). */
  function neighbour(cur, dir) {
    const items = focusables();
    const i = items.indexOf(cur);
    if (i < 0) return items[0] || null;
    if (dir === 'left') return items[i - 1] || null;
    if (dir === 'right') return items[i + 1] || null;
    if (dir === 'home') return items[0] || null;
    if (dir === 'end') return items[items.length - 1] || null;
    const r = cur.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const down = dir === 'down';
    let rowTop = null, best = null, bestDx = Infinity;
    const ordered = down ? items.slice(i + 1) : items.slice(0, i).reverse();
    for (const n of ordered) {
      const b = n.getBoundingClientRect();
      const beyond = down ? b.top >= r.bottom - 2 : b.bottom <= r.top + 2;
      if (!beyond) continue;
      if (rowTop === null) rowTop = b.top;
      if (Math.abs(b.top - rowTop) > 2) break; // only the nearest row
      const dx = Math.abs(b.left + b.width / 2 - cx);
      if (dx < bestDx) { bestDx = dx; best = n; }
    }
    return best;
  }

  /* ---------------------------------------------- interactions ----------------------------------------------- */

  function place(id, opts) {
    const def = PID.Symbols.get(id);
    if (!def) { toast('That symbol is no longer in the library.', 'warn'); return; }
    const ed = editor();
    if (ed && typeof ed.startPlacing === 'function') {
      try { ed.startPlacing(id, opts); } catch (e) { console.error('[PID.Palette] startPlacing failed:', e); }
    } else {
      toast('The drawing editor is not ready.', 'warn');
    }
  }

  /** Drop a symbol in the middle of the visible canvas (keyboard alternative to dragging). */
  function placeAtCentre(id) {
    const ed = editor();
    const wrap = document.getElementById('canvas-wrap');
    if (!ed || typeof ed.dropSymbol !== 'function' || !wrap) { place(id); return; }
    const r = wrap.getBoundingClientRect();
    try { ed.dropSymbol(id, r.left + r.width / 2, r.top + r.height / 2); } catch (e) { console.error('[PID.Palette] dropSymbol failed:', e); }
  }

  function pickLineType(type) {
    if (!PID.LineTypes[type]) return;
    P.lineType = type;
    const ed = editor();
    if (ed && typeof ed.setTool === 'function') {
      try { ed.setTool('pipe', { lineType: type }); } catch (e) { console.error('[PID.Palette] setTool failed:', e); }
    } else {
      P.tool = 'pipe';
    }
    PID.bus.emit('linetype:change', type);
    markActive();
  }

  function setDefaultLineType(type) {
    const d = doc();
    if (!d || !PID.LineTypes[type]) return;
    d.setSettings({ defaultLineType: type });
    d.commit('Default line type');
    toast(`Default line type: ${PID.LineTypes[type].name}`, 'success');
  }

  function toggleSection(key) {
    const sec = P.body.querySelector(`section[data-sec="${CSS.escape(key)}"]`);
    const collapsed = !P.collapsed[key];
    setCollapsed(key, collapsed);
    if (sec) {
      sec.classList.toggle('collapsed', collapsed);
      const btn = sec.querySelector('.pal-sec-toggle');
      if (btn) btn.setAttribute('aria-expanded', String(!collapsed));
    }
    updateHeader();
  }

  function setCollapsed(key, collapsed) {
    if (collapsed) P.collapsed[key] = true; else delete P.collapsed[key];
    lsSet(LS.collapsed, P.collapsed);
  }

  function sectionKeys() {
    return Array.from(P.body.querySelectorAll('section[data-sec]')).map(s => s.dataset.sec);
  }
  function allCollapsed() {
    if (!P.body || P.query) return false;
    const keys = sectionKeys();
    return keys.length > 0 && keys.every(k => P.collapsed[k]);
  }
  function collapseAll() {
    if (P.query) return;
    sectionKeys().forEach(k => { P.collapsed[k] = true; });
    lsSet(LS.collapsed, P.collapsed);
    render();
  }
  function expandAll() {
    P.collapsed = {};
    lsSet(LS.collapsed, P.collapsed);
    render();
  }

  function setView(mode) {
    mode = mode === 'list' ? 'list' : 'grid';
    if (mode === P.view) return;
    P.view = mode;
    lsSet(LS.view, mode);
    render();
  }

  function setFilter(q) {
    q = String(q || '');
    if (P.input && P.input.value !== q) P.input.value = q;
    if (P.clearBtn) P.clearBtn.hidden = !q;
    P.query = q.trim();
    render();
  }

  function focusSearch() {
    if (!P.input) return;
    const app = document.getElementById('app');
    if (app && app.classList.contains('left-collapsed')) {
      if (!(PID.Commands.has('view.togglePalette') && PID.Commands.run('view.togglePalette'))) app.classList.remove('left-collapsed');
    }
    try { P.input.focus({ preventScroll: true }); } catch (e) { P.input.focus(); }
    P.input.select();
  }

  function runAction(action, anchor, ev) {
    switch (action) {
      case 'new': openDesigner(null, 'new'); break;
      case 'clear-recent': clearRecent(); break;
      case 'clear-search': setFilter(''); P.input.focus(); break;
      case 'library-menu': {
        const r = anchor.getBoundingClientRect();
        PID.UI.contextMenu(r.left, r.bottom + 2, [
          { label: 'New component…', icon: 'plus', onClick: () => openDesigner(null, 'new') },
          '-',
          { command: 'tools.libraryImport', label: 'Import library…', icon: 'upload' },
          { command: 'tools.libraryExport', label: 'Export library…', icon: 'download' },
        ]);
        break;
      }
      default: break;
    }
    if (ev) ev.preventDefault();
  }

  function onClick(e) {
    const tog = e.target.closest('[data-toggle]');
    if (tog) { toggleSection(tog.dataset.toggle); return; }
    const act = e.target.closest('[data-action]');
    if (act) { runAction(act.dataset.action, act, e); return; }
    const lt = e.target.closest('.pal-lt');
    if (lt) { pickLineType(lt.dataset.lt); return; }
    const t = e.target.closest('.pal-tile[data-sym]');
    if (t) place(t.dataset.sym);
  }

  function onSearchKey(e) {
    if (e.key === 'Escape') {
      if (P.input.value) setFilter('');
      else P.input.blur();
      e.preventDefault(); e.stopPropagation();
    } else if (e.key === 'ArrowDown') {
      const first = focusables()[0];
      if (first) { e.preventDefault(); focusItem(first); }
    } else if (e.key === 'Enter') {
      if (!P.query) return;
      const first = P.body.querySelector('.pal-tile[data-sym]');
      e.preventDefault();
      if (first) place(first.dataset.sym);
      else { const lt = P.body.querySelector('.pal-lt'); if (lt) pickLineType(lt.dataset.lt); }
    }
  }

  function onKeyDown(e) {
    const n = e.target.closest('.pal-tile, .pal-lt');
    if (!n || e.target !== n) return;
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft': if (mod) return; focusItem(neighbour(n, 'left')); break;
      case 'ArrowRight': if (mod) return; focusItem(neighbour(n, 'right')); break;
      case 'ArrowDown': if (mod) return; focusItem(neighbour(n, 'down')); break;
      case 'ArrowUp': {
        if (mod) return;
        const up = neighbour(n, 'up');
        if (up) focusItem(up); else focusSearch();
        break;
      }
      case 'Home': focusItem(neighbour(n, 'home')); break;
      case 'End': focusItem(neighbour(n, 'end')); break;
      case 'Enter': case ' ':
        if (mod) return;
        if (n.dataset.action) runAction(n.dataset.action, n, null);
        else if (n.dataset.lt) pickLineType(n.dataset.lt);
        else if (n.dataset.sym) { if (e.shiftKey) placeAtCentre(n.dataset.sym); else place(n.dataset.sym); }
        break;
      case 'ContextMenu': openMenuFor(n); break;
      case 'F10': if (!e.shiftKey) return; openMenuFor(n); break;
      case 'Delete': {
        const def = n.dataset.sym && PID.Symbols.get(n.dataset.sym);
        if (def && def.custom) deleteCustom(def); else return;
        break;
      }
      default:
        // type-ahead: printable characters start a search
        if (!mod && e.key && e.key.length === 1 && e.key !== ' ') {
          focusSearch();
          setFilter(e.key === '/' ? '' : e.key);
          break;
        }
        handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }

  function openMenuFor(n) {
    const r = n.getBoundingClientRect();
    showContextMenu(n, r.left + Math.min(24, r.width / 2), r.top + r.height / 2);
  }

  function onContextMenu(e) {
    const n = e.target.closest('.pal-tile, .pal-lt, .pal-sec-head');
    if (!n) return;
    e.preventDefault();
    showContextMenu(n, e.clientX, e.clientY);
  }

  function showContextMenu(n, x, y) {
    hideCard();
    let items = null;
    if (n.classList.contains('pal-sec-head')) {
      items = [
        { label: 'Collapse all', icon: 'fold', onClick: collapseAll },
        { label: 'Expand all', icon: 'unfold', onClick: expandAll },
      ];
    } else if (n.dataset.lt) {
      const type = n.dataset.lt;
      const d = doc();
      items = [
        { label: `Draw ${PID.LineTypes[type].name} line`, icon: 'pipe', onClick: () => pickLineType(type) },
        {
          label: 'Set as default line type', icon: 'check', disabled: !d,
          checked: !!(d && d.settings.defaultLineType === type) || undefined, onClick: () => setDefaultLineType(type),
        },
      ];
    } else if (n.dataset.action === 'new') {
      items = [{ label: 'New component…', icon: 'plus', onClick: () => openDesigner(null, 'new') }];
    } else if (n.dataset.sym) {
      const def = PID.Symbols.get(n.dataset.sym);
      if (!def) return;
      const ed = editor();
      const inRecent = n.dataset.key && n.dataset.key.startsWith('recent:');
      items = [
        { type: 'header', label: def.name },
        { label: 'Place', icon: 'plus', shortcut: 'Enter', onClick: () => place(def.id) },
        PID.Properties && PID.Properties.hasDefaultHeaders && PID.Properties.hasDefaultHeaders(def)
          ? { label: 'Place without headers', icon: 'plus', onClick: () => place(def.id, { plain: true }) } : null,
        { label: 'Place at view centre', icon: 'crosshair', disabled: !(ed && ed.dropSymbol), onClick: () => placeAtCentre(def.id) },
        '-',
      ].filter(Boolean);
      if (def.custom) {
        items.push(
          { label: 'Edit in Designer…', icon: 'edit', onClick: () => openDesigner(def, 'edit') },
          { label: 'Duplicate…', icon: 'duplicate', onClick: () => openDesigner(def, 'copy') },
          { label: 'Export JSON', icon: 'download', onClick: () => exportSymbol(def) },
          '-',
          { label: 'Delete…', icon: 'trash', danger: true, shortcut: 'Del', onClick: () => deleteCustom(def) });
      } else {
        items.push({ label: 'Customize a copy in Designer…', icon: 'pen-tool', onClick: () => openDesigner(def, 'copy') });
      }
      if (inRecent) items.push('-', { label: 'Remove from recent', icon: 'x', onClick: () => removeRecent(def.id) });
    }
    if (items) PID.UI.contextMenu(x, y, items, { focusFirst: true });
  }

  /* ---------------------------------------------- drag & drop ------------------------------------------------ */

  function onDragStart(e) {
    const t = e.target.closest && e.target.closest('.pal-tile[data-sym]');
    if (!t || !e.dataTransfer) return;
    clearTimeout(P.hoverTimer); hideCard();
    const id = t.dataset.sym;
    const def = PID.Symbols.get(id);
    if (!def) { e.preventDefault(); return; }
    const dt = e.dataTransfer;
    dt.effectAllowed = 'copy';
    dt.setData(MIME, id);
    dt.setData('text/plain', 'pid-symbol:' + id);
    try {
      const img = dragImage(def);
      if (img && typeof dt.setDragImage === 'function') {
        dt.setDragImage(img.el, img.size / 2, img.size / 2);
        setTimeout(() => img.el.remove(), 0);
      } else if (img) img.el.remove();
    } catch (err) { /* the default drag image is fine */ }
    t.classList.add('dragging');
    P.dragEl = t;
  }

  function onDragEnd() {
    if (P.dragEl) P.dragEl.classList.remove('dragging');
    P.dragEl = null;
  }

  /** Off-screen element showing the symbol roughly at the editor's zoom, used as the drag image. */
  function dragImage(def) {
    const ed = editor();
    const zoom = ed && ed.view && +ed.view.zoom > 0 ? +ed.view.zoom : 1;
    const size = Math.round(PID.clamp(Math.max(def.w, def.h) * zoom + 8, 36, 160));
    const holder = PID.UI.el('div', { class: 'pal-drag-image', style: { width: size + 'px', height: size + 'px' } });
    holder.innerHTML = PID.Symbols.thumbnail(def, size, { padding: 4 });
    document.body.appendChild(holder);
    return { el: holder, size };
  }

  /* ---------------------------------------------- hover card ------------------------------------------------- */

  function onOver(e) {
    const t = e.target.closest('.pal-tile[data-sym], .pal-lt');
    if (t === P.hoverEl) return;
    P.hoverEl = t;
    clearTimeout(P.hoverTimer);
    if (!t) { hideCard(); return; }
    if (P.dragEl) return;
    P.hoverTimer = setTimeout(() => showCard(t), P.card && !P.card.hidden ? 40 : HOVER_DELAY);
  }

  function ensureCard() {
    if (P.card) return P.card;
    P.card = PID.UI.el('div', { class: 'pal-card', role: 'tooltip', hidden: true });
    document.body.appendChild(P.card);
    return P.card;
  }

  function showCard(t) {
    if (!t || !t.isConnected || P.dragEl) return;
    const card = ensureCard();
    let html = '';
    if (t.dataset.lt) {
      const lt = PID.LineTypes[t.dataset.lt];
      if (!lt) return;
      html = `<div class="pal-card-lt">${PID.LineTypes.preview(t.dataset.lt, 196, 22)}</div>` +
        `<div class="pal-card-body"><div class="pal-card-name">${esc(lt.name)}</div>` +
        `<div class="pal-card-meta">${lt.group === 'signal' ? 'Signal line' : 'Process line'} · width ${PID.fmt(lt.width, 2)}</div>` +
        `<div class="pal-card-hint">Click to draw this line type</div></div>`;
      card.classList.add('is-line');
    } else {
      const def = PID.Symbols.get(t.dataset.sym);
      if (!def) return;
      const flags = [];
      if (def.custom) flags.push('<span class="badge badge-accent">Custom</span>');
      if (def.equipment) flags.push('<span class="badge">Equipment</span>');
      if (def.instrument) flags.push('<span class="badge">Instrument</span>');
      if (def.inline) flags.push('<span class="badge">In-line</span>');
      const ports = (def.ports || []).length;
      const meta = [esc(def.category)];
      if (def.tagPrefix) meta.push(`tag <span class="mono">${esc(def.tagPrefix)}-###</span>`);
      meta.push(`${ports} port${ports === 1 ? '' : 's'}`);
      const desc = def.description ? `<div class="pal-card-desc">${esc(def.description)}</div>` : '';
      html = `<div class="pal-card-thumb">${thumbFor(def, 76)}</div><div class="pal-card-body">` +
        `<div class="pal-card-name">${esc(def.name)}</div><div class="pal-card-meta">${meta.join(' · ')}</div>` +
        (flags.length ? `<div class="pal-card-flags">${flags.join('')}</div>` : '') + desc +
        `<div class="pal-card-hint">Click to place · drag onto the sheet</div></div>`;
      card.classList.remove('is-line');
    }
    card.innerHTML = html;
    card.hidden = false;
    const r = t.getBoundingClientRect();
    const panel = document.getElementById('left-panel');
    const pr = panel ? panel.getBoundingClientRect() : P.root.getBoundingClientRect();
    const cw = card.offsetWidth, ch = card.offsetHeight;
    let x = pr.right + 8;
    if (x + cw > window.innerWidth - 8) x = Math.max(8, r.left - cw - 8);
    const y = PID.clamp(r.top + r.height / 2 - ch / 2, 8, Math.max(8, window.innerHeight - ch - 8));
    card.style.left = Math.round(x) + 'px';
    card.style.top = Math.round(y) + 'px';
    P.cardFor = t;
  }

  function hideCard() {
    if (P.card) P.card.hidden = true;
    P.cardFor = null;
  }

  /* ---------------------------------------------- recent ----------------------------------------------------- */

  function saveRecent() { lsSet(LS.recent, P.recent); }

  function addRecent(ids) {
    const list = (Array.isArray(ids) ? ids : [ids]).filter(id => typeof id === 'string' && id);
    if (!list.length) return;
    const next = P.recent.slice();
    for (const id of list) {
      const i = next.indexOf(id);
      if (i >= 0) next.splice(i, 1);
      next.unshift(id);
    }
    const trimmed = next.slice(0, RECENT_MAX);
    if (trimmed.join('|') === P.recent.join('|')) return;
    P.recent = trimmed;
    saveRecent();
    renderRecent();
  }

  function removeRecent(id) {
    const i = P.recent.indexOf(id);
    if (i < 0) return;
    P.recent.splice(i, 1);
    saveRecent();
    renderRecent();
  }

  function clearRecent() {
    P.recent = [];
    saveRecent();
    renderRecent();
  }

  function onDocChange(e) {
    if (!e || e.kind !== 'add' || !Array.isArray(e.ids)) return;
    const d = doc();
    if (!d) return;
    const syms = [];
    for (const id of e.ids) {
      const it = d.get(id);
      if (it && it.type === 'component' && it.symbol) syms.push(it.symbol);
    }
    if (!syms.length || syms.length > RECENT_BATCH_MAX) return;
    addRecent(syms.reverse()); // the last placed ends up first
  }

  /* ---------------------------------------------- tool / library events -------------------------------------- */

  function onTool(e) {
    const name = typeof e === 'string' ? e : (e && e.name);
    const opts = (e && typeof e === 'object' && e.opts) || {};
    P.tool = name || 'select';
    if (P.tool === 'pipe' && opts.lineType && PID.LineTypes[opts.lineType]) P.lineType = opts.lineType;
    P.placing = P.tool === 'place' ? (opts.symbol || opts.symbolId || opts.id || null) : null;
    markActive();
  }

  function onLineType(type) {
    if (type && typeof type === 'object') type = type.type || type.lineType;
    if (!PID.LineTypes[type]) return;
    P.lineType = type;
    markActive();
  }

  function onLibrary(e) {
    // A removed symbol stays in the stored recent list (it may come back via undo); unregistered ids are not shown.
    purgeThumbs(e && e.id);
    scheduleRender();
  }

  /** Scroll a symbol tile into view and flash it (e.g. a component just made in the Designer). */
  function reveal(id) {
    if (!P.body || !id) return;
    if (P.query) setFilter('');
    const key = PID.Symbols.get(id) && PID.Symbols.get(id).custom ? MY : null;
    if (key && P.collapsed[key]) { setCollapsed(key, false); render(); }
    if (P.renderTimer) render();
    const t = P.body.querySelector(`.pal-tile[data-key="my:${CSS.escape(id)}"]`) ||
      P.body.querySelector(`.pal-tile[data-sym="${CSS.escape(id)}"]`);
    if (!t) return;
    t.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    t.classList.remove('flash');
    void t.offsetWidth; // restart the animation
    t.classList.add('flash');
    setTimeout(() => t.classList.remove('flash'), 1800);
  }

  /* ---------------------------------------------- designer / library actions --------------------------------- */

  function openDesigner(def, mode) {
    hideCard();
    const D = PID.Designer;
    if (D && typeof D.open === 'function') {
      let res;
      try { res = D.open(def || null, { mode }); } catch (e) {
        console.error('[PID.Palette] Designer.open failed:', e);
        toast('The Component Designer could not be opened.', 'error');
        return;
      }
      Promise.resolve(res).then(out => {
        if (!out || !out.id) return;
        // the Designer registers and stores the symbol; make sure it is in the library before revealing it
        setTimeout(() => {
          if (!PID.Symbols.has(out.id) && out.shapes) {
            PID.Symbols.registerCustom(out);
            if (PID.Store && PID.Store.putLibrarySymbol) {
              Promise.resolve(PID.Store.putLibrarySymbol(PID.Symbols.get(out.id))).catch(err => console.error('[PID.Palette] save symbol failed:', err));
            }
          }
          render();
          reveal(out.id);
        }, 60);
      }).catch(e => console.error('[PID.Palette] Designer failed:', e));
      return;
    }
    if (mode === 'new' && PID.Commands.run('tools.designer')) return;
    if (def && PID.Commands.run('tools.editSymbol', { id: def.id, mode })) return;
    toast('The Component Designer is not available.', 'warn');
  }

  function exportSymbol(def) {
    const out = PID.clone(def);
    PID.UI.download(`${slug(def.name)}.pid-symbol.json`, JSON.stringify(out, null, 2), 'application/json');
    toast(`Exported “${def.name}”`, 'success');
  }

  function logActivity(text, data) {
    const S = PID.Store, proj = PID.app && PID.app.project;
    if (!S || typeof S.addActivity !== 'function' || !proj || !proj.id) return;
    Promise.resolve(S.addActivity(proj.id, 'symbol', text, data)).catch(() => {});
  }

  async function deleteCustom(def) {
    if (!def || !def.custom) return;
    const UI = PID.UI, el = UI.el;
    const d = doc();
    const uses = d ? d.components().filter(c => c.symbol === def.id) : [];
    const free = uses.filter(c => !PID.isLocked(c, d)); // locked components stay on the drawing
    const removeChk = el('input', { type: 'checkbox', class: 'checkbox' });
    const body = el('div', { class: 'stack pal-del' },
      el('div', { class: 'row pal-del-head' },
        el('span', { class: 'pal-del-thumb paper-swatch', html: PID.Symbols.thumbnail(def, 48, { padding: 4 }) }),
        el('div', { class: 'stack tight' },
          el('div', { class: 'bold' }, def.name),
          el('div', { class: 'dim small' }, 'This permanently removes the component from your library.'))),
      uses.length ? el('div', { class: 'pal-del-warn' },
        el('span', { html: icon('alert', 15) }),
        el('div', null,
          el('div', null, `It is used ${uses.length === 1 ? 'once' : uses.length + ' times'} in the current drawing.`),
          el('div', { class: 'dim small' }, 'Those components keep an embedded copy of the symbol unless you remove them.'))) : null,
      free.length ? el('label', { class: 'checkbox-label' }, removeChk,
        el('span', null, `Also remove ${free.length === 1 ? 'the component' : `the ${free.length} components`} from this drawing${free.length < uses.length ? ` (${uses.length - free.length} locked ${uses.length - free.length === 1 ? 'stays' : 'stay'})` : ''}`)) : null);
    let ok = false;
    await new Promise(resolve => {
      UI.modal({
        title: 'Delete component', body, width: 440, className: 'modal-confirm',
        buttons: [
          { label: 'Cancel' },
          { label: 'Delete', primary: true, danger: true, onClick: () => { ok = true; } },
        ],
        onClose: resolve,
      });
    });
    if (!ok) return;
    const snapshot = PID.clone(PID.Symbols.get(def.id) || def);
    if (uses.length && d) {
      if (d.data && d.data.customSymbols && typeof d.data.customSymbols === 'object' && !(removeChk.checked && free.length === uses.length)) {
        // keep the drawing intact: the instances resolve to this embedded copy once the symbol leaves the registry
        d.data.customSymbols[def.id] = PID.clone(snapshot);
      }
      if (removeChk.checked) {
        const ids = free.map(u => u.id).filter(id => d.has(id));
        if (PID.Pipes && typeof PID.Pipes.beforeDelete === 'function') {
          try { PID.Pipes.beforeDelete(ids); } catch (e) { console.error('[PID.Palette] beforeDelete failed:', e); }
        }
        const ed = editor();
        if (ed && Array.isArray(ed.selection) && ed.selection.some(id => ids.indexOf(id) >= 0) && typeof ed.clearSelection === 'function') ed.clearSelection();
        d.remove(ids);
        d.commit(`Delete ${def.name} components`);
      }
    }
    PID.Symbols.removeCustom(def.id); // emits 'library:change' {action:'remove'}
    if (PID.Store && typeof PID.Store.deleteLibrarySymbol === 'function') {
      Promise.resolve(PID.Store.deleteLibrarySymbol(def.id)).catch(e => {
        console.error('[PID.Palette] deleteLibrarySymbol failed:', e);
        toast('The component could not be removed from storage.', 'error');
      });
    }
    removeRecent(def.id);
    logActivity(`Deleted component “${def.name}” from the library`, { id: def.id });
    toast(`Deleted “${def.name}”`, 'success', {
      timeout: 6000,
      action: {
        label: 'Undo',
        onClick: () => {
          PID.Symbols.registerCustom(snapshot);
          if (PID.Store && typeof PID.Store.putLibrarySymbol === 'function') {
            Promise.resolve(PID.Store.putLibrarySymbol(snapshot)).catch(e => console.error('[PID.Palette] restore failed:', e));
          }
          logActivity(`Restored component “${def.name}”`, { id: def.id });
        },
      },
    });
  }

  /* ---------------------------------------------- global keys ------------------------------------------------ */

  function registerCommands() {
    if (!PID.Commands || PID.Commands.has('palette.search')) return;
    PID.Commands.register('palette.search', {
      label: 'Search components', shortcut: '/', icon: 'search', group: 'view', run: () => focusSearch(),
    });
  }

  // Fallback for '/' when the central shortcut dispatcher is not present (idempotent if both run).
  function onDocumentKey(e) {
    if (e.key !== '/' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const UI = PID.UI;
    if (UI.isTyping(e) || UI.isModalOpen() || UI.isMenuOpen()) return;
    e.preventDefault();
    focusSearch();
  }

  /* ---------------------------------------------- init ------------------------------------------------------- */

  function init() {
    if (P.inited) return;
    P.root = document.getElementById('palette');
    if (!P.root) { console.warn('[PID.Palette] #palette not found'); return; }
    P.inited = true;
    registerIcons();
    P.view = lsGet(LS.view, 'grid') === 'list' ? 'list' : 'grid';
    const col = lsGet(LS.collapsed, {});
    P.collapsed = col && typeof col === 'object' && !Array.isArray(col) ? col : {};
    const rec = lsGet(LS.recent, []);
    P.recent = Array.isArray(rec) ? rec.filter(s => typeof s === 'string' && s).slice(0, RECENT_MAX) : [];
    const ed = editor();
    if (ed && typeof ed.tool === 'string') P.tool = ed.tool;
    const d = doc();
    P.lineType = (PID.Pipes && PID.LineTypes[PID.Pipes.lineType] && PID.Pipes.lineType) ||
      (d && d.settings && PID.LineTypes[d.settings.defaultLineType] && d.settings.defaultLineType) || 'process';

    buildSkeleton();
    render();

    PID.bus.on('library:change', onLibrary);
    PID.bus.on('doc:change', onDocChange);
    PID.bus.on('tool:change', onTool);
    PID.bus.on('linetype:change', onLineType);
    registerCommands();
    document.addEventListener('keydown', onDocumentKey);
    window.addEventListener('blur', hideCard);
  }

  PID.Palette = {
    init,
    /** Re-render everything (e.g. after bulk library changes). */
    refresh: () => { purgeThumbs(); render(); },
    /** Filter the palette (empty string = show all sections). */
    setFilter,
    focusSearch,
    setView,
    getView: () => P.view,
    collapseAll,
    expandAll,
    isCollapsed: key => !!P.collapsed[key],
    setCollapsed: (key, collapsed) => { setCollapsed(key, !!collapsed); render(); },
    recent: () => P.recent.slice(),
    addRecent,
    clearRecent,
    reveal,
    MIME,
  };
})(window.PID);
