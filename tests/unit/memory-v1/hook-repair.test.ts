/**
 * SessionStart's two version chores (plan hafiza-v2-ayar step 6), in process:
 * - `syncMemoryLocalHalf`: the local-half repair runs once when the install does not read as the
 *   brain's version, and a second run writes nothing (the repair is judged by content).
 * - `ensureRequiresNotice`: V2 only (the hook calls it only on V2); it writes the soul's
 *   dc:requires block when missing and nothing when it is there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const runs: Array<{ project: string; version: number | undefined }> = [];

vi.mock('../../../src/lib/memory-local-half.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/lib/memory-local-half.js')>();
  return {
    ...real,
    // A stand-in repair that leaves the install in the asked version, the way the real one does.
    runMemoryLocalHalf: vi.fn(async (projectRoot: string, opts: { memoryVersion?: 1 | 2 } = {}) => {
      runs.push({ project: projectRoot, version: opts.memoryVersion });
      const agents = join(projectRoot, '.claude', 'agents');
      mkdirSync(agents, { recursive: true });
      if (opts.memoryVersion === 2) {
        writeFileSync(join(agents, `${real.SLEEP_COORDINATOR_AGENT}.md`), '---\nname: sleep-coordinator\n---\n');
        appendFileSync(join(projectRoot, '.claude', 'skills', 'dreamcontext', 'SKILL.md'), `\n${real.MEMORY_V2_SKILL_MARKER}\n`);
        return { installed: ['.claude/agents/sleep-coordinator.md', '.claude/skills/dreamcontext/SKILL.md'], removed: [] };
      }
      return { installed: [], removed: [] };
    }),
  };
});

import { ensureRequiresNotice, syncMemoryLocalHalf } from '../../../src/cli/commands/hook.js';
import { REQUIRES_OPEN } from '../../../src/lib/requires-notice.js';
import { makeVault, PLAIN_SOUL, type Vault } from './_vault.js';

let v: Vault;
let errSpy: ReturnType<typeof vi.spyOn>;

/** A V1 (0.50.x) install: the core skill with no V2 marker and no coordinator. */
function v1Install(): string {
  const dir = join(v.project, '.claude', 'skills', 'dreamcontext');
  mkdirSync(dir, { recursive: true });
  const skill = join(dir, 'SKILL.md');
  writeFileSync(skill, '---\nname: dreamcontext\n---\n\nThe V1 skill.\n');
  return skill;
}

beforeEach(() => {
  runs.length = 0;
  v = makeVault('repair');
  v.soul(PLAIN_SOUL);
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  errSpy.mockRestore();
  v.cleanup();
});

describe('syncMemoryLocalHalf', () => {
  it('V1 brain with a V1 install: nothing runs', async () => {
    v1Install();
    await syncMemoryLocalHalf(v.root, 1);
    expect(runs).toEqual([]);
  });

  it('V2 brain with a V1 install: the repair runs once; a second start writes nothing', async () => {
    v.v2();
    const skill = v1Install();
    await syncMemoryLocalHalf(v.root, 2);
    expect(runs).toEqual([{ project: v.project, version: 2 }]);
    expect(errSpy.mock.calls.map((c) => String(c[0])).join('\n')).toContain('brought to memory V2');
    const after = statSync(skill).mtimeMs;
    await syncMemoryLocalHalf(v.root, 2);
    expect(runs).toHaveLength(1);
    expect(statSync(skill).mtimeMs).toBe(after);
  });

  it('no installed skill (Codex-only): nothing runs on either version', async () => {
    await syncMemoryLocalHalf(v.root, 1);
    v.v2();
    await syncMemoryLocalHalf(v.root, 2);
    expect(runs).toEqual([]);
  });

  it('never throws', async () => {
    await expect(syncMemoryLocalHalf(join(v.root, 'missing', '_dream_context'), 2)).resolves.toBeUndefined();
  });
});

describe('ensureRequiresNotice', () => {
  it('V2: writes the block once; the second call writes nothing', () => {
    v.v2();
    ensureRequiresNotice(v.root);
    const soul = readFileSync(join(v.root, 'core', '0.soul.md'), 'utf-8');
    expect(soul).toContain(REQUIRES_OPEN);
    expect(soul).toContain('needs dreamcontext 0.50.6 or newer');
    expect(soul.startsWith('---\nname: mv1-test')).toBe(true);
    ensureRequiresNotice(v.root);
    expect(readFileSync(join(v.root, 'core', '0.soul.md'), 'utf-8')).toBe(soul);
  });

  it('V2: the block names the mark\'s own requires', () => {
    v.v2('0.51.0');
    ensureRequiresNotice(v.root);
    expect(readFileSync(join(v.root, 'core', '0.soul.md'), 'utf-8')).toContain('needs dreamcontext 0.51.0 or newer');
  });

  it('no soul: nothing written, nothing thrown', () => {
    v.v2();
    const soul = join(v.root, 'core', '0.soul.md');
    writeFileSync(soul, '');
    expect(() => ensureRequiresNotice(join(v.root, 'nowhere'))).not.toThrow();
  });
});
