/* P&ID Designer — guide.js: PID.Guide (guided tour of the screen)
 *
 * Walks through the window step by step: each step dims the screen, puts a ring around one part of it and explains it
 * in a card beside the ring. Command 'help.tour' (Help ▸ Guided tour, and "Take the tour" in the welcome guide).
 *
 * The tour only looks: it never changes the drawing or the saved preferences. A folded panel is opened for the steps
 * that need it (PID.App.peekPanel) and folded again; the right-panel tab and the 3D view of before come back at the end. While it
 * runs, the page behind takes no clicks and no shortcuts. Keys: → / PgDn next, ← / PgUp back, Esc ends.
 *
 * A step: { id, title, text, targets?, side?, tab?, need? }
 *   targets  groups of selectors; the first group with something visible is ringed (all its visible elements together).
 *            None visible, or no targets: the card stands in the middle of the window.
 *   side     'left' | 'right': panel that must be open. tab: right-panel tab to show.
 *   need     command that must exist, else the step is left out (its module is missing).
 *   text     `{command.name}` is replaced by the command's current shortcut, `[Ctrl+K]` is drawn as a key.
 * Public API: PID.Guide = { init, start(stepId?), stop(), next(), back(), isActive(), step, steps() }.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const C = PID.Commands;

  const GAP = 14;     // card to ring
  const PAD = 6;      // ring to element
  const MARGIN = 12;  // card to window edge

  const tool = name => `#toolbar :is([data-command="${name}"], [data-action="${name}"])`;
  const STEPS = [
    {
      id: 'welcome', title: 'Welcome to P&ID Designer',
      text: 'This short tour shows where everything is. It does not change your drawing. Use Next and Back, or the [←] [→] keys; [Esc] ends the tour.',
    },
    {
      id: 'components', title: 'Components', side: 'left', targets: [['#left-panel']],
      text: 'All symbols are here: valves, pumps, vessels, instruments and ready-made control loops. Drag one onto the sheet, or click it and then click the sheet. Press {palette.search} to search.',
    },
    {
      id: 'sheet', title: 'The drawing sheet', targets: [['#canvas-wrap']],
      text: 'This is your drawing. Scroll to zoom, hold [Space] and drag to move around, and press {view.zoomFit} to see the whole sheet. Drop a valve on a pipe to insert it into the line.',
    },
    {
      id: 'pipes', title: 'Pipes and signal lines', targets: [[tool('tool.pipe'), '#toolbar .tb-lt'], ['#toolbar .tb-overflow'], ['#toolbar']],
      text: 'Pick the pipe tool ({tool.pipe}) and drag from one port to another. The list beside it sets the line type: process, utility, pneumatic, electric and more.',
    },
    {
      id: 'properties', title: 'Properties', side: 'right', tab: 'props', targets: [['#right-panel']],
      text: 'Select anything on the sheet to change its tag, size, line number or colour here. With nothing selected you edit the sheet and its title block.',
    },
    {
      id: 'history', title: 'History and versions', side: 'right', tab: 'history',
      targets: [['#right-tabs [data-tab="history"]', '#right-tabs [data-tab="versions"]']],
      text: 'Every change is kept. Step back to any point in History, and save named versions or issue revisions in Versions. {edit.undo} undoes the last change.',
    },
    {
      id: 'assistant', title: 'Assistant', side: 'right', tab: 'assistant', need: 'tools.assistant', targets: [['#right-panel']],
      text: 'Describe a process in plain English and it is drawn for you; then ask for changes. The built-in rules work without internet. Claude is optional and needs your own API key.',
    },
    {
      id: 'check', title: 'Check the drawing', side: 'right', tab: 'check', need: 'tools.check', targets: [['#right-panel']],
      text: 'Finds loose ends, duplicate tags, missing check valves and more while you draw. Click an issue to go to it; many can be repaired with Fix.',
    },
    {
      id: 'view3d', title: '2D, 3D and Tour', need: 'view3d.walk', targets: [['.v3d-toggle']],
      text: 'Switch between the P&ID and a 3D model of the same plant. Tour flies through the plant and can record a movie of it; with {view3d.walk} you walk through it yourself.',
    },
    {
      id: 'sheets', title: 'Sheets', need: 'sheets.add', targets: [['.sht-bar']],
      text: 'A project can have many sheets. Add, rename and reorder them here, and link lines across sheets with off-page connectors.',
    },
    {
      id: 'engineering', title: 'Simulate and documents',
      targets: [[tool('view.simulate'), tool('docs.open')], ['#toolbar .tb-overflow'], ['#toolbar']],
      text: 'Simulate runs the plant live on the sheet. Documents writes datasheets, instrument and line lists, loop sheets and a HAZOP worksheet from your drawing.',
    },
    {
      id: 'saving', title: 'Saving, export and backup', targets: [['#toolbar .tb-export', '#save-status'], ['#toolbar .tb-overflow'], ['#toolbar']],
      text: 'Changes are saved automatically, but only in this browser on this computer. Export makes picture, DXF, Excel and 3D files; print to PDF from the File menu. Back up all projects regularly with {exchange.backup}.',
    },
    {
      id: 'finish', title: 'Find anything', targets: [['#menubar']],
      text: 'Every command is in these menus. Quicker: press {help.commandPalette} and type a few letters. To see this tour again, choose Help ▸ Guided tour.',
    },
  ];

  let run = null; // the running tour: { steps, i, root, ring, card, …, tab, prevFocus, peek }

  /* ------------------------------------------------ geometry ------------------------------------------------ */

  function visibleRect(sel) {
    const el = document.querySelector(sel);
    if (!el || getComputedStyle(el).visibility === 'hidden') return null;
    const r = el.getBoundingClientRect();
    const box = { l: Math.max(0, r.left), t: Math.max(0, r.top), r: Math.min(innerWidth, r.right), b: Math.min(innerHeight, r.bottom) };
    return box.r - box.l > 1 && box.b - box.t > 1 ? box : null;
  }

  /** Box around the first group of targets with something visible, or null. */
  function targetBox(step) {
    for (const group of step.targets || []) {
      const boxes = group.map(visibleRect).filter(Boolean);
      if (!boxes.length) continue;
      return {
        l: Math.max(2, Math.min(...boxes.map(b => b.l)) - PAD), t: Math.max(2, Math.min(...boxes.map(b => b.t)) - PAD),
        r: Math.min(innerWidth - 2, Math.max(...boxes.map(b => b.r)) + PAD), b: Math.min(innerHeight - 2, Math.max(...boxes.map(b => b.b)) + PAD),
      };
    }
    return null;
  }

  /** Card position: beside the box where there is room, inside a box that fills the window, else mid-window. */
  function cardPos(box, w, h) {
    const W = innerWidth, H = innerHeight;
    const x = v => Math.max(MARGIN, Math.min(W - w - MARGIN, v));
    const y = v => Math.max(MARGIN, Math.min(H - h - MARGIN, v));
    if (!box) return { x: x((W - w) / 2), y: y((H - h) / 2) };
    const cx = (box.l + box.r - w) / 2, cy = (box.t + box.b - h) / 2;
    const tall = box.b - box.t > box.r - box.l;
    const spots = {
      below: box.b + GAP + h + MARGIN <= H && { x: x(cx), y: box.b + GAP },
      above: box.t - GAP - h - MARGIN >= 0 && { x: x(cx), y: box.t - GAP - h },
      right: box.r + GAP + w + MARGIN <= W && { x: box.r + GAP, y: y(cy) },
      left: box.l - GAP - w - MARGIN >= 0 && { x: box.l - GAP - w, y: y(cy) },
    };
    for (const side of tall ? ['right', 'left', 'below', 'above'] : ['below', 'above', 'right', 'left']) if (spots[side]) return spots[side];
    return { x: x(cx), y: y(cy) };
  }

  function place() {
    if (!run) return;
    const box = targetBox(run.steps[run.i]);
    run.root.classList.toggle('no-target', !box);
    const b = box || { l: innerWidth / 2, t: innerHeight / 2, r: innerWidth / 2, b: innerHeight / 2 };
    Object.assign(run.ring.style, { left: `${b.l}px`, top: `${b.t}px`, width: `${b.r - b.l}px`, height: `${b.b - b.t}px` });
    const p = cardPos(box, run.card.offsetWidth, run.card.offsetHeight);
    Object.assign(run.card.style, { left: `${Math.round(p.x)}px`, top: `${Math.round(p.y)}px` });
  }

  /* ------------------------------------------------- steps -------------------------------------------------- */

  /** Step text with shortcuts drawn as keys. A command without a shortcut is named by its label. */
  function richText(text) {
    return text.split(/(\{[\w.]+\}|\[[^\]]+\])/).filter(Boolean).map(part => {
      if (part[0] === '[') return UI.el('kbd', { class: 'kbd' }, part.slice(1, -1));
      if (part[0] !== '{') return part;
      const cmd = C.get(part.slice(1, -1));
      if (cmd && cmd.shortcut && cmd.shortcut.length) return UI.el('kbd', { class: 'kbd' }, C.format(cmd.shortcut));
      return cmd ? `“${typeof cmd.label === 'function' ? cmd.label() : cmd.label}”` : 'the menu';
    });
  }

  function unpeek() {
    if (run && run.peek) { run.peek.fold(); run.peek = null; }
  }

  function show(i) {
    const step = run.steps[i];
    run.i = i;
    if (run.peek && run.peek.side !== step.side) unpeek();
    if (step.side && !run.peek && PID.App.isPanelCollapsed(step.side)) {
      const fold = PID.App.peekPanel(step.side);
      if (fold) run.peek = { side: step.side, fold };
    }
    if (step.tab) PID.App.switchTab(step.tab, { persist: false, reveal: false });

    const last = i === run.steps.length - 1;
    run.card.dataset.step = step.id;
    run.title.textContent = step.title;
    run.text.replaceChildren(...richText(step.text));
    run.count.textContent = `${i + 1} of ${run.steps.length}`;
    run.bar.style.width = `${((i + 1) / run.steps.length) * 100}%`;
    run.backBtn.disabled = i === 0;
    run.skipBtn.hidden = last;
    run.nextBtn.textContent = last ? 'Finish' : i === 0 ? 'Start' : 'Next';
    place();
    run.nextBtn.focus({ preventScroll: true });
  }

  function next() {
    if (!run) return;
    if (run.i < run.steps.length - 1) show(run.i + 1); else stop();
  }
  function back() {
    if (run && run.i > 0) show(run.i - 1);
  }

  /* ----------------------------------------------- start / stop --------------------------------------------- */

  function onKey(e) {
    if (!run || UI.isModalOpen()) return;
    e.stopPropagation(); // no shortcut reaches the app behind the tour
    if (e.key === 'Tab') {
      e.preventDefault();
      const f = [run.skipBtn, run.backBtn, run.nextBtn].filter(b => !b.hidden && !b.disabled);
      const k = f.indexOf(document.activeElement);
      f[(k + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') { // the focused button takes it
      if (!run.card.contains(document.activeElement)) { e.preventDefault(); run.nextBtn.focus(); }
      return;
    }
    const act = { Escape: stop, ArrowRight: next, PageDown: next, ArrowLeft: back, PageUp: back }[e.key];
    if (act) { e.preventDefault(); act(); } else if (C.match(e)) e.preventDefault(); // nor the browser's own Ctrl+S, Ctrl+P …
  }

  function start(stepId) {
    if (run) return false;
    UI.closeMenus();
    const steps = STEPS.filter(s => !s.need || C.has(s.need));
    const btn = (label, cls, onclick) => {
      const b = UI.el('button', { class: `btn ${cls}`, type: 'button' }, label);
      b.addEventListener('click', onclick);
      return b;
    };
    const r = {
      steps, i: 0, peek: null, tab: PID.App.tab, prevFocus: document.activeElement, was3d: !!(PID.View3D && PID.View3D.isActive()),
      ring: UI.el('div', { class: 'guide-ring', 'aria-hidden': 'true' }),
      title: UI.el('div', { class: 'guide-title', id: 'guide-title' }),
      text: UI.el('div', { class: 'guide-text', id: 'guide-text' }),
      count: UI.el('span', { class: 'guide-count' }),
      bar: UI.el('span'),
      skipBtn: btn('Skip tour', 'btn-sm guide-skip', () => stop()),
      backBtn: btn('Back', 'btn-sm', back),
      nextBtn: btn('Next', 'btn-sm btn-primary', next),
    };
    r.card = UI.el('div', { class: 'guide-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'guide-title', 'aria-describedby': 'guide-text' },
      UI.el('div', { class: 'guide-progress', 'aria-hidden': 'true' }, r.bar),
      UI.el('div', { class: 'guide-body', 'aria-live': 'polite' }, r.title, r.text),
      UI.el('div', { class: 'guide-foot' }, r.count, UI.el('span', { class: 'spacer' }), r.skipBtn, r.backBtn, r.nextBtn));
    r.root = UI.el('div', { id: 'guide', class: 'guide' }, r.ring, r.card);
    // a click beside the card does nothing, and does not take the focus off its buttons
    r.root.addEventListener('mousedown', e => { if (!r.card.contains(e.target)) e.preventDefault(); });
    r.root.addEventListener('contextmenu', e => e.preventDefault());
    if (r.was3d) PID.View3D.hide(); // the steps explain the drawing
    document.body.appendChild(r.root);
    run = r;
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    // panels and the toolbar settle after the event: measure again
    r.watch = new ResizeObserver(() => place());
    for (const sel of ['#left-panel', '#right-panel', '#center', '#toolbar']) {
      const el = document.querySelector(sel);
      if (el) r.watch.observe(el);
    }
    show(Math.max(0, steps.findIndex(s => s.id === stepId)));
    return true;
  }

  function stop() {
    if (!run) return;
    const r = run;
    unpeek();
    run = null;
    r.watch.disconnect();
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
    r.root.remove();
    if (r.was3d) PID.View3D.show();
    PID.App.switchTab(r.tab, { persist: false, reveal: false });
    if (r.prevFocus && document.contains(r.prevFocus) && r.prevFocus.focus) r.prevFocus.focus({ preventScroll: true });
  }

  PID.Guide = {
    init() {
      C.register('help.tour', { label: 'Guided tour', icon: 'play', group: 'help', run: () => { start(); } });
    },
    start, stop, next, back,
    isActive: () => !!run,
    get step() { return run ? run.steps[run.i].id : null; },
    steps: () => STEPS.filter(s => !s.need || C.has(s.need)).map(s => s.id),
  };
})(window.PID);
