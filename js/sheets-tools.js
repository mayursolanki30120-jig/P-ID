/* P&ID Designer — sheets-tools.js (second half of js/sheets.js; load right after it).
 * Project navigator (sheet cards with thumbnails + find across every sheet + check of every sheet), project reports
 * (equipment list / line list / instrument index / valve list across all sheets with a Sheet column, lines continued
 * across sheets merged, drawing index, sheet-link list), multi-page print / PDF (each sheet on its own paper size,
 * optional drawing-index page), Check rules for cross-sheet connectors and project-unique tags, and AutoDraw splitting
 * a process that does not fit an A1 sheet onto several sheets joined by linked off-page connectors.
 * Registers its parts with PID.Sheets._define(); uses the helpers of PID.Sheets._h.
 */
(function (PID) {
  'use strict';
  const S = PID.Sheets;
  if (!S || !S._h || !S._define) return;

  const UI = PID.UI;
  const h = S._h;
  const { str, isObj, plural, safe, toast, icon, tbOf, dwgNo, linkSpec, partnerOf } = h;
  const doc = () => h.doc();
  const esc = s => PID.escapeHTML(str(s));
  const MM = PID.MM;
  const f = PID.fmt;

  /** Stand-alone document of sheet `id` with the project structure intact (that sheet active): lint, thumbnails. */
  function sheetDoc(d, id, packed) {
    const json = PID.clone(packed || h.packedJSON(d));
    if (json.sheets && id) h.activate(json, id);
    return new PID.Doc(json, { silent: true });
  }
  /** Single-sheet JSON of every sheet in tab order: [{info, json}] (one toJSON for all). */
  function sheetJSONs(d, ids) {
    const base = d.toJSON();
    return h.list(d).filter(sh => !ids || ids.indexOf(sh.id) >= 0 || (!sh.id && ids.indexOf(null) >= 0))
      .map(sh => ({ info: sh, json: S.sheetJSON(d, sh.id, base) }));
  }
  function goToItem(sheetId, itemId) {
    const d = doc();
    if (!d) return false;
    if (sheetId && sheetId !== S.activeId(d)) S.switchTo(sheetId, { quiet: true });
    if (itemId) S.focusItem(itemId);
    return true;
  }
  function projectName() {
    const p = h.project();
    const d = doc();
    return str(p && p.name).trim() || str(d && tbOf(d.sheet).project).trim() || 'P&ID project';
  }
  function fileBase() {
    return projectName().replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'P&ID';
  }

  /* ================================================================================================================
   * Thumbnails (cached per sheet content)
   * ============================================================================================================== */

  const thumbs = new Map(); // sheet id -> {sig, svg}
  function thumbnail(sh, json, w, hgt) {
    const key = (sh.id || '_') + '|' + w + 'x' + hgt;
    const sig = JSON.stringify([json.items, json.sheet, json.settings]);
    const c = thumbs.get(key);
    if (c && c.sig === sig) return c.svg;
    const svg = PID.Export && PID.Export.svgString ? safe(() => PID.Export.svgString(json, { thumbnail: true, maxWidth: w, maxHeight: hgt }), '') : '';
    thumbs.set(key, { sig, svg });
    return svg;
  }

  /* ================================================================================================================
   * Find across sheets
   * ============================================================================================================== */

  function itemWords(d, it) {
    const out = [];
    const def = it.type === 'component' ? d.symbolDef(it) : null;
    if (it.tag) out.push(it.tag);
    if (it.lineNo) out.push(it.lineNo);
    if (it.desc) out.push(it.desc);
    if (it.text) out.push(it.text);
    if (def && def.name) out.push(def.name);
    const p = it.props || {};
    for (const k in p) { const v = p[k]; if (typeof v === 'string' || typeof v === 'number') { if (k !== 'linkSheet' && k !== 'linkItem') out.push(String(v)); } }
    return out.filter(Boolean);
  }
  function itemTitle(d, it) {
    if (it.type === 'pipe') return it.lineNo || 'Unnumbered line';
    if (it.type === 'text') return str(it.text).split('\n')[0].slice(0, 40) || 'Text';
    if (it.type === 'component') {
      const p = it.props || {};
      return it.tag || str(p.stream || p.text || p.line || '').trim() || (d.symbolDef(it) || {}).name || it.symbol;
    }
    return it.type;
  }
  function itemKind(d, it) {
    if (it.type === 'pipe') { const lt = PID.LineTypes && PID.LineTypes.get ? PID.LineTypes.get(it.lineType) : null; return (lt && lt.name) || 'Line'; }
    if (it.type === 'component') { const def = d.symbolDef(it); return [def && def.name, it.desc].filter(Boolean).join(' · '); }
    return it.type === 'text' ? 'Text' : it.type === 'block' ? 'Block' : 'Shape';
  }

  /** [{sh, it, title, what, zone, score}] for a query over every sheet. */
  function findAll(d, q) {
    q = str(q).trim().toLowerCase();
    if (!q) return [];
    const out = [];
    for (const sh of h.list(d)) {
      for (const it of sh.items || []) {
        if (!it) continue;
        const words = itemWords(d, it);
        let score = 0;
        for (const w of words) {
          const lw = w.toLowerCase();
          if (lw === q) score = Math.max(score, 3);
          else if (lw.startsWith(q)) score = Math.max(score, 2);
          else if (lw.indexOf(q) >= 0) score = Math.max(score, 1);
        }
        if (!score) continue;
        let zone = '';
        if (it.type === 'pipe') { const pts = it.points || []; const m = pts[Math.floor(pts.length / 2)]; if (m) zone = S.zoneOf(sh.sheet, m[0], m[1]); }
        else if (it.x !== undefined) zone = S.zoneOf(sh.sheet, it.x, it.y);
        out.push({ sh, it, title: itemTitle(d, it), what: itemKind(d, it), zone, score });
      }
    }
    out.sort((a, b) => (a.sh.index - b.sh.index) || (b.score - a.score) || String(a.title).localeCompare(String(b.title)));
    return out.slice(0, 400);
  }
  function highlight(text, q) {
    const s = str(text);
    const i = q ? s.toLowerCase().indexOf(q.toLowerCase()) : -1;
    if (i < 0) return document.createTextNode(s);
    const frag = document.createDocumentFragment();
    frag.appendChild(document.createTextNode(s.slice(0, i)));
    frag.appendChild(UI.el('mark', null, s.slice(i, i + q.length)));
    frag.appendChild(document.createTextNode(s.slice(i + q.length)));
    return frag;
  }

  /* ================================================================================================================
   * Check every sheet
   * ============================================================================================================== */

  function checkSheets(d) {
    const L = PID.Lint;
    if (!L || !L.run) return null;
    const packed = h.packedJSON(d);
    const res = new Map();
    for (const sh of h.list(d)) {
      const sd = sh.active ? d : sheetDoc(d, sh.id, packed);
      const issues = safe(() => L.run(sd), []) || [];
      const sum = { error: 0, warning: 0, info: 0, total: issues.length };
      issues.forEach(i => { sum[i.severity] = (sum[i.severity] || 0) + 1; });
      res.set(sh.id || '_', sum);
    }
    return res;
  }

  /* ================================================================================================================
   * Navigator
   * ============================================================================================================== */

  function navigator(arg) {
    const d = doc();
    if (!d) return null;
    if (document.querySelector('.modal-sheets-nav')) return null;
    const a = isObj(arg) ? arg : {};
    let query = str(a.query);
    let checks = null;
    let modal = null;

    const search = UI.el('input', { type: 'search', class: 'input', placeholder: 'Find on every sheet — tag, line number, stream, text…', 'aria-label': 'Find across sheets', spellcheck: 'false', value: query });
    const sum = UI.el('div', { class: 'sht-nav-sum' });
    const addBtn = UI.el('button', { type: 'button', class: 'btn btn-sm' }, icon('plus', 13), UI.el('span', null, 'New sheet'));
    const checkBtn = UI.el('button', { type: 'button', class: 'btn btn-sm', title: 'Run the drawing check on every sheet' }, icon('check-circle', 13), UI.el('span', null, 'Check all sheets'));
    const head = UI.el('div', { class: 'sht-nav-head' }, UI.el('div', { class: 'input-affix sht-nav-search' }, icon('search', 14), search), sum, checkBtn, addBtn);
    const content = UI.el('div', { class: 'sht-nav-content' });
    const body = UI.el('div', { class: 'sht-nav-dlg' }, head, content);

    function card(sh, json) {
      const tb = tbOf(sh.sheet);
      const links = (sh.items || []).filter(it => linkSpec(it) && str(it.props && it.props.linkSheet)).length;
      let broken = 0;
      for (const it of sh.items || []) { if (!linkSpec(it)) continue; const pr = partnerOf(d, it, sh.id); if (pr && !pr.ok) broken++; }
      const ck = checks && checks.get(sh.id || '_');
      const chips = [
        UI.el('span', { class: 'sht-chip' }, plural((sh.items || []).filter(i => i && i.type === 'component').length, 'symbol')),
        UI.el('span', { class: 'sht-chip' }, plural((sh.items || []).filter(i => i && i.type === 'pipe').length, 'line')),
        links ? UI.el('span', { class: 'sht-chip link' }, plural(links, 'link')) : null,
        broken ? UI.el('span', { class: 'sht-chip warn' }, plural(broken, 'broken link')) : null,
        ck ? UI.el('span', { class: ['sht-chip', ck.error || ck.warning ? 'warn' : 'link'] }, ck.total ? plural(ck.error + ck.warning, 'issue') + (ck.info ? ` +${ck.info} info` : '') : 'Check OK') : null,
      ];
      const c = UI.el('button', { type: 'button', class: ['sht-card', sh.active ? 'active' : ''], dataset: { id: sh.id || '' }, title: `Open ${sh.name}` },
        UI.el('div', { class: 'sht-card-pic', html: thumbnail(sh, json, 190, 124) }),
        UI.el('div', { class: 'sht-card-body' },
          UI.el('div', { class: 'sht-card-title' }, UI.el('span', null, `${sh.index + 1}. ${sh.name}`), str(tb.drawingNo) ? UI.el('span', { class: 'sht-card-no' }, tb.drawingNo) : null),
          UI.el('div', { class: 'sht-card-sub' }, [str(tb.subtitle) || str(tb.title), `${str(sh.sheet.size)}${sh.sheet.orientation === 'portrait' ? ' portrait' : ''}`, str(tb.sheetNo) ? `sheet ${tb.sheetNo}` : ''].filter(Boolean).join(' · ')),
          UI.el('div', { class: 'sht-card-stats' }, chips)));
      c.addEventListener('click', () => { modal.close('open'); if (sh.id && !sh.active) S.switchTo(sh.id); });
      c.addEventListener('contextmenu', e => {
        e.preventDefault();
        UI.contextMenu(e.clientX, e.clientY, [
          { label: 'Open', icon: 'file', onClick: () => { modal.close('open'); if (sh.id) S.switchTo(sh.id); } },
          { label: 'Sheet properties…', icon: 'settings', onClick: () => { modal.close('props'); S.properties(sh.id); } },
          { label: 'Duplicate', icon: 'duplicate', onClick: () => { modal.close('dup'); S.duplicate(sh.id || true); } },
          { label: 'Print this sheet…', icon: 'printer', onClick: () => { modal.close('print'); printAll({ ids: [sh.id] }); } },
        ]);
      });
      return c;
    }

    function renderCards() {
      const list = sheetJSONs(d);
      const wrap = UI.el('div', { class: 'sht-cards', role: 'list' });
      list.forEach(({ info, json }) => wrap.appendChild(card(info, json)));
      content.textContent = '';
      content.appendChild(wrap);
      const items = list.reduce((n, x) => n + (x.info.items || []).length, 0);
      sum.textContent = `${plural(list.length, 'sheet')} · ${plural(items, 'item')}`;
    }
    function renderResults() {
      const q = query.trim();
      const res = findAll(d, q);
      content.textContent = '';
      sum.textContent = res.length ? `${plural(res.length, 'match', 'matches')} on ${plural(new Set(res.map(r => r.sh.index)).size, 'sheet')}` : 'No matches';
      const box = UI.el('div', { class: 'sht-results', role: 'listbox', 'aria-label': 'Matches' });
      if (!res.length) {
        box.appendChild(UI.el('div', { class: 'empty-state rpt-empty' }, UI.el('span', { html: UI.icon('search', 26) }), UI.el('div', { class: 'empty-title' }, 'Nothing found'),
          UI.el('div', null, 'Search looks at tags, line numbers, descriptions, stream texts and every property on every sheet.')));
      }
      let lastSheet = -1;
      for (const r of res) {
        if (r.sh.index !== lastSheet) {
          lastSheet = r.sh.index;
          box.appendChild(UI.el('div', { class: 'sht-res-group' }, `${r.sh.index + 1}. ${r.sh.name}${str(tbOf(r.sh.sheet).drawingNo) ? ' · ' + tbOf(r.sh.sheet).drawingNo : ''}`));
        }
        const row = UI.el('button', { type: 'button', class: 'sht-res', role: 'option', dataset: { sheet: r.sh.id || '', id: r.it.id } },
          UI.el('span', { class: 'sht-res-tag' }, highlight(r.title, q)),
          UI.el('span', { class: 'sht-res-what' }, highlight(r.what, q)),
          UI.el('span', { class: 'sht-res-zone' }, r.zone ? `zone ${r.zone}` : ''));
        row.addEventListener('click', () => { modal.close('goto'); goToItem(r.sh.id, r.it.id); });
        box.appendChild(row);
      }
      content.appendChild(box);
    }
    function render() { if (query.trim()) renderResults(); else renderCards(); }

    search.addEventListener('input', () => { query = search.value; render(); });
    search.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') {
        const first = content.querySelector('.sht-res, .sht-card');
        if (first) { e.preventDefault(); first.focus(); }
      } else if (e.key === 'Enter') {
        const first = content.querySelector('.sht-res');
        if (first) { e.preventDefault(); e.stopPropagation(); first.click(); }
      }
    });
    content.addEventListener('keydown', e => {
      const t = e.target.closest && e.target.closest('.sht-res, .sht-card');
      if (!t) return;
      const all = Array.from(content.querySelectorAll('.sht-res, .sht-card'));
      const i = all.indexOf(t);
      let j = null;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') j = Math.min(all.length - 1, i + 1);
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') j = i - 1;
      if (j === null) return;
      e.preventDefault();
      if (j < 0) search.focus(); else all[j].focus();
    });
    addBtn.addEventListener('click', () => { modal.close('add'); S.add(); });
    checkBtn.addEventListener('click', () => {
      checkBtn.disabled = true;
      setTimeout(() => {
        checks = checkSheets(d);
        checkBtn.disabled = false;
        if (!checks) { toast('The drawing checker is not loaded.', 'warn'); return; }
        let n = 0;
        checks.forEach(v => { n += v.error + v.warning; });
        toast(n ? `${plural(n, 'issue')} on ${plural(Array.from(checks.values()).filter(v => v.error + v.warning).length, 'sheet')} — open a sheet and its Check tab for details.` : 'Every sheet passes the check.', n ? 'warn' : 'success', 5000);
        if (!query.trim()) renderCards();
      }, 20);
    });

    modal = UI.modal({
      title: `Project navigator — ${projectName()}`, body, width: 940, className: 'modal-sheets-nav',
      buttons: [
        { label: 'Reports…', left: true, icon: 'table', onClick: () => { setTimeout(() => reports(), 0); } },
        { label: 'Print / PDF…', left: true, icon: 'printer', onClick: () => { setTimeout(() => printDialog(), 0); } },
        { label: 'Close', primary: true },
      ],
    });
    render();
    setTimeout(() => safe(() => search.focus({ preventScroll: true })), 30);
    return modal;
  }

  /* ================================================================================================================
   * Project reports
   * ============================================================================================================== */

  const SHEET_COL = { key: 'sheet', label: 'Sheet', mono: true };
  const EXTRA = [
    {
      id: 'drawings', label: 'Drawing Index', short: 'Drawings', noun: ['sheet', 'sheets'], extra: true,
      empty: 'No sheets.',
      columns: [
        { key: 'n', label: '#', num: true }, { key: 'drawingNo', label: 'Drawing no.', mono: true }, { key: 'name', label: 'Sheet' },
        { key: 'title', label: 'Title', wide: true }, { key: 'sheetNo', label: 'Sheet no.' }, { key: 'rev', label: 'Rev' },
        { key: 'size', label: 'Size' }, { key: 'symbols', label: 'Symbols', num: true }, { key: 'lines', label: 'Lines', num: true },
        { key: 'links', label: 'Links', num: true },
      ],
    },
    {
      id: 'links', label: 'Sheet Links', short: 'Links', noun: ['connector', 'connectors'], extra: true,
      empty: 'No off-page connectors or continuation arrows in this project yet.',
      columns: [
        { key: 'sheet', label: 'Sheet', mono: true }, { key: 'zone', label: 'Zone', mono: true }, { key: 'kind', label: 'Connector' },
        { key: 'stream', label: 'Stream / line', wide: true }, { key: 'target', label: 'Links to', mono: true }, { key: 'tzone', label: 'Zone', mono: true },
        { key: 'status', label: 'Status' },
      ],
    },
  ];

  function revOf(sheet) {
    const tb = tbOf(sheet);
    if (str(tb.rev).trim()) return str(tb.rev).trim();
    const r = Array.isArray(sheet.revisions) ? sheet.revisions : [];
    return r.length ? str(r[r.length - 1].rev) : '';
  }

  /** Report rows of every sheet. opts: {signals, merge} -> {<report id>: rows} (rows carry _sheet, _id). */
  function projectData(d, opts = {}) {
    const E = PID.Export;
    const out = {};
    const all = sheetJSONs(d);
    const reportsList = (E && E.REPORTS) || [];
    for (const r of reportsList) out[r.id] = [];
    const connLabels = new Map(); // sheet id -> Set of labels of linked connectors ('STREAM TO PID-002 (ZONE C4)')
    for (const { info, json } of all) {
      const labels = new Set();
      for (const it of info.items || []) {
        if (!linkSpec(it) || !str(it.props && it.props.linkSheet)) continue;
        const p = it.props;
        labels.add([str(p.stream).trim(), str(p.ref).trim()].filter(Boolean).join(' ').toUpperCase());
        labels.add([str(p.line).trim(), str(p.dwg).trim()].filter(Boolean).join(' ').toUpperCase());
      }
      connLabels.set(info.id || '_', labels);
      const data = E && E.reportData ? safe(() => E.reportData(json, { signals: !!opts.signals }), {}) : {};
      for (const r of reportsList) {
        for (const row of data[r.id] || []) out[r.id].push(Object.assign({}, row, { sheet: dwgNo(info), _sheet: info.id, _index: info.index }));
      }
    }
    if (opts.merge) {
      out.lines = mergeLines(out.lines || [], connLabels);
      for (const id of ['equipment', 'instruments', 'valves']) if (out[id]) out[id] = mergeByTag(out[id]);
    }
    // drawing index
    out.drawings = all.map(({ info }) => {
      const tb = tbOf(info.sheet);
      return {
        _sheet: info.id, _id: null, n: info.index + 1, drawingNo: str(tb.drawingNo), name: info.name,
        title: [str(tb.title), str(tb.subtitle)].filter(Boolean).join(' — '), sheetNo: str(tb.sheetNo), rev: revOf(info.sheet),
        size: `${str(info.sheet.size)}${info.sheet.orientation === 'portrait' ? ' portrait' : ''}`,
        symbols: (info.items || []).filter(i => i && i.type === 'component').length,
        lines: (info.items || []).filter(i => i && i.type === 'pipe').length,
        links: (info.items || []).filter(it => linkSpec(it) && str(it.props && it.props.linkSheet)).length,
      };
    });
    // sheet links
    out.links = [];
    for (const { info } of all) {
      for (const it of info.items || []) {
        const spec = linkSpec(it);
        if (!spec) continue;
        const p = it.props || {};
        const pr = partnerOf(d, it, info.id);
        const def = PID.Symbols.get(it.symbol);
        out.links.push({
          _sheet: info.id, _id: it.id, sheet: dwgNo(info), zone: S.zoneOf(info.sheet, it.x, it.y), kind: def ? def.name : it.symbol,
          stream: str(p.stream || p.line).trim(), target: pr && pr.sh ? dwgNo(pr.sh) : '', tzone: pr && pr.it ? S.zoneOf(pr.sh.sheet, pr.it.x, pr.it.y) : '',
          status: !pr ? (S.count(d) > 1 ? 'Not linked' : 'Single sheet') : pr.ok ? 'Linked' : pr.problem === 'oneway' ? 'One-way link' : 'Broken link',
        });
      }
    }
    return out;
  }

  /** Lines that carry the same line number on several sheets are one physical line (continued across sheets). */
  function mergeLines(rows, connLabels) {
    const groups = new Map();
    const order = [];
    for (const r of rows) {
      const no = str(r.lineNo).trim().toUpperCase();
      if (!no) { order.push([r]); continue; }
      if (!groups.has(no)) { const g = []; groups.set(no, g); order.push(g); }
      groups.get(no).push(r);
    }
    return order.map(g => {
      const sheets = Array.from(new Set(g.map(r => r._sheet)));
      if (sheets.length < 2) return g.length === 1 ? g[0] : g; // same sheet: keep the pieces as Export lists them
      g.sort((a, b) => a._index - b._index);
      const isConn = (r, v) => { const L = connLabels.get(r._sheet || '_'); return !v || (L && L.has(str(v).trim().toUpperCase())); };
      const first = k => (g.find(r => str(r[k]).trim()) || {})[k] || '';
      const fromRow = g.find(r => !isConn(r, r.from)) || g[0];
      const toRow = g.slice().reverse().find(r => !isConn(r, r.to)) || g[g.length - 1];
      return Object.assign({}, g[0], {
        size: first('size'), spec: first('spec'), fluid: first('fluid'), insulation: first('insulation'), type: first('type'),
        from: fromRow.from, to: toRow.to, length: g.reduce((s, r) => s + (+r.length || 0), 0),
        sheet: Array.from(new Set(g.map(r => r.sheet))).join(', '), _sheet: fromRow._sheet, _id: fromRow._id,
      });
    }).reduce((a, x) => a.concat(x), []);
  }
  function mergeByTag(rows) {
    const byTag = new Map();
    const out = [];
    for (const r of rows) {
      const t = str(r.tag).trim().toUpperCase();
      if (!t) { out.push(r); continue; }
      const g = byTag.get(t);
      if (!g) { const c = Object.assign({}, r); byTag.set(t, c); out.push(c); continue; }
      if (String(g.sheet).split(', ').indexOf(r.sheet) < 0) g.sheet = `${g.sheet}, ${r.sheet}`;
      for (const k in r) if (k[0] !== '_' && !str(g[k]).trim() && str(r[k]).trim()) g[k] = r[k];
    }
    return out;
  }

  const rstate = { tab: 'equipment', merge: true, signals: false, sort: {}, query: '' };
  const collator = typeof Intl !== 'undefined' && Intl.Collator ? new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }) : null;
  function cmp(a, b, num) {
    const ea = a === '' || a === null || a === undefined, eb = b === '' || b === null || b === undefined;
    if (ea || eb) return ea === eb ? 0 : (ea ? 1 : -1);
    if (num) return (+a) - (+b);
    return collator ? collator.compare(String(a), String(b)) : String(a).localeCompare(String(b));
  }

  function reports(arg) {
    const d = doc();
    if (!d) return null;
    if (document.querySelector('.modal-reports')) return null;
    const E = PID.Export;
    const a = isObj(arg) ? arg : { tab: arg };
    const base = ((E && E.REPORTS) || []).map(r => Object.assign({}, r, { columns: r.columns.slice(0, 1).concat([SHEET_COL], r.columns.slice(1)) }));
    const REPS = base.concat(EXTRA);
    const repById = id => REPS.find(r => r.id === id) || REPS[0];
    if (a.tab && REPS.some(r => r.id === a.tab)) rstate.tab = a.tab;
    if (!REPS.some(r => r.id === rstate.tab)) rstate.tab = REPS[0].id;
    let data = {};
    const compute = () => { data = projectData(d, { signals: rstate.signals, merge: rstate.merge }); };
    compute();

    const tabsBar = UI.el('div', { class: 'tabs rpt-tabs', role: 'tablist', 'aria-label': 'Project reports' });
    const tabBtns = REPS.map(r => {
      const b = UI.el('button', { type: 'button', class: 'tab', role: 'tab', dataset: { rep: r.id } }, UI.el('span', null, r.short && REPS.length > 5 ? r.short : r.label), UI.el('span', { class: 'badge' }, '0'));
      b.addEventListener('click', () => { rstate.tab = r.id; render(); });
      tabsBar.appendChild(b);
      return b;
    });
    const search = UI.el('input', { type: 'search', class: 'input input-sm', placeholder: 'Filter…', 'aria-label': 'Filter rows', spellcheck: 'false', value: rstate.query });
    search.addEventListener('input', () => { rstate.query = search.value; render(); });
    const mergeCb = UI.el('input', { type: 'checkbox', class: 'checkbox', checked: rstate.merge });
    mergeCb.addEventListener('change', () => { rstate.merge = mergeCb.checked; compute(); render(); });
    const mergeLbl = UI.el('label', { class: 'checkbox-label small', title: 'One row per line number / tag even when it continues on several sheets' }, mergeCb, UI.el('span', null, 'Merge across sheets'));
    const sigCb = UI.el('input', { type: 'checkbox', class: 'checkbox', checked: rstate.signals });
    sigCb.addEventListener('change', () => { rstate.signals = sigCb.checked; compute(); render(); });
    const sigLbl = UI.el('label', { class: 'checkbox-label small' }, sigCb, UI.el('span', null, 'Signal lines'));
    const copyBtn = UI.el('button', { type: 'button', class: 'btn btn-sm', title: 'Copy the table (tab-separated)' }, icon('copy', 14), UI.el('span', null, 'Copy'));
    const csvBtn = UI.el('button', { type: 'button', class: 'btn btn-sm', title: 'Download the table as CSV' }, icon('download', 14), UI.el('span', null, 'CSV'));
    const tools = UI.el('div', { class: 'rpt-tools' }, UI.el('div', { class: 'input-affix rpt-search' }, icon('search', 14), search), mergeLbl, sigLbl, UI.el('span', { class: 'spacer' }), copyBtn, csvBtn);
    const scroller = UI.el('div', { class: 'rpt-scroll' });
    const status = UI.el('div', { class: 'rpt-status' });
    const body = UI.el('div', { class: 'rpt' }, UI.el('div', { class: 'rpt-head' }, tabsBar, tools), scroller, status);
    let shown = [];

    function rowsOf(r) {
      const q = rstate.query.trim().toLowerCase();
      let rows = data[r.id] || [];
      if (q) rows = rows.filter(row => r.columns.some(c => str(row[c.key]).toLowerCase().indexOf(q) >= 0));
      const s = rstate.sort[r.id];
      if (!s) return rows;
      const col = r.columns.find(c => c.key === s.key) || r.columns[0];
      return rows.slice().sort((x, y) => cmp(x[col.key], y[col.key], col.num) * (s.dir === -1 ? -1 : 1));
    }
    function render() {
      const r = repById(rstate.tab);
      tabBtns.forEach((b, i) => {
        const on = REPS[i].id === r.id;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
        b.tabIndex = on ? 0 : -1;
        b.querySelector('.badge').textContent = String((data[REPS[i].id] || []).length);
      });
      sigLbl.hidden = r.id !== 'lines';
      mergeLbl.hidden = !!r.extra;
      shown = rowsOf(r);
      const total = (data[r.id] || []).length;
      scroller.textContent = '';
      if (!shown.length) {
        scroller.appendChild(UI.el('div', { class: 'empty-state rpt-empty' }, UI.el('span', { html: UI.icon(total ? 'search' : 'table', 28) }),
          UI.el('div', { class: 'empty-title' }, total ? 'No matching rows' : `No ${r.noun[1]}`),
          UI.el('div', null, total ? 'Clear the filter to see every row.' : str(r.empty).replace('this drawing', 'any sheet'))));
      } else scroller.appendChild(table(r, shown));
      copyBtn.disabled = csvBtn.disabled = !shown.length;
      status.textContent = '';
      status.appendChild(UI.el('span', null, `${shown.length === total ? plural(total, r.noun[0], r.noun[1]) : `${shown.length} of ${plural(total, r.noun[0], r.noun[1])}`} · ${plural(S.count(d), 'sheet')}`));
      if (shown.length) status.appendChild(UI.el('span', { class: 'rpt-hint' }, 'Click a row to open its sheet and show it'));
    }
    function table(r, rows) {
      const s = rstate.sort[r.id] || { key: null, dir: 1 };
      const t = UI.el('table', { class: 'rpt-table' });
      const cg = UI.el('colgroup');
      r.columns.forEach(c => cg.appendChild(UI.el('col', { class: c.wide ? 'wide' : null })));
      t.appendChild(cg);
      const tr = UI.el('tr');
      r.columns.forEach(c => {
        const on = s.key === c.key;
        const th = UI.el('th', { scope: 'col', class: [c.num ? 'num' : '', on ? 'sorted' : '', c.key === 'sheet' ? 'rpt-sheetcol' : ''], 'aria-sort': on ? (s.dir === -1 ? 'descending' : 'ascending') : 'none' });
        const b = UI.el('button', { type: 'button', class: 'rpt-sort', title: `Sort by ${c.label.toLowerCase()}` }, UI.el('span', null, c.label), UI.el('span', { class: 'rpt-arrow', html: UI.icon(on && s.dir === -1 ? 'arrow-down' : 'arrow-up', 11) }));
        b.addEventListener('click', () => { const cur = rstate.sort[r.id]; rstate.sort[r.id] = { key: c.key, dir: cur && cur.key === c.key ? -cur.dir : 1 }; render(); });
        th.appendChild(b);
        tr.appendChild(th);
      });
      t.appendChild(UI.el('thead', null, tr));
      const tb = UI.el('tbody');
      rows.forEach((row, i) => {
        const x = UI.el('tr', { class: 'clickable', tabindex: '0', dataset: { i: String(i) } });
        r.columns.forEach(c => {
          const v = str(row[c.key]);
          x.appendChild(UI.el('td', { class: [c.num ? 'num' : '', c.mono ? 'mono' : '', v ? '' : 'empty', c.key === 'sheet' ? 'rpt-sheetcol' : ''], title: v.length > 28 ? v : null }, v || '—'));
        });
        tb.appendChild(x);
      });
      t.appendChild(tb);
      return t;
    }
    function open(i) {
      const row = shown[+i];
      if (!row) return;
      modal.close('reveal');
      setTimeout(() => goToItem(row._sheet, row._id), 0);
    }
    scroller.addEventListener('click', e => { const tr = e.target.closest('tr[data-i]'); if (tr) open(tr.dataset.i); });
    scroller.addEventListener('keydown', e => {
      const tr = e.target.closest && e.target.closest('tr[data-i]');
      if (!tr) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(tr.dataset.i); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = e.key === 'ArrowDown' ? tr.nextElementSibling : tr.previousElementSibling; if (n) n.focus(); }
    });
    const delimited = sep => (E && E.toCSV ? (sep === ',' ? E.toCSV(repById(rstate.tab), shown) : E.toTSV(repById(rstate.tab), shown)) : '');
    copyBtn.addEventListener('click', async () => {
      const text = delimited('\t');
      let ok = false;
      try { await window.navigator.clipboard.writeText(text); ok = true; } catch (e) {
        const ta = UI.el('textarea', { style: 'position:fixed;left:-9999px;top:0;opacity:0' });
        ta.value = text; document.body.appendChild(ta); ta.select();
        try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
        ta.remove();
      }
      toast(ok ? `Copied ${plural(shown.length, 'row')}` : 'The browser did not allow copying to the clipboard.', ok ? 'success' : 'error');
    });
    csvBtn.addEventListener('click', () => {
      const r = repById(rstate.tab);
      const name = `${fileBase()} - project ${r.label}.csv`;
      UI.download(name, '﻿' + delimited(','), 'text/csv');
      h.logActivity('export', `Exported the project ${r.label.toLowerCase()} (CSV, ${plural(shown.length, 'row')}, ${plural(S.count(d), 'sheet')})`, { format: 'csv', report: r.id, file: name });
      toast(`Downloaded ${name}`, 'success');
    });
    const modal = UI.modal({
      title: `Project reports — ${plural(S.count(d), 'sheet')}`, body, width: 1140, className: 'modal-reports sht-reports',
      buttons: [{ label: 'This sheet only…', left: true, onClick: () => { const rp = PID.Commands.get('file.reports'); setTimeout(() => (E && E.reports ? E.reports(REPS.some(x => x.id === rstate.tab && !x.extra) ? rstate.tab : undefined) : rp && rp.run()), 0); } },
        { label: 'Close', primary: true }],
    });
    render();
    setTimeout(() => safe(() => search.focus({ preventScroll: true })), 30);
    return modal;
  }

  /* ================================================================================================================
   * Multi-page print / PDF
   * ============================================================================================================== */

  let printFrame = null;
  function localDate() {
    const t = new Date();
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  }
  function indexPageHTML(d, sheets) {
    const tb = tbOf(d.sheet);
    const rows = sheets.map(({ info }) => {
      const t = tbOf(info.sheet);
      return `<tr><td class="n">${info.index + 1}</td><td class="m">${esc(t.drawingNo)}</td><td>${esc([t.title, t.subtitle].filter(Boolean).join(' — ') || info.name)}</td><td>${esc(t.sheetNo)}</td><td class="m">${esc(revOf(info.sheet))}</td><td>${esc(info.sheet.size)}</td><td>${esc(t.date)}</td></tr>`;
    }).join('');
    return `<section class="pg pg-index"><div class="ix">
<div class="ix-head"><div><div class="ix-co">${esc(tb.company)}</div><h1>DRAWING INDEX</h1><div class="ix-pr">${esc(projectName())}${str(tb.project).trim() && str(tb.project).trim() !== projectName() ? ' · ' + esc(tb.project) : ''}</div></div>
<div class="ix-meta">${esc(localDate())}<br>${plural(sheets.length, 'sheet')}</div></div>
<table><thead><tr><th>#</th><th>Drawing no.</th><th>Title</th><th>Sheet</th><th>Rev</th><th>Size</th><th>Date</th></tr></thead><tbody>${rows}</tbody></table>
<div class="ix-foot">Created with P&amp;ID Designer</div></div></section>`;
  }

  /** HTML document with one page per sheet (each at its own paper size) and an optional drawing index page. */
  function printDocHTML(d, opts = {}) {
    const E = PID.Export;
    const ser = new XMLSerializer();
    const sheets = sheetJSONs(d, opts.ids);
    const css = [];
    const pages = [];
    if (opts.index) {
      css.push('@page ix { size: 297mm 210mm; margin: 0; } .pg-index { page: ix; width: 297mm; height: 209.7mm; }');
      pages.push(indexPageHTML(d, sheets));
    }
    sheets.forEach(({ json }, i) => {
      const { svg, area } = E.buildSVG(json, { background: '#ffffff' });
      const w = area.w / MM, hh = area.h / MM;
      svg.setAttribute('width', `${f(w, 3)}mm`);
      svg.setAttribute('height', `${f(hh, 3)}mm`);
      css.push(`@page s${i} { size: ${f(w, 2)}mm ${f(hh, 2)}mm; margin: 0; } .pg-s${i} { page: s${i}; } .pg-s${i} svg { width: ${f(w, 2)}mm; height: ${f(Math.max(1, hh - 0.3), 2)}mm; }`);
      pages.push(`<section class="pg pg-s${i}">${ser.serializeToString(svg)}</section>`);
    });
    const title = opts.title || `${fileBase()} - ${plural(sheets.length, 'sheet')}`;
    return { count: sheets.length, title, html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { margin: 0; }
html, body { margin: 0; padding: 0; background: #ffffff; }
body { -webkit-print-color-adjust: exact; print-color-adjust: exact; font-family: Arial, Helvetica, sans-serif; color: #000; }
.pg { break-after: page; page-break-after: always; overflow: hidden; }
.pg:last-child { break-after: auto; page-break-after: auto; }
svg { display: block; overflow: hidden; }
.ix { box-sizing: border-box; height: 100%; padding: 16mm 18mm; display: flex; flex-direction: column; }
.ix-head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 0.6mm solid #000; padding-bottom: 4mm; margin-bottom: 6mm; }
.ix h1 { margin: 1mm 0; font-size: 18pt; letter-spacing: 0.5pt; }
.ix-co, .ix-pr, .ix-meta { font-size: 9.5pt; }
.ix-meta { text-align: right; }
.ix table { width: 100%; border-collapse: collapse; font-size: 9pt; }
.ix th { text-align: left; border-bottom: 0.35mm solid #000; padding: 2mm 2mm; }
.ix td { border-bottom: 0.15mm solid #999; padding: 1.8mm 2mm; }
.ix td.m { font-family: Consolas, monospace; } .ix td.n { width: 8mm; }
.ix-foot { margin-top: auto; font-size: 7.5pt; color: #555; }
${css.join('\n')}
</style></head><body>${pages.join('\n')}</body></html>` };
  }

  /** Print the given sheets (all by default) as one job: "Save as PDF" makes a multi-page PDF. */
  function printAll(opts = {}) {
    const d = doc();
    if (!d || !PID.Export || !PID.Export.buildSVG) return false;
    h.settle(d);
    let out;
    try { out = printDocHTML(d, opts); } catch (e) {
      console.error('[PID.Sheets] print failed:', e);
      toast('The sheets could not be prepared for printing.', 'error');
      return false;
    }
    if (!out.count) { toast('No sheets selected.', 'warn'); return false; }
    if (printFrame) { printFrame.remove(); printFrame = null; }
    const frame = document.createElement('iframe');
    frame.className = 'pid-print-frame sht-print-frame';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:1600px;height:1200px;border:0;';
    document.body.appendChild(frame);
    printFrame = frame;
    const win = frame.contentWindow;
    win.document.open();
    win.document.write(out.html);
    win.document.close();
    S._lastPrint = { html: out.html, count: out.count };
    if (opts.dryRun) return out;
    const prevTitle = document.title;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.title = prevTitle;
      setTimeout(() => { if (printFrame === frame) { frame.remove(); printFrame = null; } }, 500);
    };
    const go = () => {
      try {
        document.title = out.title;
        win.addEventListener('afterprint', cleanup, { once: true });
        win.focus();
        win.print();
      } catch (e) {
        console.error('[PID.Sheets] print failed:', e);
        toast('Printing is not available in this browser.', 'error');
        cleanup();
        return;
      }
      setTimeout(cleanup, 60000);
      h.logActivity('export', `Printed / saved ${plural(out.count, 'sheet')} as PDF`, { format: 'print', sheets: out.count });
    };
    setTimeout(go, 80);
    return true;
  }

  function printDialog(arg) {
    const d = doc();
    if (!d) return null;
    const all = h.list(d);
    const chosen = new Set(all.map(s => s.id));
    let withIndex = all.length > 1;
    const rows = all.map(sh => {
      const cb = UI.el('input', { type: 'checkbox', class: 'checkbox', checked: true });
      cb.addEventListener('change', () => { if (cb.checked) chosen.add(sh.id); else chosen.delete(sh.id); update(); });
      const tb = tbOf(sh.sheet);
      return { cb, el: UI.el('label', { class: 'sht-print-row' }, cb, UI.el('span', { class: 'sht-pr-name' }, `${sh.index + 1}. ${sh.name}${str(tb.subtitle) ? ' — ' + tb.subtitle : ''}`),
        UI.el('span', { class: 'sht-pr-meta' }, [str(tb.drawingNo), `${str(sh.sheet.size)}${sh.sheet.orientation === 'portrait' ? ' P' : ''}`].filter(Boolean).join(' · '))) };
    });
    const ixCb = UI.el('input', { type: 'checkbox', class: 'checkbox', checked: withIndex });
    ixCb.addEventListener('change', () => { withIndex = ixCb.checked; update(); });
    const allBtn = UI.el('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'All');
    const noneBtn = UI.el('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, 'None');
    allBtn.addEventListener('click', () => { rows.forEach((r, i) => { r.cb.checked = true; chosen.add(all[i].id); }); update(); });
    noneBtn.addEventListener('click', () => { rows.forEach(r => { r.cb.checked = false; }); chosen.clear(); update(); });
    const note = UI.el('div', { class: 'dim small' });
    const body = UI.el('div', { class: 'sht-print' },
      UI.el('div', { class: 'dim small' }, 'Every sheet prints on its own paper size in one job. Choose “Save as PDF” as the printer to get one multi-page PDF of the project.'),
      UI.el('div', { class: 'sht-print-tools' }, UI.el('strong', { class: 'small' }, 'Sheets'), UI.el('span', { class: 'spacer' }), allBtn, noneBtn),
      UI.el('div', { class: 'sht-print-list' }, rows.map(r => r.el)),
      UI.el('label', { class: 'checkbox-label small' }, ixCb, UI.el('span', null, 'Start with a drawing index page (A4)')),
      note);
    let m = null;
    function update() {
      const n = all.filter(s => chosen.has(s.id)).length;
      note.textContent = `${plural(n + (withIndex && n ? 1 : 0), 'page')} will be printed.`;
      if (m && m.primary) m.primary.disabled = !n;
    }
    m = UI.modal({
      title: 'Print sheets / PDF', body, width: 520, className: 'modal-sheets-print',
      buttons: [{ label: 'Cancel' }, { label: 'Print…', icon: 'printer', primary: true, onClick: () => {
        const ids = all.filter(s => chosen.has(s.id)).map(s => s.id);
        setTimeout(() => printAll({ ids, index: withIndex }), 0);
      } }],
    });
    update();
    void arg;
    return m;
  }

  /* ================================================================================================================
   * Check rules
   * ============================================================================================================== */

  /** Link two connectors in place (no settle, no commit) — used by the Check fix. */
  function linkRaw(d, aSheet, aId, bSheet, bId) {
    const A = h.findRef(d, aSheet, aId), B = h.findRef(d, bSheet, bId);
    if (!A || !B || A.sh.id === B.sh.id) return false;
    h.setProps(d, A.sh, A.it, { linkSheet: B.sh.id, linkItem: B.it.id });
    h.setProps(d, B.sh, B.it, { linkSheet: A.sh.id, linkItem: A.it.id });
    S.syncLinks(d);
    return true;
  }

  function installLint(RULES) {
    if (RULES.some(r => r.id === 'sheets.links')) return;
    RULES.push({
      id: 'sheets.links', title: 'Off-page connectors linked across sheets', severity: 'warning',
      description: 'In a multi-sheet project every off-page connector and continuation arrow should be linked to its partner on another sheet, and both must point at each other.',
      check(ctx, add) {
        const d = ctx.doc;
        if (!h.store(d) || S.count(d) < 2) return;
        const own = S.activeId(d);
        for (const c of ctx.comps) {
          const it = c.it;
          const spec = linkSpec(it);
          if (!spec) continue;
          const name = str((it.props || {}).stream || (it.props || {}).line).trim() || (c.def && c.def.name) || 'Connector';
          const pr = partnerOf(d, it, own);
          if (!pr) {
            const s = S.suggestPartner(d, it, own);
            // unlinked connectors that point at a sheet of this project (by drawing no. / name) or have a likely
            // partner are unmatched; others go to battery limits or other units' drawings and are fine
            const ref = str((it.props || {}).ref || (it.props || {}).dwg).trim().toUpperCase();
            const target = ref && h.list(d).find(sh => sh.id !== own && ((str(tbOf(sh.sheet).drawingNo).trim() && ref.indexOf(str(tbOf(sh.sheet).drawingNo).trim().toUpperCase()) >= 0) || ref.indexOf(str(sh.name).toUpperCase()) >= 0));
            if (!s && !target) continue;
            add({ items: [it.id], message: target && !s ? `“${name}” refers to ${dwgNo(target)} but is not linked to a connector there` : `“${name}” is not linked to its partner on another sheet`,
              data: s ? { action: 'link', sheet: s.sh.id, item: s.it.id } : null, fixable: !!s, fixLabel: s ? `Link to ${dwgNo(s.sh)}` : null });
          } else if (!pr.it) {
            add({ items: [it.id], severity: 'error', message: `“${name}” links to a ${pr.problem === 'sheet' ? 'sheet' : 'connector'} that was deleted`, data: { action: 'unlink' }, fixable: true, fixLabel: 'Remove the link' });
          } else if (!pr.ok) {
            const back = pr.it.props || {};
            const free = !str(back.linkSheet);
            add({ items: [it.id], severity: 'error', message: `“${name}” links to ${dwgNo(pr.sh)}, but that connector ${free ? 'does not link back' : 'links to another connector'}`,
              data: free ? { action: 'link', sheet: pr.sh.id, item: pr.it.id } : { action: 'unlink' }, fixable: true, fixLabel: free ? 'Link both ways' : 'Remove the link' });
          } else {
            const ps = linkSpec(pr.it);
            if (spec.dir !== 'any' && ps && ps.dir !== 'any' && ps.dir === spec.dir) {
              add({ items: [it.id], key: 'dir', message: `“${name}” and its partner on ${dwgNo(pr.sh)} are both ${spec.dir === 'out' ? 'outgoing (TO)' : 'incoming (FROM)'} connectors` });
            }
            const a = str((it.props || {}).stream).trim().toUpperCase(), b = str((pr.it.props || {}).stream).trim().toUpperCase();
            if (a && b && a !== b) add({ items: [it.id], key: 'text', severity: 'info', message: `Stream text “${a}” differs from “${b}” on ${dwgNo(pr.sh)}` });
          }
        }
      },
      fix(d, issue) {
        const x = issue.data || {};
        const it = d.get(issue.items[0]);
        if (!it) return false;
        if (x.action === 'unlink') { d.update(it.id, { props: { linkSheet: '', linkItem: '' } }); return true; }
        if (x.action === 'link' && h.store(d)) return linkRaw(d, S.activeId(d), it.id, x.sheet, x.item);
        return false;
      },
    });
    RULES.push({
      id: 'sheets.tags', title: 'Tags unique across sheets', severity: 'warning',
      description: 'Equipment and instrument tags must be unique in the whole project, not only on one sheet.',
      check(ctx, add) {
        const d = ctx.doc;
        if (!h.store(d) || S.count(d) < 2) return;
        const others = new Map();
        for (const sh of h.list(d)) {
          if (sh.active) continue;
          for (const it of sh.items || []) {
            if (!it || it.type !== 'component' || !str(it.tag).trim() || linkSpec(it)) continue;
            const k = str(it.tag).trim().toUpperCase();
            if (!others.has(k)) others.set(k, sh);
          }
        }
        for (const c of ctx.comps) {
          const t = str(c.it.tag).trim().toUpperCase();
          if (!t || linkSpec(c.it)) continue;
          const sh = others.get(t);
          if (!sh) continue;
          if (c.def && c.def.equipment) {
            add({ items: [c.it.id], severity: 'info', message: `${t} also appears on ${dwgNo(sh)} — fine if it is the same equipment shown on both sheets` });
          } else add({ items: [c.it.id], message: `Tag ${t} is also used on ${dwgNo(sh)}` });
        }
      },
    });
  }

  /* ================================================================================================================
   * AutoDraw: split a process that does not fit an A1 sheet onto several linked sheets
   * ============================================================================================================== */

  const SIZE_RANK = { A4: 0, A3: 1, A2: 2, A1: 3, A0: 4 };
  const PORT_WORDS = /^(.+?)\s+(suction|discharge|top|bottom|overhead|bottoms|outlet|inlet|side|shell|tube|jacket|reflux|feed)$/i;
  function tooBig(res) {
    if (!res || !res.ok || !res.report) return false;
    const size = str(res.report.sheet || (res.sheet && res.sheet.size));
    return (SIZE_RANK[size] !== undefined && SIZE_RANK[size] > SIZE_RANK.A1) || (res.warnings || []).some(w => /larger than an A0/i.test(w));
  }
  function refOf(spec) {
    if (isObj(spec)) return str(spec.ref || spec.tag || spec.id || spec.equipment || spec.node).trim();
    return str(spec).trim();
  }

  /** Split a topology into parts that each fit an A1 sheet. -> {parts: [{topology, layout}], crossings} | null */
  function splitTopology(topology, opts = {}) {
    const AD = PID.AutoDraw;
    if (!AD || !isObj(topology)) return null;
    const T = topology;
    const eq = (Array.isArray(T.equipment) ? T.equipment : []).filter(isObj);
    if (eq.length < 2) return null;
    const key = new Map();
    eq.forEach((e, i) => {
      for (const k of [e.ref, e.tag, e.name]) { const kk = str(k).trim().toLowerCase(); if (kk && !key.has(kk)) key.set(kk, i); }
    });
    const symOf = eq.map(e => safe(() => AD.resolveSymbol(e.kind || e.type || e.symbol), null));
    function eqIdx(spec) {
      let r = refOf(spec);
      if (!r) return -1;
      const lk = r.toLowerCase();
      if (key.has(lk)) return key.get(lk);
      let m = /^(.+?)[.:]([A-Za-z]\w*)$/.exec(r);
      if (m && key.has(m[1].toLowerCase())) return key.get(m[1].toLowerCase());
      m = PORT_WORDS.exec(r);
      if (m && key.has(m[1].toLowerCase())) return key.get(m[1].toLowerCase());
      const sym = AD.kindExact ? safe(() => AD.kindExact(r), null) : null;
      if (sym) { const j = symOf.indexOf(sym); if (j >= 0) return j; }
      return -1;
    }
    const lines = (Array.isArray(T.lines) ? T.lines : []).filter(isObj).map(L => ({ L, a: eqIdx(L.from), b: eqIdx(L.to) }));
    // flow order (Kahn; cycles broken by the listed order)
    const n = eq.length;
    const indeg = new Array(n).fill(0);
    const out = Array.from({ length: n }, () => []);
    for (const l of lines) if (l.a >= 0 && l.b >= 0 && l.a !== l.b) { out[l.a].push(l.b); indeg[l.b]++; }
    const order = [];
    const done = new Array(n).fill(false);
    while (order.length < n) {
      let pick = -1;
      for (let i = 0; i < n; i++) if (!done[i] && indeg[i] === 0) { pick = i; break; }
      if (pick < 0) for (let i = 0; i < n; i++) if (!done[i]) { pick = i; break; }
      done[pick] = true;
      order.push(pick);
      for (const j of out[pick]) indeg[j]--;
    }
    // instruments -> equipment
    const lineByNo = new Map();
    lines.forEach(l => { const no = str(l.L.lineNo).trim().toLowerCase(); if (no) lineByNo.set(no, l); });
    const insts = (Array.isArray(T.instruments) ? T.instruments : []).filter(isObj).map(I => {
      const on = I.on || I.measures || I.target;
      let e = -1;
      if (isObj(on) && (on.from || on.to)) e = eqIdx(on.from || on.to);
      else if (isObj(on) && on.line !== undefined && lines[+on.line]) e = lines[+on.line].a >= 0 ? lines[+on.line].a : lines[+on.line].b;
      else {
        e = eqIdx(on);
        if (e < 0) { const l = lineByNo.get(refOf(on).toLowerCase()); if (l) e = l.a >= 0 ? l.a : l.b; }
        if (e < 0) {
          const tagged = refOf(I.controls || I.valve).toLowerCase();
          const l = tagged && lines.find(x => (Array.isArray(x.L.inline) ? x.L.inline : []).some(v => isObj(v) && str(v.tag).toLowerCase() === tagged));
          if (l) e = l.a >= 0 ? l.a : l.b;
        }
      }
      return { I, e };
    });
    // weights
    const w = new Array(n).fill(1);
    for (const l of lines) if (l.a >= 0) w[l.a] += 0.25 * (Array.isArray(l.L.inline) ? l.L.inline.length : 0) + 0.15;
    for (const x of insts) if (x.e >= 0) w[x.e] += 0.45;
    const total = w.reduce((s, v) => s + v, 0);
    const maxParts = Math.min(opts.maxParts || 8, n);

    for (let k = Math.max(2, opts.minParts || 2); k <= maxParts; k++) {
      // contiguous chunks of the flow order with balanced weight
      const partOf = new Array(n).fill(0);
      let acc = 0, p = 0;
      const target = total / k;
      order.forEach((i, pos) => {
        const left = n - pos;
        if (p < k - 1 && acc >= target * (p + 1) - w[i] / 2 && left >= k - p - 1) p++;
        else if (p < k - 1 && left <= k - p - 1) p++;
        partOf[i] = p;
        acc += w[i];
      });
      const used = new Set(partOf);
      if (used.size < 2) continue;
      const parts = Array.from({ length: k }, () => ({ equipment: [], lines: [], instruments: [], offPage: [] }));
      eq.forEach((e, i) => parts[partOf[i]].equipment.push(e));
      const crossings = [];
      const textOf = (l, i) => str(l.L.fluid || l.L.service || l.L.lineNo || (l.b >= 0 ? eq[l.b].name || eq[l.b].service : '') || `LINE ${i + 1}`).toUpperCase();
      lines.forEach((l, i) => {
        const pa = l.a >= 0 ? partOf[l.a] : l.b >= 0 ? partOf[l.b] : 0;
        const pb = l.b >= 0 ? partOf[l.b] : pa;
        if (pa === pb) { parts[pa].lines.push(l.L); return; }
        const id = crossings.length;
        const text = textOf(l, i);
        const outId = `__sheets_x${id}_out`, inId = `__sheets_x${id}_in`;
        parts[pa].offPage.push({ id: outId, text, ref: `#SHX${id}OUT`, dir: 'out' });
        parts[pa].lines.push(Object.assign({}, l.L, { to: outId }));
        parts[pb].offPage.push({ id: inId, text, ref: `#SHX${id}IN`, dir: 'in' });
        const rest = Object.assign({}, l.L, { from: inId });
        delete rest.inline;
        parts[pb].lines.push(rest);
        crossings.push({ id, from: pa, to: pb, text, lineNo: str(l.L.lineNo).trim() });
      });
      // original off-page entries go with the part(s) that use them
      const offs = (Array.isArray(T.offPage) ? T.offPage : []).filter(isObj);
      offs.forEach(o => {
        const keys = [o.id, o.text, o.stream, o.name, o.ref].map(x => str(x).trim().toLowerCase()).filter(Boolean);
        const own = o.to || o.target || o.from || o.source;
        const where = new Set();
        if (own) { const e = eqIdx(own); where.add(e >= 0 ? partOf[e] : 0); }
        parts.forEach((pt, pi) => { if (pt.lines.some(L => keys.indexOf(refOf(L.from).toLowerCase()) >= 0 || keys.indexOf(refOf(L.to).toLowerCase()) >= 0)) where.add(pi); });
        if (!where.size) where.add(0);
        where.forEach(pi => parts[pi].offPage.push(o));
      });
      insts.forEach(x => parts[x.e >= 0 ? partOf[x.e] : 0].instruments.push(x.I));
      const title = str(T.title).trim();
      const tops = parts.map((pt, pi) => Object.assign({}, pt, { title, notes: pi === 0 && Array.isArray(T.notes) ? T.notes : [] }));
      const layouts = [];
      let ok = true;
      for (const tp of tops) {
        if (!tp.equipment.length && !tp.lines.length) { ok = false; break; }
        const r = safe(() => AD.layout(tp, Object.assign({}, opts.layoutOpts || {}, { mode: 'replace' })), null);
        if (!r || !r.ok || tooBig(r)) { ok = false; break; }
        layouts.push(r);
      }
      if (!ok) continue;
      return { parts: tops.map((tp, i) => ({ topology: tp, layout: layouts[i] })), crossings, k };
    }
    return null;
  }

  /** Make tags, loop numbers and line numbers unique across the parts (each part was numbered on its own). */
  function uniquify(partsItems, crossings) {
    const usedTags = new Set(), usedLoops = new Set(), usedNos = new Set();
    const maxFor = new Map(); // tag prefix -> highest number
    const numRe = /^(.*?)(\d+)([A-Z]?)$/i;
    const noteTag = t => { const m = numRe.exec(t); if (m) maxFor.set(m[1].toUpperCase(), Math.max(maxFor.get(m[1].toUpperCase()) || 0, +m[2])); };
    let maxLoop = 0, maxSeq = 0;
    const seqRe = /^(.*?)(\d{3,})$/;
    partsItems.forEach((items, pi) => {
      const loopMap = new Map(), noMap = new Map();
      const isInst = it => { const def = PID.Symbols.get(it.symbol); return !!(def && def.instrument); };
      const comps = items.filter(it => it.type === 'component' && !linkSpec(it));
      const loopFns = new Map(); // loop -> first letters of its instruments' functions (this part, before renumbering)
      for (const it of comps) {
        if (!isInst(it)) continue;
        const loop = str(it.props && it.props.loop).trim();
        if (!loop) continue;
        if (!loopFns.has(loop)) loopFns.set(loop, new Set());
        loopFns.get(loop).add(str(it.props && it.props.fn).trim().toUpperCase().charAt(0));
        if (pi > 0 && usedLoops.has(loop) && !loopMap.has(loop)) loopMap.set(loop, null);
      }
      // allocate new loops after the maxima of every earlier part
      loopMap.forEach((v, k) => { let x = Math.max(maxLoop + 1, (+k || 0)); while (usedLoops.has(String(x))) x++; loopMap.set(k, String(x)); usedLoops.add(String(x)); maxLoop = Math.max(maxLoop, x); });
      for (const it of comps) {
        if (isInst(it)) {
          const loop = str(it.props && it.props.loop).trim();
          if (loopMap.has(loop)) { it.props.loop = loopMap.get(loop); it.tag = PID.Model.instrumentTag ? PID.Model.instrumentTag(it.props.fn, it.props.loop) : `${str(it.props.fn)}-${it.props.loop}`; }
          continue;
        }
        let t = str(it.tag).trim().toUpperCase();
        if (!t) continue;
        let m = numRe.exec(t);
        // a control valve of a renumbered loop follows its loop (FIC-101 -> FIC-131 takes FV-101 -> FV-131)
        const pre0 = m ? m[1].replace(/-$/, '') : '';
        if (m && loopMap.has(m[2]) && /^[A-Z]V$/.test(pre0) && loopFns.get(m[2]) && loopFns.get(m[2]).has(pre0[0])) {
          t = m[1] + loopMap.get(m[2]) + m[3];
          it.tag = t;
          m = numRe.exec(t);
        }
        if (pi > 0 && usedTags.has(t) && m) {
          const pre = m[1].toUpperCase();
          let x = Math.max(maxFor.get(pre) || 0, +m[2]) + 1;
          while (usedTags.has(pre + x + m[3])) x++;
          t = pre + x + m[3];
          it.tag = t;
        }
        usedTags.add(t);
        noteTag(t);
      }
      for (const it of comps) { const t = str(it.tag).trim().toUpperCase(); if (t) { usedTags.add(t); noteTag(t); } }
      for (const it of items) if (it.type === 'component' && isInst(it)) { const l = str(it.props && it.props.loop).trim(); if (l) { usedLoops.add(l); maxLoop = Math.max(maxLoop, +l || 0); } }
      // line numbers (auto-numbered per part from 1001)
      const pipes = items.filter(it => it.type === 'pipe' && str(it.lineNo).trim());
      if (pi > 0) {
        for (const p of pipes) {
          const no = str(p.lineNo).trim().toUpperCase();
          if (!usedNos.has(no) || noMap.has(no)) continue;
          const m = seqRe.exec(no);
          if (!m) continue;
          let x = Math.max(maxSeq, +m[2]) + 1;
          while (usedNos.has((m[1] + x).toUpperCase())) x++;
          noMap.set(no, m[1] + x);
          maxSeq = Math.max(maxSeq, x);
        }
        for (const p of pipes) { const no = str(p.lineNo).trim().toUpperCase(); if (noMap.has(no)) p.lineNo = noMap.get(no); }
      }
      for (const p of pipes) { const no = str(p.lineNo).trim().toUpperCase(); usedNos.add(no); const m = seqRe.exec(no); if (m) maxSeq = Math.max(maxSeq, +m[2]); }
    });
    // both halves of a line continued on another sheet carry the same line number
    for (const c of crossings) {
      const A = partsItems[c.from], B = partsItems[c.to];
      const outC = A.find(it => it.type === 'component' && it.props && it.props.ref === `#SHX${c.id}OUT`);
      const inC = B.find(it => it.type === 'component' && it.props && it.props.ref === `#SHX${c.id}IN`);
      c.outItem = outC || null; c.inItem = inC || null;
      if (!outC || !inC) continue;
      const pa = A.find(it => it.type === 'pipe' && ((it.to && it.to.item === outC.id) || (it.from && it.from.item === outC.id)));
      const no = c.lineNo || (pa && str(pa.lineNo).trim());
      if (!no) continue;
      for (const p of B) if (p.type === 'pipe' && ((p.from && p.from.item === inC.id) || (p.to && p.to.item === inC.id))) p.lineNo = no;
    }
  }

  function wrapAutoDraw() {
    const AD = PID.AutoDraw;
    if (!AD || AD.__sheets) return;
    AD.__sheets = true;
    const apply = AD.apply;
    AD.apply = function (topology, opts) {
      opts = Object.assign({ mode: 'replace' }, opts || {});
      const d = doc();
      const appDoc = !opts.doc || opts.doc === d;
      if (!h.st.prefs.split || opts.mode === 'append' || opts.noSplit || !appDoc || !d) return apply.call(this, topology, opts);
      // small processes always fit an A1 sheet: skip the extra trial layout
      if (!isObj(topology) || !Array.isArray(topology.equipment) || topology.equipment.length < 12) return apply.call(this, topology, opts);
      const whole = safe(() => AD.layout(topology, Object.assign({}, opts, { existingDoc: null })), null);
      if (!tooBig(whole)) return apply.call(this, topology, opts);
      const split = safe(() => splitTopology(topology, { layoutOpts: opts }), null);
      if (!split) return apply.call(this, topology, Object.assign({}, opts, { noSplit: true }));
      return applySplit(d, topology, split, whole);
    };
    AD.splitTopology = splitTopology;
  }

  function applySplit(d, topology, split, whole) {
    h.settle(d);
    h.ensure(d);
    h.saveView(S.activeId(d));
    const json = h.packedJSON(d);
    const L = json.sheets.list;
    const cur = L.find(e => e.id === json.sheets.active);
    const at = L.indexOf(cur);
    const title = str(topology.title).trim();
    const items = split.parts.map(p => PID.clone(p.layout.items));
    // updates (in-place edits of existing items) do not apply in replace mode
    uniquify(items, split.crossings);
    const taken = new Set(L.map(e => str(tbOf(e.sheet).drawingNo).trim().toUpperCase()).filter(Boolean));
    const entries = split.parts.map((p, i) => {
      const patch = p.layout.sheet || {};
      let sheet;
      if (i === 0) sheet = PID.clone(cur.sheet || PID.Model.defaultSheet());
      else {
        sheet = PID.clone(cur.sheet || PID.Model.defaultSheet());
        sheet.revisions = [];
      }
      Object.assign(sheet, PID.clone(patch));
      const dims = PID.SheetSizes.dims(sheet.size, sheet.orientation || 'landscape');
      if (dims) { sheet.width = dims[0]; sheet.height = dims[1]; }
      const tb = isObj(sheet.titleBlock) ? sheet.titleBlock : (sheet.titleBlock = {});
      if (title) tb.subtitle = title.toUpperCase();
      if (i > 0) {
        const no = bump(tbOf(cur.sheet).drawingNo, taken);
        taken.add(no.toUpperCase());
        tb.drawingNo = no;
      }
      tb.sheetNo = '';
      sheet.notes = i === 0 ? (p.layout.notes || []).map(x => str(x).toUpperCase()) : [];
      return { id: i === 0 ? cur.id : PID.uid('sh'), name: i === 0 ? cur.name : uniq(L.map(e => e.name), `Sheet ${L.length + i}`), sheet, items: items[i] };
    });
    cur.sheet = entries[0].sheet;
    cur.items = entries[0].items;
    L.splice(at + 1, 0, ...entries.slice(1));
    // link the continuation connectors
    for (const c of split.crossings) {
      if (!c.outItem || !c.inItem) continue;
      const ea = entries[c.from], eb = entries[c.to];
      c.outItem.props.linkSheet = eb.id; c.outItem.props.linkItem = c.inItem.id; c.outItem.props.ref = '';
      c.inItem.props.linkSheet = ea.id; c.inItem.props.linkItem = c.outItem.id; c.inItem.props.ref = '';
    }
    h.renumberJSON(json);
    h.activate(json, cur.id);
    const label = `AI: draw ${title || 'process'} (${split.parts.length} sheets)`;
    h.loadJSON(d, json, label);
    h.afterSwitch(cur.id, { fit: true, quiet: true, reason: 'split' });
    const reps = split.parts.map(p => p.layout.report || {});
    const sum = k => reps.reduce((s, r) => s + (+r[k] || 0), 0);
    const sizes = Array.from(new Set(reps.map(r => r.sheet).filter(Boolean)));
    const warnings = [`The process was too large for one A1 sheet: it was drawn on ${split.parts.length} sheets joined by linked off-page connectors.`]
      .concat(...split.parts.map((p, i) => (p.layout.warnings || []).filter(w => !/off-page/i.test(w) || !/__sheets_x/.test(w)).map(w => `Sheet ${i + 1}: ${w}`)));
    const report = Object.assign({}, whole.report || {}, {
      equipment: sum('equipment'), lines: (whole.report && whole.report.lines) || sum('lines'), instruments: sum('instruments'), inline: sum('inline'),
      sheet: `${sizes.join('/')} × ${split.parts.length}`, sheets: split.parts.length, warnings,
    });
    report.text = `${report.equipment} equipment · ${report.lines} lines · ${report.inline} in-line items · ${report.instruments} instruments · ${split.parts.length} sheets (${sizes.join('/')})`;
    h.logActivity('ai', `AutoDraw split “${title || 'process'}” onto ${split.parts.length} linked sheets`, { sheets: split.parts.length });
    toast(`Too large for one A1 sheet — drawn on ${split.parts.length} linked sheets.`, 'success', 5000);
    return {
      ok: true, applied: true, split: true, sheets: split.parts.length, ids: (entries[0].items || []).map(i => i.id),
      items: entries[0].items, updates: [], report, errors: [], warnings, title: title || whole.title, notes: whole.notes,
    };
  }
  function bump(base, taken) {
    base = str(base).trim() || 'PID-001';
    const m = /^(.*?)(\d+)(\D*)$/.exec(base);
    if (!m) { let k = 2; while (taken.has(`${base}-${k}`.toUpperCase())) k++; return `${base}-${k}`; }
    let x = +m[2] + 1;
    const mk = v => m[1] + String(v).padStart(m[2].length, '0') + m[3];
    while (taken.has(mk(x).toUpperCase())) x++;
    return mk(x);
  }
  function uniq(names, base) {
    const set = new Set(names.map(x => str(x).toLowerCase()));
    if (!set.has(base.toLowerCase())) return base;
    for (let k = 2; ; k++) if (!set.has(`${base} (${k})`.toLowerCase())) return `${base} (${k})`;
  }

  S._define({ navigator, reports, printDialog, printAll, installLint, wrapAutoDraw, splitTopology });
  Object.assign(S, { findAll, projectData, checkSheets, printDocHTML, sheetDoc });
})(window.PID);
