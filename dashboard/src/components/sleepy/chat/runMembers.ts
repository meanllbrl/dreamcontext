import { useMemo } from 'react';
import { useAgents, type AgentSummary } from '../../../hooks/useAgents';
import type { RunMember, SubAgentRun } from './chatEntities';

/**
 * The ONE place a chat run becomes an AI Team member. A chat that hands work to a member calls
 * it by its slug (`subagent_type: <slug>`, or `claude -p --agent <slug>`); the roster
 * (`GET /api/agents`) lists this project's members AND this machine's global ones, so a global
 * member resolves exactly like a project one. Every surface (the party card and its headline,
 * the rail, the team board, the report, the drill-in, the tray) reads `run.member` instead of
 * re-deriving identity, and a run no member matches stays the plain role character it was.
 */

const AGENT_FLAG_RE = /(?:^|\s)--agent(?:=|\s+)["']?([A-Za-z0-9._-]+)/;

/** The slug a run was called as: its typed dispatch, else a headless run's `--agent`. */
export function calledSlug(run: Pick<SubAgentRun, 'subagentType' | 'command'>): string | null {
  const type = run.subagentType?.trim();
  if (type) return type;
  // Quoted text (a prompt) is not an argument: `claude -p "use --agent foo"` names no agent.
  // A quoted VALUE of `--agent` itself (`--agent "kerem"`) stays.
  const args = run.command?.replace(/(--agent(?:=|\s+))?("(?:[^"\\]|\\.)*"|'[^']*')/g, (m, flag) => (flag ? m : ' '));
  const named = args ? AGENT_FLAG_RE.exec(args)?.[1] : undefined;
  return named ?? null;
}

type RosterRow = Pick<AgentSummary, 'slug' | 'title' | 'hasPhoto'> & Partial<Pick<AgentSummary, 'roleLine' | 'face'>>;

function asMember(a: RosterRow): RunMember {
  return {
    slug: a.slug,
    title: a.title.trim() || a.slug,
    hasPhoto: a.hasPhoto,
    ...(a.roleLine ? { roleLine: a.roleLine } : {}),
    ...(a.face ? { face: a.face } : {}),
  };
}

/** Each run with the member it was called as, when the roster has one. Same array when none
 *  changes, so a memo downstream keeps its identity. */
export function withMembers(runs: SubAgentRun[], roster: readonly RosterRow[] | undefined): SubAgentRun[] {
  if (!roster || roster.length === 0) return runs;
  // Exact: slugs are lowercase, and a built-in type (`Explore`, `Plan`) is never a member's.
  const bySlug = new Map(roster.map((a) => [a.slug, a]));
  let changed = false;
  const out = runs.map((run) => {
    const slug = calledSlug(run);
    const row = slug ? bySlug.get(slug) : undefined;
    if (!row) return run;
    changed = true;
    return { ...run, member: asMember(row) };
  });
  return changed ? out : runs;
}

/** {@link withMembers} against the live roster. */
export function useRunMembers(runs: SubAgentRun[]): SubAgentRun[] {
  const roster = useAgents().data;
  return useMemo(() => withMembers(runs, roster), [runs, roster]);
}
