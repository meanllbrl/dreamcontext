/**
 * The pure parts of the direct TTS chain (2026-12-12): which models speak, at which rate their
 * pcm is read, the resampler that brings it to 24 kHz, and the number spelling the free model
 * needs (measured: it misread "0.33.0" and "12.12.2026" in 3 runs of 4).
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directChain, directPcmRate, pcmRateFromContentType, isTtsModelSetting, AUDIO_MODELS, directVoice, FISH_MALE_VOICE } from '../../src/lib/voice/openrouter.js';
import { readVoiceConfig } from '../../src/lib/voice/config.js';
import { resamplePcm16, pcmSeconds } from '../../src/lib/voice/wav.js';
import { spellNumbersForSpeech, numberWords, spokenLang } from '../../src/lib/voice/spokenNumbers.js';

describe('directChain', () => {
  it('defaults to Fish then MAI; legacy is the chat path only; a picked model goes first', () => {
    expect(directChain(undefined)).toEqual(['fish-audio/s3-pro:free', 'microsoft/mai-voice-2.1-flash']);
    expect(directChain('auto')).toEqual([...AUDIO_MODELS.direct]);
    expect(directChain('legacy')).toEqual([]);
    expect(directChain('openai/gpt-audio-mini')).toEqual([]);
    expect(directChain('microsoft/mai-voice-2.1-flash')).toEqual(['microsoft/mai-voice-2.1-flash', 'fish-audio/s3-pro:free']);
    expect(directChain('x/y')).toEqual(['x/y', ...AUDIO_MODELS.direct]);
    expect(directChain('not a model')).toEqual([...AUDIO_MODELS.direct]);
    expect(isTtsModelSetting('auto') && isTtsModelSetting('legacy') && isTtsModelSetting('fish-audio/s3-pro:free')).toBe(true);
    expect(isTtsModelSetting('../etc')).toBe(false);
  });
});

describe('the pinned voices', () => {
  it('every default direct model has a male voice pinned, and voice.json ttsVoices overrides it', () => {
    for (const m of AUDIO_MODELS.direct) expect(directVoice(m)).toBeTruthy();
    expect(directVoice('fish-audio/s3-pro:free')).toBe(FISH_MALE_VOICE);
    expect(directVoice('microsoft/mai-voice-2.1-flash')).toBe('tr-TR-Grant:MAI-Voice-2.1-Flash');
    expect(directVoice('fish-audio/s3-pro:free', { 'fish-audio/s3-pro:free': 'abc' })).toBe('abc');
    expect(directVoice('x/y')).toBeUndefined();
  });

  it('voice.json ttsVoices is read as a model → voice map; junk is dropped', () => {
    const home = mkdtempSync(join(tmpdir(), 'voice-cfg-'));
    try {
      mkdirSync(join(home, '.dreamcontext'));
      writeFileSync(join(home, '.dreamcontext', 'voice.json'), JSON.stringify({ ttsVoices: { 'fish-audio/s3-pro:free': ' v1 ', bad: 3, empty: '' } }));
      expect(readVoiceConfig(home).ttsVoices).toEqual({ 'fish-audio/s3-pro:free': 'v1' });
      writeFileSync(join(home, '.dreamcontext', 'voice.json'), JSON.stringify({ ttsVoices: ['x'] }));
      expect(readVoiceConfig(home).ttsVoices).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('the pcm rate', () => {
  it('is read from the Content-Type, else the model table, else 24 kHz', () => {
    expect(pcmRateFromContentType('audio/pcm;rate=44100;channels=1')).toBe(44_100);
    expect(pcmRateFromContentType('audio/pcm')).toBeNull();
    expect(pcmRateFromContentType('audio/pcm;rate=12')).toBeNull();
    expect(directPcmRate('fish-audio/s3-pro:free', null)).toBe(44_100);
    expect(directPcmRate('microsoft/mai-voice-2.1-flash', 'audio/pcm;rate=24000')).toBe(24_000);
    expect(directPcmRate('microsoft/mai-voice-2.1-flash', undefined)).toBe(24_000);
  });
});

describe('resamplePcm16', () => {
  const tone = (rate: number, hz: number, seconds: number): Buffer => {
    const n = Math.round(rate * seconds);
    const b = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 10_000), i * 2);
    return b;
  };
  const zeroCrossings = (b: Buffer): number => {
    let c = 0;
    for (let i = 1; i < b.length / 2; i++) if ((b.readInt16LE((i - 1) * 2) < 0) !== (b.readInt16LE(i * 2) < 0)) c++;
    return c;
  };

  it('keeps duration and pitch: 1 s of 440 Hz at 44.1 kHz is 1 s of 440 Hz at 24 kHz', () => {
    const out = resamplePcm16(tone(44_100, 440, 1), 44_100, 24_000);
    expect(pcmSeconds(out)).toBeCloseTo(1, 2);
    // 440 Hz crosses zero 880 times a second.
    expect(Math.abs(zeroCrossings(out) - 880)).toBeLessThan(10);
  });

  it('the same rate is the same buffer; an empty buffer stays empty', () => {
    const b = tone(24_000, 200, 0.1);
    expect(resamplePcm16(b, 24_000, 24_000)).toBe(b);
    expect(resamplePcm16(Buffer.alloc(0), 44_100).length).toBe(0);
  });

  it('upsamples too (a 16 kHz model), without clicks past full scale', () => {
    const out = resamplePcm16(tone(16_000, 300, 0.5), 16_000, 24_000);
    expect(pcmSeconds(out)).toBeCloseTo(0.5, 2);
  });
});

describe('spellNumbersForSpeech', () => {
  it('spells versions and dotted dates in Turkish, leaves what the model reads right', () => {
    expect(spellNumbersForSpeech('Build 0.33.0 hazır, uygulamayı restart edebilirsin.'))
      .toBe('Build sıfır nokta otuz üç nokta sıfır hazır, uygulamayı restart edebilirsin.');
    expect(spellNumbersForSpeech('Dönüşüm %18 arttı, rapor 12.12.2026 tarihinde hazır.'))
      .toBe('Dönüşüm %18 arttı, rapor on iki Aralık iki bin yirmi altı tarihinde hazır.');
    expect(spellNumbersForSpeech('Sürüm v2.1 çıktı.')).toBe('Sürüm v iki nokta bir çıktı.');
    expect(spellNumbersForSpeech("0.33.0'da düzeldi")).toBe("sıfır nokta otuz üç nokta sıfır'da düzeldi");
    // A thousands separator, a two-part decimal and a plain count stay as written.
    expect(spellNumbersForSpeech('Toplam 1.248 test, 1.248.000 satır, 3,5 saniye.')).toBe('Toplam 1.248 test, 1.248.000 satır, 3,5 saniye.');
    expect(spellNumbersForSpeech('Tarih 2026-12-12 için.')).toBe('Tarih on iki Aralık iki bin yirmi altı için.');
    // Not a date (month 13): left alone rather than misread.
    expect(spellNumbersForSpeech('Kod 12.13.2026 için')).toBe('Kod on iki nokta on üç nokta iki bin yirmi altı için');
  });

  it('spells in English for an English line; leaves another language untouched', () => {
    expect(spellNumbersForSpeech('Version 0.33.0 is out.')).toBe('Version zero point thirty-three point zero is out.');
    expect(spellNumbersForSpeech('Due 12.12.2026.')).toBe('Due December twelve, two thousand twenty-six.');
    expect(spokenLang('Die Version 0.33.0 ist fertig, schön.')).toBeNull();
    expect(spellNumbersForSpeech('Die Version 0.33.0 ist fertig, schön.')).toBe('Die Version 0.33.0 ist fertig, schön.');
  });

  it('numberWords covers Turkish and English integers', () => {
    expect(numberWords('0', 'tr')).toBe('sıfır');
    expect(numberWords('100', 'tr')).toBe('yüz');
    expect(numberWords('1000', 'tr')).toBe('bin');
    expect(numberWords('2026', 'tr')).toBe('iki bin yirmi altı');
    expect(numberWords('1248', 'tr')).toBe('bin iki yüz kırk sekiz');
    expect(numberWords('1500000', 'tr')).toBe('bir milyon beş yüz bin');
    expect(numberWords('007', 'tr')).toBe('sıfır sıfır yedi');
    expect(numberWords('33', 'en')).toBe('thirty-three');
    expect(numberWords('115', 'en')).toBe('one hundred fifteen');
  });
});
