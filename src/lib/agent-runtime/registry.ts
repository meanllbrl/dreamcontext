/**
 * The compiled-in adapters (plan gemini-esitlik D1, D2). The only place a tool is chosen by id:
 * feature code asks {@link getAdapter} with the id it holds (stored ids included, so a stored
 * `antigravity` resolves to the Gemini adapter) and never compares ids itself.
 *
 * The echo adapter of C3 exists only in tests, injected with {@link setTestAdapters}.
 */
import type { AgentAdapter, CapState, ToolId } from './contract.js';
import { capState } from './contract.js';
import { claudeAdapter } from './adapters/claude/index.js';
import { geminiAdapter } from './adapters/gemini/index.js';
import { codexAdapter } from './adapters/codex/index.js';

/** Registry order: the default tool first, then the rest in the order the owner meets them. */
const compiled = (): AgentAdapter[] => [claudeAdapter, geminiAdapter, codexAdapter];

let testAdapters: AgentAdapter[] | null = null;

/** Tests only: extra adapters appended after the compiled ones (null = none). */
export function setTestAdapters(extra: AgentAdapter[] | null): void {
  testAdapters = extra ? [...extra] : null;
}

/** Every registered adapter, compiled ones first. */
export function listAdapters(): AgentAdapter[] {
  const out = compiled().filter((a): a is AgentAdapter => !!a);
  for (const a of testAdapters ?? []) if (!out.some((b) => b.id === a.id)) out.push(a);
  return out;
}

/** The registry id for an id or a stored id, or null when no adapter answers to it. */
export function resolveToolId(id: string | null | undefined): ToolId | null {
  if (typeof id !== 'string' || !id) return null;
  const all = listAdapters();
  return (all.find((a) => a.id === id) ?? all.find((a) => a.storedIds.includes(id)))?.id ?? null;
}

/** The adapter for an id or a stored id, or null. */
export function getAdapter(id: string | null | undefined): AgentAdapter | null {
  const resolved = resolveToolId(id);
  return resolved ? listAdapters().find((a) => a.id === resolved) ?? null : null;
}

/**
 * D2: what feature code asks instead of comparing ids. A capability or surface the adapter does
 * not declare, or an unknown tool, is `no` with the reason.
 */
export function capability(tool: string | null | undefined, name: string): CapState {
  const a = getAdapter(tool);
  if (!a) return { state: 'no', why: `${tool ?? ''} is not a registered tool.`.trim() };
  return capState(a.capabilities, name);
}

/** The default tool: the first registered adapter. */
export function defaultToolId(): ToolId {
  return listAdapters()[0]!.id;
}
