import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeVoiceReply, storedVoiceReply, voiceReplyId, voiceReplyPath, voiceRepliesDir } from '../../src/server/voice-reply-store.js';
import { wavFromPcm16, PCM16_SAMPLE_RATE } from '../../src/lib/voice/wav.js';
import type { SpeakSummaryResult } from '../../src/server/voice-speak.js';

/** One second of silence as the WAV `speakSummary` returns. */
const oneSecond = (): SpeakSummaryResult => ({ ok: true, ogg: Buffer.alloc(0), seconds: 1, wav: wavFromPcm16(Buffer.alloc(PCM16_SAMPLE_RATE * 2)) });

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-voice-reply-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('an agent voice answer is made once and stored (owner 2026-12-12, "Dinleyemiyorum")', () => {
  it('stores the WAV under ~/.dreamcontext/voice-replies by the text hash, with its length', async () => {
    const speak = vi.fn(async () => oneSecond());
    const r = await makeVoiceReply('Bugün iki iş bitti.', { home, speak });
    expect(r).toEqual({ ok: true, id: voiceReplyId('Bugün iki iş bitti.'), ms: 1000 });
    const p = voiceReplyPath(voiceReplyId('Bugün iki iş bitti.'), home)!;
    expect(p.startsWith(voiceRepliesDir(home))).toBe(true);
    expect(readFileSync(p).subarray(0, 4).toString()).toBe('RIFF');
  });

  it('a second open plays the stored file: the model is not called again', async () => {
    const speak = vi.fn(async () => oneSecond());
    await makeVoiceReply('aynı metin', { home, speak });
    await makeVoiceReply('aynı metin', { home, speak });
    expect(storedVoiceReply('aynı metin', home)).toEqual({ id: voiceReplyId('aynı metin'), ms: 1000 });
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it('two requests at once share one synthesis (Mac and phone open the same chat)', async () => {
    let release!: () => void;
    const speak = vi.fn(() => new Promise<SpeakSummaryResult>((res) => { release = () => res(oneSecond()); }));
    const a = makeVoiceReply('iki ekran', { home, speak });
    const b = makeVoiceReply('iki ekran', { home, speak });
    release();
    expect(await a).toEqual(await b);
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it('a failure stores nothing and says why, so the card can stay text with one line', async () => {
    const r = await makeVoiceReply('kredi yok', { home, speak: async () => ({ ok: false, reason: 'failed' }) });
    expect(r).toEqual({ ok: false, reason: 'failed' });
    expect(existsSync(join(voiceRepliesDir(home), `${voiceReplyId('kredi yok')}.wav`))).toBe(false);
    const thrown = await makeVoiceReply('ağ koptu', { home, speak: async () => { throw new Error('net'); } });
    expect(thrown).toEqual({ ok: false, reason: 'failed' });
    const noKey = await makeVoiceReply('anahtar', { home, speak: async () => ({ ok: false, reason: 'no_key' }) });
    expect(noKey).toEqual({ ok: false, reason: 'no_key' });
  });

  it('an id is 32 hex or nothing: no path reaches outside the folder', () => {
    expect(voiceReplyPath('../../etc/passwd', home)).toBeNull();
    expect(voiceReplyPath('a'.repeat(32), home)).toBeNull();
  });
});
