/**
 * Plan dev-json-bolme C1: the keyed shard store behind the recall corpus cache (v6) and the e5 embedding
 * cache. One record changes one bucket; a bucket is parsed once per name; a commit rebases on the manifest
 * on disk so another writer's bucket survives; every unsafe or foreign file reads as "no cache".
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SHARD_BUCKETS, SHARD_SWEEP_MS, ShardStore, fnv1a32, openShardStore, releaseShardStores, type ShardBucket,
} from '../../src/lib/shard-store.js';
import { readManifest, rewriteBuckets, writeManifest } from './_shard-fixture.js';

let root: string;
let dir: string;

const META = { fp: 'abc' };
const open = (o: Partial<{ dir: string; version: number; meta: unknown; guardRoot: string }> = {}): ShardStore<{ n: number }> =>
  openShardStore<{ n: number }>({ dir, version: 1, meta: META, guardRoot: root, ...o });

const bucketWith = (pairs: Array<[string, number]>, bin = Buffer.alloc(0)): ShardBucket<{ n: number }> =>
  ({ entries: new Map(pairs.map(([k, n]) => [k, { n }])), bin });

/** Two keys in distinct buckets. */
function twoKeys(): [string, string] {
  const a = 'key-a';
  for (let i = 0; i < 1000; i++) {
    const b = `key-b${i}`;
    if (fnv1a32(a) % SHARD_BUCKETS !== fnv1a32(b) % SHARD_BUCKETS) return [a, b];
  }
  throw new Error('no distinct bucket');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'shard-store-'));
  dir = join(root, 'cache', 'v1');
  releaseShardStores();
});
afterEach(() => {
  releaseShardStores();
  rmSync(root, { recursive: true, force: true });
});

const bucketFiles = () => readdirSync(dir).filter((f) => /^s\d/.test(f)).sort();

describe('shard store (C1)', () => {
  it('a key always lands in the same bucket, and one record change rewrites one bucket plus the manifest', () => {
    expect(fnv1a32('tasks/x.md')).toBe(fnv1a32('tasks/x.md'));
    const [a, b] = twoKeys();
    const s = open();
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 1]])], [s.bucketOf(b), bucketWith([[b, 2]])]]));
    const before = readManifest(dir);
    const filesBefore = bucketFiles();
    expect(filesBefore).toHaveLength(2);

    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 3]])]]));
    const after = readManifest(dir);
    expect(after.shards[s.bucketOf(b)]).toBe(before.shards[s.bucketOf(b)]);
    expect(after.shards[s.bucketOf(a)]).not.toBe(before.shards[s.bucketOf(a)]);
    // The old bucket file stays (dropped, swept later) and exactly one new file appeared.
    expect(bucketFiles().filter((f) => !filesBefore.includes(f))).toHaveLength(1);
    expect(after.dropped?.[before.shards[s.bucketOf(a)] as string]).toBeTypeOf('number');

    releaseShardStores();
    const fresh = open();
    expect(fresh.get(a)).toEqual({ n: 3 });
    expect(fresh.get(b)).toEqual({ n: 2 });
  });

  it('a bucket is parsed once per name: a later read never touches the file again', () => {
    const [a] = twoKeys();
    const s = open();
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 1]])]]));
    releaseShardStores();
    const reader = open();
    expect(reader.get(a)).toEqual({ n: 1 });
    // Bucket files are immutable by name: scribbling over one in place is invisible to a reader that parsed it.
    const name = readManifest(dir).shards[reader.bucketOf(a)] as string;
    writeFileSync(join(dir, name), JSON.stringify({ entries: [[a, { n: 99 }]] }));
    expect(open().get(a)).toEqual({ n: 1 });
  });

  it('the writer keeps its own buckets parsed after a commit (no read back)', () => {
    const [a] = twoKeys();
    const s = open();
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 7]])]]));
    const name = readManifest(dir).shards[s.bucketOf(a)] as string;
    rmSync(join(dir, name));
    expect(open().get(a)).toEqual({ n: 7 });
  });

  it('commit rebases on the manifest on disk: a bucket another writer published since is kept', () => {
    const [a, b] = twoKeys();
    const s = open();
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 1]])], [s.bucketOf(b), bucketWith([[b, 2]])]]));
    // Another process rewrites b's bucket after we opened.
    rewriteBuckets<{ n: number }>(dir, (entries, bk) => {
      if (bk !== s.bucketOf(b)) return false;
      entries[0][1] = { n: 20 };
      return true;
    });
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 10]])]]));
    releaseShardStores();
    const fresh = open();
    expect(fresh.get(a)).toEqual({ n: 10 });
    expect(fresh.get(b)).toEqual({ n: 20 });
  });

  it('a named bucket file that is gone: one manifest re-read, then empty', () => {
    const [a] = twoKeys();
    const s = open();
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 1]])]]));
    releaseShardStores();
    rmSync(join(dir, readManifest(dir).shards[s.bucketOf(a)] as string));
    const reader = open();
    expect(reader.get(a)).toBeUndefined();
    expect(reader.bucket(reader.bucketOf(a)).entries.size).toBe(0);
  });

  it('a .bin travels with its bucket', () => {
    const [a] = twoKeys();
    const s = open();
    const bin = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 1]], bin)]]));
    releaseShardStores();
    expect(open().bucket(s.bucketOf(a)).bin.equals(bin)).toBe(true);
  });

  it('a bad, foreign or mismatched manifest reads as no cache', () => {
    const [a] = twoKeys();
    const s = open();
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 1]])]]), { docs: 1 });
    const good = readManifest(dir);
    expect(open().valid).toBe(true);
    expect(open().counts).toEqual({ docs: 1 });

    expect(open({ version: 2 }).valid).toBe(false);
    expect(open({ meta: { fp: 'other' } }).valid).toBe(false);
    // Another meta in the same process re-validates; the original still reads.
    expect(open().valid).toBe(true);

    const cases: unknown[] = [
      '{not json',
      { ...good, buckets: 16 },
      { ...good, shards: good.shards.slice(0, 31) },
      { ...good, shards: good.shards.map((x, i) => (i === s.bucketOf(a) ? '../../etc/passwd' : x)) },
      { ...good, shards: good.shards.map((x, i) => (i === s.bucketOf(a) ? x?.replace(/^s\d+-/, `s${(i + 1) % 32}-`) : x)) },
      { ...good, shards: good.shards.map((x, i) => (i === s.bucketOf(a) ? x?.replace(/\.json$/, '.bin') : x)) },
    ];
    for (const m of cases) {
      writeManifest(dir, m);
      const r = open();
      expect(r.valid).toBe(false);
      expect(r.get(a)).toBeUndefined();
    }
  });

  it('a symlinked directory, manifest or bucket is refused; a directory outside the guard root too', () => {
    const [a] = twoKeys();
    const real = join(root, 'real');
    const s = openShardStore<{ n: number }>({ dir: real, version: 1, meta: META, guardRoot: root });
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 1]])]]));
    releaseShardStores();

    mkdirSync(join(root, 'cache'), { recursive: true });
    symlinkSync(real, dir);
    expect(open().valid).toBe(false);
    rmSync(dir);

    // Manifest itself a symlink.
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(real, 'manifest.json'), join(dir, 'manifest.json'));
    expect(open().valid).toBe(false);
    rmSync(dir, { recursive: true });

    // A bucket file a symlink: reads as empty.
    mkdirSync(dir, { recursive: true });
    const m = readManifest(real);
    const name = m.shards[s.bucketOf(a)] as string;
    symlinkSync(join(real, name), join(dir, name));
    writeManifest(dir, m);
    const r = open();
    expect(r.valid).toBe(true);
    expect(r.get(a)).toBeUndefined();

    // Guard root elsewhere.
    releaseShardStores();
    const elsewhere = mkdtempSync(join(tmpdir(), 'shard-guard-'));
    try {
      expect(openShardStore({ dir: real, version: 1, meta: META, guardRoot: elsewhere }).valid).toBe(false);
      expect(() => openShardStore({ dir: real, version: 1, meta: META, guardRoot: elsewhere }).commit(new Map([[0, bucketWith([['k', 1]])]]))).toThrow(/unsafe/);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('the sweep removes only pattern-matching plain files at its own level, 10 minutes after they were dropped', () => {
    const [a, b] = twoKeys();
    const s = open();
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 1]])]]));
    const first = readManifest(dir).shards[s.bucketOf(a)] as string;
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 2]])]]));
    // Dropped just now: kept for readers of the older manifest.
    expect(existsSync(join(dir, first))).toBe(true);

    const old = (Date.now() - SHARD_SWEEP_MS - 60_000) / 1000;
    // An orphan bucket (a writer died before its manifest), old: swept. A young orphan: kept.
    const orphanOld = 's3-zz-zz-0badf00d.json';
    const orphanYoung = 's4-zz-zz-0badf00e.json';
    writeFileSync(join(dir, orphanOld), '{}');
    utimesSync(join(dir, orphanOld), old, old);
    writeFileSync(join(dir, orphanYoung), '{}');
    // Not the pattern, old: never touched. A matching name that is a directory, or one level down: never touched.
    writeFileSync(join(dir, 'notes.json'), '{}');
    utimesSync(join(dir, 'notes.json'), old, old);
    mkdirSync(join(dir, 's5-zz-zz-0badf00f.json'));
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 's6-zz-zz-0badf010.json'), '{}');
    utimesSync(join(dir, 'sub', 's6-zz-zz-0badf010.json'), old, old);

    // Pretend the drop happened 11 minutes ago, then commit again to trigger a sweep.
    const m = readManifest(dir);
    m.dropped = { ...(m.dropped ?? {}), [first]: Date.now() - SHARD_SWEEP_MS - 60_000 };
    writeManifest(dir, m);
    releaseShardStores();
    const w = open();
    w.commit(new Map([[w.bucketOf(b), bucketWith([[b, 1]])]]));

    expect(existsSync(join(dir, first))).toBe(false);
    expect(existsSync(join(dir, orphanOld))).toBe(false);
    expect(existsSync(join(dir, orphanYoung))).toBe(true);
    expect(existsSync(join(dir, 'notes.json'))).toBe(true);
    expect(existsSync(join(dir, 's5-zz-zz-0badf00f.json'))).toBe(true);
    expect(existsSync(join(dir, 'sub', 's6-zz-zz-0badf010.json'))).toBe(true);
    expect(readFileSync(join(dir, '.gitignore'), 'utf-8')).toBe('*\n');
  });

  it('releaseShardStores forgets parsed state; the next open reads the disk again', () => {
    const [a] = twoKeys();
    const s = open();
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 1]])]]));
    const name = readManifest(dir).shards[s.bucketOf(a)] as string;
    writeFileSync(join(dir, name), JSON.stringify({ entries: [[a, { n: 5 }]] }));
    expect(open().get(a)).toEqual({ n: 1 });
    releaseShardStores(join(root, 'cache'));
    expect(open().get(a)).toEqual({ n: 5 });
  });

  it('discard drops the manifest so the next open is a rebuild', () => {
    const [a] = twoKeys();
    const s = open();
    s.commit(new Map([[s.bucketOf(a), bucketWith([[a, 1]])]]));
    s.discard();
    expect(existsSync(join(dir, 'manifest.json'))).toBe(false);
    expect(open().valid).toBe(false);
  });
});
