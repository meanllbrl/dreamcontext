import { join } from 'node:path';
import { getAgent } from '../agents/store.js';
import { faceOf, type AgentFace } from '../agents/figure.js';
import { memberSummaries, phoneMemberRow } from './member-summary.js';
import { readReadMarks, unseenReplies } from './read-marks.js';
import { superRowFacts } from './row-facts.js';
import { readSuperState, superEntry } from './store.js';
import { memberPhotoStamp, projectLogoStamp } from './phone-pictures.js';
import { initialsOf, type FaceLook } from '../threads/widget-rows.js';

/**
 * The agents of the phone's Chats list as the Home Screen agents widget draws them (plan
 * threads-sohbet-listesi C1, D1-D4): each project's Super (its project logo) and its AI Team members
 * (project and global agents, each with its photo or figure), with the SAME facts the Chats list and
 * the Mac side menu draw: unread = the replies he has not read, asking = it waits on him.
 *
 * The facts come from the very primitives `GET /api/agent/live-chats` reads (`superRowFacts` +
 * the read line for a Super, `memberSummaries` for a member), and the phone's own filter applies
 * (`activityRows`: a disabled member is no chat, nor is one whose only work is the Super's and who
 * never worked). Nothing here names a path or a message: names, counts and picture stamps only.
 */

export type PhoneAgentKind = 'super' | 'member';

export interface PhoneAgentRow {
  kind: PhoneAgentKind;
  vault: string;
  /** The member's slug; the Super's is `super`. */
  slug: string;
  name: string;
  unread: number;
  asking: boolean;
  /** Newest activity (ms), 0 = none. */
  at: number;
  /** A member's photo stamp, when it has one. */
  photo?: number;
  /** A member's figure (what a missing photo falls back to). */
  face?: AgentFace;
  /** The Super's project logo stamp, when the project has one. */
  logo?: number;
}

export interface AgentFaceRow {
  /** `super:<vault>` or `member:<vault>:<slug>`. */
  id: string;
  kind: PhoneAgentKind;
  vault: string;
  slug: string;
  name: string;
  unread: number;
  asking: boolean;
  at: number;
  photo?: number;
  face?: AgentFace;
  logo?: number;
  /** What a tap opens in the phone app: `#chat/<vault>/super` or `#chat/<vault>/member/<slug>`. */
  open: string;
}

/** The phone's deep link a face opens (C5's grammar). */
export function chatLink(kind: PhoneAgentKind, vault: string, slug: string): string {
  return kind === 'super' ? `#chat/${encodeURIComponent(vault)}/super` : `#chat/${encodeURIComponent(vault)}/member/${slug}`;
}

/**
 * The widget's faces, in the Chats list's order (D3): waiting on him first, then unread, then the
 * newest activity; a tie keeps the name order, so two reads draw the same grid. Pure.
 */
export function agentFaces(rows: readonly PhoneAgentRow[]): AgentFaceRow[] {
  const rank = (r: PhoneAgentRow) => (r.asking ? 0 : r.unread > 0 ? 1 : 2);
  return [...rows]
    .map((r): AgentFaceRow => ({
      id: r.kind === 'super' ? `super:${r.vault}` : `member:${r.vault}:${r.slug}`,
      kind: r.kind, vault: r.vault, slug: r.slug, name: r.name,
      unread: Math.max(0, Math.floor(r.unread) || 0), asking: !!r.asking, at: r.at > 0 ? r.at : 0,
      ...(r.photo !== undefined ? { photo: r.photo } : {}),
      ...(r.face ? { face: r.face } : {}),
      ...(r.logo !== undefined ? { logo: r.logo } : {}),
      open: chatLink(r.kind, r.vault, r.slug),
    }))
    .sort((a, b) => rank(a) - rank(b) || b.at - a.at || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The most faces a widget draws (large: 4x4); the rest are counted in `more`. */
export const MAX_AGENT_FACES = 16;

/** One face of the agents widget, as the in-app board draws it (the Threads face look, C1). */
export interface AgentsWidgetFace {
  id: string;
  kind: PhoneAgentKind;
  vault: string;
  slug: string;
  name: string;
  /** Replies he has not read in that chat (a red count). */
  n: number;
  /** The agent waits on him (an orange "!"). */
  asking: boolean;
  look: FaceLook;
  open: string;
}

export interface AgentsWidgetModel { faces: AgentsWidgetFace[]; more: number }

/** The widget's model: the first {@link MAX_AGENT_FACES} faces with their look, the rest counted. Pure. */
export function agentsWidgetModel(faces: readonly AgentFaceRow[]): AgentsWidgetModel {
  const look = (f: AgentFaceRow): FaceLook => {
    if (f.kind === 'member' && f.photo !== undefined) return { photo: { slug: f.slug, stamp: f.photo }, ...(f.face ? { figure: f.face } : {}) };
    if (f.kind === 'member' && f.face) return { figure: f.face };
    if (f.kind === 'super' && f.logo !== undefined) return { logo: { project: f.vault, stamp: f.logo } };
    return { initials: initialsOf(f.name), tone: toneOf(f.name) };
  };
  return {
    faces: faces.slice(0, MAX_AGENT_FACES).map((f) => ({
      id: f.id, kind: f.kind, vault: f.vault, slug: f.slug, name: f.name, n: f.unread, asking: f.asking, look: look(f), open: f.open,
    })),
    more: Math.max(0, faces.length - MAX_AGENT_FACES),
  };
}

function toneOf(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return h % 8;
}

/** A member's display name: its roster title, else its slug with the dashes as spaces (the phone's `memberName`). */
export function memberDisplayName(slug: string, title: string | undefined | null): string {
  const t = title?.trim();
  if (t) return t;
  const s = slug.replace(/-+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : slug;
}

/** The phone Chats list's rule (`activityRows`): a disabled member is no chat, nor is one whose
 *  only work is the Super's and who never worked or asked. Pure. */
export function memberShown(m: { enabled?: boolean; superOnly?: boolean; lastAt?: number; asking?: boolean; approval?: boolean }): boolean {
  if (m.enabled === false) return false;
  return !(m.superOnly && !(m.lastAt && m.lastAt > 0) && !m.asking && !m.approval);
}

/** Every agent of these projects the phone's Chats list shows (I/O; one unreadable part costs only itself). */
export async function phoneAgentRows(vaults: ReadonlyArray<{ name: string; path: string }>, opts: { sanitize?: Parameters<typeof readSuperState>[2] } = {}): Promise<PhoneAgentRow[]> {
  const out: PhoneAgentRow[] = [];
  for (const v of vaults) {
    const ctx = join(v.path, '_dream_context');
    // The Super: listed while the project is handed over (`phoneLiveChats` lists only those).
    try {
      const idx = superEntry(ctx);
      if (idx.session && idx.enabled) {
        const state = await readSuperState(ctx, opts.sanitize).catch(() => null);
        const marks = await readReadMarks(ctx).catch(() => null);
        const facts = state ? superRowFacts(state) : null;
        const logo = projectLogoStamp(ctx);
        out.push({
          kind: 'super', vault: v.name, slug: 'super', name: v.name,
          unread: facts ? unseenReplies(marks) : 0, asking: !!facts?.asking,
          at: marks?.lastLine?.at ?? 0,
          ...(logo !== undefined ? { logo } : {}),
        });
      }
    } catch { /* this project's Super costs only its face */ }
    const members = await memberSummaries(ctx, opts.sanitize).catch(() => []);
    for (const raw of members) {
      const m = phoneMemberRow(raw);
      if (!memberShown(m)) continue;
      let title: string | undefined;
      let face: AgentFace | undefined;
      try { const a = getAgent(ctx, m.slug); title = a?.title; face = faceOf(m.slug, a?.face ?? null); } catch { /* the slug names it */ }
      const photo = memberPhotoStamp(ctx, m.slug);
      out.push({
        kind: 'member', vault: v.name, slug: m.slug, name: memberDisplayName(m.slug, title),
        unread: Math.max(0, m.unread ?? 0), asking: !!(m.asking || m.approval),
        at: m.lastAt && m.lastAt > 0 ? m.lastAt : 0,
        ...(photo !== undefined ? { photo } : {}),
        ...(face ? { face } : {}),
      });
    }
  }
  return out;
}
