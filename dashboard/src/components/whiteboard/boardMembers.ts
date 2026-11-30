/**
 * The AI Team section of the board box's mode menu (plan tahta-uye-sohbet M4, Decisions 6, 9, 11):
 * who is listed, in which order and state, and how a refused member send reads. Pure, so root
 * vitest pins it; `BoardSuperField.tsx` draws it.
 */
import type { MemberSendRefusal } from '../../lib/superPageBridge';
import type { MemberPickState } from './quickEditLogic';

/** The roster fields a row reads (`AgentSummary` from `/api/agents`). */
export interface RosterAgent {
  slug: string;
  title: string;
  summary?: string | null;
  roleLine?: string;
  hasPhoto?: boolean;
  face?: unknown;
  scope?: 'project' | 'global';
  enabled?: boolean;
  approvedToRun?: boolean;
  readOnly?: boolean;
}

export type MemberRowState = 'ready' | 'off' | 'waiting';

export interface MemberRow {
  slug: string;
  title: string;
  /** Its one-line field: the owner's summary, else the first line of its prompt. */
  field: string;
  hasPhoto: boolean;
  face: unknown;
  scope: 'project' | 'global';
  state: MemberRowState;
}

/** A member's state: off (its AI Team switch), waiting (its approval card), else ready. */
export function memberState(a: Pick<RosterAgent, 'enabled' | 'approvedToRun'>): MemberRowState {
  if (a.enabled === false) return 'off';
  if (a.approvedToRun === false) return 'waiting';
  return 'ready';
}

/** Every member he can talk to: a teammate's (read-only) is left out; project members first,
 *  then global ones, each group by title. No count limit (the menu scrolls). */
export function memberRows(agents: readonly RosterAgent[] | null | undefined): MemberRow[] {
  const rows = (agents ?? []).filter((a) => !a.readOnly && typeof a.slug === 'string' && a.slug).map((a): MemberRow => ({
    slug: a.slug,
    title: a.title || a.slug,
    field: (a.summary ?? '').trim() || (a.roleLine ?? '').trim(),
    hasPhoto: !!a.hasPhoto,
    face: a.face,
    scope: a.scope === 'global' ? 'global' : 'project',
    state: memberState(a),
  }));
  const rank = (r: MemberRow) => (r.scope === 'project' ? 0 : 1);
  return rows.sort((x, y) => rank(x) - rank(y) || x.title.localeCompare(y.title));
}

/** The picked member as the box reads it (Decision 11): `loading` until the roster answers,
 *  `gone` when it answered without that member. */
export function memberPickState(rows: readonly MemberRow[] | undefined, slug: string | null): MemberPickState {
  if (!slug) return 'gone';
  if (rows === undefined) return 'loading';
  const row = slug ? rows.find((r) => r.slug === slug) : undefined;
  return row ? row.state : 'gone';
}

/** A refused member send in the owner's words (key under `board.members.*`, `{name}` filled). */
export function memberRefusalKey(reason: MemberSendRefusal): string {
  switch (reason) {
    case 'off': return 'board.members.refused.off';
    case 'unapproved': return 'board.members.refused.waiting';
    case 'missing':
    case 'not_owner': return 'board.members.refused.gone';
    case 'unavailable': return 'board.members.refused.unavailable';
    default: return 'board.members.refused.open';
  }
}

/** What a refused member send does: its note (the refusal's words) and his words back. Never
 *  a mark, never a later write. */
export function memberRefusal(reason: MemberSendRefusal, name: string, t: (key: string) => string): { note: string; giveBack: true; mark: false } {
  return { note: t(memberRefusalKey(reason)).replace('{name}', name), giveBack: true, mark: false };
}
