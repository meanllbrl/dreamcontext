/**
 * The memory measurement's turn-time clone (plan hafiza-sirali, C1, criterion 1): on a synthetic
 * brain repo and two synthetic snapshots, the turn's snapshot is the earliest after it; an untouched
 * file is `exact`; a bulk-touch card with old own dates is `exact`; a touched card is rolled back
 * (no card born after the turn, no changelog entry on or after the turn's local day, status rolled
 * back); a touched tracked file comes from the last commit before the turn; binaries are left out;
 * the 2 GB check refuses with a message. Fictional project "Orbit", no real home.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DiskFullError, localDay, requireFreeDisk } from '../../scripts/memory-eval/lib.js';
import {
  BULK_TOUCH_MIN, changelogEntries, relOfKey, rollbackCard, snapshotFor, turnClone, type CloneSources,
} from '../../scripts/memory-eval/turn-clone.js';

const tmps: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'memory-eval-clone-')); tmps.push(d); return d; };
afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const at = (iso: string): Date => new Date(iso);
function put(root: string, rel: string, text: string | Buffer, mtime: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  utimesSync(p, at(mtime), at(mtime));
}
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf-8',
  env: { ...process.env, GIT_AUTHOR_NAME: 'Orbit', GIT_AUTHOR_EMAIL: 'orbit@example.com', GIT_COMMITTER_NAME: 'Orbit', GIT_COMMITTER_EMAIL: 'orbit@example.com' },
});
function commitAt(repo: string, iso: string, msg: string): void {
  git(repo, 'add', '-A');
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', msg], { env: { ...process.env, GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso, GIT_AUTHOR_NAME: 'Orbit', GIT_AUTHOR_EMAIL: 'orbit@example.com', GIT_COMMITTER_NAME: 'Orbit', GIT_COMMITTER_EMAIL: 'orbit@example.com' } });
}

const card = (o: { status: string; created: string; updated: string; entries: Array<[string, string, string?]> }): string => [
  '---', 'id: task_x', 'name: Orbit invite flow', `status: ${o.status}`, `created_at: '${o.created}'`, `updated_at: '${o.updated}'`, '---', '',
  '## Why', '', 'Invites for Orbit.', '', '## Changelog', '',
  ...o.entries.flatMap(([d, kind, body]) => [`### ${d} - ${kind}`, body ?? `- ${kind} note`, '']),
].join('\n');

const TURN = '2026-11-08T09:30:00.000Z'; // local day 2026-11-08 (+03:00)

/** A synthetic brain: a git repo whose `_dream_context/` tracks knowledge, two snapshots after the turn. */
function fixture(): { sources: CloneSources; out: string } {
  const base = tmp();
  const repo = join(base, 'repo');
  mkdirSync(join(repo, '_dream_context', 'knowledge'), { recursive: true });
  git(repo, 'init', '-q');
  writeFileSync(join(repo, '_dream_context', 'knowledge', 'invites.md'), '# Invites\n\nVersion at the turn.\n');
  commitAt(repo, '2026-11-07T10:00:00Z', 'k1');
  writeFileSync(join(repo, '_dream_context', 'knowledge', 'invites.md'), '# Invites\n\nVersion after the turn.\n');
  writeFileSync(join(repo, '_dream_context', 'knowledge', 'born-later.md'), '# Later\n');
  commitAt(repo, '2026-11-09T10:00:00Z', 'k2');

  const mk = (name: string, snapAt: string): string => {
    const dir = join(base, name);
    const r = join(dir, '_dream_context');
    put(r, 'knowledge/invites.md', '# Invites\n\nVersion after the turn.\n', '2026-11-09T10:00:00Z');
    put(r, 'knowledge/born-later.md', '# Later\n', '2026-11-09T10:00:00Z');
    put(r, 'knowledge/old.md', '# Old\n\nUntouched since October.\n', '2026-10-01T10:00:00Z');
    put(r, 'state/orbit-invite-flow.md', card({ status: 'completed', created: '2026-11-01', updated: '2026-11-09', entries: [
      ['2026-11-09', 'Status → completed', '- shipped'], ['2026-11-08', 'Session Update', '- same day, written after'], ['2026-11-05', 'Status → in_progress'], ['2026-11-01', 'Created'],
    ] }), '2026-11-09T12:00:00Z');
    put(r, 'state/orbit-born-later.md', card({ status: 'todo', created: '2026-11-09', updated: '2026-11-09', entries: [['2026-11-09', 'Created']] }), '2026-11-09T12:00:00Z');
    put(r, 'state/assets/orbit-invite-flow/shot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]), '2026-10-01T10:00:00Z');
    // A bulk touch: 50+ cards rewritten in one minute after the turn, their own dates all old.
    for (let i = 0; i < BULK_TOUCH_MIN; i++) {
      put(r, `state/orbit-bulk-${i}.md`, card({ status: 'todo', created: '2026-10-01', updated: '2026-10-02', entries: [['2026-10-02', 'Session Update'], ['2026-10-01', 'Created']] }), '2026-11-10T08:00:20Z');
    }
    put(r, 'state/.sleep.json', JSON.stringify({ debt: 70, sessions: [{ id: 'a' }], bookmarks: [{ id: 'b' }], sleep_started_at: '2026-11-08T09:00:00Z', triggers: { x: 1 }, recall_mode: 'haiku' }), '2026-11-09T10:00:00Z');
    writeFileSync(join(dir, 'births.json'), JSON.stringify({ 'state/orbit-born-later.md': '2026-11-09T00:00:00.000Z', 'state/orbit-invite-flow.md': '2026-11-01T00:00:00.000Z' }));
    return dir;
  };
  const s0 = mk('s0', '2026-11-10T00:00:00Z');
  const s1 = mk('s1', '2026-11-12T00:00:00Z');
  return { sources: { snapshots: [{ dir: s1, at: '2026-11-12T00:00:00Z' }, { dir: s0, at: '2026-11-10T00:00:00Z' }], repo }, out: join(base, 'out') };
}

describe('the turn-time clone', () => {
  it('takes the earliest snapshot made after the turn', () => {
    const snaps = [{ dir: 'b', at: '2026-11-12T00:00:00Z' }, { dir: 'a', at: '2026-11-10T00:00:00Z' }];
    expect(snapshotFor(TURN, snaps)?.dir).toBe('a');
    expect(snapshotFor('2026-11-11T00:00:00Z', snaps)?.dir).toBe('b');
    expect(snapshotFor('2026-11-13T00:00:00Z', snaps)).toBeNull();
  });

  it('labels every file and rolls back what changed after the turn', () => {
    const { sources, out } = fixture();
    const r = turnClone({ id: 'case-1', vault: 'Orbit', at: TURN, mustKeys: ['task/orbit-invite-flow', 'knowledge/invites', 'knowledge/old', 'task/orbit-missing'] }, { sources, outRoot: out, freeDisk: () => 10 * 1024 ** 3 });
    expect(r.snapshot.endsWith('s0')).toBe(true);
    expect(r.gapHours).toBeCloseTo((Date.parse('2026-11-10T00:00:00Z') - Date.parse(TURN)) / 3.6e6, 5);
    // untouched
    expect(r.labels.get('knowledge/old.md')).toBe('exact');
    // bulk touch with old own dates
    expect(r.labels.get('state/orbit-bulk-0.md')).toBe('exact');
    // tracked and touched: the last commit before the turn
    expect(r.labels.get('knowledge/invites.md')).toBe('commit-version');
    expect(readFileSync(join(r.root, 'knowledge', 'invites.md'), 'utf-8')).toContain('Version at the turn.');
    // tracked only later: born after the turn, gone
    expect(existsSync(join(r.root, 'knowledge', 'born-later.md'))).toBe(false);
    // a card born after the turn is absent
    expect(existsSync(join(r.root, 'state', 'orbit-born-later.md'))).toBe(false);
    // a touched card is rolled back
    expect(r.labels.get('state/orbit-invite-flow.md')).toBe('edited-after');
    const c = readFileSync(join(r.root, 'state', 'orbit-invite-flow.md'), 'utf-8');
    expect(c).toMatch(/^status: '?in_progress'?$/m);
    expect(c).not.toContain('2026-11-09');
    expect(c).not.toContain('same day, written after');
    expect(c).toContain('### 2026-11-05 - Status → in_progress');
    expect(c).toContain("updated_at: '2026-11-05'");
    // binaries are left out
    expect(existsSync(join(r.root, 'state', 'assets', 'orbit-invite-flow', 'shot.png'))).toBe(false);
    // neutral sleep state, hybrid recall
    const sleep = JSON.parse(readFileSync(join(r.root, 'state', '.sleep.json'), 'utf-8'));
    expect(sleep).toMatchObject({ debt: 0, sessions: [], bookmarks: [], recall_mode: 'hybrid', triggers: { x: 1 } });
    expect(sleep.sleep_started_at).toBeUndefined();
    // the case's must labels; a card in neither source is missing
    expect(r.must['task/orbit-invite-flow']).toEqual({ rel: 'state/orbit-invite-flow.md', label: 'edited-after' });
    expect(r.must['knowledge/invites']!.label).toBe('commit-version');
    expect(r.must['task/orbit-missing']).toEqual({ rel: null, label: 'missing' });
    expect(r.label).toBe('missing');
    // the vector-seed layout: FINGERPRINT.json and now.txt beside _dream_context
    expect(readFileSync(join(r.dir, 'now.txt'), 'utf-8')).toBe(TURN);
    expect(JSON.parse(readFileSync(join(r.dir, 'FINGERPRINT.json'), 'utf-8')).case).toBe('case-1');
  });

  it('refuses with a message when less than 2 GB is free', () => {
    const { sources, out } = fixture();
    expect(() => turnClone({ id: 'case-2', vault: 'Orbit', at: TURN }, { sources, outRoot: out, freeDisk: () => 1024 ** 3 })).toThrow(DiskFullError);
    expect(() => requireFreeDisk(out, undefined, () => 1.5 * 1024 ** 3)).toThrow(/Only 1\.5 GB free .* at least 2 GB/);
  });
});

describe('card rollback rules', () => {
  const text = card({ status: 'completed', created: '2026-11-01', updated: '2026-11-09', entries: [['2026-11-09', 'Status → completed'], ['2026-11-01', 'Created']] });

  it('uses the local (+03:00) day: 22:00 UTC is already the next local day', () => {
    expect(localDay('2026-11-08T22:00:00Z')).toBe('2026-11-09');
    expect(localDay('2026-11-08T20:59:00Z')).toBe('2026-11-08');
  });

  it('with no status entry before the day, takes its first status entry', () => {
    const r = rollbackCard(text, '2026-11-03T10:00:00Z', '2026-11-01T00:00:00Z');
    expect(r.status).toBe('completed');
    expect(r.text).not.toContain('### 2026-11-09');
  });

  it('a card with no births line is absent when created after the turn day', () => {
    expect(rollbackCard(text, '2026-10-30T10:00:00Z', null).text).toBeNull();
  });

  it('parses only the Changelog section', () => {
    const lines = ['## Why', '### 2026-11-09 - not an entry', '## Changelog', '### 2026-11-05 - Created', 'x', '## After'];
    const { entries } = changelogEntries(lines);
    expect(entries.map((e) => e.date)).toEqual(['2026-11-05']);
  });

  it('maps gold keys to files', () => {
    const rels = new Set(['state/a.md', 'state/archive/b.md', 'knowledge/features/f.md', 'knowledge/patterns/p.md', 'core/CHANGELOG.json']);
    expect(relOfKey('task/a', rels)).toBe('state/a.md');
    expect(relOfKey('task/b', rels)).toBe('state/archive/b.md');
    expect(relOfKey('feature/f', rels)).toBe('knowledge/features/f.md');
    expect(relOfKey('knowledge/p', rels)).toBe('knowledge/patterns/p.md');
    expect(relOfKey('changelog/changelog#2026-11-01-x-3', rels)).toBe('core/CHANGELOG.json');
    expect(relOfKey('task/none', rels)).toBeNull();
  });
});
