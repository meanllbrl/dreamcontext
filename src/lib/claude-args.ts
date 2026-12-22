/**
 * claude-args — argument gates shared by every site that spawns `claude`.
 *
 * A LEAF module (no side effects, no disk, no process) so both the server
 * routes and `src/lib` config code can import it. `sanitizeModel` used to live
 * in `src/server/routes/agent-spawn-shared.ts`; it moved here when the sleep
 * settings block (`.config.json` `sleep.specialists[].model`) had to gate model
 * ids too — `src/lib` must not import from `src/server`, and a SECOND copy of
 * the regex is exactly the drift this move exists to prevent.
 */
import { modelIdOrEmpty } from './model-id.js';

/** Strict model-token gate: the ONE model-id shape rule (`model-id.ts`, plan openrouter-modeller
 *  C6). A provider id (`opus`, `claude-opus-4-1`, `gpt-6.3-astra`: `[A-Za-z0-9._-]`, at most 64)
 *  or an OpenRouter id (`deepseek/deepseek-v4.1-flash-1214`, at most 120). Anything with a shell
 *  metacharacter or whitespace is rejected to '' (no flag), so the value is safe to interpolate
 *  into a shell command. Never trusts the client. */
export function sanitizeModel(v: string | null): string {
  return modelIdOrEmpty(v);
}
