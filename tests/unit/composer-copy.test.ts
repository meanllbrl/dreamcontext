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
    const out = copyPayload(draft, 0, draft.length, [a])!;
    expect(out.plain).toBe('see ● Windows tests now');
    expect(out.plain).not.toMatch(/[⁨⁩⁡-⁤]/);
    expect(JSON.parse(out.stash).refs[0].text).toBe(a.text);
  });

  it('another conversation stages the chips again under new ids, tokens rewritten', () => {
    const a = about();
    const p = img();
    const draft = `${refToken(a)} and ${refToken(p)}`;
    const out = copyPayload(draft, 0, draft.length, [a, p])!;
    expect(JSON.parse(out.stash).refs[1].url).toBeUndefined(); // a blob: preview does not travel
    const got = adoptCopied(out.stash, [], nextAttachmentId)!;
    expect(got.adopted).toHaveLength(2);
    expect(got.adopted.map((x) => x.id)).not.toContain(a.id);
    // The About stays a token in the words; the picture is a chip on the row (owner 2026-12-12),
    // no token left in the text.
    const ids = parseRefTokens(got.text).map((t) => t.id);
    expect(ids).toEqual(got.adopted.filter((x) => x.kind === 'about').map(refTokenId));
    expect(got.adopted.find((x) => x.kind === 'image')?.inline).toBeUndefined();
    // The ordinary paste path then keeps the About as a chip; the picture is staged on the row.
    const r = sanitizePaste(got.text, { draft: '', selStart: 0, selEnd: 0, staged: [], recent: got.adopted });
    expect(r.restore).toHaveLength(1);
    expect(r.text).toBe(got.text);
  });

  it('a chip this conversation already knows is left to the existing paste rules', () => {
    const a = about();
    const out = copyPayload(refToken(a), 0, refToken(a).length, [a])!;
    const got = adoptCopied(out.stash, [a], nextAttachmentId)!;
    expect(got.adopted).toHaveLength(0);
    expect(got.text).toBe(refToken(a));
  });

  it('a picture whose bytes never landed is not adopted', () => {
    const p: Attachment = { id: nextAttachmentId(), kind: 'image', name: 'x.png', inline: true, uploading: true };
    const out = copyPayload(refToken(p), 0, refToken(p).length, [p])!;
    expect(adoptCopied(out.stash, [], nextAttachmentId)!.adopted).toHaveLength(0);
  });

  it('adoption works under a different window nonce (tid, not the local id math)', () => {
    const a = about();
    const out = copyPayload(refToken(a), 0, refToken(a).length, [a])!;
    const st = JSON.parse(out.stash);
    expect(st.refs[0].tid).toBe(refTokenId(a));
    st.refs[0].tid = refTokenId(a); st.refs[0].id = 'att-999'; // the receiver's own id math would miss this
    expect(adoptCopied(JSON.stringify(st), [], nextAttachmentId)!.adopted).toHaveLength(1);
  });

  it('a picture carries its path in the plain words', () => {
    const p = img();
    expect(copyPayload(refToken(p), 0, refToken(p).length, [p])!.plain).toBe('🖼 shot.png (/tmp/shot.png)');
  });

  it('garbage is not a payload', () => {
    expect(adoptCopied('nope', [], nextAttachmentId)).toBeNull();
  });
});
