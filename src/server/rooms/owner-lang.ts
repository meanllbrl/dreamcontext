/**
 * The OWNER's language for the fixed words he reads about a room: his access, draft and request
 * cards, the line after a tap, a group's notices. The one place that picks it, for Telegram and
 * Slack alike. (What a room hears follows the message it answers: `ROOM_SAYS`, room-lines.ts.)
 */
import { superLanguageOf } from '../../lib/super/inbox.js';
import { readSuperState } from '../../lib/super/store.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import type { BoundSuper } from '../telegram/hub.js';

/** His language as the agent's Super knows it, or null. Read only: no Super is born for it. A
 *  member's own Super he never wrote to takes main's, also when main was not read yet. */
export async function knownOwnerLang(b: BoundSuper | null): Promise<RoomLang | null> {
  if (!b) return null;
  for (const id of b.id === 'main' ? [b.id] : [b.id, 'main' as const]) {
    const state = await readSuperState(b.root, id).catch(() => null);
    const lang = state && superLanguageOf(b.root, id, state);
    if (lang) return lang === 'Turkish' ? 'tr' : 'en';
  }
  return null;
}

/** The same, English when nothing is known. */
export async function ownerLangOf(b: BoundSuper | null): Promise<RoomLang> {
  return (await knownOwnerLang(b)) ?? 'en';
}
