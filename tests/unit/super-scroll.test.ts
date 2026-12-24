import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FOLLOW_AFTER_SEND_MS, INPUT_QUIET_MS, answerRowAfter, followGlides, followStep, keepBottomEdge, newVoiceLandings, ownAnchorIndex, ownSendLanding, shouldWrite, voiceBubblesChanged, voiceItemLanded, VOICE_ITEM_AFTER_BUBBLE_MS,
} from '../../dashboard/src/components/sleepy/super/superScroll';
import { landingFor } from '../../dashboard/src/components/sleepy/super/superUnread';
import { isOwnSend } from '../../dashboard/src/components/sleepy/chat/ownSend';

const CLEAR = 64;
const VIEW = 600;

/** A pane in miniature: content grows by `chunk` px per step, the follow runs once per step. */
function stream(o: { scrollTop: number; height: number; anchorTop: number | null; chunk: number; steps: number }) {
  let { scrollTop, height } = o;
  const writes: number[] = [];
  let stopped = false;
  for (let i = 0; i < o.steps && !stopped; i++) {
    height += o.chunk;
    const r = followStep({ scrollTop, maxTop: height - VIEW, anchorTop: o.anchorTop, clearance: CLEAR });
    if (shouldWrite(scrollTop, r.top, -Infinity, 0)) { writes.push(r.top - scrollTop); scrollTop = r.top; }
    stopped = r.stop;
  }
  return { scrollTop, height, writes, stopped };
}

describe('the Super chat scrolls like Telegram (owner 2026-11-13, rule C)', () => {
  it('his own send goes to the bottom, and a short reply is followed to its end', () => {
    // He sent at 1400 (his row's top); the view is at the bottom (maxTop 1000 → content 1600).
    const r = stream({ scrollTop: 1000, height: 1600, anchorTop: 1400, chunk: 30, steps: 5 });
    expect(r.stopped).toBe(false);
    expect(r.scrollTop).toBe(r.height - VIEW);
  });

  it('at the bottom, a long streamed answer stops with its start at the top of the view', () => {
    const start = 1500;
    const r = stream({ scrollTop: 1000, height: 1600, anchorTop: start, chunk: 40, steps: 100 });
    expect(r.stopped).toBe(true);
    // Its first line rests the rail's clearance under the view's top. (Mutation: cap off → at the bottom.)
    expect(start - r.scrollTop).toBe(CLEAR);
    // Each write moved the view down, never up, never by zero.
    for (const w of r.writes) expect(w).toBeGreaterThan(0);
  });

  it('never upward: a start already above the view stops the follow where it stands, with no write', () => {
    const r = followStep({ scrollTop: 900, maxTop: 1400, anchorTop: 300, clearance: CLEAR });
    expect(r).toEqual({ top: 900, stop: true });
    expect(shouldWrite(900, r.top, -Infinity, 0)).toBe(false);
  });

  it('no jump after the answer ends: once stopped, content growing below moves nothing', () => {
    const stoppedAt = 1436;
    // The pane no longer follows; were it asked again, the start is above its cap: no write.
    for (const maxTop of [1500, 2400, 9000]) {
      const r = followStep({ scrollTop: stoppedAt, maxTop, anchorTop: 1500, clearance: CLEAR });
      expect(r.top).toBe(stoppedAt);
      expect(shouldWrite(stoppedAt, r.top, -Infinity, 0)).toBe(false);
    }
  });

  it('scrolled up, nothing moves: no anchor follow is ever uncapped above the reader', () => {
    // The anchor's row is gone (-Infinity): the follow stops where it stands, never to the bottom.
    expect(followStep({ scrollTop: 120, maxTop: 900, anchorTop: Number.NEGATIVE_INFINITY, clearance: CLEAR })).toEqual({ top: 120, stop: true });
    // Nothing new yet (anchorTop null): only ever down to the bottom, never above scrollTop.
    expect(followStep({ scrollTop: 500, maxTop: 300, anchorTop: null, clearance: CLEAR }).top).toBe(500);
  });

  it('writes nothing during his gesture, and nothing that moves less than a pixel', () => {
    expect(shouldWrite(100, 160, 1000, 1000 + INPUT_QUIET_MS - 1)).toBe(false);
    expect(shouldWrite(100, 160, 1000, 1000 + INPUT_QUIET_MS)).toBe(true);
    expect(shouldWrite(100, 100.4, -Infinity, 0)).toBe(false);
    expect(INPUT_QUIET_MS).toBe(300);
  });

  it('the new answer is the row after the newest one on screen when the follow began', () => {
    expect(answerRowAfter(3, 1)).toBe(2);
    // The row he was looking at (even one still being written) is read: nothing new yet.
    expect(answerRowAfter(2, 1)).toBe(-1);
    // An empty transcript when the follow began: the first row is the answer.
    expect(answerRowAfter(1, -1)).toBe(0);
    expect(answerRowAfter(0, -1)).toBe(-1);
  });

  it('his own message anchors, unless it is taller than the view: then the reply after it', () => {
    const rows = [{ top: 0, height: 200 }, { top: 216, height: 100 }, { top: 332, height: 900 }];
    expect(ownAnchorIndex(rows, 1, VIEW, CLEAR)).toBe(1);
    const tall = [{ top: 0, height: 200 }, { top: 216, height: 800 }, { top: 1032, height: 100 }];
    expect(ownAnchorIndex(tall, 1, VIEW, CLEAR)).toBe(2);
    // Tall and nothing after it yet: nothing to stop at, the follow goes on (r1 minor).
    expect(ownAnchorIndex(tall.slice(0, 2), 1, VIEW, CLEAR)).toBe(-1);
    expect(ownAnchorIndex(rows, -1, VIEW, CLEAR)).toBe(-1);
  });

  it('a question card is never cut: it lands whole when it fits, its top when it does not', () => {
    expect(landingFor('question', 300, 500)).toBe(64);
    expect(landingFor('question', 470, 500)).toBe(30);
    expect(500 - landingFor('question', 470, 500)).toBeGreaterThanOrEqual(470);
    expect(landingFor('question', 584, 459)).toBe(12);
  });
});

describe('a voice message and its item are one send, by count, never by the order of two signals (end review r1)', () => {
  it('the usual order: bubble drawn (land), item arrives while the bubble is still there (nothing moves), bubble leaves', () => {
    const s = newVoiceLandings();
    expect(voiceBubblesChanged(s, 1, 0)).toBe(true);
    expect(voiceItemLanded(s, true, 900)).toBe(true);
    expect(voiceBubblesChanged(s, -1, 916)).toBe(false);
    expect(s).toEqual({ landed: 0, ahead: 0, leftAt: [] });
    // His next sends are ordinary sends, typed or spoken into the box.
    expect(voiceItemLanded(s, false, 2000)).toBe(false);
    expect(voiceItemLanded(s, true, 2000)).toBe(false);
  });
  it('the other order: the bubble leaves first, its item a commit later is still the same send', () => {
    const s = newVoiceLandings();
    voiceBubblesChanged(s, 1, 0);
    voiceBubblesChanged(s, -1, 900);
    expect(voiceItemLanded(s, true, 916)).toBe(true);
    expect(voiceItemLanded(s, true, 950)).toBe(false);
  });
  it('a bubble that goes away with no item (silent take, removed, failed) never swallows his next send', () => {
    const s = newVoiceLandings();
    voiceBubblesChanged(s, 1, 0);
    voiceBubblesChanged(s, -1, 500);
    // A typed or photo send right after: a send.
    expect(voiceItemLanded(s, false, 600)).toBe(false);
    // And a spoken one once the short window is over.
    expect(voiceItemLanded(s, true, 500 + VOICE_ITEM_AFTER_BUBBLE_MS)).toBe(false);
    expect(s.leftAt).toEqual([]);
  });
  it('a typed send while a voice bubble is still being written out is a send, and the bubble keeps its place in the count', () => {
    const s = newVoiceLandings();
    voiceBubblesChanged(s, 1, 0);
    expect(voiceItemLanded(s, false, 300)).toBe(false);
    expect(voiceItemLanded(s, true, 900)).toBe(true);
  });
  it('two voice messages in a row are each counted once', () => {
    const s = newVoiceLandings();
    voiceBubblesChanged(s, 1, 0);
    voiceBubblesChanged(s, 1, 100);
    expect(voiceItemLanded(s, true, 900)).toBe(true);
    voiceBubblesChanged(s, -1, 916);
    expect(voiceItemLanded(s, true, 1500)).toBe(true);
    voiceBubblesChanged(s, -1, 1516);
    expect(voiceItemLanded(s, true, 1600)).toBe(false);
  });
  it('the pane decides at the item, from the ledger and the item\'s voice take; a count drop sets no flag', () => {
    const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
    expect(pane).toContain('const voiceArrived = sent && voiceItemLanded(voiceLandingsRef.current, !!lastOwnItem?.voiceTake, performance.now());');
    expect(pane).toContain('if (!voiceBubblesChanged(voiceLandingsRef.current, pendingVoiceCount - was, performance.now())) return;');
    expect(pane).not.toContain('voiceLandedRef');
  });
});

describe('his own send lands on HIS message (owner 2026-12-13)', () => {
  it('at the end of the list his message is the last thing: the view goes to the end', () => {
    // 5000 px of content, a 600 px view, his 48 px message at the very end.
    expect(ownSendLanding({ maxTop: 4400, ownTop: 4952, clearance: CLEAR })).toEqual({ top: 4400, short: false });
  });
  it('a question card taller than the view trails the list: his message is on screen, not the bare end', () => {
    // His message at 4400, then a 486 px card and its margins: the end would put him 100 px above the view.
    const r = ownSendLanding({ maxTop: 4500, ownTop: 4400, clearance: CLEAR });
    expect(r).toEqual({ top: 4336, short: true });
    // On screen: under the top by the clearance.
    expect(4400 - r.top).toBe(CLEAR);
  });
  it('a short card under his message still fits: the end', () => {
    expect(ownSendLanding({ maxTop: 4400, ownTop: 4700, clearance: CLEAR }).short).toBe(false);
  });
  it('no row to measure (a queued message, Latest): the end; never a negative offset', () => {
    expect(ownSendLanding({ maxTop: 4400, ownTop: null, clearance: CLEAR })).toEqual({ top: 4400, short: false });
    expect(ownSendLanding({ maxTop: -20, ownTop: null, clearance: CLEAR }).top).toBe(0);
    expect(ownSendLanding({ maxTop: 300, ownTop: 10, clearance: CLEAR })).toEqual({ top: 0, short: true });
  });
  it('his own LONG message with nothing tall after it: the end, and the follow stays on (end review r1)', () => {
    // A 400 px view, his 500 px message last (only the 40 px Working line and the padding after it).
    const sh = 3000; const view = 400; const ownTop = sh - 52 - 500;
    expect(ownSendLanding({ maxTop: sh - view, ownTop, ownBottom: ownTop + 500, view, clearance: CLEAR })).toEqual({ top: sh - view, short: false });
    // The same long message with a card taller than the view after it: his message's top.
    const sh2 = 3600;
    expect(ownSendLanding({ maxTop: sh2 - view, ownTop, ownBottom: ownTop + 500, view, clearance: CLEAR })).toEqual({ top: ownTop - CLEAR, short: true });
  });
  it('a message that fits, pushed off by the card under it: his message (what trails decides)', () => {
    // 554 px view; his 48 px message, then a 486 px card and its margins.
    const view = 554; const sh = 5054; const ownTop = 4400;
    expect(ownSendLanding({ maxTop: sh - view, ownTop, ownBottom: ownTop + 48, view, clearance: CLEAR })).toEqual({ top: 4336, short: true });
  });
  it('the keyboard is up (a 105 px list): his message and the Working line under it are the end, followed (iPhone Simulator 13 Dec)', () => {
    // 6655 px of content; his 40 px message, then 68 px (the Working line and the padding).
    const sh = 6655; const view = 105; const ownTop = sh - 68 - 40;
    // Judged against the shrunk box alone it rested 67 px short of the end, unpinned.
    expect(ownSendLanding({ maxTop: sh - view, ownTop, ownBottom: ownTop + 40, view, clearance: CLEAR })).toEqual({ top: ownTop - CLEAR, short: true });
    // Against the list at rest (the keyboard gives 470 px back): the end, and the follow stays on.
    expect(ownSendLanding({ maxTop: sh - view, ownTop, ownBottom: ownTop + 40, view, restView: view + 470, clearance: CLEAR })).toEqual({ top: sh - view, short: false });
    // The handoff's numbers: a 150 px list, 68 px trailing.
    expect(ownSendLanding({ maxTop: sh - 150, ownTop, ownBottom: ownTop + 40, view: 150, restView: 620, clearance: CLEAR }).short).toBe(false);
  });
  it('the keyboard is up and a question card taller than the resting view trails: still his message, inside the box as it is', () => {
    // Resting view 554; his 48 px message, then a 606 px card. Keys up: a 150 px list.
    const view = 150; const rest = 554; const sh = 5054; const ownTop = 4400;
    const r = ownSendLanding({ maxTop: sh - view, ownTop, ownBottom: ownTop + 48, view, restView: rest, clearance: CLEAR });
    expect(r).toEqual({ top: 4336, short: true });
    expect(r.top).toBeLessThanOrEqual(sh - view);
  });
  it('no keyboard: restView equal to the view changes nothing', () => {
    const view = 554; const sh = 5054; const ownTop = 4400;
    expect(ownSendLanding({ maxTop: sh - view, ownTop, ownBottom: ownTop + 48, view, restView: view, clearance: CLEAR })).toEqual({ top: 4336, short: true });
    expect(ownSendLanding({ maxTop: 2600, ownTop: 2448, ownBottom: 2948, view: 400, restView: 400, clearance: CLEAR })).toEqual({ top: 2600, short: false });
  });
  it('the pane lands text, photo, voice and a queued message through it, and rests when short', () => {
    const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
    const body = pane.slice(pane.indexOf('const placeAtBottom = useCallback'), pane.indexOf('}, [takeAnchor, itemRows]);'));
    expect(body).toContain('ownSendLanding({');
    expect(body).toMatch(/if \(short\) \{[\s\S]*?stickRef\.current = false;[\s\S]*?captureAnchorRef\.current\(\);/);
    // A voice message is a send the moment its bubble is drawn; its words arriving later move nothing.
    expect(pane).toMatch(/placeAtBottom\(null, rows\?\.length \? rows\[rows\.length - 1\] : null\);/);
    expect(pane).toMatch(/if \(sent && voiceArrived\) \{\n\s+if \(stickRef\.current\) takeAnchor\(lastUserItemId\);\n\s+return;/);
    expect(body).toContain('ownBottom: row ? contentTopOf(row, el) + row.offsetHeight : null,');
    expect(body).toContain('view: el.clientHeight,');
    // Short is judged against the list at rest, never a keyboard-shrunk box.
    expect(body).toContain('restView: el.clientHeight + keyboardShrink(),');
    // A message queued mid-turn moves the view in every chat, the phone's mirror included.
    const queued = pane.slice(pane.indexOf('const onQueued = () => {'), pane.indexOf('// A stage strip is not something the owner sent'));
    expect(queued).not.toContain('superView');
    expect(queued).toContain('placeAtBottom(null);');
  });
});

describe('the keyboard keeps the bottom edge (owner 2026-12-13, "klavye açılıyor, fırlıyor, zıplıyor")', () => {
  it('the keyboard up: the offset grows by what the box lost, so the last line stays on the composer', () => {
    // 844 -> 508 screen: the list's box goes 554 -> 218. At the end (max 4294) and further up alike.
    expect(keepBottomEdge(4294 + 554, 218)).toBe(4294 + 336);
    expect(keepBottomEdge(3000 + 554, 218)).toBe(3336);
  });
  it('the keyboard down puts the view back exactly, over as many frames as its slide takes', () => {
    const edge = 3000 + 554;
    let top = keepBottomEdge(edge, 218);
    for (const h of [236, 341, 461, 510, 534, 551, 554]) top = keepBottomEdge(edge, h);
    expect(top).toBe(3000);
    expect(keepBottomEdge(100 + 218, 554)).toBe(0);
  });
  it('the box growing at the end is not corrected twice: the browser has clamped the offset already', () => {
    // At the end with the keyboard up (offset 4630 of a 4848 list, box 218); the box grows to 554
    // and the browser clamps the offset to 4294 before anyone is told. The edge was 4848: 4294.
    expect(keepBottomEdge(4630 + 218, 554)).toBe(4294);
  });
  it('the pane applies it in the ResizeObserver, before the paint, on a phone, pinned or not, with no glide', () => {
    const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
    const ro = pane.slice(pane.indexOf('noteViewEdge(el);\n    const ro = new ResizeObserver'), pane.indexOf('ro.observe(el);'));
    expect(ro).toMatch(/const was = viewEdgeOf\(el\);\n\s+const boxH = el\.clientHeight;\n\s+if \(scrollMirrorsWait\(\) && was && was\.h > 0 && boxH > 0 && was\.h !== boxH && !glideRef\.current\n\s+&& performance\.now\(\) - inputAt\(\) >= INPUT_QUIET_MS\) \{\n\s+const to = keepBottomEdge\(was\.bottom, boxH\);/);
    // The edge is re-read on a real scroll only, never on the clamp that comes with a box change.
    expect(pane).toContain('if (el.clientHeight === viewEdgeOf(el)?.h) noteViewEdge(el);');
    // The unread jump writes through the engine too, so its landing is the edge the keyboard keeps.
    expect(readFileSync('dashboard/src/components/sleepy/super/useUnreadJump.ts', 'utf8')).toContain('setScrollTop(scroller, top);');
    expect(ro).toContain('setScrollTop(el, to);');
    expect(ro).not.toContain('glideScrollTo');
    // Before the follow's own step, so a pinned view has nothing left to glide.
    expect(ro.indexOf('keepBottomEdge(')).toBeLessThan(ro.indexOf('if (stickRef.current) scrollToBottom();'));
  });
});

describe('the follow glides only for growth he is watching arrive (owner 2026-12-13)', () => {
  const idle = { distance: 243, view: 554, busy: false, sinceSendMs: 60_000, gliding: false };
  it('an opening, a history landing and a picture loading in a chat at rest land in the same frame', () => {
    expect(followGlides(idle)).toBe(false);
    expect(followGlides({ ...idle, distance: 1468 })).toBe(false);
  });
  it('an answer being written and the reply to his send glide', () => {
    expect(followGlides({ ...idle, busy: true })).toBe(true);
    expect(followGlides({ ...idle, sinceSendMs: 300 })).toBe(true);
    expect(followGlides({ ...idle, sinceSendMs: FOLLOW_AFTER_SEND_MS })).toBe(false);
  });
  it('keeps live growth and ongoing motion smooth beyond a screenful', () => {
    expect(followGlides({ ...idle, busy: true, distance: 555 })).toBe(true);
    expect(followGlides({ ...idle, gliding: true })).toBe(true);
    expect(followGlides({ ...idle, gliding: true, distance: 900 })).toBe(true);
    expect(followGlides({ ...idle, sinceSendMs: 300, distance: 900 })).toBe(true);
  });
  it('nothing to move, or an unmeasured view: no glide', () => {
    expect(followGlides({ ...idle, busy: true, distance: 0 })).toBe(false);
    expect(followGlides({ ...idle, busy: true, view: 0 })).toBe(false);
  });
  it('the pane asks it in the one follow step', () => {
    const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
    const step = pane.slice(pane.indexOf('const superStep = useCallback'), pane.indexOf('}, [superAnchorTop, easeFollowTo]);'));
    expect(step).toMatch(/if \(scrollMirrorsWait\(\) && followGlides\(\{/);
    expect(step).toContain('})) easeFollowTo(el, top);');
  });
});

describe('ONE scroll owner in the Super pane', () => {
  const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
  it('every follow write, in every chat, goes through superStep (owner 2026-11-15, Claude Desktop)', () => {
    const body = pane.slice(pane.indexOf('const scrollToBottom = useCallback'), pane.indexOf('}, [superStep]);', pane.indexOf('const scrollToBottom = useCallback')));
    expect(body).not.toMatch(/scrollTop = /);
    expect(body.match(/superStep\((el|now)\)/g)).toHaveLength(2);
    expect(pane).not.toMatch(/holdAtUnread|useFollowUnread|followRowRef|SuperUnreadBar/);
  });
  it('only his own send moves the view: the mount and an echo do not', () => {
    // An ordinary chat's resumed history is no send either: a send is stamped just now.
    expect(pane).toMatch(/&& \(superView \|\| Date\.now\(\) - \(lastOwnItem\?\.ts \?\? 0\) < FRESH_SEND_MS\);/);
    expect(pane).toMatch(/if \(!sent\) \{\n\s+if \(!superView\) \{ setStick\(true\); scrollToBottom\(\); \}\n\s+return;\n\s+\}/);
    expect(pane).toMatch(/placeAtBottom\(lastUserItemId\);\n(?:\s+riseFromComposer\(scrollRef\.current, lastUserItemId\);\n)?\s+\}, \[lastUserItemId/);
    expect(pane).toMatch(/const lastOwnItem = \[\.\.\.conv\.items\]\.reverse\(\)\.find\(\(it\): it is ChatUserItem => it\.kind === 'user' && isOwnSend\(it\)\);/);
  });
  it('only HIS send stops the view, in every chat: a server prompt, an event, an echo or a drain never does', () => {
    const base = { kind: 'user' as const, id: 'u1', text: 'bir hikaye anlat', ts: 1 };
    expect(isOwnSend(base)).toBe(true);
    expect(isOwnSend({ ...base, serverPrompt: true })).toBe(false);
    expect(isOwnSend({ ...base, echo: true })).toBe(false);
    expect(isOwnSend({ ...base, queued: true })).toBe(false);
    expect(isOwnSend({ ...base, superEvent: 'child-done' })).toBe(false);
    expect(isOwnSend({ ...base, text: '', stageMedia: [{ ref: 'a' }] })).toBe(false);
    // The server's opening prompt (sleep, a delegate run) is marked where it lands.
    const session = readFileSync('dashboard/src/components/sleepy/chatSession.ts', 'utf8');
    expect(session).toMatch(/const echoed: ChatUserItem = \{ kind: 'user', id: nextItemId\(\), text: ev\.text, ts: Date\.now\(\), serverPrompt: true \};/);
  });
  it('a queued message moves the view at his press, never at the queue drain (r1)', () => {
    const session = readFileSync('dashboard/src/components/sleepy/chatSession.ts', 'utf8');
    const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
    // Only the drain marks its item; a "Send now" press does not.
    expect(session).toMatch(/\.\.\.\(draining \? \{ queued: true as const \} : \{\}\)/);
    expect(session).toMatch(/draining = true;\n\s+try \{ flushOne\(\); \} finally \{ draining = was; \}/);
    // Every Composer enqueue goes through the one helper that tells the pane.
    expect(composer).toMatch(/const enqueue = \(opts\?: \{ steerWhenPossible: true; outbox\?: true \}\): void \| boolean => \{ const took = session\.enqueue\(message, opts\); if \(took !== false\) onQueued\?\.\(\); return took; \};/);
    expect(composer.match(/session\.enqueue\(message/g)).toHaveLength(1);
    expect(pane).toMatch(/onQueued=\{onQueued\}/);
  });
  it('the anchor is an item, never a scroll number, and is not taken unmeasured (r1)', () => {
    expect(pane).not.toMatch(/answerRowIndex|contentEnd\(/);
    // Anchored on item rows only: never a trailing card or the live line (r2).
    expect(pane).toMatch(/\{superView && <div data-items-end hidden \/>\}/);
    expect(pane).not.toMatch(/transcriptRows\(\)\.at\(-1\)/);
    expect(pane).toMatch(/if \(after < 0 && \(at\.after \|\| at\.afterId\)\) return ANCHOR_GONE;/);
    expect(pane).toMatch(/const ready = !!el && el\.clientHeight > 0 && !historyPendingRef\.current;/);
    // A garaged turn end keeps his own anchor.
    expect(pane).toMatch(/if \(!el \|\| el\.clientHeight === 0\) return;\n\s+takeAnchor\(null\);/);
  });
  it('the jump hands the focus back to the composer on a pointer screen (r1)', () => {
    expect(pane).toMatch(/const refocusComposer = \(\) => \{ if \(window\.matchMedia\('\(hover: hover\)'\)\.matches\) session\.focus\(\); \};/);
    expect(pane).toMatch(/onGone=\{refocusComposer\}/);
  });
  it('the follow re-arms only on HIS scroll to the bottom, in every chat', () => {
    expect(pane).toMatch(/setStick\(stick && !stickRef\.current && !readerMoving \? false : stick, true\);/);
  });
  it('the ↓ button floats over the text in every chat: no strip is reserved (owner 2026-11-15)', () => {
    const css = readFileSync('dashboard/src/components/sleepy/ChatPane.css', 'utf8');
    expect(css).not.toMatch(/--chat-float-strip/);
    expect(css).toMatch(/\.chat-jump \{\n\s+position: absolute;[\s\S]*?width: 32px;\n\s+height: 32px;[\s\S]*?border-radius: var\(--radius-full\);/);
    expect(pane).toMatch(/<JumpToLatest\n\s+shown=\{!atBottom\}/);
  });
});
