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
import { readPeople } from '../people-store.js';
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

const WRITE_CUE = /yaz[ıi]l|cevap|answer|repl(y|ies)|write to|writes to|respond|konu[sş]/i;
/** The rule is about the person himself (never a commit, a UI text or a customer). */
const ADDRESSEE = /\b(owner|him|his)\b|sahib|kurucu|founder|\bbana\b|\bona\b|\bmehmet/i;

/** First names of the vault's people (lowercase), so a rule naming him by name is recognised. */
function ownerNames(contextRoot: string | null): string[] {
  if (!contextRoot) return [];
  try {
    return Object.values(readPeople(contextRoot)).map((p) => p.name.trim().split(/\s+/)[0]!.toLowerCase()).filter((n) => n.length >= 3);
  } catch { return []; }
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
    // Only a rule written ABOUT HIM counts: "commit messages are written in English" is no rule on
    // how he is written to. Rules that point at different languages cancel out (null): his own
    // words then decide again.
    const names = ownerNames(contextRoot);
    const found = new Set<OwnerLanguage>();
    for (const v of views) {
      if (v.status !== 'active') continue;
      const text = `${v.headline} ${v.text}`;
      if (!WRITE_CUE.test(text) || !(ADDRESSEE.test(text) || names.some((n) => text.toLowerCase().includes(n)))) continue;
      const l = languageOfRuleText(v.text);
      if (l) found.add(l);
    }
    lang = found.size === 1 ? [...found][0]! : null;
  } catch { lang = null; }
  cache.set(key, { at: now, lang });
  return lang;
}

export function resetOwnerLanguageRuleCache(): void { cache.clear(); }
