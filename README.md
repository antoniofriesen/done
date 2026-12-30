# Done

A fast, private to-do app that runs in the browser. No account, no server, no tracking.
Works offline and can be installed on a phone or a laptop (PWA).

## Features

- Smart views: **Today** (today and overdue), **Upcoming** (grouped by day), **All**, **Completed**
- Custom lists with colors
- Due dates, priorities (low / medium / high / urgent, with a priority bar that shows one priority across all lists), recurring tasks (daily, weekdays, weekly, monthly, yearly)
- Today's focus: pick up to 3 tasks to finish today (target button on a task). Unfinished ones leave the card at midnight and can be added back the next day with one tap
- Steps (a checklist inside a task) and notes
- Search across titles, notes and steps
- Undo for completing and deleting
- Light, dark and system theme
- Backup: export / import as JSON, with a reminder after 14 days without a backup
- Keyboard: `n` new task, `/` search, `Esc` close
- Offline support through a service worker

## Run locally

ES modules and the service worker need a web server (opening `index.html` as a file does not work):

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Tests

Start the server as above and open <http://localhost:8000/tests/>. The page title shows `PASS` or `FAIL`.
Unit tests cover the data layer, and an end-to-end test drives the real app in an iframe
(add, XSS check, complete, undo, steps, reload).

Headless (macOS):

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
  --user-data-dir="$(mktemp -d)" --virtual-time-budget=15000 \
  --dump-dom http://localhost:8000/tests/ | grep -E "FAIL|passed"
```

## Deploy (GitHub Pages)

1. Push this folder to a GitHub repository.
2. Repository **Settings → Pages → Build and deployment**: Source *Deploy from a branch*, branch `main`, folder `/ (root)`.
3. The app is served at `https://<user>.github.io/<repo>/`.

All paths are relative, so the app works under any sub-path.
After a deploy, the service worker serves the old version once and the new one on the next load.

## Data and privacy

- Tasks live only in the browser's `localStorage` (key `done:v1`) on each device. Nothing is sent anywhere.
- Data from the app's former name "Feito" (key `feito:v1`) is migrated automatically on first start.
- There is no sync between devices. Use export / import to move data.
- Clearing site data deletes the tasks. Export a backup regularly.
- On iPhone, Safari may delete data of websites you have not opened for 7 days. **Add the app to
  the home screen**; installed web apps are not affected by this rule.

## Security

- User text is rendered with `textContent` only (no `innerHTML`), so task titles cannot inject HTML.
- A Content Security Policy allows only the app's own scripts and styles.
- Stored and imported data is validated (`sanitizeState` in `js/store.js`): unknown fields are
  dropped, invalid values reset, sizes limited.

## Structure

```
index.html            markup, icon sprite, dialogs
styles.css            design tokens (light/dark) and styles
js/app.js             UI: rendering and events
js/store.js           data: validation, persistence, operations, views (no DOM)
js/dates.js           local date helpers and labels
js/theme-boot.js      applies the saved theme before first paint
sw.js                 offline cache
manifest.webmanifest  PWA metadata
tests/                test runner (unit + end-to-end)
```
