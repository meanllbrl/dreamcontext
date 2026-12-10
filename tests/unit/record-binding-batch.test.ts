/**
 * record-binding asks git once per folder (and keeps that answer only while the git index is
 * unchanged) instead of twice per record. These pin that the verdicts stay exactly what the
 * per-file questions gave, and that a record git starts holding reads as git's at once.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindingVerdict, blobIdOf, resetBindingCache, trackedInGit } from '../../src/lib/super/record-binding.js';
import { readMachineIdentity } from '../../src/lib/machine-id.js';
import { dirBlobIds } from '../../src/lib/git-sync/git.js';

let dir: string;
let project: string;
let root: string;
let members: string;
let prevHome: string | undefined;
const git = (args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
const commitAll = (msg: string) => { git(['add', '-A']); git(['commit', '-q', '-m', msg]); };

beforeEach(() => {
  resetBindingCache();
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'binding-batch-')));
  prevHome = process.env.HOME;
  process.env.HOME = join(dir, 'home');
  mkdirSync(process.env.HOME, { recursive: true });
  project = join(dir, 'project');
  root = join(project, '_dream_context');
  members = join(root, 'state', '.super', 'members');
  mkdirSync(members, { recursive: true });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'dev@example.test']);
  git(['config', 'user.name', 'Dev']);
  git(['config', 'commit.gpgsign', 'false']);
});
afterEach(() => {
  process.env.HOME = prevHome;
  rmSync(dir, { recursive: true, force: true });
});

const stamped = (n: number) => ({ member: `m${n}`, bound: { machine: readMachineIdentity().id, root: realpathSync(root) } });
const write = (name: string, body: unknown) => {
  const text = JSON.stringify(body);
  writeFileSync(join(members, name), text);
  return text;
};
const verdict = (name: string, text: string) => bindingVerdict(JSON.parse(text), text, root, join(members, name));

describe('one git listing per folder', () => {
  it('lists the direct files of a folder from the index and from HEAD, not nested ones', () => {
    write('a.json', stamped(1));
    mkdirSync(join(members, 'nested'));
    writeFileSync(join(members, 'nested', 'b.json'), '{}');
    expect(dirBlobIds(project, '_dream_context/state/.super/members', 'head')).toBeNull();
    commitAll('one');
    const head = dirBlobIds(project, '_dream_context/state/.super/members', 'head');
    const index = dirBlobIds(project, '_dream_context/state/.super/members', 'index');
    expect([...head!.keys()]).toEqual(['_dream_context/state/.super/members/a.json']);
    expect([...index!.keys()]).toEqual(['_dream_context/state/.super/members/a.json']);
    expect(head!.get('_dream_context/state/.super/members/a.json')).toBe(git(['rev-parse', 'HEAD:_dream_context/state/.super/members/a.json']).trim());
  });

  it('gives each of many records the verdict the per-file questions gave', () => {
    const texts: Record<string, string> = {};
    for (let i = 0; i < 12; i++) texts[`s${i}.json`] = write(`s${i}.json`, stamped(i));
    for (let i = 0; i < 6; i++) texts[`l${i}.json`] = write(`l${i}.json`, { member: `l${i}`, session: null });
    commitAll('pulled');
    // Half the stamped ones change after the commit: their bytes are no longer git's.
    for (let i = 0; i < 6; i++) texts[`s${i}.json`] = write(`s${i}.json`, { ...stamped(i), note: 'edited here' });
    write('u0.json', { member: 'u0', session: null });
    texts['u0.json'] = JSON.stringify({ member: 'u0', session: null });
    const got = Object.fromEntries(Object.entries(texts).map(([n, t]) => [n, verdict(n, t)]));
    for (let i = 0; i < 6; i++) expect(got[`s${i}.json`]).toBe('mine');
    for (let i = 6; i < 12; i++) expect(got[`s${i}.json`]).toBe('foreign');
    for (let i = 0; i < 6; i++) expect(got[`l${i}.json`]).toBe('foreign');
    expect(got['u0.json']).toBe('legacy');
  });

  it('a record git starts holding reads as git\'s at once, inside the cache window', () => {
    const text = write('p.json', stamped(1));
    expect(verdict('p.json', text)).toBe('mine');
    const legacyText = write('q.json', { member: 'q', session: null });
    expect(verdict('q.json', legacyText)).toBe('legacy');
    commitAll('a pull brings both in');
    // Same bytes as HEAD now: a stamped copy of git's bytes is foreign. The legacy verdict is
    // cached per path (as before), so only content-keyed answers can change here.
    const again = write('p.json', stamped(1));
    expect(blobIdOf(again)).toBe(git(['rev-parse', 'HEAD:_dream_context/state/.super/members/p.json']).trim());
    resetBindingCache();
    expect(verdict('p.json', again)).toBe('foreign');
    const fresh = write('r.json', stamped(2));
    expect(verdict('r.json', fresh)).toBe('mine');
    commitAll('another pull');
    expect(verdict('r.json', fresh)).toBe('mine'); // cached by content, as before this change
    const r2 = write('r2.json', stamped(3));
    git(['add', '--', '_dream_context/state/.super/members/r2.json']);
    git(['commit', '-q', '-m', 'r2']);
    expect(verdict('r2.json', r2)).toBe('foreign');
  });

  it('a non-ASCII file name is asked about on its own and still answers', () => {
    const name = 'öğretmen.json';
    const text = write(name, { member: 'x', session: null });
    expect(trackedInGit(join(members, name))).toBe(false);
    commitAll('named');
    resetBindingCache();
    expect(trackedInGit(join(members, name))).toBe(true);
    expect(verdict(name, text)).toBe('foreign');
  });

  it('outside a git repo nothing is tracked and a stamped record is this Mac\'s', () => {
    rmSync(join(project, '.git'), { recursive: true, force: true });
    const text = write('a.json', stamped(1));
    expect(trackedInGit(join(members, 'a.json'))).toBe(false);
    expect(verdict('a.json', text)).toBe('mine');
  });
});
