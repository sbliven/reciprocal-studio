// Browser-local workspace: sketches, their renders and the autosaved draft in
// IndexedDB. If IndexedDB is missing or throws, the same API runs in memory and
// `persistent` is false (the UI shows that saving is off).
//
// sketch record: {id, name, notes, tags[], created, modified, schemaVersion, engine, state, thumb: Blob|null}
// drafts: 'draft' (the autosaved working document) and 'aside-<date>' (drafts that failed to open at boot)
// render record: {id, sketchId, created, kind, mime, name, blob, thumb: Blob|null, state, render, engine}

const DB_NAME = 'reciprocal-studio';
const DB_VERSION = 1;

let idCounter = 0;
export function newId(prefix = 's') {
  const r = globalThis.crypto?.randomUUID?.();
  return `${prefix}_${r ? r.slice(0, 8) + r.slice(9, 13) : Date.now().toString(36) + (++idCounter).toString(36)}`;
}

function friendly(e) {
  const name = e?.name || '';
  if (name === 'QuotaExceededError' || /quota/i.test(e?.message || '')) {
    const err = new Error('Browser storage is full. Delete some renders (videos are large) or export the workspace, then try again.');
    err.quota = true;
    return err;
  }
  return e instanceof Error ? e : new Error(String(e));
}

// Newest first. Records are sorted before anything checks them, so a non-string date must not throw.
const stamp = (r, k) => (typeof r?.[k] === 'string' ? r[k] : '');
const newest = (k) => (x, y) => stamp(y, k).localeCompare(stamp(x, k));

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(friendly(r.error)); });

class IDBWorkspace {
  constructor(db) { this.db = db; this.persistent = true; this.reason = null; }
  async run(stores, mode, fn) {
    const tx = this.db.transaction(stores, mode);
    const done = new Promise((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(friendly(tx.error));
      tx.onabort = () => rej(friendly(tx.error));
    });
    const out = await fn(...(Array.isArray(stores) ? stores : [stores]).map((s) => tx.objectStore(s)));
    await done;
    return out;
  }
  listSketches() { return this.run('sketches', 'readonly', (s) => req(s.getAll())).then((a) => a.sort(newest('modified'))); }
  getSketch(id) { return this.run('sketches', 'readonly', (s) => req(s.get(id))); }
  putSketch(rec) { return this.run('sketches', 'readwrite', (s) => req(s.put(rec))).then(() => rec); }
  async deleteSketch(id) {
    return this.run(['sketches', 'renders'], 'readwrite', async (s, r) => {
      const sketch = await req(s.get(id));
      const renders = await req(r.index('sketchId').getAll(id));
      s.delete(id);
      for (const x of renders) r.delete(x.id);
      return { sketch, renders };
    });
  }
  restore({ sketch, renders = [] }) {
    return this.run(['sketches', 'renders'], 'readwrite', (s, r) => { if (sketch) s.put(sketch); for (const x of renders) r.put(x); });
  }
  listRenders(sketchId) { return this.run('renders', 'readonly', (r) => req(sketchId ? r.index('sketchId').getAll(sketchId) : r.getAll())).then((a) => a.sort(newest('created'))); }
  getRender(id) { return this.run('renders', 'readonly', (r) => req(r.get(id))); }
  putRender(rec) { return this.run('renders', 'readwrite', (r) => req(r.put(rec))).then(() => rec); }
  async deleteRender(id) { return this.run('renders', 'readwrite', async (r) => { const rec = await req(r.get(id)); r.delete(id); return rec; }); }
  getDraft() { return this.run('drafts', 'readonly', (d) => req(d.get('draft'))); }
  putDraft(draft) {
    return this.run('drafts', 'readwrite', (d) => {
      const done = req(d.put({ ...draft, id: 'draft' }));
      d.transaction.commit?.(); // commit without waiting for the reply: helps a write made as the page goes away
      return done;
    });
  }
  /** Keep a draft that could not be opened under its own key (it is not deleted), so boot no longer loads it. */
  setAsideDraft(draft) {
    return this.run('drafts', 'readwrite', (d) => { d.put({ ...draft, id: `aside-${new Date().toISOString()}` }); d.delete('draft'); });
  }
}

class MemoryWorkspace {
  constructor(reason) { this.persistent = false; this.reason = reason; this.s = new Map(); this.r = new Map(); this.d = null; }
  async listSketches() { return [...this.s.values()].sort(newest('modified')); }
  async getSketch(id) { return this.s.get(id); }
  async putSketch(rec) { this.s.set(rec.id, rec); return rec; }
  async deleteSketch(id) {
    const sketch = this.s.get(id);
    const renders = [...this.r.values()].filter((x) => x.sketchId === id);
    this.s.delete(id);
    renders.forEach((x) => this.r.delete(x.id));
    return { sketch, renders };
  }
  async restore({ sketch, renders = [] }) { if (sketch) this.s.set(sketch.id, sketch); renders.forEach((x) => this.r.set(x.id, x)); }
  async listRenders(sketchId) { return [...this.r.values()].filter((x) => !sketchId || x.sketchId === sketchId).sort(newest('created')); }
  async getRender(id) { return this.r.get(id); }
  async putRender(rec) { this.r.set(rec.id, rec); return rec; }
  async deleteRender(id) { const rec = this.r.get(id); this.r.delete(id); return rec; }
  async getDraft() { return this.d; }
  async putDraft(draft) { this.d = { ...draft, id: 'draft' }; }
  async setAsideDraft(draft) { this.aside = [...(this.aside || []), draft]; this.d = null; }
}

export async function openWorkspace({ timeoutMs = 3000 } = {}) {
  try {
    if (typeof indexedDB === 'undefined' || !indexedDB) throw new Error('IndexedDB is not available here');
    const db = await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('IndexedDB did not open in time')), timeoutMs);
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('sketches')) db.createObjectStore('sketches', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('renders')) db.createObjectStore('renders', { keyPath: 'id' }).createIndex('sketchId', 'sketchId');
        if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'id' });
      };
      r.onsuccess = () => { clearTimeout(t); res(r.result); };
      r.onerror = () => { clearTimeout(t); rej(r.error || new Error('IndexedDB open failed')); };
      r.onblocked = () => { clearTimeout(t); rej(new Error('IndexedDB is blocked by another tab')); };
    });
    const ws = new IDBWorkspace(db);
    await ws.getDraft(); // probe: throws in some sandboxed contexts
    return ws;
  } catch (e) {
    return new MemoryWorkspace(e?.message || String(e));
  }
}

export async function storageUsage() {
  try {
    const e = await navigator.storage?.estimate?.();
    return e ? { usage: e.usage || 0, quota: e.quota || 0 } : null;
  } catch (e) { return null; }
}

/** Small preferences only (last-open sketch id etc.). */
export const prefs = {
  get(k, d = null) { try { const v = localStorage.getItem('reciprocal-studio/' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('reciprocal-studio/' + k, JSON.stringify(v)); } catch (e) { /* unavailable */ } },
};
