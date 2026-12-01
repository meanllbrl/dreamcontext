/**
 * Our text in Gemini's words (C1 row 15). The briefing, the prompt hook's lines, the recipes and
 * the skill files are written for Claude Code ("the Skill tool", "the Agent tool with
 * subagent_type X", "model opus"); on the Antigravity agent a sub-agent is `invoke_subagent` with
 * a `subagent_name`, and a skill is a file it opens. Moved here from `tool-text.ts`, unchanged.
 *
 * Only OUR text is rewritten; the owner's brain is data and never passes through here.
 * Also the D6 notice wording (the shape lives in core, the words here).
 */
const MODELS = '(?:opus|sonnet|haiku|fable)';

/** Ordered: the longer phrase first, so a shorter rule never splits it. */
export const GEMINI_TEXT_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [new RegExp(`\\(Agent tool, model ${MODELS}, `, 'gi'), '(invoke_subagent, '],
  [new RegExp(`(?<![-\\w])model ${MODELS}, `, 'gi'), ''],
  [new RegExp(`, model ${MODELS}\\b`, 'gi'), ''],
  [new RegExp(`(?<![-\\w])\\(model ${MODELS}\\)`, 'gi'), ''],
  [/\bvia the Skill tool\b/g, 'by opening its SKILL.md'],
  [/\bthe Skill tool\b/g, 'its SKILL.md'],
  [/\bSkill tool\b/g, 'SKILL.md'],
  [/\bthe Agent tool's\b/g, "invoke_subagent's"],
  [/\bthe Agent tool\b/g, 'invoke_subagent'],
  [/\bAgent tool\b/g, 'invoke_subagent'],
  [/\bsubagent_type\b/g, 'subagent_name'],
  [/\bthe Bash tool's `timeout: 600000`/g, 'a 10-minute command timeout'],
  [/\bthe Bash tool's run_in_background\b/g, 'a background shell'],
  // No EnterWorktree on this tool: a worktree is made in the shell and declared (TABLO row 39).
  [/\bPrefer the EnterWorktree tool\./g, 'There is no worktree tool here: make one with `git worktree add`, work in it, and declare it with the `checkout` block.'],
];

/** `s` with Claude's tool and model names replaced by Gemini's. Pure. */
export function geminiText(s: string): string {
  let out = s;
  for (const [re, to] of GEMINI_TEXT_RULES) out = out.replace(re, to);
  return out;
}

/** D6's grey line for a capacity fallback (Turkish user copy). */
export function geminiCapacityLine(from: string, to: string, effort: string | null): string {
  return `${from} şu an Google tarafında kapasite vermiyor; bu tur ${to}${effort ? ` (${effort})` : ''} ile cevaplandı.`;
}

/** D6's grey line for a limit move to another account (Turkish user copy). */
export function geminiLimitLine(from: string, to: string): string {
  return `${from} hesabının sınırı doldu; bu tur ${to} ile cevaplandı.`;
}

/** D6's picker footer for a marked model. */
export const geminiCapacityFooter = (model: string): string => `${model} 15 dakika sonra yeniden denenir`;
