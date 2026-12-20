/**
 * Plan hafiza-v2-ayar D8/C3: the local half is judged by content, only V2 carries a sign, and an
 * install made by 0.50.x is never touched. Fictional project; a temp folder per test.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MEMORY_V2_SKILL_MARKER, localHalfNeedsRepair, localHalfState, memoryTemplatePath,
} from '../../src/lib/memory-local-half.js';

let project: string;

beforeEach(() => { project = mkdtempSync(join(tmpdir(), 'dc-localhalf-')); });
afterEach(() => rmSync(project, { recursive: true, force: true }));

const skill = (text: string): void => {
  mkdirSync(join(project, '.claude', 'skills', 'dreamcontext'), { recursive: true });
  writeFileSync(join(project, '.claude', 'skills', 'dreamcontext', 'SKILL.md'), text);
};
const agent = (name: string): void => {
  mkdirSync(join(project, '.claude', 'agents'), { recursive: true });
  writeFileSync(join(project, '.claude', 'agents', `${name}.md`), `---\nname: ${name}\n---\n`);
};
const LONG_V1_SKILL = `---\nname: dreamcontext\n---\n${'Today\'s memory.\n'.repeat(400)}`;

describe('localHalfState', () => {
  it('reads a project with nothing installed', () => {
    expect(localHalfState(project)).toEqual({ skill: false, coordinator: false, v2Marker: false });
  });

  it('reads a 0.50.x install (no marker, the four sleep agents, no coordinator) as V1-shaped', () => {
    skill(LONG_V1_SKILL);
    for (const a of ['sleep-tasks', 'sleep-state', 'sleep-product', 'sleep-learn']) agent(a);
    expect(localHalfState(project)).toEqual({ skill: true, coordinator: false, v2Marker: false });
  });

  it('finds the marker at the end of a long skill', () => {
    skill(`${LONG_V1_SKILL}\n${MEMORY_V2_SKILL_MARKER}\n`);
    agent('sleep-coordinator');
    expect(localHalfState(project)).toEqual({ skill: true, coordinator: true, v2Marker: true });
  });

  it('does not count a marker buried far from the end', () => {
    skill(`${MEMORY_V2_SKILL_MARKER}\n${LONG_V1_SKILL}`);
    expect(localHalfState(project).v2Marker).toBe(false);
  });

  it('does not count a linked skill or coordinator', () => {
    const elsewhere = join(project, 'elsewhere.md');
    writeFileSync(elsewhere, `x\n${MEMORY_V2_SKILL_MARKER}\n`);
    mkdirSync(join(project, '.claude', 'skills', 'dreamcontext'), { recursive: true });
    symlinkSync(elsewhere, join(project, '.claude', 'skills', 'dreamcontext', 'SKILL.md'));
    mkdirSync(join(project, '.claude', 'agents'), { recursive: true });
    symlinkSync(elsewhere, join(project, '.claude', 'agents', 'sleep-coordinator.md'));
    expect(localHalfState(project)).toEqual({ skill: false, coordinator: false, v2Marker: false });
  });
});

describe('localHalfNeedsRepair (D8)', () => {
  const v1Shaped = { skill: true, coordinator: false, v2Marker: false };
  const v2Shaped = { skill: true, coordinator: true, v2Marker: true };

  it('never repairs a project with no skill installed', () => {
    expect(localHalfNeedsRepair({ skill: false, coordinator: true, v2Marker: false }, 1)).toBe(false);
    expect(localHalfNeedsRepair({ skill: false, coordinator: false, v2Marker: false }, 2)).toBe(false);
  });

  it('leaves a 0.50.5 install alone on a V1 brain', () => {
    expect(localHalfNeedsRepair(v1Shaped, 1)).toBe(false);
  });

  it('repairs a V1 brain that shows a V2 sign', () => {
    expect(localHalfNeedsRepair({ ...v1Shaped, coordinator: true }, 1)).toBe(true);
    expect(localHalfNeedsRepair({ ...v1Shaped, v2Marker: true }, 1)).toBe(true);
    expect(localHalfNeedsRepair(v2Shaped, 1)).toBe(true);
  });

  it('repairs a V2 brain that lacks a V2 sign, and leaves a full V2 install alone', () => {
    expect(localHalfNeedsRepair(v1Shaped, 2)).toBe(true);
    expect(localHalfNeedsRepair({ ...v2Shaped, coordinator: false }, 2)).toBe(true);
    expect(localHalfNeedsRepair({ ...v2Shaped, v2Marker: false }, 2)).toBe(true);
    expect(localHalfNeedsRepair(v2Shaped, 2)).toBe(false);
  });
});

describe('memoryTemplatePath', () => {
  it('gives the main tree for V2', () => {
    const p = memoryTemplatePath('CLAUDE.md', 2);
    expect(existsSync(p)).toBe(true);
    expect(p.replace(/\\/g, '/')).toMatch(/templates\/CLAUDE\.md$/);
    expect(p).not.toContain('memory-v1');
    expect(existsSync(memoryTemplatePath('init/0.soul.md', 2))).toBe(true);
  });

  it('gives the V1 overlay when the package carries it, else the main tree', () => {
    for (const name of ['CLAUDE.md', 'init/0.soul.md'] as const) {
      const p = memoryTemplatePath(name, 1);
      expect(existsSync(p)).toBe(true);
      const overlay = join(__dirname, '..', '..', 'assets', 'memory-v1', 'templates', name);
      if (existsSync(overlay)) expect(readFileSync(p, 'utf-8')).toBe(readFileSync(overlay, 'utf-8'));
      else expect(p).toBe(memoryTemplatePath(name, 2));
    }
  });
});
