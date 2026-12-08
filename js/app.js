import * as store from './store.js';
import * as L from './leitner.js';
import * as sync from './sync.js';
import * as io from './importer.js';
import * as R from './rewards.js';

const $ = (s, r = document) => r.querySelector(s);
const view = $('#view');
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const BOX_LABELS = ['New', 'Box 1', 'Box 2', 'Box 3', 'Box 4', 'Box 5'];

/** Only allow http(s) and data:image URLs as image sources. */
function safeImg(url) {
  if (!url) return '';
  const u = String(url).trim();
  return /^(https?:|data:image\/)/i.test(u) ? u : '';
}

// ---------- Formatting ----------
function fmtDay(t) {
  const diff = Math.round((L.startOfDay(t) - L.startOfDay()) / 86400000);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  return new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
function fmtWhen(t) {
  if (!t) return 'never';
  const time = new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = fmtDay(t);
  return day === 'today' ? time : `${day}, ${time}`;
}
const pct = (x) => `${Math.round(x * 100)}%`;
const fmtNum = (n) => Math.round(n).toLocaleString();
const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

// ---------- Feedback: sound, haptics, toast ----------
let audioCtx = null;
function tone(freqs, dur = 0.08, gap = 0.9) {
  if (!store.settings().sound) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    let t = audioCtx.currentTime;
    for (const f of freqs) {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.12, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(audioCtx.destination);
      o.start(t);
      o.stop(t + dur + 0.02);
      t += dur * gap;
    }
  } catch { /* audio unavailable */ }
}
const sounds = {
  flip: () => tone([620], 0.035),
  got: () => tone([660, 880], 0.07),
  miss: () => tone([310, 230], 0.09),
  done: () => tone([523, 659, 784], 0.1),
  level: () => tone([523, 659, 784, 1047], 0.13)
};
function haptic(kind = 'tap') {
  if (!store.settings().haptics) return;
  if (navigator.vibrate) navigator.vibrate(kind === 'miss' ? [25, 40, 25] : 12);
  else $('#hapticLabel')?.click(); // iOS 18+ switch-input tick
}

let toastTimer = null;
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

/** "+12" that floats up from the answer buttons. */
function floatPoints(n) {
  if (!n) return;
  const el = document.createElement('div');
  el.className = 'float-pts';
  el.setAttribute('aria-hidden', 'true');
  el.textContent = `+${n}`;
  const btns = $('.answer-btns')?.getBoundingClientRect();
  if (btns) { el.style.top = `${Math.max(0, btns.top - 30)}px`; el.style.bottom = 'auto'; }
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 900);
}

// ---------- Points + milestones ----------
const setLabel = (m) => `“${store.get(m.setId)?.name || m.name || 'a set'}”`;
function mileTitle(m) {
  switch (m.type) {
    case 'level': return `Reached Level ${m.level}`;
    case 'started': return `Started ${setLabel(m)}`;
    case 'learned': return `Completed ${setLabel(m)}`;
    case 'mastered': return `Mastered ${setLabel(m)}`;
    case 'streak': return `${m.days}-day streak`;
    case 'cards': return `${fmtNum(m.count)} cards learned`;
    default: return 'Milestone';
  }
}
function mileDetail(m) {
  switch (m.type) {
    case 'level': return `${fmtNum(R.levelStart(m.level))} points total`;
    case 'started': return 'First cards studied';
    case 'learned': return `Every card studied at least once · ${plural(m.cards, 'card')}`;
    case 'mastered': return `Every card in Box 5 · ${plural(m.cards, 'card')}`;
    case 'streak': return `Studied ${m.days} days in a row`;
    case 'cards': return 'Cards studied at least once, all sets';
    default: return '';
  }
}
const MILE_ICON = { started: '▸', learned: '✓', mastered: '★', cards: '#' };
const mileIcon = (m) =>
  m.type === 'level' ? `<span class="mi lvl">${m.level}</span>`
    : m.type === 'streak' ? `<span class="mi">${m.days}d</span>`
      : `<span class="mi${m.type === 'mastered' ? ' star' : ''}">${MILE_ICON[m.type] || '•'}</span>`;

function celebrate(list) {
  const shown = list.filter((m) => m.type !== 'started');
  if (!shown.length) return;
  const lvl = shown.some((m) => m.type === 'level');
  (lvl ? sounds.level : sounds.done)();
  haptic('got');
  toast(shown.map(mileTitle).join(' · '), 3500);
}

function levelCard({ link = true } = {}) {
  const li = R.levelInfo(R.totalPoints());
  const inner = `<div class="row"><span class="lvl-name">Level ${li.level}</span>
      <span class="small muted">${fmtNum(li.points)} pts</span><span class="spacer"></span>
      <span class="small muted">${fmtNum(li.need)} to Level ${li.level + 1}${link ? ' ›' : ''}</span></div>
    <div class="meter" role="img" aria-label="${Math.round(li.frac * 100)}% of the way to level ${li.level + 1}"><i style="width:${(li.frac * 100).toFixed(1)}%"></i></div>`;
  return link ? `<a class="panel level-card" href="#/timeline">${inner}</a>` : `<div class="panel level-card">${inner}</div>`;
}

/** Re-check milestones after sync or at startup, without fanfare. */
let checkTimer = null;
const READONLY = /^#?\/?$|^#\/set\/|^#\/stats$|^#\/timeline$/;
function silentCheck(delay = 1500) {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(async () => {
    if (/^#\/study\//.test(location.hash)) return; // the session checks after each answer
    const fresh = await R.checkMilestones();
    if (fresh.length && READONLY.test(location.hash || '#/')) route({ keepScroll: true });
  }, delay);
}

// ---------- Modals ----------
function modal({ title, body = '', buttons = [{ label: 'OK', cls: 'primary', value: true }], onMount }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <h2>${esc(title)}</h2><div class="mbody">${body}</div>
      <div class="actions">${buttons.map((b, i) => `<button class="btn ${b.cls || ''}" data-mb="${i}">${esc(b.label)}</button>`).join('')}</div>
    </div>`;
    const close = (v) => {
      back.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    const run = async (b) => {
      let v = b.value;
      if (typeof v === 'function') {
        v = await v(back);
        if (v === false) return; // validation failed: stay open
      }
      close(v === undefined ? null : v);
    };
    back.addEventListener('click', (e) => {
      if (e.target === back) return close(null);
      const el = e.target.closest('[data-mb]');
      if (el) run(buttons[+el.dataset.mb]);
    });
    const onKey = (e) => {
      if (back !== $('#modalRoot').lastElementChild) return;
      if (e.key === 'Escape') { e.stopPropagation(); close(null); }
      else if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'file') {
        e.preventDefault();
        const i = buttons.findIndex((b) => (b.cls || '').includes('primary'));
        if (i >= 0) run(buttons[i]);
      }
    };
    document.addEventListener('keydown', onKey, true);
    $('#modalRoot').appendChild(back);
    if (onMount) onMount(back);
    (back.querySelector('[autofocus]') || back.querySelector('.btn.primary'))?.focus();
  });
}

function promptText(title, value = '', { placeholder = '', okLabel = 'Save' } = {}) {
  return modal({
    title,
    body: `<input type="text" id="mIn" autofocus value="${esc(value)}" placeholder="${esc(placeholder)}">`,
    buttons: [
      { label: 'Cancel', value: null },
      { label: okLabel, cls: 'primary', value: (r) => r.querySelector('#mIn').value.trim() || false }
    ]
  });
}

function confirmBox(title, msg, okLabel = 'OK', danger = false) {
  return modal({
    title,
    body: `<p>${esc(msg)}</p>`,
    buttons: [{ label: 'Cancel', value: null }, { label: okLabel, cls: danger ? 'primary danger-fill' : 'primary', value: true }]
  });
}

// ---------- Shared bits ----------
function boxBar(boxes, lg = false) {
  const total = boxes.reduce((a, b) => a + b, 0);
  const segs = boxes
    .map((n, b) => (n ? `<span style="flex:${n};background:var(--box-${b})" title="${BOX_LABELS[b]}: ${n}"></span>` : ''))
    .join('') || '<span style="flex:1;background:var(--surface-2)"></span>';
  return `<div class="boxbar${lg ? ' lg' : ''}" role="img" aria-label="${total ? boxes.map((n, b) => `${BOX_LABELS[b]} ${n}`).join(', ') : 'No cards'}">${segs}</div>`;
}
function boxLegend(boxes) {
  return `<div class="legend">${boxes.map((n, b) => `<span><i style="background:var(--box-${b})"></i>${BOX_LABELS[b]} · ${n}</span>`).join('')}</div>`;
}

function formatHelpHtml() {
  return `<pre class="code">${esc(io.FORMAT_EXAMPLE)}</pre>
    <ul class="small" style="padding-left:18px;margin:6px 0">${io.FORMAT_NOTES.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
    <div class="row wrap"><button class="btn sm" data-copy="format">Copy example</button>
    <a class="btn sm" href="sample-set.json" download="sample-set.json">Download sample file</a></div>`;
}

document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-copy="format"]');
  if (!c) return;
  navigator.clipboard?.writeText(io.FORMAT_EXAMPLE).then(() => toast('Example copied'), () => toast('Copy failed'));
});

/** Save JSON: share sheet on phones (so it can go to Files), download elsewhere. */
async function saveJson(filename, data) {
  const text = JSON.stringify(data, null, 2);
  const file = new File([text], filename, { type: 'application/json' });
  if (matchMedia('(hover: none)').matches && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  io.download(filename, data);
}

async function runImport(parsed) {
  if (parsed.kind === 'backup') {
    const ok = await confirmBox('Restore backup?', `This file has ${parsed.items.length} records. Newer records replace older ones; nothing else is deleted.`, 'Restore');
    if (!ok) return;
    const n = await io.restore(parsed.items);
    toast(`Restored ${plural(n, 'record')}`);
    return;
  }
  const results = [];
  for (const ns of parsed.sets) {
    const existing = io.findSetByName(ns.name);
    if (existing) {
      const choice = await modal({
        title: `“${ns.name}” already exists`,
        body: `<p class="small">Merge matches cards by front text: changed backs are updated, new cards are added, and progress is kept.</p>`,
        buttons: [
          { label: 'Skip', value: 'skip' },
          { label: 'Create new', value: 'new' },
          { label: 'Merge', cls: 'primary', value: 'merge' }
        ]
      });
      if (!choice || choice === 'skip') continue;
      results.push(choice === 'merge' ? await io.mergeSet(existing, ns) : await io.createSet({ ...ns, name: `${ns.name} (2)` }));
    } else {
      results.push(await io.createSet(ns));
    }
  }
  if (!results.length) return;
  const added = results.reduce((s, r) => s + r.added, 0);
  const updated = results.reduce((s, r) => s + r.updated, 0);
  toast(`Imported ${plural(results.length, 'set')}: ${added} added${updated ? `, ${updated} updated` : ''}`);
  if (results.length === 1) location.hash = `#/set/${results[0].set.id}`;
  else route();
}

async function openImport() {
  let fileText = null;
  const parsed = await modal({
    title: 'Import JSON',
    body: `<p class="small muted" style="margin-top:0">Choose a set file or paste JSON. Backup files from Settings work here too.</p>
      <div class="row wrap"><label class="btn" for="impFile">Choose file…</label>
      <input type="file" id="impFile" accept=".json,application/json,text/plain" class="visually-hidden">
      <span id="impName" class="small muted"></span></div>
      <label class="field" style="margin-top:10px"><span>Or paste JSON</span>
      <textarea id="impText" rows="5" placeholder='{ "name": "My set", "cards": [ { "front": "...", "back": "..." } ] }'></textarea></label>
      <div id="impErr" class="small" style="color:var(--bad)"></div>
      <details><summary class="small" style="cursor:pointer">Import format</summary>${formatHelpHtml()}</details>`,
    buttons: [
      { label: 'Cancel', value: null },
      {
        label: 'Import', cls: 'primary',
        value: (r) => {
          const text = (r.querySelector('#impText').value.trim() || fileText || '').trim();
          const err = r.querySelector('#impErr');
          if (!text) { err.textContent = 'Choose a file or paste some JSON.'; return false; }
          try { return io.parse(text); }
          catch (e) { err.textContent = e.message; return false; }
        }
      }
    ],
    onMount(r) {
      r.querySelector('#impFile').addEventListener('change', async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        fileText = await f.text();
        r.querySelector('#impName').textContent = f.name;
        r.querySelector('#impErr').textContent = '';
      });
    }
  });
  if (parsed) await runImport(parsed);
}

// ---------- Header + router ----------
function setHeader(title, { back = null, home = false } = {}) {
  $('#title').textContent = title;
  document.title = title === 'Flashcards' ? 'Flashcards' : `${title} · Flashcards`;
  const bb = $('#backBtn');
  bb.hidden = !back;
  bb.onclick = () => { location.hash = back; };
  $('#topActions').hidden = !home;
}

let cleanup = null;
const routes = [
  [/^#?\/?$/, homeView],
  [/^#\/set\/([^/?]+)$/, setView],
  [/^#\/card\/([^/?]+)\/([^/?]+)$/, cardView],
  [/^#\/study\/([^/?]+)(?:\?(.*))?$/, studyView],
  [/^#\/stats$/, statsView],
  [/^#\/settings$/, settingsView],
  [/^#\/timeline$/, timelineView]
];

function route({ keepScroll = false } = {}) {
  const y = window.scrollY;
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  view.onclick = view.oninput = view.onchange = null;
  const hash = location.hash || '#/';
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      cleanup = fn(...m.slice(1).map((x) => (x === undefined ? x : decodeURIComponent(x)))) || null;
      window.scrollTo(0, keepScroll ? y : 0);
      return;
    }
  }
  location.hash = '#/';
}
window.addEventListener('hashchange', () => route());

// Refresh read-only screens when sync brings in changes.
store.onChange(({ fromSync }) => {
  if (!fromSync) return;
  if (READONLY.test(location.hash || '#/')) route({ keepScroll: true });
  silentCheck();
});

// ---------- Home ----------
function homeView() {
  setHeader('Flashcards', { home: true });
  const sets = store.sets();
  let reorder = false;

  const render = () => {
    const sums = sets.map((s) => [s, L.summary(s.id)]);
    const studyCount = sums.reduce((a, [, x]) => a + x.due + x.newAvailable, 0);
    const st = store.settings();
    const allHref = (mode) => `#/study/all?mode=${mode}&rev=${st.reverse ? 1 : 0}&shuf=${st.shuffle ? 1 : 0}`;
    const aheadN = sets.length && !studyCount ? L.buildQueue(sets.map((s) => s.id), { mode: 'ahead' }).length : 0;
    const rows = sums.map(([s, x], i) => {
      const badge = x.due ? `<span class="badge due">${x.due} due</span>` : x.newAvailable ? `<span class="badge">${x.newAvailable} new</span>` : '';
      const mainHtml = `<div class="main"><div class="name">${esc(s.name)}</div>
        <div class="sub">${plural(x.total, 'card')} · ${pct(x.mastery)} mastered</div>${boxBar(x.boxes)}</div>`;
      if (reorder) {
        return `<li><div class="item">${mainHtml}
          <button class="icon-btn" data-act="up" data-i="${i}" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="icon-btn" data-act="down" data-i="${i}" aria-label="Move down" ${i === sets.length - 1 ? 'disabled' : ''}>↓</button></div></li>`;
      }
      return `<li><a class="item" href="#/set/${encodeURIComponent(s.id)}">${mainHtml}${badge}</a></li>`;
    }).join('');

    view.innerHTML = `
      ${sets.length ? levelCard() : ''}
      ${sets.length && studyCount ? `<a class="btn primary block" href="${allHref('due')}" style="margin:4px 0 6px">Study all due · ${studyCount}</a>` : ''}
      ${sets.length && !studyCount ? `<div class="row" style="margin:6px 4px"><span class="muted small">All caught up for today.</span><span class="spacer"></span>
        ${aheadN ? `<a class="btn sm" href="${allHref('ahead')}">Study ahead · ${aheadN}</a>` : ''}</div>` : ''}
      <div class="row"><div class="section-title">Sets</div><span class="spacer"></span>
        ${sets.length > 1 ? `<button class="btn sm" data-act="reorder">${reorder ? 'Done' : 'Reorder'}</button>` : ''}</div>
      ${sets.length ? `<ul class="list panel">${rows}</ul>` : `<div class="panel empty">No sets yet.<br>Create one, import JSON, or try the sample.<div style="margin-top:12px"><button class="btn sm" data-act="sample">Load sample set</button></div></div>`}
      <div class="row" style="margin-top:12px">
        <button class="btn primary" data-act="new">+ New set</button>
        <button class="btn" data-act="import">Import JSON</button>
      </div>`;
  };

  view.onclick = async (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    if (act === 'new') {
      const name = await promptText('New set', '', { placeholder: 'Set name', okLabel: 'Create' });
      if (!name) return;
      const { set } = await io.createSet({ name, cards: [] });
      location.hash = `#/set/${set.id}`;
    } else if (act === 'import') {
      openImport();
    } else if (act === 'sample') {
      try {
        const text = await (await fetch('sample-set.json')).text();
        await runImport(io.parse(text));
      } catch (err) { toast('Could not load sample: ' + err.message); }
    } else if (act === 'reorder') {
      reorder = !reorder;
      render();
    } else if (act === 'up' || act === 'down') {
      const i = +a.dataset.i;
      const j = act === 'up' ? i - 1 : i + 1;
      [sets[i], sets[j]] = [sets[j], sets[i]];
      const changed = sets.map((s, k) => ({ ...s, order: k })).filter((s, k) => sets[k].order !== k);
      sets.splice(0, sets.length, ...sets.map((s, k) => ({ ...s, order: k })));
      if (changed.length) await store.put(...changed);
      render();
    }
  };
  render();
}

// ---------- Set ----------
const keyTime = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };

/** One entry per day the set was studied, newest first. */
function setDays(setId) {
  const logs = store.list('log', (l) => l.setId === setId && l.reviewed > 0).sort((a, b) => (a.start || 0) - (b.start || 0));
  const byDay = new Map();
  for (const l of logs) {
    let d = byDay.get(l.day);
    if (!d) {
      d = { day: l.day, reviewed: 0, learned: 0, up: 0, back: 0, ms: 0, points: 0, mastery: null, detail: true, cleared: false, miles: [] };
      byDay.set(l.day, d);
    }
    d.reviewed += l.reviewed || 0;
    d.ms += l.ms || 0;
    d.points += R.logPoints(l);
    if (l.learned == null) d.detail = false; // logged before this was tracked
    d.learned += l.learned || 0;
    d.up += l.up || 0;
    d.back += l.back || 0;
    if (Number.isFinite(l.mastery)) d.mastery = l.mastery;
    if (l.cleared) d.cleared = true;
  }
  const days = [...byDay.values()];
  let prev = days.length && days[0].mastery != null ? 0 : null;
  for (const d of days) {
    d.delta = d.mastery != null && prev != null ? d.mastery - prev : null;
    prev = d.mastery;
  }
  for (const m of R.milestones((m) => m.setId === setId).reverse()) byDay.get(L.dayKey(m.at))?.miles.push(m);
  return days.reverse();
}

const SET_MILE_CHIP = { started: '▸ Started', learned: '✓ Completed', mastered: '★ Mastered' };
function setDayRow(d) {
  const t = keyTime(d.day);
  const rel = fmtDay(t);
  const parts = [plural(d.reviewed, 'review')];
  if (d.detail) {
    if (d.learned) parts.push(`${d.learned} new`);
    if (d.up) parts.push(`${d.up} moved up`);
    if (d.back) parts.push(`${d.back} missed`);
  }
  parts.push(fmtDur(d.ms));
  const chips = d.miles.map((m) => SET_MILE_CHIP[m.type]).filter(Boolean);
  if (d.cleared) chips.unshift('All due cards done');
  const delta = d.delta ? Math.round(d.delta * 100) : 0;
  return `<li class="tl-item">
    <div class="row"><strong>${fmtDate(t)}</strong>${rel === 'today' || rel === 'yesterday' ? `<span class="small muted">${rel}</span>` : ''}
      <span class="spacer"></span><span class="pts">+${fmtNum(d.points)} pts</span></div>
    ${d.mastery != null ? `<div class="tl-m"><div class="meter" aria-hidden="true"><i style="width:${(d.mastery * 100).toFixed(1)}%"></i></div>
      <span class="small">${pct(d.mastery)} mastered${delta ? ` <span class="muted">(${delta > 0 ? '+' : '−'}${Math.abs(delta)}%)</span>` : ''}</span></div>` : ''}
    <div class="small muted">${parts.join(' · ')}</div>
    ${chips.length ? `<div class="chips">${chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</div>` : ''}
  </li>`;
}

function setView(setId) {
  const set = store.get(setId);
  if (!set) { location.hash = '#/'; return; }
  setHeader(set.name, { back: '#/' });
  const x = L.summary(setId);
  const cards = store.cards(setId);
  const st = store.settings();
  const studyN = x.due + x.newAvailable;
  const aheadN = L.buildQueue([setId], { mode: 'ahead' }).length;
  const todayN = L.buildQueue([setId], { mode: 'today' }).length;
  const sk = R.streak(setId);
  const bonus = Math.round((R.multiplier(R.streakForToday(setId)) - 1) * 100);
  const days = setDays(setId);
  let showAllDays = false;
  const daysHtml = () => {
    if (!days.length) return `<div class="empty">Study this set to start its timeline.</div>`;
    const list = showAllDays ? days : days.slice(0, 5);
    return `<ol class="tl">${list.map(setDayRow).join('')}</ol>
      ${days.length > 5 ? `<button class="btn sm tl-more" data-act="days">${showAllDays ? 'Show fewer' : `Show all ${days.length} days`}</button>` : ''}`;
  };

  let nextDue = null;
  for (const c of cards) {
    const p = store.prog(c.id);
    if (p && p.box > 0 && p.due > Date.now() && (!nextDue || p.due < nextDue)) nextDue = p.due;
  }

  const studyHref = (mode) => `#/study/${encodeURIComponent(setId)}?mode=${mode}&rev=${st.reverse ? 1 : 0}&shuf=${st.shuffle ? 1 : 0}`;
  const cardRows = (q) => {
    const ql = q.trim().toLowerCase();
    const list = ql ? cards.filter((c) => (c.front + '\n' + c.back).toLowerCase().includes(ql)) : cards;
    if (!list.length) return `<div class="empty">${cards.length ? 'No matches.' : 'No cards yet. Add one or import JSON.'}</div>`;
    return `<ul class="list">${list.map((c) => {
      const b = L.boxOf(c.id);
      const img = safeImg(c.frontImg);
      return `<li><a class="item" href="#/card/${encodeURIComponent(setId)}/${encodeURIComponent(c.id)}">
        ${img ? `<img class="thumb" src="${esc(img)}" alt="">` : ''}
        <div class="main"><div class="clip">${esc(c.front) || '<span class="muted">(image)</span>'}</div>
        <div class="sub clip">${esc(c.back)}</div></div>
        <span class="badge">${b ? 'Box ' + b : 'New'}</span></a></li>`;
    }).join('')}</ul>`;
  };

  view.innerHTML = `
    <div class="panel pad">
      <div class="row"><strong style="font-size:1.4rem">${pct(x.mastery)}</strong><span class="muted small">mastered</span>
        <span class="spacer"></span><span class="small muted">${plural(x.total, 'card')} · ${x.due} due · ${x.newAvailable} new today</span></div>
      <div style="margin-top:8px">${boxBar(x.boxes, true)}</div>
      ${boxLegend(x.boxes)}
      ${sk.days ? `<div class="small" style="margin-top:8px"><strong>${sk.days}-day streak</strong>
        <span class="muted">${bonus ? ` · +${bonus}% points` : ''}${sk.today ? '' : ' · study today to keep it'}</span></div>` : ''}
    </div>
    <div class="panel" style="margin-top:10px">
      <div class="setting"><span class="label">Reverse (show back first)</span>
        <label class="toggle"><input type="checkbox" data-opt="reverse" ${st.reverse ? 'checked' : ''}><span></span></label></div>
      <div class="setting"><span class="label">Shuffle</span>
        <label class="toggle"><input type="checkbox" data-opt="shuffle" ${st.shuffle ? 'checked' : ''}><span></span></label></div>
    </div>
    <div style="margin-top:10px">
      ${studyN
        ? `<a class="btn primary block" href="${studyHref('due')}">Study · ${x.due} due + ${x.newAvailable} new</a>`
        : `<button class="btn primary block" disabled>All caught up${nextDue ? ` · next due ${fmtDay(nextDue)}` : ''}</button>`}
      ${x.total ? `<div class="grid2" style="margin-top:8px">
        ${aheadN ? `<a class="btn" href="${studyHref('ahead')}">Study ahead · ${aheadN}</a>` : '<button class="btn" disabled>Study ahead · 0</button>'}
        ${todayN ? `<a class="btn" href="${studyHref('today')}">Review today · ${todayN}</a>` : '<button class="btn" disabled>Review today · 0</button>'}
      </div>
      <p class="small muted" style="margin:6px 4px 0">Ahead moves cards up before they're due, one box a day, for half points. Review today repeats today's cards; boxes don't change.</p>` : ''}
    </div>
    <div class="section-title">Timeline</div>
    <div class="panel" id="setDays">${daysHtml()}</div>
    <div class="row" style="margin-top:6px"><div class="section-title">Cards</div><span class="spacer"></span>
      <a class="btn sm primary" href="#/card/${encodeURIComponent(setId)}/new">+ Add card</a></div>
    ${cards.length > 6 ? `<input type="search" id="cardSearch" placeholder="Search cards" style="margin-bottom:8px">` : ''}
    <div class="panel" id="cardList">${cardRows('')}</div>
    <div class="row wrap" style="margin-top:14px">
      <button class="btn sm" data-act="rename">Rename</button>
      <button class="btn sm" data-act="import">Import JSON</button>
      <button class="btn sm" data-act="export">Export JSON</button>
      <span class="spacer"></span>
      <button class="btn sm danger" data-act="delete">Delete set</button>
    </div>`;

  view.oninput = (e) => {
    if (e.target.id === 'cardSearch') $('#cardList').innerHTML = cardRows(e.target.value);
  };
  view.onchange = (e) => {
    const opt = e.target.dataset.opt;
    if (opt) { store.setSetting(opt, e.target.checked); route({ keepScroll: true }); }
  };
  view.onclick = async (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    if (act === 'days') {
      showAllDays = !showAllDays;
      $('#setDays').innerHTML = daysHtml();
    } else if (act === 'rename') {
      const name = await promptText('Rename set', set.name);
      if (name && name !== set.name) { await store.put({ ...set, name }); route({ keepScroll: true }); }
    } else if (act === 'import') {
      openImport();
    } else if (act === 'export') {
      saveJson(`${io.safeFilename(set.name)}.json`, io.exportSet(setId));
    } else if (act === 'delete') {
      const ok = await confirmBox(`Delete “${set.name}”?`, `This deletes ${plural(cards.length, 'card')} and their progress on every synced device. Past study time stays in your stats totals.`, 'Delete', true);
      if (!ok) return;
      await store.remove(set.id, ...cards.map((c) => c.id), ...cards.map((c) => 'p:' + c.id));
      toast('Set deleted');
      location.hash = '#/';
    }
  };
}

// ---------- Card editor ----------
function resizeImage(file, max = 800) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image')); };
    img.src = url;
  });
}

function cardView(setId, cardId) {
  const set = store.get(setId);
  if (!set) { location.hash = '#/'; return; }
  const isNew = cardId === 'new';
  const card = isNew ? null : store.get(cardId);
  if (!isNew && !card) { location.hash = `#/set/${setId}`; return; }
  setHeader(isNew ? 'New card' : 'Edit card', { back: `#/set/${encodeURIComponent(setId)}` });
  const imgs = { frontImg: card?.frontImg || '', backImg: card?.backImg || '' };
  const p = card ? store.prog(card.id) : null;

  const imgPicker = (key) => {
    const src = safeImg(imgs[key]);
    return `<div class="img-pick" id="pick-${key}">
      ${src ? `<img src="${esc(src)}" alt="">` : ''}
      <label class="btn sm" for="file-${key}">${src ? 'Change image' : '+ Image'}</label>
      <input type="file" id="file-${key}" accept="image/*" class="visually-hidden" data-img="${key}">
      ${src ? `<button class="btn sm danger" data-act="rmimg" data-key="${key}">Remove</button>` : ''}
    </div>`;
  };

  view.innerHTML = `
    <div class="panel pad">
      <label class="field"><span>Front</span><textarea id="front" rows="3">${esc(card?.front || '')}</textarea></label>
      ${imgPicker('frontImg')}
      <label class="field" style="margin-top:14px"><span>Back</span><textarea id="back" rows="3">${esc(card?.back || '')}</textarea></label>
      ${imgPicker('backImg')}
    </div>
    ${p ? `<p class="small muted" style="margin:8px 4px">${BOX_LABELS[p.box || 0]}${p.box ? ` · due ${fmtDay(p.due)}` : ''} · ${p.correct || 0}/${p.reviews || 0} correct
      · <button class="btn sm" data-act="reset" style="min-height:26px">Reset progress</button></p>` : ''}
    <div class="row wrap" style="margin-top:12px">
      <button class="btn primary" data-act="save">Save</button>
      ${isNew ? `<button class="btn" data-act="saveAdd">Save & add another</button>` : ''}
      <span class="spacer"></span>
      ${isNew ? '' : `<button class="btn danger" data-act="delete">Delete</button>`}
    </div>
    <p class="kbd-hint">Ctrl/⌘ + Enter to save</p>`;

  if (isNew) setTimeout(() => $('#front')?.focus(), 50);

  const save = async () => {
    const front = $('#front').value.trim();
    const back = $('#back').value.trim();
    if (!front && !imgs.frontImg) { toast('Front needs text or an image'); return false; }
    if (!back && !imgs.backImg) { toast('Back needs text or an image'); return false; }
    const rec = card
      ? { ...card, front, back }
      : { id: store.uid(), kind: 'card', setId, createdAt: Date.now(), front, back };
    for (const k of ['frontImg', 'backImg']) {
      if (imgs[k]) rec[k] = imgs[k];
      else delete rec[k];
    }
    await store.put(rec);
    return true;
  };

  view.onchange = async (e) => {
    const key = e.target.dataset.img;
    if (!key || !e.target.files[0]) return;
    try {
      imgs[key] = await resizeImage(e.target.files[0]);
      $(`#pick-${key}`).outerHTML = imgPicker(key);
    } catch (err) { toast(err.message); }
  };
  view.onclick = async (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    if (act === 'rmimg') {
      imgs[a.dataset.key] = '';
      $(`#pick-${a.dataset.key}`).outerHTML = imgPicker(a.dataset.key);
    } else if (act === 'save') {
      if (await save()) { toast('Saved'); location.hash = `#/set/${encodeURIComponent(setId)}`; }
    } else if (act === 'saveAdd') {
      if (await save()) { toast('Saved'); route(); }
    } else if (act === 'delete') {
      if (!(await confirmBox('Delete this card?', 'Its progress is deleted too.', 'Delete', true))) return;
      await store.remove(card.id, 'p:' + card.id);
      toast('Card deleted');
      location.hash = `#/set/${encodeURIComponent(setId)}`;
    } else if (act === 'reset') {
      if (!(await confirmBox('Reset progress?', 'The card goes back to New.', 'Reset'))) return;
      await store.remove('p:' + card.id);
      route({ keepScroll: true });
    }
  };
  const onKey = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      view.querySelector(isNew ? '[data-act="saveAdd"]' : '[data-act="save"]')?.click();
    }
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

// ---------- Study ----------
/** Next-step links that point at the current page still need to restart it. */
function goNext(e) {
  const a = e.target.closest('[data-go]');
  if (a && a.getAttribute('href') === location.hash) { e.preventDefault(); route(); }
}

const MODES = ['due', 'ahead', 'today'];
const EMPTY = {
  due: ['All caught up', 'Nothing is due right now.'],
  ahead: ['Nothing to study ahead', 'Every card was already studied today.'],
  today: ['Nothing studied today', 'Cards you answer today show up here for another pass.']
};

function studyView(setId, query) {
  const params = new URLSearchParams(query || '');
  const mode = MODES.includes(params.get('mode')) ? params.get('mode') : 'due';
  const rev = params.get('rev') === '1';
  const shuf = params.get('shuf') === '1';
  const all = setId === 'all';
  const set = all ? null : store.get(setId);
  if (!all && !set) { location.hash = '#/'; return; }
  const backTo = all ? '#/' : `#/set/${encodeURIComponent(setId)}`;
  setHeader(all ? 'All sets' : set.name, { back: backTo });

  const setIds = all ? store.sets().map((s) => s.id) : [setId];
  const hrefFor = (m) => `#/study/${encodeURIComponent(setId)}?mode=${m}&rev=${rev ? 1 : 0}&shuf=${shuf ? 1 : 0}`;
  /** Buttons for what else can be studied now. */
  const nextButtons = () => {
    const n = Object.fromEntries(MODES.map((m) => [m, L.buildQueue(setIds, { mode: m }).length]));
    const b = [];
    if (n.due) b.push(`<a class="btn primary" href="${hrefFor('due')}" data-go="due">${mode === 'due' ? 'Keep going' : 'Study'} · ${n.due}</a>`);
    if (n.ahead) b.push(`<a class="btn" href="${hrefFor('ahead')}" data-go="ahead">Study ahead · ${n.ahead}</a>`);
    if (n.today) b.push(`<a class="btn" href="${hrefFor('today')}" data-go="today">Review today · ${n.today}</a>`);
    return b.join('');
  };

  const queue = L.buildQueue(setIds, { mode, shuffle: shuf });
  const uniqueTotal = queue.length;
  if (!uniqueTotal) {
    view.innerHTML = `<div class="done-card"><div class="big">${EMPTY[mode][0]}</div>
      <p class="muted">${EMPTY[mode][1]}</p>
      <div class="next-btns"><a class="btn" href="${backTo}">Back</a>${nextButtons()}</div></div>`;
    view.onclick = goNext;
    return;
  }

  let idx = 0;
  let flipped = false;
  let busy = false;
  let finished = false;
  const missed = new Set();
  const done = new Set();
  const logsBySet = new Map();
  const multBySet = new Map(); // streak bonus, fixed for the session
  const sessionMiles = [];
  const start = Date.now();
  let last = start;
  let answered = 0, right = 0, promoted = 0, demoted = 0, points = 0;
  const levelBefore = R.levelInfo(R.totalPoints()).level;

  const current = () => {
    while (idx < queue.length && !store.get(queue[idx])) idx++; // skip cards deleted mid-session
    return idx < queue.length ? store.get(queue[idx]) : null;
  };

  const side = (label, text, img) => {
    const src = safeImg(img);
    const long = (text || '').length > 160 ? ' long' : '';
    return `<div class="side-label">${label}</div>
      ${src ? `<img src="${esc(src)}" alt="">` : ''}
      ${text ? `<div class="text${long}">${esc(text)}</div>` : ''}`;
  };

  function render() {
    const c = current();
    if (!c) return finish();
    const q = rev ? ['Back', c.back, c.backImg] : ['Front', c.front, c.frontImg];
    const a = rev ? ['Front', c.front, c.frontImg] : ['Back', c.back, c.backImg];
    const box = L.boxOf(c.id);
    const kind = R.kindOf(c, { mode, retry: missed.has(c.id) });
    const label = missed.has(c.id) ? 'Retry' : mode === 'today' ? `Again · ${BOX_LABELS[box]}` : kind === 'early' ? `Early · ${BOX_LABELS[box]}` : BOX_LABELS[box];
    const progress = Math.round((done.size / uniqueTotal) * 100);
    view.innerHTML = `<div class="study">
      <div class="study-top"><span>${done.size}/${uniqueTotal}</span>
        <div class="progress"><div style="width:${progress}%"></div></div>
        <span>${label}</span><span class="pts" title="Points this session">+${fmtNum(points)}</span></div>
      <div class="flashcard" id="fc" role="button" tabindex="0" aria-label="${flipped ? 'Answer shown' : 'Show answer'}">
        ${side(...q)}
        ${flipped ? `<div class="answer">${side(...a)}</div>` : `<div class="hint">Tap to show answer</div>`}
      </div>
      ${flipped
        ? `<div class="answer-btns"><button class="btn miss" data-act="miss">Missed</button><button class="btn got" data-act="got">Got it</button></div>`
        : `<div class="answer-btns" style="grid-template-columns:1fr"><button class="btn primary" data-act="flip">Show answer</button></div>`}
      <div class="kbd-hint">Space: show answer · ← or 1: missed · → or 2: got it${flipped ? ' · swipe works on phones' : ''}</div>
    </div>`;
    wireSwipe($('#fc'));
  }

  function flip() {
    if (busy || finished) return;
    flipped = !flipped;
    sounds.flip();
    haptic('tap');
    render();
  }

  async function answer(correct) {
    if (!flipped || busy || finished) return;
    busy = true;
    const c = current();
    const now = Date.now();
    const dt = Math.min(now - last, 60_000); // cap idle time per card
    last = now;
    answered++;
    if (correct) right++;
    const retry = missed.has(c.id);
    const kind = R.kindOf(c, { mode, retry, now });
    const before = L.boxOf(c.id);

    if (correct) done.add(c.id);
    else {
      missed.add(c.id);
      queue.splice(Math.min(idx + 4, queue.length), 0, c.id); // see it again after ~3 cards
    }
    (correct ? sounds.got : sounds.miss)();
    haptic(correct ? 'got' : 'miss');
    $('#fc')?.classList.add(correct ? 'swipe-right' : 'swipe-left');

    const p = L.answer(c, correct, { retry, practice: mode === 'today' });
    await store.put(p);
    const counts = mode !== 'today' && !retry;
    const up = counts && correct && p.box > before ? 1 : 0;
    const back = counts && !correct ? 1 : 0;
    promoted += up;
    demoted += back;

    if (!multBySet.has(c.setId)) multBySet.set(c.setId, R.multiplier(R.streakForToday(c.setId)));
    const mult = multBySet.get(c.setId);
    const x = L.summary(c.setId);
    const cleared = kind === 'review' && x.due === 0 && !R.clearedToday(c.setId);

    // The log keeps answer counts by kind; points are worked out from them.
    const prev = logsBySet.get(c.setId) ||
      { id: store.uid(), kind: 'log', setId: c.setId, day: L.dayKey(start), start, mode, mult,
        ms: 0, reviewed: 0, correct: 0, learned: 0, up: 0, back: 0, tally: {} };
    const tally = { ...prev.tally, [kind]: [...(prev.tally[kind] || [0, 0])] };
    tally[kind][correct ? 0 : 1]++;
    const log = {
      ...prev, end: now, ms: prev.ms + dt, reviewed: prev.reviewed + 1, correct: prev.correct + (correct ? 1 : 0),
      tally, learned: prev.learned + (kind === 'new' ? 1 : 0),
      up: prev.up + up, back: prev.back + back, mastery: x.mastery, cleared: !!(prev.cleared || cleared)
    };
    const pts = R.logPoints(log) - R.logPoints(prev);
    logsBySet.set(c.setId, log);
    points = [...logsBySet.values()].reduce((s, l) => s + R.logPoints(l), 0);
    await store.put(log);

    floatPoints(pts);
    if (cleared) toast(`All due cards done${all ? ` in “${store.get(c.setId)?.name}”` : ''} · +${Math.round(R.CLEAR_BONUS * mult)} bonus`);
    const fresh = await R.checkMilestones();
    if (fresh.length) {
      sessionMiles.push(...fresh);
      celebrate(fresh);
    }
    setTimeout(() => {
      idx++;
      flipped = false;
      busy = false;
      render();
    }, 170);
  }

  function finish() {
    if (finished) return;
    finished = true;
    sounds.done();
    const ms = [...logsBySet.values()].reduce((s, l) => s + l.ms, 0);
    const li = R.levelInfo(R.totalPoints());
    const miles = sessionMiles.filter((m) => m.type !== 'started');
    const nb = nextButtons();
    view.innerHTML = `<div class="done-card">
      <div class="big">Done</div>
      <p class="muted">${plural(uniqueTotal, 'card')} · ${answered ? pct(right / answered) : '0%'} correct · ${fmtDur(ms)}</p>
      <p class="small muted">${mode === 'today' ? 'Same-day review: boxes unchanged' : `${promoted} moved up · ${demoted} back to Box 1`}</p>
      <div class="earned">+${fmtNum(points)} points${li.level > levelBefore ? ` · <strong>Level ${li.level}!</strong>` : ''}</div>
      <div class="done-level">${levelCard({ link: false })}</div>
      ${miles.length ? `<ul class="list panel done-miles">${miles.map((m) => `<li><div class="item">${mileIcon(m)}
        <div class="main"><div class="name">${esc(mileTitle(m))}</div><div class="sub">${esc(mileDetail(m))}</div></div>
        ${R.milePoints(m) ? `<span class="pts">+${fmtNum(R.milePoints(m))}</span>` : ''}</div></li>`).join('')}</ul>` : ''}
      <div class="next-btns"><a class="btn${nb.includes('primary') ? '' : ' primary'}" href="${backTo}">Back</a>${nb}</div></div>`;
    sync.sync();
  }

  function wireSwipe(el) {
    let x0 = null, y0 = null, pid = null;
    el.addEventListener('pointerdown', (e) => { x0 = e.clientX; y0 = e.clientY; pid = e.pointerId; });
    el.addEventListener('pointermove', (e) => {
      if (x0 === null || e.pointerId !== pid || !flipped) return;
      const dx = e.clientX - x0;
      if (Math.abs(dx) > 10) el.style.transform = `translateX(${dx * 0.4}px) rotate(${dx * 0.02}deg)`;
    });
    el.addEventListener('pointerup', (e) => {
      if (x0 === null || e.pointerId !== pid) return;
      const dx = e.clientX - x0;
      const dy = e.clientY - y0;
      x0 = null;
      el.style.transform = '';
      if (flipped && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy)) answer(dx > 0);
      else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) flip();
    });
    el.addEventListener('pointercancel', () => { x0 = null; el.style.transform = ''; });
  }

  view.onclick = (e) => {
    goNext(e);
    const a = e.target.closest('[data-act]');
    if (!a) return;
    if (a.dataset.act === 'flip') flip();
    else if (a.dataset.act === 'got') answer(true);
    else if (a.dataset.act === 'miss') answer(false);
  };
  const onKey = (e) => {
    if (finished || $('.modal-back') || e.target.closest?.('input, textarea')) return;
    if (e.key === ' ' || (e.key === 'Enter' && !flipped)) { e.preventDefault(); if (!flipped) flip(); }
    else if (flipped && (e.key === 'ArrowRight' || e.key === '2')) { e.preventDefault(); answer(true); }
    else if (flipped && (e.key === 'ArrowLeft' || e.key === '1')) { e.preventDefault(); answer(false); }
  };
  document.addEventListener('keydown', onKey);
  render();
  return () => {
    document.removeEventListener('keydown', onKey);
    sync.sync();
  };
}

// ---------- Stats ----------
function niceCeil(v) {
  if (v <= 0) return 10;
  const steps = [2, 4, 10, 20, 30, 60, 90, 120, 180, 240]; // even, so the midline label is whole
  return steps.find((s) => s >= v) || Math.ceil(v / 60) * 60;
}

function statsView() {
  setHeader('Stats', { back: '#/' });
  const logs = store.logs();
  const sets = store.sets();
  const byDay = new Map();
  const bySet = new Map();
  let totalMs = 0;
  for (const l of logs) {
    totalMs += l.ms || 0;
    const d = byDay.get(l.day) || { ms: 0, reviewed: 0, correct: 0 };
    d.ms += l.ms || 0; d.reviewed += l.reviewed || 0; d.correct += l.correct || 0;
    byDay.set(l.day, d);
    const s = bySet.get(l.setId) || { ms: 0, reviewed: 0, correct: 0, last: 0 };
    s.ms += l.ms || 0; s.reviewed += l.reviewed || 0; s.correct += l.correct || 0; s.last = Math.max(s.last, l.start || 0);
    bySet.set(l.setId, s);
  }

  // Streak: consecutive days with reviews, ending today (or yesterday if today has none yet).
  let streak = 0;
  let t = Date.now();
  if (!byDay.get(L.dayKey(t))?.reviewed) t = L.addDays(t, -1);
  while (byDay.get(L.dayKey(t))?.reviewed) { streak++; t = L.addDays(t, -1); }

  const today = byDay.get(L.dayKey()) || { ms: 0, reviewed: 0, correct: 0 };
  let wk = { reviewed: 0, correct: 0 };
  for (let i = 0; i < 7; i++) {
    const d = byDay.get(L.dayKey(L.addDays(Date.now(), -i)));
    if (d) { wk.reviewed += d.reviewed; wk.correct += d.correct; }
  }

  const days = [];
  for (let i = 13; i >= 0; i--) {
    const dt = L.addDays(Date.now(), -i);
    days.push({ t: dt, ...(byDay.get(L.dayKey(dt)) || { ms: 0, reviewed: 0, correct: 0 }) });
  }
  const maxMin = niceCeil(Math.max(...days.map((d) => d.ms / 60000)));
  const readout = (d) =>
    `${new Date(d.t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} · ${fmtDur(d.ms)} · ${plural(d.reviewed, 'review')}`;

  const overall = [0, 0, 0, 0, 0, 0];
  const setRows = sets.map((s) => {
    const x = L.summary(s.id);
    x.boxes.forEach((n, b) => { overall[b] += n; });
    const a = bySet.get(s.id) || { ms: 0, reviewed: 0, correct: 0, last: 0 };
    return `<tr><td><a href="#/set/${encodeURIComponent(s.id)}">${esc(s.name)}</a></td>
      <td>${pct(x.mastery)}</td><td>${x.total}</td><td>${x.due}</td><td>${fmtDur(a.ms)}</td>
      <td>${a.reviewed}</td><td>${a.reviewed ? pct(a.correct / a.reviewed) : '–'}</td><td>${a.last ? fmtDay(a.last) : '–'}</td></tr>`;
  }).join('');

  view.innerHTML = `
    <div class="tiles">
      <div class="tile"><div class="v">${streak}</div><div class="k">day streak</div></div>
      <div class="tile"><div class="v">${fmtDur(today.ms)}</div><div class="k">today · ${plural(today.reviewed, 'review')}</div></div>
      <div class="tile"><div class="v">${fmtDur(totalMs)}</div><div class="k">total study time</div></div>
      <div class="tile"><div class="v">${wk.reviewed ? pct(wk.correct / wk.reviewed) : '–'}</div><div class="k">accuracy, last 7 days</div></div>
    </div>

    <div class="section-title">Study time, last 14 days</div>
    <div class="panel chart" style="padding-top:22px">
      <div class="bars" id="bars">
        <div class="gl" style="bottom:100%"><span>${maxMin}m</span></div>
        <div class="gl" style="bottom:50%"><span>${maxMin / 2}m</span></div>
        ${days.map((d, i) => {
          const h = Math.min(100, (d.ms / 60000 / maxMin) * 100);
          return `<div class="col" data-i="${i}" title="${esc(readout(d))}">
            <div class="b" style="height:${h}%;${d.ms ? 'min-height:2px' : ''}"></div></div>`;
        }).join('')}
      </div>
      <div class="xlabels">${days.map((d, i) => `<span${i === 13 ? ' style="font-weight:700;color:var(--text)"' : ''}>${new Date(d.t).getDate()}</span>`).join('')}</div>
      <div class="chart-read" id="chartRead">${readout(days[13])}</div>
    </div>

    <div class="section-title">All cards by box</div>
    <div class="panel pad">${boxBar(overall, true)}${boxLegend(overall)}</div>

    <div class="section-title">By set</div>
    <div class="panel table-wrap">
      ${sets.length ? `<table class="stats"><thead><tr><th>Set</th><th>Mastery</th><th>Cards</th><th>Due</th><th>Time</th><th>Reviews</th><th>Accuracy</th><th>Last</th></tr></thead>
      <tbody>${setRows}</tbody></table>` : '<div class="empty">No sets yet.</div>'}
    </div>
    <p class="small muted" style="margin:10px 4px">Time counts only while answering cards, up to 60 s per card, so idle screens don't add up.</p>`;

  const bars = $('#bars');
  const show = (e) => {
    const col = e.target.closest('.col');
    if (!col) return;
    bars.querySelectorAll('.col.sel').forEach((c) => c.classList.remove('sel'));
    col.classList.add('sel');
    $('#chartRead').textContent = readout(days[+col.dataset.i]);
  };
  bars.addEventListener('pointerover', show);
  bars.addEventListener('click', show);
}

// ---------- Timeline (levels + milestones) ----------
function pointsHelpHtml() {
  const P = R.POINTS;
  const row = (label, [g, m]) => `<tr><td>${label}</td><td>${g}</td><td>${m}</td></tr>`;
  return `<table class="stats pts-table"><thead><tr><th>Each answer</th><th>Got it</th><th>Missed</th></tr></thead><tbody>
      ${row('A card that’s due', P.review)}
      ${row('New card (first time)', P.new)}
      ${row('Study ahead (not due yet)', P.early)}
      ${row('Same day again: Review today, retries', P.again)}
    </tbody></table>
    <ul class="small help-list">
      <li><strong>Set streaks:</strong> +${Math.round(R.STREAK_STEP * 100)}% for each day in a row you study a set, up to double at ${R.STREAK_CAP_DAYS} days.</li>
      <li><strong>All due cards done</strong> in a set: +${R.CLEAR_BONUS}, once a day per set (streak bonus applies).</li>
      <li><strong>Milestones:</strong> completing a set +${R.BONUS.learnedPerCard} per card, mastering a set +${R.BONUS.masteredPerCard} per card,
        a streak +${R.BONUS.streakPerDay} per day of it, cards-learned goals +${R.BONUS.cardsPerCard} per card.</li>
      <li><strong>Levels:</strong> each level takes ${fmtNum(R.LEVEL_STEP)} × your current level in points.</li>
      <li>Missing a due card still earns points, and it comes back sooner, so grade yourself honestly.</li>
    </ul>`;
}

function timelineView() {
  setHeader('Timeline', { back: '#/settings' });
  const total = R.totalPoints();
  const li = R.levelInfo(total);
  const sk = R.streak();
  const miles = R.milestones();

  const next = [[`Level ${li.level + 1}`, `${fmtNum(li.need)} points to go`]];
  const sGoal = R.STREAK_GOALS.find((g) => g > sk.days && !store.get(`m:streak:${g}`));
  if (sGoal) next.push([`${sGoal}-day streak`, `${plural(sGoal - sk.days, 'more day')}${sk.days && !sk.today ? ', starting today' : ''}`]);
  const learned = R.cardsLearned();
  const cGoal = R.CARD_GOALS.find((g) => g > learned && !store.get(`m:cards:${g}`));
  if (cGoal) next.push([`${fmtNum(cGoal)} cards learned`, `${fmtNum(cGoal - learned)} to go`]);
  let close = null;
  for (const s of store.sets()) {
    if (store.get(`m:mastered:${s.id}`)) continue;
    const x = L.summary(s.id);
    if (x.total && x.mastery > 0 && (!close || x.mastery > close.x.mastery)) close = { s, x };
  }
  if (close) next.push([`Master “${close.s.name}”`, `${pct(close.x.mastery)} there · ${plural(close.x.total - close.x.boxes[L.MAX_BOX], 'card')} to get to Box 5`]);

  let month = '';
  const rows = miles.map((m) => {
    const mo = new Date(m.at).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const head = mo !== month ? `<li class="tl-month">${esc(mo)}</li>` : '';
    month = mo;
    return `${head}<li class="tl-item mile">${mileIcon(m)}<div class="main">
      <div class="row"><strong>${esc(mileTitle(m))}</strong><span class="spacer"></span>${R.milePoints(m) ? `<span class="pts">+${fmtNum(R.milePoints(m))}</span>` : ''}</div>
      <div class="small muted">${fmtDate(m.at)} · ${esc(mileDetail(m))}</div></div></li>`;
  }).join('');

  view.innerHTML = `
    ${levelCard({ link: false })}
    <div class="tiles" style="margin-top:8px">
      <div class="tile"><div class="v">${fmtNum(R.pointsOn(L.dayKey()))}</div><div class="k">points today</div></div>
      <div class="tile"><div class="v">${sk.days}</div><div class="k">day streak${sk.days && !sk.today ? ' · study today' : ''}</div></div>
      <div class="tile"><div class="v">${R.bestStreak()}</div><div class="k">best streak</div></div>
      <div class="tile"><div class="v">${miles.length}</div><div class="k">milestones</div></div>
    </div>

    <div class="section-title">Up next</div>
    <ul class="list panel">${next.map(([a, b]) => `<li><div class="item"><div class="main"><div class="name">${esc(a)}</div><div class="sub">${esc(b)}</div></div></div></li>`).join('')}</ul>

    <div class="section-title">Milestones</div>
    <div class="panel">${miles.length ? `<ol class="tl miles">${rows}</ol>` : '<div class="empty">Study a set to reach your first milestone.</div>'}</div>

    <details class="panel help"><summary>How points work</summary><div class="pad" style="padding-top:0">${pointsHelpHtml()}</div></details>`;
}

// ---------- Settings ----------
function applyAppearance() {
  const s = store.settings();
  const r = document.documentElement;
  if (s.theme === 'system') delete r.dataset.theme;
  else r.dataset.theme = s.theme;
  r.dataset.size = s.size;
}

function settingsView() {
  setHeader('Settings', { back: '#/' });
  const seg = (key, opts) => {
    const v = store.settings()[key];
    return `<div class="seg" role="group">${opts.map(([val, label]) =>
      `<button data-seg="${key}" data-val="${val}" aria-pressed="${v === val}">${label}</button>`).join('')}</div>`;
  };
  const toggle = (key) => `<label class="toggle"><input type="checkbox" data-tog="${key}" ${store.settings()[key] ? 'checked' : ''}><span></span></label>`;

  const syncHtml = () => {
    const s = sync.status();
    if (!s.configured) {
      return `<div class="pad small">Sync isn't set up yet. Add your Supabase project URL and anon key to <code>config.js</code> (see README). Until then everything stays on this device.</div>`;
    }
    if (!s.signedIn) {
      return `<div class="pad">
        <label class="field"><span>Email</span><input type="email" id="sEmail" autocomplete="username" inputmode="email"></label>
        <label class="field"><span>Password</span><input type="password" id="sPass" autocomplete="current-password"></label>
        <button class="btn primary" data-act="signin">Sign in</button>
        <div class="small" id="sErr" style="color:var(--bad);margin-top:8px">${esc(s.error || '')}</div></div>`;
    }
    const stateText = { busy: 'Syncing…', ok: 'Up to date', error: 'Error', offline: 'Offline', idle: 'Idle' }[s.state] || s.state;
    return `<div class="setting"><span class="label">Signed in as<br><strong>${esc(s.email)}</strong></span>
        <button class="btn sm" data-act="signout">Sign out</button></div>
      <div class="setting"><span class="label">${stateText}${s.error ? `: <span style="color:var(--bad)">${esc(s.error)}</span>` : ''}<br>
        <span class="small muted">Last sync ${fmtWhen(s.lastSync)}${s.pending ? ` · ${s.pending} changes waiting` : ''}</span></span>
        <button class="btn sm" data-act="syncnow">Sync now</button></div>`;
  };

  const li = R.levelInfo(R.totalPoints());
  view.innerHTML = `
    <div class="section-title">Progress</div>
    <div class="panel">
      <a class="setting link" href="#/timeline"><span class="label"><strong>Timeline</strong><br>
        <span class="small muted">Level ${li.level} · ${fmtNum(li.points)} points · ${plural(R.milestones().length, 'milestone')}</span></span>
        <span class="chev" aria-hidden="true">›</span></a>
    </div>

    <div class="section-title">Appearance</div>
    <div class="panel">
      <div class="setting"><span class="label">Theme</span>${seg('theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']])}</div>
      <div class="setting"><span class="label">Text size</span>${seg('size', [['s', 'S'], ['m', 'M'], ['l', 'L']])}</div>
    </div>

    <div class="section-title">Feedback</div>
    <div class="panel">
      <div class="setting"><span class="label">Sounds</span>${toggle('sound')}</div>
      <div class="setting"><span class="label">Haptics<br><span class="small muted">iPhone needs iOS 18 or later</span></span>${toggle('haptics')}</div>
    </div>

    <div class="section-title">Study</div>
    <div class="panel">
      <div class="setting"><span class="label">New cards per day, per set</span>
        <input type="number" id="newPerDay" min="0" max="999" value="${store.settings().newPerDay}" style="width:84px;text-align:right"></div>
      <div class="setting small muted" style="display:block">Boxes: missed → Box 1 (tomorrow). Got it → next box. Review gaps: Box 1 · 1 day, Box 2 · 3 days, Box 3 · 7 days, Box 4 · 14 days, Box 5 · 30 days.
        <br>Study ahead moves cards up before they're due, one box per day. Review today repeats today's cards without changing boxes.</div>
    </div>

    <div class="section-title">Sync</div>
    <div class="panel" id="syncBox">${syncHtml()}</div>

    <div class="section-title">Data</div>
    <div class="panel pad">
      <div class="row wrap">
        <button class="btn sm" data-act="import">Import JSON</button>
        <button class="btn sm" data-act="backup">Export backup</button>
        <button class="btn sm" data-act="format">Import format</button>
      </div>
      <p class="small muted" style="margin:8px 0 0">Restore a backup with Import JSON. Keep a backup even with sync on.</p>
    </div>

    <div class="section-title">This device</div>
    <div class="panel pad">
      <button class="btn sm danger" data-act="erase">Erase data on this device</button>
      <p class="small muted" style="margin:8px 0 0">Your Supabase copy is kept and comes back when you sign in.</p>
    </div>`;

  const refreshSync = () => {
    const s = sync.status();
    if (!s.signedIn && $('#sEmail') && s.state !== 'error') return; // don't wipe a half-typed form
    $('#syncBox').innerHTML = syncHtml();
  };
  const unsub = sync.onStatus(refreshSync);

  view.onchange = (e) => {
    const tog = e.target.dataset.tog;
    if (tog) {
      store.setSetting(tog, e.target.checked);
      if (e.target.checked) { tog === 'sound' ? sounds.got() : haptic('tap'); }
    }
    if (e.target.id === 'newPerDay') {
      const n = Math.max(0, Math.min(999, parseInt(e.target.value, 10) || 0));
      e.target.value = n;
      store.setSetting('newPerDay', n);
      toast(`${n} new cards per day`);
    }
  };
  view.onclick = async (e) => {
    const segBtn = e.target.closest('[data-seg]');
    if (segBtn) {
      store.setSetting(segBtn.dataset.seg, segBtn.dataset.val);
      applyAppearance();
      segBtn.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === segBtn)));
      return;
    }
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    if (act === 'signin') {
      const email = $('#sEmail').value.trim();
      const pass = $('#sPass').value;
      if (!email || !pass) { $('#sErr').textContent = 'Enter your email and password.'; return; }
      a.disabled = true;
      a.textContent = 'Signing in…';
      try {
        await sync.signIn(email, pass);
        toast('Signed in');
        $('#syncBox').innerHTML = syncHtml();
      } catch (err) {
        a.disabled = false;
        a.textContent = 'Sign in';
        $('#sErr').textContent = err.message;
      }
    } else if (act === 'signout') {
      if (!(await confirmBox('Sign out?', 'Your cards stay on this device. Changes sync again after you sign back in.', 'Sign out'))) return;
      await sync.signOut();
      $('#syncBox').innerHTML = syncHtml();
    } else if (act === 'syncnow') {
      await sync.sync();
      const s = sync.status();
      toast(s.state === 'ok' ? 'Synced' : s.error || 'Sync did not finish');
    } else if (act === 'import') {
      openImport();
    } else if (act === 'backup') {
      saveJson(`flashcards-backup-${L.dayKey()}.json`, io.backup());
    } else if (act === 'format') {
      modal({ title: 'Import format', body: formatHelpHtml(), buttons: [{ label: 'Close', cls: 'primary', value: true }] });
    } else if (act === 'erase') {
      const ok = await confirmBox('Erase this device?', 'All sets, cards, progress and stats on this device are deleted. Export a backup first if sync is off. This cannot be undone here.', 'Erase', true);
      if (!ok) return;
      await store.clearAll();
      store.meta('cursor', null);
      store.meta('lastSync', null);
      toast('Device data erased');
      location.hash = '#/';
    }
  };
  return unsub;
}

// ---------- Sync indicator ----------
function updateDot(s) {
  const dot = $('#syncDot');
  if (!s.configured || !s.signedIn) { dot.removeAttribute('data-state'); dot.title = 'Sync off'; return; }
  dot.dataset.state = s.state === 'idle' ? 'ok' : s.state;
  dot.title = s.state === 'error' ? `Sync error: ${s.error}` : `Sync: ${s.state} · last ${fmtWhen(s.lastSync)}`;
}

// ---------- Boot ----------
async function boot() {
  applyAppearance();
  try {
    await store.open();
  } catch (e) {
    view.innerHTML = `<div class="empty">Storage is unavailable (${esc(e.message)}). Private browsing can block it.</div>`;
    return;
  }
  sync.onStatus(updateDot);
  updateDot(sync.status());
  route();
  silentCheck(300); // records milestones from study done before this version, or on other devices
  sync.autoSync();
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  if ('serviceWorker' in navigator && !local) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW registration failed', e));
  }
}
boot();
