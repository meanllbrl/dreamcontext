import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installAgentForPlatform, applySleepSpecialistOverrides } from '../../src/lib/install-agents.js';
import { emptyManifest, recordFile, writeManifest, readManifest } from '../../src/lib/manifest.js';
import { updateSetupConfig } from '../../src/lib/setup-config.js';
import { agentBaselineSha, readSpecialistFrontmatter } from '../../src/lib/sleep-specialist-frontmatter.js';

/**
 * `applySleepSpecialistOverrides` re-copies from the REAL package agents dir
 * (`findPackageDir('agents')`), which in this repo is `agents/`. The two tests
 * that exercise that path assert against the shipped file rather than a literal,
 * so changing a shipped default cannot silently rot them.
 */
const PACKAGED_COORDINATOR = readSpecialistFrontmatter(
  readFileSync(join(__dirname, '..', '..', 'agents', 'sleep-coordinator.md'), 'utf8'),
);

/**
 * A6 end to end: a brain's per-specialist model/effort must survive the install
 * path (which is what `install-skill` / `setup` / `update --core-only` all run),
 * and re-applying one specialist's change must never disturb another's file —
 * least of all one somebody customized by hand.
 */

let root = '';
let pkgAgents = '';

const AGENT = `---
name: sleep-coordinator
description: >
  The one sleep agent.
tools: Read, Write, Edit, Bash, Glob, Grep
model: claude-opus-5
effort: medium
skills:
  - dreamcontext
---

# Sleep Coordinator

Body prose that must never be rewritten by an override.
`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dc-a6-'));
  mkdirSync(join(root, '_dream_context', 'state'), { recursive: true });
  pkgAgents = mkdtempSync(join(tmpdir(), 'dc-a6-pkg-'));
  writeFileSync(join(pkgAgents, 'sleep-coordinator.md'), AGENT);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(pkgAgents, { recursive: true, force: true });
});

const installed = (name = 'sleep-coordinator') =>
  readFileSync(join(root, '.claude', 'agents', `${name}.md`), 'utf8');

function install(): { relPath: string; baselineSha: string } {
  return installAgentForPlatform('claude', root, join(pkgAgents, 'sleep-coordinator.md'));
}

describe('installAgentForPlatform injects the brain\'s override', () => {
  it('writes the packaged file verbatim when the brain configured nothing', () => {
    install();
    expect(installed()).toBe(AGENT);
  });

  it('injects the configured model and effort', () => {
    updateSetupConfig(root, {
      sleep: { specialists: { 'sleep-coordinator': { model: 'claude-haiku-4-5', effort: 'low' } } },
    });
    install();
    const out = installed();
    expect(out).toContain('model: claude-haiku-4-5');
    expect(out).toContain('effort: low');
    expect(out).not.toContain('model: claude-opus-5');
  });

  it('leaves the body byte-identical while injecting', () => {
    updateSetupConfig(root, { sleep: { specialists: { 'sleep-coordinator': { model: 'claude-haiku-4-5' } } } });
    install();
    expect(installed()).toContain('Body prose that must never be rewritten by an override.');
  });

  it('survives a RE-install — the packaged default never wins back', () => {
    updateSetupConfig(root, { sleep: { specialists: { 'sleep-coordinator': { model: 'claude-haiku-4-5' } } } });
    install();
    install(); // second run == `dreamcontext update --core-only`
    expect(installed()).toContain('model: claude-haiku-4-5');
  });

  it('reports a baselineSha describing the PACKAGE, unchanged by the override', () => {
    const clean = install();
    updateSetupConfig(root, { sleep: { specialists: { 'sleep-coordinator': { model: 'claude-haiku-4-5' } } } });
    const overridden = install();
    expect(overridden.baselineSha).toBe(clean.baselineSha);
    expect(clean.baselineSha).toBe(agentBaselineSha(AGENT));
  });

  it('ignores non-specialist agents entirely', () => {
    writeFileSync(join(pkgAgents, 'reviewer.md'), '---\nname: reviewer\nmodel: claude-opus-5\n---\n\n# R\n');
    updateSetupConfig(root, { sleep: { specialists: { 'sleep-coordinator': { model: 'claude-haiku-4-5' } } } });
    installAgentForPlatform('claude', root, join(pkgAgents, 'reviewer.md'));
    expect(installed('reviewer')).toContain('model: claude-opus-5');
  });
});

describe('applySleepSpecialistOverrides is scoped to what changed', () => {
  function seedManifest(baselineSha: string): void {
    const m = emptyManifest();
    recordFile(m, '.claude/agents/sleep-coordinator.md', '1.0.0', 'agent', { baselineSha });
    writeManifest(root, m);
  }

  it('records the baseline on the manifest entry at install time', () => {
    const { relPath, baselineSha } = install();
    seedManifest(baselineSha);
    expect(readManifest(root)?.files[relPath]?.baselineSha).toBe(baselineSha);
  });

  it('patches a CUSTOMIZED agent\'s frontmatter without touching its body', () => {
    const { baselineSha } = install();
    seedManifest(baselineSha);
    const customized = AGENT.replace('Body prose', 'MY OWN body prose');
    writeFileSync(join(root, '.claude', 'agents', 'sleep-coordinator.md'), customized);

    updateSetupConfig(root, { sleep: { specialists: { 'sleep-coordinator': { effort: 'high' } } } });
    const res = applySleepSpecialistOverrides(root, ['sleep-coordinator']);

    expect(res.updated).toEqual(['.claude/agents/sleep-coordinator.md']);
    const out = installed();
    expect(out).toContain('MY OWN body prose');   // customization survived
    expect(out).toContain('effort: high');        // setting applied
  });

  it('clearing an override on a customized agent restores the PACKAGED values', () => {
    const { baselineSha } = install();
    seedManifest(baselineSha);
    writeFileSync(
      join(root, '.claude', 'agents', 'sleep-coordinator.md'),
      AGENT.replace('model: claude-opus-5', 'model: claude-haiku-4-5').replace('Body prose', 'MY OWN body prose'),
    );
    applySleepSpecialistOverrides(root, ['sleep-coordinator']); // no override configured
    const out = installed();
    expect(out).toContain(`model: ${PACKAGED_COORDINATOR.model}`);  // back to what the package ships
    expect(out).not.toContain('model: claude-haiku-4-5');
    expect(out).toContain('MY OWN body prose');     // still not our file to rewrite
  });

  it('re-copies an UNCUSTOMIZED agent from the package with the new override', () => {
    const { baselineSha } = install();
    seedManifest(baselineSha);
    updateSetupConfig(root, { sleep: { specialists: { 'sleep-coordinator': { model: 'claude-sonnet-5' } } } });
    applySleepSpecialistOverrides(root, ['sleep-coordinator']);
    expect(installed()).toContain('model: claude-sonnet-5');
  });

  it('never touches a non-specialist agent when the coordinator\'s setting changes', () => {
    writeFileSync(join(pkgAgents, 'reviewer.md'), '---\nname: reviewer\nmodel: claude-opus-5\n---\n\n# R\n');
    install();
    installAgentForPlatform('claude', root, join(pkgAgents, 'reviewer.md'));
    const before = installed('reviewer');

    updateSetupConfig(root, { sleep: { specialists: { 'sleep-coordinator': { effort: 'high' } } } });
    applySleepSpecialistOverrides(root, ['sleep-coordinator']);

    expect(installed('reviewer')).toBe(before);
    expect(installed()).toContain('effort: high');
  });

  it('skips a specialist that is not installed rather than throwing', () => {
    const res = applySleepSpecialistOverrides(root, ['sleep-coordinator']);
    expect(res.updated).toEqual([]);
    expect(res.skipped).toEqual(['.claude/agents/sleep-coordinator.md']);
    expect(existsSync(join(root, '.claude', 'agents', 'sleep-coordinator.md'))).toBe(false);
  });

  it('is a no-op for an empty change list', () => {
    expect(applySleepSpecialistOverrides(root, [])).toEqual({ updated: [], skipped: [] });
  });
});

describe('the Sleep line reaches the agent file (effective value)', () => {
  it('an unpinned coordinator installs with the line', () => {
    updateSetupConfig(root, { sleep: { model: 'claude-haiku-4-5', effort: 'high' } });
    install();
    expect(installed()).toContain('model: claude-haiku-4-5');
    expect(installed()).toContain('effort: high');
  });

  it('a pinned coordinator keeps its own value over the line', () => {
    updateSetupConfig(root, {
      sleep: { model: 'claude-haiku-4-5', effort: 'high', specialists: { 'sleep-coordinator': { model: 'claude-sonnet-5', effort: 'low' } } },
    });
    install();
    expect(installed()).toContain('model: claude-sonnet-5');
    expect(installed()).toContain('effort: low');
  });

  it('a line change re-applied to a follower rewrites it', () => {
    updateSetupConfig(root, { sleep: { model: 'claude-haiku-4-5' } });
    install();
    updateSetupConfig(root, { sleep: { model: 'claude-opus-5' } });
    applySleepSpecialistOverrides(root, ['sleep-coordinator']);
    expect(installed()).toContain('model: claude-opus-5');
  });
});
