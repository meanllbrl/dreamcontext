/**
 * The ONE place the phone gives haptic feedback (owner, 2026-12-10: "bu haptic feedback'i ben
 * birçok yerde istedim"). Before this every screen called `navigator.vibrate` on its own, and
 * iOS Safari has no `navigator.vibrate`, so on the owner's iPhone nothing ever buzzed: the only
 * tick he felt was iOS's own, on a long press that opens the system text selection.
 *
 * Two pieces, both here:
 *  - `haptic(kind)`: one call, the right buzz for the device. iOS 17.4+ (Safari and the
 *    home-screen PWA) ticks when a native `<input type="checkbox" switch>` is toggled, so a
 *    hidden switch is clicked (one toggle = one system tick); Android uses `navigator.vibrate`;
 *    a desktop (fine pointer) or a browser with neither is a silent no-op.
 *  - `installHapticDelegate()`: one capture listener on the window that maps a tap on the
 *    shared atomic controls to a kind, so every current and future screen gets it with no
 *    per-screen call: a tab, segment, chip, switch, option or toggle (`role` / `aria-pressed` /
 *    checkbox) is a light selection tick; the send disc and a card's primary button
 *    (`.chat-btn.primary`, the glass primary) are a confirmed action; a card's other buttons a
 *    light tap. `data-haptic="<kind>"` on any element overrides it, `data-haptic="off"` silences.
 *
 * Never on scroll or typing (only clicks reach the delegate, and only trusted ones). Reduced
 * motion softens: a pattern becomes one tick, a medium one a light one.
 */

export type HapticKind = 'selection' | 'light' | 'medium' | 'success' | 'error';
export type HapticMethod = 'ios-switch' | 'vibrate' | 'none';

const KINDS: readonly HapticKind[] = ['selection', 'light', 'medium', 'success', 'error'];

/** Android patterns, in ms (vibrate, pause, vibrate...). */
const VIBRATE: Record<HapticKind, number | number[]> = {
  selection: 6,
  light: 10,
  medium: 20,
  success: [12, 70, 12],
  error: [30, 60, 30, 60, 30],
};
/** iOS has one tick strength: a pattern is a count of ticks, `IOS_GAP_MS` apart. */
const IOS_TICKS: Record<HapticKind, number> = { selection: 1, light: 1, medium: 1, success: 2, error: 3 };
const IOS_GAP_MS = 90;
/** A second tap-kind call this close to the last one is the same tap reaching us twice (the
 *  delegate and an explicit call): it is dropped. */
const DEDUPE_MS = 60;

export interface HapticEnv {
  /** A phone or tablet: a coarse pointer and no hover. */
  touch: boolean;
  /** iOS / iPadOS WebKit (the only engine where the switch trick ticks). */
  ios: boolean;
  /** `navigator.vibrate` exists. */
  vibrate: boolean;
}

/** Which buzz this device can give (pure, for the tests). */
export function hapticMethod(env: HapticEnv): HapticMethod {
  if (!env.touch) return 'none';
  if (env.ios) return 'ios-switch';
  if (env.vibrate) return 'vibrate';
  return 'none';
}

/** What actually plays under reduced motion: one tick, never stronger than light (pure). */
export function softened(kind: HapticKind, reduceMotion: boolean): HapticKind {
  if (!reduceMotion) return kind;
  return kind === 'selection' ? 'selection' : 'light';
}

function readEnv(): HapticEnv {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return { touch: false, ios: false, vibrate: false };
  const mm = (q: string) => { try { return window.matchMedia?.(q).matches ?? false; } catch { return false; } };
  const ua = navigator.userAgent || '';
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1);
  return {
    touch: mm('(pointer: coarse)') || mm('(hover: none)'),
    ios,
    vibrate: typeof navigator.vibrate === 'function',
  };
}

/** The hidden switch iOS ticks for. Kept, not rebuilt per tap. */
let iosSwitch: HTMLLabelElement | null = null;
function iosTick(): void {
  if (!iosSwitch || !iosSwitch.isConnected) {
    const label = document.createElement('label');
    label.setAttribute('aria-hidden', 'true');
    label.setAttribute('data-haptic-engine', '');
    label.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;left:-9999px;top:0;';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    label.appendChild(input);
    document.body.appendChild(label);
    iosSwitch = label;
  }
  iosSwitch.click();
}

let lastAt = 0;
/** Every call that buzzed, newest last: the browser proof reads it (a browser cannot feel one). */
export const hapticLog: { kind: HapticKind; method: HapticMethod; at: number }[] = [];

/** Tests reset the module's memory between cases. */
export function __resetHaptics(): void {
  lastAt = 0;
  hapticLog.length = 0;
  iosSwitch?.remove();
  iosSwitch = null;
}

/**
 * Buzz once for `kind`. Call it inside the tap (iOS ticks only inside a user gesture). Returns the
 * method used; `none` when the device has no haptics, nothing has been tapped yet, or the same tap
 * already buzzed.
 */
export function haptic(kind: HapticKind): HapticMethod {
  try {
    const env = readEnv();
    const method = hapticMethod(env);
    if (method === 'none') return 'none';
    const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (ua && !ua.hasBeenActive) return 'none';
    const now = Date.now();
    // An outcome (success / error) always plays: it follows the tap that asked for it.
    if (now - lastAt < DEDUPE_MS && kind !== 'success' && kind !== 'error') return 'none';
    lastAt = now;
    let reduce = false;
    try { reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false; } catch { /* no media queries */ }
    const k = softened(kind, reduce);
    if (method === 'vibrate') {
      navigator.vibrate(VIBRATE[k]);
    } else {
      iosTick();
      for (let i = 1; i < IOS_TICKS[k]; i += 1) window.setTimeout(iosTick, i * IOS_GAP_MS);
    }
    hapticLog.push({ kind: k, method, at: now });
    if (hapticLog.length > 50) hapticLog.shift();
    console.debug(`[haptic] ${k} via ${method}`);
    return method;
  } catch {
    return 'none';
  }
}

/** A confirmed action: send / stop, a card's primary button, the glass primary, a form submit. */
const MEDIUM = '.chat-cmp-send, .pg-glass-btn--glass-primary, .chat-btn.primary, button[type="submit"], '
  + '.super-queue-btn--allow, .chat-agentthread-btn.is-primary, .agent-btn--primary, .chat-folderconfirm-btn.go';
/** A pick: tab, segment, chip, switch, option, toggle. */
const SELECTION = '[role="tab"], [role="switch"], [role="radio"], [role="option"], [role="menuitemradio"], [role="menuitemcheckbox"], [aria-pressed], [aria-selected], input[type="checkbox"], input[type="radio"]';
/** A plain card button (deny, reply, a queue option) or a menu row. */
const LIGHT = '[role="menuitem"], .chat-btn, .super-queue-btn, .chat-agentthread-btn, .agent-btn, .chat-folderconfirm-btn';

/** The kind a tap on `el` earns, or null for none (pure over the DOM, for the tests). */
export function hapticKindFor(target: Element | null): HapticKind | null {
  if (!target || target.closest('[data-haptic-engine]')) return null;
  const tagged = target.closest('[data-haptic]');
  if (tagged) {
    const v = tagged.getAttribute('data-haptic') as HapticKind | 'off';
    return (KINDS as readonly string[]).includes(v) ? v as HapticKind : null;
  }
  // The control the tap landed in (an icon span inside a button is the button).
  const el = target.closest(`${MEDIUM}, ${SELECTION}, ${LIGHT}`);
  if (!el || el.matches(':disabled, [aria-disabled="true"]')) return null;
  if (el.matches(MEDIUM)) return 'medium';
  if (el.matches(SELECTION)) return 'selection';
  return 'light';
}

let installed = false;
/** Wire the shared controls once, at boot. */
export function installHapticDelegate(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const kind = hapticKindFor(e.target instanceof Element ? e.target : null);
    if (kind) haptic(kind);
  }, true);
}
