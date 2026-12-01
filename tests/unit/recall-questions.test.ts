import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bm25Search, docKey, questionField, tokenize, type CorpusDoc } from '../../src/lib/recall.js';
import { docHash, vaultIdOf, whenLinesForContent, whenLinesPath } from '../../src/lib/when-lines.js';
import { RECALL_QUESTIONS_DEFAULT, recallQuestionsOn, recallQuestionsWeight } from '../../src/cli/commands/sleep.js';

// The question field (doc2query): each file's "needed when" lines are searched as a field of their own,
// feeding rankScore only; the raw `.score` the hook gates on never moves, and with no field nothing changes.

function mkDoc(slug: string, body: string, title = slug): CorpusDoc {
  const tokens = tokenize(`${title} ${body}`);
  const termFreq = new Map<string, number>();
  for (const t of tokens) termFreq.set(t, (termFreq.get(t) ?? 0) + 1);
  return {
    type: 'knowledge', path: `/x/knowledge/${slug}.md`, relPath: `knowledge/${slug}.md`, slug, title,
    description: '', tags: [], body, tokens, tokenSet: new Set(tokens), termFreq, fieldFreq: new Map(termFreq),
    fieldLen: tokens.length, links: [], identityTokens: tokenize(`${slug} ${title}`),
  };
}

const NOW = new Date('2026-11-27T00:00:00Z');
const corpus = [
  mkDoc('billing-webhooks', 'Stripe webhook retries and idempotency keys for the payment events.'),
  mkDoc('dashboard-theme', 'Dark mode tokens, contrast and the colour scale of the dashboard.'),
  mkDoc('release-checklist', 'Steps before npm publish: tag, changelog, the registry check.'),
];
const questions: Record<string, string[]> = {
  'knowledge/dashboard-theme': ['Gece modunda yazılar okunmuyor, kontrast nasıl düzelir?'],
  'knowledge/release-checklist': ['Yeni sürümü nasıl yayınlarım, npm adımları neler?'],
};
const field = (w = 1) => questionField((d) => questions[docKey(d)] ?? null, w);

describe('bm25Search question field', () => {
  it('changes nothing when absent or weighted 0', () => {
    const q = 'webhook retries payment';
    const base = bm25Search(q, corpus, 10, { now: NOW });
    const zero = bm25Search(q, corpus, 10, { now: NOW, questions: field(0) });
    expect(zero.map((h) => [h.doc.slug, h.score, h.rankScore])).toEqual(base.map((h) => [h.doc.slug, h.score, h.rankScore]));
  });

  it('finds a file whose own words miss the question, with raw score 0', () => {
    const q = 'gece modunda kontrast';
    expect(bm25Search(q, corpus, 10, { now: NOW }).map((h) => h.doc.slug)).not.toContain('dashboard-theme');
    const hits = bm25Search(q, corpus, 10, { now: NOW, questions: field() });
    const hit = hits.find((h) => h.doc.slug === 'dashboard-theme');
    expect(hit).toBeDefined();
    expect(hit!.score).toBe(0);
    expect(hit!.rankScore).toBeGreaterThan(0);
  });

  it('never moves the raw score of a body match, only its rank', () => {
    const q = 'npm publish yayınlarım';
    const base = bm25Search(q, corpus, 10, { now: NOW }).find((h) => h.doc.slug === 'release-checklist')!;
    const withQ = bm25Search(q, corpus, 10, { now: NOW, questions: field() }).find((h) => h.doc.slug === 'release-checklist')!;
    expect(withQ.score).toBe(base.score);
    expect(withQ.rankScore).toBeGreaterThan(base.rankScore);
  });

  it('scales with its weight', () => {
    const q = 'gece modunda kontrast';
    const r = (w: number) => bm25Search(q, corpus, 10, { now: NOW, questions: field(w) }).find((h) => h.doc.slug === 'dashboard-theme')!.rankScore;
    expect(r(2)).toBeCloseTo(2 * r(1), 6);
  });
});

describe('whenLinesForContent', () => {
  let home: string;
  afterEach(() => { if (home) rmSync(home, { recursive: true, force: true }); });

  it('serves lines only for the version they were written for', () => {
    home = mkdtempSync(join(tmpdir(), 'dc-recall-q-'));
    const root = join(home, 'vault', '_dream_context');
    mkdirSync(root, { recursive: true });
    const doc = mkDoc('dashboard-theme', 'Dark mode tokens.');
    const edited = mkDoc('dashboard-theme', 'Dark mode tokens, now with a new scale.');
    const path = whenLinesPath(vaultIdOf(root), home);
    mkdirSync(join(home, '.dreamcontext', 'when-lines'), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ docKey: docKey(doc), hash: docHash(doc), lines: ['Kontrast nasıl düzelir?'], at: '2026-11-20T00:00:00Z' })}\n{torn`);
    const of = whenLinesForContent(root, home);
    expect(of(doc)).toEqual(['Kontrast nasıl düzelir?']);
    expect(of(edited)).toBeNull();
  });

  it('is null for every doc when the vault has no store', () => {
    home = mkdtempSync(join(tmpdir(), 'dc-recall-q-'));
    expect(whenLinesForContent(join(home, 'none', '_dream_context'), home)(corpus[0]!)).toBeNull();
  });
});

describe('recallQuestionsOn', () => {
  let dir: string;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it('is off by default, follows the vault state, and the env wins', () => {
    dir = mkdtempSync(join(tmpdir(), 'dc-recall-q-'));
    const root = join(dir, '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    expect(RECALL_QUESTIONS_DEFAULT).toBe(false);
    expect(recallQuestionsOn(root, {})).toBe(false);
    writeFileSync(join(root, 'state', '.sleep.json'), JSON.stringify({ recall_questions: true }));
    expect(recallQuestionsOn(root, {})).toBe(true);
    expect(recallQuestionsOn(root, { DREAMCONTEXT_RECALL_QUESTIONS: '0' })).toBe(false);
    expect(recallQuestionsOn(join(dir, 'other'), { DREAMCONTEXT_RECALL_QUESTIONS: '1' })).toBe(true);
  });

  it('reads the weight from the env only when it is a sane number', () => {
    expect(recallQuestionsWeight({}, 1)).toBe(1);
    expect(recallQuestionsWeight({ DREAMCONTEXT_RECALL_QUESTIONS_WEIGHT: '0.5' }, 1)).toBe(0.5);
    expect(recallQuestionsWeight({ DREAMCONTEXT_RECALL_QUESTIONS_WEIGHT: 'x' }, 1)).toBe(1);
    expect(recallQuestionsWeight({ DREAMCONTEXT_RECALL_QUESTIONS_WEIGHT: '50' }, 1)).toBe(1);
  });
});
