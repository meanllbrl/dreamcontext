/**
 * `dreamcontext voice speak` (speakToFile): text into an audio file with dreamcontext's own voice,
 * never another engine. No network: the synth is faked, as in voice-speak.test.ts.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { speakToFile, MAX_FILE_CHARS } from '../../src/server/voice-file.js';
import { MAX_SUMMARY_CHARS, type SpeakDeps } from '../../src/server/voice-speak.js';
import { VoiceGate } from '../../src/lib/voice/limits.js';

function deps(over: Partial<SpeakDeps> = {}): SpeakDeps {
  return {
    key: () => 'sk-or-test-key',
    model: async () => ({ ok: true, id: 'test/model' }),
    voice: () => 'onyx',
    ttsModel: () => undefined,
    voices: () => undefined,
    gate: new VoiceGate({ concurrency: 3, perWindow: 1000, windowMs: 60_000 }),
    sleep: async () => {},
    log: () => {},
    synth: async () => ({ outcome: 'spoken', retried: false, pcm: Buffer.alloc(4800) }),
    ...over,
  };
}

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'voice-file-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('speakToFile', () => {
  it('writes a WAV spoken by the shared voice path', async () => {
    const out = join(dir, 'sub', 'ses.wav');
    const r = await speakToFile('Merhaba. Bu bir deneme.', out, { deps: deps() });
    expect(r.ok).toBe(true);
    expect(readFileSync(out).subarray(0, 4).toString('latin1')).toBe('RIFF');
  });

  it('speaks a summary longer than the chat voice cap, up to the file cap', async () => {
    const text = 'Bu cümle bir özetin parçasıdır. '.repeat(Math.ceil((MAX_SUMMARY_CHARS + 500) / 32));
    expect(text.length).toBeGreaterThan(MAX_SUMMARY_CHARS);
    expect(text.length).toBeLessThan(MAX_FILE_CHARS);
    const r = await speakToFile(text, join(dir, 'uzun.wav'), { deps: deps() });
    expect(r.ok).toBe(true);
  });

  it('without the key it writes nothing and says to set the voice up, never another engine', async () => {
    const out = join(dir, 'ses.wav');
    const r = await speakToFile('Merhaba.', out, { deps: deps({ key: () => null }) });
    expect(r).toMatchObject({ ok: false, reason: 'no_key' });
    if (!r.ok) expect(r.message).toMatch(/Settings › Voice/);
    expect(existsSync(out)).toBe(false);
  });

  it('refuses an unknown format, and an mp3 without ffmpeg, before spending anything', async () => {
    let spoke = 0;
    const d = deps({ synth: async () => { spoke++; return { outcome: 'spoken', retried: false, pcm: Buffer.alloc(4) }; } });
    expect(await speakToFile('Merhaba.', join(dir, 'ses.txt'), { deps: d })).toMatchObject({ ok: false, reason: 'bad_format' });
    expect(await speakToFile('Merhaba.', join(dir, 'ses.mp3'), { deps: d, ffmpeg: null })).toMatchObject({ ok: false, reason: 'no_ffmpeg' });
    expect(spoke).toBe(0);
  });
});
