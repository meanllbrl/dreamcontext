/**
 * Plan anlamca-arama-geri C1: e5 on a turn ADDS at most 5 files keywords never listed, never a finished task;
 * the keyword list and the strong list stay exactly as the keyword-only cut built them; and e5 runs only
 * behind its gate (a turn, the local tier). Fixture vault: fictional.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ ranked: [] as string[], queries: 0, refreshes: 0, broken: false }));

vi.mock('../../src/lib/embeddings/hybrid.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/embeddings/hybrid.js')>()),
  localReady: vi.fn(() => true),
}));
vi.mock('../../src/lib/embeddings/embedder.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/embeddings/embedder.js')>()),
  embedQuery: vi.fn(async () => { fake.queries++; if (fake.broken) throw new Error('tokenizer exploded'); return new Float32Array([1, 0]); }),
  isEmbedModelDownloaded: vi.fn(() => true),
}));
vi.mock('../../src/lib/embeddings/store.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/embeddings/store.js')>()),
  // e5's ranking: the order of `fake.ranked`, best first (sim 1, 0.99, ...).
  refreshEmbeddings: vi.fn(async () => {
    fake.refreshes++;
    const chunks = fake.ranked.map((k, i) => ({ docKey: k, seq: 0, hash: `h${i}`, vector: new Float32Array([1 - i / 100, 0]) }));
    return { index: { chunks, dims: 2 }, stats: { embedded: 0, reused: chunks.length, evicted: 0 } };
  }),
}));

import { buildCorpusCached } from '../../src/lib/recall-corpus-cache.js';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { docKey, type CorpusDoc } from '../../src/lib/recall.js';
import { E5_TURN_ADD, HOOK_DENSE_E5, judgeShortlist, setHookDenseE5ForTest, shortlistFromWire, turnCandidateKeys } from '../../src/lib/recall-judged.js';

let dir: string;
let root: string;
let corpus: CorpusDoc[];
const NOW = new Date('2026-12-14T10:00:00Z');
const key = (rel: string) => docKey(corpus.find((d) => d.relPath === rel)!);

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-turn-e5-')));
  root = join(dir, 'proj', '_dream_context');
  for (const d of ['knowledge', 'state', 'overrides', 'core']) mkdirSync(join(root, d), { recursive: true });
  // The gate flag below is memory V2's module; a brain with no mark takes the V1 copy.
  writeMemoryV2Mark(root, { by: 'test' });
  const md = (rel: string, fm: string, body: string) => writeFileSync(join(root, rel), `---\n${fm}\n---\n${body}\n`);
  // A vault with its own status: `dropped` is cancelled-kind (the vault's own definition).
  writeFileSync(join(root, 'overrides', 'task.md'), [
    '---', 'statuses:',
    '  - { name: Dropped, key: dropped, kind: cancelled }',
    '---', '',
  ].join('\n'));
  md('knowledge/checkout-flow.md', 'name: checkout-flow\ndescription: how the checkout pays', '## Flow\ncheckout flow payment provider webhook retries');
  md('state/fix-webhook-retries.md', 'id: task_W1\nname: Fix webhook retries\ndescription: retries double charge\nstatus: in_progress', '## Why\npayment webhook retries charge twice at checkout');
  for (let i = 0; i < 8; i++) md(`knowledge/meaning-${i}.md`, `name: meaning-${i}\ndescription: an unrelated-sounding note ${i}`, `## Note\nsettlement reconciliation ledger ${i}`);
  md('state/old-dropped.md', 'id: task_D\nname: Old dropped idea\ndescription: dropped\nstatus: dropped', '## Why\nledger settlement idea');
  md('state/old-shipped.md', 'id: task_S\nname: Old shipped work\ndescription: shipped\nstatus: completed', '## Why\nledger settlement shipped');
  md('state/live-doing.md', 'id: task_L\nname: Live work\ndescription: live\nstatus: in_progress', '## Why\nledger settlement live');
  corpus = buildCorpusCached(root);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => { fake.queries = 0; fake.refreshes = 0; fake.broken = false; });

const Q = 'checkout payment webhook retries';

describe('turnCandidateKeys (the rule)', () => {
  const lists = { words: Array.from({ length: 30 }, (_, i) => `w${i}`), wordsPrev: ['w3', 'p1', 'p2'], dense: ['w1', 'd1', 'p1', 'dT', 'd2', 'd3', 'd4', 'd5', 'd6'] };
  it('keeps the keyword part element for element, then adds at most 5 new e5 keys, never a finished task', () => {
    const kw = [...new Set([...lists.words.slice(0, 25), ...lists.wordsPrev.slice(0, 10)])];
    const out = turnCandidateKeys(lists, (k) => k === 'dT');
    expect(out.slice(0, kw.length)).toEqual(kw);
    expect(out.slice(kw.length)).toEqual(['d1', 'd2', 'd3', 'd4', 'd5']);
    expect(out.length).toBeLessThanOrEqual(kw.length + E5_TURN_ADD);
  });
  it('an empty keyword list still takes e5 additions; no e5 = the keyword part', () => {
    expect(turnCandidateKeys({ words: [], wordsPrev: [], dense: ['a', 'b'] }, () => false)).toEqual(['a', 'b']);
    expect(turnCandidateKeys({ words: ['x'], wordsPrev: [], dense: [] }, () => false)).toEqual(['x']);
  });
});

describe('as shipped (D10: the 15 Dec measurement failed the gate)', () => {
  it('the gate is off: a turn is the keyword-only shortlist and no model runs', async () => {
    expect(HOOK_DENSE_E5).toBe(false);
    fake.ranked = [key('knowledge/meaning-0.md')];
    const plain = await judgeShortlist(Q, null, corpus, root, { now: NOW });
    const turn = await judgeShortlist(Q, null, corpus, root, { now: NOW, turn: true });
    expect(fake.queries + fake.refreshes).toBe(0);
    expect(turn.keys).toEqual(plain.keys);
    expect(turn.channel).toBe('none');
    expect(turn.e5).toBe('off');
  });
});

describe('judgeShortlist with the e5 gate on (the rule, kept for a later round)', () => {
  beforeAll(() => setHookDenseE5ForTest(true));
  afterAll(() => setHookDenseE5ForTest(null));
  it('a turn: keyword list as before, e5 adds only unlisted files, never a done- or cancelled-kind task, strong stays keywords', async () => {
    const meaning = Array.from({ length: 8 }, (_, i) => key(`knowledge/meaning-${i}.md`));
    fake.ranked = [key('knowledge/checkout-flow.md'), key('state/old-dropped.md'), key('state/old-shipped.md'), key('state/live-doing.md'), ...meaning];
    const plain = await judgeShortlist(Q, null, corpus, root, { now: NOW });
    const turn = await judgeShortlist(Q, null, corpus, root, { now: NOW, turn: true });
    expect(turn.channel).toBe('e5');
    expect(turn.e5).toBe('ok');
    expect(turn.keys.slice(0, plain.keys.length)).toEqual(plain.keys);
    const added = turn.keys.slice(plain.keys.length);
    expect(added.length).toBeLessThanOrEqual(E5_TURN_ADD);
    expect(added).not.toContain(key('state/old-dropped.md'));
    expect(added).not.toContain(key('state/old-shipped.md'));
    expect(added[0]).toBe(key('state/live-doing.md'));
    expect(turn.strong).toEqual(plain.strong);
    for (const k of added) expect(turn.strong).not.toContain(k);
  });

  it('without the turn flag (an agent search), no model runs and the result is the keyword-only one', async () => {
    fake.ranked = [key('knowledge/meaning-0.md')];
    const r = await judgeShortlist(Q, null, corpus, root, { now: NOW, withPatterns: true });
    expect(fake.queries + fake.refreshes).toBe(0);
    expect(r.channel).toBe('none');
    expect(r.e5).toBe('off');
    expect(r.keys).not.toContain(key('knowledge/meaning-0.md'));
  });

  it('a cloud tier never runs e5 (its shortlist is the cut\'s)', async () => {
    fake.ranked = [key('knowledge/meaning-0.md')];
    const r = await judgeShortlist(Q, null, corpus, root, { now: NOW, turn: true, tier: 'cloud' });
    expect(fake.queries + fake.refreshes).toBe(0);
    expect(r.e5).toBe('off');
  });

  it('a broken e5 is said on the shortlist, and the turn still gets its keyword list', async () => {
    fake.ranked = [key('knowledge/meaning-0.md')];
    fake.broken = true;
    const plain = await judgeShortlist(Q, null, corpus, root, { now: NOW });
    const r = await judgeShortlist(Q, null, corpus, root, { now: NOW, turn: true });
    expect(r.e5).toBe('broken');
    expect(r.channel).toBe('none');
    expect(r.keys).toEqual(plain.keys);
  });
});

describe('the e5 field over the wire', () => {
  it('survives shortlistFromWire; an older server without it parses with no field', async () => {
    fake.ranked = [];
    setHookDenseE5ForTest(true);
    const s = await judgeShortlist(Q, null, corpus, root, { now: NOW, turn: true }).finally(() => setHookDenseE5ForTest(null));
    expect(shortlistFromWire(JSON.parse(JSON.stringify(s)))?.e5).toBe('ok');
    const { e5: _drop, ...old } = JSON.parse(JSON.stringify(s));
    const parsed = shortlistFromWire(old);
    expect(parsed).not.toBeNull();
    expect(parsed!.e5).toBeUndefined();
  });
});
