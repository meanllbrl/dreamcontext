/**
 * The room carrier seam (slack-izin-profili C1, slack-uye-botlari C2): what the room runner needs of
 * ONE room (a Telegram group, a Slack channel), and the registry that finds a request's room.
 *
 * Every carrier names its AGENT through an {@link AgentLink}: the agent's project, its Super and
 * session, how its owner is told, where a card's Telegram copy goes, and the one way a turn reaches
 * its Super. A Telegram group's link is its bot's `ActiveBinding` (an adapter calling the hub's own
 * methods byte for byte); a Slack channel's link belongs to the Slack hub and needs no Telegram bot
 * (its card copies ride the agent's bot, else the Super's, else none: the Mac card alone). A carrier
 * adds only the room side: what the room reads (`say`, `line`, `typing`, a file, a voice note),
 * whether the room is live, its title, and who its owner is.
 */
import type { RoomKey, RoomFile, RoomRequest } from '../../lib/telegram/config.js';
import { readRoom } from '../../lib/telegram/config.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import type { NoticeKind } from '../../lib/telegram/system-lines.js';
import type { UploadFile } from '../../lib/telegram/transport.js';
import type { SlackSent } from '../../lib/slack/web.js';
import type { ActiveBinding, BoundSuper } from '../telegram/hub.js';

/**
 * One channel a one-time post goes to (`super room post`, `SlackHubs.postPlace`): the agent's own app
 * and that channel, already checked. `text` and `file` say what Slack answered; `find` looks in the
 * channel for a part Slack never answered (`null` = not there, `undefined` = cannot be told).
 */
export interface SlackPostPlace {
  readonly key: string;
  readonly title: string;
  readonly room: RoomCarrier;
  text(text: string, from: number): Promise<SlackSent>;
  file(file: UploadFile): Promise<{ ok: true } | { ok: false; unknown: boolean; why: string }>;
  find(what: { text: string } | { file: string }, since: number): Promise<string | null | undefined>;
  link(ts: string): Promise<string | null>;
  /** The refusal a Slack error code means, with its one step; null for any other code. */
  refused(error: string): { error: string; message: string } | null;
}

/**
 * What a fixed line to the owner is about. A carrier with no private chat (Slack) shows its own
 * banner by it: "somebody is waiting" only when a card waits, nothing for what needs nothing of him.
 */
export type NoticeAbout = 'waiting' | 'quiet' | 'part' | 'lost' | 'tamper';

/**
 * The agent a room belongs to (slack-uye-botlari C2). Everything the runner asks of "the bot" for
 * the room side goes here; Telegram-only steps (a voice to hear, a media to save, the presser check)
 * keep using the Telegram binding the press or message came through.
 */
export interface AgentLink {
  /** Unique per agent and carrier family: a Telegram binding's key, or `slack:<scope>:<target>`. */
  readonly key: string;
  readonly scope: string;
  readonly target: string;
  readonly projectName: string | undefined;
  /** The project the agent talks in (`_dream_context` root), or null. */
  root(): string | null;
  /** The Super the agent's turns go to. */
  superRef(): BoundSuper | null;
  /** That Super's session (born on first use for a member), or null. */
  session(): Promise<string | null>;
  /** The owner's first name as a room hears it ("Mehmet onayladı"). */
  ownerName(): Promise<string>;
  /** A fixed line to the owner (Telegram private chat, or the Mac notice line). Fixed text only. */
  notice(kind: NoticeKind, text: string, about: NoticeAbout): Promise<void>;
  noticeOnce(kind: NoticeKind, text: string, about: NoticeAbout): Promise<boolean>;
  /** The Telegram binding a card's copy rides, or null (the Mac card only). */
  copyTarget(): ActiveBinding | null;
  /** A card for the owner was opened (Slack: the Mac banner; Telegram has its copy instead). */
  cardOpened?(): void;
  /** A file to the owner privately; false where there is no private chat. */
  sendPrivateFile(file: UploadFile, photo: boolean): Promise<boolean>;
  /** The owner's private copy of what a room got (HTML); dropped where there is no private chat. */
  echo(html: string): Promise<void>;
  /**
   * THE one way a room turn reaches the agent's Super (`deliverRoomTurn`): `hold` = his own message,
   * which may wait for a closed Super. `own` = his own words (an own request only): they count as
   * his word there, as in his private chat (the owner-words ledger). `member` = a person's request:
   * no window is opened and nothing is said here; `still` is asked right before the text goes, after
   * any wait for a closed Super (izin-genis SG6). False = it did not reach it.
   */
  deliver(session: string, text: string, requestId: string, hold: { arrivedAt: number } | null, own?: string, member?: { still: () => boolean }): Promise<boolean>;
  /** Runs `fn` after every earlier link of this agent's chain (one order per agent). */
  enqueue(fn: () => Promise<void>): Promise<void>;
  /** The agent may still act (Telegram: not disabled). */
  usable(): boolean;
}

export type CarrierKind = 'telegram' | 'slack';

/** What a file into a room came to; `why` only when it did not land and the carrier knows. */
export type RoomFileSent = { ok: true } | { ok: false; why?: string };

/** A file of the room read onto the Mac by its id (`super room file`), or why not in plain words. */
export type RoomFileGot = { ok: true; name: string; path: string; heard?: string } | { ok: false; error: string; message: string };

export interface RoomCarrier {
  readonly kind: CarrierKind;
  /** The room's key under the binding's `rooms/` folder. */
  readonly key: RoomKey;
  /** The agent the room belongs to. */
  readonly agent: AgentLink;
  /** A Telegram group's own binding (its media, its voice notes); absent on Slack. */
  readonly ab?: ActiveBinding;
  /** The room's title as its owner sees it ("Ürün ekibi", "#growth"); null once it is gone. */
  title(): string | null;
  /** The room still answers: permitted, its binding live (Slack: switch on, channel ticked). */
  live(): boolean;
  /** The owner's own identity on this carrier (Telegram: the bound user id; Slack: the paired user). */
  isOwner(personId: string): boolean;
  /** The person belongs to the agent's own workspace (Slack). Absent: the carrier has none. */
  ownTeam?(personId: string): boolean;
  /** Slack's own word on a person: when it said they are a full member of the workspace their id
   *  names, or false; undefined when it could not say. Absent: the carrier has no members. */
  memberOf?(personId: string): Promise<number | false | undefined>;
  /** Plain text into the room (the carrier escapes it), in `thread` where the carrier has threads. */
  say(text: string, thread?: string): Promise<boolean>;
  /** A fixed line into the room. */
  line(text: string, thread?: string): Promise<boolean>;
  /** The working reaction on a room message by its id (Telegram `message_id`, Slack `ts`); false
   *  when it did not land, and the caller says it in words instead. */
  react(msgId: string): Promise<boolean>;
  /** The room sees the bot working. */
  typing(action?: 'typing' | 'record_voice'): void;
  /** A file or picture into the room: `ok` false when it did not land, with the reason the owner's
   *  `room say` reads (`why`, plain words, never a token). `lang`: what a line about it is written in. Never called when `files` is false. */
  file(f: { file: UploadFile; photo: boolean }, thread?: string, lang?: RoomLang | null): Promise<RoomFileSent>;
  /** A voice note into the room; false when it did not land. Never called when `voices` is false. */
  voice(v: { caption: string; ogg: Buffer; seconds: number }, thread?: string, lang?: RoomLang | null): Promise<boolean>;
  /** A file of this room by its id, read with the agent's own connection (Slack). `asked`: the
   *  request it is for: the owner's own or somebody's, its thread, the files its message carried.
   *  Absent where a file always comes with its message (Telegram). */
  fetchFile?(id: string, asked: { own: boolean; thread?: string; known: readonly string[]; lang: RoomLang | null }): Promise<RoomFileGot>;
  /** The carrier sends files and voice notes (Telegram: a voice note; Slack: an audio file). */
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

  /** A room by its agent's key and room key. */
  find(botKey: string, key: RoomKey): RoomCarrier | null {
    for (const c of this.all()) if (c.agent.key === botKey && c.key === key) return c;
    return null;
  }

  /** The room a request lives in, by id: its carrier, its record and the request itself. */
  findRequest(requestId: string, home: string): { carrier: RoomCarrier; room: RoomFile; req: RoomRequest } | null {
    for (const c of this.all()) {
      const room = readRoom(c.agent.scope, c.agent.target, c.key, home);
      const req = room.requests.find((q) => q.id === requestId);
      if (req) return { carrier: c, room, req };
    }
    return null;
  }
}
