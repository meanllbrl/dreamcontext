import type {
  RemoteChild, RemoteContainer, RemoteGroup, RemoteTeamJob, RemoteView, SuperRemoteView,
} from '../handsfree/mac/contract.js';
import { childDigestName, superDigest } from './phone-mirror.js';
import { ownerHead } from './inbox.js';
import type { TeamLiveRow } from './team.js';
import type { SuperState } from './types.js';
import { boardCardFields } from '../whiteboards/design-shown.js';

/**
 * The Super Agent's stage as a REMOTE screen may see it (hands-free sekmeler W1): the computer
 * or landscape tablet on the tunnel draws the stage from this, never from the record.
 *
 * Built from an ALLOWLIST, field by field, so a field added to `SuperState` later never reaches
 * the tunnel by default. Never carried: a child's brief (beyond its 80-character name), branch, worktree, prompt, MCP servers or
 * settings; the pool; a team job's brief, origin, model or effort (`remoteTeamJob` carries who
 * took it, its status, its last line and its session, and only for a card on the stage); the
 * dismissed list; notes; the held ledger; raw owner text (the waiting rows carry the question as
 * the owner reads it, as the phone's digest does); an absolute path; a web address only the Mac
 * can reach.
 *
 * A web card shows an `https:` page on another host; anything else (loopback, private, link-local,
 * the tunnel's own host, an `http:` page, a project file) becomes a placeholder
 * (`blocked: 'mac_only'`) with no address at all. The live browser card is always a placeholder.
 * A child is named exactly as the digest on the same socket names it (`childDigestName`: its
 * card's title, else its brief, cut to 80 characters), never by the brief itself: a card with no
 * name read "Child chat 53" on the remote while the Mac named the job (owner 2026-10-29).
 */

/** Container kinds whose ref is a slug or a project-relative path. */
const PATH_KINDS = new Set(['image', 'pdf', 'video', 'task', 'knowledge', 'insight', 'whiteboard', 'board']);
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** A project-relative ref: not absolute, no `..`, no home, no scheme or drive, no backslash. */
export function relativeRef(ref: string): string | null {
  if (!ref || ref.length > 2048) return null;
  if (ref.startsWith('/') || ref.startsWith('~') || ref.includes('\\') || ref.includes(':')) return null;
  if (ref.split('/').some((seg) => seg === '..')) return null;
  if (/[\u0000-\u001f\u007f]/.test(ref)) return null;
  return ref;
}

/** Is this hostname reachable only from the Mac (loopback, private, link-local, `.local`)? */
const PRIVATE_SUFFIXES = ['.ts.net', '.internal', '.lan', '.home.arpa', '.intranet', '.corp'];

export function isMacOnlyHost(hostname: string, tunnelHost: string | null): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (tunnelHost && h === tunnelHost.toLowerCase().replace(/\.$/, '')) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  // Names that resolve only on a private network: the tailnet (`*.ts.net` even serves https),
  // and the private-use suffixes.
  if (PRIVATE_SUFFIXES.some((x) => h === x.slice(1) || h.endsWith(x))) return true;
  if (h === '0.0.0.0') return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
      // CGNAT / the tailnet (100.64/10) and the benchmarking range (198.18/15).
      || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19));
  }
  // Every IPv6 literal: loopback, unspecified, IPv4-mapped, unique-local (fc00::/7) and
  // link-local (fe80::/10) are the Mac's, and a public literal is no page an agent opens.
  if (h.startsWith('[') || h.includes(':')) return true;
  // A bare name with no dot (`intranet`, `nas`) resolves only on the Mac's network.
  return !h.includes('.');
}

/** The page-link rule, exported for Telegram (plan Q4): an https URL the phone can open, or null. */
export function remoteWebUrl(ref: string, tunnelHost: string | null): string | null {
  return remoteWeb(ref, tunnelHost).ref ?? null;
}

function remoteWeb(ref: string, tunnelHost: string | null): Pick<RemoteContainer, 'ref' | 'blocked'> {
  let url: URL | null = null;
  try { url = new URL(ref); } catch { url = null; }
  // Blocked: no address at all travels, not even its host (the placeholder names the card).
  if (!url || url.protocol !== 'https:' || url.username || url.password || isMacOnlyHost(url.hostname, tunnelHost)) return { blocked: 'mac_only' };
  return { ref: url.href };
}

const fold = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Is a chat card's title its child's brief (or a cut of it)? Several writers set a card's title
 * from the brief (resume, reopen, a kept child, succession); the brief is the Super's
 * instruction and never travels to a remote screen, so such a title does not either.
 */
export function titleFromBrief(title: string | undefined, brief: string | undefined): boolean {
  if (!title || !brief) return false;
  const t = fold(title);
  const b = fold(brief);
  return !!t && (t === b || b.startsWith(t) || t.startsWith(b.slice(0, 40)));
}

/** A child's brief by its id, own keys only. */
const briefOf = (state: SuperState, sid: string): string | undefined =>
  (Object.prototype.hasOwnProperty.call(state.children, sid) ? state.children[sid].brief : undefined);

function remoteContainer(c: SuperState['containers'][number], tunnelHost: string | null, brief?: string, name?: string): RemoteContainer {
  // A chat card keeps a title of its own; one written from the brief is named as the digest names it.
  const title = c.kind !== 'chat' ? c.title
    : c.title && !titleFromBrief(c.title, brief) ? c.title.slice(0, 80) : (name || undefined);
  const base: RemoteContainer = {
    id: c.id, kind: c.kind, shape: c.shape, place: c.place,
    ...(c.size ? { size: c.size } : {}),
    ...(c.sizeBy ? { sizeBy: c.sizeBy } : {}),
    ...(c.pos ? { pos: { x: c.pos.x, y: c.pos.y } } : {}),
    ...(title ? { title } : {}),
    ...(c.min ? { min: true as const } : {}),
    ...(c.heldAt !== undefined ? { heldAt: c.heldAt } : {}),
  };
  switch (c.kind) {
    case 'chat':
    case 'team':
      return ID_RE.test(c.ref) ? { ...base, ref: c.ref } : base;
    case 'agenda':
      return { ...base, ref: 'agenda' };
    case 'member':
      // A member's own card (plan r4 K7): its sub-type only, nothing else rides.
      return { ...base, ref: c.ref };
    case 'web': {
      // A page the Super presented from the project (`present plan.html`): a project-relative
      // file the remote screen reads through its own file route, like a picture (phone stage B).
      const file = relativeRef(c.ref);
      return file ? { ...base, ref: file } : { ...base, ...remoteWeb(c.ref, tunnelHost) };
    }
    case 'browser':
      return { ...base, blocked: 'mac_only' };
    default: {
      if (!PATH_KINDS.has(c.kind)) return { ...base, blocked: 'mac_only' };
      const ref = relativeRef(c.ref);
      // A design card's screens and marks (keys and version numbers only), a board card's place.
      return ref ? { ...base, ref, ...(c.kind === 'whiteboard' ? boardCardFields(c) : {}) } : { ...base, blocked: 'mac_only' };
    }
  }
}

function remoteView(v: SuperState['view']): RemoteView {
  return {
    mode: v.mode,
    ...(v.card ? { card: v.card } : {}),
    ...(v.cards ? { cards: [...v.cards] } : {}),
    ...(v.layout ? { layout: v.layout } : {}),
    ...(v.layoutBy ? { layoutBy: v.layoutBy } : {}),
    ...(v.chat ? { chat: v.chat } : {}),
    // Who set it: the remote stage, like the Mac's, tells a new presentation of the agent's from
    // the server's automatic page and the owner's own view (SuperSurface agentShowsNew).
    ...(v.mode === 'half' && v.auto ? { auto: true as const } : {}),
    ...(v.by === 'owner' ? { by: 'owner' as const } : {}),
  };
}

function remoteChild(sid: string, ch: SuperState['children'][string]): RemoteChild {
  return {
    sessionId: sid, startedAt: ch.startedAt,
    ...(ch.row ? { row: ch.row } : {}),
    ...(ch.finishedAt !== undefined ? { finishedAt: ch.finishedAt } : {}),
    ...(ch.seenAt !== undefined ? { seenAt: ch.seenAt } : {}),
    ...(ch.endedAt !== undefined ? { endedAt: ch.endedAt } : {}),
  };
}

/** How much of a job's last line travels. */
const TEAM_LINE_MAX = 160;

function remoteTeamJob(j: SuperState['team'][number], live: TeamLiveRow | undefined): RemoteTeamJob | null {
  if (!ID_RE.test(j.id) || !ID_RE.test(j.member)) return null;
  return {
    id: j.id, member: j.member, runId: j.runId, startedAt: j.startedAt,
    status: live?.status ?? (j.queued ? 'queued' : 'running'),
    lastLine: (live?.lastLine ?? '').slice(0, TEAM_LINE_MAX),
    ...(live?.sessionId ? { sessionId: live.sessionId } : {}),
    ...(live?.resumable ? { resumable: true as const } : {}),
  };
}

/** The remote stage of `state`. Pure: `vault` is the project's registered name, `tunnelHost` the
 *  tunnel's own hostname (a web card pointing back at it is the Mac's own pages), `teamLive` what
 *  each team card's job says now (`teamLiveRows`, the caller reads the threads). */
export function superRemoteView(
  state: SuperState, vault: string, tunnelHost: string | null, rotating = false,
  teamLive: Record<string, TeamLiveRow> | undefined = undefined,
): SuperRemoteView {
  const digest = superDigest(state);
  // The remote stage carries no Later list: a row he put off stays off its Waiting (the digest
  // keeps it for the phone's Later group).
  const later = new Set(digest.later.map((e) => e.key));
  const waiting = digest.waiting.filter((w) => !later.has(`q:${w.id}`));
  const head = ownerHead(state);
  // The agenda's child names: the digest's, the same the `super_digest` frame carries.
  const names: Record<string, string> = { ...digest.names };
  const children: Record<string, RemoteChild> = {};
  for (const [sid, ch] of Object.entries(state.children)) if (ID_RE.test(sid)) children[sid] = remoteChild(sid, ch);
  const groups: RemoteGroup[] = state.groups.map((g) => ({
    id: g.id, name: g.name, cards: [...g.cards], place: g.place, ...(g.pos ? { pos: { x: g.pos.x, y: g.pos.y } } : {}),
  }));
  const cards = new Set(state.containers.filter((c) => c.kind === 'team').map((c) => c.ref));
  const team = state.team.filter((j) => cards.has(j.id)).map((j) => remoteTeamJob(j, teamLive?.[j.id])).filter((j): j is RemoteTeamJob => j !== null);
  return {
    vault,
    session: state.session,
    enabled: state.enabled,
    containers: state.containers.map((c) => (c.kind === 'chat' ? remoteContainer(c, tunnelHost, briefOf(state, c.ref), childDigestName(state, c.ref)) : remoteContainer(c, tunnelHost))),
    groups,
    view: remoteView(state.view),
    children,
    pad: digest.pad,
    waiting,
    ownerBatches: digest.ownerBatches,
    names,
    ...(team.length ? { team } : {}),
    head: head ? { item: head.id, kind: head.kind, text: waiting.find((w) => w.id === head.id)?.text ?? '' } : null,
    ...(state.presentQueue?.items.length ? {
      presentQueue: {
        items: state.presentQueue.items.map((i) => ({ id: i.id, cards: [...i.cards], ...(i.ask ? { ask: i.ask } : {}) })),
        seen: state.presentQueue.seen,
        ...(state.presentQueue.showing ? { showing: state.presentQueue.showing } : {}),
      },
    } : {}),
    ...(rotating ? { rotating: true as const } : {}),
  };
}
