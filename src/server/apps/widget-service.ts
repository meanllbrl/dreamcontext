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
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { markShareSocket } from '../phone-origin.js';
import { claimOwnedPort } from '../owned-ports.js';
import { listApps, type AppRecord } from '../../lib/apps/registry.js';
import { readManifest } from '../../lib/apps/manifest.js';
import { cutWidgetDoc, widgetErrorText, type WidgetDoc } from '../../lib/apps/widget/doc.js';
import { keyMatches, newWidgetKey, readWidgetStore, setWidgetKey, setWidgetOff, widgetsDir } from '../../lib/apps/widget/store.js';
import { phoneScript, phoneScriptName } from '../../lib/apps/widget/phone-script.js';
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

export interface WidgetDeps {
  home: () => string;
  apps: () => AppRecord[];
  runTool: (rec: AppRecord, tool: string) => Promise<ToolAnswer | ToolFailure>;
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

/** What the phone gets (≤ 4 KB doc, one-line error). */
export interface WidgetSummary {
  v: 1;
  app: { name: string };
  every: number;
  /** When the doc was last read from the App (ISO); null = never yet. */
  fetchedAt: string | null;
  doc: WidgetDoc | null;
  error?: { code: string; text: string };
}

export type AddressState = 'off' | 'starting' | 'on' | 'error';

export interface WidgetStatus {
  declared: boolean;
  tool: string | null;
  every: number | null;
  on: boolean;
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

/** Apps whose widget is on AND still declared (W-D3 input c), whether or not the service runs. */
export function widgetOnHashes(home: string, apps: readonly AppRecord[]): Set<string> {
  const store = readWidgetStore(home);
  const out = new Set<string>();
  for (const rec of apps) if (store[rec.hash]?.on && declOf(rec)) out.add(rec.hash);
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
  summaries: Map<string, WidgetSummary>;
  lastRun: Map<string, number>;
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

function realDeps(runTool: WidgetDeps['runTool'], hold: WidgetDeps['hold'], holder: WidgetDeps['holder']): WidgetDeps {
  return {
    home: () => homedir(),
    apps: () => listApps(homedir()),
    runTool,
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
    summaries: new Map(), lastRun: new Map(), holds: new Map(), quickUsed: false, lastOn: '', retryAt: 0, retryDelay: RETRY_FIRST_MS, tickets: new Map(), fails: new Map(), timer: null, ticking: null,
  };
}

/** The widget declaration of an App, or null. */
function declOf(rec: AppRecord): { tool: string; every: number; name: string } | null {
  const m = readManifest(rec.root);
  if (!m.ok || !m.manifest.widget) return null;
  return { tool: m.manifest.widget.tool, every: m.manifest.widget.every, name: m.manifest.name };
}

/** Apps whose widget is on AND still declared, by hash. */
function onApps(s: State): Map<string, { rec: AppRecord; tool: string; every: number; name: string }> {
  const store = readWidgetStore(s.deps.home());
  const out = new Map<string, { rec: AppRecord; tool: string; every: number; name: string }>();
  for (const rec of s.deps.apps()) {
    if (!store[rec.hash]?.on) continue;
    const d = declOf(rec);
    if (d) out.set(rec.hash, { rec, ...d });
  }
  return out;
}

// ─── Lifecycle ──────────────────────────────────────────────────────────────

/** Start with the server (index.ts). `runTool` and `hold` come from the apps route module. */
export function startWidgetService(o: { runTool: WidgetDeps['runTool']; hold: WidgetDeps['hold']; holder: WidgetDeps['holder'] } | { deps: WidgetDeps }): void {
  if (st?.running) return;
  st = fresh('deps' in o ? o.deps : realDeps(o.runTool, o.hold, o.holder));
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
  for (const hash of [...s.summaries.keys()]) if (!on.has(hash)) { s.summaries.delete(hash); s.lastRun.delete(hash); }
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

/** One pass: every on App that is due, sequentially. A pass already running is awaited, not doubled. */
async function tick(s: State, force?: string): Promise<void> {
  const asked = s.deps.now();
  if (s.ticking && !force) { await s.ticking; return; }
  // A forced read waits for every pass in flight; one that already read this App after the ask is enough.
  while (s.ticking) await s.ticking;
  if (force && (s.lastRun.get(force) ?? 0) >= asked && s.summaries.has(force)) return;
  const run = (async () => {
    const on = onApps(s);
    for (const [hash, a] of on) {
      if (!s.running) return;
      const last = s.lastRun.get(hash) ?? 0;
      if (hash !== force && last && s.deps.now() - last < a.every * 60_000) continue;
      s.lastRun.set(hash, s.deps.now());
      await refreshOne(s, hash, a);
    }
  })();
  s.ticking = run;
  try { await run; } finally { if (s.ticking === run) s.ticking = null; }
}

async function refreshOne(s: State, hash: string, a: { rec: AppRecord; tool: string; every: number; name: string }): Promise<void> {
  const prev = s.summaries.get(hash);
  const base = { v: 1 as const, app: { name: a.name }, every: a.every };
  if (a.rec.stoppedByOwner) {
    s.summaries.set(hash, { ...base, fetchedAt: prev?.fetchedAt ?? null, doc: null, error: { code: 'app_stopped', text: 'Durduruldu' } });
    return;
  }
  const keep = (code: string, text: string): void => {
    s.summaries.set(hash, { ...base, fetchedAt: prev?.fetchedAt ?? null, doc: prev?.doc ?? null, error: { code, text: widgetErrorText(text) } });
  };
  let out: ToolAnswer | ToolFailure;
  try { out = await s.deps.runTool(a.rec, a.tool); } catch (e) { out = { ok: false, code: 'tool_error', message: (e as Error).message }; }
  if (!out.ok) { keep(out.code, out.code === 'app_stopped' ? 'Durduruldu' : 'Okunamadı'); return; }
  if (out.status >= 400) { keep(`http_${out.status}`, 'Okunamadı'); return; }
  let raw: unknown;
  try { raw = JSON.parse(out.text); } catch { keep('widget_bad_shape:json', 'Okunamadı'); return; }
  const cut = cutWidgetDoc(raw);
  if (!cut.ok) { keep(cut.code, 'Okunamadı'); s.deps.log(`[widgets] ${a.rec.slug}: ${cut.code}`); return; }
  s.summaries.set(hash, { ...base, fetchedAt: new Date(s.deps.now()).toISOString(), doc: cut.doc });
}

/** Refresh one App now (the sheet's "Şimdi yenile", a toggle). */
export async function refreshWidgetNow(hash: string): Promise<void> {
  const s = st;
  if (!s?.running) return;
  await reconcile(s, true);
  await tick(s, hash);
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
  const summary = /^\/w\/([0-9a-f]{16})\.json$/.exec(path);
  if (summary) { answerSummary(s, summary[1], req, res, ip); return; }
  const install = /^\/w\/install\/([0-9a-f]{32})$/.exec(path);
  if (install) {
    const t = s.tickets.get(install[1]);
    if (t?.via === 'quick') s.tickets.delete(install[1]);
    const a = t && t.via === 'quick' && t.exp > s.deps.now() ? onApps(s).get(t.hash) : undefined;
    if (!t || !a) { failed(s, ip); sendPage(res, 404, gonePage()); return; }
    const key = newWidgetKey();
    if (!setWidgetKey(s.deps.home(), t.hash, key)) { sendPage(res, 404, gonePage()); return; }
    s.quickUsed = true;
    const script = phoneScript({ url: `${s.tunnel.url}/w/${t.hash}.json`, key, every: a.every, name: a.name, appKey: t.hash });
    sendPage(res, 200, installPage(a.name, script));
    return;
  }
  failed(s, ip);
  notFound(res);
}

function slowDown(res: ServerResponse): void {
  res.setHeader('Retry-After', String(FAIL_WINDOW_MS / 1000));
  send(res, 429, { error: 'slow_down' });
}

/** The keyed summary of one App: one identical 404 for an unknown key, an App or a widget that is off. */
function answerSummary(s: State, hash: string, req: IncomingMessage, res: ServerResponse, ip: string): void {
  const auth = String(req.headers.authorization ?? '');
  const key = /^Bearer ([A-Za-z0-9_-]{20,128})$/.exec(auth)?.[1] ?? '';
  const entry = readWidgetStore(s.deps.home())[hash];
  const a = key && keyMatches(entry, key) ? onApps(s).get(hash) : undefined;
  if (!a) { failed(s, ip); notFound(res); return; }
  const sum = s.summaries.get(hash) ?? { v: 1, app: { name: a.name }, every: a.every, fetchedAt: null, doc: null, error: { code: 'starting', text: 'Hazırlanıyor' } };
  if (!s.summaries.has(hash)) void tick(s, hash);
  send(res, 200, sum);
}

// ─── The rows on an App's permanent host (W-ROWS; the App host listener calls these) ──────

/**
 * `GET /__widget/summary.json` on THIS App's permanent host: the same key check, summary cache and
 * per-IP fail limiter as the quick address; JSON only, no cookie read or set.
 */
export async function widgetSummary(hash: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  req.resume();
  const s = st;
  const ip = ipOf(req);
  if (!s?.running || !ip) { notFound(res); return; }
  if (blocked(s, ip)) { slowDown(res); return; }
  answerSummary(s, hash, req, res, ip);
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
  if (!setWidgetKey(s.deps.home(), hash, key)) { sendPage(res, 410, gonePage(), true); return; }
  let script: string;
  try {
    script = phoneScript({ url: `https://${host}/__widget/summary.json`, key, every: a.every, name: a.name, appKey: hash });
  } catch (e) {
    s.deps.log(`[widgets] the install page of ${hash} could not be built: ${(e as Error).message}`);
    sendPage(res, 410, gonePage(), true);
    return;
  }
  sendPage(res, 200, installPage(a.name, script), true);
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
textarea{width:100%;box-sizing:border-box;height:120px;font:12px ui-monospace,Menlo,monospace;border:1px solid #d2d2d7;border-radius:10px;padding:8px;margin-top:12px;background:#fafafa}`;

function installPage(name: string, script: string): { html: string; nonce: string } {
  const nonce = randomBytes(16).toString('base64');
  const scriptName = phoneScriptName(name);
  const html = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(scriptName)}</title><style>${PAGE_STYLE}</style></head><body>
<h1>${esc(name)} widget'ı</h1><p>Bu sayfa bir kez açılır. Betik bu telefona özel anahtarı taşır; kimseyle paylaşma.</p>
<div class="card"><button id="copy" type="button">Betiği kopyala</button>
<textarea id="code" readonly aria-label="Betik">${esc(script)}</textarea></div>
<div class="card"><ol>
<li>Scriptable'ı aç, sağ üstte <b>+</b>.</li>
<li>Boş alana uzun bas, <b>Yapıştır</b>.</li>
<li>Üstteki adı <b>${esc(scriptName)}</b> yap, <b>Bitti</b>.</li>
<li>Ana ekranda boş yere uzun bas, sol üstte <b>+</b>, <b>Scriptable</b>, boyutu seç, <b>Widget Ekle</b>.</li>
<li>Widget'a uzun bas, <b>Widget'ı Düzenle</b>, Script: <b>${esc(scriptName)}</b>.</li>
</ol></div>
<script nonce="${nonce}">document.getElementById('copy').addEventListener('click',async function(){var t=document.getElementById('code');try{await navigator.clipboard.writeText(t.value)}catch(e){t.focus();t.select();document.execCommand('copy')}this.textContent='Kopyalandı';});</script>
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
  const d = declOf(rec);
  const entry = readWidgetStore(st?.deps.home() ?? homedir())[rec.hash];
  const on = !!entry?.on && !!d;
  const sum = st?.summaries.get(rec.hash);
  return {
    declared: !!d,
    tool: d?.tool ?? null,
    every: d?.every ?? null,
    on,
    installed: on && !!entry?.keySha256,
    installPending: on && !!st && [...st.tickets.values()].some((t) => t.hash === rec.hash && t.exp > st!.deps.now()),
    address: addressOf(rec.hash, on),
    lastAt: sum?.fetchedAt ?? null,
    error: sum?.error ?? null,
    doc: sum?.doc ?? null,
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
