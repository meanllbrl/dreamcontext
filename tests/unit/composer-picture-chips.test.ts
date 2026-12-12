/**
 * A picture in the composer is a chip IN the text (owner 2026-10-27: "I write a separate comment
 * for each photo but it isn't understood"). It is the About chips' token (composerRefs.ts) with
 * its own glyph, so the caret, delete, paste and reconcile rules are the same ones; what is
 * pinned here is what is new: the staging, the token, the mirror's thumbnail run, and the wire,
 * where each picture's path stands right before the words he wrote after it.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  GLYPH_IMAGE, deleteTokenAt, isTokenRef, parseRefTokens, reconcileRefs, refToken, sanitizePaste, stripTokens, tokensOnly,
} from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import {
  __resetScratchForTests, addAttachments, composeOutgoing, dropRefs, dropSentAttachments, markInserted, nextAttachmentId,
  pendingUploads, readScratch, repend, restoreRefs, settleAttachment, stageRefs, stageUpload, unattachedInText, type Attachment,
} from '../../dashboard/src/components/sleepy/chat/composerScratch.js';
import { refMirrorSegments, refsInOrder } from '../../dashboard/src/components/sleepy/chat/ComposerRefLayer.js';

const q = (p: string) => (/\s/.test(p) ? `'${p}'` : p);
const pic = (name: string, path?: string): Attachment => ({ id: nextAttachmentId(), kind: 'image', name, inline: true, ...(path ? { path } : {}) });
const note = (id: string, line: string): Attachment => ({
  id: nextAttachmentId(), kind: 'about', name: line, text: `[About agenda line note=${id} section=now]\nline: ${JSON.stringify(line)}`,
});

beforeEach(() => { __resetScratchForTests(); });

describe('staging a picture', () => {
  it('a pasted or dropped image or file is staged inline and pending (the composer puts its chip at the caret)', () => {
    stageUpload('c', new File(['x'], 'shot.png', { type: 'image/png' }), () => new Promise(() => {}));
    stageUpload('c', new File(['x'], 'brief.pdf', { type: 'application/pdf' }), () => new Promise(() => {}));
    const [img, file] = readScratch('c').attachments;
    expect(img).toMatchObject({ kind: 'image', inline: true, pending: true, uploading: true });
    expect(isTokenRef(img)).toBe(true);
    // Owner 2026-10-30: a file is a chip in the text too, never a row above it.
    expect(file).toMatchObject({ kind: 'file', inline: true, pending: true });
    expect(isTokenRef(file)).toBe(true);
    expect(pendingUploads('c')).toHaveLength(2);
    markInserted('c', [img.id], { [img.id]: 'shot.png' });
    expect(readScratch('c').attachments[0]).toMatchObject({ pending: false, chip: 'shot.png' });
  });
});

describe('the picture token', () => {
  it('opens with two EM SPACEs (blank in the box, the thumbnail room) and parses with its id', () => {
    const a = pic('shot.png');
    const t = refToken(a);
    expect(t.slice(2, 2 + GLYPH_IMAGE.length)).toBe(GLYPH_IMAGE);
    const spans = parseRefTokens(`a ${t} b`);
    expect(spans).toHaveLength(1);
    expect(spans[0].glyph).toBe(GLYPH_IMAGE);
    expect(spans[0].label).toBe('shot.png');
    expect(stripTokens(`a ${t} b`)).toBe('a  b');
  });

  it('Backspace at its end takes it whole; reconcile drops a picture whose chip left the box', () => {
    const a = pic('shot.png', '/t/a.png');
    const draft = `${refToken(a)} looks off`;
    const del = deleteTokenAt(draft, refToken(a).length, 'backward');
    expect(del).toMatchObject({ draft: 'looks off', caret: 0, id: parseRefTokens(draft)[0].id });
    const r = reconcileRefs('looks off', [a]);
    expect(r.dropped).toEqual([a]);
    expect(reconcileRefs(draft, [a]).keep).toEqual([a]);
  });

  it('a token no staged picture claims becomes text, never a chip; a cut picture pastes back from recent', () => {
    const a = pic('shot.png', '/t/a.png');
    const t = refToken(a);
    expect(reconcileRefs(`x ${t}`, []).draft).toBe('x 🖼 shot.png');
    addAttachments('c', [a]);
    dropRefs('c', [a.id]);
    expect(readScratch('c').attachments).toHaveLength(0);
    expect(readScratch('c').recent?.[0].id).toBe(a.id);
    const sc = readScratch('c');
    const r = sanitizePaste(t, { draft: '', selStart: 0, selEnd: 0, staged: sc.attachments, recent: sc.recent ?? [] });
    expect(r.text).toBe(t);
    restoreRefs('c', r.restore);
    expect(readScratch('c').attachments[0]).toMatchObject({ id: a.id, kind: 'image', inline: true });
  });

  it('a slash command keeps only its chips; a peer message keeps only the About chips', () => {
    const a = pic('shot.png');
    const n = note('n1', 'line');
    const draft = `${refToken(n)} ${refToken(a)} /compact`;
    expect(parseRefTokens(tokensOnly(draft))).toHaveLength(2);
    expect(parseRefTokens(tokensOnly(draft, (s) => s.glyph !== GLYPH_IMAGE)).map((s) => s.glyph)).toEqual(['●']);
  });
});

describe('the wire: each picture, then the words written after it', () => {
  it("the owner's case: two pictures, one comment after each, paired in order", () => {
    const a = pic('one.png', '/v/tmp/agent-drops/1-one.png');
    const b = pic('two.png', '/v/tmp/agent-drops/2-two.png');
    const draft = `${refToken(a)} şu kısmı sevmedim\n${refToken(b)} buralara animasyon lazım`;
    const out = composeOutgoing(draft, [a, b], null, q);
    expect(out.message).toBe(
      '[Picture 1: /v/tmp/agent-drops/1-one.png]\nşu kısmı sevmedim\n\n[Picture 2: /v/tmp/agent-drops/2-two.png]\nburalara animasyon lazım',
    );
    expect(out.slash).toBe(false);
    expect(out.quoted.trim()).not.toBe('');
  });

  it('words before the first picture open the message; a file chip and the quote come first; a spaced path is quoted', () => {
    const a = pic('one.png', '/v/My Shots/1.png');
    const f: Attachment = { id: nextAttachmentId(), kind: 'file', name: 'spec.md', path: '/v/spec.md' };
    const out = composeOutgoing(`see these ${refToken(a)} too dark`, [f, a], 'earlier', q);
    expect(out.message).toBe("> earlier\n\nsee these /v/spec.md\n\n[Picture 1: '/v/My Shots/1.png']\ntoo dark");
  });

  it('a picture with nothing after it still goes; one that failed to attach sends no line, and N counts the sent ones', () => {
    const failed: Attachment = { ...pic('bad.heic'), failed: true };
    const a = pic('one.png', '/v/1.png');
    const out = composeOutgoing(`${refToken(failed)} broken ${refToken(a)}`, [failed, a], null, q);
    expect(out.message).toBe('broken\n\n[Picture 1: /v/1.png]');
  });

  it('works in the Super view beside an About chip, each keeping its own words', () => {
    const n = note('n7', 'Landing page');
    const a = pic('hero.png', '/v/hero.png');
    const out = composeOutgoing(`${refToken(n)} done? ${refToken(a)} the hero is cut`, [n, a], null, q, { superView: true });
    expect(out.message).toBe(`${n.text}\n\ndone?\n\n[Picture 1: /v/hero.png]\nthe hero is cut`);
  });

  it('a slash command carries no picture, and the pictures stay staged for the next message', () => {
    const a = pic('one.png', '/v/1.png');
    addAttachments('c', [a]);
    const out = composeOutgoing(`${refToken(a)} /compact`, [a], null, q);
    expect(out).toMatchObject({ message: '/compact', slash: true });
    dropSentAttachments('c', { keepAbout: true, keepInline: true });
    expect(readScratch('c').attachments).toHaveLength(1);
    dropSentAttachments('c');
    expect(readScratch('c').attachments).toHaveLength(0);
  });

  it('an image staged without a chip (not inline) folds as a path, exactly as before', () => {
    const legacy: Attachment = { id: nextAttachmentId(), kind: 'image', name: 'x.png', path: '/v/x.png' };
    expect(composeOutgoing('look', [legacy], null, q).message).toBe('look /v/x.png');
  });
});

describe('the mirror', () => {
  it('a picture run carries its preview, its thumbnail room and its state; About slots count About chips only', () => {
    const a: Attachment = { ...pic('one.png'), url: 'blob:one', uploading: true };
    const n = note('n1', 'line');
    const draft = `${refToken(a)} hi ${refToken(n)}`;
    const segs = refMirrorSegments(draft, [], [a, n]).filter((s) => s.kind === 'ref');
    // The mark starts at the glyph: the isolate and the chip's air are untinted text beside it.
    expect(segs[0]).toMatchObject({ refId: a.id, img: 'blob:one', lead: GLYPH_IMAGE.length, state: 'uploading' });
    expect(segs[0].text.slice(0, segs[0].lead)).toBe(GLYPH_IMAGE);
    expect(segs[1]).toMatchObject({ refId: n.id, slot: 1 });
    expect(refsInOrder(draft, [n, a]).map((x) => x.id)).toEqual([a.id, n.id]);
  });
});

describe('end review r1: nothing staged is lost', () => {
  it('a picture cut mid-upload settles in recent, and pastes back with its path', () => {
    const a: Attachment = { ...pic('slow.png'), uploading: true };
    addAttachments('c', [a]);
    dropRefs('c', [a.id]);
    settleAttachment('c', a.id, '/v/slow.png');
    expect(readScratch('c').recent?.[0]).toMatchObject({ id: a.id, path: '/v/slow.png', uploading: false });
    restoreRefs('c', readScratch('c').recent ?? []);
    expect(readScratch('c').attachments[0]).toMatchObject({ id: a.id, path: '/v/slow.png', kind: 'image' });
  });

  it('a cut of twelve pictures keeps all twelve for the paste back (the recent cap is for About chips)', () => {
    const many = Array.from({ length: 12 }, (_, i) => pic(`p${i}.png`, `/v/${i}.png`));
    addAttachments('c', many);
    dropRefs('c', many.map((a) => a.id));
    expect(readScratch('c').recent).toHaveLength(12);
  });

  it('a draft replaced wholesale puts its pictures back pending instead of dropping them', () => {
    const a = pic('one.png', '/v/1.png');
    const n = note('n1', 'line');
    addAttachments('c', [a, n]);
    stageRefs('c', [], 'no chips here');
    const sc = readScratch('c').attachments;
    expect(sc.find((x) => x.id === a.id)).toMatchObject({ pending: true });
    expect(sc.some((x) => x.id === n.id)).toBe(false);
    repend('c', [a.id]);
    expect(readScratch('c').attachments.find((x) => x.id === a.id)?.pending).toBe(true);
  });

  it('a picture that is still uploading at send is left out of the message, and its chip is what stays', () => {
    const a: Attachment = { ...pic('wait.png'), uploading: true };
    const b = pic('ok.png', '/v/ok.png');
    const draft = `${refToken(b)} fine ${refToken(a)} later`;
    expect(composeOutgoing(draft, [b, a], null, q).message).toBe('[Picture 1: /v/ok.png]\nfine\n\nlater');
    const unsent = new Set([a].map((x) => parseRefTokens(refToken(x))[0].id));
    expect(parseRefTokens(tokensOnly(draft, (s) => unsent.has(s.id)))).toHaveLength(1);
  });
});

// resim-ulasmadi (owner report 2026-11-24): a picture's token whose chip is gone (its text carried
// to another conversation, or put back without it) went out as "🖼 Screenshot…" with no picture.
describe('a picture that is not attached is never sent as words, nor silently', () => {
  it('reconcile with `mint` turns an orphaned picture token into a not-attached chip, never "🖼 name"', () => {
    const shot = pic('Screenshot 2026-11-24 at 00.25.13.png');
    const draft = `${refToken(shot)} bu side panel'de ${refToken(pic('notes.pdf'))}`;
    const r = reconcileRefs(draft, [], draft.length, { mint: nextAttachmentId });
    expect(r.draft).not.toContain('🖼');
    expect(r.lost.map((a) => [a.kind, a.failed, a.path, a.inline])).toEqual([['image', true, undefined, true], ['file', true, undefined, true]]);
    expect(parseRefTokens(r.draft).map((t) => t.id)).toHaveLength(2);
    // Staged, they claim their tokens: the next reconcile keeps them as they are.
    expect(reconcileRefs(r.draft, r.lost, r.draft.length, { mint: nextAttachmentId })).toMatchObject({ draft: r.draft, lost: [] });
    // Without `mint` (a paste) the anti-forge rule stands: a stranger is text.
    expect(reconcileRefs(draft, []).draft).toContain('🖼 Screenshot');
  });

  it('a second copy of a staged chip and a pending chip\'s token are never minted', () => {
    const a = pic('shot.png', '/t/a.png');
    const twice = `${refToken(a)} ${refToken(a)}`;
    expect(reconcileRefs(twice, [a], twice.length, { mint: nextAttachmentId }).lost).toEqual([]);
    const p = { ...pic('up.png'), pending: true };
    expect(reconcileRefs(refToken(p), [p], 0, { mint: nextAttachmentId }).lost).toEqual([]);
  });

  it('paste: a picture chip cut in another chat becomes a not-attached chip; a copy of one here stays text', () => {
    const elsewhere = pic('Screenshot 2026-11-24 at 00.25.13.png', '/t/x.png');
    const pasted = `${refToken(elsewhere)} bu side panel'de`;
    const r = sanitizePaste(pasted, { draft: '', selStart: 0, selEnd: 0, staged: [], recent: [], mint: nextAttachmentId });
    expect(r.text).not.toContain('🖼');
    expect(r.lost.map((a) => [a.kind, a.failed, a.path])).toEqual([['image', true, undefined]]);
    expect(parseRefTokens(r.text)).toHaveLength(1);
    // Staged, the box holds a chip that refuses the send, never his words.
    expect(unattachedInText(r.text, r.lost)).toEqual({ lost: 1, waiting: false });
    // A copy of a chip already in the box: its picture goes once, the copy is text.
    const here = pic('shot.png', '/t/a.png');
    const box = `${refToken(here)} `;
    const copy = sanitizePaste(refToken(here), { draft: box, selStart: box.length, selEnd: box.length, staged: [here], recent: [], mint: nextAttachmentId });
    expect(copy).toMatchObject({ text: '🖼 shot.png', lost: [] });
  });

  it('an undo that brings a cut chip back restores it from recent, path included', () => {
    const a = pic('shot.png', '/t/a.png');
    const r = reconcileRefs(`${refToken(a)} x`, [], 0, { mint: nextAttachmentId, recent: [a] });
    expect(r).toMatchObject({ restore: [a], lost: [] });
    expect(parseRefTokens(r.draft)).toHaveLength(1);
  });

  it('unattachedInText counts a lost token and a refused picture, waits on one uploading, passes the rest', () => {
    const ok = pic('ok.png', '/t/ok.png');
    const bad = { ...pic('bad.png'), failed: true };
    const up = { ...pic('up.png'), uploading: true };
    const gone = pic('gone.png');
    const about = note('n1', 'a line');
    expect(unattachedInText(`${refToken(ok)} ${refToken(about)} hi`, [ok, about])).toEqual({ lost: 0, waiting: false });
    expect(unattachedInText(`${refToken(ok)} ${refToken(bad)} ${refToken(gone)}`, [ok, bad])).toEqual({ lost: 2, waiting: false });
    expect(unattachedInText(`${refToken(up)} x`, [up])).toEqual({ lost: 0, waiting: true });
    // A chip that is not in the text is no business of this send.
    expect(unattachedInText('just words', [bad])).toEqual({ lost: 0, waiting: false });
  });
});
