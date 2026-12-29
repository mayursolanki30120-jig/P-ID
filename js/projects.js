/* P&ID Designer — projects.js
 * Project lifecycle (create / open / rename / duplicate / delete / import / export), the project manager dialog,
 * the "New project" form and the inline-editable project title in the top bar. See ARCHITECTURE.md §8.
 *
 * The application document (PID.app.doc) is never replaced: opening a project calls doc.load(record.doc, 'open').
 * PID.app.project holds the open project's record without its doc. Multiple tabs: writes are last-write-wins per
 * field (Store.updateProject merges), and a tab is told when another tab changes or deletes its open project.
 */
(function (PID) {
  'use strict';

  const UI = PID.UI;
  const el = UI.el;
  const TAB_KEY = 'pid.tabProject';
  const SORTS = [['recent', 'Last modified'], ['name', 'Name'], ['created', 'Date created']];

  const state = {
    inited: false,
    opening: null,
    manager: null,        // {modal, refresh}
    titleEdit: null,      // {input, finish} while the project name is edited in the top bar
    remoteNoticeAt: 0,
  };

  /* ================================================================================================================
   * Helpers
   * ============================================================================================================== */

  const current = () => (PID.app && PID.app.project) || null;
  const pad2 = n => String(n).padStart(2, '0');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const H = () => PID.History || null;
  /** Timestamps follow the store's clock (History injects one in tests). */
  const now = () => (PID.Store && typeof PID.Store.now === 'function' ? PID.Store.now() : Date.now());
  function toast(msg, type, opts) { try { return UI.toast(msg, Object.assign({ type }, opts || {})); } catch (e) { return null; } }
  function exactTime(ts) { if (!ts) return ''; const d = new Date(ts); return `${PID.fmtDate(ts)}:${pad2(d.getSeconds())}`; }
  /** Relative time measured against the store's clock. */
  const relative = ts => (ts ? PID.fmtRelative(ts + (Date.now() - now())) : '');
  function relTime(ts) {
    return el('time', { class: 'reltime', 'data-ts': String(ts || ''), datetime: ts ? new Date(ts).toISOString() : null, title: exactTime(ts) }, relative(ts));
  }
  function slug(s) { return String(s || 'project').trim().replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_').slice(0, 60) || 'project'; }
  function svgIcon(name, size) {
    const t = document.createElement('template');
    t.innerHTML = UI.icon(name, size);
    return t.content.firstChild;
  }
  const emptyPaper = name => el('div', { class: 'hx-paper' }, el('div', { class: 'hx-paper-empty', html: UI.icon(name || 'image', 20) }));
  /** Stored thumbnail on "white paper on grey" (History renders it; a placeholder without History). */
  function thumbEl(thumb, alt) {
    if (H() && H().thumbEl) return H().thumbEl(thumb, '', alt || '');
    return emptyPaper('image');
  }
  /** Live preview of a document JSON (template cards). */
  function previewEl(docJSON, alt) {
    if (docJSON && H() && H().docPreviewEl) return H().docPreviewEl(docJSON, '', alt || '');
    return emptyPaper('file');
  }
  async function makeThumb(docJSON) {
    try { return H() && H().makeThumb ? await H().makeThumb(docJSON) : ''; } catch (e) { return ''; }
  }
  function logActivity(projectId, kind, text, data) {
    if (!projectId) return Promise.resolve(null);
    return PID.Store.addActivity(projectId, kind, text, data);
  }
  function setTabProject(id) {
    try { if (id) sessionStorage.setItem(TAB_KEY, id); else sessionStorage.removeItem(TAB_KEY); } catch (e) { /* ignore */ }
  }
  function getTabProject() { try { return sessionStorage.getItem(TAB_KEY); } catch (e) { return null; } }

  function samples() {
    try { return PID.Samples && typeof PID.Samples.list === 'function' ? (PID.Samples.list() || []).filter(s => s && s.id && typeof s.build === 'function') : []; } catch (e) { return []; }
  }
  function buildSample(id) {
    const s = samples().find(x => x.id === id);
    if (!s) return null;
    try { return { sample: s, doc: s.build() }; } catch (e) { console.warn('[PID.Projects] sample build failed:', e); return null; }
  }

  /** 'Untitled project', 'Untitled project 2', … not used by any project. */
  async function uniqueName(base) {
    base = String(base || 'Untitled project').trim() || 'Untitled project';
    const names = new Set((await PID.Store.listProjects()).map(p => String(p.name).toLowerCase()));
    if (!names.has(base.toLowerCase())) return base;
    const m = /^(.*?)(?:\s+(\d+))?$/.exec(base);
    const stem = m[1];
    let n = m[2] ? parseInt(m[2], 10) + 1 : 2;
    while (names.has(`${stem} ${n}`.toLowerCase())) n++;
    return `${stem} ${n}`;
  }

  function sizeOptions() {
    return Object.keys(PID.SheetSizes).map(k => {
      const [w, h] = PID.SheetSizes[k];
      const dims = /^ANSI/.test(k) ? `${PID.fmt(w / 96, 1)} × ${PID.fmt(h / 96, 1)} in` : `${Math.round(w / PID.MM)} × ${Math.round(h / PID.MM)} mm`;
      return [k, `${k}  (${dims})`];
    });
  }

  /* ================================================================================================================
   * Lifecycle
   * ============================================================================================================== */

  function setCurrent(rec) {
    if (!rec) { PID.app.project = null; renderTitle(); updateDocTitle(); return; }
    const p = Object.assign({}, rec);
    delete p.doc; delete p.share; // js/share.js keeps that one
    PID.app.project = p;
    renderTitle();
    updateDocTitle();
  }

  function updateDocTitle() {
    const p = current();
    document.title = p ? `${p.name} — P&ID Designer` : 'P&ID Designer';
  }

  const DAMAGED = 'Damaged drawing, as found';

  /** The stored drawing of a project is damaged (found = Model.inspect). What was found is kept as a version. The project
   *  then gets its last version without damage or, when only single items cannot be read, the drawing without those.
   *  -> {rec, text} | null: nothing to open, and what is stored stays as it is. */
  async function rescue(id, rec, found) {
    const what = found.problems.join('; '), S = PID.Store;
    let good = null;
    if (found.broken || found.lost > found.items) {
      for (const v of await S.listVersions(id)) {
        // eslint-disable-next-line no-await-in-loop
        const full = v.damaged ? null : await S.getVersion(v.id);
        if (full && PID.Model.inspect(full.doc, v.stats && v.stats.items).ok) { good = full; break; }
      }
    }
    const tb = good && good.doc.sheet.titleBlock, name = (rec && rec.name) || (tb && tb.project) || 'Recovered project';
    const failed = why => {
      toast(`"${name}" cannot be opened: ${what}. ${why}`, 'error', { timeout: 0, action: rec && rec.doc ? { label: 'Save as file', onClick: () => exportProject(id) } : undefined });
      return null;
    };
    if (!good && !found.items) return failed('It has no saved version without damage either. What is stored was not changed.');
    if (rec && rec.doc) {
      const kept = await S.putVersion({ projectId: id, name: DAMAGED, note: `Found on ${PID.fmtDate(now())}: ${what}.`, damaged: true, createdAt: now(), doc: rec.doc });
      if (!kept) return failed('There is no room to keep what was found, so nothing was changed. Delete old projects or versions, then open it again.');
    }
    const next = Object.assign({ name, description: '', createdAt: good ? good.createdAt : now(), thumb: '' }, rec, { id, updatedAt: now(), doc: good ? good.doc : PID.Model.migrate(rec.doc) });
    if (good) next.thumb = good.thumb || '';
    // a file in a shared folder must not take what is missing here for deleted (js/share.js)
    if (next.share) next.share = Object.assign({}, next.share, { seen: (good && good.seen) || {}, file: [] });
    if (!(await S.replaceProject(next))) return null;
    const kept = rec && rec.doc ? ` What was found is kept as the version "${DAMAGED}".` : '';
    const text = good ? `The drawing of "${name}" was damaged: ${what}. Its last version without damage is open instead: "${good.name}" of ${PID.fmtDate(good.createdAt)}.${kept}`
      : found.broken ? `The drawing of "${name}" was damaged: ${what}. It has no saved version without damage, so what can be read is open.${kept}`
      : `${plural(found.lost, 'item')} of "${name}" could not be read and ${found.lost === 1 ? 'was' : 'were'} left out.${kept}`;
    logActivity(id, 'restore', good ? `Recovered from version "${good.name}" (${what})` : `Opened without what cannot be read (${what})`);
    return { rec: next, text };
  }

  /** Open a project by id. opts: {baseLabel, log=true, quiet, force}. Resolves PID.app.project or null (the project that
   *  was open stays open then). */
  async function open(id, opts = {}) {
    if (!id) return null;
    while (state.opening) { try { await state.opening; } catch (e) { /* ignore */ } }
    const run = (async () => {
      const cur = current();
      if (cur && cur.id === id && !opts.force) return cur;
      let rec = await PID.Store.getProject(id), rescued = null;
      for (let i = 0; !rec && i < 3; i++) { // it is damaged only if it still cannot be read after a while
        /* eslint-disable no-await-in-loop */
        if ((await PID.Store.projectState(id)) === 'missing') { if (!opts.quiet) toast('That project could not be found. It may have been deleted in another tab.', 'error'); return null; }
        await new Promise(r => setTimeout(r, 500));
        rec = await PID.Store.getProject(id);
        /* eslint-enable no-await-in-loop */
      }
      const items = (rec && rec.stats && rec.stats.items) || 0;
      if (rec && !rec.doc && !items) rec.doc = PID.Model.defaultDoc(); // made without a drawing
      const found = rec ? PID.Model.inspect(rec.doc, items) : { ok: false, broken: true, items: 0, lost: 0, problems: ['this browser cannot read it any more'] };
      if (!found.ok) {
        rescued = await rescue(id, rec, found);
        if (!rescued) return null;
        rec = rescued.rec;
      }
      if (cur && cur.id === id) { if (H() && H().discard) H().discard(); } else { // save the project we are leaving
        if (H() && H().flush) await H().flush();
        if (PID.FileLink && !(await PID.FileLink.finish())) toast(`The last changes of "${cur.name}" are not in its file yet. They are saved in this browser and get there when the project is open again.`, 'warn', { timeout: 9000 });
      }
      if (H() && H().setBaseLabel) H().setBaseLabel(rescued ? 'Recovered drawing' : opts.baseLabel || 'Opened project');
      setCurrent(rec);
      try {
        PID.app.doc.load(rec.doc, 'open');
      } catch (e) { // the drawing before it is still there: back to its project, or it would be saved into this one
        console.error('[PID.Projects] could not load project document:', e);
        setCurrent(cur);
        if (H() && H().setBaseLabel) H().setBaseLabel(null);
        toast(`"${rec.name}" could not be opened. Nothing was changed.`, 'error', { timeout: 0 });
        return null;
      }
      if (PID.Share) PID.Share.open(rec);
      setTabProject(rec.id);
      PID.Store.setMeta('lastProjectId', rec.id);
      if (opts.log !== false) logActivity(rec.id, 'open', 'Opened project');
      PID.bus.emit('project:opened', current());
      if (rescued) toast(rescued.text, 'warn', { timeout: 0, action: { label: 'Versions', onClick: () => PID.bus.emit('panel:show', 'versions') } });
      return current();
    })();
    state.opening = run;
    try { return await run; } finally { if (state.opening === run) state.opening = null; }
  }

  /** Create a project. opts: {name, description, size, orientation, template ('blank' | sample id), doc (import),
   *  open=true, activity: {kind, text}}. Resolves the stored record (without doc) or null. */
  async function create(opts = {}) {
    let json = null, templateName = '';
    if (opts.doc) json = PID.clone(opts.doc);
    else if (opts.template && opts.template !== 'blank') {
      const b = buildSample(opts.template);
      if (b) { json = b.doc; templateName = b.sample.name || opts.template; }
    }
    const fromImport = !!opts.doc;
    if (!json) {
      json = PID.Model.defaultDoc();
      const t = PID.TitleBlocks && (await PID.TitleBlocks.defaultTemplate()); // the company's title block, when one is chosen
      if (t) json.sheet.tbTemplate = t;
    }
    const name = String(opts.name || '').trim() || await uniqueName(templateName || 'Untitled project');
    const d = new PID.Doc(json, { silent: true });
    const patch = {};
    if (opts.size) patch.size = opts.size;
    if (opts.orientation) patch.orientation = opts.orientation;
    if (!fromImport) {
      // a template that fills in its own project name keeps it (samples); blank drawings get the project name
      const tplProject = templateName && d.sheet && d.sheet.titleBlock && String(d.sheet.titleBlock.project || '').trim();
      patch.titleBlock = tplProject ? { date: PID.fmtDay() } : { project: name, date: PID.fmtDay() };
    }
    if (Object.keys(patch).length) d.setSheet(patch);
    const docJSON = d.toJSON();
    const t = now();
    docJSON.meta = Object.assign({}, docJSON.meta, { createdAt: fromImport && docJSON.meta && docJSON.meta.createdAt ? docJSON.meta.createdAt : t });
    const rec = { id: PID.uid('prj'), name, description: String(opts.description || '').trim(), createdAt: t, updatedAt: t, thumb: '', doc: docJSON };
    rec.thumb = await makeThumb(docJSON);
    const saved = await PID.Store.putProject(rec);
    if (!saved) { toast('The project could not be created (storage error).', 'error'); return null; }
    const act = opts.activity || { kind: 'create', text: templateName ? `Created project from template "${templateName}"` : 'Created project' };
    await logActivity(rec.id, act.kind, act.text, { template: opts.template || (fromImport ? 'import' : 'blank') });
    if (opts.open !== false) await open(rec.id, { baseLabel: fromImport ? 'Imported project' : 'New project', log: false });
    return saved;
  }

  /** Rename a project (current one by default). Without `name` the inline title editor (or a prompt) opens. */
  async function rename(id, name) {
    id = id || (current() && current().id);
    if (!id) return null;
    if (name === undefined || name === null) {
      if (current() && current().id === id && canEditTitleInline()) { startTitleEdit(); return null; }
      const list = await PID.Store.listProjects();
      const p = list.find(x => x.id === id);
      if (!p) return null;
      const v = await UI.prompt('Project name', p.name, { title: 'Rename project', okLabel: 'Rename', required: true });
      if (v === null) return null;
      name = v;
    }
    name = String(name).trim().slice(0, 160);
    const rec = await PID.Store.getProject(id);
    if (!rec || !name || name === rec.name) return rec ? Object.assign({}, rec, { doc: undefined }) : null;
    const isCur = current() && current().id === id;
    const patch = { name, updatedAt: now() };
    // keep the title block in step when it still showed the old project name
    if (!isCur && rec.doc && rec.doc.sheet && rec.doc.sheet.titleBlock && rec.doc.sheet.titleBlock.project === rec.name) {
      const doc = PID.clone(rec.doc);
      doc.sheet.titleBlock.project = name;
      patch.doc = doc;
    }
    const out = await PID.Store.updateProject(id, patch);
    if (!out) return null;
    logActivity(id, 'rename', `Renamed project "${rec.name}" → "${name}"`, { from: rec.name, to: name });
    if (isCur) {
      PID.app.project.name = name;
      PID.app.project.updatedAt = out.updatedAt;
      const doc = PID.app.doc;
      if (doc && doc.sheet.titleBlock && doc.sheet.titleBlock.project === rec.name) {
        const apply = () => { doc.setSheet({ titleBlock: { project: name } }); doc.commit(`Rename project to "${name}"`); };
        if (H() && H().withoutActivity) H().withoutActivity(apply); else apply();
      }
      renderTitle();
      updateDocTitle();
      PID.bus.emit('project:renamed', current());
    } else {
      PID.bus.emit('project:renamed', out);
    }
    return out;
  }

  /** Duplicate a project (current one by default). opts.open opens the copy. Resolves the copy (no doc). */
  async function duplicate(id, opts = {}) {
    id = id || (current() && current().id);
    if (!id) return null;
    if (current() && current().id === id && H() && H().flush) await H().flush();
    const rec = await PID.Store.getProject(id);
    if (!rec) { toast('That project could not be found.', 'error'); return null; }
    const name = await uniqueName(`${rec.name} (copy)`);
    const t = now();
    const copy = { id: PID.uid('prj'), name, description: rec.description || '', createdAt: t, updatedAt: t, thumb: rec.thumb || '', doc: PID.clone(rec.doc) };
    const saved = await PID.Store.putProject(copy);
    if (!saved) return null;
    await logActivity(copy.id, 'create', `Duplicated from "${rec.name}"`, { sourceId: rec.id });
    if (opts.open) {
      await open(copy.id, { baseLabel: 'Duplicated project', log: false });
      toast(`Now editing the copy "${name}"`, 'success');
    } else if (!opts.quiet) toast(`Created "${name}"`, 'success');
    return saved;
  }

  /** Delete a project with its versions and activity (asks first unless opts.confirm === false). When it is the
   *  open project, the most recent other project is opened (or a new one created). */
  async function remove(id, opts = {}) {
    if (!id) return false;
    const rec = (await PID.Store.listProjects()).find(p => p.id === id);
    if (!rec) return false;
    if (opts.confirm !== false) {
      if (current() && current().id === id) { if (H() && H().flush) await H().flush(); if (PID.FileLink) await PID.FileLink.finish(); } // the last changes belong into its file
      const versions = await PID.Store.listVersions(id), link = PID.FileLink ? await PID.FileLink.linkOf(id) : null, late = link && PID.Share && !(await PID.Share.inFile(id));
      const msg = el('div', { class: 'stack' },
        el('div', { class: 'dialog-message' }, `Delete "${rec.name}"?`),
        el('div', { class: 'dialog-message dim' }, `The drawing, ${plural(versions.length, 'saved version')} and the activity log are removed permanently. ${late ? `Its file "${link.name}" stays where it is and can be opened again, but it does not have your last changes: open the project and reconnect the file first, or export the project.` : link ? `Its file "${link.name}" stays where it is and can be opened again.` : 'Export the project as JSON first if you may need it again.'}`));
      const ok = await UI.confirm(msg, { title: 'Delete project', okLabel: 'Delete project', danger: true });
      if (!ok) return false;
    }
    const isCur = current() && current().id === id;
    if (isCur && H() && H().flush) await H().flush();
    const done = await PID.Store.deleteProject(id);
    if (!done) return false;
    PID.bus.emit('project:deleted', { id });
    if (getTabProject() === id) setTabProject(null);
    if ((await PID.Store.getMeta('lastProjectId')) === id) await PID.Store.setMeta('lastProjectId', null);
    if (isCur) {
      setCurrent(null); // no autosave into the deleted project
      const others = await PID.Store.listProjects();
      if (others.length) await open(others[0].id);
      else await create({ name: 'Untitled project' });
    }
    if (!opts.quiet) toast(`Deleted "${rec.name}"`, 'success');
    return true;
  }

  /** Export a project as JSON (export.js handles it when present). */
  async function exportProject(id) {
    id = id || (current() && current().id);
    if (!id) return false;
    if (current() && current().id === id && H() && H().flush) await H().flush();
    if (PID.Commands.has('file.exportJSON') && PID.Commands.run('file.exportJSON', { projectId: id })) return true;
    const rec = await PID.Store.getProject(id);
    if (!rec) return false;
    const payload = {
      format: 'pid-designer', kind: 'project', app: PID.version, exportedAt: new Date().toISOString(),
      project: { id: rec.id, name: rec.name, description: rec.description || '', createdAt: rec.createdAt, updatedAt: rec.updatedAt },
      doc: rec.doc,
    };
    UI.download(`${slug(rec.name)}.json`, JSON.stringify(payload, null, 2), 'application/json');
    logActivity(id, 'export', 'Exported project (JSON)');
    return true;
  }

  /** Import a project from a JSON file (export.js handles it when present). */
  async function importProject() {
    if (PID.Commands.has('file.importJSON') && PID.Commands.run('file.importJSON')) return true;
    const file = await UI.pickFile('.json,application/json');
    if (!file) return false;
    let data;
    try { data = JSON.parse(await UI.readText(file)); } catch (e) { toast('This file is not valid JSON.', 'error'); return false; }
    const docJSON = data && Array.isArray(data.items) ? data : (data && data.doc && Array.isArray(data.doc.items) ? data.doc : null);
    if (!docJSON) { toast('This file does not contain a P&ID drawing.', 'error'); return false; }
    const meta = data.project || {};
    const name = await uniqueName(meta.name || String(file.name || 'Imported project').replace(/\.json$/i, ''));
    const rec = await create({
      name, description: meta.description || '', doc: docJSON,
      activity: { kind: 'import', text: `Imported from "${file.name}"` },
    });
    if (rec) toast(`Imported "${rec.name}"`, 'success');
    return !!rec;
  }

  /** Open the project this tab had, else the last one, else the most recent, else create one from a sample. */
  async function openInitial() {
    let hashId = null;
    try {
      const m = /(?:^#|&)project=([^&]+)/.exec(location.hash || '');
      if (m) {
        hashId = decodeURIComponent(m[1]);
        history.replaceState(null, '', location.pathname + location.search);
      }
    } catch (e) { /* ignore */ }
    const candidates = [hashId, getTabProject(), await PID.Store.getMeta('lastProjectId')].filter(Boolean);
    const tried = new Set();
    for (const id of candidates.concat((await PID.Store.listProjects()).map(p => p.id))) {
      if (tried.has(id)) continue;
      tried.add(id);
      const p = await open(id, { quiet: true, force: true });
      if (p) return p;
    }
    const sample = samples().find(s => s.id === 'bioreactor');
    const rec = sample
      ? await create({ name: sample.name || 'Bioreactor', description: sample.description || '', template: 'bioreactor' })
      : await create({ name: 'Untitled project' });
    if (!rec) {
      // storage refused the write: keep working on an unsaved in-memory project
      setCurrent({ id: PID.uid('prj'), name: 'Untitled project', description: '', createdAt: now(), updatedAt: now(), thumb: '' });
      if (PID.Share) PID.Share.open(current());
      PID.bus.emit('project:opened', current());
    }
    return current();
  }

  /* ================================================================================================================
   * Project title (#project-title)
   * ============================================================================================================== */

  const titleHost = () => document.getElementById('project-title');
  /** True while a title edit is in progress (an input that was replaced by someone else does not count). */
  function editingTitle() {
    const t = state.titleEdit;
    if (t && !t.input.isConnected) state.titleEdit = null;
    return !!state.titleEdit;
  }
  /** The app shell (app.js) renders its own project title and marks the element with data-key; Projects then only
   *  provides the inline rename editor. Without the shell Projects renders the title itself. */
  const shellOwnsTitle = host => !!(host && host.dataset && host.dataset.key);

  function renderTitle() {
    const host = titleHost();
    if (!host || editingTitle() || shellOwnsTitle(host)) return;
    host.textContent = '';
    host.classList.add('pt');
    host.removeAttribute('title');
    const p = current();
    if (!p) { host.appendChild(el('span', { class: 'pt-empty' }, 'No project open')); return; }
    host.appendChild(el('button', {
      type: 'button', class: 'pt-btn', title: `${p.name}${p.description ? '\n' + p.description : ''}\nClick to rename`, 'aria-label': `Project ${p.name}. Click to rename`,
      onClick: () => startTitleEdit(),
    }, el('span', { class: 'pt-name' }, p.name), el('span', { class: 'pt-edit', html: UI.icon('edit', 12) })));
  }

  /** The title can be edited in place when it is visible and no dialog covers it. */
  function canEditTitleInline() {
    const host = titleHost();
    return !!(host && host.offsetParent !== null && host.getClientRects().length && !(UI.isModalOpen && UI.isModalOpen()));
  }

  /** Edit the project name in the top bar: Enter or leaving the field renames, Escape cancels. */
  function startTitleEdit() {
    const host = titleHost();
    const p = current();
    if (!host || !p) return;
    if (editingTitle()) { state.titleEdit.input.focus(); return; }
    const was = p.name; // p itself gets the new name when somebody else renames the project meanwhile
    const before = Array.from(host.childNodes); // the shell's (or our own) title markup, put back afterwards
    const input = el('input', {
      type: 'text', class: 'input input-sm pt-input', value: p.name, maxlength: '160', spellcheck: 'false',
      'aria-label': 'Project name', title: 'Enter to rename, Esc to cancel',
    });
    const fit = () => { input.style.width = `${PID.clamp(PID.textWidth(input.value || ' ', 13) + 34, 160, 440)}px`; };
    let done = false;
    const finish = commit => {
      if (done) return;
      done = true;
      state.titleEdit = null;
      const v = input.value.trim();
      host.classList.remove('pt-editing');
      if (input.isConnected) {
        input.remove();
        if (shellOwnsTitle(host)) before.forEach(n => host.appendChild(n));
        else renderTitle();
      }
      if (commit && v && v !== was && current() && current().id === p.id) rename(p.id, v);
    };
    input.addEventListener('input', fit);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      e.stopPropagation(); // typing here must not trigger editor shortcuts
    });
    input.addEventListener('blur', () => finish(true));
    state.titleEdit = { input, finish };
    host.textContent = '';
    host.classList.add('pt-editing');
    host.appendChild(input);
    fit();
    input.focus();
    input.select();
  }

  /* ================================================================================================================
   * Project manager dialog
   * ============================================================================================================== */

  function showManager(opts = {}) {
    if (state.manager) { state.manager.refresh(); return state.manager.modal; }
    let sort = 'recent';
    try { sort = localStorage.getItem('pid.ui.projects.sort') || 'recent'; } catch (e) { /* ignore */ }
    if (!SORTS.some(s => s[0] === sort)) sort = 'recent';
    let query = '';
    let projects = [];
    let selected = current() ? current().id : null;

    const search = el('input', { type: 'search', class: 'input', placeholder: 'Search projects', 'aria-label': 'Search projects', spellcheck: 'false' });
    const sortSel = el('select', { class: 'select pm-sort', 'aria-label': 'Sort projects' }, SORTS.map(([v, l]) => el('option', { value: v, selected: v === sort }, l)));
    const grid = el('div', { class: 'pm-grid', role: 'list', 'aria-label': 'Projects' }), folder = el('div', { class: 'pm-folder' });
    const info = el('span', { class: 'pm-info' }, '');
    const toolbar = el('div', { class: 'pm-toolbar' },
      el('div', { class: 'input-affix pm-search' }, svgIcon('search', 14), search),
      sortSel,
      el('span', { class: 'spacer' }),
      PID.Folder ? el('button', { type: 'button', class: 'btn', title: 'Keep all projects in a folder that other computers can reach', onClick: () => { modal.close(); PID.Folder.show(); } }, el('span', { class: 'btn-icon', html: UI.icon('folder', 14) }), 'Folder…') : null,
      el('button', { type: 'button', class: 'btn', onClick: async () => { modal.close(); await importProject(); } }, el('span', { class: 'btn-icon', html: UI.icon('upload', 14) }), 'Import…'),
      el('button', { type: 'button', class: 'btn btn-primary', onClick: () => showNewDialog() }, el('span', { class: 'btn-icon', html: UI.icon('file-plus', 14) }), 'New project'));
    const body = el('div', { class: 'pm' }, opts.message ? el('div', { class: 'pm-message dialog-message dim' }, opts.message) : null, toolbar, folder, grid);

    const modal = UI.modal({
      title: 'Projects', body, width: 980, className: 'pm-modal',
      buttons: [{ label: 'Close' }],
      onClose: () => { offs.forEach(f => f()); state.manager = null; },
    });
    const foot = modal.el.querySelector('.modal-foot');
    if (foot) foot.insertBefore(info, foot.firstChild);

    const visible = () => {
      const q = query.toLowerCase();
      const list = projects.filter(p => !q || String(p.name).toLowerCase().includes(q) || String(p.description || '').toLowerCase().includes(q));
      if (sort === 'name') list.sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' }));
      else if (sort === 'created') list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      else list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return list;
    };

    const openFromManager = async id => {
      modal.close();
      await open(id);
    };

    const card = p => {
      const isCur = !!(current() && current().id === p.id);
      const st = p.stats || {};
      const act = (iconName, label, fn, cls) => p.unreadable && iconName !== 'trash' ? null : el('button', {
        type: 'button', class: ['icon-btn', 'sm', cls || ''], 'aria-label': label, 'data-tip': label, 'data-tip-pos': 'top', html: UI.icon(iconName, 15),
        onClick: e => { e.stopPropagation(); fn(); },
      });
      const c = el('div', {
        class: ['pm-card', isCur ? 'current' : '', selected === p.id ? 'selected' : ''], role: 'listitem', tabindex: '0',
        dataset: { id: p.id }, 'aria-label': `${p.name}${isCur ? ' (open)' : ''}`,
        onClick: () => { selected = p.id; grid.querySelectorAll('.pm-card.selected').forEach(x => x.classList.remove('selected')); c.classList.add('selected'); },
        onDblclick: () => openFromManager(p.id),
        onKeydown: e => {
          if (e.target !== c) return;
          if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); openFromManager(p.id); }
          else if (e.key === 'Delete') { e.preventDefault(); e.stopPropagation(); remove(p.id).then(refresh); }
          else if (e.key === 'F2') { e.preventDefault(); e.stopPropagation(); renameFromManager(p); }
        },
      },
      el('div', { class: 'pm-thumb', title: 'Double-click to open' }, thumbEl(p.thumb, p.name), isCur ? el('span', { class: 'pm-open-flag' }, 'Open') : null),
      el('div', { class: 'pm-card-body' },
        el('div', { class: 'pm-name', title: p.name }, p.name),
        p.unreadable ? el('div', { class: 'pm-desc' }, 'It is damaged. Open it to get its last saved version back.') : [
          el('div', { class: 'pm-desc', title: p.description || '' }, p.description || el('span', { class: 'faint' }, 'No description')),
          el('div', { class: 'pm-meta' }, el('span', { html: UI.icon('clock', 12) }), 'Updated ', relTime(p.updatedAt)),
          el('div', { class: 'pm-meta faint' }, `Created ${PID.fmtDay(p.createdAt)} · ${plural(st.components || 0, 'component')}`)]),
      el('div', { class: 'pm-card-foot' },
        el('button', { type: 'button', class: ['btn', 'btn-sm', isCur ? '' : 'btn-primary'], onClick: e => { e.stopPropagation(); openFromManager(p.id); } }, isCur ? 'Continue' : 'Open'),
        el('span', { class: 'spacer' }),
        act('edit', 'Rename', () => renameFromManager(p)),
        act('duplicate', 'Duplicate', () => duplicate(p.id, { quiet: true }).then(r => { if (r) { selected = r.id; refresh(); } })),
        act('download', 'Export JSON', () => exportProject(p.id)),
        act('trash', 'Delete', () => remove(p.id).then(refresh), 'danger')));
      return c;
    };

    const renameFromManager = async p => {
      const v = await UI.prompt('Project name', p.name, { title: 'Rename project', okLabel: 'Rename', required: true });
      if (v !== null && v.trim() && v.trim() !== p.name) { await rename(p.id, v.trim()); refresh(); }
    };

    const render = () => {
      const list = visible();
      grid.innerHTML = '';
      if (!projects.length) {
        grid.appendChild(el('div', { class: 'empty-state pm-empty' },
          el('span', { class: 'empty-icon', html: UI.icon('folder-open', 32) }),
          el('div', { class: 'empty-title' }, 'No projects yet'),
          el('div', null, 'Create a new P&ID or import a project file.'),
          el('button', { type: 'button', class: 'btn btn-primary', onClick: () => showNewDialog() }, 'New project')));
      } else if (!list.length) {
        grid.appendChild(el('div', { class: 'empty-state pm-empty' },
          el('span', { class: 'empty-icon', html: UI.icon('search', 28) }),
          el('div', { class: 'empty-title' }, 'No matching projects'),
          el('div', null, `Nothing matches "${query}".`)));
      } else {
        list.forEach(p => grid.appendChild(card(p)));
      }
      renderInfo(list.length);
    };
    let storageInfo = '';
    const renderInfo = shown => {
      const parts = [plural(projects.length, 'project')];
      if (shown !== undefined && shown !== projects.length) parts.push(`${shown} shown`);
      if (storageInfo) parts.push(storageInfo);
      info.textContent = parts.join(' · ');
    };

    const refresh = async () => {
      projects = await PID.Store.listProjects();
      if (!state.manager) return;
      render();
      const est = await PID.Store.estimate();
      const where = { indexeddb: 'IndexedDB', localstorage: 'local storage', memory: 'memory only — not persistent' }[PID.Store.backend] || PID.Store.backend || 'unavailable';
      const used = est && est.usage ? ` · ${(est.usage / 1048576).toFixed(est.usage > 10485760 ? 0 : 1)} MB used` : '';
      storageInfo = `stored in this browser (${where})${used}`;
      if (state.manager) renderInfo(visible().length);
    };

    search.addEventListener('input', PID.debounce(() => { query = search.value.trim(); render(); }, 100));
    sortSel.addEventListener('change', () => {
      sort = sortSel.value;
      try { localStorage.setItem('pid.ui.projects.sort', sort); } catch (e) { /* ignore */ }
      render();
    });
    const offs = [
      PID.bus.on('projects:change', PID.debounce(() => { if (state.manager) refresh(); }, 120)),
      PID.bus.on('project:opened', () => { if (state.manager) render(); }),
    ];
    const timer = setInterval(() => grid.querySelectorAll('time.reltime[data-ts]').forEach(t => { t.textContent = relative(+t.getAttribute('data-ts')); }), 30000);
    offs.push(() => clearInterval(timer));
    state.manager = { modal, refresh };
    refresh();
    if (PID.Folder) PID.Folder.fill(folder, () => modal.close()); // what is in the projects folder and not here yet
    // store the open drawing (and a throttled thumbnail) so its card is current; projects:change re-renders the grid
    if (H() && H().flush) Promise.resolve(H().flush()).catch(() => {});
    return modal;
  }

  /* ================================================================================================================
   * New project dialog
   * ============================================================================================================== */

  async function showNewDialog() {
    const defaultName = await uniqueName('Untitled project');
    const f = {
      name: UI.fieldControl({ key: 'name', label: 'Project name', required: true, placeholder: 'e.g. Cooling water system' }, defaultName),
      description: UI.fieldControl({ key: 'description', label: 'Description', type: 'textarea', rows: 2, placeholder: 'Optional — shown in the project list' }, ''),
      size: UI.fieldControl({ key: 'size', label: 'Sheet size', type: 'select', options: sizeOptions(), half: true }, 'A3'),
      orientation: UI.fieldControl({ key: 'orientation', label: 'Orientation', type: 'select', options: [['landscape', 'Landscape'], ['portrait', 'Portrait']], half: true }, 'landscape'),
    };
    const templates = [{ id: 'blank', name: 'Blank drawing', description: 'Empty sheet with border and title block' }]
      .concat(samples().map(s => ({ id: s.id, name: s.name || s.id, description: s.description || '' })));
    let chosen = 'blank';
    const built = {};
    const tplGrid = el('div', { class: 'pm-tpl-grid', role: 'radiogroup', 'aria-label': 'Template' });

    const previewOf = id => {
      try {
        let json;
        if (id === 'blank') {
          const d = new PID.Doc(PID.Model.defaultDoc(), { silent: true });
          d.setSheet({ size: f.size.get(), orientation: f.orientation.get() });
          json = d.toJSON();
        } else {
          if (!(id in built)) { const b = buildSample(id); built[id] = b ? b.doc : null; }
          json = built[id];
        }
        return previewEl(json, id === 'blank' ? 'Blank sheet' : id);
      } catch (e) {
        console.warn('[PID.Projects] template preview failed:', e);
        return emptyPaper('image');
      }
    };
    const tplCards = templates.map(t => {
      const thumb = el('div', { class: 'pm-tpl-thumb' }, previewOf(t.id));
      const b = el('button', {
        type: 'button', class: ['pm-tpl', t.id === chosen ? 'selected' : ''], role: 'radio', 'aria-checked': String(t.id === chosen), dataset: { id: t.id },
        onClick: () => choose(t.id),
      }, thumb, el('span', { class: 'pm-tpl-name truncate' }, t.name), el('span', { class: 'pm-tpl-desc' }, t.description));
      b._thumb = thumb;
      tplGrid.appendChild(b);
      return b;
    });
    const choose = id => {
      chosen = id;
      tplCards.forEach(c => { const on = c.dataset.id === id; c.classList.toggle('selected', on); c.setAttribute('aria-checked', String(on)); });
      if (id !== 'blank') {
        if (!(id in built)) { const b = buildSample(id); built[id] = b ? b.doc : null; }
        const sh = built[id] && built[id].sheet;
        if (sh && PID.SheetSizes[sh.size]) { f.size.set(sh.size); f.orientation.set(sh.orientation === 'portrait' ? 'portrait' : 'landscape'); }
        const nm = f.name.get().trim();
        const t = templates.find(x => x.id === id);
        if ((!nm || /^Untitled project( \d+)?$/.test(nm)) && t) uniqueName(t.name).then(n => { if (/^Untitled project( \d+)?$/.test(f.name.get().trim()) || !f.name.get().trim()) f.name.set(n); });
      }
    };
    const refreshBlank = () => {
      const c = tplCards.find(x => x.dataset.id === 'blank');
      if (c) { c._thumb.innerHTML = ''; c._thumb.appendChild(previewOf('blank')); }
    };
    f.size.control.addEventListener('change', refreshBlank);
    f.orientation.control.addEventListener('change', refreshBlank);

    const body = el('div', { class: 'stack loose pm-new' },
      el('div', { class: 'form-grid' }, f.name.el, f.description.el, f.size.el, f.orientation.el),
      el('div', { class: 'field' }, el('div', { class: 'field-label' }, 'Start from'), tplGrid));

    return new Promise(resolve => {
      let values = null;
      UI.modal({
        title: 'New project', body, width: 640, className: 'modal-form pm-new-modal',
        buttons: [
          { label: 'Cancel' },
          {
            label: 'Create project', primary: true, icon: 'file-plus', onClick: () => {
              const name = f.name.get().trim();
              if (!name) { f.name.setError('Enter a project name.'); f.name.control.focus(); return false; }
              values = { name, description: f.description.get(), size: f.size.get(), orientation: f.orientation.get(), template: chosen };
              return true;
            },
          },
        ],
        onClose: async () => {
          if (!values) { resolve(null); return; }
          if (state.manager) state.manager.modal.close();
          const rec = await create(values);
          if (rec) toast(`Created "${rec.name}"`, 'success');
          resolve(rec);
        },
      });
    });
  }

  /* ================================================================================================================
   * Other tabs
   * ============================================================================================================== */

  async function onProjectsChange(e) {
    if (!e || !e.remote) return;
    const p = current();
    if (!p || e.id !== p.id) return;
    if (e.op === 'delete') {
      toast(`"${p.name}" was deleted in another tab. Keep editing here to save it again, or open another project.`, 'warn', {
        timeout: 12000, action: { label: 'Projects…', onClick: () => showManager() },
      });
      return;
    }
    if (e.op !== 'put') return;
    const rec = (await PID.Store.listProjects()).find(x => x.id === p.id);
    if (!rec || !current() || current().id !== rec.id) return;
    if (rec.name !== current().name) {
      current().name = rec.name;
      current().description = rec.description;
      renderTitle();
      updateDocTitle();
      PID.bus.emit('project:renamed', current());
    }
    const saved = H() && H().saveState ? H().saveState().time : 0;
    if ((rec.updatedAt || 0) > Math.max(saved || 0, current().updatedAt || 0) + 500) {
      current().updatedAt = rec.updatedAt;
      const t = Date.now(), file = PID.FileLink && PID.FileLink.status();
      if (t - state.remoteNoticeAt < 60000 || (file && file.state === 'active')) return; // the changes come in with the file
      state.remoteNoticeAt = t;
      toast(`"${rec.name}" was changed in another tab. Saving here overwrites those changes.`, 'warn', {
        timeout: 12000, action: { label: 'Reload', onClick: () => open(rec.id, { force: true, baseLabel: 'Reloaded project', log: false }) },
      });
    }
  }

  /* ================================================================================================================
   * Commands & init
   * ============================================================================================================== */

  function registerCommands() {
    const C = PID.Commands;
    C.register('file.new', { label: 'New project…', icon: 'file-plus', group: 'file', shortcut: 'Alt+N', run: () => showNewDialog() });
    C.register('file.open', { label: 'Open project…', icon: 'folder-open', group: 'file', shortcut: 'Ctrl+O', run: () => showManager() });
    C.register('file.rename', { label: 'Rename project…', icon: 'edit', group: 'file', run: () => rename(), enabled: () => !!current() });
    C.register('file.duplicate', { label: 'Duplicate project', icon: 'duplicate', group: 'file', run: () => duplicate(null, { open: true }), enabled: () => !!current() });
    C.register('file.close', {
      label: 'Close project', icon: 'x', group: 'file', enabled: () => !!current(),
      run: async () => { if (H() && H().flush) await H().flush(); showManager({ message: 'Your project is saved. Choose a project to continue with.' }); },
    });
  }

  function init() {
    if (state.inited) return Projects;
    state.inited = true;
    registerCommands();
    renderTitle();
    PID.bus.on('projects:change', onProjectsChange);
    return Projects;
  }

  const Projects = {
    init, openInitial, open, create, showManager, showNewDialog, rename, duplicate, remove, current,
    exportProject, importProject, startTitleEdit,
    /** The open project got a new name from somebody else (js/share.js). */
    refreshTitle() { renderTitle(); updateDocTitle(); PID.bus.emit('project:renamed', current()); },
    list: () => PID.Store.listProjects(),
    uniqueName,
  };
  PID.Projects = Projects;
})(window.PID);
