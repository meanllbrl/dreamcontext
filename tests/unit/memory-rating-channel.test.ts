/**
 * Plan puan-hafiza D5, C4, C5 (G1, G3): his ratings are `example` records of the new memory, on the
 * paths of the rule they are linked to only, never carrying his raw note, each seen only by its
 * audience. V1's index is unchanged.
 *
 * Fictional project and agents only ("Orchard", "scout", "heron").
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgent } from '../../src/lib/agents/store.js';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { learn } from '../../src/cli/commands/learn.js';
import { buildMemoryIndex, eventCounts, recordsForPaths, resetMemoryIndexMemo } from '../../src/lib/memory-index.js';
import { ratingRecordId, ratingRecords, SUPER_RATING_SOURCE } from '../../src/lib/memory-rating-channel.js';
import { forSessionMember } from '../../src/lib/memory-detectors.js';
import { runMemoryIndex } from '../../src/cli/commands/memory.js';
import { projectScorecardPath, readCardNoWrite } from '../../src/lib/agents/scorecard-peek.js';
import { MEMORY_TYPES, awaitsTagging, typeRank } from '../../src/lib/memory-record.js';
import { migrateVault } from '../../src/cli/commands/memory-tag.js';
import { emptyCard, type Lesson, type MemberCard, type Rating } from '../../src/lib/agents/scorecard.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const SENTINEL = 'ZEBRA-OWNER-NOTE-4402';

let tmp: string;
let home: string;
let project: string;
let root: string;
let ruleId: string;

function rating(over: Partial<Rating> = {}): Rating {
  return {
    stars: 1, firstAt: '2026-12-01T10:00:00.000Z', at: '2026-12-01T10:00:00.000Z', by: 'owner', title: 'Price page copy',
    runAt: '2026-12-01T09:00:00.000Z', status: 'ok', project: { key: '0123456789abcdef', vault: 'orchard', name: 'Orchard' }, ...over,
  };
}
const lesson = (run: string, over: Partial<Lesson> = {}): Lesson => ({ id: 'le_00000001', text: 'Keep the body to two lines.', run, noteFold: 'n', at: '2026-12-01T10:00:05.000Z', status: 'active', ...over });
const card = (ratings: Record<string, Rating>, lessons: Lesson[] = []): MemberCard => ({ ...emptyCard(), ratings, lessons });

function writeCards(members: Record<string, MemberCard>): void {
  const f = projectScorecardPath(project, home);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, JSON.stringify({ v: 1, members }));
  resetMemoryIndexMemo();
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dc-rating-channel-')));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(home, { recursive: true });
  createAgent(root, { slug: 'scout', title: 'Scout', prompt: 'You are Scout. You write pricing copy.' }, { approve: { now: NOW, home } });
  createAgent(root, { slug: 'heron', title: 'Heron', prompt: 'You are Heron. You read the data.' }, { approve: { now: NOW, home } });
  writeMemoryV2Mark(root, { by: 'test' });
  const q = 'always measure against an absolute target';
  const r = learn('Measure against an absolute target', { scope: 'project', quote: [q], paths: ['engineering/test'] },
    { contextRoot: root, home, env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's0' }, now: NOW, gitEmail: 'robin@orchard.test',
      turns: [{ at: NOW.toISOString(), turn: 't0', vault: project, surface: 'super', via: 'composer', keys: ['s0'], session: 's0', own: q }] });
  expect(r.code, r.lines.join('\n')).toBe(0);
  ruleId = r.id!;
  resetMemoryIndexMemo();
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); resetMemoryIndexMemo(); });

describe('the example record (D5, C4)', () => {
  it('MEMORY_TYPES knows example, ranked after pattern and before reference', () => {
    expect(MEMORY_TYPES).toContain('example');
    expect(typeRank('pattern')).toBeLessThan(typeRank('example'));
    expect(typeRank('example')).toBeLessThan(typeRank('reference'));
  });

  it('one record per rating: verdict, lesson, broken rule, reading; never his raw note (G1)', () => {
    writeCards({
      scout: card({ 'price::1': rating({ note: `Too wordy ${SENTINEL}`, noteFold: 'n' }) }, [lesson('price::1')]),
      super: card({
        'chat:s9#1': rating({ stars: 2, note: `${SENTINEL} again`, noteFold: 'w', incident: { text: 'Said done on bad values.', by: 'super', byName: 'Super', at: '2026-12-01T10:00:00.000Z' } }),
      }, [lesson('chat:s9#1', { status: 'held', flags: [`dup:${ruleId}`], text: 'Question bad values yourself.' })]),
      heron: card({ 'read::1': rating({ stars: 5, note: `${SENTINEL} lovely`, noteFold: 'l' }) }),
    });
    const recs = ratingRecords(root, { gate: null, home, rulePaths: new Map([[ruleId, ['engineering/test']]]) });
    expect(recs).toHaveLength(3);
    for (const r of recs) {
      expect(r.type).toBe('example');
      expect(JSON.stringify(r)).not.toContain(SENTINEL);
    }
    const sup = recs.find((r) => r.source.file === SUPER_RATING_SOURCE)!;
    expect(sup.id).toBe(ratingRecordId('super', 'chat:s9#1'));
    expect(sup.scope).toBe('project');
    expect(sup.paths).toEqual(['engineering/test']);
    expect(sup.links).toEqual([{ kind: 'same', id: ruleId }]);
    expect(sup.text).toContain(`Broke rule ${ruleId}: Question bad values yourself.`);
    expect(sup.text).toContain('the recording agent\'s reading, not his words): Said done on bad values.');
    const scout = recs.find((r) => r.source.file === 'member:scout')!;
    expect(scout.scope).toBe('member');
    expect(scout.paths).toEqual([]);
    expect(scout.eventLoaded).toBe(false);
    expect(scout.text).toContain('Lesson: Keep the body to two lines.');
    expect(recs.find((r) => r.source.file === 'member:heron')!.text).toMatch(/^right \(liked, 5★\)/);
  });

  it('a chat rating\'s title (his message) never shows; a note\'s short reading does (rule v3s7civbqy)', () => {
    writeCards({
      super: card({ 'chat:s9#1': rating({ title: `${SENTINEL} these values look bad`, subject: 'chat', note: `${SENTINEL} bad`, noteFold: 'b',
        gist: { text: 'Question weak values before calling a measurement done.', noteFold: 'b', at: '2026-12-01T10:01:00.000Z' } }) }),
      scout: card({ 'price::1': rating({ note: `${SENTINEL} wordy`, noteFold: 'w', gist: { text: 'Shorter copy was wanted.', noteFold: 'old', at: '2026-12-01T10:01:00.000Z' } }) }),
    });
    const recs = ratingRecords(root, { gate: null, home });
    for (const r of recs) expect(JSON.stringify(r)).not.toContain(SENTINEL);
    const sup = recs.find((r) => r.source.file === SUPER_RATING_SOURCE)!;
    expect(sup.title).toContain('a chat with him');
    expect(sup.text).toContain('What he said, in short: Question weak values before calling a measurement done.');
    // A gist written for older words is stale: not shown.
    const scout = recs.find((r) => r.source.file === 'member:scout')!;
    expect(scout.title).toContain('Price page copy');
    expect(scout.text).not.toContain('Shorter copy');
  });

  it('the Super\'s records are the person layer when a person passes the gate', () => {
    writeCards({ super: card({ 'chat:s#1': rating({ note: 'x', noteFold: 'x' }) }) });
    expect(ratingRecords(root, { gate: 'robin', home })[0]!.scope).toBe('person:robin');
  });

  it('no card, a damaged card, a linked card: no records, nothing written', () => {
    expect(ratingRecords(root, { gate: null, home })).toEqual([]);
    const f = projectScorecardPath(project, home);
    mkdirSync(join(f, '..'), { recursive: true });
    writeFileSync(f, '{ not json');
    expect(ratingRecords(root, { gate: null, home })).toEqual([]);
    rmSync(f);
    const elsewhere = join(tmp, 'elsewhere.json');
    writeFileSync(elsewhere, JSON.stringify({ v: 1, members: { scout: card({ 'p::1': rating() }) } }));
    symlinkSync(elsewhere, f);
    expect(readCardNoWrite(project, home)).toBeNull();
  });
});

describe('the index and its audience (C5, G3)', () => {
  beforeEach(() => {
    writeCards({
      scout: card({ 'price::1': rating({ note: `Too wordy ${SENTINEL}`, noteFold: 'n' }) }, [lesson('price::1', { status: 'held', flags: [`dup:${ruleId}`] })]),
      heron: card({ 'read::1': rating({ note: 'y', noteFold: 'y' }) }, [lesson('read::1', { status: 'held', flags: [`dup:${ruleId}`] })]),
      super: card({ 'chat:s9#1': rating({ note: 'z', noteFold: 'z' }) }, [lesson('chat:s9#1', { status: 'held', flags: [`dup:${ruleId}`] })]),
    });
  });

  it('V2 indexes every rating; the owner\'s shell lists them all with --type example', () => {
    const r = runMemoryIndex(root, { type: 'example', home, gate: null, env: {} });
    if ('error' in r) throw new Error(r.error);
    expect(r.records.map((x) => x.source.file).sort()).toEqual(['member:heron', 'member:scout', SUPER_RATING_SOURCE]);
    expect(JSON.stringify(r.records)).not.toContain(SENTINEL);
  });

  it('a member session sees only its own ratings: on guide\'s paths and in memory index', () => {
    const onPath = recordsForPaths(root, ['engineering/test'], { gate: null, home }).filter((x) => x.type === 'example');
    expect(onPath).toHaveLength(3);
    expect(forSessionMember(onPath, 'scout').map((x) => x.source.file)).toEqual(['member:scout']);
    // The Super and a plain chat (no member) keep the Super's; members' records drop as before.
    expect(forSessionMember(onPath, null).map((x) => x.source.file)).toEqual([SUPER_RATING_SOURCE]);
    const r = runMemoryIndex(root, { type: 'example', home, gate: null, env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'm1', DREAMCONTEXT_AGENT_CHAT: 'scout' } });
    if ('error' in r) throw new Error(r.error);
    expect(r.records.map((x) => x.source.file)).toEqual(['member:scout']);
  });

  it('a rating written later is in the next answer (the scorecard is in the cache signature)', () => {
    expect(recordsForPaths(root, ['engineering/test'], { gate: null, home }).filter((x) => x.type === 'example')).toHaveLength(3);
    const f = projectScorecardPath(project, home);
    writeFileSync(f, JSON.stringify({ v: 1, members: {} }));
    expect(recordsForPaths(root, ['engineering/test'], { gate: null, home }).filter((x) => x.type === 'example')).toHaveLength(0);
  });

  it('V1 indexes no rating', () => {
    rmSync(join(root, 'core', 'memory.json'), { force: true });
    resetMemoryIndexMemo();
    expect(buildMemoryIndex(root, { gate: null, home }).records.some((x) => (x.type as string) === 'example')).toBe(false);
  });
});

describe('review r1: a rating is never a tagging job; a hidden item shows nothing', () => {
  it('no path on purpose: not untagged in the Events count, memory index --untagged or the tagging pass', () => {
    writeCards({
      scout: card({ 'price::1': rating({ note: 'Too wordy', noteFold: 'n' }) }),
      super: card({ 'chat:s9#1': rating({ note: 'z', noteFold: 'z' }) }),
    });
    const { records } = buildMemoryIndex(root, { gate: null, home });
    const ex = records.filter((r) => r.type === 'example');
    expect(ex).toHaveLength(2);
    expect(ex.every((r) => r.paths.length === 0 && !awaitsTagging(r))).toBe(true);
    const before = eventCounts(records.filter((r) => r.type !== 'example')).untagged;
    expect(eventCounts(records).untagged).toBe(before);
    const listed = runMemoryIndex(root, { untagged: true, home, gate: null, env: {} });
    if ('error' in listed) throw new Error(listed.error);
    expect(listed.records.some((r) => r.type === 'example')).toBe(false);
    const plan = migrateVault(root, { home, now: NOW, dedupe: false, move: false, files: false, dryRun: true });
    const touched = JSON.stringify(plan);
    for (const r of ex) expect(touched).not.toContain(r.id);
  });

  it('a hidden item (a lesson held by a rule it contradicts) gives no reading and no link', () => {
    writeCards({ scout: card({ 'price::1': rating({ note: 'x', noteFold: 'n', incident: { text: 'READING-7731', by: 'super', at: '2026-12-01T10:00:00.000Z' } as never }) },
      [lesson('price::1', { status: 'held', flags: [`rule:${ruleId}`] })]) });
    const rec = ratingRecords(root, { gate: null, home, rulePaths: new Map([[ruleId, ['engineering/test']]]) })[0]!;
    expect(rec.text).not.toContain('READING-7731');
    expect(rec.links).toEqual([]);
    expect(rec.paths).toEqual([]);
  });
});
