/**
 * The owner at the memory doors from the app (plan hafiza-v2-arayuz D8, C8).
 *
 * The write doors (`runMemoryWrite`, `learnJudged`) read who runs them from the environment:
 * `inAgentSession` (session-id.ts), `ownerProcess` and `sessionMember` (agents/session-member.ts).
 * The dashboard server inherits the environment it was started from, so a server started from a
 * Claude Code terminal carries `CLAUDECODE` and a session id, and the owner's own click in the app
 * would be written as an agent's. A route that has already proven the owner (`refuseUnlessOwnerPage`)
 * calls the door with this copy instead: the same environment without the agent, session, run and
 * member markers those readers look at.
 *
 * Only for a route that passed `refuseUnlessOwnerPage`: this is how the owner's proof reaches the
 * door, never a proof of its own.
 */

/** Every environment marker the doors read to decide "an agent or a member runs this". */
export const AGENT_MARKER_ENVS: readonly string[] = [
  // session-id.ts: inAgentSession, agentSessionId, sessionToolAccount
  'CLAUDE_CODE_SESSION_ID',
  'DREAMCONTEXT_AGENT_TOOL',
  'DREAMCONTEXT_AGENT_ACCOUNT',
  'CODEX_THREAD_ID',
  'CODEX_SESSION_ID',
  'DREAMCONTEXT_TAB_SESSION',
  // agents/instruction-fields.ts: memberActorFromEnv (BACKGROUND_ENVS, CLAUDECODE, the chat marker)
  'CLAUDECODE',
  'DREAMCONTEXT_AGENT_SELF',
  'DREAMCONTEXT_MEMBER_CREW',
  'DREAMCONTEXT_AUTOMATION_RUN',
  'DREAMCONTEXT_SUPER_CREW',
  'DREAMCONTEXT_AGENT_CHAT',
  // agents/session-member.ts: sessionMemberSlug, memberSuperProcess
  'DREAMCONTEXT_RUN_MEMBER',
  'DREAMCONTEXT_MEMBER_SUPER',
  'DREAMCONTEXT_RUN_APP',
];

/** A copy of `env` without the agent and session markers (D8). The input is never changed. */
export function ownerDoorEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const k of AGENT_MARKER_ENVS) delete out[k];
  return out;
}
