/**
 * Excalidraw's REAL `restoreElements` + `reconcileElements` for a node test (same loader as
 * `whiteboard-reconcile.test.ts`): the package is a dashboard dependency that ships
 * extension-less ESM imports Node cannot resolve, so the two functions are bundled with esbuild
 * into a temp file and loaded under a minimal DOM stub.
 *
 * Call `loadExcalidraw()` in `beforeAll` (give it a long timeout: bundling takes seconds alone,
 * over a minute under full-suite load) and `unloadExcalidraw()` in `afterAll`. A load failure is
 * kept and thrown by `excalidraw()` in every test: an unloadable bundle is a FAIL, never a skip.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export type RestoreFn = (els: readonly unknown[], local: readonly unknown[] | null) => Record<string, unknown>[];
export type ReconcileFn = (local: readonly unknown[], remote: readonly unknown[], appState: unknown) => Record<string, unknown>[];

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const EXCALIDRAW = join(ROOT, 'dashboard/node_modules/@excalidraw/excalidraw/dist/prod/index.js');

const g = globalThis as Record<string, unknown>;
const STUBBED = ['window', 'document', 'navigator', 'location', 'devicePixelRatio', 'addEventListener', 'matchMedia', 'FontFace',
  'Element', 'HTMLElement', 'HTMLCanvasElement', 'HTMLImageElement', 'Node', 'SVGElement', 'HTMLInputElement',
  'HTMLTextAreaElement', 'Image', 'Path2D', 'ResizeObserver', 'MutationObserver', 'DOMParser', 'CanvasRenderingContext2D'];
const saved = new Map<string, PropertyDescriptor | undefined>();

let fns: { restoreElements: RestoreFn; reconcileElements: ReconcileFn } | null = null;
let dir: string | null = null;
let loadError: unknown = null;

function installDomStub(): void {
  for (const k of STUBBED) saved.set(k, Object.getOwnPropertyDescriptor(g, k));
  const noop = () => {};
  const el = () => ({
    style: {}, setAttribute: noop, appendChild: noop, addEventListener: noop,
    classList: { add: noop, remove: noop },
    getContext: () => ({ measureText: () => ({ width: 1 }), filter: 'none', font: '' }),
  });
  const define = (k: string, v: unknown) => Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
  define('window', globalThis);
  define('document', {
    createElement: el, documentElement: el(), body: el(), head: el(), addEventListener: noop,
    removeEventListener: noop, querySelector: () => null,
    fonts: { add: noop, check: () => true, load: async () => [], addEventListener: noop },
  });
  define('navigator', { userAgent: 'node', platform: 'node', language: 'en', vendor: '', maxTouchPoints: 0 });
  define('location', new URL('http://localhost/'));
  define('devicePixelRatio', 1);
  define('addEventListener', noop);
  define('matchMedia', () => ({ matches: false, addEventListener: noop, addListener: noop }));
  define('FontFace', class { load() { return Promise.resolve(this); } });
  for (const k of STUBBED.slice(8)) if (!(k in g) || g[k] === undefined) define(k, class {});
}

export async function loadExcalidraw(): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), 'wb-excalidraw-'));
  try {
    const entry = join(dir, 'entry.mjs');
    writeFileSync(entry, `export { restoreElements, reconcileElements } from ${JSON.stringify(EXCALIDRAW)};\n`);
    const out = join(dir, 'excalidraw.mjs');
    await build({
      entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out,
      loader: { '.css': 'empty' }, logLevel: 'silent',
    });
    installDomStub();
    fns = await import(pathToFileURL(out).href) as { restoreElements: RestoreFn; reconcileElements: ReconcileFn };
  } catch (err) {
    loadError = err;
  }
}

export function unloadExcalidraw(): void {
  for (const [k, d] of saved) {
    if (d) Object.defineProperty(g, k, d); else delete g[k];
  }
  saved.clear();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
}

export function excalidraw(): { restoreElements: RestoreFn; reconcileElements: ReconcileFn } {
  if (loadError) throw new Error(`Excalidraw could not be loaded for this test: ${String((loadError as Error)?.stack ?? loadError)}`);
  if (!fns) throw new Error('Excalidraw functions missing: call loadExcalidraw() in beforeAll');
  return fns;
}
