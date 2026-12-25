/**
 * The phone chat screen, owner 2026-12-08 morning (three findings on one screen):
 *   1. a tap no longer pops the desktop hover bar; a swipe left replies, a long press opens the
 *      actions in a menu under the message (PhoneMessageActions); the reply is the composer's own
 *      chip at the caret (owner, later that day: "bizde bir yanıt şeridi diye bir şey yok");
 *   2. the keyboard flag no longer reads only `innerHeight - visualViewport.height` (useKeyboardUp);
 *   3. a scroll hold never measures a sticky row (the stuck day chip), the flicker's root.
 * And the mic: always there, and a take spoken into a box that holds anything is dictated into it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { boxHoldsSomething, insertRef, readScratch, type Attachment } from '../../dashboard/src/components/sleepy/chat/composerScratch.js';
import { insertTakeAt, isTokenRef, parseRefTokens, refToken } from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import { keyboardOrientation, readKeyboard } from '../../dashboard/src/hooks/useKeyboardUp.js';
import {
  SWIPE_MAX_PX, SWIPE_REPLY_PX, SWIPE_SLOP_PX, menuTop, messageExcerpt, swipeIntent, swipeOffset,
} from '../../dashboard/src/components/sleepy/chat/PhoneMessageActions.js';
import { keyboardBase, keyboardShown } from '../../dashboard/src/hooks/useKeyboardUp.js';
import { appBox } from '../../dashboard/src/hooks/useAppViewport.js';
import { movesWithContent } from '../../dashboard/src/components/sleepy/chat/chatEntities.js';

const read = (p: string) => readFileSync(p, 'utf-8');

describe('swipe to reply', () => {
  it('a small move is not decided yet (a tap stays a tap)', () => {
    expect(swipeIntent(SWIPE_SLOP_PX - 1, 3)).toBeNull();
  });
  it('mostly leftward is a swipe (the reference recording); vertical or rightward is a scroll', () => {
    expect(swipeIntent(-30, 6)).toBe('swipe');
    expect(swipeIntent(-12, 20)).toBe('scroll');
    expect(swipeIntent(30, 2)).toBe('scroll');
  });
  it('released, the message springs home with a short overshoot (owner 10 Dec, "Telegram gibi"), and the phone CSS alone carries it', () => {
    const css = read('dashboard/src/components/phone/phoneChat.css');
    expect(css).toContain('body[data-phone-glass] [data-pg-msg][data-swipe-back] > :not(.pg-swipe-reply) { transition: transform var(--pg-dur-base) var(--pg-ease-overshoot); }');
    // The gestures and their CSS live only under the phone's glass face: the Mac is untouched.
    expect(css).not.toMatch(/^\s*\[data-pg-msg\]/m);
    expect(read('dashboard/src/components/sleepy/chat/PhoneMessageActions.tsx')).toContain('}, SWIPE_HOME_MS);');
  });
  it('the row follows the finger to the arm point, then resists, and never passes its cap', () => {
    expect(swipeOffset(-10)).toBe(0);
    expect(swipeOffset(40)).toBe(40);
    expect(swipeOffset(SWIPE_REPLY_PX)).toBe(SWIPE_REPLY_PX);
    expect(swipeOffset(SWIPE_REPLY_PX + 20)).toBeLessThan(SWIPE_REPLY_PX + 20);
    expect(swipeOffset(1000)).toBe(SWIPE_MAX_PX);
  });
  it("the menu keeps the message's words, marks out, a few lines at most", () => {
    expect(messageExcerpt('\n## **Selam** dünya\nikinci')).toBe('Selam dünya\nikinci');
    expect(messageExcerpt('x'.repeat(400))).toHaveLength(280);
  });
  it('the menu opens at the message and moves up only as far as it must', () => {
    expect(menuTop(300, 200, 64, 800)).toBe(300);
    expect(menuTop(700, 300, 64, 800)).toBe(500);
    expect(menuTop(20, 300, 64, 800)).toBe(64);
  });
});

describe('the phone draws no hover bar; the desktop keeps it', () => {
  const src = read('dashboard/src/components/sleepy/chat/TranscriptItem.tsx');
  it('both message rows gate the hover bar on the phone and open the sheet instead', () => {
    expect(src.match(/\{!readOnly && !glass && \(\n\s*<HoverActions>/g)).toHaveLength(2);
    expect(src.match(/<PhoneMessageMenu/g)).toHaveLength(2);
    expect(src.match(/\{\.\.\.gestures\.rowProps\}/g)).toHaveLength(2);
  });
  it('the menu uses the sheet\'s backdrop and the info sheet\'s rows (one set of parts)', () => {
    const sheet = read('dashboard/src/components/sleepy/chat/PhoneMessageActions.tsx');
    expect(sheet).toContain('phone-agenda-backdrop pg-msg-menu-scrim');
    expect(sheet).toContain('className="pg-info-row pg-msg-row"');
  });
  it('every new word exists in EN and TR', () => {
    const i18n = read('dashboard/src/context/I18nContext.tsx');
    const tr = i18n.indexOf('const TR_PARTIAL');
    for (const k of ['title', 'reply', 'copy', 'select', 'edit', 'retry', 'rate']) {
      expect(i18n.slice(0, tr)).toContain(`'phone.msg.${k}':`);
      expect(i18n.slice(tr)).toContain(`'phone.msg.${k}':`);
    }
  });
});

describe('the keyboard counts as up even when iOS shrinks innerHeight with it', () => {
  // iPhone 17 Pro, a `default` Home Screen install: 812 layout, a 336 keyboard.
  it('against the tallest height seen, a shrunk innerHeight still reads as a keyboard', () => {
    expect(keyboardShown(476, 476)).toBe(false); // the old reading: no difference, no keyboard
    expect(keyboardShown(keyboardBase(476, 812), 476)).toBe(true);
    expect(keyboardBase(812, 0)).toBe(812);
  });
  it('the box then ends on the keyboard (no inset under the composer)', () => {
    expect(appBox({ innerH: 476, vvH: 476, vvTop: 0, safeTop: 0, screenH: 874, standalone: true, keyboardBase: 812 }))
      .toEqual({ h: 476, top: 0, bottom: 0 });
  });
  it('the flag and the box read the same function (they once disagreed)', () => {
    const vp = read('dashboard/src/hooks/useAppViewport.ts');
    expect(vp).toContain('const kb = readKeyboard(window);');
    expect(vp).toContain('keyboardBase: kb.base,');
    const kb = read('dashboard/src/hooks/useKeyboardUp.ts');
    expect(kb).toContain('setUp(readKeyboard(window).up)');
  });
});

describe('a scroll hold never measures a row that does not ride the content', () => {
  const g = globalThis as { getComputedStyle?: unknown };
  const before = g.getComputedStyle;
  afterEach(() => { g.getComputedStyle = before; });
  const node = (position: string) => {
    g.getComputedStyle = () => ({ position });
    return {} as Element;
  };
  it('sticky (the stuck day chip), fixed and absolute are refused; in-flow rows are held', () => {
    expect(movesWithContent(node('sticky'))).toBe(false);
    expect(movesWithContent(node('fixed'))).toBe(false);
    expect(movesWithContent(node('absolute'))).toBe(false);
    expect(movesWithContent(node('relative'))).toBe(true);
    expect(movesWithContent(node('static'))).toBe(true);
  });
  it('captureAnchor skips them', () => {
    expect(read('dashboard/src/components/sleepy/ChatPane.tsx')).toContain('if (!movesWithContent(node)) continue;');
  });
});

describe('the keyboard goes away the way the reference does it', () => {
  it('a downward drag through the transcript on the phone blurs the composer (a tap already did)', () => {
    const pane = read('dashboard/src/components/sleepy/ChatPane.tsx');
    // The drag lives in the one scroll engine now (C7): down only, vertical only, once per gesture
    // (its cases: tests/unit/use-chat-scroller.test.ts).
    expect(pane).toContain('useChatScroller(scrollRef, { dismissKeyboardOnDrag: glass });');
    expect(pane).not.toContain('KEYBOARD_DRAG_PX');
    expect(pane).toMatch(/onClickCapture=\{\(e\) => \{ if \(!window\.matchMedia\('\(hover: hover\)'\)\.matches\) blurTextField/);
  });
  it('Reply gives the composer the focus inside the gesture itself (iOS raises the keyboard only then)', () => {
    const src = read('dashboard/src/components/sleepy/chat/PhoneMessageActions.tsx');
    expect(src).toContain('if (a.typing) focusComposerOf(anchor);');
    expect(src).toMatch(/replyRef\.current\?\.\(\);\n\s*if \(!ownFocus\) focusComposerOf\(p\.row\);/);
  });
});

describe('no reply strip: a reply is the composer\'s chip at the caret (owner 2026-12-08)', () => {
  it('no strip exists anywhere in the composer, its scratch, its kept draft or the phone CSS', () => {
    const files = [
      'dashboard/src/components/sleepy/chat/Composer.tsx',
      'dashboard/src/components/sleepy/chat/composerScratch.ts',
      'dashboard/src/components/sleepy/chat/composerRefs.ts',
      'dashboard/src/components/sleepy/chat/composerDrafts.ts',
      'dashboard/src/components/sleepy/ChatPane.tsx',
      'dashboard/src/components/phone/phoneChat.css',
      'src/server/routes/agent-sessions.ts',
    ];
    for (const f of files) {
      const src = read(f);
      expect(src, f).not.toMatch(/chat-cmp-reply-strip|addReplyStrip|dropReplyStrip|strip\?: (true|boolean)/);
    }
  });
  it('swipe and the menu\'s Reply stage through insertRef on every surface (the Mac\'s and the agenda\'s chip)', () => {
    const pane = read('dashboard/src/components/sleepy/ChatPane.tsx');
    expect(pane).toContain('insertRef(session.scratchId || convId, chatReplyRef(item.text, label));');
    expect(pane).toContain("insertRef(session.scratchId || convId, { id: nextAttachmentId(), kind: 'about', name, text: quote });");
  });
  it('two replies are two chips, each placed at the caret, each followed by its own comment', () => {
    const conv = 'reply-two-chips';
    const a: Attachment = { id: 'r1', kind: 'about', name: 'Super: the plan', text: '> the plan' };
    const b: Attachment = { id: 'r2', kind: 'about', name: 'Super: the shot', text: '> the shot' };
    expect(insertRef(conv, a)).toBe('added');
    expect(insertRef(conv, b)).toBe('added');
    const staged = readScratch(conv).attachments;
    expect(staged.map((x) => x.id)).toEqual(['r1', 'r2']);
    expect(staged.every((x) => isTokenRef(x) && x.pending)).toBe(true);
    // In the box: chip 1, his typed comment, chip 2, his dictated comment (inserted at the caret).
    const typed = `${refToken(a)} ship it ${refToken(b)} `;
    const out = insertTakeAt(typed, typed.length, 'but crop it first');
    expect(parseRefTokens(out.draft).map((t) => t.id)).toEqual(parseRefTokens(typed).map((t) => t.id));
    expect(out.draft.indexOf('ship it')).toBeLessThan(out.draft.indexOf(refToken(b)));
    expect(out.draft.indexOf('but crop it first')).toBeGreaterThan(out.draft.indexOf(refToken(b)));
  });
});

describe('the mic works beside anything in the box (owner 2026-12-08)', () => {
  const chip = (kind: Attachment['kind']) => [{ kind }] as Pick<Attachment, 'kind'>[];
  it('a chip, a photo, a video or a file, typed words or a quote: the take is dictated, not sent', () => {
    expect(boxHoldsSomething('', chip('about'), null)).toBe(true);
    expect(boxHoldsSomething('', chip('image'), null)).toBe(true);
    expect(boxHoldsSomething('', chip('file'), null)).toBe(true);
    expect(boxHoldsSomething('', chip('card'), null)).toBe(true);
    expect(boxHoldsSomething('two or three sentences', [], null)).toBe(true);
    expect(boxHoldsSomething('', [], '> a quote')).toBe(true);
  });
  it('an empty box (or only the page the Super dock is open on): the take is a message and goes', () => {
    expect(boxHoldsSomething('', [], null)).toBe(false);
    expect(boxHoldsSomething('   ', [], null)).toBe(false);
    expect(boxHoldsSomething('', chip('page'), null)).toBe(false);
  });
  it('a box that holds anything gets a voice chip (send mode) or the words (paste mode), before the one auto-send', () => {
    const c = read('dashboard/src/components/sleepy/chat/Composer.tsx');
    const body = c.slice(c.indexOf('const onTranscript'), c.indexOf('const startTake'));
    expect(body).toContain('const holds = boxHoldsSomething(typed, scratch.attachments, liveRef.current.quote);');
    // Send mode (owner 2026-12-12): the take joins the message as a chip, never typed into the box.
    const chipBranch = body.slice(body.indexOf("if (takeModeRef.current !== 'paste' && holds) {"), body.indexOf("if (takeModeRef.current === 'paste') {"));
    expect(chipBranch).toContain("kind: 'voice'");
    expect(chipBranch).toContain('return;');
    expect(chipBranch).not.toContain('setDraft');
    expect(body.indexOf('boxHoldsSomething(')).toBeLessThan(body.indexOf('setVoiceSubmitTick'));
    expect(body.match(/setVoiceSubmitTick/g)).toHaveLength(1);
    // A take beside chips alone still names its take, so its bubble plays his voice (edge review r1).
    expect(body).toContain('voiceTakeRef.current = !superView && !stripTokens(typed).trim() && take ?');
  });
  it('the send-first gate asks the same question (one predicate), and the recorder says "add" then', () => {
    const c = read('dashboard/src/components/sleepy/chat/Composer.tsx');
    const gate = c.indexOf('if (boxHoldsSomething(`${draftAtTakeRef.current}${liveRef.current.draft}`, scratch.attachments, liveRef.current.quote)) {');
    expect(gate).toBeGreaterThan(-1);
    // The dock's page alone makes no chip (a chip would sit unsent): it goes through the box, and sends.
    const page = c.indexOf("if (scratch.attachments.some((a) => a.kind === 'page')) return;");
    expect(page).toBeGreaterThan(gate);
    expect(page).toBeLessThan(c.indexOf('activeVoiceIdRef.current = next;'));
    expect(c).toContain("const takeDictates = takeModeState === 'paste' || boxHoldsSomething(draft, attachments, quote);");
    expect(c).toContain("t(takeDictates ? 'voice.rec.paste' : 'voice.rec.send')");
    expect(c).toContain("sendLabel={takeDictates ? t('phone.rec.addToMessage') : undefined}");
    // The "Added to draft" line leaves with the words (a send empties the box).
    expect(c).toContain("if (!draft.trim()) setVoiceNotice((cur) => (cur === ADDED_TO_DRAFT_NOTICE ? '' : cur));");
  });
  it('the phone never hides the mic when the field has text (the send arrow joins it)', () => {
    const css = read('dashboard/src/components/phone/phoneChat.css');
    expect(css).not.toMatch(/\[data-glass-text='1'\] \.chat-cmp-mic \{ display: none/);
    expect(css).toMatch(/\[data-glass-text='1'\] \.chat-cmp-mic:not\(\.is-recording\):not\(:disabled\) \{ background: var\(--pg-fill\)/);
  });
});


describe('the keyboard reading keeps its orientation (frontend review r2)', () => {
  const frozen = { width: 390, height: 844 }; // iOS keeps the portrait numbers when the phone turns
  it('upright, sideways and keyboard-shrunk are each read right', () => {
    expect(keyboardOrientation({ innerWidth: 390, innerHeight: 844, screen: frozen })).toBe('portrait');
    expect(keyboardOrientation({ innerWidth: 844, innerHeight: 390, screen: frozen })).toBe('landscape');
    // A narrow upright phone whose Home Screen app shrinks innerHeight below its width (review r1).
    expect(keyboardOrientation({ innerWidth: 375, innerHeight: 300, screen: { width: 375, height: 667 } })).toBe('portrait');
    expect(keyboardOrientation({ innerWidth: 844, innerHeight: 390 })).toBe('landscape');
  });
  it('a phone turned sideways with no keyboard does not read as keyboard up', () => {
    const win = (w: number, h: number, vv: number) => ({ innerWidth: w, innerHeight: h, visualViewport: { height: vv }, screen: frozen }) as unknown as Window;
    expect(readKeyboard(win(390, 844, 844)).up).toBe(false);
    expect(readKeyboard(win(844, 390, 390)).up).toBe(false);
    expect(readKeyboard(win(390, 844, 500)).up).toBe(true);
  });
});
