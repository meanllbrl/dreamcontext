/**
 * Codex policy starts (plan codex-her-yerde D1, D3, D4): which surfaces take the policy, which
 * Codex mode a policy maps to, and which named verbs the bridge may admit on an ask.
 *
 * Light: the bridge's answerer reads this on every ask, so it imports no feature module.
 */
import { SUPER_VERB_ALLOWED, TASK_DOER_ALLOWED, TASK_REVIEWER_ALLOWED } from '../../../agents/permission.js';
import type { SurfacePolicy } from '../../contract.js';

/**
 * D1: the five surfaces this job opens on Codex take the surface policy; every other Codex start
 * runs exactly as before. A member tab and an agent card open as `chat` with their own flags.
 */
export function codexTakesPolicy(open: { surface: string; memberTab?: boolean; agentCard?: boolean }): boolean {
  if (open.surface === 'super' || open.surface === 'task-step' || open.surface === 'builder' || open.surface === 'card-chat') return true;
  return open.surface === 'chat' && (open.memberTab === true || open.agentCard === true);
}

/** `Bash(dreamcontext tasks deliver:*)` → `dreamcontext tasks deliver`. */
const verbsOf = (allowed: string): string[] => allowed.split(',')
  .map((rule) => /^Bash\((.+?):\*\)$/.exec(rule.trim())?.[1] ?? '')
  .filter(Boolean);

/**
 * D4: the named verbs a Codex policy start's asks may admit, from the constants Claude's launch
 * already uses, never from Claude's `--allowedTools` (empty where Claude runs at Bypass). Every
 * Super (main's or a member's, any pane): `dreamcontext super`; a task step's work or rework: the
 * doer's verbs; its review (`write` denied): the reviewer's; a member tab, an agent card and a
 * builder: none.
 */
export function codexSurfaceVerbs(policy: Pick<SurfacePolicy, 'surface' | 'denied'>): string[] {
  if (policy.surface === 'super') return verbsOf(SUPER_VERB_ALLOWED);
  if (policy.surface === 'task-step') return verbsOf(policy.denied.includes('write') ? TASK_REVIEWER_ALLOWED : TASK_DOER_ALLOWED);
  return [];
}

/**
 * The one note every Codex policy start with named verbs carries (the Super, a task step's work,
 * rework and review): those verbs must leave the sandbox. A sandboxed one is relayed to the host
 * by the CLI itself (host-relay.ts); this line covers a read-only start, which has no relay folder,
 * and any model that runs the verb some other way. Empty when the surface has no verbs.
 */
export function codexEscalationNote(policy: Pick<SurfacePolicy, 'surface' | 'denied'>): string {
  const verbs = codexSurfaceVerbs(policy);
  if (!verbs.length) return '';
  return `Run ${verbs.map((v) => `\`${v} …\``).join(', ')} with escalated permissions when the sandbox refuses them: they write to the dreamcontext brain or talk to the local dreamcontext app, which the sandbox cannot reach.`;
}

/** D3's refusal: a credential read deny is held by the hook alone on Codex, so such a start stays on Claude. */
export const CODEX_READ_DENY_REFUSAL = 'Bu iş kimlik bilgisi okuma yasağı taşıyor; Codex\'te bu yasağı yalnız kanca tutabilir, o yüzden Claude\'da çalışır.';
export const CODEX_SUBAGENT_REFUSAL = 'Bu iş alt ajan yasağı taşıyor; Codex bu yasağı tutamaz, o yüzden Claude\'da çalışır.';

/** Table A's Bypass row, as a policy: everything allowed, nothing denied. */
const isBypassRow = (p: SurfacePolicy): boolean => p.read === 'anywhere' && !p.readDeny && p.write.scope === 'any'
  && p.shell.base === 'all' && p.network && p.mcp && p.subagents && p.denied.length === 0 && p.unlisted === 'allow';

/**
 * D3: the Codex mode a policy start runs in, or its refusal.
 *  - any `readDeny` or denied sub-agents: refused (Codex cannot hold them without the hook);
 *  - interactive and the Bypass row: full access (Codex Bypass), never supervised or headless;
 *  - Codex-equal (shell reads or all, writes in roots or anywhere, neither denied): Codex Auto;
 *  - narrower: Codex's ask-every-command mode (`default`, approval `untrusted`).
 */
export function codexModeFor(policy: SurfacePolicy): { mode: string } | { refused: string } {
  if (policy.readDeny) return { refused: CODEX_READ_DENY_REFUSAL };
  if (policy.denied.includes('subagents')) return { refused: CODEX_SUBAGENT_REFUSAL };
  if (policy.run === 'interactive' && isBypassRow(policy)) return { mode: 'bypassPermissions' };
  const equal = (policy.shell.base === 'reads' || policy.shell.base === 'all')
    && (policy.write.scope === 'roots' || policy.write.scope === 'any')
    && !policy.denied.includes('write') && !policy.denied.includes('shell');
  return { mode: equal ? 'auto' : 'default' };
}
