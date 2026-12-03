/**
 * The room carrier seam (slack-izin-profili C1, D6): what the room runner needs of ONE room
 * (a Telegram group, a Slack channel), and the registry that finds a request's room.
 *
 * Every carrier rides ONE bound Telegram binding (D2): its owner cards, his private replies and the
 * way into that agent's Super go through that `ActiveBinding`, so `deliver`/`injectText` stay as
 * they are. A carrier adds only the room side: what the room reads (`say`, `line`, `typing`, a
 * file, a voice note), whether the room is live, its title, and who its owner is.
 */
import type { RoomKey, RoomFile, RoomRequest } from '../../lib/telegram/config.js';
import { readRoom } from '../../lib/telegram/config.js';
import type { UploadFile } from '../../lib/telegram/transport.js';
import type { ActiveBinding } from '../telegram/hub.js';

export type CarrierKind = 'telegram' | 'slack';

export interface RoomCarrier {
  readonly kind: CarrierKind;
  /** The room's key under the binding's `rooms/` folder. */
  readonly key: RoomKey;
  /** The Telegram binding the room rides (D2). */
  readonly ab: ActiveBinding;
  /** The room's title as its owner sees it ("Ürün ekibi", "#growth"); null once it is gone. */
  title(): string | null;
  /** The room still answers: permitted, its binding live (Slack: switch on, channel ticked). */
  live(): boolean;
  /** The owner's own identity on this carrier (Telegram: the bound user id; Slack: the paired user). */
  isOwner(personId: string): boolean;
  /** Plain text into the room (the carrier escapes it), in `thread` where the carrier has threads. */
  say(text: string, thread?: string): Promise<boolean>;
  /** A fixed line into the room. */
  line(text: string, thread?: string): Promise<boolean>;
  /** The room sees the bot working. */
  typing(action?: 'typing' | 'record_voice'): void;
  /** A file or picture into the room; false when it did not land. Never called when `files` is false. */
  file(f: { file: UploadFile; photo: boolean }, thread?: string): Promise<boolean>;
  /** A voice note into the room; false when it did not land. Never called when `voices` is false. */
  voice(v: { caption: string; ogg: Buffer; seconds: number }, thread?: string): Promise<boolean>;
  /** The carrier sends files and voice notes (Telegram yes, Slack v1 no). */
  readonly files: boolean;
  readonly voices: boolean;
}

/** "(Telegram)" / "(Slack)" as a card names the room's carrier. */
export function carrierName(kind: CarrierKind): string {
  return kind === 'slack' ? 'Slack' : 'Telegram';
}

/** A source of live carriers (the Telegram hub's groups, the Slack hub's ticked channels). */
export type CarrierSource = () => Iterable<RoomCarrier>;

/**
 * Every room carrier of the server, by its binding and room key. `findRequest` is how
 * `super room say` and an Onayla press find their room, whatever carrier it is (never by reading a
 * card's chat id as a Telegram number).
 */
export class RoomRegistry {
  private sources: CarrierSource[] = [];

  addSource(source: CarrierSource): () => void {
    this.sources.push(source);
    return () => { this.sources = this.sources.filter((s) => s !== source); };
  }

  *all(): Iterable<RoomCarrier> {
    for (const s of this.sources) {
      try { yield* s(); } catch { /* a source that cannot list now has no rooms */ }
    }
  }

  find(botKey: string, key: RoomKey): RoomCarrier | null {
    for (const c of this.all()) if (c.ab.key === botKey && c.key === key) return c;
    return null;
  }

  /** The room a request lives in, by id: its carrier, its record and the request itself. */
  findRequest(requestId: string, home: string): { carrier: RoomCarrier; room: RoomFile; req: RoomRequest } | null {
    for (const c of this.all()) {
      const room = readRoom(c.ab.scope, c.ab.target, c.key, home);
      const req = room.requests.find((q) => q.id === requestId);
      if (req) return { carrier: c, room, req };
    }
    return null;
  }
}
