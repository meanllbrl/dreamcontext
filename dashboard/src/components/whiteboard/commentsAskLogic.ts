/**
 * Board comments sent to an agent in one press (task tahta-yorum-ajana, C1-C4): which comments
 * wait, what the button says, when the comments track ends and the message that carries them.
 * Pure (no React): root vitest pins it. Kept apart from `commentsLogic.ts`, which a live link's
 * guest page also bundles: the guest never sends to an agent (G2).
 */
import { WORK_GRACE_MS, WORK_MAX_MS, type SuperPageRefusal, type MemberSendRefusal, type WorkTrack } from '../../lib/superPageBridge';
import type { BoardComment } from './commentsLogic';

/** The id rule of a comment (the server's `COMMENT_ID_RE`). */
export const COMMENT_ID_RE = /^c[0-9a-z]{6,24}$/;
/** A board slug as a message token may carry it. */
export const BOARD_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

const lastWord = (c: BoardComment) => (c.replies.length ? c.replies[c.replies.length - 1] : c);

/** C1: open comments whose last word is not an agent's (the owner wrote again: waiting again). */
export function waitingComments(comments: readonly BoardComment[]): BoardComment[] {
  return comments.filter((c) => !c.resolvedAt && lastWord(c).by !== 'agent');
}

/** C1: open comments an agent answered last. */
export function answeredComments(comments: readonly BoardComment[]): BoardComment[] {
  return comments.filter((c) => !c.resolvedAt && lastWord(c).by === 'agent');
}

/** Who the comments go to. */
export type AskTarget = { kind: 'super' } | { kind: 'member'; slug: string; name: string };

export const sameTarget = (a: AskTarget | null | undefined, b: AskTarget | null | undefined): boolean =>
  !!a && !!b && a.kind === b.kind && (a.kind === 'super' || (b.kind === 'member' && a.slug === b.slug));

/** The comments send's own track (Decision 11): one per board, kept across a reload. */
export interface CommentsTrack extends WorkTrack {
  target: AskTarget;
  ids: string[];
}

/** The slice of a presence entry (main's, or a member's) the track reads. */
export interface TrackPresence {
  connected: boolean;
  connectedSince?: number | null;
  busy: boolean;
  children: ReadonlyArray<{ origin?: string; live: boolean }>;
}

/**
 * C2.1: is the comments send still being worked on? While it is not past {@link WORK_MAX_MS} and
 * one of its comments still waits, unless the target plainly finished: connected for at least
 * {@link WORK_GRACE_MS} (a chat that just reopened reads idle until the server says otherwise),
 * idle, no live child of this message, and the send itself older than the grace. No presence, or
 * a target not connected (a dormant chat after a reload), never ends it early.
 */
export function commentsLive(
  track: CommentsTrack | null,
  waiting: ReadonlySet<string> | readonly string[],
  presence: TrackPresence | null | undefined,
  now: number,
): boolean {
  if (!track) return false;
  const age = now - track.sentAt;
  if (age < 0 || age >= WORK_MAX_MS) return false;
  const wait = waiting instanceof Set ? waiting : new Set(waiting as readonly string[]);
  if (!track.ids.some((id) => wait.has(id))) return false;
  return !finished(track, presence, now);
}

function finished(track: CommentsTrack, p: TrackPresence | null | undefined, now: number): boolean {
  if (!p || !p.connected || typeof p.connectedSince !== 'number') return false;
  if (now - p.connectedSince < WORK_GRACE_MS) return false;
  if (now - track.sentAt < WORK_GRACE_MS) return false;
  if (p.busy) return false;
  return !p.children.some((c) => c.live && c.origin === track.ref);
}

export type AskRefusal = SuperPageRefusal | MemberSendRefusal | 'deleted';

export type AskState =
  | { kind: 'working'; target: AskTarget; left: number }
  | { kind: 'refused'; reason: AskRefusal; target: AskTarget }
  | { kind: 'all-answered'; n: number }
  | { kind: 'none' }
  | { kind: 'busy'; target: AskTarget }
  | { kind: 'ready'; n: number; target: AskTarget };

/** C2: what the button says, in this order. */
export function askState(input: {
  waiting: readonly BoardComment[];
  answered: number;
  target: AskTarget;
  commentsTrack: CommentsTrack | null;
  trackPresence: TrackPresence | null | undefined;
  targetBusy: boolean;
  refusal: { reason: AskRefusal; target: AskTarget } | null;
  now: number;
}): AskState {
  const { waiting, answered, target, commentsTrack: track, trackPresence, targetBusy, refusal, now } = input;
  const waitIds = new Set(waiting.map((c) => c.id));
  if (track && commentsLive(track, waitIds, trackPresence, now)) {
    return { kind: 'working', target: track.target, left: track.ids.filter((id) => waitIds.has(id)).length };
  }
  if (refusal && sameTarget(refusal.target, target)) return { kind: 'refused', reason: refusal.reason, target };
  if (waiting.length === 0) return answered > 0 ? { kind: 'all-answered', n: answered } : { kind: 'none' };
  if (targetBusy) return { kind: 'busy', target };
  return { kind: 'ready', n: waiting.length, target };
}

/** Decision 5: the message. Only ids that fit the id rule, and only on a valid slug; null when none do. */
export function commentsMessage(slug: string, ids: readonly string[]): string | null {
  const ok = ids.filter((id) => COMMENT_ID_RE.test(id));
  if (!BOARD_SLUG_RE.test(slug) || ok.length === 0) return null;
  const list = ok.join(',');
  return `Answer these board comments, each under its own thread.\n\n[Board comments board=${slug} ids=${list} · read: dreamcontext whiteboard comments list ${slug} --ids ${list}]`;
}

/** What a Studio send is about: one image or video (`asset`), or a design's screens, parts or theme. */
export type StudioCommentsKind = 'asset' | 'design';

/** A title as the message line carries it: one line, no double quote, at most 120 characters. */
export function studioTitleWord(title: string): string {
  return title.replace(/["\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/**
 * A Studio send (owner 14 Dec: his sent message must SHOW what he sent, never a board chip): the
 * same read command as a board's, under its own `[Studio comments …]` tag, with the asset's title
 * in the line so the chat draws the card (`SentStudioComments`) and the agent knows what it is.
 * An asset also names its `studio show`; a design send the view its comments sit on (`at`).
 * Null when no id fits the rule or the slug is bad.
 */
/** A Studio view id a design send names (`screen:<flow>/<key>`, `component:<name>`, `theme`). */
export const STUDIO_AT_RE = /^[a-z0-9][a-z0-9:/-]{0,160}$/;

export function studioCommentsMessage(kind: StudioCommentsKind, slug: string, ids: readonly string[], title: string, at?: string): string | null {
  const ok = ids.filter((id) => COMMENT_ID_RE.test(id));
  if (!BOARD_SLUG_RE.test(slug) || ok.length === 0) return null;
  const list = ok.join(',');
  const name = studioTitleWord(title);
  const line = name ? `Answer these Studio comments on "${name}", each under its own thread.` : 'Answer these Studio comments, each under its own thread.';
  const see = kind === 'asset' ? ` · see: dreamcontext studio show ${slug}` : '';
  // A design send names where its comments sit (the screen, the part, the theme): the card opens there.
  const where = kind === 'design' && at && STUDIO_AT_RE.test(at) ? ` at=${at}` : '';
  return `${line}\n\n[Studio comments ${kind}=${slug}${where} ids=${list} · read: dreamcontext whiteboard comments list ${slug} --ids ${list}${see}]`;
}

/** The line a Studio job handed to a new chat ends with, for the agent (`askAboutAsset`). The
 *  chat drops it from his bubble (`splitCommentsTag`), so both read this one wording. */
export function assetPointerLine(slug: string): string {
  return `The asset is studio:${slug}. Read the design skill's studio.md first (\`dreamcontext studio show ${slug}\`).`;
}

/** The key a board's comments track is kept under (`sessionStorage`). */
export const commentsTrackKey = (slug: string): string => `dreamcontext.whiteboard.commentsTrack.${slug}`;

/** A kept track, or null when it is not one (the caller drops what reads null). */
export function parseCommentsTrack(raw: string | null | undefined): CommentsTrack | null {
  if (!raw) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const t = r.target as Record<string, unknown> | undefined;
  let target: AskTarget | null = null;
  if (t && t.kind === 'super') target = { kind: 'super' };
  else if (t && t.kind === 'member' && typeof t.slug === 'string' && /^[a-z0-9][a-z0-9_-]{0,99}$/i.test(t.slug)) {
    target = { kind: 'member', slug: t.slug, name: typeof t.name === 'string' ? t.name.slice(0, 80) : t.slug };
  }
  if (!target || typeof r.ref !== 'string' || typeof r.sentAt !== 'number' || !Number.isFinite(r.sentAt)) return null;
  if (!Array.isArray(r.ids) || !r.ids.every((id) => typeof id === 'string' && COMMENT_ID_RE.test(id)) || r.ids.length === 0) return null;
  const turnSince = typeof r.turnSince === 'number' ? r.turnSince : null;
  return { target, ids: r.ids as string[], ref: r.ref, sentAt: r.sentAt, turnSince };
}

/** C2.4: is the target busy? Its presence entry is in a turn, or the box's own track for it runs. */
export function targetBusyOf(target: AskTarget, presence: {
  busy: boolean;
  members?: Record<string, { busy: boolean }>;
} | null | undefined, boxWorking: { super: boolean; members: readonly string[] }): boolean {
  if (target.kind === 'super') return !!presence?.busy || boxWorking.super;
  return !!presence?.members?.[target.slug]?.busy || boxWorking.members.includes(target.slug);
}

/** The presence entry a track or a target reads: main's for the Super, the member's for a member. */
export function presenceFor<P extends TrackPresence>(target: AskTarget, presence: (P & { members?: Record<string, P> }) | null | undefined): P | null {
  if (!presence) return null;
  return target.kind === 'super' ? presence : presence.members?.[target.slug] ?? null;
}
