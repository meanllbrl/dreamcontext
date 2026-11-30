/**
 * Plan canli-veri-katmani C6 / Decision 8: the project registry drops a project only when it sits
 * under a scratch root AND its folder is gone, only inside a write that was happening anyway, and
 * the registry read is cached by stamp but hands every caller its own copy.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  automationsRegistryPath, getApproval, listRegisteredProjects, readAutomationsRegistry, writeAutomationsRegistry,
} from '../../src/lib/automations/registry.js';

let home: string;
let scratch: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'registry-prune-home-'));
  scratch = mkdtempSync(join(tmpdir(), 'registry-prune-proj-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

const entry = { approvals: {} };

function seed(projects: Record<string, unknown>): void {
  const p = automationsRegistryPath(home);
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(p, JSON.stringify({ projects }));
}

describe('registry pruning', () => {
  it('drops only vanished projects under a scratch root, on a write', () => {
    const gone = join(scratch, 'gone');
    const alive = join(scratch, 'alive');
    mkdirSync(alive);
    const goneVar = '/var/folders/zz/never-there-dc-test/T/x';
    const goneTmp = '/tmp/dc-never-there-test-xyz';
    const outside = '/Users/nobody-dc-test/projects/app';
    seed({ [gone]: entry, [alive]: entry, [goneVar]: entry, [goneTmp]: entry, [outside]: entry });

    // A read never prunes and never writes.
    const before = statSync(automationsRegistryPath(home)).mtimeMs;
    const read = readAutomationsRegistry(home);
    expect(Object.keys(read.projects).sort()).toEqual([alive, gone, goneVar, goneTmp, outside].sort());
    expect(statSync(automationsRegistryPath(home)).mtimeMs).toBe(before);

    writeAutomationsRegistry(readAutomationsRegistry(home), home);
    const after = Object.keys(readAutomationsRegistry(home).projects).sort();
    expect(after).toEqual([alive, outside].sort());
  });

  it('keeps /private/var/folders paths that still exist', () => {
    const real = mkdtempSync(join(tmpdir(), 'registry-prune-kept-'));
    try {
      seed({ [real]: entry });
      writeAutomationsRegistry(readAutomationsRegistry(home), home);
      expect(Object.keys(readAutomationsRegistry(home).projects)).toEqual([real]);
    } finally {
      rmSync(real, { recursive: true, force: true });
    }
  });

  it('hands each caller its own copy of the cached read', () => {
    seed({ [scratch]: entry });
    const a = readAutomationsRegistry(home);
    (a.projects as Record<string, unknown>)['/x'] = entry;
    const b = readAutomationsRegistry(home);
    expect(Object.keys(b.projects)).toEqual([scratch]);
    expect(Object.isFrozen(b.projects)).toBe(false);
  });

  it('a malformed registry still reads as empty', () => {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(automationsRegistryPath(home), '{not json');
    expect(readAutomationsRegistry(home)).toEqual({ projects: {} });
  });
});

describe('registry read-only view', () => {
  const approval = { manifestSha256: 'h1', approvedAt: '2026-11-29T00:00:00.000Z', payloadVersion: 'automation-approval/v1' };
  it('a read-only lookup hands back its own copy and sees the next write', () => {
    seed({ [scratch]: { approvals: { job: approval } } });
    const got = getApproval(scratch, 'job', home);
    expect(got?.manifestSha256).toBe('h1');
    (got as { manifestSha256: string }).manifestSha256 = 'mutated';
    expect(getApproval(scratch, 'job', home)?.manifestSha256).toBe('h1');
    const copy = readAutomationsRegistry(home);
    copy.projects[scratch].approvals.job.manifestSha256 = 'local';
    expect(getApproval(scratch, 'job', home)?.manifestSha256).toBe('h1');
    copy.projects[scratch].approvals.job.manifestSha256 = 'h2';
    writeAutomationsRegistry(copy, home);
    expect(getApproval(scratch, 'job', home)?.manifestSha256).toBe('h2');
    expect(listRegisteredProjects(home)).toEqual([scratch]);
  });
});
