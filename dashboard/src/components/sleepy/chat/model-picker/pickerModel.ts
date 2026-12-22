/**
 * The r29 model picker's data, without React (Track T W4): which tools the rail shows, each
 * tool's models split into current and legacy, the search across tools and the ⌘1-9 shortcuts. Tested on its own (tests/unit/model-picker.test.tsx).
 */
import { canonicalModelId, currentFamilyRow, modelFamily, type ModelConfig } from '../../../../lib/agentComposer';
import {
  OPENROUTER_ENGINE,
  OPENROUTER_LABEL, OPENROUTER_RAIL, capacityFooter, capacityUntilOf, defaultToolId, findRuntimeTool, modelLabelOf, openRouterProviderOf, sentIdOf, toolLabel, wireIdOf,
  type OpenRouterProvider, type RuntimeTool, type Translate,
} from '../../../../lib/runtimeTools';

/** A tool's wire id, as `/api/agent-runtime/tools` lists it (data: plan gemini-esitlik D2). */
export type PickerTool = string;

export interface PickerModel {
  tool: PickerTool;
  id: string;
  label: string;
  /** Its own effort levels when they differ from the tool's; empty = it has none. */
  efforts?: string[];
  /** A short note at the row's end ("şu an kapasite yok"); the row stays pickable. */
  note?: string;
  /**
   * One row per MODEL whose efforts are separate sent ids (approved drawings 1 and 2): each
   * effort chip picks its own full id (`gemini-4-hydrogen-high`), and each carries the live
   * capacity mark of that exact id, never one mark for the model. Absent = the row is its id.
   */
  variants?: PickerVariant[];
}

/** One effort of a grouped row: the id the chat sends for it, and its own mark's end (ms). */
export interface PickerVariant { effort: string; id: string; until?: number }

export interface PickerToolState {
  tool: PickerTool;
  label: string;
  /** Usable now. False draws the list greyed under a "Sign in" line. */
  ready: boolean;
  /** Why not, in one line; '' when ready. */
  blocker: '' | 'not-installed' | 'wont-start' | 'outdated' | 'signed-out' | 'needs-node' | 'no-key' | 'needs-codex';
  /** The OpenRouter rail (plan openrouter-modeller D6): its rows are connected models, it has a
   *  "Connect a model" row and no account chip; each row has its own efforts, or none. */
  openRouter?: true;
  current: PickerModel[];
  legacy: PickerModel[];
  efforts: string[];
  /** One line under the list about this tool's models ("<model> 15 dakika sonra yeniden denenir"). */
  footer?: string;
}

/** Readiness as `/api/agent/tools` reports it (registry.ts ToolInfo). */
export interface ToolReadiness {
  tool: PickerTool;
  label: string;
  ready: boolean;
  installed: boolean;
  signedIn: boolean;
  nodeOk?: boolean;
  /** Absent on an older server: read as starting. */
  runs?: boolean;
  outdated?: boolean;
  defaultModel?: string | null;
  models: { id: string; label: string; efforts: string[] }[];
}

/** In the order they can be fixed: a sign-in is refused while the install under it is not right. */
export function blockerOf(r: Pick<ToolReadiness, 'installed' | 'signedIn' | 'nodeOk' | 'runs' | 'outdated'>): PickerToolState['blocker'] {
  if (!r.installed) return 'not-installed';
  if (r.runs === false) return 'wont-start';
  if (r.outdated) return 'outdated';
  if (r.nodeOk === false) return 'needs-node';
  if (!r.signedIn) return 'signed-out';
  return '';
}

export type BlockerFix = 'codex-install' | 'codex-update' | 'codex-signin' | 'antigravity-install' | 'antigravity-signin';

/**
 * The one-click fixes the app has, per tool wire id and blocker (CodexFix.tsx runs them). Data,
 * not a branch per tool: a tool with no row here simply offers no fix. T3 keeps Antigravity's
 * runtime current itself, so it has no update; a Node too old is fixed by the Codex row's update.
 */
const BLOCKER_FIXES: Readonly<Record<string, Partial<Record<PickerToolState['blocker'], BlockerFix>>>> = {
  codex: { 'not-installed': 'codex-install', 'wont-start': 'codex-update', 'needs-node': 'codex-update', outdated: 'codex-update', 'signed-out': 'codex-signin' },
  antigravity: { 'not-installed': 'antigravity-install', 'signed-out': 'antigravity-signin' },
  // OpenRouter models run on Codex: its one-time install is their fix (Codex is never named).
  [OPENROUTER_RAIL]: { 'needs-codex': 'codex-install' },
};

/** The fix that clears a tool's blocker, or null. A bad Node or a dead install: the same install. */
export function blockerFix(b: PickerToolState['blocker'], tool: PickerTool = 'codex'): BlockerFix | null {
  return BLOCKER_FIXES[tool]?.[b] ?? null;
}

/** A model's version family: `gpt-6.1-sol` → 6.1, `GPT-6 Luna` → 6. NaN when it has none. */
export function versionOf(m: { id: string; label: string }): number {
  const hit = /(\d+(?:\.\d+)?)/.exec(m.id) ?? /(\d+(?:\.\d+)?)/.exec(m.label);
  return hit ? Number(hit[1]) : NaN;
}

/**
 * A model's line and version: the first all-number part of its id is the version and the rest,
 * effort dropped, the line (`gemini-3.8-flash-high` → `gemini-#-flash` 3.8, `gpt-6.2-sol` →
 * `gpt-#-sol` 6.2). A size such as `120b` is not a version, so `gpt-oss-120b-medium` has none.
 */
export function modelLine(id: string): { line: string; version: number } {
  const parts = id.toLowerCase().split('-');
  const at = parts.findIndex((p) => /^\d+(?:\.\d+)?$/.test(p));
  if (at < 0) return { line: id.toLowerCase(), version: NaN };
  const line = parts.map((p, i) => (i === at ? '#' : p)).filter((p) => !['low', 'medium', 'high'].includes(p)).join('-');
  return { line, version: Number(parts[at]) };
}

/**
 * A tool's list split into current and "Legacy models", the one rule Claude's list follows too:
 * legacy is a version a newer one of the SAME line ({@link modelLine}) replaced. Each line's newest
 * stays current, so `gpt-6.2-sol` is current while no `gpt-6.3-sol` exists. Codex's order is kept.
 */
export function splitByVersion(models: { id: string; label: string; efforts?: string[] }[], tool: PickerTool): { current: PickerModel[]; legacy: PickerModel[] } {
  // A model's own levels ride on its row (D10: Codex's `ultra` only where that model lists it).
  const rows = models.map((m) => ({ tool, id: m.id, label: m.label, ...(m.efforts && m.efforts.length ? { efforts: m.efforts } : {}) }));
  const keyed = models.map((m) => modelLine(m.id));
  if (!keyed.some((k) => Number.isFinite(k.version))) return { current: rows, legacy: [] };
  const top = new Map<string, number>();
  for (const k of keyed) if (Number.isFinite(k.version)) top.set(k.line, Math.max(top.get(k.line) ?? -Infinity, k.version));
  const current = rows.filter((_, i) => !Number.isFinite(keyed[i]!.version) || keyed[i]!.version === top.get(keyed[i]!.line));
  const legacy = rows.filter((r) => !current.includes(r));
  return current.length ? { current, legacy } : { current: rows, legacy: [] };
}

/** Claude's families, most capable first: the order of the list. */
const CLAUDE_ORDER = ['fable', 'opus', 'sonnet', 'haiku'];

/** Claude's list: every current family, most capable first, over the older versions the server
 *  names (`legacyModels`). Legacy means one thing: a version a newer one replaced. */
export function claudeState(config: ModelConfig): PickerToolState {
  const rank = (id: string): number => {
    const at = CLAUDE_ORDER.indexOf(modelFamily(id) ?? '');
    return at < 0 ? CLAUDE_ORDER.length : at;
  };
  // The default tool's own list (`/api/agent/model-config`), under the id the route gives it.
  const tool = defaultToolId();
  return {
    tool,
    label: toolLabel(tool),
    ready: true,
    blocker: '',
    // D10: each row offers its own levels as Claude Code lists them for this account.
    current: [...config.models].sort((a, b) => rank(a.id) - rank(b.id)).map((m) => {
      const own = config.modelEfforts?.[m.id] ?? m.efforts;
      return { tool, id: m.id, label: m.label, ...(own ? { efforts: own } : {}) };
    }),
    legacy: (config.legacyModels ?? []).map((m) => ({ tool, id: m.id, label: m.label, efforts: config.modelEfforts?.[m.id] ?? m.efforts })),
    efforts: config.efforts,
  };
}

/** The row this chat's model is: by id, by one of a grouped row's sent ids, by the id without the
 *  CLI's tags, else its family's row when it IS that version (a chat on `opus` reports
 *  `claude-opus-5-5`). */
export function activeRow(t: PickerToolState, model: string): PickerModel | null {
  const rows = [...t.current, ...t.legacy];
  const bare = canonicalModelId(model);
  return rows.find((m) => m.id === model) ?? rows.find((m) => !!m.variants?.some((v) => v.id === model)) ?? rows.find((m) => m.id === bare) ?? rows.find((m) => m.id === currentFamilyRow(rows, model)?.id) ?? null;
}

/** The effort levels of that row. A grouped row has none of its own: its effort is in the id it
 *  sends, picked by its chips ({@link variantOf}), so the chat's effort setting is never touched. */
export function effortsFor(t: PickerToolState, model: string): string[] {
  const row = activeRow(t, model);
  if (row?.variants) return [];
  return row?.efforts ?? t.efforts;
}

/** The variant of a grouped row a chat is on, by its exact sent id; null when it is on none. */
export function variantOf(m: PickerModel, model: string): PickerVariant | null {
  return m.variants?.find((v) => v.id === model) ?? null;
}

const live = (v: PickerVariant, now: number): boolean => typeof v.until === 'number' && v.until > now;

/**
 * The variant a click on a grouped row picks: the one at `effort` (the chat's current one), else
 * the highest without a live mark, else the highest. Its mark is what the row's note shows.
 */
export function variantFor(m: PickerModel, effort: string, now: number = Date.now()): PickerVariant | null {
  const vs = m.variants ?? [];
  if (!vs.length) return null;
  return vs.find((v) => v.effort === effort) ?? [...vs].reverse().find((v) => !live(v, now)) ?? vs[vs.length - 1]!;
}

/** Whether a variant has a live capacity mark. */
export const variantMarked = (v: PickerVariant | null, now: number = Date.now()): boolean => !!v && live(v, now);

/** A row's name for a chip outside the picker: a grouped row names its effort too ("Gemini 3.8 Flash (high)"). */
export function rowLabelFor(t: PickerToolState | undefined, model: string): string | null {
  if (!t) return null;
  const row = activeRow(t, model);
  if (!row) return null;
  const v = variantOf(row, model);
  return v ? `${row.label} (${v.effort})` : row.label;
}

/**
 * Flat rows whose ids are a model's sent ids (`<model>-<effort>`, as the route lists them) folded
 * into one row per model, each effort a variant with its own mark. Rows the route does not name
 * stay as they are; a group sits where its first row sat (current or legacy).
 */
export function groupByModel(tool: string, rows: PickerModel[], runtime: readonly RuntimeTool[], now: number): PickerModel[] {
  const rt = findRuntimeTool(tool, runtime);
  if (!rt) return rows;
  const out: PickerModel[] = [];
  const groups = new Map<string, PickerModel>();
  for (const r of rows) {
    let hit: { model: RuntimeTool['models'][number]; effort: string } | null = null;
    for (const m of rt.models) {
      const e = m.efforts.find((x) => sentIdOf(m.id, x.id) === r.id);
      if (e) { hit = { model: m, effort: e.id }; break; }
    }
    if (!hit) { out.push(r); continue; }
    const until = capacityUntilOf(tool, r.id, null, now, runtime) ?? undefined;
    const variant: PickerVariant = { effort: hit.effort, id: r.id, ...(until ? { until } : {}) };
    const g = groups.get(hit.model.id);
    if (g) { g.variants!.push(variant); continue; }
    const row: PickerModel = { tool: r.tool, id: hit.model.id, label: hit.model.label || r.label, variants: [variant] };
    groups.set(hit.model.id, row);
    out.push(row);
  }
  // Each group's efforts in the route's order (lowest first), as the chips are drawn.
  for (const [id, g] of groups) {
    const order = rt.models.find((m) => m.id === id)!.efforts.map((e) => e.id);
    g.variants!.sort((a, b) => order.indexOf(a.effort) - order.indexOf(b.effort));
    g.efforts = g.variants!.map((v) => v.effort);
  }
  return out;
}

/** A tool's state from its `/api/agent/tools` readiness (any tool but the default one). */
export function codexState(r: ToolReadiness): PickerToolState {
  const tool = r.tool;
  const name = r.label || toolLabel(tool);
  const { current, legacy } = splitByVersion(r.models, tool);
  // A fresh sign-in has no model list until the tool first ran: its own default keeps the chat reachable.
  if (r.ready && r.models.length === 0) current.push({ tool, id: r.defaultModel ?? '', label: `${name} default model` });
  return {
    tool,
    label: name,
    ready: r.ready,
    blocker: r.ready ? '' : blockerOf(r) || 'signed-out',
    current,
    legacy,
    efforts: [...new Set(r.models.flatMap((m) => m.efforts))],
  };
}

/** Every model of every tool whose label or id holds the query (case-insensitive), in rail order. */
export function searchModels(tools: PickerToolState[], query: string): PickerModel[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return tools.flatMap((t) => [...t.current, ...t.legacy]).filter((m) => m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
}

/** ⌘1-9: the n-th row of what is on screen, first nine only. */
export function shortcutFor(index: number): string | null {
  return index >= 0 && index < 9 ? `⌘${index + 1}` : null;
}


/** The OpenRouter rail from the codex row's block (D6): connected models by name, in the order
 *  they were connected. */
export function openRouterState(p: OpenRouterProvider): PickerToolState {
  return {
    tool: OPENROUTER_RAIL,
    label: OPENROUTER_LABEL,
    ready: p.ready,
    blocker: p.blocker,
    current: p.models.map((m) => ({ tool: OPENROUTER_RAIL, id: m.id, label: m.name || m.id, efforts: m.efforts ?? [] })),
    legacy: [],
    efforts: [],
    openRouter: true,
  };
}

/** A tool the route lists and `/api/agent/tools` does not (a newly registered adapter): its state
 *  from the route alone, one row per model with its own efforts. */
export function runtimeState(rt: RuntimeTool): PickerToolState {
  const tool = wireIdOf(rt);
  const rows: PickerModel[] = rt.models.map((m) => ({ tool, id: m.id, label: m.label, efforts: m.efforts.map((e) => e.id) }));
  return {
    tool,
    label: rt.label,
    ready: rt.ready,
    blocker: rt.ready ? '' : rt.blocker === 'signed-out' ? 'signed-out' : 'wont-start',
    current: rows,
    legacy: [],
    efforts: [...new Set(rt.models.flatMap((m) => m.efforts.map((e) => e.id)))],
  };
}

/**
 * The picker's tools with what the route knows laid over them (plan gemini-esitlik C5, D6):
 *  - each tool's own name from the registry ("Gemini");
 *  - a row whose model (the exact id sent, effort included) has a live capacity mark wears
 *    "şu an kapasite yok", and the tool's footer says when it is tried again;
 *  - a tool the route lists that the rail does not have yet is added at the end (`addUnlisted`,
 *    on for a chat), so a new adapter appears with no dashboard edit. A saved job's chip lists only
 *    the tools that job can run on, so it passes false.
 */
export interface WithRuntimeOptions { now?: number; effort?: string; addUnlisted?: boolean }

export function withRuntime(states: PickerToolState[], runtime: readonly RuntimeTool[], t: Translate, o: WithRuntimeOptions = {}): PickerToolState[] {
  if (!runtime.length) return states;
  const now = o.now ?? Date.now();
  const effort = o.effort ?? '';
  const out = states.map((s) => {
    const rt = findRuntimeTool(s.tool, runtime);
    if (!rt) return s;
    let footer: string | undefined;
    const mark = (m: PickerModel): PickerModel => {
      const until = capacityUntilOf(s.tool, m.id, m.efforts?.length ? effort || null : null, now, runtime);
      if (!until) return m;
      if (!footer) footer = capacityFooter(m.label || modelLabelOf(s.tool, m.id, runtime), until, t, now);
      return { ...m, note: t('runtime.capacity.note') };
    };
    // A grouped row's note and footer follow its chips' own marks (ModelPicker, per effort).
    const current = groupByModel(s.tool, s.current, runtime, now).map((m) => (m.variants ? m : mark(m)));
    const legacy = groupByModel(s.tool, s.legacy, runtime, now).map((m) => (m.variants ? m : mark(m)));
    const grouped = [...current, ...legacy].some((m) => m.variants);
    return { ...s, label: rt.label || s.label, current, legacy, ...(grouped ? { efforts: [] } : {}), ...(footer ? { footer } : {}) };
  });
  if (o.addUnlisted !== false) {
    for (const rt of runtime) {
      if (out.some((s) => findRuntimeTool(s.tool, runtime) === rt)) continue;
      out.push(runtimeState(rt));
    }
  }
  return withOpenRouter(out, runtime);
}

/** The OpenRouter rail right after Codex's, wherever Codex is listed (D6): they run on it. */
export function withOpenRouter(states: PickerToolState[], runtime: readonly RuntimeTool[]): PickerToolState[] {
  const p = openRouterProviderOf(runtime);
  if (!p || states.some((s) => s.openRouter)) return states;
  const at = states.findIndex((s) => findRuntimeTool(s.tool, runtime)?.id === OPENROUTER_ENGINE);
  if (at < 0) return states;
  return [...states.slice(0, at + 1), openRouterState(p), ...states.slice(at + 1)];
}
