# Leitner Flashcards — Plan

A compact flashcard web app for phone and desktop. Installs to the iPhone home
screen, works offline, and syncs to Supabase. Single user.

This file is the working reference for building the app. Update it when a
decision changes.

## Decisions (from the planning conversation)

| Topic | Decision |
|---|---|
| Scheduling | Leitner boxes (5 boxes, binary Missed / Got it) |
| Study modes | Flip only. Options: reverse direction, shuffle |
| Card content | Text front/back, optional image on each side. No cloze |
| Progress | Per-set mastery + a Stats page (time per set, per day, streak, accuracy, …) |
| Daily limits | 20 new cards per set per day (setting); all due reviews, no cap |
| Own pace | Study ahead (early promotion, one box per card per day) and Review today (same-day repeat, boxes unchanged) |
| Rewards | Points per answer, set-streak multiplier, levels, milestones on a Settings → Timeline page |
| Storage / sync | Local-first (IndexedDB) + Supabase sync across devices |
| Import | JSON import of sets; format shown in the import dialog and in Settings |
| Editing | Create/edit/delete cards; create/rename/delete/reorder sets |
| Style | Compact, not fancy. Light/dark/system theme, text size, sound, haptics |
| Tech | Plain HTML/CSS/JS, no build step, ES modules, PWA |

## Study method

- **Active recall:** the answer is hidden until the card is tapped.
- **Leitner boxes:** new cards are box 0 (unseen). Got it → box + 1 (max 5).
  Missed → box 1.
- **Intervals by box:** 1 → 1 day, 2 → 3 days, 3 → 7 days, 4 → 14 days,
  5 → 30 days. A card is due from local midnight of its due day.
- **In-session relearning:** a missed card goes back into the queue a few cards
  later until answered right. It stays in box 1 for the day (no promotion on
  the retry).
- **Queue:** due cards (lowest box first), then up to the daily limit of new
  cards. Shuffle mixes the whole queue.
- **Study ahead:** cards not due yet and not studied today (soonest due
  first), then new cards past today's allowance. Got it moves the card up as
  usual; missed sends it to box 1. Skipping cards seen today caps progress at
  one box per card per day. (Replaced "Practice all".)
- **Review today:** cards answered today, weakest first. Counts as a review
  but leaves box and due date alone.
- **Study all due:** one session across every set from the home screen; when
  nothing is due, the home screen offers Study ahead across all sets.
- **Mastery %:** average of box / 5 over all cards in a set (new = 0). Also show
  the box distribution as a small stacked bar.

## Points, levels, milestones

All in `js/rewards.js`, derived from synced records. Logs store answer counts
by kind (`tally`) and the session's streak bonus (`mult`); milestones store
what they count. Points are computed from those with the current values, so a
rebalance re-scores all history, and level-ups the points no longer reach are
removed.

- **Per answer** [Got it / Missed]: due card 10 / 4; new card 5 / 2; Study
  ahead (not due yet) 3 / 1; same day again (Review today, in-session retry)
  1 / 0. Due reviews are worth the most because they're what builds long-term
  memory. Missing a due card still earns something so honest grading isn't
  punished.
- **Set streak:** consecutive days a set was studied. +10% per day, up to ×2 at
  11 days. Fixed per set for a session.
- **All due cards done** in a set: +50 × streak bonus, once per set per day
  (`log.cleared`).
- **Levels:** each level costs 300 × the current level; level L starts at
  150·L·(L−1) (L2 300, L5 3,000, L10 13,500, L20 57,000).
- **Milestones** (`mile` records, fixed ids so devices don't duplicate them):
  `m:started:<set>`, `m:learned:<set>` (every card studied, +10/card),
  `m:mastered:<set>` (every card in box 5, +50/card), `m:streak:<n>` for
  3/7/14/30/60/100/180/365 days (+25/day), `m:cards:<n>` for cards learned
  (+2/card), and `m:level:<n>`. Checked after every answer (with a toast) and
  quietly at startup and after sync. Dates are rebuilt from history where
  possible, so study from before this feature counts.
- Logs saved before points existed can't tell new cards from due ones, so
  every answer counts at the new-card rate (old "Practice all" logs at the
  same-day rate).

## Screens (hash routes)

- `#/` **Home:** level bar, list of sets (due count, card count, mastery bar),
  "Study all due", New set, Import, edit mode for reordering sets.
- `#/set/<id>` **Set:** stats line, box distribution, set streak, Study /
  Study ahead / Review today, Reverse + Shuffle toggles, timeline (one row per
  study day: points, mastery and change, reviews, new, moved up, missed, time,
  milestone chips), card list with search, Add card, set menu (rename, export,
  delete).
- `#/card/<setId>/<cardId|new>` **Card editor:** front, back, optional
  image per side, Save, Save & add another, Delete.
- `#/study/<setId|all>?mode=due|ahead|today&rev=0|1&shuf=0|1` **Study:** tap
  to flip; after flip Missed / Got it. Swipe left/right after flip. Keyboard:
  Space flip, ←/1 missed, →/2 got it. Session points in the top bar, "+n"
  after each answer. End screen with summary, points, level, milestones, and
  buttons for whatever can be studied next.
- `#/stats` **Stats:** streak, today, total time, 7-day accuracy, minutes per
  day (last 14 days), per-set table, overall box distribution.
- `#/settings` **Settings:** Timeline link, theme, text size, sound, haptics,
  new cards per day, sync sign-in, import/export, import format help.
- `#/timeline` **Timeline:** level, points today, streak, best streak, "Up
  next" goals, milestones by month, how points work.

## Data model

All records live in one IndexedDB store and one Supabase table, keyed by `id`.
Each has `kind`, `updatedAt` (ms), `deleted` (soft delete), and locally a
`dirty` flag.

- `set`: `name`, `order`, `createdAt`
- `card`: `setId`, `front`, `back`, `frontImg?`, `backImg?` (data URLs,
  resized to max 800px JPEG), `createdAt`
- `prog` (id `p:<cardId>`): `cardId`, `setId`, `box`, `due`, `firstSeen`,
  `lastSeen`, `reviews`, `correct`. Kept apart from `card` so editing a card on
  one device and studying it on another don't overwrite each other.
- `log` (one per set per study session): `setId`, `day` (YYYY-MM-DD),
  `start`, `end`, `ms`, `reviewed`, `correct`, `mode`, `tally` (answers by
  kind: `{ review|new|early|again: [got, missed] }`), `mult` (streak bonus),
  `learned` (new cards), `up` (moved up), `back` (sent to box 1), `mastery`
  (after the last answer), `cleared` (finished every due card)
- `mile` (milestone): `type` (level | started | learned | mastered | streak |
  cards), `at`, plus `level`, `setId` + `name`, `cards`, `days` or `count`

Time counting: each answered card adds the time since the last interaction,
capped at 60 s, so an idle screen doesn't inflate stats.

Device-only settings (theme, size, sound, haptics, new/day) live in
localStorage and are not synced.

## Sync (Supabase)

- Auth: email + password via Supabase Auth REST (`/auth/v1/token`). The user
  is created in the Supabase dashboard, and sign-ups are disabled. Magic links
  are avoided because iOS home-screen apps don't share storage with Safari.
- Table `items(user_id, id, kind, data jsonb, updated_at bigint, deleted,
  server_updated_at timestamptz)`, primary key `(user_id, id)`, RLS
  `auth.uid() = user_id`.
- Trigger: an update with an older `updated_at` is ignored (last write wins),
  and `server_updated_at` is set on every write.
- Push: upsert dirty records in chunks (≤ ~1 MB). Clear `dirty` only if the
  record didn't change during the push.
- Pull: rows with `server_updated_at` greater than the saved cursor (minus 10 s
  overlap), paged. Apply a row if it's newer than the local copy and the local
  copy isn't dirty-and-newer.
- When it runs: app start, 3 s after an edit, end of a study session, when the
  app goes to the background, when the device comes back online, and on
  "Sync now".
- No supabase-js dependency: plain `fetch` to the REST endpoints.
- `config.js` holds the project URL and anon key (safe to publish with RLS on).

## Import format

```json
{
  "name": "Spanish basics",
  "cards": [
    { "front": "hola", "back": "hello" },
    { "front": "gracias", "back": "thank you", "backImage": "https://…" }
  ]
}
```

- Also accepted: an array of sets, `{ "sets": [...] }`, cards as
  `["front", "back"]` pairs, and the app's full backup file.
- If a set with the same name exists: choose Merge or Create new. Merge matches
  cards by front text, updates changed backs, adds new cards, and keeps all
  progress.
- Export set uses the same format, so exports re-import cleanly.

## PWA / iPhone

- `manifest.webmanifest`, `apple-touch-icon` (PNG 180), icons 192/512,
  `display: standalone`, safe-area padding, inputs ≥ 16px (no zoom on focus).
- Service worker: precache the app shell, stale-while-revalidate for
  same-origin GETs, never touch Supabase requests.
- Ask for `navigator.storage.persist()`.
- Haptics: `navigator.vibrate` where it exists, plus the iOS 18+ switch-input
  trick (best effort).
- Sounds: short Web Audio tones, no audio files.

## Hosting

Static files, so any HTTPS static host works. Default: GitHub Pages from this
repo. Supabase only provides auth + database.

## File layout

```
index.html            app shell
styles.css
config.js             Supabase URL + anon key
js/store.js           IndexedDB, in-memory records, settings
js/leitner.js         scheduling + queue building
js/sync.js            Supabase auth + push/pull
js/rewards.js         points, levels, streaks, milestones
js/app.js             router, views, import/export, sound/haptics
sw.js                 service worker
manifest.webmanifest
icons/                PNG icons
supabase/schema.sql   table, RLS, trigger
sample-set.json       example import
README.md             setup steps
```

## Later / not now

- Cloze cards (skipped by choice)
- Typed-answer and multiple-choice modes
- Supabase Storage for images (data URLs in jsonb are fine at personal scale)
