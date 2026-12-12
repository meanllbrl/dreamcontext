import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';

/**
 * The phone's whole-build list (telefon-kucuk-paket C5): written into the built index.html as
 * `<script type="application/json" id="dc-phone-assets">{entry, boot, parts}</script>` so the
 * service worker can keep a build only once every file the phone may need is on the phone.
 *
 * - `entry`: the dispatcher's hashed script (`/assets/index-….js`), which the SW checks against the
 *   HTML's own script tag (a mismatch = a half-written rebuild: keep nothing).
 * - `boot`: the dispatcher + the phone entry's static closure (imports + css), plus the fonts and
 *   images their CSS references.
 * - `parts`: for each part in `PART_NAMES` order (`chat` first), its own closure the same way,
 *   stopping at its dynamic imports (pages, boards, diagrams load on use, as before).
 *
 * Desk windows ignore the element.
 */

export const PHONE_ASSETS_ID = 'dc-phone-assets';
export const PHONE_ENTRY_KEY = 'src/entries/phone.tsx';

export interface ManifestChunk { file: string; imports?: string[]; css?: string[]; assets?: string[] }
export type Manifest = Record<string, ManifestChunk>;
export interface PhoneAssetsList { entry: string; boot: string[]; parts: Record<string, string[]> }

const abs = (f: string) => (f.startsWith('/') ? f : `/${f}`);

/** `url(/assets/…)` and `url(./x)` references in a built CSS file, as `/assets/…` paths. */
export function cssAssetRefs(css: string): string[] {
  const out: string[] = [];
  const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    const u = m[2];
    if (/^(data:|https?:|#)/.test(u)) continue;
    const name = u.replace(/^\.\//, '').replace(/^\/?assets\//, '');
    if (/^[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/.test(name)) out.push(`/assets/${name}`);
  }
  return out;
}

/** Pure: the list from a build's manifest. `readCss` reads a built CSS file by its manifest name. */
export function phoneAssetsList(manifest: Manifest, partNames: readonly string[], readCss: (file: string) => string): PhoneAssetsList {
  const main = manifest['index.html'];
  if (!main) throw new Error('phone assets: the manifest has no index.html');
  if (!manifest[PHONE_ENTRY_KEY]) throw new Error(`phone assets: the manifest has no ${PHONE_ENTRY_KEY}`);
  const closure = (keys: string[]) => {
    const files: string[] = [];
    const add = (f: string) => { const a = abs(f); if (!files.includes(a)) files.push(a); };
    const seen = new Set<string>();
    const walk = (k: string) => {
      if (seen.has(k)) return;
      seen.add(k);
      const c = manifest[k];
      if (!c) return;
      add(c.file);
      for (const f of c.css ?? []) add(f);
      for (const f of c.assets ?? []) add(f);
      for (const i of c.imports ?? []) walk(i);
    };
    keys.forEach(walk);
    for (const f of [...files]) if (f.endsWith('.css')) for (const r of cssAssetRefs(readCss(f.slice(1)))) add(r);
    return files;
  };
  const parts: Record<string, string[]> = {};
  for (const n of partNames) {
    const key = `src/parts/${n}.ts`;
    if (!manifest[key]) throw new Error(`phone assets: the manifest has no ${key}`);
    parts[n] = closure([key]);
  }
  return { entry: abs(main.file), boot: closure(['index.html', PHONE_ENTRY_KEY]), parts };
}

/** The element, its JSON safe inside a script tag. */
export function phoneAssetsTag(list: PhoneAssetsList): string {
  return `<script type="application/json" id="${PHONE_ASSETS_ID}">${JSON.stringify(list).replace(/</g, '\\u003c')}</script>`;
}

/** Pure: `html` with the element before `</head>` (an earlier one replaced). */
export function withPhoneAssets(html: string, list: PhoneAssetsList): string {
  const tag = phoneAssetsTag(list);
  const old = new RegExp(`<script type="application/json" id="${PHONE_ASSETS_ID}">[\\s\\S]*?</script>`);
  if (old.test(html)) return html.replace(old, tag);
  if (!html.includes('</head>')) throw new Error('phone assets: index.html has no </head>');
  return html.replace('</head>', `${tag}\n</head>`);
}

/** `PART_NAMES` as `lib/parts.ts` declares it (read from source: the plugin runs in Node). */
export function partNamesFrom(partsSource: string): string[] {
  const m = /export const PART_NAMES: readonly PartName\[\] = \[([^\]]*)\]/.exec(partsSource);
  if (!m) throw new Error('phone assets: PART_NAMES not found in lib/parts.ts');
  return [...m[1].matchAll(/'([A-Za-z]+)'/g)].map((x) => x[1]);
}

export function phoneAssets(): Plugin {
  let outDir = 'dist';
  let root = '.';
  return {
    name: 'dc-phone-assets',
    apply: 'build',
    configResolved(config) { root = config.root; outDir = resolve(config.root, config.build.outDir); },
    // After the HTML and the manifest of this same build are on disk.
    writeBundle() {
      const mf = join(outDir, '.vite', 'manifest.json');
      const htmlPath = join(outDir, 'index.html');
      if (!existsSync(mf) || !existsSync(htmlPath)) throw new Error('phone assets: no manifest or index.html after the build');
      const manifest = JSON.parse(readFileSync(mf, 'utf8')) as Manifest;
      const names = partNamesFrom(readFileSync(join(root, 'src', 'lib', 'parts.ts'), 'utf8'));
      const list = phoneAssetsList(manifest, names, (f) => readFileSync(join(outDir, f), 'utf8'));
      const html = readFileSync(htmlPath, 'utf8');
      if (!html.includes(`src="${list.entry}"`)) throw new Error(`phone assets: index.html does not load ${list.entry}`);
      writeFileSync(htmlPath, withPhoneAssets(html, list));
    },
  };
}
