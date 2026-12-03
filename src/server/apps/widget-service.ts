/**
 * Phone widgets of Apps (telefon-widget r2, D2-D4). While the dreamcontext server runs, every App
 * whose widget the owner turned on:
 *  - stays awake: it holds a live-link lease on its runtime, so the idle sweep never stops it
 *    (the owner's Stop still wins: no hold, no call, the phone reads "Durduruldu");
 *  - is refreshed every `every` minutes, one App at a time, by running its widget READ tool and
 *    keeping only {@link cutWidgetDoc}'s output;
 *  - is reachable from the phone through this service's OWN listener (127.0.0.1, port 0, every
 *    socket marked a share socket) and a quick tunnel pointing only at it.
 *
 * The listener is a closed switch: the tunnel's probe, `GET /w/<appKey>.json` with the App's
 * bearer key (one identical 404 for an unknown key, App or a widget that is off), and the one-time
 * install page `GET /w/install/<ticket>`. Nothing else answers; no path reaches the dashboard.
 *
 * The address (app-sabit-pwa W-ADDR): an App whose permanent host `<slug>-<key>.dreamcontext.app`
 * is live is reached there (`/__widget/summary.json` and `/__widget/install?t=`, served by the App
 * host listener through {@link widgetSummary} and {@link widgetInstallPage}; the status then says
 * `temporary: false`). The trycloudflare quick tunnel starts only while some widget-on App has no
 * live permanent host, and once a phone was given its address it runs until no widget is on (a
 * widget installed there keeps working until dreamcontext restarts, as before).
 */
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { markShareSocket } from '../phone-origin.js';
import { claimOwnedPort } from '../owned-ports.js';
import { listApps, type AppRecord } from '../../lib/apps/registry.js';
import { readManifest } from '../../lib/apps/manifest.js';
import {
  cutWidgetDoc, finish, widgetErrorText, WIDGET_ID_RE, WIDGET_IMG_RE,
  type WidgetDecl, type WidgetDoc, type WidgetSize, type WidgetWarning,
} from '../../lib/apps/widget/doc.js';
import {
  declSha, installedScriptV, keyMatches, newWidgetKey, readWidgetStore, servable, setWidgetKey, setWidgetOff, widgetsDir,
  type DeclState, type Servable, type WidgetEntry,
} from '../../lib/apps/widget/store.js';
import { phoneScript, phoneScriptName, PHONE_SCRIPT_VERSION } from '../../lib/apps/widget/phone-script.js';
import { pruneWidgetImages, storedImagePath, storeWidgetImage, type ImageResult } from './widget-image.js';
import {
  ensureCloudflared, probeReachable, startQuickTunnel, startWatchdog, QUICK_DNS_GRACE_MS, QUICK_PROBE_BUDGET_MS,
  type QuickTunnelOptions, type RunningTunnel,
} from '../../lib/handsfree/mac/tunnel.js';

export const WIDGET_PROBE_PATH = '/w/probe';
export const WIDGET_PROBE_HEADER = 'x-dc-widget-probe';
const TICKET_TTL_MS = 10 * 60_000;
const FAIL_WINDOW_MS = 10 * 60_000;
const FAIL_LIMIT = 30;
const RESTART_LIMIT = 5;
const RESTART_WINDOW_MS = 10 * 60_000;
const TICK_MS = 60_000;
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 10 * 60_000;

export interface ToolAnswer { ok: true; status: number; text: string }
export interface ToolFailure { ok: false; code: string; message: string }

export type ImageFetch = { ok: true; bytes: Buffer; type: string } | { ok: false; code: string };

export interface WidgetDeps {
  home: () => string;
  apps: () => AppRecord[];
  runTool: (rec: AppRecord, tool: string, params?: Readonly<Record<string, string | number | boolean>>) => Promise<ToolAnswer | ToolFailure>;
  /** A doc image's bytes from the App's own backend (a READ through the gate; D13, G5). */
  fetchImage: (rec: AppRecord, path: string) => Promise<ImageFetch>;
  /** Convert and store (sips; injectable for tests). */
  storeImage: (home: string, bytes: Buffer) => Promise<ImageResult>;
  /** Hold the App awake (a live-link lease); returns its release. */
  hold: (rec: AppRecord) => () => void;
  /** The App's runtime as it is now: a hold taken on an older one (forgotten, restored) is taken again. */
  holder: (rec: AppRecord) => unknown;
  ensureBinary: () => Promise<string>;
  startTunnel: (o: QuickTunnelOptions) => Promise<RunningTunnel>;
  probe: (url: string, nonce: string) => Promise<boolean>;
  watchdog: (serverPid: number, tunnelPid: number, bin: string) => ChildProcess | null;
  now: () => number;
  log: (line: string) => void;
}

/** What the phone gets (≤ 4 KB doc, one-line error; C2). `warnings` never go to the phone. */
export interface WidgetSummary {
  v: 1;
  app: { name: string };
  /** Which widget this is (a v1 script ignores it). */
  widget: { id: string; title: string; sizes: WidgetSize[]; every: number };
  every: number;
  /** When the doc was last read from the App (ISO); null = never yet. */
  fetchedAt: string | null;
  doc: WidgetDoc | null;
  error?: { code: string; text: string };
}

export type AddressState = 'off' | 'starting' | 'on' | 'error';

/** One widget as the owner's sheet shows it (C4). */
export interface WidgetRowStatus {
  id: string;
  title: string;
  sizes: WidgetSize[];
  every: number;
  /** off; on (consented to this declaration); changed (on, but its declaration changed since). */
  state: Servable;
  lastAt: string | null;
  error: { code: string; text: string } | null;
  warnings: WidgetWarning[];
  doc: WidgetDoc | null;
}

export interface WidgetStatus {
  declared: boolean;
  /** The first widget's tool and refresh time (the old single-widget fields). */
  tool: string | null;
  every: number | null;
  /** At least one widget is on (or changed and waiting for the owner). */
  on: boolean;
  widgets: WidgetRowStatus[];
  /** The script version the phone holds: null = no phone installed. */
  scriptV: 1 | 2 | null;
  /** D14: the phone holds a v1 script and this App has more than one widget or sends blocks. */
  needsReinstall: boolean;
  /** A phone received a key (an install page was opened). */
  installed: boolean;
  /** The QR the owner minted last can still be opened (unused, unexpired, same address). */
  installPending: boolean;
  /** `temporary: false` on the App's permanent host (W-ADDR); the quick tunnel's is temporary. */
  address: { state: AddressState; url: string | null; temporary: boolean; error?: string };
  lastAt: string | null;
  error: { code: string; text: string } | null;
  doc: WidgetDoc | null;
  stoppedByOwner: boolean;
}

/** `via`: the address the install page was minted on (its page is served only there). */
interface Ticket { hash: string; exp: number; via: 'fixed' | 'quick' }

/**
 * The App's permanent host as the widget needs it (W-ADDR); index.ts wires the App host root.
 * Absent (a test, a server with no App hosts): the quick tunnel alone, as before.
 */
export interface WidgetAddress {
  /** The App's live permanent host (`<slug>-<key>.dreamcontext.app`), or null. */
  liveHost(hash: string): string | null;
  /** The widget-on Apps changed: each gets its key and the App host set is decided again (W-D3). */
  widgetsChanged(onHashes: readonly string[]): void;
  /** Wait (bounded, ≤ 5 s) until the App's permanent host answers; the host, or null. */
  prepare(hash: string): Promise<string | null>;
}

let address: WidgetAddress | null = null;

export function setWidgetAddress(next: WidgetAddress | null): void {
  address = next;
}

/**
 * Apps with a widget the routes would answer for (on, or changed and waiting for the owner; the
 * same {@link servable} decision), whether or not the service runs (W-D3 input c).
 */
export function widgetOnHashes(home: string, apps: readonly AppRecord[]): Set<string> {
  const store = readWidgetStore(home);
  const out = new Set<string>();
  for (const rec of apps) if (appWidgets(rec, store[rec.hash])?.widgets.some((w) => w.state !== 'off')) out.add(rec.hash);
  return out;
}

interface State {
  running: boolean;
  deps: WidgetDeps;
  listener: { server: http.Server; port: number; release: () => void } | null;
  tunnel: { child: ChildProcess; url: string; host: string; nonce: string; bin: string; watchdog: ChildProcess | null } | null;
  addressState: AddressState;
  addressError: string | null;
  starting: Promise<void> | null;
  /** Bumped by every stop of the address: a start still running then undoes its own work. */
  gen: number;
  restarts: number[];
  /** By `<appHash>:<widgetId>`. */
  summaries: Map<string, WidgetSummary>;
  /** The last cut's warnings, by the same key (the sheet and the CLI show them; never the phone). */
  warnings: Map<string, WidgetWarning[]>;
  lastRun: Map<string, number>;
  /** Widgets read at least once since this start: images are pruned only when every on widget is here (D13). */
  refreshed: Set<string>;
  holds: Map<string, { release: () => void; on: unknown }>;
  /** A phone was given the quick address in this run: it then stays until no widget is on (W-ADDR). */
  quickUsed: boolean;
  /** The widget-on Apps the last pass saw (a change is a recompute event of the App host set). */
  lastOn: string;
  /** A failed address is tried again from this time on (backoff), while any widget is on. */
  retryAt: number;
  retryDelay: number;
  tickets: Map<string, Ticket>;
  fails: Map<string, number[]>;
  timer: NodeJS.Timeout | null;
  ticking: Promise<void> | null;
}

function realDeps(runTool: WidgetDeps['runTool'], hold: WidgetDeps['hold'], holder: WidgetDeps['holder'], fetchImage: WidgetDeps['fetchImage']): WidgetDeps {
  return {
    home: () => homedir(),
    apps: () => listApps(homedir()),
    runTool,
    fetchImage,
    storeImage: (home, bytes) => storeWidgetImage(home, bytes),
    hold,
    holder,
    ensureBinary: () => ensureCloudflared({ deadlineMs: 120_000 }),
    startTunnel: (o) => startQuickTunnel(o),
    probe: (url, nonce) => probeReachable(url, nonce, { header: WIDGET_PROBE_HEADER, path: WIDGET_PROBE_PATH, firstAskAfterMs: QUICK_DNS_GRACE_MS, budgetMs: QUICK_PROBE_BUDGET_MS }),
    watchdog: (s, t, b) => { try { return startWatchdog(s, t, b); } catch { return null; } },
    now: () => Date.now(),
    log: (l) => console.warn(l),
  };
}

let st: State | null = null;

function fresh(deps: WidgetDeps): State {
  return {
    running: false, deps, listener: null, tunnel: null, addressState: 'off', addressError: null, starting: null, gen: 0, restarts: [],
    summaries: new Map(), warnings: new Map(), lastRun: new Map(), refreshed: new Set(), holds: new Map(), quickUsed: false, lastOn: '', retryAt: 0, retryDelay: RETRY_FIRST_MS, tickets: new Map(), fails: new Map(), timer: null, ticking: null,
  };
}

/** One declared widget with what consent and serving need. */
export interface WidgetInfo { decl: WidgetDecl; ds: DeclState; state: Servable }
export interface AppWidgets { rec: AppRecord; name: string; widgets: WidgetInfo[] }

/** Every widget an App declares, its declaration sha (D15) and its {@link servable} state; null = none. */
export function appWidgets(rec: AppRecord, entry: WidgetEntry | undefined): AppWidgets | null {
  const m = readManifest(rec.root);
  if (!m.ok || !m.manifest.widgets?.length) return null;
  const widgets: WidgetInfo[] = [];
  for (const decl of m.manifest.widgets) {
    const tool = m.manifest.actions.find((a) => a.id === decl.tool);
    if (!tool) continue;
    const ds: DeclState = { id: decl.id, declSha: declSha(decl, { id: tool.id, method: tool.method, path: tool.path }), ...(decl.legacy ? { legacy: true } : {}) };
    widgets.push({ decl, ds, state: servable(entry, ds) });
  }
  return widgets.length ? { rec, name: m.manifest.name, widgets } : null;
}

/** Every declared widget's state, for the store calls. */
export function declStates(a: AppWidgets | null): DeclState[] {
  return a ? a.widgets.map((w) => w.ds) : [];
}

const keyOf = (hash: string, id: string): string => `${hash}:${id}`;

/** Apps with a widget that is on or changed (the routes answer for them), by hash. */
function onApps(s: State): Map<string, AppWidgets> {
  const store = readWidgetStore(s.deps.home());
  const out = new Map<string, AppWidgets>();
  for (const rec of s.deps.apps()) {
    if (!store[rec.hash]?.on) continue;
    const a = appWidgets(rec, store[rec.hash]);
    if (a?.widgets.some((w) => w.state !== 'off')) out.set(rec.hash, a);
  }
  return out;
}

/** The App's widget the phone asked for: an id, or (null) the first on widget, else the first changed one (D1, D2). */
function pick(a: AppWidgets, id: string | null): WidgetInfo | null {
  if (id === null) return a.widgets.find((w) => w.state === 'on') ?? a.widgets.find((w) => w.state === 'changed') ?? null;
  const w = a.widgets.find((x) => x.decl.id === id);
  return w && w.state !== 'off' ? w : null;
}

// ─── Lifecycle ──────────────────────────────────────────────────────────────

/** Start with the server (index.ts). `runTool` and `hold` come from the apps route module. */
export function startWidgetService(o: { runTool: WidgetDeps['runTool']; hold: WidgetDeps['hold']; holder: WidgetDeps['holder']; fetchImage: WidgetDeps['fetchImage'] } | { deps: WidgetDeps }): void {
  if (st?.running) return;
  st = fresh('deps' in o ? o.deps : realDeps(o.runTool, o.hold, o.holder, o.fetchImage));
  st.running = true;
  const s = st;
  // Every minute the service is brought in line with the world (an App stopped or started, its
  // runtime forgotten, a failed address), then the due Apps are read.
  s.timer = setInterval(() => { void reconcile(s).then(() => tick(s)); }, TICK_MS);
  s.timer.unref?.();
  void syncWidgets();
}

/** Stop with the server: holds released, tunnel killed, listener closed. */
export async function stopWidgetService(): Promise<void> {
  const s = st;
  if (!s) return;
  s.running = false;
  if (s.timer) clearInterval(s.timer);
  s.timer = null;
  for (const h of s.holds.values()) { try { h.release(); } catch { /* gone */ } }
  s.holds.clear();
  await stopAddress(s);
  st = null;
}

/**
 * Bring holds and the address in line with the store (after a toggle, and at start). New Apps
 * are refreshed at once.
 */
export async function syncWidgets(): Promise<void> {
  const s = st;
  if (!s?.running) return;
  await reconcile(s, true);
  void tick(s);
}

/**
 * The one place the service follows the world: holds match the on Apps that are not stopped by
 * the owner, each on the App's CURRENT runtime (a Stop then Start, a forget then restore is
 * followed within a minute); the address is up while any widget is on, and a failed one is tried
 * again with backoff (a start before Wi-Fi, a wake from sleep) instead of staying down.
 * `now`: a toggle or the sheet's refresh tries a failed address at once.
 */
async function reconcile(s: State, now = false): Promise<void> {
  if (!s.running) return;
  const on = onApps(s);
  for (const [hash, h] of s.holds) {
    const a = on.get(hash);
    if (!a || a.rec.stoppedByOwner || s.deps.holder(a.rec) !== h.on) { try { h.release(); } catch { /* gone */ } s.holds.delete(hash); }
  }
  for (const [hash, a] of on) {
    if (!a.rec.stoppedByOwner && !s.holds.has(hash)) {
      try { s.holds.set(hash, { release: s.deps.hold(a.rec), on: s.deps.holder(a.rec) }); } catch (e) { s.deps.log(`[widgets] hold ${a.rec.slug}: ${(e as Error).message}`); }
    }
  }
  // A widget turned off (or its App) loses its summary: nothing of it is served from memory.
  for (const k of [...s.summaries.keys(), ...s.lastRun.keys()]) {
    const [hash, id] = k.split(':');
    if (!on.get(hash)?.widgets.some((w) => w.decl.id === id && w.state === 'on')) { s.summaries.delete(k); s.lastRun.delete(k); s.warnings.delete(k); }
  }
  for (const [ticket, t] of s.tickets) if (!on.has(t.hash)) s.tickets.delete(ticket);
  const onKey = [...on.keys()].sort().join(',');
  if (onKey !== s.lastOn) {
    s.lastOn = onKey;
    try { address?.widgetsChanged([...on.keys()]); } catch (e) { s.deps.log(`[widgets] the App host set was not told: ${(e as Error).message}`); }
  }
  if (!on.size) { await stopAddress(s); return; }
  // W-ADDR: the quick tunnel only while some widget-on App has no live permanent host (or a phone already holds its address).
  const needQuick = s.quickUsed || [...on.keys()].some((hash) => !address?.liveHost(hash));
  if (!needQuick) { if (s.tunnel || s.starting || s.listener) await stopAddress(s); return; }
  if (s.addressState === 'error' && !s.tunnel && !s.starting) {
    if (!now && s.deps.now() < s.retryAt) return;
    s.restarts = [];
    void ensureAddress(s);
    return;
  }
  void ensureAddress(s);
}

/** A failed address waits a little longer each time (1, 2, 4 … 10 minutes), reset once it answers. */
function addressFailed(s: State, why: string): void {
  s.addressState = 'error';
  s.addressError = why;
  s.retryAt = s.deps.now() + s.retryDelay;
  s.retryDelay = Math.min(s.retryDelay * 2, RETRY_MAX_MS);
}

// ─── Refresh ────────────────────────────────────────────────────────────────

/**
 * One pass: every on widget that is due (each on its own `every`, D16), sequentially. A pass
 * already running is awaited, not doubled. `force`: an App hash (all its on widgets) or a
 * `<hash>:<id>` key (that widget) is read now.
 */
async function tick(s: State, force?: string): Promise<void> {
  const asked = s.deps.now();
  if (s.ticking && !force) { await s.ticking; return; }
  const forced = (k: string): boolean => !!force && (k === force || k.startsWith(`${force}:`));
  // A forced read waits for every pass in flight; one that already read it after the ask is enough.
  while (s.ticking) await s.ticking;
  if (force && [...s.lastRun.keys()].some(forced) && [...s.lastRun].filter(([k]) => forced(k)).every(([k, t]) => t >= asked && s.summaries.has(k))) return;
  const run = (async () => {
    const on = onApps(s);
    for (const [hash, a] of on) {
      for (const w of a.widgets) {
        if (!s.running) return;
        if (w.state !== 'on') continue;
        const k = keyOf(hash, w.decl.id);
        const last = s.lastRun.get(k) ?? 0;
        if (!forced(k) && last && s.deps.now() - last < w.decl.every * 60_000) continue;
        s.lastRun.set(k, s.deps.now());
        await refreshOne(s, hash, a, w);
      }
    }
    if (s.running) pruneIfSettled(s, on);
  })();
  s.ticking = run;
  try { await run; } finally { if (s.ticking === run) s.ticking = null; }
}

/** D13: images no summary names go, but only once every on widget was read since this start. */
function pruneIfSettled(s: State, on: Map<string, AppWidgets>): void {
  const keys: string[] = [];
  for (const [hash, a] of on) for (const w of a.widgets) if (w.state === 'on') keys.push(keyOf(hash, w.decl.id));
  if (!keys.every((k) => s.refreshed.has(k))) return;
  const keep = new Set<string>();
  for (const sum of s.summaries.values()) for (const b of sum.doc?.blocks ?? []) if (b.type === 'image' && b.src) keep.add(b.src);
  try { pruneWidgetImages(s.deps.home(), keep); } catch (e) { s.deps.log(`[widgets] prune: ${(e as Error).message}`); }
}

function envelope(a: AppWidgets, w: WidgetInfo): Pick<WidgetSummary, 'v' | 'app' | 'widget' | 'every'> {
  return { v: 1, app: { name: a.name }, widget: { id: w.decl.id, title: w.decl.title, sizes: [...w.decl.sizes], every: w.decl.every }, every: w.decl.every };
}

type ReadResult = { ok: true; doc: WidgetDoc; warnings: WidgetWarning[] } | { ok: false; code: string; text: string };

/**
 * Read one widget from its App: its tool with the manifest's params, the cut (C3), each image
 * fetched, converted and named by its hash (or dropped with a warning), then the text fallback
 * and the byte budget again. Shared by the refresh pass and the sheet's preview.
 */
async function readWidget(s: State, rec: AppRecord, w: WidgetInfo): Promise<ReadResult> {
  let out: ToolAnswer | ToolFailure;
  try { out = await s.deps.runTool(rec, w.decl.tool, w.decl.params); } catch (e) { out = { ok: false, code: 'tool_error', message: (e as Error).message }; }
  if (!out.ok) return { ok: false, code: out.code, text: out.code === 'app_stopped' ? 'Durduruldu' : 'Okunamadı' };
  if (out.status >= 400) return { ok: false, code: `http_${out.status}`, text: 'Okunamadı' };
  let raw: unknown;
  try { raw = JSON.parse(out.text); } catch { return { ok: false, code: 'widget_bad_shape:json', text: 'Okunamadı' }; }
  const cut = cutWidgetDoc(raw);
  if (!cut.ok) return { ok: false, code: cut.code, text: 'Okunamadı' };
  const warnings = [...cut.warnings];
  if (!cut.doc.blocks?.some((b) => b.type === 'image')) return { ok: true, doc: cut.doc, warnings };
  // Only medium and large draw an image: a widget for small alone fetches none.
  const drawsImage = w.decl.sizes.some((z) => z !== 'small');
  const blocks: NonNullable<WidgetDoc['blocks']> = [];
  for (const [i, b] of cut.doc.blocks.entries()) {
    if (b.type !== 'image') { blocks.push(b); continue; }
    if (!b.url) continue;
    if (!drawsImage) { warnings.push({ field: `blocks[${i}]`, problem: 'image: this widget is small only; dropped' }); continue; }
    let got: ImageFetch;
    try { got = await s.deps.fetchImage(rec, b.url); } catch { got = { ok: false, code: 'backend_error' }; }
    if (!got.ok) { warnings.push({ field: `blocks[${i}].url`, problem: `image: ${got.code}; dropped` }); continue; }
    let stored: ImageResult;
    try { stored = await s.deps.storeImage(s.deps.home(), got.bytes); } catch { stored = { ok: false, code: 'convert_failed' }; }
    if (!stored.ok) { warnings.push({ field: `blocks[${i}].url`, problem: `image: ${stored.code}; dropped` }); continue; }
    blocks.push({ type: 'image', src: stored.src, ...(b.alt ? { alt: b.alt } : {}) });
  }
  const done = finish({ ...cut.doc, blocks }, warnings);
  return done.ok ? { ok: true, doc: done.doc, warnings: done.warnings } : { ok: false, code: done.code, text: 'Okunamadı' };
}

async function refreshOne(s: State, hash: string, a: AppWidgets, w: WidgetInfo): Promise<void> {
  const k = keyOf(hash, w.decl.id);
  const prev = s.summaries.get(k);
  const base = envelope(a, w);
  if (a.rec.stoppedByOwner) {
    s.summaries.set(k, { ...base, fetchedAt: prev?.fetchedAt ?? null, doc: null, error: { code: 'app_stopped', text: 'Durduruldu' } });
    return;
  }
  const r = await readWidget(s, a.rec, w);
  s.refreshed.add(k);
  if (!r.ok) {
    s.summaries.set(k, { ...base, fetchedAt: prev?.fetchedAt ?? null, doc: prev?.doc ?? null, error: { code: r.code, text: widgetErrorText(r.text) } });
    if (r.code.startsWith('widget_bad_shape')) s.deps.log(`[widgets] ${a.rec.slug}/${w.decl.id}: ${r.code}`);
    return;
  }
  s.summaries.set(k, { ...base, fetchedAt: new Date(s.deps.now()).toISOString(), doc: r.doc });
  // Warnings: logged once per change (D8), field names and problems only.
  const before = JSON.stringify(s.warnings.get(k) ?? []);
  s.warnings.set(k, r.warnings);
  if (r.warnings.length && JSON.stringify(r.warnings) !== before) {
    s.deps.log(`[widgets] ${a.rec.slug}/${w.decl.id}: ${r.warnings.map((x) => `${x.field} ${x.problem}`).join('; ')}`);
  }
}

/** Refresh one App now (all its on widgets), or one widget (the sheet's "Şimdi yenile", a toggle). */
export async function refreshWidgetNow(hash: string, id?: string): Promise<void> {
  const s = st;
  if (!s?.running) return;
  await reconcile(s, true);
  await tick(s, id ? keyOf(hash, id) : hash);
}

/**
 * The sheet's preview (C4 `/widget/preview`): one read of one widget, whatever its state; nothing
 * is kept for the phone. The image comes back as a data URL for the sheet.
 */
export async function previewWidget(rec: AppRecord, id: string): Promise<{ ok: true; doc: WidgetDoc; warnings: WidgetWarning[]; declSha: string; image: string | null } | { ok: false; code: string; text: string }> {
  const s = st;
  if (!s?.running) return { ok: false, code: 'not_running', text: 'The widget service is not running.' };
  if (rec.stoppedByOwner) return { ok: false, code: 'app_stopped', text: 'Durduruldu' };
  const a = appWidgets(rec, readWidgetStore(s.deps.home())[rec.hash]);
  const w = a?.widgets.find((x) => x.decl.id === id);
  if (!a || !w) return { ok: false, code: 'unknown_widget', text: `No widget "${id}".` };
  const r = await readWidget(s, rec, w);
  if (!r.ok) return r;
  let image: string | null = null;
  const src = r.doc.blocks?.find((b) => b.type === 'image' && b.src);
  const p = src && src.type === 'image' && src.src ? storedImagePath(s.deps.home(), src.src) : null;
  if (p) { try { image = `data:image/jpeg;base64,${readFileSync(p).toString('base64')}`; } catch { image = null; } }
  return { ok: true, doc: r.doc, warnings: r.warnings, declSha: w.ds.declSha, image };
}

// ─── Address (listener + quick tunnel) ──────────────────────────────────────

function ensureAddress(s: State): Promise<void> {
  if (s.tunnel || s.starting) return s.starting ?? Promise.resolve();
  s.addressState = 'starting';
  s.addressError = null;
  // A stop while this start runs bumps the generation: the start then ends what it made.
  const gen = s.gen;
  const live = (): boolean => s.running && s.gen === gen;
  const run = (async () => {
    try {
      if (!s.listener) {
        const l = await startListener(s);
        if (!live()) { l.release(); l.server.close(); return; }
        s.listener = l;
      }
      const port = s.listener.port;
      const bin = await s.deps.ensureBinary();
      if (!live()) return;
      const dir = join(widgetsDir(s.deps.home()), 'tunnel');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const t = await s.deps.startTunnel({ bin, dir, port, timeoutMs: 45_000 });
      if (!live()) { try { t.child.kill('SIGTERM'); } catch { /* gone */ } return; }
      const u = new URL(t.url);
      const nonce = randomBytes(16).toString('hex');
      const watchdog = t.child.pid ? s.deps.watchdog(process.pid, t.child.pid, bin) : null;
      s.tunnel = { child: t.child, url: u.origin, host: u.host, nonce, bin, watchdog };
      t.child.once('exit', () => onTunnelExit(s, t.child));
      const ok = await s.deps.probe(u.origin, nonce);
      if (!live() || s.tunnel?.child !== t.child) return;
      if (ok) { s.addressState = 'on'; s.retryDelay = RETRY_FIRST_MS; s.retryAt = 0; return; }
      // Not reachable: a new tunnel (its exit restarts it, within the restart budget).
      s.deps.log('[widgets] address did not answer its probe; restarting the tunnel');
      try { t.child.kill('SIGTERM'); } catch { /* gone */ }
    } catch (e) {
      if (!live()) return;
      addressFailed(s, (e as Error).message.slice(0, 120));
      s.deps.log(`[widgets] address: ${s.addressError}`);
    }
  })();
  s.starting = run;
  return run.finally(() => { if (s.starting === run) s.starting = null; });
}

function onTunnelExit(s: State, child: ChildProcess): void {
  if (s.tunnel?.child !== child) return;
  try { s.tunnel.watchdog?.kill('SIGTERM'); } catch { /* gone */ }
  s.tunnel = null;
  // Every pending install page on the quick address named the dead one.
  for (const [k, t] of s.tickets) if (t.via === 'quick') s.tickets.delete(k);
  if (!s.running) return;
  const now = s.deps.now();
  s.restarts = s.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
  if (s.restarts.length >= RESTART_LIMIT) { addressFailed(s, 'tunnel_exited'); return; }
  s.restarts.push(now);
  s.addressState = 'starting';
  const t = setTimeout(() => { if (s.running && onApps(s).size) void ensureAddress(s); else s.addressState = 'off'; }, 3000);
  t.unref?.();
}

async function stopAddress(s: State): Promise<void> {
  s.gen++;
  s.starting = null;
  const t = s.tunnel;
  s.tunnel = null;
  if (t) {
    try { t.child.kill('SIGTERM'); } catch { /* gone */ }
    try { t.watchdog?.kill('SIGTERM'); } catch { /* gone */ }
  }
  const l = s.listener;
  s.listener = null;
  if (l) {
    l.release();
    await new Promise<void>((r) => { l.server.close(() => r()); l.server.closeAllConnections?.(); });
  }
  for (const [k, t] of s.tickets) if (t.via === 'quick') s.tickets.delete(k);
  s.addressState = 'off';
  s.addressError = null;
}

async function startListener(s: State): Promise<{ server: http.Server; port: number; release: () => void }> {
  const server = http.createServer({ maxHeaderSize: 16 * 1024 });
  server.on('connection', (socket) => markShareSocket(socket));
  server.on('request', (req, res) => {
    Promise.resolve(handleWidgetRequest(s, req, res)).catch((err) => {
      s.deps.log(`[widgets] request: ${(err as Error).message}`);
      if (!res.headersSent) send(res, 500, { error: 'widget_error' }); else res.destroy();
    });
  });
  server.on('upgrade', (_req, sock) => { try { sock.destroy(); } catch { /* gone */ } });
  server.on('clientError', (_e, sock) => { try { sock.destroy(); } catch { /* gone */ } });
  server.setTimeout(30_000);
  const port = await new Promise<number>((resolvePort, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const a = server.address();
      resolvePort(a && typeof a === 'object' ? a.port : 0);
    });
  });
  server.on('error', (e) => s.deps.log(`[widgets] listener: ${e.message}`));
  return { server, port, release: claimOwnedPort(port) };
}

// ─── The listener's closed switch ───────────────────────────────────────────

const SEC_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { ...SEC_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(text)) });
  res.end(text);
}

function notFound(res: ServerResponse): void { send(res, 404, { error: 'not_found' }); }

function ipOf(req: IncomingMessage): string | null {
  const v = req.headers['cf-connecting-ip'];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** Per-IP failures in the last 10 minutes; past the limit every request from it gets 429. */
function blocked(s: State, ip: string): boolean {
  const now = s.deps.now();
  const h = (s.fails.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
  if (h.length) s.fails.set(ip, h); else s.fails.delete(ip);
  return h.length >= FAIL_LIMIT;
}
function failed(s: State, ip: string): void {
  const h = s.fails.get(ip) ?? [];
  h.push(s.deps.now());
  s.fails.set(ip, h.slice(-FAIL_LIMIT));
  if (s.fails.size > 5000) s.fails.delete(s.fails.keys().next().value as string);
}

export async function handleWidgetRequest(s: State, req: IncomingMessage, res: ServerResponse): Promise<void> {
  req.resume();
  const ip = ipOf(req);
  if (!ip) { send(res, 400, { error: 'tunnel_only' }); return; }
  if (!s.tunnel || String(req.headers.host ?? '').toLowerCase() !== s.tunnel.host.toLowerCase()) { send(res, 421, { error: 'misdirected' }); return; }
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET') { send(res, 405, { error: 'method' }); return; }
  const path = (req.url ?? '/').split('?')[0];
  if (path === WIDGET_PROBE_PATH) {
    res.writeHead(204, { [WIDGET_PROBE_HEADER]: s.tunnel.nonce, 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  if (blocked(s, ip)) { slowDown(res); return; }
  // D2: the old `/w/<appKey>.json` (first servable widget), `/w/<appKey>/<id>.json`, `/w/<appKey>/img/<sha16>.jpg`.
  const summary = /^\/w\/([0-9a-f]{16})\.json$/.exec(path);
  if (summary) { answerSummary(s, summary[1], null, req, res, ip); return; }
  const one = /^\/w\/([0-9a-f]{16})\/([^/]{1,64})\.json$/.exec(path);
  if (one) { answerSummary(s, one[1], one[2], req, res, ip); return; }
  const img = /^\/w\/([0-9a-f]{16})\/img\/([^/]{1,64})$/.exec(path);
  if (img) { answerImage(s, img[1], img[2], req, res, ip); return; }
  const install = /^\/w\/install\/([0-9a-f]{32})$/.exec(path);
  if (install) {
    const t = s.tickets.get(install[1]);
    if (t?.via === 'quick') s.tickets.delete(install[1]);
    const a = t && t.via === 'quick' && t.exp > s.deps.now() ? onApps(s).get(t.hash) : undefined;
    if (!t || !a) { failed(s, ip); sendPage(res, 404, gonePage()); return; }
    const key = newWidgetKey();
    if (!setWidgetKey(s.deps.home(), t.hash, key, PHONE_SCRIPT_VERSION)) { sendPage(res, 404, gonePage()); return; }
    s.quickUsed = true;
    const script = phoneScript({ origin: s.tunnel.url, fixed: false, key, every: firstEvery(a), name: a.name, appKey: t.hash });
    sendPage(res, 200, installPage(a, script));
    return;
  }
  failed(s, ip);
  notFound(res);
}

/** The refresh time a summary without one falls back to: the first on widget's. */
function firstEvery(a: AppWidgets): number {
  return (a.widgets.find((w) => w.state === 'on') ?? a.widgets[0]).decl.every;
}

function slowDown(res: ServerResponse): void {
  res.setHeader('Retry-After', String(FAIL_WINDOW_MS / 1000));
  send(res, 429, { error: 'slow_down' });
}

/** The App behind a valid phone key, or null (a wrong key counts against the IP; G3). */
function keyed(s: State, hash: string, req: IncomingMessage, ip: string): AppWidgets | null {
  const auth = String(req.headers.authorization ?? '');
  const key = /^Bearer ([A-Za-z0-9_-]{20,128})$/.exec(auth)?.[1] ?? '';
  const entry = readWidgetStore(s.deps.home())[hash];
  if (!key || !keyMatches(entry, key)) { failed(s, ip); return null; }
  return onApps(s).get(hash) ?? null;
}

/**
 * The keyed summary of one widget (G3): a wrong key, an unknown id and a widget that is off get
 * one identical 404; only after a valid key may a declared, on, changed widget answer 200
 * `consent_needed`. `id` null = `summary.json`: the first on widget (else the first changed one).
 */
function answerSummary(s: State, hash: string, id: string | null, req: IncomingMessage, res: ServerResponse, ip: string): void {
  const a = keyed(s, hash, req, ip);
  if (!a || (id !== null && !WIDGET_ID_RE.test(id))) { notFound(res); return; }
  const w = pick(a, id);
  if (!w) { notFound(res); return; }
  const base = envelope(a, w);
  if (w.state === 'changed') { send(res, 200, { ...base, fetchedAt: null, doc: null, error: { code: 'consent_needed', text: "Mac'te onay bekliyor" } }); return; }
  const k = keyOf(hash, w.decl.id);
  const sum = s.summaries.get(k) ?? { ...base, fetchedAt: null, doc: null, error: { code: 'starting', text: 'Hazırlanıyor' } };
  if (!s.summaries.has(k)) void tick(s, k);
  send(res, 200, sum);
}

/**
 * A converted image (G4): only with the App's key, only a name a current summary of a servable
 * widget of THIS App names, only a plain file inside the image folder. `no-store` like every widget answer.
 */
function answerImage(s: State, hash: string, name: string, req: IncomingMessage, res: ServerResponse, ip: string): void {
  const a = keyed(s, hash, req, ip);
  if (!a || !WIDGET_IMG_RE.test(name)) { notFound(res); return; }
  const named = a.widgets.some((w) => w.state === 'on' && s.summaries.get(keyOf(hash, w.decl.id))?.doc?.blocks?.some((b) => b.type === 'image' && b.src === name));
  const p = named ? storedImagePath(s.deps.home(), name) : null;
  let body: Buffer | null = null;
  if (p) { try { body = readFileSync(p); } catch { body = null; } }
  if (!body) { notFound(res); return; }
  res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'image/jpeg', 'Content-Length': String(body.length) });
  res.end(body);
}

// ─── The rows on an App's permanent host (W-ROWS; the App host listener calls these) ──────

/**
 * `GET /__widget/summary.json` and `GET /__widget/<id>.json` on THIS App's permanent host: the
 * same key check, summary cache and per-IP fail limiter as the quick address; JSON only, no
 * cookie read or set. `id` null = summary.json.
 */
export async function widgetSummary(hash: string, req: IncomingMessage, res: ServerResponse, id: string | null = null): Promise<void> {
  req.resume();
  const s = st;
  const ip = ipOf(req);
  if (!s?.running || !ip) { notFound(res); return; }
  if (blocked(s, ip)) { slowDown(res); return; }
  answerSummary(s, hash, id, req, res, ip);
}

/** `GET /__widget/img/<sha16>.jpg` on THIS App's permanent host (G4). */
export async function widgetImage(hash: string, name: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  req.resume();
  const s = st;
  const ip = ipOf(req);
  if (!s?.running || !ip) { notFound(res); return; }
  if (blocked(s, ip)) { slowDown(res); return; }
  answerImage(s, hash, name, req, res, ip);
}

/**
 * `GET /__widget/install?t=<ticket>` on THIS App's permanent host: the one-time page with the
 * widget's read-only key (the one GET that consumes a ticket; it gives no session). A ticket of
 * another App or of the quick address, a used or an expired one gets the gone page.
 */
export async function widgetInstallPage(hash: string, ticket: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  req.resume();
  const s = st;
  const ip = ipOf(req);
  if (!s?.running || !ip) { sendPage(res, 410, gonePage(), true); return; }
  if (blocked(s, ip)) { slowDown(res); return; }
  const t = s.tickets.get(ticket);
  const mine = !!t && t.hash === hash && t.via === 'fixed';
  if (mine) s.tickets.delete(ticket);
  const a = mine && t!.exp > s.deps.now() ? onApps(s).get(hash) : undefined;
  const host = address?.liveHost(hash) ?? null;
  if (!a || !host) { failed(s, ip); sendPage(res, 410, gonePage(), true); return; }
  const key = newWidgetKey();
  let script: string;
  try {
    script = phoneScript({ origin: `https://${host}`, fixed: true, key, every: firstEvery(a), name: a.name, appKey: hash });
  } catch (e) {
    s.deps.log(`[widgets] the install page of ${hash} could not be built: ${(e as Error).message}`);
    sendPage(res, 410, gonePage(), true);
    return;
  }
  if (!setWidgetKey(s.deps.home(), hash, key, PHONE_SCRIPT_VERSION)) { sendPage(res, 410, gonePage(), true); return; }
  sendPage(res, 200, installPage(a, script), true);
}

// ─── Install page ───────────────────────────────────────────────────────────

function esc(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/** `fixedHost`: a door document of the App host (D19 Z2: `Referrer-Policy: strict-origin`). */
function sendPage(res: ServerResponse, status: number, page: { html: string; nonce: string }, fixedHost = false): void {
  res.writeHead(status, {
    ...SEC_HEADERS,
    ...(fixedHost ? { 'Referrer-Policy': 'strict-origin' } : {}),
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${page.nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'Content-Length': String(Buffer.byteLength(page.html)),
  });
  res.end(page.html);
}

const PAGE_STYLE = `body{font:16px -apple-system,system-ui,sans-serif;margin:0;padding:24px 20px 40px;background:#f5f5f7;color:#111}
@media(prefers-color-scheme:dark){body{background:#000;color:#f2f2f7}.card{background:#1c1c1e!important}textarea{background:#2c2c2e!important;color:#f2f2f7!important}}
h1{font-size:22px;margin:0 0 4px}p{margin:6px 0;color:#6e6e73}.card{background:#fff;border-radius:14px;padding:16px;margin-top:16px}
ol{margin:8px 0 0;padding-left:20px}li{margin:8px 0}button{width:100%;font:600 17px -apple-system,system-ui;padding:14px;border:0;border-radius:12px;background:#6d4aff;color:#fff;margin-top:12px}
textarea{width:100%;box-sizing:border-box;height:120px;font:12px ui-monospace,Menlo,monospace;border:1px solid #d2d2d7;border-radius:10px;padding:8px;margin-top:12px;background:#fafafa}
h2{font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:#6e6e73;margin:0 0 8px;font-weight:600}
.ws{list-style:none;margin:0;padding:0}.w{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid rgba(128,128,128,.2)}.w:first-child{border-top:0}
.ic{width:32px;height:32px;border-radius:8px;background:rgba(109,74,255,.12);color:#6d4aff;display:flex;align-items:center;justify-content:center;font-weight:700;flex:none}
.t{flex:1;min-width:0;display:flex;flex-direction:column}.t small{color:#6e6e73;font-size:13px}
code{font:600 14px ui-monospace,Menlo,monospace;background:rgba(128,128,128,.14);padding:4px 8px;border-radius:6px}
.cp{width:auto;margin:0;padding:6px 0 6px 4px;background:none;color:#6d4aff;font-size:16px}`;

const SIZE_TR: Record<WidgetSize, string> = { small: 'küçük', medium: 'orta', large: 'büyük' };

/**
 * The one-time page (drawing install-page.png): the script once, then one row per servable widget
 * with its id (the Parameter) and a copy button, then the home-screen steps. Every id and title is
 * HTML-escaped; the page's only script is the nonce one (G7).
 */
function installPage(a: AppWidgets, script: string): { html: string; nonce: string } {
  const nonce = randomBytes(16).toString('base64');
  const name = a.name;
  const scriptName = phoneScriptName(name);
  const list = a.widgets.filter((w) => w.state === 'on');
  const many = list.length > 1;
  const rows = list.map((w) => `<li class="w"><span class="ic">${esc(Array.from(w.decl.title)[0] ?? '·')}</span><span class="t"><b>${esc(w.decl.title)}</b><small>${esc(w.decl.sizes.map((z) => SIZE_TR[z]).join(', '))}</small></span><code>${esc(w.decl.id)}</code><button class="cp" type="button" data-id="${esc(w.decl.id)}">Kopyala</button></li>`).join('');
  const html = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(scriptName)}</title><style>${PAGE_STYLE}</style></head><body>
<h1>${esc(name)} ${many ? "widget'ları" : "widget'ı"}</h1><p>Bu sayfa bir kez açılır. Betik bu telefona özel anahtarı taşır; kimseyle paylaşma.</p>
<div class="card"><h2>1 · Betik (bir kez)</h2><button id="copy" type="button">Betiği kopyala</button>
<textarea id="code" readonly aria-label="Betik">${esc(script)}</textarea>
<p>Scriptable'da <b>+</b>, yapıştır, adı <b>${esc(scriptName)}</b>, <b>Bitti</b>.</p></div>
<div class="card"><h2>2 · Widget'lar (her biri için Parameter)</h2><ul class="ws">${rows}</ul></div>
<div class="card"><h2>3 · Ana ekrana ekle</h2><ol>
<li>Ana ekranda boş yere uzun bas, <b>+</b>, <b>Scriptable</b>, boyutu seç, <b>Widget Ekle</b>.</li>
<li>Widget'a uzun bas, <b>Widget'ı Düzenle</b>.</li>
<li>Script: <b>${esc(scriptName)}</b>, Parameter: yukarıdaki addan biri${list[0] ? `, ör. <b>${esc(list[0].decl.id)}</b>` : ''}.${many ? '' : ' Boş bırakabilirsin.'}</li>
${many ? "<li>Başka widget için aynı betikle yeni bir Scriptable widget'ı ekle, Parameter'ı değiştir.</li>" : ''}
</ol></div>
<script nonce="${nonce}">async function cp(v,b){try{await navigator.clipboard.writeText(v)}catch(e){var t=document.getElementById('code');if(v===t.value){t.focus();t.select();document.execCommand('copy')}}b.textContent='Kopyalandı';}
document.getElementById('copy').addEventListener('click',function(){cp(document.getElementById('code').value,this)});
document.querySelectorAll('.cp').forEach(function(b){b.addEventListener('click',function(){cp(b.getAttribute('data-id'),b)})});</script>
</body></html>`;
  return { html, nonce };
}

function gonePage(): { html: string; nonce: string } {
  const nonce = randomBytes(16).toString('base64');
  return {
    nonce,
    html: `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bağlantı kullanıldı</title><style>${PAGE_STYLE}</style></head><body>
<h1>Bu bağlantı artık açılmaz</h1><p>Her QR bir kez ve 10 dakika içinde açılır. Mac'te App kartında <b>Telefon widget'ı</b>, sonra <b>Yeni QR</b>.</p></body></html>`,
  };
}

// ─── The owner's side (routes) ──────────────────────────────────────────────

/**
 * Mint a one-time install link for an App whose widget is on: on its permanent host when that is
 * live (W-ADDR), else on the quick address once it is up.
 */
export function mintInstallLink(hash: string): { url: string; expiresAt: string } | { error: string } {
  const s = st;
  if (!s?.running) return { error: 'not_running' };
  if (!onApps(s).has(hash)) return { error: 'widget_off' };
  const host = address?.liveHost(hash) ?? null;
  const tunnel = s.tunnel;
  if (!host && (!tunnel || s.addressState !== 'on')) return { error: 'address_not_ready' };
  for (const [k, t] of s.tickets) if (t.hash === hash || t.exp <= s.deps.now()) s.tickets.delete(k);
  const ticket = randomBytes(16).toString('hex');
  const exp = s.deps.now() + TICKET_TTL_MS;
  s.tickets.set(ticket, { hash, exp, via: host ? 'fixed' : 'quick' });
  const url = host ? `https://${host}/__widget/install?t=${ticket}` : `${tunnel!.url}/w/install/${ticket}`;
  return { url, expiresAt: new Date(exp).toISOString() };
}

/** A QR that falls back to the quick address waits at most this for it (W-ADDR). */
const QUICK_FALLBACK_MS = 8_000;

/**
 * The owner's "Yeni QR": the App's permanent host is brought up first (≤ 5 s, like "Telefonda aç");
 * when it does not answer, this QR falls back to the quick address.
 */
export async function mintInstallLinkReady(hash: string): Promise<{ url: string; expiresAt: string } | { error: string }> {
  const s = st;
  if (s?.running && address && !address.liveHost(hash) && onApps(s).has(hash)) {
    let host: string | null = null;
    try { host = await address.prepare(hash); } catch (e) { s.deps.log(`[widgets] the permanent host did not come up: ${(e as Error).message}`); }
    if (!host && !s.tunnel) {
      const up = ensureAddress(s);
      await Promise.race([up, new Promise((r) => { const t = setTimeout(r, QUICK_FALLBACK_MS); t.unref?.(); })]);
    }
  }
  return mintInstallLink(hash);
}

/**
 * A widget was just turned on (W-ADDR): the App host set hears it first and its permanent host is
 * waited for (≤ 5 s), so the pass that follows starts no quick tunnel when that host is live.
 */
export async function prepareWidgetAddress(hash: string): Promise<void> {
  const s = st;
  if (!s?.running || !address) return;
  const on = [...onApps(s).keys()];
  s.lastOn = [...on].sort().join(',');
  try {
    address.widgetsChanged(on);
    if (on.includes(hash)) await address.prepare(hash);
  } catch (e) { s.deps.log(`[widgets] the permanent host did not come up: ${(e as Error).message}`); }
}

/**
 * The App leaves this Mac (deleted, uninstalled): its widget and phone key go with it, so an App
 * registered again under the same name never starts with a widget the owner did not turn on.
 * Called FIRST in a removal, before its runtime stops and is forgotten: the entry goes, the hold
 * is released, and a refresh pass already reading it is waited for, so nothing here can start the
 * backend of an App going away.
 */
export async function forgetWidget(hash: string, home: string = homedir()): Promise<void> {
  try { setWidgetOff(st?.deps.home() ?? home, hash); } catch (e) { console.warn(`[widgets] forget ${hash}: ${(e as Error).message}`); }
  const s = st;
  if (!s?.running) return;
  await reconcile(s);
  while (s.ticking) await s.ticking;
}

export function widgetStatus(rec: AppRecord): WidgetStatus {
  const entry = readWidgetStore(st?.deps.home() ?? homedir())[rec.hash];
  const a = appWidgets(rec, entry);
  const on = !!entry?.on && !!a?.widgets.some((w) => w.state !== 'off');
  const rows: WidgetRowStatus[] = (a?.widgets ?? []).map((w) => {
    const k = keyOf(rec.hash, w.decl.id);
    const sum = w.state === 'on' ? st?.summaries.get(k) : undefined;
    return {
      id: w.decl.id, title: w.decl.title, sizes: [...w.decl.sizes], every: w.decl.every, state: w.state,
      lastAt: sum?.fetchedAt ?? null, error: sum?.error ?? null, warnings: w.state === 'on' ? st?.warnings.get(k) ?? [] : [], doc: sum?.doc ?? null,
    };
  });
  const first = rows.find((r) => r.state === 'on') ?? rows[0];
  const scriptV = on ? installedScriptV(entry) : null;
  const blocks = rows.some((r) => !!r.doc?.blocks?.length);
  return {
    declared: !!a,
    tool: a?.widgets[0]?.decl.tool ?? null,
    every: a?.widgets[0]?.decl.every ?? null,
    on,
    widgets: rows,
    scriptV,
    needsReinstall: scriptV === 1 && (rows.length > 1 || blocks),
    installed: on && !!entry?.keySha256,
    installPending: on && !!st && [...st.tickets.values()].some((t) => t.hash === rec.hash && t.exp > st!.deps.now()),
    address: addressOf(rec.hash, on),
    lastAt: first?.lastAt ?? null,
    error: first?.error ?? null,
    doc: first?.doc ?? null,
    stoppedByOwner: !!rec.stoppedByOwner,
  };
}

/** The address an App's widget is reached at now: its permanent host when live (not temporary), else the quick one. */
function addressOf(hash: string, on: boolean): WidgetStatus['address'] {
  const host = on && st ? address?.liveHost(hash) ?? null : null;
  if (host) return { state: 'on', url: `https://${host}`, temporary: false };
  return {
    state: on && st ? st.addressState : 'off',
    url: on && st?.tunnel && st.addressState === 'on' ? st.tunnel.url : null,
    temporary: true,
    ...(on && st?.addressError ? { error: st.addressError } : {}),
  };
}

/** Tests: the live state (null when stopped). */
export function widgetStateForTests(): State | null {
  return st;
}
