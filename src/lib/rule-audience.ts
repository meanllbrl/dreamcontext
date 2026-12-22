/**
 * Who a rule is for (Doc's kural-yeri measurement, 14 Dec): a rule written for the Super Agent
 * reached its children and the AI Team members, and his personal taste reached members working here
 * as guests. Every rule carries its audience (the `audience` tag, or the one derived here) and every
 * delivery keeps only the rules meant for the agent kind that receives it.
 *
 * Derived when none is written:
 *   - a member's own rule: every kind (it rides that member's sessions only anyway);
 *   - a rule whose headline or text opens with "Super" as its subject: the Super Agent only;
 *   - his rule (`me`, `person`): his own agents here (Super, child, this project's member) when every
 *     known path is about him or his agents ({@link HIS_PATHS}: talking or posting for him, running
 *     this project's agents), else every kind (his craft rules: code, design, writing; also an
 *     untagged one, nothing says otherwise);
 *   - a project rule: every kind when every known path is engineering craft (under `engineering/`,
 *     never `engineering/agents`), else his agents of this project. A global member is a guest here:
 *     it brings its own way of working and takes only the craft this code needs.
 *
 * The audience narrows what is SHOWN; it never grants anything. The `act` surface (before something
 * that cannot be taken back) is never filtered.
 */
import { foldAscii } from './fold-ascii.js';
import { splitPaths } from './memory-paths.js';
import { memberSuperProcess } from './automations/types.js';
import { memberScope } from './agents/scope.js';
import { teamRouteOf } from './agents/team-roster.js';
import { isSafeAutomationSlug } from './agents/slot.js';
import { AGENT_KINDS, type AgentKind, type RuleView } from './rules-store.js';

export { AGENT_KINDS, type AgentKind };

const ALL: readonly AgentKind[] = AGENT_KINDS;
const HIS_AGENTS: readonly AgentKind[] = ['super', 'child', 'member'];
const SUPER_ONLY: readonly AgentKind[] = ['super'];

/** True when the text opens with "Super" as its subject ("Super açık…", never "Super'in…"). */
export function opensWithSuper(text: string): boolean {
  const t = foldAscii(text.replace(/^[\s*_`#>\-]+/, '')).toLowerCase();
  return /^super(?:\s+agent)?(?=[\s,:;.]|$)/.test(t) && !/^super\s*['’]/.test(t);
}

const under = (path: string, roots: readonly string[]): boolean => roots.some((r) => path === r || path.startsWith(`${r}/`));

/** The paths about him or his agents: how he is talked to, what goes out for him, how his agents run. */
export const HIS_PATHS = ['communication', 'presentation', 'engineering/agents'] as const;

export type AudienceInput = Pick<RuleView, 'scope' | 'headline' | 'text' | 'paths'> & { audience?: readonly AgentKind[] };

/** The agent kinds a rule is for: the written `audience`, else the one derived (see the file head). */
export function ruleAudience(v: AudienceInput): AgentKind[] {
  const written = (v.audience ?? []).filter((k) => (AGENT_KINDS as readonly string[]).includes(k));
  if (written.length > 0) return [...new Set(written)];
  return derivedAudience(v);
}

/** The audience a rule gets when none is written (what the migration writes). */
export function derivedAudience(v: Omit<AudienceInput, 'audience'>): AgentKind[] {
  if (v.scope === 'member') return [...ALL];
  if (opensWithSuper(v.headline) || opensWithSuper(v.text)) return [...SUPER_ONLY];
  const known = splitPaths(v.paths).known;
  if (v.scope === 'me' || v.scope === 'person') {
    return known.length > 0 && known.every((p) => under(p, HIS_PATHS)) ? [...HIS_AGENTS] : [...ALL];
  }
  return isCraftRule(v) ? [...ALL] : [...HIS_AGENTS];
}

/** Every known path is engineering craft (under `engineering/`, never `engineering/agents`). */
export function isCraftRule(v: Pick<RuleView, 'paths'>): boolean {
  const known = splitPaths(v.paths).known;
  return known.length > 0 && known.every((p) => under(p, ['engineering']) && !under(p, ['engineering/agents']));
}

/**
 * Whether a rule rides a member's TURN (its session start keeps every rule meant for it): only a rule
 * meant for every agent, a guest included (his craft and this code's craft). A member works on its
 * own job; his product rules (the phone, the screens) and how his own agents talk to him stay in its
 * session start and leave its every message. The written audience counts as well as the derived
 * one (the migration writes the derived one, so a written tag is no sign of his intent).
 */
export function ridesMemberTurn(v: AudienceInput, kind: AgentKind | null | undefined): boolean {
  if (kind !== 'member' && kind !== 'global') return true;
  return ruleAudience(v).includes('global');
}

/** Whether the rule reaches an agent of `kind`; a null kind (a terminal, an unknown session) filters nothing. */
export function reaches(v: AudienceInput, kind: AgentKind | null | undefined): boolean {
  return !kind || ruleAudience(v).includes(kind);
}

/** A member as the delivery knows it. */
export interface KindMember { slug: string; scope: 'global' | 'project' }

const memberKind = (m: KindMember): AgentKind => (m.scope === 'global' ? 'global' : 'member');

/**
 * The kind of agent this session is: a member (resolved, or named by its own Super chat's marker
 * alone: an audience read only narrows, so it may trust the marker identity checks do not), the
 * Super Agent (`DREAMCONTEXT_TEAM_ROUTE=super`), a Super child (`DREAMCONTEXT_SUPER_CREW` set, not
 * the Super), else null: a terminal or a session nobody marked gets every rule, as before.
 */
export function sessionAgentKind(env: NodeJS.ProcessEnv, member: KindMember | null | undefined, contextRoot?: string | null, home?: string): AgentKind | null {
  if (member) return memberKind(member);
  const marked = (memberSuperProcess(env) ?? env.DREAMCONTEXT_MEMBER_SUPER ?? '').trim();
  if (marked && contextRoot && isSafeAutomationSlug(marked)) {
    try {
      const scope = memberScope(contextRoot, marked, home);
      if (scope) return scope === 'global' ? 'global' : 'member';
    } catch { /* not a member here: fall through */ }
  }
  if (teamRouteOf(env.DREAMCONTEXT_TEAM_ROUTE) === 'super') return 'super';
  if (env.DREAMCONTEXT_SUPER_CREW) return 'child';
  return null;
}

/** The kind of a sub-agent this session dispatches: its member's kind, else a child. */
export function subAgentKind(member: KindMember | null | undefined): AgentKind {
  return member ? memberKind(member) : 'child';
}
