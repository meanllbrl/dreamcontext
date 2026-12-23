/**
 * The OpenRouter key for model runs (plan openrouter-modeller D5): the ONE key dreamcontext
 * already keeps for voice (`~/.dreamcontext/voice.json` `openRouterKey`, then env
 * `OPENROUTER_API_KEY`). No second key and no second field: this module only names that key for
 * the model path, so a run reads it from the same place the Settings › Voice card writes.
 *
 * Read only at launch, only into the `codex app-server` env; never argv, a log, a frame, a
 * briefing or a route reply (routes say `key: true/false`).
 */
export { voiceApiKey as openRouterKey } from '../voice/config.js';
export { OPENROUTER_BASE, OPENROUTER_HEADERS, redactKey } from '../voice/openrouter.js';

/** The env variable the key travels in, and the one Codex's shell policy always excludes. */
export const OPENROUTER_KEY_ENV = 'DREAMCONTEXT_OPENROUTER_KEY';
/** The provider id Codex is configured with for OpenRouter; a rollout's `model_provider` names it. */
export const OPENROUTER_PROVIDER = 'openrouter';
