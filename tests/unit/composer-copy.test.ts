/** Copy and cut between composers: the chips travel with their refs (composerRefs.ts). */
import { describe, it, expect, beforeEach } from 'vitest';
import { adoptCopied, copyPayload, parseRefTokens, refToken, refTokenId, sanitizePaste } from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import { __resetScratchForTests, nextAttachmentId, type Attachment } from '../../dashboard/src/components/sleepy/chat/composerScratch.js';

beforeEach(() => { __resetScratchForTests(); });

const about = (): Attachment => ({ id: nextAttachmentId(), kind: 'about', name: 'Windows tests', text: '[About agenda line note=n1 section=now]\nline: "Windows tests"' });
const img = (): Attachment => ({ id: nextAttachmentId(), kind: 'image', name: 'shot.png', path: '/tmp/shot.png', inline: true, url: 'blob:x' });

describe('copy then paste in another composer', () => {
  it('a selection with no chip is left to the browser', () => {
    expect(copyPayload('hello', 0, 5, [])).toBeNull();
  });

  it('plain text is readable (no invisible token characters) and the payload carries the refs', () => {
    const a = about();
    const draft = `see ${refToken(a)} now`;
    const out = copyPayload(draft, 0, draft.length, [a], 'k')!;
    expect(out.plain).toBe('see ● Windows tests now');
    expect(out.plain).not.toMatch(/[⁨⁩⁡-⁤]/);
    expect(JSON.parse(out.data).refs[0].text).toBe(a.text);
  });

  it('another conversation stages the chips again under new ids, tokens rewritten', () => {
    const a = about();
    const p = img();
    const draft = `${refToken(a)} and ${refToken(p)}`;
    const out = copyPayload(draft, 0, draft.length, [a, p], 'k')!;
    expect(JSON.parse(out.data).refs[1].url).toBeUndefined(); // a blob: preview does not travel
    const got = adoptCopied(out.data, [], nextAttachmentId, 'k')!;
    expect(got.adopted).toHaveLength(2);
    expect(got.adopted.map((x) => x.id)).not.toContain(a.id);
    const ids = parseRefTokens(got.text).map((t) => t.id);
    expect(ids).toEqual(got.adopted.map(refTokenId));
    // The ordinary paste path then keeps both as chips.
    const r = sanitizePaste(got.text, { draft: '', selStart: 0, selEnd: 0, staged: [], recent: got.adopted });
    expect(r.restore).toHaveLength(2);
    expect(r.text).toBe(got.text);
  });

  it('a chip this conversation already knows is left to the existing paste rules', () => {
    const a = about();
    const out = copyPayload(refToken(a), 0, refToken(a).length, [a], 'k')!;
    const got = adoptCopied(out.data, [a], nextAttachmentId, 'k')!;
    expect(got.adopted).toHaveLength(0);
    expect(got.text).toBe(refToken(a));
  });

  it('a picture whose bytes never landed is not adopted', () => {
    const p: Attachment = { id: nextAttachmentId(), kind: 'image', name: 'x.png', inline: true, uploading: true };
    const out = copyPayload(refToken(p), 0, refToken(p).length, [p], 'k')!;
    expect(adoptCopied(out.data, [], nextAttachmentId, 'k')!.adopted).toHaveLength(0);
  });

  it('a payload from another key (any page can write this type) is refused', () => {
    const a = about();
    const out = copyPayload(refToken(a), 0, refToken(a).length, [a], 'other')!;
    expect(adoptCopied(out.data, [], nextAttachmentId, 'k')).toBeNull();
  });

  it('a picture carries its path in the plain words', () => {
    const p = img();
    expect(copyPayload(refToken(p), 0, refToken(p).length, [p], 'k')!.plain).toBe('🖼 shot.png (/tmp/shot.png)');
  });

  it('garbage is not a payload', () => {
    expect(adoptCopied('nope', [], nextAttachmentId, 'k')).toBeNull();
  });
});
