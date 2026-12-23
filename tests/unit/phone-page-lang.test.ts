// The pages the Mac serves to a phone or a visitor speak English unless the phone's first language
// is Turkish. One picker (`pageLang`), one table per page with both languages: a line that exists in
// one language only fails here.
import { describe, it, expect } from 'vitest';
import { pageLang, WORDS as WIDGET_WORDS } from '../../src/server/apps/widget-install-page.js';
import { DOOR_WORDS } from '../../src/lib/shares/edge/contract.js';
import { APP_DOOR_WORDS, SW_SCRIPTS } from '../../src/server/shares/app-door.js';
import { QUICK_DOOR_WORDS } from '../../src/server/shares/door.js';
import { GATEWAY_WORDS } from '../../src/server/apps/gateway.js';
import { MAC_LOGIN_STRINGS, OFFLINE_STRINGS } from '../../src/server/handsfree-login.js';

const TABLES = {
  DOOR_WORDS, APP_DOOR_WORDS, QUICK_DOOR_WORDS, GATEWAY_WORDS, MAC_LOGIN_STRINGS, OFFLINE_STRINGS, WIDGET_WORDS,
} as const;

const TURKISH = /[çğışöüÇĞİŞÖÜ]/;
/** A line as it renders: a function line is called with plain ASCII arguments. */
const text = (v: unknown): string => (typeof v === 'function' ? String((v as (...a: unknown[]) => string)('X', true)) : String(v));

describe('the phone pages\' word tables', () => {
  for (const [name, table] of Object.entries(TABLES)) {
    const { en, tr } = table as unknown as Record<'en' | 'tr', Record<string, unknown>>;
    it(`${name}: every line exists in both languages`, () => {
      expect(Object.keys(en).sort()).toEqual(Object.keys(tr).sort());
      for (const key of Object.keys(en)) {
        expect(text(en[key]).trim(), `${name}.en.${key}`).not.toBe('');
        expect(text(tr[key]).trim(), `${name}.tr.${key}`).not.toBe('');
        expect(text(en[key]), `${name}.en.${key} is Turkish`).not.toMatch(TURKISH);
      }
    });
  }
});

describe('pageLang', () => {
  const of = (v?: string) => pageLang({ headers: v === undefined ? {} : { 'accept-language': v } });

  it('is tr only when the phone\'s first language is Turkish', () => {
    expect(of('tr')).toBe('tr');
    expect(of('tr-TR,tr;q=0.9,en;q=0.8')).toBe('tr');
    expect(of('en-US,en;q=0.9,tr;q=0.8')).toBe('en');
    expect(of('de-DE,tr;q=0.7')).toBe('en');
    expect(of('trk')).toBe('en');
    expect(of(undefined)).toBe('en');
  });
});

describe('the off page the App\'s worker carries', () => {
  it('is in the language of the phone that fetched the worker', () => {
    expect(SW_SCRIPTS.en).toContain('lang=\\"en\\"');
    expect(SW_SCRIPTS.en).not.toMatch(TURKISH);
    expect(SW_SCRIPTS.tr).toContain('lang=\\"tr\\"');
  });
});
