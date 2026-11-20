// C2 Kinds of a case (plan hafiza-en-iyi): pure predicates. A case carries every kind that holds.
//
// Exports (stable):
//   KindContext                    what a predicate needs beyond the case (images, session start, peer names)
//   ownerText(raw)                 the owner's words with every wrapper removed ('' when none)
//   kindsOf(case, ctx)             the case's kinds, in KIND_NAMES order ('all' first)
//   KIND_PREDICATES                one predicate per kind name
//   isCardAnswer, isMachineRaw, isPhoneTurn, isFiller, words, turkishScore, englishScore
//
// A card answer (`[super answer] …`) is an OWNER turn, never `machine`, whatever a build's own
// classifier says (C2). No IO here.

import { promptOwnerText } from '../../../src/lib/agents/team-roster.js';
import { isAutomationFirePrompt } from '../../../src/lib/automations/fire-prompt.js';
import { SUPER_EVENT_PREFIXES } from '../../../src/lib/super/types.js';
import { KIND_NAMES, type Case, type KindName } from './schema.js';

export interface KindContext {
  /** The transcript's user line carried an image block. */
  images?: boolean;
  /** ISO time of the session's first line (for `long-session`); null when unknown. */
  sessionStartedAt?: string | null;
  /** Names of the vault's connected projects (a turn naming one is `peer`). */
  peerNames?: readonly string[];
}

export const CARD_ANSWER_PREFIX = '[super answer]';
/** The owner answered a card (the app writes it as his turn). */
export const isCardAnswer = (raw: string): boolean => raw.trimStart().startsWith(CARD_ANSWER_PREFIX);
/** His message is about a card passage (`[About card @card:<id>]` header). */
export const isAboutCard = (raw: string): boolean => /(^|\n\n)\[About card @card:/.test(raw);

/** The owner's words, wrappers removed. A card answer's note and option are his words (I1). */
export function ownerText(raw: string): string {
  if (raw.trimStart().startsWith(CARD_ANSWER_PREFIX)) {
    const m = /"answer"="((?:[^"\\]|\\.)*)"(?: notes: "((?:[^"\\]|\\.)*)")?/.exec(raw);
    const parts = m ? [m[1], m[2]].filter(Boolean).map((s) => { try { return JSON.parse(`"${s}"`) as string; } catch { return s!; } }) : [];
    return parts.join(' ').trim();
  }
  return (promptOwnerText(raw) ?? '').trim();
}

/** A turn no owner wrote: a task notification, an agent message, an automation fire, a Super event. */
export function isMachineRaw(raw: string): boolean {
  if (isCardAnswer(raw)) return false;
  if (isAutomationFirePrompt(raw)) return true;
  const t = raw.trimStart();
  if (SUPER_EVENT_PREFIXES.some((p) => t.startsWith(p))) return true;
  return promptOwnerText(raw) === null;
}

export const words = (s: string): string[] => s.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}+]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);

const TR_LETTERS = /[çğıöşüÇĞİÖŞÜ]/;
const TR_STOP = new Set(['ve', 'bir', 'bu', 'şu', 'su', 'da', 'de', 'mi', 'mı', 'mu', 'mü', 'ne', 'için', 'icin', 'ile', 'gibi', 'çok', 'cok', 'daha', 'ama', 'ben', 'sen', 'biz', 'bunu', 'şunu', 'sunu', 'neden', 'nasıl', 'nasil', 'yok', 'var', 'olsun', 'olarak', 'şimdi', 'simdi', 'hemen', 'tamam', 'evet', 'hayır', 'hayir', 'bak', 'yap', 'yapalım', 'yapalim', 'bunlar', 'hepsi', 'her', 'değil', 'degil', 'diye', 'kadar', 'sonra', 'önce', 'once', 'artık', 'artik', 'lütfen', 'lutfen', 'ki', 'en', 'mısın', 'misin', 'nerede', 'hangi', 'onu', 'bana', 'sana']);
const EN_STOP = new Set(['the', 'and', 'is', 'are', 'to', 'of', 'in', 'it', 'this', 'that', 'for', 'with', 'on', 'what', 'how', 'why', 'can', 'you', 'we', 'i', 'do', 'does', 'not', 'please', 'should', 'would', 'be', 'a', 'an', 'my', 'our', 'from', 'at', 'as', 'was', 'have', 'has', 'will', 'just', 'now', 'let', 'make', 'there']);

export const turkishScore = (ws: readonly string[]): number => ws.filter((w) => TR_STOP.has(w.toLowerCase())).length;
export const englishScore = (ws: readonly string[]): number => ws.filter((w) => EN_STOP.has(w.toLowerCase())).length;

const FILLERS = new Set(['ok', 'okay', 'okey', 'tamam', 'tamamdır', 'tamamdir', 'evet', 'yes', 'yep', 'thanks', 'thank you', 'teşekkürler', 'tesekkurler', 'sağol', 'sagol', 'sağ ol', 'devam', 'devam et', 'go', 'go on', 'continue', 'peki', 'olur', 'anladım', 'anladim', 'süper', 'super', 'harika', 'güzel', 'guzel', 'eyvallah', 'cool', 'nice', 'great', '👍', 'k', 'kk', 'tmm', 'tm', 'oldu', 'tamam devam', 'ok devam']);

/** His words are only an acknowledgement or a "go on". */
export function isFiller(text: string): boolean {
  const t = text.toLowerCase().replace(/[.!,…\s]+$/u, '').replace(/^[\s]+/, '').replace(/\s+/g, ' ');
  if (!t) return false;
  return FILLERS.has(t);
}

/** A phone number: 10 to 15 digits in one run of digits, spaces, dots, dashes and brackets (one line: a newline ends it). */
export const PHONE_RE = /\+?\d[\d \t().-]{7,}\d/;
export const phoneDigits = (s: string): string | null => {
  const m = PHONE_RE.exec(s);
  if (!m) return null;
  const d = m[0].replace(/\D/g, '');
  return d.length >= 10 && d.length <= 15 ? d : null;
};
/** C2 `entity`: the turn's subject is the entity when at most this many other words come with it. */
export const ENTITY_OTHER_WORDS_MAX = 6;
/**
 * THE phone-subject predicate (the `entity` kind and Doc's number case both use it): his words carry a
 * phone number and at most six other words, e.g. a number and "kontrol eder misin".
 */
export function isPhoneTurn(text: string): boolean {
  if (!phoneDigits(text)) return false;
  return words(text.replace(PHONE_RE, ' ')).length <= ENTITY_OTHER_WORDS_MAX;
}

function isEntity(text: string): boolean {
  if (isPhoneTurn(text)) return true;
  const ws = words(text);
  if (ws.length === 0 || ws.length > ENTITY_OTHER_WORDS_MAX + 1) return false;
  const cap = (w: string): boolean => /^\p{Lu}[\p{Ll}'’-]+$/u.test(w);
  // A bare name: a capitalised word that is not merely the sentence's first word, or the whole turn is names.
  return ws.slice(1).some(cap) || ws.every(cap);
}

const hoursBetween = (a: string, b: string): number => (Date.parse(b) - Date.parse(a)) / 3_600_000;

export type Predicate = (c: Omit<Case, 'sha' | 'kinds'>, ctx: KindContext, own: string) => boolean;

export const KIND_PREDICATES: Readonly<Record<KindName, Predicate>> = Object.freeze({
  all: () => true,
  agenda: (c) => /(^|\n\n)\[About agenda line /.test(c.raw),
  quote: (c) => /(^|\n\n)\[Reply to message /.test(c.raw),
  card: (c) => isCardAnswer(c.raw) || isAboutCard(c.raw),
  'task-ref': (c) => /(^|\n\n)\[About task /.test(c.raw),
  picture: (c, x) => x.images === true || /\[Image #\d+\]/.test(c.raw),
  voice: (c) => /<voice-take\b/.test(c.raw),
  telegram: (c) => /<owner-msg\b[^>\n]*\bvia="telegram"/.test(c.raw),
  short: (c, _x, own) => c.surface !== 'machine' && words(own).length <= 3,
  entity: (c, _x, own) => c.surface !== 'machine' && isEntity(own),
  skill: (c) => c.expect.skills.length > 0,
  rule: (c) => c.expect.rules.length > 0,
  'long-session': (c, x) => c.turnIndex >= 30 || (x.sessionStartedAt ? hoursBetween(x.sessionStartedAt, c.at) > 24 : false),
  peer: (c, x, own) => c.expect.files.some((f) => f.vault !== c.vault)
    || (x.peerNames ?? []).some((n) => n.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(own)),
  tr: (c, _x, own) => { const ws = words(own); return c.surface !== 'machine' && (TR_LETTERS.test(own) || (turkishScore(ws) > 0 && turkishScore(ws) >= englishScore(ws))); },
  'tr-ascii': (c, _x, own) => { const ws = words(own); return c.surface !== 'machine' && !TR_LETTERS.test(own) && ws.length >= 4 && turkishScore(ws) > 0 && turkishScore(ws) > englishScore(ws); },
  en: (c, _x, own) => { const ws = words(own); return c.surface !== 'machine' && !TR_LETTERS.test(own) && englishScore(ws) > 0 && englishScore(ws) > turkishScore(ws); },
  silence: (c) => c.expect.silence,
  machine: (c) => c.surface === 'machine',
  'agent-search': (c) => c.evidence.some((e) => e.kind === 'agent-search'),
  owner: (c) => c.surface === 'owner',
  super: (c) => c.surface === 'super',
  member: (c) => c.surface === 'member',
  child: (c) => c.surface === 'child',
  dispatch: (c) => c.surface === 'dispatch',
  claude: (c) => c.host === 'claude',
  codex: (c) => c.host === 'codex',
});

/** Every kind that holds for the case, in KIND_NAMES order. */
export function kindsOf(c: Omit<Case, 'sha' | 'kinds'> & { kinds?: unknown }, ctx: KindContext = {}): KindName[] {
  const own = c.surface === 'machine' ? '' : ownerText(c.raw);
  return KIND_NAMES.filter((k) => KIND_PREDICATES[k](c, ctx, own));
}
