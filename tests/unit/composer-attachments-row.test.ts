/**
 * The composer's attachments row (owner 2026-12-12, "Çipler üstte, yazı altta"; plan composer-ek-ses):
 * what he attaches (a photo, a video, a voice note, a file, a folder) is a chip on its own row above
 * his words and goes on the wire after them, each picture, video and voice chip a marker line with
 * its note. These pin the wire's exact bytes, its round trip through the sent bubble's parser, the
 * server's reading of the voice refs, the held message's state, and a draft written before the row.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  __resetScratchForTests, addAttachments, composeOutgoing, readScratch, takeForHold, voicePending, wasSent, type Attachment,
} from '../../dashboard/src/components/sleepy/chat/composerScratch.js';
import { splitPictureParts } from '../../dashboard/src/components/sleepy/chat/chatEntities.js';
import { keptChips, restoreDraftBody } from '../../dashboard/src/components/sleepy/chat/composerDrafts.js';
import { refToken, refTokenId } from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import { heldState, patchHeld, nextVoiceToSend, type PendingVoice } from '../../dashboard/src/lib/voice/pendingVoice.js';
import { quotePath } from '../../dashboard/src/lib/agentComposer.js';
import { voiceMarkerRefs } from '../../src/lib/voice/voiceLog.js';
import * as server from '../../src/server/routes/agent-sessions.js';

const REF1 = `vt_${'a'.repeat(32)}`;
const REF2 = `vt_${'b'.repeat(32)}`;
const DROPS = '/v/_dream_context/tmp/agent-drops';

beforeEach(() => __resetScratchForTests());

describe('the row on the wire', () => {
  it('writes his words first, then each marker with its note, exactly as the plan pins it', () => {
    const row: Attachment[] = [
      { id: 'a1', kind: 'image', name: 'ekran.jpg', path: `${DROPS}/ekran.jpg`, comment: 'şu kısım böyle kalsın' },
      { id: 'a2', kind: 'video', name: 'IMG_4127.mp4', path: `${DROPS}/IMG_4127.mp4`, ms: 12000 },
      { id: 'a3', kind: 'voice', name: 'Ses', voice: { ms: 7000, state: 'done', ref: REF1, words: 'menüdeki boşluk fazla, onu da düzelt' } },
      { id: 'a4', kind: 'image', name: 'hedef.png', path: `${DROPS}/hedef.png` },
    ];
    const out = composeOutgoing('Bu videodaki hatayı düzelt, fotoğraftaki gibi olsun', row, null, quotePath);
    expect(out.message).toBe([
      'Bu videodaki hatayı düzelt, fotoğraftaki gibi olsun',
      `[Picture 1: ${DROPS}/ekran.jpg]\nşu kısım böyle kalsın`,
      `[Video 1: ${DROPS}/IMG_4127.mp4]`,
      `[Voice 1: ${REF1}]\nmenüdeki boşluk fazla, onu da düzelt`,
      `[Picture 2: ${DROPS}/hedef.png]`,
    ].join('\n\n'));
    // The sent bubble reads back the same chips, notes and words.
    const split = splitPictureParts(out.message)!;
    expect(split.preamble).toBe('Bu videodaki hatayı düzelt, fotoğraftaki gibi olsun');
    expect(split.parts).toEqual([
      { n: 1, path: `${DROPS}/ekran.jpg`, words: 'şu kısım böyle kalsın' },
      { n: 1, path: `${DROPS}/IMG_4127.mp4`, words: '', kind: 'video' },
      { n: 1, path: REF1, words: 'menüdeki boşluk fazla, onu da düzelt', kind: 'voice' },
      { n: 2, path: `${DROPS}/hedef.png`, words: '' },
    ]);
  });

  it('two pictures with notes, a video and two voice notes: five pairs in row order, both refs bound', () => {
    const row: Attachment[] = [
      { id: 'p1', kind: 'image', name: 'a.png', path: '/v/a.png', comment: 'bir' },
      { id: 'v1', kind: 'voice', name: 'Ses', voice: { ms: 3000, state: 'done', ref: REF1, words: 'ilk ses' } },
      { id: 'm1', kind: 'video', name: 'c.mov', path: '/v/c.mov' },
      { id: 'p2', kind: 'image', name: 'b.png', path: '/v/b.png', comment: 'iki' },
      { id: 'v2', kind: 'voice', name: 'Ses', voice: { ms: 4000, state: 'done', ref: REF2, words: 'ikinci ses' }, comment: 'not' },
    ];
    const msg = composeOutgoing('söz', row, null, quotePath).message;
    const split = splitPictureParts(msg)!;
    expect(split.preamble).toBe('söz');
    expect(split.parts.map((p) => [p.kind ?? 'image', p.n, p.words])).toEqual([
      ['image', 1, 'bir'], ['voice', 1, 'ilk ses'], ['video', 1, ''], ['image', 2, 'iki'], ['voice', 2, 'ikinci ses\n\nnot'],
    ]);
    expect(voiceMarkerRefs(msg)).toEqual([REF1, REF2]);
  });

  it('files and folders go as quoted paths before the markers; a page block stays last', () => {
    const row: Attachment[] = [
      { id: 'f1', kind: 'file', name: 'my notes.txt', path: '/v/my notes.txt' },
      { id: 'p1', kind: 'image', name: 'a.png', path: '/v/a.png' },
      { id: 'pg', kind: 'page', name: 'Tasks', text: '[On page: Tasks]' },
    ];
    expect(composeOutgoing('bak', row, null, quotePath).message).toBe("bak\n\n'/v/my notes.txt'\n\n[Picture 1: /v/a.png]\n\n[On page: Tasks]");
  });

  it('a voice chip without its words never reaches the wire, and holds the send', () => {
    const chip: Attachment = { id: 'v1', kind: 'voice', name: 'Ses', voice: { ms: 2000, state: 'transcribing' } };
    expect(composeOutgoing('söz', [chip], null, quotePath).message).toBe('söz');
    expect(voicePending(chip)).toBe(true);
    expect(wasSent(chip)).toBe(true);
    expect(voicePending({ ...chip, voice: { ms: 2000, state: 'lost' } })).toBe(false);
    expect(wasSent({ ...chip, voice: { ms: 2000, state: 'lost' } })).toBe(false);
  });

  it('a typed line shaped like a voice marker with no take ref is his words, not a chip', () => {
    expect(splitPictureParts('[Voice 1: hello there]')).toBeNull();
    expect(voiceMarkerRefs('[Voice 1: vt_nothex]')).toEqual([]);
  });
});

describe('a message held for its voice notes', () => {
  it('takeForHold empties the box of everything that goes, keeping the page and the unattached', () => {
    addAttachments('c', [
      { id: 'p1', kind: 'image', name: 'a.png', path: '/v/a.png', url: 'blob:keep' },
      { id: 'v1', kind: 'voice', name: 'Ses', voice: { ms: 2000, state: 'transcribing' } },
      { id: 'bad', kind: 'image', name: 'x.png', failed: true },
      { id: 'pg', kind: 'page', name: 'Tasks', text: '[On page: Tasks]' },
    ]);
    const taken = takeForHold('c');
    expect(taken.map((a) => a.id)).toEqual(['p1', 'v1']);
    expect(taken[0].url).toBe('blob:keep');
    expect(readScratch('c').attachments.map((a) => a.id)).toEqual(['bad', 'pg']);
  });

  it('waits while a voice chip is written out, says why when one failed, is ready once all have words', () => {
    const chips: Attachment[] = [
      { id: 'p1', kind: 'image', name: 'a.png', path: '/v/a.png' },
      { id: 'v1', kind: 'voice', name: 'Ses', voice: { ms: 2000, state: 'transcribing' } },
    ];
    expect(heldState(chips).state).toBe('waiting');
    const entry: PendingVoice = { id: 'hm-1', audio: { ms: 0 }, status: 'transcribing', at: 1, retryable: false, held: { draft: 'söz', chips, quote: null } };
    const failed = patchHeld([entry], 'v1', { state: 'failed', detail: 'no network' });
    expect(heldState(failed[0].held!.chips)).toEqual({ state: 'failed', detail: 'no network' });
    const done = patchHeld(failed, 'v1', { state: 'done', words: 'merhaba', ref: REF1 });
    expect(heldState(done[0].held!.chips).state).toBe('ready');
    // Silence takes the chip out: what is left goes.
    const silent = patchHeld([entry], 'v1', null);
    expect(silent[0].held!.chips.map((c) => c.id)).toEqual(['p1']);
    expect(heldState(silent[0].held!.chips).state).toBe('ready');
  });

  it('a message held behind another waits for it: they reach the chat in the order he sent them', () => {
    const first: PendingVoice = { id: 'hm-1', audio: { ms: 0 }, status: 'transcribing', at: 1, retryable: false, held: { draft: 'a', chips: [], quote: null } };
    const second: PendingVoice = { id: 'hm-2', audio: { ms: 0 }, status: 'transcribing', at: 2, retryable: false, queued: true, text: 'b', held: { draft: 'b', chips: [], quote: null } };
    expect(nextVoiceToSend([first, second])).toBeNull();
    expect(nextVoiceToSend([{ ...first, queued: true, text: 'a' }, second])?.id).toBe('hm-1');
  });
});

describe('drafts and the row', () => {
  it('a draft written before the row opens with its picture on the row and its words as the note', () => {
    const old: Attachment = { id: 'att-7', kind: 'image', name: 'shot.png', path: '/v/shot.png', inline: true };
    const text = `bak ${refToken(old)} şu kısım böyle kalsın`;
    const restored = restoreDraftBody({ text, chips: [{ kind: 'image', name: 'shot.png', path: '/v/shot.png', inline: true, tid: refTokenId(old) }], quote: null, savedAt: 0 });
    expect(restored.text).toBe('bak');
    expect(restored.attachments).toHaveLength(1);
    expect(restored.attachments[0]).toMatchObject({ kind: 'image', path: '/v/shot.png', comment: 'şu kısım böyle kalsın' });
    expect(restored.attachments[0].inline).toBeUndefined();
  });

  it('a note and a voice chip survive the round trip through the server whitelist', () => {
    const atts: Attachment[] = [
      { id: 'p1', kind: 'image', name: 'a.png', path: '/v/a.png', comment: 'not' },
      { id: 'm1', kind: 'video', name: 'c.mov', path: '/v/c.mov', ms: 12000 },
      { id: 'v1', kind: 'voice', name: 'Ses', voice: { ms: 7000, state: 'done', ref: REF1, words: 'merhaba' } },
      { id: 'v2', kind: 'voice', name: 'Ses', voice: { ms: 2000, state: 'transcribing' } },
    ];
    const saved = { text: 'söz', chips: keptChips(atts), quote: null, savedAt: 1 };
    const twice = server.coerceDraft(server.coerceDraft(saved));
    expect(twice).toEqual(saved);
    const back = restoreDraftBody(twice!).attachments;
    expect(back[0].comment).toBe('not');
    expect(back[1]).toMatchObject({ kind: 'video', ms: 12000 });
    expect(back[2].voice).toEqual({ ms: 7000, state: 'done', ref: REF1, words: 'merhaba' });
    // One whose words had not come says it could not be kept, never silently gone.
    expect(back[3].voice).toEqual({ ms: 2000, state: 'lost' });
  });
});
