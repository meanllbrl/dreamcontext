import { homedir } from 'node:os';
import { sanitizeModel } from '../claude-args.js';
import { allEntries } from '../model-catalog.js';
import { BASE_MODEL_OPTIONS } from '../model-list.js';
import { EFFORT_LEVELS, type EffortLevel, type SpawnModelOverride } from '../automations/types.js';

/**
 * What an owner may pick as an agent's TEMPORARY model (AI Team): every model ANY signed-in Claude
 * account offers (D6), from the same catalog the Chat composer's menu shows (`model-catalog.ts`,
 * behind `GET /api/agent/model-config`), and the effort levels a manifest may carry. One source,
 * so the menu can never offer a model the server then refuses. A row's resolved id counts too
 * (C2: `claude-opus-5-5` passes while `opus` resolves to it).
 */
export interface AgentModelChoices {
  models: string[];
  efforts: EffortLevel[];
}

export function agentModelChoices(home: string = homedir()): AgentModelChoices {
  const ids = new Set<string>();
  try {
    for (const e of allEntries('claude', home)) {
      for (const m of e.models) {
        ids.add(m.id);
        if (m.resolvedId) ids.add(m.resolvedId);
      }
    }
  } catch { /* the base list stands */ }
  if (!ids.size) for (const m of BASE_MODEL_OPTIONS) ids.add(m.id);
  return { models: [...ids], efforts: [...EFFORT_LEVELS] };
}

export type ModelOverrideParse =
  | { ok: true; override: SpawnModelOverride | null }
  | { ok: false; message: string };

/**
 * A request body's optional `model` / `effort`, checked against {@link agentModelChoices}.
 * Absent, null or '' ⇒ no override for that field; both absent ⇒ `override: null`, so a
 * request without them is byte-for-byte what it always was. Anything else that is not on the
 * list is refused, never dropped: an owner who picked a model and silently got another is the
 * one outcome a temporary model must not have.
 */
export function parseModelOverride(
  body: { model?: unknown; effort?: unknown } | null | undefined,
  choices: AgentModelChoices,
): ModelOverrideParse {
  const raw = (v: unknown): string | null | undefined =>
    v === undefined || v === null || v === '' ? null : typeof v === 'string' ? v.trim() : undefined;
  const model = raw(body?.model);
  const effort = raw(body?.effort);
  if (model === undefined || (model !== null && (!sanitizeModel(model) || !choices.models.includes(model)))) {
    return { ok: false, message: `Unknown model. Pick one of: ${choices.models.join(', ')}.` };
  }
  if (effort === undefined || (effort !== null && !(choices.efforts as string[]).includes(effort))) {
    return { ok: false, message: `Unknown effort. Pick one of: ${choices.efforts.join(', ')}.` };
  }
  if (model === null && effort === null) return { ok: true, override: null };
  return { ok: true, override: { model, effort: effort as EffortLevel | null } };
}
