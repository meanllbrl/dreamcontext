/**
 * The prompt hook stops short of Claude Code's cancel and prints what it holds: a cancelled hook
 * delivers nothing, the owner's rules included.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PROMPT_HOOK_EXIT_MARGIN_MS, PROMPT_HOOK_TIMEOUT_MS, promptDeadlineDelay } from '../../src/cli/commands/hook.js';

describe('prompt hook deadline', () => {
  it('leaves the exit margin before the installed timeout', () => {
    expect(promptDeadlineDelay(1_000, 1_000)).toBe(PROMPT_HOOK_TIMEOUT_MS - PROMPT_HOOK_EXIT_MARGIN_MS);
    expect(promptDeadlineDelay(1_000, 31_000)).toBe(PROMPT_HOOK_TIMEOUT_MS - PROMPT_HOOK_EXIT_MARGIN_MS - 30_000);
  });

  it('is zero, never negative, once the deadline has passed (a process that was stalled)', () => {
    expect(promptDeadlineDelay(0, PROMPT_HOOK_TIMEOUT_MS)).toBe(0);
    expect(promptDeadlineDelay(0, PROMPT_HOOK_TIMEOUT_MS * 3)).toBe(0);
  });

  it('matches the timeout the installer writes for user-prompt-submit', () => {
    const src = readFileSync(new URL('../../src/cli/commands/install-skill.ts', import.meta.url), 'utf-8');
    const m = /event: 'UserPromptSubmit', name: 'user-prompt-submit'[^}]*timeout: (\d+)/.exec(src);
    expect(m).not.toBeNull();
    expect(Number(m![1]) * 1000).toBe(PROMPT_HOOK_TIMEOUT_MS);
  });
});
