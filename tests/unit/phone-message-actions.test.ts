/**
 * The phone chat screen, owner 2026-12-08 morning (three findings on one screen):
 *   1. a tap no longer pops the desktop hover bar; a swipe left replies, a long press opens the
 *      actions in a menu under the message (PhoneMessageActions); the reply is a strip above the box;
 *   2. the keyboard flag no longer reads only `innerHeight - visualViewport.height` (useKeyboardUp);
 *   3. a scroll hold never measures a sticky row (the stuck day chip), the flicker's root.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { composeOutgoing, readScratch, addReplyStrip, dropReplyStrip, stageRefs, type Attachment } from '../../dashboard/src/components/sleepy/chat/composerScratch.js';
import { isTokenRef, refToken } from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import { coerceDraft, keptChips, restoreDraftBody } from '../../dashboard/src/components/sleepy/chat/composerDrafts.js';
import { coerceDraft as serverCoerceDraft } from '../../src/server/routes/agent-sessions.js';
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
    for (const k of ['title', 'reply', 'copy', 'select', 'edit', 'retry', 'rate', 'replyTo', 'cancelReply']) {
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
    expect(vp).toContain('keyboardBase: readKeyboard(window).base');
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
  it('a drag through the transcript on the phone blurs the composer (a tap already did)', () => {
    const pane = read('dashboard/src/components/sleepy/ChatPane.tsx');
    expect(pane).toContain("if (touchWayRef.current === null && Math.max(dx, dy) > KEYBOARD_DRAG_PX) touchWayRef.current = dy > dx ? 'v' : 'h';");
    expect(pane).toContain("if (glass && touchWayRef.current === 'v') blurTextField(e.target as Element);");
    // Only a vertical drag: a sideways reply swipe keeps the keyboard up (edge-cases review r1).
    expect(pane).toContain('const dx = Math.abs((e.touches[0]?.clientX ?? touchFromXRef.current) - touchFromXRef.current);');
    expect(pane).toMatch(/onClickCapture=\{\(e\) => \{ if \(!window\.matchMedia\('\(hover: hover\)'\)\.matches\) blurTextField/);
  });
  it('Reply gives the composer the focus inside the gesture itself (iOS raises the keyboard only then)', () => {
    const src = read('dashboard/src/components/sleepy/chat/PhoneMessageActions.tsx');
    expect(src).toContain('if (a.typing) focusComposerOf(anchor);');
    expect(src).toMatch(/replyRef\.current\?\.\(\);\n\s*focusComposerOf\(p\.row\);/);
  });
});

describe('the phone reply strip (owner 2026-12-08: "Reply to…" above the box, as the reference)', () => {
  const reply: Attachment = { id: 'r1', kind: 'about', name: 'Claude: the plan is ready', text: '> the plan is ready' };

  it('stacks one strip per message replied to, in order; the ✕ drops one, no id drops all', () => {
    const conv = 'strip-stack';
    expect(addReplyStrip(conv, reply)).toBe('added');
    expect(addReplyStrip(conv, { ...reply, id: 'r2', name: 'Claude: other', text: '> other' })).toBe('added');
    const staged = readScratch(conv).attachments.filter((a) => a.strip);
    expect(staged.map((a) => a.id)).toEqual(['r1', 'r2']);
    expect(staged.every((a) => a.pending === false && a.kind === 'about')).toBe(true);
    dropReplyStrip(conv, 'r1');
    expect(readScratch(conv).attachments.filter((a) => a.strip).map((a) => a.id)).toEqual(['r2']);
    dropReplyStrip(conv);
    expect(readScratch(conv).attachments.filter((a) => a.strip)).toEqual([]);
  });

  it('is never a token in the draft, so no reconcile drops it and no insert puts it in', () => {
    expect(isTokenRef({ ...reply, strip: true })).toBe(false);
    expect(isTokenRef(reply)).toBe(true);
  });

  it('sends exactly the bytes a chip at the start of the draft sends', () => {
    const viaChip = composeOutgoing(`${refToken(reply)} yes, ship it`, [reply], null, (p) => p).message;
    const viaStrip = composeOutgoing('yes, ship it', [{ ...reply, strip: true }], null, (p) => p).message;
    expect(viaStrip).toBe(viaChip);
    expect(viaStrip).toContain('> the plan is ready');
    expect(viaStrip).toContain('yes, ship it');
  });

  it('two strips send what two chips at the start send: both references, then his words', () => {
    const r2: Attachment = { ...reply, id: 'r2', name: 'Claude: other', text: '> other' };
    const viaChips = composeOutgoing(`${refToken(reply)} ${refToken(r2)} both done`, [reply, r2], null, (p) => p).message;
    const viaStrips = composeOutgoing('both done', [{ ...reply, strip: true }, { ...r2, strip: true }], null, (p) => p).message;
    expect(viaStrips).toBe(viaChips);
    expect(viaStrips.indexOf('> the plan is ready')).toBeLessThan(viaStrips.indexOf('> other'));
    expect(viaStrips.endsWith('both done')).toBe(true);
  });

  it('leaves a slash command alone and stays staged for the next message', () => {
    const out = composeOutgoing('/compact', [{ ...reply, strip: true }], null, (p) => p);
    expect(out.slash).toBe(true);
    expect(out.message).not.toContain('the plan is ready');
  });
});

describe('a reply strip survives every rebuild of the staged chips (edge-cases review r1)', () => {
  const strip: Attachment = { id: 's1', kind: 'about', name: 'Super: the plan', text: '> the plan', strip: true };

  it('kept draft → stored → coerced → restored: still a strip, same bytes sent', () => {
    const saved = { text: 'ok, go', chips: keptChips([strip]), quote: null, savedAt: 1 };
    const back = restoreDraftBody(coerceDraft(JSON.parse(JSON.stringify(saved)))!);
    expect(back.attachments).toHaveLength(1);
    expect(back.attachments[0].strip).toBe(true);
    expect(isTokenRef(back.attachments[0])).toBe(false);
    expect(composeOutgoing(back.text, back.attachments, null, (p) => p).message)
      .toBe(composeOutgoing('ok, go', [strip], null, (p) => p).message);
  });

  it('the server keeps the flag too', () => {
    const d = serverCoerceDraft({ text: 'x', chips: [{ kind: 'about', name: 'n', text: '> q', strip: true }], quote: null, savedAt: 1 });
    expect(d?.chips[0].strip).toBe(true);
  });

  it('a replaced draft (rewind, recall) keeps the strips', () => {
    const conv = 'strip-rewind';
    addReplyStrip(conv, strip);
    stageRefs(conv, [], 'an older message');
    expect(readScratch(conv).attachments.filter((a) => a.strip).map((a) => a.id)).toEqual(['s1']);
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
