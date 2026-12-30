/**
 * The phone's view of a handed-over Super Agent (task hands-free-de-super-agent-aciksa…): a
 * MIRROR socket on the live super child, never its holder.
 *
 * The desktop window holds the super chat's socket because it is the bridge: `delegate` and
 * `answer` travel down that socket as `super_command` and the window runs them (window-control.ts).
 * A phone that ADOPTED the socket would take the bridge with it, and every delegation would answer
 * `no_window`. So the phone joins beside the holder:
 *
 *   • OUT: every stdout line but the CLI's `control_request` prompts (a permission or question the
 *     super agent itself waits on is answered on the Mac, never by a tunnel socket), the inbox's
 *     `super_event` chips, and the owner's words typed on another surface (`owner_echo`). Never a
 *     `super_command`, `window_command` or `super_state`: the window's channel is not fanned out.
 *   • IN: a `user` text frame (the owner chatting) and his two Stops: `interrupt` (the running
 *     turn) and `stopTask` (one background command), which only ever end work (2026-12-24, both
 *     buttons stood on the phone and did nothing). An answer, a model, mode or effort switch, a
 *     rewind, any `*_command_result`, and a slash command (`/effort`, `/model`… ride the text path
 *     into the CLI) are dropped here, so the phone can talk to the Super Agent and stop it, and
 *     never steer what it may do. Its text joins the SAME path the desktop's does, so the inbox's hold
 *     (D8) orders both surfaces' messages as one queue.
 *   • LIFETIME: one mirror per device (a reconnect replaces the half-open socket it left behind),
 *     pinged like the holder (a socket that misses a pong is terminated), at most
 *     {@link MAX_MIRRORS} devices; closed when the child drains, respawns or ends.
 *
 * Trust is per socket (`[[pattern-a-tunnel-makes-every]]`): a mirror is added only for a socket
 * the phone listener accepted, carries that socket's device, and is closed the moment that device
 * is no longer signed in or Mac mode returns.
 */

import { getAgent } from '../agents/store.js';
import { appPongFrame } from '../handsfree/mac/contract.js';
import { lateRound } from '../handsfree/mac/late-round.js';
import { plainSay, repeatedSay } from '../handsfree/mac/said.js';
import { getAutomation } from '../automations/store.js';
import { OWNER_WAIT_KINDS } from './owner-wait.js';
import { cleanPadRefs } from './pad.js';
import type { WhereAt, WhereTarget } from './where.js';
import { shownQuestion } from './question-text.js';
import { MAX_DIGEST_PAD_REFS } from './types.js';
import { ownerBrief } from './owner-brief.js';
import { runningWork, type RunningRow, type RunningSource } from './running-work.js';

/** The socket surface a mirror needs (the `ws` package's WebSocket satisfies it). */
export interface MirrorSocket {
  readonly readyState: number;
  readonly OPEN: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping?(): void;
  terminate?(): void;
  on(event: 'message', fn: (raw: Buffer | string) => void): unknown;
  on(event: 'close' | 'error' | 'pong', fn: () => void): unknown;
}

/** Closed: the device behind the mirror signed out. (Mac mode's Return closes mirrors 4411, mode ended.) */
export const MIRROR_CLOSE_REVOKED = 4401;
/** Closed: the super child this mirror watched ended (a respawn, a take-back). The client
 *  reconnects and lands on the successor, or is refused once the mode is off. */
export const MIRROR_CLOSE_ENDED = 4410;
/** A phone message longer than this is not chat: dropped. */
export const MIRROR_MAX_TEXT = 100_000;
/** At most this many phone mirrors (devices) on one super child. */
export const MAX_MIRRORS = 4;
/** Closed: the same device joined again; its newer socket is the mirror now. */
export const MIRROR_CLOSE_REPLACED = 4409;
/** How often a mirror is pinged; one missed pong and it is terminated. */
export const MIRROR_PING_MS = 25_000;

export interface MirrorOpts<D> {
  /** Is this device still signed in? Asked on every frame the mirror sends up. */
  valid: (device: D) => boolean;
  /** The owner's text from the phone, handed to the chat's own owner path (a raw `user` frame),
   *  or one of his Stops ({@link mirrorStopFrame}). Unused by a read-only set. */
  onOwnerFrame?: (raw: string) => void;
  /** WATCH-ONLY (a Super Agent child on a remote screen, hands-free sekmeler D6): no inbound
   *  handler is attached at all, so no text, answer or permission response from the socket
   *  reaches the child. Its questions reach the owner through the Super's escalation. */
  readOnly?: boolean;
  /** The socket holding the child right now (the desktop window), or null while detached. */
  holder: () => MirrorSocket | null;
  /** Which device a mirror belongs to (one mirror per device). */
  key: (device: D) => string;
  /** Which page load a socket came from. A page picks between its own two sockets itself. */
  page?: (ws: MirrorSocket) => string | undefined;
  /** Ping interval (tests shorten it). */
  pingMs?: number;
}

interface Mirror<D> { ws: MirrorSocket; device: D; waiting: boolean }

/** The one frame a mirror may send up, read: its text, and, when the phone's Composer marked it as
 *  a draft he typed (`typed: true`), his own words (`own`, learning loop C3) under the same cap.
 *  Null for anything else. */
export function mirrorOwnerFrame(raw: Buffer | string): { text: string; own?: string; sayId?: string; again?: true } | null {
  const str = typeof raw === 'string' ? raw : raw.toString('utf-8');
  // Room for the text and its `own` beside it, each under MIRROR_MAX_TEXT.
  if (str.length > 2 * MIRROR_MAX_TEXT + 400) return null;
  let msg: unknown;
  try { msg = JSON.parse(str); } catch { return null; }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
  const m = msg as { type?: unknown; text?: unknown; typed?: unknown; own?: unknown; sayId?: unknown; again?: unknown };
  if (m.type !== 'user' || typeof m.text !== 'string') return null;
  const text = m.text;
  // A slash command is not chat: `/effort`, `/model` and the like are run by the CLI itself.
  if (text.trimStart().startsWith('/')) return null;
  if (!text.trim() || text.length > MIRROR_MAX_TEXT) return null;
  const own = m.typed === true && typeof m.own === 'string' && m.own.trim() && m.own.length <= MIRROR_MAX_TEXT && !m.own.trimStart().startsWith('/')
    ? m.own : undefined;
  return { text, ...(own ? { own } : {}), ...(typeof m.sayId === 'string' && m.sayId.length <= 64 ? { sayId: m.sayId, ...(m.again === true ? { again: true as const } : {}) } : {}) };
}

/** The text of the one frame a mirror may send up, or null. */
export function mirrorOwnerText(raw: Buffer | string): string | null {
  return mirrorOwnerFrame(raw)?.text ?? null;
}

/** The `user` frame a mirror hands the chat: rebuilt from what was read, the mark kept. */
export function mirrorUserFrame(read: { text: string; own?: string; sayId?: string; again?: true }): string {
  return JSON.stringify({ type: 'user', text: read.text, ...(read.own ? { typed: true, own: read.own } : {}), ...(read.sayId ? { sayId: read.sayId } : {}), ...(read.again ? { again: true } : {}) });
}

/** A Stop from the phone, rebuilt with its own fields only: the running turn's `interrupt`, or one
 *  background command's `stopTask` (the chat checks the id's charset). Null for anything else. */
export function mirrorStopFrame(raw: Buffer | string): string | null {
  const str = typeof raw === 'string' ? raw : raw.toString('utf-8');
  if (str.length > 400) return null;
  let msg: unknown;
  try { msg = JSON.parse(str); } catch { return null; }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
  const m = msg as { type?: unknown; taskId?: unknown };
  if (m.type === 'interrupt') return JSON.stringify({ type: 'interrupt' });
  if (m.type === 'stopTask' && typeof m.taskId === 'string' && m.taskId) return JSON.stringify({ type: 'stopTask', taskId: m.taskId });
  return null;
}

/** Does a stdout line go to a mirror? Everything but the CLI's own prompts. */
export function mirrorCarriesLine(line: string): boolean {
  // Cheap first: a prompt line always names its type; anything else passes unparsed.
  if (!line.includes('"control_request"')) return true;
  try {
    const o = JSON.parse(line) as { type?: unknown };
    return o?.type !== 'control_request';
  } catch { return true; }
}

/** The `_meta` frame that shows the owner's words on the surfaces that did not type them. */
export function ownerEchoFrame(text: string, meta?: { ref?: string; source?: 'telegram' }): string {
  // A Telegram turn's echo names its ref and source (B1, C1); every other echo is unchanged.
  return JSON.stringify({ type: '_meta', subtype: 'owner_echo', text, ...(meta?.ref ? { ref: meta.ref } : {}), ...(meta?.source ? { source: meta.source } : {}) });
}

/** At most this many pictures in one `stage_media` frame. */
export const STAGE_MEDIA_MAX = 6;

/** One picture the Super Agent has on its stage: the card's project-relative ref and its title. */
export interface StageMediaItem { ref: string; title?: string }

/**
 * The `_meta` frame that tells a phone mirror which pictures the Super Agent opened on the Mac's
 * stage (task hands-free-phone-shows-every-picture…, D2). The phone has no stage; it draws these
 * as a strip in the chat. `snapshot`: what the stage holds as the phone joins, not a new open.
 *
 * Only `image` cards, whose refs `super open` already confines to project-relative paths with no
 * `..` (super.ts `refFor`), so the phone loads them through the ordinary inside-project rule of
 * `GET /api/agent/file`. Null when there is nothing to send.
 */
export function stageMediaFrame(items: readonly StageMediaItem[], snapshot = false): string | null {
  const clean = items
    .filter((i) => typeof i.ref === 'string' && i.ref && !i.ref.startsWith('/') && !i.ref.split('/').includes('..'))
    .slice(-STAGE_MEDIA_MAX)
    .map((i) => ({ ref: i.ref, ...(i.title ? { title: i.title.slice(0, 120) } : {}) }));
  if (!clean.length) return null;
  return JSON.stringify({ type: '_meta', subtype: 'stage_media', items: clean, ...(snapshot ? { snapshot: true } : {}) });
}

/** The image cards floating on a stage now (not resting in Others), oldest first. */
export function stageImageItems(state: { containers: ReadonlyArray<{ kind: string; ref: string; place: string; title?: string }> }): StageMediaItem[] {
  return state.containers
    .filter((k) => k.kind === 'image' && k.place === 'float')
    .map((k) => ({ ref: k.ref, ...(k.title ? { title: k.title } : {}) }));
}

export class MirrorSet<D> {
  private readonly mirrors = new Set<Mirror<D>>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: MirrorOpts<D>) {}

  get size(): number { return this.mirrors.size; }

  /** Is `ws` one of the mirrors right now? */
  has(ws: MirrorSocket): boolean {
    for (const m of this.mirrors) if (m.ws === ws) return true;
    return false;
  }

  /** Is there room for `device`? Its own earlier mirror counts as room: it is replaced. */
  room(device: D): boolean {
    const k = this.opts.key(device);
    return this.mirrors.size < MAX_MIRRORS || [...this.mirrors].some((m) => this.opts.key(m.device) === k);
  }

  /** Join `ws` as a mirror owned by `device`, replacing that device's earlier one. The SAME page's
   *  earlier one goes only on the new one's first frame: until then the page may still write into
   *  it, and words written into a dropped mirror are lost. False when the set is full of other
   *  devices (the caller refuses). */
  add(ws: MirrorSocket, device: D): boolean {
    if (!this.room(device)) return false;
    const k = this.opts.key(device);
    const page = this.opts.page?.(ws);
    const own: Mirror<D>[] = [];
    for (const old of [...this.mirrors]) {
      if (this.opts.key(old.device) !== k) continue;
      if (page && this.opts.page?.(old.ws) === page) own.push(old); else this.drop(old, MIRROR_CLOSE_REPLACED, 'replaced');
    }
    const m: Mirror<D> = { ws, device, waiting: false };
    this.mirrors.add(m);
    if (own.length) {
      ws.on('message', () => {
        for (const old of own.splice(0)) if (this.mirrors.has(m) && this.mirrors.has(old)) this.drop(old, MIRROR_CLOSE_REPLACED, 'replaced');
      });
    }
    const gone = (): void => { this.mirrors.delete(m); this.idle(); };
    ws.on('close', gone);
    ws.on('error', gone);
    ws.on('pong', () => { m.waiting = false; });
    this.arm();
    // The phone's own liveness check on coming back to the screen: answered on every mirror,
    // a read-only one included, before anything reads the frame as the owner's words.
    ws.on('message', (raw) => {
      if (!this.mirrors.has(m)) return;
      const pong = pongFor(raw);
      if (pong) safeSend(ws, pong);
    });
    if (this.opts.readOnly) return true;
    ws.on('message', (raw) => {
      if (!this.mirrors.has(m)) return;
      if (pongFor(raw)) return;
      if (!this.opts.valid(device)) { this.drop(m, MIRROR_CLOSE_REVOKED, 'device signed out'); return; }
      const stop = mirrorStopFrame(raw);
      if (stop) { this.opts.onOwnerFrame?.(stop); return; }
      const again = repeatedSay(raw);
      if (again) { safeSend(ws, again); return; }
      const read = mirrorOwnerFrame(plainSay(raw));
      if (read === null) return;
      // Echoed to the holder and the other mirrors BEFORE the chat sees it, so every surface
      // shows the owner's words in the order they were typed.
      this.echo(read.text, ws);
      // The Composer's mark and `own` go through (C3): the chat decides the source from them.
      this.opts.onOwnerFrame?.(mirrorUserFrame(read));
    });
    return true;
  }

  /** The owner's words, to every socket but the one that typed them (the holder included). */
  echo(text: string, from: MirrorSocket | null, meta?: { ref?: string; source?: 'telegram' }): void {
    if (!this.mirrors.size) return;
    const frame = ownerEchoFrame(text, meta);
    const holder = this.opts.holder();
    if (holder && holder !== from) safeSend(holder, frame);
    for (const m of this.mirrors) if (m.ws !== from) safeSend(m.ws, frame);
  }

  /** One stdout line, to every mirror (prompts excepted). */
  line(line: string): void {
    if (!this.mirrors.size || !mirrorCarriesLine(line)) return;
    for (const m of this.mirrors) safeSend(m.ws, line);
  }

  /** One `_meta` frame (already serialised) to every mirror. */
  frame(serialised: string): void {
    for (const m of this.mirrors) safeSend(m.ws, serialised);
  }

  /** Close every mirror whose device is no longer signed in. Returns how many. */
  revokeStale(): number {
    let n = 0;
    for (const m of [...this.mirrors]) if (!this.opts.valid(m.device)) { this.drop(m, MIRROR_CLOSE_REVOKED, 'device signed out'); n++; }
    return n;
  }

  /** Close every mirror (the child ended, or Mac mode returned). */
  closeAll(code: number, reason: string): number {
    const n = this.mirrors.size;
    for (const m of [...this.mirrors]) this.drop(m, code, reason);
    return n;
  }

  private drop(m: Mirror<D>, code: number, reason: string): void {
    this.mirrors.delete(m);
    try { m.ws.close(code, reason); } catch { /* gone */ }
    // A peer that never answers the close frame is cut after a second.
    const t = setTimeout(() => { try { m.ws.terminate?.(); } catch { /* gone */ } }, 1000);
    t.unref?.();
    this.idle();
  }

  /** Ping every mirror; one that did not answer the last ping is terminated (a half-open
   *  socket — the phone locked without a FIN — must not hold a device's place for hours). */
  private arm(): void {
    if (this.pingTimer) return;
    const every = this.opts.pingMs ?? MIRROR_PING_MS;
    const isLate = lateRound(() => every);
    this.pingTimer = setInterval(() => {
      const late = isLate();
      for (const m of [...this.mirrors]) {
        if (m.waiting && late) continue;
        if (m.waiting) {
          this.mirrors.delete(m);
          try { m.ws.terminate?.(); } catch { /* gone */ }
          continue;
        }
        m.waiting = true;
        try { m.ws.ping?.(); } catch { /* closing */ }
      }
      this.idle();
    }, every);
    this.pingTimer.unref?.();
  }

  private idle(): void {
    if (this.mirrors.size || !this.pingTimer) return;
    clearInterval(this.pingTimer);
    this.pingTimer = null;
  }
}

/** The answer to an app ping frame (contract.ts `APP_PING`), or null for any other frame. */
function pongFor(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : '';
  if (!text.includes('"app_ping"')) return null;
  try { return appPongFrame(JSON.parse(text) as { type?: unknown; n?: unknown }); } catch { return null; }
}

function safeSend(ws: MirrorSocket, data: string): void {
  if (ws.readyState !== ws.OPEN) return;
  try { ws.send(data); } catch { /* closing */ }
}

/**
 * What a phone's chat open does about the Super Agent, decided before any spawn:
 *   • `mirror` — the vault is handed over, the open names its recorded super session, and the
 *     super child is live: join it as a mirror.
 *   • `refuse` — a super open the phone may not make: `mode=super` anywhere else (the hand-over is
 *     the desktop's, D4), or ANY open naming the vault's recorded super session — handed over or
 *     parked after a take-back — that cannot mirror (no live child, or the mode is off): a resume
 *     or reattach of it would supersede, evict or respawn the window's Super Agent.
 *   • `pass` — nothing to do with the Super Agent: the open goes on as before.
 */
export function phoneSuperOpen(o: {
  mode: string; resumeId: string; sessionId: string;
  index: { session: string | null; enabled: boolean };
  liveSuper: boolean;
  /** Each member Super of THIS vault (plan-r10 2.4): its record's session, mirrored like main's
   *  only when enabled, live on the Mac and the member is ready (on and approved). */
  members?: ReadonlyArray<PhoneMemberSuper>;
}): 'mirror' | 'refuse' | 'pass' {
  return phoneSuperTarget(o).decision;
}

/** One member Super as the phone's open decision reads it (in memory, no disk). */
export interface PhoneMemberSuper {
  slug: string;
  session: string | null;
  enabled: boolean;
  /** Its chat is live on the Mac, in this project, with a mirror to join. */
  live: boolean;
  /** The member is on and approved (`memberCallState` ready); asked only when its session is named. */
  ready: () => boolean;
}

/** Does this open name `session` (resume or pin)? Case-blind: an id is a UUID, and an upper-case
 *  copy must not slip past as "another chat". */
export function opensSession(o: { resumeId: string; sessionId: string }, session: string | null | undefined): boolean {
  const s = session?.toLowerCase();
  return !!s && (o.resumeId.toLowerCase() === s || o.sessionId.toLowerCase() === s);
}

/**
 * `phoneSuperOpen` with WHICH super it mirrors: main's (`slug` absent) or one member's. A member's
 * recorded session is held exactly like main's: a phone mirrors it when it may, and is refused any
 * other open of it (resume, spawn, reattach).
 */
export function phoneSuperTarget(o: Parameters<typeof phoneSuperOpen>[0]): { decision: 'mirror' | 'refuse' | 'pass'; slug?: string } {
  // The RECORDED session, handed over or parked: a phone never adopts, resumes or respawns it
  // (a parked super child it took would hold the session from the next hand-over).
  if (opensSession(o, o.index.session)) return { decision: o.index.enabled && o.liveSuper ? 'mirror' : 'refuse' };
  for (const m of o.members ?? []) {
    if (!opensSession(o, m.session)) continue;
    let ready = false;
    try { ready = m.enabled && m.live && m.ready(); } catch { ready = false; }
    return { decision: ready ? 'mirror' : 'refuse', slug: m.slug };
  }
  return { decision: o.mode === 'super' ? 'refuse' : 'pass' };
}

/** The live-chat row shapes this module needs (contract.ts `LiveChatWire`). */
interface LiveRow { conversationId: string; vault: string | null; title: string | null; busy: boolean; state: 'working' | 'asking' | 'idle'; lastLine: string | null; updatedAt: number | null }

/** At most this many jobs reach a phone: every one still running first, then the newest ended. */
export const PHONE_JOBS_MAX = 12;
/** An ended job stays on the phone's list this long ("just finished"). */
export const PHONE_JOB_DONE_MS = 24 * 60 * 60 * 1000;
/** A job this new with no process yet is starting, not stopped: the record names a child a moment
 *  before its chat runs (`super delegate` writes, then spawns), and the phone read in between. */
export const PHONE_JOB_STARTING_MS = 60 * 1000;

/** A project's Super record as the phone's list reads it. */
export interface PhoneSuperRecord {
  /** Its recorded session: handed over, or parked after a take-back. */
  session: string;
  enabled: boolean;
  /** Every child of the record, named as a remote screen is told it (`childDigestName`). */
  children: ReadonlyArray<{ id: string; title: string; startedAt: number; endedAt?: number; adopted?: boolean }>;
  /** Children pruned from the record: still the Super's (`formerChildren`). */
  former?: readonly string[];
  /** The row's facts (row-facts.ts, the Mac side menu's own rule) and its read line (read-marks):
   *  the phone row says what the Mac says. Absent = only the live chat speaks. */
  facts?: { working: number; asking: boolean; unread: number; lastLine: string | null; lastAt: number | null };
}

/** One line of a Super's work on the phone (`SuperJobWire`). */
export interface PhoneJob {
  conversationId: string; title: string; state: 'working' | 'asking' | 'idle' | 'stopped' | 'done'; startedAt: number;
  /** Its live chat's last line and time (the row the phone's list draws), while it runs here. */
  lastLine?: string; updatedAt?: number;
}

type PhoneSuperRow = LiveRow & { vault: string; live: boolean; jobs: PhoneJob[]; runningIds: string[]; childIds: string[]; unread?: number };

/**
 * The Super row's state, line and count (2026-12-11, owner: "sen şu an çalışıyorsun ama burası
 * boş"): its own chat's live state, raised by the record's facts the Mac's side menu reads (a
 * question waiting on him, a child at work), so the two lists never disagree. Pure.
 */
export function superRowState(row: Pick<LiveRow, 'state' | 'busy' | 'lastLine' | 'updatedAt'> | null, facts: PhoneSuperRecord['facts']): Pick<PhoneSuperRow, 'state' | 'lastLine' | 'updatedAt'> & { unread?: number } {
  const state: LiveRow['state'] = row?.state === 'asking' || facts?.asking ? 'asking'
    : row?.state === 'working' || row?.busy || (facts?.working ?? 0) > 0 ? 'working' : 'idle';
  const lastLine = row?.lastLine ?? facts?.lastLine ?? null;
  const times = [row?.updatedAt ?? 0, facts?.lastAt ?? 0];
  const newest = Math.max(...times);
  const unread = Math.max(0, facts?.unread ?? 0);
  return { state, lastLine, updatedAt: newest > 0 ? newest : null, ...(unread ? { unread } : {}) };
}

/**
 * The phone's live list with the Super Agent applied. The Super Agent and the owner's chats live
 * side by side in one project, so a handed-over project lists its own chats AND one super row
 * (`live` false when the Mac runs no super chat right now), with the work it gave out on that row.
 * Two things never list as a chat, because a phone may not take them over: a project's recorded
 * super session, handed over OR parked after a take-back (`phoneSuperOpen` refuses the open, and a
 * listed row would be a chat that never connects; `parked` names those for History), and the
 * running children of a handed-over Super. Every other row is returned untouched.
 */
export function phoneLiveChats<R extends LiveRow>(chats: readonly R[], records: ReadonlyMap<string, PhoneSuperRecord>, now = Date.now()): {
  chats: R[]; supers: PhoneSuperRow[]; parked: string[];
} {
  if (!records.size) return { chats: [...chats], supers: [], parked: [] };
  const hidden = new Set<string>();
  const supers: PhoneSuperRow[] = [];
  const parked: string[] = [];
  for (const [vault, record] of records) {
    hidden.add(`${vault}\u0000${record.session.toLowerCase()}`);
    if (!record.enabled) { parked.push(record.session); continue; }
    const running = record.children.filter((c) => c.endedAt === undefined);
    for (const c of running) hidden.add(`${vault}\u0000${c.id.toLowerCase()}`);
    const runningIds = running.map((c) => c.id);
    // An adopted chat the Super ended is the owner's again (`ownersChat`): History lists it.
    const childIds = [...record.children.filter((c) => !(c.adopted && c.endedAt !== undefined)).map((c) => c.id), ...(record.former ?? [])];
    const row = chats.find((c) => c.vault === vault && c.conversationId === record.session);
    const jobs = phoneJobs(record.children, chats.filter((c) => c.vault === vault), now);
    const shown = superRowState(row ?? null, record.facts);
    supers.push(row
      ? { conversationId: row.conversationId, vault, title: null, busy: row.busy, ...shown, live: true, jobs, runningIds, childIds }
      : { conversationId: record.session, vault, title: null, busy: false, ...shown, live: false, jobs, runningIds, childIds });
  }
  return { chats: chats.filter((c) => !c.vault || !hidden.has(`${c.vault}\u0000${c.conversationId.toLowerCase()}`)), supers, parked };
}

/** The record's children with their state now: running ones first, then stopped, then ended,
 *  newest first in each part; ended ones only while recent. Ended is the record's word, never the absence of a
 *  process: a child with none that nobody ended is `stopped`. No name reads as the short id. */
function phoneJobs(children: PhoneSuperRecord['children'], live: readonly LiveRow[], now: number): PhoneJob[] {
  const rows = children
    .filter((c) => c.endedAt === undefined || now - c.endedAt < PHONE_JOB_DONE_MS)
    .map((c): PhoneJob => {
      const row = live.find((l) => l.conversationId === c.id);
      // Ended is the record's word; a running child with no live chat is stopped, unless it was
      // only just given out (its chat is still starting).
      const state: PhoneJob['state'] = c.endedAt !== undefined ? 'done'
        : row?.state ?? (now - c.startedAt < PHONE_JOB_STARTING_MS ? 'working' : 'stopped');
      return {
        conversationId: c.id, title: (c.title && ownerBrief(c.title)) || c.id.slice(0, 8), state, startedAt: c.startedAt,
        ...(row?.lastLine ? { lastLine: row.lastLine } : {}), ...(row?.updatedAt ? { updatedAt: row.updatedAt } : {}),
      };
    });
  const rank = (j: PhoneJob) => (j.state === 'done' ? 2 : j.state === 'stopped' ? 1 : 0);
  return rows.sort((a, b) => rank(a) - rank(b) || b.startedAt - a.startedAt).slice(0, PHONE_JOBS_MAX);
}

// ─── The agenda's digest (task hands-free-telefonda-super-agent-sohbeti-ajandayi…) ──────────

/** The digest's fields, mirrored by `dashboard/src/lib/superTypes.ts` (super-types-mirror test). */
export const SUPER_DIGEST_FIELDS = ['pad', 'waiting', 'ownerBatches', 'mainBatches', 'names', 'owed', 'later', 'running', 'key'] as const;
export const DIGEST_MAX_PAD = 40;
export const DIGEST_MAX_PAD_TEXT = 160;
export const DIGEST_MAX_WAITING = 40;
export const DIGEST_MAX_OWNER_TEXT = 300;
export const DIGEST_MAX_BATCHES = 50;
export const DIGEST_MAX_NAMES = 40;
export const DIGEST_MAX_NAME = 80;
/** The most of a member's or a routine's title a waiting row carries (mirrored by the dashboard). */
export const DIGEST_MAX_TITLE = 80;
/** Open debts a digest carries (owed.ts), and how much of each gist. */
export const DIGEST_MAX_OWED = 40;
export const DIGEST_MAX_OWED_GIST = 160;

/** The slice of the super record a digest reads (`SuperState` satisfies it). */
export interface SuperDigestSource {
  pad?: ReadonlyArray<{ id: string; section: string; text: string; at: number; for?: string; by?: 'auto' | 'owner'; bornAt?: number; stage?: string; author?: 'owner'; refs?: ReadonlyArray<{ ref: string; at: number }>; left?: string; toldAt?: number; askedAt?: number }>;
  queue: ReadonlyArray<{
    id: string; kind: string; state: string; createdAt: number; sessionId: string; ownerText?: string; direct?: true; workOrigin?: string; toSuper?: true; member?: string; of?: string;
    /** A team job's item: the job id (ajanda-filtre C5: a team row's key names no child). */
    team?: string;
    /** An `owner` item's card handle: only whether it has one travels (`hasCard`). */
    card?: unknown;
    /** An `owner` item's wait (or a mirror's copy of it): only its kind travels. */
    wait?: { kind: string };
    /** A `routine` item's routine slug. */
    routine?: string;
    /** An own item (K1): the record's own session asks. */
    own?: true;
  }>;
  ownerBatches: readonly string[];
  /** A member Super's main-origin turns (plan-r10 1); absent = none. */
  mainBatches?: readonly string[];
  containers: ReadonlyArray<{ kind: string; ref: string; title?: string }>;
  children: Readonly<Record<string, { brief: string; startedAt: number; workOrigin?: string; step?: string; row?: string; endedAt?: number; finishedAt?: number }>>;
  /** What the Super still owes him (owed.ts); absent = none. */
  owed?: ReadonlyArray<{ id: string; kind: string; ref: string; seq: number; at: number; gist: string; nudges: number; parked?: 'stop' | 'limit'; parkedAt?: number; closed?: unknown; child?: string; target?: WhereTarget; where?: WhereAt; unchecked?: string }>;
  /** Rows he put in Later (later.ts); only main's record holds any. Absent = none. */
  later?: ReadonlyArray<{ key: string; until: number; at: number }>;
  /** A member Super's record: never any Later. */
  member?: string;
}

/**
 * What a phone mirror is told of the Super Agent's agenda: the desktop's `SuperAgenda` is drawn
 * from it (`superNotepad`), the event turns fold with its `ownerBatches` and `names`. A
 * whitelist, never the record: no prompt, worktree, branch, task, ask spec, options, request id
 * or permission content. A name is the Mac's job card title (the chat card's `title`, else the
 * child's brief), never the chat registry's title (the prompt's first 80 characters).
 */
export interface SuperDigest {
  /** `for` and `by` ride along so the phone's card rolls a day over and flags a stale line the
   *  way the desktop does (pad.ts: the owner's own move stays, a linked line is not stale). */
  pad: Array<{ id: string; section: string; text: string; at: number; for?: string; by?: 'auto' | 'owner'; bornAt?: number; stage?: 'todo' | 'almost'; author?: 'owner';
    /** The owner messages that moved the line (ajanda-filtre C1): the newest MAX_DIGEST_PAD_REFS. */
    refs?: Array<{ ref: string; at: number }>;
    /** What is left of a line whose job ended; when the Super was first asked about the line. */
    left?: string; askedAt?: number }>;
  /** What waits on the owner (`needsOwner`) and the questions queued behind an open one. `text`
   *  is the item's `ownerText` (an `owner` item's is the child's card: untrusted plain text),
   *  '' on a permission. */
  waiting: Array<{
    id: string; kind: string; state: string; createdAt: number; sessionId: string; text: string; member?: string; of?: string;
    /** The wait kind of an `owner` item, or of a mirror whose `of` is `owner`: the phone tells a
     *  refused command or a stalled member from a sign-in card by it. */
    wait?: string;
    /** A `routine` item's routine slug. */
    routine?: string;
    /** An own item: the record's own session asks, not one of its children. */
    own?: true;
    /** The member's title on a mirror, the routine's title on a routine item. Absent = the phone
     *  names the row by its slug. */
    title?: string;
    /** ajanda-filtre C5 (`ThreadKeySource`): a child's question shown to him from birth (it lives
     *  in the child's own chat), an `owner` item that has its card, a team job's item. */
    direct?: true;
    hasCard?: true;
    team?: true;
  }>;
  ownerBatches: string[];
  /** A member Super's main-origin turns: the phone's unread skips them (plan-r10 1). */
  mainBatches: string[];
  names: Record<string, string>;
  /** The OPEN debts (owed.ts), so the phone draws "Cevaplanmadı" the way the desktop does. The
   *  phone only reads them: no drop door is there. */
  owed: Array<{ id: string; kind: 'msg' | 'result' | 'step' | 'room'; ref: string; seq: number; at: number; gist: string; nudges: number; parked?: 'stop' | 'limit'; parkedAt?: number;
    /** A result's job (ajanda-filtre C5: the owed row's thread). */
    child?: string;
    /** A last step: where he wants it, where it stands, what nobody looked at, the job on it now. */
    target?: WhereTarget; where?: WhereAt; unchecked?: string; runs?: string }>;
  /** The rows in Later now (task bekleyen-sonra C5): the phone leaves the pad lines among them out
   *  of Waiting (queue rows are left out here already). Soonest back first. */
  later: Array<{ key: string; until: number }>;
  /** What this Super works on now (running-work.ts): the Agenda's Working rows and the Stage's
   *  running jobs. Not in `key`: its lines move every few seconds, and `key` makes a phone read its
   *  stage again ({@link digestSentKey} is what a mirror was last sent). */
  running: RunningRow[];
  /** Changes when (and only when) anything above but `running` changes. */
  key: string;
}

function digestText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  const flat = raw.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(flat).slice(0, max).join('').trim();
}

/** A short, stable hash (FNV-1a): the digest's key, never a secret. */
function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

/** A child's name as a remote screen is told it: its chat card's title, else its brief, flattened
 *  and cut to {@link DIGEST_MAX_NAME}. The ONE name every mirror frame carries (the digest's
 *  `names`, the remote stage's chat card); the brief beyond it never travels. */
export function childDigestName(state: Pick<SuperDigestSource, 'containers' | 'children'>, sid: string): string {
  const card = state.containers.find((c) => c.kind === 'chat' && c.ref === sid);
  const brief = Object.prototype.hasOwnProperty.call(state.children, sid) ? state.children[sid].brief : undefined;
  // A job started before the brief lost its machine fields still reads as his words (C4).
  return digestText(ownerBrief(card?.title || brief || ''), DIGEST_MAX_NAME);
}

/** Titles a digest names its member and routine rows by, keyed by slug. Read from disk by
 *  {@link superDigestFor}; passed in so {@link superDigest} stays pure. */
export interface DigestTitles {
  members?: Readonly<Record<string, string>>;
  routines?: Readonly<Record<string, string>>;
}

const ownKey = (m: Readonly<Record<string, string>> | undefined, k: string): string | undefined =>
  m && Object.prototype.hasOwnProperty.call(m, k) && typeof m[k] === 'string' ? m[k] : undefined;

/** A line's refs as the phone gets them: valid pairs, the newest MAX_DIGEST_PAD_REFS. */
function digestRefs(raw: unknown): Array<{ ref: string; at: number }> | undefined {
  const all = cleanPadRefs(raw);
  return all ? all.slice(-MAX_DIGEST_PAD_REFS) : undefined;
}

/** The digest of `state`. Pure. */
export function superDigest(state: SuperDigestSource, opts: { titles?: DigestTitles; now?: number; running?: readonly RunningRow[] } = {}): SuperDigest {
  // Later by the server clock (D6): a row he put off is not on the phone's Waiting until it returns.
  // It still travels in `waiting`, after the live rows, so the phone draws it in its Later group
  // with Bring back as the Mac does; every reader leaves a `later` key out of its counts.
  const now = opts.now ?? Date.now();
  const laterRows = state.member ? [] : (state.later ?? []).filter((e) => e.until > now).sort((a, b) => a.until - b.until).map((e) => ({ key: e.key, until: e.until }));
  const laterSet = new Set(laterRows.map((e) => e.key));
  const pad = (state.pad ?? []).slice(-DIGEST_MAX_PAD)
    .map((p) => ({
      id: digestText(p.id, 12), section: p.section, text: digestText(p.text, DIGEST_MAX_PAD_TEXT), at: p.at,
      ...(typeof p.for === 'string' && p.for ? { for: digestText(p.for, 80) } : {}),
      ...(p.by === 'auto' || p.by === 'owner' ? { by: p.by } : {}),
      // The phone groups by who acts and dates by day, as the card does (task ajanda-gunluk).
      ...(typeof p.bornAt === 'number' && Number.isFinite(p.bornAt) ? { bornAt: p.bornAt } : {}),
      ...(p.stage === 'todo' || p.stage === 'almost' ? { stage: p.stage as 'todo' | 'almost' } : {}),
      ...(p.author === 'owner' ? { author: 'owner' as const } : {}),
      ...(p.section === 'now' && p.left ? { left: digestText(p.left, DIGEST_MAX_PAD_TEXT) } : {}),
      ...(p.section === 'now' && typeof (p.askedAt ?? p.toldAt) === 'number' ? { askedAt: p.askedAt ?? p.toldAt } : {}),
      ...(digestRefs(p.refs) ? { refs: digestRefs(p.refs) } : {}),
    }))
    .filter((p) => p.id && p.text);
  // Main Super's work in a member's Super (`main:*`, plan-r10 1) never waits on the owner.
  const mainWork = (o: string | undefined) => typeof o === 'string' && o.startsWith('main:');
  const owes = (q: SuperDigestSource['queue'][number]) => q.state !== 'done'
    && !mainWork(q.workOrigin) && !mainWork(Object.prototype.hasOwnProperty.call(state.children, q.sessionId) ? state.children[q.sessionId].workOrigin : undefined)
    // A Bypass child's permission its Super decides first (`toSuper`) waits on nobody's phone.
    && !(q.kind === 'permission' && q.toSuper)
    // The server's nudge to a silent member is the member's turn, never his (K6).
    && q.kind !== 'nudge'
    // A member waiting on him (its mirror), a routine waiting on him and a session's own request
    // are his from birth, as on the Mac's bar (`needsOwner`).
    && (q.kind === 'permission' || q.kind === 'owner' || q.kind === 'member' || q.kind === 'routine' || q.own === true
      || q.state === 'escalated' || (q.kind === 'question' && (q.state === 'pending' || q.direct === true)));
  const titles = opts.titles ?? {};
  const open = state.queue.filter(owes);
  const isLater = (q: SuperDigestSource['queue'][number]) => laterSet.has(`q:${q.id}`);
  const waiting = [...open.filter((q) => !isLater(q)), ...open.filter(isLater)].slice(0, DIGEST_MAX_WAITING).map((q) => {
    const waitKind = (q.kind === 'owner' || (q.kind === 'member' && q.of === 'owner')) && q.wait
      && (OWNER_WAIT_KINDS as readonly string[]).includes(q.wait.kind) ? q.wait.kind : undefined;
    const routine = q.kind === 'routine' ? digestText(q.routine, 100) : '';
    const title = q.kind === 'member' && q.member ? digestText(ownKey(titles.members, q.member), DIGEST_MAX_TITLE)
      : routine ? digestText(ownKey(titles.routines, routine), DIGEST_MAX_TITLE) : '';
    return {
      id: q.id, kind: q.kind, state: q.state, createdAt: q.createdAt, sessionId: q.sessionId,
      text: q.kind === 'permission' || (q.kind === 'member' && q.of === 'permission') ? '' : digestText(shownQuestion(q.ownerText), DIGEST_MAX_OWNER_TEXT),
      // Who waits and on what: the phone names the row by the member, never by a session of this Super.
      ...(q.kind === 'member' && q.member ? { member: digestText(q.member, 64), ...(q.of ? { of: q.of } : {}) } : {}),
      // A refusal and a stall read differently from a sign-in card on the phone.
      ...(waitKind ? { wait: waitKind } : {}),
      ...(routine ? { routine } : {}),
      ...(q.own === true && (q.kind === 'question' || q.kind === 'permission' || q.kind === 'owner') ? { own: true as const } : {}),
      ...(title ? { title } : {}),
      ...(q.direct === true ? { direct: true as const } : {}),
      ...(q.kind === 'owner' && q.card !== undefined && q.card !== null ? { hasCard: true as const } : {}),
      ...(typeof q.team === 'string' && q.team ? { team: true as const } : {}),
    };
  });
  const ownerBatches = state.ownerBatches.filter((b) => typeof b === 'string').slice(-DIGEST_MAX_BATCHES);
  const mainBatches = (state.mainBatches ?? []).filter((b) => typeof b === 'string').slice(-DIGEST_MAX_BATCHES);
  // The children the phone may name: the ones it waits on first, then the newest.
  const sids = [...new Set([
    ...waiting.map((w) => w.sessionId).filter((sid) => state.children[sid]),
    ...Object.entries(state.children).sort((a, b) => b[1].startedAt - a[1].startedAt).map(([sid]) => sid),
  ])].slice(0, DIGEST_MAX_NAMES);
  const names: Record<string, string> = {};
  for (const sid of sids) {
    const name = childDigestName(state, sid);
    if (name) names[sid] = name;
  }
  // The job started for a last step and still on it (the phone's record carries no children).
  const stepRuns = (d: { id: string; child?: string }) => Object.entries(state.children).find(([sid, c]) => (c.step === d.id || sid === d.child)
    && c.endedAt === undefined && (c.row ? c.row !== 'done' && c.row !== 'gone' : c.finishedAt === undefined))?.[0];
  const owed = (state.owed ?? []).filter((d) => d.closed === undefined && (d.kind === 'msg' || d.kind === 'result' || d.kind === 'step' || d.kind === 'room')).slice(-DIGEST_MAX_OWED).map((d) => ({
    id: digestText(d.id, 12), kind: d.kind as 'msg' | 'result' | 'step' | 'room', ref: digestText(d.ref, 6), seq: d.seq, at: d.at, gist: digestText(d.gist, DIGEST_MAX_OWED_GIST), nudges: d.nudges,
    ...(d.parked === 'stop' || d.parked === 'limit' ? { parked: d.parked, ...(typeof d.parkedAt === 'number' ? { parkedAt: d.parkedAt } : {}) } : {}),
    ...(typeof d.child === 'string' && d.child ? { child: digestText(d.child, 80) } : {}),
    ...(d.kind === 'step' ? { ...(d.target ? { target: d.target } : {}), ...(d.where ? { where: d.where } : {}), ...(d.unchecked ? { unchecked: digestText(d.unchecked, DIGEST_MAX_PAD_TEXT) } : {}), ...(stepRuns(d) ? { runs: stepRuns(d) } : {}) } : {}),
  }));
  const body = { pad, waiting, ownerBatches, mainBatches, names, owed, later: laterRows };
  return { ...body, running: [...(opts.running ?? [])], key: fnv(JSON.stringify(body)) };
}

/** What a mirror was last sent: the digest's key and its running rows. */
export const digestSentKey = (d: Pick<SuperDigest, 'key' | 'running'>): string => `${d.key}|${JSON.stringify(d.running)}`;

/** How a {@link superDigestFor} reads a title (tests pass their own; the default reads the stores). */
export interface DigestTitleReaders {
  member: (contextRoot: string, slug: string) => string | null | undefined;
  routine: (contextRoot: string, slug: string) => string | null | undefined;
}

const DISK_TITLES: DigestTitleReaders = {
  member: (root, slug) => getAgent(root, slug)?.title,
  routine: (root, slug) => getAutomation(root, slug)?.title,
};

/**
 * The digest of `state` with its member and routine rows named by their titles on this machine.
 * Only the slugs of rows that can reach the phone are read, each once. Never throws: a member or
 * routine that is gone or unreadable has no title, and the phone names that row by its slug.
 */
export function superDigestFor(contextRoot: string, state: SuperDigestSource & RunningSource, readers: DigestTitleReaders = DISK_TITLES): SuperDigest {
  const members: Record<string, string> = {};
  const routines: Record<string, string> = {};
  const read = (fn: () => string | null | undefined): string => {
    try { const t = fn(); return typeof t === 'string' ? t : ''; } catch { return ''; }
  };
  // A child is named as every mirror frame names it.
  const running = runningWork(contextRoot, state).map((r) => (r.kind === 'child' ? { ...r, title: childDigestName(state, r.key) } : r));
  let reads = 0;
  for (const q of state.queue) {
    if (q.state === 'done' || reads >= DIGEST_MAX_WAITING) continue;
    if (q.kind === 'member' && q.member && !Object.prototype.hasOwnProperty.call(members, q.member)) {
      reads++;
      members[q.member] = read(() => readers.member(contextRoot, q.member!));
    } else if (q.kind === 'routine' && q.routine && !Object.prototype.hasOwnProperty.call(routines, q.routine)) {
      reads++;
      routines[q.routine] = read(() => readers.routine(contextRoot, q.routine!));
    }
  }
  return superDigest(state, { titles: { members, routines }, running });
}

/** The `_meta` frame carrying `d` to a phone mirror. */
export function superDigestFrame(d: SuperDigest): string {
  return JSON.stringify({ type: '_meta', subtype: 'super_digest', pad: d.pad, waiting: d.waiting, ownerBatches: d.ownerBatches, mainBatches: d.mainBatches, names: d.names, owed: d.owed, later: d.later, running: d.running, key: d.key });
}
