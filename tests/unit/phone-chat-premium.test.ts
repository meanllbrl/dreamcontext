/**
 * The phone chat's premium pass (owner 2026-12-12 16:10-16:20, iPhone recordings): each item's
 * root, proven where a unit can prove it. The motion itself is proven in the iOS Simulator.
 *   5  opening a chat never raises the keyboard: a focus he did not tap for is soft (softFocus);
 *   3  a streaming answer glides instead of jumping a line per frame (easeStep);
 *   8  a long press picks the paragraph under the finger (pressedBlock), and Reply quotes it;
 *   7  the menu closes with one tap (pointer release) and folds away;
 *   6  the stuck day chip rests while the list rests;
 *   9  the answer's start and the take's start buzz.
 * Root vitest runs plain Node (no jsdom), so `window`/`document` are shimmed per test.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { softFocus, isTouchOnly } from '../../dashboard/src/lib/softFocus.js';
import { easeStep, FOLLOW_EASE } from '../../dashboard/src/components/sleepy/super/superScroll.js';
import { pressedBlock, blockText, MENU_CLOSE_MS, menuCloseMs } from '../../dashboard/src/components/sleepy/chat/PhoneMessageActions.js';
import { KEYBOARD_CLOSE_MS } from '../../dashboard/src/hooks/useAppViewport.js';

const g = globalThis as unknown as { window?: unknown; document?: unknown };
afterEach(() => { delete g.window; delete g.document; });

function touchWorld(touch: boolean, active: unknown = null) {
  g.window = { matchMedia: (q: string) => ({ matches: q === '(hover: none)' ? touch : false }) };
  g.document = { activeElement: active };
}

describe('softFocus: only a tap raises the phone keyboard (item 5)', () => {
  it('a phone never takes the focus for a field that does not hold it', () => {
    touchWorld(true);
    let focused = 0;
    softFocus({ focus: () => { focused += 1; } } as unknown as HTMLElement);
    expect(isTouchOnly()).toBe(true);
    expect(focused).toBe(0);
  });
  it('a phone re-asserts a field that already holds the focus (the caret after an insert)', () => {
    const el = { focus: () => { (el as { n: number }).n += 1; }, n: 0 };
    touchWorld(true, el);
    softFocus(el as unknown as HTMLElement);
    expect(el.n).toBe(1);
  });
  it('a computer focuses as before', () => {
    touchWorld(false);
    let focused = 0;
    softFocus({ focus: () => { focused += 1; } } as unknown as HTMLElement);
    expect(focused).toBe(1);
  });
  it('every programmatic focus of the chat goes through it', () => {
    expect(readFileSync('dashboard/src/components/sleepy/chatSession.ts', 'utf8')).toMatch(/focus: \(\) => \{ softFocus\(focusTarget\); \}/);
    expect(readFileSync('dashboard/src/components/sleepy/transcriptSession.ts', 'utf8')).toMatch(/focus: \(\) => \{ softFocus\(focusTarget\); \}/);
    const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
    expect(composer).toMatch(/if \(ta && !quietRefs\) \{\s*softFocus\(ta\);/);
    expect(composer).toMatch(/if \(!want\.quiet \|\| document\.activeElement === ta\) softFocus\(ta\);/);
  });
});

describe('easeStep: the follow glides on a phone (item 3)', () => {
  it('closes a share of the distance per frame, never overshooting', () => {
    expect(easeStep(0, 100)).toBeCloseTo(100 * FOLLOW_EASE, 5);
    let at = 0;
    for (let i = 0; i < 60; i++) {
      const next = easeStep(at, 100);
      expect(next).toBeGreaterThanOrEqual(at);
      expect(next).toBeLessThanOrEqual(100);
      at = next;
    }
    expect(at).toBe(100);
  });
  it('lands within a pixel and never stalls under one', () => {
    expect(easeStep(99.4, 100)).toBe(100);
    expect(easeStep(98, 100)).toBe(99);
    expect(easeStep(95, 100)).toBeCloseTo(96.1, 5);
  });
  it('a line of 30 pt arrives over several frames, not one', () => {
    const frames: number[] = [];
    let at = 0;
    while (at < 30) { at = easeStep(at, 30); frames.push(at); }
    expect(frames.length).toBeGreaterThan(5);
    expect(frames[0]).toBeLessThan(10);
  });
  it('only a phone glides; the computer lands at once', () => {
    const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
    // And a phone only for growth he is watching arrive (`followGlides`, 2026-12-13).
    expect(pane).toMatch(/if \(scrollMirrorsWait\(\) && followGlides\(\{[\s\S]{0,260}?\}\)\) easeFollowTo\(el, top\);/);
  });
});

/** A tiny element tree: enough of `closest`, `contains` and `querySelectorAll` for pressedBlock. */
interface Fake { tag: string; cls: string[]; parent: Fake | null; kids: Fake[]; text: string }
function el(tag: string, cls: string[] = [], text = '', kids: Fake[] = []): Fake {
  const n: Fake = { tag, cls, parent: null, kids, text };
  for (const k of kids) k.parent = n;
  return n;
}
function matches(n: Fake, sel: string): boolean {
  return sel.split(',').map((x) => x.trim()).some((s) => (s.startsWith('.') ? n.cls.includes(s.slice(1)) : n.tag === s));
}
function all(n: Fake): Fake[] { return n.kids.flatMap((k) => [k, ...all(k)]); }
function wrap(n: Fake): unknown {
  return {
    _n: n,
    closest: (sel: string) => { for (let c: Fake | null = n; c; c = c.parent) if (matches(c, sel)) return wrap(c); return null; },
    contains: (o: { _n: Fake } | null) => { for (let c: Fake | null = o?._n ?? null; c; c = c.parent) if (c === n) return true; return false; },
    querySelectorAll: (sel: string) => all(n).filter((k) => matches(k, sel)).map(wrap),
    get innerText() { return n.text; },
  };
}
const unwrap = (x: unknown) => (x as { _n: Fake } | null)?._n ?? null;

describe('pressedBlock: the long press picks the paragraph under the finger (item 8)', () => {
  const p1 = el('p', [], 'Önce şu oldu.');
  const p2 = el('p', [], 'Kökü de belli: hesap yanlış.');
  const word = el('strong', [], 'Kökü');
  p2.kids.push(word); word.parent = p2;
  const md = el('div', ['markdown-body'], '', [p1, p2]);
  const row = el('div', ['chat-row'], '', [md]);

  it('the paragraph pressed, not the first one', () => {
    const got = pressedBlock(wrap(word) as Element, wrap(row) as HTMLElement);
    expect(unwrap(got)).toBe(p2);
    expect(blockText(got as HTMLElement)).toBe('Kökü de belli: hesap yanlış.');
  });
  it('a one-paragraph message is the message as a whole', () => {
    const only = el('p', [], 'Tek paragraf.');
    const r = el('div', [], '', [el('div', ['markdown-body'], '', [only])]);
    expect(pressedBlock(wrap(only) as Element, wrap(r) as HTMLElement)).toBeNull();
    expect(blockText(null)).toBe('');
  });
  it('a press outside the words (the time, the tick) picks nothing', () => {
    const meta = el('span', ['meta']);
    const r = el('div', [], '', [md, meta]);
    expect(pressedBlock(wrap(meta) as Element, wrap(r) as HTMLElement)).toBeNull();
  });
  it('Reply and Select text act on the pressed paragraph; Reply quotes it tied to its message', () => {
    const item = readFileSync('dashboard/src/components/sleepy/chat/TranscriptItem.tsx', 'utf8');
    expect(item.match(/onQuote\(item, blockText\(gestures\.block\.current\) \|\| undefined\)/g)).toHaveLength(2);
    expect(item.match(/selectMessageText\(gestures\.row\.current, gestures\.block\.current\)/g)).toHaveLength(2);
    const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
    expect(pane).toMatch(/if \(part && part\.trim\(\) && part\.trim\(\) !== item\.text\.trim\(\)\) \{ commentRef\.current\(part, item\.id\); return; \}/);
    expect(pane).toMatch(/commentRef\.current = selectionHandler\.comment;/);
  });
});

/** The message menu's rules in phoneChat.css (the menu-layer, -scrim, -stack, -row and the day chip lines). */
function menuBlock(css: string): string {
  return css.split('\n').filter((l) => /pg-msg-menu|pg-msg-row \{|pg-day-chip--current/.test(l) && !/^@media/.test(l)).join('\n');
}

describe('the long-press menu (item 7)', () => {
  const src = readFileSync('dashboard/src/components/sleepy/chat/PhoneMessageActions.tsx', 'utf8');
  const css = readFileSync('dashboard/src/components/phone/phoneChat.css', 'utf8');
  it('one tap outside closes it: on the finger\'s release, not only on a click', () => {
    expect(src).toMatch(/onPointerDown=\{onScrimDown\} onPointerUp=\{onScrimUp\}/);
    expect(src).toMatch(/if \(!scrimDown\.current \|\| !e\.isPrimary\) return;/);
  });
  it('it folds away before it is dropped, and opens from the message with a visible motion', () => {
    expect(MENU_CLOSE_MS).toBe(170);
    expect(src).toMatch(/closeTimer\.current = window\.setTimeout\(\(\) => closeRef\.current\(\), reduce \? 0 : menuCloseMs\(\)\);/);
    expect(css).toMatch(/\.pg-msg-menu-layer\[data-closing\] \.pg-msg-menu-stack \{ animation: pg-msg-menu-out var\(--pg-dur-pop-out\) var\(--pg-ease-pop-out\)/);
    expect(css).toMatch(/animation: pg-msg-menu-pop var\(--pg-dur-pop-in\) var\(--pg-ease-pop-in\);/);
    expect(css).toMatch(/@keyframes pg-msg-menu-pop \{ from \{ opacity: 0; transform: scale\(0\.86\); \}/);
  });
  it('its motion runs on the phone tokens, and the widget menu keeps its own entrance', () => {
    const tokens = readFileSync('dashboard/src/styles/tokens.css', 'utf8');
    expect(tokens).toMatch(/--pg-dur-pop-out: 170ms;/);
    expect(css).toMatch(/@keyframes pg-msg-menu-in \{ from \{ opacity: 0; transform: scale\(0\.96\); \} \}/);
    const added = menuBlock(css);
    expect(added).not.toMatch(/cubic-bezier|\b[1-9]\d*ms\b/);
  });
  it('the close duration is read from the token, the constant only stands in', () => {
    const g2 = globalThis as unknown as { document?: unknown; getComputedStyle?: unknown };
    const keep = g2.getComputedStyle;
    g2.document = { documentElement: {} };
    g2.getComputedStyle = () => ({ getPropertyValue: () => ' 200ms' });
    expect(menuCloseMs()).toBe(200);
    g2.getComputedStyle = () => ({ getPropertyValue: () => '' });
    expect(menuCloseMs()).toBe(MENU_CLOSE_MS);
    g2.getComputedStyle = keep;
  });
  it('while it folds, the dim still takes the closing tap\'s click (nothing behind it does)', () => {
    expect(css).toMatch(/\.pg-msg-menu-layer\[data-closing\] \.pg-msg-menu-stack \{ pointer-events: none; \}/);
    expect(css).not.toMatch(/\.pg-msg-menu-layer\[data-closing\] \{ pointer-events: none; \}/);
    expect(src).toMatch(/onClick=\{close\}/);
  });
  it('a row darkens under the finger, and the scrim\'s tap ticks', () => {
    expect(css).toMatch(/\.pg-msg-row:active \{ background:/);
    expect(src).toMatch(/data-testid="pg-msg-scrim" data-haptic="light"/);
  });
});

describe('the day chip and the haptics (items 6 and 9)', () => {
  const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
  it('stuck is read off the chip at its sticky line, never off a sibling (gap, margins, absolute layers)', () => {
    expect(pane).toMatch(/if \(chipIsStuck\(el, c\)\) c\.dataset\.rest = ''; else delete c\.dataset\.rest;/);
    expect(pane).toMatch(/return chip\.getBoundingClientRect\(\)\.top - scroller\.getBoundingClientRect\(\)\.top <= line \+ 1;/);
    expect(pane).not.toMatch(/previousElementSibling\.getBoundingClientRect|prev\.getBoundingClientRect\(\)\.bottom/);
  });
  it('the stuck day chip rests while the list rests, and only his scroll wakes it', () => {
    expect(pane).toMatch(/dayChipOnScroll\(el, draggingRef\.current \|\| performance\.now\(\) - inputAt\(\) < 1500\);/);
    expect(readFileSync('dashboard/src/components/phone/phoneChat.css', 'utf8')).toMatch(/\.pg-day-chip--current\[data-rest\] span \{ opacity: 0;/);
  });
  it('the answer\'s first words after his send tick once', () => {
    expect(pane).toMatch(/if \(was === undefined \|\| !answerAfterSend \|\| answerAfterSend === was\) return;/);
    expect(pane).toMatch(/haptic\('light'\);\s*\}, \[answerAfterSend/);
  });
});

describe('the Simulator round (wave 3)', () => {
  const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
  it('the haptic engine\'s own second click never blurs the field the first tap focused (Reply)', () => {
    expect(pane).toMatch(/function blurTextField\(target: Element\): void \{[\s\S]{0,700}if \(target\.matches\('\[data-haptic-engine\] > input'\)\) return;/);
    // The armed label itself is the first tap's target on every armed control: never skipped.
    expect(pane).not.toMatch(/if \(target\.closest\('\[data-haptic-engine\]'\)\) return;/);
  });
  it('a view that follows the answer counts as at the end, so the down arrow does not blink mid-glide', () => {
    expect(pane).toMatch(/setAtBottom\(stickRef\.current \|\| \(!rowsCutRef\.current && isAtBottom\(el\)\)\)/);
    expect(pane).toMatch(/setAtBottom\(stuckNow \|\| bottomNow\)/);
  });
  it('the keyboard glide matches the device form bar (220 ms)', () => {
    expect(KEYBOARD_CLOSE_MS).toBe(220);
  });
  it('message words are the answer body and the user bubble, not a class that does not exist', () => {
    const actions = readFileSync('dashboard/src/components/sleepy/chat/PhoneMessageActions.tsx', 'utf8');
    expect(actions).toMatch(/const WORDS = '\.markdown-body, \.chat-msg-user-bubble';/);
  });
});
