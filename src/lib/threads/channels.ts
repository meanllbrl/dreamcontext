import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isSafeAutomationSlug } from '../agents/slot.js';

/**
 * Threads channels (plan threads C9): `~/.dreamcontext/threads/channels.json`, the owner's
 * channels on this Mac. Written ONLY by `writeChannel`, behind the owner-proven
 * `POST /api/threads/channels`, the project's main Super (`thread-channel`) and the owner's own
 * terminal (`threads channel`); every other agent only reads (`activeChannels`, `resolvePostChannel`).
 *
 *  - `id` is the slug of the FIRST name and never changes (a rename keeps it), so a post's
 *    `channel` keeps pointing at its channel.
 *  - a name is one line of at most 40 characters with no control characters, unique ignoring case;
 *    a purpose one line of at most 120.
 *  - there is no delete and no cap; archiving keeps the record (its posts stay in All and under
 *    Archived) and stops new posts landing there.
 *  - nothing is seeded.
 *  - `member` (optional) is the one AI Team member the channel belongs to, by project and slug. His
 *    message there with no `@` goes to it, and its own posts land there. A member since removed stays
 *    written here: whether it is still there is asked when the channel is shown or written to. A
 *    malformed one costs the field, never the channel, and an older version just does not read it.
 */

/** The AI Team member a channel belongs to. */
export interface ChannelMember {
  /** The registered project (vault) name. */
  project: string;
  slug: string;
}

export interface Channel {
  id: string;
  name: string;
  purpose: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  member?: ChannelMember;
}

export type ChannelOp = 'create' | 'rename' | 'purpose' | 'archive' | 'unarchive' | 'member';
export const CHANNEL_OPS: readonly ChannelOp[] = ['create', 'rename', 'purpose', 'archive', 'unarchive', 'member'];

export interface ChannelArgs {
  id?: unknown;
  name?: unknown;
  purpose?: unknown;
  /** `create` and `member`: whose channel it is, `{project, slug}`; null clears it. That the member
   *  exists is the caller's check (`handoff.ts` `checkChannelMember`). */
  member?: unknown;
  /** Tests only. */
  now?: Date;
}

export type ChannelErrorCode = 'channel_exists' | 'invalid' | 'not_found';

/** A refused channel write. The route maps `code`: channel_exists → 409, invalid → 400, not_found → 404. */
export class ChannelError extends Error {
  readonly code: ChannelErrorCode;
  constructor(code: ChannelErrorCode, message: string) {
    super(message);
    this.name = 'ChannelError';
    this.code = code;
  }
}

export const CHANNEL_NAME_MAX = 40;
export const CHANNEL_PURPOSE_MAX = 120;
const ID_MAX = 40;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export function channelsPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'threads', 'channels.json');
}

function isChannel(v: unknown): v is Channel {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const c = v as Record<string, unknown>;
  return typeof c.id === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(c.id)
    && typeof c.name === 'string' && c.name.length > 0 && c.name.length <= CHANNEL_NAME_MAX && !CONTROL.test(c.name)
    && typeof c.purpose === 'string' && c.purpose.length <= CHANNEL_PURPOSE_MAX && !CONTROL.test(c.purpose)
    && typeof c.archived === 'boolean'
    && typeof c.createdAt === 'string' && typeof c.updatedAt === 'string';
}

/** `{project, slug}` as stored, or null when it does not have that shape. */
export function channelMemberOf(v: unknown): ChannelMember | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { project, slug } = v as Record<string, unknown>;
  if (typeof project !== 'string' || !project.trim() || project.length > 200 || CONTROL.test(project)) return null;
  if (typeof slug !== 'string' || !isSafeAutomationSlug(slug)) return null;
  return { project, slug };
}

/** Every channel, archived included, in creation order. Never throws: a missing, linked or
 *  corrupt file reads as no channels (posts then show in All only, which loses nothing). */
export function listChannels(home: string = homedir()): Channel[] {
  const path = channelsPath(home);
  try {
    if (!existsSync(path) || !lstatSync(path).isFile()) return [];
    const raw: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    const list = Array.isArray(raw) ? raw : Array.isArray((raw as { channels?: unknown })?.channels) ? (raw as { channels: unknown[] }).channels : [];
    const seen = new Set<string>();
    const out: Channel[] = [];
    for (const c of list) {
      if (!isChannel(c) || seen.has(c.id)) continue;
      seen.add(c.id);
      const member = channelMemberOf(c.member);
      out.push({ id: c.id, name: c.name, purpose: c.purpose, archived: c.archived, createdAt: c.createdAt, updatedAt: c.updatedAt, ...(member ? { member } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

/** The channels agents may post into: not archived, in creation order. */
export function activeChannels(home: string = homedir()): Channel[] {
  return listChannels(home).filter((c) => !c.archived);
}

/** One channel by id, archived or not; null when unknown. */
export function channelById(id: string, home: string = homedir()): Channel | null {
  if (typeof id !== 'string') return null;
  return listChannels(home).find((c) => c.id === id) ?? null;
}

/** The channel a member's post lands in when it names none: the first active one that is its own. */
export function ownChannelOf(project: string, slug: string, home: string = homedir()): Channel | null {
  return activeChannels(home).find((c) => c.member?.project === project && c.member.slug === slug) ?? null;
}

/** A name's id: lower-case ASCII words joined by `-`. Letters outside ASCII fold to their base
 *  letter where they have one (Turkish ı/ş/ğ… included); a name with none yields `channel`. */
export function channelSlug(name: string): string {
  const folded = name
    .replace(/ı/g, 'i').replace(/İ/g, 'i')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, ID_MAX)
    .replace(/-+$/g, '');
  return folded || 'channel';
}

function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') throw new ChannelError('invalid', 'A channel needs a name.');
  if (CONTROL.test(raw)) throw new ChannelError('invalid', 'A channel name is one line with no control characters.');
  const name = raw.replace(/\s+/g, ' ').trim();
  if (!name) throw new ChannelError('invalid', 'A channel needs a name.');
  if (name.length > CHANNEL_NAME_MAX) throw new ChannelError('invalid', `A channel name is at most ${CHANNEL_NAME_MAX} characters.`);
  return name;
}

function cleanPurpose(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new ChannelError('invalid', 'A channel purpose is one line of text.');
  if (CONTROL.test(raw)) throw new ChannelError('invalid', 'A channel purpose is one line with no control characters.');
  const purpose = raw.replace(/\s+/g, ' ').trim();
  if (purpose.length > CHANNEL_PURPOSE_MAX) throw new ChannelError('invalid', `A channel purpose is at most ${CHANNEL_PURPOSE_MAX} characters.`);
  return purpose;
}

function cleanMember(raw: unknown): ChannelMember | null {
  if (raw === undefined || raw === null) return null;
  const member = channelMemberOf(raw);
  if (!member) throw new ChannelError('invalid', 'A channel\'s member is {project, slug}.');
  return member;
}

function save(home: string, list: Channel[]): void {
  const path = channelsPath(home);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && !lstatSync(path).isFile()) throw new ChannelError('invalid', 'The channels file is not a regular file.');
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tmp, path);
}

function nameTaken(list: Channel[], name: string, exceptId?: string): boolean {
  const key = name.toLocaleLowerCase();
  return list.some((c) => c.id !== exceptId && c.name.toLocaleLowerCase() === key);
}

/**
 * The one channel writer (its callers are named at the top of this file). Returns the channel as written. Throws a
 * {@link ChannelError}: `channel_exists` (a name taken ignoring case), `invalid` (a bad name,
 * purpose, op or id), `not_found` (no channel with that id).
 */
export function writeChannel(op: ChannelOp, args: ChannelArgs, home: string = homedir()): Channel {
  const list = listChannels(home);
  const at = (args.now ?? new Date()).toISOString();
  if (op === 'create') {
    const name = cleanName(args.name);
    const purpose = cleanPurpose(args.purpose);
    const member = cleanMember(args.member);
    if (nameTaken(list, name)) throw new ChannelError('channel_exists', `A channel named "${name}" already exists.`);
    const base = channelSlug(name);
    let id = base;
    for (let n = 2; list.some((c) => c.id === id); n++) id = `${base.slice(0, ID_MAX - String(n).length - 1)}-${n}`;
    const channel: Channel = { id, name, purpose, archived: false, createdAt: at, updatedAt: at, ...(member ? { member } : {}) };
    save(home, [...list, channel]);
    return channel;
  }
  if (!CHANNEL_OPS.includes(op)) throw new ChannelError('invalid', `op is one of ${CHANNEL_OPS.join(', ')}.`);
  if (typeof args.id !== 'string' || !args.id) throw new ChannelError('invalid', 'Name the channel by its id.');
  const idx = list.findIndex((c) => c.id === args.id);
  if (idx < 0) throw new ChannelError('not_found', `No channel "${args.id}".`);
  const cur = list[idx];
  let next: Channel;
  if (op === 'rename') {
    const name = cleanName(args.name);
    if (nameTaken(list, name, cur.id)) throw new ChannelError('channel_exists', `A channel named "${name}" already exists.`);
    next = { ...cur, name, updatedAt: at };
  } else if (op === 'purpose') {
    next = { ...cur, purpose: cleanPurpose(args.purpose), updatedAt: at };
  } else if (op === 'member') {
    const { member: _was, ...rest } = cur;
    const member = cleanMember(args.member);
    next = { ...rest, updatedAt: at, ...(member ? { member } : {}) };
  } else {
    next = { ...cur, archived: op === 'archive', updatedAt: at };
  }
  const out = [...list];
  out[idx] = next;
  save(home, out);
  return next;
}

/** The active channel list as one line: `engineering (Engineering: releases and builds), design`. */
export function channelListLine(home: string = homedir()): string {
  const active = activeChannels(home);
  if (active.length === 0) return 'none yet';
  return active.map((c) => (c.purpose ? `${c.id} (${c.name}: ${c.purpose})` : `${c.id} (${c.name})`)).join(', ');
}

/**
 * Where a writer's `--channel <id>` lands (C9, Decision 4): an ACTIVE channel's id, or none (All
 * only) with the one-line notice. A wrong or archived channel never refuses a post.
 */
export function resolvePostChannel(id: string | null | undefined, home: string = homedir()): { channel: string | null; notice?: string } {
  const asked = typeof id === 'string' ? id.replace(/[\u0000-\u001f\u007f]+/g, '').trim().slice(0, 80) : '';
  if (!asked) return { channel: null };
  const hit = activeChannels(home).find((c) => c.id === asked);
  if (hit) return { channel: hit.id };
  return { channel: null, notice: `No active channel "${asked}"; posted to All. Channels: ${channelListLine(home)}` };
}
