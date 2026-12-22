import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildCorpus, docKey, questionTermFreq } from '../../src/lib/recall.js';
import { judgeTurnLists } from '../../src/lib/recall-judged.js';
import * as v1 from '../../src/lib/memory-v1/recall-judged.js';
import { buildCorpus as buildCorpusV1 } from '../../src/lib/memory-v1/recall.js';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { crossVaultRecall, currentVaultTarget } from '../../src/lib/federation-recall.js';
import { selectPromptRecall } from '../../src/cli/commands/hook.js';
import {
  keywordBatchesOf, keywordFileText, keywordsPath, parseKeywordAnswer, readKeywords, KW_BODY_CHARS,
} from '../../src/lib/search-keywords.js';
import {
  curatedDocs, keywordsOfVault, pendingKeywordDocs, runWhenLinesWriter, searchLinesForContent, vaultIdOf, writeWhenLines,
} from '../../src/lib/when-lines.js';

// Bilingual search keywords: written once per file version at index time (the sleep writer), searched as
// the question field by every turn caller; the file's own text never changes and a message pays no call.

vi.mock('../../src/lib/embeddings/embedder.js', () => ({
  EMBED_MODEL: 'test-model',
  EMBED_DIMS: 4,
  embeddingsAvailable: vi.fn(async () => false),
  embedPassages: vi.fn(),
  embedQuery: vi.fn(async () => null),
  isEmbedModelDownloaded: vi.fn(() => false),
}));

let dir: string;
let root: string;
let home: string;
const write = (slug: string, body: string) =>
  writeFileSync(join(root, 'knowledge', `${slug}.md`), `---\nname: ${slug}\ndescription: about ${slug}\ntags: []\n---\n## Part\n${body}\n`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-kw-'));
  root = join(dir, 'proj', '_dream_context');
  home = join(dir, 'home');
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeMemoryV2Mark(root, { by: 'test' });
  write('continuous-app-update', 'The installed app polls the release feed every hour and swaps its bundle in place.');
  write('dashboard-theme', 'Dark mode tokens, contrast and the colour scale of the dashboard.');
  write('release-checklist', 'Steps before npm publish: tag, changelog, the registry check.');
  // Off by default since the 2026-12-21 stable cut: these tests run with them turned on.
  process.env.DREAMCONTEXT_RECALL_KEYWORDS = 'on';
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.DREAMCONTEXT_RECALL_KEYWORDS; });

/** A writer stub: answers the "needed when" prompt with a line, the keyword prompt with each file's keywords. */
function writerCall(kwOf: (path: string) => string) {
  return vi.fn(async (prompt: string) => {
    const files = [...prompt.matchAll(/<file id="(f\d+)" path="([^"]+)">/g)];
    const keywords = prompt.includes('search keywords in the OTHER language');
    return {
      ok: true,
      text: JSON.stringify(Object.fromEntries(files.map(([, id, path]) => [id, keywords ? kwOf(path!) : ['a line']]))),
      costUsd: 0.01,
    };
  });
}
const TR: Record<string, string> = {
  'knowledge/continuous-app-update.md': 'güncelleme uygulama sürüm yenileme ne sıklıkla kontrol',
  'knowledge/dashboard-theme.md': 'karanlık mod gece tema kontrast renk',
  'knowledge/release-checklist.md': 'yayın sürüm yayınlama adımlar',
};

describe('the keyword writer', () => {
  it('writes each curated file once per content, after the lines, and only an edited file again', async () => {
    const corpus = buildCorpus(root);
    const call = writerCall((p) => TR[p] ?? '');
    const r = await runWhenLinesWriter(root, { home, corpus, call });
    expect(r.keywordsWritten).toBe(curatedDocs(corpus).length);
    expect(call).toHaveBeenCalledTimes(2); // one lines batch, one keyword batch
    const id = vaultIdOf(root);
    expect(pendingKeywordDocs(corpus, readKeywords(id, home))).toEqual([]);
    expect(readKeywords(id, home).find((k) => k.docKey === 'knowledge/continuous-app-update')?.kw).toBe(TR['knowledge/continuous-app-update.md']);

    await runWhenLinesWriter(root, { home, corpus, call });
    expect(call).toHaveBeenCalledTimes(2);

    write('dashboard-theme', 'Dark mode tokens, now with a new scale.');
    const edited = buildCorpus(root);
    expect(pendingKeywordDocs(edited, readKeywords(id, home)).map(docKey)).toEqual(['knowledge/dashboard-theme']);
    const r2 = await runWhenLinesWriter(root, { home, corpus: edited, call });
    expect(r2.keywordsWritten).toBe(1);
    // The file itself is never touched.
    expect(readFileSync(join(root, 'knowledge', 'dashboard-theme.md'), 'utf-8')).toContain('now with a new scale');
  });

  it('a start with only keywords pending still starts the writer', async () => {
    const corpus = buildCorpus(root);
    await runWhenLinesWriter(root, { home, corpus, call: writerCall((p) => TR[p] ?? '') });
    // Drop the keyword store: the lines are all written, the keywords are not.
    rmSync(keywordsPath(vaultIdOf(root), home));
    const launched: string[][] = [];
    const w = await writeWhenLines(root, { home, corpus, launch: (a) => launched.push([...a]) });
    expect(w.started).toBe(true);
    expect(w.files).toBe(curatedDocs(corpus).length);
    expect(launched).toHaveLength(1);
  });

  it('stops at the daily ceiling without writing past it', async () => {
    const corpus = buildCorpus(root);
    const r = await runWhenLinesWriter(root, { home, corpus, call: writerCall(() => 'x'), maxUsdPerDay: 0.005 });
    expect(r.stopped).toBe('daily_cap');
    expect(r.keywordsWritten).toBe(0);
  });

  it('parses a string or a list per id; a missing id stays pending', () => {
    expect(parseKeywordAnswer({ f0: 'a  b\nc', f1: ['x', 'y', 3] }, 3)).toEqual(['a b c', 'x y', null]);
    expect(parseKeywordAnswer(null, 1)).toBeNull();
  });

  it('sends the title, the headings and the start of the body only', () => {
    const [doc] = buildCorpus(root).filter((d) => d.slug === 'release-checklist');
    const long = { ...doc!, body: `## One\n${'x'.repeat(KW_BODY_CHARS + 500)}\n## Two\nend` };
    const text = keywordFileText(long);
    expect(text).toContain('Headings: One | Two');
    expect(text.length).toBeLessThan(KW_BODY_CHARS + 200);
    expect(keywordBatchesOf([long, doc!]).flat()).toHaveLength(2);
  });
});

describe('a question-field word meets the Turkish endings of a query word', () => {
  const q = { tf: new Map([['guncellem', 1], ['mod', 2]]), len: 3 };
  it('matches a query word that starts with a long field word and adds at most 4 letters', () => {
    expect(questionTermFreq(q, 'guncellem')).toBe(1);
    expect(questionTermFreq(q, 'guncellemey')).toBe(1);
    expect(questionTermFreq(q, 'guncellemelerimiz')).toBe(0);
    // A short field word never matches by prefix (`mod` would meet `model`).
    expect(questionTermFreq(q, 'model')).toBe(0);
    expect(questionTermFreq(q, 'mod')).toBe(2);
  });
});

describe('the keyword field in a turn', () => {
  async function fill(): Promise<void> {
    await runWhenLinesWriter(root, { home, corpus: buildCorpus(root), call: writerCall((p) => TR[p] ?? '') });
  }
  const Q = 'ne kadar sürede bir bakıyor güncellemeye';

  it('a Turkish message finds an English file through its keywords (V2)', async () => {
    const before = await judgeTurnLists(Q, null, buildCorpus(root), root, { home });
    expect(before.lists.words).not.toContain('knowledge/continuous-app-update');
    await fill();
    const after = await judgeTurnLists(Q, null, buildCorpus(root), root, { home });
    expect(after.lists.words[0]).toBe('knowledge/continuous-app-update');
    // rankScore only: the raw score the hook gates on stays the file's own (0 here).
    expect(after.wordScores.get('knowledge/continuous-app-update')).toBe(0);
  });

  it('the same on a V1 brain', async () => {
    rmSync(join(root, 'core'), { recursive: true, force: true });
    mkdirSync(join(root, 'core'), { recursive: true });
    await fill();
    const after = await v1.judgeTurnLists(Q, null, buildCorpusV1(root), root, { home });
    expect(after.lists.words[0]).toBe('knowledge/continuous-app-update');
  });

  it('off by default: with no DREAMCONTEXT_RECALL_KEYWORDS the keywords are neither read nor written', async () => {
    await fill();
    delete process.env.DREAMCONTEXT_RECALL_KEYWORDS;
    expect(keywordsOfVault(root, home)).toBeNull();
    expect(keywordsOfVault(root, home, { DREAMCONTEXT_RECALL_KEYWORDS: 'on' })).not.toBeNull();
  });

  it('DREAMCONTEXT_RECALL_KEYWORDS=off turns them off; an edited file keeps its keywords until the writer redoes them', async () => {
    await fill();
    process.env.DREAMCONTEXT_RECALL_KEYWORDS = 'off';
    expect(keywordsOfVault(root, home)).toBeNull();
    expect((await judgeTurnLists(Q, null, buildCorpus(root), root, { home })).lists.words).not.toContain('knowledge/continuous-app-update');
    process.env.DREAMCONTEXT_RECALL_KEYWORDS = 'on';
    write('continuous-app-update', 'Rewritten: the bundle swap now happens at launch.');
    const edited = buildCorpus(root);
    expect((await judgeTurnLists(Q, null, edited, root, { home })).lists.words[0]).toBe('knowledge/continuous-app-update');
    expect(pendingKeywordDocs(edited, readKeywords(vaultIdOf(root), home)).map(docKey)).toEqual(['knowledge/continuous-app-update']);
  });

  it('a line appended past what the model read does not redo the keywords', async () => {
    await fill();
    const long = `${'A paragraph about the release feed. '.repeat(120)}`;
    write('release-checklist', long);
    await fill();
    const before = readKeywords(vaultIdOf(root), home).length;
    write('release-checklist', `${long}\n- 2026-12-20 a log line at the end`);
    expect(pendingKeywordDocs(buildCorpus(root), readKeywords(vaultIdOf(root), home))).toEqual([]);
    expect(readKeywords(vaultIdOf(root), home)).toHaveLength(before);
  });

  it('the federated recall (plain `memory recall` with a peer connected) and the hook\'s model-free side read them too', async () => {
    await fill();
    const { target } = currentVaultTarget(join(dir, 'proj'), home);
    const fed = crossVaultRecall(Q, { vaults: [target], home, topK: 5 });
    expect(fed.hits.map((h) => h.doc.slug)).toContain('continuous-app-update');
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const raw = await selectPromptRecall(Q, root, 'raw');
      expect(raw.hits.map((h) => h.doc.slug)).toContain('continuous-app-update');
    } finally { process.env.HOME = prevHome; }
  });

  it('with the question field on, the hook\'s lookup carries the lines and the keywords together', async () => {
    await fill();
    const doc = buildCorpus(root).find((d) => d.slug === 'dashboard-theme')!;
    expect(searchLinesForContent(root, home)(doc)).toEqual(['a line', TR['knowledge/dashboard-theme.md']]);
  });
});
