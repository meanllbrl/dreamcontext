/**
 * The owner's language as HE SET it: an active learned rule that names the language he is written
 * to in ("Mehmet'e her zaman Türkçe yazılır; İngilizce cevap verilmez", rule lewvcnrpfo).
 *
 * Why (2026-11-25): he pasted an English bug report into Telegram. `detectOwnerLanguage` counted
 * the paste's words, the record flipped to English, and the owner-text-gate then held the Turkish
 * answer as "wrong language" and never sent it to his phone. What he wrote about the language
 * outranks what a message happens to contain: with such a rule in force, owner-language and the
 * gate follow the rule and no message (pasted, quoted, a report) changes it.
 *
 * Read from the personal and project stores (the stores his preferences live in), active rules
 * only. A clause that forbids a language ("İngilizce cevap verilmez", "never English") names the
 * language he does NOT get; the language left after the forbidding clauses are dropped is the rule.
 * Both languages left, or none: no rule, detection stands.
 */
import { homedir } from 'node:os';
import { deriveAll, readStore, visibleStores, type RuleView } from '../rules-store.js';
import type { OwnerLanguage } from './owner-language.js';

const TR = /t[üu]rk[çc]e|turkish/i;
const EN = /[İi]ngilizce|ingilizce|english/i;
/** A clause that rules a language OUT. */
const FORBID = /verilmez|yaz[ıi]lmaz|yazma|yazmayacak|asla|never|not\b|don'?t|do not|de[ğg]il|olmaz|kullanma/i;

/** The language one rule's text sets, or null when it sets none (or both). */
export function languageOfRuleText(text: string): OwnerLanguage | null {
  let tr = false;
  let en = false;
  for (const clause of (text ?? '').split(/[;.,\n]+/)) {
    if (FORBID.test(clause)) continue;
    if (TR.test(clause)) tr = true;
    if (EN.test(clause)) en = true;
  }
  if (tr === en) return null;
  return tr ? 'Turkish' : 'English';
}

const cache = new Map<string, { at: number; lang: OwnerLanguage | null }>();
const TTL_MS = 30_000;

/** The language his active rule sets for this vault, or null. Never throws; short-lived cache so a
 *  per-message call costs two small file reads at most every 30 s. */
export function ownerLanguageRule(contextRoot: string | null, home: string = homedir(), now: number = Date.now()): OwnerLanguage | null {
  const key = `${contextRoot ?? ''}\u0000${home}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.lang;
  let lang: OwnerLanguage | null = null;
  try {
    const refs = visibleStores(contextRoot, home).refs().filter((r) => r.scope === 'me' || r.scope === 'project');
    const views: RuleView[] = [];
    for (const ref of refs) {
      try { views.push(...deriveAll(readStore(ref), new Date(now))); } catch { /* an unreadable store is no rule */ }
    }
    // Newest rule first: a later language rule wins over an older one.
    views.sort((a, b) => (a.changed_at < b.changed_at ? 1 : -1));
    for (const v of views) {
      if (v.status !== 'active') continue;
      if (!/yaz[ıi]l|cevap|answer|repl(y|ies)|write to|writes to|respond|konu[sş]/i.test(`${v.headline} ${v.text}`)) continue;
      const l = languageOfRuleText(v.text);
      if (l) { lang = l; break; }
    }
  } catch { lang = null; }
  cache.set(key, { at: now, lang });
  return lang;
}

export function resetOwnerLanguageRuleCache(): void { cache.clear(); }
