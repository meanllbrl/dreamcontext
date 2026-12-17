import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  bm25Search, buildCorpus, docFieldTermFreq, docHasTerm, docTermFreq, type CorpusDoc,
} from '../../src/lib/recall.js';
import { buildCorpusCached, resetCorpusCacheMemo } from '../../src/lib/recall-corpus-cache.js';
import { writeDigest } from '../../src/lib/session-digest.js';
import { manifestPath, readBuckets, readManifest, rewriteBuckets, writeManifest } from './_shard-fixture.js';

// The developer's real home: the run itself has an empty one (tests/setup/run-tmp.ts).
const REAL_HOME = process.env.DREAMCONTEXT_TEST_REAL_HOME ?? homedir();

// The corpus cache may only ever make buildCorpus FASTER. Every test here pins that: the
// cached corpus is deep-equal to a plain build, whatever happened to the vault since the
// cache was written.

const NOW = new Date('2026-10-07T00:00:00Z');
/** The format-6 shard store (perf sweep K4, C2). */
const STORE = (root: string): string => join(root, '.recall-cache', 'v9');
const CACHE_FILE = (root: string): string => manifestPath(STORE(root));
type Doc = Record<string, unknown>;
type Entry = { s: string; ix: boolean; docs: Doc[] };

let tmp: string;
let root: string;

function write(rel: string, content: string): void {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function md(title: string, body: string, extra = ''): string {
  return `---\nname: ${title}\ndescription: ${title} description\ntags: [alpha, beta]\n${extra}---\n\n${body}\n`;
}

function seedVault(): void {
  write('knowledge/scheduler.md', md('Scheduler', 'The scheduler runs jobs every morning.\nSecond line about retries.'));
  write('knowledge/gateway.md', md('Gateway', 'Gateway routing and sunucusunda zamanlayıcı notları.'));
  write('knowledge/features/billing.md', md('Billing', 'Billing feature body with invoices.', 'status: in_progress\n'));
  write('state/fix-the-login-bug.md', md('Fix the login bug', 'Task about the login bug and cookies.', 'status: completed\nupdated_at: 2026-09-30\n'));
  write('core/2.memory.md', '# Memory\n\n## Decision one ★★\n\nWe chose the scheduler design.\n');
  write('core/CHANGELOG.json', JSON.stringify([
    { date: '2026-10-01', type: 'feat', scope: 'scheduler', description: 'Added the scheduler', summary: 'scheduler added' },
    { date: '2026-10-02', type: 'fix', scope: 'gateway', description: 'Fixed gateway routing' },
  ]));
}

function search(corpus: CorpusDoc[], query: string) {
  return bm25Search(query, corpus, 5, { now: NOW }).map((h) => ({
    key: `${h.doc.type}/${h.doc.slug}`, score: h.score, rankScore: h.rankScore, snippet: h.snippet,
  }));
}

function expectSameAsPlain(): void {
  const plain = buildCorpus(root);
  const cached = buildCorpusCached(root);
  expect(cached.length).toBe(plain.length);
  expect(cached).toEqual(plain);
  for (const query of ['scheduler jobs', 'gateway routing', 'login bug cookies', 'billing invoices']) {
    expect(search(cached, query)).toEqual(search(plain, query));
  }
}

/** Rewrite one stored doc's title in the cache file — the only way to tell "served from the cache" from "rebuilt". */
function tamperTitle(slug: string, sentinel: string, manifestEdit?: (m: ReturnType<typeof readManifest>) => void): void {
  let hit = false;
  rewriteBuckets<Entry>(STORE(root), (entries) => {
    let mine = false;
    for (const [, entry] of entries) for (const doc of entry.docs) {
      if (doc.slug === slug) { doc.title = sentinel; mine = true; }
    }
    if (mine) hit = true;
    return mine;
  }, manifestEdit);
  expect(hit).toBe(true);
}

/** Every bucket file name the manifest names right now. */
const named = (): string[] => readManifest(STORE(root)).shards.filter((s): s is string => s !== null);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'recall-corpus-cache-'));
  root = join(tmp, '_dream_context');
  mkdirSync(root, { recursive: true });
  seedVault();
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('buildCorpusCached: equivalent to buildCorpus', () => {
  it('cold build (writes the cache) equals a plain build', () => {
    expect(existsSync(CACHE_FILE(root))).toBe(false);
    expectSameAsPlain();
    expect(existsSync(CACHE_FILE(root))).toBe(true);
    expect(readFileSync(join(STORE(root), '.gitignore'), 'utf-8')).toBe('*\n');
  });

  it('warm build (served from the cache) equals a plain build', () => {
    buildCorpusCached(root);
    expectSameAsPlain();
  });

  it('really serves an unchanged file from the cache', () => {
    buildCorpusCached(root);
    tamperTitle('scheduler', 'SERVED-FROM-CACHE');
    const titles = buildCorpusCached(root).map((d) => d.title);
    expect(titles).toContain('SERVED-FROM-CACHE');
  });

  it('a revived doc keeps tokens lazy but equal, and tokenCount out of enumeration', () => {
    buildCorpusCached(root);
    const cached = buildCorpusCached(root);
    const plain = buildCorpus(root);
    const doc = cached.find((d) => d.slug === 'scheduler')!;
    expect(Object.keys(doc)).toContain('tokens');
    expect(Object.keys(doc)).not.toContain('tokenCount');
    expect(doc.tokenCount).toBe(plain.find((d) => d.slug === 'scheduler')!.tokens.length);
    expect(doc.tokens).toEqual(plain.find((d) => d.slug === 'scheduler')!.tokens);
  });
});

describe('buildCorpusCached: invalidation', () => {
  it('re-parses a file whose content changed and leaves the others cached', () => {
    buildCorpusCached(root);
    tamperTitle('gateway', 'GATEWAY-STALE');
    tamperTitle('scheduler', 'SCHEDULER-CACHED');
    write('knowledge/gateway.md', md('Gateway', 'Gateway routing rewritten with entirely new content here.'));
    const titles = buildCorpusCached(root).map((d) => d.title);
    expect(titles).not.toContain('GATEWAY-STALE');
    expect(titles).toContain('SCHEDULER-CACHED');
    const gateway = (corpus: CorpusDoc[]): CorpusDoc | undefined => corpus.find((d) => d.slug === 'gateway');
    expect(gateway(buildCorpusCached(root))).toEqual(gateway(buildCorpus(root)));
  });

  it('picks up an added file and drops a deleted one', () => {
    buildCorpusCached(root);
    write('knowledge/newdoc.md', md('Newdoc', 'Brand new document about quasars.'));
    rmSync(join(root, 'knowledge', 'gateway.md'));
    const slugs = buildCorpusCached(root).map((d) => d.slug);
    expect(slugs).toContain('newdoc');
    expect(slugs).not.toContain('gateway');
    expectSameAsPlain();
    // And the deletion reached the cache: a later build does not resurrect it.
    expect(buildCorpusCached(root).map((d) => d.slug)).not.toContain('gateway');
  });

  it('follows the changelog file', () => {
    buildCorpusCached(root);
    write('core/CHANGELOG.json', JSON.stringify([
      { date: '2026-10-03', type: 'feat', scope: 'billing', description: 'Added invoices to billing' },
    ]));
    expectSameAsPlain();
  });

  it('re-applies the dark-sibling rule to a file that did not change', () => {
    write('knowledge/diag/notes.md', md('Notes', 'Tooling notes beside a diagram.').replace('name: Notes\n', ''));
    expectSameAsPlain();
    expect(buildCorpusCached(root).map((d) => d.slug)).toContain('notes');
    // A board appears next to it: notes.md is now tooling and must leave the index — unedited.
    write('knowledge/diag/board.excalidraw.md', md('Board', 'Board label text.'));
    expectSameAsPlain();
    expect(buildCorpusCached(root).map((d) => d.slug)).not.toContain('notes');
    // The board goes away again: notes.md must come back (it was cached as dark, never built).
    rmSync(join(root, 'knowledge', 'diag', 'board.excalidraw.md'));
    expectSameAsPlain();
    expect(buildCorpusCached(root).map((d) => d.slug)).toContain('notes');
  });

  it('caches the session digests as a group and follows every digest change', () => {
    writeDigest(root, 'sess-one', '## Decisions\n\nWe moved the scheduler to a queue.\n');
    expectSameAsPlain();
    expect(buildCorpusCached(root).map((d) => d.slug)).toContain('digest#sess-one');

    tamperTitle('digest#sess-one', 'DIGEST-FROM-CACHE');
    expect(buildCorpusCached(root).map((d) => d.title)).toContain('DIGEST-FROM-CACHE');

    writeDigest(root, 'sess-two', '## Notes\n\nBilling invoices were reworked today.\n');
    expect(buildCorpusCached(root).map((d) => d.title)).not.toContain('DIGEST-FROM-CACHE');
    expectSameAsPlain();
    expect(buildCorpusCached(root).map((d) => d.slug)).toEqual(expect.arrayContaining(['digest#sess-one', 'digest#sess-two']));

    writeDigest(root, 'sess-one', '## Decisions\n\nRewritten with quite a lot of additional words here.\n');
    expectSameAsPlain();
  });

  it('discards a cache written by a different build of the tokenizer or loaders', () => {
    buildCorpusCached(root);
    resetCorpusCacheMemo();
    tamperTitle('scheduler', 'FROM-OTHER-BUILD', (m) => { (m.meta as { fp: string }).fp = 'a-different-build'; });
    // The manifest now names another build's fingerprint, so it must be ignored.
    expect(buildCorpusCached(root).map((d) => d.title)).not.toContain('FROM-OTHER-BUILD');
    expectSameAsPlain();
  });

  it('discards a cache that belongs to a different context root', () => {
    buildCorpusCached(root);
    const moved = join(tmp, 'moved', '_dream_context');
    cpSync(root, moved, { recursive: true });
    const docs = buildCorpusCached(moved);
    expect(docs.every((d) => d.path.startsWith(moved))).toBe(true);
  });

  it('survives a corrupt cache file and heals it', () => {
    buildCorpusCached(root);
    writeManifest(STORE(root), '{ not json');
    expectSameAsPlain();
    expect(() => JSON.parse(readFileSync(CACHE_FILE(root), 'utf-8'))).not.toThrow();
  });

  it('keeps the entries of types a narrower build did not walk', () => {
    buildCorpusCached(root);
    buildCorpusCached(root, { types: ['knowledge'] });
    tamperTitle('fix-the-login-bug', 'TASK-STILL-CACHED');
    expect(buildCorpusCached(root).map((d) => d.title)).toContain('TASK-STILL-CACHED');
  });

  it('honours the types and level filters like buildCorpus', () => {
    buildCorpusCached(root);
    expect(buildCorpusCached(root, { types: ['knowledge', 'feature'] }))
      .toEqual(buildCorpus(root, { types: ['knowledge', 'feature'] }));
    expect(buildCorpusCached(root, { minLevel: 3 })).toEqual(buildCorpus(root, { minLevel: 3 }));
  });
});

// The real thing: a copy of the frozen dc eval vault, with every derived channel
// (changelog JSON, memory sections, automation runs, whiteboards, digests) present.
// Skipped on machines without the frozen eval roots.
const FROZEN_DC = join(REAL_HOME, '.dreamcontext', 'eval-frozen', 'dc-20261007', '_dream_context');

describe.skipIf(!existsSync(FROZEN_DC))('buildCorpusCached on a copy of the real frozen dc vault', () => {
  it('is deep-equal to buildCorpus cold and warm, and ranks identically', () => {
    const copyRoot = join(tmp, 'frozen-copy', '_dream_context');
    cpSync(FROZEN_DC, copyRoot, { recursive: true, filter: (src) => !src.includes('/.embeddings') && !src.includes('/.recall-cache') });
    const plain = buildCorpus(copyRoot);
    const cold = buildCorpusCached(copyRoot);
    const warm = buildCorpusCached(copyRoot);
    expect(cold.length).toBe(plain.length);
    expect(cold).toEqual(plain);
    expect(warm).toEqual(plain);
    for (const query of ['dashboard sunucusu güvenlik açıkları', 'recall engine bm25 scoring', 'hook latency', 'whiteboard recall channel']) {
      const expected = bm25Search(query, plain, 10, { now: NOW });
      const actual = bm25Search(query, warm, 10, { now: NOW });
      expect(actual.map((h) => [h.doc.type, h.doc.slug, h.score, h.rankScore, h.snippet]))
        .toEqual(expected.map((h) => [h.doc.type, h.doc.slug, h.score, h.rankScore, h.snippet]));
    }
  }, 120_000);
});



describe('buildCorpusCached: the lazy on-disk shape (format 9, sharded)', () => {
  it('writes pure-ASCII bucket JSON whose non-ASCII text (and astral characters) survive the round trip', () => {
    write('knowledge/emoji.md', md('Emoji', 'Zamanlayıcı notları — «quoted» 🚀 and café.'));
    buildCorpusCached(root);
    expect(readFileSync(CACHE_FILE(root)).every((byte) => byte < 0x80)).toBe(true);
    for (const name of named()) expect(readFileSync(join(STORE(root), name)).every((byte) => byte < 0x80)).toBe(true);
    resetCorpusCacheMemo();
    const warm = buildCorpusCached(root);
    expect(warm).toEqual(buildCorpus(root));
    expect(warm.find((d) => d.slug === 'emoji')!.body).toContain('Zamanlayıcı notları — «quoted» 🚀 and café.');
  });

  it('stores each doc\'s term columns sorted, in step with each other, under format 9 and 32 buckets', () => {
    buildCorpusCached(root);
    const m = readManifest(STORE(root));
    expect(m.v).toBe(9);
    expect(m.buckets).toBe(32);
    expect(m.shards).toHaveLength(32);
    for (const { entries } of readBuckets<Entry>(STORE(root))) for (const [, entry] of entries) for (const doc of entry.docs as Array<{ terms: string[]; tf: number[]; ff: number[] }>) {
      expect(doc.terms).toEqual([...doc.terms].sort());
      expect(doc.tf).toHaveLength(doc.terms.length);
      expect(doc.ff).toHaveLength(doc.terms.length);
    }
  });

  it('answers has / tf / field-tf from the columns, without materialising the collections, and matches the maps', () => {
    buildCorpusCached(root);
    resetCorpusCacheMemo();
    const revived = buildCorpusCached(root).find((d) => d.slug === 'scheduler')!;
    const plain = buildCorpus(root).find((d) => d.slug === 'scheduler')!;
    expect(revived.termColumns).toBeDefined();
    const own = (key: string): PropertyDescriptor => Object.getOwnPropertyDescriptor(revived, key)!;
    for (const key of ['tokenSet', 'termFreq', 'fieldFreq']) expect(own(key).get).toBeTypeOf('function');

    for (const term of [...plain.termFreq.keys(), 'absentterm', 'zzz', 'a']) {
      expect(docHasTerm(revived, term)).toBe(plain.tokenSet.has(term));
      expect(docTermFreq(revived, term)).toBe(plain.termFreq.get(term) ?? 0);
      expect(docFieldTermFreq(revived, term)).toBe(plain.fieldFreq?.get(term) ?? plain.termFreq.get(term) ?? 0);
    }
    search([revived], 'scheduler jobs retries');
    for (const key of ['tokenSet', 'termFreq', 'fieldFreq']) expect(own(key).get).toBeTypeOf('function');
    expect(revived.termFreq).toEqual(plain.termFreq);
    // A read leaves nothing behind: the doc is shared by every build that finds its bucket unchanged.
    expect(own('termFreq').get).toBeTypeOf('function');
    revived.termFreq = new Map([['x', 1]]);
    expect(own('termFreq').get).toBeUndefined();
    expect(revived.termColumns).toBeUndefined();
  });

  it('keeps bodies and token lists out of the JSON, in the bucket\'s own bytes file', () => {
    buildCorpusCached(root);
    const buckets = readBuckets<Entry>(STORE(root));
    let found = false;
    for (const { name, entries, bin } of buckets) {
      expect(readFileSync(join(STORE(root), name), 'utf-8')).not.toContain('The scheduler runs jobs every morning.');
      for (const [, entry] of entries) for (const doc of entry.docs) {
        expect(doc).not.toHaveProperty('body');
        expect(doc).not.toHaveProperty('tk');
        if (doc.slug === 'scheduler') {
          found = true;
          expect(bin.toString('utf-8', doc.bo as number, (doc.bo as number) + (doc.bl as number))).toContain('The scheduler runs jobs every morning.');
        }
      }
    }
    expect(found).toBe(true);
  });

  it('decodes a body only when it is read, and never keeps it on the doc', () => {
    buildCorpusCached(root);
    const revived = buildCorpusCached(root).find((d) => d.slug === 'scheduler')!;
    expect(Object.getOwnPropertyDescriptor(revived, 'body')!.get).toBeTypeOf('function');
    expect(Object.keys(revived)).toContain('body');
    expect(revived.body).toBe(buildCorpus(root).find((d) => d.slug === 'scheduler')!.body);
    expect(Object.getOwnPropertyDescriptor(revived, 'body')!.get).toBeTypeOf('function');
    expect(revived.tokens).toEqual(buildCorpus(root).find((d) => d.slug === 'scheduler')!.tokens);
    expect(Object.getOwnPropertyDescriptor(revived, 'tokens')!.get).toBeTypeOf('function');
  });

  it('revives an unchanged file once: later builds share its docs until its bucket changes', () => {
    buildCorpusCached(root);
    const first = buildCorpusCached(root);
    const second = buildCorpusCached(root);
    expect(second).not.toBe(first);
    const pick = (docs: typeof first) => docs.find((d) => d.slug === 'scheduler')!;
    expect(pick(second)).toBe(pick(first));
    expect(second).toEqual(buildCorpus(root));

    resetCorpusCacheMemo();
    expect(pick(buildCorpusCached(root))).not.toBe(pick(first));
  });

  it('an edit to one file rewrites only that file\'s bucket and the manifest; an unchanged build writes nothing', () => {
    buildCorpusCached(root);
    const before = readManifest(STORE(root));
    const stampBefore = readFileSync(CACHE_FILE(root), 'utf-8');
    buildCorpusCached(root);
    expect(readFileSync(CACHE_FILE(root), 'utf-8')).toBe(stampBefore);

    write('knowledge/gateway.md', md('Gateway', 'Gateway routing rewritten.'));
    expect(buildCorpusCached(root)).toEqual(buildCorpus(root));
    const after = readManifest(STORE(root));
    const moved = after.shards.map((s, b) => (s !== before.shards[b] ? b : -1)).filter((b) => b >= 0);
    expect(moved).toHaveLength(1);
    const old = before.shards[moved[0]]!;
    // The replaced bucket is dropped, not deleted: a reader of the old manifest still finds it for 10 minutes.
    expect(after.dropped?.[old]).toBeTypeOf('number');
    expect(existsSync(join(STORE(root), old))).toBe(true);
  });

  it('sweeps an unnamed bucket file left by a dead writer once it is old, never a fresh one or a foreign name', () => {
    buildCorpusCached(root);
    const dir = STORE(root);
    writeFileSync(join(dir, 's3-dead-old1-0000aaaa.json'), 'x');
    writeFileSync(join(dir, 's3-dead-new1-0000bbbb.json'), 'x');
    writeFileSync(join(dir, 'notes.txt'), 'x');
    const old = new Date(Date.now() - 60 * 60_000);
    utimesSync(join(dir, 's3-dead-old1-0000aaaa.json'), old, old);
    utimesSync(join(dir, 'notes.txt'), old, old);
    write('knowledge/gateway.md', md('Gateway', 'Gateway routing rewritten again.'));
    buildCorpusCached(root);
    expect(existsSync(join(dir, 's3-dead-old1-0000aaaa.json'))).toBe(false);
    expect(existsSync(join(dir, 's3-dead-new1-0000bbbb.json'))).toBe(true);
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true);
  });

  it('rebuilds correctly when a bucket file the manifest names is gone', () => {
    buildCorpusCached(root);
    for (const name of named()) unlinkSync(join(STORE(root), name));
    resetCorpusCacheMemo();
    expectSameAsPlain();
  });

  it('ignores a manifest naming a file outside the bucket pattern', () => {
    buildCorpusCached(root);
    tamperTitle('scheduler', 'MUST-NOT-SERVE', (m) => { m.shards[m.shards.findIndex((s) => s === null)] = '../../knowledge/scheduler.md'; });
    expect(buildCorpusCached(root).map((d) => d.title)).not.toContain('MUST-NOT-SERVE');
    expectSameAsPlain();
  });

  it('drops a doc whose offsets run past its bucket\'s bytes', () => {
    buildCorpusCached(root);
    rewriteBuckets<Entry>(STORE(root), (entries) => {
      let mine = false;
      for (const [, entry] of entries) for (const doc of entry.docs) {
        if (doc.slug === 'scheduler') { doc.bl = 10_000_000; doc.title = 'MUST-NOT-SERVE'; mine = true; }
      }
      return mine;
    });
    const corpus = buildCorpusCached(root);
    expect(corpus.map((d) => d.title)).not.toContain('MUST-NOT-SERVE');
    expect(corpus).toEqual(buildCorpus(root));
  });

  it('a long-lived process follows another writer\'s new manifest, and never serves a revival of the old bucket', () => {
    buildCorpusCached(root);
    resetCorpusCacheMemo();
    const before = buildCorpusCached(root).find((d) => d.slug === 'scheduler')!; // parsed and memoised
    tamperTitle('scheduler', 'AFTER-REWRITE');
    const after = buildCorpusCached(root).find((d) => d.slug === 'scheduler')!;
    expect(after.title).toBe('AFTER-REWRITE');
    expect(after).not.toBe(before);
    expect(before.title).toBe('Scheduler');
    expect(buildCorpusCached(root).find((d) => d.slug === 'scheduler')).toBe(after);
  });

  it('a format-5 corpus.json beside it is never read, changed or removed', () => {
    const legacy = join(root, '.recall-cache', 'corpus.json');
    mkdirSync(dirname(legacy), { recursive: true });
    const bytes = JSON.stringify({ v: 5, fp: 'x', root, text: 'corpus-a.text', entries: [] });
    writeFileSync(legacy, bytes);
    writeFileSync(join(root, '.recall-cache', 'corpus-a.text'), 'old text');
    expectSameAsPlain();
    write('knowledge/gateway.md', md('Gateway', 'Edited after the legacy file.'));
    expectSameAsPlain();
    expect(readFileSync(legacy, 'utf-8')).toBe(bytes);
    expect(readFileSync(join(root, '.recall-cache', 'corpus-a.text'), 'utf-8')).toBe('old text');
    expect(readdirSync(join(root, '.recall-cache')).sort()).toEqual(['corpus-a.text', 'corpus.json', 'v9']);
  });

  it('assigning a term collection drops the columns, so the helpers follow the new value', () => {
    buildCorpusCached(root);
    const revived = buildCorpusCached(root).find((d) => d.slug === 'scheduler')!;
    revived.termFreq = new Map([['onlyterm', 7]]);
    expect(revived.termColumns).toBeUndefined();
    expect(docTermFreq(revived, 'onlyterm')).toBe(7);
    expect(docTermFreq(revived, 'scheduler')).toBe(0);
  });
});

describe('buildCorpusCached: one store for every spelling of the vault', () => {
  // The app's server opens the vault by its registered path, a hook by the session's folder: two
  // spellings of one folder (/var vs /private/var, a symlinked project) must not rewrite each other's cache.
  it('a symlinked spelling is served from the same store, writes nothing, and spells paths its own way', () => {
    writeDigest(root, 'sess-one', '## Decisions\n\nWe moved the scheduler to a queue.\n');
    const aliasTmp = `${tmp}-alias`;
    symlinkSync(tmp, aliasTmp);
    const alias = join(aliasTmp, '_dream_context');
    try {
      buildCorpusCached(root);
      const st = statSync(CACHE_FILE(root));
      resetCorpusCacheMemo();
      tamperTitle('scheduler', 'FROM-THE-CACHE');
      const tampered = statSync(CACHE_FILE(root));
      resetCorpusCacheMemo();

      const viaAlias = buildCorpusCached(alias);
      expect(viaAlias.map((d) => d.title)).toContain('FROM-THE-CACHE'); // served, not rebuilt
      expect(statSync(CACHE_FILE(root)).ino).toBe(tampered.ino);         // and nothing written
      expect(tampered.ino).not.toBe(st.ino);

      // Apart from the tampered title, equal to a plain build under the alias spelling.
      const plain = buildCorpus(alias);
      const fixed = viaAlias.map((d) => (d.title === 'FROM-THE-CACHE' ? { ...d, title: 'Scheduler' } : d));
      expect(fixed.map((d) => d.path)).toEqual(plain.map((d) => d.path));
      expect(viaAlias.every((d) => !d.path || d.path.startsWith(alias))).toBe(true);
    } finally {
      unlinkSync(aliasTmp);
    }
  });

  it('stores source keys and doc paths relative to the vault', () => {
    buildCorpusCached(root);
    for (const { entries } of readBuckets<Entry>(STORE(root))) {
      for (const [key, entry] of entries) {
        expect(key.includes(root)).toBe(false);
        for (const doc of entry.docs) if (typeof doc.path === 'string') expect(doc.path.includes(root)).toBe(false);
      }
    }
  });
});

describe('bm25Search: snippets: false', () => {
  it('ranks exactly the same hits, only without the snippet', () => {
    const corpus = buildCorpus(root);
    for (const query of ['scheduler jobs', 'gateway routing', 'login bug cookies', 'billing invoices']) {
      const full = bm25Search(query, corpus, 5, { now: NOW, collapseFamilies: true });
      const bare = bm25Search(query, corpus, 5, { now: NOW, collapseFamilies: true, snippets: false });
      expect(bare.map((h) => [h.doc.relPath, h.score, h.rankScore])).toEqual(full.map((h) => [h.doc.relPath, h.score, h.rankScore]));
      expect(bare.every((h) => h.snippet === '')).toBe(true);
      expect(full.some((h) => h.snippet !== '')).toBe(true);
    }
  });
});
