/**
 * `whiteboard export`'s camera: the board drawn by the app's OWN renderer and photographed,
 * section by section (owner, 2026-11-17: "Neden pixel pixel ve ayrıca boş duruyor" — the
 * in-process pixel renderer drew text in a bitmap font and could not draw what the app draws).
 *
 * How:
 *  1. The dashboard this CLI ships (`dist/dashboard`) is served on a one-off loopback port by the
 *     same request handler and router the app's server uses, pinned to this project, GET only.
 *  2. Headless Chromium (the binary `page-pdf.ts` finds: `DREAMCONTEXT_CHROMIUM`, Playwright's,
 *     an installed Chrome) opens `/?boardprint=<slug>`: the board in the same Excalidraw canvas
 *     and widget slot a read-only board uses in the app (dashboard BoardPrint.tsx), light theme,
 *     its fonts, its pictures, every widget with its content.
 *  3. Driven over `--remote-debugging-pipe` (Chrome DevTools Protocol on fds 3/4, no package,
 *     no port): for each shot the viewport is sized to the section, the page draws only that
 *     section's elements filling it, settles (fonts, widget fetches, pictures), and the shot is
 *     taken at 2x.
 *
 * No browser, no dashboard build, or a page that never comes up: {@link BoardShotError}, said
 * plainly. There is no silent fallback to the layout renderer.
 *
 * The browser reaches nothing but this loopback port (dead proxy, a resolver that resolves
 * nothing), with a throwaway profile that is always removed.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { BBox } from './ops.js';
import { withPngText } from './raster.js';
import { BOARD_SLUG_KEY, RENDER_KIND_KEY } from './render-mark.js';

/** Device pixels per CSS pixel in a shot: sharp text on a phone. */
export const SHOT_DPR = 2;
const PAGE_TIMEOUT_MS = 60_000;
const SHOW_TIMEOUT_MS = 45_000;

export class BoardShotError extends Error {}

export interface ShotPlan {
  /** The board rectangle the picture shows. */
  region: BBox;
  /** Only these elements are drawn (absent: everything in the region). */
  ids?: ReadonlySet<string> | null;
  /** Output width in pixels. */
  width: number;
}

export interface ShotResult {
  png: Buffer;
  width: number;
  height: number;
}

export interface BoardShots {
  shots: ShotResult[];
  /** Picture file ids the board names that the page could not load. */
  missingPictures: string[];
}

/** Output height for a plan: the region's shape at the plan's width. */
export function shotHeight(plan: Pick<ShotPlan, 'region' | 'width'>): number {
  return Math.max(1, Math.round((plan.region.h * plan.width) / Math.max(1, plan.region.w)));
}

// ─── Chrome DevTools Protocol over a pipe ──────────────────────────────────────────────

/** Splits the browser's NUL-terminated JSON messages, across chunk boundaries. */
export class PipeFramer {
  private buf = '';
  push(chunk: string): string[] {
    this.buf += chunk;
    const out: string[] = [];
    let i = this.buf.indexOf('\0');
    while (i >= 0) {
      out.push(this.buf.slice(0, i));
      this.buf = this.buf.slice(i + 1);
      i = this.buf.indexOf('\0');
    }
    return out;
  }
}

interface CdpReply { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: unknown; sessionId?: string }

class Cdp {
  private next = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private framer = new PipeFramer();
  private closed: Error | null = null;
  readonly events: CdpReply[] = [];
  /** Called for every event (auto-attached child sessions, design mode). */
  onEvent: ((msg: CdpReply) => void) | null = null;

  constructor(private readonly out: Writable, input: Readable) {
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      for (const raw of this.framer.push(chunk)) {
        let msg: CdpReply;
        try { msg = JSON.parse(raw) as CdpReply; } catch { continue; }
        if (typeof msg.id === 'number') {
          const p = this.pending.get(msg.id);
          if (!p) continue;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message ?? 'CDP error'));
          else p.resolve(msg.result);
        } else if (msg.method) {
          if (this.events.length < 200) this.events.push(msg);
          this.onEvent?.(msg);
        }
      }
    });
    input.on('close', () => this.fail(new Error('the browser closed')));
    out.on('error', (err: Error) => this.fail(err));
  }

  fail(err: Error): void {
    if (this.closed) return;
    this.closed = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 30_000): Promise<T> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(t); resolve(v as T); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
      this.out.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
    });
  }
}

/** The flags: headless, a throwaway profile, the CDP pipe, and no network but `port`. */
export function shotArgs(profileDir: string, port: number): string[] {
  return [
    '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps',
    '--mute-audio', '--hide-scrollbars', '--force-color-profile=srgb', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    `--user-data-dir=${profileDir}`,
    '--proxy-server=http://127.0.0.1:9', `--proxy-bypass-list=<-loopback>;127.0.0.1:${port}`, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--remote-debugging-pipe',
    'about:blank',
  ];
}

// ─── the one-off dashboard server ──────────────────────────────────────────────────────

/**
 * Why the one-off server refuses a request, or null to serve it: reads only (GET/HEAD), addressed
 * to this exact loopback port (a page another site rebinds to 127.0.0.1 sends its own Host), and
 * never naming a vault (the page reads the project this export pinned, no other).
 */
export function shotGateRefusal(req: Pick<import('node:http').IncomingMessage, 'method' | 'headers' | 'url'>, port: number): number | null {
  const m = (req.method ?? 'GET').toUpperCase();
  if (m !== 'GET' && m !== 'HEAD') return 405;
  if (req.headers.host !== `127.0.0.1:${port}`) return 403;
  if (req.headers['x-dreamcontext-vault'] !== undefined) return 403;
  try {
    if (new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.has('vault')) return 403;
  } catch { return 400; }
  return null;
}

type Handler = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void> | void;

async function serveDashboard(contextRoot: string): Promise<{ port: number; server: Server }> {
  const srv = await import('../../server/index.js');
  const dashboardDir = srv.getDashboardDir();
  if (!existsSync(join(dashboardDir, 'index.html'))) {
    throw new BoardShotError(`the dashboard build is missing (${dashboardDir}): whiteboard export draws the board with the app's own page. Reinstall dreamcontext, or in a source checkout run \`npm run build\`.`);
  }
  let port = 0;
  const inner: Handler = srv.makeRequestHandler({
    gate: (req, res) => {
      const refusal = shotGateRefusal(req, port);
      if (refusal === null) return true;
      res.writeHead(refusal).end();
      return false;
    },
    router: srv.buildRouter(),
    dashboardDir,
    contextRoot,
  });
  const server = createServer((req, res) => { void inner(req, res); });
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => done());
  });
  const a = server.address();
  if (!a || typeof a === 'string') { server.close(); throw new BoardShotError('could not open a loopback port for the board page'); }
  port = a.port;
  return { port, server };
}

// ─── the shots ─────────────────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface ShootOptions {
  contextRoot: string;
  slug: string;
  plans: readonly ShotPlan[];
  /** The browser binary; absent = `findChromium()`. */
  chromium?: string | null;
  /** Called after each shot (progress). */
  onShot?: (i: number, total: number) => void;
  /**
   * Emulate `prefers-reduced-motion: reduce` on the page and on every frame the browser runs out
   * of process (design mode, D20): a picture shows a state's end, never a mid-transition frame.
   */
  reducedMotion?: boolean;
  /** Write the board's slug into each picture (`BOARD_SLUG_KEY`): a picture OF the board (an
   *  export), never a design-mode screen drawn on it. */
  markBoard?: boolean;
}

export async function shootBoard(opts: ShootOptions): Promise<BoardShots> {
  const bin = opts.chromium !== undefined ? opts.chromium : (await import('../../server/telegram/page-pdf.js')).findChromium();
  if (!bin) {
    throw new BoardShotError('whiteboard export draws the board in a browser and found none: install Google Chrome (or Chromium), or point DREAMCONTEXT_CHROMIUM at one. Nothing was exported.');
  }
  const { port, server } = await serveDashboard(opts.contextRoot);
  const profile = mkdtempSync(join(tmpdir(), 'dc-board-shot-'));
  let child: ChildProcess | null = null;
  let cdp: Cdp | null = null;
  try {
    child = spawn(bin, shotArgs(profile, port), { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (s: string) => { if (stderr.length < 4000) stderr += s; });
    const spawned = child;
    const startFail = new Promise<never>((_, reject) => {
      spawned.once('error', (err) => reject(new BoardShotError(`the browser did not start (${bin}): ${err.message}`)));
      spawned.once('exit', (code) => reject(new BoardShotError(`the browser exited (${code}) before the board was drawn${stderr ? `: ${stderr.trim().split('\n').slice(-3).join(' | ')}` : ''}`)));
    });
    startFail.catch(() => { /* observed through the race below */ });
    const toBrowser = child.stdio[3] as Writable;
    const fromBrowser = child.stdio[4] as Readable;
    cdp = new Cdp(toBrowser, fromBrowser);
    const c = cdp;
    const run = async (): Promise<BoardShots> => {
      const { targetId } = await c.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await c.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
      await c.send('Page.enable', {}, sessionId);
      await c.send('Runtime.enable', {}, sessionId);
      if (opts.reducedMotion) await emulateReducedMotion(c, sessionId);
      const metrics = (w: number, h: number) => c.send('Emulation.setDeviceMetricsOverride', {
        width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)), deviceScaleFactor: SHOT_DPR, mobile: false,
      }, sessionId);
      const evaluate = async <T>(expression: string, timeoutMs = 10_000): Promise<T> => {
        const r = await c.send<{ result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
          'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId, timeoutMs,
        );
        if (r.exceptionDetails) throw new BoardShotError(`the board page failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'error'}`);
        return r.result?.value as T;
      };
      await metrics(1170 / SHOT_DPR, 1200);
      await c.send('Page.navigate', { url: `http://127.0.0.1:${port}/?boardprint=${encodeURIComponent(opts.slug)}` }, sessionId);
      const deadline = Date.now() + PAGE_TIMEOUT_MS;
      let state: { state?: string; error?: string; missing?: string[] } | null = null;
      while (Date.now() < deadline) {
        state = await evaluate<{ state?: string; error?: string; missing?: string[] } | null>(
          'window.__dcBoardPrint ? { state: window.__dcBoardPrint.state, error: window.__dcBoardPrint.error, missing: window.__dcBoardPrint.missingPictures } : null',
        ).catch(() => null);
        if (state?.state === 'ready' || state?.state === 'error') break;
        await sleep(150);
      }
      if (state?.state !== 'ready') {
        const why = state?.state === 'error' ? state.error : 'it did not finish loading in time';
        throw new BoardShotError(`the board page could not draw '${opts.slug}': ${why ?? 'unknown'}`);
      }
      const shots: ShotResult[] = [];
      for (const [i, plan] of opts.plans.entries()) {
        const width = Math.max(1, Math.round(plan.width));
        const height = shotHeight({ region: plan.region, width });
        await metrics(width / SHOT_DPR, height / SHOT_DPR);
        const arg = JSON.stringify({ region: plan.region, ids: plan.ids ? [...plan.ids] : null });
        const shown = await evaluate<{ ok: boolean; error?: string }>(
          `(() => { const a = ${arg}; return window.__dcBoardPrint.show(a.region, a.ids); })()`, SHOW_TIMEOUT_MS,
        );
        if (!shown?.ok) throw new BoardShotError(`the board page could not draw section ${i + 1}: ${shown?.error ?? 'unknown'}`);
        const shot = await c.send<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true }, sessionId, SHOW_TIMEOUT_MS);
        const png = withPngText(Buffer.from(shot.data, 'base64'), { [RENDER_KIND_KEY]: 'export', ...(opts.markBoard ? { [BOARD_SLUG_KEY]: opts.slug } : {}) });
        shots.push({ png, width, height });
        opts.onShot?.(i + 1, opts.plans.length);
      }
      return { shots, missingPictures: state.missing ?? [] };
    };
    return await Promise.race([run(), startFail]);
  } finally {
    try { await cdp?.send('Browser.close', {}, undefined, 2000); } catch { /* already gone */ }
    cdp?.fail(new Error('closed'));
    if (child && child.exitCode === null) {
      const c = child;
      await Promise.race([new Promise<void>((r) => c.once('exit', () => r())), sleep(2000)]);
      if (c.exitCode === null) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
    }
    server.closeAllConnections?.();
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
}


// ─── design mode (D20, C10) ─────────────────────────────────────────────────────────────

const REDUCED_MOTION = { media: '', features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] };

/**
 * `prefers-reduced-motion: reduce` on a page session and, through auto-attach (flattened child
 * sessions), on every out-of-process frame it opens: a sandboxed srcdoc frame may run in its own
 * process, and an emulation set on the page does not reach it.
 */
async function emulateReducedMotion(c: Cdp, sessionId: string): Promise<void> {
  await c.send('Emulation.setEmulatedMedia', REDUCED_MOTION, sessionId);
  const prev = c.onEvent;
  c.onEvent = (msg) => {
    prev?.(msg);
    if (msg.method !== 'Target.attachedToTarget') return;
    const child = (msg.params as { sessionId?: string } | undefined)?.sessionId;
    if (!child) return;
    void c.send('Emulation.setEmulatedMedia', REDUCED_MOTION, child).catch(() => { /* frame gone */ });
    void c.send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => { /* not paused */ });
  };
  await c.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => { /* older browser: page-level emulation only */ });
}

export interface PickResult {
  /** The `data-dc-path` chain of the innermost `[data-dc-use]` under the point, outermost first. */
  path: string[];
  /** `master/variant` labels along the same chain. */
  uses: string[];
  /** D16: each wrapper's `data-dc-lib` along the same chain ('' when the master is the board's own). Unchecked page text. */
  libs?: string[];
  /** A crop around the point, with a marker, PNG. */
  crop: Buffer;
}

/**
 * One headless browser on `about:blank` with no network (the design card's own document goes in
 * by setDocumentContent), handed to `fn` with its page session; always closed and cleaned up.
 */
async function withBlankPage<T>(what: string, chromium: string | null | undefined, fn: (c: Cdp, sessionId: string) => Promise<T>): Promise<T> {
  const bin = chromium !== undefined ? chromium : (await import('../../server/telegram/page-pdf.js')).findChromium();
  if (!bin) throw new BoardShotError(`${what} draws the card in a browser and found none: install Google Chrome (or Chromium), or point DREAMCONTEXT_CHROMIUM at one.`);
  const profile = mkdtempSync(join(tmpdir(), 'dc-design-page-'));
  let child: ChildProcess | null = null;
  let cdp: Cdp | null = null;
  try {
    child = spawn(bin, shotArgs(profile, 9), { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
    const spawned = child;
    const startFail = new Promise<never>((_, reject) => {
      spawned.once('error', (err) => reject(new BoardShotError(`the browser did not start (${bin}): ${err.message}`)));
      spawned.once('exit', (code) => reject(new BoardShotError(`the browser exited (${code}) before the card was drawn`)));
    });
    startFail.catch(() => { /* observed through the race below */ });
    cdp = new Cdp(child.stdio[3] as Writable, child.stdio[4] as Readable);
    const c = cdp;
    const run = async (): Promise<T> => {
      const { targetId } = await c.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await c.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
      await c.send('Page.enable', {}, sessionId);
      await c.send('Runtime.enable', {}, sessionId);
      await c.send('Emulation.setEmulatedMedia', REDUCED_MOTION, sessionId);
      return fn(c, sessionId);
    };
    return await Promise.race([run(), startFail]);
  } finally {
    try { await cdp?.send('Browser.close', {}, undefined, 2000); } catch { /* already gone */ }
    cdp?.fail(new Error('closed'));
    if (child && child.exitCode === null) {
      const ch = child;
      await Promise.race([new Promise<void>((r) => ch.once('exit', () => r())), sleep(2000)]);
      if (ch.exitCode === null) { try { ch.kill('SIGKILL'); } catch { /* gone */ } }
    }
    rmSync(profile, { recursive: true, force: true });
  }
}

async function setPage(c: Cdp, sessionId: string, html: string, w: number, h: number, dpr: number): Promise<void> {
  await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: false }, sessionId);
  const { frameTree } = await c.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree', {}, sessionId);
  await c.send('Page.setDocumentContent', { frameId: frameTree.frame.id, html }, sessionId);
}

/**
 * `design pick` (C10): a design page drawn alone in a headless page at its layout size, the
 * element under a point in its own layout px, and a marked crop around it. The page is the
 * design card's own document (no app, no server, no network: `about:blank` + setDocumentContent),
 * so the point maps 1:1 and no frame boundary has to be crossed.
 */
export async function pickInDesignPage(opts: { html: string; width: number; height: number; x: number; y: number; chromium?: string | null }): Promise<PickResult> {
  return withBlankPage('design pick', opts.chromium, async (c, sessionId) => {
    const w = Math.max(1, Math.round(opts.width));
    const h = Math.max(1, Math.round(opts.height));
    await setPage(c, sessionId, opts.html, w, h, SHOT_DPR);
    await sleep(120);
    const pt = JSON.stringify({ x: opts.x, y: opts.y });
    const r = await c.send<{ result?: { value?: { path: string[]; uses: string[]; libs: string[] } } }>('Runtime.evaluate', {
      expression: `(() => { const p = ${pt}; const out = { path: [], uses: [], libs: [] };
        let el = document.elementFromPoint(p.x, p.y);
        while (el) { if (el.hasAttribute && el.hasAttribute('data-dc-use')) { out.path.unshift(el.getAttribute('data-dc-path') || ''); out.uses.unshift(el.getAttribute('data-dc-use') || ''); out.libs.unshift(el.getAttribute('data-dc-lib') || ''); } el = el.parentElement; }
        const m = document.createElement('div'); m.setAttribute('style', 'position:fixed;left:' + (p.x - 14) + 'px;top:' + (p.y - 14) + 'px;width:28px;height:28px;border-radius:50%;border:3px solid #e11d48;box-shadow:0 0 0 3px #fff;pointer-events:none;z-index:2147483647');
        document.body.appendChild(m); return out; })()`,
      returnByValue: true,
    }, sessionId);
    const found = r.result?.value ?? { path: [], uses: [], libs: [] };
    const cw = Math.min(w, 520);
    const ch = Math.min(h, 360);
    const cx = Math.max(0, Math.min(w - cw, opts.x - cw / 2));
    const cy = Math.max(0, Math.min(h - ch, opts.y - ch / 2));
    const shot = await c.send<{ data: string }>('Page.captureScreenshot', { format: 'png', clip: { x: cx, y: cy, width: cw, height: ch, scale: 1 } }, sessionId);
    return { path: found.path, uses: found.uses, libs: Array.isArray(found.libs) ? found.libs : [], crop: Buffer.from(shot.data, 'base64') };
  });
}

/**
 * How much taller than the viewport a design page's content is, in layout px (0 = it fits).
 * The largest of: the document's own overflow; any vertical scroll area's hidden content
 * (`auto`/`scroll` always, `hidden`/`clip` when the area is at least a quarter of the frame, so a
 * clipped avatar or a one-line ellipsis never counts); and in-flow content running under a
 * fixed or absolute bottom bar (a bar = out of flow, at least half the frame wide, touching the
 * frame's bottom edge in its lower half), so the last item never sits under it.
 */
export const MEASURE_OVERFLOW_JS = `(() => {
  const H = window.innerHeight, W = window.innerWidth;
  let need = Math.max(0, document.documentElement.scrollHeight - H, document.body ? document.body.scrollHeight - H : 0);
  const all = Array.from(document.querySelectorAll('body *'));
  const style = new Map();
  for (const el of all) style.set(el, getComputedStyle(el));
  const outOfFlow = (el) => { const p = style.get(el).position; return p === 'fixed' || p === 'absolute'; };
  for (const el of all) {
    const oy = style.get(el).overflowY;
    const scrolls = oy === 'auto' || oy === 'scroll' || ((oy === 'hidden' || oy === 'clip') && el.clientHeight >= H * 0.25);
    if (scrolls && el.scrollHeight > el.clientHeight + 1) need = Math.max(need, el.scrollHeight - el.clientHeight);
  }
  const bars = all.filter((el) => {
    if (!outOfFlow(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= W * 0.5 && r.bottom >= H - 2 && r.top >= H * 0.5 && r.height > 0 && r.height < H * 0.5;
  });
  if (bars.length) {
    const barTop = Math.min(...bars.map((b) => b.getBoundingClientRect().top));
    let bottom = 0;
    for (const el of all) {
      if (bars.some((b) => b === el || b.contains(el) || el.contains(b))) continue;
      let p = el, free = true;
      while (p && p !== document.body) { if (outOfFlow(p)) { free = false; break; } p = p.parentElement; }
      if (!free) continue;
      const r = el.getBoundingClientRect();
      if (r.height <= 0 || r.width <= 0 || r.height >= H * 0.9) continue;
      bottom = Math.max(bottom, r.bottom);
    }
    if (bottom > barTop + 1) need = Math.max(need, bottom - barTop);
  }
  return Math.ceil(need);
})()`;

/** One page to draw as a small cover: its whole document, its layout size, the width the picture is. */
export interface CoverRequest { html: string; width: number; height: number; outWidth: number }

/**
 * Studio's screen covers (owner, 2026-12-09: covers were live pages, slow and fetched again and
 * again): every page drawn alone in ONE headless page, one after another, each as a small JPEG
 * `outWidth` px wide. A page that fails is null; the others still draw.
 */
export async function shootDesignCovers(pages: readonly CoverRequest[], opts: { chromium?: string | null; quality?: number; png?: boolean; onShot?: (i: number, jpeg: Buffer | null) => void } = {}): Promise<(Buffer | null)[]> {
  if (pages.length === 0) return [];
  return withBlankPage('drawing a screen cover', opts.chromium, async (c, sessionId) => {
    const out: (Buffer | null)[] = [];
    for (const p of pages) {
      try {
        const w = Math.max(1, Math.round(p.width));
        const h = Math.max(1, Math.round(p.height));
        await setPage(c, sessionId, p.html, w, h, 1);
        await c.send('Runtime.evaluate', { expression: 'document.fonts ? document.fonts.ready.then(() => 1) : 1', awaitPromise: true, returnByValue: true }, sessionId);
        await sleep(40);
        // A cover only shrinks; a picture that leaves the app (`png`) may be sharper than its layout.
        const scale = Math.min(opts.png ? 2 : 1, Math.max(0.05, p.outWidth / w));
        const shot = await c.send<{ data: string }>('Page.captureScreenshot', { ...(opts.png ? { format: 'png' } : { format: 'jpeg', quality: opts.quality ?? 78 }), clip: { x: 0, y: 0, width: w, height: h, scale } }, sessionId);
        out.push(Buffer.from(shot.data, 'base64'));
      } catch {
        out.push(null);
      }
      opts.onShot?.(out.length - 1, out[out.length - 1]);
    }
    return out;
  });
}

export interface MeasureRequest {
  /** The design card's whole document (`designDocument`). */
  html: string;
  /** The device size the master declares, layout px. */
  width: number;
  height: number;
}

export interface MeasureResult {
  /** The layout height the content needs: at least the device height, at most `max`. */
  height: number;
  /** True when the overflow follows the frame's own height (`100vh` + padding): not content, not grown. */
  viewportBound?: boolean;
}

/**
 * The content height of each design page (owner, 2026-12-06: a scrolling screen is ONE tall
 * frame). Each page is drawn alone at its device size; while it overflows, the frame grows by
 * the overflow and the page is measured again, so a layout that fills the frame (a flex column
 * with a scrolling middle and bars at both ends) settles with its bars at the tall frame's top
 * and bottom. An overflow that does not shrink when the frame grows is the frame's own height
 * showing through: the page keeps its device height.
 */
export async function measureDesignPages(pages: readonly MeasureRequest[], opts: { chromium?: string | null; max?: number } = {}): Promise<MeasureResult[]> {
  if (pages.length === 0) return [];
  const max = opts.max ?? 20000;
  return withBlankPage('measuring a screen\'s height', opts.chromium, async (c, sessionId) => {
    const evaluate = async (): Promise<number> => {
      const r = await c.send<{ result?: { value?: number }; exceptionDetails?: { text?: string } }>('Runtime.evaluate', {
        expression: `document.fonts ? document.fonts.ready.then(() => ${MEASURE_OVERFLOW_JS}) : ${MEASURE_OVERFLOW_JS}`, awaitPromise: true, returnByValue: true,
      }, sessionId);
      if (r.exceptionDetails) throw new BoardShotError(`measuring a screen failed: ${r.exceptionDetails.text ?? 'error'}`);
      return typeof r.result?.value === 'number' ? r.result.value : 0;
    };
    const out: MeasureResult[] = [];
    for (const p of pages) {
      const w = Math.max(1, Math.round(p.width));
      const device = Math.max(1, Math.round(p.height));
      let h = device;
      let prev = Infinity;
      let viewportBound = false;
      for (let i = 0; i < 8; i++) {
        await setPage(c, sessionId, p.html, w, h, 1);
        await sleep(60);
        const need = await evaluate();
        if (need <= 1) break;
        if (need >= prev - 1) {
          // Growing did not shrink the overflow: it tracks the frame, not the content.
          if (i === 1) { h = device; viewportBound = true; }
          break;
        }
        prev = need;
        h = Math.min(max, h + need);
        if (h >= max) break;
      }
      out.push({ height: Math.max(device, h), ...(viewportBound ? { viewportBound } : {}) });
    }
    return out;
  });
}
