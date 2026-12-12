/**
 * telefon-kucuk-paket D4, C4: the phone's first screen statically reaches only what it draws.
 * Builds the static import graph of `entries/phone.tsx` from source (esbuild, no dist; dynamic
 * imports cut) and fails when a C4 module is reachable, printing the shortest path to it, or when
 * the closure passes its ratchet (the measured closure + 10%, D8).
 */
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { isC4 } from '../../scripts/verify/phone-bundle.mjs';

const DASH = join(__dirname, '../../dashboard');
const ENTRY = 'src/entries/phone.tsx';

/** Source bytes of the closure measured on 12 Dec (W6 census: JS 5382 KB, CSS 239 KB) + 10%.
 *  Lower it when the closure shrinks; raising it needs a reason in the task. */
const JS_CEILING = 5920 * 1024;
const CSS_CEILING = 263 * 1024;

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
  }, 60_000);

  it('knows the forbidden list (a path check, not a guess)', () => {
    expect(isC4('src/components/sleepy/AgentSurface.tsx')).toBe(true);
    expect(isC4('node_modules/@xterm/xterm/lib/xterm.mjs')).toBe(true);
    expect(isC4('src/components/lab/Sparkline.tsx')).toBe(false);
    expect(isC4('src/components/assistant/assistantVault.ts')).toBe(false);
    expect(isC4('src/components/assistant/Notch.tsx')).toBe(true);
  });
});
