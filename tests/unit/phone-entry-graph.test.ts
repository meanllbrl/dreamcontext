/**
 * telefon-kucuk-paket D4, C4: the phone's first screen statically reaches only what it draws.
 * Builds the static import graph of `entries/phone.tsx` from source (esbuild, no dist; dynamic
 * imports cut) and fails when a C4 module is reachable, printing the shortest path to it, or when
 * the closure passes its ratchet (the measured closure + 10%, D8).
 */
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { isC4 } from '../../scripts/verify/phone-bundle.mjs';

const DASH = join(__dirname, '../../dashboard');
const ENTRY = 'src/entries/phone.tsx';

/** Source bytes of the closure measured on 12 Dec (W6 census: JS 5382 KB, CSS 239 KB, + 37 KB of
 *  phoneChat.css after the end review: its shared menu rules are used on the first screen) + 10%.
 *  Lower it when the closure shrinks; raising it needs a reason in the task. */
const JS_CEILING = 5920 * 1024;
const CSS_CEILING = 304 * 1024;

/** Classes the first screen's modules name but whose rule is elsewhere, known and accepted
 *  (12 Dec, measured on the split and on the pre-split main.tsx closure 3cea7ab57):
 *  - already so before the split: App store, share and widget sheets, GitHub sign-in, settings rows.
 *    Those screens open from a menu, never on the first frame; their CSS comes with their page.
 *  - false alarms: ThreadsRow (the first screen imports only its threadsRowState function),
 *    PhoneInAppBanner surface-* (tokens reached through an @import the scan does not follow).
 *  Shrink it when one moves; a new class here needs a reason in the task. */
const KNOWN_BARE = new Set(`
app-card app-card__foot app-card__list app-card__list-meta app-card__list-name app-card__mcp
app-card__muted app-card__notice-title app-card__share app-card__stop app-where__list
app-where__path app-where__row apps-other apps-other__btn apps-other__name apps-other__note
apps-other__text apps-others apps-page__muted apps-section apps-section__small apps-setup
apps-setup__row apps-shelf apps-shelf__head apps-trash apps-trash__toggle btn btn--ghost
btn--primary btn--secondary gh-status gh-status--bad ns-dr-entry ns-dr-ico ns-dr-ico--team
ns-dr-row ns-dr-t pp-act pp-btn-lg pp-can pp-can__k pp-can__m pp-can__v pp-facts pp-id pp-link
pp-name pp-news pp-news__ver pp-news__when pp-notes pp-notes-block pp-p pp-pub pp-runs pp-safety
pp-safety__body pp-safety__mark pp-sec pp-shared pp-shared__acts pp-shared__who pp-shots pp-tag
pp-top pp-top__icon pp-why setting-row-why settings-field-hint settings-field-row settings-test-err
share-blocks share-check share-check--warn share-choice share-details share-facts share-field
share-field--grow share-field--logo share-field__hint share-lede share-link share-link--check
share-logo-row share-muted share-notes share-report share-row share-sheet share-sheet__backdrop
share-sheet__body share-sheet__foot share-sheet__head share-sheet__x share-why store-list store-row
store-row__by store-row__nm store-row__open store-row__t store-row__tg surface-night surface-notch
sw-btn sw-btn--accent widget-row widget-row__actions widget-row__consent widget-row__head
widget-row__icon widget-row__name widget-row__pending widget-sheet__dot widget-sheet__foot
widget-sheet__list widget-sheet__phone widget-sheet__qr widget-sheet__status widget-sheet__steps
`.split(/\s+/).filter(Boolean));

interface Input { bytes: number; imports: Array<{ path: string; kind: string; external?: boolean }> }

async function graph(): Promise<{ parent: Map<string, string | null>; inputs: Record<string, Input> }> {
  const esbuild = createRequire(join(DASH, 'node_modules/'))('esbuild') as typeof import('esbuild');
  const res = await esbuild.build({
    entryPoints: [join(DASH, ENTRY)], absWorkingDir: DASH, bundle: true, write: false, metafile: true,
    splitting: true, format: 'esm', outdir: join(DASH, '.graph-out'), jsx: 'automatic', logLevel: 'silent',
    define: { __DC_VERSION__: '"test"' },
    loader: { '.png': 'empty', '.svg': 'empty', '.woff2': 'empty', '.woff': 'empty', '.mp4': 'empty', '.jpg': 'empty', '.ttf': 'empty', '.wasm': 'empty', '.md': 'text' },
    plugins: [{
      name: 'vite-queries',
      setup(b) {
        b.onResolve({ filter: /\?(raw|url|worker|inline)/ }, (a) => ({ path: a.path, external: true }));
        b.onResolve({ filter: /^@[^.]+\/[^.]+\/.*\.css$/ }, (a) => ({ path: a.path, external: true }));
      },
    }],
  });
  const inputs = res.metafile!.inputs as Record<string, Input>;
  const start = Object.keys(inputs).find((k) => k.endsWith(ENTRY))!;
  const parent = new Map<string, string | null>([[start, null]]);
  const q = [start];
  while (q.length) {
    const c = q.shift()!;
    for (const i of inputs[c]?.imports ?? []) {
      if (i.kind === 'dynamic-import' || i.external) continue;
      if (!parent.has(i.path)) { parent.set(i.path, c); q.push(i.path); }
    }
  }
  return { parent, inputs };
}

/** Every stylesheet of the dashboard's source. */
function inputsCss(dir = join(DASH, 'src')): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...inputsCss(p));
    else if (p.endsWith('.css')) out.push(p);
  }
  return out;
}

describe('the phone entry graph', () => {
  it('reaches no forbidden module, and stays under its ratchet', async () => {
    const { parent, inputs } = await graph();
    const chain = (k: string) => {
      const p: string[] = [];
      for (let c: string | null | undefined = k; c; c = parent.get(c)) p.push(c.replace(/^.*?src\//, ''));
      return p.reverse().join(' -> ');
    };
    const hits = [...parent.keys()].filter((k) => isC4(k) && !isC4(parent.get(k) ?? ''));
    expect(hits.map(chain), 'forbidden on the phone first screen').toEqual([]);

    let js = 0; let css = 0;
    for (const k of parent.keys()) { const b = inputs[k]?.bytes ?? 0; if (k.endsWith('.css')) css += b; else js += b; }
    expect(js, `JS ${Math.round(js / 1024)} KB`).toBeLessThanOrEqual(JS_CEILING);
    expect(css, `CSS ${Math.round(css / 1024)} KB`).toBeLessThanOrEqual(CSS_CEILING);
    // The closure is real: the home and the boot are in it.
    expect([...parent.keys()].some((k) => k.endsWith('components/phone/PhoneHome.tsx'))).toBe(true);
    expect([...parent.keys()].some((k) => k.endsWith('src/boot.tsx'))).toBe(true);

    // Every class the first screen's code names is styled by the first screen's CSS, whatever its
    // prefix: a rule left in a part's CSS draws that screen bare until the part arrives (the drawer
    // foot's mfoot-* rules once sat in the chat part's MobileChat.css). The first screen's CSS: the
    // closure's own plus the base CSS the dispatcher (main.tsx) imports. Class names are read from
    // className strings, ternaries and template literals.
    const rulesOf = (text: string, into: Set<string>) => {
      for (const m of text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)/g, '').matchAll(/\.(-?[a-zA-Z_][a-zA-Z0-9_-]*)/g)) into.add(m[1]);
    };
    const used = new Map<string, string>(); const first = new Set<string>(); const anywhere = new Set<string>();
    const main = readFileSync(join(DASH, 'src/main.tsx'), 'utf8');
    for (const m of main.matchAll(/^import '(\.\/[^']+\.css)';/gm)) rulesOf(readFileSync(join(DASH, 'src', m[1]), 'utf8'), first);
    for (const k of parent.keys()) {
      if (k.includes('node_modules')) continue;
      const text = readFileSync(resolve(DASH, k), 'utf8');
      if (k.endsWith('.css')) { rulesOf(text, first); continue; }
      for (const a of text.matchAll(/className=(?:"([^"]*)"|'([^']*)'|\{((?:[^{}]|\{[^{}]*\})*)\})/g)) {
        const strings = a[3] !== undefined
          ? [...a[3].matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)].map((s) => s[1] ?? s[2] ?? (s[3] ?? '').replace(/\$\{[^}]*\}/g, ' '))
          : [a[1] ?? a[2] ?? ''];
        for (const s of strings) for (const t of s.split(/\s+/)) if (/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(t)) used.set(t, k.replace(/^.*?src\//, ''));
      }
    }
    for (const f of inputsCss()) rulesOf(readFileSync(f, 'utf8'), anywhere);
    // A class with a rule somewhere, but not on the first screen (a hook-only class has none).
    const bare = [...used].filter(([c]) => anywhere.has(c) && !first.has(c) && !KNOWN_BARE.has(c)).map(([c, f]) => `${c} (${f})`).sort();
    expect(first.size, 'the base CSS was read').toBeGreaterThan(50);
    expect(bare, 'classes the first screen names whose rule is only in a part').toEqual([]);
  }, 60_000);

  it('knows the forbidden list (a path check, not a guess)', () => {
    expect(isC4('src/components/sleepy/AgentSurface.tsx')).toBe(true);
    expect(isC4('node_modules/@xterm/xterm/lib/xterm.mjs')).toBe(true);
    expect(isC4('src/components/lab/Sparkline.tsx')).toBe(false);
    expect(isC4('src/components/assistant/assistantVault.ts')).toBe(false);
    expect(isC4('src/components/assistant/Notch.tsx')).toBe(true);
  });
});
