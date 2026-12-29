/* P&ID Designer — live process simulation mode (PID.Sim).
 *
 * UI on top of the engine in js/sim-model.js (PID.SimModel). The drawing is never modified: the simulation keeps its
 * own state (valve positions, pump states, levels, controller set points …) keyed by item id, so the drawing can be
 * edited while the simulation runs and the user's choices carry over to the rebuilt network.
 *
 *   command 'view.simulate' (Alt+M, View menu, toolbar 'Simulate')
 *   editor tool 'sim'      click valves to open / close, pumps to start / stop, CVs / controllers / tanks / feeds for a
 *                          popover; drag pans; right-click = trace / what-if / failure menu
 *   overlay layer 'sim'    animated flow (dashes in flow direction, coloured by fluid), dead legs greyed out,
 *                          blocked-in sections, valve / pump / vessel / instrument badges, trace highlight
 *   #center .sim-bar       transport (play / pause / step / speed / reset), interaction modes, exit
 *   #center .sim-dock      Plant (warnings, vessels, controllers, pumps, streams), Events (log), Analysis (trace, what-if)
 *   3D view                pipes / machines coloured by their live state (pulsing while flowing)
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const bus = PID.bus;
  const C = PID.Commands;
  const SVGNS = 'http://www.w3.org/2000/svg';
  const LS_KEY = 'pid.sim';

  const SPEEDS = [1, 10, 60, 300, 1200];
  const MODES = [
    { id: 'interact', label: 'Operate', icon: 'select', key: 'O', tip: 'Click valves, pumps and controllers to operate them' },
    { id: 'down', label: 'Where does it go?', short: 'Trace ↓', icon: 'sim-down', key: 'D', tip: 'Click an item or line to trace where its flow goes' },
    { id: 'up', label: 'Where does it come from?', short: 'Trace ↑', icon: 'sim-up', key: 'U', tip: 'Click an item or line to trace where its flow comes from' },
    { id: 'whatif', label: 'What if this fails?', short: 'What if', icon: 'sim-zap', key: 'W', tip: 'Click a valve, pump, instrument or feed to see what happens when it fails' },
  ];
  const STATE_COLORS = { stagnant: '#64748b', isolated: '#cbd5e1', blocked: '#dc2626', trace: '#c026d3', what: '#f59e0b' };
  const SEV_ORDER = { alarm: 0, action: 1, warn: 1, user: 2, info: 3 };

  const ICONS = {
    sim: '<path d="M3 12h3.5l2.5-6 4 12 3-9 2 3H21"/>',
    pause: '<rect x="6.5" y="5" width="3.6" height="14" rx="1"/><rect x="13.9" y="5" width="3.6" height="14" rx="1"/>',
    'sim-step': '<path d="M6 5.5v13l8.5-6.5z"/><path d="M18 5.5v13"/>',
    'sim-down': '<path d="M4 7h9a4 4 0 0 1 4 4v8"/><path d="M13.5 15.5L17 19l3.5-3.5"/><circle cx="4" cy="7" r="1.6"/>',
    'sim-up': '<path d="M20 17h-9a4 4 0 0 1-4-4V5"/><path d="M3.5 8.5L7 5l3.5 3.5"/><circle cx="20" cy="17" r="1.6"/>',
    'sim-zap': '<path d="M13 2.5L4.5 13.5H11l-1 8 8.5-11H12z"/>',
    'sim-drop': '<path d="M12 3.5s6 6.4 6 10.5a6 6 0 0 1-12 0c0-4.1 6-10.5 6-10.5z"/>',
  };

  const S = {
    inited: false, active: false, m: null, st: null, an: null, playing: false, speed: 60, mode: 'interact',
    trace: null, what: null, focusId: null, hoverId: null, raf: 0, lastFrame: 0, acc: 0, lastUi: 0, lastOv: 0,
    rebuildTimer: 0, prevTool: null, dockOpen: true, tab: 'plant', evFilter: 'all', pop: null, dockSig: '',
    ov: null, els: {}, mats3d: new Map(), touched3d: new Set(), evRendered: -1, warnSig: '', analysisSig: '',
  };

  const M = () => PID.SimModel;
  const editor = () => PID.Editor || null;
  const doc = () => (PID.app && PID.app.doc) || null;
  const isNum = v => typeof v === 'number' && isFinite(v);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const esc = s => PID.escapeHTML ? PID.escapeHTML(String(s == null ? '' : s)) : String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const el = (tag, attrs, ...kids) => UI.el(tag, attrs, ...kids);
  const icon = (n, s) => UI.icon(n, s || 16);
  const safe = (fn, fb) => { try { return fn(); } catch (e) { console.warn('[PID.Sim]', e); return fb; } };

  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
      if (SPEEDS.indexOf(p.speed) >= 0) S.speed = p.speed;
      if (typeof p.dockOpen === 'boolean') S.dockOpen = p.dockOpen;
    } catch (e) { /* storage unavailable */ }
  }
  function savePrefs() {
    try { localStorage.setItem(LS_KEY, JSON.stringify({ speed: S.speed, dockOpen: S.dockOpen })); } catch (e) { /* ignore */ }
  }

  /* ================================================================================================================
   * Lifecycle
   * ============================================================================================================== */

  function init() {
    if (S.inited) return;
    S.inited = true;
    for (const k in ICONS) if (!UI.hasIcon(k)) UI.registerIcon(k, ICONS[k]);
    loadPrefs();
    registerCommands();
    if (editor() && editor().registerTool) editor().registerTool('sim', SimTool);
    bus.on('doc:change', () => { if (S.active) scheduleRebuild(); });
    // a different drawing restarts the simulation; undo / redo / restore keep the operator's state
    bus.on('doc:loaded', e => { if (S.active) scheduleRebuild(!e || /^(open|new|import)$/.test(e.reason || '')); });
    bus.on('view:change', () => { if (S.active) { drawOverlay(true); placePopover(); } });
    bus.on('theme:change', () => { if (S.active) drawOverlay(true); });
    bus.on('tool:change', e => { if (S.active) onToolChange(e && e.name); });
    bus.on('view3d:change', () => { if (S.active) { if (!(PID.View3D && PID.View3D.isActive())) restore3D(); sync3D(true); updateBar(); } });
    bus.on('project:opened', () => { if (S.active) stop(); });
  }

  function registerCommands() {
    const reg = (name, def) => C.register(name, Object.assign({ group: 'sim' }, def));
    const on = () => S.active;
    reg('view.simulate', {
      label: 'Process simulation', icon: 'sim', shortcut: 'Alt+M',
      enabled: () => !!(M() && doc()), checked: () => S.active, run: () => toggle(),
    });
    reg('sim.playPause', { label: 'Play / pause simulation', icon: 'play', enabled: on, run: () => setPlaying(!S.playing) });
    reg('sim.step', { label: 'Step simulation', icon: 'sim-step', enabled: on, run: () => stepOnce() });
    reg('sim.reset', { label: 'Reset simulation', icon: 'restore', enabled: on, run: () => reset() });
    reg('sim.traceDown', { label: 'Where does this flow go?', icon: 'sim-down', enabled: on, run: a => modeOrTrace('down', a) });
    reg('sim.traceUp', { label: 'Where does this flow come from?', icon: 'sim-up', enabled: on, run: a => modeOrTrace('up', a) });
    reg('sim.whatIf', { label: 'What if this fails?', icon: 'sim-zap', enabled: on, run: a => modeOrTrace('whatif', a) });
    reg('sim.clear', { label: 'Clear trace / analysis', icon: 'x', enabled: () => S.active && !!(S.trace || S.what), run: () => clearAnalysis() });
    reg('sim.exportLog', { label: 'Export simulation event log…', icon: 'download', enabled: () => S.active && !!(S.st && S.st.events.length), run: () => exportLog() });
  }

  function toggle() { if (S.active) stop(); else start(); }

  function start() {
    if (S.active) return true;
    if (!M()) { UI.toast('The simulation engine (js/sim-model.js) is not loaded.', { type: 'error' }); return false; }
    const d = doc();
    if (!d) return false;
    const m = safe(() => M().build(d), null);
    if (!m) { UI.toast('This drawing could not be simulated.', { type: 'error' }); return false; }
    S.m = m;
    S.st = M().initState(m);
    S.st.sol = M().solve(m, S.st);
    S.an = M().analyze(m, S.st, S.st.sol);
    S.active = true;
    S.trace = null; S.what = null; S.focusId = null; S.evRendered = -1;
    S.mode = 'interact';
    userEvent('info', null, '', `Simulation started — ${describeNetwork(m)}`);
    buildUI();
    const ed = editor();
    if (ed) {
      S.prevTool = ed.tool && ed.tool !== 'sim' ? ed.tool : 'select';
      if (ed.clearSelection) ed.clearSelection();
      ed.setTool('sim');
    }
    document.getElementById('app').classList.add('sim-active');
    drawOverlay(true);
    renderDock(true);
    fitBesideDock();
    setPlaying(true);
    markToolbar();
    bus.emit('sim:change', { active: true });
    if (!m.segs.length) UI.toast('No process lines to simulate yet — draw pipes between equipment first.', { type: 'warn', timeout: 4000 });
    return true;
  }

  function stop() {
    if (!S.active) return;
    S.active = false;
    setPlaying(false);
    closePopover();
    clearTimeout(S.rebuildTimer);
    restore3D();
    const g = S.ov && S.ov.root;
    if (g && g.parentNode) g.textContent = '';
    S.ov = null;
    for (const k of ['bar', 'dock', 'reopen']) { if (S.els[k]) S.els[k].remove(); S.els[k] = null; }
    const center = document.getElementById('center');
    if (center) center.classList.remove('sim-on', 'sim-dock-open');
    document.getElementById('app').classList.remove('sim-active');
    const ed = editor();
    if (ed && ed.tool === 'sim') ed.setTool(S.prevTool && ed.getTool(S.prevTool) ? S.prevTool : 'select');
    S.m = null; S.st = null; S.an = null; S.trace = null; S.what = null;
    markToolbar();
    bus.emit('sim:change', { active: false });
  }

  /** If the dock covers part of the drawing, fit the drawing into the area left of it. */
  function fitBesideDock() {
    const ed = editor(), d = doc();
    if (!ed || !ed.fitBox || !S.dockOpen || !S.els.dock || !d || (PID.View3D && PID.View3D.isActive && PID.View3D.isActive())) return;
    const sh = d.sheet || {};
    let b = { x: 0, y: 0, w: +sh.width || 1587, h: +sh.height || 1123 };
    const ib = safe(() => d.bounds({ label: false }), null);
    if (ib && PID.Geom && PID.Geom.unionBox) b = PID.Geom.unionBox(b, ib);
    const dr = S.els.dock.getBoundingClientRect();
    const right = ed.worldToScreen(b.x + b.w, b.y).x;
    if (right < dr.left - 8) return;
    const cr = ed.svg ? ed.svg.getBoundingClientRect() : null;
    if (!cr || !cr.width) return;
    // fit the drawing into the canvas minus the dock: widen the box to the right by the dock width at the final zoom
    const margin = 28, dw = cr.right - dr.left + 6;
    const z = Math.min((cr.width - dw - 2 * margin) / Math.max(b.w, 1), (cr.height - 2 * margin - 50) / Math.max(b.h, 1));
    if (!(z > 0)) return;
    ed.fitBox({ x: b.x, y: b.y, w: b.w + dw / z, h: b.h + 50 / z }, { margin });
  }

  function markToolbar() {
    const b = document.querySelector('#toolbar [data-action="view.simulate"]');
    if (!b) return;
    b.classList.toggle('sim-tb-on', S.active);
    b.setAttribute('aria-pressed', String(S.active));
  }

  function describeNetwork(m) {
    const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
    return [n(m.pipes.size, 'line', 'lines'), n(m.valves.length, 'valve', 'valves'), n(m.pumps.length, 'machine', 'machines'),
      n(m.reservoirs.length, 'vessel', 'vessels'), n(m.controllers.length, 'control loop', 'control loops')].join(', ');
  }

  function scheduleRebuild(fresh) {
    clearTimeout(S.rebuildTimer);
    S.rebuildTimer = setTimeout(() => rebuild(fresh), fresh ? 0 : 180);
  }
  function rebuild(fresh) {
    if (!S.active || !doc()) return;
    const m = safe(() => M().build(doc()), null);
    if (!m) return;
    const prev = fresh ? null : S.st;
    S.m = m;
    S.st = M().initState(m, prev);
    if (fresh) userEvent('info', null, '', 'Drawing reloaded — simulation restarted');
    resolveNow();
    if (S.trace) S.trace = m.comps.has(S.trace.id) || m.pipes.has(S.trace.id) ? M().trace(m, S.st, S.trace.id, S.trace.dir, S.st.sol) : null;
    if (S.what && !m.comps.has(S.what.id)) S.what = null;
    if (S.pop && (comp(S.pop.id) || m.pipes.has(S.pop.id))) { buildPopover(); placePopover(); } else closePopover();
    drawOverlay(true);
    renderDock(true);
  }

  function onToolChange(name) {
    updateBar();
    if (name !== 'sim') { closePopover(); clearHover(); }
    if (S.els.bar) S.els.bar.classList.toggle('sim-editing', name !== 'sim');
  }

  /* ================================================================================================================
   * Clock
   * ============================================================================================================== */

  function setPlaying(on) {
    S.playing = !!on && S.active;
    if (S.playing && !S.raf) { S.lastFrame = performance.now(); S.raf = requestAnimationFrame(frame); }
    if (!S.playing && S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
    if (S.ov) S.ov.root.classList.toggle('sim-paused', !S.playing);
    updateBar();
    if (!S.playing && S.active) sync3D(true);
  }

  function frame(now) {
    S.raf = 0;
    if (!S.active || !S.playing) return;
    const real = Math.min(0.25, Math.max(0, (now - S.lastFrame) / 1000));
    S.lastFrame = now;
    advance(real * S.speed);
    if (now - S.lastOv > 140) { S.lastOv = now; drawOverlay(false); sync3D(false); }
    if (now - S.lastUi > 250) { S.lastUi = now; renderDock(false); refreshPopover(); updateBar(); }
    S.raf = requestAnimationFrame(frame);
  }

  /** Advance the simulated time by `secs` seconds (steps of at most 1 s, at most 60 steps per call). */
  function advance(secs) {
    const m = S.m, st = S.st;
    if (!m || !st) return;
    S.acc += secs;
    let n = 0;
    const dtMax = S.acc > 60 ? Math.min(5, S.acc / 40) : 1;
    while (S.acc >= 0.05 && n < 60) {
      const dt = Math.min(dtMax, S.acc);
      M().step(m, st, dt);
      S.acc -= dt;
      n++;
    }
    if (S.acc > 120) S.acc = 0; // too slow to keep up — drop the backlog
    S.an = M().analyze(m, st, st.sol);
    if (S.trace) S.trace = M().trace(m, st, S.trace.id, S.trace.dir, st.sol);
  }

  function stepOnce() {
    if (!S.active) return;
    setPlaying(false);
    advance(Math.max(1, S.speed / 10));
    drawOverlay(false);
    renderDock(false);
    refreshPopover();
    updateBar();
    sync3D(true);
  }

  function reset() {
    if (!S.active) return;
    S.st = M().initState(S.m);
    S.acc = 0;
    S.trace = null; S.what = null; S.evRendered = -1;
    userEvent('info', null, '', 'Simulation reset to the drawing defaults');
    resolveNow();
    closePopover();
    drawOverlay(true);
    renderDock(true);
    updateBar();
  }

  /** Re-solve the network after an operator action (also while paused) so the picture follows at once. */
  function resolveNow() {
    const m = S.m, st = S.st;
    if (!m || !st) return;
    st.version = (st.version || 0) + 1;
    st.sol = M().solve(m, st);
    S.an = M().analyze(m, st, st.sol);
    if (S.trace) S.trace = M().trace(m, st, S.trace.id, S.trace.dir, st.sol);
  }

  function userEvent(sev, id, tag, text) {
    if (!S.st) return;
    S.st.events.push({ t: S.st.t, sev, id: id || null, tag: tag || '', text });
    if (S.st.events.length > 1500) S.st.events.splice(0, S.st.events.length - 1500);
  }

  function afterAction() {
    resolveNow();
    drawOverlay(false);
    renderDock(false);
    refreshPopover();
    updateBar();
    sync3D(true);
  }

  /* ================================================================================================================
   * Operator actions
   * ============================================================================================================== */

  const comp = id => (S.m ? S.m.comps.get(id) : null);
  const ist = id => (S.st ? S.st.items[id] : null);
  const tagOf = c => (c ? c.tag || c.def.name : '');

  function isOperable(c) {
    if (!c) return false;
    return /^(valve|bleeder|cv|pump|pumpSource|connector|reservoir|instrument|driver|relief|reliefOut|check|outlet)$/.test(c.role);
  }

  function toggleValve(c, open) {
    const s = ist(c.id);
    if (!s) return;
    if (s.failed) { UI.toast(`${tagOf(c)} has failed (${s.failed}) — repair it first.`, { type: 'warn' }); return; }
    const now = open === undefined ? !s.open : !!open;
    s.open = now;
    if (now) s.trip = null;
    userEvent('user', c.id, tagOf(c), `Operator ${now ? 'opened' : 'closed'} ${tagOf(c)}`);
    afterAction();
  }

  function togglePump(c, run) {
    if (c.role === 'driver') c = comp(c.drives);
    if (!c) return;
    const s = ist(c.id);
    if (!s) return;
    if (s.failed) { UI.toast(`${tagOf(c)} has failed — repair it first.`, { type: 'warn' }); return; }
    const now = run === undefined ? !(s.run && !s.trip) : !!run;
    s.run = now;
    s.trip = null;
    userEvent('user', c.id, tagOf(c), `Operator ${now ? 'started' : 'stopped'} ${tagOf(c)}`);
    afterAction();
  }

  function setValveOpening(c, pct, opts) {
    const s = ist(c.id);
    if (!s) return;
    s.mode = 'manual';
    s.trip = null;
    s.opening = clamp(pct / 100, 0, 1);
    if (!opts || !opts.quiet) userEvent('user', c.id, tagOf(c), `Operator set ${tagOf(c)} to ${Math.round(pct)} % (manual)`);
    afterAction();
  }
  function setValveAuto(c) {
    const s = ist(c.id);
    if (!s) return;
    s.mode = c.controller ? 'auto' : 'manual';
    s.trip = null;
    userEvent('user', c.id, tagOf(c), `${tagOf(c)} back on ${c.controller ? 'automatic (' + tagOf(comp(c.controller)) + ')' : 'manual'}`);
    afterAction();
  }

  function setConnectorRole(c, role) {
    const s = ist(c.id);
    if (!s) return;
    s.role = role;
    s.failed = null;
    userEvent('user', c.id, tagOf(c), `${tagOf(c)} set as ${role === 'source' ? 'source' : role === 'sink' ? 'sink' : 'closed'}`);
    afterAction();
  }
  function setSupply(c, bar) {
    const s = ist(c.id);
    if (!s || !isNum(bar)) return;
    s.supply = clamp(bar, 0, 60);
    afterAction();
  }

  function setLevel(r, pct) {
    const rs = S.st.res[r.id];
    rs.V = clamp(pct, 0, 100) / 100 * r.cap;
    afterAction();
  }

  function repair(c) {
    const s = ist(c.id);
    if (c.role === 'instrument') { const is = S.st.inst[c.id]; if (is) { is.fail = ''; is.frozen = undefined; } }
    if (c.role === 'reservoir') S.st.res[c.id].leak = false;
    if (s) {
      s.failed = null; s.trip = null; s.stuck = false; s.stuckOpen = false; s.failOpen = false;
      if (c.role === 'check') s.open = true;
      if (c.role === 'connector') s.role = c.dir === 'in' ? 'source' : 'sink';
      if (c.role === 'cv' && c.controller) s.mode = 'auto';
    }
    userEvent('user', c.id, tagOf(c), `${tagOf(c)} repaired / reset`);
    afterAction();
  }

  function injectFailure(c, mode) {
    if (!M().applyFailure(S.m, S.st, c.id, mode)) return;
    afterAction();
  }

  /* ================================================================================================================
   * Trace / what-if
   * ============================================================================================================== */

  function setMode(mode) {
    if (!MODES.some(x => x.id === mode)) mode = 'interact';
    S.mode = mode;
    const ed = editor();
    if (ed && ed.tool !== 'sim') ed.setTool('sim');
    else if (ed) ed.setStatus(SimTool.hint());
    updateBar();
  }

  function modeOrTrace(mode, args) {
    const id = args && args.id;
    if (id) { if (mode === 'whatif') openWhatIfMenu(id); else runTrace(id, mode); return; }
    setMode(S.mode === mode ? 'interact' : mode);
  }

  function runTrace(id, dir) {
    if (!S.active) return;
    const r = M().trace(S.m, S.st, id, dir, S.st.sol);
    S.trace = r;
    S.what = null;
    S.tab = 'analysis';
    S.analysisSig = '';
    drawOverlay(false);
    renderDock(true);
    if (!S.dockOpen) setDock(true);
  }

  function clearAnalysis() {
    S.trace = null;
    S.what = null;
    S.analysisSig = '';
    drawOverlay(false);
    renderDock(true);
  }

  function openWhatIfMenu(id, at) {
    const c = comp(id);
    const modes = c ? M().failModes(S.m, id) : [];
    if (!modes.length) { UI.toast(`No failure modes for ${c ? tagOf(c) : 'this item'} — pick a valve, pump, instrument, vessel or feed.`, { type: 'info' }); return; }
    const pos = at || anchorOf(id);
    UI.contextMenu(pos.x, pos.y, [{ type: 'header', label: `What if ${tagOf(c)} fails?` }].concat(modes.map(f => ({
      label: f.label, icon: 'sim-zap', onClick: () => runWhatIf(id, f.mode),
    }))));
  }

  function runWhatIf(id, mode, horizon) {
    const c = comp(id);
    if (!c) return;
    S.tab = 'analysis';
    S.trace = null;
    S.what = { id, mode, busy: true, horizon: horizon || S.whatHorizon || 1800 };
    S.analysisSig = '';
    if (!S.dockOpen) setDock(true);
    renderDock(true);
    setTimeout(() => {
      if (!S.active || !S.what || S.what.id !== id) return;
      const t0 = performance.now();
      const r = safe(() => M().whatIf(S.m, S.st, id, mode, { horizon: S.what.horizon }), null);
      S.what = r ? Object.assign(r, { busy: false, ms: performance.now() - t0, horizon: S.what.horizon }) : null;
      if (!r) UI.toast('The what-if analysis failed for this item.', { type: 'error' });
      S.analysisSig = '';
      drawOverlay(false);
      renderDock(true);
    }, 30);
  }

  function applyWhatToLive() {
    const w = S.what;
    if (!w || w.busy) return;
    const c = comp(w.id);
    if (!c) return;
    injectFailure(c, w.mode);
    S.what = null;
    S.tab = 'events';
    renderDock(true);
    drawOverlay(false);
    setPlaying(true);
    UI.toast(`Failure injected: ${tagOf(c)} — watch the event log.`, { type: 'info' });
  }

  /* ================================================================================================================
   * Editor tool
   * ============================================================================================================== */

  function targetOf(ctx) {
    const t = ctx && ctx.target;
    if (!t || !t.item || !/^(item|label)$/.test(t.kind)) return null;
    if (t.item.type === 'component') return { kind: 'comp', id: t.item.id, c: comp(t.item.id) };
    if (t.item.type === 'pipe') {
      if (S.m && S.m.pipes.has(t.item.id)) return { kind: 'pipe', id: t.item.id };
      return { kind: 'signal', id: t.item.id };
    }
    return null;
  }

  const SimTool = {
    cursor: 'default',
    hint() {
      const md = MODES.find(x => x.id === S.mode) || MODES[0];
      if (S.mode === 'interact') return 'Simulation · click valves to open / close, pumps to start / stop, controllers, CVs, tanks and feeds to adjust · right-click for trace and what-if · drag to pan';
      return `Simulation · ${md.label} — click an item or line · Esc returns to Operate`;
    },
    activate() { S.down = null; },
    deactivate() { S.down = null; clearHover(); },
    pointerDown(ev, ctx) {
      S.down = { x: ev.clientX, y: ev.clientY, lx: ev.clientX, ly: ev.clientY, moved: false, tgt: targetOf(ctx), button: ev.button };
      return true;
    },
    pointerMove(ev, ctx) {
      const d = S.down;
      if (d && (ev.buttons & 1)) {
        if (!d.moved && Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 4) { d.moved = true; editor().setCursor('grabbing'); closePopover(); }
        if (d.moved) { editor().panBy(ev.clientX - d.lx, ev.clientY - d.ly); d.lx = ev.clientX; d.ly = ev.clientY; }
        return true;
      }
      hoverAt(targetOf(ctx));
      return true;
    },
    pointerUp(ev, ctx) {
      const d = S.down;
      S.down = null;
      if (!d) return true;
      if (d.moved) { editor().setCursor(null); return true; }
      handleClick(d.tgt, ev, ctx);
      return true;
    },
    pointerLeave() { clearHover(); },
    dblClick() { return true; },
    contextMenu(ev, ctx) {
      const t = targetOf(ctx);
      UI.contextMenu(ev.clientX, ev.clientY, itemMenu(t, { x: ev.clientX, y: ev.clientY }));
      return true;
    },
    keyDown(ev) {
      if (ev.ctrlKey || ev.metaKey) {
        // the drawing is read-only from the simulation tool: no cut / paste / duplicate / delete here
        if (/^[xvd]$/i.test(ev.key)) { blockedEdit(); return true; }
        return false;
      }
      if (ev.altKey) return false;
      const k = ev.key;
      if (k === 'Escape') {
        if (S.pop) { closePopover(); return true; }
        if (S.mode !== 'interact') { setMode('interact'); return true; }
        if (S.trace || S.what) { clearAnalysis(); return true; }
        return true;
      }
      if (k === 'Delete' || k === 'Backspace') { blockedEdit(); return true; }
      if (/^[rRxXyY]$/.test(k)) { blockedEdit(); return true; }
      if (k === 'p' || k === 'P') { setPlaying(!S.playing); return true; }
      if (k === 's' || k === 'S') { stepOnce(); return true; }
      if (k === '.' || k === '>') { cycleSpeed(1); return true; }
      if (k === ',' || k === '<') { cycleSpeed(-1); return true; }
      const md = MODES.find(x => x.key.toLowerCase() === String(k).toLowerCase());
      if (md) { setMode(md.id === S.mode ? 'interact' : md.id); return true; }
      return false;
    },
  };

  function blockedEdit() {
    editor().setStatus('The drawing cannot be edited with the simulation tool — press V for Select (the simulation keeps running) or Alt+M to leave the simulation.');
  }

  function cycleSpeed(dir) {
    let i = SPEEDS.indexOf(S.speed);
    i = clamp(i + dir, 0, SPEEDS.length - 1);
    S.speed = SPEEDS[i];
    savePrefs();
    updateBar();
  }

  function handleClick(t, ev, ctx) {
    if (!t) { closePopover(); if (S.mode === 'interact') S.focusId = null; drawOverlay(false); return; }
    const at = { x: ev.clientX, y: ev.clientY };
    if (t.kind === 'signal') { closePopover(); return; }
    if (S.mode === 'down' || S.mode === 'up') { runTrace(t.id, S.mode); return; }
    if (S.mode === 'whatif') { if (t.kind === 'comp') openWhatIfMenu(t.id, at); return; }
    if (t.kind === 'pipe') { openPopover(t.id, at); return; }
    const c = t.c;
    if (!c) return;
    const quick = !ev.shiftKey;
    if (quick && (c.role === 'valve' || c.role === 'bleeder')) { toggleValve(c); flash(c.id); return; }
    if (quick && (c.role === 'pump' || c.role === 'pumpSource' || (c.role === 'driver' && c.drives))) { togglePump(c); flash(c.role === 'driver' ? c.drives : c.id); return; }
    openPopover(c.id, at);
  }

  function itemMenu(t, at) {
    const items = [];
    if (t && t.kind !== 'signal') {
      const id = t.id;
      const c = t.kind === 'comp' ? t.c : null;
      const label = c ? tagOf(c) : M().lineName(S.m, id);
      items.push({ type: 'header', label });
      if (c && (c.role === 'valve' || c.role === 'bleeder')) items.push({ label: ist(c.id).open ? 'Close' : 'Open', icon: 'valve', onClick: () => toggleValve(c) });
      if (c && (c.role === 'pump' || c.role === 'pumpSource')) { const s = ist(c.id); items.push({ label: s.run && !s.trip ? 'Stop' : 'Start', icon: 'pump', onClick: () => togglePump(c) }); }
      items.push({ label: 'Details…', icon: 'sliders', onClick: () => openPopover(id, at) });
      items.push('-');
      items.push({ label: 'Where does this flow go?', icon: 'sim-down', onClick: () => runTrace(id, 'down') });
      items.push({ label: 'Where does this flow come from?', icon: 'sim-up', onClick: () => runTrace(id, 'up') });
      if (c) {
        const modes = M().failModes(S.m, c.id);
        if (modes.length) {
          items.push({ label: 'What if this fails?', icon: 'sim-zap', children: modes.map(f => ({ label: f.label, onClick: () => runWhatIf(c.id, f.mode) })) });
          items.push({ label: 'Inject failure now', icon: 'alert', children: modes.map(f => ({ label: f.label, onClick: () => injectFailure(c, f.mode) })) });
        }
        if (hasFailure(c)) items.push({ label: 'Repair / reset', icon: 'refresh', onClick: () => repair(c) });
      }
      items.push('-');
    }
    items.push({ label: S.playing ? 'Pause' : 'Play', icon: S.playing ? 'pause' : 'play', shortcut: 'P', onClick: () => setPlaying(!S.playing) });
    if (S.trace || S.what) items.push({ label: 'Clear trace / analysis', icon: 'x', onClick: () => clearAnalysis() });
    items.push({ label: 'Leave simulation', icon: 'x-circle', shortcut: 'Alt+M', onClick: () => stop() });
    return items;
  }

  function hasFailure(c) {
    const s = ist(c.id);
    if (c.role === 'instrument') return !!(S.st.inst[c.id] && S.st.inst[c.id].fail);
    if (c.role === 'reservoir') return !!S.st.res[c.id].leak;
    return !!(s && (s.failed || s.trip));
  }

  function hoverAt(t) {
    const id = t && t.kind !== 'signal' ? t.id : null;
    if (id === S.hoverId) return;
    S.hoverId = id;
    const ed = editor();
    let msg = SimTool.hint();
    let cursor = null;
    if (id) {
      const c = comp(id);
      if (S.mode !== 'interact') { cursor = 'crosshair'; msg = `${S.mode === 'whatif' ? 'What if' : 'Trace'}: ${c ? tagOf(c) : M().lineName(S.m, id)}`; }
      else if (c) {
        cursor = isOperable(c) ? 'pointer' : null;
        msg = hoverText(c);
      } else { cursor = 'pointer'; msg = pipeText(id); }
    }
    ed.setCursor(cursor);
    ed.setStatus(msg);
    drawHover();
  }
  function clearHover() {
    if (S.hoverId === null) return;
    S.hoverId = null;
    if (editor()) editor().setCursor(null);
    drawHover();
  }

  function hoverText(c) {
    const s = ist(c.id) || {};
    switch (c.role) {
      case 'valve': case 'bleeder': return `${tagOf(c)} — ${s.open ? 'open' : 'closed'}${s.failed ? ' (failed)' : ''} · click to ${s.open ? 'close' : 'open'}`;
      case 'pump': case 'pumpSource': { const ps = M().pumpStatus(S.m, S.st, S.st.sol, c); return `${tagOf(c)} — ${PUMP_TEXT[ps.state] || ps.state}${ps.q > 0.01 ? ` · ${ps.q.toFixed(2)} m³/h` : ''} · click to ${s.run && !s.trip ? 'stop' : 'start'}`; }
      case 'driver': return c.drives ? `${tagOf(c)} drives ${tagOf(comp(c.drives))} · click to start / stop` : tagOf(c);
      case 'cv': return `${tagOf(c)} — ${Math.round((s.opening || 0) * 100)} % open (${s.mode === 'auto' ? 'auto' : 'manual'}) · click for the slider`;
      case 'reservoir': { const r = c.res, rs = S.st.res[c.id]; return `${tagOf(c)} — level ${(100 * rs.V / r.cap).toFixed(1)} %${r.atm ? '' : `, ${rs.Pg.toFixed(2)} barg`} · click for details`; }
      case 'connector': return `${tagOf(c)} — ${s.role} · click to change`;
      case 'instrument': { const v = S.st.inst[c.id] ? S.st.inst[c.id].value : NaN; return `${tagOf(c)} — ${c.fn ? M().fmtVal(c.fn.v, v) : ''} · click for details`; }
      default: return `${tagOf(c)} · right-click to trace or test a failure`;
    }
  }
  function pipeText(id) {
    const p = S.an && S.an.pipes.get(id);
    if (!p) return M().lineName(S.m, id);
    return `${M().lineName(S.m, id)} — ${STATE_TEXT[p.state]}${p.q > 0.01 ? ` · ${p.q.toFixed(2)} m³/h` : ''} · click for details`;
  }

  const PUMP_TEXT = { running: 'running', stopped: 'stopped', tripped: 'tripped', deadhead: 'running dead-headed', dry: 'running dry' };
  const STATE_TEXT = { live: 'flowing', stagnant: 'full, no flow', isolated: 'dead leg (no pressure)', blocked: 'blocked in' };

  /* ================================================================================================================
   * Overlay (SVG, world coordinates)
   * ============================================================================================================== */

  function svg(tag, attrs) {
    const e = document.createElementNS(SVGNS, tag);
    if (attrs) for (const k in attrs) if (attrs[k] !== null && attrs[k] !== undefined) e.setAttribute(k, attrs[k]);
    return e;
  }

  function ensureOverlay() {
    const ed = editor();
    if (!ed || !ed.overlayLayer) return null;
    const root = ed.overlayLayer('sim');
    if (S.ov && S.ov.root === root && root.isConnected && S.ov.layers.wash.parentNode === root) return S.ov;
    root.textContent = '';
    root.classList.add('sim-ov');
    const layers = {};
    for (const k of ['tank', 'wash', 'flow', 'trace', 'items', 'labels', 'hover']) { layers[k] = svg('g', { class: `sim-l-${k}` }); root.appendChild(layers[k]); }
    S.ov = { root, layers, map: new Map(), seen: null, zoom: 0 };
    root.classList.toggle('sim-paused', !S.playing);
    return S.ov;
  }

  /** Keyed element: created once, attributes updated on every pass, removed when not drawn in a pass. */
  function kv(layer, key, tag, attrs, text) {
    const ov = S.ov;
    let e = ov.map.get(key);
    if (!e || e.parentNode !== ov.layers[layer]) {
      if (e) e.remove();
      e = svg(tag);
      ov.layers[layer].appendChild(e);
      ov.map.set(key, e);
      e.__a = {};
    }
    ov.seen.add(key);
    const a = e.__a;
    for (const k in attrs) {
      const v = attrs[k] === null || attrs[k] === undefined ? null : String(attrs[k]);
      if (a[k] === v) continue;
      a[k] = v;
      if (v === null) e.removeAttribute(k); else e.setAttribute(k, v);
    }
    if (text !== undefined && e.__t !== text) { e.__t = text; e.textContent = text; }
    return e;
  }

  const pathD = pts => pts.map((p, i) => `${i ? 'L' : 'M'}${(+p[0]).toFixed(1)} ${(+p[1]).toFixed(1)}`).join('');
  function segLen(pts) { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return L; }

  function lineColor(segInfo, seg) {
    if (segInfo && segInfo.fluid && segInfo.fluid.key !== 'process') return segInfo.fluid.color;
    const pr = S.m.pipes.get(seg.pipe);
    const lt = pr && PID.LineTypes[pr.item.lineType];
    if (pr && pr.item.lineType && pr.item.lineType !== 'process' && lt && lt.color && lt.color !== '#000' && lt.color !== '#000000') return lt.color;
    return segInfo && segInfo.fluid ? segInfo.fluid.color : '#059669';
  }

  function drawOverlay(full) {
    if (!S.active || !S.m || !S.an) return;
    const ov = ensureOverlay();
    if (!ov) return;
    const ed = editor();
    const zoom = ed.view ? ed.view.zoom : 1;
    const k = clamp(1 / zoom, 0.85, 2.4); // screen-constant-ish sizes for badges and text
    if (full || Math.abs(ov.zoom - k) > 1e-3) ov.zoom = k;
    ov.seen = new Set();
    const m = S.m, an = S.an, st = S.st;
    const tracing = !!(S.trace || (S.what && !S.what.busy));
    ov.root.classList.toggle('sim-tracing', tracing);
    // items on a hidden layer take part, but nothing is drawn over them; only a trace or a what-if is shown completely
    const states = PID.LayerLib.states(doc());
    const gone = id => { const l = states && states.get(id); return !!l && !l.visible; };

    // ---- lines
    const traceSegs = new Set();
    if (S.trace) for (const ei of S.trace.edges) { const e = m.edges[ei]; if (e.seg !== undefined) traceSegs.add(e.seg); }
    const whatPipes = new Set(S.what && !S.what.busy ? S.what.affected || [] : []);
    m.segs.forEach((seg, i) => {
      const a = an.segs[i];
      if (!a || seg.pts.length < 2) return;
      const L = segLen(seg.pts);
      if (L < 0.5) return;
      const live = a.state === 'live';
      const pts = live && a.q < 0 ? seg.pts.slice().reverse() : seg.pts;
      const d = pathD(pts);
      const col = lineColor(a, seg);
      if (gone(seg.pipe)) {
        // only the trace below
      } else if (a.state === 'isolated') {
        kv('wash', `w${i}`, 'path', { d, class: 'sim-dead', stroke: STATE_COLORS.isolated, 'stroke-width': 4.2 });
      } else if (a.state === 'blocked') {
        kv('wash', `w${i}`, 'path', { d, class: 'sim-blocked', stroke: STATE_COLORS.blocked, 'stroke-width': 8 });
        kv('flow', `f${i}`, 'path', { d, class: 'sim-blocked-line', stroke: STATE_COLORS.blocked, 'stroke-width': 1.6 });
      } else if (a.state === 'stagnant') {
        kv('wash', `w${i}`, 'path', { d, class: 'sim-still', stroke: col, 'stroke-width': 4 });
      } else {
        const q = Math.abs(a.q);
        const dur = clamp(1.9 / (0.35 + Math.log10(1 + q * 2)), 0.28, 3.2);
        const bucket = Math.round(dur * 10) / 10;
        kv('wash', `w${i}`, 'path', { d, class: 'sim-glow', stroke: col, 'stroke-width': clamp(4 + Math.log10(1 + q) * 3, 4, 9) });
        kv('flow', `f${i}`, 'path', {
          d, class: a.gas ? 'sim-flow sim-gas' : 'sim-flow', stroke: col, 'stroke-width': a.gas ? 2.6 : 2.2,
          style: `animation-duration:${bucket}s`,
        });
        if (L > 36) {
          const mid = midPoint(pts, L / 2);
          kv('flow', `a${i}`, 'path', { d: chevron(mid, 3.6 * Math.min(k, 1.4)), class: 'sim-chev', fill: col });
        }
      }
      if (traceSegs.has(i)) kv('trace', `t${i}`, 'path', { d, class: 'sim-trace', stroke: STATE_COLORS.trace, 'stroke-width': 7 });
      else if (whatPipes.has(seg.pipe)) kv('trace', `t${i}`, 'path', { d, class: 'sim-what', stroke: STATE_COLORS.what, 'stroke-width': 7 });
    });

    // ---- components
    const warnIds = new Map();
    for (const w of an.warnings) if (w.id && (w.sev === 'alarm' || w.sev === 'warn') && !warnIds.has(w.id)) warnIds.set(w.id, w.sev);
    for (const c of m.comps.values()) if (!gone(c.id)) drawComp(c, k, warnIds);

    // trace / what-if subject + reached items
    const ringed = new Set();
    if (S.trace) {
      ringed.add(S.trace.id);
      for (const e of S.trace.ends) ringed.add(e.id);
    }
    if (S.what && !S.what.busy) ringed.add(S.what.id);
    for (const id of ringed) {
      const c = comp(id);
      if (!c) continue;
      const b = c.bbox, pad = 5 * k;
      kv('trace', `r${id}`, 'rect', { x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, rx: 4 * k, class: 'sim-ring', stroke: S.what && S.what.id === id ? STATE_COLORS.blocked : STATE_COLORS.trace, 'stroke-width': 2 * k });
    }
    if (S.focusId && comp(S.focusId)) {
      const b = comp(S.focusId).bbox, pad = 7 * k;
      kv('trace', 'focus', 'rect', { x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, rx: 5 * k, class: 'sim-focus', 'stroke-width': 1.6 * k });
    }

    for (const [key, e] of ov.map) if (!ov.seen.has(key)) { e.remove(); ov.map.delete(key); }
    drawHover();
  }

  function midPoint(pts, s) {
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const L = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (acc + L >= s && L > 0) {
        const t = (s - acc) / L;
        return { x: pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, y: pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t, dx: (pts[i][0] - pts[i - 1][0]) / L, dy: (pts[i][1] - pts[i - 1][1]) / L };
      }
      acc += L;
    }
    const n = pts.length - 1;
    return { x: pts[n][0], y: pts[n][1], dx: 1, dy: 0 };
  }
  function chevron(p, r) {
    const { x, y, dx, dy } = p;
    const nx = -dy, ny = dx;
    const tip = [x + dx * r * 1.2, y + dy * r * 1.2];
    const a = [x - dx * r + nx * r, y - dy * r + ny * r];
    const b = [x - dx * r - nx * r, y - dy * r - ny * r];
    return `M${tip[0].toFixed(1)} ${tip[1].toFixed(1)}L${a[0].toFixed(1)} ${a[1].toFixed(1)}L${(x - dx * r * 0.2).toFixed(1)} ${(y - dy * r * 0.2).toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}Z`;
  }

  /** Text pill: rounded rect + text; anchor 'l' (left edge at x), 'r', 'c'. */
  function pill(key, x, y, text, k, cls, anchor) {
    const fs = 8.6 * k;
    const w = text.length * fs * 0.6 + 7 * k;
    const h = fs + 5 * k;
    const x0 = anchor === 'r' ? x - w : anchor === 'c' ? x - w / 2 : x;
    kv('labels', `${key}:b`, 'rect', { x: x0, y: y - h / 2, width: w, height: h, rx: h / 2, class: `sim-pill ${cls || ''}` });
    kv('labels', `${key}:t`, 'text', { x: x0 + w / 2, y: y + fs * 0.36, 'font-size': fs, class: `sim-pill-t ${cls || ''}` }, text);
    return { x: x0, w, h };
  }

  function drawComp(c, k, warnIds) {
    const m = S.m, st = S.st, s = st.items[c.id] || {};
    const b = c.bbox;
    const warn = warnIds.get(c.id);
    switch (c.role) {
      case 'valve': case 'bleeder': {
        const open = !!s.open;
        const cls = s.failed ? 'failed' : open ? 'open' : 'closed';
        kv('items', `v${c.id}`, 'rect', { x: b.x - 2, y: b.y - 2, width: b.w + 4, height: b.h + 4, rx: 3, class: `sim-valve ${cls}` });
        if (!open || s.failed) pill(`vp${c.id}`, b.x + b.w / 2, b.y - 6 * k, s.failed ? 'FAILED' : s.trip ? 'TRIPPED' : 'CLOSED', k, s.failed ? 'warn' : 'bad', 'c');
        break;
      }
      case 'check': {
        if (s.failed) { kv('items', `v${c.id}`, 'rect', { x: b.x - 2, y: b.y - 2, width: b.w + 4, height: b.h + 4, rx: 3, class: 'sim-valve failed' }); pill(`vp${c.id}`, b.x + b.w / 2, b.y - 6 * k, 'FAILED', k, 'warn', 'c'); }
        break;
      }
      case 'cv': {
        const o = clamp(isNum(s.opening) ? s.opening : 0, 0, 1);
        const cls = s.failed ? 'failed' : o < 0.02 ? 'closed' : 'open';
        kv('items', `v${c.id}`, 'rect', { x: b.x - 2, y: b.y - 2, width: b.w + 4, height: b.h + 4, rx: 3, class: `sim-valve ${cls}` });
        const txt = `${Math.round(o * 100)} %${s.mode === 'manual' ? ' M' : ''}${s.trip ? ' ⚑' : ''}`;
        const p = pill(`vp${c.id}`, b.x + b.w + 4 * k, b.y + b.h - 4 * k, txt, k, s.failed ? 'warn' : s.mode === 'manual' ? 'man' : 'auto', 'l');
        // stroke bar under the pill
        kv('labels', `vb${c.id}`, 'rect', { x: p.x + 2 * k, y: b.y + b.h - 4 * k + p.h / 2 + 1.2 * k, width: Math.max(0.1, (p.w - 4 * k) * o), height: 1.6 * k, class: 'sim-cvbar' });
        break;
      }
      case 'relief': case 'reliefOut': {
        if (st.relief[c.id] || s.failed) {
          kv('items', `v${c.id}`, 'rect', { x: b.x - 3, y: b.y - 3, width: b.w + 6, height: b.h + 6, rx: 4, class: `sim-alarm-ring${s.failed ? ' failed' : ''}` });
          pill(`vp${c.id}`, b.x + b.w + 3 * k, b.y + 4 * k, s.failed ? 'FAILED' : 'LIFTING', k, s.failed ? 'warn' : 'bad', 'l');
        }
        break;
      }
      case 'pump': case 'pumpSource': {
        const ps = M().pumpStatus(m, st, st.sol, c);
        const cx = b.x + b.w / 2, cy = b.y + b.h / 2, r = Math.max(b.w, b.h) / 2 + 5;
        kv('items', `p${c.id}`, 'circle', { cx, cy, r, class: `sim-pump ${ps.state}` });
        const lbl = { deadhead: 'DEAD-HEADED', dry: 'RUNNING DRY', tripped: 'TRIPPED', stopped: 'STOPPED' }[ps.state];
        if (lbl) pill(`pp${c.id}`, cx, b.y + b.h + 8 * k, lbl, k, ps.state === 'stopped' ? 'off' : ps.state === 'tripped' ? 'warn' : 'bad', 'c');
        else pill(`pp${c.id}`, cx, b.y + b.h + 8 * k, `${(ps.q || 0).toFixed(1)} m³/h`, k, 'ok', 'c');
        break;
      }
      case 'reservoir': drawVessel(c, k, warn); break;
      case 'connector': {
        const role = s.role;
        let q = 0;
        if (c.bcNode !== undefined) for (const ei of m.nodeEdges[c.bcNode]) { const e = m.edges[ei]; q += e.a === c.bcNode ? st.sol.q[ei] : -st.sol.q[ei]; }
        const txt = role === 'closed' ? 'CLOSED' : role === 'source' ? `IN ${Math.abs(q).toFixed(1)} m³/h · ${(+s.supply).toFixed(1)} bar` : `OUT ${Math.abs(q).toFixed(1)} m³/h`;
        kv('items', `c${c.id}`, 'rect', { x: b.x - 2, y: b.y - 2, width: b.w + 4, height: b.h + 4, rx: 3, class: `sim-conn ${role}` });
        pill(`cp${c.id}`, b.x + b.w / 2, b.y - 6 * k, txt, k, role === 'closed' ? 'off' : role === 'source' ? 'src' : 'snk', 'c');
        break;
      }
      case 'instrument': drawInstrument(c, k); break;
      default: break;
    }
    if (warn === 'alarm' && c.role !== 'instrument') {
      const pad = 6 * k;
      kv('items', `al${c.id}`, 'rect', { x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, rx: 5 * k, class: 'sim-alarm-ring', 'stroke-width': 2 * k });
    }
  }

  function drawVessel(c, k, warn) {
    const r = c.res, rs = S.st.res[c.id];
    const b = c.bbox;
    const lvl = clamp(rs.V / r.cap, 0, 1);
    const inset = Math.min(b.w, b.h) * 0.06;
    const x = b.x + inset, w = b.w - 2 * inset, y0 = b.y + inset, h = b.h - 2 * inset;
    const col = vesselColor(r, rs);
    const ly = y0 + h * (1 - lvl);
    kv('tank', `tf${c.id}`, 'rect', { x, y: ly, width: w, height: Math.max(0, y0 + h - ly), class: 'sim-liquid', fill: col, rx: Math.min(6, w * 0.08) });
    kv('tank', `tl${c.id}`, 'path', { d: `M${x.toFixed(1)} ${ly.toFixed(1)}H${(x + w).toFixed(1)}`, class: 'sim-surface', stroke: col });
    // level gauge to the right of the vessel
    const gx = b.x + b.w + 5 * k, gw = 4 * k;
    kv('items', `tg${c.id}`, 'rect', { x: gx, y: y0, width: gw, height: h, rx: gw / 2, class: 'sim-gauge' });
    kv('items', `tgf${c.id}`, 'rect', { x: gx, y: y0 + h * (1 - lvl), width: gw, height: h * lvl, rx: gw / 2, class: 'sim-gauge-f', fill: col });
    // alarm limits of level switches / alarms on this vessel
    for (const ic of S.m.instruments) {
      if (!ic.fn || !(ic.fn.sw || ic.fn.al) || !isNum(ic.limit) || !ic.meas || ic.meas.res !== r || ic.fn.v !== 'L') continue;
      const yy = y0 + h * (1 - ic.limit / 100);
      const on = !!S.st.alarms[ic.id];
      kv('items', `tk${c.id}${ic.id}`, 'path', { d: `M${(gx - 2 * k).toFixed(1)} ${yy.toFixed(1)}h${(gw + 4 * k).toFixed(1)}`, class: `sim-limit${on ? ' on' : ''}` });
      kv('labels', `tkl${c.id}${ic.id}`, 'text', { x: gx + gw + 3 * k, y: yy + 2.4 * k, 'font-size': 6 * k, class: `sim-limit-t${on ? ' on' : ''}` }, ic.fn.hl || '');
    }
    const lines = [`${(lvl * 100).toFixed(lvl < 0.1 ? 1 : 0)} %`];
    if (!r.atm) lines.push(`${rs.Pg.toFixed(2)} barg`);
    pill(`tp${c.id}`, b.x + b.w / 2, b.y + b.h + 8 * k, lines.join(' · '), k, warn === 'alarm' ? 'bad' : rs.leak ? 'warn' : 'lvl', 'c');
    if (rs.fixed) pill(`th${c.id}`, b.x + b.w / 2, b.y + b.h + 19 * k, 'LEVEL HELD', k, 'man', 'c');
  }

  function vesselColor(r, rs) {
    const F = M().FLUID_BY_KEY;
    const fl = r.fluid || (r.bio ? F.product : null) || (rs.inFluid >= 0 ? M().FLUIDS[rs.inFluid] : null);
    return fl ? fl.color : '#0ea5e9';
  }

  function drawInstrument(c, k) {
    const f = c.fn;
    if (!f) return;
    const is = S.st.inst[c.id] || {};
    const b = c.bbox;
    const ctl = c.ctl ? S.st.ctl[c.id] : null;
    let txt = '';
    const val = is.value;
    if (ctl) txt = `${M().fmtVal(f.v, ctl.pv)} → ${M().fmtVal(f.v, ctl.sp)}${ctl.mode !== 'auto' ? ' M' : ''}`;
    else if (f.sw || f.al) txt = S.st.alarms[c.id] ? `${f.hl || ''} ALARM` : isNum(val) ? M().fmtVal(f.v, val) : 'OK';
    else if (isNum(val)) txt = M().fmtVal(f.v, val);
    if (!txt) return;
    const alarm = !!S.st.alarms[c.id];
    const cls = is.fail ? 'warn' : alarm ? 'bad' : ctl ? (ctl.mode === 'auto' ? 'ctl' : 'man') : 'val';
    pill(`ip${c.id}`, b.x + b.w + 3 * k, b.y + b.h / 2, is.fail ? `FAILED ${is.fail.toUpperCase()}` : txt, k, cls, 'l');
    if (alarm) {
      const pad = 3 * k;
      kv('items', `ia${c.id}`, 'ellipse', { cx: b.x + b.w / 2, cy: b.y + b.h / 2, rx: b.w / 2 + pad, ry: b.h / 2 + pad, class: 'sim-alarm-ring', 'stroke-width': 2 * k });
    }
  }

  function drawHover() {
    if (!S.ov) return;
    const g = S.ov.layers.hover;
    g.textContent = '';
    if (!S.hoverId || !S.m) return;
    const k = S.ov.zoom || 1;
    const c = comp(S.hoverId);
    if (c) {
      const b = c.bbox, pad = 4 * k;
      g.appendChild(svg('rect', { x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, rx: 4 * k, class: 'sim-hover', 'stroke-width': 1.5 * k }));
      return;
    }
    const p = S.m.pipes.get(S.hoverId);
    if (p) g.appendChild(svg('path', { d: pathD(p.pts), class: 'sim-hover-line', 'stroke-width': 8 }));
  }

  function flash(id) {
    if (!S.ov || !comp(id)) return;
    const b = comp(id).bbox, k = S.ov.zoom || 1, pad = 8 * k;
    const r = svg('rect', { x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, rx: 6 * k, class: 'sim-flash', 'stroke-width': 2 * k });
    S.ov.layers.hover.appendChild(r);
    setTimeout(() => r.remove(), 650);
  }

  /** Pan the 2D view to an item and flash it (or select in 3D). */
  function focusItem(id) {
    if (!S.active) return;
    const c = comp(id);
    const ed = editor();
    S.focusId = id;
    if (PID.View3D && PID.View3D.isActive && PID.View3D.isActive()) { if (ed) ed.select([id]); return; }
    let box = null;
    if (c) box = c.bbox;
    else if (S.m.pipes.has(id)) { const pts = S.m.pipes.get(id).pts; const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]); box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; }
    if (box && ed && ed.revealBox) ed.revealBox({ x: box.x - 30, y: box.y - 30, w: box.w + 60, h: box.h + 60 });
    drawOverlay(false);
    flash(id);
  }

  /* ================================================================================================================
   * Popover (item details and controls)
   * ============================================================================================================== */

  function anchorOf(id) {
    const ed = editor();
    const c = comp(id);
    if (c && ed) return ed.worldToScreen(c.bbox.x + c.bbox.w, c.bbox.y);
    const r = document.getElementById('center').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + 80 };
  }

  function openPopover(id, at) {
    closePopover();
    const center = document.getElementById('center');
    if (!center || !S.active) return;
    const box = el('div', { class: 'sim-pop', role: 'dialog', 'aria-label': 'Simulation item' });
    box.addEventListener('pointerdown', e => e.stopPropagation());
    box.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closePopover(); editor() && editor().focus && editor().focus(); } });
    center.appendChild(box);
    S.pop = { id, el: box, at: at || anchorOf(id), world: null, sig: '' };
    const ed = editor();
    if (ed && at) S.pop.world = ed.screenToWorld(at.x, at.y);
    S.focusId = id;
    buildPopover();
    placePopover();
    drawOverlay(false);
    setTimeout(() => document.addEventListener('pointerdown', outsidePop, true), 0);
  }
  function outsidePop(e) {
    if (!S.pop) return;
    if (S.pop.el.contains(e.target)) return;
    if (e.target.closest && e.target.closest('#menu-root, #modal-root')) return;
    closePopover();
  }
  function closePopover() {
    document.removeEventListener('pointerdown', outsidePop, true);
    if (!S.pop) return;
    S.pop.el.remove();
    S.pop = null;
  }
  function placePopover() {
    const p = S.pop;
    if (!p) return;
    const center = document.getElementById('center');
    const cr = center.getBoundingClientRect();
    const ed = editor();
    let at = p.at;
    if (p.world && ed && !(PID.View3D && PID.View3D.isActive())) at = ed.worldToScreen(p.world.x, p.world.y);
    const w = p.el.offsetWidth || 280, h = p.el.offsetHeight || 200;
    const dockW = S.dockOpen && S.els.dock ? S.els.dock.offsetWidth + 20 : 0;
    let x = at.x - cr.left + 14, y = at.y - cr.top - 12;
    if (x + w > cr.width - dockW - 8) x = at.x - cr.left - w - 14;
    x = clamp(x, 8, Math.max(8, cr.width - dockW - w - 8));
    y = clamp(y, 8, Math.max(8, cr.height - h - 62));
    p.el.style.left = `${Math.round(x)}px`;
    p.el.style.top = `${Math.round(y)}px`;
  }
  function refreshPopover() {
    if (!S.pop) return;
    if (!comp(S.pop.id) && !(S.m && S.m.pipes.has(S.pop.id))) { closePopover(); return; }
    const act = document.activeElement;
    if (act && S.pop.el.contains(act) && /INPUT|SELECT/.test(act.tagName) && act.type !== 'range') { updatePopValues(); return; }
    if (S.pop.dragging) { updatePopValues(); return; }
    updatePopValues();
  }

  /** Popover = header + rows of controls. Values that change while running are bound in S.pop.binds. */
  function buildPopover() {
    const p = S.pop;
    if (!p) return;
    const box = p.el;
    box.textContent = '';
    p.binds = [];
    const id = p.id;
    const c = comp(id);
    const bind = (node, fn) => { p.binds.push([node, fn]); return node; };
    const head = el('div', { class: 'sim-pop-head' });
    const title = el('div', { class: 'sim-pop-title' });
    const sub = el('div', { class: 'sim-pop-sub' });
    head.append(el('span', { class: 'sim-pop-ic', html: icon(c ? roleIcon(c) : 'pipe', 15) }), el('div', { class: 'sim-pop-tt' }, title, sub),
      el('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Close', 'data-tip': 'Close', html: icon('x', 14), onclick: () => closePopover() }));
    box.appendChild(head);
    const body = el('div', { class: 'sim-pop-body' });
    box.appendChild(body);
    const row = (label, ...kids) => { const r = el('div', { class: 'sim-row' }, el('span', { class: 'sim-row-l' }, label), el('span', { class: 'sim-row-v' }, ...kids)); body.appendChild(r); return r; };
    const val = fn => bind(el('span', { class: 'sim-val' }), n => { n.textContent = fn(); });

    if (!c) {
      // pipe
      title.textContent = M().lineName(S.m, id);
      const pr = S.m.pipes.get(id);
      sub.textContent = [pr.item.props && pr.item.props.size, pr.item.props && pr.item.props.fluid, (PID.LineTypes[pr.item.lineType] || {}).name].filter(Boolean).join(' · ');
      row('State', bind(el('span', { class: 'sim-state' }), n => { const a = S.an.pipes.get(id); n.className = `sim-state s-${a ? a.state : 'isolated'}`; n.textContent = a ? STATE_TEXT[a.state] : '—'; }));
      row('Flow', val(() => { const a = S.an.pipes.get(id); return a ? `${a.q.toFixed(2)} m³/h` : '—'; }));
      row('Pressure', val(() => { const P = pipePressure(id); return isNum(P) ? `${P.toFixed(2)} barg` : 'no pressure'; }));
      row('Fluid', val(() => { const f = pipeFluid(id); return f ? f.key : '—'; }));
      row('Temperature', val(() => { const T = pipeTemp(id); return isNum(T) ? `${T.toFixed(1)} °C` : '—'; }));
    } else {
      title.textContent = tagOf(c);
      sub.textContent = [c.def.name, c.item.desc].filter(Boolean).join(' · ');
      buildCompControls(c, row, val, bind, body);
    }

    // footer: trace / what-if
    const foot = el('div', { class: 'sim-pop-foot' });
    foot.append(
      el('button', { class: 'btn btn-sm btn-ghost', type: 'button', html: icon('sim-down', 14) + '<span>Goes to</span>', 'data-tip': 'Where does this flow go?', onclick: () => { closePopover(); runTrace(id, 'down'); } }),
      el('button', { class: 'btn btn-sm btn-ghost', type: 'button', html: icon('sim-up', 14) + '<span>Comes from</span>', 'data-tip': 'Where does this flow come from?', onclick: () => { closePopover(); runTrace(id, 'up'); } }));
    if (c && M().failModes(S.m, c.id).length) {
      foot.appendChild(el('button', { class: 'btn btn-sm btn-ghost', type: 'button', html: icon('sim-zap', 14) + '<span>What if…</span>', 'data-tip': 'What if this fails?', onclick: e => { const r = e.currentTarget.getBoundingClientRect(); openWhatIfMenu(c.id, { x: r.left, y: r.bottom + 4 }); } }));
    }
    box.appendChild(foot);
    updatePopValues();
  }

  function updatePopValues() {
    const p = S.pop;
    if (!p || !p.binds) return;
    for (const [n, fn] of p.binds) safe(() => fn(n));
  }

  function roleIcon(c) {
    switch (c.role) {
      case 'valve': case 'cv': case 'check': case 'bleeder': case 'relief': case 'reliefOut': return 'valve';
      case 'pump': case 'pumpSource': case 'driver': return 'pump';
      case 'reservoir': return 'vessel';
      case 'instrument': return 'instrument';
      case 'connector': case 'outlet': return 'arrow-flow';
      default: return 'component';
    }
  }

  function seg(options, cur, onPick, cls) {
    const wrap = el('div', { class: `seg sim-seg ${cls || ''}`, role: 'group' });
    for (const o of options) {
      const b = el('button', { type: 'button', 'aria-pressed': String(o.id === cur), class: o.id === cur ? 'active' : '' }, o.label);
      b.addEventListener('click', () => onPick(o.id));
      wrap.appendChild(b);
    }
    return wrap;
  }

  function buildCompControls(c, row, val, bind, body) {
    const s = ist(c.id) || {};
    const st = S.st;
    const note = (text, cls) => body.appendChild(el('div', { class: `sim-note ${cls || ''}` }, text));
    switch (c.role) {
      case 'valve': case 'bleeder': {
        row('Position', seg([{ id: 'open', label: 'Open' }, { id: 'closed', label: 'Closed' }], s.open ? 'open' : 'closed', v => { toggleValve(c, v === 'open'); buildPopover(); }));
        if (c.item.props && c.item.props.nc) note('Normally closed (NC) on the drawing.');
        if (s.trip) note(`Closed by interlock ${s.trip}.`, 'warn');
        break;
      }
      case 'check': note('Check valve — lets the flow through in the arrow direction only.'); break;
      case 'relief': case 'reliefOut':
        row('Set pressure', val(() => `${(c.setP || 0).toFixed(1)} barg`));
        row('State', val(() => (st.relief[c.id] ? 'lifting' : 'closed')));
        break;
      case 'cv': {
        const fail = String((c.item.props || {}).fail || '').toUpperCase();
        const range = el('input', { type: 'range', min: 0, max: 100, step: 1, class: 'sim-range', 'aria-label': 'Valve opening' });
        const out = el('span', { class: 'sim-val mono' });
        range.addEventListener('input', () => { S.pop.dragging = true; out.textContent = `${range.value} %`; setValveOpening(c, +range.value, { quiet: true }); });
        range.addEventListener('change', () => { S.pop.dragging = false; userEvent('user', c.id, tagOf(c), `Operator set ${tagOf(c)} to ${range.value} % (manual)`); renderDock(false); });
        bind(range, n => { if (!S.pop.dragging && document.activeElement !== n) n.value = Math.round((ist(c.id).opening || 0) * 100); });
        bind(out, n => { if (!S.pop.dragging) n.textContent = `${Math.round((ist(c.id).opening || 0) * 100)} %`; });
        const r = row('Opening', out);
        body.appendChild(el('div', { class: 'sim-slider' }, range, el('div', { class: 'sim-ticks' }, el('span', null, 'closed'), el('span', null, '50'), el('span', null, 'open'))));
        void r;
        const modeRow = row('Mode', bind(el('span'), n => {
          const cur = ist(c.id).mode === 'auto' ? 'auto' : 'manual';
          if (n.__cur === cur) return;
          n.__cur = cur;
          n.textContent = '';
          n.appendChild(seg([{ id: 'auto', label: c.controller ? `Auto (${tagOf(comp(c.controller))})` : 'Auto' }, { id: 'manual', label: 'Manual' }], cur, v => { if (v === 'auto') setValveAuto(c); else setValveOpening(c, Math.round((ist(c.id).opening || 0) * 100)); }));
          if (!c.controller) n.querySelector('button').disabled = true;
        }));
        void modeRow;
        row('Fail position', el('span', { class: 'sim-val' }, fail === 'FO' ? 'Fail open (FO)' : fail === 'FC' ? 'Fail closed (FC)' : fail ? fail : 'not set'));
        if (s.trip) note(`Driven to its fail position by interlock ${s.trip}.`, 'warn');
        break;
      }
      case 'pump': case 'pumpSource': case 'driver': {
        const pc = c.role === 'driver' ? comp(c.drives) : c;
        if (!pc) { note('Not linked to a pump or compressor.'); break; }
        if (pc !== c) row('Drives', el('span', { class: 'sim-val' }, tagOf(pc)));
        row('Machine', bind(el('span'), n => {
          const ps = ist(pc.id);
          const cur = ps.run && !ps.trip ? 'run' : 'stop';
          if (n.__cur === cur) return;
          n.__cur = cur;
          n.textContent = '';
          n.appendChild(seg([{ id: 'run', label: 'Start' }, { id: 'stop', label: 'Stop' }], cur, v => togglePump(pc, v === 'run')));
        }));
        row('Status', bind(el('span', { class: 'sim-state' }), n => { const ps = M().pumpStatus(S.m, st, st.sol, pc); n.className = `sim-state p-${ps.state}`; n.textContent = PUMP_TEXT[ps.state] || ps.state; }));
        row('Flow', val(() => `${(M().pumpStatus(S.m, st, st.sol, pc).q || 0).toFixed(2)} m³/h`));
        row('Rated head', el('span', { class: 'sim-val' }, `${pc.pumpH.toFixed(1)} bar${isNum(pc.qDesign) ? ` · ${pc.qDesign} m³/h` : ''}`));
        break;
      }
      case 'reservoir': {
        const r = c.res;
        const rs = st.res[c.id];
        const range = el('input', { type: 'range', min: 0, max: 100, step: 0.5, class: 'sim-range', 'aria-label': 'Level' });
        range.addEventListener('input', () => { S.pop.dragging = true; setLevel(r, +range.value); });
        range.addEventListener('change', () => { S.pop.dragging = false; userEvent('user', c.id, tagOf(c), `Operator set ${tagOf(c)} level to ${(+range.value).toFixed(0)} %`); });
        bind(range, n => { if (!S.pop.dragging) n.value = (100 * st.res[c.id].V / r.cap).toFixed(1); });
        row('Level', val(() => `${(100 * st.res[c.id].V / r.cap).toFixed(1)} %  (${st.res[c.id].V.toFixed(2)} of ${r.cap} m³)`));
        body.appendChild(el('div', { class: 'sim-slider' }, range));
        row('Hold level', bind(el('label', { class: 'sim-check' }), n => {
          if (n.__init) { n.firstChild.checked = !!st.res[c.id].fixed; return; }
          n.__init = true;
          const cb = el('input', { type: 'checkbox' });
          cb.addEventListener('change', () => { st.res[c.id].fixed = cb.checked; userEvent('user', c.id, tagOf(c), `${tagOf(c)} level ${cb.checked ? 'held constant (infinite source / sink)' : 'released'}`); afterAction(); });
          n.append(cb, el('span', null, 'infinite source / sink'));
          cb.checked = !!st.res[c.id].fixed;
        }));
        if (!r.atm) row('Pressure', val(() => `${st.res[c.id].Pg.toFixed(2)} barg`));
        row('Temperature', val(() => `${st.res[c.id].T.toFixed(1)} °C`));
        if (r.bio || Math.abs(rs.a) > 0.01) row('pH', val(() => (7 - st.res[c.id].a).toFixed(2)));
        row('Net in-flow', val(() => { const q = netInflow(r); return `${q >= 0 ? '+' : ''}${q.toFixed(2)} m³/h`; }));
        row('Time to full / empty', val(() => timeToLimit(r)));
        if (rs.leak) note('Leaking (failure injected).', 'warn');
        break;
      }
      case 'connector': {
        row('Boundary', bind(el('span'), n => {
          const cur = ist(c.id).role;
          if (n.__cur === cur) return;
          n.__cur = cur;
          n.textContent = '';
          n.appendChild(seg([{ id: 'source', label: 'Source' }, { id: 'sink', label: 'Sink' }, { id: 'closed', label: 'Closed' }], cur, v => setConnectorRole(c, v)));
        }));
        const inp = el('input', { type: 'number', min: 0, max: 60, step: 0.1, class: 'input sim-num', 'aria-label': 'Supply pressure (barg)' });
        inp.value = (+s.supply).toFixed(1);
        inp.addEventListener('change', () => { setSupply(c, parseFloat(inp.value)); userEvent('user', c.id, tagOf(c), `${tagOf(c)} supply pressure set to ${(+inp.value).toFixed(1)} barg`); });
        row('Supply pressure', inp, el('span', { class: 'sim-unit' }, 'barg'));
        row('Flow', val(() => { let q = 0; for (const ei of S.m.nodeEdges[c.bcNode] || []) { const e = S.m.edges[ei]; q += e.a === c.bcNode ? st.sol.q[ei] : -st.sol.q[ei]; } return `${q >= 0 ? 'in' : 'out'} ${Math.abs(q).toFixed(2)} m³/h`; }));
        row('Fluid', el('span', { class: 'sim-val' }, c.fluid ? c.fluid.key : 'process'));
        break;
      }
      case 'outlet': note('Open to atmosphere (vent / drain / outlet).'); break;
      case 'instrument': buildInstrumentControls(c, row, val, bind, body, note); break;
      default: note('Passive item — it only carries the flow.');
    }
    if (hasFailure(c)) {
      const fr = el('div', { class: 'sim-note warn' }, el('span', null, failureText(c) + ' '), el('button', { class: 'btn btn-sm', type: 'button', onclick: () => { repair(c); buildPopover(); } }, 'Repair'));
      body.appendChild(fr);
    }
  }

  function failureText(c) {
    const s = ist(c.id) || {};
    if (c.role === 'instrument') return `Failed: ${S.st.inst[c.id].fail}.`;
    if (c.role === 'reservoir') return 'Leaking.';
    if (s.failed) return `Failed: ${s.failed}.`;
    if (s.trip) return `Tripped by ${s.trip}.`;
    return '';
  }

  function buildInstrumentControls(c, row, val, bind, body, note) {
    const st = S.st;
    const f = c.fn;
    if (!f) { note('Instrument without a recognised function (ISA letters).'); return; }
    const name = (M().VAR_NAME[f.v] || f.v);
    row('Measures', el('span', { class: 'sim-val' }, `${name}${c.meas ? measWhere(c.meas) : ' — not connected'}`));
    row('Value', val(() => M().fmtVal(f.v, st.inst[c.id] ? st.inst[c.id].value : NaN)));
    if (f.sw || f.al) {
      row('Trip point', el('span', { class: 'sim-val' }, `${f.hl} at ${M().fmtVal(f.v, c.limit)}`));
      row('Status', bind(el('span', { class: 'sim-state' }), n => { const on = !!st.alarms[c.id]; n.className = `sim-state ${on ? 's-blocked' : 's-live'}`; n.textContent = on ? 'in alarm' : 'normal'; }));
      if (c.trips && c.trips.length) row('Interlock', el('span', { class: 'sim-val' }, `trips ${c.trips.map(id => tagOf(comp(id))).join(', ')}`));
    }
    if (c.ctl) {
      const ctl = c.ctl;
      const cs = () => st.ctl[c.id];
      const span = M().SPAN[f.v] || [0, 100];
      row('Mode', bind(el('span'), n => {
        const cur = cs().mode === 'auto' ? 'auto' : 'manual';
        if (n.__cur === cur) return;
        n.__cur = cur;
        n.textContent = '';
        const sg = seg([{ id: 'auto', label: 'Auto' }, { id: 'manual', label: 'Manual' }], cur, v => {
          const x = cs();
          if (v === 'manual') x.man = isNum(x.out) ? x.out * 100 : 50;
          else { x.I = isNum(x.s) ? x.s : 0; }
          x.mode = v;
          userEvent('user', c.id, tagOf(c), `${tagOf(c)} switched to ${v}`);
          afterAction();
        });
        if (ctl.manualOnly) sg.querySelector('button').disabled = true;
        n.appendChild(sg);
      }));
      const sp = el('input', { type: 'number', step: f.v === 'F' || f.v === 'P' || f.v === 'A' ? 0.1 : 1, min: span[0], max: span[1], class: 'input sim-num', 'aria-label': 'Set point' });
      bind(sp, n => { if (document.activeElement !== n) n.value = isNum(cs().sp) ? +(+cs().sp).toFixed(2) : ''; });
      sp.addEventListener('change', () => { const v = parseFloat(sp.value); if (!isNum(v)) return; cs().sp = clamp(v, span[0], span[1]); userEvent('user', c.id, tagOf(c), `${tagOf(c)} set point changed to ${M().fmtVal(f.v, cs().sp)}`); afterAction(); });
      row('Set point', sp, el('span', { class: 'sim-unit' }, M().UNIT[f.v] || ''));
      row('Output', bind(el('span', { class: 'sim-obar' }, el('span', { class: 'sim-obar-f' }), el('span', { class: 'sim-obar-t' })), n => {
        const o = cs().out;
        n.firstChild.style.width = `${isNum(o) ? clamp(o * 100, 0, 100) : 0}%`;
        n.lastChild.textContent = isNum(o) ? `${Math.round(o * 100)} %` : 'failed';
      }));
      const man = el('input', { type: 'range', min: 0, max: 100, step: 1, class: 'sim-range', 'aria-label': 'Manual output' });
      man.addEventListener('input', () => { cs().man = +man.value; if (cs().mode !== 'manual') { cs().mode = 'manual'; } afterAction(); });
      bind(man, n => { n.disabled = cs().mode === 'auto'; if (document.activeElement !== n) n.value = isNum(cs().man) ? cs().man : 50; });
      body.appendChild(el('div', { class: 'sim-slider' }, man, el('div', { class: 'sim-ticks' }, el('span', null, 'manual output 0'), el('span', null, '100 %'))));
      row('Drives', el('span', { class: 'sim-val' }, ctl.outs.length ? ctl.outs.map(id => tagOf(comp(id))).join(', ') : '— no control valve found'));
      // trend
      const tr = el('div', { class: 'sim-trend' });
      bind(tr, n => { n.innerHTML = trendSVG(st.hist[c.id], st.hist[c.id + ':sp'], 260, 54, f.v); });
      body.appendChild(tr);
      // tuning
      const det = el('details', { class: 'sim-tune' }, el('summary', null, 'Tuning (PI)'));
      const kp = el('input', { type: 'number', step: 0.1, min: 0.05, max: 200, class: 'input sim-num', 'aria-label': 'Gain Kp' });
      const ti = el('input', { type: 'number', step: 1, min: 1, max: 5000, class: 'input sim-num', 'aria-label': 'Integral time Ti (s)' });
      kp.value = cs().kp; ti.value = cs().ti;
      kp.addEventListener('change', () => { const v = parseFloat(kp.value); if (v > 0) { cs().kp = v; userEvent('user', c.id, tagOf(c), `${tagOf(c)} gain Kp = ${v}`); } });
      ti.addEventListener('change', () => { const v = parseFloat(ti.value); if (v >= 1) { cs().ti = v; userEvent('user', c.id, tagOf(c), `${tagOf(c)} integral time Ti = ${v} s`); } });
      det.append(el('div', { class: 'sim-row' }, el('span', { class: 'sim-row-l' }, 'Gain Kp'), el('span', { class: 'sim-row-v' }, kp)),
        el('div', { class: 'sim-row' }, el('span', { class: 'sim-row-l' }, 'Integral Ti'), el('span', { class: 'sim-row-v' }, ti, el('span', { class: 'sim-unit' }, 's'))));
      body.appendChild(det);
    } else if (st.hist[c.id] && st.hist[c.id].length > 1) {
      const tr = el('div', { class: 'sim-trend' });
      bind(tr, n => { n.innerHTML = trendSVG(st.hist[c.id], null, 260, 48, f.v); });
      body.appendChild(tr);
    }
  }

  function measWhere(meas) {
    if (meas.res) return ` in ${meas.res.name}`;
    if (meas.edge >= 0) { const e = S.m.edges[meas.edge]; if (e.pipe) return ` on ${M().lineName(S.m, e.pipe)}`; if (e.comp) return ` at ${tagOf(comp(e.comp))}`; }
    return '';
  }

  function pipeSegs(id) { const p = S.m.pipes.get(id); return p ? p.segs.map(i => S.m.segs[i]) : []; }
  function pipePressure(id) {
    let best = NaN;
    for (const s of pipeSegs(id)) for (const n of [s.a, s.b]) { const v = S.st.sol.P[n]; if (isNum(v)) best = isNum(best) ? Math.max(best, v) : v; }
    return best;
  }
  function pipeFluid(id) { for (const s of pipeSegs(id)) { const a = S.an.segs[s.i]; if (a && a.fluid) return a.fluid; } return null; }
  function pipeTemp(id) { for (const s of pipeSegs(id)) { const v = S.st.sol.T[s.b]; if (isNum(v)) return v; } return NaN; }

  function netInflow(r) {
    let q = 0;
    // liquid only: inflow weighted by its liquid fraction, outflow counted when the nozzle is below the liquid level
    const sol = S.st.sol;
    for (const p of r.ports) {
      const v = sol.q[p.edge];
      if (v < 0) q -= v * (isNum(sol.ph[p.node]) ? sol.ph[p.node] : 1);
      else if (sol.ph[p.fixed] > 0.5) q -= v;
    }
    if (S.st.res[r.id].leak) q -= Math.min(r.cap * 0.8, 30);
    return q;
  }
  function timeToLimit(r) {
    const q = netInflow(r);
    const rs = S.st.res[r.id];
    if (rs.fixed) return 'level held';
    if (Math.abs(q) < 0.005) return 'steady';
    const hrs = q > 0 ? (r.cap - rs.V) / q : rs.V / -q;
    if (hrs <= 0) return q > 0 ? 'full' : 'empty';
    return `${q > 0 ? 'full' : 'empty'} in ${fmtDur(hrs * 3600)}`;
  }
  function fmtDur(s) {
    if (!isNum(s)) return '—';
    if (s < 90) return `${Math.round(s)} s`;
    if (s < 5400) return `${Math.round(s / 60)} min`;
    if (s < 172800) return `${(s / 3600).toFixed(1)} h`;
    return `${Math.round(s / 86400)} d`;
  }

  /** Sparkline of a history series ([[t, v], …]) with an optional set point series. */
  function trendSVG(series, spSeries, w, h, v) {
    if (!series || series.length < 2) return `<div class="sim-trend-empty">Trend builds up while the simulation runs</div>`;
    const pts = series.slice(-180);
    const sp = spSeries ? spSeries.slice(-180) : null;
    const vals = pts.map(p => p[1]).concat(sp ? sp.map(p => p[1]) : []).filter(isNum);
    if (!vals.length) return '';
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.12;
    lo -= pad; hi += pad;
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0] || t0 + 1;
    const X = t => ((t - t0) / Math.max(1e-6, t1 - t0)) * (w - 2) + 1;
    const Y = x => h - 2 - ((x - lo) / (hi - lo)) * (h - 4);
    const line = arr => arr.filter(p => isNum(p[1])).map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join('');
    const last = pts[pts.length - 1][1];
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" aria-hidden="true">` +
      (sp ? `<path d="${line(sp)}" class="sim-tr-sp"/>` : '') +
      `<path d="${line(pts)}" class="sim-tr-pv"/></svg>` +
      `<div class="sim-trend-cap"><span>${esc(M().fmtVal(v, hi - pad))}</span><span>${esc(fmtDur(t1 - t0))} · now ${esc(M().fmtVal(v, last))}</span><span>${esc(M().fmtVal(v, lo + pad))}</span></div>`;
  }

  /* ================================================================================================================
   * Transport bar
   * ============================================================================================================== */

  function buildUI() {
    const center = document.getElementById('center');
    if (!center) return;
    center.classList.add('sim-on');
    // bar
    const bar = el('div', { class: 'sim-bar', role: 'toolbar', 'aria-label': 'Simulation' });
    bar.addEventListener('pointerdown', e => e.stopPropagation());
    const live = el('span', { class: 'sim-live' }, el('span', { class: 'sim-dot' }), el('span', { class: 'sim-live-t' }, 'SIM'));
    const clock = el('span', { class: 'sim-clock mono', 'data-tip': 'Simulated time' }, '00:00:00');
    const play = el('button', { class: 'icon-btn sim-play', type: 'button', 'aria-label': 'Play / pause (P)', 'data-tip': 'Play / pause (P)', onclick: () => setPlaying(!S.playing) });
    const step = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Step (S)', 'data-tip': 'Step (S)', html: icon('sim-step', 16), onclick: () => stepOnce() });
    const speed = el('div', { class: 'seg sim-speed', role: 'group', 'aria-label': 'Speed' });
    SPEEDS.forEach(v => {
      const b = el('button', { type: 'button', dataset: { speed: v }, 'data-tip': v === 1 ? 'Real time' : `${v}× real time` }, `${v}×`);
      b.addEventListener('click', () => { S.speed = v; savePrefs(); updateBar(); });
      speed.appendChild(b);
    });
    const resetB = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Reset simulation', 'data-tip': 'Reset to the drawing defaults', html: icon('restore', 16), onclick: () => reset() });
    const modes = el('div', { class: 'seg sim-modes', role: 'group', 'aria-label': 'Click mode' });
    MODES.forEach(md => {
      const b = el('button', { type: 'button', dataset: { mode: md.id }, 'aria-label': md.label, 'data-tip': `${md.label} — ${md.tip.charAt(0).toLowerCase()}${md.tip.slice(1)} (${md.key})`, html: icon(md.icon, 14) + `<span class="sim-mode-l">${esc(md.short || md.label)}</span>` });
      b.addEventListener('click', () => setMode(md.id === S.mode && md.id !== 'interact' ? 'interact' : md.id));
      modes.appendChild(b);
    });
    const dockB = el('button', { class: 'icon-btn sim-dock-btn', type: 'button', 'aria-label': 'Simulation panel', 'data-tip': 'Simulation panel', html: icon('sidebar-right', 16), onclick: () => setDock(!S.dockOpen) });
    const badge = el('span', { class: 'sim-badge', hidden: true });
    dockB.appendChild(badge);
    const exit = el('button', { class: 'btn btn-sm sim-exit', type: 'button', 'data-tip': 'Leave the simulation (Alt+M)', html: icon('x', 14) + '<span>Exit</span>', onclick: () => stop() });
    const editing = el('button', { class: 'btn btn-sm btn-primary sim-resume', type: 'button', 'data-tip': 'Back to operating the plant', html: icon('select', 14) + '<span>Operate</span>', onclick: () => setMode(S.mode) });
    bar.append(live, clock, el('span', { class: 'sim-sep' }), play, step, speed, resetB, el('span', { class: 'sim-sep' }), modes, editing, el('span', { class: 'sim-sep' }), dockB, exit);
    center.appendChild(bar);
    S.els.bar = bar;
    S.els.clock = clock; S.els.play = play; S.els.speed = speed; S.els.modes = modes; S.els.badge = badge; S.els.dockB = dockB;
    buildDock();
    updateBar();
  }

  function updateBar() {
    const e = S.els;
    if (!e.bar || !S.st) return;
    e.clock.textContent = M().fmtClock(S.st.t);
    e.play.innerHTML = icon(S.playing ? 'pause' : 'play', 16);
    e.play.classList.toggle('on', S.playing);
    e.bar.classList.toggle('playing', S.playing);
    e.speed.querySelectorAll('button').forEach(b => { const on = +b.dataset.speed === S.speed; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); });
    const simTool = editor() && editor().tool === 'sim';
    e.modes.querySelectorAll('button').forEach(b => { const on = simTool && b.dataset.mode === S.mode; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); });
    e.bar.classList.toggle('sim-editing', !simTool);
    const n = S.an ? S.an.warnings.filter(w => w.sev === 'alarm').length : 0;
    e.badge.hidden = !n;
    e.badge.textContent = n > 99 ? '99+' : String(n);
    e.dockB.classList.toggle('active', S.dockOpen);
    if (S.els.reopen) S.els.reopen.hidden = S.dockOpen;
  }

  /* ================================================================================================================
   * Dock (right side of the sheet)
   * ============================================================================================================== */

  function setDock(open) {
    S.dockOpen = !!open;
    savePrefs();
    if (S.els.dock) S.els.dock.hidden = !S.dockOpen;
    const center = document.getElementById('center');
    if (center) center.classList.toggle('sim-dock-open', S.dockOpen);
    updateBar();
    if (S.dockOpen) renderDock(true);
  }

  function buildDock() {
    const center = document.getElementById('center');
    const dock = el('aside', { class: 'sim-dock', 'aria-label': 'Simulation panel' });
    dock.addEventListener('pointerdown', e => e.stopPropagation());
    dock.addEventListener('wheel', e => e.stopPropagation(), { passive: true });
    const head = el('div', { class: 'sim-dock-head' },
      el('span', { class: 'sim-dock-ic', html: icon('sim', 16) }),
      el('div', { class: 'sim-dock-title' }, 'Process simulation'),
      el('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Hide panel', 'data-tip': 'Hide panel', 'data-tip-pos': 'bottom-left', html: icon('chevron-right', 14), onclick: () => setDock(false) }));
    const stats = el('div', { class: 'sim-stats' });
    const tabs = el('div', { class: 'tabs sim-tabs', role: 'tablist' });
    for (const [id, label] of [['plant', 'Plant'], ['events', 'Events'], ['analysis', 'Analysis']]) {
      const b = el('button', { type: 'button', class: 'tab', role: 'tab', dataset: { tab: id } }, el('span', null, label), el('span', { class: 'sim-tab-n', hidden: true }));
      b.addEventListener('click', () => { S.tab = id; renderDock(true); });
      tabs.appendChild(b);
    }
    const body = el('div', { class: 'sim-dock-body' });
    dock.append(head, stats, tabs, body);
    center.appendChild(dock);
    S.els.dock = dock; S.els.stats = stats; S.els.tabs = tabs; S.els.body = body;
    setDock(S.dockOpen);
  }

  function renderDock(full) {
    if (!S.active || !S.els.dock || !S.an) return;
    renderStats();
    S.els.tabs.querySelectorAll('[data-tab]').forEach(b => {
      const on = b.dataset.tab === S.tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      const n = b.querySelector('.sim-tab-n');
      if (b.dataset.tab === 'events') { const k = S.st.events.filter(e => e.sev === 'alarm').length; n.hidden = !k; n.textContent = k; }
      if (b.dataset.tab === 'analysis') { n.hidden = !(S.trace || S.what); n.textContent = '•'; }
    });
    if (!S.dockOpen) return;
    const body = S.els.body;
    if (full || body.dataset.tab !== S.tab) { body.textContent = ''; body.dataset.tab = S.tab; S.dockSig = ''; S.evRendered = -1; S.warnSig = null; S.analysisSig = ''; }
    if (S.tab === 'plant') renderPlant(body, full || !body.firstChild);
    else if (S.tab === 'events') renderEvents(body);
    else renderAnalysis(body);
  }

  function renderStats() {
    const c = S.an.counts;
    const alarms = S.an.warnings.filter(w => w.sev === 'alarm').length;
    const sig = `${c.live}|${c.stagnant}|${c.isolated}|${c.blocked}|${c.pumpsRunning}|${c.pumps}|${alarms}`;
    if (S.els.stats.__sig === sig) return;
    S.els.stats.__sig = sig;
    const chip = (cls, n, label, tip) => el('span', { class: `sim-chip ${cls}`, 'data-tip': tip }, el('b', null, String(n)), ` ${label}`);
    S.els.stats.textContent = '';
    S.els.stats.append(
      chip('live', c.live, 'flowing', 'Lines with flow'),
      chip('still', c.stagnant, 'still', 'Lines full of fluid but not flowing'),
      chip('dead', c.isolated, 'dead legs', 'Lines without pressure or flow'),
      chip('blocked', c.blocked, 'blocked in', 'Sections closed in between valves'),
      chip('pumps', `${c.pumpsRunning}/${c.pumps}`, 'machines', 'Pumps / compressors running'),
      chip(alarms ? 'alarm' : 'ok', alarms, alarms === 1 ? 'alarm' : 'alarms', 'Active alarms'));
  }

  /* ---- Plant tab */

  function section(body, key, title, extra) {
    let s = body.querySelector(`[data-sec="${key}"]`);
    if (!s) {
      s = el('section', { class: 'sim-sec', dataset: { sec: key } }, el('h4', { class: 'sim-sec-h' }, el('span', null, title), extra || ''), el('div', { class: 'sim-sec-b' }));
      body.appendChild(s);
    }
    return s.querySelector('.sim-sec-b');
  }

  function renderPlant(body, full) {
    const m = S.m, st = S.st, an = S.an;
    // warnings (rebuilt when the set changes)
    const ws = an.warnings.filter(w => w.sev !== 'info' || w.kind === 'noout' || w.kind === 'nomeas');
    const wsig = ws.map(w => w.kind + w.id + w.text).join('|');
    const wb = section(body, 'warn', 'Warnings');
    if (wsig !== S.warnSig) {
      S.warnSig = wsig;
      wb.textContent = '';
      if (!ws.length) wb.appendChild(el('div', { class: 'sim-empty ok', html: icon('check-circle', 14) + '<span>No warnings — the plant is running normally.</span>' }));
      for (const w of ws.slice(0, 40)) {
        const r = el('button', { type: 'button', class: `sim-warn ${w.sev}`, html: icon(w.sev === 'alarm' ? 'alert' : w.sev === 'warn' ? 'alert' : 'info', 14) + `<span>${esc(w.text)}</span>` });
        r.addEventListener('click', () => { if (w.id) focusItem(w.id); else if (w.segs && w.segs.length) focusItem(m.segs[w.segs[0]].pipe); });
        wb.appendChild(r);
      }
    }
    // vessels
    if (m.reservoirs.length) {
      const vb = section(body, 'res', 'Vessels');
      if (full || vb.childElementCount !== m.reservoirs.length) {
        vb.textContent = '';
        for (const r of m.reservoirs) {
          const row = el('div', { class: 'sim-item', dataset: { id: r.id } },
            el('button', { type: 'button', class: 'sim-item-tag', onclick: () => focusItem(r.id) }, r.name),
            el('div', { class: 'sim-level' }, el('span', { class: 'sim-level-f' }), el('span', { class: 'sim-level-t mono' })),
            el('span', { class: 'sim-item-x mono' }),
            el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Details', 'data-tip': 'Details', 'data-tip-pos': 'bottom-left', html: icon('sliders', 13), onclick: e => openPopover(r.id, rectAt(e)) }));
          vb.appendChild(row);
        }
      }
      for (const r of m.reservoirs) {
        const row = vb.querySelector(`[data-id="${CSS.escape(r.id)}"]`);
        if (!row) continue;
        const rs = st.res[r.id], lvl = clamp(rs.V / r.cap, 0, 1);
        const f = row.querySelector('.sim-level-f');
        f.style.width = `${(lvl * 100).toFixed(1)}%`;
        f.style.background = vesselColor(r, rs);
        row.querySelector('.sim-level-t').textContent = `${(lvl * 100).toFixed(1)} %`;
        const q = netInflow(r);
        row.querySelector('.sim-item-x').textContent = Math.abs(q) < 0.005 ? 'steady' : `${q > 0 ? '▲' : '▼'} ${Math.abs(q).toFixed(1)}`;
        row.classList.toggle('alarm', lvl >= 0.999 || lvl <= 0.001);
      }
    }
    // controllers
    if (m.controllers.length) {
      const cb = section(body, 'ctl', 'Control loops');
      if (full || cb.childElementCount !== m.controllers.length) {
        cb.textContent = '';
        for (const ctl of m.controllers) {
          const row = el('div', { class: 'sim-loop', dataset: { id: ctl.id } },
            el('div', { class: 'sim-loop-h' },
              el('button', { type: 'button', class: 'sim-item-tag', onclick: () => focusItem(ctl.id) }, tagOf(ctl.comp)),
              el('span', { class: 'sim-loop-mode' }),
              el('span', { class: 'sim-loop-v mono' }),
              el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Adjust', 'data-tip': 'Set point, mode, tuning', 'data-tip-pos': 'bottom-left', html: icon('sliders', 13), onclick: e => openPopover(ctl.id, rectAt(e)) })),
            el('div', { class: 'sim-loop-trend' }));
          cb.appendChild(row);
        }
      }
      for (const ctl of m.controllers) {
        const row = cb.querySelector(`[data-id="${CSS.escape(ctl.id)}"]`);
        if (!row) continue;
        const cs = st.ctl[ctl.id];
        const md = row.querySelector('.sim-loop-mode');
        md.textContent = cs.mode === 'auto' ? 'AUTO' : 'MAN';
        md.className = `sim-loop-mode ${cs.mode === 'auto' ? 'auto' : 'man'}`;
        row.querySelector('.sim-loop-v').textContent = `${M().fmtVal(ctl.v, cs.pv)} / SP ${M().fmtVal(ctl.v, cs.sp)} · ${isNum(cs.out) ? Math.round(cs.out * 100) + ' %' : '—'}`;
        row.querySelector('.sim-loop-trend').innerHTML = trendSVG(st.hist[ctl.id], st.hist[ctl.id + ':sp'], 280, 30, ctl.v).replace(/<div class="sim-trend-cap">[\s\S]*$/, '');
        const sat = an.warnings.some(w => w.kind === 'saturated' && w.id === ctl.id);
        row.classList.toggle('warn', sat);
      }
    }
    // machines
    if (m.pumps.length) {
      const pb = section(body, 'pumps', 'Pumps & compressors');
      if (full || pb.childElementCount !== m.pumps.length) {
        pb.textContent = '';
        for (const c of m.pumps) {
          const sw = el('button', { type: 'button', class: 'sim-switch', role: 'switch', 'aria-label': `Run ${tagOf(c)}` }, el('span'));
          sw.addEventListener('click', () => togglePump(c));
          pb.appendChild(el('div', { class: 'sim-item', dataset: { id: c.id } },
            el('button', { type: 'button', class: 'sim-item-tag', onclick: () => focusItem(c.id) }, tagOf(c)),
            el('span', { class: 'sim-state' }), el('span', { class: 'sim-item-x mono' }), sw));
        }
      }
      for (const c of m.pumps) {
        const row = pb.querySelector(`[data-id="${CSS.escape(c.id)}"]`);
        if (!row) continue;
        const ps = M().pumpStatus(m, st, st.sol, c);
        const s = st.items[c.id];
        const stEl = row.querySelector('.sim-state');
        stEl.className = `sim-state p-${ps.state}`;
        stEl.textContent = PUMP_TEXT[ps.state];
        row.querySelector('.sim-item-x').textContent = ps.q > 0.005 ? `${ps.q.toFixed(1)} m³/h` : '';
        row.querySelector('.sim-switch').setAttribute('aria-checked', String(!!(s.run && !s.trip)));
      }
    }
    // feeds & products
    const streams = m.connectors.concat(Array.from(m.comps.values()).filter(c => c.role === 'outlet'));
    if (streams.length) {
      const sb = section(body, 'streams', 'Feeds & products');
      if (full || sb.childElementCount !== streams.length) {
        sb.textContent = '';
        for (const c of streams) {
          const sel = el('select', { class: 'select sim-role', 'aria-label': `${tagOf(c)} boundary` });
          for (const [v, l] of [['source', 'Source'], ['sink', 'Sink'], ['closed', 'Closed']]) sel.appendChild(el('option', { value: v }, l));
          if (c.role === 'outlet') sel.disabled = true;
          sel.addEventListener('change', () => setConnectorRole(c, sel.value));
          sb.appendChild(el('div', { class: 'sim-item', dataset: { id: c.id } },
            el('button', { type: 'button', class: 'sim-item-tag', onclick: () => focusItem(c.id) }, tagOf(c)),
            el('span', { class: 'sim-swatch' }), el('span', { class: 'sim-item-x mono' }), sel));
        }
      }
      for (const c of streams) {
        const row = sb.querySelector(`[data-id="${CSS.escape(c.id)}"]`);
        if (!row) continue;
        const s = st.items[c.id] || {};
        let q = 0;
        for (const ei of m.nodeEdges[c.bcNode] || []) { const e = m.edges[ei]; q += e.a === c.bcNode ? st.sol.q[ei] : -st.sol.q[ei]; }
        row.querySelector('.sim-item-x').textContent = Math.abs(q) > 0.005 ? `${q > 0 ? 'in' : 'out'} ${Math.abs(q).toFixed(1)} m³/h` : 'no flow';
        const sel = row.querySelector('select');
        if (c.role === 'outlet') sel.value = 'sink';
        else if (document.activeElement !== sel) sel.value = s.role || 'sink';
        row.querySelector('.sim-swatch').style.background = c.fluid ? c.fluid.color : '#9aa3ae';
      }
    }
    // legend (static)
    if (!body.querySelector('[data-sec="legend"]')) {
      const lb = section(body, 'legend', 'Legend');
      const li = (cls, label) => el('div', { class: 'sim-leg' }, el('span', { class: `sim-leg-s ${cls}` }), el('span', null, label));
      lb.append(li('live', 'Flowing (moving dashes, colour = fluid)'), li('still', 'Full, not flowing'), li('dead', 'Dead leg — no pressure'),
        li('blocked', 'Blocked in between closed valves'), li('trace', 'Trace result'), li('what', 'Affected by a what-if failure'));
      const f = M().FLUIDS.filter(x => x.key !== 'process').slice(0, 16);
      const fl = el('div', { class: 'sim-fluids' });
      for (const x of f) fl.appendChild(el('span', { class: 'sim-fluid' }, el('i', { style: `background:${x.color}` }), x.key));
      lb.appendChild(fl);
      lb.appendChild(el('div', { class: 'sim-keys' }, 'Keys: P play / pause · S step · , . speed · O operate · D / U trace · W what-if · Esc back'));
    }
  }

  function rectAt(e) { const r = e.currentTarget.getBoundingClientRect(); return { x: r.left - 300, y: r.top }; }

  /* ---- Events tab */

  function renderEvents(body) {
    const evs = S.st.events;
    let head = body.querySelector('.sim-ev-head');
    if (!head) {
      head = el('div', { class: 'sim-ev-head' });
      const filt = seg([{ id: 'all', label: 'All' }, { id: 'alarm', label: 'Alarms' }, { id: 'user', label: 'Operator' }], S.evFilter, v => { S.evFilter = v; body.textContent = ''; renderEvents(body); }, 'sm');
      head.append(filt, el('span', { class: 'tb-spacer' }),
        el('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Export log as CSV', 'data-tip': 'Export log (CSV)', 'data-tip-pos': 'bottom-left', html: icon('download', 14), onclick: () => exportLog() }),
        el('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Clear log', 'data-tip': 'Clear log', 'data-tip-pos': 'bottom-left', html: icon('trash', 14), onclick: () => { S.st.events.length = 0; body.textContent = ''; renderEvents(body); } }));
      body.appendChild(head);
      body.appendChild(el('div', { class: 'sim-ev-list', role: 'log', 'aria-live': 'polite' }));
      S.evRendered = 0;
    }
    const list = body.querySelector('.sim-ev-list');
    if (S.evRendered > evs.length) { list.textContent = ''; S.evRendered = 0; }
    const keep = e => S.evFilter === 'all' || (S.evFilter === 'alarm' ? (e.sev === 'alarm' || e.sev === 'action') : e.sev === 'user');
    for (let i = Math.max(0, S.evRendered); i < evs.length; i++) {
      const e = evs[i];
      if (!keep(e)) continue;
      const r = el('div', { class: `sim-ev ${e.sev}` },
        el('span', { class: 'sim-ev-t mono' }, M().fmtClock(e.t)),
        el('span', { class: 'sim-ev-dot' }),
        el('span', { class: 'sim-ev-x' }, e.text));
      if (e.id) { r.classList.add('link'); r.addEventListener('click', () => focusItem(e.id)); }
      list.insertBefore(r, list.firstChild);
    }
    while (list.childElementCount > 400) list.lastChild.remove();
    S.evRendered = evs.length;
    if (!list.firstChild) list.appendChild(el('div', { class: 'sim-empty' }, 'No events yet. Operate valves and pumps, or let the plant run — alarms, interlock actions and operator actions are logged here.'));
    else { const e0 = list.querySelector('.sim-empty'); if (e0 && list.childElementCount > 1) e0.remove(); }
  }

  function exportLog() {
    if (!S.st) return;
    const rows = [['time', 'seconds', 'severity', 'tag', 'event']].concat(S.st.events.map(e => [M().fmtClock(e.t), Math.round(e.t), e.sev, e.tag || '', e.text]));
    const csv = rows.map(r => r.map(v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v)).join(',')).join('\r\n');
    const tb = doc() && doc().sheet && doc().sheet.titleBlock;
    UI.download(`${(tb && tb.drawingNo) || 'pid'}-simulation-log.csv`, csv, 'text/csv');
  }

  /* ---- Analysis tab */

  function renderAnalysis(body) {
    const sig = S.trace ? `t${S.trace.id}${S.trace.dir}${S.trace.ends.map(e => e.id + Math.round(e.share * 100)).join()}${S.trace.flowing}` : S.what ? `w${S.what.id}${S.what.mode}${S.what.busy}` : 'none';
    if (sig === S.analysisSig && body.firstChild) return;
    S.analysisSig = sig;
    body.textContent = '';
    if (S.trace) { renderTrace(body); return; }
    if (S.what) { renderWhat(body); return; }
    body.appendChild(el('div', { class: 'sim-intro' },
      el('h4', null, 'Trace and what-if'),
      el('p', null, 'Pick a mode in the simulation bar (or right-click any item) and click an item or line:'),
      introRow('sim-down', 'Where does this flow go?', 'follows the live flow downstream and splits it over the destinations', () => setMode('down')),
      introRow('sim-up', 'Where does this flow come from?', 'follows it back to its sources', () => setMode('up')),
      introRow('sim-zap', 'What if this fails?', 'runs the plant ahead with a valve, pump, instrument or feed failed and lists the consequences', () => setMode('whatif'))));
  }
  function introRow(ic, title, text, onClick) {
    const b = el('button', { type: 'button', class: 'sim-intro-row', html: icon(ic, 16) + `<span><b>${esc(title)}</b><br><span>${esc(text)}</span></span>` });
    b.addEventListener('click', onClick);
    return b;
  }

  function renderTrace(body) {
    const t = S.trace;
    const subj = comp(t.id) ? tagOf(comp(t.id)) : M().lineName(S.m, t.id);
    const head = el('div', { class: 'sim-an-head' },
      el('span', { class: 'sim-an-ic', html: icon(t.dir === 'down' ? 'sim-down' : 'sim-up', 18) }),
      el('div', null, el('div', { class: 'sim-an-title' }, t.dir === 'down' ? `Where the flow from ${subj} goes` : `Where the flow to ${subj} comes from`),
        el('div', { class: 'sim-an-sub' }, t.flowing ? 'Live flow, split by the share of the flow' : 'Nothing flows here now — showing what is connected through open valves')),
      el('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Clear', 'data-tip': 'Clear', 'data-tip-pos': 'bottom-left', html: icon('x', 14), onclick: () => clearAnalysis() }));
    body.appendChild(head);
    const ends = t.ends;
    const list = el('div', { class: 'sim-an-list' });
    if (!ends.length) list.appendChild(el('div', { class: 'sim-empty' }, t.dir === 'down' ? 'The flow does not reach any vessel, product or outlet.' : 'No source found upstream.'));
    for (const e of ends) {
      const pct = t.flowing ? Math.round(e.share * 100) : null;
      const r = el('button', { type: 'button', class: 'sim-an-row' },
        el('span', { class: 'sim-an-tag' }, e.tag),
        el('span', { class: 'sim-an-kind' }, e.kind),
        el('span', { class: 'sim-share' }, el('span', { style: `width:${pct === null ? 0 : pct}%` })),
        el('span', { class: 'sim-an-pct mono' }, pct === null ? '—' : `${pct} %`));
      r.addEventListener('click', () => focusItem(e.id));
      list.appendChild(r);
    }
    body.appendChild(list);
    if (t.comps.length) {
      const tags = t.comps.map(id => comp(id)).filter(c => c && c.role !== 'none').map(c => tagOf(c)).filter(Boolean);
      const uniq = Array.from(new Set(tags));
      body.appendChild(el('div', { class: 'sim-an-path' }, el('b', null, `Passes ${uniq.length} item${uniq.length === 1 ? '' : 's'}: `), uniq.slice(0, 40).join(' · ') + (uniq.length > 40 ? ' …' : '')));
    }
    const sw = el('div', { class: 'sim-an-actions' },
      el('button', { class: 'btn btn-sm', type: 'button', html: icon(t.dir === 'down' ? 'sim-up' : 'sim-down', 14) + `<span>${t.dir === 'down' ? 'Where does it come from?' : 'Where does it go?'}</span>`, onclick: () => runTrace(t.id, t.dir === 'down' ? 'up' : 'down') }));
    body.appendChild(sw);
  }

  function renderWhat(body) {
    const w = S.what;
    const c = comp(w.id);
    const head = el('div', { class: 'sim-an-head' },
      el('span', { class: 'sim-an-ic warn', html: icon('sim-zap', 18) }),
      el('div', null, el('div', { class: 'sim-an-title' }, `What if ${tagOf(c)} fails?`),
        el('div', { class: 'sim-an-sub' }, w.busy ? 'Running the plant ahead…' : `${w.label} · ${fmtDur(w.horizon)} ahead (${Math.round(w.ms || 0)} ms)`)),
      el('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Clear', 'data-tip': 'Clear', 'data-tip-pos': 'bottom-left', html: icon('x', 14), onclick: () => clearAnalysis() }));
    body.appendChild(head);
    if (w.busy) { body.appendChild(el('div', { class: 'sim-busy' }, el('span', { class: 'sim-spin' }), 'Simulating both cases…')); return; }
    const hz = seg([{ id: 600, label: '10 min' }, { id: 1800, label: '30 min' }, { id: 7200, label: '2 h' }], w.horizon, v => { S.whatHorizon = v; runWhatIf(w.id, w.mode, v); }, 'sm');
    body.appendChild(el('div', { class: 'sim-an-hz' }, el('span', null, 'Look ahead'), hz));
    const list = el('div', { class: 'sim-an-list' });
    if (!w.consequences.length) list.appendChild(el('div', { class: 'sim-empty ok', html: icon('check-circle', 14) + '<span>No noticeable consequences — the plant copes with this failure (redundancy or nothing flows through it now).</span>' }));
    for (const x of w.consequences) {
      const r = el('button', { type: 'button', class: `sim-cons ${x.sev}`, html: icon(x.sev === 'info' ? 'info' : 'alert', 14) + `<span>${esc(x.text)}</span>` });
      r.addEventListener('click', () => { if (x.id) focusItem(x.id); else if (x.pipes && x.pipes.length) focusItem(x.pipes[0]); });
      list.appendChild(r);
    }
    body.appendChild(list);
    body.appendChild(el('div', { class: 'sim-an-actions' },
      el('button', { class: 'btn btn-sm btn-primary', type: 'button', html: icon('sim-zap', 14) + '<span>Inject into live simulation</span>', onclick: () => applyWhatToLive() }),
      el('button', { class: 'btn btn-sm', type: 'button', html: icon('sim-zap', 14) + '<span>Other failure…</span>', onclick: e => { const r = e.currentTarget.getBoundingClientRect(); openWhatIfMenu(w.id, { x: r.left, y: r.bottom + 4 }); } })));
    body.appendChild(el('p', { class: 'sim-fine' }, 'The analysis runs a copy of the current plant state twice — as is and with the failure — and compares flows, levels, pressures, pumps and alarms. The drawing and the live simulation are not changed.'));
  }

  /* ================================================================================================================
   * 3D view: live pipe / machine colours
   * ============================================================================================================== */

  function v3d() {
    const V = PID.View3D;
    if (!V || !V.isActive || !V.isActive() || !V._state) return null;
    const st = safe(() => V._state(), null);
    return st && st.plant && st.renderer && st.scene && st.camera && window.THREE ? st : null;
  }

  function mat3d(key, make) {
    let m = S.mats3d.get(key);
    if (!m) { m = make(); S.mats3d.set(key, m); }
    return m;
  }

  function sync3D(force) {
    const vs = v3d();
    if (!vs || !S.active || !S.an) return;
    const THREE = window.THREE;
    const t = performance.now() / 1000;
    const pulse = S.playing ? 0.35 + 0.3 * Math.sin(t * 5) : 0.35;
    const touched = new Set();
    const sel = vs.selIds || new Set();
    vs.plant.objects.forEach(o => {
      if (o.alias || !o.meshes || !o.meshes.length || sel.has(o.id)) return;
      let mat = null;
      const pa = S.an.pipes.get(o.id);
      if (pa) {
        const segs = pipeSegs(o.id);
        const pick = segs.find(s => S.an.segs[s.i] && S.an.segs[s.i].state === 'live') || segs[0];
        const col = pick ? lineColor(S.an.segs[pick.i], pick) : '#059669';
        if (pa.state === 'live') mat = mat3d(`live${col}`, () => new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.4, roughness: 0.45, metalness: 0.15 }));
        else if (pa.state === 'stagnant') mat = mat3d(`still${col}`, () => new THREE.MeshStandardMaterial({ color: col, roughness: 0.7, metalness: 0.05, transparent: true, opacity: 0.75 }));
        else if (pa.state === 'blocked') mat = mat3d('blocked', () => new THREE.MeshStandardMaterial({ color: '#dc2626', emissive: '#dc2626', emissiveIntensity: 0.25, roughness: 0.6 }));
        else mat = mat3d('dead', () => new THREE.MeshStandardMaterial({ color: '#b8c0cc', roughness: 0.9, transparent: true, opacity: 0.45 }));
      } else {
        const c = comp(o.id);
        if (c && (c.role === 'pump' || c.role === 'pumpSource')) {
          const ps = M().pumpStatus(S.m, S.st, S.st.sol, c);
          if (ps.state === 'running') mat = mat3d('pumpRun', () => new THREE.MeshStandardMaterial({ color: '#16a34a', emissive: '#16a34a', emissiveIntensity: 0.3, roughness: 0.5, metalness: 0.3 }));
          else if (ps.state === 'deadhead' || ps.state === 'dry') mat = mat3d('pumpBad', () => new THREE.MeshStandardMaterial({ color: '#dc2626', emissive: '#dc2626', emissiveIntensity: 0.5, roughness: 0.5 }));
          else mat = mat3d('pumpOff', () => new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.7, metalness: 0.2 }));
        } else if (c && (c.role === 'valve' || c.role === 'cv')) {
          const s = ist(c.id) || {};
          const shut = c.role === 'valve' ? !s.open : !(s.opening > 0.02);
          mat = shut ? mat3d('valveShut', () => new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.55 })) : mat3d('valveOpen', () => new THREE.MeshStandardMaterial({ color: '#16a34a', roughness: 0.55 }));
        }
      }
      if (!mat) return;
      touched.add(o.id);
      for (const mesh of o.meshes) if (mesh.material !== mat) mesh.material = mat;
    });
    S.mats3d.forEach((m, key) => { if (/^live|^pumpBad/.test(key)) m.emissiveIntensity = key === 'pumpBad' ? pulse + 0.2 : pulse; });
    // objects that left the simulated set go back to their own material
    for (const id of S.touched3d) if (!touched.has(id)) { const o = vs.plant.objects.get(id); if (o) for (const mesh of o.meshes) mesh.material = mesh.userData.baseMat || mesh.material; }
    S.touched3d = touched;
    if (force || S.playing) safe(() => vs.renderer.render(vs.scene, vs.camera));
  }

  function restore3D() {
    const V = PID.View3D;
    const vs = V && V._state ? safe(() => V._state(), null) : null;
    if (vs && vs.plant) {
      for (const id of S.touched3d) { const o = vs.plant.objects.get(id); if (o) for (const mesh of o.meshes) mesh.material = mesh.userData.baseMat || mesh.material; }
      if (vs.renderer && vs.scene && vs.camera && V.isActive()) safe(() => vs.renderer.render(vs.scene, vs.camera));
    }
    S.touched3d = new Set();
    S.mats3d.forEach(m => safe(() => m.dispose()));
    S.mats3d.clear();
  }

  /* ================================================================================================================
   * API
   * ============================================================================================================== */

  PID.Sim = {
    init, start, stop, toggle, isActive: () => S.active,
    play: () => setPlaying(true), pause: () => setPlaying(false), isPlaying: () => S.playing, step: stepOnce, reset,
    setSpeed: v => { if (SPEEDS.indexOf(+v) >= 0) { S.speed = +v; savePrefs(); updateBar(); } }, speed: () => S.speed,
    setMode, mode: () => S.mode, trace: runTrace, whatIf: runWhatIf, clear: clearAnalysis, focus: focusItem, setDock,
    /** Run the simulation ahead by `secs` simulated seconds at once (any speed). */
    advance: secs => {
      if (!S.active) return;
      let left = Math.max(0, +secs || 0);
      while (left > 0) { const d = Math.min(left, 300); advance(d); left -= d; }
      drawOverlay(false); renderDock(false); refreshPopover(); updateBar(); sync3D(true);
    },
    exportLog,
    /** Operator actions by tag or id (tests, chat): {tag|id, action: 'open'|'close'|'start'|'stop'|'set', value} */
    operate(ref, action, value) {
      if (!S.active) return false;
      const c = comp(ref) || Array.from(S.m.comps.values()).find(x => x.tag === ref);
      if (!c) return false;
      if (action === 'open' || action === 'close') { if (c.role === 'cv') setValveOpening(c, action === 'open' ? 100 : 0); else toggleValve(c, action === 'open'); }
      else if (action === 'start' || action === 'stop') togglePump(c, action === 'start');
      else if (action === 'set' && c.role === 'cv') setValveOpening(c, +value);
      else if (action === 'set' && c.ctl) { S.st.ctl[c.id].sp = +value; afterAction(); }
      else if (action === 'level' && c.res) setLevel(c.res, +value);
      else if (action === 'fail') injectFailure(c, value);
      else if (action === 'repair') repair(c);
      else return false;
      return true;
    },
    _state: () => S,
  };
})(window.PID);
