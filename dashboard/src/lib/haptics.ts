/**
 * The ONE place the phone gives haptic feedback (owner, 2026-12-10: "bu haptic feedback'i ben
 * birçok yerde istedim"). Before this every screen called `navigator.vibrate` on its own, and
 * iOS Safari has no `navigator.vibrate`, so on the owner's iPhone nothing ever buzzed.
 *
 * iPhone (why the first version of this module was silent, owner 2026-12-11 "bu da yok"):
 * iOS ticks when a native `<input type="checkbox" switch>` is toggled. The first version clicked a
 * hidden switch's label FROM SCRIPT (`label.click()`). Apple closed exactly that in iOS 26.5
 * (WebKit fc1ef83, bug 309082): a script click on the label now reaches the switch as an untrusted
 * click, and an untrusted click never ticks. What still ticks is the user's OWN tap landing on a
 * label wired to a switch: iOS turns the tap into a trusted click on the label, the label forwards
 * it to its switch, and the switch ticks. So on iOS every shared control is ARMED: a transparent
 * `<label>` holding a hidden switch is laid over it (`armHapticControls`), the finger lands on the
 * label, the click still bubbles to the control (its own handler runs as before) and the tick is
 * the system's. Only a tap can tick on iOS 26.5+: a long press, a swipe or an outcome that arrives
 * after an `await` has no click of its own, and no web page can buzz for it.
 *
 * PRESS CONTROLS (owner 2026-12-15: no tick on the mic hold, the voice send, the message send). The
 * label only ticks when iOS turns a short, still tap into a click, and iOS 26.5 Simulator showed
 * it does not for (1) a hold (the mic: the lift that sends a voice take makes no click) and (2) a
 * tap whose pointerup handler moves the page (the send disc sends on pointerup, blurs the field
 * and the box shrinks: the click never comes). A control that acts on the press itself
 * (`data-haptic-press`) is armed with the hidden switch ITSELF laid over it instead of a label:
 * WebKit's switch turns the finger's own lift into a trusted click on itself (CheckboxSwitch
 * `handleTouchEvent` -> `dispatchSimulatedClick` inside touchend), however long the hold and
 * whatever the handler moved, so the lift ticks. The press still reaches the control (pointer
 * events bubble from the switch) and the click bubbles like the label's did. Nothing ticks the
 * moment a finger goes down: WebKit plays the switch's tick only on its toggle, never on touchstart.
 *
 * Two pieces, both here:
 *  - `haptic(kind)`: one call, the right buzz for the device. Android: `navigator.vibrate` with
 *    the kind's pattern; iOS: the old script click (still ticks on iOS 17.4 to 26.4, silent from
 *    26.5); a desktop (fine pointer) or a browser with neither: a silent no-op.
 *  - `installHapticDelegate()`: one capture listener that maps a tap on the shared atomic controls
 *    to a kind (Android vibrates from it), plus on iOS the observer that arms the same controls,
 *    so every current and future screen gets it with no per-screen call: a tab, segment, chip,
 *    switch, option or toggle is a light selection tick; the send disc and a card's primary
 *    button a confirmed action; a card's other buttons a light tap. `data-haptic="<kind>"` on any
 *    element overrides it (and arms it), `data-haptic="off"` silences.
 *
 * Never on scroll or typing (a scroll never makes a click, and only trusted clicks reach the
 * delegate). Reduced motion softens: a pattern becomes one tick, a medium one a light one.
 */

export type HapticKind = 'selection' | 'light' | 'medium' | 'success' | 'error';
/** `ios-tap`: the system's own tick from a tap on an armed control (iOS 17.4+, 26.5+ included);
 *  `ios-switch`: the script click (iOS 17.4 to 26.4 only). */
export type HapticMethod = 'ios-tap' | 'ios-switch' | 'vibrate' | 'none';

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
  /** iOS / iPadOS WebKit (the only engine where the switch ticks). */
  ios: boolean;
  /** `navigator.vibrate` exists. */
  vibrate: boolean;
}

/** Which buzz a script call can give on this device (pure, for the tests). */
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

export function readHapticEnv(): HapticEnv {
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

function reducedMotion(): boolean {
  try { return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false; } catch { return false; }
}

/** The hidden switch the script click toggles (iOS up to 26.4). Kept, not rebuilt per tap. */
let iosSwitch: HTMLLabelElement | null = null;
/** A text field holds the focus (the keyboard is up). */
export function typingNow(el: { tagName?: string; type?: string; isContentEditable?: boolean } | null | undefined): boolean {
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  return tag === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden'].includes(String(el.type || 'text').toLowerCase());
}
function iosTick(): void {
  // The script click focuses the hidden switch on iOS WebKit, which takes the focus off a text
  // field and puts the keyboard away (W4 Simulator: an answer's first-words tick closed the keys
  // ~1 s after Send, and would while he types). No tick beats a keyboard that vanishes.
  if (typingNow(document.activeElement)) return;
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
/** Every buzz, newest last: the browser proof and the phone's test sheet read it. */
export const hapticLog: { kind: HapticKind; method: HapticMethod; at: number }[] = [];
function logBuzz(kind: HapticKind, method: HapticMethod, at: number): void {
  hapticLog.push({ kind, method, at });
  if (hapticLog.length > 50) hapticLog.shift();
  console.debug(`[haptic] ${kind} via ${method}`);
}

/** Tests reset the module's memory between cases. */
export function __resetHaptics(): void {
  lastAt = 0;
  hapticLog.length = 0;
  iosSwitch?.remove();
  iosSwitch = null;
}

/**
 * Buzz once for `kind`. Call it inside the tap. Returns the method used; `none` when the device has
 * no haptics, nothing has been tapped yet, or the same tap already buzzed (an armed control's own
 * tick counts: the explicit call after it is dropped, so iOS 26.4 does not tick twice).
 */
export function haptic(kind: HapticKind): HapticMethod {
  try {
    const method = hapticMethod(readHapticEnv());
    if (method === 'none') return 'none';
    if (method === 'ios-switch' && typingNow(document.activeElement)) return 'none';
    const ua =(navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (ua && !ua.hasBeenActive) return 'none';
    const now = Date.now();
    // An outcome (success / error) always plays: it follows the tap that asked for it.
    if (now - lastAt < DEDUPE_MS && kind !== 'success' && kind !== 'error') return 'none';
    lastAt = now;
    const k = softened(kind, reducedMotion());
    if (method === 'vibrate') {
      navigator.vibrate(VIBRATE[k]);
    } else {
      iosTick();
      for (let i = 1; i < IOS_TICKS[k]; i += 1) window.setTimeout(iosTick, i * IOS_GAP_MS);
    }
    logBuzz(k, method, now);
    return method;
  } catch {
    return 'none';
  }
}

/** A confirmed action: send / stop, a card's primary button, the glass primary, a form submit. */
const MEDIUM = '.chat-cmp-send, .pg-glass-btn--glass-primary, .chat-btn.primary, button[type="submit"], '
  + '.super-queue-btn--allow, .chat-agentthread-btn.is-primary, .agent-btn--primary, .chat-folderconfirm-btn.go, .mv-btn--pri, .mv-fab';
/** A pick: tab, segment, chip, switch, option, toggle. */
const SELECTION = '[role="tab"], [role="switch"], [role="radio"], [role="option"], [role="menuitemradio"], [role="menuitemcheckbox"], [aria-pressed], [aria-selected], input[type="checkbox"], input[type="radio"]';
/** A plain card button (deny, reply, a queue option) or a menu row. */
const LIGHT = '[role="menuitem"], .chat-btn, .super-queue-btn, .chat-agentthread-btn, .agent-btn, .chat-folderconfirm-btn, .mv-btn, .mv-prow, .mv-pcard';
/** Every element that can earn a kind. */
const CONTROL = `${MEDIUM}, ${SELECTION}, ${LIGHT}, [data-haptic]`;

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

// ── iOS: arm the controls so the user's own tap ticks ──────────────────────────────────────────

/** An element a label laid over it would break, or that cannot hold one:
 *  - a void or form field (`input`, `select`...) holds no children;
 *  - a link, a `summary` or a submit/reset button in a form: the label would take the tap's
 *    activation (the link would not follow, the form would not submit);
 *  - anything inside a `<label>` (labels do not nest) or a link. */
const NOT_ARMABLE = 'input, select, textarea, img, video, audio, canvas, iframe, a[href], summary, label';
/** Something tappable INSIDE a control: covering it would swallow its own tap, so such a control
 *  stays unarmed and the inner ones are armed instead. */
const INNER_TAPPABLE = 'button, a[href], input, select, textarea, label:not([data-haptic-engine]), summary, '
  + '[role="button"], [role="link"], [contenteditable=""], [contenteditable="true"]';

/** Whether a tap overlay may be laid over `el` (pure over the DOM, for the tests). */
export function armableControl(el: Element): boolean {
  if (el.closest('[data-haptic-engine]')) return false;
  // A disabled control is never covered, however it earns its kind (`data-haptic` answers before
  // the disabled check in `hapticKindFor`): the engine is not disabled, so a press through it would
  // reach the disabled button's pointer handlers (React blocks only its clicks), and the mic off
  // for a dropped connection would start a take (reviewer, 2026-12-15).
  if (el.matches(':disabled, [aria-disabled="true"]')) return false;
  if (el.matches(NOT_ARMABLE) || el.parentElement?.closest('label, a[href]')) return false;
  const btn = el as HTMLButtonElement;
  if (el.tagName === 'BUTTON' && btn.form && btn.type !== 'button') return false;
  if (hapticKindFor(el) === null) return false;
  for (const inner of Array.from(el.querySelectorAll(`${INNER_TAPPABLE}, ${CONTROL}`))) {
    if (!inner.closest('[data-haptic-engine]')) return false;
  }
  return true;
}

const OVERLAY_CSS = 'position:absolute;inset:0;margin:0;padding:0;border:0;background:transparent;display:block;'
  + 'touch-action:pan-x pan-y;-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none;user-select:none;-webkit-user-select:none;cursor:inherit;';
const SWITCH_CSS = 'position:absolute;width:1px;height:1px;margin:0;padding:0;visibility:hidden;pointer-events:none;';

/** A control that acts on the press (pointerdown / pointerup), not on its click: hold-to-talk, the
 *  send disc. Armed with a switch, not a label (see the header). */
const PRESS = '[data-haptic-press]';
/** The press switch: opacity 0, not hidden (a hidden element takes no touch), the size of its control. */
const PRESS_CSS = 'position:absolute;left:0;top:0;width:100%;height:100%;margin:0;padding:0;border:0;opacity:0;display:block;'
  + 'touch-action:none;-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none;user-select:none;-webkit-user-select:none;cursor:inherit;';

/** The engine laid over `el`: a label (tap) or a switch (press). */
function overlayOf(el: Element): HTMLElement | null {
  for (const c of Array.from(el.children)) if ((c.tagName === 'LABEL' || c.tagName === 'INPUT') && c.hasAttribute('data-haptic-engine')) return c as HTMLElement;
  return null;
}

/** Whether a lift at (x, y) is off the box: a click there is not a click on the control (pure). */
export function liftOutside(x: number, y: number, r: { left: number; right: number; top: number; bottom: number }): boolean {
  return x < r.left || x > r.right || y < r.top || y > r.bottom;
}

/** The switch a press control wears. Its click is the lift's own (trusted; the tick plays as the
 *  switch toggles, before the click is dispatched) and bubbles to the control as the label's did;
 *  its change/input belong to the engine alone. The switch clicks on EVERY lift, where a native tap
 *  would not, so two lifts never reach the control: one the system took away (touchcancel) and one
 *  off the control (the finger slid away). A cancelled or slid-off touch on Send never sends. */
function makePressSwitch(): HTMLInputElement {
  const sw = document.createElement('input');
  sw.type = 'checkbox';
  sw.setAttribute('switch', '');
  sw.setAttribute('data-haptic-engine', 'press');
  sw.setAttribute('aria-hidden', 'true');
  sw.tabIndex = -1;
  sw.style.cssText = PRESS_CSS;
  // Touch events, not pointer events: the control may hold the pointer capture (the mic does), and
  // a captured pointer's events go to the control; a touch's events always reach the switch, and
  // its listeners run before the switch turns the lift into a click.
  let notOurs = false;
  sw.addEventListener('touchstart', () => { notOurs = false; }, { passive: true });
  sw.addEventListener('touchcancel', () => { notOurs = true; }, { passive: true });
  sw.addEventListener('touchend', (e) => {
    const t = e.changedTouches[0];
    if (t && liftOutside(t.clientX, t.clientY, sw.getBoundingClientRect())) notOurs = true;
  }, { passive: true });
  sw.addEventListener('click', (e) => {
    if (!notOurs) return;
    notOurs = false;
    e.stopPropagation();
  });
  const stop = (e: Event) => e.stopPropagation();
  sw.addEventListener('change', stop);
  sw.addEventListener('input', stop);
  return sw;
}

function makeOverlay(): HTMLLabelElement {
  const label = document.createElement('label');
  label.setAttribute('data-haptic-engine', 'tap');
  label.setAttribute('aria-hidden', 'true');
  label.style.cssText = OVERLAY_CSS;
  const sw = document.createElement('input');
  sw.type = 'checkbox';
  sw.setAttribute('switch', '');
  sw.style.cssText = SWITCH_CSS;
  // The label's forwarded click (and the toggle's change/input) belongs to the engine alone: it
  // must not reach the control a second time, or a form's change listener at all.
  const stop = (e: Event) => e.stopPropagation();
  sw.addEventListener('click', stop);
  sw.addEventListener('change', stop);
  sw.addEventListener('input', stop);
  label.appendChild(sw);
  return label;
}

/** Arm or disarm one control to match what it is now (disabled, `data-haptic="off"`, gone). */
function syncControl(el: Element): void {
  const existing = overlayOf(el);
  if (!armableControl(el)) { existing?.remove(); return; }
  const press = el.matches(PRESS);
  // The right engine already there; a control that became (or stopped being) a press control
  // swaps it.
  if (existing && (existing.tagName === 'INPUT') === press) return;
  existing?.remove();
  const html = el as HTMLElement;
  const cs = window.getComputedStyle(html);
  if (cs.display === 'contents' || cs.display === 'none') return;
  if (cs.position === 'static') html.style.position = 'relative';
  html.appendChild(press ? makePressSwitch() : makeOverlay());
}

/** Arm every control in `root` (and `root` itself). Returns how many are armed in the document. */
export function armHapticControls(root: ParentNode = document): number {
  if (root instanceof Element && root.matches(CONTROL)) syncControl(root);
  for (const el of Array.from(root.querySelectorAll(CONTROL))) syncControl(el);
  return armedCount();
}

/** How many controls carry a tap overlay right now (the test sheet shows it). */
export function armedCount(): number {
  if (typeof document === 'undefined') return 0;
  return document.querySelectorAll('label[data-haptic-engine="tap"], input[data-haptic-engine="press"]').length;
}

let armObserver: MutationObserver | null = null;
function startArming(): void {
  if (armObserver || typeof MutationObserver === 'undefined') return;
  const pending = new Set<Element>();
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    const batch = Array.from(pending);
    pending.clear();
    for (const el of batch) {
      if (!el.isConnected) continue;
      if (el.matches(CONTROL)) syncControl(el);
      for (const c of Array.from(el.querySelectorAll(CONTROL))) syncControl(c);
    }
  };
  const queue = (el: Element | null) => {
    if (!el || el.closest('[data-haptic-engine]')) return;
    pending.add(el);
    // The control around a changed spot: its content may have gained an inner button, or React
    // may have rewritten its text and wiped the overlay with it.
    const host = el.parentElement?.closest(CONTROL);
    if (host) pending.add(host);
    if (!scheduled) { scheduled = true; window.requestAnimationFrame(flush); }
  };
  armObserver = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') { queue(r.target as Element); continue; }
      const t = r.target as Element;
      let ours = true;
      for (const n of Array.from(r.addedNodes)) if (!(n instanceof Element && n.hasAttribute('data-haptic-engine'))) ours = false;
      for (const n of Array.from(r.removedNodes)) if (!(n instanceof Element && n.hasAttribute('data-haptic-engine'))) ours = false;
      if (ours && r.removedNodes.length === 0) continue; // our own overlay going in
      queue(t);
      for (const n of Array.from(r.addedNodes)) if (n instanceof Element) queue(n);
    }
  });
  armObserver.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'role', 'disabled', 'aria-disabled', 'aria-pressed', 'aria-selected', 'data-haptic', 'data-haptic-press', 'type'],
  });
  armHapticControls(document);
}

let installed = false;
/** Wire the shared controls once, at boot. */
export function installHapticDelegate(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const target = e.target instanceof Element ? e.target : null;
    // A tap on an armed control: the system ticks by itself (the label forwards this trusted click
    // to its switch). Log it and hold the dedupe, so the control's own `haptic()` call in this
    // same tap does not add the script tick on top.
    // A press control's switch: the lift's own click, the same system tick.
    if (target?.matches('label[data-haptic-engine="tap"], input[data-haptic-engine="press"]')) {
      const kind = target.parentElement ? hapticKindFor(target.parentElement) : null;
      if (kind) {
        lastAt = Date.now();
        logBuzz(softened(kind, reducedMotion()), 'ios-tap', lastAt);
      }
      return;
    }
    const kind = hapticKindFor(target);
    if (kind) haptic(kind);
  }, true);
  if (hapticMethod(readHapticEnv()) === 'ios-switch') {
    if (document.body) startArming();
    else document.addEventListener('DOMContentLoaded', startArming, { once: true });
  }
}

/** "iOS 27.2" from an iPhone user agent, or null (pure, the test sheet shows it). */
export function iosVersion(ua: string): string | null {
  const m = /(?:iPhone|CPU) OS (\d+)[._](\d+)/.exec(ua);
  return m ? `iOS ${m[1]}.${m[2]}` : null;
}

/** The engine a TAP on this device runs (pure): the system tick on iOS, vibrate on Android. */
export function tapEngine(env: HapticEnv): HapticMethod {
  if (!env.touch) return 'none';
  if (env.ios) return 'ios-tap';
  return env.vibrate ? 'vibrate' : 'none';
}
