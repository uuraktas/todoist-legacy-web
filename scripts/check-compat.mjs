// Verifies that every built file can run on Safari 12 (iOS 12, WebKit 605).
// JS: must parse as an ES2019 *script* and must not use known-unsupported APIs.
// CSS: must not use features Safari 12 lacks.
// Usage: node scripts/check-compat.mjs <dir>
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

const root = process.argv[2] || 'dist';

// Globals that do not exist in Safari 12.
const BANNED_GLOBALS = new Set([
  'BigInt', 'BigInt64Array', 'BigUint64Array', 'structuredClone', 'ResizeObserver',
  'WeakRef', 'FinalizationRegistry', 'AggregateError',
]);
// Method/property names added after Safari 12 (Object.fromEntries is 12.1, ban it to be safe).
const BANNED_MEMBERS = new Set([
  'at', 'hasOwn', 'replaceAll', 'allSettled', 'fromEntries', 'matchAll', 'randomUUID',
  'replaceChildren', 'toggleAttribute', 'findLast', 'findLastIndex', 'structuredClone',
]);
const BANNED_STATIC = { Promise: new Set(['any', 'allSettled']) };

const BAD_REGEX = [
  [/\(\?<=/, 'regex lookbehind (?<='],
  [/\(\?<!/, 'regex negative lookbehind (?<!'],
  [/\(\?<[A-Za-z_$]/, 'regex named capture group (?<name>'],
  [/\\k</, 'regex named backreference \\k<'],
  [/\\p\{/, 'regex unicode property escape \\p{'],
];

const BAD_CSS = [
  [/(^|[;{\s])(row-|column-)?gap\s*:/, 'flex/grid gap'],
  [/aspect-ratio/, 'aspect-ratio'],
  [/:is\(/, ':is()'],
  [/:where\(/, ':where()'],
  [/:has\(/, ':has()'],
  [/:focus-visible/, ':focus-visible'],
  [/(^|[;{\s])inset\s*:/, 'inset shorthand'],
  [/@container/, '@container'],
  [/\d(dvh|svh|lvh)\b/, 'dynamic viewport units'],
  [/@layer/, '@layer'],
  [/(^|[;{\s])translate\s*:/, 'individual transform property'],
];

function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else out.push(p);
  }
  return out;
}

const errors = [];
const err = (file, line, msg) => errors.push(`${relative(process.cwd(), file)}:${line}: ${msg}`);

function checkJs(file) {
  const src = readFileSync(file, 'utf8');
  let ast;
  try {
    ast = acorn.parse(src, { ecmaVersion: 2019, sourceType: 'script', locations: true });
  } catch (e) {
    err(file, e.loc ? e.loc.line : 0, `not parseable as ES2019 script: ${e.message}`);
    return;
  }
  const checkPattern = (pattern, node) => {
    for (const [re, label] of BAD_REGEX) if (re.test(pattern)) err(file, node.loc.start.line, label);
  };
  walk.full(ast, (node) => {
    switch (node.type) {
      case 'Literal':
        if (node.regex) checkPattern(node.regex.pattern, node);
        else if (typeof node.value === 'string') checkPattern(node.value, node); // new RegExp("...")
        if (node.bigint !== undefined) err(file, node.loc.start.line, 'BigInt literal');
        break;
      case 'TemplateElement':
        checkPattern(node.value.cooked || '', node);
        break;
      case 'Identifier':
        if (BANNED_GLOBALS.has(node.name)) err(file, node.loc.start.line, `unsupported global: ${node.name}`);
        break;
      case 'MemberExpression':
        if (!node.computed && node.property.type === 'Identifier') {
          const name = node.property.name;
          if (BANNED_MEMBERS.has(name)) err(file, node.loc.start.line, `unsupported API: .${name}`);
          if (node.object.type === 'Identifier' && BANNED_STATIC[node.object.name] &&
              BANNED_STATIC[node.object.name].has(name)) {
            err(file, node.loc.start.line, `unsupported API: ${node.object.name}.${name}`);
          }
        }
        break;
    }
  });
}

function checkCss(file) {
  const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    for (const [re, label] of BAD_CSS) if (re.test(line)) err(file, i + 1, `unsupported CSS: ${label}`);
  });
}

let jsCount = 0, cssCount = 0;
for (const f of files(root)) {
  if (f.endsWith('.js')) { jsCount++; checkJs(f); }
  else if (f.endsWith('.css')) { cssCount++; checkCss(f); }
}

if (jsCount === 0) errors.push(`no .js files found in ${root}/`);
if (errors.length) {
  console.error(`check:compat FAILED (${errors.length} problem${errors.length > 1 ? 's' : ''}):`);
  for (const e of errors) console.error('  ' + e);
  process.exit(1);
}
console.log(`check:compat OK: ${jsCount} JS and ${cssCount} CSS file(s) in ${root}/ are Safari 12 safe`);
