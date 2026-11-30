/**
 * Light modules never load the registry (plan gemini-esitlik W4; class: a light module loads the
 * registry). `agent-runtime/registry.ts` loads every adapter and, through the Claude adapter, every
 * Claude launch site: some 470 modules (runner, sleep, the sleep-state lock). In W4 round 1 seven
 * light modules started importing `agent-runtime/index.js`; the test setup file reaches two of them
 * (session-origin -> goal-live -> session-id; super/capacity -> super/store -> super/jobs), so every
 * test file had those modules loaded before its own `vi.mock`, and about 95 tests went red.
 *
 * This walks the STATIC relative import graph from each light entry (value imports and
 * `export ... from`; `import type` skipped; `.js` read as its `.ts`/`.tsx`; `.json` skipped;
 * dynamic `import()` is not static and is not followed) and asserts the registry is not in it.
 * It also pins P5: the private-library modules `index.ts` re-exports never import the index back.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const REGISTRY = 'src/lib/agent-runtime/registry.ts';
const INDEX = 'src/lib/agent-runtime/index.ts';

/** A static relative import or re-export, never `import type` / `export type`. */
const IMPORT_RE = /^\s*(?:import|export)\s+(?!type\b)[^'"]*?from\s+['"](\.[^'"]+)['"]|^\s*import\s+['"](\.[^'"]+)['"]/gm;

/** Strip block and line comments, so a commented-out import is not an edge. */
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\\w])\/\/.*$/gm, '$1');

function resolveSpec(from: string, spec: string): string | null {
  let p = resolve(dirname(from), spec);
  if (p.endsWith('.json')) return null;
  if (p.endsWith('.js') || p.endsWith('.mjs')) {
    const stem = p.replace(/\.m?js$/, '');
    for (const ext of ['.ts', '.tsx', '.mts']) if (existsSync(stem + ext)) return stem + ext;
    return existsSync(p) ? p : null;
  }
  for (const ext of ['', '.ts', '.tsx', '/index.ts']) if (existsSync(p + ext)) return p + ext;
  return null;
}

/** Every file reachable from `entry`, each with the file that first imported it (breadth first). */
export function importGraph(entry: string): Map<string, string | null> {
  const seen = new Map<string, string | null>();
  const queue: Array<[string, string | null]> = [[resolve(ROOT, entry), null]];
  while (queue.length) {
    const [file, parent] = queue.shift()!;
    if (seen.has(file)) continue;
    seen.set(file, parent);
    let src: string;
    try { src = stripComments(readFileSync(file, 'utf-8')); } catch { continue; }
    for (const m of src.matchAll(IMPORT_RE)) {
      const next = resolveSpec(file, (m[1] ?? m[2])!);
      if (next && !seen.has(next)) queue.push([next, file]);
    }
  }
  return seen;
}

/** The import chain from the entry to `target`, repo-relative, or null when it is not reached. */
export function chainTo(entry: string, target: string): string[] | null {
  const graph = importGraph(entry);
  const hit = resolve(ROOT, target);
  if (!graph.has(hit)) return null;
  const chain: string[] = [];
  for (let at: string | null | undefined = hit; at; at = graph.get(at)) chain.push(relative(ROOT, at).split('\\').join('/'));
  return chain.reverse();
}

const LIGHT_ENTRIES = [
  // The test setup file every test file loads first.
  'tests/setup/isolate-spawn-env.ts',
  // hook.ts's light helpers (the gate hook runs on every tool call).
  'src/lib/hook-tool.ts',
  'src/lib/model-facts.ts',
  'src/lib/snapshot-budget.ts',
  // The chains the setup file walks, and the modules round 1 made heavy.
  'src/lib/session-origin.ts',
  'src/lib/goal-live.ts',
  'src/lib/session-id.ts',
  'src/lib/owner-words.ts',
  'src/lib/tool-switch.ts',
  'src/lib/tool-text.ts',
  'src/lib/eco-plus.ts',
  'src/lib/account-switch.ts',
  'src/lib/super/capacity.ts',
  'src/lib/super/store.ts',
  'src/lib/super/jobs.ts',
  'src/lib/super/tools-block.ts',
] as const;

const FIX = 'Keep this module light (D17 light reason: it is on the hook or test-setup path): never import '
  + "`agent-runtime/index.js` (or the registry) from it. Ask for a tool's fact through a light core module, "
  + 'a lazy `await import()` at the call site, or a value the heavy caller passes in.';

describe('light modules never load the agent-runtime registry', () => {
  it('the walker finds the registry where it is (control)', () => {
    expect(chainTo(INDEX, REGISTRY)).toEqual([INDEX, REGISTRY]);
    expect(chainTo('src/lib/agent-runtime/core/surface-policy.ts', REGISTRY)).toBeNull();
  });

  for (const entry of LIGHT_ENTRIES) {
    it(`${entry} does not reach ${REGISTRY}`, () => {
      expect(existsSync(join(ROOT, entry)), `${entry} is missing: update this list`).toBe(true);
      const chain = chainTo(entry, REGISTRY);
      expect(chain, chain ? `${entry} loads the registry:\n  ${chain.join('\n  -> ')}\n${FIX}` : '').toBeNull();
    });
  }
});

describe('P5: the private library index.ts re-exports never imports the index back', () => {
  for (const mod of [
    'src/lib/agent-runtime/adapters/gemini/gate.ts',
    'src/lib/t3-bridge/registry.ts',
    'src/lib/t3-bridge/headless-envelope.ts',
  ]) {
    it(`${mod} has no static path to ${INDEX}`, () => {
      const chain = chainTo(mod, INDEX);
      expect(chain, chain ? `a cycle through the index:\n  ${chain.join('\n  -> ')}\n${FIX}` : '').toBeNull();
    });
  }
});
