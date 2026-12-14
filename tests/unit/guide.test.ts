import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  it('engineering/release: always first, then severity, then type rule < decision < pattern < reference; patterns cut, references by file', () => {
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
    expect(text).toContain('[file:knowledge/patterns/engineering.md] pattern · project · engineering\n## Release\n\nCut from main only.');
    expect(text).not.toContain('Run them.');
    expect(text).toContain('[file:knowledge/deploy-notes.md] reference · project · engineering/release\nDeploy notes: read _dream_context/knowledge/deploy-notes.md');
    expect(text).not.toContain('Long reference body');
    expect(text).not.toContain(elsewhere.id);
    // The main pattern file's computed list comes last.
    expect(text.trimEnd().endsWith('Pattern files under engineering (knowledge/patterns/engineering.md):\n- knowledge/patterns/release-checklist.md')).toBe(true);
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
