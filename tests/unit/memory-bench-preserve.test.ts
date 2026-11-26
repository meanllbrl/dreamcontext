import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sourceRoots } from '../../scripts/memory-eval/bench/preserve.js';

describe('preserve sourceRoots', () => {
  it('reads one real transcripts folder once, even when account folders link to it', () => {
    const home = mkdtempSync(join(tmpdir(), 'preserve-roots-'));
    mkdirSync(join(home, '.claude', 'projects'), { recursive: true });
    for (const a of ['acme-one', 'acme-two']) {
      mkdirSync(join(home, '.dreamcontext', 'claude-accounts', a), { recursive: true });
      symlinkSync(join(home, '.claude', 'projects'), join(home, '.dreamcontext', 'claude-accounts', a, 'projects'));
    }
    mkdirSync(join(home, '.dreamcontext', 'claude-accounts', 'acme-own', 'projects'), { recursive: true });
    const roots = sourceRoots(home).filter((r) => r.host === 'claude');
    expect(roots.map((r) => r.label).sort()).toEqual(['acme-own', 'default']);
  });
});
