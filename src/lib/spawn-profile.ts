/**
 * The session kind a spawn names for its SessionStart hook (plan baslangic-baglami C1).
 *
 * The server writes both variables into a Super's delegated child's environment: the profile and
 * the ONE conversation id it applies to. Every process that child starts (the auto-sleep its Stop
 * hook spawns, an automation run, a peer session, a builder, a nested `claude -p`) inherits the
 * environment but runs its own session id, so it opens with today's full context by this rule.
 */
export const SPAWN_PROFILE_ENV = 'DREAMCONTEXT_SPAWN_PROFILE';
export const SPAWN_SESSION_ENV = 'DREAMCONTEXT_SPAWN_SESSION';

export type SnapshotProfile = 'child' | 'full';

/**
 * `child` only when this hook prints for Claude, the profile is `child` and the hook's own
 * `session_id` equals the id the server bound it to; anything else (absent, another value, no
 * session id, a different id, two empty values) is `full`.
 */
export function hookSnapshotProfile(
  env: Readonly<Record<string, string | undefined>>,
  sessionId: string,
  claudeHook: boolean,
): SnapshotProfile {
  if (!claudeHook || !sessionId) return 'full';
  if (env[SPAWN_PROFILE_ENV] !== 'child') return 'full';
  const bound = env[SPAWN_SESSION_ENV] ?? '';
  return bound !== '' && bound === sessionId ? 'child' : 'full';
}
