/**
 * The only import feature code uses for anything tool-shaped (plan gemini-esitlik D1): the
 * contract, the registry and the tool-neutral core. Adapters are reached through the registry,
 * never imported by a feature.
 */
export * from './contract.js';
export * from './registry.js';
export * from './core/outcome.js';
export * from './core/capacity.js';
export * from './core/fallback.js';
export * from './core/history.js';
// Every surface-policy export (`pathValuesOf`, `treeHoldsDenied` included); `policyForSpec` lives in its own file so the gate hook can load
// surface-policy.ts without the Claude argv builders (runner, verdict) behind it.
export * from './core/surface-policy.js';
export { decodeSurfaceSpec, encodeSurfaceSpec, policyForSpec, registerChatArgv, type ChatArgvBuilders } from './core/policy-for-spec.js';

// ─── The adapters' private library, as far as feature code still needs it (plan gemini-esitlik
// criterion 1, W4 pin P5). Feature files import these from here, never from `t3-bridge/*` or
// `adapters/*` directly. None of these modules may import this index back: each is pinned by
// `agent-runtime-light-paths.test.ts` (no static path from it to `agent-runtime/index.ts`).
export { NO_ANTIGRAVITY_GATE, antigravityGateGap } from './adapters/gemini/gate.js';
export { BRIDGE_TOOLS, codexStartModel, listTools, sanitizeTool, type ToolId as BridgeToolId } from '../t3-bridge/registry.js';
export { HEADLESS_ENVELOPES, codexRunArgs, type HeadlessTool } from '../t3-bridge/headless-envelope.js';
