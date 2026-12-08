// JSON import/export for sets, plus full backups.
import * as store from './store.js';

export const BACKUP_FORMAT = 'leitner-flashcards-backup';

export const FORMAT_EXAMPLE = `{
  "name": "Spanish basics",
  "cards": [
    { "front": "hola", "back": "hello" },
    { "front": "gracias", "back": "thank you" },
    { "front": "el perro", "back": "the dog",
      "backImage": "https://example.com/dog.jpg" }
  ]
}`;

export const FORMAT_NOTES = [
  'One set per object: "name" plus a "cards" list.',
  'Each card needs "front" and "back" (text, line breaks allowed with \\n).',
  'Optional "frontImage" / "backImage": an image URL or a data: URL.',
  'Several sets at once: put the set objects in a list [ {...}, {...} ], or use { "sets": [ ... ] }.',
  'Shortcut: a card can be a pair ["front", "back"].',
  'Importing a set whose name already exists lets you merge: cards are matched by front text, changed backs are updated, new cards are added, and progress is kept.'
];

function str(v) { return v == null ? '' : String(v); }

function normCard(c) {
  if (Array.isArray(c)) return { front: str(c[0]).trim(), back: str(c[1]).trim() };
  if (!c || typeof c !== 'object') return null;
  const front = str(c.front ?? c.term ?? c.question ?? c.q).trim();
  const back = str(c.back ?? c.definition ?? c.answer ?? c.a).trim();
  const out = { front, back };
  const fi = c.frontImage ?? c.frontImg;
  const bi = c.backImage ?? c.backImg;
  if (fi) out.frontImg = str(fi);
  if (bi) out.backImg = str(bi);
  return out;
}

function normSet(s, i) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.cards)) {
    throw new Error(`Set ${i + 1}: expected an object with a "cards" list.`);
  }
  const cards = s.cards.map(normCard).filter((c) => c && (c.front || c.back || c.frontImg || c.backImg));
  return { name: str(s.name || s.title).trim() || `Imported set ${i + 1}`, cards };
}

/** Parse text into { kind: 'sets', sets } or { kind: 'backup', items }. Throws with a readable message. */
export function parse(text) {
  let data;
  try { data = JSON.parse(text); }
  catch (e) { throw new Error('Not valid JSON: ' + e.message); }
  if (data && data.format === BACKUP_FORMAT && Array.isArray(data.items)) return { kind: 'backup', items: data.items };
  let raw;
  if (Array.isArray(data)) raw = data;
  else if (data && Array.isArray(data.sets)) raw = data.sets;
  else raw = [data];
  const sets = raw.map(normSet);
  if (!sets.length) throw new Error('No sets found.');
  return { kind: 'sets', sets };
}

export function findSetByName(name) {
  const n = name.trim().toLowerCase();
  return store.sets().find((s) => s.name.trim().toLowerCase() === n) || null;
}

/** Create a new set from a normalized set. */
export async function createSet(ns) {
  const now = Date.now();
  const order = store.sets().reduce((m, s) => Math.max(m, s.order ?? 0), 0) + 1;
  const set = { id: store.uid(), kind: 'set', name: ns.name, order, createdAt: now };
  const cards = ns.cards.map((c, i) => ({ id: store.uid(), kind: 'card', setId: set.id, createdAt: now + i, ...c }));
  await store.put(set, ...cards);
  return { set, added: cards.length, updated: 0 };
}

/** Merge into an existing set: match by front text, keep progress. */
export async function mergeSet(set, ns) {
  const existing = new Map(store.cards(set.id).map((c) => [c.front.trim().toLowerCase(), c]));
  const now = Date.now();
  const writes = [];
  let added = 0, updated = 0;
  ns.cards.forEach((c, i) => {
    const key = c.front.trim().toLowerCase();
    const cur = key ? existing.get(key) : null;
    if (cur) {
      const next = { ...cur, back: c.back };
      if (c.frontImg) next.frontImg = c.frontImg;
      if (c.backImg) next.backImg = c.backImg;
      if (next.back !== cur.back || next.frontImg !== cur.frontImg || next.backImg !== cur.backImg) {
        writes.push(next);
        updated++;
      }
    } else {
      writes.push({ id: store.uid(), kind: 'card', setId: set.id, createdAt: now + i, ...c });
      added++;
    }
  });
  if (writes.length) await store.put(...writes);
  return { set, added, updated };
}

export function exportSet(setId) {
  const set = store.get(setId);
  const cards = store.cards(setId).map((c) => {
    const o = { front: c.front, back: c.back };
    if (c.frontImg) o.frontImage = c.frontImg;
    if (c.backImg) o.backImage = c.backImg;
    return o;
  });
  return { name: set.name, cards };
}

export function backup() {
  const items = store.allRaw().filter((r) => !r.deleted).map((r) => {
    const c = { ...r };
    delete c.dirty;
    return c;
  });
  return { format: BACKUP_FORMAT, exportedAt: new Date().toISOString(), items };
}

/** Restore a backup: newer records win, nothing local is deleted. */
export async function restore(items) {
  const writes = [];
  for (const r of items) {
    if (!r || !r.id || !r.kind) continue;
    const cur = store.getRaw(r.id);
    if (!cur || (r.updatedAt || 0) > (cur.updatedAt || 0)) writes.push(r);
  }
  if (writes.length) await store.put(...writes);
  return writes.length;
}

export function download(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function safeFilename(name) {
  return (name || 'set').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'set';
}
