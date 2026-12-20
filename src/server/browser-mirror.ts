import WebSocket from 'ws';
import { POINTER_BINDING, POINTER_SCRIPT, readPointerPayload, type BrowserPointer } from './browser-pointer.js';

/**
 * The chat's live browser view: frames read from the session's headless Chrome over CDP and
 * pushed to the pane as `_meta` frames.
 *
 * The browser is the one `@playwright/mcp` launches for this session, made headless and given
 * a loopback CDP port by `src/lib/browser-override.ts`. This module is a SECOND CDP client
 * on that browser: it never navigates, clicks or types, it only watches. Playwright keeps
 * driving over its own pipe.
 *
 * ── When it looks ────────────────────────────────────────────────────────────────────────
 * Chrome does not exist until the agent's first browser tool call launches it, so the mirror
 * attaches when it SEES such a call on the stdout stream: an `assistant` frame carrying a
 * `tool_use` named `mcp__<server>__…`. That is a structured field the CLI writes, not the
 * model's prose and not a command string. It then polls `/json/version` until Chrome answers,
 * and stays attached until the browser goes away; the next browser call attaches again.
 *
 * ── Which page ───────────────────────────────────────────────────────────────────────────
 * Playwright's own "current tab" is invisible to another CDP client. The page shown is the one
 * that most recently appeared or navigated, which is what an agent opening or using a tab does.
 *
 * ── What it refuses ──────────────────────────────────────────────────────────────────────
 * The port was free when it was picked, not necessarily when Chrome came up, and a browser that
 * closed after its idle time leaves the port to whoever binds it next. Whatever answers there
 * must look like Chrome's DevTools endpoint on that same loopback port, AND, on every attach (the
 * first and each one after a close), `SystemInfo.getInfo` must return a command line carrying this
 * spawn's own `--dc-spawn=<marker>` (plan uye-kendi-tarayicisi G3 d, measured T17: the launch line
 * is readable there). Anything else and the mirror stays dark, so another identity's browser,
 * logged in somewhere, is never shown in this chat. It stays a watch-only client.
 */

/** Where a mirror's frames come from: a chat's own Playwright browser, or the Super panel's (C4). */
export type MirrorSource = 'chat' | 'panel';

/** Chrome's screencast metadata, for mapping a click on the picture back to page CSS pixels. */
export interface FrameMetadata { deviceWidth: number; deviceHeight: number; offsetTop: number; pageScaleFactor: number }

/** What the pane receives. `data` is a base64 JPEG. */
export type BrowserMetaFrame =
  | { subtype: 'browser_frame'; data: string; width: number; height: number; url: string; title: string; at: number; source?: MirrorSource; metadata?: FrameMetadata }
  | { subtype: 'browser_state'; state: 'closed'; source?: MirrorSource }
  /** Where the agent just clicked or typed on the shown page (a chat's browser only, browser-pointer.ts). */
  | ({ subtype: 'browser_pointer'; at: number } & BrowserPointer);

/**
 * The only CDP methods `command` sends (G6): input, navigation, the viewport, the screencast,
 * the download behaviour and the panel's own orderly close (`Browser.close`). Discovery (`Target.*`, `SystemInfo.getInfo`) stays internal.
 * Inspect (`browser-inspect.ts`) adds `Runtime.evaluate` and `Page.captureScreenshot`: the expression
 * is built server-side from the shared core and two integers, never from anything the owner typed.
 */
export const MIRROR_COMMANDS: ReadonlySet<string> = new Set([
  'Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText',
  'Page.navigate', 'Page.reload', 'Page.navigateToHistoryEntry', 'Page.getNavigationHistory',
  'Emulation.setDeviceMetricsOverride',
  'Page.startScreencast', 'Page.stopScreencast', 'Page.screencastFrameAck',
  'Browser.setDownloadBehavior', 'Browser.close',
  'Runtime.evaluate', 'Page.captureScreenshot',
]);
/** Browser-level methods: sent without a page session. */
const BROWSER_LEVEL: ReadonlySet<string> = new Set(['Browser.setDownloadBehavior', 'Browser.close']);

export interface BrowserMirror {
  /** Every parsed stdout object goes through here. Cheap for the frames that are not ours. */
  observe: (obj: Record<string, unknown>) => void;
  /** The latest frame again, for a socket that just adopted this session. */
  replay: () => void;
  dispose: () => void;
  /** Attach now, without waiting for a tool call (the panel browser, C4). True once watching. */
  attachNow: () => Promise<boolean>;
  /** One allowlisted CDP call on the shown page (browser-level ones without a session); null when refused or unanswered. */
  command: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  /** While the owner drives, frames go out every 66 ms instead of 160. */
  setFast: (on: boolean) => void;
  /**
   * Fluid mode (the owner's switch, never the agent's): frames every 33 ms, so a playing video
   * moves smoothly. In every mode a frame is acked to Chrome only when it goes out, so Chrome
   * encodes no picture that would be dropped, and with `frameAck` the whole line (Chrome, this
   * server, the window) carries one picture at a time.
   */
  setFluid: (on: boolean) => void;
  /** Paused: no screencast runs (nobody watches); resumed: it starts again on the shown page. */
  setPaused: (on: boolean) => void;
  /**
   * The picture's size and JPEG quality (the panel browser: its pane in DEVICE pixels, so a
   * Retina pane gets a 2x picture instead of a 1x one stretched to twice its size). A running
   * screencast restarts with it; null goes back to the default cap.
   */
  setCapture: (size: CaptureSize | null) => void;
  /**
   * The window took the last frame off its socket (a `frame_ack` from the pane). From its first
   * ack on, ONE frame is in flight at a time: the next goes out only once the last was taken (or
   * ACK_WAIT_MS passed), and the frames in between are replaced, never queued in the socket. A
   * window that never acks (an older build) keeps the timed pace.
   */
  frameAck: () => void;
  /** The shown page's address and title, or null. */
  shownPage: () => { url: string; title: string } | null;
  /** Every page (tab), in the order it was opened. */
  tabs: () => MirrorTab[];
  /** The shown tab's id, or null. */
  shownTab: () => string | null;
  /** Show this tab (its screencast runs; every other tab paints nothing to us). False when unknown. */
  selectTab: (id: string) => boolean;
  /** A new tab on `url` (already checked by the caller); it is shown once Chrome announces it. Its id, or null. */
  newTab: (url: string) => Promise<string | null>;
  /** Closes the tab's page in Chrome (not only our view of it). */
  closeTab: (id: string) => Promise<boolean>;
  /**
   * The browser import (plan chrome-cookie-aktar C3): set cookies browser-wide
   * (`Storage.setCookies`, no page session). NOT an owner op: outside `MIRROR_COMMANDS`, so no
   * panel route can send it; only on an attach that passed the `--dc-spawn` marker check.
   */
  importCookies: (cookies: ReadonlyArray<Record<string, unknown>>) => Promise<boolean>;
  /** Expire every cookie of `site` (the site or a host under it) in this browser; how many, or null. */
  expireSiteCookies: (site: string) => Promise<number | null>;
  /** The attached Chrome's `--user-data-dir`, read at the marker check; null before an attach. */
  userDataDir: () => string | null;
}

/** `--user-data-dir=<path>` from a Chrome command line (a path may hold spaces). */
export function userDataDirOf(commandLine: unknown): string | null {
  if (typeof commandLine !== 'string') return null;
  const at = commandLine.indexOf('--user-data-dir=');
  if (at < 0) return null;
  let rest = commandLine.slice(at + '--user-data-dir='.length);
  const next = rest.search(/\s--/);
  if (next >= 0) rest = rest.slice(0, next);
  const dir = rest.trim().replace(/^"|"$/g, '');
  return dir || null;
}

/** The host is the site or under it; a look-alike is not (`notstripe.com` is not `stripe.com`). */
function underSite(domain: string, site: string): boolean {
  const host = domain.replace(/^\./, '').toLowerCase();
  return host === site || host.endsWith(`.${site}`);
}

/**
 * The screencast picture's bounds in device pixels and its JPEG quality (0-100). `moving`: the
 * smaller bounds used while the page keeps painting (a video, an animation), see MOTION_AFTER_MS.
 */
export interface CaptureSize { width: number; height: number; quality: number; moving?: { width: number; height: number } }

/** One page of the browser, as a tab. */
export interface MirrorTab { id: string; url: string; title: string }

export interface BrowserMirrorOptions {
  /** Stamped on every frame and state (C4). */
  source?: MirrorSource;
  port: number;
  /** The MCP server's name, so `mcp__<server>__` identifies its tool calls. */
  server: string;
  /** This spawn's `--dc-spawn` value (browser-override.ts). A browser without it stays dark. */
  marker: string;
  send: (frame: BrowserMetaFrame) => void;
  /**
   * Which page is shown. `activity` (a chat's browser, the default): the page that most recently
   * appeared or navigated, which is where the agent works. `owner` (the panel's tabs): a new page
   * is shown when it opens, and otherwise the tab the owner picked stays shown.
   */
  follow?: 'activity' | 'owner';
  /** The tab list or a tab's name changed. */
  onTabs?: () => void;
  /** Injected for tests. */
  fetchJson?: (url: string) => Promise<unknown>;
  connect?: (url: string) => CdpSocket;
  now?: () => number;
}

/** The slice of a WebSocket this module uses, so a test can stand one in. */
export interface CdpSocket {
  send: (data: string) => void;
  close: () => void;
  on: (event: 'open' | 'message' | 'close' | 'error', fn: (data?: unknown) => void) => void;
}

/** Chrome is launched by the first browser call; give it this long to answer. */
const ATTACH_WINDOW_MS = 30_000;
const POLL_MS = 400;
/** How long the marker check waits for `SystemInfo.getInfo` before it leaves the browser dark (G3 d). */
const INFO_TIMEOUT_MS = 5000;
/** At most this often to the pane (~6 fps). Frames in between are replaced, never queued. */
const MIN_FRAME_GAP_MS = 160;
const FAST_FRAME_GAP_MS = 66;
/** Fluid mode: about 30 frames a second, a video's own rate; 60 cost the window twice the pictures to decode for little gain (scripts/verify/panel-browser-fps.mjs). */
const FLUID_FRAME_GAP_MS = 33;
/** After the tab list changed, every tab's title is asked for once, this much later. */
const TABS_REFRESH_MS = 1200;
/** At most this many tabs are named to the pane. */
const MAX_TABS = 40;
/** How often the shown page's title and address are asked for while it paints. */
const INFO_GAP_MS = 600;
/** A shown page that navigated and painted nothing for this long gets its screencast restarted. */
const STALL_MS = 1500;
/** After the owner's own input through `command`, the page's reports are his for this long. */
const OWNER_QUIET_MS = 1500;
/** At most one cursor report this often, whatever the page does (~20 a second). */
const POINTER_GAP_MS = 50;
/**
 * A frame the window has not taken yet holds the next one this long at most, so a lost ack (a
 * socket that reconnected, a view that went away) costs one slow picture, never a frozen view.
 */
const ACK_WAIT_MS = 1000;
/**
 * A page that has painted without a pause (no gap over MOTION_GAP_MS) for this long is MOVING:
 * its picture drops to the capture's `moving` bounds. Measured (panel-browser-fps.mjs, a page
 * repainting every frame, 560x700 pane): a 2x picture took Chrome from ~25% to ~62% of a core,
 * a 2x surface captured at 1x stayed at ~25%: the cost is the big picture's encode, not the
 * drawing. So a still page (what he reads) is 2x and sharp, a moving one costs what it did.
 */
const MOTION_AFTER_MS = 2000;
const MOTION_GAP_MS = 400;
/**
 * No paint for this long: the page is still again and gets one sharp picture. Longer than
 * ACK_WAIT_MS, so a slow window holding a frame never reads as a page gone still.
 */
const STILL_AFTER_MS = 1100;
const SCREENCAST = { format: 'jpeg', quality: 60, maxWidth: 1280, maxHeight: 1280, everyNthFrame: 1 } as const;

/** True for an `assistant` frame that calls one of `server`'s tools. */
export function callsServerTool(obj: Record<string, unknown>, server: string): boolean {
  if (obj.type !== 'assistant') return false;
  const content = (obj.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return false;
  const prefix = `mcp__${server}__`;
  return content.some((block) => {
    const b = block as { type?: unknown; name?: unknown } | null;
    return !!b && b.type === 'tool_use' && typeof b.name === 'string' && b.name.startsWith(prefix);
  });
}

/**
 * The browser-level DevTools URL from a `/json/version` answer, or null when the answer is
 * not Chrome's on this exact port.
 */
export function devtoolsUrlFrom(body: unknown, port: number): string | null {
  const url = (body as { webSocketDebuggerUrl?: unknown } | null)?.webSocketDebuggerUrl;
  if (typeof url !== 'string') return null;
  const ok = new RegExp(`^ws://(127\\.0\\.0\\.1|localhost):${port}/devtools/browser/[A-Za-z0-9-]+$`).test(url);
  return ok ? url : null;
}

/** True when a Chrome command line carries exactly this spawn's marker switch. */
export function carriesMarker(commandLine: unknown, marker: string): boolean {
  if (typeof commandLine !== 'string' || !/^[A-Za-z0-9]{8,64}$/.test(marker)) return false;
  return commandLine.split(/\s+/).some((part) => part === `--dc-spawn=${marker}` || part === `"--dc-spawn=${marker}"`);
}

async function defaultFetchJson(url: string): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1500);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    return res.ok ? await res.json() : null;
  } finally {
    clearTimeout(timer);
  }
}

function defaultConnect(url: string): CdpSocket {
  const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
  return {
    send: (data) => { if (ws.readyState === ws.OPEN) ws.send(data); },
    close: () => { try { ws.close(); } catch { /* gone */ } },
    on: (event, fn) => { ws.on(event, (d: unknown) => fn(d)); },
  };
}

interface PageInfo { targetId: string; url: string; title: string }

export function createBrowserMirror(opts: BrowserMirrorOptions): BrowserMirror {
  const fetchJson = opts.fetchJson ?? defaultFetchJson;
  const connect = opts.connect ?? defaultConnect;
  const now = opts.now ?? Date.now;

  let disposed = false;
  let attaching = false;
  let socket: CdpSocket | null = null;
  /** The attached Chrome's command line, kept once the marker check passed. */
  let commandLine: string | null = null;
  let nextId = 1;
  const pages = new Map<string, PageInfo>();
  /** Most recent last. The page shown is the tail. */
  let order: string[] = [];
  let shown: { targetId: string; sessionId: string } | null = null;
  const pending = new Map<number, (result: Record<string, unknown> | null) => void>();

  let latest: Extract<BrowserMetaFrame, { subtype: 'browser_frame' }> | null = null;
  let lastSentAt = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let unsent = false;
  /** The window acks frames (it said so once): one frame in flight at a time (frameAck). */
  let paced = false;
  /** A frame went out and the window has not said it took it. */
  let inFlight = false;
  let infoTimer: ReturnType<typeof setTimeout> | null = null;
  let lastInfoAt = 0;
  /** Bumped by every announcement Chrome makes, so an answer asked for before it is dropped. */
  let infoVersion = 0;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFrameAt = 0;
  let fast = false;
  let fluid = false;
  const frameGap = (): number => (fluid ? FLUID_FRAME_GAP_MS : fast ? FAST_FRAME_GAP_MS : MIN_FRAME_GAP_MS);
  let paused = false;
  /** The picture's size in device pixels (setCapture); null = the chat browser's default cap. */
  let capture: CaptureSize | null = null;
  /** The shown page keeps painting: the picture is at the capture's `moving` bounds. */
  let moving = false;
  let paintRunSince = 0;
  let lastPaintAt = 0;
  let stillTimer: ReturnType<typeof setTimeout> | null = null;
  const screencast = (): Record<string, unknown> => {
    if (!capture) return { ...SCREENCAST };
    const box = moving && capture.moving ? capture.moving : capture;
    return { ...SCREENCAST, maxWidth: box.width, maxHeight: box.height, quality: capture.quality };
  };
  /** The shown page's screencast again, at today's bounds. */
  const restartScreencast = (): void => {
    if (!shown || !socket || paused) return;
    const { sessionId } = shown;
    ackAll();
    void call('Page.stopScreencast', {}, sessionId).then(() => { if (shown?.sessionId === sessionId && !paused) void call('Page.startScreencast', screencast(), sessionId); });
  };
  const clearMotion = (): void => {
    moving = false;
    paintRunSince = 0;
    lastPaintAt = 0;
    if (stillTimer) { clearTimeout(stillTimer); stillTimer = null; }
  };
  /** A frame of the shown page arrived: moving after a long run of paints, still after a pause. */
  const notePaint = (): void => {
    if (!capture?.moving) return;
    const t = now();
    if (t - lastPaintAt > MOTION_GAP_MS) paintRunSince = t;
    lastPaintAt = t;
    if (!moving && t - paintRunSince >= MOTION_AFTER_MS) { moving = true; restartScreencast(); }
    if (!moving) return;
    if (stillTimer) clearTimeout(stillTimer);
    stillTimer = setTimeout(() => {
      stillTimer = null;
      if (!moving) return;
      clearMotion();
      restartScreencast();
    }, STILL_AFTER_MS);
  };
  const source = opts.source;
  const follow = opts.follow ?? 'activity';
  /** A chat's browser, which only the agent drives: the agent cursor listens on it (never the panel's). */
  const agentDriven = source !== 'panel' && follow === 'activity';
  /** When the owner last drove this browser through `command` (his Browser tab): his own clicks
   *  and keys are trusted events too, and must never be drawn as the agent's cursor. */
  let ownerInputAt = -Infinity;
  /** When the last cursor report of each kind went out: a page can call the binding itself, so the pace is held here. */
  const pointerSentAt: Record<'click' | 'type', number> = { click: -Infinity, type: -Infinity };
  /** Frames of the shown page not acked yet: acked when a frame goes out (every mode). */
  let unacked: Array<{ sessionId: string; ack: number }> = [];
  /** Every page id in the order it appeared (the tab strip's order). */
  let opened: string[] = [];
  let tabsTimer: ReturnType<typeof setTimeout> | null = null;
  const tabsChanged = (): void => { if (!disposed) opts.onTabs?.(); };

  const call = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown> | null> => {
    if (!socket) return Promise.resolve(null);
    const id = nextId++;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      socket!.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  };

  /** Chrome paints the next frame for us only once the last ones are acked. */
  const ackAll = (): void => {
    const due = unacked;
    unacked = [];
    for (const a of due) void call('Page.screencastFrameAck', { sessionId: a.ack }, a.sessionId);
  };

  const flush = (): void => {
    flushTimer = null;
    ackAll();
    if (!latest || !unsent || disposed) return;
    // The window has not taken the last frame: this one waits (and is replaced by newer ones)
    // until it does, so a busy window never has pictures piling up in its socket.
    const held = paced && inFlight ? lastSentAt + ACK_WAIT_MS - now() : 0;
    if (held > 0) { flushTimer = setTimeout(flush, held); return; }
    unsent = false;
    lastSentAt = now();
    inFlight = true;
    opts.send(latest);
  };

  const queueFrame = (): void => {
    unsent = true;
    if (flushTimer) return;
    const wait = Math.max(0, frameGap() - (now() - lastSentAt));
    if (wait === 0) flush();
    else flushTimer = setTimeout(flush, wait);
  };

  const showPage = async (targetId: string): Promise<void> => {
    if (!socket || shown?.targetId === targetId) return;
    const previous = shown;
    shown = null;
    ackAll();
    clearMotion();
    if (previous) {
      void call('Page.stopScreencast', {}, previous.sessionId);
      // The cursor's listener domains go quiet on the page left (its events would pile up).
      if (agentDriven) { void call('Runtime.disable', {}, previous.sessionId); void call('Page.disable', {}, previous.sessionId); }
    }
    const attached = await call('Target.attachToTarget', { targetId, flatten: true });
    const sessionId = typeof attached?.sessionId === 'string' ? attached.sessionId : null;
    if (!sessionId || !socket) return;
    // A newer page may have taken the slot while we waited for the attach.
    if (order[order.length - 1] !== targetId) return;
    // A tab the owner picks again was in the background: Chrome paints a hidden page no frames,
    // so the view kept the last tab's picture under the new address. It comes to the front
    // BEFORE the tab is announced, so the size the panel sets on it (onTabs) lands on a visible
    // page and the first frame has the panel's size, not the window's.
    if (follow === 'owner') {
      await call('Page.bringToFront', {}, sessionId);
      if (!socket || order[order.length - 1] !== targetId) return;
    }
    shown = { targetId, sessionId };
    tabsChanged();
    scheduleTabsRefresh();
    if (agentDriven) void watchPointer(sessionId);
    if (!paused) await call('Page.startScreencast', screencast(), sessionId);
  };

  /**
   * A chat's browser: the page tells where the agent clicks and types (browser-pointer.ts), for
   * the agent cursor on its card. Never on the panel's browser, where the owner's own clicks
   * would draw the agent's cursor. The binding outlives navigations; the script is added for
   * every new document and run once on the current one. Measured on Chrome (2026-11-28): the
   * script runs on a new document only with Page enabled, and the binding survives a navigation
   * and reports only with Runtime enabled, on this client's own session.
   */
  const watchPointer = async (sessionId: string): Promise<void> => {
    await call('Page.enable', {}, sessionId);
    await call('Runtime.enable', {}, sessionId);
    await call('Runtime.addBinding', { name: POINTER_BINDING }, sessionId);
    await call('Page.addScriptToEvaluateOnNewDocument', { source: POINTER_SCRIPT }, sessionId);
    if (shown?.sessionId === sessionId) void call('Runtime.evaluate', { expression: POINTER_SCRIPT }, sessionId);
  };

  /** Chrome names a non-shown tab only on navigation; its document title is asked for here. */
  const refreshTabs = async (): Promise<void> => {
    tabsTimer = null;
    if (!socket) return;
    const asked = infoVersion;
    const r = await call('Target.getTargets', {});
    if (asked !== infoVersion || !Array.isArray(r?.targetInfos)) return;
    let changed = false;
    for (const t of r.targetInfos as Array<{ targetId?: unknown; type?: unknown; url?: unknown; title?: unknown }>) {
      if (t.type !== 'page' || typeof t.targetId !== 'string' || typeof t.url !== 'string' || typeof t.title !== 'string') continue;
      const before = pages.get(t.targetId);
      if (!before || (before.url === t.url && before.title === t.title)) continue;
      pages.set(t.targetId, { targetId: t.targetId, url: t.url, title: t.title });
      changed = true;
    }
    if (changed) tabsChanged();
  };
  const scheduleTabsRefresh = (): void => {
    if (tabsTimer || !opts.onTabs) return;
    tabsTimer = setTimeout(() => { void refreshTabs(); }, TABS_REFRESH_MS);
    tabsTimer.unref?.();
  };

  /** A page's address or title changed: the shown frame is re-sent under its new name, since a
   *  still page paints no more frames that would carry it. */
  const rename = (targetId: string, url: string, title: string): void => {
    const before = pages.get(targetId);
    if (!before || (before.url === url && before.title === title)) return;
    pages.set(targetId, { targetId, url, title });
    tabsChanged();
    if (shown?.targetId === targetId && latest) {
      latest = { ...latest, url, title };
      queueFrame();
    }
  };

  /**
   * Chrome announces a page's address at navigation, when its title is still the address, and
   * announces a title set later by script, but NOT the `<title>` the document itself carries
   * (measured 2026-10-08: `targetInfoChanged` fires for `document.title = …`, never for the
   * parsed one). So while frames arrive the shown page's info is asked for directly, at most
   * once per INFO_GAP_MS, plus once after the last frame.
   */
  const refreshInfo = async (): Promise<void> => {
    infoTimer = null;
    const targetId = shown?.targetId;
    if (!targetId || !socket) return;
    lastInfoAt = now();
    const asked = infoVersion;
    const result = await call('Target.getTargetInfo', { targetId });
    // Chrome announced a navigation while we waited: this answer describes the page before it.
    if (asked !== infoVersion) return;
    const info = result?.targetInfo as { url?: unknown; title?: unknown } | undefined;
    if (info && typeof info.url === 'string' && typeof info.title === 'string') rename(targetId, info.url, info.title);
  };
  const scheduleInfoRefresh = (): void => {
    if (infoTimer) return;
    infoTimer = setTimeout(() => { void refreshInfo(); }, Math.max(INFO_GAP_MS - (now() - lastInfoAt), 250));
  };

  /**
   * A navigation that swaps the renderer process can end a screencast without a word: the
   * page paints, nothing arrives. If the shown page goes quiet right after it navigated, the
   * screencast is started again. Measured cost of a restart: one duplicate frame.
   */
  const watchForStall = (targetId: string): void => {
    if (stallTimer) clearTimeout(stallTimer);
    const navigatedAt = now();
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (!socket || shown?.targetId !== targetId || lastFrameAt >= navigatedAt) return;
      const { sessionId } = shown;
      ackAll();
      void call('Page.stopScreencast', {}, sessionId).then(() => { if (shown?.sessionId === sessionId && !paused) void call('Page.startScreencast', screencast(), sessionId); });
    }, STALL_MS);
  };

  const promote = (targetId: string): void => {
    order = [...order.filter((id) => id !== targetId), targetId];
    void showPage(targetId);
  };

  const forget = (targetId: string): void => {
    if (!pages.delete(targetId)) return;
    const at = opened.indexOf(targetId);
    opened = opened.filter((id) => id !== targetId);
    order = order.filter((id) => id !== targetId);
    if (shown?.targetId === targetId) {
      shown = null;
      ackAll();
      // A closed tab hands the view to its right-hand neighbour, else its left (a browser's way);
      // a chat's browser goes back to where the agent worked last.
      const next = follow === 'owner' ? opened[Math.min(at, opened.length - 1)] : order[order.length - 1];
      if (next) promote(next);
    }
    tabsChanged();
  };

  const reset = (announce: boolean): void => {
    const had = socket !== null;
    socket = null;
    commandLine = null;
    shown = null;
    pages.clear();
    order = [];
    opened = [];
    unacked = [];
    if (tabsTimer) { clearTimeout(tabsTimer); tabsTimer = null; }
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (infoTimer) { clearTimeout(infoTimer); infoTimer = null; }
    if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
    clearMotion();
    latest = null;
    unsent = false;
    inFlight = false;
    if (announce && had && !disposed) opts.send({ subtype: 'browser_state', state: 'closed', ...(source ? { source } : {}) });
  };

  const onMessage = (raw: unknown): void => {
    let msg: { id?: unknown; result?: unknown; method?: unknown; params?: unknown; sessionId?: unknown };
    try { msg = JSON.parse(String(raw)) as typeof msg; } catch { return; }
    if (typeof msg.id === 'number') {
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        resolve(msg.result && typeof msg.result === 'object' ? msg.result as Record<string, unknown> : null);
      }
      return;
    }
    const params = (msg.params ?? {}) as Record<string, unknown>;
    switch (msg.method) {
      case 'Target.targetCreated':
      case 'Target.targetInfoChanged': {
        const info = params.targetInfo as { targetId?: unknown; type?: unknown; url?: unknown; title?: unknown } | undefined;
        if (!info || info.type !== 'page' || typeof info.targetId !== 'string') return;
        const url = typeof info.url === 'string' ? info.url : '';
        const title = typeof info.title === 'string' ? info.title : '';
        infoVersion += 1;
        const before = pages.get(info.targetId);
        if (!before || before.url !== url) {
          pages.set(info.targetId, { targetId: info.targetId, url, title });
          if (!before) opened.push(info.targetId);
          // A new page, or a page that went somewhere, is where the agent is working now. The
          // panel's tabs follow the owner instead: only a new tab takes the view.
          if (follow === 'activity' || !before) promote(info.targetId);
          if (before && shown?.targetId === info.targetId) watchForStall(info.targetId);
          tabsChanged();
          scheduleTabsRefresh();
        } else {
          rename(info.targetId, url, title);
        }
        return;
      }
      case 'Runtime.bindingCalled': {
        if (!agentDriven || params.name !== POINTER_BINDING || !shown || msg.sessionId !== shown.sessionId) return;
        const t = now();
        if (t - ownerInputAt < OWNER_QUIET_MS) return;
        const p = readPointerPayload(params.payload);
        if (!p || disposed || t - pointerSentAt[p.kind] < POINTER_GAP_MS) return;
        pointerSentAt[p.kind] = t;
        opts.send({ subtype: 'browser_pointer', at: t, ...p });
        return;
      }
      case 'Target.targetDestroyed': {
        if (typeof params.targetId === 'string') forget(params.targetId);
        return;
      }
      case 'Page.screencastFrame': {
        const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : null;
        if (!sessionId) return;
        const mine = !!shown && shown.sessionId === sessionId;
        // A frame we will not show is acked at once; the shown page's waits for its turn to go
        // out, in every mode (Chrome paints the next only after an ack). Fluid acking each one at
        // once made Chrome encode ~60 a second for the 30 sent: twice the CPU for pictures
        // dropped (measured 2026-11-29, 61% vs 40% of a core at the same 30 a second shown).
        if (typeof params.sessionId === 'number') {
          if (mine && !paused && typeof params.data === 'string') unacked.push({ sessionId, ack: params.sessionId });
          else void call('Page.screencastFrameAck', { sessionId: params.sessionId }, sessionId);
        }
        if (!shown || !mine || typeof params.data !== 'string') return;
        lastFrameAt = now();
        notePaint();
        const meta = (params.metadata ?? {}) as { deviceWidth?: unknown; deviceHeight?: unknown; offsetTop?: unknown; pageScaleFactor?: unknown };
        const page = pages.get(shown.targetId);
        const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
        latest = {
          subtype: 'browser_frame',
          data: params.data,
          width: typeof meta.deviceWidth === 'number' ? Math.round(meta.deviceWidth) : 0,
          height: typeof meta.deviceHeight === 'number' ? Math.round(meta.deviceHeight) : 0,
          url: page?.url ?? '',
          title: page?.title ?? '',
          at: now(),
          ...(source ? { source } : {}),
          metadata: { deviceWidth: num(meta.deviceWidth, 0), deviceHeight: num(meta.deviceHeight, 0), offsetTop: num(meta.offsetTop, 0), pageScaleFactor: num(meta.pageScaleFactor, 1) },
        };
        queueFrame();
        scheduleInfoRefresh();
        return;
      }
      default:
    }
  };

  const attach = async (): Promise<void> => {
    if (attaching || socket || disposed) return;
    attaching = true;
    try {
      const deadline = now() + ATTACH_WINDOW_MS;
      let url: string | null = null;
      while (!disposed && now() < deadline) {
        try { url = devtoolsUrlFrom(await fetchJson(`http://127.0.0.1:${opts.port}/json/version`), opts.port); } catch { url = null; }
        if (url) break;
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
      if (!url || disposed) return;
      const sock = connect(url);
      const opened = await new Promise<boolean>((resolve) => {
        sock.on('open', () => resolve(true));
        sock.on('error', () => resolve(false));
        sock.on('close', () => resolve(false));
      });
      if (!opened || disposed) { sock.close(); return; }
      socket = sock;
      sock.on('message', onMessage);
      sock.on('close', () => { if (socket === sock) reset(true); });
      sock.on('error', () => { if (socket === sock) { sock.close(); reset(true); } });
      // Is this OUR browser? Asked before anything is watched, on every attach (G3 d).
      // A Chrome that never answers stays dark and frees the attach, so the next call retries.
      let infoTimeout: ReturnType<typeof setTimeout> | undefined;
      const info = await Promise.race([
        call('SystemInfo.getInfo'),
        new Promise<null>((r) => { infoTimeout = setTimeout(() => r(null), INFO_TIMEOUT_MS); infoTimeout.unref?.(); }),
      ]);
      clearTimeout(infoTimeout);
      if (socket !== sock) return;
      if (!carriesMarker(info?.commandLine, opts.marker)) {
        // Dark, silently: never a frame, never a "closed" (nothing was shown).
        socket = null;
        for (const resolve of pending.values()) resolve(null);
        pending.clear();
        sock.close();
        return;
      }
      commandLine = typeof info?.commandLine === 'string' ? info.commandLine : null;
      await call('Target.setDiscoverTargets', { discover: true });
    } finally {
      attaching = false;
    }
  };

  return {
    observe: (obj) => {
      if (disposed || socket || attaching) return;
      if (callsServerTool(obj, opts.server)) void attach();
    },
    replay: () => {
      if (latest && !disposed) opts.send(latest);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      const sock = socket;
      reset(false);
      sock?.close();
    },
    attachNow: async () => {
      if (disposed) return false;
      if (!socket) await attach();
      return socket !== null;
    },
    command: async (method, params = {}) => {
      if (!socket || !MIRROR_COMMANDS.has(method)) return null;
      if (method.startsWith('Input.')) ownerInputAt = now();
      if (BROWSER_LEVEL.has(method)) return call(method, params);
      if (!shown) return null;
      return call(method, params, shown.sessionId);
    },
    frameAck: () => {
      paced = true;
      inFlight = false;
      if (!unsent || disposed) return;
      // The held frame goes now, at the mode's pace.
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      queueFrame();
    },
    setFast: (on) => { fast = on; },
    setFluid: (on) => {
      fluid = on;
    },
    setPaused: (on) => {
      if (paused === on) return;
      paused = on;
      ackAll();
      clearMotion();
      if (!shown || !socket) return;
      const { sessionId } = shown;
      void call(on ? 'Page.stopScreencast' : 'Page.startScreencast', on ? {} : screencast(), sessionId);
    },
    setCapture: (size) => {
      const key = (c: CaptureSize | null): string => (c ? [c.width, c.height, c.quality, c.moving?.width ?? 0, c.moving?.height ?? 0].join(',') : '');
      if (key(size) === key(capture)) return;
      capture = size ? { ...size, ...(size.moving ? { moving: { ...size.moving } } : {}) } : null;
      clearMotion();
      restartScreencast();
    },
    shownPage: () => {
      const p = shown ? pages.get(shown.targetId) : undefined;
      return p ? { url: p.url, title: p.title } : null;
    },
    tabs: () => opened.slice(0, MAX_TABS).map((id) => {
      const p = pages.get(id)!;
      return { id, url: p.url, title: p.title };
    }),
    shownTab: () => shown?.targetId ?? null,
    selectTab: (id) => {
      if (!socket || !pages.has(id)) return false;
      promote(id);
      return true;
    },
    newTab: async (url) => {
      if (!socket) return null;
      const r = await call('Target.createTarget', { url });
      return typeof r?.targetId === 'string' ? r.targetId : null;
    },
    closeTab: async (id) => {
      if (!socket || !pages.has(id)) return false;
      const r = await call('Target.closeTarget', { targetId: id });
      return r?.success === true || r !== null;
    },
    importCookies: async (cookies) => {
      if (!socket || !commandLine || cookies.length === 0) return false;
      return (await call('Storage.setCookies', { cookies })) !== null;
    },
    expireSiteCookies: async (site) => {
      if (!socket || !commandLine) return null;
      const got = await call('Storage.getCookies', {});
      if (!got || !Array.isArray(got.cookies)) return null;
      const doomed = (got.cookies as Array<Record<string, unknown>>)
        .filter((c) => typeof c.domain === 'string' && typeof c.name === 'string' && underSite(c.domain, site))
        .map((c) => {
          const domain = c.domain as string;
          const path = typeof c.path === 'string' ? c.path : '/';
          const secure = c.secure === true;
          const base = { name: c.name, value: '', path, secure, httpOnly: c.httpOnly === true, expires: 1 };
          // A host-only cookie is matched by its url (a `domain` would make another cookie).
          return domain.startsWith('.') ? { ...base, domain } : { ...base, url: `${secure ? 'https' : 'http'}://${domain}${path}` };
        });
      if (doomed.length === 0) return 0;
      return (await call('Storage.setCookies', { cookies: doomed })) !== null ? doomed.length : null;
    },
    userDataDir: () => userDataDirOf(commandLine),
  };
}
