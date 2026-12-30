/**
 * Tauri-aware helpers. Every Tauri import is dynamic so the plain browser build
 * (and `npm run build`, which has no Tauri runtime) never fails when the desktop
 * APIs are absent. Outside the desktop app these fall back to web behaviour.
 */
import type { BackgroundThrottlingPolicy } from '@tauri-apps/api/window';
import { checklistWindowLabel } from './checklistStore';
import { showWebviewConfirm } from './confirmDialog';
import type { BoardFocus, DesignShown } from './designShown';

/**
 * The shell of every window that can hold a project's chats (a project window, the Launcher
 * rebuilt here), the same as the `main` window lib.rs builds (`launcher_builder`):
 *  - an overlay title bar, so the app's own header IS the title bar;
 *  - no OS drag/drop handler (it swallows the webview's HTML5 drag events: Kanban);
 *  - never suspended while hidden (macOS 14+): the server's chat sockets ask this page to open
 *    a delegated child, close an ended one, answer a card, and WebKit's default left those
 *    frames 36 s to 284 s unread in a hidden window (field 2026-11-30, window-open.log).
 */
const PROJECT_WINDOW_SHELL = {
  titleBarStyle: 'overlay',
  hiddenTitle: true,
  dragDropEnabled: false,
  backgroundThrottling: 'disabled' as BackgroundThrottlingPolicy,
} as const;

/** True only inside the Tauri v2 webview (the desktop shell). */
export function isDesktop(): boolean {
  return !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
}

/**
 * Interactive controls that a title-bar gesture must never hijack — a mousedown
 * on any of these starts neither a window drag nor a double-click maximize.
 * Single-sourced so the exempt set stays in lock-step across the three gestures.
 */
const DRAG_EXEMPT_SELECTOR = 'button, input, a, select, textarea, [role="button"], [data-no-drag]';

/** True when `target` is (or is inside) a control that title-bar gestures must ignore. */
function isDragExempt(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(DRAG_EXEMPT_SELECTOR) !== null;
}

/**
 * Cached `@tauri-apps/api/window` module. The drag gesture is latency-critical:
 * `startDragging()` only works while the mouse button is still down, and on a
 * quick flick the button is up within ~100ms — a cold dynamic import can lose
 * that race, making the drag silently do nothing. `startTitleBarDrag` warms this
 * on mousedown so the threshold-crossing call resolves from cache.
 */
let windowApiPromise: Promise<typeof import('@tauri-apps/api/window')> | null = null;
function windowApi(): Promise<typeof import('@tauri-apps/api/window')> {
  if (!windowApiPromise) {
    windowApiPromise = import('@tauri-apps/api/window');
    // A failed load must not poison every future gesture — retry next time.
    windowApiPromise.catch(() => { windowApiPromise = null; });
  }
  return windowApiPromise;
}

/**
 * Pre-load the window module without needing it yet. Call on pointer-DOWN in any
 * surface that may hand off to `dragWindowNow()` later in the same gesture:
 * `startDragging()` only works while the button is still held, and a cold dynamic
 * import can lose that race on a quick flick.
 */
export function warmWindowApi(): void {
  if (!isDesktop()) return;
  void windowApi().catch(() => { /* retried on the next gesture */ });
}

/**
 * Start dragging the current window from a title-bar mousedown.
 *
 * Why this exists instead of `data-tauri-drag-region`: our windows are created
 * with `dragDropEnabled: false` (so the Kanban HTML5 drag-and-drop
 * works — see `openVaultWindow`). On Tauri v2 / wry that same flag also disables
 * the built-in `data-tauri-drag-region` handler, so the custom title bar became
 * un-draggable. We re-implement dragging manually: a left-button mousedown on
 * the bar (but NOT on an interactive control) calls `startDragging()`.
 *
 * No-op outside the desktop shell, so the web/dev build is unaffected.
 */
export async function startWindowDrag(target: EventTarget | null): Promise<void> {
  if (!isDesktop()) return;
  // Never hijack a click meant for a control (buttons, inputs, links, etc.).
  if (isDragExempt(target)) return;
  await dragWindowNow();
}

/**
 * Hand the current pointer-down straight to the native window drag, WITHOUT the
 * `[data-no-drag]` check.
 *
 * For surfaces that opt out of the page-wide drag handle because they own their
 * own pointer gestures, but that can still tell — from the gesture itself — that
 * this particular drag was meant for the window. The Space launcher is the case
 * this exists for: its sky spins on horizontal drag, so a vertical drag on empty
 * sky means nothing to it and moves the window instead (the Space covers the
 * whole launcher below the top bar, so without this there is almost nothing left
 * to grab). Callers own the "is this really a window drag?" decision.
 */
export async function dragWindowNow(): Promise<void> {
  if (!isDesktop()) return;
  try {
    const { getCurrentWindow } = await windowApi();
    await getCurrentWindow().startDragging();
  } catch (err) {
    // NEVER silent. This catch used to be bare, and it cost a real bug: a
    // window's label matched no capability, so `startDragging()`
    // was denied by the ACL and swallowed here — the window simply would not
    // move, with nothing in the console to say why. A permission gap is a
    // developer error, not an expected condition; it belongs on the record even
    // though the gesture itself must still fail soft.
    console.warn('[desktop] startDragging() was rejected — is this window label in a capability?', err);
  }
}

/**
 * Close the current window. Used by the relaunch flow: after the server has
 * detached the `open <app>` relauncher, closing this window quits the app so the
 * freshly-swapped bundle is what re-opens. `core:window:allow-close` is already
 * granted in the capability. No-op (and harmless) outside the desktop shell.
 */
export async function closeCurrentWindow(): Promise<void> {
  if (!isDesktop()) return;
  try {
    const { getCurrentWindow } = await windowApi();
    await getCurrentWindow().close();
  } catch { /* ACL / non-desktop — ignore */ }
}

/** The Assistant notch panel's window label (NOTCH_LABEL in desktop/src-tauri/src/assistant.rs). */
export const NOTCH_WINDOW_LABEL = 'assistant';

/**
 * Quit the whole app — the update relaunch flow needs a real quit. After the server
 * has armed its detached `open <app>` relauncher, quitting tears down the stale
 * server and the reopened (swapped) bundle spawns a fresh one. No-op off-desktop.
 *
 * The shell's `quit_app` exits without closing a single window. Closing windows is
 * NOT a quit any more: the notch panel refuses to close (closing it aborted the
 * whole app, crash 2026-10-07), so the app would stay up and the relauncher's
 * `open` would only bring the OLD build forward.
 *
 * An older shell has no `quit_app`; there closing every window is still the only
 * quit. The notch goes last so every project window is already closed cleanly.
 */
export async function quitApp(): Promise<void> {
  if (!isDesktop()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('quit_app');
    return;
  } catch { /* older shell — close every window instead */ }
  try {
    const mod = await import('@tauri-apps/api/webviewWindow');
    const WW = mod.WebviewWindow as unknown as {
      getAll?: () => Promise<Array<{ label: string; close: () => Promise<void> }>>;
    };
    const wins = WW.getAll ? await WW.getAll() : [];
    if (wins.length > 0) {
      const { first, last } = closeOrder(wins);
      await Promise.all(first.map((w) => w.close().catch(() => { /* already gone */ })));
      await Promise.all(last.map((w) => w.close().catch(() => { /* already gone */ })));
      return;
    }
  } catch { /* fall through to single-window close */ }
  await closeCurrentWindow();
}

/** Split windows for an old shell's quit: everything else first, the notch last. */
export function closeOrder<W extends { label: string }>(wins: W[]): { first: W[]; last: W[] } {
  return {
    first: wins.filter((w) => w.label !== NOTCH_WINDOW_LABEL),
    last: wins.filter((w) => w.label === NOTCH_WINDOW_LABEL),
  };
}

/**
 * Minimal structural shape of a mousedown event — satisfied by BOTH the DOM
 * `MouseEvent` and React's synthetic `MouseEvent`, so this module stays free of
 * React types while still being callable straight from a JSX `onMouseDown`.
 */
interface DragMouseEvent {
  button: number;
  target: EventTarget | null;
  clientX: number;
  clientY: number;
}

/**
 * Title-bar drag gesture, shared by the vault Header and the Launcher top bar.
 *
 * Drag starts ONLY after the pointer moves past a 4px threshold, so plain clicks
 * and double-clicks are NOT forwarded to the native window (which would trigger
 * native zoom on top of our own double-click-maximize). Interactive controls
 * (and anything marked `[data-no-drag]`) never start a drag. No-op off-desktop.
 */
export function startTitleBarDrag(e: DragMouseEvent): void {
  if (!isDesktop()) return;
  if (e.button !== 0) return;
  const target = e.target;
  if (isDragExempt(target)) return;
  // Warm the Tauri module NOW, while the pointer is still inside the 4px
  // threshold — by the time the drag actually starts the import is a cache hit,
  // so a fast flick can't out-race the module load.
  warmWindowApi();
  const sx = e.clientX;
  const sy = e.clientY;
  const onMove = (me: MouseEvent) => {
    if (Math.abs(me.clientX - sx) > 4 || Math.abs(me.clientY - sy) > 4) {
      cleanup();
      void startWindowDrag(target);
    }
  };
  const cleanup = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', cleanup);
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', cleanup);
}

/** Toggle maximize on a title-bar double-click (standard macOS behaviour). */
export async function toggleMaximizeWindow(target: EventTarget | null): Promise<void> {
  if (!isDesktop()) return;
  if (isDragExempt(target)) return;
  try {
    const { getCurrentWindow } = await windowApi();
    await getCurrentWindow().toggleMaximize();
  } catch { /* ACL / non-desktop — ignore */ }
}

/**
 * Bounce the app's Dock icon to say "something here is blocked on you".
 *
 * `Critical` (not `Informational`) because the thing that raises this is a question
 * Claude cannot proceed past: macOS bounces the icon until you activate the app,
 * whereas Informational bounces exactly once and is easy to miss while you're in
 * another window. AppKit itself no-ops the request when dreamcontext is ALREADY the
 * active app and cancels it the moment you switch back, so there is nothing to
 * clear afterwards — the bounce only ever exists while you're away.
 *
 * macOS-shaped but not macOS-gated: on Windows the same call flashes the taskbar
 * button, which is the same message in that platform's language. No-op off-desktop.
 */
export async function bounceDockIcon(): Promise<void> {
  if (!isDesktop()) return;
  try {
    const { getCurrentWindow, UserAttentionType } = await windowApi();
    await getCurrentWindow().requestUserAttention(UserAttentionType.Critical);
  } catch { /* ACL / non-desktop — ignore */ }
}

/**
 * Post a native OS notification banner. Resolves `true` only when one was actually
 * handed to the OS, so callers can fall back to the browser's own Notification API.
 *
 * The permission dance is kept even though the plugin's DESKTOP backend answers both
 * `isPermissionGranted` and `requestPermission` with a flat "granted": macOS has no
 * per-app opt-in to ask for up front — whether a banner is drawn is decided at delivery
 * time by System Settings → Notifications for the bundled app. The calls are what the
 * browser and mobile backends genuinely need, and they cost one IPC round-trip.
 *
 * Delivery requires the BUNDLED `.app` (mac-notification-sys resolves the bundle
 * identifier through LaunchServices), so an unbundled `tauri dev` run may post nothing.
 * That's why this returns a boolean instead of throwing: the chime and the Dock bounce
 * still carry the signal on their own.
 */
export async function sendDesktopNotification(title: string, body: string): Promise<boolean> {
  if (!isDesktop()) return false;
  try {
    const { isPermissionGranted, requestPermission, sendNotification } =
      await import('@tauri-apps/plugin-notification');
    if (!(await isPermissionGranted()) && (await requestPermission()) !== 'granted') return false;
    sendNotification({ title, body });
    return true;
  } catch {
    return false; // plugin absent (older shell) / ACL — the chime and bounce still fired
  }
}

/**
 * Open the native macOS picker via the shell's own `pick_paths` command.
 *
 * NOT `@tauri-apps/plugin-dialog`: that plugin's rfd backend reads
 * `+[NSOpenPanel openPanel]` through a non-null-typed binding, so on the days
 * AppKit hands back nil it panicked — and the desktop shell builds with
 * `panic = "abort"`, so the whole app died mid-pick. `pick_paths` guards the nil
 * and rejects instead. Resolves to [] when the user cancels; rejects only when
 * the picker genuinely could not be shown — see {@link pickSafely}.
 */
async function pickNative(directory: boolean, multiple: boolean): Promise<string[]> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string[]>('pick_paths', { directory, multiple });
}

/**
 * The last reason the native picker refused to open, for call sites that have an
 * error channel to show it in (the rest degrade to "nothing got picked"). Set on
 * every failure and cleared on every successful open, so it always describes the
 * most recent attempt.
 */
let lastPickerError: string | null = null;

/** Message from the most recent failed picker attempt, or null if it worked. */
export function pickerError(): string | null {
  return lastPickerError;
}

export interface ConfirmOptions {
  /** The question, as the sheet's bold first line. */
  title: string;
  /** The consequence, in smaller type under it. Optional but usually the point. */
  body?: string;
  /** Label for the affirmative button (default "OK"). It is the DEFAULT button. */
  confirmLabel?: string;
  /** Label for the negative button (default "Cancel"). */
  cancelLabel?: string;
  /** Draw it as a critical alert — for deletes and anything unrecoverable. */
  destructive?: boolean;
}

/**
 * Ask the user to confirm, and resolve to whether they did.
 *
 * ALWAYS USE THIS INSTEAD OF `window.confirm` in dashboard code. `window.confirm`
 * is not merely discouraged here, it is BROKEN in the desktop app and broken
 * silently: wry's `WKUIDelegate` implements none of WebKit's JavaScript panel
 * methods, and WebKit's documented behaviour for a delegate that doesn't is to
 * show no dialog and return `false`. So `if (!window.confirm(…)) return;` inside
 * the app is an unconditional early return — the button does nothing, with no
 * error anywhere. In a browser tab the identical code works, which is exactly
 * why it survived so long.
 *
 * Inside the app this prefers the shell's native `confirm_dialog` sheet, which
 * looks and behaves like macOS. Everywhere else — and whenever that call fails —
 * it falls back to {@link showWebviewConfirm}, a dialog the dashboard renders
 * itself out of plain DOM.
 *
 * That fallback is the load-bearing part, not a browser nicety. The app shell is
 * INSTALLED separately from the dashboard, which the CLI serves over http and
 * updates on its own cadence, so a user on an older `.app` runs today's JS
 * against a shell where `invoke('confirm_dialog')` rejects with "command not
 * found". Falling back to `window.confirm` there put us straight back into the
 * dead-button failure above — every confirmation silently answering "no" — which
 * is exactly the bug reported against task delete. Owning the DOM means the
 * confirmation cannot depend on which shell build the user happens to have.
 *
 * Fails CLOSED throughout: a dismissal, an Escape, or a dialog that could not be
 * presented at all is `false`. A confirmation that cannot be shown must never
 * read as consent.
 */
export async function confirmAction(opts: ConfirmOptions): Promise<boolean> {
  const { title, body, confirmLabel, cancelLabel, destructive } = opts;
  if (isDesktop()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<boolean>('confirm_dialog', {
        title,
        body,
        confirmLabel,
        cancelLabel,
        destructive,
      });
    } catch (err) {
      // An older shell has no such command. Expected, recoverable, and NOT a
      // reason to swallow the user's click — fall through to our own dialog.
      console.warn('[confirm] native confirmation unavailable, using the in-app dialog:', err);
    }
  }
  return showWebviewConfirm({ title, body, confirmLabel, cancelLabel, destructive });
}

/** Pickers this page has open right now (each one is a sheet on this window). */
let pickersOpen = 0;

/**
 * Is a native picker open on this window? The picker is a sheet: it takes the window's focus
 * and its clicks can land outside the window's frame, so a surface that folds itself on focus
 * loss or an outside click (the Assistant notch) must hold still while one is up.
 */
export function pickerOpen(): boolean {
  return pickersOpen > 0;
}

/**
 * The picker in a SEPARATE process on the Mac (`POST /api/agent/pick-paths`, osascript's
 * `choose file` / `choose folder`). The browser dashboard's picker, and the desktop's second try
 * when AppKit refuses this process a panel: `+[NSOpenPanel openPanel]` can come back nil in a
 * long-lived app and every in-process retry then fails the same way (owner 2026-10-29: "file
 * picking mostly does not work"). Resolves [] on cancel; throws when it could not open.
 */
async function pickInSeparateProcess(directory: boolean, multiple: boolean): Promise<string[]> {
  const res = await fetch('/api/agent/pick-paths', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ directory, multiple }),
  });
  const data = await res.json().catch(() => ({})) as { paths?: unknown; message?: unknown };
  if (!res.ok) {
    throw new Error(typeof data.message === 'string' && data.message ? data.message : `The file picker could not be opened (${res.status}).`);
  }
  return Array.isArray(data.paths) ? data.paths.filter((p): p is string => typeof p === 'string') : [];
}

/**
 * Run a picker, recording — never throwing — a failure to present it. The desktop app tries its
 * own sheet first and falls back to the separate-process picker; a browser has only the latter.
 */
async function pickSafely(directory: boolean, multiple: boolean): Promise<string[]> {
  pickersOpen += 1;
  try {
    let picked: string[];
    if (isDesktop()) {
      try {
        picked = await pickNative(directory, multiple);
      } catch (err) {
        console.warn('[picker] native panel refused, using the separate-process picker:', err instanceof Error ? err.message : String(err));
        picked = await pickInSeparateProcess(directory, multiple);
      }
    } else {
      picked = await pickInSeparateProcess(directory, multiple);
    }
    lastPickerError = null;
    return picked;
  } catch (err) {
    lastPickerError = err instanceof Error ? err.message : String(err);
    console.error('[picker] file picker failed:', lastPickerError);
    return [];
  } finally {
    pickersOpen -= 1;
  }
}

/**
 * Pick a folder. In the desktop app this is the native macOS folder picker; in a
 * browser (dev) it falls back to a prompt so the flow is still exercisable.
 * Returns the chosen absolute path, or null if the user cancelled.
 */
export async function openFolderPicker(): Promise<string | null> {
  if (isDesktop()) {
    const [selected] = await pickSafely(true, false);
    return selected ?? null;
  }
  const entered = window.prompt('Enter an absolute path to a dreamcontext project:');
  return entered && entered.trim() ? entered.trim() : null;
}

/**
 * Pick one or more FILES (multi-select), returning their absolute paths — real on-disk paths, so
 * callers can hand them straight to a Claude session (no byte upload needed, unlike a web view
 * drag-drop which hides the OS path). The desktop app's own sheet, else the separate-process
 * picker (also the browser dashboard's). Returns [] if the user cancelled or nothing could open
 * (see {@link pickerError}).
 */
export async function pickFiles(): Promise<string[]> {
  return pickSafely(false, true);
}

/** Pick ONE file (the panel refuses a second, so none is silently dropped). Null: cancelled, or
 *  the picker could not open; {@link pickerError} tells which. */
export async function pickFile(): Promise<string | null> {
  const [picked] = await pickSafely(false, false);
  return picked ?? null;
}

/**
 * Pick one or more FOLDERS (multi-select), returning their absolute paths. A separate call from
 * {@link pickFiles} because NSOpenPanel exposes "choose directories" as a flag — one native panel
 * cannot offer files AND folders mixed. Returns [] if the user cancelled or picked nothing.
 */
export async function pickFolders(): Promise<string[]> {
  return pickSafely(true, true);
}

/**
 * Structural shape of a freshly-built `WebviewWindow` — just the `once` we await.
 * Avoids a value import of the Tauri type into the plain browser build.
 */
interface CreatableWindow {
  once(event: string, cb: (e: { payload: unknown }) => void): Promise<unknown>;
}

/** Resolve once a new `WebviewWindow` reports created; reject on its error event. */
function awaitWindowCreated(win: CreatableWindow, what: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    void win.once('tauri://created', () => resolve());
    void win.once('tauri://error', (e) =>
      reject(new Error(`${what} window create failed: ${String(e.payload)}`)),
    );
  });
}

/**
 * Vault window label — single-sourced so a second caller can derive the SAME
 * target a vault window was actually created under without duplicating the
 * sanitizer (the checklist submit bridge does exactly this: it `emitTo`s a
 * vault window by label, and drift here would make a submit miss silently).
 *
 * Deliberately LOSSY: `vault-a.b` and `vault-a-b` already collide for window
 * REUSE, a pre-existing quirk of this sanitizer, not something to fix here —
 * tightening it would orphan the label of every currently-open vault window.
 */
export function vaultWindowLabel(name: string): string {
  return `vault-${name.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

/**
 * Open a vault in its OWN window. Each project keeps a single persistent window:
 * if it's already open we FOCUS it (never spawn a duplicate), otherwise we build
 * it. Either way the caller's current window is left untouched — switching to
 * project A from project B must not close B. In a browser it opens a new tab
 * pinned to that vault via the `?vault=` param.
 *
 * `at` (logical px) builds a NEW window straight at that frame — a tiled window must never
 * load at the default size and then move. An already-open window is not moved by it.
 */
export async function openVaultWindow(
  name: string,
  at?: { x: number; y: number; width: number; height: number },
  opts: { open?: string; start?: StartIntent } = {},
): Promise<'focused' | 'created' | 'browser'> {
  // `open` is a `dreamcontext://` link the NEW window routes once its project is up (App.tsx
  // reads it back off the URL). An already-open window never sees it — the caller learns that
  // from the `'focused'` answer and hands the link over by event instead.
  const openParam = opts.open ? `&open=${encodeURIComponent(opts.open)}` : '';
  // `start` asks the new window to open a chat with a FIXED intent (the onboarding hand-off).
  // Only this function writes it; the OS link path never does. A `'focused'` answer means an
  // already-open window will not see it, so the caller follows up with `emitStartIntent`.
  const startParam = opts.start && isStartIntent(opts.start) ? `&start=${opts.start}` : '';
  const url = `/?vault=${encodeURIComponent(name)}${openParam}${startParam}`;
  if (isDesktop()) {
    // Use the BUILT-IN WebviewWindow API (governed by the granted
    // `core:webview:allow-create-webview-window` permission) rather than a custom
    // Rust command — custom commands are rejected by the ACL on remote-loaded
    // pages ("not allowed by ACL"), but core permissions pass.
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const label = vaultWindowLabel(name);
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      // Already open — surface the existing window instead of opening another.
      await existing.setFocus();
      return 'focused';
    }
    // Use an ABSOLUTE URL on the same origin (the Node dashboard server). A
    // relative URL would resolve against Tauri's bundled frontendDist
    // (the "starting…" placeholder), not the real dashboard.
    const win = new WebviewWindow(label, {
      url: `${window.location.origin}${url}`,
      title: `dreamcontext — ${name}`,
      ...(at ?? { width: 1280, height: 800 }),
      ...PROJECT_WINDOW_SHELL,
    });
    await awaitWindowCreated(win, `vault "${name}"`);
    return 'created';
  }
  window.open(url, '_blank');
  return 'browser';
}

/** The fixed intents a project window can be asked to start with. Closed on purpose.
 *  `super-landing` (plan ilk-acilis C8): onboarding landed this project; turn its Super Agent on
 *  quietly and show its stage. It carries no fields and starts no agent turn. */
export type StartIntent = 'initializer' | 'super-landing';

/** The closed set, as a guard for values read off a URL or an event. */
export function isStartIntent(v: unknown): v is StartIntent {
  return v === 'initializer' || v === 'super-landing';
}

/** Tauri event carrying a start intent to a project window that is already open. */
export const START_INTENT_EVENT = 'dreamcontext-start-intent';

/** What {@link emitStartIntent} broadcasts. The receiving window filters by `vault` and `nonce`. */
export interface StartIntentPayload {
  vault: string;
  intent: StartIntent;
  nonce: string;
}

/**
 * Hand a start intent to a project window that is ALREADY open (`openVaultWindow` answered
 * `'focused'`, so the `start` URL param never reached it). Broadcast rather than targeted: with
 * several projects per window the holder is not derivable from the vault name, and only the
 * window holding `vault` accepts it (see `acceptStartIntent`); the nonce stops a double start.
 * Resolves false off-desktop or when the event API is unavailable.
 */
export async function emitStartIntent(vault: string, intent: StartIntent): Promise<boolean> {
  if (!isDesktop()) return false;
  const payload: StartIntentPayload = { vault, intent, nonce: newNonce() };
  try {
    const { emit } = await import('@tauri-apps/api/event');
    await emit(START_INTENT_EVENT, payload);
    return true;
  } catch {
    return false; // event API unavailable (ACL / older shell): the caller shows its notice
  }
}

function newNonce(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Focus an already-open window by its REAL Tauri label — the one half of "this project is
 * already open in another window, surface it instead of opening it twice" that has to happen
 * over there rather than here. The label comes from `windowRegistry.ts`, not from
 * {@link vaultWindowLabel}: with several projects per window, a label derived from a vault
 * name no longer names the window that holds it.
 *
 * Resolves `false` on every miss — no such window, an ACL denial, or off-desktop — because
 * every one of those means the same thing to the caller ("couldn't surface it, do something
 * else"), and the registry it came from is allowed to be stale by design.
 */
export async function focusWindow(label: string): Promise<boolean> {
  if (!isDesktop() || !label) return false;
  try {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const win = await WebviewWindow.getByLabel(label);
    if (!win) return false;
    await win.setFocus();
    return true;
  } catch {
    return false; // ACL / window died between the lookup and the focus
  }
}

/**
 * Bring THIS window to the front: un-minimise it, show it, focus it. What a window does when a
 * clicked link lands in it — the owner asked for "the window I already have", and a minimised
 * one is still the one they have. Each step is best-effort: a step the ACL refuses must not stop
 * the next one, and none of them is worth failing the landing over.
 */
export async function focusThisWindow(): Promise<void> {
  if (!isDesktop()) return;
  try {
    const { getCurrentWindow } = await windowApi();
    const win = getCurrentWindow();
    await win.unminimize().catch(() => { /* not minimised / ACL */ });
    await win.show().catch(() => { /* already visible / ACL */ });
    await win.setFocus();
  } catch (err) {
    console.warn('[desktop] could not bring this window forward:', err);
  }
}

/**
 * The key the shell holds for the owner's own windows (the notch, the Launcher, a project window),
 * sent on every decision made in his name (`api.ownerPost`: the notch's answer, the Apps page's
 * Share, install, update, settings, uninstall). Asked for on every click, so no page keeps it.
 * Null outside the app, in another window (inbox, viewer, checklist), or on a shell too old to hand
 * it to this window, where the server refuses the click as `owner_page_only`.
 */
export async function ownerKey(): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<string>('owner_key');
  } catch (err) {
    // The click goes on without it and the server refuses; the reason stays findable here.
    console.warn('[desktop] no owner key for this window:', err);
    return null;
  }
}

/**
 * Pin (or unpin) the CURRENT window above every app. Always-on-top alone only floats a window
 * on the macOS Space it was opened on, so a pinned checklist vanished the moment the user
 * switched desktop or went into a full-screen app; the shell's `set_pinned` also makes it join
 * every Space and sit beside full-screen apps. An older `.app` has no such command — it falls
 * back to plain always-on-top there, the old behaviour, rather than not pinning at all.
 */
export async function pinCurrentWindow(pinned: boolean): Promise<void> {
  if (!isDesktop()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('set_pinned', { pinned });
    return;
  } catch { /* older shell: no set_pinned — fall through */ }
  try {
    const { getCurrentWindow } = await windowApi();
    await getCurrentWindow().setAlwaysOnTop(pinned);
  } catch { /* ACL / non-desktop — the toggle still flips visually */ }
}

/**
 * Open the pinned checklist window for one project's checklist `id`. Mirrors
 * `openVaultWindow` exactly: focus an already-open window instead of spawning a
 * duplicate, otherwise build a new always-on-top window at the same dashboard
 * origin. Runs under the narrow `checklist-window` capability (see
 * `desktop/src-tauri/capabilities/checklist.json`), not the app-wide default —
 * this is the one window that renders agent-authored markdown and can hold a
 * pasted secret, so it gets none of the shell/global-shortcut permissions the
 * default capability grants every other window.
 *
 * The window makes zero API calls and never calls `setActiveVault` — `vault`
 * here is purely a storage-key / event-target selector, read back out of the
 * URL by `ChecklistWindow` to look up its `ChecklistEnvelope` (checklistStore.ts).
 */
export async function openChecklistWindow(id: string, vault: string, bind?: ChecklistNonceBinding): Promise<void> {
  // EVERY open mints a fresh single-use nonce (K4 checklist relay) and revokes the one before it,
  // a focus of an already-open window included. It travels in the URL FRAGMENT (`#n=`), which
  // never reaches the server or its logs; this window's submit relay forwards a checklist submit
  // only when it carries it, and spends it before any await.
  const nonce = mintChecklistNonce(vault, id, bind ?? { postingSession: '', spec: null });
  const fragment = `#n=${encodeURIComponent(nonce)}`;
  if (isDesktop()) {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const label = checklistWindowLabel(vault, id);
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      // Hand the new nonce to THAT window only (targeted; the window listens on itself).
      try {
        const { emitTo } = await import('@tauri-apps/api/event');
        await emitTo(label, CHECKLIST_NONCE_EVENT, { checklistId: id, nonce });
      } catch { /* its old nonce is revoked either way: its submit then says "Reopen from the card" */ }
      await existing.setFocus();
      return;
    }
    const win = new WebviewWindow(label, {
      url: `${window.location.origin}/?checklist=${encodeURIComponent(id)}&vault=${encodeURIComponent(vault)}${fragment}`,
      title: 'dreamcontext — checklist',
      width: 380,
      height: 560,
      minWidth: 300,
      minHeight: 260,
      alwaysOnTop: true,
      visibleOnAllWorkspaces: true,
      resizable: true,
      titleBarStyle: 'overlay',
      hiddenTitle: true,
      dragDropEnabled: false,
    });
    await awaitWindowCreated(win, `checklist "${id}"`);
    return;
  }
  window.open(`/?checklist=${encodeURIComponent(id)}&vault=${encodeURIComponent(vault)}${fragment}`, '_blank');
}

// ─── The checklist relay's nonce (sahip-karti-yerinde K4) ────────────────────────────────────

/** The event that hands an already-open checklist window its new nonce. */
export const CHECKLIST_NONCE_EVENT = 'dream://checklist-nonce';

/** What one checklist open is bound to: the record its submit is for (the posting session and,
 *  when the server has it, the cardRef) and the spec the vault window drew. */
export interface ChecklistNonceBinding {
  postingSession: string;
  cardRef?: string;
  spec: import('./chatViewSpec').ChecklistViewSpec | null;
}
interface HeldNonce extends ChecklistNonceBinding { vault: string; checklistId: string; nonce: string }

/** Live nonces of THIS vault window, in memory only (a reload loses them: "Reopen from the card"). */
const checklistNonces = new Map<string, HeldNonce>();
const nonceKey = (vault: string, id: string): string => `${vault}\u0000${id}`;

function randomNonce(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** Mint the nonce for one open of checklist `id`, revoking the one before it. */
export function mintChecklistNonce(vault: string, id: string, bind: ChecklistNonceBinding): string {
  const nonce = randomNonce();
  checklistNonces.set(nonceKey(vault, id), { ...bind, vault, checklistId: id, nonce });
  return nonce;
}

/**
 * Spend a submit's nonce, SYNCHRONOUSLY (call it before any await): it is gone from the first
 * time it is seen, whether the submit then succeeds or fails, so no frame that also heard the
 * event can use it again. Null for no nonce, a wrong one, a spent one or another checklist's.
 */
export function spendChecklistNonce(vault: string, id: string, nonce: unknown): ChecklistNonceBinding | null {
  const key = nonceKey(vault, id);
  const held = checklistNonces.get(key);
  if (!held || typeof nonce !== 'string' || nonce.length !== held.nonce.length) return null;
  let diff = 0;
  for (let i = 0; i < nonce.length; i++) diff |= nonce.charCodeAt(i) ^ held.nonce.charCodeAt(i);
  if (diff !== 0) return null;
  checklistNonces.delete(key);
  return { postingSession: held.postingSession, ...(held.cardRef ? { cardRef: held.cardRef } : {}), spec: held.spec };
}

/** The nonce a checklist window was opened with (its URL fragment `#n=`). */
export function checklistNonceFromHash(hash: string): string | null {
  const m = /(?:^#|&)n=([^&]+)/.exec(hash);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

/** Tests only. */
export function _resetChecklistNonces(): void {
  checklistNonces.clear();
}

/**
 * The label of the viewer window for one document: `viewer-<hash>`, stable for the same vault and
 * path, so a second click on the same banner focuses the window it already opened instead of
 * stacking a twin. Hashed rather than sanitised because a path is long and a Tauri label only
 * takes `[a-zA-Z0-9-/:_]`; FNV-1a is plenty for telling a handful of open documents apart.
 */
export function viewerWindowLabel(vault: string, projectPath: string): string {
  let hash = 0x811c9dc5;
  const input = `${vault}\n${projectPath}`;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `viewer-${hash.toString(16).padStart(8, '0')}`;
}

/**
 * Open one document in a small dreamcontext window, rendered formatted (markdown with its
 * images, a picture, a PDF) — the answer to "a banner opened the report in VS Code and I could not
 * see the charts". Mirrors {@link openChecklistWindow}: focus the window this document already
 * has, otherwise build one at the dashboard's origin.
 *
 * Runs under the narrow `viewer-*` capability (drag, close, focus, nothing else): it renders
 * agent-authored markdown, so it may not emit events, build windows or call custom commands.
 * `projectPath` is PROJECT-relative (`_dream_context/automations/…`), the same spelling the
 * file route reads.
 */
export async function openViewerWindow(vault: string, projectPath: string): Promise<void> {
  const query = `/?viewer=${encodeURIComponent(projectPath)}&vault=${encodeURIComponent(vault)}`;
  if (isDesktop()) {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const label = viewerWindowLabel(vault, projectPath);
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      await existing.setFocus();
      return;
    }
    const win = new WebviewWindow(label, {
      url: `${window.location.origin}${query}`,
      title: `dreamcontext — ${projectPath.split('/').pop() || projectPath}`,
      width: 760,
      height: 860,
      minWidth: 420,
      minHeight: 320,
      resizable: true,
      titleBarStyle: 'overlay',
      hiddenTitle: true,
      dragDropEnabled: false,
    });
    await awaitWindowCreated(win, `viewer "${projectPath}"`);
    return;
  }
  window.open(query, '_blank');
}

/** One picture of a presentation in its own window: a project file is drawn, a web page only named. */
export interface PresentWindowSlide { id: string; title: string; label: string; path?: string; href?: string; design?: { screens: DesignShown[] }; focus?: BoardFocus }
export interface PresentWindowPayload { name: string; slides: PresentWindowSlide[]; pair: boolean; at: number }

/** A presentation's own window label: under the narrow `viewer-*` capability (drag, close, focus). */
export function presentWindowLabel(vault: string, key: string): string {
  return viewerWindowLabel(vault, `present\n${key}`).replace(/^viewer-/, 'viewer-present-');
}

/**
 * A presentation tab taken to its own window (owner 25 Nov: "O tablar window halinde de
 * olabilmeli"). Read only, like the document viewer: its pictures, ← →, Tek / Yan yana. Returns
 * how to close it from the main window and calls `onClosed` once when it goes away by itself.
 */
export async function openPresentWindow(vault: string, key: string, payload: PresentWindowPayload, onClosed: () => void): Promise<{ close: () => void }> {
  const query = `/?present=${encodeURIComponent(JSON.stringify(payload))}&vault=${encodeURIComponent(vault)}`;
  if (isDesktop()) {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const label = presentWindowLabel(vault, key);
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) await existing.destroy().catch(() => undefined);
    const win = new WebviewWindow(label, {
      url: `${window.location.origin}${query}`,
      title: payload.name,
      width: 1100,
      height: 780,
      minWidth: 420,
      minHeight: 320,
      resizable: true,
      titleBarStyle: 'overlay',
      hiddenTitle: true,
      dragDropEnabled: false,
    });
    let done = false;
    let closing = false;
    void win.once('tauri://destroyed', () => { if (!done) { done = true; if (!closing) onClosed(); } });
    await awaitWindowCreated(win, `presentation "${payload.name}"`);
    return { close: () => { closing = true; void win.destroy().catch(() => undefined); } };
  }
  const w = window.open(query, '_blank');
  // A blocked popup is no window: the tab stays where it is (never closed for him).
  if (!w) throw new Error('the presentation window was blocked');
  let closing = false;
  const timer = window.setInterval(() => {
    if (!w || w.closed) { window.clearInterval(timer); if (!closing) onClosed(); }
  }, 1000);
  return { close: () => { closing = true; window.clearInterval(timer); w?.close(); } };
}

/** The Notifications window's one label: there is only ever one inbox. */
export const INBOX_WINDOW_LABEL = 'inbox';

/**
 * Open the small Notifications window — where a banner with no in-app place of its own lands,
 * listing the recent banners so each one can still be followed. Focuses the one that is open.
 */
export async function openInboxWindow(): Promise<void> {
  if (isDesktop()) {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const existing = await WebviewWindow.getByLabel(INBOX_WINDOW_LABEL);
    if (existing) {
      await existing.setFocus();
      return;
    }
    const win = new WebviewWindow(INBOX_WINDOW_LABEL, {
      url: `${window.location.origin}/?inbox=1`,
      title: 'dreamcontext — notifications',
      width: 420,
      height: 640,
      minWidth: 320,
      minHeight: 280,
      resizable: true,
      titleBarStyle: 'overlay',
      hiddenTitle: true,
      dragDropEnabled: false,
    });
    await awaitWindowCreated(win, 'notifications');
    return;
  }
  window.open('/?inbox=1', '_blank');
}

/**
 * Return to the Launcher (home) window — used by the ⌘P switcher's "Launcher" row.
 *
 * The Launcher is the persistent `main` window Rust builds at startup. If it's
 * still open we FOCUS it (never spawn a second launcher); if the user closed it
 * we rebuild it with the same options as the Rust-built original. Crucially we do
 * NOT navigate the current window — going home from a vault window must leave that
 * vault window open. In a browser (dev) there's only one tab, so we navigate it.
 */
export async function openLauncherHome(): Promise<void> {
  if (isDesktop()) {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const existing = await WebviewWindow.getByLabel('main');
    if (existing) {
      await existing.setFocus();
      return;
    }
    // Launcher was closed — rebuild it (mirrors the `main` window in lib.rs).
    const win = new WebviewWindow('main', {
      url: `${window.location.origin}/`,
      title: 'dreamcontext',
      width: 1280,
      height: 800,
      ...PROJECT_WINDOW_SHELL,
    });
    await awaitWindowCreated(win, 'launcher');
    return;
  }
  window.location.assign(`${window.location.origin}/`);
}

/** How a window that can hold chips takes over {@link goToProject}. */
type GoToProjectHandler = (vault: string) => Promise<void>;

/**
 * Set by whichever `WindowChrome` is mounted in THIS window; null in the launcher, the
 * capture bar, the perch and the checklist window, none of which hold projects.
 */
let goToProjectHandler: GoToProjectHandler | null = null;

/**
 * Register (or clear, with `null`) the in-window handler for {@link goToProject}.
 *
 * A registration seam rather than a direct call because this module is deliberately not
 * React: it is imported by plain libraries and by the launcher bundle, so it cannot reach
 * `useChrome()` — and importing chrome state here would drag the whole instance tree into
 * every file that just wants to open a folder picker. `WindowChrome` registers on mount and
 * clears on unmount; a window that registers nothing keeps the old behaviour untouched.
 */
export function setGoToProjectHandler(fn: GoToProjectHandler | null): void {
  goToProjectHandler = fn;
}

/**
 * Go to a project from the ⌘P switcher.
 *
 * The default INVERTED when one window started holding several projects: going to a project
 * now means adding a chip HERE (the registered handler), not spawning a second OS window for
 * it. A separate window is still reachable — it is just an explicit choice now (⇧-click in the
 * switcher, or a chip's "Open in New Window"), both of which call {@link openVaultWindow}
 * directly rather than coming through here.
 *
 * With no handler registered — the launcher window, and any surface that holds no projects —
 * this falls back to exactly what it always did, which is what the launcher needs: it has no
 * chip strip to add to, so picking a project there must open that project's own window.
 */
export async function goToProject(name: string): Promise<void> {
  if (goToProjectHandler) {
    await goToProjectHandler(name);
    return;
  }
  await openVaultWindow(name);
}

/**
 * Hand a URL to the user's default browser.
 *
 * In the desktop app this MUST leave the webview: the shell has no address bar, no
 * back button and no tabs, so a URL opened in-place replaces the app with a web page
 * the user cannot navigate back from. `plugin:shell|open` is the OS-level opener
 * (`shell:allow-open` is granted in `capabilities/default.json`); its Tauri-side
 * validator accepts `http`, `https`, `mailto` and `tel` only, so no `file://` or
 * `javascript:` URL can reach the OS through it.
 *
 * Invoked directly rather than through `@tauri-apps/plugin-shell` because the Rust
 * plugin is already a dependency while its JS wrapper is not — and the wrapper does
 * exactly this call. In a browser it opens a new tab, which is the same intent.
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (isDesktop()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('plugin:shell|open', { path: url });
      return;
    } catch { /* this window holds no shell:allow-open (the pinned checklist): try our own checked command */ }
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_external', { url });
      return;
    } catch { /* ACL unavailable — fall through to the web behaviour */ }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

// ─── First-run folder drop (plan ilk-acilis C7) ──────────────────────────────

/** The shell built this window with the OS drop handler on (`?nativeDrop=1`): the app's first
 *  run only, when the Launcher is onboarding. Read once, on first ask (never at import: a page
 *  without `location` must still load this module); a reload keeps the same window. */
let nativeDrop: boolean | null = null;

export function nativeDropWindow(): boolean {
  if (nativeDrop === null) {
    const search = typeof window !== 'undefined' ? window.location?.search ?? '' : '';
    nativeDrop = new URLSearchParams(search).get('nativeDrop') === '1';
  }
  return nativeDrop && isDesktop();
}

export type NativeDropEvent =
  | { type: 'over'; paths: string[] }
  | { type: 'drop'; paths: string[] }
  | { type: 'leave' };

/**
 * Follow folders dragged onto this window from Finder, with their real paths. Only in the
 * native-drop window; elsewhere it resolves to a no-op unsubscribe. The caller keeps it only
 * while the project step is mounted.
 */
export async function onNativeDrop(handler: (e: NativeDropEvent) => void): Promise<() => void> {
  if (!nativeDropWindow()) return () => {};
  try {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview');
    let paths: string[] = [];
    return await getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload as { type: string; paths?: string[] };
      if (p.type === 'enter' || p.type === 'over') {
        if (Array.isArray(p.paths) && p.paths.length > 0) paths = p.paths;
        handler({ type: 'over', paths });
      } else if (p.type === 'drop') {
        handler({ type: 'drop', paths: Array.isArray(p.paths) ? p.paths : paths });
        paths = [];
      } else {
        paths = [];
        handler({ type: 'leave' });
      }
    });
  } catch {
    return () => {};
  }
}

/**
 * The native-drop window cannot host the project (its drop handler would swallow Kanban drag),
 * so the first project opens in a fresh window of the same frame, built with the handler off,
 * and this one closes (C7, option b). Carries the landing intent on its URL.
 */
export async function landInFreshWindow(name: string, start?: StartIntent): Promise<void> {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const win = getCurrentWindow();
  let at: { x: number; y: number; width: number; height: number } | undefined;
  try {
    const scale = await win.scaleFactor();
    const pos = await win.outerPosition();
    const size = await win.innerSize();
    at = { x: pos.x / scale, y: pos.y / scale, width: size.width / scale, height: size.height / scale };
  } catch { /* default frame */ }
  await openVaultWindow(name, at, start ? { start } : {});
  await win.close();
}
