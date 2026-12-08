# Leitner Flashcards

A compact flashcard app for phone and desktop. It uses Leitner boxes for
spaced review, works offline, installs to the iPhone home screen, and syncs
between devices through Supabase.

Plain HTML/CSS/JS with no build step. See [PLAN.md](PLAN.md) for the design decisions.

## Features

- Sets of front/back cards, with an optional image on each side
- Leitner boxes: missed → Box 1 (tomorrow); got it → next box
  (Box 1 · 1 day, 2 · 3 days, 3 · 7 days, 4 · 14 days, 5 · 30 days)
- Study due cards plus a daily allowance of new cards (default 20 per set)
- Study ahead: move cards up before they're due (one box per card per day),
  and learn new cards past the daily limit
- Review today: go over today's cards again without changing boxes
- Reverse (back first) and shuffle options; tap to flip, swipe or use the
  keyboard to answer (Space, ←/1, →/2)
- Per-set mastery, box distribution and a day-by-day timeline; Stats page with
  streak, study time per day and per set, and accuracy
- Points and levels: due reviews score the most, new cards half, studying
  ahead less, same-day repeats almost nothing, plus set-streak bonuses and big
  bonuses for completing and mastering sets and for long streaks.
  Settings → Timeline lists milestones (levels, sets completed and mastered,
  streaks, cards learned)
- JSON import (with merge), set export, full backup/restore
- Light/dark/system theme, text size, sounds, haptics (iPhone: iOS 18+)

## Run it locally

Any static file server works:

```powershell
python -m http.server 8080
```

Then open <http://localhost:8080>. The service worker is skipped on localhost
so edits show up on reload.

## Set up sync (Supabase)

1. **Create the table.** In your Supabase project open **SQL Editor → New
   query**, paste [supabase/schema.sql](supabase/schema.sql), and run it.
2. **Create your user.** **Authentication → Users → Add user → Create new
   user**: enter your email and a password, and tick **Auto Confirm User**.
3. **Turn off sign-ups** so nobody else can make an account:
   **Authentication → Sign In / Providers → Allow new users to sign up → off**.
4. **Add the keys.** **Project Settings → API Keys** (or **API**): copy the
   **Project URL** and the **anon / publishable** key into [config.js](config.js).
   The anon key is meant to be public; row-level security limits every row to
   its owner.
5. In the app, open **Settings → Sync** and sign in.

Sync runs on launch, a few seconds after edits, at the end of a study session,
when the app goes to the background, and when you tap **Sync now**. If the
same card is changed on two devices, the most recent change wins.

## Put it on your iPhone

The app needs to be served over HTTPS. GitHub Pages is free:

1. Push this folder to a GitHub repository.
2. **Settings → Pages → Build and deployment → Deploy from a branch**, branch
   `main`, folder `/ (root)`.
3. Open `https://<your-username>.github.io/<repo-name>/` in **Safari** on the
   iPhone, tap **Share → Add to Home Screen**.
4. Open it from the home screen and sign in under **Settings**.

The home-screen app keeps its own storage, separate from Safari, so sign in
from the home-screen app, not from the Safari tab.

**Updating:** after you change files, bump `VERSION` in [sw.js](sw.js). Open
apps pick up the new files on the next launch after that.

## Import format

One set per file:

```json
{
  "name": "Spanish basics",
  "cards": [
    { "front": "hola", "back": "hello" },
    { "front": "gracias", "back": "thank you" },
    { "front": "el perro", "back": "the dog", "backImage": "https://example.com/dog.jpg" }
  ]
}
```

- `front` and `back` are text; use `\n` for line breaks.
- `frontImage` / `backImage` are optional: an image URL or a `data:image/...` URL.
- Several sets at once: a list `[ {...}, {...} ]`, or `{ "sets": [ ... ] }`.
- A card can also be a pair: `["hola", "hello"]`.
- Importing a set whose name already exists offers **Merge**: cards are matched
  by front text, changed backs are updated, new cards are added, and progress
  is kept.
- **Export JSON** on a set produces this same format. Backups from
  **Settings → Export backup** restore through **Import JSON**.

The format is also shown in the app under **Import JSON → Import format** and
**Settings → Import format**. See [sample-set.json](sample-set.json).

## Files

| Path | What it does |
|---|---|
| `index.html`, `styles.css` | App shell and styles |
| `js/app.js` | Router, screens, study session, stats, settings |
| `js/store.js` | IndexedDB storage and device settings |
| `js/leitner.js` | Box scheduling and study queues |
| `js/importer.js` | JSON import/export and backups |
| `js/sync.js` | Supabase sign-in and push/pull sync |
| `js/rewards.js` | Points, levels, streaks and milestones |
| `config.js` | Supabase URL and anon key |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline support and home-screen install |
| `supabase/schema.sql` | Database table, security rules, conflict trigger |
