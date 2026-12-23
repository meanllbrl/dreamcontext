/**
 * The OWNER's language for the fixed words he reads on Telegram and Slack: his cards, buttons,
 * notices, the line after a tap. Picked in one place (`lib/super/owner-lang.ts`); here, for a bot.
 * (What a room hears follows the message it answers: `ROOM_SAYS`, room-lines.ts.)
 */
import { ownerLangOf } from '../../lib/super/owner-lang.js';
import { superIdOfMember } from '../../lib/super/store.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import type { ActiveBinding } from '../telegram/hub.js';

export { anyOwnerLang, knownOwnerLang, ownerLangOf } from '../../lib/super/owner-lang.js';

/** The language of everything this bot tells its owner: the Super it talks to knows it. The hub
 *  sets `lang` (it also finds a global member's project); a binding made without it reads its own
 *  project. */
export function langOf(ab: Pick<ActiveBinding, 'target' | 'contextRoot' | 'lang'>): RoomLang {
  if (ab.lang) return ab.lang();
  return ownerLangOf(ab.contextRoot ? { root: ab.contextRoot, id: ab.target === 'super' ? 'main' : superIdOfMember(ab.target) } : null);
}
