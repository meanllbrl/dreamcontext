/**
 * The snapshot by memory version (plan hafiza-v2-ayar step 5, C8).
 * Both versions strip the soul's dc:requires block from the soul render and the briefing's
 * summary line. V2 only: the pinned "needs a newer dreamcontext" line and the memory write section.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateSnapshot, generateSubagentBriefing, requiresNewerLine } from '../../../src/cli/commands/snapshot.js';
import { MEMORY_WRITE_LINE } from '../../../src/lib/agent-guidance.js';
import { makeVault, SOUL_WITH_REQUIRES, type Vault } from './_vault.js';

let v: Vault;
let savedPerson: string | undefined;

beforeEach(() => {
  savedPerson = process.env.DREAMCONTEXT_PERSON;
  delete process.env.DREAMCONTEXT_PERSON;
  v = makeVault('snap');
  v.soul(SOUL_WITH_REQUIRES);
});

afterEach(() => {
  if (savedPerson === undefined) delete process.env.DREAMCONTEXT_PERSON;
  else process.env.DREAMCONTEXT_PERSON = savedPerson;
  v.cleanup();
});

describe('snapshot on V1 (no mark)', () => {
  it('renders the soul without the dc:requires block', () => {
    const out = generateSnapshot(v.root);
    expect(out).toContain('The project soul body line.');
    expect(out).not.toContain('dc:requires');
    expect(out).not.toContain('memory moved to V2');
  });

  it('carries no requires line and no memory write line', () => {
    const out = generateSnapshot(v.root);
    expect(out).not.toContain('Update needed');
    expect(out).not.toContain(MEMORY_WRITE_LINE);
  });

  it('the sub-agent briefing summary skips the block and has no write section', () => {
    for (const form of ['lean', 'full'] as const) {
      const b = generateSubagentBriefing({ root: v.root, budgetTokens: null, form });
      expect(b).not.toContain('dc:requires');
      expect(b).not.toContain(MEMORY_WRITE_LINE);
      expect(b).toContain('The project soul body line.');
    }
  });

  it('requiresNewerLine is null on V1', () => {
    expect(requiresNewerLine(v.root, '0.0.1')).toBeNull();
  });
});

describe('snapshot on V2 (mark written)', () => {
  it('pins the requires line when the mark needs a newer dreamcontext', () => {
    v.v2('999.0.0');
    const out = generateSnapshot(v.root);
    expect(out).toContain('needs dreamcontext 999.0.0 or newer');
    expect(out).not.toContain('dc:requires');
  });

  it('no requires line when this dreamcontext is new enough', () => {
    v.v2('0.50.6');
    expect(requiresNewerLine(v.root, '0.50.6')).toBeNull();
    expect(requiresNewerLine(v.root, '1.0.0')).toBeNull();
    expect(requiresNewerLine(v.root, '0.50.5')).toContain('needs dreamcontext 0.50.6 or newer (this is 0.50.5)');
  });

  it('the sub-agent briefing carries the memory write section and no block', () => {
    v.v2();
    for (const form of ['lean', 'full'] as const) {
      const b = generateSubagentBriefing({ root: v.root, budgetTokens: null, form });
      expect(b).toContain(MEMORY_WRITE_LINE);
      expect(b).not.toContain('dc:requires');
    }
  });
});
