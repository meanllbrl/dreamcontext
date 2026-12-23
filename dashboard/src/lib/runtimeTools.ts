/**
 * The tools a chat can run on, read as DATA (plan gemini-esitlik D2, C5, D6, D16): the dashboard
 * holds a tool id and asks this module, never compares an id itself. Pure, no React; the hook that
 * fetches the list is `useRuntimeTools` (hooks/useAgentCapabilities.ts), which also remembers the
 * newest list here so a render with no hook (a memo key, a label) reads the same answer.
 *
 * MIRRORED from `src/server/routes/agent-runtime.ts` (`RuntimeToolWire`); change one side, change
 * the other.
 *
 * Ids: the route's `id` is the registry id (`gemini`); `storedIds` are the ids stored data and the
 * chat wire still hold (`antigravity`). Every lookup accepts either, and `''` means the default
 * tool (the first one the registry lists).
 */

import type { FallbackWire } from './chatProtocol';

export type RuntimeCapState = 'yes' | 'partial' | 'emulated' | 'no';
export interface RuntimeCap { state: RuntimeCapState; why?: string }
export interface RuntimeEffort { id: string; capacityUntil?: number }
export interface RuntimeModel { id: string; label: string; family: string; efforts: RuntimeEffort[] }
export interface RuntimeAccount { id: string; label: string; current: boolean }
/** OpenRouter models on this Mac (plan openrouter-modeller C5): carried by the codex row, since
 *  they run on Codex, apart from its accounts. Mirrors `OpenRouterProviderWire`. */
export interface OpenRouterModelRow { id: string; name: string; contextLength: number | null; priceIn: number | null; priceOut: number | null; created: number | null;
  /** The model's own reasoning levels, lowest first; [] = none; absent = not known (yet). */
  efforts?: string[]; defaultEffort?: string | null }
export interface OpenRouterProvider { ready: boolean; blocker: '' | 'no-key' | 'needs-codex'; models: OpenRouterModelRow[] }
export interface RuntimeTool {
  id: string;
  label: string;
  /** Whose servers run its models ("Google"); the fallback line names it. Absent on an older server. */
  vendor?: string;
  /** Ids stored data and the chat wire hold for this tool. Absent on an older server. */
  storedIds?: string[];
  ready: boolean;
  blocker?: string;
  capabilities: Record<string, RuntimeCap>;
  accounts: RuntimeAccount[];
  models: RuntimeModel[];
  /** The codex row only: OpenRouter models (plan openrouter-modeller C5). Absent on an older server. */
  providers?: { openrouter?: OpenRouterProvider };
}
export interface RuntimeToolsResponse { tools: RuntimeTool[] }

/**
 * The tool a stored `''` meant before the route first answered: the one the app always defaulted
 * to. Read only while no list has arrived; afterwards the registry's first tool is the default.
 */
export const BOOT_DEFAULT_TOOL = 'claude';

let latest: RuntimeTool[] = [];

/** The hook keeps the newest list here (and tests set one). */
export function rememberRuntimeTools(tools: readonly RuntimeTool[]): void {
  latest = [...tools];
}

/** The newest list the route gave, or [] before it answered. */
export function knownRuntimeTools(): RuntimeTool[] {
  return latest;
}

/** The id sessions and stored data use for this tool: its first stored id, else its registry id. */
export function wireIdOf(t: Pick<RuntimeTool, 'id' | 'storedIds'>): string {
  return t.storedIds?.[0] ?? t.id;
}

const answersTo = (t: RuntimeTool, id: string): boolean => t.id === id || (t.storedIds ?? []).includes(id);

/** The tool `id` names (registry or stored id; '' = the default tool), or null. */
export function findRuntimeTool(id: string | null | undefined, tools: readonly RuntimeTool[] = latest): RuntimeTool | null {
  if (!id) return tools[0] ?? null;
  return tools.find((t) => answersTo(t, id)) ?? null;
}

/** True when `id` is the default tool (or '' / absent). Before the list arrives, the boot default. */
export function isDefaultTool(id: string | null | undefined, tools: readonly RuntimeTool[] = latest): boolean {
  if (!id) return true;
  const first = tools[0];
  if (!first) return id === BOOT_DEFAULT_TOOL;
  return answersTo(first, id);
}

/** The default tool's wire id. */
export function defaultToolId(tools: readonly RuntimeTool[] = latest): string {
  return tools[0] ? wireIdOf(tools[0]) : BOOT_DEFAULT_TOOL;
}

/** True when `a` and `b` name the same tool ('' is the default one). */
export function sameTool(a: string | null | undefined, b: string | null | undefined, tools: readonly RuntimeTool[] = latest): boolean {
  if ((a || '') === (b || '')) return true;
  if (isDefaultTool(a, tools) && isDefaultTool(b, tools)) return true;
  const ta = findRuntimeTool(a || null, tools);
  return !!ta && !!b && answersTo(ta, b);
}

// ─── OpenRouter (plan openrouter-modeller D1, D6, D7) ───────────────────────────

/** The picker's rail key for OpenRouter models. Never a wire tool: they run on Codex. */
export const OPENROUTER_RAIL = 'openrouter';
export const OPENROUTER_LABEL = 'OpenRouter';
/** The wire tool OpenRouter models run on (`src/lib/model-id.ts` OPENROUTER_ENGINE, mirrored): the one place the dashboard names it. */
export const OPENROUTER_ENGINE = 'codex';

/** The server's OpenRouter id shape (`src/lib/model-id.ts`, mirrored): `vendor/model[:variant]`. */
const OPENROUTER_ID_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9._-]+(?::[a-z0-9._-]+)?$/i;
export function isOpenRouterModel(model: string | null | undefined): boolean {
  return typeof model === 'string' && model.length <= 120 && !model.includes('..') && OPENROUTER_ID_RE.test(model);
}

/** The codex row's OpenRouter block, or null (no codex row, an older server). */
export function openRouterProviderOf(tools: readonly RuntimeTool[] = latest): OpenRouterProvider | null {
  for (const t of tools) if (t.providers?.openrouter) return t.providers.openrouter;
  return null;
}

/** The rail a chat on `tool` + `model` sits in: OpenRouter for a Codex chat on an OpenRouter id. */
export function railOf(tool: string, model: string | null | undefined): string {
  return isOpenRouterModel(model) && (tool === OPENROUTER_ENGINE || tool === OPENROUTER_RAIL) ? OPENROUTER_RAIL : tool;
}

/** The wire tool a rail's model runs on: Codex for the OpenRouter rail, else the rail itself. */
export function wireToolOfRail(rail: string): string {
  return rail === OPENROUTER_RAIL ? OPENROUTER_ENGINE : rail;
}

/** An OpenRouter model's name as the connected list holds it, else the id. */
export function openRouterModelName(model: string, tools: readonly RuntimeTool[] = latest): string {
  return openRouterProviderOf(tools)?.models.find((m) => m.id === model)?.name ?? model;
}

const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const effortRank = (e: string): number => { const at = EFFORT_ORDER.indexOf(e); return at < 0 ? EFFORT_ORDER.length : at; };

/**
 * The level a chat on this OpenRouter model really runs at when `asked` is its setting ('' = the
 * model has none, or its levels are not known). MIRRORED from `src/lib/openrouter/catalog.ts`
 * (`openRouterEffort`), which the bridge applies: a chip never names a level that is not sent,
 * and never another tool's default.
 */
export function openRouterEffort(model: string, asked: string | null | undefined, tools: readonly RuntimeTool[] = latest): string {
  const m = openRouterProviderOf(tools)?.models.find((x) => x.id === model);
  if (!m?.efforts) return asked || '';
  if (asked && m.efforts.includes(asked)) return asked;
  if (!asked || !EFFORT_ORDER.includes(asked)) return m.defaultEffort ?? '';
  const real = m.efforts.filter((e) => e !== 'none');
  const below = real.filter((e) => effortRank(e) < effortRank(asked));
  return below[below.length - 1] ?? real[0] ?? m.defaultEffort ?? '';
}

/**
 * The tool's own name ("Gemini"); an unknown id is shown as itself, capitalised. With the chat's
 * or job's `model`: a Codex run on an OpenRouter id is "OpenRouter", never Codex (D7).
 */
export function toolLabel(id: string | null | undefined, tools: readonly RuntimeTool[] = latest, model?: string | null): string {
  if (id === OPENROUTER_RAIL || (model && isOpenRouterModel(model) && (id === OPENROUTER_ENGINE || findRuntimeTool(id, tools)?.id === OPENROUTER_ENGINE))) return OPENROUTER_LABEL;
  const t = findRuntimeTool(id, tools);
  if (t) return t.label;
  const raw = id || BOOT_DEFAULT_TOOL;
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/**
 * One capability of one tool. A tool the list does not hold yet, or a capability its file does
 * not name, reads as `yes`: the control stays as it always was (fail open toward the observable
 * state), and only a tool that SAYS `no` greys it.
 */
export function capOf(id: string | null | undefined, name: string, tools: readonly RuntimeTool[] = latest): RuntimeCap {
  return findRuntimeTool(id, tools)?.capabilities[name] ?? { state: 'yes' };
}

/** Whether the capability runs at all (`partial` and `emulated` run, with their note). */
export const capRuns = (c: RuntimeCap): boolean => c.state !== 'no';

// ─── Turkish words for a tool's name ────────────────────────────────────────────

const FRONT = new Set(['e', 'i', 'ö', 'ü']);
const BACK = new Set(['a', 'ı', 'o', 'u']);
const HARD = new Set(['ç', 'f', 'h', 'k', 'p', 's', 'ş', 't', 'x']);

/** Names whose last vowel is said otherwise than written ("OpenRouter" is said "-rauter"). */
const SAID_VOWEL: Readonly<Record<string, string>> = { openrouter: 'a' };

/** The locative of a name, apostrophe included: "Gemini" → "Gemini'de", "Codex" → "Codex'te", "OpenRouter" → "OpenRouter'da". */
export function trLocative(name: string): string {
  const said = SAID_VOWEL[name.toLocaleLowerCase('tr')];
  if (said) {
    const last = name[name.length - 1]!.toLocaleLowerCase('tr');
    return `${name}'${HARD.has(last) ? 't' : 'd'}${said}`;
  }
  const low = name.toLocaleLowerCase('tr');
  let vowel = 'e';
  for (let i = low.length - 1; i >= 0; i--) {
    const c = low[i]!;
    if (FRONT.has(c) || BACK.has(c)) { vowel = c; break; }
  }
  const last = low[low.length - 1] ?? '';
  const d = HARD.has(last) ? 't' : 'd';
  return `${name}'${d}${BACK.has(vowel) ? 'a' : 'e'}`;
}

/**
 * A reason as the tool's file wrote it, without the tool's name in front when it already starts
 * with it ("Gemini'de tek bir alt ajan durdurulamaz: …" → "tek bir alt ajan durdurulamaz; …"), so
 * the line that adds the name says it once.
 */
export function bareReason(why: string, label: string): string {
  const text = why.trim();
  const head = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'(?:d|t)(?:a|e)\\s+`, 'i');
  if (!head.test(text)) return text;
  return text.replace(head, '').replace(/:\s+/, '; ');
}

export type Translate = (key: string) => string;

/**
 * D16: the tooltip of a control the tool does not have ("Gemini'de yok: <one reason>"), or null
 * when the tool has it. The control itself stays on screen, greyed.
 */
export function missingTitle(id: string | null | undefined, name: string, t: Translate, tools: readonly RuntimeTool[] = latest, model?: string | null): string | null {
  const cap = capOf(id, name, tools);
  if (cap.state !== 'no') return null;
  const label = toolLabel(id, tools, model);
  return t('runtime.missing')
    .replace('{where}', trLocative(label))
    .replace('{tool}', label)
    .replace('{why}', bareReason(cap.why ?? '', label));
}

/** D16: the composer's line while a turn runs on a tool that takes no message inside a turn, or null. */
export function busyNote(id: string | null | undefined, t: Translate, tools: readonly RuntimeTool[] = latest, model?: string | null): string | null {
  if (capRuns(capOf(id, 'steerMidTurn', tools))) return null;
  const label = toolLabel(id, tools, model);
  return t('runtime.busyNote').replace('{where}', trLocative(label)).replace('{tool}', label);
}

// ─── Capacity marks (C5, D6) ───────────────────────────────────────────────────

/** The id a model is sent under at an effort: the core ladder's rule (`defaultSentId`). */
export const sentIdOf = (model: string, effort: string | null | undefined): string => (effort ? `${model}-${effort}` : model);

/**
 * When the live capacity mark on this model ends (ms), or null. `modelId` is what a picker row or
 * a chat holds: a full sent id (`gemini-4-hydrogen-high`) or a model id with its `effort`. A model
 * id with no effort is marked only when every one of its efforts is (the row cannot answer at all).
 */
export function capacityUntilOf(toolId: string | null | undefined, modelId: string, effort?: string | null, now: number = Date.now(), tools: readonly RuntimeTool[] = latest): number | null {
  const t = findRuntimeTool(toolId, tools);
  if (!t || !modelId) return null;
  const live = (e: RuntimeEffort): number | null => (typeof e.capacityUntil === 'number' && e.capacityUntil > now ? e.capacityUntil : null);
  for (const m of t.models) {
    for (const e of m.efforts) if (sentIdOf(m.id, e.id) === modelId) return live(e);
  }
  const row = t.models.find((m) => m.id === modelId);
  if (!row || row.efforts.length === 0) return null;
  if (effort) {
    const e = row.efforts.find((x) => x.id === effort);
    return e ? live(e) : null;
  }
  const marks = row.efforts.map(live);
  return marks.every((x) => x !== null) ? Math.min(...(marks as number[])) : null;
}

/** Whole minutes until a mark ends, at least one. */
export function minutesLeft(until: number, now: number = Date.now()): number {
  return Math.max(1, Math.ceil((until - now) / 60_000));
}

/** The picker's footer for a marked model ("Gemini 4 Hydrogen 15 dakika sonra yeniden denenir"). */
export function capacityFooter(modelLabel: string, until: number, t: Translate, now: number = Date.now()): string {
  return t('runtime.capacity.footer').replace('{model}', modelLabel).replace('{n}', String(minutesLeft(until, now)));
}

/** A model's name as its tool lists it; a full sent id is named by its model and effort. */
export function modelLabelOf(toolId: string | null | undefined, modelId: string, tools: readonly RuntimeTool[] = latest): string {
  const t = findRuntimeTool(toolId, tools);
  const row = t?.models.find((m) => m.id === modelId);
  if (row) return row.label;
  for (const m of t?.models ?? []) for (const e of m.efforts) if (sentIdOf(m.id, e.id) === modelId) return m.label;
  return modelId;
}

// ─── The grey fallback line (C5 frame, D6 words) ─────────────────────────────────

// The C5 frame's shape and parser live in chatProtocol.ts (the wire's one source, import-free).
export type { FallbackSide, FallbackWire } from './chatProtocol';
export { fallbackOf } from './chatProtocol';

/** An account's name as its tool lists it (never an email: the route sends none). */
function accountLabelOf(t: RuntimeTool | null, id: string | null): string {
  if (!id) return '';
  return t?.accounts.find((a) => a.id === id)?.label || id;
}

/**
 * The D6 grey line for one fallback step:
 *  - capacity: "<model> şu an <vendor> tarafında kapasite vermiyor; bu tur <model> (<effort>) ile cevaplandı."
 *  - limit:    "<hesap> hesabının sınırı doldu; bu tur <hesap> ile cevaplandı."
 * `to: null` (the ladder stopped) says what already ran.
 */
export function fallbackLine(f: FallbackWire, toolId: string | null | undefined, t: Translate, tools: readonly RuntimeTool[] = latest): string {
  if (f.text) return f.text;
  const tool = findRuntimeTool(toolId, tools);
  const vendor = tool?.vendor || tool?.label || '';
  const ran = f.ranTools.length ? ` ${t('runtime.fallback.ran').replace('{tools}', f.ranTools.join(', '))}` : '';
  if (f.reason === 'limit') {
    const from = accountLabelOf(tool, f.from.account) || t('runtime.fallback.thisAccount');
    if (!f.to) return t('runtime.fallback.limitStopped').replace('{from}', from) + ran;
    return t('runtime.fallback.limit').replace('{from}', from).replace('{to}', accountLabelOf(tool, f.to.account) || from);
  }
  const from = modelLabelOf(toolId, f.from.model, tools);
  if (!f.to) return t('runtime.fallback.capacityStopped').replace('{from}', from).replace('{vendor}', vendor) + ran;
  const to = `${modelLabelOf(toolId, f.to.model, tools)}${f.to.effort ? ` (${f.to.effort})` : ''}`;
  return t('runtime.fallback.capacity').replace('{from}', from).replace('{vendor}', vendor).replace('{to}', to);
}
