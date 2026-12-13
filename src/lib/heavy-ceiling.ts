import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { shellSegments } from './run-budget.js';

/**
 * A script that is known to outlive `builder heavy`'s default ceiling says so itself, in its head:
 *
 *   // builder-heavy-max-run: 150
 *
 * Read only for the script a runner really executes (`node x.mjs`, `npx vite-node --script x.ts`),
 * so a command that merely names the file (`grep … x.ts`) keeps the default. Kept out of
 * run-budget.ts, which is memory code (scripts/memory-gate-hash.mjs).
 */
export interface DeclaredCeiling { minutes: number; script: string }

const RUNNERS = new Set(['node', 'vite-node', 'tsx', 'bun']);
const SCRIPT = /\.[cm]?[jt]s$/;
const MARKER = /^\/\/ builder-heavy-max-run: (\d+)\s*$/m;
const HEAD_BYTES = 4096;

/** The first script file a segment's runner is handed, or null. */
function executedScript(segment: string): string | null {
  const tokens = segment.split(/\s+/).map((t) => t.replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean);
  let i = 0;
  while (i < tokens.length && (/^[A-Za-z_]\w*=/.test(tokens[i]) || tokens[i] === 'env' || tokens[i] === 'npx')) i += 1;
  if (!RUNNERS.has(tokens[i]?.split('/').pop() ?? '')) return null;
  return tokens.slice(i + 1).find((t) => !t.startsWith('-') && SCRIPT.test(t)) ?? null;
}

function head(path: string): string {
  try {
    if (!statSync(path).isFile()) return '';
    const fd = openSync(path, 'r');
    try {
      const buf = Buffer.alloc(HEAD_BYTES);
      return buf.toString('utf-8', 0, readSync(fd, buf, 0, HEAD_BYTES, 0));
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
}

/** The longest ceiling a script run by this command declares for itself; null when none does. */
export function declaredCeiling(command: string, runDir: string): DeclaredCeiling | null {
  let best: DeclaredCeiling | null = null;
  for (const segment of shellSegments(command)) {
    const script = executedScript(segment);
    const found = script ? MARKER.exec(head(resolve(runDir, script))) : null;
    const minutes = found ? Number(found[1]) : 0;
    if (script && minutes > (best?.minutes ?? 0)) best = { minutes, script };
  }
  return best;
}
