// The pages the Mac serves to a phone or a visitor speak English unless the phone's first language
// is Turkish. One picker (`pageLang`), one table per page with both languages: a line that exists in
// one language only fails here.
import { describe, it, expect } from 'vitest';
import { pageLang, WORDS as WIDGET_WORDS } from '../../src/server/apps/widget-install-page.js';
import { DOOR_WORDS, WORKER_WORDS } from '../../src/lib/shares/edge/contract.js';
import { WIDGET_ROW_WORDS } from '../../src/server/apps/widget-service.js';
import { APP_OPEN_WORDS } from '../../src/server/shares/app-host-root.js';
import { APP_DOOR_WORDS, SW_SCRIPTS } from '../../src/server/shares/app-door.js';
import { QUICK_DOOR_WORDS } from '../../src/server/shares/door.js';
import { GATEWAY_WORDS } from '../../src/server/apps/gateway.js';
import { SHARE_WORDS, COMMENT_WORDS } from '../../dashboard/src/share/words.js';
import { phoneScript } from '../../src/lib/apps/widget/phone-script.js';
import { MAC_LOGIN_STRINGS, OFFLINE_STRINGS } from '../../src/server/handsfree-login.js';

/** The widget script's own table, read out of the script a phone gets. */
function phoneScriptWords(): Record<'en' | 'tr', Record<string, unknown>> {
  const script = phoneScript({ name: 'X', appKey: '0123456789abcdef', origin: 'https://x.test', key: 'k'.repeat(43), every: 15 } as never);
  const from = script.indexOf('const WORDS = {') + 'const WORDS = '.length;
  return new Function(`return ${script.slice(from, script.indexOf('};\nconst T = WORDS[LANG];') + 1)}`)();
}

const TABLES = {
  SHARE_WORDS, COMMENT_WORDS, PHONE_SCRIPT_WORDS: phoneScriptWords(), DOOR_WORDS, WORKER_WORDS, WIDGET_ROW_WORDS, APP_OPEN_WORDS, APP_DOOR_WORDS, QUICK_DOOR_WORDS, GATEWAY_WORDS, MAC_LOGIN_STRINGS, OFFLINE_STRINGS, WIDGET_WORDS,
} as const;

const TURKISH = /[çğışöüÇĞİŞÖÜ]/;
/** A line as it renders: a function line is called with plain ASCII arguments. */
const text = (v: unknown): string => (typeof v === 'function' ? String((v as (...a: unknown[]) => string)('X', true)) : String(v));

describe('the phone pages\' word tables', () => {
  for (const [name, table] of Object.entries(TABLES)) {
    const { en, tr } = table as unknown as Record<'en' | 'tr', Record<string, unknown>>;
    it(`${name}: every line exists in both languages`, () => {
      expect(Object.keys(en).sort()).toEqual(Object.keys(tr).sort());
      // A prefix and its suffix (`updated`, `updatedAfter`): a language fills the side its word order needs.
      const joined = (w: Record<string, unknown>) => ('updatedAfter' in w ? { ...w, updated: `${w.updated}${w.updatedAfter}`, updatedAfter: `${w.updated}${w.updatedAfter}` } : w);
      const [a, b] = [joined(en), joined(tr)];
      for (const key of Object.keys(en)) {
        expect(text(a[key]).trim(), `${name}.en.${key}`).not.toBe('');
        expect(text(b[key]).trim(), `${name}.tr.${key}`).not.toBe('');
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
