/**
 * The fallback invariant of event-first retrieval (plan hafiza-yeni-yon C5): with no confident event path,
 * a turn's candidates are the base shortlist minus superseded and core ids, and the judge's prompt is the
 * base's byte for byte except the two new fields (confidence, last confirmed). A missing core-served file is
 * no core ids, never an error. Fixture vault: fictional; HOME is a temp dir.
 */
import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readCoreServedIds, writeCoreServedIds } from '../../src/lib/core-served.js';
import { buildCorpusCached } from '../../src/lib/recall-corpus-cache.js';
import { docKey } from '../../src/lib/recall.js';
import { judgeShortlist, type Shortlist } from '../../src/lib/recall-judged.js';
import { pickPrompt, type JudgeCandidate } from '../../src/lib/recall-judge.js';
import { resetRecordsMemo, writeRecord } from '../../src/lib/records-store.js';

vi.mock('../../src/lib/embeddings/embedder.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/embeddings/embedder.js')>()),
  embeddingsAvailable: vi.fn(async () => false),
  embedQuery: vi.fn(async () => null),
  isEmbedModelDownloaded: vi.fn(() => false),
}));

const NOW = new Date('2026-12-14T10:00:00Z');
const Q = 'checkout webhook retries';

let dir: string;
let root: string;
let home: string;
let liveId: string;
let coreId: string;
const prevHome = process.env.HOME;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-fallback-inv-')));
  home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  process.env.HOME = home;
  resetRecordsMemo();
  root = join(dir, 'proj', '_dream_context');
  for (const d of ['knowledge', 'state', 'core']) mkdirSync(join(root, d), { recursive: true });
  markMemoryV2(root);
  const md = (rel: string, fm: string, body: string) => writeFileSync(join(root, rel), `---\n${fm}\n---\n${body}\n`);
  md('knowledge/checkout-flow.md', 'name: checkout-flow\ndescription: how the checkout pays', '## Flow\ncheckout flow payment provider webhook retries');
  md('state/fix-webhook-retries.md', 'id: task_W1\nname: Fix webhook retries\ndescription: retries double charge\nstatus: in_progress', '## Why\npayment webhook retries charge twice at checkout');
  md('state/webhook-retry-dashboard.md', 'id: task_W2\nname: Webhook retry dashboard\ndescription: show checkout retries\nstatus: in_progress', '## Why\ncheckout webhook retries are invisible');
  // Two live records with no event path: the vault has no scope, so every turn takes the fallback.
  liveId = writeRecord(root, { text: 'Checkout webhook retries limit: 5 attempts', kind: 'value', by: 'agent' }, { home, now: NOW }).id;
  coreId = writeRecord(root, { text: 'Checkout webhook signing secret rotates monthly', kind: 'fact', by: 'agent' }, { home, now: NOW }).id;
});
afterAll(() => {
  process.env.HOME = prevHome;
  rmSync(dir, { recursive: true, force: true });
});

const keyOfRecord = (id: string): string => {
  const d = buildCorpusCached(root).find((x) => x.slug === `record#${id}`);
  if (!d) throw new Error(`record ${id} is not in the corpus`);
  return docKey(d);
};

/** The judge's candidates as judgedRecall builds them; `fields: false` = the base (D15) candidate. */
function cands(sl: Shortlist, fields: boolean): JudgeCandidate[] {
  return sl.docs.map(([key, d]) => ({
    key, relPath: d.relPath, title: d.title, description: d.description, section: d.section,
    ...(fields && typeof d.confidence === 'number' ? { confidence: d.confidence } : {}),
    ...(fields && d.lastConfirmedAt ? { lastConfirmedAt: d.lastConfirmedAt } : {}),
  }));
}

describe('the fallback invariant', () => {
  it('the vault has no confident path, and both records are base candidates', async () => {
    const base = await judgeShortlist(Q, null, buildCorpusCached(root), root, { now: NOW });
    expect(base.keys).toEqual(expect.arrayContaining([keyOfRecord(liveId), keyOfRecord(coreId)]));
    const turn = await judgeShortlist(Q, null, buildCorpusCached(root), root, { now: NOW, turn: true });
    // No path found: the turn's list carries no scope at all, so its wire is the base list's.
    expect(turn.scope).toBeUndefined();
    expect(turn.keys).toEqual(base.keys);
    expect(turn.strong).toEqual(base.strong);
  });

  it('candidates = the base list minus the core ids, in base order', async () => {
    const corpus = buildCorpusCached(root);
    const base = await judgeShortlist(Q, null, corpus, root, { now: NOW });
    const turn = await judgeShortlist(Q, null, corpus, root, { now: NOW, turn: true, coreIds: new Set([coreId]) });
    const gone = keyOfRecord(coreId);
    expect(turn.keys).toEqual(base.keys.filter((k) => k !== gone));
    expect(turn.strong).toEqual(base.strong.filter((k) => k !== gone));
    expect(turn.docs.map(([k]) => k)).toEqual(turn.keys);
  });

  it('the judge prompt is the base prompt byte for byte except the two fields', async () => {
    const corpus = buildCorpusCached(root);
    const base = await judgeShortlist(Q, null, corpus, root, { now: NOW });
    const turn = await judgeShortlist(Q, null, corpus, root, { now: NOW, turn: true, coreIds: new Set([coreId]) });
    const gone = keyOfRecord(coreId);
    const baseMinus: Shortlist = { ...base, keys: base.keys.filter((k) => k !== gone), docs: base.docs.filter(([k]) => k !== gone) };
    const basePrompt = pickPrompt({ text: Q }, cands(baseMinus, false), () => null);
    const turnPrompt = pickPrompt({ text: Q }, cands(turn, true), () => null);
    expect(turnPrompt).not.toBe(basePrompt);
    expect(turnPrompt.replace(/^memory: [^\n]*\n/gm, '')).toBe(basePrompt);
    // Exactly one line per live record, none for a file.
    expect(turnPrompt.match(/^memory: /gm)).toHaveLength(1);
    expect(turnPrompt).toContain('memory: confidence 0.60, last confirmed 2026-12-14\n');
    const live = turn.docs.find(([k]) => k === keyOfRecord(liveId))![1];
    expect(live).toMatchObject({ confidence: 0.6, lastConfirmedAt: NOW.toISOString() });
    expect(turn.docs.filter(([, d]) => d.confidence !== undefined)).toHaveLength(1);
  });

  it('a missing core-served file is no core ids, never an error', async () => {
    expect(readCoreServedIds('no-such-session', home).size).toBe(0);
    expect(readCoreServedIds(undefined, home).size).toBe(0);
    const corpus = buildCorpusCached(root);
    const base = await judgeShortlist(Q, null, corpus, root, { now: NOW });
    const turn = await judgeShortlist(Q, null, corpus, root, { now: NOW, turn: true, coreIds: readCoreServedIds('no-such-session', home) });
    expect(turn.keys).toEqual(base.keys);
  });

  it('a written core-served file takes its records out of the turn', async () => {
    expect(writeCoreServedIds('sess-1', [coreId], home)).toBe(true);
    const ids = readCoreServedIds('sess-1', home);
    const turn = await judgeShortlist(Q, null, buildCorpusCached(root), root, { now: NOW, turn: true, coreIds: ids });
    expect(turn.keys).not.toContain(keyOfRecord(coreId));
    expect(turn.keys).toContain(keyOfRecord(liveId));
  });

  it('a last guided event alone never narrows the list', async () => {
    const corpus = buildCorpusCached(root);
    const base = await judgeShortlist(Q, null, corpus, root, { now: NOW });
    const turn = await judgeShortlist(Q, null, corpus, root, { now: NOW, turn: true, lastEvent: 'engineering/payments' });
    expect(turn.scope?.scoped ?? false).toBe(false);
    expect(turn.keys).toEqual(base.keys);
  });

  it('a superseded record never comes back as a candidate', async () => {
    const corpus0 = buildCorpusCached(root);
    const oldKey = keyOfRecord(liveId);
    const next = writeRecord(root, { text: 'Checkout webhook retries limit: 8 attempts', kind: 'value', by: 'agent', supersedes: liveId, because: 'the provider allows more' }, { home, now: new Date('2026-12-14T11:00:00Z') });
    expect(next.action).toBe('supersede');
    // A stale corpus that still holds the old record doc: the fold leaves it out of the turn anyway.
    const stale = await judgeShortlist(Q, null, corpus0, root, { now: NOW, turn: true });
    expect(stale.keys).not.toContain(oldKey);
    const fresh = await judgeShortlist(Q, null, buildCorpusCached(root), root, { now: NOW, turn: true });
    expect(fresh.keys).not.toContain(oldKey);
  });
});
