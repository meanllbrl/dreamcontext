#!/usr/bin/env node
/**
 * The phone's boot set, from the build's manifest (telefon-kucuk-paket C3, D8).
 *
 *   node scripts/verify/phone-bundle.mjs [--dist dist/dashboard] [--json]
 *
 * Walks the dispatcher (`index.html`) and the phone entry (`src/entries/phone.tsx`) through
 * `imports` + `css` (never `dynamicImports`) and prints the boot set's JS and CSS bytes, then the
 * C5 phone list (`dc-phone-assets` in the built index.html) and its total. Fails when the boot set
 * passes its ceiling, the list passes its own, or a C4 module is in the boot set (checked through
 * the chunks' sourcemaps when the build has them, `DC_SOURCEMAP=1 npm run build`; otherwise
 * through the manifest's source keys, and `tests/unit/phone-entry-graph.test.ts` is the source
 * check).
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (f, d) => { const i = process.argv.indexOf(f); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const DIST = resolve(arg('--dist', join(REPO, 'dist', 'dashboard')));
const PHONE_KEY = 'src/entries/phone.tsx';

// D8 ceilings (bytes, minified). The list ceiling is the measured total + 10% (README).
const BOOT_JS_MAX = 2.0 * 1024 * 1024;
const BOOT_CSS_MAX = 400 * 1024;
const LIST_MAX = Number(arg('--list-max', String(Number(process.env.DC_PHONE_LIST_MAX) || 0))) || null;

// C4: forbidden on the phone's first screen (source paths, relative to dashboard/).
const C4 = [
  /node_modules\/@xterm\//, /node_modules\/highlight\.js\//, /node_modules\/mermaid\//, /node_modules\/katex\//,
  /node_modules\/cytoscape/, /node_modules\/@excalidraw\//,
  /src\/lib\/sandboxFont\.ts$/, /src\/lib\/sandboxHtml\.ts$/, /src\/components\/appLink\/DocumentReader\.tsx$/,
  /src\/components\/core\/MarkdownPreview\.tsx$/, /src\/pages\//, /src\/components\/sleepy\/AgentSurface\.tsx$/,
  /src\/components\/sleepy\/chat\/Composer\.tsx$/, /src\/components\/apps\/askAgent\.ts$/,
  /src\/components\/phone\/PhoneSuperDoors\.tsx$/, /src\/components\/phone\/PhoneInsightSheet\.tsx$/,
  /src\/generated\/cli-manifest\.json$/,
];
const C4_PREFIX_EXCEPT = [
  [/src\/components\/lab\//, [/src\/components\/lab\/Sparkline\.tsx$/, /src\/components\/lab\/chart\//]],
  [/src\/components\/whiteboard\//, [/src\/components\/whiteboard\/boardAgentScratch\.ts$/]],
  [/src\/components\/assistant\//, [/src\/components\/assistant\/assistantVault\.ts$/]],
  [/src\/components\/aiteam\//, [/\/teamModel\.tsx?$/, /\/teamWindowModel\.tsx?$/, /\/focusTrap\.tsx?$/]],
];
export function isC4(source) {
  const s = source.replace(/\\/g, '/');
  if (C4.some((r) => r.test(s))) return true;
  for (const [pre, except] of C4_PREFIX_EXCEPT) if (pre.test(s) && !except.some((r) => r.test(s))) return true;
  return false;
}

function load() {
  const mf = join(DIST, '.vite', 'manifest.json');
  if (!existsSync(mf)) throw new Error(`no manifest at ${mf}: run npm run build first`);
  return JSON.parse(readFileSync(mf, 'utf8'));
}

/** Files of a key's static closure (imports + css), never its dynamic imports. */
export function closure(manifest, keys) {
  const js = new Set(); const css = new Set(); const seen = new Set();
  const walk = (k) => {
    if (seen.has(k)) return; seen.add(k);
    const c = manifest[k]; if (!c) return;
    if (c.file) (c.file.endsWith('.css') ? css : js).add(c.file);
    for (const f of c.css || []) css.add(f);
    for (const i of c.imports || []) walk(i);
  };
  keys.forEach(walk);
  return { js: [...js], css: [...css], keys: [...seen] };
}

const size = (f) => { try { return statSync(join(DIST, f)).size; } catch { return 0; } };
const kb = (b) => `${(b / 1024).toFixed(0)} KB`;

function c4InBoot(manifest, set) {
  const hits = [];
  for (const f of set.js) {
    const map = join(DIST, `${f}.map`);
    if (existsSync(map)) {
      for (const s of JSON.parse(readFileSync(map, 'utf8')).sources || []) if (isC4(s)) hits.push(`${f}: ${s}`);
    }
  }
  for (const k of set.keys) if (isC4(k)) hits.push(`manifest key ${k}`);
  return [...new Set(hits)];
}

function phoneList() {
  const html = readFileSync(join(DIST, 'index.html'), 'utf8');
  const m = html.match(/<script type="application\/json" id="dc-phone-assets">([\s\S]*?)<\/script>/);
  return m ? JSON.parse(m[1]) : null;
}

function main() {
  const manifest = load();
  if (!manifest['index.html']) throw new Error('manifest has no index.html entry');
  const hasPhone = !!manifest[PHONE_KEY];
  const boot = closure(manifest, hasPhone ? ['index.html', PHONE_KEY] : ['index.html']);
  const bootJs = boot.js.reduce((a, f) => a + size(f), 0);
  const bootCss = boot.css.reduce((a, f) => a + size(f), 0);
  const maps = boot.js.some((f) => existsSync(join(DIST, `${f}.map`)));
  const c4 = c4InBoot(manifest, boot);
  const list = phoneList();
  const listFiles = list ? [...new Set([...list.boot, ...Object.values(list.parts).flat()])] : [];
  const listBytes = listFiles.reduce((a, f) => a + size(f.replace(/^\//, '')), 0);
  const fails = [];
  if (!hasPhone) fails.push(`no ${PHONE_KEY} in the manifest (the dispatcher's phone entry)`);
  if (bootJs > BOOT_JS_MAX) fails.push(`boot JS ${kb(bootJs)} > ${kb(BOOT_JS_MAX)}`);
  if (bootCss > BOOT_CSS_MAX) fails.push(`boot CSS ${kb(bootCss)} > ${kb(BOOT_CSS_MAX)}`);
  if (c4.length) fails.push(`C4 modules in the boot set:\n    ${c4.join('\n    ')}`);
  if (!list) fails.push('no dc-phone-assets list in the built index.html (C5)');
  if (LIST_MAX && listBytes > LIST_MAX) fails.push(`phone list ${kb(listBytes)} > ${kb(LIST_MAX)}`);
  const out = {
    dist: DIST,
    boot: { js: boot.js.map((f) => [f, size(f)]), css: boot.css.map((f) => [f, size(f)]), jsBytes: bootJs, cssBytes: bootCss },
    list: list ? { entry: list.entry, files: listFiles.length, bytes: listBytes, parts: Object.fromEntries(Object.entries(list.parts).map(([k, v]) => [k, v.reduce((a, f) => a + size(f.replace(/^\//, '')), 0)])) } : null,
    c4Checked: maps ? 'sourcemaps' : 'manifest keys (no sourcemaps; the graph test is the source check)',
    fails,
  };
  if (process.argv.includes('--json')) { console.log(JSON.stringify(out, null, 2)); process.exit(fails.length ? 1 : 0); }
  console.log(`phone boot set (${DIST})`);
  console.log(`  JS  ${kb(bootJs).padStart(8)}  ceiling ${kb(BOOT_JS_MAX)}  (${boot.js.length} files)`);
  for (const [f, b] of out.boot.js.sort((a, b) => b[1] - a[1])) console.log(`        ${kb(b).padStart(8)}  ${f}`);
  console.log(`  CSS ${kb(bootCss).padStart(8)}  ceiling ${kb(BOOT_CSS_MAX)}  (${boot.css.length} files)`);
  for (const [f, b] of out.boot.css.sort((a, b) => b[1] - a[1])) console.log(`        ${kb(b).padStart(8)}  ${f}`);
  console.log(`  C4 check: ${out.c4Checked}: ${c4.length ? `${c4.length} hit(s)` : 'none'}`);
  if (list) {
    console.log(`phone list (C5): ${listFiles.length} files, ${kb(listBytes)}${LIST_MAX ? `  ceiling ${kb(LIST_MAX)}` : ''}`);
    for (const [k, b] of Object.entries(out.list.parts)) console.log(`        ${kb(b).padStart(8)}  part ${k}`);
  }
  console.log(fails.length ? `FAIL\n  ${fails.join('\n  ')}` : 'PASS');
  process.exit(fails.length ? 1 : 0);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) main();
