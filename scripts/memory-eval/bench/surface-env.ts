// The surface profiles (plan hafiza-en-iyi C5): the environment variables the app sets on the
// session a turn ran in, one row per surface, each variable with the source line that sets it
// (read at main/dev ca552ecbf). A replay hands the row to hookEnv() as its `profile`; hookEnv applies
// HOME, PATH and the isolation switches after it, so a row can never move the shim off PATH (SG3).
//
// Exports (stable):
//   SURFACE_PROFILES                 name -> { vars, sources, note }
//   PROFILE_ALIASES                  a Case.surface name used as a profile name -> the profile it means
//   surfaceProfile(name)             the row's variables, or throws UnknownProfile
//   validateProfiles(rows?)          throws when a row names a key hookEnv reserves (run at load)
//
// What is deliberately NOT in any row:
//   - PATH: the app sets it on every surface (agent-chat.ts:3077 `PATH: claudeAwarePath()`,
//     agent-terminal.ts:1426), but a replay's PATH is the bin folder first; a PATH row would let a judge
//     call reach the real `claude` with no booking (r3 security).
//   - the spawn markers (session-origin.ts SPAWN_ENV_KEYS): a marker downgrades the cloud tier to local
//     (recall-cloud-config.ts resolvePromptTier) and the owner's own turns never carry one.
//   - DREAMCONTEXT_SERVER_PID: a run-time value (the harness's own pid, so the hook's nested-claude walk
//     stops at the harness the way it stops at the app's server); replay.ts passes it as `extra`.
//   - DREAMCONTEXT_RECALL_MODE (agent-chat.ts:662 recallEnvFor): set only on the Assistant and on a
//     delegated chat of a `haiku` vault; neither is a measured surface.

import { RESERVED_KEYS } from './hook-env.js';

export interface SurfaceProfile {
  vars: Readonly<Record<string, string>>;
  /** Per variable: the file and line (at ca552ecbf) that sets it on that surface. */
  sources: Readonly<Record<string, string>>;
  note: string;
}

export class UnknownProfile extends Error {}

/** A synthetic pinned-tab id: the app sets the tab's roster id; the hook only checks it is there. */
const TAB = 'bench-tab-0001';
/** A synthetic member slug for the member surfaces (fictional cast only). */
const MEMBER = 'bench-member';

const CHAT_SRC = 'src/server/routes/agent-chat.ts:3077 childEnv';
const QUESTION_SRC = 'src/server/routes/agent-chat.ts:205 CHAT_QUESTION_ENV (spread into childEnv:3077)';
const TAB_SRC = 'src/lib/session-origin.ts:99 tabSessionEnv (tabEnv in agent-chat.ts:3077 and agent-terminal.ts:1426)';

const chatBase = (o: { route: '' | 'super' | 'offer'; crew: '' | '1'; memberSuper?: string; memberCrew?: string }): Record<string, string> => ({
  CLAUDE_CODE_QUESTION_EXTENDED: '1',
  CLAUDE_CODE_QUESTION_PREVIEW_FORMAT: 'html',
  DREAMCONTEXT_TAB_SESSION: TAB,
  DREAMCONTEXT_CHAT_TAB: '1',
  DREAMCONTEXT_TEAM_ROUTE: o.route,
  DREAMCONTEXT_SUPER_CREW: o.crew,
  DREAMCONTEXT_MEMBER_SUPER: o.memberSuper ?? '',
  DREAMCONTEXT_MEMBER_CREW: o.memberCrew ?? '',
});

const chatSources: Record<string, string> = {
  CLAUDE_CODE_QUESTION_EXTENDED: QUESTION_SRC,
  CLAUDE_CODE_QUESTION_PREVIEW_FORMAT: QUESTION_SRC,
  DREAMCONTEXT_TAB_SESSION: TAB_SRC,
  DREAMCONTEXT_CHAT_TAB: `${CHAT_SRC} (always '1' or '', the Assistant and cards '')`,
  DREAMCONTEXT_TEAM_ROUTE: 'src/server/routes/agent-chat.ts:3061 teamRoute (super | offer | \'\')',
  DREAMCONTEXT_SUPER_CREW: 'src/server/routes/agent-chat.ts:3066 superCrewEnv (SUPER_CREW_ENV, automations/types.ts:1220)',
  DREAMCONTEXT_MEMBER_SUPER: 'src/server/routes/agent-chat.ts:3068 memberSuperEnv (MEMBER_SUPER_ENV, automations/types.ts:1226)',
  DREAMCONTEXT_MEMBER_CREW: 'src/server/routes/agent-chat.ts:3069 memberCrewEnv (MEMBER_CREW_ENV, automations/types.ts:1229)',
};

export const SURFACE_PROFILES: Readonly<Record<string, SurfaceProfile>> = Object.freeze({
  /** The owner in a Claude Code terminal outside the app: nothing of the app's. */
  terminal: { vars: {}, sources: {}, note: 'a plain Claude Code session: the hook gets only the shell env' },
  /** The owner in an embedded terminal pane of the app (pinned tab). */
  'app-terminal': {
    vars: { DREAMCONTEXT_TAB_SESSION: TAB, TERM: 'xterm-256color' },
    sources: { DREAMCONTEXT_TAB_SESSION: TAB_SRC, TERM: 'src/server/routes/agent-terminal.ts:1426 pty env' },
    note: 'an agent PTY pane of the app',
  },
  /** The owner in an ordinary Chat tab (no routing roster on the spawn: the common case). */
  chat: { vars: chatBase({ route: '', crew: '' }), sources: chatSources, note: 'an ordinary Chat tab' },
  /** An ordinary Chat tab whose routing roster rides the spawn (the team offer line). */
  'chat-offer': { vars: chatBase({ route: 'offer', crew: '' }), sources: chatSources, note: 'a Chat tab with the AI Team routing roster' },
  /** The Super Agent's own chat. */
  super: { vars: chatBase({ route: 'super', crew: '1' }), sources: chatSources, note: 'the Super Agent chat' },
  /** An AI Team member's own Super chat. */
  'member-super': { vars: chatBase({ route: 'super', crew: '1', memberSuper: MEMBER }), sources: chatSources, note: 'a member\'s own Super chat' },
  /** A Super child (a delegated chat). */
  child: { vars: chatBase({ route: '', crew: '1' }), sources: chatSources, note: 'a child chat the Super started' },
  /** A member Super's child. */
  'member-child': { vars: chatBase({ route: '', crew: '1', memberCrew: MEMBER }), sources: chatSources, note: 'a child of a member\'s Super' },
  /** A Codex session: the hook runs with `--format codex` and none of the app's chat variables. */
  codex: { vars: {}, sources: {}, note: 'a Codex session (hook shape --format codex)' },
});

/**
 * A Case.surface used as its `env` (the miner may not know the exact profile): the profile it means.
 * owner and machine turns arrive mostly in Chat tabs; dispatch turns are a child's first message.
 */
export const PROFILE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  owner: 'chat',
  machine: 'chat',
  member: 'member-super',
  dispatch: 'child',
});

export function validateProfiles(rows: Readonly<Record<string, SurfaceProfile>> = SURFACE_PROFILES): void {
  for (const [name, row] of Object.entries(rows)) {
    for (const k of Object.keys(row.vars)) {
      if (RESERVED_KEYS.includes(k)) throw new Error(`surface profile ${name} may not set ${k}: hookEnv sets it last (isolation, SG2/SG3)`);
      if (/^DREAMCONTEXT_(SPAWNED|AUTOMATION_RUN|AUTOMATION_SLUG|AUTO_SLEEP)$/.test(k)) throw new Error(`surface profile ${name} may not set the spawn marker ${k}`);
      if (Object.keys(row.vars).length && !(k in row.sources)) throw new Error(`surface profile ${name}: ${k} has no source line`);
    }
  }
}

validateProfiles();

/** The variables of the profile a case names (its `env`); an unknown name throws (a problem row, never a guess). */
export function surfaceProfile(name: string): Record<string, string> {
  const key = SURFACE_PROFILES[name] ? name : PROFILE_ALIASES[name];
  const row = key ? SURFACE_PROFILES[key] : undefined;
  if (!row) throw new UnknownProfile(`unknown surface profile ${JSON.stringify(name).slice(0, 60)} (known: ${Object.keys(SURFACE_PROFILES).join(', ')})`);
  return { ...row.vars };
}
