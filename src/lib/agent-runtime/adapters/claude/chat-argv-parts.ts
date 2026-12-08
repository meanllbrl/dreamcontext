/**
 * The shapes of a chat child's argv pieces. They live here, not in the chat server
 * (`server/routes/agent-chat.ts`), so the Claude adapter can name them without its import
 * reaching the server: that edge pulled the whole route into the hook's memory closure
 * (tests/unit/memory-gate-hash.test.ts). The server re-exports both under the same names.
 */

/** The pieces of a chat child's argv, each computed by the spawn (`handleAgentChat`). */
export interface ChatChildArgParts {
  permissionArgs: readonly string[];
  extraArgs: readonly string[];
  allowed: readonly string[];
  settingSources: string | null;
  /** `--plugin-dir <path>`: the first read's app-owned plugin only. */
  pluginArgs?: readonly string[];
  addDirs: readonly string[];
  briefingArg: readonly string[];
  agentsArg: readonly string[];
  idArg: readonly string[];
  model: string;
  effort: string;
  assistantTools: readonly string[];
  superTools: readonly string[];
  deniedArgs: readonly string[];
  assistantSettingArgs: readonly string[];
  mcpArgs: readonly string[];
}

/** The parts of a chat child's argv that carry permission (plan gemini-esitlik D18, C7 rows 11-19). */
export type ChatPermissionParts = Pick<ChatChildArgParts,
  'permissionArgs' | 'extraArgs' | 'allowed' | 'settingSources' | 'addDirs' | 'assistantTools' | 'superTools' | 'deniedArgs' | 'assistantSettingArgs'>;
