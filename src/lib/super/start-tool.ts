/**
 * D12 (plan codex-her-yerde): one rule for the tool a Super starts on, whoever starts it (the
 * window's pane or the server's headless wake).
 *
 * - A Super with a conversation starts on the tool that conversation lives in: a non-default tool
 *   whose `superLeader` runs keeps it; one that cannot lead starts on the default tool with one
 *   grey line (`cannotLead`); a default-tool transcript stays on the default tool.
 * - A Super with no conversation uses its saved default: main's `superTool` with its model and
 *   effort, a member's own tool and model; again only when that tool can lead.
 *
 * A model saved for one tool never reaches another: a model is carried only to the tool it was
 * saved with, else the tool's own default ('') or, on the default tool, the fallback pair.
 *
 * The dashboard mirrors `superStartRule` in `memberStageModel.ts` (it cannot import this file);
 * tests/unit/super-start-tool.test.ts pins both to one table.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { capRuns, capability, defaultToolId, listAdapters, resolveToolId } from '../agent-runtime/index.js';
import { resolveAgentSession, resolvePaneTool } from '../agent-session-map.js';

export interface SuperSaved { tool: string; model: string; effort: string }
export interface SuperStart {
  /** The non-default tool the Super starts on, or null for the default tool. */
  tool: string | null;
  model: string;
  effort: string;
  /** The wanted tool cannot lead a Super: it starts on the default tool, with the grey line. */
  cannotLead: boolean;
}

const isDefault = (tool: string | null | undefined): boolean => !tool || resolveToolId(tool) === defaultToolId();

/** Whether `tool` can lead a Super (its `superLeader` capability runs). */
export function leadsSuper(tool: string): boolean {
  return capRuns(capability(tool, 'superLeader'));
}

/**
 * The rule. `livesOn`: the tool the Super's conversation lives in ('' = the default tool), or null
 * when it has none yet. `fallback`: the default tool's pair when nothing saved fits it.
 */
export function superStartRule(o: {
  livesOn: string | null;
  saved: SuperSaved;
  fallback: { model: string; effort: string };
  leads?: (tool: string) => boolean;
}): SuperStart {
  const leads = o.leads ?? leadsSuper;
  const want = o.livesOn !== null ? o.livesOn : o.saved.tool;
  const savedOnDefault = isDefault(o.saved.tool);
  const onDefault = (cannotLead: boolean): SuperStart => ({
    tool: null,
    model: (savedOnDefault && o.saved.model) || o.fallback.model,
    effort: (savedOnDefault && o.saved.effort) || o.fallback.effort,
    cannotLead,
  });
  if (isDefault(want)) return onDefault(false);
  if (!leads(want)) return onDefault(true);
  const same = !savedOnDefault && resolveToolId(o.saved.tool) === resolveToolId(want);
  return { tool: want, model: same ? o.saved.model : '', effort: same ? o.saved.effort : '', cannotLead: false };
}

/** Which non-default tool holds `thread` in its own history, by its adapter's sources (memoised:
 *  a thread never changes tool). */
const threadTool = new Map<string, string>();
function nonDefaultToolOfThread(thread: string, home: string): string | null {
  const known = threadTool.get(thread);
  if (known) return known;
  const id = thread.toLowerCase();
  for (const a of listAdapters().slice(1)) {
    let sources: string[] = [];
    try { sources = a.history.sources(home); } catch { sources = []; }
    for (const src of sources) {
      let hit = false;
      try {
        hit = a.history.list ? a.history.list(src).some((r) => r.id.toLowerCase() === id) : existsSync(join(src, `${thread}.jsonl`));
      } catch { hit = false; }
      if (hit) {
        if (threadTool.size > 500) threadTool.clear();
        threadTool.set(thread, a.id);
        return a.id;
      }
    }
  }
  return null;
}

/**
 * The tool a Super's conversation lives in: '' for a default-tool transcript, a tool id when its
 * tab map entry names a thread of another tool, null when it has no conversation yet.
 * `defaultExists` answers whether the default tool holds the id (Claude's transcript lookup).
 * `memo: false` (the headless wake, which starts the Super) always looks: a miss memo from a view
 * seconds earlier must not open a Codex conversation on the default tool.
 */
export function superConversationTool(contextRoot: string, sessionId: string, defaultExists: (id: string) => boolean, home: string, o: { memo?: boolean } = {}): string | null {
  if (!sessionId) return null;
  const key = `${contextRoot}\0${sessionId}`;
  const missed = o.memo === false ? undefined : noConversationAt.get(key);
  if (missed !== undefined && Date.now() - missed < NO_CONVERSATION_MS) return null;
  const found = conversationToolOf(contextRoot, sessionId, defaultExists, home);
  if (found === null) {
    if (noConversationAt.size > 500) noConversationAt.clear();
    noConversationAt.set(key, Date.now());
  } else noConversationAt.delete(key);
  return found;
}

/** A Super with no conversation yet is looked up again only after this long (every view asks). */
const NO_CONVERSATION_MS = 10_000;
const noConversationAt = new Map<string, number>();

function conversationToolOf(contextRoot: string, sessionId: string, defaultExists: (id: string) => boolean, home: string): string | null {
  // The owner moved this Super to another tool (its pane last started there): it lives there now,
  // even before that tool's first turn, while its Claude transcript still sits under its id. A
  // wake that read the transcript first answered on Claude under a picker saying Codex (field
  // 2026-12-15). A pane back on the default tool falls through to the transcript rules below.
  let picked: string | null = null;
  try { picked = resolvePaneTool(contextRoot, sessionId); } catch { picked = null; }
  if (picked && !isDefault(picked)) return picked;
  if (defaultExists(sessionId)) return '';
  let current = '';
  try { current = resolveAgentSession(contextRoot, sessionId); } catch { current = ''; }
  if (current && current !== sessionId) {
    if (defaultExists(current)) return '';
    const tool = nonDefaultToolOfThread(current, home);
    if (tool) return tool;
  }
  return null;
}

/** Tests only. */
export function _resetSuperStartToolForTests(): void { threadTool.clear(); noConversationAt.clear(); }
