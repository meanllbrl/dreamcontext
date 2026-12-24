import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Two things of the brain sync have ONE place each: a push, and the writing of a settled file. These
 *  read the sources, so a new way around either turns red the day it is written. */

const SRC = join(__dirname, '../../src');

const code = readdirSync(SRC, { recursive: true, encoding: 'utf-8' })
  .filter((f) => /\.(ts|tsx|js|mjs)$/.test(f))
  .map((f) => ({
    file: relative('.', f).split(sep).join('/'),
    // Comments out: they may name a push.
    text: readFileSync(join(SRC, f), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{}(,])\/\/.*$/gm, '$1'),
  }));

/** File → how often `re` is in its code. */
const uses = (re: RegExp): Record<string, number> => Object.fromEntries(
  code.map(({ file, text }) => [file, [...text.matchAll(re)].length] as const).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)),
);

describe('one door for a push', () => {
  it('git\'s `push` is an argument in two places only: the door\'s own call, and an app published to a repo of its own', () => {
    // A quoted `push` inside a list, one added to a list, or git's plumbing for the same.
    expect(uses(/\[[^\][]*(['"`])(?:push|send-pack)\1[^\][]*(?:\[|\])|\.push\(\s*(['"`])(?:push|send-pack)\2/g)).toEqual({
      // Words, not git: task sync's directions, search tags, verbs, what is watched for, which git
      // commands write, a vendored list of names.
      'cli/commands/memory-tag.ts': 1,
      'cli/commands/tasks.ts': 1,
      'lib/agents/read-tools.ts': 1,
      'lib/git-sync/sync-run.ts': 1,
      'lib/reflection.ts': 1,
      'lib/rules-delivery.ts': 1,
      'server/routes/tasks.ts': 2,
      'vendor/t3/packages/contracts/src/git.ts': 2,
      // Not the brain: an app shared from a mirror folder, scanned by the publisher (`publish-scan`).
      'lib/apps/share/publish.ts': 1,
      'lib/git-sync/git.ts': 1,
    });
  });

  it('no shell line pushes', () => {
    expect(uses(/(?:exec|execSync|spawn|spawnSync|execFile|execFileSync)\(\s*(['"`])[^'"`]*\bpush\b/g)).toEqual({});
  });

  it('only the door calls it, and only the sync and the boards go through the door', () => {
    expect(uses(/\bgit\.push\b/g)).toEqual({ 'lib/git-sync/push-door.ts': 2, 'lib/git-sync/sync-engine.ts': 1 }); // the engine hands it to the door
    expect(uses(/\bio\.push\(/g)).toEqual({ 'lib/git-sync/push-door.ts': 1 });
    expect(uses(/\bsendCommit\b(?:<[^(]*>)?\(/g)).toEqual({ 'lib/git-sync/board-exchange.ts': 1, 'lib/git-sync/push-door.ts': 1, 'lib/git-sync/sync-engine.ts': 1 });
    // Sync, `--push-only`, `--continue` and the retry are one function in the engine.
    expect(uses(/\bpushWithRetry\(/g)).toEqual({ 'lib/git-sync/sync-engine.ts': 4 });
  });

  it('what is unsent is never asked of `refs/remotes`', () => {
    const door = code.filter(({ file }) => ['push-door.ts', 'scrub.ts'].some((f) => file.endsWith(`git-sync/${f}`)) || file.endsWith('super/pull-guard.ts'));
    expect(door).toHaveLength(3);
    for (const { file, text } of door) expect(text, file).not.toMatch(/--remotes|refs\/remotes/);
  });
});

describe('one writer for a settled file', () => {
  it('a decision is applied in one function, and who calls it is known', () => {
    expect(uses(/\bapplyOne\(/g)).toEqual({ 'lib/git-sync/held-settle.ts': 2 }); // itself, and its one caller
    // `sleep start`, `brain held settle`, and every sync before its checkpoint.
    expect(uses(/\bapplyDecisions\(/g)).toEqual({ 'lib/git-sync/held-settle.ts': 3, 'lib/git-sync/sync-engine.ts': 1 });
    // Whatever else puts a whole file down does it with the version git has, never with a joined text.
    // (settle: twice in that one function, the answer and the team's other file under my old name.)
    expect(uses(/\bputFile\(/g)).toEqual({ 'lib/git-sync/held-files.ts': 1, 'lib/git-sync/held-settle.ts': 2, 'lib/git-sync/sync-engine.ts': 1 });
  });
});
