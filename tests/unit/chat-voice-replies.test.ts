/**
 * Spoken replies in any chat (owner 2026-12-13: "ben yazsam da sen sesli konuş diyorsam sesli
 * konuşacaksın"). The agent is told it can (the surface), the server keeps the switch and reminds
 * it on each of his messages (lib/chat-voice-replies.ts), the client plays the answer's voice on
 * the device he wrote from (chatSession.claimVoiceAutoplay + VoiceCard).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VOICE_REPLIES_ON_TEXT, chatVoiceRepliesOn, readVoiceDirective, readVoiceDirectiveText,
  resetChatVoiceRepliesForTests, setChatVoiceReplies,
} from '../../src/lib/chat-voice-replies.js';
import { CHAT_SURFACE_BRIEFING, superChildSurfaceBriefing } from '../../src/server/chat-surface.js';
import { SUPER_VOICE_SECTION } from '../../src/lib/super/types.js';
import { parseViewBlock } from '../../src/lib/chat-view-spec.js';
import {
  asksForVoiceReply, playReply, primeReplyPlayer, resetReplyPlayerForTests,
} from '../../dashboard/src/lib/voice/replyPlayer.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string) => readFileSync(join(ROOT, p), 'utf-8');
const fence = (json: string) => '```dream-view\n' + json + '\n```';
const frame = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

describe('the voice switch read off the stream', () => {
  beforeEach(() => resetChatVoiceRepliesForTests());

  it('reads on and off, the last one in an answer winning', () => {
    expect(readVoiceDirectiveText(fence('{"type":"voice","on":true}'))).toBe(true);
    expect(readVoiceDirectiveText(`${fence('{"type":"voice","on":true}')}\nok\n${fence('{"type":"voice","on":false}')}`)).toBe(false);
  });

  it('ignores other views, bad JSON and a non-boolean', () => {
    expect(readVoiceDirectiveText(fence('{"type":"title","text":"Sesli"}'))).toBeNull();
    expect(readVoiceDirectiveText(fence('{"type":"voice","on":"yes"}'))).toBeNull();
    expect(readVoiceDirectiveText(fence('{not json'))).toBeNull();
    expect(readVoiceDirectiveText('sesli konuşuyorum')).toBeNull();
  });

  it('reads only full assistant frames, never stream deltas', () => {
    expect(readVoiceDirective(frame(fence('{"type":"voice","on":true}')))).toBe(true);
    expect(readVoiceDirective({ type: 'stream_event', event: { delta: { text: fence('{"type":"voice","on":true}') } } })).toBeNull();
  });

  it('a sub-agent\'s frame never switches the chat (one quoting the briefing example)', () => {
    expect(readVoiceDirective({ ...frame(fence('{"type":"voice","on":true}')), parent_tool_use_id: 'toolu_1' })).toBeNull();
  });

  it('keeps the switch per chat: on in one chat is not on in another', () => {
    setChatVoiceReplies('chat-a', true);
    expect(chatVoiceRepliesOn('chat-a')).toBe(true);
    expect(chatVoiceRepliesOn('chat-b')).toBe(false);
    setChatVoiceReplies('chat-a', false);
    expect(chatVoiceRepliesOn('chat-a')).toBe(false);
  });

  it('the reminder is a server block the replay drops and asks for a dream-voice block', () => {
    expect(VOICE_REPLIES_ON_TEXT.startsWith('<')).toBe(true);
    expect(VOICE_REPLIES_ON_TEXT).toContain('dream-voice');
    expect(VOICE_REPLIES_ON_TEXT).toContain('"on":false');
  });
});

describe('every chat is told it can answer by voice', () => {
  it('the full surface carries the rule and its view; the lean one says it can and points there', () => {
    expect(CHAT_SURFACE_BRIEFING).toContain('## Spoken replies');
    expect(CHAT_SURFACE_BRIEFING).toContain('never say it is not possible here, never send him to `/meet` or Telegram for it');
    expect(CHAT_SURFACE_BRIEFING).toContain('{"type":"voice","on":true}');
    expect(superChildSurfaceBriefing('/tmp/ref.md')).toContain('Asked to talk by voice: you can, here; Spoken replies in the reference.');
  });

  it('the view in the briefing is one the parser accepts', () => {
    expect(parseViewBlock('{"type":"voice","on":true}').view).toEqual({ type: 'voice', on: true });
    expect(parseViewBlock('{"type":"voice"}').view).toBeNull();
  });

  it('the Super no longer says a typed message is only read on screen', () => {
    expect(SUPER_VOICE_SECTION).not.toMatch(/only read on screen/);
    expect(SUPER_VOICE_SECTION).toMatch(/dream-voice/);
  });
});

describe('the server and the client are wired', () => {
  const chat = read('src/server/routes/agent-chat.ts');
  const session = read('dashboard/src/components/sleepy/chatSession.ts');
  const views = read('dashboard/src/components/sleepy/chat/ChatViews.tsx');

  it('the server records the switch and reminds only on his own words', () => {
    expect(chat).toMatch(/const voiceSaid = readVoiceDirective\(obj\);\n\s+if \(voiceSaid !== null\) setChatVoiceReplies\(chatRegistryId, voiceSaid\);/);
    expect(chat).toMatch(/if \(!tgSource && !serverWritten && !serverContinue && !text\.startsWith\('\/'\) && chatVoiceRepliesOn\(chatRegistryId\)\) content\.push\(\{ type: 'text', text: VOICE_REPLIES_ON_TEXT \}\);/);
  });

  it('only the device that sent the message arms the autoplay, and the turn end disarms it', () => {
    expect(session).toMatch(/turnTrace\.mark\(vault, 'sent'\);\n\s+voiceAutoplay = \{ at: Date\.now\(\) \};/);
    // The turn's end bounds it (its own answer may still mount after the end lands), never later turns.
    expect(session).toMatch(/if \(voiceAutoplay && voiceAutoplay\.until === undefined\) voiceAutoplay = \{ \.\.\.voiceAutoplay, until: Date\.now\(\) \};/);
    expect(session).toMatch(/if \(armed\.until !== undefined && item\.ts > armed\.until\) return false;/);
  });

  it('no autoplay while the pane already speaks the turn (no double speech)', () => {
    expect(session).toMatch(/if \(speechReadsTurn\(\)\) return false;/);
    expect(session).toMatch(/return mode === 'assistant' \|\| \(mode === 'super' && voiceTurn\);/);
  });

  it('autoplay only where he asked: the newest voice view says on', () => {
    expect(session).toMatch(/if \(!voiceRepliesOn\(\)\) return false;\n\s+voiceAutoplay = null;/);
  });

  it('his barge-in (Stop, steer, the mic) stops a reply playing or still being made, in every mode', () => {
    const body = session.match(/function silenceSpeech\([^)]*\): void \{([\s\S]*?)\n {2}\}/)?.[1] ?? '';
    expect(body).toMatch(/stopAnyReply\(\);/);
    expect(body).toMatch(/voiceAutoplay = null;/);
    const player = read('dashboard/src/lib/voice/replyPlayer.ts');
    expect(player).toMatch(/if \(opts\.since !== undefined && opts\.since !== generation\) return null;/);
    expect(read('dashboard/src/components/sleepy/chat/VoiceCard.tsx')).toMatch(/const since = auto \? replyGeneration\(\) : undefined;/);
  });

  it('the phone unlocks the reply player on the mic press, and on a send only when voice is on or explicitly asked', () => {
    expect(read('dashboard/src/components/sleepy/chat/Composer.tsx')).toMatch(/session\.bargeInSpeech\?\.\(\);\n[^\n]*\n[^\n]*\n\s+if \(phoneVoice\) primeReplyPlayer\(\);/);
    expect(session).toMatch(/if \(isMacPhoneSurface\(\) && \(voiceRepliesOn\(\) \|\| asksForVoiceReply\(clean\)\)\) primeReplyPlayer\(\);/);
  });

  it('the switch is read from the replayed past too, so a reconnect or resume keeps it', () => {
    expect(session).toMatch(/for \(const list of \[conv\.items, conv\.history\]\)/);
  });

  it('the voice card asks the session before it plays by itself', () => {
    expect(views).toMatch(/autoPlay=\{session && placeKey \? \(\) => session\.claimVoiceAutoplay\(placeKey\) : undefined\}/);
  });
});

describe('the phone unlock never stops his music (owner 2026-12-13: music stopped on a word)', () => {
  it('an explicit ask for a spoken answer counts', () => {
    for (const t of [
      'sesli konuş', 'Sesli konuşur musun', 'bundan sonra sesli cevap ver', 'sesli yanıtla lütfen',
      'sesle anlat', 'cevabı seslendir', 'oku bana', 'answer by voice', 'reply in voice please',
      'read it aloud', 'say that out loud', 'voice replies on',
    ]) expect(asksForVoiceReply(t), t).toBe(true);
  });

  it('a word that only mentions voice does not', () => {
    for (const t of [
      'bu konuşmayı özetle', 'dünkü konuşma nasıldı', 'konuşalım mı', 'sesli mesaj özelliği bozuk',
      'sesli konuşma özelliğini düzelt', 'seslendirme dosyası nerede', 'videoyu seslendir',
      'voice notes are broken', 'the voice card is too big', 'speaker icon', 'sesliharf', 'yükseklik',
      'okul', 'thinking aloudly', 'dinlet şu şarkıyı', 'voiceover script',
    ]) expect(asksForVoiceReply(t), t).toBe(false);
  });

  class FakeAudio {
    muted = false; src = ''; onended: (() => void) | null = null;
    playedMuted: boolean[] = [];
    play() { this.playedMuted.push(this.muted); return Promise.resolve(); }
    pause() { /* nothing */ }
  }
  let made: FakeAudio[] = [];
  beforeEach(() => {
    made = [];
    resetReplyPlayerForTests();
    (globalThis as { Audio?: unknown }).Audio = class extends FakeAudio { constructor() { super(); made.push(this); } };
  });

  it('the unlock plays MUTED (an audible play takes the audio session and pauses music)', () => {
    primeReplyPlayer();
    expect(made).toHaveLength(1);
    expect(made[0].playedMuted).toEqual([true]);
  });

  it('the reply itself plays unmuted through the same element', async () => {
    primeReplyPlayer();
    await Promise.resolve();
    const tok = await playReply('blob:reply', { onEnd: () => {}, onStop: () => {} });
    expect(tok).not.toBeNull();
    expect(made).toHaveLength(1);
    expect(made[0].playedMuted).toEqual([true, false]);
    expect(made[0].src).toBe('blob:reply');
  });

  it('a send primes only when voice is on or the message explicitly asks (no substring guess left)', () => {
    const session = read('dashboard/src/components/sleepy/chatSession.ts');
    expect(session).not.toMatch(/mentionsVoice/);
    expect(session).not.toMatch(/sesli\|sesle\|/);
  });
});
