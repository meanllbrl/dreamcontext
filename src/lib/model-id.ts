/**
 * model-id — the ONE shape rule for a model id (plan openrouter-modeller D1, C6).
 *
 * A LEAF (no disk, no process): every validator that refuses or strips a model id calls
 * `isModelId` instead of its own regex, so an OpenRouter id (`vendor/model`, optional
 * `:variant`) passes every site unchanged and a provider id behaves as before.
 *
 * Two shapes, never overlapping: a provider id (Claude, Codex, Gemini: `[A-Za-z0-9._-]`,
 * at most 64 chars, never a `/`) and an OpenRouter id (one `/`, lower-case vendor and model,
 * an optional `:variant`, at most 120 chars). Neither holds a space, a quote or a shell
 * metacharacter, so either is safe as one argv element or one JSON-RPC field.
 */

/** Today's provider id: an alias (`opus`) or a full id (`claude-opus-4-1`, `gpt-6.3-astra`). */
const PROVIDER_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** OpenRouter's id: `deepseek/deepseek-v4.1-flash-1214`, `meta/llama:free`. No `~` (its moving
 *  aliases): every character stays shell-inert, so the id is safe as one shell word too. */
const OPENROUTER_ID_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9._-]+(?::[a-z0-9._-]+)?$/i;

export const OPENROUTER_ID_MAX = 120;

/** An OpenRouter model id (the second shape). */
export function isOpenRouterId(v: unknown): boolean {
  return typeof v === 'string'
    && v.length <= OPENROUTER_ID_MAX
    && !v.includes('..')
    && OPENROUTER_ID_RE.test(v);
}

/** A provider model id (the first shape). */
export function isProviderModelId(v: unknown): boolean {
  return typeof v === 'string' && PROVIDER_ID_RE.test(v);
}

/** Any model id a run may carry: a provider id or an OpenRouter id. */
export function isModelId(v: unknown): boolean {
  return isProviderModelId(v) || isOpenRouterId(v);
}

/** The id when it has a model-id shape, else '' (the old `sanitizeModel` contract). */
export function modelIdOrEmpty(v: unknown): string {
  return isModelId(v) ? v as string : '';
}

/** `v` as an OpenRouter id, or null. (The checks above return a plain boolean on purpose: a type
 *  guard would narrow a `string` argument to `never` in the caller's other branch.) */
export function asOpenRouterId(v: unknown): string | null {
  return isOpenRouterId(v) ? v as string : null;
}

/** The engine every OpenRouter model runs on (D1): the one place the server names it. */
export const OPENROUTER_ENGINE = 'codex' as const;

/** Is `tool` the engine OpenRouter models run on? */
export function isOpenRouterEngine(tool: unknown): boolean {
  return tool === OPENROUTER_ENGINE;
}

/** The tool an id runs on when its shape decides it: an OpenRouter id runs on Codex (D1). */
export function toolForModelId(v: unknown): typeof OPENROUTER_ENGINE | null {
  return isOpenRouterId(v) ? OPENROUTER_ENGINE : null;
}
