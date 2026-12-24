/**
 * The OWNER's language for the fixed words he reads: Turkish, English, or not known. The one place
 * that picks it, for the hub, the rooms and the routine runner (another process) alike.
 *
 * Synchronous on purpose: a tap's record is spent at once, so no `await` may stand between the
 * press and its claim. In order: his language rule, this Super's memory (the running server, set
 * by inbox.ts), its record on disk; a member's Super he never wrote to takes main's.
 */
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RoomLang } from '../telegram/room-lines.js';
import { ownerLanguageRule } from './owner-language-rule.js';
import type { OwnerLanguage } from './owner-language.js';
import { bindingVerdict, isForeignVerdict } from './record-binding.js';
import { superRecordPath } from './store.js';
import type { SuperId } from './types.js';

/** The Super a line speaks for: the project's main one, or a member's own. */
export interface SuperAt { root: string; id: SuperId }

let live: ((root: string, id: SuperId) => OwnerLanguage | null) | null = null;
/** inbox.ts: what this process already knows, ahead of the record's write. */
export function setLiveOwnerLanguage(fn: typeof live): void { live = fn; }

const moved = new Set<() => void>();
/** Told when a Super learns a new language of his, so what was set in the old one (a bot's
 *  profile and command menu) is set again. Returns the unsubscribe. */
export function onOwnerLanguageMoved(fn: () => void): () => void {
  moved.add(fn);
  return () => { moved.delete(fn); };
}
/** inbox.ts, once the new language can be read. */
export function ownerLanguageMoved(): void {
  for (const fn of moved) fn();
}

const MAX_RECORD_BYTES = 16n * 1024n * 1024n;
const read = new Map<string, { stamp: string; lang: OwnerLanguage | null }>();

/** The record's own word, read again only when the file changed. A link, a file outside the vault
 *  or another Mac's record tells nothing. */
function recorded(root: string, id: SuperId): OwnerLanguage | null {
  const path = superRecordPath(root, id);
  try {
    const st = lstatSync(path, { bigint: true });
    if (!st.isFile() || st.size > MAX_RECORD_BYTES) return null;
    const under = dirname(superRecordPath('', id));
    if (realpathSync(dirname(path)) !== join(realpathSync(root), under)) return null;
    const stamp = `${st.ino}:${st.size}:${st.mtimeNs}`;
    const hit = read.get(path);
    if (hit?.stamp === stamp) return hit.lang;
    const text = readFileSync(path, 'utf-8');
    const raw = JSON.parse(text) as { ownerLanguage?: unknown };
    const said = raw?.ownerLanguage;
    const lang = (said === 'Turkish' || said === 'English') && !isForeignVerdict(bindingVerdict(raw, text, root, path)) ? said : null;
    read.set(path, { stamp, lang });
    return lang;
  } catch { return null; }
}

/** His language as this Super knows it, or null. Read only: no Super is born for it. With no
 *  project at hand his own language rule still speaks (it is his, not a project's). */
export function knownOwnerLang(b: SuperAt | null): RoomLang | null {
  let lang = ownerLanguageRule(b?.root ?? null);
  if (b) for (const id of b.id === 'main' ? [b.id] : [b.id, 'main' as const]) lang ??= live?.(b.root, id) ?? recorded(b.root, id);
  return lang ? (lang === 'Turkish' ? 'tr' : 'en') : null;
}

/** The same, English when nothing is known. */
export function ownerLangOf(b: SuperAt | null): RoomLang {
  return knownOwnerLang(b) ?? 'en';
}

/** His language where no single Super answers for a line (a Mac notice, a bot whose project is
 *  gone): the first of these that knows it, else his own rule, else English. */
export function anyOwnerLang(places: Iterable<SuperAt | null>): RoomLang {
  for (const at of places) { const lang = knownOwnerLang(at); if (lang) return lang; }
  return ownerLangOf(null);
}
