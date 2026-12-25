import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { ensureProfile } from '../lib/browser-profiles.js';
import { panelAttachServer } from '../lib/browser-override.js';
import { validateSuperWebUrl } from '../lib/super/web-url.js';
import { systemChrome } from '../cli/commands/browser.js';
import { callsServerTool, createBrowserMirror, type BrowserMetaFrame, type BrowserMirror, type CaptureSize, type FrameMetadata } from './browser-mirror.js';
import { claimOwnedPort, ownedLoopbackPorts } from './owned-ports.js';
import { inspectOnPage } from './browser-inspect.js';
import { clipboardOnPage } from './browser-clipboard.js';

/**
 * The Super panel's browser (plan super-sag-panel C2, C3, C5, C17): ONE headless system Chrome
 * per project, started on first use (the owner typing an address in the panel's Browser tab, or
 * the main Super's first browser call through the lazy endpoint), mirrored into the tab with the
 * chat's frames code (`browser-mirror.ts`) and driven by the owner's input over CDP.
 *
 * ── Who reaches it ───────────────────────────────────────────────────────────────────────
 * Only the app's own window (the route checks `fromOwnerPage`, G1) and the main Super's
 * Playwright server (a per-spawn 256-bit token on a loopback listener, G4). Chrome's own
 * debugging port is loopback, claimed as owned (no web card can load it) and carries this
 * launch's `--dc-spawn` marker, which the mirror reads back before it shows anything (G3).
 * Named residual, accepted for member browsers already: a same-user process can attach to
 * Chrome's loopback port, and can read the token in the MCP server's argv.
 *
 * ── Which addresses ──────────────────────────────────────────────────────────────────────
 * `panelHref` binds what the OWNER types (G2), through the web card's one rule
 * (`validateSuperWebUrl`: owned ports and odd local spellings refused) with two widenings for a
 * real browser: a scheme-less address gets one, and an http page on a remote host is allowed.
 * Links, redirects and the Super's own navigations follow Chrome and Playwright's permissions.
 *
 * ── When it closes ───────────────────────────────────────────────────────────────────────
 * After IDLE_MS with nobody watching, no owner input, no endpoint hit and no Super browser call
 * (C17). The spike (2026-11-27, @playwright/mcp 0.0.86) measured that an attached Playwright
 * reconnects through the lazy endpoint after Chrome was closed under it, so the idle close runs
 * whether or not a Super is attached (mode `recovers`). Downloads are denied on every start and
 * again after each attach (the spike found no getter, so it is re-set).
 *
 * The owner closing the Browser tab (op `close`, owner 2026-11-27: "kapandığında kapansın") ends
 * Chrome at once, unless the Super is using it: a browser call in the last SUPER_BUSY_MS, or a
 * turn that called the browser and has not ended (capped at PANEL_IDLE_MS after its last call, a
 * turn that never reports its end). Then the close waits, so a job mid-flow is never cut.
 * Every close asks Chrome to shut down itself (CDP `Browser.close`): measured 2026-11-27, only
 * that writes a fresh cookie to the profile (SIGTERM to headless Chrome lost it 6 of 6 times), so
 * a login survives. A SIGKILL to its group follows only if it still runs KILL_GRACE_MS later, or
 * at once when there is no CDP socket to ask through.
 */

/** C17 mode, fixed by the C16 spike of 2026-11-27 (step 6 true). */
export const PANEL_IDLE_MODE = 'recovers' as const;
export const PANEL_IDLE_MS = 10 * 60 * 1000;
/** How long a shown Browser tab stays "watched" with no socket (a Super restarting in place). */
export const UNWATCH_GRACE_MS = 30_000;
/** A Super browser call this recent holds the owner's close back (the job may still need the page). */
export const SUPER_BUSY_MS = 60_000;
/** How long Chrome gets after `Browser.close` before SIGKILL. */
export const KILL_GRACE_MS = 3000;
const START_TIMEOUT_MS = 15_000;
const ACTING_MS = 4000;
/** How long an agent's `opened` rides the state: an event for the windows watching then, never
 *  state a window that subscribes later (a reload, a second window) acts on again. */
export const OPENED_MS = 4000;
const MAX_EVENTS = 64;
const MAX_TEXT = 4096;
const MAX_KEY = 32;
const MAX_HREF = 2048;

export type PanelState = 'idle' | 'starting' | 'live' | 'closed' | 'failed';
export type PanelFailReason = 'no_chrome' | 'profile_refused' | 'start_failed';

export interface PanelStateFrame {
  subtype: 'browser_state';
  source: 'panel';
  state: PanelState;
  reason?: string;
  title?: string;
  url?: string;
  superActing?: { verb: string; at: number };
  /** Every tab (page) of the panel's Chrome, in the order they opened. */
  tabs?: Array<{ id: string; url: string; title: string }>;
  /** The shown tab's id. */
  tab?: string;
  /** The owner's fluid mode is on (frames ~30 a second while the tab is seen). */
  fluid?: boolean;
  /** An agent opened an address for the owner as a tab: `show` = the window shows the Browser
   *  tab (an explicit open); otherwise it gets the unseen dot (a child's dev-server pin). */
  opened?: { at: number; show: boolean };
}

export type PanelSend = (frame: Record<string, unknown>) => void;

interface Sub { send: PanelSend }

interface Inst {
  root: string;
  state: PanelState;
  reason?: string;
  proc: ChildProcess | null;
  pgid: number;
  port: number;
  release: () => void;
  mirror: BrowserMirror | null;
  starting: Promise<OpenResult> | null;
  subs: Set<Sub>;
  /** The tab body in CSS pixels and the window's device pixel ratio (D10). */
  viewport: { width: number; height: number; scale: number } | null;
  lastUse: number;
  acting: { verb: string; at: number } | null;
  /** A Super turn called the browser and has not ended yet. */
  superTurn: boolean;
  idleTimer: ReturnType<typeof setInterval> | null;
  /** The Browser tab is shown. The panel's, never one socket's: a main Super restarted in place
   *  subscribes again while the tab stays shown, and its new socket gets frames at once. */
  watching: boolean;
  /** Drops `watching` once no socket has come back (a closed window never sends watch off). */
  unwatchTimer: ReturnType<typeof setTimeout> | null;
  /** Bumped on every close, so a start that finishes after a close is dropped. */
  epoch: number;
  /** The owner closed the tab while the Super was using the browser: close once it is quiet. */
  closeWanted: boolean;
  closeTimer: ReturnType<typeof setInterval> | null;
  /** The owner's fluid mode (his switch; an agent has no way to it). Applies only while watched. */
  fluid: boolean;
  /** The last time an agent opened an address here as a tab. */
  opened: { at: number; show: boolean } | null;
}

export type OpenResult = { ok: true } | { ok: false; reason: PanelFailReason };

/** What the module calls out to; tests stand them in. */
export interface PanelDeps {
  chromePath: () => string | null;
  profileDir: (root: string) => string | null;
  freePort: () => Promise<number | null>;
  spawnChrome: (path: string, argv: string[]) => ChildProcess;
  killGroup: (pgid: number, signal: 'SIGTERM' | 'SIGKILL') => void;
  createMirror: typeof createBrowserMirror;
  now: () => number;
}

async function osFreePort(): Promise<number | null> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(null));
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      const port = a && typeof a === 'object' ? a.port : null;
      s.close(() => resolve(port));
    });
  });
}

const defaultDeps: PanelDeps = {
  // DREAMCONTEXT_PANEL_CHROME=off: no Chrome for the panel (the test suite sets it, so an agent's
  // `open web` there falls back to a card instead of launching a real headless Chrome per test).
  chromePath: () => process.env.DREAMCONTEXT_PANEL_CHROME === 'off' ? null : systemChrome(process.env, process.platform, homedir()),
  profileDir: (root) => ensureProfile({ kind: 'super' }, root),
  freePort: osFreePort,
  spawnChrome: (path, argv) => spawn(path, argv, { stdio: 'ignore', detached: true }),
  killGroup: (pgid, signal) => {
    if (!Number.isInteger(pgid) || pgid <= 1) return;
    try { process.kill(-pgid, signal); } catch { /* gone */ }
  },
  createMirror: createBrowserMirror,
  now: Date.now,
};
let deps: PanelDeps = defaultDeps;

/** Tests only. */
export function setPanelDepsForTests(d: Partial<PanelDeps> | null): void {
  deps = d ? { ...defaultDeps, ...d } : defaultDeps;
}

const insts = new Map<string, Inst>();

function keyOf(root: string): string {
  try { return realpathSync(root); } catch { return root; }
}

function inst(root: string): Inst {
  const key = keyOf(root);
  let i = insts.get(key);
  if (!i) {
    i = { root: key, state: 'idle', proc: null, pgid: 0, port: 0, release: () => { /* none */ }, mirror: null, starting: null, subs: new Set(), viewport: null, lastUse: deps.now(), acting: null, superTurn: false, idleTimer: null, watching: false, unwatchTimer: null, epoch: 0, closeWanted: false, closeTimer: null, fluid: false, opened: null };
    insts.set(key, i);
  }
  return i;
}

/**
 * Chrome's argv: an array, never a shell string. No `--remote-allow-origins` (G3).
 * `scale`: the screen's pixel ratio. Headless Chrome draws on a 1x surface whatever the page
 * emulates, so the screencast was 1x on a Retina pane; this switch makes the surface itself
 * 2x (measured: a 430 px pane gives an 860 px picture, its metadata still in CSS pixels).
 */
export function panelChromeArgv(profile: string, port: number, marker: string, scale = 1): string[] {
  return [
    '--headless=new',
    ...(scale > 1 ? [`--force-device-scale-factor=${scale}`] : []),
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    `--dc-spawn=${marker}`,
    '--use-mock-keychain', '--password-store=basic', '--disable-sync',
    '--no-first-run', '--no-default-browser-check',
    'about:blank',
  ];
}

// ── Addresses (G2) ────────────────────────────────────────────────────────────────────────

const REFUSED_SCHEME_RE = /^(javascript|file|data|chrome|chrome-extension|devtools|about|view-source|blob|filesystem|ws|wss|ftp):/i;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

export type PanelHref = { ok: true; href: string } | { ok: false; reason: string };

/** The owner's typed address as the URL Chrome opens, or the refusal (G2). */
export function panelHref(raw: unknown, owned: ReadonlySet<number> = ownedLoopbackPorts()): PanelHref {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, reason: 'empty' };
  let text = raw.trim();
  if (text.length > MAX_HREF || /[\u0000-\u001f\u007f\s\\]/.test(text)) return { ok: false, reason: 'invalid' };
  if (REFUSED_SCHEME_RE.test(text)) return { ok: false, reason: 'scheme' };
  if (!SCHEME_RE.test(text)) {
    // A bare `localhost:5173` the shared rule already reads as an http page; a bare `foo.html`
    // is a project file there, which a browser address never is.
    const bare = validateSuperWebUrl(text, owned);
    if (bare.ok && bare.kind === 'file') return { ok: false, reason: 'file' };
    if (bare.ok) return { ok: true, href: bare.href };
    if (bare.reason === 'owned-port' || bare.reason === 'local') return bare;
    text = `https://${text}`;
  }
  let u: URL;
  try { u = new URL(text); } catch { return { ok: false, reason: 'invalid' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'scheme' };
  if (u.protocol === 'http:' && !LOOPBACK_NAMES.has(u.hostname.toLowerCase())) {
    // A real browser opens a remote http page: its https twin passes the shared rule's checks.
    const twin = validateSuperWebUrl(`https:${text.slice(text.indexOf(':') + 1)}`, owned);
    if (!twin.ok) return twin;
    if (twin.kind !== 'url') return { ok: false, reason: 'file' };
    return { ok: true, href: u.href };
  }
  const v = validateSuperWebUrl(text, owned);
  if (!v.ok) return v;
  if (v.kind !== 'url') return { ok: false, reason: 'file' };
  return { ok: true, href: v.href };
}

// ── Input (C5, G6) ────────────────────────────────────────────────────────────────────────

export type PanelInput =
  | { t: 'mouse'; kind: 'down' | 'up' | 'move'; x: number; y: number; button: 'left' | 'right' | 'middle' | 'none'; clicks: number; mods: number }
  | { t: 'wheel'; x: number; y: number; dx: number; dy: number; mods: number }
  | { t: 'key'; kind: 'down' | 'up'; key: string; code: string; mods: number }
  | { t: 'text'; text: string };

export type InputCheck = { ok: true; events: PanelInput[] } | { ok: false; op: string; field: string };

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const modsOk = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 15;
const shortStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

/** The whole batch or nothing; a refusal names the op and field, never a value. */
export function checkInput(raw: unknown): InputCheck {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_EVENTS) return { ok: false, op: 'input', field: 'events' };
  const out: PanelInput[] = [];
  for (const e of raw) {
    const o = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
    switch (o.t) {
      case 'mouse': {
        if (o.kind !== 'down' && o.kind !== 'up' && o.kind !== 'move') return { ok: false, op: 'mouse', field: 'kind' };
        if (!fin(o.x) || !fin(o.y)) return { ok: false, op: 'mouse', field: 'x' };
        if (o.button !== 'left' && o.button !== 'right' && o.button !== 'middle' && o.button !== 'none') return { ok: false, op: 'mouse', field: 'button' };
        if (!Number.isInteger(o.clicks) || (o.clicks as number) < 0 || (o.clicks as number) > 3) return { ok: false, op: 'mouse', field: 'clicks' };
        if (!modsOk(o.mods)) return { ok: false, op: 'mouse', field: 'mods' };
        out.push({ t: 'mouse', kind: o.kind, x: o.x, y: o.y, button: o.button, clicks: o.clicks as number, mods: o.mods });
        break;
      }
      case 'wheel': {
        if (!fin(o.x) || !fin(o.y)) return { ok: false, op: 'wheel', field: 'x' };
        if (!fin(o.dx) || !fin(o.dy) || Math.abs(o.dx) > 10000 || Math.abs(o.dy) > 10000) return { ok: false, op: 'wheel', field: 'dx' };
        if (!modsOk(o.mods)) return { ok: false, op: 'wheel', field: 'mods' };
        out.push({ t: 'wheel', x: o.x, y: o.y, dx: o.dx, dy: o.dy, mods: o.mods });
        break;
      }
      case 'key': {
        if (o.kind !== 'down' && o.kind !== 'up') return { ok: false, op: 'key', field: 'kind' };
        if (!shortStr(o.key, MAX_KEY) || !o.key) return { ok: false, op: 'key', field: 'key' };
        if (!shortStr(o.code, MAX_KEY)) return { ok: false, op: 'key', field: 'code' };
        if (!modsOk(o.mods)) return { ok: false, op: 'key', field: 'mods' };
        out.push({ t: 'key', kind: o.kind, key: o.key, code: o.code, mods: o.mods });
        break;
      }
      case 'text': {
        if (!shortStr(o.text, MAX_TEXT) || !o.text) return { ok: false, op: 'text', field: 'text' };
        out.push({ t: 'text', text: o.text });
        break;
      }
      default:
        return { ok: false, op: 'input', field: 't' };
    }
  }
  return { ok: true, events: out };
}

/** Windows virtual key codes for the keys Chrome needs one for (editing and moving). */
const VK: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ' ': 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
};
/**
 * The virtual key code of a PHYSICAL key (its `code`), never of the character it typed: a
 * character's code point read as a key code turns `.` (46) into Delete, `'` (39) into ArrowRight,
 * `%` into ArrowLeft, so the page ran an editing command instead of typing.
 */
const VK_CODE: Record<string, number> = {
  Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Backquote: 192,
  BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222, IntlBackslash: 226, IntlRo: 193, IntlYen: 220,
  Space: 32, NumpadDecimal: 110, NumpadAdd: 107, NumpadSubtract: 109, NumpadMultiply: 106, NumpadDivide: 111,
};
function vkOf(key: string, code: string): number | undefined {
  const own = (o: Record<string, number>, k: string) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
  const named = own(VK, key);
  if (named !== undefined) return named;
  // A Latin letter or digit the layout typed is its own key code (AZERTY's A is 65 though it
  // sits where QWERTY has Q), as a Mac Chrome reports it; any other character reads the key.
  let m = /^Numpad([0-9])$/.exec(code);
  if (m) return 96 + Number(m[1]);
  if (/^[a-zA-Z0-9]$/.test(key)) return key.toUpperCase().charCodeAt(0);
  m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1].charCodeAt(0);
  m = /^Digit([0-9])$/.exec(code);
  if (m) return 48 + Number(m[1]);
  return own(VK_CODE, code);
}
/** CDP's `buttons` bit of each button. */
const BUTTON_BITS: Record<'left' | 'right' | 'middle' | 'none', number> = { left: 1, right: 2, middle: 4, none: 0 };
const MOD_ALT = 1;
const MOD_CTRL = 2;
const MOD_META = 4;

/**
 * Whether a key press TYPES its `key`. A character the layout produced (Turkish Q's ⌥Q = @,
 * ⌥⇧8 = {, Shift+2 = ") is typed whatever the modifiers: on a Mac ⌥ makes characters, and on
 * Windows AltGr arrives as Ctrl+Alt. Only ⌘, or Ctrl without Alt, is a shortcut and types nothing.
 */
function typesKey(key: string, mods: number): boolean {
  if ([...key].length !== 1 || /\p{Cc}/u.test(key)) return false;
  if (mods & MOD_META) return false;
  if ((mods & MOD_CTRL) && !(mods & MOD_ALT)) return false;
  return true;
}

/**
 * ⌘A and ⌘Z/⌘⇧Z as the editing command Chrome needs alongside the key: a Mac Chrome takes these
 * from the OS key bindings, which a CDP key never passes through, so the bare key did nothing.
 * ⌘C/⌘X never come here as keys: they would fill only the hidden Chrome's own clipboard, never
 * his Mac's; the window sends them as `copy`/`cut` ops (browser-clipboard.ts) and paste comes
 * from his clipboard through the paste event.
 */
function editCommand(key: string, mods: number): string | undefined {
  if ((mods & ~8) !== MOD_META) return undefined;
  const letter = key.toLowerCase();
  if (letter === 'z') return mods & 8 ? 'redo' : 'undo';
  return letter === 'a' && !(mods & 8) ? 'selectAll' : undefined;
}

/** One input event as its CDP call (pure, so the mapping is a unit test). */
export function cdpOf(e: PanelInput, vp: { width: number; height: number } | null): { method: string; params: Record<string, unknown> } {
  const clampX = (x: number) => Math.max(0, Math.min(vp ? vp.width : x, x));
  const clampY = (y: number) => Math.max(0, Math.min(vp ? vp.height : y, y));
  switch (e.t) {
    case 'mouse':
      // `buttons`: the buttons held during the event. Without it Chrome reads a move as nothing
      // held, so dragging across text selected nothing (and ⌘C had nothing to copy).
      return { method: 'Input.dispatchMouseEvent', params: { type: e.kind === 'down' ? 'mousePressed' : e.kind === 'up' ? 'mouseReleased' : 'mouseMoved', x: clampX(e.x), y: clampY(e.y), button: e.button, buttons: e.kind === 'up' ? 0 : BUTTON_BITS[e.button], clickCount: e.clicks, modifiers: e.mods } };
    case 'wheel':
      return { method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', x: clampX(e.x), y: clampY(e.y), deltaX: e.dx, deltaY: e.dy, modifiers: e.mods } };
    case 'key': {
      const printable = typesKey(e.key, e.mods);
      const text = e.kind === 'down' ? (printable ? e.key : e.key === 'Enter' ? '\r' : undefined) : undefined;
      const vk = vkOf(e.key, e.code);
      const command = e.kind === 'down' ? editCommand(e.key, e.mods) : undefined;
      return {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: e.kind === 'down' ? (text ? 'keyDown' : 'rawKeyDown') : 'keyUp',
          key: e.key, code: e.code, modifiers: e.mods,
          ...(text ? { text, unmodifiedText: text } : {}),
          ...(vk !== undefined ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {}),
          ...(command ? { commands: [command] } : {}),
        },
      };
    }
    case 'text':
      return { method: 'Input.insertText', params: { text: e.text } };
  }
}

// ── State to the window (C7) ──────────────────────────────────────────────────────────────

function stateFrame(i: Inst): PanelStateFrame {
  const page = i.mirror?.shownPage() ?? null;
  const acting = i.acting && deps.now() - i.acting.at < ACTING_MS ? i.acting : null;
  const opened = i.opened && deps.now() - i.opened.at < OPENED_MS ? i.opened : null;
  return {
    subtype: 'browser_state', source: 'panel', state: i.state,
    ...(i.reason ? { reason: i.reason } : {}),
    ...(page && i.state === 'live' ? { title: page.title, url: page.url } : {}),
    ...(acting ? { superActing: acting } : {}),
    ...(i.mirror && i.state === 'live' ? { tabs: i.mirror.tabs().map((t) => ({ id: t.id, url: t.url.slice(0, MAX_HREF), title: t.title.slice(0, 200) })), tab: i.mirror.shownTab() ?? undefined } : {}),
    fluid: i.fluid,
    ...(opened ? { opened } : {}),
  };
}

function tell(i: Inst): void {
  const f = stateFrame(i) as unknown as Record<string, unknown>;
  for (const s of i.subs) { try { s.send(f); } catch { /* a closing socket */ } }
}

function anyWatching(i: Inst): boolean {
  return i.watching && i.subs.size > 0;
}

/**
 * The one place the mirror's pace is set: no screencast at all while nobody watches (no frame is
 * made for a hidden tab or window), the owner's pace while watched, fluid only when he turned it on.
 */
function pace(i: Inst): void {
  const on = anyWatching(i);
  i.mirror?.setPaused(!on);
  i.mirror?.setFast(on);
  i.mirror?.setFluid(on && i.fluid);
}

/** The mirror's own output: frames to watching sockets only; its "closed" means Chrome went away. */
function onMirror(i: Inst, mirror: BrowserMirror, frame: BrowserMetaFrame): void {
  if (i.mirror !== mirror) return;
  if (frame.subtype === 'browser_state') {
    closePanelBrowser(i.root, 'chrome_gone');
    return;
  }
  if (anyWatching(i)) {
    for (const s of i.subs) {
      try { s.send(frame as unknown as Record<string, unknown>); } catch { /* closing */ }
    }
  }
  // A page title or address change reaches the tab's name.
  const page = mirror.shownPage();
  if (page && (page.url !== lastSent.get(i)?.url || page.title !== lastSent.get(i)?.title)) {
    lastSent.set(i, page);
    tell(i);
  }
}
const lastSent = new WeakMap<Inst, { url: string; title: string }>();

/** The tab list or the shown tab changed: the window hears it, and a newly shown tab is sized. */
function onTabs(i: Inst, mirror: BrowserMirror): void {
  if (i.mirror !== mirror) return;
  const shown = mirror.shownTab();
  if (shown && shownSized.get(i) !== shown) {
    shownSized.set(i, shown);
    void sizeShown(i, mirror);
  }
  tell(i);
}
const shownSized = new WeakMap<Inst, string>();

// ── Start and stop (C2) ───────────────────────────────────────────────────────────────────

async function waitShown(mirror: BrowserMirror, ms: number): Promise<void> {
  for (const end = deps.now() + ms; deps.now() < end;) {
    if (mirror.shownPage()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The setup every start gets, the first and each later one (C2 onStart). */
async function onStart(i: Inst, mirror: BrowserMirror): Promise<void> {
  await mirror.command('Browser.setDownloadBehavior', { behavior: 'deny' });
  await waitShown(mirror, 2000);
  await sizeShown(i, mirror);
  pace(i);
}

/**
 * JPEG quality of the panel's picture. 60 left a ring of blocks around every letter; at 2x the
 * letters are small in the picture, so the rings read as blur (owner, 2026-11-30: "çok pixel
 * pixel"). Cost measured by scripts/verify/panel-browser-fps.mjs, see the task log.
 */
export const PANEL_CAPTURE_QUALITY = 80;

/**
 * The shown tab's CSS viewport follows the panel body (D10); a tab switched to gets it too.
 * The page is drawn at the window's pixel ratio and captured at the pane's size in DEVICE
 * pixels: before, headless Chrome drew at 1x and a Retina pane stretched every picture to
 * twice its size, so text and thumbnails came out soft and blocky.
 */
async function sizeShown(i: Inst, mirror: BrowserMirror): Promise<void> {
  if (!i.viewport) return;
  const { width, height, scale } = i.viewport;
  await mirror.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  mirror.setCapture(captureOf(i.viewport));
}

/**
 * The ratio Chrome starts at: the window's, when it told one before the start (the viewport op
 * arrives when the tab mounts), else 2, as most Mac screens are; a 1x pane then gets the 2x
 * picture scaled down to its size by Chrome (setCapture), still sharp.
 */
function startScale(i: Inst): number {
  return i.viewport ? Math.ceil(i.viewport.scale) : 2;
}

/** The picture's bounds: the pane in device pixels; its CSS size while the page keeps moving. */
export function captureOf(vp: { width: number; height: number; scale: number }): CaptureSize {
  const sharp = { width: Math.round(vp.width * vp.scale), height: Math.round(vp.height * vp.scale), quality: PANEL_CAPTURE_QUALITY };
  // While the page keeps moving the picture is the pane's CSS size, as before (browser-mirror.ts MOTION_AFTER_MS).
  return vp.scale > 1 ? { ...sharp, moving: { width: vp.width, height: vp.height } } : sharp;
}

/** The window's pixel ratio as the page's: 1 to 2 in halves (a 3x phone draws at 2x: the cost grows with the square). */
export function panelScale(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 1;
  return Math.min(2, Math.max(1, Math.round(v * 2) / 2));
}

async function start(i: Inst): Promise<OpenResult> {
  const epoch = i.epoch;
  const chrome = deps.chromePath();
  if (!chrome) return { ok: false, reason: 'no_chrome' };
  const profile = deps.profileDir(i.root);
  if (!profile) return { ok: false, reason: 'profile_refused' };
  let port: number | null = null;
  for (let n = 0; n < 5 && !port; n += 1) {
    const p = await deps.freePort();
    if (p && !ownedLoopbackPorts().has(p)) port = p;
  }
  if (!port) return { ok: false, reason: 'start_failed' };
  // Closed while a port was found (a server stop): nothing is spawned.
  if (i.epoch !== epoch) return { ok: false, reason: 'start_failed' };
  const marker = randomBytes(16).toString('hex');
  const release = claimOwnedPort(port);
  let proc: ChildProcess;
  try { proc = deps.spawnChrome(chrome, panelChromeArgv(profile, port, marker, startScale(i))); } catch { release(); return { ok: false, reason: 'start_failed' }; }
  proc.on?.('error', () => { /* reported by the attach timing out */ });
  proc.unref?.();
  i.proc = proc;
  i.pgid = typeof proc.pid === 'number' ? proc.pid : 0;
  i.port = port;
  i.release = release;
  let mirror: BrowserMirror;
  mirror = deps.createMirror({ source: 'panel', port, server: '\u0000panel', marker, follow: 'owner', send: (f) => onMirror(i, mirror, f), onTabs: () => onTabs(i, mirror) });
  i.mirror = mirror;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attached = await Promise.race([
    mirror.attachNow(),
    new Promise<boolean>((r) => { timer = setTimeout(() => r(false), START_TIMEOUT_MS); timer.unref?.(); }),
  ]);
  clearTimeout(timer);
  if (i.epoch !== epoch || i.mirror !== mirror) {
    // Closed during the attach: this start's own Chrome goes too, never left running detached.
    if (i.mirror === mirror) stopProcess(i);
    return { ok: false, reason: 'start_failed' };
  }
  if (!attached) {
    stopProcess(i);
    return { ok: false, reason: 'start_failed' };
  }
  await onStart(i, mirror);
  return { ok: true };
}

function stopProcess(i: Inst): void {
  const mirror = i.mirror;
  i.mirror = null;
  if (i.pgid > 1) {
    // Chrome's own shutdown first: only it writes the cookie store (a fresh login survives).
    // `call` writes to the socket at once, so the request is out before `dispose` closes it.
    const pgid = i.pgid;
    const proc = i.proc;
    let exited = !!proc && (proc.exitCode != null || proc.signalCode != null);
    proc?.once?.('exit', () => { exited = true; });
    const asked = !!mirror && i.state === 'live' && !exited;
    if (asked) void mirror!.command('Browser.close', {});
    if (!asked) { if (!exited) deps.killGroup(pgid, 'SIGKILL'); }
    else {
      const t = setTimeout(() => { if (!exited) deps.killGroup(pgid, 'SIGKILL'); }, KILL_GRACE_MS);
      t.unref?.();
    }
  }
  mirror?.dispose();
  i.proc = null;
  i.pgid = 0;
  i.release();
  i.release = () => { /* none */ };
  i.port = 0;
}

function armIdle(i: Inst): void {
  if (i.idleTimer) return;
  i.idleTimer = setInterval(() => {
    if (idleDue(i.root, deps.now())) closePanelBrowser(i.root, 'idle');
  }, 60_000);
  i.idleTimer.unref?.();
}

/** Start Chrome (or join the start already running). Parallel callers share one start. */
export function openPanelBrowser(root: string): Promise<OpenResult> {
  const i = inst(root);
  i.lastUse = deps.now();
  if (i.state === 'live' && i.mirror) return Promise.resolve({ ok: true });
  if (i.starting) return i.starting;
  i.state = 'starting';
  i.reason = undefined;
  tell(i);
  i.starting = start(i).then((r) => {
    i.starting = null;
    if (r.ok) { i.state = 'live'; armIdle(i); } else if (i.state === 'starting') { i.state = 'failed'; i.reason = r.reason; }
    tell(i);
    return r;
  }, () => {
    i.starting = null;
    stopProcess(i);
    i.state = 'failed';
    i.reason = 'start_failed';
    tell(i);
    return { ok: false as const, reason: 'start_failed' as const };
  });
  return i.starting;
}

/** Close Chrome (its own process group only), release the port, tell the window. */
export function closePanelBrowser(root: string, _why: string): void {
  const i = insts.get(keyOf(root));
  if (!i) return;
  dropCloseWanted(i);
  i.opened = null;
  i.epoch += 1;
  const had = i.state !== 'idle' && i.state !== 'closed';
  stopProcess(i);
  i.starting = null;
  if (i.idleTimer) { clearInterval(i.idleTimer); i.idleTimer = null; }
  if (had) { i.state = 'closed'; i.reason = undefined; tell(i); }
}

function dropCloseWanted(i: Inst): void {
  i.closeWanted = false;
  if (i.closeTimer) { clearInterval(i.closeTimer); i.closeTimer = null; }
}

/**
 * True while the Super is using its browser: a call in the last SUPER_BUSY_MS, or its turn that
 * called the browser still runs (bounded by PANEL_IDLE_MS after the last call).
 */
export function superBusy(root: string, now: number): boolean {
  const i = insts.get(keyOf(root));
  if (!i?.acting) return false;
  const since = now - i.acting.at;
  return since < SUPER_BUSY_MS || (i.superTurn && since < PANEL_IDLE_MS);
}

/** The main Super's turn ended (its `result`) or its process went: its browser job is over. */
export function noteSuperTurnEnd(root: string): void {
  const i = insts.get(keyOf(root));
  if (i) i.superTurn = false;
}

/**
 * The owner closed the Browser tab: Chrome ends now, or, while the Super is using it, as soon as
 * the Super has been quiet SUPER_BUSY_MS. Returns whether it closed now.
 */
export function ownerClosePanel(root: string): boolean {
  const i = insts.get(keyOf(root));
  if (!i) return true;
  i.watching = false;
  if (i.unwatchTimer) { clearTimeout(i.unwatchTimer); i.unwatchTimer = null; }
  pace(i);
  if (!superBusy(root, deps.now())) { closePanelBrowser(root, 'owner'); return true; }
  i.closeWanted = true;
  if (!i.closeTimer) {
    i.closeTimer = setInterval(() => {
      if (!i.closeWanted) { dropCloseWanted(i); return; }
      if (!superBusy(i.root, deps.now())) closePanelBrowser(i.root, 'owner');
    }, 5000);
    i.closeTimer.unref?.();
  }
  return false;
}

/** Server stop: every panel Chrome goes. */
export function closeAllPanelBrowsers(): void {
  for (const i of insts.values()) closePanelBrowser(i.root, 'server_stop');
}

/** C17: true when Chrome runs and nothing has used it for PANEL_IDLE_MS. */
export function idleDue(root: string, now: number): boolean {
  const i = insts.get(keyOf(root));
  if (!i || i.state !== 'live') return false;
  if (anyWatching(i)) return false;
  return now - i.lastUse >= PANEL_IDLE_MS;
}

// ── The window's channel (C6, C7) ─────────────────────────────────────────────────────────

/** The main Super chat's socket listens here; the current state goes at once. */
export function subscribePanel(root: string, send: PanelSend): () => void {
  const i = inst(root);
  const sub: Sub = { send };
  i.subs.add(sub);
  if (i.unwatchTimer) { clearTimeout(i.unwatchTimer); i.unwatchTimer = null; }
  try { send(stateFrame(i) as unknown as Record<string, unknown>); } catch { /* closing */ }
  if (anyWatching(i) && i.mirror) {
    pace(i);
    i.mirror.replay();
  }
  return () => {
    if (!i.subs.delete(sub)) return;
    if (i.subs.size > 0) return;
    pace(i);
    if (i.watching && !i.unwatchTimer) {
      i.unwatchTimer = setTimeout(() => { i.unwatchTimer = null; if (i.subs.size === 0) i.watching = false; }, UNWATCH_GRACE_MS);
      i.unwatchTimer.unref?.();
    }
  };
}

/** Every subscriber of `root` starts or stops getting frames (the Browser tab selected or not). */
export function watchPanel(root: string, on: boolean): void {
  const i = inst(root);
  i.lastUse = deps.now();
  if (on) dropCloseWanted(i);
  i.watching = on;
  if (i.unwatchTimer) { clearTimeout(i.unwatchTimer); i.unwatchTimer = null; }
  pace(i);
  if (on) i.mirror?.replay();
}

/** The window took the panel's last frame off its socket: the next may go (browser-mirror frameAck). */
export function panelFrameAck(root: string): void {
  insts.get(keyOf(root))?.mirror?.frameAck();
}

/** The owner's fluid switch (op `fluid`, owner route only). Kept for the panel's next starts. */
export function setPanelFluid(root: string, on: boolean): void {
  const i = inst(root);
  if (i.fluid === on) return;
  i.fluid = on;
  pace(i);
  tell(i);
}

/** The owner's tab strip: a new tab (optionally on an address), pick one, close one. */
export async function tabPanel(root: string, b: Record<string, unknown>): Promise<{ ok: true; closing?: 'after_super' } | { ok: false; reason: string; field?: string }> {
  const what = b.do;
  if (what === 'new') {
    let href = 'about:blank';
    if (b.url !== undefined) {
      const h = panelHref(b.url);
      if (!h.ok) return { ok: false, reason: h.reason, field: 'url' };
      href = h.href;
    }
    dropCloseWanted(inst(root));
    const opened = await openPanelBrowser(root);
    if (!opened.ok) return { ok: false, reason: opened.reason };
    const i = inst(root);
    i.lastUse = deps.now();
    const id = await i.mirror?.newTab(href);
    return id ? { ok: true } : { ok: false, reason: 'no_page' };
  }
  if (what !== 'select' && what !== 'close') return { ok: false, reason: 'invalid', field: 'do' };
  if (typeof b.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(b.id)) return { ok: false, reason: 'invalid', field: 'id' };
  const i = insts.get(keyOf(root));
  if (!i || i.state !== 'live' || !i.mirror) return { ok: false, reason: 'not_live' };
  i.lastUse = deps.now();
  if (what === 'select') return i.mirror.selectTab(b.id) ? { ok: true } : { ok: false, reason: 'unknown_tab' };
  const tabs = i.mirror.tabs();
  if (!tabs.some((t) => t.id === b.id)) return { ok: false, reason: 'unknown_tab' };
  // The last tab closes the browser itself, as a browser window does (and frees its memory).
  if (tabs.length <= 1) return ownerClosePanel(root) ? { ok: true } : { ok: true, closing: 'after_super' };
  return (await i.mirror.closeTab(b.id)) ? { ok: true } : { ok: false, reason: 'no_page' };
}

/**
 * An agent opens an address FOR the owner (`super open web <url>`, a child's dev-server pin): it
 * goes into this browser as a new tab, never a separate web card (owner 2026-11-27). Chrome starts
 * if needed; its first blank tab is reused rather than left behind. A tab already on the same
 * address is shown instead of a twin. False (with the reason) when the browser cannot open it,
 * so the caller can fall back to a card.
 */
export function openAgentTab(root: string, url: string, how: { show: boolean } = { show: true }): Promise<{ ok: true } | { ok: false; reason: string }> {
  // One at a time per project: two at once (an `open web` and a child's pin) would both find the
  // one blank tab and the second address would replace the first.
  const key = keyOf(root);
  const run = (agentTabQueue.get(key) ?? Promise.resolve()).then(() => openAgentTabNow(root, url, how));
  agentTabQueue.set(key, run.then(() => undefined, () => undefined));
  return run;
}

const agentTabQueue = new Map<string, Promise<void>>();

async function openAgentTabNow(root: string, url: string, how: { show: boolean }): Promise<{ ok: true } | { ok: false; reason: string }> {
  const h = panelHref(url);
  if (!h.ok) return h;
  // A new address for him outweighs a close still waiting for the Super's turn to end (the same
  // as his own navigate): the tab he is told about must not vanish when the Super goes quiet.
  const pending = insts.get(keyOf(root));
  if (pending) dropCloseWanted(pending);
  const opened = await openPanelBrowser(root);
  if (!opened.ok) return opened;
  const i = inst(root);
  const mirror = i.mirror;
  if (!mirror) return { ok: false, reason: 'start_failed' };
  i.lastUse = deps.now();
  const tabs = mirror.tabs();
  const same = tabs.find((t) => sameAddress(t.url, h.href));
  let ok: boolean;
  if (same) ok = mirror.selectTab(same.id);
  else if (tabs.length === 1 && tabs[0].url === 'about:blank' && mirror.shownTab() === tabs[0].id) ok = !!(await mirror.command('Page.navigate', { url: h.href }));
  else ok = !!(await mirror.newTab(h.href));
  if (!ok) return { ok: false, reason: 'no_page' };
  i.opened = { at: deps.now(), show: how.show };
  tell(i);
  return { ok: true };
}

/** Two addresses name the same page (a trailing slash or the fragment aside). */
function sameAddress(a: string, b: string): boolean {
  const norm = (x: string): string => { try { const u = new URL(x); u.hash = ''; return u.href.replace(/\/$/, ''); } catch { return x; } };
  return norm(a) === norm(b);
}

/** The loopback ports the panel browsers' tabs stand on, every project. */
export function panelTabPorts(): number[] {
  const out: number[] = [];
  for (const i of insts.values()) {
    if (i.state !== 'live') continue;
    for (const t of i.mirror?.tabs() ?? []) {
      try { const p = Number(new URL(t.url).port); if (p > 0) out.push(p); } catch { /* about:blank */ }
    }
  }
  return out;
}

export function panelState(root: string): PanelState {
  return insts.get(keyOf(root))?.state ?? 'idle';
}

/**
 * The Super panel's browser as the import target (plan chrome-cookie-aktar D7, C3): opened first
 * when it is not running, then its mirror (the import's `importCookies` / `expireSiteCookies`
 * live there, outside the owner op allowlist). `open: false` (removal, the state read) never
 * starts Chrome. A start failure keeps its reason (`no_chrome`, `profile_refused`, `start_failed`).
 */
export async function panelImportMirror(root: string, open: boolean): Promise<{ ok: true; mirror: BrowserMirror } | { ok: false; reason: string }> {
  if (open) {
    const opened = await openPanelBrowser(root);
    if (!opened.ok) return opened;
  }
  const i = insts.get(keyOf(root));
  if (!i || i.state !== 'live' || !i.mirror) return { ok: false, reason: 'not_live' };
  if (!(await i.mirror.attachNow())) return { ok: false, reason: 'not_live' };
  i.lastUse = deps.now();
  return { ok: true, mirror: i.mirror };
}

export async function navigatePanel(root: string, raw: unknown): Promise<{ ok: true } | { ok: false; reason: string }> {
  const h = panelHref(raw);
  if (!h.ok) return h;
  dropCloseWanted(inst(root));
  const opened = await openPanelBrowser(root);
  if (!opened.ok) return opened;
  const i = inst(root);
  i.lastUse = deps.now();
  const r = await i.mirror?.command('Page.navigate', { url: h.href });
  return r ? { ok: true } : { ok: false, reason: 'no_page' };
}

export async function navPanel(root: string, to: 'back' | 'forward' | 'reload'): Promise<boolean> {
  const i = insts.get(keyOf(root));
  if (!i || i.state !== 'live' || !i.mirror) return false;
  i.lastUse = deps.now();
  if (to === 'reload') return !!(await i.mirror.command('Page.reload', {}));
  const h = await i.mirror.command('Page.getNavigationHistory', {});
  const idx = typeof h?.currentIndex === 'number' ? h.currentIndex : -1;
  const entries = Array.isArray(h?.entries) ? h.entries as Array<{ id?: unknown }> : [];
  const target = entries[to === 'back' ? idx - 1 : idx + 1];
  if (!target || typeof target.id !== 'number') return false;
  return !!(await i.mirror.command('Page.navigateToHistoryEntry', { entryId: target.id }));
}

/** C5: forwarded 1:1; while Chrome is not live the batch is dropped, never queued. */
export function inputPanel(root: string, events: PanelInput[]): Promise<{ ok: boolean; state: PanelState }> {
  const i = insts.get(keyOf(root));
  if (!i || i.state !== 'live' || !i.mirror) return Promise.resolve({ ok: false, state: i?.state ?? 'idle' });
  i.lastUse = deps.now();
  // Batches reach Chrome in the order they arrived: two requests in flight never interleave
  // (a click that focuses a field, then the keys typed into it).
  const run = async (): Promise<{ ok: boolean; state: PanelState }> => {
    const mirror = i.mirror;
    if (i.state !== 'live' || !mirror) return { ok: false, state: i.state };
    for (const e of events) {
      const c = cdpOf(e, i.viewport);
      await mirror.command(c.method, c.params);
    }
    return { ok: true, state: i.state };
  };
  const next = inputChain.get(i)?.then(run, run) ?? run();
  inputChain.set(i, next);
  return next;
}
const inputChain = new WeakMap<Inst, Promise<unknown>>();

/** D10: the page's CSS viewport follows the tab body; kept for every later start. */
export async function setPanelViewport(root: string, width: number, height: number, scale: unknown = 1): Promise<boolean> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 200 || height < 200 || width > 4096 || height > 4096) return false;
  const i = inst(root);
  i.viewport = { width, height, scale: panelScale(scale) };
  if (i.state === 'live' && i.mirror) await sizeShown(i, i.mirror);
  return true;
}

/** The Super chat called its Playwright server: the tab names what it does for 4 s (C7). */
export function noteSuperBrowserCall(root: string, verb: string): void {
  const i = inst(root);
  const clean = verb.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, '').slice(0, 60);
  i.lastUse = deps.now();
  i.acting = { verb: clean, at: deps.now() };
  i.superTurn = true;
  tell(i);
}

/**
 * One owner request (C6 body) against `root`. `{ status, body }` for the route to send; a refusal
 * names the op and field, never a value the owner typed.
 */
export async function panelBrowserOp(root: string, b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const bad = (op: string, field: string) => ({ status: 400, body: { ok: false, error: 'invalid_args', op, field } });
  const answer = (ok: boolean, extra: Record<string, unknown> = {}) => ({ status: 200, body: { ok, state: panelState(root), ...extra } });
  switch (b.op) {
    case 'open': {
      if (b.url === undefined) {
        // Reopen with no page to go back to: Chrome starts on its blank page.
        dropCloseWanted(inst(root));
        const o = await openPanelBrowser(root);
        return o.ok ? answer(true) : answer(false, { reason: o.reason });
      }
      const r = await navigatePanel(root, b.url);
      return r.ok ? answer(true) : r.reason === 'no_chrome' || r.reason === 'profile_refused' || r.reason === 'start_failed' || r.reason === 'no_page' ? answer(false, { reason: r.reason }) : bad('open', 'url');
    }
    case 'navigate': {
      const r = await navigatePanel(root, b.url);
      return r.ok ? answer(true) : r.reason === 'no_chrome' || r.reason === 'profile_refused' || r.reason === 'start_failed' || r.reason === 'no_page' ? answer(false, { reason: r.reason }) : { status: 400, body: { ok: false, error: 'invalid_url', reason: r.reason } };
    }
    case 'nav': {
      if (b.to !== 'back' && b.to !== 'forward' && b.to !== 'reload') return bad('nav', 'to');
      return answer(await navPanel(root, b.to));
    }
    case 'input': {
      const c = checkInput(b.events);
      if (!c.ok) return bad(c.op, c.field);
      const r = await inputPanel(root, c.events);
      return { status: 200, body: { ok: r.ok, state: r.state } };
    }
    case 'inspect': {
      // The owner picks an element on the page to talk about (browser-inspect.ts).
      const i = inst(root);
      const mirror = i.mirror;
      if (i.state !== 'live' || !mirror) return answer(false);
      i.lastUse = deps.now();
      return inspectOnPage(mirror.command, b);
    }
    case 'copy':
    case 'cut': {
      // ⌘C/⌘X: the selection goes to his Mac clipboard through the window (browser-clipboard.ts).
      const i = inst(root);
      const mirror = i.mirror;
      if (i.state !== 'live' || !mirror) return answer(false);
      i.lastUse = deps.now();
      return clipboardOnPage(mirror.command, async (events) => (await inputPanel(root, events)).ok, b);
    }
    case 'viewport': {
      const ok = await setPanelViewport(root, b.width as number, b.height as number, b.scale);
      return ok ? answer(true) : bad('viewport', 'width');
    }
    case 'watch': {
      if (typeof b.on !== 'boolean') return bad('watch', 'on');
      watchPanel(root, b.on);
      return answer(true);
    }
    case 'close': {
      const now = ownerClosePanel(root);
      return answer(true, now ? {} : { closing: 'after_super' });
    }
    case 'fluid': {
      if (typeof b.on !== 'boolean') return bad('fluid', 'on');
      setPanelFluid(root, b.on);
      return answer(true);
    }
    case 'tab': {
      const r = await tabPanel(root, b);
      if (r.ok) return answer(true, r.closing ? { closing: r.closing } : {});
      if (r.field === 'url') return { status: 400, body: { ok: false, error: 'invalid_url', reason: r.reason } };
      if (r.field) return bad('tab', r.field);
      return answer(false, { reason: r.reason });
    }
    default:
      return bad('browser', 'op');
  }
}

/** The verb of a Super `assistant` frame calling `server`'s browser tool (`browser_navigate` → `navigate`), or null. */
export function superBrowserVerb(obj: Record<string, unknown>, server: string): string | null {
  if (!callsServerTool(obj, server)) return null;
  const content = (obj.message as { content?: unknown } | undefined)?.content as Array<{ type?: unknown; name?: unknown }>;
  const prefix = `mcp__${server}__`;
  const use = content.find((b) => b?.type === 'tool_use' && typeof b.name === 'string' && b.name.startsWith(prefix));
  const name = typeof use?.name === 'string' ? use.name.slice(prefix.length) : '';
  return name.replace(/^browser_/, '').replace(/_/g, ' ').slice(0, 40) || null;
}

/**
 * The main Super always drives the panel browser, wherever we may give it a server (owner
 * 2026-11-28, "sen browser kullansana": a Super that had not opened the panel yet browsed in a
 * hidden Chrome of its own while the page it told him about sat in the panel). D7's "only where
 * he opened it once" is gone; Chrome and its profile still start lazily, at the first call.
 */
export function panelAttachWanted(root: string): boolean {
  try { return panelAttachServer(root) !== null; } catch { return false; }
}

export function panelEndpointUp(): boolean {
  return endpoint !== null;
}

/** Frame metadata re-exported for the route's tests. */
export type { FrameMetadata };

// ── The lazy CDP endpoint (C3, G4) ────────────────────────────────────────────────────────

let endpoint: { server: Server; port: number; release: () => void } | null = null;
const tokens = new Map<string, string>();

function findToken(given: string): string | null {
  if (!/^[0-9a-f]{64}$/.test(given)) return null;
  const g = Buffer.from(given, 'utf8');
  let hit: string | null = null;
  for (const [t, root] of tokens) {
    if (timingSafeEqual(Buffer.from(t, 'utf8'), g)) hit = root;
  }
  return hit;
}

async function chromeVersionBody(port: number): Promise<string | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 3000);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctl.signal });
    return r.ok ? await r.text() : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

export async function handleLazyHit(req: IncomingMessage, res: ServerResponse, myPort: number): Promise<void> {
  const notFound = () => { res.writeHead(404); res.end(); };
  if (req.method !== 'GET' || req.headers.host !== `127.0.0.1:${myPort}`) return notFound();
  const path = (req.url ?? '').split('?')[0];
  const m = /^\/([0-9a-f]{64})\/json\/version\/?$/.exec(path);
  const root = m ? findToken(m[1]) : null;
  if (!root) return notFound();
  const opened = await openPanelBrowser(root);
  const i = insts.get(keyOf(root));
  if (!opened.ok || !i || !i.port) { res.writeHead(503); res.end(); return; }
  i.lastUse = deps.now();
  const body = await chromeVersionBody(i.port);
  if (!body) { res.writeHead(503); res.end(); return; }
  // Playwright attaches right after this answer: downloads are denied again once it has.
  const mirror = i.mirror;
  const t = setTimeout(() => { void mirror?.command('Browser.setDownloadBehavior', { behavior: 'deny' }); }, 2500);
  t.unref?.();
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(body);
}

/** Started with the server, so its port is known before any spawn writes its argv. */
export async function startPanelEndpoint(): Promise<number | null> {
  if (endpoint) return endpoint.port;
  const server = createServer((req, res) => { void handleLazyHit(req, res, endpoint?.port ?? -1).catch(() => { if (!res.headersSent) { res.writeHead(500); res.end(); } }); });
  const port = await new Promise<number | null>((resolve) => {
    server.once('error', () => resolve(null));
    server.listen(0, '127.0.0.1', () => {
      const a = server.address();
      resolve(a && typeof a === 'object' ? a.port : null);
    });
  });
  if (!port) return null;
  server.unref();
  endpoint = { server, port, release: claimOwnedPort(port) };
  return port;
}

export function stopPanelEndpoint(): void {
  if (!endpoint) return;
  endpoint.release();
  endpoint.server.close();
  endpoint = null;
  tokens.clear();
}

/** One main-Super spawn's door: the endpoint URL its Playwright attaches to, retired on dispose. */
export function mintPanelToken(root: string): { endpoint: string; retire: () => void } | null {
  if (!endpoint) return null;
  const token = randomBytes(32).toString('hex');
  tokens.set(token, keyOf(root));
  let retired = false;
  return {
    endpoint: `http://127.0.0.1:${endpoint.port}/${token}`,
    retire: () => { if (!retired) { retired = true; tokens.delete(token); } },
  };
}

/** Tests only. */
export function resetPanelForTests(): void {
  for (const i of insts.values()) { stopProcess(i); dropCloseWanted(i); if (i.idleTimer) clearInterval(i.idleTimer); if (i.unwatchTimer) clearTimeout(i.unwatchTimer); }
  insts.clear();
  stopPanelEndpoint();
}
