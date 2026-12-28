// The one scroll engine of the message lists (telefon-premium-cita C4, C7): the allowlist (no
// list file writes its scroll position itself), the phone glide's step, the keyboard drag, and
// the phone follow that stays at the bottom after his send until the ANSWER's start.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FOLLOW_SETTLE_MS,
  FOLLOW_TAU_MS,
  KEYBOARD_DRAG_DISMISS_PX,
  dragDismisses,
  followReleased,
  stopGlide,
  followBottom,
  glideFrom,
  glideScrollTo,
  glideStep,
  gliding,
  noteViewEdge,
  landAtUnread,
  rowLandingTop,
  UNREAD_LANDING_GAP_PX,
  scrollByPx,
  setScrollTop,
  viewEdgeOf,
  captureRowAnchor,
  heldTop,
  boxChanged,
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
  'dashboard/src/components/threads/useThreadFollow.ts',
  'dashboard/src/components/threads/PhoneThreadsChat.tsx',
  'dashboard/src/components/agents/AgentsFeed.tsx',
  'dashboard/src/components/aiteam/TeamConversation.tsx',
  'dashboard/src/components/sleepy/super/PhoneSheet.tsx',
  'dashboard/src/components/sleepy/super/useUnreadJump.ts',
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
    expect(read('dashboard/src/hooks/useChatScroller.ts')).toContain('if (atBottom.current) followBottom(el, { drawn: true });');
    expect(read('dashboard/src/components/aiteam/TeamConversation.tsx')).toContain('followBottom(el, { drawn: drawnRef.current });');
  });
});

describe('a Threads opening lands on the first unread (owner 2026-12-16, "okunmadığım yerden başlamalı")', () => {
  it('the New line sits just below the top; the browser clamps past the end', () => {
    expect(rowLandingTop(0, 900, 100)).toBe(800 - UNREAD_LANDING_GAP_PX);
    expect(rowLandingTop(200, 150, 100)).toBe(250 - UNREAD_LANDING_GAP_PX);
    expect(rowLandingTop(0, 105, 100)).toBe(0);
  });
  const list = (scrollTop: number) => {
    const el = { scrollTop, scrollHeight: 3000, clientHeight: 600, getBoundingClientRect: () => ({ top: 100 }) } as unknown as HTMLElement;
    return el;
  };
  it('with a New line it lands there at once; without one, at the newest end', () => {
    const el = list(0);
    landAtUnread(el, { getBoundingClientRect: () => ({ top: 1100 }) } as unknown as Element);
    expect(el.scrollTop).toBe(1000 - UNREAD_LANDING_GAP_PX);
    const end = list(0);
    landAtUnread(end, null);
    expect(end.scrollTop).toBe(3000);
  });
  it('both Threads views open through the one hook, the channel feed and the phone conversation', () => {
    expect(read('dashboard/src/components/threads/ThreadsFeed.tsx')).toContain(`useUnreadLanding(scrollRef, { last: goingLast ?? lastRef, anchor, divider: '[data-testid="threads-new-line"]', epoch: viewEpoch, resume: resumed, sent })`);
    expect(read('dashboard/src/components/threads/PhoneThreadsChat.tsx')).toContain(`useUnreadLanding(scrollRef, { last: goingLast ?? row.at, sent: goingLast, anchor: pin?.ref ?? null, divider: '[data-testid="threads-chat-unread"]' })`);
  });
  it('an opening that found no New line lands on the first one that appears, until he scrolls (review r1: a cached all-read feed, then fresh unread posts)', () => {
    const hook = read('dashboard/src/hooks/useChatScroller.ts');
    expect(hook).toContain('bare.current = !line;');
    expect(hook).toContain("if (bare.current && anchor) {");
    // Only while the opening's fresh feed is on its way: later posts are live growth (stay at the bottom).
    expect(hook).toContain('performance.now() - landedAt.current > BARE_WAIT_MS');
    expect(hook).toMatch(/\['touchstart', 'wheel', 'pointerdown', 'keydown'\][\s\S]{0,120}bare|const mine = \(\) => \{ bare\.current = false; \};/);
  });
});

describe('the phone glide: short and time based (owner 2026-12-13, "kayma hızı çok yavaş")', () => {
  /** Frames (at 60 a second) until the glide lands. */
  const framesTo = (d: number, view = 700, dt = 1000 / 60) => {
    let at = 0; let n = 0; const steps: number[] = [];
    while (at !== d && n < 400) { const next = glideStep(at, d, view, dt); steps.push(next - at); at = next; n++; }
    return { n, steps, at };
  };
  it('a line, a paragraph and a whole screenful all land within FOLLOW_SETTLE_MS', () => {
    for (const d of [26, 42, 87, 120, 300, 486, 600, 700]) {
      const { n, at } = framesTo(d);
      expect(at).toBe(d);
      expect(n * (1000 / 60)).toBeLessThanOrEqual(FOLLOW_SETTLE_MS);
    }
  });
  it('a line is there in under 100 ms, and never in one step (no "küt", 12 Dec)', () => {
    const { n, steps } = framesTo(26);
    expect(n * (1000 / 60)).toBeLessThan(100);
    expect(n).toBeGreaterThanOrEqual(3);
    expect(Math.max(...steps)).toBeLessThanOrEqual(26 / 2);
  });
  it('the same time on a 120 Hz screen as on a 60 Hz one (time based, not per frame)', () => {
    const slow = framesTo(486, 700, 1000 / 60).n * (1000 / 60);
    const fast = framesTo(486, 700, 1000 / 120).n * (1000 / 120);
    expect(Math.abs(slow - fast)).toBeLessThan(60);
    expect(fast).toBeLessThanOrEqual(FOLLOW_SETTLE_MS);
  });
  it('a frame that was held back is not one long jump: its step is computed for 50 ms at most', () => {
    expect(glideStep(0, 600, 700, 400)).toBe(glideStep(0, 600, 700, 50));
    expect(glideStep(0, 600, 700, 400)).toBeLessThan(600);
  });
  it('each step closes the same share of what is left: it decelerates, it never crawls', () => {
    const { steps } = framesTo(600);
    for (let i = 1; i < steps.length - 1; i++) expect(steps[i]).toBeLessThanOrEqual(steps[i - 1] + 0.001);
    expect(Math.min(...steps.slice(0, -1))).toBeGreaterThanOrEqual(4);
  });
  it('live content one pixel taller than the viewport does not jump, even after a slow frame', () => {
    for (const dt of [8, 17, 50, 250]) {
      const step = glideStep(0, 500, 500, dt, 'live');
      expect(step).toBeGreaterThan(0);
      expect(step).toBeLessThan(500);
      expect(glideStep(0, 501, 500, dt, 'live')).toBe(step);
      expect(glideStep(0, 1800, 500, dt, 'live')).toBe(step);
    }
  });
  it('farther than one screen lands at once: an opening, a history landing, a re-home (r1)', () => {
    expect(glideStep(0, 6000, 700)).toBe(6000);
    expect(glideStep(5200, 6000, 700)).toBe(6000);
  });
  it('never moves the wrong way and never overshoots, upward either', () => {
    expect(glideStep(100, 40)).toBeLessThan(100);
    expect(glideStep(100, 40)).toBeGreaterThanOrEqual(40);
    expect(glideStep(40.6, 40)).toBe(40);
    expect(glideStep(0, 9)).toBeLessThanOrEqual(9);
  });
  it('the time constant is well under a tenth of a second', () => {
    expect(FOLLOW_TAU_MS).toBeLessThanOrEqual(80);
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
    expect(el.scrollTop).toBeGreaterThan(0);
    expect(el.scrollTop).toBeLessThan(60);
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

describe('the engine knows where the view\'s bottom edge is, at every write (owner 2026-12-13)', () => {
  const list = (top: number, client: number) => ({ scrollTop: top, scrollHeight: 5000, clientHeight: client, isConnected: true } as unknown as HTMLElement);
  it('a landing, a move by a delta and a note of his own scroll all record offset + height', () => {
    const el = list(0, 554);
    expect(viewEdgeOf(el)).toBeNull();
    setScrollTop(el, 2886);
    expect(viewEdgeOf(el)).toEqual({ h: 554, bottom: 2886 + 554 });
    scrollByPx(el, -135);
    expect(viewEdgeOf(el)).toEqual({ h: 554, bottom: 2751 + 554 });
    el.scrollTop = 1000;
    noteViewEdge(el);
    expect(viewEdgeOf(el)).toEqual({ h: 554, bottom: 1554 });
  });
  it('the glide notes it each frame, so a keyboard coming up mid-glide keeps the right edge', () => {
    const q: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { q.push(cb); return q.length; });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const el = list(1000, 554);
    glideScrollTo(el, 1200);
    q.shift()!(0);
    expect(viewEdgeOf(el)).toEqual({ h: 554, bottom: el.scrollTop + 554 });
    vi.unstubAllGlobals();
  });
});

describe('a pull-back nobody asked for is never drawn (WebKit, 13 Dec: rows dropped 40 px and glided back)', () => {
  it('a glide starts where the view was noted, not where the browser pulled the offset back to', () => {
    // At the end (4609 of 4609); the Working line left as the answer arrived: offset 4569, end 4635.
    expect(glideFrom(4569, 4635, 547, { h: 547, bottom: 4609 + 547 })).toBe(4609);
  });
  it('never past the end: a list that really got shorter stays where the browser put it', () => {
    expect(glideFrom(4569, 4569, 547, { h: 547, bottom: 4609 + 547 })).toBe(4569);
    expect(glideFrom(4569, 4590, 547, { h: 547, bottom: 4609 + 547 })).toBe(4590);
  });
  it('a box that changed height, no note, or a view already further down: the offset as it is', () => {
    expect(glideFrom(4569, 4635, 300, { h: 547, bottom: 4609 + 547 })).toBe(4569);
    expect(glideFrom(4569, 4635, 547, null)).toBe(4569);
    expect(glideFrom(4620, 4635, 547, { h: 547, bottom: 4609 + 547 })).toBe(4620);
  });
  it('the glide loop uses it: the first frame after a pull-back is at or below the noted place', () => {
    const q: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { q.push(cb); return q.length; });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const el = { scrollTop: 0, scrollHeight: 5156, clientHeight: 547, isConnected: true } as unknown as HTMLElement;
    setScrollTop(el, 4609);
    // The browser's own move: the offset drops, the list is taller.
    el.scrollTop = 4569;
    (el as unknown as { scrollHeight: number }).scrollHeight = 5182;
    glideScrollTo(el, 4635);
    q.shift()!(0);
    expect(el.scrollTop).toBeGreaterThanOrEqual(4609);
    expect(el.scrollTop).toBeLessThanOrEqual(4635);
    // A pull-back with nothing new under it lands back in that one frame.
    stopGlide(el);
    setScrollTop(el, 4635);
    el.scrollTop = 4591;
    glideScrollTo(el, 4635);
    q.shift()!(16);
    expect(el.scrollTop).toBe(4635);
    vi.unstubAllGlobals();
  });
});

describe('the pane puts a pull-back back before anything notes it (13 Dec)', () => {
  const pane = read('dashboard/src/components/sleepy/ChatPane.tsx');
  it('asked where the list was redrawn (the pin effect, the size observer), never from a scroll event', () => {
    const pin = pane.slice(pane.indexOf('const pinnedConvRef = useRef(conv);'), pane.indexOf('}, [conv, scrollToBottom, undoPullBack]);'));
    // After the guards that read no layout (a view that does not follow, a commit that only grew a streamed text).
    expect(pin.indexOf('if (!stickRef.current || isStreamGrowth(prev, conv)) return;')).toBeGreaterThan(-1);
    expect(pin.indexOf('if (el) undoPullBack(el);')).toBeGreaterThan(pin.indexOf('isStreamGrowth(prev, conv)'));
    expect(pin.indexOf('if (el) undoPullBack(el);')).toBeLessThan(pin.indexOf('scrollToBottom();'));
    const ro = pane.slice(pane.indexOf('const ro = new ResizeObserver(() => {'));
    const at = ro.indexOf('undoPullBack(el);');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(ro.indexOf('if (stickRef.current) scrollToBottom();'));
    // A scroll nobody here wrote and no redraw made (a focused field brought into view) is a real move.
    const onScroll = pane.slice(pane.indexOf('onScroll={(e) => {'), pane.indexOf('onScroll={(e) => {') + 4000);
    expect(onScroll).not.toContain('undoPullBack');
  });
  it('no layout is read on every commit for it (CPU RCA K3): no effect without dependencies calls it', () => {
    expect(pane).not.toMatch(/useLayoutEffect\(\(\) => \{\s+const el = scrollRef\.current;\s+if \(el[^)]*\) undoPullBack\(el\);\s+\}\);/);
    const fn = pane.slice(pane.indexOf('const undoPullBack = useCallback('), pane.indexOf('/** One follow step of the Super chat'));
    // The ref and media guards come before the first layout read.
    expect(fn.indexOf('!scrollMirrorsWait()')).toBeLessThan(fn.indexOf('el.scrollTop'));
    expect(fn.indexOf('inputAt() < INPUT_QUIET_MS')).toBeLessThan(fn.indexOf('el.scrollTop'));
  });
  it('only for a phone that follows, never under a move of his or a jump', () => {
    const fn = pane.slice(pane.indexOf('const undoPullBack = useCallback('), pane.indexOf('/** One follow step of the Super chat'));
    expect(fn).toContain('!stickRef.current || glideRef.current || jumpHeldRef.current || !scrollMirrorsWait()');
    expect(fn).toContain('userDriving() || performance.now() - inputAt() < INPUT_QUIET_MS');
    expect(fn).toContain('glideFrom(el.scrollTop, el.scrollHeight - el.clientHeight, el.clientHeight, viewEdgeOf(el))');
  });
});

describe('a row never rewrites the same HTML on every commit (13 Dec: Safari pulled the list back 44 px each time)', () => {
  it('no chat component hands React a fresh { __html } object each render', () => {
    const card = read('dashboard/src/components/sleepy/chat/SurveyCard.tsx');
    expect(card).toContain('const inner = useMemo(() => ({ __html: html }), [html]);');
    expect(card).toContain('dangerouslySetInnerHTML={inner}');
    for (const file of ['dashboard/src/components/sleepy/chat/SurveyCard.tsx', 'dashboard/src/components/sleepy/chat/TranscriptItem.tsx', 'dashboard/src/components/sleepy/ChatPane.tsx']) {
      expect(read(file)).not.toMatch(/dangerouslySetInnerHTML=\{\{/);
    }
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

describe('a Threads list keeps its place when its box changes (owner 18 Dec: "thread detayını açınca ekran kayıyor")', () => {
  it('the row he was on goes back to the height he saw it at', () => {
    // A panel opened: his row moved 300 px down the content (the posts above it wrapped longer).
    expect(heldTop(1000, 40, 340)).toBe(1300);
    expect(heldTop(1000, 40, 40)).toBe(1000);
    expect(heldTop(10, 200, 0)).toBe(0);
  });
  it('the reader\'s row is the first one whose bottom is below the view\'s top', () => {
    const row = (top: number, bottom: number) => ({ getBoundingClientRect: () => ({ top, bottom }) });
    const rows = [row(-300, 80), row(80, 180), row(180, 400)];
    const el = { firstElementChild: { children: rows }, getBoundingClientRect: () => ({ top: 100 }) } as unknown as HTMLElement;
    const a = captureRowAnchor(el);
    expect(a?.row).toBe(rows[1]);
    expect(a?.offset).toBe(-20);
    const empty = { firstElementChild: { children: [] }, getBoundingClientRect: () => ({ top: 0 }) } as unknown as HTMLElement;
    expect(captureRowAnchor(empty)).toBeNull();
  });
  it('a scroll that comes with a box of another size is the layout\'s, not his (WebKit fires it before the observer)', () => {
    expect(boxChanged({ w: 1171, h: 700 }, 611, 700)).toBe(true);
    expect(boxChanged({ w: 1171, h: 700 }, 1171, 700)).toBe(false);
    expect(boxChanged(null, 611, 700)).toBe(false);
    expect(read('dashboard/src/hooks/useChatScroller.ts')).toContain('if (!el || !place.note(true)) return;');
    expect(read('dashboard/src/components/threads/threads.css')).toMatch(/\.th-stream-inner > \*,[\s\S]{0,140}overflow-anchor: none;/);
  });
  it('both Threads lists get it through the one opening hook, which notes the row after its own writes', () => {
    const hook = read('dashboard/src/hooks/useChatScroller.ts');
    expect(hook).toContain('const place = useHoldPlace(ref, atBottom);');
    expect(hook).toMatch(/ro\.observe\(el\);\s*if \(el\.firstElementChild\) ro\.observe\(el\.firstElementChild\);/);
    expect(hook).toMatch(/if \(atBottom\.current\) followBottom\(el, \{ drawn: true \}\);\s*else place\.hold\(\);\s*place\.note\(\);/);
  });
});
