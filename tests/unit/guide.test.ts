import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureMeFile, newEventId, newRuleId, personStoreRef, projectStoreRef, writeStore,
  type RuleEvent, type RuleRecord, type RuleScope,
} from '../../src/lib/rules-store.js';
import { bumpMemoryIndexKey, resetMemoryIndexMemo } from '../../src/lib/memory-index.js';
import { guideAnswer, guideJson, guideLines, type GuideAnswer } from '../../src/cli/commands/guide.js';

/**
 * `dreamcontext guide <path...>` (plan kural-yeri C7, decision 10; AC5 delivery half, AC6 order, AC8).
 * Fictional vault, people and ids only.
 */
let tmp: string;
let home: string;
let ctx: string;
let realHome: string | undefined;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-guide-'));
  home = join(tmp, 'home');
  ctx = join(tmp, 'orchard', '_dream_context');
  mkdirSync(join(ctx, 'core'), { recursive: true });
  mkdirSync(join(ctx, 'knowledge', 'patterns'), { recursive: true });
  mkdirSync(home, { recursive: true });
  realHome = process.env.HOME;
  process.env.HOME = home;
  delete process.env.DREAMCONTEXT_PERSON;
  resetMemoryIndexMemo();
});
afterEach(() => {
  delete process.env.DREAMCONTEXT_PERSON;
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  resetMemoryIndexMemo();
  rmSync(tmp, { recursive: true, force: true });
});

const T0 = '2026-12-01T09:00:00.000Z';

function rule(scope: RuleScope, headline: string, tags: Partial<RuleEvent>, opts: { person?: string; text?: string } = {}): RuleRecord {
  const create: RuleEvent = {
    eid: newEventId(), at: T0, op: 'create', by: 'owner', conversation: 'c1', status: 'active', headline, text: opts.text ?? headline,
    quotes: [{ text: headline.toLowerCase(), turn: `t-${headline.length}`, via: 'composer', occasion: 'o1' }], ...tags,
  };
  return { id: newRuleId(), scope, ...(opts.person ? { person: opts.person } : {}), created: { at: T0, by: 'owner', person: '' }, events: [create] } as RuleRecord;
}

function file(rel: string, text: string): void {
  mkdirSync(join(ctx, rel, '..'), { recursive: true });
  writeFileSync(join(ctx, rel), text);
}

function answer(paths: string[]): GuideAnswer {
  const a = guideAnswer(ctx, paths, { home, env: {} });
  if ('error' in a) throw new Error(a.error);
  return a;
}

describe('guide: the answer for a path (C7)', () => {
  it('engineering/release: always first, then severity, then type rule < decision < pattern < reference; short files whole, references by file', () => {
    const normal = rule('project', 'Write the changelog line', { paths: ['engineering/release'], severity: 'normal' });
    const critical = rule('project', 'Tests green before a push', { paths: ['engineering/release'], severity: 'critical' });
    const always = rule('project', 'Never force-push main', { paths: ['engineering/release'], always: true, severity: 'normal' });
    const elsewhere = rule('project', 'Use the design tokens', { paths: ['design/ui'] });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [normal, critical, always, elsewhere] });
    file('knowledge/patterns/engineering.md', '---\nname: Engineering\npaths: [engineering]\n---\n\nLead text.\n\n## Release\n\nCut from main only.\n\n## Tests\n\nRun them.\n');
    file('knowledge/patterns/release-checklist.md', '---\nname: Release checklist\npaths: [engineering/release]\n---\n\n## Steps\n\nBump, tag, push.\n');
    file('knowledge/deploy-notes.md', '---\nname: Deploy notes\npaths: [engineering/release]\n---\n\nLong reference body.\n');
    bumpMemoryIndexKey(ctx, home);

    const a = answer(['engineering/release']);
    expect(a.records.map((r) => r.id)).toEqual([
      always.id, critical.id, normal.id,
      'file:knowledge/patterns/engineering.md', 'file:knowledge/patterns/release-checklist.md',
      'file:knowledge/deploy-notes.md',
    ]);
    const text = guideLines(a).join('\n');
    expect(text).toContain(`[${critical.id}] rule · project · engineering/release\nTests green before a push`);
    // A root's main pattern file prints whole (guide-daraltma D2).
    expect(text).toContain('[file:knowledge/patterns/engineering.md] pattern · project · engineering\nLead text.\n\n## Release\n\nCut from main only.\n\n## Tests\n\nRun them.');
    // A rule-sized file prints whole whatever its type (guide-daraltma D1).
    expect(text).toContain('[file:knowledge/deploy-notes.md] reference · project · engineering/release\nLong reference body.');
    expect(text).not.toContain(elsewhere.id);
    // The pattern-file list is JSON only now (D12): each file is a record line already.
    expect(text).not.toContain('Pattern files under');
    expect(a.references).toEqual({ engineering: ['knowledge/patterns/release-checklist.md'] });
    // Deterministic, and --json carries the same records.
    expect(guideLines(answer(['engineering/release']))).toEqual(guideLines(a));
    const json = guideJson(a) as { records: Array<{ id: string; layer: string }> };
    expect(json.records.map((r) => r.id)).toEqual(a.records.map((r) => r.id));
    expect(json.records[0]!.layer).toBe('project');
  });

  it('a root covers its leaves; an unknown path is refused with no records', () => {
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [rule('project', 'Use the design tokens', { paths: ['design/ui'] })] });
    bumpMemoryIndexKey(ctx, home);
    expect(answer(['design']).records).toHaveLength(1);
    expect(answer(['design/video']).records).toHaveLength(0);
    const bad = guideAnswer(ctx, ['design/holograms'], { home, env: {} });
    expect('error' in bad && bad.error).toBe('Unknown event path: design/holograms');
  });

  it('AC8: an untagged rule and a rule on an unknown leaf are never in a guide answer', () => {
    const untagged = rule('project', 'Untagged rule stays', {});
    const unknown = rule('project', 'Rule on an unknown leaf', { paths: ['design/holograms'] });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [untagged, unknown] });
    bumpMemoryIndexKey(ctx, home);
    const a = answer(['design']);
    expect(a.records).toHaveLength(0);
    expect(guideLines(a)[0]).toMatch(/^No memory is tagged for design yet/);
  });

  it('a broken store is a note, never a throw', () => {
    writeFileSync(join(ctx, 'core', 'RULES.json'), '{ not json');
    bumpMemoryIndexKey(ctx, home);
    expect(() => guideAnswer(ctx, ['engineering'], { home, env: {} })).not.toThrow();
  });
});

describe('guide carries nothing of another person (AC5, delivery half)', () => {
  beforeEach(() => {
    mkdirSync(join(ctx, 'people'), { recursive: true });
    writeFileSync(join(ctx, 'people', 'people.json'), JSON.stringify({
      version: 1,
      people: {
        'ada-north': { name: 'Ada North', emails: ['ada@orchard.test'], role: 'owner' },
        'ben-south': { name: 'Ben South', emails: ['ben@orchard.test'] },
      },
    }));
    ensureMeFile(home, 'ada@orchard.test');
    const hers = rule('person', 'Ada wants dense tables', { paths: ['design/ui'], person: 'ada-north' }, { person: 'ada-north' });
    writeStore(personStoreRef(ctx, 'ada-north', home), { version: 1, rules: [hers] });
    bumpMemoryIndexKey(ctx, home);
  });

  it('her machine: guide design shows her rule in her layer', () => {
    process.env.DREAMCONTEXT_PERSON = 'ada-north';
    const text = guideLines(answer(['design'])).join('\n');
    expect(text).toMatch(/\] rule · person:ada-north · design\/ui\nAda wants dense tables/);
  });

  it('DREAMCONTEXT_PERSON set to the teammate: guide design has nothing of hers, and says the person layer is closed', () => {
    process.env.DREAMCONTEXT_PERSON = 'ben-south';
    resetMemoryIndexMemo();
    const a = answer(['design']);
    expect(a.records).toHaveLength(0);
    expect(guideLines(a).join('\n')).not.toContain('Ada wants dense tables');
    expect(a.notes.join('\n')).toContain('people/ada-north/rules.json');
  });
});

describe('guide: rules whole, longer files as one line, words narrow the longer files (plan guide-daraltma)', () => {
  const long = (heading: string, body: string): string => `## ${heading}\n\n${body}\n\n## Background\n\n${'Context sentence for the record. '.repeat(40)}`;

  function seed(): { push: RuleRecord; betaRule: RuleRecord } {
    const push = rule('project', 'Never push without his word', { paths: ['engineering/release'] });
    const betaRule = rule('project', 'Untried work ships to beta first', { paths: ['engineering/release'] });
    writeStore(projectStoreRef(ctx, home), { version: 1, rules: [push, betaRule] });
    file('knowledge/patterns/release-checklist.md', `---\nname: Release checklist\ndescription: >-\n  Publishing a release is an action an agent can take. The gates follow.\npaths: [engineering/release]\n---\n\n${long('Branch model: dev, beta, main', 'Beta carries untried work.')}\n`);
    file('knowledge/signing.md', `---\nname: Signing\ntype: decision\npaths: [engineering/release]\n---\n\n${long('Notarization', 'The app is notarized before upload.')}\n`);
    file('knowledge/patterns/freeze.md', '---\nname: Freeze\npaths: [engineering/release]\n---\n\nA passing artifact is frozen, then delivered.\n');
    bumpMemoryIndexKey(ctx, home);
    return { push, betaRule };
  }

  it('a long file is one line with its description\'s first sentence; a short one prints whole', () => {
    seed();
    const text = guideLines(answer(['engineering/release'])).join('\n');
    expect(text).toContain('Release checklist: Publishing a release is an action an agent can take. (read _dream_context/knowledge/patterns/release-checklist.md)');
    expect(text).not.toContain('Beta carries untried work.');
    expect(text).toContain('Signing: The app is notarized before upload. (read _dream_context/knowledge/signing.md)');
    expect(text).toContain('A passing artifact is frozen, then delivered.');
    expect(text.length).toBeLessThan(1_500);
  });

  it('words never filter a rule; a long file without them is left out and counted, a matching one names its sections', () => {
    const { push, betaRule } = seed();
    const a = guideAnswer(ctx, ['engineering/release', 'beta'], { home, env: {} });
    if ('error' in a) throw new Error(a.error);
    expect(a.words).toEqual(['beta']);
    const ids = a.records.map((r) => r.id);
    expect(ids).toContain(push.id);
    expect(ids).toContain(betaRule.id);
    expect(ids).toContain('file:knowledge/patterns/freeze.md');
    expect(ids).toContain('file:knowledge/patterns/release-checklist.md');
    expect(ids).not.toContain('file:knowledge/signing.md');
    expect(a.hiddenByQuery).toBe(1);
    const text = guideLines(a).join('\n');
    expect(text).toContain('sections: Branch model: dev, beta, main');
    expect(text).toContain('1 longer reference on engineering/release does not mention beta: dreamcontext guide engineering/release');
    const json = guideJson(a) as { query: string; hiddenByQuery: number; records: Array<{ id: string; form: string; summary: string | null; sections: string[] }> };
    expect(json.query).toBe('beta');
    expect(json.hiddenByQuery).toBe(1);
    const checklist = json.records.find((r) => r.id === 'file:knowledge/patterns/release-checklist.md')!;
    expect(checklist).toMatchObject({ form: 'pointer', summary: 'Publishing a release is an action an agent can take.', sections: ['Branch model: dev, beta, main'] });
    expect(json.records.find((r) => r.id === push.id)!.form).toBe('whole');
  });

  it('arguments: a slash path must be known, a bare root is a path, any other bare word is a query word', () => {
    seed();
    const typo = guideAnswer(ctx, ['engineering/relase'], { home, env: {} });
    expect('error' in typo && typo.error).toBe('Unknown event path: engineering/relase');
    const noPath = guideAnswer(ctx, ['beta'], { home, env: {} });
    expect('error' in noPath && noPath.error).toMatch(/^No event path given/);
    const rootWord = guideAnswer(ctx, ['engineering', 'beta'], { home, env: {} });
    if ('error' in rootWord) throw new Error(rootWord.error);
    expect(rootWord.paths).toEqual(['engineering']);
    expect(rootWord.words).toEqual(['beta']);
  });

  it('a root asked with no words names its leaves to narrow by', () => {
    seed();
    const text = guideLines(answer(['engineering'])).join('\n');
    expect(text).toMatch(/Narrow it: dreamcontext guide engineering\/<[^>]*release[^>]*> or dreamcontext guide engineering <words>/);
    expect(guideLines(answer(['engineering/release'])).join('\n')).not.toContain('Narrow it');
  });

  it('a cache an older build wrote is never served: the rebuilt file records carry their summary', () => {
    seed();
    answer(['engineering/release']);
    const cacheRoot = join(home, '.dreamcontext', 'recall-cache');
    const files = (readdirSync(cacheRoot, { recursive: true }) as string[]).filter((f) => /memory-index.*index-[0-9a-f]+\.json$/.test(f.replace(/\\/g, '/')));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const p = join(cacheRoot, f);
      const raw = JSON.parse(readFileSync(p, 'utf-8')) as { v: number; records: Array<Record<string, unknown>> };
      raw.v = 1;
      for (const r of raw.records) delete r.summary;
      writeFileSync(p, JSON.stringify(raw));
    }
    resetMemoryIndexMemo();
    const r = answer(['engineering/release']).records.find((x) => x.id === 'file:knowledge/patterns/release-checklist.md')!;
    expect(r.summary).toBe('Publishing a release is an action an agent can take.');
  });
});
