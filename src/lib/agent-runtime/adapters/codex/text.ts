/**
 * Our text in Codex's words (C1 row 15): Codex's sub-agents are `spawn_agent` with an
 * `agent_type`, its skills are files it opens, and a sub-agent's model is the chat's own. Moved
 * here from `tool-text.ts`, unchanged (D7: relocated, not upgraded).
 */
const MODELS = '(?:opus|sonnet|haiku|fable)';

/** Ordered: the longer phrase first, so a shorter rule never splits it. */
export const CODEX_TEXT_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  // A sub-agent's model is Claude's: on Codex the role runs on the chat's own model.
  [new RegExp(`\\(Agent tool, model ${MODELS}, `, 'gi'), '(spawn_agent, '],
  [new RegExp(`(?<![-\\w])model ${MODELS}, `, 'gi'), ''],
  [new RegExp(`, model ${MODELS}\\b`, 'gi'), ''],
  [new RegExp(`(?<![-\\w])\\(model ${MODELS}\\)`, 'gi'), ''],
  [/\bvia the Skill tool\b/g, 'by opening its SKILL.md'],
  [/\bthe Skill tool\b/g, 'its SKILL.md'],
  [/\bSkill tool\b/g, 'SKILL.md'],
  [/\bthe Agent tool's\b/g, "spawn_agent's"],
  [/\bthe Agent tool\b/g, 'spawn_agent'],
  [/\bAgent tool\b/g, 'spawn_agent'],
  [/\bsubagent_type\b/g, 'agent_type'],
  [/\bthe Bash tool's `timeout: 600000`/g, 'a 10-minute command timeout'],
  [/\bthe Bash tool's run_in_background\b/g, 'a background shell'],
  // No EnterWorktree on this tool: a worktree is made in the shell and declared (TABLO row 39).
  [/\bPrefer the EnterWorktree tool\./g, 'There is no worktree tool here: make one with `git worktree add`, work in it, and declare it with the `checkout` block.'],
];

/**
 * D5 branch 1 (measured W1 P4a): a Codex Super at Auto reaches the app only when it asks Codex to
 * run its `dreamcontext super` commands outside the sandbox; the bridge admits that ask with no
 * card (`codexSurfaceVerbs`). Without this line Codex never asks, and the command fails inside.
 */
export const CODEX_SUPER_ESCALATION_LINE = 'Run `dreamcontext super …` commands with escalated permissions (they talk to the local dreamcontext app, which the sandbox cannot reach).';

/** `s` with Claude's tool and model names replaced by Codex's. Pure. */
export function codexText(s: string): string {
  let out = s;
  for (const [re, to] of CODEX_TEXT_RULES) out = out.replace(re, to);
  return out;
}
