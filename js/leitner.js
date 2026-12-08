// Leitner scheduling. Box 0 = new (never studied). Got it → box + 1 (max 5).
// Missed → box 1. A card is due from local midnight of its due day.
import * as store from './store.js';

export const MAX_BOX = 5;
export const INTERVAL_DAYS = [0, 1, 3, 7, 14, 30]; // indexed by box

export function startOfDay(t = Date.now()) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Midnight `n` days after `t`, DST-safe. */
export function addDays(t, n) {
  const d = new Date(startOfDay(t));
  d.setDate(d.getDate() + n);
  return d.getTime();
}

export function dayKey(t = Date.now()) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function boxOf(cardId) {
  const p = store.prog(cardId);
  return p ? p.box || 0 : 0;
}

export function isDue(p, now = Date.now()) {
  return !!p && p.box > 0 && p.due <= now;
}

/** New cards first studied today in this set (for the daily limit). */
export function newStudiedToday(setId) {
  const today = dayKey();
  return store.list('prog', (p) => p.setId === setId && p.firstSeen && dayKey(p.firstSeen) === today).length;
}

export function newLeftToday(setId) {
  const limit = Number(store.settings().newPerDay) || 0;
  return Math.max(0, limit - newStudiedToday(setId));
}

export function summary(setId, now = Date.now()) {
  const cs = store.cards(setId);
  const boxes = [0, 0, 0, 0, 0, 0];
  let due = 0;
  for (const c of cs) {
    const p = store.prog(c.id);
    const b = p ? p.box || 0 : 0;
    boxes[b]++;
    if (isDue(p, now)) due++;
  }
  const total = cs.length;
  const mastery = total ? boxes.reduce((s, n, b) => s + n * b, 0) / (total * MAX_BOX) : 0;
  const newCount = boxes[0];
  return { total, due, newCount, newAvailable: Math.min(newCount, newLeftToday(setId)), boxes, mastery };
}

function shuffleInPlace(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Build a study queue of card ids.
 * mode 'due': due cards (lowest box first) + today's allowance of new cards.
 * mode 'all': every card in order (practice; schedule untouched).
 */
export function buildQueue(setIds, { mode = 'due', shuffle = false } = {}) {
  const now = Date.now();
  let due = [];
  let fresh = [];
  for (const setId of setIds) {
    const cs = store.cards(setId);
    if (mode === 'all') { due.push(...cs.map((c) => c.id)); continue; }
    let allowance = newLeftToday(setId);
    for (const c of cs) {
      const p = store.prog(c.id);
      if (isDue(p, now)) due.push({ id: c.id, box: p.box, due: p.due });
      else if ((!p || !p.box) && allowance > 0) { fresh.push(c.id); allowance--; }
    }
  }
  if (mode !== 'all') {
    due.sort((a, b) => a.box - b.box || a.due - b.due);
    due = due.map((d) => d.id);
  }
  const q = [...due, ...fresh];
  return shuffle ? shuffleInPlace(q) : q;
}

/**
 * Record an answer and return the updated progress record (not yet saved).
 * retry = the card was already missed earlier in this session: count the
 * review but leave it in box 1, due tomorrow.
 */
export function answer(card, correct, { retry = false } = {}) {
  const now = Date.now();
  const prev = store.prog(card.id);
  const p = prev
    ? { ...prev }
    : { id: 'p:' + card.id, kind: 'prog', cardId: card.id, setId: card.setId, box: 0, reviews: 0, correct: 0, firstSeen: now };
  p.setId = card.setId;
  p.reviews = (p.reviews || 0) + 1;
  p.lastSeen = now;
  if (correct) {
    p.correct = (p.correct || 0) + 1;
    if (!retry) {
      p.box = Math.min((p.box || 0) + 1, MAX_BOX);
      p.due = addDays(now, INTERVAL_DAYS[p.box]);
    }
  } else {
    p.box = 1;
    p.due = addDays(now, INTERVAL_DAYS[1]);
  }
  return p;
}

export function intervalLabel(box) {
  const d = INTERVAL_DAYS[box];
  return d === 1 ? '1 day' : `${d} days`;
}
