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
