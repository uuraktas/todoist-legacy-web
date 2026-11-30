// Shared esbuild settings for dev and production builds.
export const TARGET = ['safari12'];

/** @type {import('esbuild').BuildOptions} */
export const appOptions = {
  entryPoints: { app: 'src/main.ts', theme: 'src/theme-boot.ts' },
  bundle: true,
  format: 'iife', // classic <script>, no ES modules needed
  target: TARGET,
  supported: {
    // Be explicit about syntax Safari 12 can't parse, so esbuild errors instead of emitting it.
    bigint: false,
    'regexp-lookbehind-assertions': false,
    'regexp-named-capture-groups': false,
    'regexp-unicode-property-escapes': false,
  },
  charset: 'utf8',
  legalComments: 'none',
  logLevel: 'info',
};

export function renderIndex(template, { css, js, themeJs, extraHead = '', extraBody = '' }) {
  return template
    // The theme script is tiny and blocking on purpose: it sets the theme before first paint.
    .replace('<!--CSS-->', `<script src="${themeJs}"></script><link rel="stylesheet" href="${css}">${extraHead}`)
    .replace('<!--JS-->', `<script src="${js}" defer></script>${extraBody}`);
}
