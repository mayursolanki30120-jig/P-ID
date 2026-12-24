/* P&ID Designer — health.js: PID.Health (storage health and backup reminder, ROADMAP K8)
 *
 * Projects live only in this browser's storage, so the app looks after it:
 *   - asks the browser to keep the storage persistent (navigator.storage.persist), so it is not evicted when space
 *     runs low — Chrome and Edge decide silently, Firefox may ask once;
 *   - warns once per session when more than 80 % of the storage quota is used;
 *   - reminds to back up when projects changed since the last backup and that backup is older than 14 days
 *     ("Later" snoozes the reminder for 3 days). A backup made with File ▸ Export ▸ Backup (bus 'backup:done')
 *     resets the clock.
 * Command 'help.storage' (Help ▸ Storage and backup status…) shows where the data is, how much is used and when the
 * last backup was made, and can look for damage in every stored drawing and version. A damaged drawing is recovered when
 * its project is opened (js/projects.js). Meta keys in PID.Store: 'health.lastBackup', 'health.firstSeen', 'health.snoozeUntil'.
 * Public API: PID.Health = { init, status(), check(opts), checkAll(), BACKUP_DAYS, SNOOZE_DAYS, FULL_RATIO }.
 */
(function (PID) {
  'use strict';

  const DAY = 24 * 3600 * 1000;
  const BACKUP_DAYS = 14;
  const SNOOZE_DAYS = 3;
  const FULL_RATIO = 0.8;
  const K = { lastBackup: 'health.lastBackup', firstSeen: 'health.firstSeen', snooze: 'health.snoozeUntil' };

  const UI = PID.UI;
  const S = () => PID.Store;
  const now = () => Date.now();
  let warnedFull = false;
  let reminded = false;

  const fmtBytes = b => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  const fmtDate = t => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
  const pct = r => (r < 0.0001 ? 'less than 0.01 %' : `${(r * 100).toFixed(r < 0.01 ? 2 : 0)} %`);
  const daysAgo = t => Math.floor((now() - t) / DAY);

  async function meta(key) { const s = S(); return s && s.getMeta ? s.getMeta(key) : null; }
  async function setMeta(key, v) { const s = S(); return s && s.setMeta ? s.setMeta(key, v) : false; }

  /** Ask for persistent storage once. Resolves true / false, or null when the browser cannot tell. */
  async function persist() {
    const st = typeof navigator !== 'undefined' && navigator.storage;
    if (!st || !st.persisted) return null;
    try {
      if (await st.persisted()) return true;
      return st.persist ? await st.persist() : false;
    } catch (e) { return null; }
  }

  /** {backend, usage, quota, ratio, persisted, lastBackup, firstSeen, projects, changedSinceBackup, backupDue} */
  async function status() {
    const s = S();
    const est = s && s.estimate ? await s.estimate() : null;
    let persisted = null;
    try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch (e) { persisted = null; }
    const lastBackup = +(await meta(K.lastBackup)) || 0;
    let firstSeen = +(await meta(K.firstSeen)) || 0;
    if (!firstSeen) { firstSeen = now(); await setMeta(K.firstSeen, firstSeen); }
    const projects = s && s.listProjects ? await s.listProjects() : [];
    const changed = projects.filter(p => (+p.updatedAt || 0) > lastBackup);
    const since = lastBackup || firstSeen;
    return {
      backend: (s && s.backend) || 'none',
      usage: est ? est.usage : null,
      quota: est ? est.quota : null,
      ratio: est && est.quota ? est.usage / est.quota : null,
      persisted,
      lastBackup,
      firstSeen,
      projects: projects.length,
      changedSinceBackup: changed.length,
      backupDue: changed.length > 0 && now() - since > BACKUP_DAYS * DAY,
    };
  }

  const backupNow = () => PID.Commands && PID.Commands.run && PID.Commands.run('exchange.backup');

  /** Run the checks and show the warnings that are due. opts.force: ignore snooze and once-per-session limits. */
  async function check(opts = {}) {
    const st = await status();
    if (st.ratio !== null && st.ratio > FULL_RATIO && (!warnedFull || opts.force)) {
      warnedFull = true;
      UI.toast(`Browser storage is ${Math.round(st.ratio * 100)} % full (${fmtBytes(st.usage)} of ${fmtBytes(st.quota)}). Back up your projects, then delete old versions or projects you no longer need.`,
        { type: 'warn', timeout: 0, action: { label: 'Back up now', onClick: backupNow } });
    }
    if (st.backupDue && (!reminded || opts.force)) {
      const snooze = +(await meta(K.snooze)) || 0;
      if (opts.force || now() >= snooze) {
        reminded = true;
        const when = st.lastBackup ? `Your last backup was ${daysAgo(st.lastBackup)} days ago` : 'You have not made a backup yet';
        const t = UI.toast(`${when}, and ${st.changedSinceBackup === 1 ? '1 project has' : `${st.changedSinceBackup} projects have`} changed since. Projects are stored only in this browser.`,
          { type: 'info', timeout: 0, action: { label: 'Back up now', onClick: backupNow } });
        // closing the reminder without backing up snoozes it
        const closeBtn = t && t.el && t.el.querySelector('.toast-close');
        if (closeBtn) closeBtn.addEventListener('click', () => setMeta(K.snooze, now() + SNOOZE_DAYS * DAY));
      }
    }
    return st;
  }

  /** Look for damage in every stored drawing and version: {projects, versions, damaged: [{id, name, version, problems}]}.
   *  onStep(name) is called before each project. */
  async function checkAll(onStep) {
    const s = S(), out = { projects: 0, versions: 0, damaged: [] };
    const look = (rec, p, version) => {
      const r = rec ? PID.Model.inspect(rec.doc, rec.stats && rec.stats.items) : { ok: false, problems: ['it cannot be read'] };
      if (!r.ok) out.damaged.push({ id: p.id, name: p.name, version, problems: r.problems });
    };
    for (const p of await s.listProjects()) {
      if (onStep) onStep(p.name);
      out.projects++;
      // one after the other: all of them at once could need more memory than the browser has
      /* eslint-disable no-await-in-loop */
      look(await s.getProject(p.id), p, '');
      for (const v of await s.listVersions(p.id)) {
        out.versions++;
        if (!v.damaged) look(await s.getVersion(v.id), p, v.name); // kept on purpose when a drawing was recovered
      }
      /* eslint-enable no-await-in-loop */
    }
    return out;
  }

  /** The "Stored drawings" row: a button that looks for damage and then says what it found. */
  function checkRow() {
    const el = UI.el, box = el('span', { class: 'health-check', 'aria-live': 'polite' });
    const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
    const run = async () => {
      box.textContent = 'checking…';
      const r = await checkAll(name => { box.textContent = `checking ${name}…`; }), all = `${count(r.projects, 'project')} and ${count(r.versions, 'version')}`;
      if (!r.damaged.length) { box.textContent = `${all} checked: no damage`; return; }
      box.textContent = '';
      box.append(`${all} checked, ${r.damaged.length} damaged:`, el('ul', null, ...r.damaged.map(d => el('li', null, `${d.name}${d.version ? `, version "${d.version}"` : ''}: ${d.problems.join('; ')}`))),
        r.damaged.some(d => !d.version) ? 'A damaged project is recovered when you open it.' : '');
    };
    box.append(el('button', { type: 'button', class: 'btn btn-sm', onClick: run }, 'Look for damage'));
    return box;
  }

  function fileRow() {
    const f = PID.FileLink && PID.FileLink.status();
    if (!f || !f.fileName) return f && !f.supported ? 'not available in this browser (use Chrome or Edge)' : 'no — File ▸ Save to file… keeps a .pid.json up to date';
    if (f.state === 'paused') return `"${f.fileName}" — paused, waiting for permission (File ▸ Reconnect to saved file)`;
    return `"${f.fileName}"${f.lastWrite ? ` — last written ${fmtDate(f.lastWrite)}` : ''}`;
  }

  async function showStatus() {
    const st = await status();
    const el = UI.el;
    const where = { indexeddb: 'IndexedDB (this browser profile)', localstorage: 'Local storage (limited space)', memory: 'Memory only — nothing survives a reload' }[st.backend] || st.backend;
    const rows = [
      ['Stored in', where],
      ['Space used', st.usage === null ? 'not reported by this browser' : `${fmtBytes(st.usage)}${st.quota ? ` of ${fmtBytes(st.quota)} (${pct(st.ratio)})` : ''}`],
      ['Protected from clean-up', st.persisted === null ? 'unknown' : st.persisted ? 'yes — the browser keeps this data when space runs low' : 'no — the browser may remove it when space runs low'],
      ['Projects', String(st.projects)],
      ['Stored drawings', checkRow()],
      ['Saved to file', fileRow()],
      ['Last backup', st.lastBackup ? `${fmtDate(st.lastBackup)} (${daysAgo(st.lastBackup)} days ago)` : 'never'],
      ['Changed since backup', `${st.changedSinceBackup} project${st.changedSinceBackup === 1 ? '' : 's'}`],
    ];
    const table = el('table', { class: 'health-table' }, ...rows.map(([k, v]) => el('tr', null, el('th', null, k), el('td', null, v))));
    UI.modal({
      title: 'Storage and backup status', width: 520, className: 'health-modal',
      body: [table, el('p', { class: 'form-note' }, 'Clearing this browser\'s site data deletes your projects. Keep a recent backup (.zip) somewhere safe.')],
      buttons: [{ label: 'Close' }, { label: 'Back up now', primary: true, onClick: backupNow }],
    });
  }

  function init() {
    if (PID.Commands && PID.Commands.register) {
      PID.Commands.register('help.storage', { label: 'Storage and backup status…', icon: 'archive', group: 'help', run: () => showStatus() });
    }
    PID.bus.on('backup:done', () => { setMeta(K.lastBackup, now()); setMeta(K.snooze, 0); });
    // after start-up, so the warnings never delay the first paint
    PID.bus.on('app:ready', () => setTimeout(async () => { await persist(); check(); }, 3000));
  }

  PID.Health = { init, status, check, checkAll, persist, showStatus, BACKUP_DAYS, SNOOZE_DAYS, FULL_RATIO, KEYS: K };
})(window.PID);
