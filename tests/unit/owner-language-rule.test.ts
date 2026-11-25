import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { languageOfRuleText, ownerLanguageRule, resetOwnerLanguageRuleCache } from '../../src/lib/super/owner-language-rule.js';
import { detectOwnerLanguage } from '../../src/lib/super/owner-language.js';
import { telegramHold } from '../../src/lib/super/owner-text-gate.js';
import { emptyStore, personalStoreRef, writeStore, type RuleRecord } from '../../src/lib/rules-store.js';

function rule(id: string, text: string, at: string, status: 'active' | 'proposed' = 'active'): RuleRecord {
  return {
    id, scope: 'me', created: { at, by: 'owner', person: 'owner' },
    events: [{ eid: `e${id}`.padEnd(12, 'a').slice(0, 12), at, op: 'create', by: 'owner', conversation: '', status, headline: text.slice(0, 60), text, says: [], when: '', quotes: [] }],
  };
}

function homeWith(...rules: RuleRecord[]): string {
  const home = mkdtempSync(join(tmpdir(), 'olr-'));
  const store = emptyStore();
  store.rules.push(...rules);
  writeStore(personalStoreRef(home), store);
  return home;
}

const TR_RULE = "Mehmet'e her zaman Türkçe yazılır; İngilizce cevap verilmez.";

describe('owner language rule', () => {
  beforeEach(() => resetOwnerLanguageRuleCache());

  it('reads the language a rule sets and ignores the forbidden one', () => {
    expect(languageOfRuleText(TR_RULE)).toBe('Turkish');
    expect(languageOfRuleText('Always answer in English, never Turkish.')).toBe('English');
    expect(languageOfRuleText('Türkçe ve English karışık yazılır')).toBeNull();
    expect(languageOfRuleText('Önerileri görsel göster')).toBeNull();
  });

  it('no rule: null', () => {
    expect(ownerLanguageRule(null, mkdtempSync(join(tmpdir(), 'olr-')))).toBeNull();
  });

  it('an active rule about him sets the language from the store', () => {
    expect(ownerLanguageRule(null, homeWith(rule('aaaaaaaaaa', TR_RULE, '2026-11-01T00:00:00Z')))).toBe('Turkish');
  });

  it('a proposed rule does not count', () => {
    expect(ownerLanguageRule(null, homeWith(rule('aaaaaaaaaa', TR_RULE, '2026-11-01T00:00:00Z', 'proposed')))).toBeNull();
  });

  it('a rule about other text (commits, UI) never sets his language, even when newer', () => {
    const home = homeWith(
      rule('aaaaaaaaaa', TR_RULE, '2026-11-01T00:00:00Z'),
      rule('bbbbbbbbbb', 'Commit mesajları ve kod yorumları İngilizce yazılır.', '2026-11-20T00:00:00Z'),
      rule('cccccccccc', 'Müşteriye cevap İngilizce verilir', '2026-11-21T00:00:00Z'),
    );
    expect(ownerLanguageRule(null, home)).toBe('Turkish');
  });

  it('two rules about him that disagree cancel out', () => {
    const home = homeWith(
      rule('aaaaaaaaaa', TR_RULE, '2026-11-01T00:00:00Z'),
      rule('bbbbbbbbbb', 'Owner is always answered in English', '2026-11-20T00:00:00Z'),
    );
    expect(ownerLanguageRule(null, home)).toBeNull();
  });

  it('with the rule in force (Turkish), the gate passes a Turkish answer and holds an English one', () => {
    const paste = 'The bug report: the app does not save the file and the user can not go back to the list.';
    expect(detectOwnerLanguage(paste)).toBe('English');
    expect(telegramHold('Raporu okudum, hata kaydetme adımında; düzeltmeyi yapıyorum ve sana yazıyorum.', { lang: 'Turkish' })).toBeNull();
    expect(telegramHold('The report says the app does not save the file and the user can not go back to the list.', { lang: 'Turkish' })).toBe('language');
  });
});
