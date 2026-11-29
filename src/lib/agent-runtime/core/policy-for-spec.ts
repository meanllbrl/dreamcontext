/**
 * One spec → one policy (plan gemini-esitlik D18). Kept apart from `core/surface-policy.ts` because
 * it needs the Claude launch sites' builders (`claudeSurfaceArgv` loads the runner, the verdict
 * path, `cross-tool-ask.ts` and the others), which the gate hook must not load on every tool call.
 */
import { claudeSurfaceArgv } from '../adapters/claude/surface-argv.js';
import { SHORT_SURFACES, type SurfacePolicy, type SurfaceSpec } from '../contract.js';
import { policyOf, runKindOf, shortPolicy } from './surface-policy.js';

/** The seam a test spies on to prove the short surfaces never derive (C7 part 3). */
export const surfacePolicyInternals = { policyOf, claudeSurfaceArgv };

/**
 * The policy a launch of `spec` runs under. A short surface, or no spec at all, is
 * `SHORT_READ_POLICY` and never reaches `policyOf`; every other surface is derived from its
 * Claude argv; a surface whose argv cannot be built (a chat row before W2, a spec missing its
 * paths) is `SHORT_READ_POLICY`, narrowest.
 */
export function policyForSpec(spec: SurfaceSpec | null | undefined): SurfacePolicy {
  if (!spec || typeof spec.surface !== 'string' || !spec.surface) return shortPolicy();
  if ((SHORT_SURFACES as readonly string[]).includes(spec.surface)) return shortPolicy(spec.surface);
  let argv: string[];
  try {
    argv = surfacePolicyInternals.claudeSurfaceArgv(spec);
  } catch {
    return shortPolicy(spec.surface);
  }
  return surfacePolicyInternals.policyOf(argv, runKindOf(spec.surface, spec), spec.surface);
}
