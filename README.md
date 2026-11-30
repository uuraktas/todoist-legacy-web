# todoist-lite

A lightweight Todoist web client built for a **1st-gen iPad Air (iOS 12.5.8, Safari 12)**, where the
official app and web app no longer work. It is a static site with no backend: it talks to the Todoist API
directly, using your personal API token.

- Views: **Today** (overdue + today), **Upcoming** (overdue, then by day; the next 7 days always shown), **Inbox**, and every project (with sections and indented subtasks).
- **Quick Add** with Todoist's natural-language parsing (`Buy milk tomorrow 9am p1`), plus a project picker
  (defaults to the project you are viewing; a typed `#Project` wins) and an optional description field.
- Big touch-friendly checkboxes. Completion is optimistic and rolls back if Todoist rejects it.
- Starts instantly from a `localStorage` cache, then syncs incrementally in the background (Sync API v1).
  Also syncs on refresh, when the app comes back to the foreground, and every 5 minutes.
- "Add to Home Screen" opens full screen; a service worker caches the app shell (never API data).

## Get your API token

In Todoist (web or another device): **Settings → Integrations → Developer → API token**. Copy it and paste it into
the app's first screen. The token gives full access to your account. It is stored only in this browser's
`localStorage` and is sent only to `https://api.todoist.com`. Use **Log out & clear data** in the sidebar to
remove it and all cached tasks.

## Setup

```sh
npm install
```

Node 22.18+ is required (the tests use Node's built-in TypeScript type stripping).

## Develop

```sh
npm run dev
```

Serves on `0.0.0.0:5173` and prints the LAN URL. Open `http://<your-mac-ip>:5173/` on the iPad. The page live-reloads on
save. The service worker is disabled in dev; it also can't register over plain `http://` on a LAN IP.

**Debugging on the iPad** (Web Inspector is enabled under Settings → Safari → Advanced):

- Safari on the Mac → Develop menu → the iPad → pick the page. Gives you the full inspector.
- Or `ios_webkit_debug_proxy -f chrome-devtools://devtools/bundled/inspector.html`, then open
  `http://localhost:9221` to list the device's tabs.

## Test & build

```sh
npm test          # unit tests: sync merging, due-date parsing, view selectors
npm run build     # typecheck -> esbuild (target safari12) -> dist/ -> check:compat
npm run preview   # serve dist/ on the LAN at :4173
```

`npm run check:compat` (part of `build`) parses every built JS file with acorn as an **ES2019 script**. It fails
on regex lookbehind, named groups or `\p{}`, BigInt, and post-Safari-12 APIs (`.at`, `replaceAll`,
`structuredClone`, `Object.hasOwn`, `Promise.allSettled`, `ResizeObserver`, …). It also scans the CSS for
flex `gap`, `aspect-ratio`, `:is/:where/:has`, `inset`, and similar.

Compatibility rules for contributors:
- Don't use destructuring in source. esbuild considers Safari 12's destructuring incomplete and refuses to down-level it.
- Never build DOM from strings: use `h()` from `src/ui/dom.ts` (text nodes and `setAttribute` only).
- `tsconfig` uses `lib: ES2019`, so most newer APIs are already type errors.

## Deploy

`dist/` is a plain static site with only relative paths, so it works at a domain root or under a sub-path.

- **Cloudflare Pages**: build command `npm run build`, output directory `dist`. `public/_headers` sets
  `no-cache` on `index.html`/`sw.js` and long-lived caching on hashed `assets/`. Or deploy from the CLI with
  `npx wrangler pages deploy dist --project-name todoist-lite`.
- **GitHub Pages**: publish the contents of `dist/` (e.g. with the `actions/deploy-pages` action). `.nojekyll`
  is included.

The service worker needs HTTPS, which both hosts provide. After a deploy, the new version is picked up on the
next launch.

## How it works

| File | Role |
|---|---|
| `src/api.ts` | The only network code. `POST /api/v1/sync` (form-encoded) and `POST /api/v1/tasks/quick` (JSON). Refuses any non-`api.todoist.com` URL. |
| `src/store.ts` | Cache model: merges sync responses (`full_sync` replaces; incremental upserts; `is_deleted`/`checked`/archived removed), trims records, persists to `localStorage` (`tl:*` keys). |
| `src/sync.ts` | One serial request queue so each request uses the latest `sync_token`. Commands (`item_close`, `item_move`, `item_update`) queued meanwhile are batched into the next `/sync` call, which also returns the changes. Checks `sync_status` per command uuid. |
| `src/views.ts` | Pure selectors: Today, project trees with sections, sidebar counts. |
| `src/ui/` | Plain DOM. `KeyedList` rebuilds only the rows whose display signature changed. |
| `sw/sw.ts` | Cache-first app shell; requests to other origins are never intercepted. |

Phase 2 ideas (not built yet): editing tasks, labels view, offline command queue, dark mode.
