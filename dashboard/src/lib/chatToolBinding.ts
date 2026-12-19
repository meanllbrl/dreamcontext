import { isDefaultTool } from './runtimeTools';

/**
 * Which tool a Chat conversation runs on when it is not Claude (Track T: Codex through the T3
 * bridge). Keyed by the conversation's UUID like `chatAgentBinding.ts`, for the same reason: every
 * respawn (Resume, a mode or permission switch, a reconnect) swaps the tab's session object but
 * keeps the conversation, so `createChatSession` reads the tool here and each path carries it.
 * A relaunch rebuilds it from the saved roster's `tool` before the first spawn.
 *
 * A tool is its wire id as `/api/agent-runtime/tools` lists it (data, plan gemini-esitlik D2);
 * `''` is the default tool. Nothing here knows any tool by name.
 */
export type ChatTool = string;

/** A tool's wire id (`/api/agent-runtime/tools`), never `''`. */
export type BoundTool = string;

const bindings = new Map<string, BoundTool>();

/** Bind `claudeId` to `tool`, or back to the default tool with `''` (or the default's own id). */
export function bindChatTool(claudeId: string, tool: ChatTool): void {
  if (tool && !isDefaultTool(tool)) bindings.set(claudeId, tool);
  else bindings.delete(claudeId);
}

/** The tool `claudeId` runs on, or `''` for Claude. */
export function chatToolFor(claudeId: string): ChatTool {
  return bindings.get(claudeId) ?? '';
}

/** Super conversations whose wanted tool cannot lead a Super, so they started on the default
 *  tool (plan codex-her-yerde D12): the pane draws one grey line. Keyed like the bindings. */
const cannotLead = new Set<string>();

/** Record (or clear) that `claudeId`'s Super started on the default tool because its own cannot lead. */
export function noteSuperCannotLead(claudeId: string, yes: boolean): void {
  if (yes) cannotLead.add(claudeId);
  else cannotLead.delete(claudeId);
}

/** Whether `claudeId`'s Super started on the default tool because its own cannot lead. */
export function superCannotLead(claudeId: string): boolean {
  return cannotLead.has(claudeId);
}

/** The `&tool=` URL part for `claudeId` ('' for Claude, so a Claude URL stays byte-identical). */
export function chatToolParam(claudeId: string): string {
  const tool = chatToolFor(claudeId);
  return tool ? `&tool=${tool}` : '';
}

/** Instance-bus event: open a NEW chat on `tool`, from a surface that cannot switch its own
 *  (the Super Agent, an agent-bound chat). AgentSurface owns the tabs, so it answers. */
export const OPEN_TOOL_CHAT_EVENT = 'dreamcontext-open-tool-chat';
export interface OpenToolChatDetail { tool: BoundTool }
