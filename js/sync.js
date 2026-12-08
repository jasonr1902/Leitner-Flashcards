// Supabase sync over plain fetch (no supabase-js).
// Auth: email + password → access/refresh tokens kept in localStorage.
// Data: one `items` table; push dirty records, pull rows changed since the cursor.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config.js';
import * as store from './store.js';

const listeners = new Set();
let state = { state: 'idle', error: null };
let running = null;
let again = false;
let timer = null;

export const configured = () => !!(SUPABASE_URL && SUPABASE_ANON_KEY);
const base = () => SUPABASE_URL.replace(/\/+$/, '');
const auth = () => store.meta('auth');

export function onStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function setState(s, error = null) {
  state = { state: s, error };
  for (const fn of listeners) fn(status());
}
export function status() {
  const a = auth();
  return {
    configured: configured(),
    signedIn: !!a,
    email: a?.user?.email || null,
    lastSync: store.meta('lastSync'),
    pending: store.dirty().length,
    ...state
  };
}

// ---------- Auth ----------
async function tokenRequest(grant, body) {
  const res = await fetch(`${base()}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error_description || json.msg || json.message || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const a = {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expires_at: Date.now() + (json.expires_in || 3600) * 1000,
    user: { id: json.user.id, email: json.user.email }
  };
  store.meta('auth', a);
  return a;
}

export async function signIn(email, password) {
  if (!configured()) throw new Error('Sync is not configured. Fill in config.js first.');
  const prev = auth();
  const a = await tokenRequest('password', { email, password });
  if (!prev || prev.user.id !== a.user.id) store.meta('cursor', null); // pull everything
  setState('idle');
  sync();
  return a;
}

export async function signOut() {
  const a = auth();
  if (a) {
    fetch(`${base()}/auth/v1/logout`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${a.access_token}` }
    }).catch(() => {});
  }
  store.meta('auth', null);
  setState('idle');
}

async function accessToken(force = false) {
  const a = auth();
  if (!a) throw new Error('Not signed in');
  if (!force && a.expires_at - 60_000 > Date.now()) return a.access_token;
  try {
    return (await tokenRequest('refresh_token', { refresh_token: a.refresh_token })).access_token;
  } catch (e) {
    if (e.status === 400 || e.status === 401) {
      store.meta('auth', null); // refresh token is dead: sign in again
      throw new Error('Session expired. Sign in again in Settings.');
    }
    throw e;
  }
}

async function api(path, { method = 'GET', body, prefer } = {}, retried = false) {
  const headers = {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${await accessToken(retried)}`,
    'Content-Type': 'application/json'
  };
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${base()}/rest/v1/${path}`, { method, headers, body });
  if (res.status === 401 && !retried) return api(path, { method, body, prefer }, true);
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new Error(json.message || `Sync failed (${res.status})`);
  }
  return method === 'GET' ? res.json() : null;
}

// ---------- Sync ----------
/** Run a sync now. Concurrent calls coalesce into one extra pass. */
export function sync() {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do { again = false; await syncOnce(); } while (again);
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Sync after `ms` of quiet (debounced). */
export function schedule(ms = 3000) {
  clearTimeout(timer);
  timer = setTimeout(() => sync(), ms);
}

async function syncOnce() {
  if (!configured() || !auth()) return;
  if (!navigator.onLine) { setState('offline'); return; }
  setState('busy');
  try {
    await push();
    await pull();
    store.meta('lastSync', Date.now());
    setState('ok');
  } catch (e) {
    console.warn('Sync error', e);
    setState(navigator.onLine ? 'error' : 'offline', e.message);
  }
}

async function push() {
  const recs = store.dirty();
  if (!recs.length) return;
  const userId = auth().user.id;
  let rows = [], batch = [], size = 0;
  const flush = async () => {
    if (!rows.length) return;
    await api('items?on_conflict=user_id,id', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=minimal',
      body: JSON.stringify(rows)
    });
    await store.markClean(batch);
    rows = []; batch = []; size = 0;
  };
  for (const rec of recs) {
    const data = { ...rec };
    delete data.dirty;
    const row = { user_id: userId, id: rec.id, kind: rec.kind, data, updated_at: rec.updatedAt, deleted: !!rec.deleted };
    const s = JSON.stringify(row).length;
    if (rows.length && (size + s > 900_000 || rows.length >= 500)) await flush();
    rows.push(row); batch.push(rec); size += s;
  }
  await flush();
}

async function pull() {
  const cursor = store.meta('cursor');
  // 10 s overlap guards against rows committed slightly out of order.
  const since = cursor ? new Date(new Date(cursor).getTime() - 10_000).toISOString() : null;
  const PAGE = 500;
  let offset = 0;
  let maxSeen = cursor ? new Date(cursor).getTime() : 0;
  for (;;) {
    let q = `items?select=id,kind,data,updated_at,deleted,server_updated_at&order=server_updated_at.asc,id.asc&limit=${PAGE}&offset=${offset}`;
    if (since) q += `&server_updated_at=gt.${encodeURIComponent(since)}`;
    const rows = await api(q);
    const apply = [];
    for (const row of rows) {
      maxSeen = Math.max(maxSeen, new Date(row.server_updated_at).getTime());
      const remoteTs = Number(row.updated_at);
      const local = store.getRaw(row.id);
      if (local && (local.updatedAt || 0) >= remoteTs) continue; // local copy is as new or newer
      const rec = { ...(row.data || {}), id: row.id, kind: row.kind, updatedAt: remoteTs, deleted: !!row.deleted };
      delete rec.dirty;
      apply.push(rec);
    }
    await store.applyRemote(apply);
    if (rows.length < PAGE) break;
    offset += PAGE;
  }
  if (maxSeen) store.meta('cursor', new Date(maxSeen).toISOString());
}

/** Wire automatic syncing: start, edits, background, reconnect. */
export function autoSync() {
  if (!configured()) return;
  store.onChange(({ fromSync }) => { if (!fromSync) schedule(3000); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sync(); });
  window.addEventListener('online', () => sync());
  window.addEventListener('offline', () => setState('offline'));
  sync();
}
