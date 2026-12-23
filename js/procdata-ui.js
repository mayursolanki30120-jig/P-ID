/* P&ID Designer — procdata-ui.js: PID.ProcUI
 * User interface of the process data & engineering calculations (engine: js/procdata.js + js/procdata-lib.js):
 *   - 'Calc' tab in the right panel: stream data editor + results for the selected line / pump / control valve /
 *     relief valve / exchanger / vessel / stream table, or a plant overview (streams, equipment, issues) when nothing
 *     is selected. Formulas are shown with the numbers substituted; SI / US toggle; everything flagged PRELIMINARY;
 *   - hydraulic overlay on the canvas (every line coloured by its velocity status, velocity labels);
 *   - dialogs: Size all lines, Renumber streams, Mass balance, Fluid library (with a property calculator),
 *     Calculation report (HTML / print), Datasheet of one item, Process settings;
 *   - 'Process' menu items, editor context-menu items and a compact section in the Properties panel.
 * Styles: css/procdata.css (.pd-*). Never mutates the doc except through PID.ProcData (one commit per action).
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const el = UI.el;
  const bus = PID.bus;
  const C = PID.ProcCalc;
  const U = C && C.Units;
  const P = () => PID.ProcData;
  const fmt = C ? C.fmt : String;
  const num = C ? C.num : Number;
  const isNum = v => typeof v === 'number' && isFinite(v);
  const doc = () => (PID.app && PID.app.doc) || null;
  const safe = (fn, dflt) => { try { return fn(); } catch (e) { console.error('[PID.ProcUI]', e); return dflt; } };
  const esc = s => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, a, b) => `${n} ${n === 1 ? a : b || a + 's'}`;
  const LS = { overlay: 'pid.proc.overlay', collapsed: 'pid.proc.collapsed' };
  const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } };

  const ui = { pane: null, tabBtn: null, badge: null, head: null, body: null, stale: true, timer: 0, ovTimer: 0, overlay: lsGet(LS.overlay) === '1', legend: null, propsBoxes: new Set(), collapsed: new Set() };
  try { JSON.parse(lsGet(LS.collapsed) || '[]').forEach(k => ui.collapsed.add(k)); } catch (e) { /* ignore */ }

  /* ==============================================================================================================
   * Icons (registered only when the core set lacks them)
   * ============================================================================================================ */
  const ICONS = {
    calc: '<rect x="5" y="2.5" width="14" height="19" rx="2"/><rect x="8" y="5.5" width="8" height="4" rx="0.8"/><path d="M8.5 13h.01M12 13h.01M15.5 13h.01M8.5 16.5h.01M12 16.5h.01M15.5 16.5h.01M8.5 19.2h.01M12 19.2h.01M15.5 19.2h.01"/>',
    ruler: '<path d="M3.5 15.5l12-12 5 5-12 12z"/><path d="M7.5 11.5l2 2M10.5 8.5l1.5 1.5M13.5 5.5l2 2M5 14l1.5 1.5"/>',
    droplet: '<path d="M12 3.2s-6.2 6.6-6.2 11a6.2 6.2 0 0 0 12.4 0c0-4.4-6.2-11-6.2-11z"/>',
    scale: '<path d="M12 3.5v17M7 20.5h10M4.5 7.5h15"/><path d="M4.5 7.5l-2.5 6a3 3 0 0 0 5 0zM19.5 7.5l-2.5 6a3 3 0 0 0 5 0z"/>',
    clipboard: '<rect x="5" y="4.5" width="14" height="17" rx="2"/><rect x="8.5" y="2.5" width="7" height="4" rx="1"/><path d="M8.5 11.5h7M8.5 15h7M8.5 18.2h4"/>',
    gauge: '<path d="M4.2 17.5a8.5 8.5 0 1 1 15.6 0"/><path d="M12 13.5l4.2-4.2"/><circle cx="12" cy="13.5" r="1.4"/>',
    flow: '<path d="M3 8h13l-3-3M3 8l0 0M21 16H8l3 3"/>',
  };
  function registerIcons() {
    if (!UI.registerIcon) return;
    for (const k in ICONS) if (!(UI.hasIcon && UI.hasIcon(k))) UI.registerIcon(k, ICONS[k]);
  }
  const add = (parent, ...kids) => { for (const k of kids) if (k) parent.append(k); return parent; };
  const ic = (name, size) => UI.el('span', { class: 'pd-ic', 'aria-hidden': 'true', html: UI.icon(name, size || 14) });

  /* ==============================================================================================================
   * Small helpers
   * ============================================================================================================ */
  const sys = () => (P() ? P().cfg().units : 'SI');
  const UNIT_X = { pct: '%' };
  const unitOf = q => (UNIT_X[q] !== undefined ? UNIT_X[q] : U.unit(q, sys()));
  /** Display text of an internal value: '12.3 m/s' (or '—'). */
  const dv = (q, v, opts) => {
    if (!isNum(v)) return '—';
    const x = UNIT_X[q] !== undefined ? v : U.to(q, v, sys());
    const u = unitOf(q);
    return fmt(x, opts && opts.sig) + (opts && opts.bare ? '' : u ? ' ' + u : '');
  };
  const dvBare = (q, v) => dv(q, v, { bare: true });
  /** Plain number for an input box (no digit grouping). */
  const fmtIn = (q, v) => {
    if (!isNum(v)) return '';
    const x = UNIT_X[q] !== undefined ? v : U.to(q, v, sys());
    return String(parseFloat(x.toPrecision(5)));
  };
  const fromIn = (q, text) => {
    const n = num(text);
    if (n === null) return null;
    return UNIT_X[q] !== undefined || q === 'none' ? n : U.from(q, n, sys());
  };
  const runLabel = run => (run.lineNo ? run.lineNo : run.no ? `Stream ${run.no}` : 'Unnamed line');
  const tagOf = c => {
    if (!c || !c.it) return '';
    const pr = c.it.props || {};
    if (c.kind === 'connector') return String(pr.text || pr.label || c.it.tag || c.it.desc || (c.def && c.def.name) || 'connector').replace(/\s+/g, ' ').trim();
    return c.it.tag || (c.def && c.def.name) || 'item';
  };
  /** Stream number diamond (inline SVG outline so the border survives any size). */
  function diamond(text, lg, empty) {
    const w = lg ? 36 : 24, h = lg ? 24 : 16;
    return el('span', { class: ['pd-diamond', lg ? 'lg' : '', empty ? 'empty' : ''], title: empty ? 'No stream number' : 'Stream ' + text },
      el('span', { class: 'pd-diamond-bg', 'aria-hidden': 'true', html: `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path d="M1 ${h / 2}L${w * 0.2} 1H${w * 0.8}L${w - 1} ${h / 2}L${w * 0.8} ${h - 1}H${w * 0.2}Z" vector-effect="non-scaling-stroke"/></svg>` }),
      el('span', { class: 'pd-diamond-t' }, text));
  }
  const SEV_ICON = { error: 'x-circle', warning: 'alert', info: 'info' };
  const STATUS = {
    ok: { cls: 'ok', text: 'OK' }, slow: { cls: 'info', text: 'Low velocity' }, fast: { cls: 'err', text: 'Too fast' },
    dp: { cls: 'warn', text: 'High Δp' }, unknown: { cls: 'mute', text: 'No data' }, nosize: { cls: 'mute', text: 'No size' },
  };
  const chip = (cls, text, tip) => el('span', { class: `pd-chip ${cls}`, title: tip || null }, text);
  const statusChip = s => { const x = STATUS[s] || STATUS.unknown; return chip(x.cls, x.text); };
  const sizeStyle = () => (sys() === 'US' ? 'in' : 'dn');
  const sizeTxt = size => (size ? C.sizeLabel(size, sizeStyle()) : '—');

  function selectItems(ids, zoom) {
    const E = PID.Editor;
    if (!E || !ids || !ids.length) return;
    safe(() => E.select(ids));
    if (zoom && E.zoomToItems) safe(() => E.zoomToItems(ids));
  }
  function persistCollapsed() { lsSet(LS.collapsed, JSON.stringify(Array.from(ui.collapsed))); }

  /** Collapsible section in the Calc panel. */
  function section(key, title, children, opts) {
    opts = opts || {};
    const collapsed = ui.collapsed.has(key) ? true : ui.collapsed.has('!' + key) ? false : !!opts.collapsed;
    const sec = el('section', { class: ['pd-sec', collapsed ? 'collapsed' : '', opts.cls], 'data-sec': key });
    const tog = el('button', { type: 'button', class: 'pd-sec-head', 'aria-expanded': String(!collapsed) },
      el('span', { class: 'pd-chev', html: UI.icon('chevron-down', 13) }),
      opts.icon ? ic(opts.icon, 13) : null,
      el('span', { class: 'pd-sec-title' }, title),
      opts.badge || null);
    tog.addEventListener('click', () => {
      const now = !sec.classList.contains('collapsed');
      sec.classList.toggle('collapsed', now);
      tog.setAttribute('aria-expanded', String(!now));
      ui.collapsed.delete(key); ui.collapsed.delete('!' + key);
      if (now !== !!opts.collapsed) ui.collapsed.add(now ? key : '!' + key);
      persistCollapsed();
    });
    const head = el('div', { class: 'pd-sec-bar' }, tog, opts.actions ? el('div', { class: 'pd-sec-actions' }, opts.actions) : null);
    sec.append(head, el('div', { class: 'pd-sec-body' }, children));
    return sec;
  }
  /** Key/value result grid: rows = [[label, value(Node|string), extra(Node|string)?, tip?]]. */
  function kv(rows) {
    const g = el('div', { class: 'pd-kv' });
    for (const r of rows) {
      if (!r) continue;
      g.append(el('div', { class: 'pd-k', title: r[3] || null }, r[0]), el('div', { class: 'pd-v' }, r[1] === null || r[1] === undefined ? '—' : r[1]), el('div', { class: 'pd-x' }, r[2] || ''));
    }
    return g;
  }
  function warnList(list) {
    const items = (list || []).filter(Boolean);
    if (!items.length) return null;
    return el('ul', { class: 'pd-warns' }, items.map(w => el('li', { class: `sev-${w.sev || 'warning'}` }, ic(SEV_ICON[w.sev] || 'alert', 13), el('span', null, w.text))));
  }
  function assumedList(list) {
    if (!list || !list.length) return null;
    return el('details', { class: 'pd-assumed' }, el('summary', null, `${plural(list.length, 'assumption')} — enter the value to replace it`),
      el('ul', null, list.map(t => el('li', null, t))));
  }
  /** Formula block: lines = [[name, expression, result]]. */
  function formulas(lines, note) {
    const box = el('div', { class: 'pd-formulas' });
    for (const l of lines) {
      if (!l) continue;
      box.appendChild(el('div', { class: 'pd-f' }, el('div', { class: 'pd-f-name' }, l[0]), el('div', { class: 'pd-f-expr' }, l[1]), l[2] ? el('div', { class: 'pd-f-res' }, '= ' + l[2]) : null));
    }
    if (note) box.appendChild(el('div', { class: 'pd-f-note' }, note));
    return box;
  }
  const btn = (label, icon, onClick, opts) => {
    opts = opts || {};
    const b = el('button', { type: 'button', class: ['btn', 'btn-sm', opts.primary ? 'btn-primary' : '', opts.ghost ? 'btn-ghost' : '', opts.cls], title: opts.title || null, disabled: !!opts.disabled },
      icon ? el('span', { class: 'btn-icon', html: UI.icon(icon, 13) }) : null, label ? el('span', null, label) : null);
    b.addEventListener('click', e => { e.preventDefault(); onClick(e, b); });
    return b;
  };
  const prelimNote = () => el('div', { class: 'pd-prelim' }, ic('alert', 13), el('span', null, 'Preliminary estimates for early design only — verify with detailed calculations and vendor data before purchase or construction.'));

  /* ---------- input rows ---------- */

  let fkeySeq = 0;
  /** Numeric input row. spec = {key, label, q, value (internal), ph (internal number | text), tip, onCommit(internal|null)}. */
  function numRow(spec) {
    const id = 'pd-in-' + (++fkeySeq);
    const inp = el('input', { id, class: 'input input-sm pd-in', type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
      value: fmtIn(spec.q, spec.value), placeholder: typeof spec.ph === 'number' ? fmtIn(spec.q, spec.ph) : (spec.ph || ''), 'data-fkey': spec.fkey || spec.key, 'aria-label': spec.label });
    const commit = () => {
      const raw = inp.value.trim();
      const old = fmtIn(spec.q, spec.value);
      if (raw === old) { inp.classList.remove('invalid'); return; }
      if (raw === '') { inp.classList.remove('invalid'); spec.onCommit(null); return; }
      const v = fromIn(spec.q, raw);
      if (v === null) { inp.classList.add('invalid'); UI.toast(`"${raw}" is not a number`, { type: 'warn' }); return; }
      if (spec.min !== undefined && v < spec.min) { inp.classList.add('invalid'); UI.toast(`${spec.label} must be at least ${spec.min}`, { type: 'warn' }); return; }
      inp.classList.remove('invalid');
      spec.onCommit(v);
    };
    inp.addEventListener('change', commit);
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { inp.value = fmtIn(spec.q, spec.value); inp.blur(); }
      e.stopPropagation();
    });
    const u = spec.unit !== undefined ? spec.unit : spec.q && spec.q !== 'none' ? unitOf(spec.q) : '';
    return el('div', { class: ['pd-row', spec.src ? 'src-' + spec.src : ''] },
      el('label', { class: 'pd-label', for: id, title: spec.tip || spec.label }, spec.label),
      el('div', { class: 'pd-ctl' }, inp, u ? el('span', { class: 'pd-unit' }, u) : null, spec.extra || null));
  }
  function textRow(spec) {
    const id = 'pd-in-' + (++fkeySeq);
    const inp = el('input', { id, class: ['input', 'input-sm', 'pd-in', spec.mono ? 'mono' : ''], type: 'text', value: spec.value || '', placeholder: spec.ph || '', 'data-fkey': spec.key, 'aria-label': spec.label, spellcheck: 'false' });
    const commit = () => { const v = inp.value.trim(); if (v !== (spec.value || '')) spec.onCommit(v || null); };
    inp.addEventListener('change', commit);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } else if (e.key === 'Escape') { inp.value = spec.value || ''; inp.blur(); } e.stopPropagation(); });
    return el('div', { class: 'pd-row' }, el('label', { class: 'pd-label', for: id, title: spec.tip || spec.label }, spec.label), el('div', { class: 'pd-ctl' }, inp, spec.extra || null));
  }
  /** options = [{value, label, group?}] */
  function selectEl(options, value, onChange, opts) {
    opts = opts || {};
    const s = el('select', { class: ['select', 'input-sm', 'pd-sel', opts.cls], 'data-fkey': opts.fkey || null, 'aria-label': opts.label || null, id: opts.id || null });
    const groups = new Map();
    for (const o of options) {
      const opt = el('option', { value: o.value }, o.label);
      if (String(o.value) === String(value === null || value === undefined ? '' : value)) opt.selected = true;
      if (o.group) {
        if (!groups.has(o.group)) { const g = el('optgroup', { label: o.group }); groups.set(o.group, g); s.appendChild(g); }
        groups.get(o.group).appendChild(opt);
      } else s.appendChild(opt);
    }
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }
  function selectRow(spec) {
    const id = 'pd-in-' + (++fkeySeq);
    const s = selectEl(spec.options, spec.value, v => spec.onCommit(v === '' ? null : v), { fkey: spec.key, label: spec.label, id });
    return el('div', { class: 'pd-row' }, el('label', { class: 'pd-label', for: id, title: spec.tip || spec.label }, spec.label), el('div', { class: 'pd-ctl' }, s, spec.extra || null));
  }
  const fluidOptions = (autoLabel) => [{ value: '', label: autoLabel || 'Auto (from line data)' }].concat(C.FLUIDS.map(f => ({ value: f.id, label: f.name, group: f.group })));

  /* ==============================================================================================================
   * Tab + pane
   * ============================================================================================================ */

  function ensureTab() {
    const tabs = document.getElementById('right-tabs');
    const panel = document.getElementById('right-panel');
    if (!tabs || !panel) return null;
    let b = tabs.querySelector('[data-tab="calc"]');
    if (!b) {
      b = el('button', { type: 'button', class: 'tab tab-calc', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'calc-panel', dataset: { tab: 'calc' }, tabindex: '-1', 'aria-label': 'Process calculations (Alt+Shift+C)', title: 'Process data & calculations (Alt+Shift+C)' });
      b.appendChild(el('span', { class: 'pd-tab-ic', 'aria-hidden': 'true', html: UI.icon('calc', 13) }));
      b.appendChild(el('span', { class: 'tab-calc-label' }, 'Calc'));
      ui.badge = el('span', { class: 'badge pd-tab-badge', hidden: true });
      b.appendChild(ui.badge);
      tabs.appendChild(b);
    }
    ui.tabBtn = b;
    ui.badge = b.querySelector('.pd-tab-badge');
    let pane = document.getElementById('calc-panel');
    if (!pane) {
      pane = el('div', { id: 'calc-panel', class: 'tab-pane pd-pane', role: 'tabpanel', hidden: true, 'aria-label': 'Process calculations' });
      panel.appendChild(pane);
    }
    return pane;
  }

  function build() {
    const pane = ensureTab();
    if (!pane) return false;
    ui.pane = pane;
    pane.textContent = '';
    ui.seg = el('div', { class: 'seg pd-units', role: 'group', 'aria-label': 'Units' });
    for (const u of ['SI', 'US']) {
      const b = el('button', { type: 'button', 'data-u': u, title: u === 'SI' ? 'SI units (kg/h, barg, °C, m/s)' : 'US units (lb/h, psig, °F, ft/s)' }, u);
      b.addEventListener('click', () => { if (sys() !== u) P().setCfg({ units: u }, 'Units: ' + u); });
      ui.seg.appendChild(b);
    }
    const more = el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Process tools', 'aria-haspopup': 'menu', 'data-tip': 'Process tools', 'data-tip-pos': 'bottom-left', html: UI.icon('more', 16) });
    more.addEventListener('click', () => UI.dropdown(more, menuItems(), { align: 'right' }));
    ui.ovBtn = el('button', { type: 'button', class: 'icon-btn sm pd-ov-btn', 'aria-label': 'Hydraulic overlay', 'aria-pressed': 'false', 'data-tip': 'Hydraulic overlay (Alt+Shift+V)', 'data-tip-pos': 'bottom-left', html: UI.icon('gauge', 16) });
    ui.ovBtn.addEventListener('click', () => setOverlay(!ui.overlay));
    ui.head = el('div', { class: 'pd-head' },
      el('div', { class: 'pd-head-title' }, ic('calc', 15), el('div', { class: 'pd-head-txt' }, el('span', null, 'Process calcs'), el('span', { class: 'pd-head-sub', title: 'All results are preliminary estimates' }, 'Preliminary estimates'))),
      el('div', { class: 'spacer' }), ui.seg, ui.ovBtn, more);
    ui.body = el('div', { class: 'pd-body' });
    pane.append(ui.head, ui.body);
    ui.stale = true;
    return true;
  }

  const visible = () => !!(ui.pane && !ui.pane.hidden && ui.pane.isConnected);
  function schedule(delay) {
    clearTimeout(ui.timer);
    ui.timer = setTimeout(() => { if (visible()) render(); else ui.stale = true; renderBadge(); refreshProps(); }, delay === undefined ? 60 : delay);
  }

  function renderBadge() {
    if (!ui.badge) return;
    const A = safe(() => P().analyze(), null);
    const n = A ? A.issues.filter(i => i.sev !== 'info').length : 0;
    const err = A ? A.issues.some(i => i.sev === 'error') : false;
    ui.badge.hidden = !n;
    ui.badge.textContent = String(n);
    ui.badge.className = 'badge pd-tab-badge ' + (err ? 'danger' : 'warn');
    ui.badge.title = n ? `${plural(n, 'process warning')} — see the Calc tab` : '';
  }

  /** Re-render the panel for the current selection, keeping focus and scroll. */
  function render() {
    if (!ui.body) return;
    ui.stale = false;
    const ae = document.activeElement;
    const fkey = ae && ui.pane.contains(ae) && ae.dataset ? ae.dataset.fkey : null;
    const selStart = fkey && typeof ae.selectionStart === 'number' ? [ae.selectionStart, ae.selectionEnd] : null;
    const scroll = ui.body.scrollTop;
    ui.seg.querySelectorAll('button').forEach(b => { const on = b.dataset.u === sys(); b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); });
    ui.ovBtn.classList.toggle('active', ui.overlay);
    ui.ovBtn.setAttribute('aria-pressed', String(ui.overlay));
    fkeySeq = 0;
    const kids = safe(() => view(), [el('div', { class: 'empty-state' }, 'The calculation view failed — see the console.')]);
    ui.body.replaceChildren(...kids.filter(Boolean));
    ui.body.scrollTop = scroll;
    if (fkey) {
      const n = ui.body.querySelector(`[data-fkey="${CSS.escape(fkey)}"]`);
      if (n) { n.focus({ preventScroll: true }); if (selStart && n.setSelectionRange) safe(() => n.setSelectionRange(selStart[0], selStart[1])); }
    }
  }

  /** What to show: by selection. */
  function view() {
    const d = doc();
    const A = d && P().analyze(d);
    if (!A) return [el('div', { class: 'empty-state' }, 'No drawing open.')];
    const sel = PID.Editor && PID.Editor.selection ? PID.Editor.selection.filter(id => d.get(id)) : [];
    if (sel.length) {
      // a whole line (several pieces of one run) counts as one line
      const runs = new Set(sel.map(id => A.runByPipe.get(id)).filter(Boolean));
      if (runs.size === 1 && sel.every(id => A.runByPipe.get(id))) return lineView(A, Array.from(runs)[0]);
      if (sel.length === 1) {
        const it = d.get(sel[0]);
        if (it.type === 'block' && it.kind === 'streamTable') return tableView(A, it);
        if (it.type === 'block' && it.kind === 'streamFlag') {
          const run = A.runByPipe.get(it.props && it.props.pipe);
          if (run) return lineView(A, run);
        }
        const r = A.calcs.get(it.id);
        if (r) return compView(A, A.comps.get(it.id), r);
        if (it.type === 'pipe') return [hintCard('signal', 'This is a signal / instrument line', 'Stream data and hydraulics apply to process and utility lines only.'), ...overview(A, true)];
        if (it.type === 'component') {
          const c = A.comps.get(it.id);
          const run = A.inlineRun.get(it.id);
          if (run) return [hintCard('valve', `${tagOf(c)} sits on ${runLabel(run.run)}`, 'In-line items have no calculation of their own — the line data is shown below.'), ...lineView(A, run.run)];
          return [hintCard('component', `${tagOf(c) || 'This item'} has no process calculation`, 'Calculations exist for lines, pumps, control valves, relief valves, heat exchangers and vessels.'), ...overview(A, true)];
        }
      }
      return [hintCard('layers', `${plural(sel.length, 'item')} selected`, 'Select one line or one piece of equipment to see its calculation.'), ...overview(A, true)];
    }
    return overview(A);
  }
  function hintCard(icon, title, text) {
    return el('div', { class: 'pd-hint' }, ic(icon, 16), el('div', null, el('div', { class: 'pd-hint-title' }, title), el('div', { class: 'pd-hint-text' }, text)));
  }

  /* ==============================================================================================================
   * Overview (nothing selected)
   * ============================================================================================================ */

  function overview(A, compact) {
    const out = [];
    const sized = A.runs.filter(r => r.sizing);
    const bad = sized.filter(r => r.sizing.current && (r.sizing.current.status === 'fast' || r.sizing.current.status === 'dp'));
    const nosize = sized.filter(r => !r.sizing.current);
    const numbered = A.runs.filter(r => r.no);
    const issues = A.issues;
    const nErr = issues.filter(i => i.sev === 'error').length, nWarn = issues.filter(i => i.sev === 'warning').length;
    if (!compact) {
      out.push(el('div', { class: 'pd-stats' },
        stat(numbered.length, 'Streams', `${A.runs.filter(r => r.hasOwn).length} with own data`),
        stat(sized.length, 'Lines with flow', bad.length ? `${bad.length} need resizing` : nosize.length ? `${nosize.length} without size` : 'all within limits', bad.length ? 'warn' : ''),
        stat(A.calcs.size, 'Equipment calcs', `${Array.from(A.calcs.values()).filter(r => r.kind === 'pump').length} pumps`),
        stat(nErr + nWarn, 'Warnings', nErr ? `${plural(nErr, 'error')}` : 'no errors', nErr ? 'err' : nWarn ? 'warn' : 'ok')));
      out.push(el('div', { class: 'pd-actions' },
        btn('Size all lines', 'ruler', () => sizeAllDialog(), { primary: true, title: 'Velocity / pressure drop check of every line (Alt+Shift+Z)' }),
        btn('Renumber', 'list', () => renumberDialog(), { title: 'Number the streams in flow order' }),
        btn('Stream table', 'table', () => P().insertStreamTable(), { title: 'Insert a heat & material balance table on the sheet' }),
        btn(P().flagsOn() ? 'Hide flags' : 'Stream flags', 'tag', () => P().showFlags(), { title: 'Stream number diamonds on the lines' }),
        btn('Mass balance', 'scale', () => balanceDialog()),
        btn('Report', 'printer', () => report(), { title: 'Calculation report (HTML / print)' })));
      if (!A.runs.some(r => r.hasOwn) && !A.calcs.size) {
        out.push(hintCard('info', 'Start with the stream data', 'Select a process line and enter its flow, pressure and temperature (or pick a fluid). Flows carry on through tees, pumps and exchangers; pumps, valves and exchangers then calculate themselves.'));
      }
    }
    // streams
    const rows = A.runs.filter(r => r.no || r.hasOwn || r.mMax > 0).sort(P().byStreamNo);
    if (rows.length) {
      const t = el('table', { class: 'pd-table pd-click pd-fixed' });
      t.appendChild(el('colgroup', null, ['34px', '', '19%', '17%', '16px'].map(w => el('col', { style: w ? { width: w } : null }))));
      t.appendChild(el('thead', null, el('tr', null, ['#', 'Line / fluid', unitOf('massFlow'), unitOf('velocity'), ''].map((h, i) => el('th', { class: i === 2 || i === 3 ? 'num' : null, title: i === 2 ? 'Mass flow' : i === 3 ? 'Velocity' : null }, h)))));
      const tb = el('tbody');
      for (const r of rows.slice(0, 60)) {
        const h = r.sizing && r.sizing.current && r.sizing.current.h;
        const st = r.sizing ? (r.sizing.current ? r.sizing.current.status : 'nosize') : 'unknown';
        const tr = el('tr', { tabindex: '0', title: 'Select this line' },
          el('td', { class: 'mono' }, r.no ? diamond(r.no) : ''),
          el('td', { title: `${r.lineNo || 'no line number'} · ${r.fluid ? r.fluid.name : r.fluidText || 'no fluid'}` }, el('div', { class: 'mono pd-ell' }, r.lineNo || '—'), el('div', { class: 'pd-mini pd-ell' }, r.fluid ? r.fluid.name : r.fluidText || '—')),
          el('td', { class: 'num' }, isNum(r.mMax) ? dvBare('massFlow', r.mMax) : '—'),
          el('td', { class: 'num' }, h ? dvBare('velocity', h.v) : '—'),
          el('td', null, r.sizing ? statusDot(st) : ''));
        const go = () => selectItems(r.pieces, true);
        tr.addEventListener('click', go);
        tr.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
        tb.appendChild(tr);
      }
      t.appendChild(tb);
      out.push(section('ov.streams', 'Streams', [el('div', { class: 'pd-scroll-x' }, t)], { icon: 'flow', badge: el('span', { class: 'pd-count' }, String(rows.length)) }));
    }
    // equipment
    const eq = Array.from(A.calcs.entries()).filter(([, r]) => r.kind !== 'vessel' && r.kind !== 'equip');
    if (eq.length) {
      const list = el('div', { class: 'pd-eqlist' });
      for (const [id, r] of eq) {
        const c = A.comps.get(id);
        const worst = (r.warnings || []).some(w => w.sev === 'error') ? 'err' : (r.warnings || []).some(w => w.sev === 'warning') ? 'warn' : 'ok';
        const b = el('button', { type: 'button', class: 'pd-eq' },
          el('span', { class: `pd-dot ${worst}` }),
          el('span', { class: 'pd-eq-tag mono' }, tagOf(c)),
          el('span', { class: 'pd-eq-kind' }, r.label),
          el('span', { class: 'pd-eq-res' }, keyResult(r)));
        b.addEventListener('click', () => selectItems([id], true));
        list.appendChild(b);
      }
      out.push(section('ov.equip', 'Equipment', [list], { icon: 'pump', badge: el('span', { class: 'pd-count' }, String(eq.length)) }));
    }
    // issues
    if (issues.length) {
      const list = el('div', { class: 'pd-issues' });
      for (const is of issues.slice(0, 80)) {
        const b = el('button', { type: 'button', class: `pd-issue sev-${is.sev}` }, ic(SEV_ICON[is.sev] || 'info', 13), el('span', null, is.message));
        b.addEventListener('click', () => selectItems(is.items, true));
        list.appendChild(b);
      }
      out.push(section('ov.issues', 'Warnings', [list], { icon: 'alert', badge: el('span', { class: `pd-count ${nErr ? 'err' : nWarn ? 'warn' : ''}` }, String(issues.length)), collapsed: compact }));
    }
    if (!compact) out.push(prelimNote());
    return out;
  }
  const stat = (n, label, sub, cls) => el('div', { class: ['pd-stat', cls] }, el('div', { class: 'pd-stat-n' }, String(n)), el('div', { class: 'pd-stat-l' }, label), el('div', { class: 'pd-stat-s' }, sub));
  const statusDot = s => { const x = STATUS[s] || STATUS.unknown; return el('span', { class: `pd-dot ${x.cls}`, title: x.text }); };
  function keyResult(r) {
    switch (r.kind) {
      case 'pump': return isNum(r.H) ? `${dv('head', r.H)} · ${dv('power', r.Pshaft)}` : '—';
      case 'cv': return isNum(r.cv) ? `Cv ${fmt(r.cv)}${r.body ? ' · ' + r.body.nps + '"' : ''}` : '—';
      case 'psv': return r.orifice ? `${r.multiple ? r.multiple + ' × ' : ''}${r.orifice.letter} (${r.orifice.body})` : r.unsupported ? 'n/a' : '—';
      case 'hx': return isNum(r.Q) ? `${dv('duty', r.Q)}${r.area ? ' · ' + dv('hxArea', r.area) : ''}` : '—';
      default: return '';
    }
  }

  /* ==============================================================================================================
   * Line view
   * ============================================================================================================ */

  const QB = { mass: 'massFlow', vol: 'volFlow', std: 'stdFlow' };
  const QB_LABEL = { mass: 'Mass', vol: 'Volume (actual)', std: 'Normal gas' };

  function lineView(A, run) {
    const out = [];
    const d = run.d || {};
    const own = run.own || {};
    const inh = run.inh || {};
    const set = (patch, label) => P().setStream(run.pieces[0], patch, label);
    const sz = run.sizing;
    const cur = sz && sz.current;
    const rec = sz && sz.recommended;
    const st = sz ? (cur ? cur.status : 'nosize') : 'unknown';
    // header card
    const from = run.start.comp ? tagOf(run.start.comp) : run.start.host ? runLabel(run.start.host) : 'free end';
    const to = run.end.comp ? tagOf(run.end.comp) : run.end.host ? runLabel(run.end.host) : 'free end';
    out.push(el('div', { class: 'pd-card' },
      el('div', { class: 'pd-card-top' },
        run.no ? diamond(run.no, true) : diamond('?', true, true),
        el('div', { class: 'pd-card-title' }, el('div', { class: 'pd-card-name mono truncate' }, runLabel(run)),
          el('div', { class: 'pd-card-sub truncate' }, `${from} → ${to}${run.pieces.length > 1 ? ` · ${run.pieces.length} pieces` : ''}`)),
        sz ? statusChip(st) : null),
      el('div', { class: 'pd-card-meta' },
        el('span', null, run.fluid ? run.fluid.name : run.fluidText || 'no fluid'),
        run.fluidSrc === 'auto' ? chip('mute', 'auto', 'Fluid recognised from the line\'s fluid text / service code') : run.fluidSrc === 'inherited' ? chip('mute', 'inherited') : null,
        el('span', { class: 'pd-sep' }, '·'), el('span', null, run.service ? C.SERVICES[run.service.key].name : '—'),
        el('span', { class: 'pd-sep' }, '·'), el('span', { class: 'mono' }, run.sizeText || 'no size'))));
    if (inh.from && !(num(own.q) > 0)) {
      const src = A.runs.find(r => r.id === inh.from);
      const via = inh.via && A.comps.get(inh.via);
      out.push(el('div', { class: 'pd-inh' }, ic('link', 13), el('span', null, `Flow${inh.fluid ? ', fluid' : ''}${inh.t !== undefined ? ', temperature' : ''} carried over from ${src ? runLabel(src) : 'upstream'}${via ? ' through ' + tagOf(via) : ''}. Enter a value to override.`)));
    }

    /* stream data */
    const qb = d.qb || 'mass';
    const qInh = !(num(own.q) > 0) && isNum(run.m) ? run.m : null;
    const basisSel = selectEl(Object.keys(QB).map(k => ({ value: k, label: QB_LABEL[k] })), qb, v => {
      // convert the entered value to the new basis so the flow stays the same
      const patch = { qb: v === 'mass' ? null : v };
      if (num(own.q) > 0 && isNum(run.m) && run.props.rho) {
        patch.q = v === 'mass' ? run.m : v === 'vol' ? run.m / run.props.rho : run.props.rhoN ? run.m / run.props.rhoN : null;
        if (patch.q !== null) patch.q = +patch.q.toPrecision(6);
      }
      set(patch, 'Flow basis: ' + QB_LABEL[v]);
    }, { cls: 'pd-basis', fkey: 'qb', label: 'Flow basis' });
    const rows = [
      textRow({ key: 'no', label: 'Stream no.', value: own.no || '', ph: 'e.g. 1', mono: true, onCommit: v => set({ no: v }, 'Stream number') }),
      textRow({ key: 'name', label: 'Description', value: own.name || '', ph: 'e.g. Feed to R-101', onCommit: v => set({ name: v }, 'Stream description') }),
      selectRow({ key: 'fluid', label: 'Fluid', value: own.fluid || '', options: fluidOptions(autoFluidLabel(run)), onCommit: v => set({ fluid: v }, 'Stream fluid') }),
      selectRow({ key: 'phase', label: 'Phase', value: own.phase || '', options: [{ value: '', label: `Auto${run.fluid ? ' (' + (run.fluid.phase === 'G' ? 'vapour' : 'liquid') + ')' : ''}` }, { value: 'L', label: 'Liquid' }, { value: 'G', label: 'Vapour / gas' }, { value: '2P', label: 'Two-phase' }], onCommit: v => set({ phase: v }, 'Stream phase') }),
      numRow({ key: 'q', label: 'Flow', q: QB[qb], value: num(own.q), ph: qInh !== null ? (qb === 'mass' ? qInh : qb === 'vol' && run.props.rho ? qInh / run.props.rho : qb === 'std' && run.props.rhoN ? qInh / run.props.rhoN : '') : 'flow', min: 0, extra: basisSel, src: qInh !== null ? 'inh' : '', onCommit: v => set({ q: v }, 'Stream flow') }),
      numRow({ key: 'p', label: 'Pressure', q: 'pressure', value: num(own.p), ph: isNum(num(inh.p)) ? num(inh.p) : 'barg', onCommit: v => set({ p: v }, 'Stream pressure') }),
      numRow({ key: 't', label: 'Temperature', q: 'temp', value: num(own.t), ph: isNum(num(inh.t)) ? num(inh.t) : '20 (assumed)', onCommit: v => set({ t: v }, 'Stream temperature') }),
    ];
    if (!(num(own.t) !== null) && isNum(num(inh.t))) rows[6].classList.add('src-inh');
    out.push(section('line.data', 'Stream data', rows, { icon: 'edit' }));

    /* piping */
    const lenPh = run.Lsrc === 'set' ? '' : run.L;
    const pipingRows = [
      numRow({ key: 'len', label: 'Equiv. length', q: 'length', value: num(own.len), ph: lenPh, min: 0, tip: 'Straight length plus fittings as equivalent length; used for the pressure drop over the line (default from Process settings)', onCommit: v => set({ len: v }, 'Line length') }),
      selectRow({ key: 'sch', label: 'Schedule', value: own.sch || '', options: [{ value: '', label: `Default (${A.cfg.sch})` }].concat(C.SCHEDULES.map(s => ({ value: s, label: 'Sch ' + s }))), onCommit: v => set({ sch: v }, 'Line schedule') }),
      selectRow({ key: 'mat', label: 'Material', value: own.mat || '', options: [{ value: '', label: `Auto (${C.MATERIALS[run.mat].name})` }].concat(Object.keys(C.MATERIALS).map(k => ({ value: k, label: `${C.MATERIALS[k].name} (ε ${C.MATERIALS[k].eps} mm)` }))), onCommit: v => set({ mat: v }, 'Line material') }),
      selectRow({ key: 'svc', label: 'Service', value: own.svc || '', options: [{ value: '', label: `Auto (${C.SERVICES[run.service.key].name})` }].concat(Object.keys(C.SERVICES).map(k => ({ value: k, label: C.SERVICES[k].name }))), tip: 'Sets the velocity and pressure drop limits', onCommit: v => set({ svc: v }, 'Line service') }),
    ];
    out.push(section('line.piping', 'Piping', pipingRows, { icon: 'pipe' }));

    /* property overrides */
    const pr = run.props;
    const ovRow = (key, label, q, val) => numRow({ key, label, q, value: num(own[key]), ph: isNum(val) ? val : '', onCommit: v => set({ [key]: v }, 'Stream ' + label.toLowerCase()) });
    const ovRows = [ovRow('rho', 'Density', 'density', pr.rho), ovRow('mu', 'Viscosity', 'visc', pr.mu), ovRow('cp', 'Heat capacity', 'cp', pr.cp), ovRow('mw', 'Mol. weight', 'mw', pr.mw)];
    if (run.phase === 'G') ovRows.push(ovRow('k', 'cp/cv (k)', 'none', pr.k));
    else ovRows.push(ovRow('pv', 'Vapour pressure', 'pressureA', pr.pv));
    out.push(section('line.props', 'Fluid properties', [el('div', { class: 'pd-sub-hint' }, run.fluid ? `Estimated for ${run.fluid.name} at ${dv('temp', run.T !== null ? run.T : 20)}, ${dv('pressure', run.P !== null ? run.P : 0)}. Type a value to override.` : 'No library fluid — enter the properties (at least the density).'), ...ovRows,
      run.props.tsat ? kv([['Saturation T', dv('temp', run.props.tsat)], ['Superheat', dv('dtemp', run.props.superheat)]]) : null], { icon: 'droplet', collapsed: true }));

    /* hydraulics */
    if (!sz) {
      out.push(section('line.hyd', 'Hydraulics', [el('div', { class: 'pd-empty' }, !(run.mMax > 0) ? 'Enter a flow to calculate the velocity and pressure drop.' : 'Enter the density (or pick a fluid) to calculate the hydraulics.')], { icon: 'gauge' }));
    } else {
      const lim = sz.limits;
      const h = cur ? cur.h : null;
      const hyd = [];
      if (!cur) hyd.push(hintCard('alert', 'This line has no size', `Suggested: ${sizeTxt(rec.size)} Sch ${run.sch} — ${dv('velocity', rec.h.v)}, ${dv('dpLen', rec.h.dp100)}`));
      const vCls = h ? (h.v > lim.vmax || (h.ve && h.v > h.ve) ? 'err' : h.v < lim.vmin ? 'info' : 'ok') : '';
      const dpCls = h && lim.dpMax ? (h.dp100 > lim.dpMax ? 'warn' : 'ok') : '';
      if (h) {
        hyd.push(el('div', { class: 'pd-bigs' },
          big('Velocity', dvBare('velocity', h.v), unitOf('velocity'), vCls, `limit ${fmt(U.to('velocity', lim.vmin, sys()))}–${fmt(U.to('velocity', lim.vmax, sys()))}`, h.v / lim.vmax),
          big('Δp', dvBare('dpLen', h.dp100), unitOf('dpLen'), dpCls, lim.dpMax ? `limit ≤ ${dvBare('dpLen', lim.dpMax)}` : '', lim.dpMax ? h.dp100 / lim.dpMax : null)));
        hyd.push(kv([
          ['Size', `${sizeTxt(cur.size)} Sch ${run.sch}`, `ID ${dv('diameter', cur.id)}`],
          ['Mass flow', dv('massFlow', run.mMax)],
          ['Volume flow', dv('volFlow', run.qAct), run.qStd ? dv('stdFlow', run.qStd) : ''],
          ['Reynolds', fmt(h.Re), h.regime],
          ['Friction factor', fmt(h.f), run.mat ? `${C.MATERIALS[run.mat].name}, ε ${run.eps} mm` : ''],
          ['Δp over length', dv('dp', h.dp), `L = ${dv('length', run.L)}${run.Lsrc === 'set' ? '' : ' (default)'}`],
          ['ρv²', dv('rhov2', h.rhov2), lim.rhov2 ? `limit ${dv('rhov2', lim.rhov2)}` : ''],
          ['Erosional v', dv('velocity', h.ve), 'API RP 14E, C = 100'],
          ['Velocity head', dv('head', h.vh)],
        ]));
      }
      if (cur && rec && rec.size !== cur.size && (cur.status === 'fast' || cur.status === 'dp' || cur.status === 'slow')) {
        hyd.push(el('div', { class: 'pd-rec' }, el('div', null, el('div', { class: 'pd-rec-t' }, `Recommended: ${sizeTxt(rec.size)} Sch ${run.sch}`), el('div', { class: 'pd-rec-s' }, `${dv('velocity', rec.h.v)} · ${dv('dpLen', rec.h.dp100)}`)),
          btn('Apply', 'check', () => P().applySizes([{ pipe: run.pieces[0], size: rec.size }]), { primary: true, title: 'Set the line size (one undo step)' })));
      } else if (!cur && rec) {
        hyd.push(el('div', { class: 'pd-rec' }, el('div', null, el('div', { class: 'pd-rec-t' }, `Recommended: ${sizeTxt(rec.size)} Sch ${run.sch}`), el('div', { class: 'pd-rec-s' }, `${dv('velocity', rec.h.v)} · ${dv('dpLen', rec.h.dp100)}`)),
          btn('Apply', 'check', () => P().applySizes([{ pipe: run.pieces[0], size: rec.size }]), { primary: true })));
      }
      hyd.push(warnList((cur ? cur.problems : []).map(p => ({ sev: p.sev, text: p.text })).concat(run.warnings || [])));
      out.push(section('line.hyd', 'Hydraulics', hyd, { icon: 'gauge', badge: statusChip(st) }));
      out.push(section('line.sizes', 'Size comparison', [sizeTable(run)], { icon: 'ruler', collapsed: true }));
      const fh = h || rec.h;
      out.push(section('line.formulas', 'Formulas', [lineFormulas(run, fh, cur || rec)], { icon: 'book', collapsed: true }));
    }
    out.push(el('div', { class: 'pd-actions sm' },
      btn('Datasheet', 'clipboard', () => datasheet(run.pieces[0])),
      btn('Size all lines', 'ruler', () => sizeAllDialog()),
      btn('Overview', 'list', () => { if (PID.Editor) PID.Editor.clearSelection(); })));
    out.push(prelimNote());
    return out;
  }
  function autoFluidLabel(run) {
    if (run.fluidSrc === 'auto' && run.fluid) return `Auto: ${run.fluid.name}`;
    if (run.fluidSrc === 'inherited' && run.fluid) return `Inherited: ${run.fluid.name}`;
    return 'Auto (from line data)';
  }
  function big(label, value, unit, cls, sub, ratio) {
    const bar = isNum(ratio) ? el('div', { class: 'pd-meter' }, el('span', { style: { width: Math.max(3, Math.min(100, ratio * 100)) + '%' } })) : null;
    return el('div', { class: ['pd-big', cls] }, el('div', { class: 'pd-big-l' }, label), el('div', { class: 'pd-big-v' }, value, el('span', { class: 'pd-big-u' }, unit)), bar, sub ? el('div', { class: 'pd-big-s' }, sub) : null);
  }
  function sizeTable(run) {
    const sz = run.sizing;
    const cands = sz.candidates.filter(c => c.h);
    const iRec = cands.indexOf(sz.recommended);
    const iCur = sz.current ? cands.findIndex(c => c.size === sz.current.size) : -1;
    const lo = Math.max(0, Math.min(iRec, iCur >= 0 ? iCur : iRec) - 2), hi = Math.min(cands.length, Math.max(iRec, iCur) + 3);
    const t = el('table', { class: 'pd-table' });
    t.appendChild(el('thead', null, el('tr', null, ['Size', `ID (${unitOf('diameter')})`, `v (${unitOf('velocity')})`, `Δp (${unitOf('dpLen')})`, ''].map(x => el('th', null, x)))));
    const tb = el('tbody');
    cands.slice(lo, hi).forEach(c => {
      const isCur = sz.current && c.size === sz.current.size, isRec = c === sz.recommended;
      const b = isCur ? chip('accent', 'current') : btn('', 'check', () => P().applySizes([{ pipe: run.pieces[0], size: c.size }]), { ghost: true, cls: 'pd-use', title: `Use ${sizeTxt(c.size)}` });
      tb.appendChild(el('tr', { class: [isRec ? 'rec' : '', isCur ? 'cur' : ''] },
        el('td', { class: 'mono' }, sizeTxt(c.size), isRec ? el('span', { class: 'pd-star', title: 'Recommended' }, ' ★') : ''),
        el('td', { class: 'num' }, fmt(U.to('diameter', c.id, sys()))),
        el('td', { class: 'num' }, el('span', { class: `pd-dot ${(STATUS[c.status] || STATUS.unknown).cls}` }), ' ', dvBare('velocity', c.h.v)),
        el('td', { class: 'num' }, dvBare('dpLen', c.h.dp100)),
        el('td', null, b)));
    });
    t.appendChild(tb);
    return el('div', { class: 'pd-scroll-x' }, t, el('div', { class: 'pd-sub-hint' }, `Limits for ${sz.limits.name.toLowerCase()}: ${dv('velocity', sz.limits.vmin)} – ${dv('velocity', sz.limits.vmax)}${sz.limits.dpMax ? `, Δp ≤ ${dv('dpLen', sz.limits.dpMax)}` : ''}. ★ = smallest size within the limits.`));
  }
  function lineFormulas(run, h, at) {
    if (!h) return el('div', { class: 'pd-empty' }, 'No hydraulics.');
    const rho = run.props.rho, mu = run.props.mu || 1, D = at.id / 1000;
    return formulas([
      ['Volume flow', `Q = ṁ / ρ = ${fmt(run.mMax)} kg/h ÷ ${fmt(rho)} kg/m³`, `${fmt(h.Q)} m³/h`],
      ['Velocity', `v = Q / (π D² / 4) = ${fmt(h.Q / 3600)} m³/s ÷ ${fmt(h.A)} m²   (D = ${fmt(at.id)} mm)`, `${fmt(h.v)} m/s`],
      ['Reynolds number', `Re = ρ v D / μ = ${fmt(rho)} × ${fmt(h.v)} × ${fmt(D)} ÷ ${fmt(mu / 1000)} Pa·s`, `${fmt(h.Re)} (${h.regime})`],
      ['Friction (Colebrook)', h.Re < 2000 ? 'f = 64 / Re (laminar)' : `1/√f = −2 log₁₀(ε / 3.7D + 2.51 / (Re √f)),  ε/D = ${fmt(run.eps / at.id)}`, fmt(h.f)],
      ['Darcy-Weisbach', `Δp/L = f · (1/D) · ρ v² / 2 = ${fmt(h.f)} × ${fmt(1 / D)} × ${fmt(rho * h.v * h.v / 2)} Pa`, `${fmt(h.dp100 * 1000)} Pa/m = ${fmt(h.dp100)} bar/100 m`],
      isNum(h.dp) ? ['Line Δp', `Δp = Δp/L × L = ${fmt(h.dp100)} × ${fmt(run.L)} / 100`, `${fmt(h.dp)} bar`] : null,
      ['Erosional velocity', `vₑ = 1.22 · C / √ρ = 1.22 × 100 ÷ √${fmt(rho)}  (API RP 14E)`, `${fmt(h.ve)} m/s`],
    ], 'Working units: SI. Incompressible flow; for gases valid while Δp < 10 % of the absolute pressure.');
  }

  /* ==============================================================================================================
   * Equipment views
   * ============================================================================================================ */

  const COMP_FIELDS = {
    pump: [
      ['elev', 'Pump elevation', 'length', 'Pump centreline above grade (datum for vessel levels)', r => r.elev],
      ['zs', 'Static suction head', 'length', 'Liquid level above the pump centreline (empty = from the source vessel level)', r => r.zs],
      ['psrc', 'Source pressure', 'pressure', 'Pressure in the suction vessel (empty = vessel / line data)', r => r.Psrc],
      ['pdst', 'Destination pressure', 'pressure', 'Pressure at the end of the discharge line', r => r.Pdst],
      ['zd', 'Static discharge head', 'length', 'Destination level above the pump centreline', r => r.zd],
      ['pd', 'Fixed discharge P', 'pressure', 'Overrides the system calculation of the discharge pressure', () => ''],
      ['dpx', 'Extra losses', 'dp', 'Additional pressure losses on the discharge side (meters, nozzles …)', () => 0],
      ['eff', 'Efficiency', 'pct', 'Pump efficiency (empty = typical by flow)', r => (isNum(r.eff) ? r.eff * 100 : '')],
      ['npshr', 'NPSH required', 'head', 'From the vendor curve', () => ''],
    ],
    cv: [
      ['p1', 'Inlet pressure', 'pressure', 'Pressure upstream of the valve (empty = line pressure)', r => r.P1],
      ['dp', 'Pressure drop', 'dp', 'Pressure drop across the valve at normal flow', r => r.dp],
      ['mf', 'Max / normal flow', 'none', 'Ratio of maximum to normal flow for the Cv max (default 1.25)', r => r.maxFactor],
      ['fl', 'FL', 'none', 'Liquid pressure recovery factor', r => r.FL],
      ['xt', 'xT', 'none', 'Pressure differential ratio factor (gas)', r => r.xT],
    ],
    psv: [
      ['w', 'Relieving rate', 'massFlow', 'Required relieving rate (empty = flow of the inlet line / blocked outlet)', r => r.W],
      ['set', 'Set pressure', 'pressure', 'Set pressure (empty = SET P of the item, or operating pressure + 10 %)', r => r.set],
      ['over', 'Overpressure', 'pct', 'Allowable overpressure (10 % single valve, 21 % fire case)', r => (isNum(r.over) ? r.over : 10)],
      ['pb', 'Back pressure', 'pressure', 'Total back pressure', () => 0],
      ['t', 'Relieving T', 'temp', 'Relieving temperature', r => r.T],
      ['kd', 'Kd', 'none', 'Effective coefficient of discharge', r => r.Kd],
    ],
    hx: [
      ['qd', 'Design duty', 'duty', 'Overrides the duty calculated from the streams', r => r.Q],
      ['u', 'Overall U', 'htc', 'Overall heat transfer coefficient (empty = typical value)', r => r.U],
    ],
    vessel: [
      ['p', 'Operating pressure', 'pressure', 'Vapour-space pressure (pump suction / destination pressure)', () => ''],
      ['lvl', 'Liquid level', 'length', 'Normal liquid level above grade (pump suction / discharge static head)', () => ''],
      ['dp', 'Pressure drop', 'dp', 'Pressure drop through the item (pump discharge path)', () => ''],
    ],
  };
  COMP_FIELDS.equip = COMP_FIELDS.vessel;

  function compInputs(A, c, r) {
    const kind = r.kind === 'hx' && r.jacket ? 'hx' : r.kind;
    const inputs = r.inputs || {};
    const set = (patch, label) => P().setComp(c.it.id, patch, label);
    const rows = [];
    if (kind === 'cv') rows.push(selectRow({ key: 'style', label: 'Valve style', value: inputs.style || '', options: [{ value: '', label: `Auto (${C.VALVE_STYLES[r.style || 'globe'].name})` }].concat(Object.keys(C.VALVE_STYLES).map(k => ({ value: k, label: C.VALVE_STYLES[k].name }))), onCommit: v => set({ style: v }, 'Valve style') }));
    if (kind === 'psv') {
      rows.push(selectRow({ key: 'case', label: 'Relief case', value: inputs.case || '', options: [{ value: '', label: `Auto (${r.case || 'gas'})` }, { value: 'gas', label: 'Gas / vapour' }, { value: 'steam', label: 'Saturated steam' }, { value: 'liquid', label: 'Liquid' }], onCommit: v => set({ case: v }, 'Relief case') }));
      rows.push(selectRow({ key: 'fluid', label: 'Fluid', value: inputs.fluid || '', options: fluidOptions(r.fluid ? `Auto: ${r.fluid.name}` : 'Auto (inlet line)'), onCommit: v => set({ fluid: v }, 'Relief fluid') }));
    }
    if (kind === 'hx' && !r.jacket) rows.push(selectRow({ key: 'flow', label: 'Arrangement', value: inputs.flow || '', options: [{ value: '', label: 'Counter-current' }, { value: 'parallel', label: 'Co-current (parallel)' }], onCommit: v => set({ flow: v }, 'Exchanger arrangement') }));
    for (const [key, label, q, tip, phf] of COMP_FIELDS[kind] || []) {
      const ph = safe(() => phf(r), '');
      rows.push(numRow({ key, label, q, tip, value: num(inputs[key]), ph: isNum(ph) ? ph : ph || '', onCommit: v => set({ [key]: v }, `${tagOf(c)}: ${label.toLowerCase()}`) }));
    }
    return rows;
  }

  function compHeader(c, r) {
    const worst = (r.warnings || []).some(w => w.sev === 'error') ? ['err', 'Check'] : (r.warnings || []).some(w => w.sev === 'warning') ? ['warn', 'Warning'] : ['ok', 'OK'];
    const sym = safe(() => (PID.Symbols.thumbnail ? PID.Symbols.thumbnail(c.def, 30, { padding: 2 }) : null), null);
    return el('div', { class: 'pd-card' }, el('div', { class: 'pd-card-top' },
      el('span', { class: 'pd-card-ic', html: sym || UI.icon(r.kind === 'pump' ? 'pump' : r.kind === 'cv' || r.kind === 'psv' ? 'valve' : 'vessel', 18) }),
      el('div', { class: 'pd-card-title' }, el('div', { class: 'pd-card-name mono truncate' }, tagOf(c)), el('div', { class: 'pd-card-sub truncate' }, `${r.label} · ${c.def.name || c.def.id}`)),
      chip(worst[0], worst[1])));
  }

  function compView(A, c, r) {
    const out = [compHeader(c, r)];
    const res = safe(() => {
      switch (r.kind) {
        case 'pump': return pumpResults(A, c, r);
        case 'cv': return cvResults(A, c, r);
        case 'psv': return psvResults(A, c, r);
        case 'hx': return hxResults(A, c, r);
        default: return equipResults(A, c, r);
      }
    }, null);
    out.push(section(`${r.kind}.in`, 'Inputs', [el('div', { class: 'pd-sub-hint' }, 'Empty fields use the value shown in grey (from the connected lines and equipment).'), ...compInputs(A, c, r)], { icon: 'edit' }));
    if (res) out.push(...res);
    if (['pump', 'cv', 'psv', 'hx'].indexOf(r.kind) >= 0) {
      out.push(el('div', { class: 'pd-actions sm' },
        btn('Datasheet', 'clipboard', () => datasheet(c.it.id), { title: 'Preliminary datasheet of this item' }),
        btn('Write to item data', 'check', () => P().writeResults([c.it.id]), { title: 'Copy the main results into the item\'s data fields (shown on the sheet / equipment table)' }),
        btn('Overview', 'list', () => { if (PID.Editor) PID.Editor.clearSelection(); })));
    }
    out.push(prelimNote());
    return out;
  }

  function pumpResults(A, c, r) {
    const out = [];
    if (!isNum(r.H)) { out.push(section('pump.res', 'Results', [warnList(r.warnings) || el('div', { class: 'pd-empty' }, 'Connect suction and discharge lines with a flow.')], { icon: 'gauge' })); return out; }
    const npshCls = r.warnings.some(w => w.key === 'npsh' && w.sev === 'error') ? 'err' : r.warnings.some(w => w.key === 'npsh') ? 'warn' : 'ok';
    const res = [
      el('div', { class: 'pd-bigs' },
        big('Head', dvBare('head', r.H), unitOf('head'), r.H < 0 ? 'warn' : '', '', null),
        big('NPSHa', dvBare('head', r.npsha), unitOf('head'), npshCls, isNum(num(r.inputs.npshr)) ? `NPSHr ${dv('head', num(r.inputs.npshr))}` : '', null),
        big('Shaft power', dvBare('power', r.Pshaft), unitOf('power'), '', '', null)),
      kv([
        ['Flow', dv('volFlow', r.Q), dv('massFlow', r.m)],
        ['Suction P', dv('pressure', r.Ps), r.source ? 'from ' + tagOf(r.source) : ''],
        ['Discharge P', dv('pressure', r.Pd), r.pdMode === 'given' ? 'given' : r.dest ? 'to ' + tagOf(r.dest) : 'system'],
        ['Differential', dv('dp', r.dP)],
        ['Density', dv('density', r.rho), r.fluid ? r.fluid.name : ''],
        ['Vapour pressure', dv('pressureA', r.pv)],
        ['Hydraulic power', dv('power', r.Phyd)],
        ['Efficiency', isNum(r.eff) ? fmt(r.eff * 100) + ' %' : '—', r.positive ? 'positive displacement' : 'centrifugal'],
        ['Motor (std.)', r.motor ? dv('power', r.motor.kw) : '—', r.motor ? `+${fmt((r.motor.margin - 1) * 100)} % margin` : ''],
      ]),
    ];
    out.push(section('pump.res', 'Results', res, { icon: 'gauge' }));
    // pressure build-up
    const bd = el('table', { class: 'pd-table pd-bd' });
    const tr = (a, b, cls) => el('tr', { class: cls || '' }, el('td', null, a), el('td', { class: 'num' }, b));
    const rg = r.rho * C.G / 1e5;
    bd.append(tr('Source pressure', dv('pressure', r.Psrc)), tr('+ static suction head ρg·zs', dv('dp', rg * r.zs)), tr('− suction line friction', dv('dp', -r.dpS)), tr('= Suction pressure', dv('pressure', r.Ps), 'sum'));
    if (r.pdMode !== 'given') {
      bd.append(tr('Destination pressure', dv('pressure', r.Pdst)), tr('+ static discharge head ρg·zd', dv('dp', rg * r.zd)), tr('+ discharge line friction', dv('dp', r.dpD)));
      for (const v of r.cvs || []) bd.append(tr(`+ control valve ${v.tag}${v.assumed ? ' (assumed)' : ''}`, dv('dp', v.dp)));
      for (const v of r.equips || []) bd.append(tr(`+ ${v.tag}${v.assumed ? ' (assumed)' : ''}`, dv('dp', v.dp)));
      if (num(r.inputs.dpx)) bd.append(tr('+ extra losses', dv('dp', num(r.inputs.dpx))));
    }
    bd.append(tr('= Discharge pressure', dv('pressure', r.Pd), 'sum'), tr('Differential pressure', dv('dp', r.dP), 'sum'));
    out.push(section('pump.bd', 'Pressure build-up', [bd], { icon: 'list', collapsed: true }));
    out.push(section('pump.f', 'Formulas', [formulas([
      ['Suction pressure', `Ps = Psrc + ρ g zs − Δpₛ = ${fmt(r.Psrc)} + ${fmt(rg * r.zs)} − ${fmt(r.dpS)} bar`, `${fmt(r.Ps)} barg`],
      ['Pump head', `H = (Pd − Ps) / (ρ g) = ${fmt(r.dP)} × 10⁵ ÷ (${fmt(r.rho)} × 9.807)`, `${fmt(r.H)} m`],
      isNum(r.npsha) ? ['NPSH available', `NPSHa = (Ps + Pₐₜₘ − Pᵥ) / (ρ g) = (${fmt(r.Ps + C.PATM)} − ${fmt(r.pv)}) bar a ÷ ρg`, `${fmt(r.npsha)} m`] : null,
      ['Hydraulic power', `P = Q · ΔP / 36 = ${fmt(r.Q)} m³/h × ${fmt(r.dP)} bar ÷ 36`, `${fmt(r.Phyd)} kW`],
      ['Shaft power', `P / η = ${fmt(r.Phyd)} ÷ ${fmt(r.eff)}`, `${fmt(r.Pshaft)} kW`],
    ], 'NPSH margin rule used: NPSHa ≥ NPSHr + 1 m and ≥ 1.1 × NPSHr.')], { icon: 'book', collapsed: true }));
    out.push(warnBlock(r));
    return out;
  }

  function cvResults(A, c, r) {
    const out = [];
    if (!isNum(r.kv)) { out.push(section('cv.res', 'Results', [warnList(r.warnings) || el('div', { class: 'pd-empty' }, 'Needs a flow on the line through the valve.')], { icon: 'gauge' })); return out; }
    const gas = r.phase === 'G';
    const res = [
      el('div', { class: 'pd-bigs' },
        big('Cv (normal)', fmt(r.cv), '', r.choked ? 'warn' : '', `Kv ${fmt(r.kv)}`, null),
        big('Cv (max)', fmt(r.cvMax), '', '', `× ${fmt(r.maxFactor)} flow`, null)),
      r.body ? openingBar(r) : null,
      kv([
        ['Flow', dv('massFlow', r.m), gas ? '' : dv('volFlow', r.Q)],
        ['P1 / P2', `${dv('pressureA', r.P1a)} / ${dv('pressureA', r.P2a)}`],
        ['Δp', dv('dp', r.dp)],
        gas ? ['x = Δp/P1', fmt(r.x), `choked at ${fmt(r.xch)}`] : ['Choked Δp', dv('dp', r.dpCh), `FL ${fmt(r.FL)}, FF ${fmt(r.FF)}`],
        gas ? ['Expansion Y', fmt(r.Y)] : ['Specific gravity', fmt(r.SG)],
        ['Flow regime', r.choked ? (gas ? 'choked (sonic)' : r.flashing ? 'flashing' : 'cavitating (choked)') : 'non-choked'],
        r.body ? ['Body size', `${r.body.nps}" ${C.VALVE_STYLES[r.style].name.toLowerCase()}`, `rated Cv ${fmt(r.body.ratedCv)}`] : null,
      ]),
    ];
    out.push(section('cv.res', 'Results', res, { icon: 'gauge' }));
    const P1 = r.P1a;
    out.push(section('cv.f', 'Formulas', [formulas(gas ? [
      ['Pressure ratio', `x = Δp / P1 = ${fmt(r.dp)} ÷ ${fmt(P1)}`, fmt(r.x)],
      ['Expansion factor', `Y = 1 − x / (3 Fk xT),  Fk = k / 1.4 = ${fmt(r.Fk)}`, fmt(r.Y)],
      ['Flow coefficient', `Kv = W / (27.3 · Y · √(x · P1 · ρ1)) = ${fmt(r.m)} ÷ (27.3 × ${fmt(r.Y)} × √(${fmt(Math.min(r.x, r.xch))} × ${fmt(P1)} × ${fmt(r.props.rho)}))`, fmt(r.kv)],
      ['Cv', `Cv = 1.156 · Kv`, fmt(r.cv)],
    ] : [
      ['Liquid critical ratio', `FF = 0.96 − 0.28 √(Pv / Pc)`, fmt(r.FF)],
      ['Choked Δp', `Δp_ch = FL² (P1 − FF Pv) = ${fmt(r.FL)}² × (${fmt(P1)} − ${fmt(r.FF)} × ${fmt(r.props.pv)})`, `${fmt(r.dpCh)} bar`],
      ['Flow coefficient', `Kv = Q √(SG / Δp) = ${fmt(r.Q)} × √(${fmt(r.SG)} ÷ ${fmt(r.dpe)})`, fmt(r.kv)],
      ['Cv', `Cv = 1.156 · Kv`, fmt(r.cv)],
      ['Opening', 'equal-% characteristic, R = 50: travel = 1 + ln(Cv/Cv_rated) / ln R', r.body ? `${fmt(r.body.openNorm)} %` : ''],
    ], 'IEC 60534-2-1 simplified: no piping geometry factor (Fp = 1), Q in m³/h, W in kg/h, P in bar a.')], { icon: 'book', collapsed: true }));
    out.push(warnBlock(r));
    return out;
  }
  function openingBar(r) {
    const n = Math.max(0, Math.min(100, r.body.openNorm)), m = Math.max(0, Math.min(100, r.body.openMax));
    return el('div', { class: 'pd-open' }, el('div', { class: 'pd-open-l' }, `Travel at normal ${fmt(n)} % · max ${fmt(m)} %`),
      el('div', { class: 'pd-open-bar' }, el('span', { class: 'zone' }), el('i', { class: 'n', style: { left: n + '%' }, title: 'Normal' }), el('i', { class: 'm', style: { left: m + '%' }, title: 'Maximum' })),
      el('div', { class: 'pd-open-s' }, el('span', null, '0 %'), el('span', null, 'good control 20–80 %'), el('span', null, '100 %')));
  }

  function psvResults(A, c, r) {
    const out = [];
    if (r.unsupported) { out.push(warnBlock(r)); return out; }
    if (!isNum(r.A)) { out.push(section('psv.res', 'Results', [warnList(r.warnings) || el('div', { class: 'pd-empty' }, 'Enter the relieving rate and set pressure.')], { icon: 'gauge' })); return out; }
    const sc = el('div', { class: 'pd-orifices', role: 'img', 'aria-label': `Orifice ${r.orifice.letter}` });
    for (const o of C.ORIFICES) sc.appendChild(el('span', { class: o === r.orifice ? 'on' : o.mm2 < r.A ? 'small' : '', title: `${o.letter}: ${dv('area', o.mm2)} (${o.body})` }, o.letter));
    const res = [
      el('div', { class: 'pd-bigs' },
        big('Orifice', (r.multiple ? r.multiple + ' × ' : '') + r.orifice.letter, '', r.multiple ? 'warn' : 'ok', `${r.orifice.body} (API 526)`, null),
        big('Required area', dvBare('area', r.A), unitOf('area'), '', `${fmt(r.util)} % of ${r.orifice.letter}`, r.util / 100)),
      sc,
      kv([
        ['Relief case', r.case === 'liquid' ? 'Liquid' : r.case === 'steam' ? 'Saturated steam' : 'Gas / vapour', r.formula ? r.formula + ' flow' : ''],
        ['Relieving rate', dv('massFlow', r.W)],
        ['Set pressure', dv('pressure', r.set), `+${fmt(r.over)} % overpressure`],
        ['Relieving P1', dv('pressureA', r.P1 / 100)],
        ['Back pressure', dv('pressureA', r.P2 / 100)],
        ['Kd', fmt(r.Kd), r.disc ? 'rupture disc' : ''],
        r.case === 'gas' ? ['k / M / Z', `${fmt(r.k)} / ${fmt(r.M)} / ${fmt(r.Z)}`, `C = ${fmt(r.C)}`] : r.case === 'liquid' ? ['Kv (viscosity)', fmt(r.Kv), `Re ${fmt(r.Re)}`] : ['KN', fmt(r.KN)],
        ['Protects', r.protected ? tagOf(r.protected) : '—'],
      ]),
    ];
    out.push(section('psv.res', 'Results', res, { icon: 'gauge' }));
    let f;
    if (r.case === 'liquid') f = [['Liquid (API 520 eq. 3.9)', `A = 11.78 · Q / (Kd · Kw · Kc · Kv) · √(G / ΔP) = 11.78 × ${fmt(r.Q)} L/min ÷ (${fmt(r.Kd)} × 1 × ${fmt(r.Kc)} × ${fmt(r.Kv)}) × √(${fmt(r.G)} ÷ ${fmt(r.P1 - 101.325 - (r.P2 - 101.325))} kPa)`, `${fmt(r.A)} mm²`]];
    else if (r.case === 'steam') f = [['Steam (API 520 eq. 3.8)', `A = 190.5 · W / (P1 · Kd · KN · KSH · Kb · Kc) = 190.5 × ${fmt(r.W)} ÷ (${fmt(r.P1)} kPa × ${fmt(r.Kd)} × ${fmt(r.KN)} × 1 × ${fmt(r.Kb)} × ${fmt(r.Kc)})`, `${fmt(r.A)} mm²`]];
    else f = [
      ['Coefficient', `C = 0.03948 √(k (2/(k+1))^((k+1)/(k−1)))`, fmt(r.C)],
      r.formula === 'critical' ? ['Gas, critical (eq. 3.2)', `A = W / (C · Kd · P1 · Kb · Kc) · √(T Z / M) = ${fmt(r.W)} ÷ (${fmt(r.C)} × ${fmt(r.Kd)} × ${fmt(r.P1)} kPa) × √(${fmt(r.Tk)} × ${fmt(r.Z)} ÷ ${fmt(r.M)})`, `${fmt(r.A)} mm²`]
        : ['Gas, subcritical (eq. 3.6)', `A = W / (735 · F2 · Kd · Kc) · √(Z T / (M P1 (P1 − P2))),  F2 = ${fmt(r.F2)}`, `${fmt(r.A)} mm²`],
    ];
    out.push(section('psv.f', 'Formulas', [formulas(f, 'API 520 Part I simplified (SI form, P in kPa a, W in kg/h). Orifice letters and bodies per API 526.')], { icon: 'book', collapsed: true }));
    out.push(warnBlock(r));
    return out;
  }

  function hxResults(A, c, r) {
    const out = [];
    const t = el('table', { class: 'pd-table' });
    t.appendChild(el('thead', null, el('tr', null, ['Side', `ṁ (${unitOf('massFlow')})`, `T in → out (${unitOf('temp')})`, `Q (${unitOf('duty')})`].map(x => el('th', null, x)))));
    const tb = el('tbody');
    for (const s of r.sides) {
      tb.appendChild(el('tr', { class: s === r.hot ? 'hot' : s === r.cold ? 'cold' : '' },
        el('td', null, s.name, s.change ? el('div', { class: 'pd-mini' }, s.change) : null, s.fluid ? el('div', { class: 'pd-mini' }, s.fluid.name) : null),
        el('td', { class: 'num' }, dvBare('massFlow', s.m)),
        el('td', { class: 'num' }, `${dvBare('temp', s.Tin)} → ${dvBare('temp', s.Tout)}`),
        el('td', { class: 'num' }, isNum(s.Q) ? dvBare('duty', Math.abs(s.Q)) + (s.Q < 0 ? ' ↓' : ' ↑') : s.missing ? '?' : '—')));
    }
    t.appendChild(tb);
    const res = [];
    if (isNum(r.Q)) {
      res.push(el('div', { class: 'pd-bigs' },
        big('Duty', dvBare('duty', r.Q), unitOf('duty'), r.imbalance > 5 ? 'warn' : '', r.Qsrc === 'set' ? 'design value' : r.Qsrc === 'both' ? 'mean of both sides' : 'from one side', null),
        r.area ? big('Area (+20 %)', dvBare('hxArea', r.area * 1.2), unitOf('hxArea'), '', `clean ${dv('hxArea', r.area)}`, null) : null));
    }
    if (r.sides.length) res.push(el('div', { class: 'pd-scroll-x' }, t));
    res.push(kv([
      r.lmtd ? ['LMTD', r.lmtd.lmtd ? dv('dtemp', r.lmtd.lmtd) : 'cross', `ΔT₁ ${dv('dtemp', r.lmtd.dt1)}, ΔT₂ ${dv('dtemp', r.lmtd.dt2)}`] : null,
      isNum(r.U) ? ['U', dv('htc', r.U), r.uKey ? C.U_TYPICAL[r.uKey].name : ''] : null,
      isNum(r.imbalance) ? ['Heat balance', `${fmt(r.imbalance)} %`, r.imbalance > 5 ? 'hot ≠ cold side' : 'balanced'] : null,
      r.utility && r.utility.kind === 'heat' ? ['Heating utility', `${fmt(r.utility.steam)} kg/h`, r.utility.steamNote] : null,
      r.utility && r.utility.kind === 'cool' ? ['Cooling utility', `${fmt(r.utility.cw)} m³/h`, r.utility.cwNote] : null,
    ]));
    out.push(section('hx.res', 'Results', res, { icon: 'gauge' }));
    const h = r.hot, cl = r.cold;
    const f = [];
    for (const s of [h, cl]) if (s && isNum(s.Q)) f.push([`${s.name} duty`, `Q = ṁ · cp · (Tout − Tin)${s.latent ? ' + ṁ · λ' : ''} = ${fmt(s.m)} / 3600 × ${fmt(s.cp)} × (${fmt(s.Tout)} − ${fmt(s.Tin)})${s.latent ? ` + ${fmt(s.m)} / 3600 × ${fmt(s.latent)}` : ''}`, `${fmt(s.Q)} kW`]);
    if (r.lmtd && r.lmtd.lmtd) f.push(['LMTD', `(ΔT₁ − ΔT₂) / ln(ΔT₁ / ΔT₂) = (${fmt(r.lmtd.dt1)} − ${fmt(r.lmtd.dt2)}) / ln(${fmt(r.lmtd.dt1)} / ${fmt(r.lmtd.dt2)})`, `${fmt(r.lmtd.lmtd)} K`]);
    if (r.area) f.push(['Area', `A = Q / (U · LMTD) = ${fmt(r.Q * 1000)} W ÷ (${fmt(r.U)} × ${fmt(r.lmtd.lmtd)})`, `${fmt(r.area)} m²`]);
    if (f.length) out.push(section('hx.f', 'Formulas', [formulas(f, 'Pure counter-current (F = 1). The area includes no fouling margin; +20 % is shown as a typical allowance.')], { icon: 'book', collapsed: true }));
    out.push(warnBlock(r));
    return out;
  }

  function equipResults(A, c, r) {
    const bal = A.balance.filter(b => b.id === c.it.id);
    const res = [];
    if (!r.ins.length && !r.outs.length) res.push(el('div', { class: 'pd-empty' }, 'No process lines connected.'));
    else {
      const t = el('table', { class: 'pd-table' });
      t.appendChild(el('thead', null, el('tr', null, ['', 'Stream', `ṁ (${unitOf('massFlow')})`].map(x => el('th', null, x)))));
      const tb = el('tbody');
      const add = (dir, run, m) => tb.appendChild(el('tr', null, el('td', null, dir), el('td', { class: 'mono truncate' }, runLabel(run)), el('td', { class: 'num' }, dvBare('massFlow', m))));
      r.ins.forEach(x => add('in', x, x.mEnd));
      r.outs.forEach(x => add('out', x, x.mStart));
      t.appendChild(tb);
      res.push(el('div', { class: 'pd-scroll-x' }, t));
      for (const b of bal) {
        if (b.status === 'incomplete') res.push(el('div', { class: 'pd-sub-hint' }, `Balance${b.side ? ' (' + P().sideName(b.side).toLowerCase() + ')' : ''} incomplete: ${b.missing.map(runLabel).join(', ')} without flow.`));
        else res.push(kv([[`Balance${b.side ? ' · ' + b.side : ''}`, chip(b.status === 'ok' ? 'ok' : b.sev === 'info' ? 'info' : 'warn', b.status === 'ok' ? 'balanced' : `${b.diff > 0 ? '+' : ''}${dvBare('massFlow', b.diff)} ${unitOf('massFlow')}`), `in ${dvBare('massFlow', b.in)} · out ${dvBare('massFlow', b.out)}`]]));
      }
    }
    return [section('eq.bal', 'Mass balance', res, { icon: 'scale' })];
  }
  function warnBlock(r) {
    const w = warnList(r.warnings);
    const a = assumedList(r.assumed);
    if (!w && !a) return null;
    return section(`${r.kind}.warn`, 'Warnings & assumptions', [w, a], { icon: 'alert', badge: r.warnings && r.warnings.length ? el('span', { class: `pd-count ${r.warnings.some(x => x.sev === 'error') ? 'err' : 'warn'}` }, String(r.warnings.length)) : null });
  }

  /* ==============================================================================================================
   * Stream table settings
   * ============================================================================================================ */

  function tableView(A, it) {
    const d = doc();
    const p = it.props || {};
    const rows = Array.isArray(p.rows) && p.rows.length ? p.rows : P().DEFAULT_ROWS;
    const upd = (patch, label) => { d.update(it.id, patch); d.commit(label); };
    const out = [el('div', { class: 'pd-card' }, el('div', { class: 'pd-card-top' }, el('span', { class: 'pd-card-ic', html: UI.icon('table', 18) }),
      el('div', { class: 'pd-card-title' }, el('div', { class: 'pd-card-name' }, it.title || 'Heat & material balance'), el('div', { class: 'pd-card-sub' }, `Stream table · ${plural(P().tableData(it, d).streams.length, 'stream')}`))))];
    out.push(section('tbl.gen', 'Table', [
      textRow({ key: 'title', label: 'Title', value: it.title || '', ph: 'HEAT & MATERIAL BALANCE', onCommit: v => upd({ title: v || '' }, 'Stream table title') }),
      textRow({ key: 'text', label: 'Footnote', value: it.text || '', ph: 'e.g. CASE: NORMAL OPERATION', onCommit: v => upd({ text: v || '' }, 'Stream table footnote') }),
      numRow({ key: 'cols', label: 'Streams per band', q: 'none', unit: '', value: +p.cols || 8, ph: 8, min: 2, onCommit: v => upd({ props: { cols: Math.max(2, Math.min(20, Math.round(v || 8))) } }, 'Stream table columns') }),
      textRow({ key: 'streams', label: 'Streams', value: Array.isArray(p.streams) ? p.streams.join(', ') : '', ph: 'all numbered streams', mono: true, tip: 'Comma-separated stream numbers, empty = all', onCommit: v => upd({ props: { streams: v ? v.split(/[,;\s]+/).filter(Boolean) : null } }, 'Stream table streams') }),
    ], { icon: 'table' }));
    const box = el('div', { class: 'pd-checks' });
    for (const k of P().ROW_ORDER) {
      const R = P().ROWS[k];
      const cb = el('input', { type: 'checkbox', class: 'checkbox', checked: rows.indexOf(k) >= 0, 'data-fkey': 'row.' + k });
      cb.addEventListener('change', () => {
        const next = P().ROW_ORDER.filter(x => (x === k ? cb.checked : rows.indexOf(x) >= 0));
        upd({ props: { rows: next.length ? next : null } }, 'Stream table rows');
      });
      box.appendChild(el('label', { class: 'checkbox-label' }, cb, el('span', null, R.label)));
    }
    out.push(section('tbl.rows', 'Rows', [box, el('div', { class: 'pd-actions sm' }, btn('Default rows', 'restore', () => upd({ props: { rows: null } }, 'Stream table rows')), btn('Renumber streams', 'list', () => renumberDialog()))], { icon: 'list' }));
    out.push(el('div', { class: 'pd-sub-hint pad' }, 'The table updates itself whenever stream data, sizes or units change. Units follow the SI / US switch above.'));
    return out;
  }

  /* ==============================================================================================================
   * Hydraulic overlay
   * ============================================================================================================ */

  function setOverlay(on) {
    ui.overlay = !!on;
    lsSet(LS.overlay, on ? '1' : '0');
    drawOverlay();
    if (ui.ovBtn) { ui.ovBtn.classList.toggle('active', ui.overlay); ui.ovBtn.setAttribute('aria-pressed', String(ui.overlay)); }
    if (on) {
      const A = P().analyze();
      const n = A ? A.runs.filter(r => r.sizing).length : 0;
      if (!n) UI.toast('Hydraulic overlay: no line has a flow yet — enter stream data in the Calc tab', { type: 'info', timeout: 4000 });
    }
    bus.emit('proc:overlay', { on: ui.overlay });
  }
  function scheduleOverlay() {
    if (!ui.overlay && !ui.ovDrawn) return;
    cancelAnimationFrame(ui.ovTimer);
    ui.ovTimer = requestAnimationFrame(() => drawOverlay());
  }
  function drawOverlay() {
    const E = PID.Editor;
    const g = E && E.overlayLayer ? safe(() => E.overlayLayer('proc'), null) : null;
    if (!g) return;
    while (g.firstChild) g.removeChild(g.firstChild);
    ui.ovDrawn = false;
    showLegend(ui.overlay);
    if (!ui.overlay) return;
    const d = doc();
    const A = d && P().analyze(d);
    if (!A) return;
    const S = PID.svg;
    const labels = S('g', { class: 'pd-ov-labels' });
    for (const run of A.runs) {
      if (!run.sizing && !(run.mMax > 0)) continue;
      const cur = run.sizing && run.sizing.current;
      const st = !run.sizing ? 'unknown' : cur ? cur.status : 'nosize';
      const cls = (STATUS[st] || STATUS.unknown).cls;
      const shown = run.pipes.filter(p => !PID.LayerLib.isHidden(p, d));
      for (const p of shown) {
        const dpath = p.points.map((q, i) => `${i ? 'L' : 'M'}${q[0]} ${q[1]}`).join('');
        g.appendChild(S('path', { class: `pd-ov-line ${cls}`, d: dpath }));
      }
      // label on the longest segment of the longest piece
      let best = null;
      for (const p of shown) { const ls = PID.Geom.longestSegment(p.points); if (ls && (!best || ls.len > best.ls.len)) best = { p, ls }; }
      if (!best || best.ls.len < 40) continue;
      const a = best.p.points[best.ls.i], b = best.p.points[best.ls.i + 1];
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      const vert = Math.abs(a[0] - b[0]) < Math.abs(a[1] - b[1]);
      const text = cur ? dv('velocity', cur.h.v) : run.sizing ? 'no size' : 'no data';
      const w = text.length * 4.3 + 8, h = 11;
      const x = vert ? mx + 6 : mx - w / 2, y = vert ? my - h / 2 : my - h - 5;
      labels.appendChild(S('g', { class: `pd-ov-tag ${cls}` },
        S('rect', { x, y, width: w, height: h, rx: 3 }),
        S('text', { x: x + w / 2, y: y + 8, 'text-anchor': 'middle', text })));
    }
    g.appendChild(labels);
    ui.ovDrawn = true;
  }
  function showLegend(on) {
    const center = document.getElementById('center');
    if (!center) return;
    if (!on) { if (ui.legend) ui.legend.hidden = true; return; }
    if (!ui.legend || !ui.legend.isConnected) {
      const close = el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Hide hydraulic overlay', title: 'Hide (Alt+Shift+V)', html: UI.icon('x', 13) });
      close.addEventListener('click', () => setOverlay(false));
      ui.legend = el('div', { class: 'pd-ov-legend', role: 'note', 'aria-label': 'Hydraulic overlay legend' },
        el('span', { class: 'pd-ov-title' }, ic('gauge', 13), 'Line velocity'),
        ...[['ok', 'within limits'], ['info', 'low'], ['warn', 'high Δp'], ['err', 'too fast'], ['mute', 'no size / data']].map(([c, t]) => el('span', { class: 'pd-ov-key' }, el('i', { class: c }), t)),
        close);
      center.appendChild(ui.legend);
    }
    ui.legend.hidden = false;
  }

  /* ==============================================================================================================
   * Dialogs
   * ============================================================================================================ */

  /** Size all lines: proposals table, apply selected. */
  function sizeAllDialog() {
    const d = doc();
    if (!d) return null;
    const props = P().sizeProposals(d);
    if (!props.length) {
      UI.toast('No line has a flow yet. Select a process line and enter its stream data in the Calc tab first.', { type: 'info', timeout: 4500 });
      openPanel({ focus: true });
      return null;
    }
    const state = { onlyChange: true, lineNo: true, picks: new Map() };
    props.forEach(p => state.picks.set(p, { on: p.change && p.status !== 'slow' && p.status !== 'ok', size: p.recommended.size }));
    // oversized lines are optional: off by default
    const body = el('div', { class: 'pd-dlg' });
    const summary = el('div', { class: 'pd-dlg-sum' });
    const table = el('table', { class: 'pd-table pd-size-tbl' });
    const filter = el('label', { class: 'checkbox-label' }, el('input', { type: 'checkbox', class: 'checkbox', checked: true, onchange: e => { state.onlyChange = e.target.checked; draw(); } }), el('span', null, 'Only lines that need a change'));
    const lnc = el('label', { class: 'checkbox-label' }, el('input', { type: 'checkbox', class: 'checkbox', checked: true, onchange: e => { state.lineNo = e.target.checked; } }), el('span', null, 'Update the size in line numbers'));
    body.append(summary, el('div', { class: 'pd-dlg-opts' }, filter, lnc), el('div', { class: 'pd-dlg-scroll' }, table), el('div', { class: 'pd-sub-hint' }, 'Recommended = smallest nominal size within the velocity / pressure-drop limits of the service. Preliminary — confirm against the piping class and hydraulics of the full system.'));
    let modal;
    const draw = () => {
      const bad = props.filter(p => p.status === 'fast' || p.status === 'dp').length;
      const none = props.filter(p => p.status === 'nosize').length;
      const slow = props.filter(p => p.status === 'slow').length;
      summary.replaceChildren(
        stat(props.length, 'Lines with flow', `${props.filter(p => p.status === 'ok').length} OK`, 'ok'),
        stat(bad, 'Too fast / high Δp', bad ? 'resize up' : 'none', bad ? 'err' : ''),
        stat(slow, 'Low velocity', slow ? 'could be smaller' : 'none', slow ? 'info' : ''),
        stat(none, 'Without size', none ? 'size to add' : 'none', none ? 'warn' : ''));
      table.textContent = '';
      table.appendChild(el('thead', null, el('tr', null, ['', 'Line', 'Fluid', `Flow (${unitOf('massFlow')})`, 'Current', `v (${unitOf('velocity')})`, 'Status', 'New size', `v (${unitOf('velocity')})`, `Δp (${unitOf('dpLen')})`].map(h => el('th', null, h)))));
      const tb = el('tbody');
      for (const p of props) {
        if (state.onlyChange && !p.change) continue;
        const pick = state.picks.get(p);
        const cb = el('input', { type: 'checkbox', class: 'checkbox', checked: pick.on, 'aria-label': 'Apply' });
        cb.addEventListener('change', () => { pick.on = cb.checked; foot(); });
        const cands = p.run.sizing.candidates.filter(c => c.h);
        const selS = selectEl(cands.map(c => ({ value: c.size.nps, label: `${sizeTxt(c.size)}${c === p.recommended ? ' ★' : ''}` })), pick.size.nps, v => {
          pick.size = cands.find(c => c.size.nps === v).size; pick.on = true; draw();
        }, { label: 'New size' });
        const cand = cands.find(c => c.size === pick.size) || p.recommended;
        tb.appendChild(el('tr', { class: pick.on ? 'on' : '' },
          el('td', null, cb),
          el('td', { class: 'mono' }, p.lineNo || (p.no ? 'S' + p.no : '—')),
          el('td', { class: 'truncate' }, p.fluid),
          el('td', { class: 'num' }, dvBare('massFlow', p.m)),
          el('td', { class: 'mono' }, p.current ? sizeTxt(p.current.size) : '—'),
          el('td', { class: 'num' }, p.current ? dvBare('velocity', p.current.h.v) : '—'),
          el('td', null, statusChip(p.status)),
          el('td', null, selS),
          el('td', { class: 'num' }, el('span', { class: `pd-dot ${(STATUS[cand.status] || STATUS.unknown).cls}` }), ' ', dvBare('velocity', cand.h.v)),
          el('td', { class: 'num' }, dvBare('dpLen', cand.h.dp100))));
      }
      if (!tb.children.length) tb.appendChild(el('tr', null, el('td', { colspan: '10', class: 'pd-empty' }, 'Every line is within its limits.')));
      table.appendChild(tb);
      foot();
    };
    const foot = () => {
      if (!modal) return;
      const n = props.filter(p => state.picks.get(p).on && (!state.onlyChange || p.change)).length;
      modal.primary.disabled = !n;
      modal.primary.lastChild.textContent = n ? `Apply ${plural(n, 'size')}` : 'Apply';
    };
    modal = UI.modal({
      title: 'Size all lines', body, width: 960, className: 'pd-modal',
      buttons: [
        { label: 'Select all', left: true, onClick: () => { props.forEach(p => { state.picks.get(p).on = true; }); draw(); return false; } },
        { label: 'Cancel' },
        { label: 'Apply', primary: true, onClick: () => {
          const list = props.filter(p => state.picks.get(p).on && (!state.onlyChange || p.change)).map(p => ({ pipe: p.pipe, size: state.picks.get(p).size }));
          const n = P().applySizes(list, { lineNo: state.lineNo });
          UI.toast(n ? `Resized ${plural(n, 'line')} — one undo step (Ctrl+Z)` : 'Nothing changed', { type: n ? 'success' : 'info' });
        } },
      ],
    });
    draw();
    return modal;
  }

  function renumberDialog() {
    const d = doc();
    if (!d) return null;
    const A = P().analyze(d);
    const body = el('div', { class: 'pd-dlg' });
    const start = el('input', { class: 'input input-sm', type: 'number', min: '1', step: '1', value: '1', style: 'width:90px' });
    const util = el('input', { type: 'checkbox', class: 'checkbox' });
    const only = el('input', { type: 'checkbox', class: 'checkbox', checked: A.runs.some(r => r.hasOwn || r.mMax > 0) });
    const flags = el('input', { type: 'checkbox', class: 'checkbox', checked: true });
    body.append(
      el('p', { class: 'form-note' }, 'Numbers every process line in flow order — feeds and sources first, then each line after the equipment it leaves, left to right. Existing stream numbers are replaced.'),
      el('div', { class: 'pd-row' }, el('label', { class: 'pd-label' }, 'Start at'), el('div', { class: 'pd-ctl' }, start)),
      el('label', { class: 'checkbox-label' }, only, el('span', null, 'Only lines with stream data or a flow')),
      el('label', { class: 'checkbox-label' }, util, el('span', null, 'Include utility lines without data')),
      el('label', { class: 'checkbox-label' }, flags, el('span', null, 'Show stream number flags on the lines')));
    return UI.modal({
      title: 'Renumber streams', body, width: 440,
      buttons: [{ label: 'Cancel' }, { label: 'Renumber', primary: true, onClick: () => {
        const n = P().renumber({ start: Math.max(1, Math.round(+start.value || 1)), utility: util.checked, onlyData: only.checked });
        if (flags.checked && !P().flagsOn()) P().showFlags(true);
        UI.toast(`Numbered ${plural(n, 'stream')}`, { type: 'success' });
      } }],
    });
  }

  function balanceDialog() {
    const A = P().analyze();
    if (!A) return null;
    const body = el('div', { class: 'pd-dlg' });
    const list = A.balance;
    if (!list.length) body.appendChild(el('div', { class: 'pd-empty' }, 'No equipment has both inlet and outlet lines with stream data yet.'));
    else {
      const ok = list.filter(b => b.status === 'ok').length, bad = list.filter(b => b.status === 'mismatch').length, inc = list.filter(b => b.status === 'incomplete').length;
      body.appendChild(el('div', { class: 'pd-dlg-sum' }, stat(ok, 'Balanced', '≤ 1 % difference', 'ok'), stat(bad, 'Mismatch', bad ? 'check the flows' : 'none', bad ? 'warn' : ''), stat(inc, 'Incomplete', inc ? 'a line has no flow' : 'none', inc ? 'info' : '')));
      const t = el('table', { class: 'pd-table pd-click' });
      t.appendChild(el('thead', null, el('tr', null, ['Node', 'In', 'Out', `In (${unitOf('massFlow')})`, `Out (${unitOf('massFlow')})`, 'Difference', ''].map(h => el('th', null, h)))));
      const tb = el('tbody');
      for (const b of list) {
        const names = rs => (rs || []).map(r => r.no ? 'S' + r.no : r.lineNo || 'line').join(', ');
        const tr = el('tr', { tabindex: '0' },
          el('td', null, b.tee ? `Tee on ${b.tag}` : b.tag + (b.side ? ` (${b.side})` : '')),
          el('td', { class: 'mono truncate' }, b.tee ? '' : names(b.ins)), el('td', { class: 'mono truncate' }, b.tee ? '' : names(b.outs)),
          el('td', { class: 'num' }, dvBare('massFlow', b.in)), el('td', { class: 'num' }, dvBare('massFlow', b.out)),
          el('td', { class: 'num' }, isNum(b.diff) ? `${b.diff > 0 ? '+' : ''}${dvBare('massFlow', b.diff)} (${fmt(b.pct)} %)` : '—'),
          el('td', null, b.status === 'ok' ? chip('ok', 'OK') : b.status === 'incomplete' ? chip('mute', 'incomplete') : chip(b.sev === 'info' ? 'info' : b.sev === 'error' ? 'err' : 'warn', b.sev === 'info' ? 'accumulates' : 'mismatch')));
        const go = () => { m.close(); selectItems(b.items, true); };
        tr.addEventListener('click', go);
        tr.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
        tb.appendChild(tr);
      }
      t.appendChild(tb);
      body.appendChild(el('div', { class: 'pd-dlg-scroll' }, t));
      body.appendChild(el('div', { class: 'pd-sub-hint' }, 'Mass in = mass out per equipment (per side for exchangers and jackets) and per tee. Tanks may accumulate. Click a row to show the item.'));
    }
    const m = UI.modal({ title: 'Mass balance', body, width: 820, className: 'pd-modal', buttons: [{ label: 'Close', primary: true }] });
    return m;
  }

  /** Fluid library browser + property calculator. */
  function fluidLibrary(preselect) {
    const body = el('div', { class: 'pd-dlg pd-fl' });
    const search = el('input', { class: 'input input-sm', type: 'search', placeholder: 'Search fluids…', 'aria-label': 'Search fluids' });
    const list = el('div', { class: 'pd-fl-list', role: 'listbox', 'aria-label': 'Fluids' });
    const calc = el('div', { class: 'pd-fl-calc' });
    let cur = C.FLUID[preselect] || C.FLUID.water;
    let T = 20, Pg = 0;
    const drawList = () => {
      const q = search.value.trim().toLowerCase();
      list.textContent = '';
      for (const g of C.FLUID_GROUPS) {
        const fl = C.FLUIDS.filter(f => f.group === g && (!q || f.name.toLowerCase().indexOf(q) >= 0 || f.id.indexOf(q) >= 0));
        if (!fl.length) continue;
        list.appendChild(el('div', { class: 'pd-fl-group' }, g));
        for (const f of fl) {
          const b = el('button', { type: 'button', class: ['pd-fl-item', f === cur ? 'on' : ''], role: 'option', 'aria-selected': String(f === cur) }, el('span', null, f.name), el('span', { class: `pd-phase ${f.phase}` }, f.phase === 'G' ? 'gas' : 'liq'));
          b.addEventListener('click', () => { cur = f; drawList(); drawCalc(); });
          list.appendChild(b);
        }
      }
    };
    const drawCalc = () => {
      const pr = C.properties(cur, T, Pg);
      const tIn = el('input', { class: 'input input-sm', type: 'text', inputmode: 'decimal', value: fmtIn('temp', T), 'aria-label': 'Temperature' });
      const pIn = el('input', { class: 'input input-sm', type: 'text', inputmode: 'decimal', value: fmtIn('pressure', Pg), 'aria-label': 'Pressure' });
      tIn.addEventListener('change', () => { const v = fromIn('temp', tIn.value); if (v !== null) { T = v; drawCalc(); } });
      pIn.addEventListener('change', () => { const v = fromIn('pressure', pIn.value); if (v !== null) { Pg = v; drawCalc(); } });
      calc.replaceChildren(...[
        el('div', { class: 'pd-fl-name' }, cur.name, el('span', { class: `pd-phase ${cur.phase}` }, cur.phase === 'G' ? 'gas / vapour' : 'liquid')),
        el('div', { class: 'pd-fl-cond' }, el('label', null, 'T', tIn, el('span', { class: 'pd-unit' }, unitOf('temp'))), el('label', null, 'P', pIn, el('span', { class: 'pd-unit' }, unitOf('pressure')))),
        kv([
          ['Density', dv('density', pr.rho)],
          ['Viscosity', dv('visc', pr.mu)],
          ['Heat capacity', dv('cp', pr.cp)],
          ['Mol. weight', fmt(pr.mw)],
          cur.phase === 'G' ? ['cp/cv (k)', fmt(pr.k)] : ['Vapour pressure', dv('pressureA', pr.pv)],
          cur.phase === 'G' ? ['Normal density', isNum(pr.rhoN) ? `${fmt(pr.rhoN)} kg/Nm³` : '—'] : ['Boiling point', isNum(cur.tb) ? dv('temp', cur.tb) : '—', 'at 1 atm'],
          cur.steam ? ['Saturation T', dv('temp', pr.tsat)] : null,
          isNum(pr.hv) ? ['Latent heat', `${fmt(pr.hv)} kJ/kg`] : null,
          pr.z ? ['Z', fmt(pr.z)] : null,
        ]),
        warnList((pr.warnings || []).map(w => ({ sev: 'warning', text: w.text }))),
        el('div', { class: 'pd-sub-hint' }, cur.phase === 'G' ? 'Ideal gas with a compressibility estimate (steam). Typical handbook data.' : 'Density corrected for thermal expansion, viscosity interpolated (Andrade), vapour pressure from Antoine constants. Typical handbook data.')].filter(Boolean));
      const sel = PID.Editor && PID.Editor.selection;
      const A = P().analyze();
      const run = sel && sel.length && A ? A.runByPipe.get(sel[0]) : null;
      if (run) calc.appendChild(btn(`Use for ${runLabel(run)}`, 'check', () => { P().setStream(run.pieces[0], { fluid: cur.id }, 'Stream fluid'); m.close(); }, { primary: true }));
    };
    search.addEventListener('input', drawList);
    search.addEventListener('keydown', e => { if (e.key !== 'Escape') e.stopPropagation(); });
    body.append(el('div', { class: 'pd-fl-left' }, search, list), calc);
    drawList(); drawCalc();
    const m = UI.modal({ title: `Fluid library (${C.FLUIDS.length} fluids)`, body, width: 780, className: 'pd-modal', buttons: [{ label: 'Close', primary: true }] });
    setTimeout(() => { const on = list.querySelector('.on'); if (on) list.scrollTop = Math.max(0, on.offsetTop - list.clientHeight / 2); }, 0);
    return m;
  }

  function settingsDialog() {
    const cf = P().cfg();
    const values = { units: cf.units, sch: cf.sch, mat: cf.mat, lenSuction: cf.lenSuction, lenDischarge: cf.lenDischarge, lenLine: cf.lenLine };
    const body = el('div', { class: 'pd-dlg' });
    const sel = (key, opts) => selectEl(opts, values[key], v => { values[key] = v; }, { label: key });
    const numIn = key => { const i = el('input', { class: 'input input-sm', type: 'text', inputmode: 'decimal', value: fmtIn('length', values[key]), style: 'width:90px' }); i.addEventListener('change', () => { const v = fromIn('length', i.value); if (v !== null && v >= 0) values[key] = v; }); return i; };
    const row = (label, ctl, unit) => el('div', { class: 'pd-row' }, el('label', { class: 'pd-label' }, label), el('div', { class: 'pd-ctl' }, ctl, unit ? el('span', { class: 'pd-unit' }, unit) : null));
    body.append(
      row('Units', sel('units', [{ value: 'SI', label: 'SI (kg/h, barg, °C, m/s)' }, { value: 'US', label: 'US (lb/h, psig, °F, ft/s)' }])),
      row('Default schedule', sel('sch', C.SCHEDULES.map(s => ({ value: s, label: 'Sch ' + s })))),
      row('Default material', sel('mat', Object.keys(C.MATERIALS).map(k => ({ value: k, label: C.MATERIALS[k].name })))),
      el('div', { class: 'pd-sub-hint' }, 'Equivalent lengths used when a line has none (straight pipe + fittings):'),
      row('Pump suction lines', numIn('lenSuction'), unitOf('length')),
      row('Pump discharge lines', numIn('lenDischarge'), unitOf('length')),
      row('Other lines', numIn('lenLine'), unitOf('length')),
      el('div', { class: 'pd-sub-hint' }, 'Settings are saved with the drawing (undoable).'));
    return UI.modal({ title: 'Process settings', body, width: 460, buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: () => { P().setCfg(values, 'Process settings'); } }] });
  }

  /* ==============================================================================================================
   * Report & datasheets (standalone HTML)
   * ============================================================================================================ */

  const REPORT_CSS = `
    *{box-sizing:border-box} body{font:12px/1.45 Arial,Helvetica,sans-serif;color:#111;margin:24px;background:#fff}
    h1{font-size:18px;margin:0 0 2px} h2{font-size:14px;margin:22px 0 6px;border-bottom:2px solid #111;padding-bottom:3px}
    h3{font-size:12.5px;margin:14px 0 4px} .sub{color:#555;margin-bottom:10px}
    .stamp{display:inline-block;border:2px solid #b45309;color:#b45309;font-weight:bold;padding:3px 8px;letter-spacing:.06em;margin:6px 0 4px;font-size:11px}
    table{border-collapse:collapse;width:100%;margin:4px 0 8px} th,td{border:1px solid #999;padding:3px 6px;text-align:left;vertical-align:top}
    th{background:#eef0f3;font-weight:bold} td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
    table.kv td:first-child{width:38%;color:#333;background:#fafafa} .mono{font-family:Consolas,monospace}
    .w{color:#92400e} .e{color:#b91c1c} .i{color:#1e40af} ul{margin:4px 0 8px;padding-left:20px}
    .f{font-family:Consolas,monospace;font-size:11px;background:#f6f7f9;border:1px solid #ddd;padding:6px 8px;white-space:pre-wrap}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:0 18px} .foot{margin-top:24px;color:#666;font-size:10.5px;border-top:1px solid #ccc;padding-top:6px}
    @media print{body{margin:10mm} h2{break-after:avoid} table{break-inside:auto} tr{break-inside:avoid}}`;
  function htmlDoc(title, inner) {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${REPORT_CSS}</style></head><body>${inner}</body></html>`;
  }
  function headerHTML(title) {
    const d = doc();
    const tb = (d && d.sheet && d.sheet.titleBlock) || {};
    const proj = (PID.Projects && PID.Projects.current && safe(() => PID.Projects.current(), null)) || null;
    const name = (proj && proj.name) || tb.project || tb.title || 'P&ID';
    return `<h1>${esc(title)}</h1><div class="sub">${esc(name)}${tb.drawingNo ? ' · Drawing ' + esc(tb.drawingNo) : ''}${tb.rev ? ' · Rev ' + esc(tb.rev) : ''} · ${esc(new Date().toLocaleDateString('en-CA'))} · Units: ${sys()}</div>
      <div class="stamp">${esc(P().PRELIM)}</div>`;
  }
  const kvHTML = rows => `<table class="kv">${rows.filter(Boolean).map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}${r[2] ? ` <span style="color:#666">${esc(r[2])}</span>` : ''}</td></tr>`).join('')}</table>`;
  const warnHTML = (w, a) => {
    let s = '';
    if (w && w.length) s += `<ul>${w.map(x => `<li class="${x.sev === 'error' ? 'e' : x.sev === 'info' ? 'i' : 'w'}">${esc(x.text)}</li>`).join('')}</ul>`;
    if (a && a.length) s += `<div><b>Assumptions:</b></div><ul>${a.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
    return s;
  };
  function lineHTML(A, run) {
    const sz = run.sizing, cur = sz && sz.current, h = cur && cur.h, rec = sz && sz.recommended;
    return kvHTML([
      ['Line / stream', `${run.lineNo || '—'}${run.no ? ' (stream ' + run.no + ')' : ''}`],
      ['From → to', `${run.start.comp ? tagOf(run.start.comp) : '—'} → ${run.end.comp ? tagOf(run.end.comp) : '—'}`],
      ['Fluid / phase', `${run.fluid ? run.fluid.name : run.fluidText || '—'} / ${P().PHASE_TXT[run.phase] || '—'}`],
      ['Mass flow', dv('massFlow', run.mMax)], ['Volume flow', dv('volFlow', run.qAct)],
      ['Pressure / temperature', `${run.P !== null ? dv('pressure', run.P) : '—'} / ${run.T !== null ? dv('temp', run.T) : '—'}`],
      ['Density / viscosity', `${dv('density', run.props.rho)} / ${dv('visc', run.props.mu)}`],
      ['Service', sz ? sz.limits.name : '—', sz ? `v ${fmt(U.to('velocity', sz.limits.vmin, sys()))}–${dv('velocity', sz.limits.vmax)}` : ''],
      ['Size', run.sizeText ? `${run.sizeText} Sch ${run.sch}` : '—', cur ? `ID ${dv('diameter', cur.id)}` : ''],
      ['Velocity', h ? dv('velocity', h.v) : '—', cur ? (STATUS[cur.status] || {}).text : ''],
      ['Reynolds / friction factor', h ? `${fmt(h.Re)} / ${fmt(h.f)}` : '—'],
      ['Pressure drop', h ? dv('dpLen', h.dp100) : '—', h && isNum(h.dp) ? `${dv('dp', h.dp)} over ${dv('length', run.L)}` : ''],
      ['Recommended size', rec ? `${sizeTxt(rec.size)} Sch ${run.sch}` : '—', rec ? `${dv('velocity', rec.h.v)}, ${dv('dpLen', rec.h.dp100)}` : ''],
    ]) + warnHTML((cur ? cur.problems : []).concat(run.warnings || []));
  }
  function compHTML(A, id, r) {
    const c = A.comps.get(id);
    let rows = [];
    if (r.kind === 'pump') rows = [
      ['Flow', dv('volFlow', r.Q), dv('massFlow', r.m)], ['Fluid', r.fluid ? r.fluid.name : '—'], ['Density', dv('density', r.rho)], ['Vapour pressure', dv('pressureA', r.pv)],
      ['Suction pressure', dv('pressure', r.Ps)], ['Discharge pressure', dv('pressure', r.Pd)], ['Differential pressure', dv('dp', r.dP)],
      ['Differential head', dv('head', r.H)], ['NPSH available', dv('head', r.npsha)], ['NPSH required', isNum(num(r.inputs.npshr)) ? dv('head', num(r.inputs.npshr)) : 'by vendor'],
      ['Hydraulic power', dv('power', r.Phyd)], ['Efficiency', isNum(r.eff) ? fmt(r.eff * 100) + ' %' : '—'], ['Shaft power', dv('power', r.Pshaft)], ['Motor rating', r.motor ? dv('power', r.motor.kw) : '—'],
    ];
    else if (r.kind === 'cv') rows = [
      ['Flow', dv('massFlow', r.m)], ['Phase', r.phase === 'G' ? 'Gas' : 'Liquid'], ['Inlet pressure P1', dv('pressureA', r.P1a)], ['Outlet pressure P2', dv('pressureA', r.P2a)],
      ['Pressure drop', dv('dp', r.dp)], ['Kv / Cv (normal)', `${fmt(r.kv)} / ${fmt(r.cv)}`], ['Cv (max)', fmt(r.cvMax), `× ${fmt(r.maxFactor)} flow`],
      ['Valve style', r.style ? C.VALVE_STYLES[r.style].name : '—'], ['Body size', r.body ? r.body.nps + '"' : '—', r.body ? `rated Cv ${fmt(r.body.ratedCv)}` : ''],
      ['Opening (normal / max)', r.body ? `${fmt(r.body.openNorm)} % / ${fmt(r.body.openMax)} %` : '—'], ['Choked', r.choked ? 'yes' : 'no'],
    ];
    else if (r.kind === 'psv') rows = r.unsupported ? [['Type', 'Vacuum / breather — not sized']] : [
      ['Relief case', r.case], ['Fluid', r.fluid ? r.fluid.name : '—'], ['Relieving rate', dv('massFlow', r.W)], ['Set pressure', dv('pressure', r.set)],
      ['Overpressure', isNum(r.over) ? fmt(r.over) + ' %' : '—'], ['Relieving temperature', dv('temp', r.T)], ['Back pressure', isNum(r.P2) ? dv('pressureA', r.P2 / 100) : '—'],
      ['Kd', fmt(r.Kd)], ['Required area', dv('area', r.A)], ['Selected orifice', r.orifice ? `${r.multiple ? r.multiple + ' × ' : ''}${r.orifice.letter} (${dv('area', r.orifice.mm2)}), ${r.orifice.body}` : '—'],
      ['Protected equipment', r.protected ? tagOf(r.protected) : '—'],
    ];
    else if (r.kind === 'hx') {
      rows = [['Duty', dv('duty', r.Q)], ['LMTD', r.lmtd && r.lmtd.lmtd ? dv('dtemp', r.lmtd.lmtd) : '—'], ['U', dv('htc', r.U)], ['Area (clean / +20 %)', r.area ? `${dv('hxArea', r.area)} / ${dv('hxArea', r.area * 1.2)}` : '—']];
      for (const s of r.sides) rows.push([s.name, `${dv('massFlow', s.m)}, ${dvBare('temp', s.Tin)} → ${dv('temp', s.Tout)}`, isNum(s.Q) ? dv('duty', Math.abs(s.Q)) : '']);
    }
    return `<h3>${esc(tagOf(c))} — ${esc(r.label)} <span style="font-weight:normal;color:#666">(${esc(c.def.name || c.def.id)})</span></h3>` + kvHTML(rows) + warnHTML(r.warnings, r.assumed);
  }
  function reportHTML() {
    const A = P().analyze();
    let s = headerHTML('Process calculation report');
    const streams = A.runs.filter(r => r.no || r.hasOwn).sort(P().byStreamNo);
    s += '<h2>1. Stream table</h2>';
    if (streams.length) {
      const keys = P().ROW_ORDER.filter(k => k !== 'name' || streams.some(r => r.d && r.d.name));
      const all = streams.map(r => P().streamCells(r, A));
      for (let b0 = 0; b0 < all.length; b0 += 8) {
        const cells = all.slice(b0, b0 + 8);
        s += `<table><tr><th style="width:150px">Stream</th>${cells.map(c => `<th class="mono" style="text-align:right">${esc(c.no || '—')}</th>`).join('')}</tr>` +
          keys.map(k => `<tr><td>${esc(P().ROWS[k].label)}${P().ROWS[k].q ? ` <span style="color:#666">(${esc(unitOf(P().ROWS[k].q))})</span>` : ''}</td>${cells.map(c => `<td class="n">${esc(c[k] || '—')}</td>`).join('')}</tr>`).join('') + '</table>';
      }
    } else s += '<p>No stream data.</p>';
    s += '<h2>2. Line sizing</h2>';
    const sized = A.runs.filter(r => r.sizing);
    if (sized.length) {
      s += `<table><tr><th>Line</th><th>Fluid</th><th>Flow (${esc(unitOf('massFlow'))})</th><th>Size</th><th>v (${esc(unitOf('velocity'))})</th><th>Δp (${esc(unitOf('dpLen'))})</th><th>Status</th><th>Recommended</th></tr>` +
        sized.map(r => { const c = r.sizing.current, h = c && c.h; return `<tr><td class="mono">${esc(runLabel(r))}</td><td>${esc(r.fluid ? r.fluid.name : r.fluidText || '—')}</td><td class="n">${esc(dvBare('massFlow', r.mMax))}</td><td class="mono">${esc(r.sizeText || '—')}</td><td class="n">${h ? esc(dvBare('velocity', h.v)) : '—'}</td><td class="n">${h ? esc(dvBare('dpLen', h.dp100)) : '—'}</td><td>${esc((STATUS[c ? c.status : 'nosize'] || {}).text)}</td><td class="mono">${esc(sizeTxt(r.sizing.recommended.size))}</td></tr>`; }).join('') + '</table>';
    } else s += '<p>No line has a flow.</p>';
    const sec = (n, title, kind) => {
      const list = Array.from(A.calcs.entries()).filter(([, r]) => r.kind === kind);
      if (!list.length) return '';
      return `<h2>${n}. ${title}</h2>` + list.map(([id, r]) => compHTML(A, id, r)).join('');
    };
    s += sec(3, 'Pumps', 'pump') + sec(4, 'Control valves', 'cv') + sec(5, 'Relief devices', 'psv') + sec(6, 'Heat exchangers', 'hx');
    s += '<h2>7. Mass balance</h2>';
    const bal = A.balance.filter(b => b.status !== 'incomplete');
    s += bal.length ? `<table><tr><th>Node</th><th>In (${esc(unitOf('massFlow'))})</th><th>Out</th><th>Difference</th><th>Status</th></tr>${bal.map(b => `<tr><td>${esc(b.tee ? 'Tee on ' + b.tag : b.tag + (b.side ? ' (' + b.side + ')' : ''))}</td><td class="n">${esc(dvBare('massFlow', b.in))}</td><td class="n">${esc(dvBare('massFlow', b.out))}</td><td class="n">${esc(dvBare('massFlow', b.diff))} (${esc(fmt(b.pct))} %)</td><td>${b.status === 'ok' ? 'OK' : b.sev === 'info' ? 'accumulates' : '<b class="w">mismatch</b>'}</td></tr>`).join('')}</table>` : '<p>No complete balances.</p>';
    s += '<h2>8. Warnings</h2>';
    s += A.issues.length ? warnHTML(A.issues.map(i => ({ sev: i.sev, text: i.message }))) : '<p>None.</p>';
    s += `<h2>9. Basis</h2><div class="f">Line hydraulics: Darcy-Weisbach with Colebrook-White friction factor (64/Re laminar), incompressible.
Velocity limits by service (typical rules of thumb); erosional velocity API RP 14E with C = 100.
Pump: H = (Pd − Ps)/(ρg); NPSHa = (Ps,abs − Pv)/(ρg); shaft power = Q·ΔP/η; IEC motor sizes with margin.
Control valves: IEC 60534-2-1 simplified (Fp = 1), equal-percentage travel, rangeability 50.
Relief valves: API 520 Part I simplified (gas critical / subcritical, saturated steam, liquid with viscosity correction); API 526 orifices D–T.
Heat exchangers: Q = ṁ·cp·ΔT (+ latent heat), counter-current LMTD, typical overall U values.
Fluid properties: built-in library of ${C.FLUIDS.length} fluids, typical handbook data corrected for temperature and pressure.</div>`;
    s += `<div class="foot">Generated by P&amp;ID Designer · ${esc(P().PRELIM)} · Results depend on the entered and assumed data listed above.</div>`;
    return htmlDoc('Process calculation report', s);
  }
  function datasheetHTML(id) {
    const A = P().analyze();
    const run = A.runByPipe.get(id);
    if (run) return htmlDoc(`Line datasheet ${runLabel(run)}`, headerHTML(`Line datasheet — ${runLabel(run)}`) + lineHTML(A, run) + `<div class="foot">${esc(P().PRELIM)}</div>`);
    const r = A.calcs.get(id);
    if (!r) return null;
    const c = A.comps.get(id);
    return htmlDoc(`${r.label} datasheet ${tagOf(c)}`, headerHTML(`${r.label} datasheet — ${tagOf(c)}`) + compHTML(A, id, r) + `<div class="foot">${esc(P().PRELIM)}</div>`);
  }
  /** Preview an HTML document in a modal with Download / Print. */
  function htmlPreview(title, html, filename, extraButtons) {
    const frame = el('iframe', { class: 'pd-frame', title, sandbox: 'allow-same-origin allow-modals' });
    frame.srcdoc = html;
    const print = () => { safe(() => { frame.contentWindow.focus(); frame.contentWindow.print(); }); return false; };
    return UI.modal({
      title, body: frame, width: 900, className: 'pd-modal pd-preview',
      buttons: (extraButtons || []).concat([
        { label: 'Download HTML', icon: 'download', left: true, onClick: () => { UI.download(filename, html, 'text/html'); return false; } },
        { label: 'Print / PDF', icon: 'printer', left: true, onClick: print },
        { label: 'Close', primary: true },
      ]),
    });
  }
  function fileBase() {
    const d = doc();
    const tb = (d && d.sheet && d.sheet.titleBlock) || {};
    return String(tb.drawingNo || tb.project || 'pid').replace(/[^\w.-]+/g, '_');
  }
  function report() {
    if (!doc()) return null;
    const html = safe(() => reportHTML(), null);
    if (!html) { UI.toast('The report could not be generated', { type: 'error' }); return null; }
    return htmlPreview('Process calculation report', html, `${fileBase()}_process-calcs.html`);
  }
  function datasheet(id) {
    const html = safe(() => datasheetHTML(id), null);
    if (!html) { UI.toast('Select a line, pump, control valve, relief valve or exchanger first', { type: 'info' }); return null; }
    const A = P().analyze();
    const isComp = A.calcs.has(id);
    const name = isComp ? tagOf(A.comps.get(id)) : runLabel(A.runByPipe.get(id));
    return htmlPreview(`Datasheet — ${name}`, html, `${fileBase()}_${String(name).replace(/[^\w.-]+/g, '_')}_datasheet.html`,
      isComp ? [{ label: 'Write to item data', icon: 'check', left: true, onClick: () => { P().writeResults([id]); return false; } }] : []);
  }

  /* ==============================================================================================================
   * Menus, context menu, Properties panel section
   * ============================================================================================================ */

  function menuItems(cmd) {
    cmd = cmd || ((command, label, icon) => ({ command, label, icon }));
    return [
      cmd('proc.panel', 'Process calcs panel', 'calc'),
      cmd('proc.overlay', 'Hydraulic overlay', 'gauge'),
      '-',
      cmd('proc.sizeAll', 'Size all lines…', 'ruler'),
      cmd('proc.balance', 'Mass balance…', 'scale'),
      '-',
      cmd('proc.renumber', 'Renumber streams…', 'list'),
      cmd('proc.streamFlags', 'Stream numbers on lines', 'tag'),
      cmd('proc.streamTable', 'Insert stream table', 'table'),
      '-',
      cmd('proc.datasheet', 'Datasheet of selection…', 'clipboard'),
      cmd('proc.writeData', 'Write results to item data', 'check'),
      cmd('proc.report', 'Calculation report…', 'printer'),
      '-',
      cmd('proc.fluids', 'Fluid library…', 'droplet'),
      PID.Commands && PID.Commands.get && PID.Commands.get('proc.specs') ? cmd('proc.specs', 'Piping classes…', 'layers') : null,
      cmd('proc.units', 'US units'),
      cmd('proc.settings', 'Process settings…', 'settings'),
    ];
  }
  /** Editor context-menu items for one item. */
  function contextItems(it) {
    const A = safe(() => P().analyze(), null);
    if (!A || !it) return [];
    const run = A.runByPipe.get(it.id);
    if (run) {
      const out = [{ label: 'Stream data & hydraulics', icon: 'calc', onClick: () => openPanel({ focus: true }) }];
      const sz = run.sizing;
      if (sz && sz.recommended && (!sz.current || (sz.current.size !== sz.recommended.size && sz.current.status !== 'ok'))) {
        out.push({ label: `Resize to ${sizeTxt(sz.recommended.size)}`, icon: 'ruler', onClick: () => P().applySizes([{ pipe: run.pieces[0], size: sz.recommended.size }]) });
      }
      return out;
    }
    const r = A.calcs.get(it.id);
    if (r && r.kind !== 'vessel' && r.kind !== 'equip') {
      return [{ label: `${r.label} calculation`, icon: 'calc', onClick: () => openPanel({ focus: true }) }, { label: 'Datasheet…', icon: 'clipboard', onClick: () => datasheet(it.id) }];
    }
    if (r) return [{ label: 'Process data', icon: 'calc', onClick: () => openPanel({ focus: true }) }];
    return [];
  }
  /** Compact section for the Properties panel (properties.js calls this with its section/row helpers). */
  function propsSection(d, item, h) {
    if (!h || !h.section || !item) return null;
    const box = el('div', { class: 'pd-pp' });
    box._pdItem = item.id;
    fillProps(box);
    if (!box.childNodes.length) return null;
    ui.propsBoxes.add(box);
    return h.section('procdata', 'Process data', [box]);
  }
  function fillProps(box) {
    const d = doc();
    const it = d && d.get(box._pdItem);
    const A = it && safe(() => P().analyze(d), null);
    box.textContent = '';
    if (!A) return;
    const open = el('button', { type: 'button', class: 'btn btn-sm pd-pp-open' }, el('span', { class: 'btn-icon', html: UI.icon('calc', 13) }), el('span', null, 'Open in Calc tab'));
    open.addEventListener('click', () => openPanel({ focus: true }));
    const line = (k, v, cls) => el('div', { class: 'pd-pp-row' }, el('span', { class: 'pd-pp-k' }, k), el('span', { class: ['pd-pp-v', cls] }, v));
    const run = A.runByPipe.get(it.id);
    if (it.type === 'block' && it.kind === 'streamTable') {
      box.append(el('div', { class: 'pd-pp-hint' }, 'Heat & material balance table — rows, streams and title are set in the Calc tab.'), open);
      return;
    }
    if (run) {
      const sz = run.sizing, cur = sz && sz.current;
      add(box,
        line('Stream', run.no ? 'S' + run.no : '—'),
        line('Fluid', run.fluid ? run.fluid.name : run.fluidText || '—'),
        line('Flow', isNum(run.mMax) ? dv('massFlow', run.mMax) : 'not set'),
        line('P / T', `${run.P !== null ? dv('pressure', run.P) : '—'} · ${run.T !== null ? dv('temp', run.T) : '—'}`),
        cur ? line('Velocity', dv('velocity', cur.h.v), (STATUS[cur.status] || {}).cls) : null,
        cur ? line('Δp', dv('dpLen', cur.h.dp100)) : null,
        sz && (!cur || cur.status !== 'ok') ? line('Suggested', sizeTxt(sz.recommended.size)) : null,
        open);
      return;
    }
    const r = A.calcs.get(it.id);
    if (!r) return;
    const res = keyResult(r);
    add(box, line('Calculation', r.label), res ? line('Result', res) : null);
    const w = (r.warnings || []).filter(x => x.sev !== 'info');
    if (w.length) box.append(line('Warnings', String(w.length), w.some(x => x.sev === 'error') ? 'err' : 'warn'));
    box.append(open);
  }
  /** Properties-panel content for our own block kinds (stream table, stream flag); null for other blocks. */
  function blockPanel(d, item, h) {
    if (!item || item.type !== 'block' || !P().OWN_BLOCKS[item.kind] || !h || !h.header || !h.section) return null;
    const id = item.id;
    const cur = () => d.get(id) || item;
    const isTable = item.kind === 'streamTable';
    const A = P().analyze(d);
    const del = h.iconBtn && h.deleteItems ? [h.iconBtn('trash', isTable ? 'Delete stream table' : 'Delete stream flag', () => h.deleteItems([id]), { key: 'block.delete', cls: 'danger' })] : null;
    const run = !isTable && A ? A.runByPipe.get((cur().props || {}).pipe) : null;
    const parts = [h.header({
      icon: isTable ? 'table' : 'tag', actions: del,
      title: isTable ? (cur().title || 'Heat & material balance') : run && run.no ? `Stream ${run.no}` : 'Stream flag',
      sub: isTable ? `Stream table · ${plural(P().tableData(cur(), d).streams.length, 'stream')}` : `Stream number flag${run ? ' on ' + runLabel(run) : ''}`,
    })];
    const open = btn('Open in Calc tab', 'calc', () => openPanel({ focus: true }));
    const kids = [];
    if (isTable) {
      kids.push(el('div', { class: 'pd-pp-hint' }, 'Heat & material balance of the numbered streams. It updates itself when stream data, sizes or units change.'));
      kids.push(el('div', { class: 'pd-pp' }, el('div', { class: 'pd-pp-row' }, el('span', { class: 'pd-pp-k' }, 'Rows'), el('span', { class: 'pd-pp-v' }, String((Array.isArray(cur().props.rows) && cur().props.rows.length ? cur().props.rows : P().DEFAULT_ROWS).length))),
        el('div', { class: 'pd-pp-row' }, el('span', { class: 'pd-pp-k' }, 'Units'), el('span', { class: 'pd-pp-v' }, sys()))));
      kids.push(el('div', { class: 'pd-actions sm pd-pp-acts' }, open, btn('Renumber', 'list', () => renumberDialog())));
    } else {
      const box = el('div', { class: 'pd-pp' });
      if (run) { box._pdItem = run.pieces[0]; fillProps(box); ui.propsBoxes.add(box); }
      kids.push(run ? box : el('div', { class: 'pd-pp-hint' }, 'The line of this flag has no stream number.'));
      kids.push(el('div', { class: 'pd-actions sm pd-pp-acts' },
        btn('Reset position', 'restore', () => {
          if (PID.isLocked(cur(), d)) { UI.toast('The flag is locked. Unlock it or its layer first.', { type: 'warn' }); return; }
          d.update(id, { x: 0, y: 0 }); d.commit('Reset stream flag');
        }, { title: 'Put the flag back on its line' }),
        run ? btn('Select line', 'pipe', () => selectItems(run.pieces)) : null));
    }
    parts.push(h.section('procblock', isTable ? 'Stream table' : 'Stream', kids));
    return parts;
  }
  function refreshProps() {
    for (const b of Array.from(ui.propsBoxes)) {
      if (!b.isConnected) { ui.propsBoxes.delete(b); continue; }
      safe(() => fillProps(b));
    }
  }

  /* ==============================================================================================================
   * Commands, open, init
   * ============================================================================================================ */

  function openPanel(opts) {
    if (!ui.pane) build();
    bus.emit('panel:show', 'calc');
    render();
    if (opts && opts.focus && ui.body) {
      const first = ui.body.querySelector('input.pd-in, select.pd-sel');
      if (first && opts.field) first.focus({ preventScroll: true });
    }
    return true;
  }

  function registerCommands() {
    const Cm = PID.Commands;
    if (!Cm) return;
    const reg = (name, spec) => { if (!Cm.has(name)) Cm.register(name, Object.assign({ group: 'process' }, spec)); };
    reg('proc.overlay', { label: 'Hydraulic overlay', icon: 'gauge', shortcut: 'Alt+Shift+V', checked: () => ui.overlay, run: () => setOverlay(!ui.overlay) });
    reg('proc.settings', { label: 'Process settings…', icon: 'settings', enabled: () => !!doc(), run: () => settingsDialog() });
  }

  let inited = false;
  function init() {
    if (inited) return true;
    inited = true;
    registerIcons();
    registerCommands();
    build();
    bus.on('doc:change', () => { schedule(); scheduleOverlay(); });
    bus.on('doc:loaded', () => { schedule(0); scheduleOverlay(); });
    bus.on('selection:change', () => schedule(30));
    bus.on('tab:change', t => { if (t === 'calc' && ui.stale) render(); });
    bus.on('render:all', () => scheduleOverlay());
    bus.on('app:ready', () => { schedule(0); scheduleOverlay(); });
    bus.on('theme:change', () => scheduleOverlay());
    schedule(0);
    return true;
  }

  PID.ProcUI = {
    init, open: openPanel, render, sizeAllDialog, renumberDialog, balanceDialog, fluidLibrary, settingsDialog, report, datasheet,
    setOverlay, isOverlay: () => ui.overlay, menuItems, contextItems, propsSection, blockPanel, reportHTML, datasheetHTML,
    _ui: ui,
  };
})(window.PID);
