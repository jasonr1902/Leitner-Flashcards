// Local-first storage. Every record lives in one IndexedDB object store and is
// mirrored in memory (personal scale: a few thousand records at most).
// Record shape: { id, kind, updatedAt, deleted, dirty?, ...fields }
//   kind: 'set' | 'card' | 'prog' | 'log' | 'mile'

const DB_NAME = 'flashcards';
const STORE = 'items';
let db = null;
const items = new Map();
const listeners = new Set();

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function open() {
  db = await new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const all = await req(db.transaction(STORE).objectStore(STORE).getAll());
  for (const rec of all) items.set(rec.id, rec);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

function writeAll(recs) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const os = tx.objectStore(STORE);
    for (const r of recs) os.put(r);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function notify(fromSync) { for (const fn of listeners) fn({ fromSync }); }

export const uid = () =>
  (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2));

export function get(id) {
  const r = items.get(id);
  return r && !r.deleted ? r : null;
}
export function getRaw(id) { return items.get(id) || null; }

export function list(kind, filter) {
  const out = [];
  for (const r of items.values()) {
    if (r.kind === kind && !r.deleted && (!filter || filter(r))) out.push(r);
  }
  return out;
}

export function sets() { return list('set').sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt - b.createdAt); }
export function cards(setId) { return list('card', (c) => c.setId === setId).sort((a, b) => a.createdAt - b.createdAt); }
export function prog(cardId) { return get('p:' + cardId); }
export function logs() { return list('log'); }

/** Save local edits. Stamps updatedAt and marks dirty for sync. */
export async function put(...recs) {
  const now = Date.now();
  const out = recs.map((r) => {
    // Strictly increasing per record so last-write-wins never ties with an older copy.
    const prev = items.get(r.id);
    const ts = prev && prev.updatedAt >= now ? prev.updatedAt + 1 : now;
    return { ...r, updatedAt: ts, dirty: 1 };
  });
  for (const r of out) items.set(r.id, r);
  await writeAll(out);
  notify(false);
  return out.length === 1 ? out[0] : out;
}

/** Soft delete (tombstone) so the delete syncs. Heavy fields are dropped. */
export async function remove(...ids) {
  const recs = [];
  for (const id of ids) {
    const r = items.get(id);
    if (!r || r.deleted) continue;
    const t = { id: r.id, kind: r.kind, deleted: true };
    if (r.setId) t.setId = r.setId;
    if (r.cardId) t.cardId = r.cardId;
    recs.push(t);
  }
  if (recs.length) await put(...recs);
}

/** Apply records that came from the server (already resolved as newer). */
export async function applyRemote(recs) {
  if (!recs.length) return;
  for (const r of recs) items.set(r.id, r);
  await writeAll(recs);
  notify(true);
}

export function dirty() {
  const out = [];
  for (const r of items.values()) if (r.dirty) out.push(r);
  return out;
}

/** Clear the dirty flag on records whose updatedAt still matches what was pushed. */
export async function markClean(pushed) {
  const changed = [];
  for (const p of pushed) {
    const cur = items.get(p.id);
    if (cur && cur.dirty && cur.updatedAt === p.updatedAt) {
      const c = { ...cur };
      delete c.dirty;
      items.set(c.id, c);
      changed.push(c);
    }
  }
  if (changed.length) await writeAll(changed);
}

export function allRaw() { return [...items.values()]; }

export async function clearAll() {
  items.clear();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  notify(false);
}

// ---------- Device settings (localStorage, not synced) ----------
const SETTINGS_KEY = 'fc.settings';
const DEFAULTS = { theme: 'system', size: 'm', sound: true, haptics: true, newPerDay: 20, reverse: false, shuffle: false };
let settingsCache = null;

export function settings() {
  if (!settingsCache) {
    try { settingsCache = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; }
    catch { settingsCache = { ...DEFAULTS }; }
  }
  return settingsCache;
}
export function setSetting(key, value) {
  settingsCache = { ...settings(), [key]: value };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settingsCache));
}

export function meta(key, value) {
  const k = 'fc.meta.' + key;
  if (value === undefined) {
    const v = localStorage.getItem(k);
    return v == null ? null : JSON.parse(v);
  }
  if (value === null) localStorage.removeItem(k);
  else localStorage.setItem(k, JSON.stringify(value));
}
