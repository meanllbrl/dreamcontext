/**
 * Opening Studio or the first page never holds the server (load gate, release 0.50.22): the Studio
 * Library, the design state and the Knowledge list let other requests in between files, answer
 * exactly what the straight pass answers, read again only a file that changed, and see a changed,
 * added or deleted file at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Every board parse, counted (an unchanged board is not parsed again). */
const parsed = { n: 0 };
vi.mock('../../src/lib/whiteboards/format.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/whiteboards/format.js')>();
  return { ...real, parseWhiteboard: (...a: Parameters<typeof real.parseWhiteboard>) => { parsed.n += 1; return real.parseWhiteboard(...a); } };
});

// The suite's setup files already loaded the board store: load it again, on the counted parser.
vi.resetModules();
const { handleStudioLibrary } = await import('../../src/server/routes/studio.js');
const { handleDesignState } = await import('../../src/server/routes/design.js');
const { handleKnowledgeList } = await import('../../src/server/routes/knowledge.js');
const { libraryState } = await import('../../src/lib/studio/state.js');
const { designState } = await import('../../src/lib/whiteboards/design-state.js');
const { createAssetBoard } = await import('../../src/lib/studio/asset.js');
const { trashWhiteboard } = await import('../../src/lib/whiteboards/store.js');
const { buildKnowledgeIndex, lightKnowledgeEntry, resetKnowledgeIndexMemo } = await import('../../src/lib/knowledge-index.js');
const { runInSlices, runSteps } = await import('../../src/lib/slices.js');

const N = 12;
let base: string;
let root: string;
const slugs: string[] = [];
const boardFile = (slug: string) => join(root, 'whiteboards', slug, `${slug}.excalidraw.md`);
const page = (name: string, body = 'body') => `---\nname: ${name}\ndescription: d\ntags: [a]\n---\n\n${body}\n`;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'dc-slices-'));
  root = join(base, 'proj', '_dream_context');
  for (const d of ['state', 'whiteboards', 'knowledge']) mkdirSync(join(root, d), { recursive: true });
  slugs.length = 0;
  for (let i = 0; i < N; i += 1) {
    slugs.push(await createAssetBoard(root, { name: `Shot ${i}`, kind: 'image' }));
    writeFileSync(join(root, 'knowledge', `p${i}.md`), page(`p${i}`));
  }
  resetKnowledgeIndexMemo();
  parsed.n = 0;
});
afterEach(() => { vi.restoreAllMocks(); rmSync(base, { recursive: true, force: true }); });

type Handler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string) => Promise<void>;
async function get(h: Handler, url = '/'): Promise<Record<string, unknown>> {
  let body = '';
  const res = { setHeader() {}, getHeader() { return undefined; }, writeHead() { return res; }, end(c?: string | Buffer) { body = String(c ?? ''); return res; } } as unknown as ServerResponse;
  await h({ method: 'GET', url, headers: {}, socket: {} } as unknown as IncomingMessage, res, {}, root);
  return JSON.parse(body) as Record<string, unknown>;
}

/** How often the event loop turned while `run` worked, on a clock where every look costs 5 ms. */
async function turnsDuring(run: () => Promise<unknown>): Promise<number> {
  let t = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (t += 5));
  let turns = 0;
  let on = true;
  const tick = () => { if (on) { turns += 1; setImmediate(tick); } };
  setImmediate(tick);
  await run();
  on = false;
  vi.restoreAllMocks();
  return turns;
}
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

describe('the page lists let other requests in while they read', () => {
  it('Studio Library, design state and Knowledge each give the thread back between files', async () => {
    expect(await turnsDuring(() => get(handleStudioLibrary, '/api/studio/library?q=&kind=all'))).toBeGreaterThanOrEqual(N / 2);
    expect(await turnsDuring(() => get(handleDesignState))).toBeGreaterThanOrEqual(N / 4);
    expect(await turnsDuring(() => get(handleKnowledgeList))).toBeGreaterThanOrEqual(N / 4);
  });

  it('answers what the straight pass answers', async () => {
    const lib = await get(handleStudioLibrary, '/api/studio/library?q=&kind=all');
    expect(lib).toEqual({ ...json(libraryState(root)), phone: null });
    expect((lib.counts as { all: number }).all).toBe(N);
    expect(await get(handleDesignState)).toEqual(json(designState(root)));
    expect(await get(handleKnowledgeList)).toEqual(json({ entries: buildKnowledgeIndex(root, { includeFeatures: true }).map(lightKnowledgeEntry) }));
  });

  it('Library and design state asked together both answer', async () => {
    const [lib, state] = await Promise.all([get(handleStudioLibrary), get(handleDesignState)]);
    expect((lib.counts as { all: number }).all).toBe(N);
    expect(state).toEqual(json(designState(root)));
  });
});

describe('only a changed file is read again, and it is seen at once', () => {
  const titles = async () => ((await get(handleStudioLibrary)).groups as { items: { title: string }[] }[]).flatMap((g) => g.items.map((i) => i.title)).sort();

  it('Studio: an unchanged Library parses no board; an edit, an add and a delete show in the next answer', async () => {
    await titles();
    parsed.n = 0;
    expect(await titles()).toHaveLength(N);
    expect(parsed.n).toBe(0);

    const f = boardFile(slugs[0]!);
    writeFileSync(f, readFileSync(f, 'utf-8').replace('Shot 0', 'Renamed shot'));
    parsed.n = 0;
    expect(await titles()).toContain('Renamed shot');
    expect(parsed.n).toBe(1);

    await createAssetBoard(root, { name: 'Added shot', kind: 'image' });
    await trashWhiteboard(root, slugs[1]!);
    const after = await titles();
    expect(after).toContain('Added shot');
    expect(after).not.toContain('Shot 1');
    expect(after).toHaveLength(N);
  });

  it('Studio: a same-size edit of the studio block that kept its file time is still seen', async () => {
    const kinds = async () => (await get(handleStudioLibrary)).counts;
    expect(await kinds()).toMatchObject({ image: N, video: 0 });
    const f = boardFile(slugs[2]!);
    const at = new Date(Math.floor(Date.now() / 1000) * 1000);
    utimesSync(f, at, at);
    await kinds();
    const text = readFileSync(f, 'utf-8');
    expect(text).toContain('"image"');
    writeFileSync(f, text.replace('"image"', '"video"'));
    utimesSync(f, at, at);
    expect(await kinds()).toMatchObject({ image: N - 1, video: 1 });
  });

  it('Knowledge: an edit, an add and a delete show in the next answer', async () => {
    const names = async () => ((await get(handleKnowledgeList)).entries as { name: string }[]).map((e) => e.name);
    expect(await names()).toHaveLength(N);
    writeFileSync(join(root, 'knowledge', 'p0.md'), page('renamed page', 'longer body than before'));
    writeFileSync(join(root, 'knowledge', 'added.md'), page('added'));
    rmSync(join(root, 'knowledge', 'p1.md'));
    const after = await names();
    expect(after).toEqual(expect.arrayContaining(['renamed page', 'added']));
    expect(after).not.toContain('p1');
    expect(after).toHaveLength(N);
  });
});

describe('slices', () => {
  function* count(n: number): Generator<void, number, void> { for (let i = 0; i < n; i += 1) yield; return n; }
  it('both ways of running a pass give its answer, and its error', async () => {
    expect(runSteps(count(3))).toBe(3);
    expect(await runInSlices(count(3), 0)).toBe(3);
    // eslint-disable-next-line require-yield
    function* bad(): Generator<void, void, void> { throw new Error('no'); }
    expect(() => runSteps(bad())).toThrow('no');
    await expect(runInSlices(bad())).rejects.toThrow('no');
  });
});
