// Points, levels and milestones. Everything comes from synced records: study
// logs keep counts of each kind of answer, and milestones are 'mile' records
// with fixed ids, so two devices never create two copies. Points are worked out
// from those counts with the values below, so changing a value re-scores all
// past study too.
import * as store from './store.js';
import * as L from './leitner.js';

/** Points per answer before the streak bonus: [Got it, Missed]. */
export const POINTS = {
  review: [10, 4], // the card was due: the reviews that make memory stick
  new: [5, 2],     // first time studying a card
  early: [3, 1],   // Study ahead: the card wasn't due yet
  again: [1, 0]    // same day again: Review today, or a retry after a miss
};
export const CLEAR_BONUS = 50;      // finish every due card in a set (once a day per set)
export const STREAK_STEP = 0.1;     // +10% for each day in a row on a set…
export const STREAK_CAP_DAYS = 11;  // …up to double at 11 days
export const BONUS = { learnedPerCard: 10, masteredPerCard: 50, streakPerDay: 25, cardsPerCard: 2 };
export const STREAK_GOALS = [3, 7, 14, 30, 60, 100, 180, 365];
export const CARD_GOALS = [25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

// ---------- Levels ----------
/** Each level costs LEVEL_STEP × the current level, so level L starts at 150·L·(L−1). */
export const LEVEL_STEP = 300;
export const levelStart = (level) => (LEVEL_STEP / 2) * level * (level - 1);

export function levelInfo(points) {
  let level = Math.max(1, Math.floor((1 + Math.sqrt(1 + (8 / LEVEL_STEP) * Math.max(0, points))) / 2));
  while (levelStart(level + 1) <= points) level++;
  while (level > 1 && levelStart(level) > points) level--;
  const start = levelStart(level);
  const next = levelStart(level + 1);
  return { level, points, start, next, need: next - points, frac: (points - start) / (next - start) };
}

// ---------- Points ----------
/** Points for a study log, from its answer counts (`tally`) and streak bonus (`mult`). */
export function logPoints(l) {
  if (l.tally) {
    let base = l.cleared ? CLEAR_BONUS : 0;
    for (const [kind, n] of Object.entries(l.tally)) {
      const v = POINTS[kind];
      if (v && n) base += (n[0] || 0) * v[0] + (n[1] || 0) * v[1];
    }
    return Math.round(base * (l.mult || 1));
  }
  // Logs from before points existed can't tell new cards from due ones:
  // count every answer at the new-card rate.
  const right = l.correct || 0;
  const wrong = Math.max(0, (l.reviewed || 0) - right);
  const [g, m] = l.mode === 'all' ? POINTS.again : POINTS.new;
  return right * g + wrong * m;
}

/** Bonus points for a milestone. */
export function milePoints(m) {
  switch (m.type) {
    case 'learned': return BONUS.learnedPerCard * (m.cards || 0);
    case 'mastered': return BONUS.masteredPerCard * (m.cards || 0);
    case 'streak': return BONUS.streakPerDay * (m.days || 0);
    case 'cards': return BONUS.cardsPerCard * (m.count || 0);
    default: return 0;
  }
}

export function totalPoints() {
  let t = 0;
  for (const l of store.logs()) t += logPoints(l);
  for (const m of store.list('mile')) t += milePoints(m);
  return t;
}

export function pointsOn(day) {
  let t = 0;
  for (const l of store.logs()) if (l.day === day) t += logPoints(l);
  for (const m of store.list('mile')) if (L.dayKey(m.at) === day) t += milePoints(m);
  return t;
}

/** What an answer counts as, judged before the answer is saved. */
export function kindOf(card, { mode, retry = false, now = Date.now() }) {
  if (retry || mode === 'today') return 'again';
  const p = store.prog(card.id);
  if (!p || !p.box) return 'new';
  if (L.seenToday(p, now)) return 'again';
  return p.due > now ? 'early' : 'review';
}

export const clearedToday = (setId) => {
  const d = L.dayKey();
  return store.list('log', (l) => l.setId === setId && l.day === d && l.cleared).length > 0;
};

// ---------- Streaks ----------
const keyTime = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
const nextKey = (k) => L.dayKey(L.addDays(keyTime(k), 1));

function studyDays(setId) {
  const days = new Set();
  for (const l of store.logs()) if (l.reviewed > 0 && (!setId || l.setId === setId)) days.add(l.day);
  return days;
}

/** Days in a row, ending today, or yesterday if today isn't studied yet. */
export function streak(setId) {
  const days = studyDays(setId);
  let t = Date.now();
  const today = days.has(L.dayKey(t));
  if (!today) t = L.addDays(t, -1);
  let n = 0;
  while (days.has(L.dayKey(t))) { n++; t = L.addDays(t, -1); }
  return { days: n, today };
}

export function bestStreak() {
  let best = 0, run = 0, prev = null;
  for (const d of [...studyDays()].sort()) {
    run = prev && nextKey(prev) === d ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}

/** The streak an answer given now counts toward: yesterday's run plus today. */
export function streakForToday(setId) {
  const days = studyDays(setId);
  let n = 1;
  for (let t = L.addDays(Date.now(), -1); days.has(L.dayKey(t)); t = L.addDays(t, -1)) n++;
  return n;
}

export const multiplier = (days) => 1 + STREAK_STEP * Math.min(Math.max(days - 1, 0), STREAK_CAP_DAYS - 1);

// ---------- Milestones ----------
export function milestones(filter) {
  return store.list('mile', filter).sort((a, b) => b.at - a.at || (b.level || 0) - (a.level || 0));
}

export const cardsLearned = () => store.list('prog', (p) => p.box > 0).length;

let checking = Promise.resolve([]);
/** Record any milestones reached so far. Resolves to the new ones. */
export function checkMilestones() {
  checking = checking.catch(() => []).then(runCheck);
  return checking.catch((e) => { console.warn('Milestone check failed', e); return []; });
}

async function runCheck() {
  const out = [];
  const add = (m) => {
    if (store.get(m.id) || out.some((o) => o.id === m.id)) return;
    out.push({ kind: 'mile', ...m, at: Math.round(m.at || Date.now()) });
  };

  // Sets: started, completed (every card studied), mastered (every card in Box 5).
  for (const s of store.sets()) {
    const cs = store.cards(s.id);
    const ps = cs.map((c) => store.prog(c.id)).filter((p) => p && p.box > 0);
    if (!ps.length) continue;
    const firsts = ps.map((p) => p.firstSeen || p.lastSeen || 0);
    add({ id: `m:started:${s.id}`, type: 'started', setId: s.id, name: s.name, at: Math.min(...firsts) });
    if (ps.length < cs.length) continue;
    add({ id: `m:learned:${s.id}`, type: 'learned', setId: s.id, name: s.name, cards: cs.length, at: Math.max(...firsts) });
    if (ps.every((p) => p.box >= L.MAX_BOX)) {
      add({ id: `m:mastered:${s.id}`, type: 'mastered', setId: s.id, name: s.name, cards: cs.length,
        at: Math.max(...ps.map((p) => p.lastSeen || 0)) });
    }
  }

  // Cards learned overall.
  const firsts = store.list('prog', (p) => p.box > 0).map((p) => p.firstSeen || p.lastSeen || 0).sort((a, b) => a - b);
  for (const n of CARD_GOALS) if (firsts.length >= n) add({ id: `m:cards:${n}`, type: 'cards', count: n, at: firsts[n - 1] });

  // Daily streaks (any set).
  const dayStart = new Map();
  for (const l of store.logs()) {
    if (l.reviewed > 0) dayStart.set(l.day, Math.min(dayStart.get(l.day) ?? Infinity, l.start || keyTime(l.day)));
  }
  let run = 0, prev = null;
  for (const d of [...dayStart.keys()].sort()) {
    run = prev && nextKey(prev) === d ? run + 1 : 1;
    if (STREAK_GOALS.includes(run)) {
      add({ id: `m:streak:${run}`, type: 'streak', days: run, at: dayStart.get(d) });
    }
    prev = d;
  }

  // Levels: replay every point event in time order to date each level-up.
  const events = store.logs().map((l) => [l.end || l.start || 0, logPoints(l)]);
  for (const m of [...store.list('mile'), ...out]) {
    const p = milePoints(m);
    if (p) events.push([m.at, p]);
  }
  events.sort((a, b) => a[0] - b[0]);
  let total = 0, level = 1;
  for (const [t, p] of events) {
    total += p;
    while (total >= levelStart(level + 1)) {
      level++;
      add({ id: `m:level:${level}`, type: 'level', level, at: t });
    }
  }

  if (out.length) await store.put(...out);
  // Point values or the level curve changed: drop level-ups the points no longer reach.
  const stale = store.list('mile', (m) => m.type === 'level' && m.level > level).map((m) => m.id);
  if (stale.length) await store.remove(...stale);
  return out;
}
