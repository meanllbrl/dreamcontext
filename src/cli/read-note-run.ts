// The Read hook's body, shared by its own small bundle (read-note.ts) and `dreamcontext hook read-note`
// through the full CLI (a dist made before the bundle existed). Never blocks: any error is silence.
import { readFileSync } from 'node:fs';
import { longReadNote } from '../lib/section-map.js';

/** The hook's answer for one PreToolUse input, or null (nothing to add). Claude's JSON shape. */
export function readNoteAnswer(raw: string): string | null {
  let input: Record<string, unknown>;
  try { input = JSON.parse(raw) as Record<string, unknown>; } catch { return null; }
  if (input.tool_name !== 'Read') return null;
  const toolInput = (typeof input.tool_input === 'object' && input.tool_input !== null ? input.tool_input : {}) as Record<string, unknown>;
  let note: string | null = null;
  try { note = longReadNote('Read', toolInput); } catch { note = null; }
  if (!note) return null;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: note } });
}

export function runReadNote(): void {
  let raw = '';
  try { raw = readFileSync(0, 'utf-8'); } catch { raw = ''; }
  const out = readNoteAnswer(raw);
  if (out) process.stdout.write(`${out}\n`);
  process.exit(0);
}
