// A leaf: the recall judge reads these inside the prompt hook and must not pull the bridge in with them.
/** A hook that would block the owner's turn longer than this is skipped for that turn. */
export const PROMPT_HOOK_TIMEOUT_MS = 15_000;
/**
 * A Gemini chat waits longer (owner's pick, 2026-12-22): its recall judge alone takes 16-18 s (~4 s to unpack
 * the agent, the rest the model's answer), so under 15 s it never answered.
 */
export const GEMINI_PROMPT_HOOK_TIMEOUT_MS = 30_000;
export const promptHookTimeoutMs = (tool?: string): number => (tool === 'antigravity' ? GEMINI_PROMPT_HOOK_TIMEOUT_MS : PROMPT_HOOK_TIMEOUT_MS);
