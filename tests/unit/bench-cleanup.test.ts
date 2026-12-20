/**
 * Plan yeniden-indirme-kok C9: the two measurement tools remove the `~/.claude/projects/<slug>`
 * folder Claude Code opened for their call, and nothing else.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpendGuard, claudeProjectDirOf, removeCallProjectDir, runClaude } from '../../scripts/memory-eval/lib.js';
import * as shim from '../../scripts/memory-eval/bench/shim/claude.mjs';

let home: string;
let base: string;
let work: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bench-cleanup-home-'));
  base = join(home, '.claude', 'projects');
  mkdirSync(base, { recursive: true });
  work = mkdtempSync(join(tmpdir(), 'bench-cleanup-work-'));
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); });

describe('removeCallProjectDir', () => {
  it('the shim and the harness share one slug rule', () => {
    const cwd = realpathSync(work);
    expect(claudeProjectDirOf(cwd, { HOME: home })).toBe(shim.claudeProjectDirOf(cwd, { HOME: home }));
    expect(claudeProjectDirOf('/private/var/folders/x/T/memory-eval-call-ab.c', { HOME: home }))
      .toBe(join(base, '-private-var-folders-x-T-memory-eval-call-ab-c'));
    expect(claudeProjectDirOf('/tmp/a', { CLAUDE_CONFIG_DIR: '/c', HOME: home })).toBe('/c/projects/-tmp-a');
  });

  for (const [name, fn, prefix] of [
    ['harness', removeCallProjectDir, 'memory-eval-call-'],
    ['shim', shim.removeCallProjectDir, 'memory-bench-shim-'],
  ] as const) {
    it(`${name}: removes only its own prefixed folder, leaves every other one`, () => {
      const cwd = join(realpathSync(work), `${prefix}abc`);
      const own = claudeProjectDirOf(cwd, { HOME: home })!;
      mkdirSync(own);
      writeFileSync(join(own, 's.jsonl'), '{}\n');
      const other = join(base, '-Users-me-proj');
      mkdirSync(other);
      const unprefixed = claudeProjectDirOf(join(realpathSync(work), 'something-else'), { HOME: home })!;
      mkdirSync(unprefixed);
      expect(fn(cwd, { HOME: home }, prefix)).toBe(true);
      expect(existsSync(own)).toBe(false);
      expect(fn(join(realpathSync(work), 'something-else'), { HOME: home }, prefix)).toBe(false);
      expect(existsSync(unprefixed)).toBe(true);
      expect(existsSync(other)).toBe(true);
      // A missing folder is a no-op, never a throw.
      expect(fn(cwd, { HOME: home }, prefix)).toBe(false);
    });
  }

  it('runClaude leaves no slug folder behind after a call (a fake claude opens one, as the real one does)', async () => {
    const fake = join(work, 'claude');
    // The fake writes `<HOME>/.claude/projects/<slug of its cwd>/s.jsonl`, the real CLI's layout.
    writeFileSync(fake, `#!/bin/sh\ncat >/dev/null\nnode -e 'const p=require("path"),fs=require("fs");const d=p.join(process.env.HOME,".claude","projects",process.cwd().replace(/[^A-Za-z0-9]/g,"-"));fs.mkdirSync(d,{recursive:true});fs.writeFileSync(p.join(d,"s.jsonl"),"{}")'\necho '{"type":"result","result":"ok","total_cost_usd":0,"session_id":"s1","is_error":false}'\n`);
    chmodSync(fake, 0o755);
    const keepHome = process.env.HOME;
    const keepCfg = process.env.CLAUDE_CONFIG_DIR;
    process.env.HOME = home;
    delete process.env.CLAUDE_CONFIG_DIR; // the fake, like Claude without it, files under HOME
    try {
      const guard = new SpendGuard({ script: 'test', capUsd: 1, ledger: join(work, 'spend.jsonl'), confirm: true, log: () => {} });
      guard.announce(1, 0, 0.01, 'a fake call');
      const r = await runClaude(['-p', '--output-format', 'json'], { guard, id: 'c1', maxUsd: 0.01, timeoutMs: 20_000, input: 'x', bin: fake });
      expect(r.ok, r.stderr).toBe(true);
    } finally {
      process.env.HOME = keepHome;
      if (keepCfg !== undefined) process.env.CLAUDE_CONFIG_DIR = keepCfg;
    }
    expect(readdirSync(base).filter((d) => d.includes('memory-eval-call-'))).toEqual([]);
  });
});
