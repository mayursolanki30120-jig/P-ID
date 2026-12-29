/* P&ID Designer — app.js (app shell)
 * Bootstrap (ARCHITECTURE §11), menubar, toolbar with a responsive overflow menu, right-panel tabs, panel resizers
 * and collapsing, status bar, floating zoom controls, light/dark theme, the single global keyboard dispatcher, help
 * dialogs (keyboard shortcuts, quick start, about) and the unload guard.
 *
 * Public API: PID.App = { ready, failed, boot(), refresh(), switchTab(name), setTheme(t), toggleTheme(),
 *   setPanelCollapsed(side, bool), togglePanel(side), peekPanel(side), openMenu(indexOrId), setStatus(text), showShortcuts(),
 *   showQuickStart(), showAbout() }.
 * Extra bus events: 'app:ready' {failures, missing}, 'tab:change' tabName, 'layout:change' {reason}.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const C = PID.Commands;
  const bus = PID.bus;
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  /* ================================================================================================================
   * State, preferences, small helpers
   * ============================================================================================================== */

  const PREF = {
    theme: 'pid.theme', tab: 'pid.rightTab', leftW: 'pid.leftW', rightW: 'pid.rightW',
    leftCollapsed: 'pid.leftCollapsed', rightCollapsed: 'pid.rightCollapsed', quickstart: 'pid.quickstartSeen',
  };
  /** Per-browser UI preferences. Storage may be unavailable (private mode) — preferences are optional. */
  const pref = {
    get(key, def = null) {
      try { const v = localStorage.getItem(key); return v === null ? def : v; } catch (e) { return def; }
    },
    set(key, value) {
      try {
        if (value === null || value === undefined) localStorage.removeItem(key);
        else localStorage.setItem(key, String(value));
      } catch (e) { /* ignore */ }
    },
  };

  const PANEL = {
    left: { prop: '--left-w', min: 200, max: 480, pref: PREF.leftW, cls: 'left-collapsed', prefCollapsed: PREF.leftCollapsed },
    right: { prop: '--right-w', min: 240, max: 520, pref: PREF.rightW, cls: 'right-collapsed', prefCollapsed: PREF.rightCollapsed },
  };
  const MIN_CENTER = 320; // the sheet keeps at least this much room when panels are resized
  const TABS = { props: 'props', history: 'history-panel', versions: 'versions-panel', assistant: 'assistant-panel', check: 'check-panel', calc: 'calc-panel' };
  const TAB_ALIASES = { properties: 'props', property: 'props', 'history-panel': 'history', 'versions-panel': 'versions', version: 'versions',
    'assistant-panel': 'assistant', chat: 'assistant', ai: 'assistant', 'check-panel': 'check', lint: 'check', issues: 'check',
    'calc-panel': 'calc', process: 'calc', procdata: 'calc' };  // calc: js/procdata-ui.js
  const ZOOM_PRESETS = [25, 50, 75, 100, 125, 150, 200, 300, 400];

  const state = {
    booting: false, ready: false, failed: false, failures: [], missing: [], docLoaded: false,
    theme: 'light', lineType: null, zoom: null, selection: [], tab: 'props', lastSaved: null, cursor: null,
  };

  const editor = () => PID.Editor || null;
  const doc = () => (PID.app && PID.app.doc) || null;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const pad2 = n => String(n).padStart(2, '0');
  const hhmm = ts => { const d = new Date(ts); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

  function safe(fn, fallback) {
    try { return fn(); } catch (e) { console.error('[PID.App]', e); return fallback; }
  }
  /** Coalesce calls into one per animation frame. */
  function perFrame(fn) {
    let id = 0;
    return function () {
      if (id) return;
      id = requestAnimationFrame(() => { id = 0; fn(); });
    };
  }
  function withTimeout(promise, ms, what) {
    if (!ms) return promise;
    let timer = null;
    const t = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} did not respond within ${Math.round(ms / 1000)} s`)), ms);
    });
    return Promise.race([promise, t]).finally(() => clearTimeout(timer));
  }
  /** Keep keyboard focus where it was when a chrome button is clicked with the mouse (Space must not re-click it). */
  function noMouseFocus(el) { el.addEventListener('mousedown', e => { if (e.button === 0) e.preventDefault(); }); return el; }
  /** An icon as an SVG element (UI.icon returns markup). */
  function iconNode(name, size) {
    const t = document.createElement('template');
    t.innerHTML = UI.icon(name, size);
    return t.content.firstChild;
  }
  function isModalOpen() {
    if (UI.isModalOpen && UI.isModalOpen()) return true;
    const root = document.getElementById('modal-root');
    return !!(root && root.children.length);
  }
  function shortcutText(command) {
    const c = C.get(command);
    return c && c.shortcut && c.shortcut.length ? C.format(c.shortcut[0]) : '';
  }
  function tipFor(label, command) {
    const sc = command ? shortcutText(command) : '';
    return sc ? `${label} (${sc})` : label;
  }
  function focusCanvas() {
    const target = $('#canvas') || $('#canvas-wrap svg') || $('#canvas-wrap');
    const ae = document.activeElement;
    if (target && target.hasAttribute('tabindex')) {
      try { target.focus({ preventScroll: true }); return; } catch (e) { /* not focusable */ }
    }
    if (ae && ae !== document.body && typeof ae.blur === 'function') ae.blur();
  }

  /* ================================================================================================================
   * Editor / pipes accessors (all optional — every call is guarded)
   * ============================================================================================================== */

  function currentSelection() {
    const ed = editor();
    if (ed && Array.isArray(ed.selection)) return ed.selection;
    return state.selection;
  }
  function currentZoom() {
    const ed = editor();
    const z = ed && ed.view ? +ed.view.zoom : NaN;
    return z > 0 ? z : (state.zoom > 0 ? state.zoom : 1);
  }
  function currentTool() {
    const ed = editor();
    if (!ed) return null;
    const t = ed.tool;
    return typeof t === 'string' ? t : (t && typeof t.name === 'string' ? t.name : null);
  }
  function currentLineType() {
    const P = PID.Pipes;
    let t = null;
    if (P) {
      if (typeof P.lineType === 'string') t = P.lineType;
      else if (typeof P.getLineType === 'function') t = safe(() => P.getLineType(), null);
    }
    if (!t) t = state.lineType;
    if (!t) { const d = doc(); t = d && d.settings ? d.settings.defaultLineType : null; }
    return t && PID.LineTypes[t] ? t : 'process';
  }
  /** Choose the line type for new pipes and arm the pipe tool. */
  function chooseLineType(type) {
    if (!PID.LineTypes[type]) return;
    state.lineType = type;
    const P = PID.Pipes;
    if (P && typeof P.setLineType === 'function') safe(() => P.setLineType(type));
    else bus.emit('linetype:change', type);
    const ed = editor();
    if (ed && typeof ed.setTool === 'function' && C.isEnabled('tool.pipe')) safe(() => ed.setTool('pipe', { lineType: type }));
    scheduleRefresh();
  }
  function setZoom(z) {
    const ed = editor();
    if (ed && typeof ed.zoomTo === 'function') safe(() => ed.zoomTo(z));
  }
  const canZoomTo = () => !!(editor() && typeof editor().zoomTo === 'function');

  /* ================================================================================================================
   * Splash & bootstrap
   * ============================================================================================================== */

  function splashMsg(text) {
    const m = $('#splash .splash-msg');
    if (m) m.textContent = text;
  }
  function hideSplash() {
    const app = $('#app');
    if (app) app.classList.remove('loading');
    const s = $('#splash');
    if (!s) return;
    s.classList.add('hide');
    setTimeout(() => s.remove(), 450);
  }
  function splashError(err) {
    state.failed = true;
    const s = $('#splash');
    const detail = err && err.message ? err.message : String(err || 'Unknown error');
    if (!s) { UI.toast(`P&ID Designer could not start: ${detail}`, { type: 'error', timeout: 0 }); return; }
    s.classList.add('error');
    const card = $('.splash-card', s);
    const msg = $('.splash-msg', s);
    if (msg) msg.textContent = 'P&ID Designer could not start.';
    if (card) {
      card.appendChild(UI.el('div', { class: 'splash-detail' }, detail));
      card.appendChild(UI.el('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => location.reload() }, 'Reload'));
    }
  }

  /** Run one start-up step; a failure is logged and reported but never stops the boot. */
  async function step(name, fn, opts = {}) {
    if (opts.message) splashMsg(opts.message);
    try {
      let r = fn();
      if (r && typeof r.then === 'function') r = await withTimeout(r, opts.timeout || 0, name);
      return { ok: true, value: r };
    } catch (e) {
      console.error(`[PID.App] ${name} failed to initialise:`, e);
      state.failures.push(name);
      if (!opts.quiet) UI.toast(`${name} failed to initialise`, { type: 'error', timeout: 6000 });
      return { ok: false, error: e };
    }
  }

  // module init order (§11); labels are what the user sees in error toasts
  const MODULES = [
    ['Editor', 'Editor', 'Preparing the drawing sheet…'],
    ['Pipes', 'Pipes', 'Loading the pipe tools…'],
    ['History', 'History', 'Restoring history…'],
    ['Projects', 'Projects', 'Loading projects…'],
    ['Palette', 'Palette', 'Building the component palette…'],
    ['Properties', 'Properties', 'Preparing the properties panel…'],
    ['Designer', 'Designer', 'Loading the component designer…'],
    ['Export', 'Export', 'Preparing export…'],
    ['3D view', 'View3D', 'Preparing the 3D view…'],   // js/view3d.js: P&ID | 3D switch + 3D plant layout
    ['Assistant', 'Chat', 'Preparing the assistant…'],  // js/chat.js: Assistant tab (Claude / offline rules -> AutoDraw)
    ['Drawing check', 'Lint', 'Preparing the drawing checker…'],  // js/lint.js: Check tab (P&ID rule checker)
    ['Design review', 'AIReview', 'Preparing the design review…'],  // js/ai/review.js: 'Review my P&ID' (tools.review)
    ['Simulation', 'Sim', 'Preparing the process simulation…'],  // js/sim.js (+ js/sim-model.js): view.simulate
    ['Sheets', 'Sheets', 'Preparing the sheet tabs…'],  // js/sheets.js: multi-sheet projects (tabs under the canvas)
    ['Process data', 'ProcData', 'Preparing the process calculations…'],  // js/procdata*.js: Calc tab, stream table, line sizing
    ['Tag registry', 'Tags', 'Loading the tag registry…'],  // js/tags*.js: naming rules, reserved and retired tags
    ['Layers', 'Layers', 'Loading the layers…'],  // js/layers*.js: Layers panel, layer states
    ['Title blocks', 'TitleBlocks', 'Loading the title blocks…'],  // js/titleblock*.js: title block and border templates
    ['Piping classes', 'Specs', 'Loading the piping classes…'],  // js/specs*.js: piping classes, rating and spec-break checks
    ['Edit table', 'Grid', 'Loading the edit table…'],  // js/grid*.js: all items as an editable table
    ['Excel tables', 'Excel', 'Loading the Excel exchange…'],  // js/excel*.js: export, change in Excel, import with review
    ['Line data', 'LineData', 'Loading the line data…'],  // js/linedata*.js: operating, test, tracing data; after the piping classes
    ['Documents', 'Docs', 'Preparing the engineering documents…'],  // js/docs*.js: datasheets, lists, loop sheets, HAZOP
    ['Data exchange', 'Exchange', 'Preparing import and export…'],  // js/exchange*.js: DEXPI, DXF, glTF/OBJ, underlay, backup
    ['Version diff', 'Diff', 'Preparing version compare…'],  // js/diff.js: compare overlay, revision clouds
    ['3D walkthrough', 'Walk3D', 'Preparing the 3D walkthrough…'],  // js/walk3d.js: walk, measure, clash check, plot plan
    ['3D tour', 'Tour3D', 'Preparing the 3D tour…'],  // js/tour3d.js: Tour tab (camera fly-through) + movie recording
    ['AI tools', 'AIPlus', 'Preparing templates, voice and image input…'],  // js/ai/templates|explain|vision|voice.js
    ['Shared projects', 'Share', 'Loading shared projects…'],  // js/share.js, js/merge-lib.js, js/merge-lines.js: one project on several computers
    ['Save to file', 'FileLink', 'Reconnecting linked files…'],  // js/filelink.js: File ▸ Save to file / Open file
    ['Projects folder', 'Folder', 'Looking for the projects folder…'],  // js/folder.js: all projects as files in one folder
    ['Storage health', 'Health', 'Checking storage…'],  // js/health.js: persistent storage, full-storage warning, backup reminder
    ['Guided tour', 'Guide', 'Preparing the guided tour…'],  // js/guide.js: help.tour
  ];

  async function boot() {
    if (state.booting) return;
    state.booting = true;
    try {
      applyTheme(initialTheme(), { silent: true });
      if (!PID.Doc || !PID.Render || !PID.Model || !UI || !C) {
        throw new Error('The core files (core.js, model.js, render.js) did not load.');
      }
      bus.on('doc:loaded', () => { state.docLoaded = true; });
      registerAppCommands();

      if (PID.Store && typeof PID.Store.init === 'function') {
        await step('Storage', () => PID.Store.init(), { message: 'Opening local storage…', timeout: 10000 });
      } else {
        state.missing.push('Storage');
      }
      await step('Component library', loadLibrary, { message: 'Loading your component library…', timeout: 8000 });

      PID.app.doc = new PID.Doc();

      for (const [label, key, message] of MODULES) {
        const mod = PID[key];
        if (!mod || typeof mod.init !== 'function') { state.missing.push(label); continue; }
        // modules start one after another, in a fixed order
        // eslint-disable-next-line no-await-in-loop
        await step(label, () => mod.init(), { message, timeout: 10000 });
      }

      splashMsg('Preparing the workspace…');
      bindAppShortcuts();
      const parts = [
        ['Menu bar', buildMenubar], ['Toolbar', buildToolbar], ['Side panels', initPanels], ['Tabs', initTabs],
        ['Status bar', initStatusbar], ['Zoom controls', buildZoomControls], ['Top bar', initTopbar], ['Keyboard', initKeyboard],
      ];
      for (const [name, fn] of parts) {
        // eslint-disable-next-line no-await-in-loop
        await step(name, fn);
      }
      if (!editor() || state.failures.indexOf('Editor') >= 0) await step('Viewer', mountFallbackViewer, { quiet: true });

      const P = PID.Projects;
      let opened = false;
      if (P && typeof P.openInitial === 'function' && state.failures.indexOf('Projects') < 0) {
        const r = await step('Project', () => P.openInitial(), { message: 'Opening your last project…', timeout: 20000 });
        opened = r.ok;
      }
      if (!opened && !state.docLoaded) safe(() => PID.app.doc.load(PID.Model.defaultDoc(), 'open'));

      state.ready = true;
      refreshAll();
      hideSplash();
      if (state.missing.length) {
        console.warn('[PID.App] modules not available:', state.missing.join(', '));
        UI.toast(`Some features are unavailable: ${state.missing.join(', ')}`, { type: 'warn', timeout: 6000 });
      }
      bus.emit('app:ready', { failures: state.failures.slice(), missing: state.missing.slice() });
      focusCanvas();
      setTimeout(maybeShowQuickStart, 250);
    } catch (e) {
      console.error('[PID.App] start-up failed:', e);
      splashError(e);
    }
  }

  /** Register the user's saved custom symbols (component library) before any module needs them. */
  async function loadLibrary() {
    const S = PID.Store;
    if (!S || typeof S.listLibrary !== 'function') return 0;
    const list = await S.listLibrary();
    let n = 0;
    for (const rec of Array.isArray(list) ? list : []) {
      const def = rec && rec.def && typeof rec.def === 'object' && rec.def.id ? rec.def : rec; // tolerate {id, def} records
      if (!def || !def.id) continue;
      try { if (PID.Symbols.registerCustom(def, { silent: true })) n++; } catch (e) {
        console.error(`[PID.App] custom symbol "${def.id}" could not be registered:`, e);
      }
    }
    if (n) bus.emit('library:change', { action: 'load', count: n });
    return n;
  }

  /** Read-only sheet preview used only when the editor is missing or failed, so the drawing is never blank. */
  function mountFallbackViewer() {
    const wrap = $('#canvas-wrap');
    const d = doc();
    if (!wrap || !d || wrap.querySelector('svg')) return;
    const svg = PID.svg('svg', { class: 'fallback-canvas', width: '100%', height: '100%', preserveAspectRatio: 'xMidYMid meet' });
    const gSheet = PID.svg('g', { class: 'fallback-sheet' });
    const gItems = PID.svg('g', { class: 'fallback-items' });
    svg.appendChild(gSheet);
    svg.appendChild(gItems);
    wrap.appendChild(svg);
    wrap.appendChild(UI.el('div', { class: 'fallback-note' }, iconNode('alert', 14), 'Read-only preview — the editor could not be started.'));
    const fit = () => { const sh = d.sheet; svg.setAttribute('viewBox', `-30 -30 ${sh.width + 60} ${sh.height + 60}`); };
    const drawPaper = () => {
      gSheet.textContent = '';
      gSheet.appendChild(PID.svg('rect', { x: 0, y: 0, width: d.sheet.width, height: d.sheet.height, fill: '#fff', stroke: '#9aa3ae', 'stroke-width': 1 }));
    };
    const sheetLive = !!(PID.Sheet && typeof PID.Sheet.attach === 'function' && safe(() => { PID.Sheet.attach(gSheet, d); return true; }, false));
    if (!sheetLive) drawPaper();
    fit();
    d.on('change', e => {
      if (!e || (e.kind !== 'reset' && e.kind !== 'sheet')) return;
      fit();
      if (!sheetLive) drawPaper();
    });
    PID.Render.attach(gItems, d, { hit: false });
  }

  /* ================================================================================================================
   * App commands
   * ============================================================================================================== */

  // Insert-menu symbols: preferred ids first, then the first built-in symbol matching the predicate.
  const INSERT_SYMBOLS = [
    ['insert.offpage', 'Off-page connector', 'arrow-right', ['conn.offpage.to', 'conn.offpage', 'conn.offpage.from'], d => /off-?page/i.test(`${d.id} ${d.name}`)],
    ['insert.instrument', 'Instrument bubble', 'instrument', ['inst.field', 'inst.field.discrete'], d => !!d.instrument],
    ['insert.flag', 'Stream flag', 'tag', ['conn.flag.right', 'conn.flag', 'conn.flag.left'], d => /flag/i.test(`${d.id} ${d.name}`)],
  ];
  function findSymbol(ids, match) {
    for (const id of ids) if (PID.Symbols.has(id)) return id;
    const d = PID.Symbols.all().find(x => !x.custom && safe(() => match(x), false));
    return d ? d.id : null;
  }

  // App commands are registered before the modules start (menus and modules can find them) but get their
  // shortcuts only afterwards, and only the ones no module claimed — a module's own binding always wins.
  const APP_SHORTCUTS = {
    'view.togglePalette': ['Ctrl+B'],
    'view.toggleSidebar': ['Ctrl+Shift+B', 'Ctrl+Alt+B'],
    'help.shortcuts': ['?', 'F1'],
  };
  const appDefs = new Map();
  function appCommand(name, def) {
    appDefs.set(name, def);
    C.register(name, def);
  }

  function registerAppCommands() {
    appCommand('view.togglePalette', {
      label: 'Components panel', icon: 'sidebar-left', group: 'view',
      checked: () => !isCollapsed('left'), run: () => togglePanel('left'),
    });
    appCommand('view.toggleSidebar', {
      label: 'Right panel', icon: 'sidebar-right', group: 'view',
      checked: () => !isCollapsed('right'), run: () => togglePanel('right'),
    });
    appCommand('view.toggleTheme', {
      label: 'Dark theme', icon: 'moon', group: 'view',
      checked: () => state.theme === 'dark', run: () => toggleTheme(),
    });
    appCommand('view.toggleLegend', {
      label: 'Legend panel', icon: 'list', group: 'view',
      enabled: () => !!doc(), checked: () => !!(doc() && doc().sheet.showLegend), run: () => toggleLegend(),
    });
    appCommand('help.shortcuts', { label: 'Keyboard shortcuts', icon: 'keyboard', group: 'help', run: () => showShortcuts() });
    appCommand('help.quickstart', { label: 'Quick start', icon: 'book', group: 'help', run: () => showQuickStart() });
    appCommand('help.about', { label: 'About P&ID Designer', icon: 'info', group: 'help', run: () => showAbout() });
    for (const [name, label, icon, ids, match] of INSERT_SYMBOLS) {
      appCommand(name, {
        label, icon, group: 'insert',
        enabled: () => !!(editor() && typeof editor().startPlacing === 'function' && findSymbol(ids, match)),
        run: () => { const id = findSymbol(ids, match); if (id) editor().startPlacing(id); },
      });
    }
  }

  /** Give the app commands their shortcuts (those still free) once every module has registered its own. */
  function bindAppShortcuts() {
    for (const [name, wanted] of Object.entries(APP_SHORTCUTS)) {
      const def = appDefs.get(name);
      const cur = C.get(name);
      if (!def || !cur || cur.run !== def.run) continue; // a module replaced the command: leave it alone
      const free = wanted.filter(sc => !shortcutTaken(sc, name));
      if (free.length) C.register(name, Object.assign({}, def, { shortcut: free }));
    }
    // Ctrl+S explains autosave instead of opening the browser's "Save page" dialog when no module claimed it
    if (!shortcutTaken('Ctrl+S')) {
      C.register('file.save', { label: 'Save now', icon: 'save', shortcut: 'Ctrl+S', group: 'file', run: () => saveNow() });
    }
  }
  /** Is a shortcut bound to any command other than `except`? */
  function shortcutTaken(sc, except) {
    const p = C.parse(sc);
    return C.all().some(c => c.name !== except && (c.shortcut || []).some(s => {
      const q = C.parse(s);
      return q.key === p.key && q.ctrl === p.ctrl && q.shift === p.shift && q.alt === p.alt;
    }));
  }
  function saveNow() {
    const H = PID.History;
    if (H && typeof H.flush === 'function') safe(() => H.flush());
    if (!PID.Store || PID.Store.backend === 'memory') {
      UI.toast('Browser storage is unavailable — export the project (File › Export) to keep your work.', { type: 'warn', timeout: 5000 });
    } else {
      UI.toast('Your work is saved automatically. Use “Save version” to keep a named snapshot.', { type: 'info', timeout: 3500 });
    }
    refreshSave();
  }
  function toggleLegend() {
    const d = doc();
    if (!d) return;
    const on = !d.sheet.showLegend;
    d.setSheet({ showLegend: on });
    d.commit(on ? 'Show legend' : 'Hide legend');
    scheduleRefresh();
  }

  /* ================================================================================================================
   * Menubar
   * ============================================================================================================== */

  const cmd = (command, label, icon, extra) => Object.assign({ command, label, icon }, extra || {});
  /** The command's current label when it starts with `base` (History labels undo as 'Undo Move P-101'), else base. */
  function liveLabel(command, base) {
    const c = C.get(command);
    const l = c && typeof c.label === 'string' ? c.label : '';
    return l.indexOf(base) === 0 ? l : base;
  }
  /** Submenu item; disabled when none of its commands can run. */
  function sub(label, icon, children) {
    const runnable = children.some(c => c && c !== '-' && (c.command ? C.isEnabled(c.command) : !c.disabled));
    return { label, icon, children, disabled: !runnable };
  }

  function exportItems() {
    return [
      cmd('file.exportSVG', 'SVG drawing', 'image'),
      cmd('file.exportPNG', 'PNG image…', 'image'),
      cmd('file.exportJSON', 'Project file (.pid.json)…', 'file-text'),
      cmd('excel.export', 'Excel table for editing (.xlsx)', 'table'),  // js/excel.js
    ].concat(PID.Exchange && PID.Exchange.exportMenuItems ? PID.Exchange.exportMenuItems(cmd) : []);  // js/exchange.js
  }
  function alignItems() {
    return [
      cmd('edit.alignLeft', 'Align left', 'align-left'),
      cmd('edit.alignCenter', 'Align centres', 'align-center'),
      cmd('edit.alignRight', 'Align right', 'align-right'),
      '-',
      cmd('edit.alignTop', 'Align top', 'align-top'),
      cmd('edit.alignMiddle', 'Align middles', 'align-middle'),
      cmd('edit.alignBottom', 'Align bottom', 'align-bottom'),
      '-',
      cmd('edit.distributeH', 'Distribute horizontally', 'distribute-h'),
      cmd('edit.distributeV', 'Distribute vertically', 'distribute-v'),
    ];
  }
  function arrangeItems() {
    return [
      cmd('edit.bringFront', 'Bring to front', 'layers'),
      cmd('edit.bringForward', 'Bring forward'),
      cmd('edit.sendBackward', 'Send backward'),
      cmd('edit.sendBack', 'Send to back'),
    ];
  }
  function pipeItems() {
    return [
      cmd('pipe.reverse', 'Reverse flow direction', 'compare'),
      cmd('pipe.reroute', 'Re-route', 'refresh'),
      cmd('pipe.straighten', 'Straighten', 'minus'),
    ];
  }

  const MENUS = [
    {
      id: 'file', label: 'File', items: () => [
        cmd('file.new', 'New project…', 'file-plus'),
        cmd('file.open', 'Open project…', 'folder-open'),
        cmd('file.rename', 'Rename…', 'edit'),
        cmd('file.duplicate', 'Duplicate', 'duplicate'),
        '-',
        cmd('file.saveVersion', 'Save version…', 'save'),
        ...(C.has('file.saveToFile') ? [  // js/filelink.js
          cmd('file.saveToFile', 'Save to file…', 'save'),
          cmd('file.openFile', 'Open file…', 'folder-open'),
          cmd('file.share', 'Shared file…', 'git-branch'),
          cmd('file.folder', 'Projects folder…', 'folder'),  // js/folder.js
          ...(PID.FileLink && PID.FileLink.status().state === 'paused' ? [cmd('file.reconnectFile', 'Reconnect to saved file', 'refresh')] : []),
          ...(PID.FileLink && PID.FileLink.status().projectId ? [cmd('file.unlinkFile', 'Stop saving to file', 'unlink')] : []),
        ] : []),
        cmd('history.issueRevision', 'Issue revision…', 'git-branch'),
        ...(PID.Diff && PID.Diff.menuItems ? [sub('Compare & revision clouds', 'diff', PID.Diff.menuItems(cmd))] : []),  // js/diff.js
        '-',
        ...(PID.Exchange && PID.Exchange.importMenuItems ? [sub('Import', 'upload', PID.Exchange.importMenuItems(cmd))] : [cmd('file.importJSON', 'Import project…', 'upload')]),  // js/exchange.js
        sub('Export', 'download', exportItems()),
        cmd('file.print', 'Print / PDF…', 'printer'),
        cmd('sheets.print', 'Print all sheets / PDF…', 'printer'),  // js/sheets.js
        cmd('file.reports', 'Reports…', 'table'),
      ],
    },
    {
      id: 'edit', label: 'Edit', items: () => [
        cmd('edit.undo', liveLabel('edit.undo', 'Undo'), 'undo'),
        cmd('edit.redo', liveLabel('edit.redo', 'Redo'), 'redo'),
        '-',
        cmd('edit.cut', 'Cut', 'cut'),
        cmd('edit.copy', 'Copy', 'copy'),
        cmd('edit.paste', 'Paste', 'paste'),
        cmd('edit.duplicate', 'Duplicate', 'duplicate'),
        cmd('edit.delete', 'Delete', 'trash'),
        '-',
        cmd('edit.selectAll', 'Select all', 'select'),
        cmd('edit.find', 'Find…', 'search'),
        '-',
        cmd('edit.rotateCW', 'Rotate clockwise', 'rotate-cw'),
        cmd('edit.rotateCCW', 'Rotate counter-clockwise', 'rotate-ccw'),
        cmd('edit.flipH', 'Flip horizontal', 'flip-h'),
        cmd('edit.flipV', 'Flip vertical', 'flip-v'),
        sub('Arrange', 'layers', arrangeItems()),
        sub('Align', 'align-left', alignItems()),
        '-',
        cmd('edit.lock', 'Lock', 'lock'),
        cmd('edit.unlock', 'Unlock', 'unlock'),
        cmd('edit.renumber', 'Renumber tags…', 'tag'),
        cmd('edit.tagRegistry', 'Tag registry…', 'list'),
        cmd('edit.table', 'Edit table…', 'table'), // js/grid.js
      ],
    },
    {
      id: 'view', label: 'View', items: () => [
        cmd('view.zoomIn', 'Zoom in', 'zoom-in'),
        cmd('view.zoomOut', 'Zoom out', 'zoom-out'),
        cmd('view.zoomFit', 'Zoom to fit', 'fit'),
        cmd('view.zoom100', '100 %'),
        cmd('view.zoomSelection', 'Zoom to selection', 'maximize'),
        '-',
        cmd('view.toggleGrid', 'Grid'),
        cmd('view.toggleSnap', 'Snap to grid'),
        cmd('view.toggleJumps', 'Line jumps'),
        '-',
        cmd('view.togglePalette', 'Components panel'),
        cmd('view.toggleSidebar', 'Right panel'),
        cmd('view.toggleLegend', 'Legend panel'),
        cmd('view.layers', 'Layers…', 'layers'),  // js/layers.js
        ...(PID.Underlay && PID.Underlay.menuItems ? [sub('Trace underlay', 'trace', PID.Underlay.menuItems(cmd))] : []),  // js/exchange-underlay.js
        '-',
        cmd('view.toggle3d', '3D plant layout', 'cube'),
        cmd('view.simulate', 'Process simulation', 'sim'),  // js/sim.js
        ...(PID.Walk3D && PID.Walk3D.menuItems ? [sub('3D insight', 'walk', PID.Walk3D.menuItems(cmd))] : []),  // js/walk3d.js
        ...(C.has('view.tour3d') ? [cmd('view.tour3d', '3D tour', 'film'), cmd('view.recordTour3d', 'Record 3D tour movie', 'record')] : []),  // js/tour3d.js
        cmd('diff.compare', 'Compare versions on the sheet', 'diff'),  // js/diff.js
        '-',
        cmd('view.toggleTheme', 'Dark theme'),
      ],
    },
    {
      id: 'insert', label: 'Insert', items: () => [
        cmd('insert.text', 'Text', 'text'),
        cmd('insert.note', 'Note', 'note'),
        cmd('insert.equipmentTable', 'Equipment table', 'table'),
        '-',
        cmd('insert.offpage', 'Off-page connector', 'arrow-right'),
        cmd('insert.instrument', 'Instrument bubble', 'instrument'),
        cmd('insert.flag', 'Stream flag', 'tag'),
        ...(PID.Templates && PID.Templates.menuItems ? ['-', sub('Control template', 'template', PID.Templates.menuItems())] : []),  // js/ai/templates.js
      ],
    },
    {
      // js/sheets.js: multi-sheet projects
      id: 'sheets', label: 'Sheets', items: () => (PID.Sheets && PID.Sheets.menuItems ? PID.Sheets.menuItems(cmd) : []),
    },
    {
      id: 'tools', label: 'Tools', items: () => [
        cmd('tools.assistant', 'Assistant', 'sparkles'),
        cmd('tools.assistantSettings', 'Assistant settings…', 'settings'),
        '-',
        cmd('tools.check', 'Check drawing', 'shield-check'),
        cmd('tools.checkFixSafe', 'Fix all safe issues', 'wand'),
        cmd('tools.review', 'Review my P&ID…', 'clipboard-check'),
        ...(PID.AIPlus && PID.AIPlus.menuItems ? [sub('AI tools', 'sparkles', PID.AIPlus.menuItems())] : []),  // js/ai/explain|vision|voice.js
        cmd('tools.tidy', 'Tidy up layout…', 'tidy'),  // js/tidy.js
        '-',
        cmd('tools.designer', 'Component designer…', 'pen-tool'),
        cmd('tools.editSymbol', 'Edit selected symbol…', 'edit'),
        '-',
        cmd('tools.libraryExport', 'Export component library…', 'download'),
        cmd('tools.libraryImport', 'Import component library…', 'upload'),
        '-',
        sub('Pipe', 'pipe', pipeItems()),
        '-',
        cmd('file.reports', 'Reports…', 'table'),
      ],
    },
    {
      // js/procdata-ui.js: process data & engineering calculations
      id: 'process', label: 'Process', items: () => (PID.ProcUI && PID.ProcUI.menuItems ? PID.ProcUI.menuItems(cmd) : []),
    },
    {
      // js/docs.js: auto-generated engineering documents
      id: 'documents', label: 'Documents', items: () => (PID.Docs && PID.Docs.menuItems ? PID.Docs.menuItems(cmd) : []),
    },
    {
      id: 'help', label: 'Help', items: () => [
        ...(C.has('help.commandPalette') ? [cmd('help.commandPalette', 'Command palette…', 'search')] : []),  // js/command-palette.js
        cmd('help.shortcuts', 'Keyboard shortcuts', 'keyboard'),
        cmd('help.quickstart', 'Quick start', 'book'),
        ...(C.has('help.tour') ? [cmd('help.tour', 'Guided tour', 'play')] : []),  // js/guide.js
        ...(C.has('help.storage') ? [cmd('help.storage', 'Storage and backup status…', 'archive')] : []),  // js/health.js
        '-',
        cmd('help.about', 'About P&ID Designer', 'info'),
      ],
    },
  ];

  const menubarButtons = () => $$('#menubar .menubar-item');
  function isMenubarOpen() {
    if (!UI.isMenuOpen()) return false;
    const a = UI.menuAnchor();
    return !!a && menubarButtons().indexOf(a) >= 0;
  }

  function buildMenubar() {
    const bar = $('#menubar');
    if (!bar) return;
    bar.textContent = '';
    bar.setAttribute('role', 'menubar');
    MENUS.forEach((m, i) => {
      const btn = noMouseFocus(UI.el('button', {
        class: 'menubar-item', type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        dataset: { menu: m.id },
      }, m.label));
      btn.addEventListener('click', () => openMenu(i));
      btn.addEventListener('mouseenter', () => { if (isMenubarOpen() && UI.menuAnchor() !== btn) openMenu(i, { switching: true }); });
      btn.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(i, { focusFirst: true }); }
        else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const all = menubarButtons();
          all[(i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length].focus();
        }
      });
      bar.appendChild(btn);
    });
  }

  /** Open a top-level menu by index or id. Clicking the open menu's button again closes it (UI.dropdown toggles). */
  function openMenu(which, opts = {}) {
    const btns = menubarButtons();
    if (!btns.length) return null;
    let idx = typeof which === 'string' ? MENUS.findIndex(m => m.id === which) : +which;
    if (!(idx >= 0)) idx = 0;
    idx = ((idx % btns.length) + btns.length) % btns.length;
    const btn = btns[idx];
    if (opts.switching && UI.menuAnchor() === btn) return null;
    return UI.dropdown(btn, MENUS[idx].items(), {
      className: 'menubar-menu',
      focusFirst: !!opts.focusFirst,
      onArrow: dir => openMenu(idx + (dir === 'right' ? 1 : -1), { focusFirst: true, switching: true }),
    });
  }

  /* ================================================================================================================
   * Toolbar
   * ============================================================================================================== */

  // Groups with `drop` are moved into the '⋯' overflow menu when space runs out, lowest number first.
  const TOOLBAR = [
    { id: 'panel-left', keep: true, items: [{ command: 'view.togglePalette', icon: 'sidebar-left', label: 'Components panel', panel: 'left', tipPos: 'bottom-right' }] },
    { id: 'history', keep: true, items: [
      { command: 'edit.undo', icon: 'undo', label: 'Undo', live: true },
      { command: 'edit.redo', icon: 'redo', label: 'Redo', live: true },
    ] },
    { id: 'tools', keep: true, items: [
      { command: 'tool.select', icon: 'select', label: 'Select', tool: 'select' },
      { command: 'tool.pan', icon: 'pan', label: 'Pan', tool: 'pan' },
      { kind: 'pipe' },
    ] },
    { id: 'shapes', drop: 5, items: [
      { command: 'tool.text', icon: 'text', label: 'Text', tool: 'text' },
      { command: 'tool.rect', icon: 'rect', label: 'Rectangle', tool: 'rect' },
      { command: 'tool.ellipse', icon: 'ellipse', label: 'Ellipse', tool: 'ellipse' },
      { command: 'tool.line', icon: 'line', label: 'Line', tool: 'line' },
    ] },
    { id: 'transform', drop: 4, items: [
      { command: 'edit.rotateCCW', icon: 'rotate-ccw', label: 'Rotate counter-clockwise', needsSel: true },
      { command: 'edit.rotateCW', icon: 'rotate-cw', label: 'Rotate clockwise', needsSel: true },
      { command: 'edit.flipH', icon: 'flip-h', label: 'Flip horizontal', needsSel: true },
      { command: 'edit.flipV', icon: 'flip-v', label: 'Flip vertical', needsSel: true },
      { command: 'edit.delete', icon: 'trash', label: 'Delete', needsSel: true, danger: true },
    ] },
    { id: 'align', drop: 1, items: [{ kind: 'menu', icon: 'align-left', label: 'Align & distribute', menu: alignItems }] },
    { id: 'zoom', drop: 3, items: [
      { command: 'view.zoomOut', icon: 'zoom-out', label: 'Zoom out' },
      { kind: 'zoom' },
      { command: 'view.zoomIn', icon: 'zoom-in', label: 'Zoom in' },
      { command: 'view.zoomFit', icon: 'fit', label: 'Zoom to fit' },
    ] },
    { id: 'toggles', drop: 2, items: [
      { command: 'view.toggleGrid', icon: 'grid', label: 'Grid', toggle: true },
      { command: 'view.toggleSnap', icon: 'magnet', label: 'Snap to grid', toggle: true },
    ] },
    { kind: 'overflow' },
    { kind: 'spacer' },
    { id: 'actions', keep: true, items: [
      { kind: 'action', command: 'tools.assistant', icon: 'sparkles', label: 'Assistant', text: 'Assistant' },
      { kind: 'action', command: 'tools.check', icon: 'shield-check', label: 'Check drawing', text: 'Check' },
      { kind: 'action', command: 'view.simulate', icon: 'sim', label: 'Process simulation', text: 'Simulate' },  // js/sim.js
      { kind: 'action', command: 'docs.open', icon: 'docs', label: 'Engineering documents', text: 'Documents' },  // js/docs.js
      { kind: 'action', command: 'file.saveVersion', icon: 'save', label: 'Save version', text: 'Save version', minor: true },
      { kind: 'action', command: 'tools.designer', icon: 'pen-tool', label: 'Component designer', text: 'Designer', minor: true },
      { kind: 'export' },
    ] },
    { id: 'panel-right', keep: true, items: [{ command: 'view.toggleSidebar', icon: 'sidebar-right', label: 'Right panel', panel: 'right', tipPos: 'bottom-left' }] },
  ];

  const tb = { el: null, controls: [], groups: [], overflowBtn: null, ltBtn: null, zoomBtn: null, exportBtn: null, alignBtn: null };

  function buildToolbar() {
    const bar = $('#toolbar');
    if (!bar) return;
    bar.textContent = '';
    tb.el = bar;
    tb.controls = [];
    tb.groups = [];
    for (const g of TOOLBAR) {
      if (g.kind === 'spacer') { bar.appendChild(UI.el('div', { class: 'tb-spacer' })); continue; }
      if (g.kind === 'overflow') {
        tb.overflowBtn = noMouseFocus(UI.el('button', {
          class: 'icon-btn tb-btn tb-overflow', type: 'button', 'aria-label': 'More tools', 'aria-haspopup': 'menu',
          'data-tip': 'More tools', html: UI.icon('more', 18), hidden: true,
        }));
        tb.overflowBtn.addEventListener('click', () => UI.dropdown(tb.overflowBtn, overflowItems()));
        bar.appendChild(tb.overflowBtn);
        continue;
      }
      const el = UI.el('div', { class: 'tb-group', role: 'group', dataset: { group: g.id } });
      for (const it of g.items) el.appendChild(buildControl(it));
      bar.appendChild(el);
      tb.groups.push({ el, spec: g });
    }
    if (typeof ResizeObserver === 'function') new ResizeObserver(layoutToolbarSoon).observe(bar);
    window.addEventListener('resize', layoutToolbarSoon);
    layoutToolbar();
    refreshToolbar();
  }

  function buildControl(it) {
    switch (it.kind) {
      case 'pipe': return buildPipeControl();
      case 'zoom': {
        const b = noMouseFocus(UI.el('button', { class: 'tb-zoom', type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'Zoom level', 'data-tip': 'Zoom level' }, '100%'));
        b.addEventListener('click', () => UI.dropdown(b, zoomItems()));
        tb.zoomBtn = b;
        return b;
      }
      case 'menu': {
        const b = noMouseFocus(UI.el('button', {
          class: 'icon-btn tb-btn tb-menu-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-label': it.label, 'data-tip': it.label,
          html: UI.icon(it.icon, 18) + UI.icon('chevron-down', 10, 'tb-caret'),
        }));
        b.addEventListener('click', () => UI.dropdown(b, it.menu()));
        tb.controls.push({ el: b, spec: it, menu: true });
        return b;
      }
      case 'action': {
        const b = noMouseFocus(UI.el('button', {
          class: 'btn btn-sm btn-ghost tb-action' + (it.minor ? ' tb-minor' : ''), type: 'button', 'aria-label': it.label,
          html: UI.icon(it.icon, 16) + `<span class="tb-label">${PID.escapeHTML(it.text)}</span>`,
        }));
        b.dataset.action = it.command;
        b.addEventListener('click', () => { C.run(it.command); scheduleRefresh(); });
        tb.controls.push({ el: b, spec: it });
        return b;
      }
      case 'export': {
        const b = noMouseFocus(UI.el('button', {
          class: 'btn btn-sm btn-primary tb-export', type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'Export, print and reports',
          html: UI.icon('download', 15) + '<span class="tb-label">Export</span>' + UI.icon('chevron-down', 12, 'tb-caret'),
        }));
        b.addEventListener('click', () => UI.dropdown(b, exportMenuItems(), { align: 'right' }));
        tb.exportBtn = b;
        return b;
      }
      default: {
        const b = noMouseFocus(UI.el('button', {
          class: ['icon-btn', 'tb-btn', it.danger ? 'danger' : '', it.panel ? 'tb-panel' : ''], type: 'button', 'aria-label': it.label,
          html: UI.icon(it.icon, 18),
        }));
        if (it.tipPos) b.setAttribute('data-tip-pos', it.tipPos);
        b.dataset.command = it.command;
        b.addEventListener('click', () => { C.run(it.command); scheduleRefresh(); });
        tb.controls.push({ el: b, spec: it });
        return b;
      }
    }
  }

  function buildPipeControl() {
    const wrap = UI.el('div', { class: 'tb-split' });
    const spec = { command: 'tool.pipe', icon: 'pipe', label: 'Pipe', tool: 'pipe' };
    const tool = noMouseFocus(UI.el('button', { class: 'icon-btn tb-btn', type: 'button', 'aria-label': 'Pipe tool', html: UI.icon('pipe', 18) }));
    tool.dataset.command = 'tool.pipe';
    tool.addEventListener('click', () => { C.run('tool.pipe'); scheduleRefresh(); });
    tb.controls.push({ el: tool, spec });
    const lt = noMouseFocus(UI.el('button', { class: 'tb-lt', type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'Line type' }));
    lt.addEventListener('click', () => openLineTypeMenu(lt));
    tb.ltBtn = lt;
    wrap.appendChild(tool);
    wrap.appendChild(lt);
    return wrap;
  }

  function exportMenuItems() {
    return exportItems().concat(['-', cmd('file.print', 'Print / Save as PDF…', 'printer'), '-', cmd('file.reports', 'Reports & lists…', 'table')]);
  }

  function zoomItems() {
    const z = Math.round(currentZoom() * 100);
    const can = canZoomTo();
    return ZOOM_PRESETS.map(p => ({ label: `${p} %`, checked: Math.abs(p - z) < 0.5, disabled: !can, onClick: () => setZoom(p / 100) }))
      .concat(['-', cmd('view.zoomFit', 'Zoom to fit', 'fit'), cmd('view.zoomSelection', 'Zoom to selection', 'maximize')]);
  }

  function lineTypeItems() {
    const cur = currentLineType();
    const groups = { process: [], signal: [] };
    PID.LineTypes.order.forEach(k => { const lt = PID.LineTypes[k]; (groups[lt.group] || groups.process).push(k); });
    const mk = k => ({ label: PID.LineTypes[k].name, checked: k === cur, lineType: k, onClick: () => chooseLineType(k) });
    return [{ type: 'header', label: 'Process lines' }].concat(groups.process.map(mk), ['-', { type: 'header', label: 'Signal lines' }], groups.signal.map(mk));
  }
  function openLineTypeMenu(anchor) {
    const h = UI.dropdown(anchor, lineTypeItems(), { className: 'lt-menu' });
    if (!h || !h.el) return;
    // decorate each row with a preview of the line type
    h.el.querySelectorAll('.menu-item').forEach(row => {
      const lt = row._item && row._item.lineType;
      const label = row.querySelector('.menu-label');
      if (!lt || !label) return;
      label.insertBefore(UI.el('span', { class: 'lt-swatch', html: PID.LineTypes.preview(lt, 40, 12) }), label.firstChild);
    });
  }

  function overflowItems() {
    const out = [];
    for (const g of tb.groups) {
      if (!g.el.hidden) continue;
      if (out.length) out.push('-');
      for (const it of g.spec.items) {
        if (it.kind === 'zoom') out.push({ label: 'Zoom level', icon: 'search', children: zoomItems(), disabled: !canZoomTo() });
        else if (it.kind === 'menu') out.push(sub(it.label, it.icon, it.menu()));
        else if (it.command) out.push(cmd(it.command, it.label, it.toggle ? undefined : it.icon));
      }
    }
    return out;
  }

  const layoutToolbarSoon = perFrame(() => layoutToolbar());
  /** Fit the toolbar to its width: hide action labels first, then move groups into the overflow menu. */
  function layoutToolbar() {
    const bar = tb.el;
    if (!bar || !tb.groups.length || !bar.clientWidth) return;
    bar.classList.remove('compact', 'compact-minor');
    tb.groups.forEach(g => { g.el.hidden = false; });
    if (tb.overflowBtn) tb.overflowBtn.hidden = true;
    if (toolbarFits(bar)) return;
    bar.classList.add('compact-minor');  // secondary actions (Save version, Designer) lose their labels first
    if (toolbarFits(bar)) return;
    bar.classList.remove('compact-minor');
    bar.classList.add('compact');
    if (toolbarFits(bar)) return;
    if (tb.overflowBtn) tb.overflowBtn.hidden = false;
    const order = tb.groups.filter(g => g.spec.drop).sort((a, b) => a.spec.drop - b.spec.drop);
    for (const g of order) {
      g.el.hidden = true;
      if (toolbarFits(bar)) break;
    }
  }
  function toolbarFits(bar) {
    const cs = getComputedStyle(bar);
    const avail = bar.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    let need = 0;
    for (const el of bar.children) {
      if (el.hidden || el.classList.contains('tb-spacer')) continue;
      const m = getComputedStyle(el);
      need += el.offsetWidth + parseFloat(m.marginLeft) + parseFloat(m.marginRight);
    }
    return need + 16 <= avail;
  }

  function refreshToolbar() {
    if (!tb.el) return;
    const tool = currentTool();
    const selCount = currentSelection().length;
    for (const c of tb.controls) {
      const s = c.spec;
      let enabled;
      if (c.menu) enabled = s.menu().some(m => m && m !== '-' && m.command && C.isEnabled(m.command));
      else enabled = C.isEnabled(s.command) && (!s.needsSel || selCount > 0);
      c.el.disabled = !enabled;
      if (s.tool) {
        const on = tool === s.tool;
        c.el.classList.toggle('active', on);
        c.el.setAttribute('aria-pressed', String(on));
      } else if (s.toggle || s.panel) {
        c.el.setAttribute('aria-pressed', String(C.isChecked(s.command)));
      }
      const tip = s.panel ? `${C.isChecked(s.command) ? 'Hide' : 'Show'} ${s.label.toLowerCase()}` : (s.live ? liveLabel(s.command, s.label) : s.label);
      const full = c.menu ? tip : tipFor(tip, s.command);
      if (c.el.getAttribute('data-tip') !== full) c.el.setAttribute('data-tip', full);
    }
    if (tb.ltBtn) {
      const lt = currentLineType();
      const name = PID.LineTypes[lt].name;
      if (tb.ltBtn.dataset.type !== lt) {
        tb.ltBtn.dataset.type = lt;
        tb.ltBtn.innerHTML = PID.LineTypes.preview(lt, 26, 12) + UI.icon('chevron-down', 10, 'tb-caret');
      }
      tb.ltBtn.setAttribute('data-tip', `Line type: ${name}`);
      tb.ltBtn.setAttribute('aria-label', `Line type: ${name}`);
    }
    if (tb.exportBtn) {
      tb.exportBtn.disabled = !exportMenuItems().some(m => m !== '-' && C.isEnabled(m.command));
    }
    refreshZoom();
  }

  /* ================================================================================================================
   * Zoom controls (floating, bottom-right of the sheet)
   * ============================================================================================================== */

  const zc = { pct: null, btns: [] };

  function buildZoomControls() {
    const box = $('#zoom-controls');
    if (!box) return;
    box.textContent = '';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Zoom');
    zc.btns = [];
    const mk = (command, icon, label, pos) => {
      const b = noMouseFocus(UI.el('button', { class: 'icon-btn sm', type: 'button', 'aria-label': label, 'data-tip-pos': pos || 'top', html: UI.icon(icon, 15) }));
      b.addEventListener('click', () => { C.run(command); scheduleRefresh(); });
      zc.btns.push({ el: b, command, label });
      return b;
    };
    zc.pct = noMouseFocus(UI.el('button', { class: 'zc-pct', type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'Zoom level', 'data-tip': 'Zoom level', 'data-tip-pos': 'top' }, '100%'));
    zc.pct.addEventListener('click', () => UI.dropdown(zc.pct, zoomItems()));
    box.appendChild(mk('view.zoomOut', 'minus', 'Zoom out'));
    box.appendChild(zc.pct);
    box.appendChild(mk('view.zoomIn', 'plus', 'Zoom in'));
    box.appendChild(UI.el('span', { class: 'zc-sep', 'aria-hidden': 'true' }));
    box.appendChild(mk('view.zoomFit', 'fit', 'Zoom to fit', 'left'));
    refreshZoom();
  }

  function refreshZoom() {
    const text = `${Math.round(currentZoom() * 100)}%`;
    if (tb.zoomBtn && tb.zoomBtn.textContent !== text) tb.zoomBtn.textContent = text;
    if (tb.zoomBtn) tb.zoomBtn.disabled = !canZoomTo();
    if (zc.pct) { if (zc.pct.textContent !== text) zc.pct.textContent = text; zc.pct.disabled = !canZoomTo(); }
    for (const b of zc.btns) {
      b.el.disabled = !C.isEnabled(b.command);
      b.el.setAttribute('data-tip', tipFor(b.label, b.command));
    }
    const sz = $('#status-zoom');
    if (sz && sz.textContent !== text) sz.textContent = text;
  }

  /* ================================================================================================================
   * Side panels: resizers + collapse
   * ============================================================================================================== */

  const appEl = () => $('#app');
  const isCollapsed = side => !!(appEl() && appEl().classList.contains(PANEL[side].cls));

  function panelWidth(side) {
    const p = $(side === 'left' ? '#left-panel' : '#right-panel');
    const w = p ? p.getBoundingClientRect().width : 0;
    if (w > 0) return w;
    const v = parseFloat(getComputedStyle(appEl()).getPropertyValue(PANEL[side].prop));
    return v > 0 ? v : PANEL[side].min;
  }
  function maxWidth(side) {
    const other = side === 'left' ? 'right' : 'left';
    const otherW = isCollapsed(other) ? 0 : panelWidth(other) + 4;
    return Math.max(PANEL[side].min, Math.min(PANEL[side].max, window.innerWidth - otherW - MIN_CENTER - 4));
  }
  function setPanelWidth(side, w, persist) {
    const P = PANEL[side];
    const v = Math.round(PID.clamp(w, P.min, maxWidth(side)));
    appEl().style.setProperty(P.prop, v + 'px');
    const r = $(`#${side}-resizer`);
    if (r) r.setAttribute('aria-valuenow', String(v));
    if (persist) pref.set(P.pref, v);
    return v;
  }
  function resetPanelWidth(side) {
    appEl().style.removeProperty(PANEL[side].prop);
    pref.set(PANEL[side].pref, null);
    const r = $(`#${side}-resizer`);
    if (r) r.setAttribute('aria-valuenow', String(Math.round(panelWidth(side))));
    notifyLayout('resize');
  }

  const notifyLayout = (() => {
    let timer = null;
    return reason => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        bus.emit('layout:change', { reason });
        window.dispatchEvent(new Event('resize')); // modules that size themselves on window resize (canvas, palette)
      }, 30);
    };
  })();

  function initPanels() {
    const app = appEl();
    for (const side of ['left', 'right']) {
      const P = PANEL[side];
      const w = parseInt(pref.get(P.pref), 10);
      if (w > 0) setPanelWidth(side, w, false);
      if (pref.get(P.prefCollapsed) === '1') app.classList.add(P.cls);
      const r = $(`#${side}-resizer`);
      if (r) initResizer(r, side);
    }
    fitPanelsToWindow();
    window.addEventListener('resize', PID.debounce(fitPanelsToWindow, 120));
  }

  /* Narrow windows: fold the side panels automatically (right panel below 1100 px, palette below 760 px) so the
   * sheet keeps a usable size. Only panels folded this way are reopened when the window widens again; the user's own
   * choice (toolbar, Ctrl+B / Ctrl+Shift+B, the stored preference) always wins and is never overwritten. */
  const AUTO_FOLD = { right: 1100, left: 760 };
  const autoFolded = { left: false, right: false };
  const userChose = { left: false, right: false }; // explicit open/close while the window is narrow
  function fitPanelsToWindow() {
    const app = appEl();
    if (!app) return;
    let changed = false;
    for (const side of ['right', 'left']) {
      const narrow = window.innerWidth < AUTO_FOLD[side];
      if (!narrow) userChose[side] = false;
      if (narrow && !isCollapsed(side) && !userChose[side]) { app.classList.add(PANEL[side].cls); autoFolded[side] = true; changed = true; }
      else if (!narrow && autoFolded[side]) { app.classList.remove(PANEL[side].cls); autoFolded[side] = false; changed = true; }
    }
    if (changed) { notifyLayout('collapse'); scheduleRefresh(); }
  }

  function initResizer(el, side) {
    const P = PANEL[side];
    el.tabIndex = 0;
    el.setAttribute('aria-valuemin', String(P.min));
    el.setAttribute('aria-valuemax', String(P.max));
    el.setAttribute('aria-valuenow', String(Math.round(panelWidth(side))));
    el.title = 'Drag to resize · double-click to reset';
    let drag = null;
    el.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      drag = { x: e.clientX, w: panelWidth(side), id: e.pointerId };
      el.classList.add('dragging');
      document.body.classList.add('is-resizing');
    });
    el.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      setPanelWidth(side, side === 'left' ? drag.w + dx : drag.w - dx, false);
    });
    const end = e => {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      drag = null;
      el.classList.remove('dragging');
      document.body.classList.remove('is-resizing');
      setPanelWidth(side, panelWidth(side), true);
      notifyLayout('resize');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    el.addEventListener('dblclick', () => resetPanelWidth(side));
    el.addEventListener('keydown', e => {
      const step = e.shiftKey ? 48 : 16;
      const grow = side === 'left' ? 1 : -1; // ArrowRight widens the left panel and narrows the right one
      let w = null;
      if (e.key === 'ArrowLeft') w = panelWidth(side) - step * grow;
      else if (e.key === 'ArrowRight') w = panelWidth(side) + step * grow;
      else if (e.key === 'Home') w = P.min;
      else if (e.key === 'End') w = P.max;
      else if (e.key === 'Enter') { e.preventDefault(); resetPanelWidth(side); return; }
      if (w === null) return;
      e.preventDefault();
      e.stopPropagation();
      setPanelWidth(side, w, true);
      notifyLayout('resize');
    });
  }

  function setPanelCollapsed(side, collapsed) {
    const P = PANEL[side];
    if (!P || !appEl()) return;
    autoFolded[side] = false; // an explicit choice ends the automatic folding of this panel
    userChose[side] = true;
    if (isCollapsed(side) === !!collapsed) return;
    appEl().classList.toggle(P.cls, !!collapsed);
    pref.set(P.prefCollapsed, collapsed ? '1' : null);
    if (collapsed) {
      const panel = $(side === 'left' ? '#left-panel' : '#right-panel');
      if (panel && panel.contains(document.activeElement)) focusCanvas();
    }
    notifyLayout('collapse');
    scheduleRefresh();
  }
  const togglePanel = side => setPanelCollapsed(side, !isCollapsed(side));
  /** Open a folded panel for a moment, without making it the user's choice (js/guide.js). Returns the function that folds
   *  it again, or null when the panel is open already. */
  function peekPanel(side) {
    const P = PANEL[side], app = appEl();
    if (!P || !app || !isCollapsed(side)) return null;
    const auto = autoFolded[side], chose = userChose[side];
    const set = on => { app.classList.toggle(P.cls, on); notifyLayout('collapse'); scheduleRefresh(); };
    autoFolded[side] = false;
    userChose[side] = true; // a resize must not fold it meanwhile
    set(false);
    return () => {
      autoFolded[side] = auto;
      userChose[side] = chose;
      if (!isCollapsed(side)) set(true);
      fitPanelsToWindow(); // the window may have become wide enough
    };
  }

  /* ================================================================================================================
   * Right-panel tabs
   * ============================================================================================================== */

  function normTab(name) {
    if (name && typeof name === 'object') name = name.tab || name.name;
    name = String(name || '');
    return TABS[name] ? name : (TAB_ALIASES[name] || null);
  }

  function switchTab(name, opts = {}) {
    const tab = normTab(name);
    if (!tab) return false;
    const changed = tab !== state.tab;
    state.tab = tab;
    $$('#right-tabs [data-tab]').forEach(b => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && opts.focus) b.focus();
    });
    for (const key of Object.keys(TABS)) {
      const pane = document.getElementById(TABS[key]);
      if (!pane) continue;
      pane.hidden = key !== tab;
      pane.classList.toggle('active', key === tab);
    }
    if (opts.persist !== false) pref.set(PREF.tab, tab);
    if (opts.reveal !== false && isCollapsed('right')) setPanelCollapsed('right', false);
    if (changed) bus.emit('tab:change', tab);
    return true;
  }

  function initTabs() {
    const bar = $('#right-tabs');
    if (!bar) return;
    bar.addEventListener('click', e => {
      const b = e.target.closest('[data-tab]');
      if (b) switchTab(b.dataset.tab);
    });
    bar.addEventListener('keydown', e => {
      const tabs = $$('[data-tab]', bar);
      const i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      let j = null;
      if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = tabs.length - 1;
      if (j === null) return;
      e.preventDefault();
      switchTab(tabs[j].dataset.tab, { focus: true });
    });
    bus.on('panel:show', t => switchTab(t));
    switchTab(normTab(pref.get(PREF.tab)) || 'props', { persist: false, reveal: false });
  }

  /* ================================================================================================================
   * Status bar, project title, save state
   * ============================================================================================================== */

  function setHint(t) {
    const el = $('#status-hint');
    if (!el) return;
    const text = typeof t === 'string' ? t : (t && (t.text || t.message)) || '';
    el.textContent = text || (C.has('help.commandPalette') ? 'Ready · Ctrl+K finds any command' : 'Ready');
    el.title = text;
  }

  const fmt1 = v => { const s = (Math.round(v * 10) / 10).toFixed(1); return s === '-0.0' ? '0.0' : s; };
  const renderCursor = perFrame(() => {
    const el = $('#status-cursor');
    if (!el) return;
    const p = state.cursor;
    if (!p || !isFinite(+p.x) || !isFinite(+p.y)) { el.innerHTML = '<span class="k">X</span> –<span class="k">Y</span> –'; return; }
    el.innerHTML = `<span class="k">X</span>${fmt1(+p.x / PID.MM)}<span class="k">Y</span>${fmt1(+p.y / PID.MM)}<span class="k">mm</span>`;
  });

  function describeItem(it) {
    const d = doc();
    switch (it.type) {
      case 'component': {
        const def = d ? d.symbolDef(it) : PID.Symbols.get(it.symbol);
        const name = def ? def.name : 'Component';
        return it.tag ? `${it.tag} · ${name}` : name;
      }
      case 'pipe': return it.lineNo ? `Line ${it.lineNo}` : `${PID.LineTypes.get(it.lineType).name} line`;
      case 'text': return 'Text';
      case 'shape': return it.shape === 'line' ? 'Line' : it.shape === 'ellipse' ? 'Ellipse' : 'Rectangle';
      case 'block': return it.kind === 'equipmentTable' ? 'Equipment table' : 'Note';
      default: return '1 item';
    }
  }
  function refreshSelection() {
    const el = $('#status-sel');
    if (!el) return;
    const ids = currentSelection();
    const d = doc();
    if (!ids.length) { el.textContent = ''; return; }
    if (ids.length === 1) {
      const it = d && d.get(ids[0]);
      el.textContent = `${it ? describeItem(it) : '1 item'} selected`;
    } else {
      el.textContent = `${ids.length} items selected`;
    }
  }

  const refreshCounts = PID.debounce(() => {
    const el = $('#status-count');
    const d = doc();
    if (!el || !d) return;
    let comps = 0, lines = 0;
    for (const it of d.items) {
      if (it.type === 'component') comps++;
      else if (it.type === 'pipe') lines++;
    }
    el.textContent = `${plural(comps, 'component')} · ${plural(lines, 'line')}`;
  }, 120);

  function historyPending() {
    const H = PID.History;
    if (!H) return false;
    try {
      const p = H.pending;
      return typeof p === 'function' ? !!p.call(H) : !!p;
    } catch (e) { return false; }
  }
  const BACKENDS = { indexeddb: 'IndexedDB', localstorage: 'local storage', memory: 'memory only' };
  const SAVE_CLASSES = ['save-state', 'save-idle', 'save-saved', 'save-saving', 'save-error', 'save-memory'];

  /** {kind: idle|saved|saving|error|memory, text (status bar), short (top bar), tip} */
  function saveInfo() {
    const S = PID.Store, H = PID.History;
    const backend = S && S.backend;
    if (!S || backend === 'memory') {
      return {
        kind: 'memory', text: 'Not persisted', short: 'Not persisted',
        tip: 'Browser storage is unavailable — changes live only in this tab. Export the project (File › Export) to keep it.',
      };
    }
    let hs = null;
    if (H && typeof H.saveState === 'function') hs = safe(() => H.saveState(), null);
    if (hs && hs.time > 0 && (!state.lastSaved || hs.time > state.lastSaved)) state.lastSaved = hs.time;
    if (hs && hs.state === 'error') {
      return { kind: 'error', text: 'Save failed — retrying', short: 'Not saved', tip: 'Saving to browser storage failed. It is retried automatically — click to retry now.' };
    }
    const file = PID.FileLink && PID.FileLink.status ? PID.FileLink.status() : { state: 'none' };
    if (file.state === 'paused') return { kind: 'error', text: 'File not up to date', short: 'File not up to date', tip: `${file.why} Click to put it right.`, fix: () => PID.FileLink.repair() };
    if (historyPending() || (hs && (hs.state === 'saving' || hs.state === 'pending'))) {
      return { kind: 'saving', text: 'Saving…', short: 'Saving…', tip: 'Saving your changes in this browser' };
    }
    if (file.state === 'active' && file.error) return { kind: 'error', text: 'File not up to date', short: 'File not up to date', tip: `${file.text} Your changes are saved in this browser. Click to try it now.`, fix: () => PID.FileLink.writeNow() };
    if (file.state === 'active' && PID.FileLink.pending()) return { kind: 'saving', text: 'Saving to file…', short: 'Saving…', tip: `Your changes are saved in this browser and are being written to "${file.fileName}"` };
    if (state.lastSaved) {
      return {
        kind: 'saved', text: `Saved ${hhmm(state.lastSaved)}`, short: 'Saved',
        tip: `All changes are saved in this browser (${BACKENDS[backend] || backend || 'local storage'})${file.state === 'active' ? ` and in "${file.fileName}"` : ''} — ${PID.fmtDate(state.lastSaved)}`,
      };
    }
    return { kind: 'idle', text: '', short: '', tip: '' };
  }

  function refreshSave() {
    const info = saveInfo();
    state.saveKind = info.kind;
    state.saveFix = info.fix || null;
    for (const [sel, label] of [['#status-save', info.text], ['#save-status', info.short]]) {
      const el = $(sel);
      if (!el) continue;
      if (!el.classList.contains(`save-${info.kind}`) || el.textContent !== label) {
        el.classList.remove(...SAVE_CLASSES);
        if (label) el.classList.add('save-state', `save-${info.kind}`);
        el.textContent = label;
      }
      if (info.tip) el.title = info.tip; else el.removeAttribute('title');
    }
  }
  /** Clicking the save state retries a failed save right away. */
  function onSaveStatusClick() {
    if (state.saveFix) { state.saveFix(); return; }
    if (state.saveKind !== 'error') return;
    const H = PID.History;
    if (H && typeof H.flush === 'function') {
      safe(() => { const r = H.flush(); if (r && r.then) r.then(refreshSave, refreshSave); });
      refreshSave();
    }
  }

  /** projects.js renders the inline-editable project title; the shell only draws a plain one without it. */
  const projectsOwnTitle = () => !!(PID.Projects && typeof PID.Projects.init === 'function' && state.failures.indexOf('Projects') < 0);

  function refreshProjectTitle() {
    const el = $('#project-title');
    if (!el || projectsOwnTitle()) return;
    const p = PID.app.project;
    const d = doc();
    const tb = d && d.sheet && d.sheet.titleBlock;
    const name = (p && p.name) || (tb && tb.project) || 'Untitled drawing';
    document.title = `${name} — P&ID Designer`;
    const sheet = d && d.sheet ? `${d.sheet.size === 'Custom' ? 'Custom size' : d.sheet.size} · ${d.sheet.orientation === 'portrait' ? 'portrait' : 'landscape'}` : '';
    const key = `${name}|${sheet}`;
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.textContent = '';
    el.appendChild(UI.el('div', { class: 'app-title', title: name },
      UI.el('span', { class: 'app-title-name' }, name),
      sheet ? UI.el('span', { class: 'app-title-meta' }, sheet) : null));
  }

  function initStatusbar() {
    setHint('');
    state.cursor = null;
    renderCursor();
    bus.on('status', t => setHint(t));
    bus.on('cursor:move', p => { state.cursor = p || null; renderCursor(); });
    bus.on('view:change', v => { if (v && +v.zoom > 0) state.zoom = +v.zoom; refreshZoom(); });
    bus.on('selection:change', ids => {
      state.selection = Array.isArray(ids) ? ids.slice() : [];
      refreshSelection();
      scheduleRefresh();
    });
    bus.on('tool:change', e => {
      const opts = e && typeof e === 'object' ? e.opts : null;
      if (e && e.name === 'pipe' && opts && PID.LineTypes[opts.lineType]) state.lineType = opts.lineType;
      scheduleRefresh();
    });
    bus.on('history:change', () => { scheduleRefresh(); refreshSave(); });
    bus.on('history:save', e => { if (e && e.time > 0 && (!state.lastSaved || e.time > state.lastSaved)) state.lastSaved = e.time; refreshSave(); });
    bus.on('linetype:change', t => {
      const type = typeof t === 'string' ? t : (t && (t.type || t.lineType));
      if (type && PID.LineTypes[type]) state.lineType = type;
      scheduleRefresh();
    });
    bus.on('doc:change', e => {
      refreshCounts();
      if (e && (e.kind === 'remove' || e.kind === 'reset' || e.kind === 'update')) refreshSelection();
      if (e && (e.kind === 'sheet' || e.kind === 'reset')) refreshProjectTitle();
      scheduleRefresh();
    });
    bus.on('doc:loaded', () => { refreshCounts(); refreshSelection(); refreshProjectTitle(); scheduleRefresh(); });
    bus.on('doc:commit', () => { setTimeout(refreshSave, 0); scheduleRefresh(); });
    bus.on('project:saved', e => { state.lastSaved = (e && (e.time || e.updatedAt)) || Date.now(); refreshSave(); });
    bus.on('project:opened', p => {
      state.lastSaved = (p && p.updatedAt) || null;
      refreshProjectTitle(); refreshSave(); refreshCounts(); scheduleRefresh();
    });
    bus.on('project:renamed', () => { refreshProjectTitle(); scheduleRefresh(); });
    for (const e of ['filelink:change', 'filelink:progress']) bus.on(e, () => refreshSave());
    bus.on('versions:change', () => scheduleRefresh());
    bus.on('library:change', () => scheduleRefresh());
    bus.on('designer:open', () => scheduleRefresh());
    bus.on('designer:close', () => scheduleRefresh());
    setInterval(refreshSave, 2000); // safety net: reconcile with History.pending / Store.backend changes
    for (const sel of ['#save-status', '#status-save']) { const el = $(sel); if (el) el.addEventListener('click', onSaveStatusClick); }
    refreshCounts();
    refreshSelection();
    refreshSave();
    refreshProjectTitle();
  }

  function initTopbar() {
    const top = $('#topbar');
    if (top) {
      top.addEventListener('click', e => {
        const b = e.target.closest('[data-command]');
        if (!b || !top.contains(b) || b.closest('#menubar')) return;
        C.run(b.dataset.command);
        scheduleRefresh();
      });
    }
    const theme = $('#theme-btn');
    if (theme) noMouseFocus(theme);
    applyTheme(state.theme, { silent: true });
  }

  /* ================================================================================================================
   * Theme
   * ============================================================================================================== */

  function systemTheme() {
    try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch (e) { return 'light'; }
  }
  function initialTheme() {
    const t = pref.get(PREF.theme);
    return t === 'dark' || t === 'light' ? t : systemTheme();
  }
  function applyTheme(t, opts = {}) {
    t = t === 'dark' ? 'dark' : 'light';
    const root = document.documentElement;
    const changed = state.theme !== t || root.getAttribute('data-theme') !== t;
    state.theme = t;
    root.setAttribute('data-theme', t);
    if (opts.persist) pref.set(PREF.theme, t);
    const btn = $('#theme-btn');
    if (btn) {
      const tip = t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      btn.innerHTML = UI.icon(t === 'dark' ? 'sun' : 'moon', 16);
      btn.setAttribute('data-tip', tip);
      btn.setAttribute('aria-label', tip);
    }
    if (changed && !opts.silent) bus.emit('theme:change', t);
    if (state.ready) scheduleRefresh();
  }
  function toggleTheme() { applyTheme(state.theme === 'dark' ? 'light' : 'dark', { persist: true }); }
  (function watchSystemTheme() {
    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = () => { if (!pref.get(PREF.theme)) applyTheme(mq.matches ? 'dark' : 'light'); };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    } catch (e) { /* matchMedia unavailable */ }
  })();

  /* ================================================================================================================
   * Keyboard — the one global dispatcher
   * ============================================================================================================== */

  // Ctrl+<key> browser defaults that would act on the app page itself (save page, open file, print the UI, bookmark,
  // select all UI text, find in page, view source ...). Navigation keys (Ctrl+L, Ctrl+T, Ctrl+R ...) stay untouched.
  const BLOCKED_CTRL_KEYS = new Set(['S', 'O', 'P', 'D', 'A', 'F', 'G', 'E', 'K', 'U', 'B']);

  function onKeyDown(e) {
    if (e.defaultPrevented || e.isComposing) return;
    if (isModalOpen()) return;              // the modal handles its own keys
    if (UI.isMenuOpen && UI.isMenuOpen()) return; // menus take every key while open
    if (UI.isTyping(e)) {
      if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const t = e.target;
        if (t && t !== document.body && typeof t.blur === 'function') { e.preventDefault(); t.blur(); focusCanvas(); }
      }
      return;
    }
    if (e.key === 'F10' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      openMenu(0, { focusFirst: true });
      return;
    }
    const ed = editor();
    if (ed && typeof ed.handleKey === 'function') {
      let handled = false;
      try { handled = !!ed.handleKey(e); } catch (err) { console.error('[PID.App] Editor.handleKey failed:', err); }
      if (handled) { e.preventDefault(); scheduleRefresh(); return; }
    }
    const name = C.match(e);
    if (name) {
      e.preventDefault();
      C.run(name);
      scheduleRefresh();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key || '';
      // never let the browser zoom the whole page — zoom the drawing instead
      if (k === '+' || k === '=' || e.code === 'NumpadAdd') { e.preventDefault(); C.run('view.zoomIn'); return; }
      if (k === '-' || k === '_' || e.code === 'NumpadSubtract') { e.preventDefault(); C.run('view.zoomOut'); return; }
      if (k === '0' || e.code === 'Numpad0') { e.preventDefault(); C.run('view.zoom100'); return; }
      if (k.length === 1 && BLOCKED_CTRL_KEYS.has(k.toUpperCase())) e.preventDefault();
    }
  }

  function initKeyboard() {
    window.addEventListener('keydown', onKeyDown);
    // Ctrl+wheel (and trackpad pinch) must never zoom the whole page — that would break the layout. Listeners on the
    // canvas run first (bubble order), so the editor still sees the event and zooms the drawing.
    window.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) e.preventDefault(); }, { passive: false });
  }

  /* ================================================================================================================
   * Help dialogs
   * ============================================================================================================== */

  const GROUP_NAMES = {
    file: 'File', edit: 'Edit', tool: 'Drawing tools', view: 'View', insert: 'Insert', pipe: 'Pipes',
    history: 'History & versions', tools: 'Tools & library', help: 'Help', docs: 'Documents',
    sim: 'Process simulation', sheets: 'Sheets', process: 'Process data & calcs',
  };
  const GROUP_ORDER = ['file', 'edit', 'tool', 'pipe', 'view', 'insert', 'sheets', 'history', 'tools', 'process', 'docs', 'sim', 'help'];
  // keys that only work inside a mode (handled by the mode itself, not by PID.Commands)
  const MODE_ROWS = [
    ['While simulating', [
      ['Play / pause', [{ k: 'P' }]], ['Step', [{ k: 'S' }]], ['Slower / faster', [{ k: ',' }, '|', { k: '.' }]],
      ['Operate / trace down / trace up / what-if', [{ k: 'O' }, { k: 'D' }, { k: 'U' }, { k: 'W' }]], ['Leave a mode or panel', [{ k: 'Esc' }]],
    ]],
    ['In the 3D view', [
      ['Walk: move / turn', [{ k: 'W' }, { k: 'A' }, { k: 'S' }, { k: 'D' }, '|', 'arrow keys']],
      ['Walk, plot plan, measure, clash check', [{ k: 'W' }, { k: 'P' }, { k: 'M' }, { k: 'C' }, 'when the 3D view has focus']],
      ['X-ray, section cut, labels', [{ k: 'X' }, { k: 'K' }, { k: 'L' }]], ['Mouse-look while walking', [{ k: 'Enter' }]], ['Leave walk / tool', [{ k: 'Esc' }]],
    ]],
  ];

  /** <kbd> sequence for one shortcut string, e.g. 'Ctrl+Shift+Z' -> Ctrl + Shift + Z. */
  function comboNode(sc) {
    const p = C.parse(sc);
    const parts = [];
    if (p.ctrl) parts.push('Ctrl');
    if (p.alt) parts.push('Alt');
    if (p.shift) parts.push('Shift');
    parts.push(C.format(p.key) || p.key);
    const el = UI.el('span', { class: 'sc-combo' });
    parts.forEach((k, i) => {
      if (i) el.appendChild(UI.el('span', { class: 'sc-plus' }, '+'));
      el.appendChild(UI.el('kbd', { class: 'kbd' }, k));
    });
    return el;
  }
  function keysNode(tokens) {
    const wrap = UI.el('span', { class: 'sc-keys' });
    tokens.forEach(t => {
      if (t === '|') wrap.appendChild(UI.el('span', { class: 'sc-or' }, 'or'));
      else if (t && t.sc) wrap.appendChild(comboNode(t.sc));
      else if (t && t.k) wrap.appendChild(UI.el('kbd', { class: 'kbd' }, t.k));
      else wrap.appendChild(UI.el('span', { class: 'sc-text' }, String(t)));
    });
    return wrap;
  }

  const MOUSE_ROWS = [
    ['Zoom in / out', [{ k: 'Wheel' }]],
    ['Pan the sheet', [{ k: 'Space' }, '+ drag', '|', 'middle-button drag']],
    ['Connect two components', ['drag from a port']],
    ['Insert a valve into a pipe', ['drop it on the pipe']],
    ['Edit text, tag or label', ['double-click']],
    ['Add to / remove from selection', [{ k: 'Shift' }, '+ click']],
    ['Select with a box', ['drag on empty sheet']],
    ['Context menu', ['right-click']],
  ];

  function showShortcuts() {
    if ($('.modal-shortcuts')) return;
    const groups = new Map();
    for (const c of C.all()) {
      if (!c.shortcut || !c.shortcut.length || c.hidden) continue;
      const g = c.group || c.name.split('.')[0];
      if (!groups.has(g)) groups.set(g, []);
      // undo / redo carry the step in their label ('Undo Move P-101'); the dialog shows the plain action
      const label = c.name === 'edit.undo' ? 'Undo' : c.name === 'edit.redo' ? 'Redo' : String(c.label || c.name).replace(/…$/, '');
      groups.get(g).push({ label, tokens: c.shortcut.reduce((a, sc, i) => a.concat(i ? ['|'] : [], [{ sc }]), []) });
    }
    const order = Array.from(groups.keys()).sort((a, b) => {
      const ia = GROUP_ORDER.indexOf(a), ib = GROUP_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
    const cols = UI.el('div', { class: 'sc-columns' });
    const addGroup = (title, rows) => {
      const g = UI.el('section', { class: 'sc-group' }, UI.el('h3', { class: 'sc-group-title' }, title));
      rows.forEach(r => g.appendChild(UI.el('div', { class: 'sc-row', dataset: { search: `${title} ${r.label}`.toLowerCase() } },
        UI.el('span', { class: 'sc-label' }, r.label), keysNode(r.tokens))));
      cols.appendChild(g);
    };
    order.forEach(g => addGroup(GROUP_NAMES[g] || (g.charAt(0).toUpperCase() + g.slice(1)), groups.get(g)));
    MODE_ROWS.forEach(([title, rows]) => addGroup(title, rows.map(([label, tokens]) => ({ label, tokens }))));
    addGroup('Mouse',MOUSE_ROWS.map(([label, tokens]) => ({ label, tokens })));

    const empty = UI.el('div', { class: 'empty-state sc-empty', hidden: true }, 'No matching shortcuts.');
    const search = UI.el('input', { class: 'input', type: 'search', placeholder: 'Search shortcuts…', 'aria-label': 'Search shortcuts', spellcheck: 'false' });
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      let any = false;
      $$('.sc-group', cols).forEach(g => {
        let n = 0;
        $$('.sc-row', g).forEach(r => { const on = !q || r.dataset.search.indexOf(q) >= 0; r.hidden = !on; if (on) n++; });
        g.hidden = !n;
        if (n) any = true;
      });
      empty.hidden = any;
    });
    const body = UI.el('div', { class: 'sc-body' },
      UI.el('div', { class: 'input-affix sc-search' }, iconNode('search', 14), search),
      cols, empty,
      UI.el('div', { class: 'sc-foot' }, 'Shortcuts are ignored while you type in a field. Press ', UI.el('kbd', { class: 'kbd' }, 'Esc'), ' to leave the field.'));
    UI.modal({ title: 'Keyboard shortcuts', body, width: 780, className: 'modal-shortcuts', buttons: [{ label: 'Close', primary: true }] });
  }

  function showQuickStart() {
    if ($('.modal-quickstart')) return;
    const pipeKey = shortcutText('tool.pipe');
    const steps = [
      ['component', 'Drag components onto the sheet', 'Browse or search the library on the left and drag a valve, pump or vessel onto the drawing — or click it, then click the sheet to place it.'],
      ['pipe', 'Connect ports with the pipe tool', `${pipeKey ? `Press ${pipeKey} or pick` : 'Pick'} the pipe tool (choose the line type next to it), then drag from one port to another. Drop a valve onto a pipe to insert it.`],
      ['sliders', 'Edit properties on the right', 'Select anything to change its tag, size, line number or colour. With nothing selected, the Properties tab edits the sheet and title block.'],
      ['history', 'History and versions', 'Every change is kept: the History tab lets you step back to any point. Save named versions and issue revisions in the Versions tab.'],
      ['pen-tool', 'Create your own components', 'Open Tools › Component designer to draw a symbol with ports. It appears under “My Components” in the palette.'],
      ['sparkles', 'Let the app do the engineering', 'Describe a process to the Assistant and it is drawn for you. Check finds and fixes mistakes, Simulate runs the plant live, Process sizes lines and pumps, and Documents writes the datasheets, loop sheets and HAZOP. Press Ctrl+K to find any command.'],
    ];
    const list = UI.el('ol', { class: 'qs-steps' });
    steps.forEach(([icon, title, text], i) => list.appendChild(UI.el('li', { class: 'qs-step' },
      UI.el('span', { class: 'qs-icon', html: UI.icon(icon, 18) }),
      UI.el('div', { class: 'qs-copy' },
        UI.el('div', { class: 'qs-title' }, UI.el('span', { class: 'qs-num' }, String(i + 1)), title),
        UI.el('div', { class: 'qs-text' }, text)))));
    const body = UI.el('div', { class: 'qs-body' },
      UI.el('p', { class: 'qs-lead' }, 'Draw piping & instrumentation diagrams on a real drawing sheet — everything runs offline and is saved in this browser.'),
      list);
    UI.modal({
      title: 'Welcome to P&ID Designer', body, width: 580, className: 'modal-quickstart',
      buttons: [
        { label: 'Keyboard shortcuts', left: true, icon: 'keyboard', onClick: () => { setTimeout(showShortcuts, 0); } },
        ...(C.has('help.tour') ? [{ label: 'Take the tour', icon: 'play', onClick: () => { setTimeout(() => C.run('help.tour'), 0); } }] : []),
        { label: 'Get started', primary: true },
      ],
    });
  }
  function maybeShowQuickStart() {
    if (pref.get(PREF.quickstart)) return;
    pref.set(PREF.quickstart, '1');
    if (isModalOpen()) return;
    showQuickStart();
  }

  function showAbout() {
    if ($('.modal-about')) return;
    const all = PID.Symbols.all();
    const custom = all.filter(d => d.custom).length;
    const backend = PID.Store && PID.Store.backend;
    const storage = !PID.Store ? 'Unavailable' : backend === 'indexeddb' ? 'IndexedDB (this browser)' :
      backend === 'localstorage' ? 'Local storage (this browser)' : backend === 'memory' ? 'Memory only — not persisted' : (backend || 'Unknown');
    const logo = $('#brand .brand-logo');
    const facts = [
      ['Version', PID.version || '1.0.0'],
      ['Symbol library', `${all.length - custom} built-in · ${custom} custom`],
      ['Line types', String(PID.LineTypes.order.length)],
      ['Storage', storage],
      ['Standards', 'ISA-5.1 / ISO 10628 style symbols'],
    ];
    const grid = UI.el('dl', { class: 'about-facts' });
    facts.forEach(([k, v]) => { grid.appendChild(UI.el('dt', null, k)); grid.appendChild(UI.el('dd', null, v)); });
    const body = UI.el('div', { class: 'about' },
      UI.el('div', { class: 'about-logo', html: logo ? logo.outerHTML : '' }),
      UI.el('div', { class: 'about-name' }, 'P&ID Designer'),
      UI.el('div', { class: 'about-tag' }, 'Piping & Instrumentation Diagram editor'),
      grid,
      UI.el('p', { class: 'about-note' }, 'Runs entirely in your browser — no server, no network access, no tracking. Projects, versions and your component library stay on this computer.'),
      UI.el('p', { class: 'about-note' }, 'Press ', UI.el('kbd', { class: 'kbd' }, '?'), ' at any time for keyboard shortcuts.'));
    UI.modal({ title: 'About', body, width: 440, className: 'modal-about', buttons: [{ label: 'Close', primary: true }] });
  }

  /* ================================================================================================================
   * Refresh, unload guard, public API
   * ============================================================================================================== */

  function refreshAll() {
    safe(() => refreshToolbar());
    safe(() => refreshSelection());
    safe(() => refreshSave());
    safe(() => refreshProjectTitle());
    refreshCounts();
  }
  const scheduleRefresh = perFrame(() => { if (state.ready || tb.el) refreshAll(); });

  window.addEventListener('beforeunload', e => {
    const file = !!(PID.FileLink && PID.FileLink.pending && PID.FileLink.pending());
    if (!historyPending() && !file) return;
    const H = PID.History;
    if (H && typeof H.flush === 'function') safe(() => H.flush());
    if (file) safe(() => { PID.FileLink.writeNow(); });
    e.preventDefault();
    e.returnValue = '';
  });

  PID.App = {
    get ready() { return state.ready; },
    get failed() { return state.failed; },
    get failures() { return state.failures.slice(); },
    get missing() { return state.missing.slice(); },
    get theme() { return state.theme; },
    get tab() { return state.tab; },
    boot,
    refresh: () => scheduleRefresh(),
    switchTab,
    setTheme: t => applyTheme(t, { persist: true }),
    toggleTheme,
    setPanelCollapsed,
    togglePanel,
    peekPanel,
    isPanelCollapsed: isCollapsed,
    openMenu,
    setStatus: setHint,
    showShortcuts,
    showQuickStart,
    showAbout,
    layoutToolbar,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else setTimeout(boot, 0);
})(window.PID);
