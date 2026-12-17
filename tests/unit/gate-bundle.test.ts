/**
 * The PreToolUse gate starts from its own small bundle (src/cli/gate.ts, 5 Dec 2026): the bin stub
 * loads `dist/gate.js` for exactly the argv shapes the installed hooks run, and the gate's import
 * graph never reaches hook.ts, another command module or the server, which would put the whole
 * CLI back into every tool call's start.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gateStart } from '../../src/cli/gate-args.js';
import { PRE_TOOL_USE_TIMEOUT_S, HOOK_SPECS } from '../../src/cli/commands/install-skill.js';

const ROOT = resolve(__dirname, '../..');

describe('gateStart: which starts load the gate bundle', () => {
  it('takes the shapes the installed hooks run', () => {
    expect(gateStart(['hook', 'pre-tool-use'])).toEqual({ format: 'claude' });
    expect(gateStart(['hook', 'pre-tool-use', '--format', 'codex'])).toEqual({ format: 'codex' });
    expect(gateStart(['hook', 'pre-tool-use', '--format=antigravity'])).toEqual({ format: 'antigravity' });
    expect(gateStart(['hook', 'pre-tool-use', '--format', 'claude'])).toEqual({ format: 'claude' });
  });

  it('sends everything else to the full CLI', () => {
    for (const args of [
      [], ['hook'], ['hook', 'stop'], ['hook', 'pre-tool-use', '--help'], ['hook', 'pre-tool-use', '--format'],
      ['hook', 'pre-tool-use', '--format', 'other'], ['hook', 'pre-tool-use', '--format', 'codex', 'extra'], ['pre-tool-use'],
    ]) expect(gateStart(args), args.join(' ')).toBeNull();
  });
});

describe('the gate bundle stays light', () => {
  it('the gate entry and its module import no command module directly', () => {
    // Transitively the lib graph still reaches some (esbuild drops what the gate never calls, which
    // the built-size check below proves); a direct import would put a whole command back in.
    const direct = /^\s*(?:import|export)\s+(?!type\b)[^'"]*?from\s+['"](\.[^'"]+)['"]|^\s*import\s+['"](\.[^'"]+)['"]/gm;
    for (const file of ['src/cli/gate.ts', 'src/cli/hooks/pre-tool-use.ts', 'src/lib/gate-cut.ts']) {
      const src = readFileSync(join(ROOT, file), 'utf-8');
      const specs = [...src.matchAll(direct)].map((m) => (m[1] ?? m[2])!);
      expect(specs.length, file).toBeGreaterThan(0);
      for (const s of specs) expect(s, `${file} imports ${s}`).not.toMatch(/commands\/|\/server\/|^\.\.\/index\.js$|program\.js$/);
    }
  });

  it('the bin stub imports nothing beyond its guard, the cache folder and the argv check', () => {
    const bin = readFileSync(join(ROOT, 'src/cli/bin.ts'), 'utf-8');
    const specs = [...bin.matchAll(/^import\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    expect(specs.sort()).toEqual(['./compile-cache-dir.js', './gate-args.js', './inspector-guard.js', 'node:fs', 'node:module']);
    expect(readFileSync(join(ROOT, 'src/cli/gate-args.ts'), 'utf-8')).not.toMatch(/^import /m);
  });

  it('is a tsup entry, and the bin stub picks it for a gate start', () => {
    expect(readFileSync(join(ROOT, 'tsup.config.ts'), 'utf-8')).toMatch(/gate:\s*'src\/cli\/gate\.ts'/);
    const bin = readFileSync(join(ROOT, 'src/cli/bin.ts'), 'utf-8');
    expect(bin).toMatch(/gateStart\(process\.argv\.slice\(2\)\)/);
    expect(bin).toMatch(/new URL\('\.\/gate\.js', import\.meta\.url\)/);
  });

  it.runIf(existsSync(join(ROOT, 'dist/gate.js')) && existsSync(join(ROOT, 'dist/cli.js')))(
    'a built dist: the gate bundle is under a quarter of the CLI bundle',
    () => {
      expect(statSync(join(ROOT, 'dist/gate.js')).size).toBeLessThan(statSync(join(ROOT, 'dist/cli.js')).size / 4);
    },
  );
});

describe('the gate timeout', () => {
  it('every Claude PreToolUse gate waits 10 s before the harness lets a call through unchecked', () => {
    expect(PRE_TOOL_USE_TIMEOUT_S).toBe(10);
    // Gates only: the Read note (`read-note`) adds context and guards nothing (plan baslik-okuma).
    const gates = HOOK_SPECS.filter((s) => s.event === 'PreToolUse' && s.name === 'pre-tool-use');
    expect(gates.length).toBeGreaterThan(0);
    for (const g of gates) expect(g.timeout).toBe(PRE_TOOL_USE_TIMEOUT_S);
  });
});
