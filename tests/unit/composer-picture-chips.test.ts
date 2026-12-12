/**
 * Pictures in the composer. Since 2026-12-12 ("Çipler üstte, yazı altta") a picture he attaches is
 * a chip on the row ABOVE his words, never a token in them; what he writes about one picture is
 * that chip's note (`comment`), and on the wire his words go first, then each picture's marker
 * line with its note under it (composer-attachments-row.test.ts pins the exact bytes). The picture
 * token (composerRefs.ts) still parses, because a text written before the row can still hold one:
 * what is pinned here is the staging on the row, the legacy token, the mirror, the wire, and that
 * nothing staged is lost and a not-attached picture is never sent as words.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  GLYPH_IMAGE, deleteTokenAt, isTokenRef, parseRefTokens, reconcileRefs, refToken, sanitizePaste, stripTokens, tokensOnly,
} from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import {
  __resetScratchForTests, addAttachments, composeOutgoing, dropRefs, dropSentAttachments, isRowChip, markInserted, nextAttachmentId,
  pendingUploads, readScratch, settleAttachment, stageRefs, stageUpload, unattachedInText, type Attachment,
} from '../../dashboard/src/components/sleepy/chat/composerScratch.js';
import { refMirrorSegments, refsInOrder } from '../../dashboard/src/components/sleepy/chat/ComposerRefLayer.js';

const q = (p: string) => (/\s/.test(p) ? `'${p}'` : p);
const pic = (name: string, path?: string): Attachment => ({ id: nextAttachmentId(), kind: 'image', name, inline: true, ...(path ? { path } : {}) });
/** A picture on the row (how every door stages one now), with its note. */
const rowPic = (name: string, path?: string, comment?: string): Attachment => ({
  id: nextAttachmentId(), kind: 'image', name, ...(path ? { path } : {}), ...(comment ? { comment } : {}),
});
const note = (id: string, line: string): Attachment => ({
  id: nextAttachmentId(), kind: 'about', name: line, text: `[About agenda line note=${id} section=now]\nline: ${JSON.stringify(line)}`,
});

beforeEach(() => { __resetScratchForTests(); });

describe('staging a picture', () => {
  it('a pasted or dropped image or file is staged on the row, not inline and not pending (no token at the caret)', () => {
    stageUpload('c', new File(['x'], 'shot.png', { type: 'image/png' }), () => new Promise(() => {}));
    stageUpload('c', new File(['x'], 'brief.pdf', { type: 'application/pdf' }), () => new Promise(() => {}));
    const [img, file] = readScratch('c').attachments;
    expect(img).toMatchObject({ kind: 'image', uploading: true });
    expect(img.inline).toBeUndefined();
    expect(img.pending).toBeUndefined();
    expect(isRowChip(img)).toBe(true);
    expect(isTokenRef(img)).toBe(false);
    // Owner 2026-12-12: a file is a chip on the row too, never a token in his words.
    expect(file).toMatchObject({ kind: 'file', uploading: true });
    expect(file.inline).toBeUndefined();
    expect(file.pending).toBeUndefined();
    expect(isTokenRef(file)).toBe(false);
    expect(pendingUploads('c')).toHaveLength(2);
    // Nothing waits for the caret: marking it inserted changes nothing.
    markInserted('c', [img.id], { [img.id]: 'shot.png' });
    expect(readScratch('c').attachments[0]).toEqual(img);
    // Even a caller that still hands in an inline, pending picture gets it on the row.
    addAttachments('c', [{ ...pic('old.png'), pending: true }]);
    expect(readScratch('c').attachments[2]).toMatchObject({ kind: 'image', name: 'old.png' });
    expect(readScratch('c').attachments[2].inline).toBeUndefined();
    expect(readScratch('c').attachments[2].pending).toBeUndefined();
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

  it('a token no staged picture claims becomes text, never a chip; a cut of his words never takes a row picture', () => {
    const a = pic('shot.png', '/t/a.png');
    const t = refToken(a);
    expect(reconcileRefs(`x ${t}`, []).draft).toBe('x 🖼 shot.png');
    // On the row the picture is no token of his words: a cut, a delete or a damaged token in the
    // text cannot take it (only its ✕ does), so there is nothing to paste back from `recent`.
    addAttachments('c', [a]);
    dropRefs('c', [a.id]);
    expect(readScratch('c').attachments).toHaveLength(1);
    expect(readScratch('c').attachments[0]).toMatchObject({ id: a.id, kind: 'image', path: '/t/a.png' });
    expect(readScratch('c').recent).toBeUndefined();
  });

  it('a slash command keeps only its chips; a peer message keeps only the About chips', () => {
    const a = pic('shot.png');
    const n = note('n1', 'line');
    const draft = `${refToken(n)} ${refToken(a)} /compact`;
    expect(parseRefTokens(tokensOnly(draft))).toHaveLength(2);
    expect(parseRefTokens(tokensOnly(draft, (s) => s.glyph !== GLYPH_IMAGE)).map((s) => s.glyph)).toEqual(['●']);
  });
});

describe('the wire: his words, then each picture with its note', () => {
  it("the owner's case: two pictures, one note on each, paired in order", () => {
    const a = rowPic('one.png', '/v/tmp/agent-drops/1-one.png', 'şu kısmı sevmedim');
    const b = rowPic('two.png', '/v/tmp/agent-drops/2-two.png', 'buralara animasyon lazım');
    const out = composeOutgoing('', [a, b], null, q);
    expect(out.message).toBe(
      '[Picture 1: /v/tmp/agent-drops/1-one.png]\nşu kısmı sevmedim\n\n[Picture 2: /v/tmp/agent-drops/2-two.png]\nburalara animasyon lazım',
    );
    expect(out.slash).toBe(false);
    expect(out.quoted.trim()).not.toBe('');
  });

  it('the quote and his words open the message; then the file line, then the picture; a spaced path is quoted', () => {
    const a = rowPic('one.png', '/v/My Shots/1.png', 'too dark');
    const f: Attachment = { id: nextAttachmentId(), kind: 'file', name: 'spec.md', path: '/v/spec.md' };
    const out = composeOutgoing('see these', [f, a], 'earlier', q);
    expect(out.message).toBe("> earlier\n\nsee these\n\n/v/spec.md\n\n[Picture 1: '/v/My Shots/1.png']\ntoo dark");
  });

  it('a picture with nothing after it still goes; one that failed to attach sends no line, and N counts the sent ones', () => {
    const failed: Attachment = { ...pic('bad.heic'), failed: true };
    const a = pic('one.png', '/v/1.png');
    const out = composeOutgoing(`${refToken(failed)} broken ${refToken(a)}`, [failed, a], null, q);
    expect(out.message).toBe('broken\n\n[Picture 1: /v/1.png]');
  });

  it('works in the Super view beside an About chip, each keeping its own words', () => {
    const n = note('n7', 'Landing page');
    const a = rowPic('hero.png', '/v/hero.png', 'the hero is cut');
    const out = composeOutgoing(`${refToken(n)} done?`, [n, a], null, q, { superView: true });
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

  it('an image with no note is still its own marker line after his words (never folded into them as a bare path)', () => {
    const plain: Attachment = { id: nextAttachmentId(), kind: 'image', name: 'x.png', path: '/v/x.png' };
    expect(composeOutgoing('look', [plain], null, q).message).toBe('look\n\n[Picture 1: /v/x.png]');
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
  it('a picture whose text was cut mid-upload stays on the row and settles there with its path', () => {
    const a: Attachment = { ...rowPic('slow.png'), uploading: true };
    addAttachments('c', [a]);
    dropRefs('c', [a.id]);
    settleAttachment('c', a.id, '/v/slow.png');
    expect(readScratch('c').attachments[0]).toMatchObject({ id: a.id, path: '/v/slow.png', kind: 'image', uploading: false });
    expect(readScratch('c').recent).toBeUndefined();
  });

  it('a cut of the words beside twelve pictures keeps all twelve on the row', () => {
    const many = Array.from({ length: 12 }, (_, i) => rowPic(`p${i}.png`, `/v/${i}.png`));
    addAttachments('c', many);
    dropRefs('c', many.map((a) => a.id));
    expect(readScratch('c').attachments.map((a) => a.id)).toEqual(many.map((a) => a.id));
  });

  it('a draft replaced wholesale keeps its pictures on the row (not pending, never dropped)', () => {
    const a = rowPic('one.png', '/v/1.png', 'not');
    const n = note('n1', 'line');
    addAttachments('c', [a, n]);
    stageRefs('c', [], 'no chips here');
    const sc = readScratch('c').attachments;
    expect(sc.find((x) => x.id === a.id)).toEqual(a);
    expect(sc.some((x) => x.id === n.id)).toBe(false);
  });

  it('a picture that is still uploading at send is left out of the message, and its chip and note are what stay', () => {
    const a: Attachment = { ...rowPic('wait.png', undefined, 'later'), uploading: true };
    const b = rowPic('ok.png', '/v/ok.png', 'fine');
    // The send waits for it first (`pendingUploads`, `unattachedInText` says waiting).
    expect(unattachedInText('', [b, a])).toEqual({ lost: 0, waiting: true });
    expect(composeOutgoing('', [b, a], null, q).message).toBe('[Picture 1: /v/ok.png]\nfine');
    addAttachments('c', [b, a]);
    dropSentAttachments('c');
    expect(readScratch('c').attachments).toEqual([a]);
    expect(readScratch('c').attachments[0].comment).toBe('later');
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
    expect(r.draft).not.toContain('Screenshot');
    expect(r.draft).toContain("bu side panel'de");
    // A not-attached chip on the row each (never inline): its token leaves his words.
    expect(r.lost.map((a) => [a.kind, a.failed, a.path, a.inline])).toEqual([['image', true, undefined, undefined], ['file', true, undefined, undefined]]);
    expect(r.lost.every(isRowChip)).toBe(true);
    expect(parseRefTokens(r.draft)).toHaveLength(0);
    // Staged, they are on the row: the next reconcile mints nothing more and leaves the words.
    expect(reconcileRefs(r.draft, r.lost, r.draft.length, { mint: nextAttachmentId })).toMatchObject({ draft: r.draft, lost: [] });
    // And they refuse the send, never silently sent without.
    expect(unattachedInText(r.draft, r.lost)).toEqual({ lost: 2, waiting: false });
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
    expect(r.text).not.toContain('Screenshot');
    expect(r.lost.map((a) => [a.kind, a.failed, a.path])).toEqual([['image', true, undefined]]);
    expect(r.lost[0].inline).toBeUndefined();
    // The chip goes on the row; its token is not in the pasted words.
    expect(parseRefTokens(r.text)).toHaveLength(0);
    // Staged, the row holds a chip that refuses the send, never his words.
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

  it('unattachedInText counts a refused row picture and a lost legacy token, waits on one uploading, passes the rest', () => {
    const ok = rowPic('ok.png', '/t/ok.png');
    const bad: Attachment = { ...rowPic('bad.png'), failed: true };
    const up: Attachment = { ...rowPic('up.png'), uploading: true };
    const gone = pic('gone.png');
    const about = note('n1', 'a line');
    expect(unattachedInText(`${refToken(about)} hi`, [ok, about])).toEqual({ lost: 0, waiting: false });
    // A refused picture on the row, and a picture token in the text (a draft written before the
    // row) that no staged chip claims.
    expect(unattachedInText(`hi ${refToken(gone)}`, [ok, bad])).toEqual({ lost: 2, waiting: false });
    expect(unattachedInText('x', [up])).toEqual({ lost: 0, waiting: true });
    // A chip on the row is always this send's business, whatever the words say.
    expect(unattachedInText('just words', [bad])).toEqual({ lost: 1, waiting: false });
  });
});
