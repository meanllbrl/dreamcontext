import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeSide, landMerge, openSide, recoverSync, type LandInput } from '../../src/lib/git-sync/side-merge.js';
import { keptRoot, readHeld } from '../../src/lib/git-sync/held-files.js';
import { landingJournalPath, syncStateDir } from '../../src/lib/git-sync/sync-run.js';
import { cleanUp, git, keptTexts, temp, write } from '../setup/two-macs.js';

/** The side folder and the one-step landing (C3, C4), on one scratch repo. The kills are in `brain-sync-kill.e2e`. */

afterEach(cleanUp);

interface Repo { top: string; root: string; head: string; team: string }

/** `main` is one commit behind `team`, which changes `src/a.ts`, adds `src/new.ts` and drops `src/gone.ts`. */
function repo(): Repo {
  const top = temp('dc-side-');
  git(top, 'init', '-q', '-b', 'main');
  git(top, 'config', 'user.email', 'a@dreamcontext.local');
  git(top, 'config', 'user.name', 'A');
  write(top, '_dream_context/whiteboards/.gitattributes', '* merge=binary\n');
  write(top, '_dream_context/whiteboards/plan/plan.md', 'board\n');
  write(top, '_dream_context/core/0.soul.md', 'soul\n');
  write(top, '.gitignore', '*.log\n_dream_context/state/\n');
  write(top, 'src/a.ts', 'a\n');
  write(top, 'src/gone.ts', 'gone\n');
  git(top, 'add', '-A');
  git(top, 'commit', '-qm', 'base');
  const head = git(top, 'rev-parse', 'HEAD').trim();
  git(top, 'checkout', '-qb', 'team');
  write(top, 'src/a.ts', 'a, team\n');
  write(top, 'src/new.ts', 'new\n');
  write(top, 'out.log', 'team log\n');
  rmSync(join(top, 'src/gone.ts'));
  git(top, 'add', '-A');
  git(top, 'add', '-f', 'out.log');
  git(top, 'commit', '-qm', 'team');
  const team = git(top, 'rev-parse', 'HEAD').trim();
  git(top, 'checkout', '-q', 'main');
  return { top, root: join(top, '_dream_context'), head, team };
}

const land = (r: Repo, more: Partial<LandInput> = {}): ReturnType<typeof landMerge> => landMerge({
  gitCwd: r.top, contextRoot: r.root, branch: 'main', head: r.head, target: r.team, team: r.team, holds: [], keptOut: new Set(), holdBusy: false, home: join(r.top, '..'), message: 'merge', ...more,
});
const text = (r: Repo, p: string): string => readFileSync(join(r.top, p), 'utf-8');

describe('the side folder', () => {
  it('has only what the resolvers read, with every folder\'s merge rules; the project\'s own config stays as it was', () => {
    const r = repo();
    const config = readFileSync(join(r.top, '.git/config'), 'utf-8');
    const side = openSide(r.top, r.root, r.head);
    try {
      expect(existsSync(join(side.contextRoot, 'core/0.soul.md'))).toBe(true);
      expect(existsSync(join(side.dir, 'src/a.ts'))).toBe(false);
      expect(existsSync(join(side.contextRoot, 'whiteboards/plan/plan.md'))).toBe(false);
      // Without this file two edits of one board would be spliced line by line.
      expect(git(side.dir, 'check-attr', 'merge', '--', '_dream_context/whiteboards/plan/plan.md')).toContain('merge: binary');
      expect(existsSync(join(side.contextRoot, 'whiteboards/.gitattributes'))).toBe(true);
    } finally { closeSide(side); }
    expect(existsSync(side.dir)).toBe(false);
    expect(git(r.top, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect(readFileSync(join(r.top, '.git/config'), 'utf-8')).toBe(config);
  });
});

describe('the landing', () => {
  it('files, index and branch move together; an ignored file in the way is kept first', () => {
    const r = repo();
    write(r.top, 'out.log', 'my own log\n');
    write(r.top, 'src/mine.ts', 'untracked, mine\n');
    expect(land(r)).toMatchObject({ landed: true, commit: r.team, held: 0 });
    expect(git(r.top, 'rev-parse', 'HEAD').trim()).toBe(r.team);
    expect(text(r, 'src/a.ts')).toBe('a, team\n');
    expect(text(r, 'out.log')).toBe('team log\n');
    expect(existsSync(join(r.top, 'src/gone.ts'))).toBe(false);
    expect(git(r.top, 'status', '--porcelain').trim()).toBe('?? src/mine.ts');
    expect(keptTexts(r.top)).toEqual(['my own log\n']);
    expect(existsSync(landingJournalPath(r.root))).toBe(false);
  });

  it('refused with nothing written: a file edited meanwhile, a new file in the way, a commit, another branch', () => {
    const cases: [string, (r: Repo) => void][] = [
      ['edited', (r) => write(r.top, 'src/a.ts', 'a, mine\n')],
      ['edited', (r) => write(r.top, 'src/new.ts', 'mine too\n')],
      ['moved', (r) => { git(r.top, 'commit', '-q', '--allow-empty', '-m', 'x'); }],
      ['switched', (r) => { git(r.top, 'checkout', '-qb', 'other'); }],
    ];
    for (const [why, act] of cases) {
      const r = repo();
      act(r);
      const was = [git(r.top, 'rev-parse', 'HEAD'), git(r.top, 'status', '--porcelain'), text(r, 'src/a.ts')];
      expect(land(r)).toEqual({ landed: false, why });
      expect([git(r.top, 'rev-parse', 'HEAD'), git(r.top, 'status', '--porcelain'), text(r, 'src/a.ts')], why).toEqual(was);
      expect(existsSync(landingJournalPath(r.root))).toBe(false);
    }
  });

  it('a file somebody keeps writing is held after some starts: mine on disk, the team\'s on the branch', () => {
    const r = repo();
    write(r.top, 'src/a.ts', 'a, mine\n');
    expect(land(r, { holdBusy: true })).toMatchObject({ landed: true, held: 1 });
    expect(text(r, 'src/a.ts')).toBe('a, mine\n');
    expect(git(r.top, 'show', 'HEAD:src/a.ts')).toBe('a, team\n');
    expect(readHeld(r.root)).toMatchObject([{ path: 'src/a.ts', reason: 'busy' }]);
    expect(text(r, 'src/new.ts')).toBe('new\n');
  });

  it('an ignored link where the team has a folder: the link goes aside, nothing is read or written behind it', () => {
    const r = repo();
    const outside = temp('dc-side-out-');
    writeFileSync(join(outside, 'x.log'), 'not of this repo\n');
    git(r.top, 'checkout', '-q', 'team');
    write(r.top, 'logs/x.log', 'team\n');
    git(r.top, 'add', '-f', 'logs/x.log');
    git(r.top, 'commit', '-qm', 'logs');
    const team = git(r.top, 'rev-parse', 'HEAD').trim();
    git(r.top, 'checkout', '-q', 'main');
    writeFileSync(join(r.top, '.git/info/exclude'), 'logs\n');
    symlinkSync(outside, join(r.top, 'logs'));
    expect(land(r, { team, target: team })).toMatchObject({ landed: true });
    expect(readFileSync(join(outside, 'x.log'), 'utf-8')).toBe('not of this repo\n');
    expect(text(r, 'logs/x.log')).toBe('team\n');
    const kept = keptRoot(r.root);
    expect(readdirSync(kept).flatMap((d) => readdirSync(join(kept, d)).map((f) => readlinkSync(join(kept, d, f))))).toEqual([outside]);
  });
});

describe('the recovery', () => {
  it('with nothing left behind it does nothing, however often it runs', () => {
    const r = repo();
    expect(recoverSync(r.root)).toEqual({ done: true });
    expect(recoverSync(r.root)).toEqual({ done: true });
  });
  it('a landing record nobody can read is set aside, and no file is touched for it', () => {
    const r = repo();
    mkdirSync(syncStateDir(r.root), { recursive: true });
    writeFileSync(landingJournalPath(r.root), '{"head":');
    write(r.top, 'src/a.ts', 'a, mine\n');
    expect(recoverSync(r.root)).toEqual({ done: true });
    expect(existsSync(landingJournalPath(r.root))).toBe(false);
    expect(keptTexts(r.top)).toEqual(['{"head":']);
    expect(text(r, 'src/a.ts')).toBe('a, mine\n');
  });
});
