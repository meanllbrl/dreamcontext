import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { languageOfRuleText, ownerLanguageRule, resetOwnerLanguageRuleCache } from '../../src/lib/super/owner-language-rule.js';
import { detectOwnerLanguage } from '../../src/lib/super/owner-language.js';
import { telegramHold } from '../../src/lib/super/owner-text-gate.js';

describe('owner language rule', () => {
  beforeEach(() => resetOwnerLanguageRuleCache());

  it('reads the language a rule sets and ignores the forbidden one', () => {
    expect(languageOfRuleText("Mehmet'e her zaman Türkçe yazılır; İngilizce cevap verilmez.")).toBe('Turkish');
    expect(languageOfRuleText('Always answer in English, never Turkish.')).toBe('English');
    expect(languageOfRuleText('Türkçe ve English karışık yazılır')).toBeNull();
    expect(languageOfRuleText('Önerileri görsel göster')).toBeNull();
  });

  it('no rule: null', () => {
    const home = mkdtempSync(join(tmpdir(), 'olr-'));
    expect(ownerLanguageRule(null, home)).toBeNull();
  });

  it('with the rule in force (Turkish), the gate passes a Turkish answer and holds an English one', () => {
    const paste = 'The bug report: the app does not save the file and the user can not go back to the list.';
    expect(detectOwnerLanguage(paste)).toBe('English');
    expect(telegramHold('Raporu okudum, hata kaydetme adımında; düzeltmeyi yapıyorum ve sana yazıyorum.', { lang: 'Turkish' })).toBeNull();
    expect(telegramHold('The report says the app does not save the file and the user can not go back to the list.', { lang: 'Turkish' })).toBe('language');
  });
});
