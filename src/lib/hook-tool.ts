/**
 * Which tool a hook process is printing for (Track T W3): set once by `hook … --format codex`,
 * read by the snapshot's per-tool ceiling and the prompt hook. Process memory, never the
 * environment: a hook's children (a background sleep, a headless Claude run) must not inherit it,
 * or a Claude session would print for Codex.
 */
import type { ToolId } from './agent-runtime/contract.js';

/** The `--format` tool (a stored id, `codex` or `antigravity`), or null on Claude. */
let tool: ToolId | null = null;

export function setHookTool(t: ToolId | null): void { tool = t; }
export function hookTool(): ToolId | null { return tool; }
