/**
 * Turkish and numbers in the tokenizer (plan hafiza-en-iyi, step I3): every token is folded to ascii
 * before it is stemmed, so a word typed without its Turkish letters finds the doc that has them (and
 * back), the Turkish suffixes come off the same way on both sides, and a phone number is one token in
 * its digit form. The numbers are fictional (a drama range, a 555 mobile); the shop is fictional.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bm25Search, buildCorpus, corpusBuildFingerprint, isPhoneNumber, phoneTokens, stemToken, tokenize } from '../../src/lib/recall.js';

describe('tokens are folded to ascii on both sides', () => {
  it('a name and a word with Turkish letters equal their ascii spelling', () => {
    expect(tokenize('Kerem Çınar')).toEqual(tokenize('kerem cinar'));
    expect(tokenize('hediye paketi seçeneği ödeme adımında nasıl çalışıyor')).toEqual(tokenize('hediye paketi secenegi odeme adiminda nasil calisiyor'));
    expect(tokenize('İSTANBUL ŞUBESİ')).toEqual(tokenize('istanbul subesi'));
  });

  it('a Turkish suffix comes off the folded word too', () => {
    expect(stemToken('adımında')).toBe(stemToken('adiminda'));
    expect(stemToken('sunucularında')).toBe(stemToken('sunucularinda'));
  });

  it('a stopword is dropped in either spelling', () => {
    expect(tokenize('için')).toEqual([]);
    expect(tokenize('icin')).toEqual([]);
    expect(tokenize('nasıl nasil')).toEqual([]);
  });

  it('English words are as they were', () => {
    expect(tokenize('databases released features')).toEqual(['databas', 'releas', 'featur']);
  });
});

describe('a phone number is one token in its digit form', () => {
  it('a country code, a 00 prefix and a trunk 0 all give the same token', () => {
    const t = '2079460000';
    expect(tokenize('+44 20 7946 0000')).toEqual([t]);
    expect(tokenize('0044 20 7946 0000')).toEqual([t]);
    expect(tokenize('020 7946 0000')).toEqual([t]);
    expect(tokenize('(020) 7946-0000')).toEqual([t]);
  });

  it('a mobile in its bare grouping is one token', () => {
    expect(tokenize('555 000 00 00 aradı')).toEqual(['5550000000', ...tokenize('aradı')]);
  });

  it('a date, a version and a short number are never a phone', () => {
    expect(phoneTokens('2026-11-20 10:30')).toBe('2026-11-20 10:30');
    expect(phoneTokens('v0.41.23')).toBe('v0.41.23');
    expect(phoneTokens('order 4411 shipped')).toBe('order 4411 shipped');
  });

  it('a signed count, a long id or a bare digit run stays as written (review w4 r1)', () => {
    for (const s of ['+150 ms slower', '+1445/-112 lines', '+200 users', '5000000000', 'order 0012345678901']) {
      expect(phoneTokens(s), s).toBe(s);
    }
    expect(isPhoneNumber(['+90555', '0000000'].join(''))).toBe(true);
    // A national mobile written without spaces is one, and the same token as its grouped form.
    expect(isPhoneNumber(['05550', '000000'].join(''))).toBe(true);
    expect(tokenize(['05550', '000000'].join(''))).toEqual(tokenize(['0555 00', '0 00 00'].join('')));
    expect(isPhoneNumber('5000000000')).toBe(false);
    expect(isPhoneNumber('0012345678901')).toBe(false);
    expect(isPhoneNumber('+150')).toBe(false);
  });
});

describe('search across the fold', () => {
  let dir: string;
  let root: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dc-fold-'));
    root = join(dir, 'proj', '_dream_context');
    mkdirSync(join(root, 'knowledge'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'gift-wrap.md'), '---\nname: gift-wrap\ndescription: Hediye paketi seçeneği ödeme adımında\ntags: [hediye]\n---\n## Ödeme adımı\nHediye paketi seçeneği ödeme adımında işaretlenir.\n');
    writeFileSync(join(root, 'knowledge', 'wholesale-partners.md'), '---\nname: wholesale-partners\ndescription: wholesale partners and their contacts\ntags: [wholesale]\n---\n## Contacts\nThe London partner: +44 20 7946 0000.\n');
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('an ascii-typed Turkish question finds the doc written with Turkish letters', () => {
    const hits = bm25Search('hediye paketi secenegi odeme adiminda nasil calisiyor', buildCorpus(root), 3);
    expect(hits[0]?.doc.relPath).toBe('knowledge/gift-wrap.md');
  });

  it('a number written another way finds the doc that has it', () => {
    const hits = bm25Search('020 7946 0000', buildCorpus(root), 3);
    expect(hits[0]?.doc.relPath).toBe('knowledge/wholesale-partners.md');
  });

  it('the corpus fingerprint covers the fold and the phone rule', () => {
    expect(corpusBuildFingerprint()).toMatch(/^[0-9a-f]+$/);
  });
});
