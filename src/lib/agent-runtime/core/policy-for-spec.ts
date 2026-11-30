/**
 * One spec → one policy (plan gemini-esitlik D18). Kept apart from `core/surface-policy.ts` because
 * it needs the Claude launch sites' builders (`claudeSurfaceArgv` loads the runner, the verdict
 * path, `cross-tool-ask.ts` and the others), which the gate hook must not load on every tool call.
 *
 * The chat rows (C7 11-19) derive through the chat server's own builders, which that module
 * registers when it loads (`registerChatArgv`); a process without them reads a chat spec as
 * `SHORT_READ_POLICY`, narrowest.
 */
import { isAbsolute } from 'node:path';
import { claudeSurfaceArgv } from '../adapters/claude/surface-argv.js';

/** The chat server registers its argv builders through core, never by importing the adapter. */
export { registerChatArgv, type ChatArgvBuilders } from '../adapters/claude/surface-argv.js';
import { SHORT_SURFACES, type SurfacePolicy, type SurfaceSpec } from '../contract.js';
import { policyOf, runKindOf, shortPolicy } from './surface-policy.js';

/** The seam a test spies on to prove the short surfaces never derive (C7 part 3). */
export const surfacePolicyInternals = { policyOf, claudeSurfaceArgv };

/**
 * The policy a launch of `spec` runs under. A short surface, or no spec at all, is
 * `SHORT_READ_POLICY` and never reaches `policyOf`; every other surface is derived from its
 * Claude argv; a surface whose argv cannot be built (the chat builders not loaded here, a spec
 * missing its paths) is `SHORT_READ_POLICY`, narrowest.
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

// ─── A chat's spec on the bridge's command line (`t3-chat --surface-spec`) ────────────

const SURFACE_RE = /^[a-z][a-z-]{0,31}$/;
const MAX_SPEC_CHARS = 32_000;

/** The spec as one shell-inert argv word (base64url of its JSON). */
export function encodeSurfaceSpec(spec: SurfaceSpec): string {
  return Buffer.from(JSON.stringify(spec), 'utf-8').toString('base64url');
}

const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * `--surface-spec` read back, or null when it is not a well-formed spec (the caller then runs the
 * short policy). `t3-chat` computes the policy from it itself: a policy is never read from argv.
 */
export function decodeSurfaceSpec(raw: string | null | undefined): SurfaceSpec | null {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_SPEC_CHARS || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let v: Record<string, unknown>;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf-8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    v = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const optStr = (k: string): boolean => v[k] === undefined || typeof v[k] === 'string';
  const optBool = (k: string): boolean => v[k] === undefined || typeof v[k] === 'boolean';
  const ok = typeof v.surface === 'string' && SURFACE_RE.test(v.surface)
    && typeof v.cwd === 'string' && isAbsolute(v.cwd) && typeof v.projectRoot === 'string' && isAbsolute(v.projectRoot)
    && optStr('mode') && optStr('level') && optStr('cardLevel')
    && (v.step === undefined || v.step === 'work' || v.step === 'rework' || v.step === 'review')
    && (v.boardForm === undefined || v.boardForm === 'unattended' || v.boardForm === 'conversation')
    && optBool('isSuper') && optBool('superChild') && optBool('paneBypass')
    && (v.addDirs === undefined || (isStrArr(v.addDirs) && v.addDirs.every((d) => isAbsolute(d))))
    && (v.extra === undefined || (!!v.extra && typeof v.extra === 'object' && !Array.isArray(v.extra)));
  return ok ? (v as unknown as SurfaceSpec) : null;
}
