/**
 * A voice message goes first and is written out where it went (owner 2026-12-07: "Ses kaydı
 * direkt gitmeli, gittiği yerde yüklenmeli ... önce gitmeli, orada çevrilmeye çalışılmalı"):
 *  - the moment a take spoken into an empty box is sent, its bubble is in the chat with
 *    "Transcribing…" (no time, no tick: not a message yet);
 *  - its words become that message (the agent gets them only then), the box stays his;
 *  - a take nobody understood, or one that failed, keeps its bubble and its recording, with Try
 *    again and Remove: never lost, never sent as garbled text;
 *  - the hook shows the take's audio from the start of transcription and keeps it on failure.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
let glass = true;
vi.mock('../../dashboard/src/hooks/usePhoneLayout.js', () => ({ usePhoneGlass: () => glass }));

const { dropPendingVoice, publishPendingVoice, readPendingVoice } = await import('../../dashboard/src/lib/voice/pendingVoice.js');
const { canRetryTake, PHONE_MAX_TAKE_MS } = await import('../../dashboard/src/lib/voice/useVoiceCapture.js');
const { PendingVoiceBubbles } = await import('../../dashboard/src/components/sleepy/chat/PendingVoiceBubbles.js');

const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
const capture = readFileSync('dashboard/src/lib/voice/useVoiceCapture.ts', 'utf8');
const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
const i18n = readFileSync('dashboard/src/context/I18nContext.tsx', 'utf8');

const blob = new Blob([new Uint8Array(64)], { type: 'audio/wav' });
const actions = { retry: () => {}, remove: () => {} };

describe('the pending voice bubble', () => {
  it('is drawn the moment it is sent, saying it is being written out, with no tick and no buttons', () => {
    glass = true;
    const key = {};
    publishPendingVoice(key, [{ id: 'pv-1', audio: { blob, ms: 4000 }, status: 'transcribing', at: 1, retryable: true }], actions);
    const html = renderToStaticMarkup(createElement(PendingVoiceBubbles, { session: key }));
    expect(html).toContain('data-testid="pending-voice"');
    expect(html).toContain('data-testid="pg-voice-bubble"');
    expect(html).toContain('voice.note.transcribing');
    expect(html).not.toContain('pg-bubble-meta');
    expect(html).not.toContain('pending-voice-retry');
    expect(html).not.toContain('pending-voice-remove');
  });
  it('shows how far a long take is, while it is written out', () => {
    const key = {};
    publishPendingVoice(key, [{ id: 'pv-2', audio: { url: '/api/agent/voice/take/x/audio', ms: 600_000 }, status: 'transcribing', at: 1, retryable: false, detail: 'Part 2 of 4' }], actions);
    expect(renderToStaticMarkup(createElement(PendingVoiceBubbles, { session: key }))).toContain('Part 2 of 4');
  });
  it('a take nobody understood keeps its recording, with Try again and Remove', () => {
    const key = {};
    publishPendingVoice(key, [{ id: 'pv-3', audio: { blob, ms: 4000 }, status: 'garbled', at: 1, retryable: true, detail: 'Nei þurfum' }], actions);
    const html = renderToStaticMarkup(createElement(PendingVoiceBubbles, { session: key }));
    expect(html).toContain('voice.note.garbled');
    expect(html).toContain('pending-voice-retry');
    expect(html).toContain('pending-voice-remove');
    // What whisper made of it is shown dimmed under the notice (plain text), never sent.
    expect(html).toMatch(/data-testid="pending-voice-heard">Nei þurfum</);
  });
  it('a failed long take with no copy here keeps Remove only (its file stays on the Mac)', () => {
    const key = {};
    publishPendingVoice(key, [{ id: 'pv-4', audio: { url: '/x', ms: 900_000 }, status: 'failed', at: 1, retryable: false }], actions);
    const html = renderToStaticMarkup(createElement(PendingVoiceBubbles, { session: key }));
    expect(html).toContain('voice.pending.failed');
    expect(html).not.toContain('pending-voice-retry');
    expect(html).toContain('pending-voice-remove');
  });
  it('words the chat could not take are offered again as they are', () => {
    const key = {};
    publishPendingVoice(key, [{ id: 'pv-5', audio: { ms: 3000 }, status: 'failed', at: 1, retryable: false, text: 'merhaba' }], actions);
    const html = renderToStaticMarkup(createElement(PendingVoiceBubbles, { session: key }));
    expect(html).toContain('voice.pending.unsent');
    expect(html).toContain('pending-voice-retry');
  });
  it('the Mac draws it as its own message bubble', () => {
    glass = false;
    const key = {};
    publishPendingVoice(key, [{ id: 'pv-6', audio: { blob, ms: 5000 }, status: 'transcribing', at: 1, retryable: true }], actions);
    const html = renderToStaticMarkup(createElement(PendingVoiceBubbles, { session: key }));
    expect(html).toContain('chat-msg-user-bubble');
    expect(html).toContain('0:05');
    expect(html).toContain('voice.note.transcribing');
    glass = true;
  });
  it('nothing pending draws nothing, and a remounted composer finds what it left', () => {
    const key = {};
    expect(renderToStaticMarkup(createElement(PendingVoiceBubbles, { session: key }))).toBe('');
    publishPendingVoice(key, [{ id: 'pv-7', audio: { blob, ms: 1 }, status: 'failed', at: 1, retryable: true }], null);
    expect(readPendingVoice(key).map((p) => p.id)).toEqual(['pv-7']);
  });
  it('is at the end of the chat, after the conversation', () => {
    expect(pane.indexOf('<PendingVoiceBubbles session={session} />')).toBeGreaterThan(pane.indexOf('{liveNodes}'));
  });
  it('says it in both languages', () => {
    for (const k of ['voice.pending.failed', 'voice.pending.unsent', 'voice.pending.retry', 'voice.pending.remove']) {
      expect(i18n.split(`'${k}'`).length - 1).toBe(2);
    }
  });
});

describe('a kept take is tried again from this device', () => {
  it('only its own copy, and on the phone only one the Mac takes in one pass', () => {
    expect(canRetryTake({ blob, ms: 4000 }, true)).toBe(true);
    expect(canRetryTake({ blob, ms: PHONE_MAX_TAKE_MS + 1 }, true)).toBe(false);
    expect(canRetryTake({ blob, ms: 20 * 60_000 }, false)).toBe(true);
    expect(canRetryTake({ url: '/x', ms: 4000 }, true)).toBe(false);
    expect(canRetryTake({ blob, ms: 0 }, false)).toBe(false);
  });
});

describe('the composer sends the voice message first', () => {
  const body = composer.slice(composer.indexOf('const onTranscript'), composer.indexOf('const startTake'));
  it('a take spoken into an empty box, to be sent, becomes a bubble when its transcription starts', () => {
    const effect = body.slice(body.indexOf('SENT FIRST (owner 2026-12-07). A take'));
    expect(effect).toContain("voice.state !== 'transcribing' || !voice.audio");
    expect(effect).toContain("if (takeModeRef.current !== 'send') return;");
    // An empty box only: a box holding anything takes the take as a voice CHIP on its row (owner 2026-12-12).
    expect(effect).toContain('if (boxHoldsSomething(`${draftAtTakeRef.current}${liveRef.current.draft}`, scratch.attachments, liveRef.current.quote)');
    expect(effect).toContain("kind: 'voice'");
    expect(effect).toContain("status: 'transcribing'");
  });
  it('its words go as that message, before any box logic, and never touch the box', () => {
    const sentFirst = body.indexOf('const pendingId = activeVoiceIdRef.current;');
    expect(sentFirst).toBeGreaterThan(-1);
    expect(sentFirst).toBeLessThan(body.indexOf("takeModeRef.current === 'paste'"));
    expect(body.slice(sentFirst, body.indexOf("takeModeRef.current === 'paste'"))).toContain('sendVoiceWords(pendingId, text, take)');
    const commit = composer.slice(composer.indexOf('const commit = (mode: SubmitMode, voiceOnly?'), composer.indexOf('const submit = (mode'));
    // Nothing staged in the box goes with it, and `sent` leaves the box as it is.
    expect(commit).toContain('const scratch = voiceOnly ? [] : readScratch(convId).attachments;');
    const sent = commit.slice(commit.indexOf('const sent = () => {'));
    expect(sent.indexOf('if (voiceOnly) {')).toBeLessThan(sent.indexOf('setDraft(left)'));
    expect(commit).toContain('session.armVoiceTake?.(message, take.ref)');
  });
  it('not understood or failed: the bubble stays, never sent as text; silence drops it', () => {
    const effect = body.slice(body.indexOf('SENT FIRST (owner 2026-12-07). A take'));
    expect(effect).toContain("voice.state === 'garbled' || voice.state === 'error' || voice.state === 'unconfigured'");
    expect(effect).toMatch(/voice\.state === 'silent'[\s\S]*?list\.filter/);
  });
  it('the box no longer repeats what the bubble says, for the take that has one only', () => {
    expect(composer).toContain("!bubbleSaysIt && voice.state !== 'error'");
    // Keyed on the take the hook reports on being the bubble's own (its very audio): any other take speaks.
    expect(composer).toContain('const bubbleSaysIt = !!voice.audio && voice.audio === bubbleAudio && (');
    // A take the bubble could not take over (it resolved in that very tick) still keys the box's silence.
    expect(composer).toContain('if (voice.audio) setBubbleAudio(voice.audio);');
  });
  it('a take with something staged beside it (a page, a picture, a quote) goes through the box', () => {
    const effect = body.slice(body.indexOf('SENT FIRST (owner 2026-12-07). A take'));
    expect(effect.indexOf("if (scratch.attachments.some((a) => a.kind === 'page')) return;"))
      .toBeLessThan(effect.indexOf('activeVoiceIdRef.current = next;'));
  });
  it('the bubble goes only once the chat really took the words, even a chat taken back from the Mac later', () => {
    const commit = composer.slice(composer.indexOf('const commit = (mode: SubmitMode, voiceOnly?'), composer.indexOf('const submit = (mode'));
    expect(commit).toContain('const done = (ok: boolean): boolean => { voiceOnly?.settle?.(ok); return ok; };');
    const takeBack = commit.slice(commit.indexOf('session.takeBack().then'), commit.indexOf('let refused = false;\n    deliver'));
    expect(takeBack).toContain('if (!ok) { done(false); return; }');
    expect(takeBack).toContain('if (refused) { done(false); return; }');
    expect(takeBack).toMatch(/sent\(\);\s*done\(true\);/);
  });
  it('the bubble leaves in the same tick its message lands, and that message is a voice bubble at once', () => {
    // One bubble off the bus, its listeners told now (never a frame with two copies), the rest
    // and the buttons kept; an id that is not there tells nobody.
    const key = {};
    const mk = (id: string) => ({ id, audio: { blob, ms: 1 }, status: 'transcribing' as const, at: 1, retryable: true });
    publishPendingVoice(key, [mk('pv-1'), mk('pv-2')], actions);
    dropPendingVoice(key, 'pv-1');
    expect(readPendingVoice(key).map((p) => p.id)).toEqual(['pv-2']);
    expect(renderToStaticMarkup(createElement(PendingVoiceBubbles, { session: key }))).not.toBe('');
    const same = readPendingVoice(key);
    dropPendingVoice(key, 'pv-9');
    expect(readPendingVoice(key)).toBe(same);
    dropPendingVoice({}, 'pv-1');
    expect(composer).toContain('if (ok) dropPendingVoice(session, id);');
    // The take just sent is known before its item is drawn (this phone's copy or the Mac's file).
    const bubble = readFileSync('dashboard/src/components/phone/PhoneVoiceBubble.tsx', 'utf8');
    expect(bubble).toContain("useState<BubbleTake | null>(() => (on ? sentTakes.get(item.voiceTake?.ref ?? '') ?? null : null));");
    expect(bubble).toContain('if (live) setTake(found ?? sentTakes.get(ref) ?? null);');
    const sent = composer.indexOf('noteTakeSent({ ref: take.ref');
    expect(sent).toBeGreaterThan(composer.indexOf('session.armVoiceTake?.(message, take.ref);'));
    expect(sent).toBeLessThan(composer.indexOf('void putTake(take.ref'));
  });
  it('words the chat refused keep their take ref, and Try again sends them linked to the recording', () => {
    const send = composer.slice(composer.indexOf('const sendVoiceWords = useCallback'), composer.indexOf('const onTranscript'));
    expect(send).toContain("text, ...(take ? { take } : {}) } : p)");
    const retry = composer.slice(composer.indexOf('const retryPendingVoice = useCallback'), composer.indexOf('const removePendingVoice'));
    // Kept words go in their turn among the notes still going (nextVoiceToSend), linked to their take.
    expect(retry).toContain("status: 'transcribing' as const, queued: true");
    const flush = composer.slice(composer.indexOf('IN SPOKEN ORDER'), composer.indexOf('const removePendingVoice'));
    expect(flush).toContain('takeAudioRef.current = take ? { ...p.audio, ref: take } : null;');
    expect(flush).toContain('sendVoiceWords(id, text, take, !!p.held);');
  });
});

describe('the hook shows the take from the start of transcription', () => {
  it('sets the audio before the first pass and clears it once the words are handed over', () => {
    const upload = capture.slice(capture.indexOf('const upload = useCallback'), capture.indexOf('const flushLive'));
    expect(upload.indexOf('setAudio({ blob')).toBeLessThan(upload.indexOf("fetch('/api/agent/voice/stt'"));
    // The words are handed over through the take's outlet: here, the audio cleared before them.
    expect(upload).toContain("out.emit({ kind: 'done', text");
    const outlet = capture.slice(capture.indexOf('const takeOut = useCallback'), capture.indexOf('const upload = useCallback'));
    expect(outlet).toContain("setState('idle');\n      setAudio(null);\n      onTranscriptRef.current(e.text, e.take, e.audio);");
    // A garbled take returns with its audio kept.
    const garbled = upload.slice(upload.indexOf('body.garbled === true'), upload.indexOf('if (res.ok) {'));
    expect(garbled).not.toContain('setAudio(null)');
  });
  it('a streamed take shows its own copy, or the Mac file', () => {
    const deliver = capture.slice(capture.indexOf('const deliverLive'), capture.indexOf('const finishLive'));
    expect(deliver).toContain('setAudio(blob ? { blob, ms: ms0 } : u.ref ? { url: takeAudioUrl(u.ref, vaultRef.current), ms: ms0 } : { ms: ms0 })');
  });
  it('retry writes a kept copy out again as a new take', () => {
    const retry = capture.slice(capture.indexOf('const retry = useCallback'));
    expect(retry).toContain('canRetryTake(a, !!maxMsRef.current)');
    expect(retry).toContain('void upload(a.blob');
  });
});
