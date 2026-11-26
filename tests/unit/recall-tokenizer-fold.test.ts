/**
 * Step I3 (ascii fold and phone token in the tokenizer) was taken out on 23 Nov 2026: on the memory exam
 * it halved how often the file a message needed arrived. These tests pin the tokenizer as it was before
 * I3 and keep the phone shape the skill check still reads. The numbers are fictional (a drama range, a
 * 555 mobile).
 */
import { describe, expect, it } from 'vitest';
import { corpusBuildFingerprint, hasPhoneNumber, isPhoneNumber, stemToken, tokenize } from '../../src/lib/recall.js';

describe('the tokenizer keeps Turkish letters (I3 taken out)', () => {
  it('a word with Turkish letters is not folded to its ascii spelling', () => {
    expect(tokenize('Kerem Çınar')).toEqual(['kerem', 'çınar']);
    expect(stemToken('başında')).toBe('baş');
  });

  it('a phone number is not merged into one token', () => {
    expect(tokenize('+44 20 7946 0000')).toEqual(['44', '20', '7946', '0000']);
  });

  it('English words are as they were', () => {
    expect(tokenize('databases released features')).toEqual(['databas', 'releas', 'featur']);
  });

  it('the corpus fingerprint is a hex digest', () => {
    expect(corpusBuildFingerprint()).toMatch(/^[0-9a-f]+$/);
  });
});

describe('the phone shape the skill check reads', () => {
  it('a country code, a trunk 0 or a grouped mobile is a phone number', () => {
    expect(hasPhoneNumber('call +44 20 7946 0000 today')).toBe(true);
    expect(hasPhoneNumber('020 7946 0000')).toBe(true);
    expect(hasPhoneNumber('555 000 00 00 aradı')).toBe(true);
  });

  it('a date, a version, a signed count or a long id is never one', () => {
    for (const s of ['2026-11-20 10:30', 'v0.41.23', 'order 4411 shipped', '+150 ms slower', '+1445/-112 lines', '+200 users', '5000000000', 'order 0012345678901']) {
      expect(hasPhoneNumber(s), s).toBe(false);
    }
    expect(isPhoneNumber(['+90555', '0000000'].join(''))).toBe(true);
    expect(isPhoneNumber(['05550', '000000'].join(''))).toBe(true);
    expect(isPhoneNumber('5000000000')).toBe(false);
    expect(isPhoneNumber('0012345678901')).toBe(false);
    expect(isPhoneNumber('+150')).toBe(false);
  });
});
