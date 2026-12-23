/**
 * The texts an agent is told, by memory version (plan hafiza-v2-ayar steps 1, 9):
 * - chat mode briefs: V1 is 8a99127b4's (no live write line, its versions, its fingerprints);
 * - the Super briefing: no write line on V1;
 * - a member's rules block: '' on V1 with no rule in force, the write line on V2;
 * - the sleep prompt the launcher builds: the four specialists on V1, the coordinator on V2;
 * - a thesis: no `every` / `lastCheckedAt` keys unless its file carries them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { MEMORY_WRITE_LINE } from '../../../src/lib/agent-guidance.js';
import {
  MODE_VERSIONS, PICKER_MODES, modeBriefing, modeVersionsFor, superBriefing, superBriefingV1,
} from '../../../src/server/chat-modes.js';
import { MODE_BRIEF_FINGERPRINTS_V1, MODE_VERSIONS_V1 } from '../../../src/lib/memory-v1/chat-modes-text.js';
import { buildMemberRulesBlock } from '../../../src/lib/member-rules-block.js';
import { buildSleepPrompt, buildSleepPromptFor, buildSleepPromptV1 } from '../../../src/server/routes/launcher.js';
import { SLEEP_ROSTER_CLAUSE as ROSTER_V1 } from '../../../src/lib/memory-v1/sleep-prompt.js';
import { SLEEP_ROSTER_CLAUSE as ROSTER_V2 } from '../../../src/lib/sleep-prompt.js';
import { createThesis, getThesis, setThesisCheck } from '../../../src/lib/theses/store.js';
import { makeVault, type Vault } from './_vault.js';

const fingerprint = (mode: (typeof PICKER_MODES)[number], memoryVersion: 1 | 2): string =>
  createHash('sha256')
    .update(modeBriefing(mode, { worktreeAllowed: true, memoryVersion }) + '\u0000' + modeBriefing(mode, { worktreeAllowed: false, memoryVersion }))
    .digest('hex').slice(0, 12);

describe('chat mode briefs', () => {
  it('V1: each brief is 8a99127b4\'s byte for byte (its pinned fingerprint)', () => {
    for (const mode of PICKER_MODES) {
      expect(fingerprint(mode, 1), `mode "${mode}"`).toBe(MODE_BRIEF_FINGERPRINTS_V1[mode as keyof typeof MODE_BRIEF_FINGERPRINTS_V1]);
    }
  });

  it('V1: no brief carries the live write line; V2 plan, develop and train do', () => {
    for (const mode of PICKER_MODES) {
      expect(modeBriefing(mode, { worktreeAllowed: true, memoryVersion: 1 })).not.toContain(MEMORY_WRITE_LINE);
    }
    for (const mode of ['plan', 'develop', 'train'] as const) {
      expect(modeBriefing(mode, { worktreeAllowed: true, memoryVersion: 2 })).toContain(MEMORY_WRITE_LINE);
      // No version given reads as V2.
      expect(modeBriefing(mode, { worktreeAllowed: true })).toBe(modeBriefing(mode, { worktreeAllowed: true, memoryVersion: 2 }));
    }
  });

  it('the versions the picker prints follow the memory version', () => {
    expect(modeVersionsFor(1)).toEqual(MODE_VERSIONS_V1);
    expect(MODE_VERSIONS_V1).toEqual({ basic: '1.0', plan: '2.7', develop: '2.0', train: '0.1' });
    expect(modeVersionsFor(2)).toEqual(MODE_VERSIONS);
  });

  it('the Super briefing: the write line on V2 only', () => {
    expect(superBriefing()).toContain(MEMORY_WRITE_LINE);
    expect(superBriefingV1()).not.toContain(MEMORY_WRITE_LINE);
    expect(modeBriefing('super', { worktreeAllowed: true, memoryVersion: 1 })).toBe(superBriefingV1());
  });
});

describe('vault-backed texts', () => {
  let v: Vault;
  beforeEach(() => { v = makeVault('briefs'); });
  afterEach(() => v.cleanup());

  it('member rules block: \'\' on V1 with no rule in force, the write line on V2', () => {
    expect(buildMemberRulesBlock(v.root, 'nobody', v.home)).toBe('');
    v.v2();
    expect(buildMemberRulesBlock(v.root, 'nobody', v.home)).toBe(MEMORY_WRITE_LINE);
  });

  it('the launcher\'s sleep prompt: the four specialists on V1, the coordinator on V2', () => {
    for (const depth of ['light', 'standard', 'deep'] as const) {
      expect(buildSleepPromptFor(v.root, depth)).toBe(buildSleepPromptV1(depth));
      expect(buildSleepPromptV1(depth)).toContain(ROSTER_V1);
      expect(buildSleepPromptV1(depth)).not.toContain('sleep-coordinator');
    }
    v.v2();
    for (const depth of ['light', 'standard', 'deep'] as const) {
      expect(buildSleepPromptFor(v.root, depth)).toBe(buildSleepPrompt(depth));
      expect(buildSleepPrompt(depth)).toContain(ROSTER_V2);
    }
  });

  it('a thesis shows every/lastCheckedAt only when it carries them', () => {
    createThesis(v.root, { slug: 'users-read-the-digest', claim: 'Users read the morning digest' });
    const plain = getThesis(v.root, 'users-read-the-digest')!;
    expect('every' in plain).toBe(false);
    expect('lastCheckedAt' in plain).toBe(false);
    setThesisCheck(v.root, 'users-read-the-digest', { every: '3d' });
    const checked = getThesis(v.root, 'users-read-the-digest')!;
    expect(checked.every).toBe('3d');
    expect('lastCheckedAt' in checked).toBe(false);
  });
});
