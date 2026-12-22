/* P&ID Designer — tags.js: PID.Tags (tag registry of the project; ROADMAP A4)
 * - Edit ▸ Tag registry…: every tag of every sheet with its state, the naming rules, reserved and retired tags, CSV.
 * - Keeps the tags of deleted items as retired when the project asks for it (in the same undo step as the deletion).
 * - Check rules tag.format and tag.blocked. The rules themselves live in tags-lib.js (PID.TagLib).
 */
(function (PID) {
  'use strict';

  const T = PID.TagLib;
  const UI = PID.UI;
  const el = (...a) => UI.el(...a);
  const str = v => (v === null || v === undefined ? '' : String(v)).trim();
  const up = v => str(v).toUpperCase();
  const appDoc = () => PID.app && PID.app.doc;
  const rules = doc => T.normalize(doc && doc.settings && doc.settings.tags);
  const sheets = doc => (PID.Sheets && PID.Sheets.list ? PID.Sheets.list(doc) : [{ id: null, name: 'Sheet 1', active: true, items: doc.items }]);

  /** Tagged components of all sheets: [{id, tag, desc, name, inst, sheetId, sheet, active, prefix}]. */
  function used(doc) {
    const out = [];
    for (const sh of sheets(doc)) {
      for (const it of sh.items || []) {
        if (!it || it.type !== 'component' || !str(it.tag)) continue;
        const def = doc.symbolDef(it) || {};
        out.push({ id: it.id, tag: str(it.tag), desc: str(it.desc), name: str(def.name), inst: !!def.instrument, prefix: def.tagPrefix || '', sheetId: sh.id, sheet: sh.name, active: sh.active });
      }
    }
    return out;
  }

  /** The registry: used tags, then reserved and retired ones. state: used | duplicate | reserved | retired. */
  function registry(doc) {
    const r = rules(doc), list = used(doc), n = new Map();
    for (const u of list) n.set(up(u.tag), (n.get(up(u.tag)) || 0) + 1);
    const rows = list.map(u => Object.assign(u, { state: n.get(up(u.tag)) > 1 ? 'duplicate' : 'used', note: noteOf(r, u) }));
    rows.sort((a, b) => a.tag.localeCompare(b.tag, undefined, { numeric: true, sensitivity: 'base' }));
    for (const x of r.reserved) rows.push({ tag: x.from === x.to ? x.from : `${x.from} … ${x.to}`, state: 'reserved', desc: x.note, name: '', sheet: '', note: '' });
    for (const x of r.retired) rows.push({ tag: x.tag, state: 'retired', desc: x.desc, name: '', sheet: '', note: x.at ? `deleted ${new Date(x.at).toISOString().slice(0, 10)}` : '' });
    return rows;
  }
  function noteOf(r, u) {
    const b = T.blocked(r, u.tag, true);
    if (b) return b === 'retired' ? 'tag was retired' : 'tag is reserved';
    return !u.inst && u.prefix && !T.isDefault(r) && !T.matches(r, u.tag) ? 'does not follow the format' : '';
  }

  /* ---------------------------------------------- retired tags --------------------------------------------- */

  let last = new Map(); // item id -> {tag, desc, inst} at the last commit / load, all sheets
  function remember() {
    const doc = appDoc();
    last = new Map(doc && rules(doc).keepDeleted ? used(doc).map(u => [u.id, u]) : []);
  }
  /** Just before a commit: tags whose item was deleted join the retired list, inside the same undo step. */
  function retireDeleted() {
    const doc = appDoc();
    if (!doc) return;
    const r = rules(doc);
    if (!r.keepDeleted || !last.size) return;
    const ids = new Set();
    for (const sh of sheets(doc)) for (const it of sh.items || []) if (it) ids.add(it.id);
    const live = new Set(used(doc).map(u => up(u.tag)));
    const gone = Array.from(last.values()).filter(u => !ids.has(u.id) && !live.has(up(u.tag)) && !r.retired.some(x => x.tag === up(u.tag)));
    if (!gone.length) return;
    r.retired = r.retired.concat(gone.map(u => ({ tag: up(u.tag), desc: u.desc || u.name, at: Date.now(), inst: u.inst })));
    doc.setSettings({ tags: T.normalize(r) });
  }

  /* ---------------------------------------------- drawing check -------------------------------------------- */

  const RULES = [
    {
      id: 'tag.blocked', title: 'Reserved or retired tag in use', severity: 'warning',
      description: 'Tags that the tag registry (Edit ▸ Tag registry…) lists as reserved, or as belonging to a deleted item.',
      check(ctx, add) {
        const r = rules(ctx.doc);
        for (const c of ctx.comps) {
          const b = str(c.it.tag) && T.blocked(r, c.it.tag, true);
          if (b) add({ items: [c.it.id], key: up(c.it.tag), message: `Tag ${c.it.tag} is ${b === 'retired' ? 'retired: it belonged to a deleted item' : 'reserved in the tag registry'}` });
        }
      },
    },
    {
      id: 'tag.format', title: 'Tag does not follow the format', severity: 'info',
      description: 'Equipment and valve tags that do not match the project\'s tag format. Only checked when a format is set in the tag registry.',
      check(ctx, add) {
        const r = rules(ctx.doc);
        if (T.isDefault(r)) return;
        for (const c of ctx.comps) {
          if (!str(c.it.tag) || c.def.instrument || !c.def.tagPrefix || T.matches(r, c.it.tag)) continue;
          add({ items: [c.it.id], key: up(c.it.tag), message: `Tag ${c.it.tag} does not follow the format ${r.format}` });
        }
      },
    },
  ];
  function registerLint() {
    const L = PID.Lint;
    if (!L || !Array.isArray(L.RULES) || L.RULES.some(r => r.id === 'tag.blocked')) return;
    L.RULES.push(...RULES);
    const R = PID.AIReview && PID.AIReview.LINT_INFO;
    if (R) {
      Object.assign(R, {
        'tag.blocked': { cat: 'standards', sev: 'medium', why: 'Reusing a reserved or retired tag mixes up the records of two different items.', fix: 'Give the item a new tag, or release the tag in the tag registry.' },
        'tag.format': { cat: 'standards', sev: 'low', why: 'Tags outside the project format are hard to find in lists and other systems.', fix: 'Retag the item in the project format.' },
      });
    }
  }

  /* ---------------------------------------------- dialog --------------------------------------------------- */

  const csvCell = v => {
    let s = String(v === null || v === undefined ? '' : v);
    if (/^[=+@]|^-(?!\d)/.test(s)) s = "'" + s; // a spreadsheet must not run drawing text as a formula
    return `"${s.replace(/"/g, '""')}"`;
  };
  const csv = doc => [['Tag', 'State', 'Item', 'Description', 'Sheet', 'Note']].concat(registry(doc).map(r => [r.tag, r.state, r.name, r.desc, r.sheet, r.note]))
    .map(r => r.map(csvCell).join(',')).join('\r\n');

  function open() {
    const doc = appDoc();
    if (!doc) return;
    let dlg = null;
    const r0 = rules(doc);
    let retired = r0.retired.slice();
    const input = (k, v, label, ph) => el('input', { class: 'input input-sm mono', type: 'text', value: v, placeholder: ph || '', 'data-field': k, 'aria-label': label });
    const field = (label, c) => el('label', { class: 'spec-field' }, el('span', null, label), c);
    const format = input('format', r0.format, 'Tag format', T.DEFAULT_FORMAT);
    const area = input('area', r0.area, 'Area code', 'e.g. 10');
    const digits = input('digits', r0.digits || '', 'Least digits', 'no padding');
    const keep = el('input', { type: 'checkbox', 'data-field': 'keepDeleted', checked: r0.keepDeleted || null });
    const reserved = el('textarea', { class: 'input input-sm mono', rows: 3, 'data-field': 'reserved', 'aria-label': 'Reserved tags', placeholder: 'P-110..P-119  future pumps\nLOOP-200..LOOP-299  package unit' });
    reserved.value = T.reservedText(r0);
    const example = el('div', { class: 'dim', 'data-example': '' });
    const err = el('div', { class: 'spec-err', role: 'alert' });
    const search = input('search', '', 'Search tags', 'Search tag, item, description, sheet…');
    const body = el('tbody');
    const count = el('div', { class: 'dim', 'data-count': '' });

    /** Rules from the form, or null with the reason shown. */
    function read() {
      const res = T.parseReserved(reserved.value);
      const d = str(digits.value);
      const raw = { format: str(format.value) || T.DEFAULT_FORMAT, area: str(area.value), digits: d, keepDeleted: keep.checked, reserved: res.reserved, retired };
      err.textContent = res.error || T.formatError(raw) || (d && !/^[1-8]$/.test(d) ? 'Least digits must be 1 to 8, or empty.' : '');
      example.textContent = err.textContent ? '' : `Next pump: ${T.nextTag(raw, 'P', used(doc).map(u => u.tag), doc.settings.tagStart)}`;
      return err.textContent ? null : T.normalize(raw);
    }
    function render() {
      const q = up(search.value);
      const rows = registry(doc).filter(r => r.state !== 'retired' || retired.some(x => x.tag === r.tag));
      const shown = rows.filter(r => !q || up([r.tag, r.state, r.name, r.desc, r.sheet, r.note].join(' ')).includes(q));
      count.textContent = `${shown.length} of ${rows.length} tags`;
      body.replaceChildren(...shown.map(r => {
        let act = null;
        if (r.id) {
          act = el('button', { type: 'button', class: 'btn btn-sm', 'aria-label': `Show ${r.tag}` }, 'Show');
          act.addEventListener('click', () => { dlg.close(); show(r); });
        } else if (r.state === 'retired') {
          act = el('button', { type: 'button', class: 'btn btn-sm', 'aria-label': `Release ${r.tag}`, title: 'Allow this tag to be used again (when you save)' }, 'Release');
          act.addEventListener('click', () => { retired = retired.filter(x => x.tag !== r.tag); read(); render(); });
        }
        return el('tr', { 'data-tag': r.tag, 'data-state': r.state }, el('td', { class: 'mono' }, r.tag),
          el('td', { class: r.state === 'duplicate' ? 'spec-err' : '' }, r.state), el('td', null, [r.name, r.desc].filter(Boolean).join(' — ')),
          el('td', null, r.sheet), el('td', { class: 'spec-warn' }, r.note), el('td', null, act));
      }));
    }
    for (const c of [format, area, digits, reserved]) c.addEventListener('input', read);
    search.addEventListener('input', render);
    read();
    render();
    dlg = UI.modal({
      title: 'Tag registry', width: 820, className: 'tags-modal',
      body: [
        el('div', { class: 'tags-rules' }, field('Format: {area} {type} {seq} {suffix}', format), field('Area code', area), field('Least digits', digits)),
        example,
        field('Reserved: automatic numbering skips these (a tag or range per line, then a note; LOOP-… for instrument loops)', reserved),
        el('label', { class: 'tags-keep' }, keep, ' Never reuse the tags of deleted items'),
        err,
        el('div', { class: 'tags-bar' }, search, count),
        el('div', { class: 'tags-list' }, el('table', { class: 'tags-table' },
          el('thead', null, el('tr', null, ...['Tag', 'State', 'Item', 'Sheet', 'Note', ''].map(h => el('th', { scope: 'col' }, h)))), body)),
        el('p', { class: 'form-note' }, 'The format is used for new equipment and valve tags; existing tags do not change. Instrument tags stay function letters + loop number.'),
      ],
      buttons: [
        { label: 'Export CSV', left: true, onClick: () => { UI.download(`${str(doc.sheet && doc.sheet.title) || 'project'}-tags.csv`.replace(/[\\/:*?"<>|]+/g, '_'), '\ufeff' + csv(doc), 'text/csv'); return false; } },
        { label: 'Cancel' },
        { label: 'Save', primary: true, onClick: () => {
          const r = read();
          if (!r) return false;
          doc.setSettings({ tags: r });
          doc.commit('Tag rules');
          return true;
        } },
      ],
    });
  }
  function show(r) {
    if (!r.active && r.sheetId && PID.Sheets) PID.Sheets.switchTo(r.sheetId);
    PID.Editor.select([r.id]);
    if (PID.Commands.get('view.zoomSelection')) PID.Commands.run('view.zoomSelection');
  }

  function init() {
    registerLint();
    PID.Commands.register('edit.tagRegistry', { label: 'Tag registry…', icon: 'tag', group: 'edit', enabled: () => !!appDoc(), run: () => open() });
    PID.bus.on('doc:precommit', retireDeleted);
    PID.bus.on('doc:commit', remember);
    PID.bus.on('doc:loaded', remember);
    remember();
  }

  PID.Tags = { init, open, registry, rules, used, csv, RULES };
})(window.PID);
