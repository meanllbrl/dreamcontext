/**
 * Phone haptics from ONE place (owner, 2026-12-10: "bu haptic feedback'i ben birçok yerde istedim
 * senden hiçbir yere koymadın"). The root: every screen called `navigator.vibrate` on its own,
 * which iOS Safari does not have, so his iPhone never buzzed. Now `dashboard/src/lib/haptics.ts`
 * is the one module: a hidden iOS switch on iPhone, `navigator.vibrate` on Android, a silent
 * no-op on a desktop; one delegate gives the shared controls their tick.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  __resetHaptics, haptic, hapticKindFor, hapticLog, hapticMethod, softened, typingNow,
} from '../../dashboard/src/lib/haptics.js';

// ── a tiny stand-in DOM element: enough of `matches` / `closest` for the delegate's selectors ──
type Fake = { tag: string; attrs: Record<string, string>; cls: string[]; parent: Fake | null; disabled?: boolean };
function simpleMatch(el: Fake, sel: string): boolean {
  sel = sel.trim();
  if (sel === ':disabled') return !!el.disabled;
  const re = /^([a-z]+)?((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/i;
  const m = re.exec(sel);
  if (!m) throw new Error(`stand-in cannot read selector: ${sel}`);
  if (m[1] && m[1] !== el.tag) return false;
  for (const c of (m[2] || '').split('.').filter(Boolean)) if (!el.cls.includes(c)) return false;
  for (const a of (m[3] || '').match(/\[[^\]]+\]/g) ?? []) {
    const [, name, val] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(a)!;
    if (!(name in el.attrs)) return false;
    if (val !== undefined && el.attrs[name] !== val) return false;
  }
  return true;
}
const fakes = new WeakMap<object, Fake>();
function el(tag: string, attrs: Record<string, string> = {}, cls: string[] = [], parentEl: Element | null = null, disabled = false): Element {
  const f: Fake = { tag, attrs, cls, parent: parentEl ? fakes.get(parentEl)! : null, disabled };
  const api = {
    matches: (s: string) => s.split(',').some((p) => simpleMatch(f, p)),
    closest: (s: string): unknown => {
      for (let cur: Fake | null = f; cur; cur = cur.parent) {
        if (s.split(',').some((p) => simpleMatch(cur!, p))) return (cur as Fake & { api?: unknown }).api;
      }
      return null;
    },
    getAttribute: (n: string) => f.attrs[n] ?? null,
  };
  (f as Fake & { api?: unknown }).api = api;
  fakes.set(api, f);
  return api as unknown as Element;
}

describe('which buzz a device can give', () => {
  it('iPhone: the hidden switch; Android: vibrate; desktop or neither: nothing', () => {
    expect(hapticMethod({ touch: true, ios: true, vibrate: false })).toBe('ios-switch');
    expect(hapticMethod({ touch: true, ios: false, vibrate: true })).toBe('vibrate');
    expect(hapticMethod({ touch: false, ios: false, vibrate: true })).toBe('none');
    expect(hapticMethod({ touch: true, ios: false, vibrate: false })).toBe('none');
  });

  it('reduced motion softens: one tick, never stronger than light', () => {
    expect(softened('error', true)).toBe('light');
    expect(softened('success', true)).toBe('light');
    expect(softened('medium', true)).toBe('light');
    expect(softened('selection', true)).toBe('selection');
    expect(softened('error', false)).toBe('error');
  });
});

describe('the shared controls each earn a kind', () => {
  it('send, a card primary, the glass primary: a confirmed action', () => {
    expect(hapticKindFor(el('button', {}, ['chat-cmp-send', 'is-enabled']))).toBe('medium');
    expect(hapticKindFor(el('button', {}, ['chat-btn', 'pill', 'primary']))).toBe('medium');
    expect(hapticKindFor(el('button', {}, ['pg-glass-btn', 'pg-glass-btn--glass-primary']))).toBe('medium');
    // Super's approval queue and an agent's question card: Allow is confirmed, the rest light.
    expect(hapticKindFor(el('button', {}, ['super-queue-btn', 'super-queue-btn--allow']))).toBe('medium');
    expect(hapticKindFor(el('button', {}, ['super-queue-btn', 'super-queue-btn--option']))).toBe('light');
    expect(hapticKindFor(el('button', {}, ['chat-agentthread-btn', 'is-primary']))).toBe('medium');
    expect(hapticKindFor(el('button', {}, ['chat-agentthread-btn']))).toBe('light');
  });
  it('a tab, a chip, an answer option, a switch: a selection tick, also from an icon inside it', () => {
    const tab = el('button', { role: 'tab' });
    expect(hapticKindFor(tab)).toBe('selection');
    expect(hapticKindFor(el('span', {}, [], tab))).toBe('selection');
    expect(hapticKindFor(el('button', { 'aria-pressed': 'false' }, ['chat-surveycard-opt']))).toBe('selection');
    expect(hapticKindFor(el('input', { type: 'checkbox' }))).toBe('selection');
    expect(hapticKindFor(el('button', { role: 'switch' }))).toBe('selection');
  });
  it('a card\'s other button or a menu row: light; a plain button or nothing: none', () => {
    expect(hapticKindFor(el('button', {}, ['chat-btn', 'pill']))).toBe('light');
    expect(hapticKindFor(el('button', { role: 'menuitem' }))).toBe('light');
    expect(hapticKindFor(el('button', {}, ['pg-glass-btn', 'pg-glass-btn--glass']))).toBeNull();
    expect(hapticKindFor(el('div'))).toBeNull();
    expect(hapticKindFor(null)).toBeNull();
  });
  it('data-haptic overrides, "off" silences, a disabled control and the engine itself never buzz', () => {
    expect(hapticKindFor(el('button', { 'data-haptic': 'success' }, ['chat-btn']))).toBe('success');
    expect(hapticKindFor(el('button', { 'data-haptic': 'off' }, ['chat-btn', 'primary']))).toBeNull();
    expect(hapticKindFor(el('button', {}, ['chat-btn', 'primary'], null, true))).toBeNull();
    expect(hapticKindFor(el('input', { type: 'checkbox', 'data-haptic-engine': '' }))).toBeNull();
  });
});

describe('haptic() on each device', () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, navigator: g.navigator, document: g.document };
  afterEach(() => {
    __resetHaptics();
    for (const k of Object.keys(saved) as (keyof typeof saved)[]) {
      if (saved[k] === undefined) delete g[k]; else Object.defineProperty(g, k, { value: saved[k], configurable: true, writable: true });
    }
    vi.restoreAllMocks();
  });
  function setEnv({ coarse, ua, vibrate, reduce = false, active = true }: { coarse: boolean; ua: string; vibrate?: (p: unknown) => boolean; reduce?: boolean; active?: boolean }) {
    const media = (q: string) => ({ matches: q.includes('reduced-motion') ? reduce : coarse });
    const clicks: number[] = [];
    const body = { appendChild: () => undefined };
    const doc = {
      body,
      createElement: (tag: string) => ({
        tag, style: {}, setAttribute() {}, appendChild() {}, isConnected: true, remove() {},
        click() { clicks.push(Date.now()); },
      }),
    };
    Object.defineProperty(g, 'window', { value: { matchMedia: media, setTimeout: (f: () => void) => { f(); return 0; } }, configurable: true, writable: true });
    Object.defineProperty(g, 'navigator', { value: { userAgent: ua, maxTouchPoints: coarse ? 5 : 0, vibrate, userActivation: { hasBeenActive: active } }, configurable: true, writable: true });
    Object.defineProperty(g, 'document', { value: doc, configurable: true, writable: true });
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    return clicks;
  }

  it('a desktop is a silent no-op (no vibrate call, no log)', () => {
    const vibrate = vi.fn(() => true);
    setEnv({ coarse: false, ua: 'Mozilla/5.0 (Macintosh)', vibrate });
    expect(haptic('medium')).toBe('none');
    expect(vibrate).not.toHaveBeenCalled();
    expect(hapticLog).toHaveLength(0);
  });

  it('a phone with neither engine is a silent no-op too', () => {
    setEnv({ coarse: true, ua: 'Mozilla/5.0 (Linux; Android)' });
    expect(haptic('success')).toBe('none');
  });

  it('Android vibrates its pattern, and the same tap reaching twice buzzes once', () => {
    const vibrate = vi.fn(() => true);
    setEnv({ coarse: true, ua: 'Mozilla/5.0 (Linux; Android 14)', vibrate });
    expect(haptic('medium')).toBe('vibrate');
    expect(vibrate).toHaveBeenCalledWith(20);
    expect(haptic('light')).toBe('none');
    expect(vibrate).toHaveBeenCalledTimes(1);
    // The copy that tap asked for still reports its outcome.
    expect(haptic('error')).toBe('vibrate');
    expect(vibrate).toHaveBeenLastCalledWith([30, 60, 30, 60, 30]);
  });

  it('iPhone toggles the hidden switch, once per tick (success = two)', () => {
    const clicks = setEnv({ coarse: true, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)' });
    expect(haptic('success')).toBe('ios-switch');
    expect(clicks).toHaveLength(2);
    expect(hapticLog.at(-1)).toMatchObject({ kind: 'success', method: 'ios-switch' });
  });

  it('iPhone: no script tick while a text field holds the focus (the click would steal it and drop the keyboard, W4)', () => {
    const clicks = setEnv({ coarse: true, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)' });
    (globalThis as { document: { activeElement?: unknown } }).document.activeElement = { tagName: 'TEXTAREA' };
    expect(haptic('light')).toBe('none');
    expect(clicks).toHaveLength(0);
    (globalThis as { document: { activeElement?: unknown } }).document.activeElement = { tagName: 'BODY' };
    expect(haptic('light')).toBe('ios-switch');
    expect(clicks).toHaveLength(1);
  });

  it('typingNow: text fields and editable areas, never a switch or a button', () => {
    expect(typingNow({ tagName: 'TEXTAREA' })).toBe(true);
    expect(typingNow({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(typingNow({ tagName: 'INPUT', type: 'search' })).toBe(true);
    expect(typingNow({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(typingNow({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(typingNow({ tagName: 'BUTTON' })).toBe(false);
    expect(typingNow(null)).toBe(false);
  });

  it('reduced motion: one tick for an error', () => {
    const clicks = setEnv({ coarse: true, ua: 'Mozilla/5.0 (iPhone)', reduce: true });
    haptic('error');
    expect(clicks).toHaveLength(1);
  });

  it('nothing before the first real tap', () => {
    const vibrate = vi.fn(() => true);
    setEnv({ coarse: true, ua: 'Android', vibrate, active: false });
    expect(haptic('light')).toBe('none');
    expect(vibrate).not.toHaveBeenCalled();
  });
});

describe('iOS 26.5+: only the user\'s own tap ticks (owner 2026-12-11 "bu da yok")', () => {
  const src = readFileSync(join(__dirname, '../../dashboard/src/lib/haptics.ts'), 'utf8');
  it('arms the shared controls with a label over a hidden switch, on iOS only', () => {
    expect(src).toMatch(/label\.setAttribute\('data-haptic-engine', 'tap'\)/);
    expect(src).toMatch(/sw\.setAttribute\('switch', ''\)/);
    expect(src).toMatch(/if \(hapticMethod\(readHapticEnv\(\)\) === 'ios-switch'\) \{[\s\S]*startArming/);
  });
  it('the forwarded switch click and its change never reach the control a second time', () => {
    for (const ev of ['click', 'change', 'input']) expect(src).toContain(`sw.addEventListener('${ev}', stop)`);
  });
  it('never covers a link, a form submit or a control with its own inner buttons', () => {
    expect(src).toMatch(/NOT_ARMABLE = '[^']*a\[href\][^']*summary, label'/);
    expect(src).toMatch(/btn\.form && btn\.type !== 'button'/);
    expect(src).toMatch(/INNER_TAPPABLE/);
  });
  it('the test sheet reads the device and engine', async () => {
    const { iosVersion, tapEngine } = await import('../../dashboard/src/lib/haptics.js');
    expect(iosVersion('Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)')).toBe('iOS 27.2');
    expect(iosVersion('Mozilla/5.0 (Linux; Android 14)')).toBeNull();
    expect(tapEngine({ touch: true, ios: true, vibrate: false })).toBe('ios-tap');
    expect(tapEngine({ touch: true, ios: false, vibrate: true })).toBe('vibrate');
    expect(tapEngine({ touch: false, ios: false, vibrate: true })).toBe('none');
  });
});

describe('press controls tick on the lift (owner 2026-12-15: mic hold, voice send, message send)', () => {
  // iOS 26.5 Simulator (iPhone 17e): a label over a control got NO click after a 1.5 s hold, and none
  // when the pointerup handler blurred the field and moved the control (the send disc). A switch laid
  // over the control got one trusted click on itself 1-2 ms after every lift (tap, 1.5 s hold, drag),
  // with the keyboard kept up. WebKit ticks a switch on a trusted toggle (CheckboxSwitch.cpp).
  const src = readFileSync(join(__dirname, '../../dashboard/src/lib/haptics.ts'), 'utf8');
  const ui = (p: string) => readFileSync(join(__dirname, '../../dashboard/src', p), 'utf8');
  it('a [data-haptic-press] control wears the switch itself, a tap control the label', () => {
    expect(src).toMatch(/const PRESS = '\[data-haptic-press\]'/);
    expect(src).toMatch(/sw\.setAttribute\('data-haptic-engine', 'press'\)/);
    expect(src).toMatch(/html\.appendChild\(press \? makePressSwitch\(\) : makeOverlay\(\)\)/);
    // opacity 0, never hidden: a hidden element takes no touch.
    expect(src).toMatch(/PRESS_CSS = '[^']*opacity:0/);
    expect(src).not.toMatch(/PRESS_CSS = '[^']*visibility:hidden/);
    // turning into a press control re-arms it
    expect(src).toMatch(/attributeFilter: \[[^\]]*'data-haptic-press'/);
  });
  it('a disabled control is never armed, a data-haptic one included (the mic off must not record)', () => {
    expect(src).toMatch(/export function armableControl[\s\S]{0,700}if \(el\.matches\(':disabled, \[aria-disabled="true"\]'\)\) return false;/);
  });
  it('the switch\'s click is logged as the system tick and holds the dedupe', () => {
    expect(src).toMatch(/target\?\.matches\('label\[data-haptic-engine="tap"\], input\[data-haptic-engine="press"\]'\)/);
  });
  it('a cancelled or slid-off lift never reaches the control (Send never sends from it)', async () => {
    expect(src).toMatch(/addEventListener\('touchcancel', \(\) => \{ notOurs = true; \}/);
    expect(src).toMatch(/liftOutside\(t\.clientX, t\.clientY, sw\.getBoundingClientRect\(\)\)\) notOurs = true/);
    expect(src).toMatch(/if \(!notOurs\) return;\s*notOurs = false;\s*e\.stopPropagation\(\);/);
    const { liftOutside } = await import('../../dashboard/src/lib/haptics.js');
    const r = { left: 300, right: 344, top: 700, bottom: 744 };
    expect(liftOutside(320, 720, r)).toBe(false);
    expect(liftOutside(300, 744, r)).toBe(false);
    expect(liftOutside(250, 720, r)).toBe(true);
    expect(liftOutside(320, 600, r)).toBe(true);
  });
  it('the mic, the send disc and the recorder\'s send are press controls', () => {
    const composer = ui('components/sleepy/chat/Composer.tsx');
    expect(composer).toMatch(/onPointerDown=\{glass \? glassMicDown : macRec \? macMicDown : \(\) => \{ startTake\(\); \}\}[\s\S]{0,1200}data-haptic-press=""/);
    expect(composer).toMatch(/className=\{`chat-cmp-send\$\{[\s\S]{0,700}data-haptic-press=""\s*onPointerUp=/);
    expect(ui('components/phone/PhoneRecorder.tsx')).toMatch(/pg-rec-send" data-haptic-press=""/);
  });
});

describe('the wiring: one module, every shared control', () => {
  const src = (p: string) => readFileSync(join(__dirname, '../../dashboard/src', p), 'utf8');
  it('the app installs the delegate once at boot', () => {
    expect(src('boot.tsx')).toMatch(/installHapticDelegate\(\);/);
  });
  it('the gestures and copy go through it', () => {
    expect(src('components/sleepy/chat/PhoneMessageActions.tsx')).toMatch(/haptic\('medium'\)/);
    expect(src('components/sleepy/chat/PhoneMessageActions.tsx')).toMatch(/haptic\('selection'\)/);
    expect(src('components/threads/ThreadSendBox.tsx')).toMatch(/haptic\('medium'\)/);
    expect(src('components/phone/glass/PhoneStrip.tsx')).toMatch(/haptic\('medium'\)/);
    expect(src('components/sleepy/chat/Composer.tsx')).toMatch(/haptic\('error'\)/);
    expect(src('lib/clipboard.ts')).toMatch(/haptic\(ok \? 'success' : 'error'\)/);
    expect(src('components/sleepy/chat/atoms.tsx')).toMatch(/writeClipboard\(text\)/);
  });
  it('no screen calls navigator.vibrate on its own any more', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) { if (n !== 'node_modules' && n !== 'generated') walk(p); continue; }
        if (!/\.(ts|tsx)$/.test(n) || p.endsWith(join('lib', 'haptics.ts'))) continue;
        if (/navigator\.vibrate/.test(readFileSync(p, 'utf8'))) offenders.push(p);
      }
    };
    walk(join(__dirname, '../../dashboard/src'));
    expect(offenders).toEqual([]);
  });
});
