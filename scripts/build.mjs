// Production build: dist/ is a static site (Cloudflare Pages / GitHub Pages).
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, relative } from 'node:path';
import { appOptions, renderIndex, TARGET } from './shared.mjs';

const OUT = 'dist';
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const result = await esbuild.build({
  ...appOptions,
  outdir: OUT,
  entryNames: 'assets/[name].[hash]',
  assetNames: 'assets/[name].[hash]',
  minify: true,
  sourcemap: false,
  metafile: true,
  define: { 'process.env.NODE_ENV': '"production"', __DEV__: 'false' },
});

const outputs = Object.keys(result.metafile.outputs).map((p) => relative(OUT, p));
const js = outputs.find((p) => /assets\/app\.[^/]+\.js$/.test(p));
const themeJs = outputs.find((p) => /assets\/theme\.[^/]+\.js$/.test(p));
const css = outputs.find((p) => p.endsWith('.css'));
if (!js || !themeJs || !css) throw new Error('build did not produce app/theme js and css');

cpSync('public', OUT, { recursive: true });
writeFileSync(`${OUT}/index.html`, renderIndex(readFileSync('index.html', 'utf8'), { css, js, themeJs }));

// Service worker: precache list + version derived from the content of everything it caches.
const publicFiles = readdirSync('public').filter((f) => !f.startsWith('_') && !f.startsWith('.'));
const precache = ['./', 'index.html', themeJs, js, css, ...publicFiles].map((p) => (p === './' ? p : p.replace(/^\.\//, '')));
const hash = createHash('sha256');
for (const p of precache) if (p !== './') hash.update(p).update(readFileSync(`${OUT}/${p}`));
const version = hash.digest('hex').slice(0, 12);

await esbuild.build({
  entryPoints: ['sw/sw.ts'],
  bundle: true,
  format: 'iife',
  target: TARGET,
  minify: true,
  outfile: `${OUT}/sw.js`,
  define: {
    __PRECACHE__: JSON.stringify(precache),
    __VERSION__: JSON.stringify(version),
  },
  logLevel: 'warning',
});

console.log(`built ${OUT}/ (sw version ${version}): ${precache.map((p) => basename(p)).join(', ')}`);
