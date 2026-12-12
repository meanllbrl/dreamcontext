/**
 * The parts registry (telefon-kucuk-paket D2, C2): what a tap opens is a lazy PART, so the phone's
 * first screen statically reaches only what it draws. A part is a module of components
 * (`src/parts/<name>.ts`), loaded once.
 *
 * - The DESK entry imports every part statically and registers it before its first render, so the
 *   desk draws exactly as before: a registered part renders in the same commit, no fallback frame.
 * - The PHONE entry registers none: `<Part>` loads it. `defer` = it is mounted without a tap
 *   (the chat surface and the page shell behind the home): the load waits for the home's first
 *   paint (one frame, then idle), and a failed load never reloads the page: it renders nothing and
 *   tries again when the page is shown or back online. Without `defer` (a tap opened it) a failed
 *   load reloads the page once (`importWithReload`), as the lazy pages do.
 *
 * Nothing here imports a part's code: the loaders are dynamic imports, the types type-only.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { importWithReload } from './lazyWithReload';

export interface PartModules {
  chat: typeof import('../parts/chat');
  shell: typeof import('../parts/shell');
  windows: typeof import('../parts/windows');
  deskChrome: typeof import('../parts/deskChrome');
  threads: typeof import('../parts/threads');
  insight: typeof import('../parts/insight');
  appAsk: typeof import('../parts/appAsk');
}
export type PartName = keyof PartModules;

/** Every part, in the order the phone keeps them (C5: `chat` first). */
export const PART_NAMES: readonly PartName[] = ['chat', 'shell', 'threads', 'insight', 'appAsk', 'deskChrome', 'windows'];

const LOADERS: { [N in PartName]: () => Promise<PartModules[N]> } = {
  chat: () => import('../parts/chat'),
  shell: () => import('../parts/shell'),
  windows: () => import('../parts/windows'),
  deskChrome: () => import('../parts/deskChrome'),
  threads: () => import('../parts/threads'),
  insight: () => import('../parts/insight'),
  appAsk: () => import('../parts/appAsk'),
};

const loaded = new Map<PartName, unknown>();
const loading = new Map<PartName, Promise<unknown>>();
const listeners = new Map<PartName, Set<() => void>>();

function tell(name: PartName): void {
  for (const l of [...(listeners.get(name) ?? [])]) l();
}

/** The desk entry: a part it already holds, before the first render. */
export function registerPart<N extends PartName>(name: N, mod: PartModules[N]): void {
  loaded.set(name, mod);
  tell(name);
}

/** The part, if it is here. */
export function partNow<N extends PartName>(name: N): PartModules[N] | null {
  return (loaded.get(name) as PartModules[N] | undefined) ?? null;
}

/**
 * Loads a part (once; a second caller joins the first). `tapped` = the user asked for it: a failed
 * load reloads the page once. Otherwise a failure rejects and the next call tries again.
 */
export function loadPart<N extends PartName>(name: N, opts: { tapped?: boolean } = {}): Promise<PartModules[N]> {
  const have = partNow(name);
  if (have) return Promise.resolve(have);
  const running = loading.get(name) as Promise<PartModules[N]> | undefined;
  if (running && !opts.tapped) return running;
  const factory = LOADERS[name] as () => Promise<PartModules[N]>;
  const join = running ?? factory();
  const p = (opts.tapped ? importWithReload(`part:${name}`, () => join) : join).then((m) => {
    loaded.set(name, m);
    loading.delete(name);
    tell(name);
    return m;
  }, (err: unknown) => {
    loading.delete(name);
    throw err;
  });
  loading.set(name, p);
  return p;
}

/** Starts a part's load and forgets the answer (a hint: the open that needs it is near). */
export function preloadPart(name: PartName): void {
  void loadPart(name).catch(() => { /* the part's own <Part> tries again */ });
}

/** After the next paint, then when the page is idle: a deferred part never competes with the
 *  first screen. Returns the cancel. */
function afterFirstPaint(run: () => void): () => void {
  let idle: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const frame = requestAnimationFrame(() => {
    const w = window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    if (typeof w.requestIdleCallback === 'function') idle = w.requestIdleCallback(run, { timeout: 800 });
    else timer = setTimeout(run, 0);
  });
  return () => {
    cancelAnimationFrame(frame);
    const w = window as unknown as { cancelIdleCallback?: (id: number) => void };
    if (idle !== null) w.cancelIdleCallback?.(idle);
    if (timer !== null) clearTimeout(timer);
  };
}

/** The part for a render: here at once when registered, else loaded as `<Part>` says. */
export function usePart<N extends PartName>(name: N, opts: { defer?: boolean } = {}): PartModules[N] | null {
  const [mod, setMod] = useState<PartModules[N] | null>(() => partNow(name));
  const defer = !!opts.defer;
  useEffect(() => {
    if (mod) return undefined;
    let live = true;
    const take = () => { const m = partNow(name); if (m && live) setMod(m); };
    const set = listeners.get(name) ?? new Set();
    set.add(take);
    listeners.set(name, set);
    take();
    let cancelWait: (() => void) | null = null;
    const offRetry: Array<() => void> = [];
    const attempt = (tapped: boolean) => {
      if (!live || partNow(name)) return;
      loadPart(name, { tapped }).catch(() => {
        // A deferred part the user did not tap: nothing now. The next time the page is visible
        // (or back online) it tries again as a tapped part does, reload once included: WebKit
        // keeps a failed module import failed for the page, so only a reload can bring it back.
        // The wait outlives a `hidden` event: leaving the app must not use it up.
        if (!live || tapped) return;
        const off = () => {
          document.removeEventListener('visibilitychange', go);
          window.removeEventListener('online', go);
        };
        const go = () => {
          if (document.visibilityState !== 'visible') return;
          off();
          attempt(true);
        };
        document.addEventListener('visibilitychange', go);
        window.addEventListener('online', go);
        offRetry.push(off);
      });
    };
    if (defer) cancelWait = afterFirstPaint(() => attempt(false));
    else attempt(true);
    return () => {
      live = false;
      set.delete(take);
      cancelWait?.();
      for (const off of offRetry) off();
    };
  }, [name, defer, mod]);
  return mod;
}

/**
 * Renders a part's components. `fallback` reserves the place the part will take (null behind
 * the home); `defer` as above. A registered part renders in this same commit.
 */
export function Part<N extends PartName>({ of, render, fallback = null, defer }: {
  of: N;
  render: (mod: PartModules[N]) => ReactNode;
  fallback?: ReactNode;
  defer?: boolean;
}): ReactNode {
  // No Suspense and no boundary of its own: a load never throws into the render (it is a state),
  // and a part that throws while rendering reaches the window's ErrorBoundary exactly as before.
  const mod = usePart(of, { defer });
  return mod ? render(mod) : fallback;
}

/** Tests only. */
export function resetPartsForTests(): void { loaded.clear(); loading.clear(); listeners.clear(); for (const k of Object.keys(swapped) as PartName[]) { (LOADERS as Record<PartName, unknown>)[k] = swapped[k]; delete swapped[k]; } }

const swapped: Partial<Record<PartName, unknown>> = {};
/** Tests only: a part's loader stands in for its dynamic import (undone by resetPartsForTests). */
export function setPartLoaderForTests<N extends PartName>(name: N, load: () => Promise<PartModules[N]>): void {
  if (!(name in swapped)) swapped[name] = LOADERS[name];
  (LOADERS as Record<PartName, unknown>)[name] = load;
}
