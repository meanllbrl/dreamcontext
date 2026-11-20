/**
 * C4 snapshot and clone (plan hafiza-en-iyi, criterion 10, SG5): S2 and the clone skip a planted
 * symlink and never read through it; each file gets its D5 label at the turn; a case whose must file is
 * `later-state` (edited after the turn, no history to roll it back) has `headline: false`; the clone
 * lands inside the store with the vault's own recall mode, its project skills and, for a session in a
 * linked repo, a stand-in repo folder. Fictional project acme-shop, no real home.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { caseOf } from '../../scripts/memory-eval/bench/freeze.js';
import type { Draft } from '../../scripts/memory-eval/bench/mine.js';
import { sealCase, type Case } from '../../scripts/memory-eval/bench/schema.js';
import { carryEmbeddingCache, copyTree, dropLaterDigests, fileState, hasSnapshotAfter, makeS2, placesPath, readS2, turnCloneWith, turnStates, worstState } from '../../scripts/memory-eval/bench/snapshot.js';

const tmps: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'memory-bench-snap-')); tmps.push(d); return d; };
afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const BIG = (): number => 1e13;
function put(root: string, rel: string, text: string, mtime: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  utimesSync(p, new Date(mtime), new Date(mtime));
}

/** A fake vault: one old file, one edited after the turn (no git), a card, a skill, a linked repo, and planted links. */
function fakeVault(root: string): { project: string; linked: string; outside: string } {
  const project = join(root, 'acme-shop');
  const linked = join(root, 'acme-app');
  const outside = join(root, 'outside');
  const b = join(project, '_dream_context');
  put(b, 'knowledge/old.md', '---\nname: Old\ncreated: 2026-01-01\n---\nThe checkout has three steps.\n', '2026-05-01T00:00:00.000Z');
  put(b, 'knowledge/notes.md', '---\nname: Notes\ncreated: 2026-01-01\n---\nEdited after the turn.\n', '2026-07-01T00:00:00.000Z');
  put(b, 'state/.sleep.json', JSON.stringify({ debt: 3, recall_mode: 'haiku' }), '2026-05-01T00:00:00.000Z');
  put(b, 'tmp/plan.md', 'scratch', '2026-05-01T00:00:00.000Z');
  put(b, 'knowledge/logo.png', 'not really a png', '2026-05-01T00:00:00.000Z');
  put(project, '.claude/skills/acme-deploy/SKILL.md', '---\nname: acme-deploy\n---\nDeploy acme-shop.\n', '2026-05-01T00:00:00.000Z');
  put(linked, '.claude/skills/acme-release/SKILL.md', '---\nname: acme-release\n---\nRelease acme-app.\n', '2026-05-01T00:00:00.000Z');
  put(outside, 'secret.md', 'Kerem Çınar private note', '2026-05-01T00:00:00.000Z');
  symlinkSync(join(outside, 'secret.md'), join(b, 'knowledge', 'linked-secret.md'));
  symlinkSync(outside, join(b, 'linked-dir'));
  return { project, linked, outside };
}

function draft(over: Partial<Draft> = {}): Draft {
  return {
    id: 'claude-acme-1', vault: 'acme-shop', host: 'claude', surface: 'owner', at: '2026-06-01T00:00:00.000Z', session: 's1', turnIndex: 1,
    raw: 'how does the checkout flow work?', prior: [], env: 'owner', images: false, sessionStartedAt: null, place: { via: 'vault', repo: null },
    candidates: [], files: [], skills: [], rules: [], silence: false, evidence: [{ source: 'trace', kind: 'read', ref: 'x' }], reply: '', actions: '', brief: null, next: null,
    correction: null, half: null, legacyId: null, ...over,
  };
}

describe('S2', () => {
  it('skips planted symlinks (file and folder), tmp and binaries; keeps mtimes; is made once', () => {
    const root = tmp();
    const store = join(root, 'store');
    const v = fakeVault(root);
    const m = makeS2({ store, vaults: [{ vault: 'acme-shop', project: v.project, linked: [v.linked] }], freeSpace: BIG, now: () => '2026-11-20T00:00:00.000Z' });
    const e = m.vaults['acme-shop']!;
    expect(e.skippedLinks).toBe(2);
    expect(e.skippedBinary).toBe(1);
    const brain = join(e.dir, '_dream_context');
    expect(existsSync(join(brain, 'knowledge', 'old.md'))).toBe(true);
    expect(existsSync(join(brain, 'knowledge', 'linked-secret.md'))).toBe(false);
    expect(existsSync(join(brain, 'linked-dir'))).toBe(false);
    expect(existsSync(join(brain, 'tmp'))).toBe(false);
    expect(existsSync(join(brain, 'knowledge', 'logo.png'))).toBe(false);
    expect(JSON.stringify(readFileSync(join(e.dir, 'births.json'), 'utf-8'))).not.toContain('secret');
    expect(e.skills).toEqual(['acme-deploy']);
    expect(e.repos).toEqual({ 'acme-app': ['acme-release'] });
    expect(e.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(e.repo).toBeNull();
    expect(readS2(store)!.vaults['acme-shop']!.at).toBe('2026-11-20T00:00:00.000Z');
    expect(() => makeS2({ store, vaults: [], freeSpace: BIG })).toThrow(/made once/);
  });

  it('copyTree never follows a link out of the source', () => {
    const root = tmp();
    const v = fakeVault(root);
    const c = copyTree(join(v.project, '_dream_context'), join(root, 'copy'), { textOnly: true });
    expect(c.skippedLinks).toBe(2);
    expect(c.hashes.map(([r]) => r)).not.toContain('knowledge/linked-secret.md');
    expect(existsSync(join(root, 'copy', 'linked-dir', 'secret.md'))).toBe(false);
  });

  it('refuses under the free-space minimum', () => {
    const root = tmp();
    expect(() => makeS2({ store: join(root, 'store'), vaults: [], freeSpace: () => 1e6 })).toThrow(/GB free/);
  });
});

describe('D5 labels', () => {
  it('maps the landed labels: a rolled-back card stays edited-after, any other later edit is later-state', () => {
    const labels = new Map([['knowledge/a.md', 'exact'], ['state/task-x.md', 'edited-after'], ['knowledge/b.md', 'edited-after'], ['knowledge/c.md', 'commit-version']] as const);
    expect(fileState('knowledge/a.md', labels)).toBe('exact');
    expect(fileState('state/task-x.md', labels)).toBe('edited-after');
    expect(fileState('knowledge/b.md', labels)).toBe('later-state');
    expect(fileState('knowledge/c.md', labels)).toBe('commit-version');
    expect(fileState('knowledge/born-later.md', labels)).toBeNull();
    expect(worstState(['exact', 'commit-version', null])).toBe('commit-version');
    expect(worstState(['exact', 'later-state'])).toBe('later-state');
    expect(worstState([null])).toBeNull();
  });

  it('labels files of a turn from S2 without writing anything', () => {
    const root = tmp();
    const store = join(root, 'store');
    const v = fakeVault(root);
    makeS2({ store, vaults: [{ vault: 'acme-shop', project: v.project, linked: [] }], freeSpace: BIG, now: () => '2026-11-20T00:00:00.000Z' });
    const st = turnStates('acme-shop', '2026-06-01T00:00:00.000Z', ['knowledge/old.md', 'knowledge/notes.md', 'knowledge/none.md'], { store });
    expect(st.get('knowledge/old.md')).toBe('exact');
    expect(st.get('knowledge/notes.md')).toBe('later-state');
    expect(st.get('knowledge/none.md')).toBeNull();
    expect(existsSync(join(store, 'clones'))).toBe(false);
  });

  it('a vault with no snapshot after the turn gives null for every file instead of throwing', () => {
    const root = tmp();
    const store = join(root, 'store');
    const v = fakeVault(root);
    makeS2({ store, vaults: [{ vault: 'acme-shop', project: v.project, linked: [] }], freeSpace: BIG, now: () => '2026-11-20T00:00:00.000Z' });
    expect(hasSnapshotAfter('acme-app', '2026-06-01T00:00:00.000Z', { store })).toBe(false);
    expect([...turnStates('acme-app', '2026-06-01T00:00:00.000Z', ['knowledge/refunds.md'], { store }).values()]).toEqual([null]);
    // a turn after the only snapshot: unreachable too
    expect([...turnStates('acme-shop', '2026-12-01T00:00:00.000Z', ['knowledge/old.md'], { store }).values()]).toEqual([null]);
  });

  it('a case whose must file is later-state is reported only (headline false)', () => {
    const d = draft({ candidates: [{ rel: 'knowledge/notes.md', vault: 'acme-shop', why: 'read', deliveredLive: false }, { rel: 'knowledge/old.md', vault: 'acme-shop', why: 'read', deliveredLive: true }] });
    const g = { labels: new Map<string, 0 | 1 | 2>([[`${d.id}:acme-shop::knowledge/notes.md`, 2], [`${d.id}:acme-shop::knowledge/old.md`, 1]]), corrections: new Map() };
    const states = new Map([['knowledge/notes.md', 'later-state'], ['knowledge/old.md', 'exact']] as const);
    const c = caseOf(d, 'train', g, (_v, _a, rels) => new Map(rels.map((r) => [r, states.get(r as 'knowledge/notes.md') ?? null])), ['acme-shop'])!;
    expect(c.headline).toBe(false);
    expect(c.expect.files.find((f) => f.rel === 'knowledge/notes.md')).toMatchObject({ grade: 2, state: 'later-state', source: 'trace', deliveredLive: false });
    const ok = caseOf(d, 'train', { labels: new Map([[`${d.id}:acme-shop::knowledge/old.md`, 2]]), corrections: new Map() }, (_v, _a, rels) => new Map(rels.map((r) => [r, 'exact' as const])), ['acme-shop'])!;
    expect(ok.headline).toBe(true);
    // An ungraded candidate is dropped; with nothing left the draft is no case.
    expect(caseOf(draft({ candidates: [{ rel: 'knowledge/x.md', vault: 'acme-shop', why: 'read', deliveredLive: null }] }), 'train', { labels: new Map(), corrections: new Map() }, () => new Map(), ['acme-shop'])).toBeNull();
  });
});

describe('turnClone', () => {
  function storeWithS2(): { store: string; v: ReturnType<typeof fakeVault> } {
    const root = tmp();
    const store = join(root, 'store');
    const v = fakeVault(root);
    makeS2({ store, vaults: [{ vault: 'acme-shop', project: v.project, linked: [v.linked] }], freeSpace: BIG, now: () => '2026-11-20T00:00:00.000Z' });
    return { store, v };
  }
  const caseFor = (id: string): Case => sealCase({
    id, half: 'train', vault: 'acme-shop', host: 'claude', surface: 'owner', at: '2026-06-01T00:00:00.000Z', session: 's1', turnIndex: 1,
    raw: 'how does the checkout flow work?', prior: [], env: 'owner', kinds: ['all', 'owner', 'claude', 'en'],
    expect: { files: [{ rel: 'knowledge/notes.md', vault: 'acme-shop', grade: 2, source: 'trace', state: 'later-state', deliveredLive: null }], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } },
    evidence: [{ source: 'trace', kind: 'read', ref: 'x' }], headline: false,
  });

  it('clones the brain as at the turn inside the store, with the vault\'s own recall mode and project skills', async () => {
    const { store } = storeWithS2();
    const c = await turnCloneWith(caseFor('claude-acme-1'), { store, freeSpace: BIG, live: [] });
    expect(c.dir.startsWith(join(store, 'clones'))).toBe(true);
    expect(c.repoDir).toBeNull();
    expect(c.label).toBe('later-state');
    expect(existsSync(join(c.dir, '_dream_context', 'knowledge', 'old.md'))).toBe(true);
    expect(existsSync(join(c.dir, '_dream_context', 'knowledge', 'linked-secret.md'))).toBe(false);
    expect(existsSync(join(c.dir, '.claude', 'skills', 'acme-deploy', 'SKILL.md'))).toBe(true);
    const sleep = JSON.parse(readFileSync(join(c.dir, '_dream_context', 'state', '.sleep.json'), 'utf-8')) as { recall_mode?: string; debt?: number };
    expect(sleep.recall_mode).toBe('haiku');
    expect(sleep.debt).toBe(0);
  });

  it('a session in a linked repo gets a stand-in repo folder that walks up to the clone\'s brain', async () => {
    const { store } = storeWithS2();
    writeFileSync(placesPath(store), JSON.stringify({ 'claude-acme-2': { via: 'linked-repo', repo: 'acme-app' } }));
    const c = await turnCloneWith(caseFor('claude-acme-2'), { store, freeSpace: BIG, live: [] });
    expect(c.repoDir).toBe(join(c.dir, 'repos', 'acme-app'));
    expect(existsSync(join(c.repoDir!, '.claude', 'skills', 'acme-release', 'SKILL.md'))).toBe(true);
    expect(JSON.parse(readFileSync(join(c.repoDir!, '.dreamcontext-link.json'), 'utf-8')).brain).toBe(join(c.dir, '_dream_context'));
  });

  it('a peer case also gets its connected project cloned as at the turn (peers: name, dir)', async () => {
    const root = tmp();
    const store = join(root, 'store');
    const v = fakeVault(root);
    const peer = join(root, 'acme-app-brain');
    put(join(peer, '_dream_context'), 'knowledge/refunds.md', '---\nname: Refunds\ncreated: 2026-01-01\n---\nLate parcels get a full refund.\n', '2026-05-01T00:00:00.000Z');
    makeS2({ store, vaults: [{ vault: 'acme-shop', project: v.project, linked: [] }, { vault: 'acme-app', project: peer, linked: [] }], freeSpace: BIG, now: () => '2026-11-20T00:00:00.000Z' });
    const base = caseFor('claude-acme-4');
    const pc = sealCase({ ...base, kinds: [...base.kinds, 'peer'], expect: { ...base.expect, files: [{ rel: 'knowledge/refunds.md', vault: 'acme-app', grade: 2, source: 'trace', state: 'exact', deliveredLive: null }], never: { modelCall: false, peerFiles: false } }, headline: true });
    const c = await turnCloneWith(pc, { store, freeSpace: BIG, live: [] });
    expect(c.peers).toHaveLength(1);
    expect(c.peers[0]!.name).toBe('acme-app');
    expect(c.peers[0]!.dir.startsWith(join(store, 'clones'))).toBe(true);
    expect(existsSync(join(c.peers[0]!.dir, '_dream_context', 'knowledge', 'refunds.md'))).toBe(true);
    const own = await turnCloneWith(caseFor('claude-acme-5'), { store, freeSpace: BIG, live: [] });
    expect(own.peers).toEqual([]);
  });

  it('copies brains only as APFS clones: no Node copy in the snapshot code', () => {
    const src = readFileSync(join(__dirname, '../../scripts/memory-eval/bench/snapshot.ts'), 'utf-8');
    expect(src).not.toMatch(/copyFileSync|cpSync|COPYFILE_/);
    expect(src).toMatch(/cloneFile\(abs, out\)/);
  });

  it('refuses a clone that would sit on a live registered path', async () => {
    const { store } = storeWithS2();
    await expect(turnCloneWith(caseFor('claude-acme-3'), { store, freeSpace: BIG, live: [realpathSync(store)] })).rejects.toThrow(/live registered path/);
  });
});

describe('a clone carries what the live hook had, and nothing written after the turn', () => {
  const tmp = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'bench-carry-')));

  it('the embedding cache travels, its doc paths pointed at the clone', () => {
    const snap = join(tmp(), 'acme', '_dream_context');
    const clone = join(tmp(), 'case-1', '_dream_context');
    mkdirSync(join(snap, '.embeddings'), { recursive: true });
    mkdirSync(clone, { recursive: true });
    const cache = { version: 1, model: 'm', docs: { 'knowledge/a': { path: join(snap, 'knowledge', 'a.md'), mtimeMs: 1, sizeBytes: 2, hashes: ['h1'] } }, vectors: { h1: 'AAAA' } };
    writeFileSync(join(snap, '.embeddings', 'cache.json'), JSON.stringify(cache));
    expect(carryEmbeddingCache(snap, clone)).toBe(true);
    const got = JSON.parse(readFileSync(join(clone, '.embeddings', 'cache.json'), 'utf-8'));
    expect(got.docs['knowledge/a'].path).toBe(join(clone, 'knowledge', 'a.md'));
    expect(got.vectors).toEqual({ h1: 'AAAA' });
    expect(carryEmbeddingCache(join(tmp(), 'none'), clone)).toBe(false);
  });

  it('a session digest written at or after the turn is dropped, an older one stays', () => {
    const clone = join(tmp(), '_dream_context');
    const dir = join(clone, 'state', '.session-digests');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'old.md'), 'before');
    writeFileSync(join(dir, 'later.md'), 'after');
    utimesSync(join(dir, 'old.md'), new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
    utimesSync(join(dir, 'later.md'), new Date('2026-01-03T00:00:00Z'), new Date('2026-01-03T00:00:00Z'));
    expect(dropLaterDigests(clone, '2026-01-02T00:00:00Z')).toEqual(['state/.session-digests/later.md']);
    expect(existsSync(join(dir, 'old.md'))).toBe(true);
    expect(existsSync(join(dir, 'later.md'))).toBe(false);
  });
});
