<div align="center">

# todoist-legacy-web

**A small Todoist client for iPads stuck on iOS 12**

_Today, Upcoming, Inbox and your projects in 33 KB of JavaScript that Safari 12 can actually run._

[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)
[![runs on](https://img.shields.io/badge/runs%20on-Safari%2012-lightgrey)](#why)
[![runtime deps](https://img.shields.io/badge/runtime%20deps-0-brightgreen)](./package.json)

<img alt="Today view with overdue tasks, subtasks, labels and the project sidebar" src="./media/screenshot.png" width="800">

<sub>Demo data. Not affiliated with Doist; this just uses their public API.</sub>

</div>

---

> **The official Todoist web app never gets past its loading screen on iOS 12.**
> This one is 12 KB gzipped, has no runtime dependencies, and works on a 1st-gen iPad Air.

## Why

My 1st-gen iPad Air tops out at iOS 12.5.8. The Todoist app needs iOS 17, and the web app hangs forever in Safari 12.
Its bundles use syntax and APIs that WebKit 605 can't parse or doesn't have:

| | Official web app | todoist-legacy-web |
|---|---|---|
| Syntax | `?.`, `??`, class fields, regex lookbehind | ES2019, checked on every build |
| BigInt | ~150 uses in a 3.8 MB Kotlin/JS core | none |
| JS shipped | megabytes | 33 KB (12 KB gzipped) + 12 KB CSS |
| On Safari 12 | stuck on the loading screen | works |

Switching browsers doesn't help: every iOS 12 browser uses the same WebKit. A native build would need re-signing every
7 days. But the Todoist API allows CORS from any origin, so a static page with your personal token can talk to it directly.

## What it does

- **Views**: Today (overdue + today), Upcoming (by day, four weeks at a time), Inbox, and every project with
  sections and indented subtasks
- **Quick Add**: Todoist parses the text for you (`Buy milk tomorrow 9am p1`). There's also a project picker and a description field
- **Complete**: big 44 px checkboxes. The task goes away right away and comes back if the API says no
- **Reschedule**: in Today and Upcoming, hold a task and drag it onto another day. It keeps its time of day, and
  repeating tasks keep their repeat
- **Edit**: tap a task to change its text, description, date (`next friday 3pm`, `every monday`), priority or
  project. Only changed fields are sent, so a repeating date stays repeating unless you touch it
- **Fast start**: renders from a local cache first, then syncs in the background, when you come back to the app, and every 5 min
- **Dark mode**: Light, Dark or Auto, in Settings. iOS 12 has no system dark mode, so Auto only follows the
  system on newer devices. The theme is applied before the first paint, so there's no white flash
- **Home Screen app**: full screen, safe-area aware, with a service worker that caches the app shell

## Quick start

1. Get your API token: Todoist → **Settings → Integrations → Developer**.
2. Open **https://uuraktas.github.io/todoist-legacy-web/** in Safari on the iPad (or host your own, see [Hosting](#hosting)).
3. Paste the token. Optionally tap Share → **Add to Home Screen**. The Home Screen copy has its own storage, so you paste the token once more there.

Getting a 40-character token onto an old iPad is the hardest part. AirDrop a note to yourself, or use iCloud Notes and
delete the note afterwards.

The token stays in `localStorage` and only ever goes to `api.todoist.com`. There's no server.
**Log out & clear data** in Settings wipes it, along with the cache.

`localStorage` is shared by everything on the same origin (scheme + host), whatever the path. On GitHub Pages every
project site of an account lives on the same `<user>.github.io` origin, so any other Pages site on that account can
read the token. If you host other pages there (especially ones with third-party scripts), serve this app from its own
origin instead: a custom domain or subdomain for the repo, or Cloudflare Pages.

## How it works

- **Sync** (`src/sync.ts`, `src/store.ts`): one full sync via `POST /api/v1/sync`, then incremental syncs with the
  `sync_token`. Records are trimmed and cached in `localStorage`. Deleted, completed and archived ones are dropped.
- **One request at a time**: every call goes through a queue so the `sync_token` never races. Commands queued while a
  request is in flight ride along on the next sync, and each one's `sync_status` decides commit or rollback.
- **Edits** go out as one `item_update` with only the changed fields, plus an `item_move` when the project changes.
  Both ride the same request and roll back together.
- **Quick Add** (`POST /api/v1/tasks/quick`) has no project or description fields. Those are applied right after with
  `item_move` / `item_update`. A `#Project` typed in the text wins over the picker.
- **Rendering** (`src/ui/`): plain DOM, no framework. A keyed list rebuilds only the rows whose data changed, so the A7
  isn't redrawing a 200-task list on every sync.
- **Service worker** (`sw/sw.ts`): cache-first for the app shell. Requests to other origins aren't intercepted, so API
  responses are never cached there.
- **Updates** (`src/update.ts`): iOS 12 rarely relaunches a Home Screen app, so the app checks for a new version each
  time it comes to the foreground and reloads once it's installed. If you're mid-typing, it waits until you leave the app.
- **Security**: `src/api.ts` refuses to send the token anywhere but `https://api.todoist.com`. The CSP's
  `connect-src` says the same. Task text only ever reaches the DOM as text nodes, never `innerHTML`. The token sits in
  `localStorage` without an expiry, readable by any page on the same origin; see the note on shared origins above.

## Staying Safari 12 compatible

`npm run build` ends with `check:compat` (`scripts/check-compat.mjs`), which fails the build when the output contains:

| Check | Catches |
|---|---|
| acorn, `ecmaVersion: 2019`, as a script | `?.`, `??`, class fields, BigInt literals, … |
| regex literals and `RegExp` strings | lookbehind, named groups, `\p{…}` |
| identifiers and member calls | `BigInt`, `structuredClone`, `ResizeObserver`, `.at()`, `replaceAll`, `Object.hasOwn`, `Promise.allSettled`, … |
| CSS | flex `gap`, `aspect-ratio`, `:is()` / `:where()` / `:has()`, `inset`, … |

A few house rules follow from it:

- No destructuring in the source. esbuild won't down-level it for Safari 12 and errors instead.
- Build DOM with `h()` from `src/ui/dom.ts`. No `innerHTML` with task data.
- `tsconfig` uses `lib: ES2019`, so most newer APIs are type errors before they ever reach the checker.

## Development

```sh
npm install
npm run dev           # LAN dev server on :5173 with live reload; open http://<your-computer-ip>:5173 on the iPad
npm test              # sync merging, due-date parsing, view grouping (node --test)
npm run build         # typecheck → esbuild (target safari12) → dist/ → check:compat
npm run preview       # serve dist/ on the LAN at :4173
```

Needs Node 22.18+. To debug on the device, use Safari's **Develop** menu on a Mac, or
`ios_webkit_debug_proxy` with Web Inspector enabled on the iPad.

## Hosting

`dist/` is a plain static site with relative paths, so a domain root or a sub-path both work. It needs HTTPS for the
service worker and a proper Home Screen install.

- **GitHub Pages**: `.github/workflows/pages.yml` tests, builds and deploys on every push to `main`. In a fork, set
  Settings → Pages → Source to **GitHub Actions**.
- **Cloudflare Pages**: build command `npm run build`, output `dist`. `public/_headers` sets `no-cache` on `index.html`
  and `sw.js`, and long-lived caching on the hashed `assets/`.

## Not yet

Deleting tasks, editing labels, a labels view, and an offline queue for changes made without a connection (right now they roll back).

## License

MIT
