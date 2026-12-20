/**
 * Is this start the PreToolUse gate (`dreamcontext hook pre-tool-use [--format <f>]`)? Read by the
 * bin stub (src/cli/bin.ts) to load `dist/gate.js` instead of the whole CLI, so it imports nothing.
 *
 * Only the exact shapes the installed hooks run are taken: Claude's (no flag), Codex's
 * (`--format codex`) and Antigravity's (`--format antigravity`); `--format claude` is the default
 * spelled out. Anything else (help, another option, an unknown format, an extra argument) is null
 * and goes to the full CLI, which answers it exactly as before.
 */
const FORMATS: ReadonlySet<string> = new Set(['claude', 'codex', 'antigravity']);

export function gateStart(args: readonly string[]): { format: string } | null {
  if (args[0] !== 'hook' || args[1] !== 'pre-tool-use') return null;
  const rest = args.slice(2);
  if (rest.length === 0) return { format: 'claude' };
  let value: string | undefined;
  if (rest.length === 1 && rest[0]!.startsWith('--format=')) value = rest[0]!.slice('--format='.length);
  else if (rest.length === 2 && rest[0] === '--format') value = rest[1];
  return value !== undefined && FORMATS.has(value) ? { format: value } : null;
}
