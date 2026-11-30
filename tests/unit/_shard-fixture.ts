/**
 * Test helpers for a ShardStore directory (src/lib/shard-store.ts): read its manifest and buckets, and
 * rewrite buckets the way ANOTHER process would (a fresh bucket name, a new manifest by tmp + rename), so
 * a reader's memo sees a real change and never an in-place edit of an immutable bucket file.
 */
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface TestManifest {
  v: number;
  meta: unknown;
  buckets: number;
  shards: (string | null)[];
  counts?: unknown;
  dropped?: Record<string, number>;
}

export const manifestPath = (dir: string): string => join(dir, 'manifest.json');

export function readManifest(dir: string): TestManifest {
  return JSON.parse(readFileSync(manifestPath(dir), 'utf-8')) as TestManifest;
}

export function writeManifest(dir: string, m: unknown): void {
  const tmp = join(dir, `.manifest.test.${process.pid}.tmp`);
  writeFileSync(tmp, typeof m === 'string' ? m : JSON.stringify(m));
  renameSync(tmp, manifestPath(dir));
}

/** Every bucket's `[key, record]` pairs, with the bucket's index and file name. */
export function readBuckets<R = Record<string, unknown>>(dir: string): Array<{ b: number; name: string; entries: Array<[string, R]>; bin: Buffer }> {
  const m = readManifest(dir);
  const out: Array<{ b: number; name: string; entries: Array<[string, R]>; bin: Buffer }> = [];
  m.shards.forEach((name, b) => {
    if (!name) return;
    const parsed = JSON.parse(readFileSync(join(dir, name), 'utf-8')) as { entries: Array<[string, R]> };
    const binPath = join(dir, name.replace(/\.json$/, '.bin'));
    out.push({ b, name, entries: parsed.entries, bin: existsSync(binPath) ? readFileSync(binPath) : Buffer.alloc(0) });
  });
  return out;
}

let serial = 0;

/**
 * Rewrite the buckets `edit` changes (it returns true for a changed bucket) under fresh names and publish
 * them in a new manifest. `manifestEdit` may change the manifest too (meta, counts) before it is written.
 */
export function rewriteBuckets<R = Record<string, unknown>>(
  dir: string,
  edit: (entries: Array<[string, R]>, b: number) => boolean,
  manifestEdit?: (m: TestManifest) => void,
): number {
  const m = readManifest(dir);
  let changed = 0;
  m.shards.forEach((name, b) => {
    if (!name) return;
    const parsed = JSON.parse(readFileSync(join(dir, name), 'utf-8')) as { entries: Array<[string, R]> };
    if (!edit(parsed.entries, b)) return;
    const base = `s${b}-test-${(Date.now() + serial++).toString(36)}-0000beef`;
    writeFileSync(join(dir, `${base}.json`), JSON.stringify(parsed));
    const bin = join(dir, name.replace(/\.json$/, '.bin'));
    if (existsSync(bin)) copyFileSync(bin, join(dir, `${base}.bin`));
    m.shards[b] = `${base}.json`;
    changed += 1;
  });
  manifestEdit?.(m);
  writeManifest(dir, m);
  return changed;
}

// ── the e5 embedding store (`<root>/.embeddings/e5`, src/lib/embeddings/store.ts) ────────────────

export const e5Dir = (root: string): string => join(root, '.embeddings', 'e5');

export interface E5Record { path: string; mtimeMs: number; sizeBytes?: number; hashes: string[]; v: number[]; d: number }

/** The e5 store in the old `cache.json` shape: docs by key, vectors (base64 float32) by content hash. */
export function readE5(root: string): { model: string; docs: Record<string, { path: string; hashes: string[] }>; vectors: Record<string, string> } {
  const dir = e5Dir(root);
  const m = readManifest(dir);
  const docs: Record<string, { path: string; hashes: string[] }> = {};
  const vectors: Record<string, string> = {};
  for (const { entries, bin } of readBuckets<E5Record>(dir)) {
    for (const [key, rec] of entries) {
      docs[key] = { path: rec.path, hashes: rec.hashes };
      rec.hashes.forEach((h, i) => {
        if (rec.v[i] >= 0) vectors[h] = bin.subarray(rec.v[i], rec.v[i] + rec.d * 4).toString('base64');
      });
    }
  }
  return { model: (m.meta as { model: string }).model, docs, vectors };
}

/**
 * Edit e5 records as another writer would. The manifest's `counts` are dropped unless `keepCounts`, so the
 * readiness gates recount from the buckets (a real writer always stores fresh counts).
 */
export function rewriteE5(root: string, edit: (entries: Array<[string, E5Record]>) => boolean, manifestEdit?: (m: TestManifest) => void, keepCounts = false): number {
  return rewriteBuckets<E5Record>(e5Dir(root), (entries) => edit(entries), (m) => {
    if (!keepCounts) delete m.counts;
    manifestEdit?.(m);
  });
}
