// Dev server reachable from the LAN (open http://<mac-ip>:5173 on the iPad).
// Live-reloads on change. No service worker in dev (it needs HTTPS off localhost anyway).
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { appOptions, renderIndex } from './shared.mjs';

const OUT = '.dev';
const PORT = Number(process.env.PORT || 5173);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync('public', OUT, { recursive: true });
// Dev only: allow the inline live-reload snippet through the CSP.
const template = readFileSync('index.html', 'utf8').replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");
writeFileSync(`${OUT}/index.html`, renderIndex(template, {
  css: 'assets/app.css',
  js: 'assets/app.js',
  themeJs: 'assets/theme.js',
  // EventSource exists in Safari 12; esbuild sends "change" after each rebuild.
  extraBody: `<script>new EventSource('/esbuild').addEventListener('change',function(){location.reload()})</script>`,
}));

const ctx = await esbuild.context({
  ...appOptions,
  outdir: `${OUT}/assets`,
  entryNames: '[name]',
  sourcemap: 'inline',
  define: { 'process.env.NODE_ENV': '"development"', __DEV__: 'true' },
});
await ctx.watch();
await ctx.serve({ host: '0.0.0.0', port: PORT, servedir: OUT });

console.log('\ntodoist-legacy-web dev server:');
console.log(`  local:  http://localhost:${PORT}/`);
for (const list of Object.values(networkInterfaces())) {
  for (const a of list || []) {
    if (a.family === 'IPv4' && !a.internal) console.log(`  LAN:    http://${a.address}:${PORT}/   <- open this on the iPad`);
  }
}
