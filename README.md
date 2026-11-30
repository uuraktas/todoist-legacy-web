# todoist-legacy-web

A small Todoist client for old iPads.

My 1st-gen iPad Air is stuck on iOS 12. The Todoist app needs iOS 17, and the web app hangs on its loading
screen in Safari 12, because the bundles use syntax and APIs (BigInt, `?.`, regex lookbehind, ...) that old WebKit
can't parse. So this is a tiny static web app that talks to the Todoist API directly and runs fine on Safari 12.

Not affiliated with Doist. It just uses their public API.

## What it does

- Today, Upcoming, Inbox, and your projects (with sections and subtasks)
- Quick Add with Todoist's own parsing (`Buy milk tomorrow 9am p1`), plus a project picker and description field
- Big checkboxes. Completing is instant and rolls back if the API says no
- Opens instantly from a local cache, then syncs in the background (and when you come back to the app)
- Add to Home Screen for a full-screen app; a service worker caches the app shell

No editing, labels view, offline queue or dark mode yet.

## Using it

You need a personal API token: Todoist → **Settings → Integrations → Developer**. Paste it on the first screen.

The token stays in the browser's `localStorage` and only ever goes to `api.todoist.com`. There's no server.
**Log out & clear data** in the sidebar wipes it.

Getting a 40-character token onto an iPad is annoying. AirDrop a note to yourself, or use iCloud Notes and delete the note after.

## Hacking on it

```sh
npm install
npm run dev       # serves on your LAN at :5173. Open http://<your-computer-ip>:5173 on the iPad
npm test
npm run build     # -> dist/
```

Needs Node 22.18+. To debug on the device, use Safari's Develop menu on a Mac, or `ios_webkit_debug_proxy`.

`npm run build` also runs `check:compat`. It parses the output with acorn as ES2019 and fails on anything Safari 12
can't handle: regex lookbehind or named groups, BigInt, `.at()`, `replaceAll`, `structuredClone`, flex `gap` in CSS,
and so on. A few house rules that follow from that:

- no destructuring in the source (esbuild won't down-level it for Safari 12)
- no `innerHTML` with task data. Build DOM with `h()` from `src/ui/dom.ts`
- no runtime dependencies. It's plain DOM, about 25 KB of JS

## Hosting

`dist/` is a plain static site with relative paths. Drop it on GitHub Pages, Cloudflare Pages, or anything that
serves HTTPS. HTTPS matters: the service worker and a proper Home Screen install need it.

## License

MIT
