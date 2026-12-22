/**
 * Every attachment is a chip IN the composer's text at the caret (owner 2026-10-30, and again
 * 2026-12-12 z6ksi9 after a day on a row above the text: "tüm dosyalar composer'da inline
 * olacak"): a photo, a video, a voice note, a file, a folder. The words he writes after a chip are
 * about that one, so on the wire each picture, video and voice note is its marker line followed by
 * those words, in the order he wrote them. These pin the exact bytes and their round trip through
 * the sent bubble's parser, the server's reading of the voice refs, the one door that stages every
 * attached thing for the caret, the mirror and sent runs of a video and a voice note, the held
 * message, drafts (one kept while the row existed included) and copy/paste of a voice chip.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  __resetScratchForTests, addAttachments, composeOutgoing, readScratch, stagePicked, stageUpload, takeForHold, voicePending, wasSent,
  type Attachment,
} from '../../dashboard/src/components/sleepy/chat/composerScratch.js';
import { pictureRuns, splitPictureParts } from '../../dashboard/src/components/sleepy/chat/chatEntities.js';
import { keptChips, restoreDraftBody, withHeld } from '../../dashboard/src/components/sleepy/chat/composerDrafts.js';
import { adoptCopied, copyPayload, parseRefTokens, refToken, refTokenId } from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import { refMirrorSegments } from '../../dashboard/src/components/sleepy/chat/ComposerRefLayer.js';
import { heldState, patchHeld, nextVoiceToSend, carryPendingVoice, publishPendingVoice, readPendingVoice, type PendingVoice } from '../../dashboard/src/lib/voice/pendingVoice.js';
import { readFileSync } from 'node:fs';
import { quotePath } from '../../dashboard/src/lib/agentComposer.js';
import { voiceMarkerRefs } from '../../src/lib/voice/voiceLog.js';
import * as server from '../../src/server/routes/agent-sessions.js';

const REF1 = `vt_${'a'.repeat(32)}`;
const REF2 = `vt_${'b'.repeat(32)}`;
const DROPS = '/v/_dream_context/tmp/agent-drops';
/** A chip as the composer puts it in the text (its label as the composer writes it). */
const tok = (a: Attachment, label: string) => refToken({ ...a, chip: label });
const inl = (a: Attachment): Attachment => ({ ...a, inline: true });

beforeEach(() => __resetScratchForTests());

describe('the wire: each chip where he put it, the words after it its note', () => {
  it("the owner's case: words, a photo and its words, a video and its words, a voice note, words, a photo", () => {
    const p1 = inl({ id: 'a1', kind: 'image', name: 'ekran.jpg', path: `${DROPS}/ekran.jpg` });
    const v1 = inl({ id: 'a2', kind: 'video', name: 'IMG_4127.mp4', path: `${DROPS}/IMG_4127.mp4`, ms: 12000 });
    const s1 = inl({ id: 'a3', kind: 'voice', name: 'Ses', voice: { ms: 7000, state: 'done', ref: REF1, words: 'menüdeki boşluk fazla, onu da düzelt' } });
    const p2 = inl({ id: 'a4', kind: 'image', name: 'hedef.png', path: `${DROPS}/hedef.png` });
    const draft = `Bu videodaki hatayı düzelt ${tok(p1, 'Fotoğraf')} şu kısım böyle kalsın ${tok(v1, '0:12')} burada takılıyor ${tok(s1, '0:07')} sonra şuna bak ${tok(p2, 'Fotoğraf')}`;
    const out = composeOutgoing(draft, [p1, v1, s1, p2], null, quotePath);
    expect(out.message).toBe([
      'Bu videodaki hatayı düzelt',
      `[Picture 1: ${DROPS}/ekran.jpg]\nşu kısım böyle kalsın`,
      `[Video 1: ${DROPS}/IMG_4127.mp4]\nburada takılıyor`,
      `[Voice 1: ${REF1}]\nmenüdeki boşluk fazla, onu da düzelt\n\nsonra şuna bak`,
      `[Picture 2: ${DROPS}/hedef.png]`,
    ].join('\n\n'));
    // The sent bubble reads back the same chips in the same order, each with its words.
    const split = splitPictureParts(out.message)!;
    expect(split.preamble).toBe('Bu videodaki hatayı düzelt');
    expect(split.parts).toEqual([
      { n: 1, path: `${DROPS}/ekran.jpg`, words: 'şu kısım böyle kalsın' },
      { n: 1, path: `${DROPS}/IMG_4127.mp4`, words: 'burada takılıyor', kind: 'video' },
      { n: 1, path: REF1, words: 'menüdeki boşluk fazla, onu da düzelt\n\nsonra şuna bak', kind: 'voice' },
      { n: 2, path: `${DROPS}/hedef.png`, words: '' },
    ]);
    expect(voiceMarkerRefs(out.message)).toEqual([REF1]);
    // The bubble draws them inline, in that order: a picture, a video, a voice note, a picture.
    const runs = pictureRuns(out.message)!;
    expect(runs.filter((r) => r.kind === 'picture').map((r) => (r.kind === 'picture' ? r.media ?? 'image' : ''))).toEqual(['image', 'video', 'voice', 'image']);
    expect(runs[0]).toEqual({ kind: 'text', text: 'Bu videodaki hatayı düzelt ' });
  });

  it('two voice notes: per-kind numbers, both refs bound, each with its own words', () => {
    const a = inl({ id: 'v1', kind: 'voice', name: 'Ses', voice: { ms: 3000, state: 'done', ref: REF1, words: 'ilk ses' } });
    const b = inl({ id: 'v2', kind: 'voice', name: 'Ses', voice: { ms: 4000, state: 'done', saved: REF2, words: 'ikinci ses' } });
    const msg = composeOutgoing(`${tok(a, '0:03')} bir ${tok(b, '0:04')} iki`, [a, b], null, quotePath).message;
    expect(msg).toBe(`[Voice 1: ${REF1}]\nilk ses\n\nbir\n\n[Voice 2: ${REF2}]\nikinci ses\n\niki`);
    expect(voiceMarkerRefs(msg)).toEqual([REF1, REF2]);
  });

  it('a file and a folder in the text: their quoted path where they stand, the words after it', () => {
    const f = inl({ id: 'f11', kind: 'file', name: 'my notes.txt', path: '/v/my notes.txt' });
    const p = inl({ id: 'p12', kind: 'image', name: 'a.png', path: '/v/a.png' });
    expect(composeOutgoing(`bak ${tok(f, 'my notes.txt')} oku ${tok(p, 'Fotoğraf')}`, [f, p], null, quotePath).message)
      .toBe("bak\n\n'/v/my notes.txt'\noku\n\n[Picture 1: /v/a.png]");
  });

  it('a voice chip without its words never reaches the wire, and holds the send', () => {
    const chip = inl({ id: 'v1', kind: 'voice', name: 'Ses', voice: { ms: 2000, state: 'transcribing' } });
    expect(composeOutgoing(`söz ${tok(chip, '0:02')}`, [chip], null, quotePath).message).toBe('söz');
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

describe('every way in puts the chip at the caret', () => {
  it('a pasted photo, a dropped video, a picked file, a voice chip: all inline and pending', () => {
    stageUpload('c', new File(['x'], 'shot.png', { type: 'image/png' }), () => new Promise(() => {}));
    stageUpload('c', new File(['x'], 'clip.mp4', { type: 'video/mp4' }), () => new Promise(() => {}));
    stagePicked('c', ['/a/notes.pdf', '/a/IMG_1.mov'], 'file', async () => null, (p) => p);
    addAttachments('c', [{ id: 'v9', kind: 'voice', name: 'Ses', voice: { ms: 2000, state: 'transcribing' } }]);
    const staged = readScratch('c').attachments;
    expect(staged.map((a) => [a.kind, a.inline, a.pending])).toEqual([
      ['image', true, true], ['video', true, true], ['file', true, true], ['video', true, true], ['voice', true, true],
    ]);
  });

  it('the mirror draws a video with its frame and a voice note with its play disc, never its audio as a picture', () => {
    const v = inl({ id: 'm21', kind: 'video', name: 'c.mov', path: '/v/c.mov', url: 'blob:frame', ms: 4000 });
    const s = inl({ id: 's22', kind: 'voice', name: 'Ses', url: 'blob:audio', voice: { ms: 7000, state: 'transcribing' } });
    const segs = refMirrorSegments(`a ${tok(v, '0:04')} b ${tok(s, '0:07')}`, [], [v, s]).filter((x) => x.kind === 'ref');
    expect(segs.map((x) => [x.media, x.img, x.state])).toEqual([['video', 'blob:frame', 'ready'], ['voice', undefined, 'uploading']]);
  });

  it('there is no row above the text: the composer and the held bubble draw chips in the words', () => {
    const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
    expect(composer).not.toMatch(/ComposerChipRow|stagedRowChips|chat-chip-row/);
    expect(composer).toMatch(/<RefRuns segments=\{hlSegments\}/);
    const held = readFileSync('dashboard/src/components/sleepy/chat/PendingVoiceBubbles.tsx', 'utf8');
    expect(held).toMatch(/<RefRuns segments=\{refMirrorSegments\(held\.draft/);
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
    // The page goes with the message too (a copy: it never leaves the box), so a held send
    // carries its [On page] context exactly as a box send would.
    expect(taken.map((a) => a.id)).toEqual(['p1', 'v1', 'pg']);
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

describe('drafts', () => {
  it('a note and a voice chip survive the round trip through the server whitelist', () => {
    const atts: Attachment[] = [
      { id: 'p1', kind: 'image', name: 'a.png', path: '/v/a.png', comment: 'not' },
      { id: 'm1', kind: 'video', name: 'c.mov', path: '/v/c.mov', ms: 12000 },
      { id: 'v1', kind: 'voice', name: 'Ses', voice: { ms: 7000, state: 'done', ref: REF1, words: 'merhaba' } },
      { id: 'v2', kind: 'voice', name: 'Ses', voice: { ms: 2000, state: 'transcribing' } },
      { id: 'v3', kind: 'voice', name: 'Ses', voice: { ms: 3000, state: 'transcribing', local: `vc_${'c'.repeat(16)}` } },
      { id: 'v4', kind: 'voice', name: 'Ses', voice: { ms: 4000, state: 'failed', saved: REF2 } },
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
    // One whose recording is kept on this device comes back with Try again.
    expect(back[4].voice).toEqual({ ms: 3000, state: 'failed', local: `vc_${'c'.repeat(16)}` });
    // One kept on the Mac (its page storage does not outlive a restart of the app): Try again.
    expect(back[5].voice).toEqual({ ms: 4000, state: 'failed', saved: REF2 });
  });

  it('the marker names the recording kept on the Mac first, else the take its words came from', () => {
    const v = (voice: Attachment['voice']): Attachment => ({ id: 'v31', kind: 'voice', name: 'Ses', inline: true, voice });
    const said = (c: Attachment) => composeOutgoing(`a ${tok(c, '0:01')}`, [c], null, quotePath).message;
    expect(said(v({ ms: 1, state: 'done', words: 'x', ref: REF1, saved: REF2 }))).toContain(`[Voice 1: ${REF2}]`);
    expect(said(v({ ms: 1, state: 'done', words: 'x', ref: REF1 }))).toContain(`[Voice 1: ${REF1}]`);
  });

  it('a held message outlives a respawn: carried onto the new session before its composer renders', () => {
    const oldSession = {};
    const newSession = {};
    const held: PendingVoice = {
      id: 'hm-1', audio: { ms: 0 }, status: 'transcribing', at: 1, retryable: false,
      held: { draft: 'söz', chips: [{ id: 'v1', kind: 'voice', name: 'Ses', voice: { ms: 2000, state: 'transcribing', saved: REF1 } }], quote: null },
    };
    const note: PendingVoice = { id: 'pv-1', audio: { ms: 1 }, status: 'transcribing', at: 2, retryable: true };
    const gone: PendingVoice = { id: 'pv-2', audio: { ms: 1 }, status: 'transcribing', at: 3, retryable: false };
    publishPendingVoice(oldSession, [held, note, gone], null);
    carryPendingVoice(oldSession, newSession);
    const got = readPendingVoice(newSession);
    // The take stopped with the old composer: the held message and the voice note wait for Try
    // again with their recordings; nothing he sent is lost.
    expect(got.map((p) => [p.id, p.status])).toEqual([['hm-1', 'failed'], ['pv-1', 'failed']]);
    expect(got[0].held?.chips[0].voice).toEqual({ ms: 2000, state: 'failed', saved: REF1 });
    // Nothing waiting: nothing published (the new session's bus stays untouched).
    const empty = {};
    carryPendingVoice({}, empty);
    expect(readPendingVoice(empty)).toEqual([]);
  });

  it('every chat respawn carries the pending voice list where it spawns, before the new composer renders', () => {
    // The composer remounts by key (`key={cs.id}`): handing the list across by unmount and mount
    // effects loses it to React's commit order, so each respawn carries it synchronously, beside
    // the draft, before the roster and panes switch to the new session.
    const src = readFileSync('dashboard/src/components/sleepy/AgentSurface.tsx', 'utf8');
    for (const [name, call] of [
      ['resumeChatSession', 'carryPendingVoice(cs, s)'],
      ['changeChatMode', 'carryPendingVoice(chat, s)'],
      ['pickChatTool', 'carryPendingVoice(chat, s)'],
    ] as const) {
      const at = src.indexOf(`const ${name} = useCallback(`);
      expect(at, name).toBeGreaterThan(-1);
      const body = src.slice(at, src.indexOf('}, [', at));
      const carry = body.indexOf(call);
      expect(carry, `${name} does not carry the pending voice list`).toBeGreaterThan(-1);
      expect(carry, `${name} carries only after its panes switched (must be before)`).toBeLessThan(body.indexOf('setPanes('));
      expect(carry, `${name} carries before it spawned (must be after)`).toBeGreaterThan(body.indexOf('spawn('));
    }
    // The composer keeps no hand-over of its own (it would race the carry).
    const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
    expect(composer).not.toMatch(/parkHeld|withParkedHeld|clearParkedHeld/);
    expect(composer).toContain('useState<PendingVoice[]>(() => readPendingVoice(session))');
  });

  it('a message held for its voice notes is kept with the box, ahead of it, page chip not twice', () => {
    const page: Attachment = { id: 'pg', kind: 'page', name: 'Pano', text: '[On page x]' } as Attachment;
    const held = {
      draft: 'ilk mesaj',
      chips: [
        { id: 'h1', kind: 'image', name: 'a.png', path: '/v/a.png', comment: 'not' },
        { id: 'h2', kind: 'voice', name: 'Ses', voice: { ms: 2000, state: 'transcribing', local: `vc_${'d'.repeat(16)}` } },
        { ...page, id: 'pg2' },
      ] as Attachment[],
      quote: null,
    };
    const box = { text: 'ikinci', attachments: [page], quote: null };
    const out = withHeld(box, [held]);
    expect(out.text).toBe('ilk mesaj\n\nikinci');
    expect(out.attachments.map((a) => a.id)).toEqual(['h1', 'h2', 'pg']);
    expect(withHeld(box, [])).toBe(box);
    // Through the kept draft and back: words, the note and the recording key survive.
    const back = restoreDraftBody({ text: out.text, chips: keptChips(out.attachments), quote: null, savedAt: 0 });
    expect(back.text).toBe('ilk mesaj\n\nikinci');
    expect(back.attachments[0]).toMatchObject({ kind: 'image', comment: 'not' });
    expect(back.attachments[1].voice).toMatchObject({ state: 'failed', local: `vc_${'d'.repeat(16)}` });
  });
});


describe('drafts and copy/paste keep a chip in the text', () => {
  it('a voice chip in the text survives a restart with its token, re-pointed at its new chip', () => {
    const s = inl({ id: 'v1', kind: 'voice', name: 'Ses', voice: { ms: 7000, state: 'done', ref: REF1, words: 'merhaba' } });
    const text = `bak ${tok(s, '0:07')} şuna`;
    const back = restoreDraftBody({ text, chips: keptChips([s]), quote: null, savedAt: 0 });
    expect(back.attachments[0]).toMatchObject({ kind: 'voice', inline: true });
    expect(back.attachments[0].pending).toBeUndefined();
    expect(parseRefTokens(back.text).map((t) => t.id)).toEqual([refTokenId(back.attachments[0])]);
    expect(composeOutgoing(back.text, back.attachments, null, quotePath).message).toBe(`bak\n\n[Voice 1: ${REF1}]\nmerhaba\n\nşuna`);
  });

  it('a draft kept while chips sat on the row (12 Dec) puts them back at the caret, their notes with them', () => {
    const back = restoreDraftBody({ text: 'söz', chips: [{ kind: 'image', name: 'a.png', path: '/v/a.png', comment: 'not' }], quote: null, savedAt: 0 });
    expect(back.text).toBe('söz');
    expect(back.attachments[0]).toMatchObject({ kind: 'image', inline: true, pending: true, comment: 'not' });
  });

  it('a copied voice chip pastes as a chip with its words; its readable copy is what he said', () => {
    const s = inl({ id: 'v1', kind: 'voice', name: 'Ses', url: 'blob:x', voice: { ms: 7000, state: 'done', ref: REF1, words: 'merhaba dünya' } });
    const draft = `selam ${tok(s, '0:07')} bitti`;
    const out = copyPayload(draft, 0, draft.length, [s])!;
    expect(out.plain).toContain('🎙 merhaba dünya');
    let n = 0;
    const got = adoptCopied(out.stash, [], () => `n${++n}`)!;
    expect(got.adopted).toHaveLength(1);
    expect(got.adopted[0]).toMatchObject({ kind: 'voice', inline: true, voice: { state: 'done', words: 'merhaba dünya', ref: REF1 } });
    expect(parseRefTokens(got.text).map((t) => t.id)).toEqual([refTokenId(got.adopted[0])]);
    // One still being written out is not carried: its token pastes as words.
    const busy = inl({ id: 'v2', kind: 'voice', name: 'Ses', voice: { ms: 2000, state: 'transcribing' } });
    const d2 = `x ${tok(busy, '0:02')}`;
    expect(adoptCopied(copyPayload(d2, 0, d2.length, [busy])!.stash, [], () => 'm')!.adopted).toHaveLength(0);
  });
});
