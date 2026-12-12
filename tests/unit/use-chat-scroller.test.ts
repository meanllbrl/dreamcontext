// The one scroll engine of the message lists (telefon-premium-cita C4, C7): the allowlist (no
// list file writes its scroll position itself), the phone glide's step, the keyboard drag, and
// the phone follow that stays at the bottom after his send until the ANSWER's start.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FOLLOW_MAX_STEP,
  KEYBOARD_DRAG_DISMISS_PX,
  dragDismisses,
  followReleased,
  stopGlide,
  followBottom,
  glideScrollTo,
  glideStep,
  gliding,
  type DragDismissState,
} from '../../dashboard/src/hooks/useChatScroller';
import { answerAfterOwn } from '../../dashboard/src/components/sleepy/super/superScroll';

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** The message lists whose scroll position only the engine writes. */
const ALLOWLIST = [
  'dashboard/src/components/sleepy/ChatPane.tsx',
  'dashboard/src/components/threads/ThreadsFeed.tsx',
  'dashboard/src/components/threads/ThreadPanel.tsx',
  'dashboard/src/components/agents/AgentsFeed.tsx',
  'dashboard/src/components/aiteam/TeamConversation.tsx',
  'dashboard/src/components/sleepy/super/PhoneSheet.tsx',
];
const RAW_WRITE = /\bscrollTop\s*(?:[-+]?=)(?!=)|\.scrollTo\(|\.scrollBy\(|\.scrollIntoView\(/;

describe('one scroll engine (C4)', () => {
  it('no allowlisted message list writes its scroll position itself', () => {
    for (const f of ALLOWLIST) {
      const lines = read(f).split('\n');
      const raw = lines
        .map((l, i) => ({ l, n: i + 1 }))
        // Comments may name the old writes.
        .filter(({ l }) => !/^\s*(\/\/|\*|\/\*)/.test(l) && RAW_WRITE.test(l));
      expect(raw.map(({ l, n }) => `${f}:${n}: ${l.trim()}`)).toEqual([]);
    }
  });

  it('the chat, Threads and the AI Team follow through the engine', () => {
    expect(read('dashboard/src/components/sleepy/ChatPane.tsx')).toContain('glideScrollTo(el, target,');
    expect(read('dashboard/src/components/threads/ThreadsFeed.tsx')).toContain('followBottom(el, { drawn: filled.current })');
    expect(read('dashboard/src/components/aiteam/TeamConversation.tsx')).toContain('followBottom(el, { drawn: drawnRef.current });');
  });
});

describe('the phone glide (C4, flow 5)', () => {
  it('a line arriving glides: never more than FOLLOW_MAX_STEP a frame, and it lands exactly', () => {
    for (const d of [26, 42, 80, 87, 120]) {
      let at = 0;
      const frames: number[] = [];
      while (at < d && frames.length < 200) { const next = glideStep(at, d); frames.push(next - at); at = next; }
      expect(at).toBe(d);
      expect(Math.max(...frames)).toBeLessThanOrEqual(FOLLOW_MAX_STEP);
    }
  });
  it('a 42 px paragraph is caught up within about a sixth of a second (10 frames)', () => {
    let at = 0; let n = 0;
    while (at < 42) { at = glideStep(at, 42); n++; }
    expect(n).toBeLessThanOrEqual(10);
  });
  it('farther than one screen lands at once: an opening, a history landing, a re-home (r1)', () => {
    expect(glideStep(0, 6000, 700)).toBe(6000);
    expect(glideStep(5200, 6000, 700)).toBe(6000);
    // Within a screen but past two lines: a few frames, never a crawl.
    let at = 0; let n = 0;
    while (at < 600) { at = glideStep(at, 600, 700); n++; }
    expect(n).toBeLessThanOrEqual(30);
  });
  it('a line or two still glides at <= FOLLOW_MAX_STEP with the view given', () => {
    for (const d of [26, 42, 80, 87, 120]) {
      let at = 0;
      while (at < d) { const next = glideStep(at, d, 700); expect(next - at).toBeLessThanOrEqual(FOLLOW_MAX_STEP); at = next; }
    }
  });
  it('no seam: the cap grows smoothly past a paragraph (Simulator 12 Dec: 87 px stepped 13 px)', () => {
    const first = (d: number) => glideStep(0, d, 700);
    expect(first(121) - first(120)).toBeLessThan(1);
    expect(first(87)).toBeLessThanOrEqual(FOLLOW_MAX_STEP);
  });
  it('never moves the wrong way and never overshoots upward either', () => {
    expect(glideStep(100, 40)).toBeGreaterThanOrEqual(100 - FOLLOW_MAX_STEP);
    expect(glideStep(100, 40)).toBeLessThan(100);
    expect(glideStep(40.6, 40)).toBe(40);
  });
});

describe('glideScrollTo and followBottom', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  function fakeList(height: number, client: number) {
    const el = { scrollTop: 0, scrollHeight: height, clientHeight: client, isConnected: true, addEventListener: vi.fn() } as unknown as HTMLElement;
    return el;
  }
  function frames() {
    const q: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { q.push(cb); return q.length; });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    return { run: (n: number) => { for (let i = 0; i < n && q.length; i++) q.shift()!(0); }, pending: () => q.length };
  }
  it('glides to the target a step a frame and stops when his input says no', () => {
    const f = frames();
    const el = fakeList(1000, 400);
    let allow = true;
    glideScrollTo(el, 60, () => allow);
    expect(gliding(el)).toBe(true);
    f.run(3);
    expect(el.scrollTop).toBe(3 * FOLLOW_MAX_STEP);
    allow = false;
    f.run(1);
    expect(f.pending()).toBe(0);
    expect(gliding(el)).toBe(false);
  });
  it('followBottom on a touch screen chases the end as it grows; a computer lands at once', () => {
    const f = frames();
    vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: q === '(hover: none)' }) });
    vi.stubGlobal('performance', { now: () => 10_000 });
    const el = fakeList(1000, 400);
    el.scrollTop = 560;
    followBottom(el, { drawn: true });
    f.run(2);
    (el as unknown as { scrollHeight: number }).scrollHeight = 1100; // a new post landed mid-glide
    f.run(200);
    expect(el.scrollTop).toBe(700);
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const mac = fakeList(1000, 400);
    followBottom(mac, { drawn: true });
    expect(mac.scrollTop).toBe(1000);
  });
  it('an empty-to-full first fill on a phone lands in one frame (r1)', () => {
    const f = frames();
    vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: q === '(hover: none)' }) });
    vi.stubGlobal('performance', { now: () => 10_000 });
    const el = fakeList(6400, 700);
    followBottom(el, { drawn: true });
    f.run(1);
    expect(el.scrollTop).toBe(5700);
  });
  it('reduced motion: the glide lands at once', () => {
    const f = frames();
    vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' }) });
    const el = fakeList(1000, 400);
    el.scrollTop = 560;
    glideScrollTo(el, 600);
    f.run(1);
    expect(el.scrollTop).toBe(600);
  });
  it('the first fill lands at once on a phone too', () => {
    frames();
    vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: q === '(hover: none)' }) });
    const el = fakeList(1000, 400);
    followBottom(el, { drawn: false });
    expect(el.scrollTop).toBe(1000);
  });
});

describe('pulling the messages down puts the keyboard away (C7, AC9)', () => {
  const start = (): DragDismissState => ({ fromX: 100, fromY: 300, way: null, done: false });
  it('a downward vertical drag past the threshold dismisses, once per gesture', () => {
    const s = start();
    expect(dragDismisses(s, 101, 310)).toBe(false);
    expect(dragDismisses(s, 102, 300 + KEYBOARD_DRAG_DISMISS_PX)).toBe(true);
    expect(dragDismisses(s, 102, 360)).toBe(false);
  });
  it('a 40 px pull (the owner\'s criterion) dismisses', () => {
    const s = start();
    expect(dragDismisses(s, 100, 320) || dragDismisses(s, 100, 340)).toBe(true);
  });
  it('an upward drag never does', () => {
    const s = start();
    for (let y = 290; y > 100; y -= 10) expect(dragDismisses(s, 100, y)).toBe(false);
  });
  it('a sideways swipe (a reply) never does, even if it later turns down', () => {
    const s = start();
    expect(dragDismisses(s, 130, 302)).toBe(false);
    expect(dragDismisses(s, 140, 360)).toBe(false);
  });
  it('the hook listens passively, on a touch screen, while a chat text field has focus, never from the composer, a menu or a selection', () => {
    const src = read('dashboard/src/hooks/useChatScroller.ts');
    expect(src).toContain("el.addEventListener('touchmove', onMove, { passive: true });");
    expect(src).not.toContain('preventDefault');
    expect(src).toContain("if (!dismiss || !touchScreen() || e.touches.length !== 1 || !heldTextField() || selecting()) return;");
    expect(src).toContain("[data-haptic-engine], [role=\"menu\"], .chat-cmp-card, input, textarea, [contenteditable=\"true\"]");
  });
});

describe('after his send a phone stays at the bottom until the answer\'s start (owner 2026-12-12)', () => {
  it('the anchor is the row after his message, or none until the answer has a row', () => {
    expect(answerAfterOwn(5, 3)).toBe(4);
    expect(answerAfterOwn(4, 3)).toBe(-1);
    expect(answerAfterOwn(4, -1)).toBe(-1);
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  /** Frames whose cancel really cancels, and ChatPane's setStick as far as the glide sees it. */
  function stopScene(height: number, client: number) {
    const q = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { q.set(++id, cb); return id; });
    vi.stubGlobal('cancelAnimationFrame', (n: number) => { q.delete(n); });
    const el = { scrollTop: 0, scrollHeight: height, clientHeight: client, isConnected: true, addEventListener: vi.fn() } as unknown as HTMLElement;
    const stick = { current: true };
    const setStick = (next: boolean) => { if (followReleased(stick.current, next)) stopGlide(el); stick.current = next; };
    /** One frame: the glide's step, then the list's scroll event, which re-says "not following". */
    const frame = () => {
      const [k, cb] = q.entries().next().value ?? [];
      if (!cb) return false;
      q.delete(k!); cb(0);
      setStick(stick.current);
      return true;
    };
    return { el, stick, setStick, frame };
  }
  it('the follow\'s own stop lands on the cap even though every scroll echo re-says "not following" (r3)', () => {
    // A 300 px card landed at once in a 700 px view; the stop step glides to the cap and clears
    // stickRef itself (not through setStick).
    const s = stopScene(2000, 700);
    glideScrollTo(s.el, 300);
    s.stick.current = false;
    let n = 0;
    while (s.frame() && n < 120) n++;
    expect(s.el.scrollTop).toBe(300);
  });
  it('a release of his (following -> not) ends the glide where it stands', () => {
    const s = stopScene(2000, 700);
    glideScrollTo(s.el, 300);
    s.frame(); s.frame();
    const at = s.el.scrollTop;
    expect(at).toBeGreaterThan(0);
    s.setStick(false);
    expect(s.frame()).toBe(false);
    expect(s.el.scrollTop).toBe(at);
    expect(followReleased(true, false)).toBe(true);
    expect(followReleased(false, false)).toBe(false);
    expect(followReleased(true, true)).toBe(false);
  });
  it('the follow\'s own stop lands on the cap; only a view he takes ends the glide (r2)', () => {
    const pane = read('dashboard/src/components/sleepy/ChatPane.tsx');
    // The one release point stops the glide, on the release only...
    expect(pane).toMatch(/if \(next && !stickRef\.current\) takeAnchor\(null\);[\s\S]{0,700}?if \(followReleased\(stickRef\.current, next\)\) stopGlide\(scrollRef\.current\);\s*stickRef\.current = next;/);
    // ...so the glide's own gate never reads the stick (the stop step clears it in the same call).
    const ease = pane.slice(pane.indexOf('const easeFollowTo = useCallback'), pane.indexOf('const superStep = useCallback'));
    expect(ease).toContain('glideScrollTo(el, target,');
    expect(ease).not.toMatch(/=>\s*stickRef\.current/);
  });
  it('only the phone takes it; a computer keeps rule C (his own message)', () => {
    const pane = read('dashboard/src/components/sleepy/ChatPane.tsx');
    expect(pane).toMatch(/if \(scrollMirrorsWait\(\) && own >= 0\) \{\s*i = answerAfterOwn\(rows\.length, own\);\s*if \(i < 0\) return null;\s*\} else i = ownAnchorIndex\(spans, own, el\.clientHeight, RAIL_CLEARANCE\);/);
  });
});
