/* P&ID Designer — store.js
 * Persistence for projects, versions, the activity log, the custom symbol library and small meta values.
 * See ARCHITECTURE.md §8.
 *
 * Backends, first one that works wins (exposed as PID.Store.backend):
 *   'indexeddb'    database 'pid-designer' (created at v1) — stores projects, versions, activity, library, meta
 *   'localstorage' one key per record: 'pid:<store>:<key>' (records cached in memory, kept in sync across tabs)
 *   'memory'       nothing survives a reload (the user is warned once)
 * Records written to local storage while IndexedDB was unavailable are moved into IndexedDB the next time it opens.
 *
 * Every public method returns a Promise that never rejects. Failures resolve to null / [] / false, are logged with
 * console.warn and reported to the user with a (rate-limited) toast. "Storage full" errors prune old automatic
 * versions (then old activity, then version thumbnails) and retry. One damaged record does not take the others with it:
 * lists are then read record by record, and a project that cannot be read stays in listProjects() as {id, unreadable:
 * true} (projectState(id) tells it from a deleted one; js/projects.js recovers it). Writes are announced on PID.bus
 * ('projects:change', 'versions:change', 'activity:change', 'library:stored' — detail {store, op, remote, ...}) and
 * to other tabs through BroadcastChannel (re-emitted there with remote: true).
 */
(function (PID) {
  'use strict';

  const DB_NAME = 'pid-designer';
  const DB_VERSION = 1;          // version a new database is created with
  const LS_PREFIX = 'pid:';
  const OPEN_TIMEOUT = 5000;
  const TAB_ID = PID.uid('tab');

  /** Object stores: key path + indexes ([name, keyPath]). 'projectTime' is an extra compound index for paging. */
  const SCHEMA = {
    projects: { keyPath: 'id', indexes: [] },
    versions: { keyPath: 'id', indexes: [['projectId', 'projectId']] },
    activity: { keyPath: 'id', indexes: [['projectId', 'projectId'], ['time', 'time'], ['projectTime', ['projectId', 'time']]] },
    library: { keyPath: 'id', indexes: [] },
    meta: { keyPath: 'key', indexes: [] },
  };
  const STORE_NAMES = Object.keys(SCHEMA);
  const keyOf = (store, rec) => (rec ? rec[SCHEMA[store].keyPath] : undefined);

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clone = v => (v === undefined ? undefined : PID.clone(v));
  const stamp = r => +((r && (r.updatedAt || r.time || r.createdAt)) || 0);

  function isQuotaError(e) {
    if (!e) return false;
    const n = e.name || '';
    return n === 'QuotaExceededError' || n === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014 ||
      /quota|storage.*full|disk.*full/i.test(String(e.message || ''));
  }
  /** Errors after which an IndexedDB connection is unusable and should be reopened. */
  function isBrokenConnection(e) {
    const n = e && e.name;
    return n === 'InvalidStateError' || n === 'UnknownError' || n === 'TransactionInactiveError' ||
      /closing|closed|connection/i.test(String((e && e.message) || ''));
  }

  /* ================================================================================================================
   * IndexedDB backend
   * ============================================================================================================== */

  function idbFactory() {
    try { return window.indexedDB || null; } catch (e) { return null; } // SecurityError when storage is blocked
  }

  function upgradeSchema(db, tx) {
    for (const name of STORE_NAMES) {
      const def = SCHEMA[name];
      const os = db.objectStoreNames.contains(name) ? tx.objectStore(name) : db.createObjectStore(name, { keyPath: def.keyPath });
      for (const [ix, path] of def.indexes) if (!os.indexNames.contains(ix)) os.createIndex(ix, path, { unique: false });
    }
  }

  /** Open the database at `version` (undefined = the current version; a new database is created at DB_VERSION). */
  function openAt(version) {
    return new Promise((resolve, reject) => {
      const factory = idbFactory();
      if (!factory) { reject(new Error('IndexedDB is not available')); return; }
      let req, settled = false;
      const finish = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
      const timer = setTimeout(() => finish(reject, new Error('IndexedDB did not open in time')), OPEN_TIMEOUT);
      try { req = version ? factory.open(DB_NAME, version) : factory.open(DB_NAME); } catch (e) { finish(reject, e); return; }
      req.onupgradeneeded = () => { try { upgradeSchema(req.result, req.transaction); } catch (e) { console.warn('[PID.Store] schema upgrade failed:', e); } };
      req.onsuccess = () => {
        const db = req.result;
        if (settled) { try { db.close(); } catch (e) { /* ignore */ } return; } // opened after the timeout
        finish(resolve, db);
      };
      req.onerror = () => finish(reject, req.error || new Error('IndexedDB open failed'));
      req.onblocked = () => { /* another tab still has the old version open; it closes on 'versionchange' */ };
    });
  }

  /** True when a store or index of SCHEMA is missing (a database created by an older build). */
  function schemaIncomplete(db) {
    for (const name of STORE_NAMES) if (!db.objectStoreNames.contains(name)) return true;
    try {
      const tx = db.transaction(STORE_NAMES, 'readonly');
      for (const name of STORE_NAMES) {
        const os = tx.objectStore(name);
        for (const [ix] of SCHEMA[name].indexes) if (!os.indexNames.contains(ix)) return true;
      }
    } catch (e) { return true; }
    return false;
  }

  async function openIDB() {
    let db = await openAt(undefined);
    if (db.version < DB_VERSION || schemaIncomplete(db)) {
      const next = Math.max(DB_VERSION, db.version + 1);
      try { db.close(); } catch (e) { /* ignore */ }
      db = await openAt(next);
    }
    return db;
  }

  class IDBBackend {
    constructor(db) {
      this.name = 'indexeddb';
      this.attach(db);
    }
    attach(db) {
      this.db = db;
      this.closed = false;
      db.onversionchange = () => { try { db.close(); } catch (e) { /* ignore */ } this.closed = true; };
      db.onclose = () => { this.closed = true; }; // closed by the browser (e.g. site data cleared)
    }
    close() { try { this.db.close(); } catch (e) { /* ignore */ } this.closed = true; }
    /** Run `body(objectStore, out, tx)` in one transaction; resolves out.value when the transaction completes. */
    run(store, mode, body) {
      return new Promise((resolve, reject) => {
        let tx;
        try {
          if (this.closed) throw Object.assign(new Error('The database connection is closed'), { name: 'InvalidStateError' });
          tx = this.db.transaction(store, mode);
        } catch (e) { reject(e); return; }
        const out = { value: undefined };
        tx.oncomplete = () => resolve(out.value);
        tx.onabort = () => reject(tx.error || out.error || new Error('IndexedDB transaction aborted'));
        try { body(tx.objectStore(store), out, tx); } catch (e) {
          out.error = e;
          try { tx.abort(); } catch (_) { /* already finished */ }
          reject(e);
        }
      });
    }
    get(store, key) {
      return this.run(store, 'readonly', (os, out) => { os.get(key).onsuccess = e => { out.value = e.target.result || null; }; });
    }
    getAll(store) {
      return this.run(store, 'readonly', (os, out) => { os.getAll().onsuccess = e => { out.value = e.target.result || []; }; })
        .catch(e => this.oneByOne(store, e));
    }
    /** getAll() fails as a whole when one record is damaged. Read them one at a time then, and leave that one out. */
    async oneByOne(store, why, index, value) {
      const keys = await this.run(store, 'readonly', (os, out) => {
        const req = index ? os.index(index).getAllKeys(IDBKeyRange.only(value)) : os.getAllKeys();
        req.onsuccess = () => { out.value = req.result || []; };
      }).catch(() => { throw why; });
      const list = [];
      for (const key of keys) {
        // eslint-disable-next-line no-await-in-loop
        const rec = await this.get(store, key).catch(() => (store === 'projects' ? { id: key, unreadable: true } : null));
        if (rec) list.push(rec);
      }
      return list;
    }
    getAllBy(store, index, value) {
      return this.run(store, 'readonly', (os, out) => {
        os.index(index).getAll(IDBKeyRange.only(value)).onsuccess = e => { out.value = e.target.result || []; };
      }).catch(e => this.oneByOne(store, e, index, value));
    }
    countBy(store, index, value) {
      return this.run(store, 'readonly', (os, out) => { os.index(index).count(IDBKeyRange.only(value)).onsuccess = e => { out.value = e.target.result || 0; }; });
    }
    /** Newest-first page of a project's activity (compound [projectId, time] index; plain scan as a fallback). */
    activityPage(projectId, before, limit, filter) {
      return this.run('activity', 'readonly', (os, out) => {
        out.value = [];
        const hasBefore = before !== undefined && before !== null;
        if (!os.indexNames.contains('projectTime')) {
          os.index('projectId').getAll(IDBKeyRange.only(projectId)).onsuccess = e => {
            out.value = pageOf(e.target.result || [], before, limit, filter);
          };
          return;
        }
        const range = IDBKeyRange.bound([projectId, -Infinity], [projectId, hasBefore ? before : Infinity], false, hasBefore);
        const req = os.index('projectTime').openCursor(range, 'prev');
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return;
          if (!filter || filter(c.value)) out.value.push(c.value);
          if (out.value.length < limit) c.continue();
        };
      });
    }
    put(store, rec) {
      return this.run(store, 'readwrite', (os, out) => { os.put(rec); out.value = rec; });
    }
    putMany(store, list) {
      return this.run(store, 'readwrite', (os, out) => { list.forEach(r => os.put(r)); out.value = list.length; });
    }
    del(store, key) {
      return this.run(store, 'readwrite', (os, out) => { os.delete(key); out.value = true; });
    }
    delMany(store, keys) {
      return this.run(store, 'readwrite', (os, out) => { keys.forEach(k => os.delete(k)); out.value = keys.length; });
    }
    delBy(store, index, value) {
      return this.run(store, 'readwrite', (os, out) => {
        out.value = 0;
        const req = os.index(index).openKeyCursor(IDBKeyRange.only(value));
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return;
          os.delete(c.primaryKey); out.value++;
          c.continue();
        };
      });
    }
    /** Atomic read-modify-write: fn(current|null) returns the new record, or undefined to leave it unchanged. */
    update(store, key, fn) {
      return this.run(store, 'readwrite', (os, out) => {
        const req = os.get(key);
        req.onsuccess = () => {
          const cur = req.result || null;
          const next = fn(cur);
          if (next === undefined) { out.value = cur; return; }
          os.put(next);
          out.value = next;
        };
      });
    }
  }

  /* ================================================================================================================
   * Map backend: localStorage (write-through cache) or plain memory
   * ============================================================================================================== */

  function localStorageOrNull() {
    try {
      const ls = window.localStorage;
      if (!ls) return null;
      const k = LS_PREFIX + '__probe__';
      ls.setItem(k, '1');
      ls.removeItem(k);
      return ls;
    } catch (e) { return null; }
  }

  function parseLsKey(k) {
    if (typeof k !== 'string' || !k.startsWith(LS_PREFIX)) return null;
    const rest = k.slice(LS_PREFIX.length);
    const i = rest.indexOf(':');
    if (i < 0) return null;
    const store = rest.slice(0, i);
    return SCHEMA[store] ? { store, key: rest.slice(i + 1) } : null;
  }

  class MapBackend {
    constructor(name, ls) {
      this.name = name;
      this.ls = ls || null;
      this.maps = {};
      this.damaged = {}; // keys of entries that are there but cannot be read
      STORE_NAMES.forEach(s => { this.maps[s] = new Map(); this.damaged[s] = new Set(); });
      if (this.ls) this.loadAll();
    }
    lsKey(store, key) { return `${LS_PREFIX}${store}:${key}`; }
    close() { /* nothing to release */ }
    loadAll() {
      const ls = this.ls;
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        const p = parseLsKey(k);
        if (p) this.loadKey(k, p);
      }
    }
    loadKey(k, p) {
      let v = null;
      try { v = JSON.parse(this.ls.getItem(k)); } catch (e) { v = null; }
      if (isObj(v)) this.maps[p.store].set(p.key, v); else this.maps[p.store].delete(p.key);
      this.damaged[p.store][isObj(v) ? 'delete' : 'add'](p.key);
    }
    /** Re-read one record, or a whole store when `key` is omitted, from localStorage (changes made by other tabs). */
    refresh(store, key) {
      if (!this.ls || !this.maps[store]) return;
      if (key === undefined || key === null) {
        this.maps[store].clear();
        this.damaged[store].clear();
        for (let i = 0; i < this.ls.length; i++) {
          const k = this.ls.key(i);
          const p = parseLsKey(k);
          if (p && p.store === store) this.loadKey(k, p);
        }
        return;
      }
      const k = this.lsKey(store, key);
      if (this.ls.getItem(k) === null) { this.maps[store].delete(String(key)); this.damaged[store].delete(String(key)); } else this.loadKey(k, { store, key: String(key) });
    }
    /** Apply a change made by another tab (storage event). */
    applyRemote(k) {
      const p = parseLsKey(k);
      if (p) this.refresh(p.store, p.key);
    }
    write(store, rec) {
      const key = keyOf(store, rec);
      if (key === undefined || key === null) throw new Error(`Record without ${SCHEMA[store].keyPath}`);
      const json = JSON.stringify(rec);
      if (this.ls) this.ls.setItem(this.lsKey(store, key), json); // may throw QuotaExceededError
      this.maps[store].set(String(key), JSON.parse(json));
      this.damaged[store].delete(String(key));
      return rec;
    }
    remove(store, key) {
      if (this.ls) { try { this.ls.removeItem(this.lsKey(store, key)); } catch (e) { /* ignore */ } }
      this.damaged[store].delete(String(key));
      return this.maps[store].delete(String(key));
    }
    async get(store, key) {
      const v = this.maps[store].get(String(key));
      if (!v && this.damaged[store].has(String(key))) throw new Error(`${this.lsKey(store, key)} cannot be read`);
      return v ? clone(v) : null;
    }
    async getAll(store) {
      const list = Array.from(this.maps[store].values(), clone);
      return store === 'projects' ? list.concat(Array.from(this.damaged.projects, id => ({ id, unreadable: true }))) : list;
    }
    async getAllBy(store, index, value) {
      const path = (SCHEMA[store].indexes.find(x => x[0] === index) || [])[1] || index;
      const out = [];
      for (const v of this.maps[store].values()) if (v[path] === value) out.push(clone(v));
      return out;
    }
    async countBy(store, index, value) {
      let n = 0;
      for (const v of this.maps[store].values()) if (v[index] === value) n++;
      return n;
    }
    async activityPage(projectId, before, limit, filter) {
      const list = [];
      for (const v of this.maps.activity.values()) if (v.projectId === projectId) list.push(v);
      return pageOf(list, before, limit, filter).map(clone);
    }
    async put(store, rec) { this.write(store, rec); return rec; }
    async putMany(store, list) { list.forEach(r => this.write(store, r)); return list.length; }
    async del(store, key) { this.remove(store, key); return true; }
    async delMany(store, keys) { keys.forEach(k => this.remove(store, k)); return keys.length; }
    async delBy(store, index, value) {
      const keys = [];
      for (const [k, v] of this.maps[store]) if (v[index] === value) keys.push(k);
      keys.forEach(k => this.remove(store, k));
      return keys.length;
    }
    async update(store, key, fn) {
      const curRaw = this.maps[store].get(String(key));
      const cur = curRaw ? clone(curRaw) : null;
      const next = fn(cur);
      if (next === undefined) return cur;
      this.write(store, next);
      return next;
    }
  }

  /* ================================================================================================================
   * Helpers
   * ============================================================================================================== */

  function byTimeDesc(a, b) {
    return (b.time || 0) - (a.time || 0) || String(b.id).localeCompare(String(a.id));
  }
  const byField = f => (a, b) => (b[f] || 0) - (a[f] || 0);

  /** Newest-first page of activity records older than `before`. */
  function pageOf(records, before, limit, filter) {
    const hasBefore = before !== undefined && before !== null;
    const list = records.filter(v => !hasBefore || v.time < before).sort(byTimeDesc);
    const out = [];
    for (const v of list) {
      if (filter && !filter(v)) continue;
      out.push(v);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Light statistics of a document JSON (shown on cards and version lists). */
  function docStats(doc) {
    const items = doc && Array.isArray(doc.items) ? doc.items : [];
    const s = { items: items.length, components: 0, pipes: 0, instruments: 0, equipment: 0, texts: 0 };
    const embedded = doc && isObj(doc.customSymbols) ? doc.customSymbols : {};
    for (const it of items) {
      if (!it) continue;
      if (it.type === 'component') {
        s.components++;
        const def = (PID.Symbols && PID.Symbols.get(it.symbol)) || embedded[it.symbol];
        if (def && def.instrument) s.instruments++;
        if (def && def.equipment) s.equipment++;
      } else if (it.type === 'pipe') s.pipes++;
      else if (it.type === 'text') s.texts++;
    }
    return s;
  }

  /** Record without its heavy `doc` (listings). */
  function stripDoc(rec) {
    if (!rec) return rec;
    const out = Object.assign({}, rec);
    delete out.doc;
    return out;
  }

  /* ---------------------------------------------- user notices ----------------------------------------------- */

  const noticeAt = {};
  function notice(key, message, type = 'warn', timeout = 7000, minGap = 30000) {
    const now = Date.now();
    if (noticeAt[key] && now - noticeAt[key] < minGap) return;
    noticeAt[key] = now;
    try { if (PID.UI && PID.UI.toast && document.body) PID.UI.toast(message, { type, timeout }); } catch (e) { /* ignore */ }
  }

  /* ================================================================================================================
   * Store
   * ============================================================================================================== */

  let backend = null;
  let initPromise = null;
  let channel = null;
  let storageListener = null;
  let lastActivityTime = 0;

  const DEFAULT_LIMITS = {
    indexeddb: { activityPerProject: 5000, autoVersionsPerProject: 20 },
    localstorage: { activityPerProject: 1000, autoVersionsPerProject: 8 }, // ~5 MB in total
    memory: { activityPerProject: 2000, autoVersionsPerProject: 10 },
  };

  const Store = {
    backend: null,
    TAB_ID,
    DB_NAME,
    LS_PREFIX,
    /** Clock used for timestamps written by the store (History injects its own clock for tests). */
    now: () => Date.now(),
    /** Per-backend limits used by History (local storage keeps less). */
    limits: Object.assign({}, DEFAULT_LIMITS.indexeddb),
    /** Force a backend for the next init() ('indexeddb' | 'localstorage' | 'memory'); used by tests. */
    forceBackend: null,
    docStats,
    isQuotaError,

    /** Open the best available backend. Idempotent. opts: {backend} forces one. Resolves the backend name. */
    init(opts = {}) {
      if (initPromise) return initPromise;
      initPromise = (async () => {
        const want = opts.backend || Store.forceBackend || null;
        let reason = null;
        if (!want || want === 'indexeddb') {
          try {
            const db = await openIDB();
            backend = new IDBBackend(db);
            await backend.get('meta', '__probe__'); // make sure transactions really work
          } catch (e) {
            if (backend) backend.close();
            backend = null;
            reason = e;
            if (want === 'indexeddb') console.warn('[PID.Store] IndexedDB unavailable:', e);
            else console.info('[PID.Store] IndexedDB unavailable, falling back:', (e && (e.message || e.name)) || e);
          }
          if (backend) {
            try { await adoptLocalRecords(backend); } catch (e) { console.warn('[PID.Store] could not move local-storage records into IndexedDB:', e); }
          }
        }
        if (!backend && (!want || want === 'localstorage')) {
          const ls = localStorageOrNull();
          if (ls) {
            try { backend = new MapBackend('localstorage', ls); } catch (e) { backend = null; console.warn('[PID.Store] localStorage unusable:', e); }
          }
          if (backend) {
            let seen = false;
            try { seen = !!ls.getItem(LS_PREFIX + 'notice:ls'); ls.setItem(LS_PREFIX + 'notice:ls', '1'); } catch (e) { /* ignore */ }
            if (!seen) notice('backend', 'Projects are stored in browser local storage (about 5 MB) because IndexedDB is unavailable. Export important projects as JSON from time to time.', 'info', 9000);
          }
        }
        if (!backend) {
          backend = new MapBackend('memory', null);
          notice('backend', 'Browser storage is unavailable — projects are kept only until this tab is closed. Use File › Export to keep your work.', 'warn', 12000);
        }
        Store.backend = backend.name;
        Store.limits = Object.assign({}, DEFAULT_LIMITS[backend.name]);
        Store.fallbackReason = reason ? String(reason.message || reason.name || reason) : null;
        setupSync();
        return Store.backend;
      })();
      return initPromise;
    },

    /** Close the connection; the next call re-opens the store (tests, or "reload" without reloading the page). */
    close() {
      if (backend) backend.close();
      backend = null;
      initPromise = null;
      Store.backend = null;
    },

    /* ---------------------------------------------- projects ------------------------------------------------- */

    /** All projects without their documents, most recently updated first. One that is damaged: {id, name, unreadable: true}. */
    listProjects() {
      return safe('listProjects', [], async () => {
        const all = await call('getAll', 'projects');
        return all.map(p => (p.unreadable ? { id: p.id, name: 'Project that cannot be read', unreadable: true } : stripDoc(p))).sort(byField('updatedAt'));
      });
    },
    /** Why getProject(id) gives nothing: 'missing' (deleted, or never there) or 'unreadable' (damaged). Else 'ok'. */
    projectState(id) {
      return safe('projectState', 'unreadable', async () => ((await call('get', 'projects', String(id))) ? 'ok' : 'missing'));
    },
    /** Full project record incl. doc, or null. */
    getProject(id) {
      return safe('getProject', null, () => (id ? call('get', 'projects', String(id)) : null));
    },
    /** Insert or update a project {id, name, description, createdAt, updatedAt, thumb, doc}. The given fields replace
     *  the stored ones; fields left out keep their stored value (so a tab saving its drawing does not undo a rename
     *  made in another tab). Resolves the record without doc, or null. */
    putProject(p) {
      if (!isObj(p) || !p.id) return Promise.resolve(null);
      return Store.updateProject(p.id, p, p);
    },
    /** Store a whole project over whatever is there, without reading that first (it may be damaged). Resolves the record
     *  without doc, or null. */
    replaceProject(p) {
      if (!isObj(p) || !p.id) return Promise.resolve(null);
      return safeWrite('replaceProject', async () => {
        const t = Store.now(), rec = Object.assign({ name: 'Untitled project', description: '', thumb: '', createdAt: t, updatedAt: t }, clone(p), { stats: docStats(p.doc) });
        await writeWithQuota(() => call('put', 'projects', rec));
        announce('projects', 'put', { id: rec.id, updatedAt: rec.updatedAt });
        return stripDoc(rec);
      });
    },
    /** Atomically merge `patch` into a stored project. When the project does not exist it is created from `base`
     *  (if given), otherwise nothing is written. Resolves the record without doc, or null. */
    updateProject(id, patch, base) {
      if (!id || !isObj(patch)) return Promise.resolve(null);
      return safeWrite('updateProject', async () => {
        const p = clone(patch);
        delete p.id;
        const rec = await writeWithQuota(() => call('update', 'projects', String(id), cur => {
          if (!cur && !base) return undefined;
          const t = Store.now();
          const start = cur || Object.assign({ name: 'Untitled project', description: '', thumb: '', createdAt: t }, clone(base));
          const next = Object.assign(start, p);
          next.id = String(id);
          if (!next.createdAt) next.createdAt = t;
          if (!next.updatedAt) next.updatedAt = t;
          if (!next.name) next.name = 'Untitled project';
          if ('doc' in p || !next.stats) next.stats = docStats(next.doc);
          return next;
        }));
        if (!rec) return null;
        announce('projects', 'put', { id: rec.id, updatedAt: rec.updatedAt });
        return stripDoc(rec);
      });
    },
    /** Delete a project and (unless opts.cascade === false) its versions and activity. */
    deleteProject(id, opts = {}) {
      if (!id) return Promise.resolve(false);
      return safeWrite('deleteProject', async () => {
        await call('del', 'projects', String(id));
        if (opts.cascade !== false) {
          await call('delBy', 'versions', 'projectId', String(id));
          await call('delBy', 'activity', 'projectId', String(id));
          announce('versions', 'clear', { projectId: String(id) });
          announce('activity', 'clear', { projectId: String(id) });
        }
        announce('projects', 'delete', { id: String(id) });
        return true;
      }, false);
    },

    /* ---------------------------------------------- versions ------------------------------------------------- */

    /** Versions of a project without their documents, newest first. */
    listVersions(projectId) {
      return safe('listVersions', [], async () => {
        if (!projectId) return [];
        const all = await call('getAllBy', 'versions', 'projectId', String(projectId));
        return all.map(stripDoc).sort(byField('createdAt'));
      });
    },
    /** Full version record incl. doc, or null. */
    getVersion(id) {
      return safe('getVersion', null, () => (id ? call('get', 'versions', String(id)) : null));
    },
    /** Insert / replace a version {id?, projectId, name, note, createdAt?, auto, revision, doc, thumb}. Resolves the
     *  record without doc (with `stats`), or null. */
    putVersion(v) {
      if (!isObj(v) || !v.projectId) return Promise.resolve(null);
      return safeWrite('putVersion', async () => {
        const rec = Object.assign({ name: 'Version', note: '', auto: false, revision: null, thumb: '' }, clone(v));
        rec.id = String(rec.id || PID.uid('v'));
        rec.projectId = String(rec.projectId);
        rec.createdAt = rec.createdAt || Store.now();
        rec.auto = !!rec.auto;
        if ('doc' in rec) rec.stats = docStats(rec.doc);
        await writeWithQuota(() => call('put', 'versions', rec));
        announce('versions', 'put', { id: rec.id, projectId: rec.projectId });
        return stripDoc(rec);
      });
    },
    /** Merge fields into a stored version (rename, note). Resolves the record without doc, or null. */
    updateVersion(id, patch) {
      if (!id || !isObj(patch)) return Promise.resolve(null);
      return safeWrite('updateVersion', async () => {
        const p = clone(patch);
        delete p.id; delete p.projectId;
        const rec = await writeWithQuota(() => call('update', 'versions', String(id), cur => (cur ? Object.assign(cur, p) : undefined)));
        if (!rec) return null;
        announce('versions', 'put', { id: rec.id, projectId: rec.projectId });
        return stripDoc(rec);
      });
    },
    deleteVersion(id) {
      if (!id) return Promise.resolve(false);
      return safeWrite('deleteVersion', async () => {
        const v = await call('get', 'versions', String(id));
        await call('del', 'versions', String(id));
        announce('versions', 'delete', { id: String(id), projectId: v ? v.projectId : null });
        return true;
      }, false);
    },
    /** Keep the newest `keep` automatic versions of a project; resolves the number deleted. */
    pruneAutoVersions(projectId, keep = Store.limits.autoVersionsPerProject) {
      return safe('pruneAutoVersions', 0, async () => {
        const list = (await call('getAllBy', 'versions', 'projectId', String(projectId))).filter(v => v.auto).sort(byField('createdAt'));
        const drop = list.slice(Math.max(0, keep)).map(v => v.id);
        if (!drop.length) return 0;
        await call('delMany', 'versions', drop);
        announce('versions', 'prune', { projectId: String(projectId), ids: drop });
        return drop.length;
      });
    },

    /* ---------------------------------------------- activity ------------------------------------------------- */

    /** Newest-first activity of a project. opts: {limit=200, before (time, exclusive), kinds:[...], query}. */
    listActivity(projectId, opts = {}) {
      return safe('listActivity', [], async () => {
        if (!projectId) return [];
        const limit = Math.max(1, +opts.limit || 200);
        const kinds = Array.isArray(opts.kinds) && opts.kinds.length ? new Set(opts.kinds) : null;
        const q = String(opts.query || '').trim().toLowerCase();
        const filter = kinds || q
          ? (r => (!kinds || kinds.has(r.kind)) && (!q || String(r.text || '').toLowerCase().includes(q) || String(r.kind).includes(q)))
          : null;
        return call('activityPage', String(projectId), opts.before, limit, filter);
      });
    },
    countActivity(projectId) {
      return safe('countActivity', 0, () => (projectId ? call('countBy', 'activity', 'projectId', String(projectId)) : 0));
    },
    /** Append an activity record {id, projectId, time, kind, text, data}. Resolves the record (or null). */
    addActivity(projectId, kind, text, data) {
      if (!projectId) return Promise.resolve(null);
      let t = Store.now();
      if (t <= lastActivityTime) t = lastActivityTime + 1; // strictly increasing within this tab: stable ordering
      lastActivityTime = t;
      const rec = {
        id: PID.uid('a'), projectId: String(projectId), time: t, kind: String(kind || 'edit'),
        text: String(text === undefined || text === null ? '' : text), data: isObj(data) ? clone(data) : {},
      };
      return safeWrite('addActivity', async () => {
        await writeWithQuota(() => call('put', 'activity', rec));
        announce('activity', 'add', { projectId: rec.projectId, record: rec });
        return rec;
      });
    },
    /** Replace an existing activity record (History uses it to merge repeated edits). */
    updateActivity(rec) {
      if (!isObj(rec) || !rec.id || !rec.projectId) return Promise.resolve(null);
      return safeWrite('updateActivity', async () => {
        const r = clone(rec);
        if (r.time > lastActivityTime) lastActivityTime = r.time;
        await writeWithQuota(() => call('put', 'activity', r));
        announce('activity', 'update', { projectId: r.projectId, record: r });
        return r;
      });
    },
    clearActivity(projectId) {
      if (!projectId) return Promise.resolve(false);
      return safeWrite('clearActivity', async () => {
        await call('delBy', 'activity', 'projectId', String(projectId));
        announce('activity', 'clear', { projectId: String(projectId) });
        return true;
      }, false);
    },
    /** Keep the newest `max` activity records of a project; resolves the number deleted. */
    pruneActivity(projectId, max = Store.limits.activityPerProject) {
      return safe('pruneActivity', 0, async () => {
        const n = await call('countBy', 'activity', 'projectId', String(projectId));
        if (n <= max) return 0;
        const all = (await call('getAllBy', 'activity', 'projectId', String(projectId))).sort(byTimeDesc);
        const drop = all.slice(max).map(r => r.id);
        await call('delMany', 'activity', drop);
        announce('activity', 'prune', { projectId: String(projectId), count: drop.length });
        return drop.length;
      });
    },

    /* ---------------------------------------------- library -------------------------------------------------- */

    /** Saved custom symbol definitions, sorted by name. */
    listLibrary() {
      return safe('listLibrary', [], async () => (await call('getAll', 'library')).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))));
    },
    putLibrarySymbol(def) {
      if (!isObj(def) || !def.id) return Promise.resolve(null);
      return safeWrite('putLibrarySymbol', async () => {
        const rec = clone(def);
        rec.id = String(rec.id);
        rec.updatedAt = rec.updatedAt || Store.now();
        await writeWithQuota(() => call('put', 'library', rec));
        announce('library', 'put', { id: rec.id });
        return rec;
      });
    },
    deleteLibrarySymbol(id) {
      if (!id) return Promise.resolve(false);
      return safeWrite('deleteLibrarySymbol', async () => {
        await call('del', 'library', String(id));
        announce('library', 'delete', { id: String(id) });
        return true;
      }, false);
    },

    /* ---------------------------------------------- meta ----------------------------------------------------- */

    getMeta(key) {
      return safe('getMeta', null, async () => {
        const r = await call('get', 'meta', String(key));
        return r ? r.value : null;
      });
    },
    setMeta(key, value) {
      return safeWrite('setMeta', async () => {
        await writeWithQuota(() => call('put', 'meta', { key: String(key), value: clone(value), time: Store.now() }));
        return true;
      }, false);
    },

    /* ---------------------------------------------- misc ----------------------------------------------------- */

    /** {usage, quota} in bytes when the browser reports it, else null. */
    estimate() {
      return safe('estimate', null, async () => {
        await ready();
        if (backend && backend.name === 'localstorage') {
          let chars = 0;
          const ls = backend.ls;
          for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k && k.startsWith(LS_PREFIX)) chars += k.length + (ls.getItem(k) || '').length; }
          return { usage: chars * 2, quota: 5 * 1024 * 1024 * 2 };
        }
        if (backend && backend.name === 'memory') return null;
        if (navigator.storage && navigator.storage.estimate) {
          const e = await navigator.storage.estimate();
          return { usage: e.usage || 0, quota: e.quota || 0 };
        }
        return null;
      });
    },
    /** Free space after a quota error. level 1: keep 5 auto versions per project; 2: keep 1 and trim activity to
     *  500; 3: no auto versions, activity 100, version thumbnails dropped. Resolves true when something was freed. */
    freeSpace(level = 1) {
      return safe('freeSpace', false, async () => { await ready(); return freeSpace(level); });
    },
  };

  /* ---------------------------------------------- internals -------------------------------------------------- */

  async function ready() {
    if (!backend) await Store.init();
    return backend;
  }

  /** Call a backend method; reopens a broken IndexedDB connection once, else switches to a fallback backend. */
  async function call(method, ...args) {
    await ready();
    const b = backend;
    try {
      return await b[method](...args);
    } catch (e) {
      if (b.name !== 'indexeddb' || !isBrokenConnection(e)) throw e;
      if (backend !== b) return backend[method](...args); // another call already switched
      let open = false;
      try {
        b.attach(await openIDB());
        open = true;
        return await b[method](...args);
      } catch (e2) {
        // the database opens again and only this cannot be read: a damaged record is no reason to leave all the others
        if (isQuotaError(e2) || (open && /^(get|count|activity)/.test(method))) throw e2;
        const ls = localStorageOrNull();
        backend = ls ? new MapBackend('localstorage', ls) : new MapBackend('memory', null);
        Store.backend = backend.name;
        Store.limits = Object.assign({}, DEFAULT_LIMITS[backend.name]);
        notice('failover', backend.name === 'memory'
          ? 'Lost access to browser storage — changes are kept in this tab only. Export your project to keep it.'
          : 'Lost access to IndexedDB — saving to local storage instead.', 'warn', 10000);
        console.warn('[PID.Store] switched backend to', backend.name, 'after', e2);
        return backend[method](...args);
      }
    }
  }

  /** Run a read; any failure resolves `fallback`. */
  async function safe(what, fallback, fn) {
    try {
      const v = await fn();
      return v === undefined ? fallback : v;
    } catch (e) {
      console.warn(`[PID.Store] ${what} failed:`, e);
      return fallback;
    }
  }
  /** Run a write; a failure is reported to the user and resolves `fallback` (null). */
  async function safeWrite(what, fn, fallback = null) {
    try {
      return await fn();
    } catch (e) {
      console.warn(`[PID.Store] ${what} failed:`, e);
      if (isQuotaError(e)) {
        notice('quota-fail', 'Could not save: browser storage is full. Export the projects you want to keep (File › Export), then delete old projects or versions.', 'error', 12000, 15000);
      } else {
        notice('write-fail', `Saving failed (${(e && (e.message || e.name)) || 'storage error'}).`, 'error', 8000, 15000);
      }
      return fallback;
    }
  }

  let freeing = null;
  /** Perform a write; on a quota error free space step by step and retry. */
  async function writeWithQuota(op) {
    try {
      return await op();
    } catch (e) {
      if (!isQuotaError(e)) throw e;
      notice('quota', 'Browser storage is full — old automatic versions were removed to make room. Tip: export the projects you want to keep (File › Export) and delete projects you no longer need.', 'warn', 12000, 60000);
      let lastErr = e;
      for (let level = 1; level <= 3; level++) {
        if (!freeing) freeing = freeSpace(level).finally(() => { freeing = null; });
        await freeing;
        try { return await op(); } catch (e2) {
          if (!isQuotaError(e2)) throw e2;
          lastErr = e2;
        }
      }
      throw lastErr;
    }
  }

  async function freeSpace(level) {
    const b = backend;
    let freed = 0;
    const keepAuto = level === 1 ? 5 : level === 2 ? 1 : 0;
    const versions = await b.getAll('versions');
    const byProject = new Map();
    versions.forEach(v => { if (v.auto) (byProject.get(v.projectId) || byProject.set(v.projectId, []).get(v.projectId)).push(v); });
    const drop = [];
    byProject.forEach(list => { list.sort(byField('createdAt')); list.slice(keepAuto).forEach(v => drop.push(v.id)); });
    if (drop.length) { await b.delMany('versions', drop); freed += drop.length; }
    if (level >= 2) {
      const keepAct = level === 2 ? 500 : 100;
      const acts = await b.getAll('activity');
      const per = new Map();
      acts.forEach(a => (per.get(a.projectId) || per.set(a.projectId, []).get(a.projectId)).push(a));
      const dropA = [];
      per.forEach(list => { list.sort(byTimeDesc); list.slice(keepAct).forEach(a => dropA.push(a.id)); });
      if (dropA.length) { await b.delMany('activity', dropA); freed += dropA.length; }
      if (dropA.length) announce('activity', 'prune', { projectId: null, count: dropA.length });
    }
    if (level >= 3) {
      const rest = (await b.getAll('versions')).filter(v => v.thumb);
      for (const v of rest) {
        v.thumb = '';
        try { await b.put('versions', v); freed++; } catch (e) { /* still full */ }
      }
    }
    if (freed) {
      console.info(`[PID.Store] freed space (level ${level}): ${freed} records`);
      announce('versions', 'prune', { projectId: null });
    }
    return freed > 0;
  }

  /** IndexedDB works again: move records that were saved to local storage while it was unavailable into it. */
  async function adoptLocalRecords(idb) {
    const ls = localStorageOrNull();
    if (!ls) return 0;
    const keys = [];
    for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (parseLsKey(k)) keys.push(k); }
    let moved = 0;
    for (const k of keys) {
      const p = parseLsKey(k);
      let rec = null;
      try { rec = JSON.parse(ls.getItem(k)); } catch (e) { rec = null; }
      if (!isObj(rec)) continue; // cannot be read: leave it where it is
      if (keyOf(p.store, rec) !== undefined) {
        const cur = await idb.get(p.store, keyOf(p.store, rec));
        if (!cur || stamp(rec) > stamp(cur)) await idb.put(p.store, rec); // a failure keeps the local copy
        moved++;
      }
      try { ls.removeItem(k); } catch (e) { /* ignore */ }
    }
    if (moved) console.info(`[PID.Store] moved ${moved} records from local storage into IndexedDB`);
    return moved;
  }

  /* ---------------------------------------------- change announcements -------------------------------------- */

  const BUS_EVENT = { projects: 'projects:change', versions: 'versions:change', activity: 'activity:change', library: 'library:stored' };

  function announce(store, op, detail, remote = false) {
    const e = Object.assign({ store, op, remote }, detail);
    PID.bus.emit(BUS_EVENT[store], e);
    if (!remote && channel) {
      const msg = Object.assign({ tab: TAB_ID, store, op }, detail);
      if (msg.record) msg.record = { id: msg.record.id, projectId: msg.record.projectId }; // keep messages small
      try { channel.postMessage(msg); } catch (err) { /* ignore */ }
    }
  }

  /** Bring the local-storage cache up to date with a write another tab announced. */
  function refreshFromRemote(m) {
    if (!backend || backend.name !== 'localstorage') return;
    const key = m.store === 'activity' ? (m.record && m.record.id) : m.id;
    if (key && (m.op === 'put' || m.op === 'add' || m.op === 'update' || m.op === 'delete')) backend.refresh(m.store, key);
    else backend.refresh(m.store);
  }

  function setupSync() {
    // tell other tabs about writes (BroadcastChannel); they re-emit the bus events with remote: true
    try {
      if (!channel && typeof BroadcastChannel === 'function') {
        channel = new BroadcastChannel('pid-designer');
        channel.onmessage = ev => {
          const m = ev && ev.data;
          if (!m || m.tab === TAB_ID || !BUS_EVENT[m.store]) return;
          if (!backend || backend.name === 'memory') return; // nothing shared
          try { refreshFromRemote(m); } catch (e) { /* ignore */ }
          const detail = Object.assign({}, m);
          delete detail.tab; delete detail.store; delete detail.op;
          announce(m.store, m.op, detail, true);
        };
      }
    } catch (e) { channel = null; }
    // local storage: keep the cache in sync with other tabs
    if (!storageListener) {
      storageListener = ev => {
        if (!backend || backend.name !== 'localstorage' || !ev.key) return;
        if (ev.storageArea && ev.storageArea !== backend.ls) return;
        backend.applyRemote(ev.key);
      };
      window.addEventListener('storage', storageListener);
    }
  }

  PID.Store = Store;
})(window.PID);
