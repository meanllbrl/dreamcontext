import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SUBAGENT_DISPATCH_AUTHORIZATION } from '../../src/cli/commands/hook.js';
import { buildSleepPrompt, buildSleepPromptV1 } from '../../src/server/routes/launcher.js';

/**
 * SPEC — sub-agent dispatch survives the injected "don't call the AgentTool" line.
 *
 * Claude Code ≥2.1.220 appends two lines to the system prompt of every Opus 5
 * session (binary constant, remote key `tengu_heron_brook`, gated on the
 * `opus_5_prompt_bundle` — no user-facing setting disables it):
 *
 *     Do not call the AgentTool unless the user requested it
 *     Do not use workflows or deep-research unless the user requested it
 *
 * That outranks SKILL.md, and sleep silently degraded to running every specialist
 * INLINE — losing the disjoint-file-domain no-stomp guarantee and the per-agent
 * context budget in one go. The fix routes the request through the three surfaces
 * the CLI actually accepts as "the user": the UserPromptSubmit hook (which Claude
 * Code's own system prompt says to treat as coming from the user), and the two
 * launcher prompts, which ARE literal user turns.
 *
 * These assertions are deliberately about the CONTRACT, not the wording: each
 * surface must name the Agent-tool dispatch and forbid the inline fallback. Reword
 * freely; keep those two claims.
 */

const repoRoot = join(import.meta.dirname, '..', '..');
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf-8');

describe('sub-agent dispatch authorization', () => {
  describe('UserPromptSubmit hook line', () => {
    it('names the escape hatch the injected instruction actually offers', () => {
      // The injected line permits dispatch "unless the user requested it" — the
      // authorization has to assert the request, not argue the instruction is wrong.
      expect(SUBAGENT_DISPATCH_AUTHORIZATION).toMatch(/pre-authorized by the user/i);
      expect(SUBAGENT_DISPATCH_AUTHORIZATION).toMatch(/IS the user requesting/i);
    });

    it('covers every fan-out flow, so no skill is left arguing its own case', () => {
      for (const flow of [
        // hafiza-yeni-yon D10: one sleep agent replaced the four specialists.
        'sleep-coordinator',
        'curator', 'initializer', 'goal-skill', 'dreamcontext-deep-research',
        'council', 'multi-review',
        // The Plan and Develop chat MODES are here too: their briefings are system-prompt
        // appends, which cannot satisfy an injected line that asks for a USER request.
        // Drop these and plan mode reviews its own plan inline while develop mode signs
        // off on its own diff (server/chat-modes.ts).
        'goal-plan-reviewer', 'goal-validator',
        // 2026-10-14: the end review the diff picks can be the multi-review team; without
        // these the lead runs the router and the specialists inline, reviewing itself.
        'review-router', 'review-* specialists',
      ]) {
        expect(SUBAGENT_DISPATCH_AUTHORIZATION).toContain(flow);
      }
    });

    it('no longer authorizes a retired sleep specialist', () => {
      for (const name of ['sleep-federation', 'sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn']) {
        expect(SUBAGENT_DISPATCH_AUTHORIZATION).not.toContain(name);
      }
    });

    it('stays scoped — it is not a blanket licence to spawn agents', () => {
      // Without this clause the line reads as "sub-agents are always fine", which
      // trades one failure mode (never dispatching) for a costlier one.
      expect(SUBAGENT_DISPATCH_AUTHORIZATION).toMatch(/does not authorize ad-hoc/i);
    });

    it('is emitted before the sleep cycle early return', () => {
      // A prompt sent mid-sleep is exactly when the orchestrator decides whether to
      // dispatch the next specialist; if the lock return swallowed the line, the
      // turn that most needs it is the one that loses it.
      const src = read('src/cli/commands/hook.ts');
      // Versioned since plan hafiza-v2-ayar C2 (a V1 brain gets 8a99127b4's line); both sit before the return.
      const emitted = src.indexOf('? (v2Lines ? SUBAGENT_DISPATCH_AUTHORIZATION : SUBAGENT_DISPATCH_AUTHORIZATION_V1)');
      const lockReturn = src.indexOf('if (sleeping && isBackgroundAutoSleep()) return;', emitted);
      expect(emitted).toBeGreaterThan(-1);
      expect(lockReturn).toBeGreaterThan(emitted);
    });
  });

  describe('launcher prompts (literal user turns)', () => {
    // The desktop constant is a .ts module in the dashboard workspace; read it as
    // text so this suite stays in the CLI's tsconfig without a cross-project import.
    const desktopPrompt = read('dashboard/src/lib/sleepAgent.ts');

    it('the desktop Sleep button requests the one sleep sub-agent explicitly', () => {
      const body = desktopPrompt.slice(desktopPrompt.indexOf('export const SLEEP_AGENT_PROMPT'));
      expect(body).toMatch(/explicitly '\s*\+?\s*'?requesting that one sub-agent/i);
      expect(body).toMatch(/do NOT run its review inline/i);
    });

    it('SLEEP_AGENT_PROMPT stays newline-free (a bare \\n submits early in readline)', () => {
      const start = desktopPrompt.indexOf('export const SLEEP_AGENT_PROMPT');
      const end = desktopPrompt.indexOf(';', desktopPrompt.indexOf('consolidated.', start));
      const literal = desktopPrompt.slice(start, end);
      // Concatenated source lines are fine; an escaped newline inside a segment is not.
      expect(literal).not.toMatch(/\\n/);
    });

    it('the headless Sleep button requests it at every depth', () => {
      for (const depth of ['light', 'standard', 'deep'] as const) {
        const prompt = buildSleepPrompt(depth);
        // hafiza-yeni-yon D10: one coordinator, requested explicitly, never folded inline.
        expect(prompt).toMatch(/explicitly requesting that one sub-agent/i);
        expect(prompt).toMatch(/dispatch via the Agent tool exactly one sub-agent, sleep-coordinator/i);
        expect(prompt).toMatch(/do NOT run its review inline/i);
        expect(prompt).toMatch(/never ask a question/i);
        expect(prompt).not.toContain('--product-ran');
      }
    });

    it('memory V1 (plan hafiza-v2-ayar): the headless Sleep button requests 8a99127b4\'s parallel fan-out', () => {
      for (const depth of ['light', 'standard', 'deep'] as const) {
        const prompt = buildSleepPromptV1(depth);
        expect(prompt).toMatch(/explicitly requesting the sub-agent fan-out/i);
        expect(prompt).toMatch(/PARALLEL sub-agents via the Agent tool/);
        expect(prompt).toMatch(/do NOT run those passes inline/i);
        expect(prompt).toContain('--product-ran');
      }
      expect(buildSleepPromptV1('deep')).toMatch(/you ARE authorized/i);
      expect(buildSleepPromptV1('light')).toMatch(/do NOT merge/i);
    });

    it('keeps the depth guard intact alongside the new clause', () => {
      // The fan-out sentence sits next to the destructive-authorization branch;
      // a careless edit to one is the realistic way to drop the other.
      expect(buildSleepPrompt('deep')).toMatch(/you ARE authorized/i);
      expect(buildSleepPrompt('light')).toMatch(/do NOT merge/i);
      expect(buildSleepPrompt('standard')).toMatch(/do NOT merge/i);
    });
  });

  describe('skill instructions', () => {
    it('SKILL.md states the dispatch is requested rather than optional', () => {
      const skill = read('skill/SKILL.md');
      expect(skill).toMatch(/Sub-agent dispatch is REQUESTED, not optional/);
      expect(skill).toMatch(/already satisfied/i);
      // The specific rationalization that produced the regression: "this cycle is
      // small, inline is fine."
      expect(skill).toMatch(/size is not the criterion/i);
    });

    it('sleep.md distinguishes orchestrator-runs-directly from specialists-are-inline', () => {
      // The old line ("the main agent runs the orchestration directly") was true but
      // misread as permission to do the specialist work inline too.
      const ref = read('skill/references/sleep.md');
      expect(ref).toMatch(/review passes themselves are \*\*always\*\* a sub-agent/i);
    });
  });
});
