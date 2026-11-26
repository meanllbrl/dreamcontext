/**
 * The Claude model ids real sessions on this Mac REPORTED running (`message.model` in a
 * transcript, which is what `system:init` names), kept so the pickers can name the current model
 * of a family from what actually ran: when `opus` starts answering as `claude-opus-5-6`, the first
 * transcript read says so and the picker reads "Opus 5.6" without a dreamcontext release.
 *
 * One small file, `~/.dreamcontext/claude-models-seen.json` (`{ "ids": [...] }`), read once per
 * process and written only when a new id appears. Only real Claude ids are kept
 * (`parseClaudeModelId`), canonical (no `[1m]` tag, no date stamp), so the file stays a few dozen
 * entries. Never throws: an unreadable or unwritable file leaves the build's table standing.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { parseClaudeModelId } from './model-list.js';

const loaded = new Map<string, Set<string>>();
let rev = 0;

export const seenModelsFile = (home: string = homedir()): string => join(home, '.dreamcontext', 'claude-models-seen.json');

function load(home: string): Set<string> {
  const have = loaded.get(home);
  if (have) return have;
  const set = new Set<string>();
  try {
    const j = JSON.parse(readFileSync(seenModelsFile(home), 'utf-8')) as { ids?: unknown };
    if (Array.isArray(j.ids)) for (const id of j.ids) {
      const p = typeof id === 'string' ? parseClaudeModelId(id) : null;
      if (p) set.add(p.id);
    }
  } catch { /* none yet */ }
  loaded.set(home, set);
  return set;
}

function realHome(): string {
  try { return userInfo().homedir; } catch { return ''; }
}

/** The ids seen so far, canonical. */
export function seenModelIds(home: string = homedir()): string[] {
  return [...load(home)];
}

/** Bumped whenever a new id is noted: a cache built from {@link seenModelIds} rebuilds on a change. */
export function seenModelsRev(): number {
  return rev;
}

/** Note an id a session reported. True when it was new (and was persisted). */
export function noteSeenModel(raw: string, home: string = homedir()): boolean {
  const p = parseClaudeModelId(raw);
  if (!p) return false;
  const set = load(home);
  if (set.has(p.id)) return false;
  set.add(p.id);
  rev += 1;
  // A test run never writes a fixture's made-up id into the developer's real picker.
  if (process.env.VITEST && home === realHome()) return true;
  try {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    const file = seenModelsFile(home);
    // Another server process may have added an id since this one loaded: merge before the write.
    try {
      const j = JSON.parse(readFileSync(file, 'utf-8')) as { ids?: unknown };
      if (Array.isArray(j.ids)) for (const id of j.ids) {
        const q = typeof id === 'string' ? parseClaudeModelId(id) : null;
        if (q) set.add(q.id);
      }
    } catch { /* none yet */ }
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ ids: [...set].sort() }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  } catch { /* kept in memory for this process */ }
  return true;
}

/** Tests only: forget what this process loaded. */
export function resetSeenModelsForTest(): void {
  loaded.clear();
  rev = 0;
}
