/**
 * Sleep's tagging pass (plan kural-yeri C10, C12, decisions 7, 15-17; AC9, AC10, AC11 store shapes):
 * `memory tag`, `memory dedupe`, `memory undo`, `memory migrate`, the run log, the soul update notice,
 * the morning report lines, the keyword classifier, the primal patterns and the trial script.
 * Fictional vaults, slugs and ids; a fake HOME per test.
 */
import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  UPDATE_NOTICE_CLOSE, UPDATE_NOTICE_LINE, UPDATE_NOTICE_OPEN, classifyPaths, dedupeBullet, ensurePreMigrate, ensureUpdateNotice, fileTagsOf,
  memoryTaggingBrief, migrateVault, preMigratePath, readRunLog, runChanges, runReportLines, setHeaderKeys, tagRecord, undoRun,
} from '../../src/cli/commands/memory-tag.js';
import { buildMemoryIndex, resetMemoryIndexMemo } from '../../src/lib/memory-index.js';
import { mergeMemoryTags, readMemoryTags, readMemoryTagsRaw, writeMemoryTag } from '../../src/lib/memory-tags.js';
import { bulletId, splitBullets } from '../../src/lib/memory-record.js';
import { personGate } from '../../src/lib/person-gate.js';
import { PRIMAL_PATTERN_RELS, writePrimalPatterns } from '../../src/lib/primal-patterns/index.js';
import {
  deriveRule, editRule, eventsOf, parseStore, personalStoreRef, personStoreRef, projectStoreRef, readStore, undoMove, withStore,
} from '../../src/lib/rules-store.js';

const OWNER = 'fixture-owner';
const MATE = 'fixture-mate';

const SOUL = `---
name: soul
---

## Project Identity

- **Lantern** is a fictional note app with a persistent brain that remembers what was built.

## Core Principles

- **Never push on Friday**: releases wait until Monday.
- Keep the screens calm and readable for every user.
`;

const MEMORY = `## Technical Decisions

- **Reports lead with the number** (2026-01-02)
- **Run the checks before a push**
`;

const OWNER_FILE = `---
name: ${OWNER}
type: person
---

## Preferences

- **Talk to me in short lines** when you report.
`;

function rule(id: string, headline: string, opts: { person?: string; quote?: string; paths?: string[] } = {}): Record<string, unknown> {
  return {
    id, scope: 'project',
    created: { at: '2026-01-01T00:00:00.000Z', by: 'owner', person: opts.person ?? '' },
    events: [{
      eid: `${id}zz`, at: '2026-01-01T00:00:00.000Z', op: 'create', by: 'owner', conversation: '', status: 'active',
      headline, text: headline,
      ...(opts.quote ? { quotes: [{ text: opts.quote, turn: '', via: 'chat', occasion: '' }] } : {}),
      ...(opts.paths ? { paths: opts.paths } : {}),
    }],
  };
}

const RULES = {
  version: 1,
  rules: [
    rule('aaaaaaaaaa', 'Run the checks before a push'),
    rule('bbbbbbbbbb', 'Answer him with the result first', { person: OWNER, quote: 'sonucu önce söyle' }),
    rule('cccccccccc', 'Use token colors on every screen'),
  ],
};

const ME_RULES = {
  version: 1,
  rules: [{
    id: 'mmmmmmmmmm', scope: 'me',
    created: { at: '2026-01-01T00:00:00.000Z', by: 'owner', person: '' },
    events: [{ eid: 'mmmmmmmmmmzz', at: '2026-01-01T00:00:00.000Z', op: 'create', by: 'owner', conversation: '', status: 'active', headline: 'Speak Turkish with him', text: 'Speak Turkish with him' }],
  }],
};

interface Vault { project: string; root: string }

let tmp: string;
let home: string;
const prevPerson = process.env.DREAMCONTEXT_PERSON;

function makeVault(name: string, opts: { mate?: boolean } = {}): Vault {
  const project = join(tmp, name);
  const root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  markMemoryV2(root);
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  mkdirSync(join(root, 'people'), { recursive: true });
  writeFileSync(join(root, 'core', '0.soul.md'), SOUL);
  writeFileSync(join(root, 'core', '2.memory.md'), MEMORY);
  writeFileSync(join(root, 'core', 'RULES.json'), `${JSON.stringify(RULES, null, 2)}\n`);
  writeFileSync(join(root, 'knowledge', 'release-notes.md'), 'Release notes: how we deploy and publish.\n');
  writeFileSync(join(root, 'knowledge', 'misc.md'), 'Lorem ipsum dolor amet.\n');
  const people: Record<string, unknown> = { [OWNER]: { name: 'Fixture Owner', emails: ['owner@example.test'], role: 'owner' } };
  if (opts.mate) people[MATE] = { name: 'Fixture Mate', emails: ['mate@example.test'] };
  writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({ version: 1, people }, null, 2));
  writeFileSync(join(root, 'people', `${OWNER}.md`), OWNER_FILE);
  return { project, root };
}

function asPerson(slug: string, email: string): void {
  process.env.DREAMCONTEXT_PERSON = slug;
  mkdirSync(join(home, '.dreamcontext', 'me'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'me', 'me.json'), JSON.stringify({ emails: [email] }));
}

function snapshotTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(relative(dir, p), readFileSync(p, 'utf-8'));
    }
  };
  walk(dir);
  return out;
}

const read = (p: string): string => readFileSync(p, 'utf-8');
const withoutNotice = (s: string): string => s.replace(`${UPDATE_NOTICE_OPEN}\n${UPDATE_NOTICE_LINE}\n${UPDATE_NOTICE_CLOSE}\n`, '');
const runEvents = (file: string, run: string): number => parseStore(read(file)).rules.flatMap((r) => eventsOf(r)).filter((e) => e.run === run).length;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'memory-tag-'));
  home = join(tmp, 'home');
  mkdirSync(home, { recursive: true });
  asPerson(OWNER, 'owner@example.test');
  writeFileSync(join(home, '.dreamcontext', 'me', 'rules.json'), `${JSON.stringify(ME_RULES, null, 2)}\n`);
  resetMemoryIndexMemo();
});

afterEach(() => {
  if (prevPerson === undefined) delete process.env.DREAMCONTEXT_PERSON;
  else process.env.DREAMCONTEXT_PERSON = prevPerson;
  rmSync(tmp, { recursive: true, force: true });
});

// ─── classifier ─────────────────────────────────────────────────────────────

describe('classifyPaths', () => {
  it('maps the detector vocabulary to leaves', () => {
    expect(classifyPaths('Never push on Friday: releases wait', '')).toContain('engineering/release');
    expect(classifyPaths('Use token colors on every screen', '')).toContain('design/ui');
    expect(classifyPaths('Post the summary in Slack', '')).toContain('communication/team');
    expect(classifyPaths('Write the weekly report', '')).toContain('presentation/report');
    expect(classifyPaths('Run vitest before you call it done', '')).toContain('engineering/test');
    expect(classifyPaths('Ödeme sayfasında fiyat göster', '')).toContain('engineering/payments');
  });

  it('returns nothing for words no leaf uses, and is pure', () => {
    expect(classifyPaths('Lorem ipsum dolor amet', 'misc')).toEqual([]);
    expect(classifyPaths('deploy', '')).toEqual(classifyPaths('deploy', ''));
  });

  it('never matches a short word inside another (false, fallback)', () => {
    expect(classifyPaths('false fallback', '')).toEqual([]);
  });
});

// ─── frontmatter header ─────────────────────────────────────────────────────

describe('setHeaderKeys', () => {
  it('sets paths and keeps every other header line and the body byte for byte', () => {
    const text = '---\nname: x\ntags:\n  - a\n---\n\nBody **here**\n';
    const next = setHeaderKeys(text, { paths: ['design/ui'] });
    expect(next).toBe('---\nname: x\ntags:\n  - a\npaths: ["design/ui"]\n---\n\nBody **here**\n');
    expect(fileTagsOf(next).paths).toEqual(['design/ui']);
    expect(setHeaderKeys(next, { paths: undefined })).toBe(text);
  });

  it('replaces a block list and adds a header to a file without one', () => {
    expect(setHeaderKeys('---\npaths:\n  - design\nname: y\n---\nb\n', { paths: ['engineering/code'] }))
      .toBe('---\nname: y\npaths: ["engineering/code"]\n---\nb\n');
    expect(setHeaderKeys('plain\n', { paths: ['writing/docs'] })).toBe('---\npaths: ["writing/docs"]\n---\nplain\n');
  });
});

// ─── memory tag ─────────────────────────────────────────────────────────────

describe('memory tag', () => {
  it('tags a bullet in the sidecar, a file in its frontmatter, and refuses a rule id and an unknown path', () => {
    const v = makeVault('v');
    const gate = personGate(v.root, home);
    const { records } = buildMemoryIndex(v.root, { gate, home });
    const friday = records.find((r) => r.title === 'Never push on Friday')!;
    const t = tagRecord(v.root, friday.id, { paths: ['engineering/release'], run: 'sleep-t1', home });
    expect(t.code).toBe(0);
    expect(readMemoryTags(v.root, gate).get(friday.id)?.paths).toEqual(['engineering/release']);
    expect(readRunLog(v.root, 'sleep-t1', home)!.entries.map((e) => e.id)).toContain(friday.id);

    expect(tagRecord(v.root, 'file:knowledge/release-notes.md', { paths: ['engineering/release'], run: 'sleep-t1', home }).code).toBe(0);
    expect(fileTagsOf(read(join(v.root, 'knowledge', 'release-notes.md'))).paths).toEqual(['engineering/release']);

    const r = tagRecord(v.root, 'aaaaaaaaaa', { paths: ['engineering/release'], home });
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toContain('learn edit aaaaaaaaaa --paths');
    const u = tagRecord(v.root, friday.id, { paths: ['design/nope'], home });
    expect(u.code).toBe(1);
    expect(u.lines.join('\n')).toContain('engineering/');
  });

  it('a curator rewrite carries a tagged bullet: the worker\'s lines clear the orphan (plan hafiza-uyum-goc criterion 4)', async () => {
    const { checkMemoryIndex } = await import('../../src/cli/commands/doctor.js');
    const orphans = (): boolean => checkMemoryIndex(v.root, home).some((r) => r.code === 'doctor/memory-orphan-tags');
    const v = makeVault('v');
    const gate = personGate(v.root, home);
    const old = buildMemoryIndex(v.root, { gate, home }).records.find((r) => r.title === 'Reports lead with the number')!;
    expect(tagRecord(v.root, old.id, { paths: ['communication/owner'], run: 'sleep-c4', home }).code).toBe(0);
    // Before the edit: read the old bullet's event paths.
    const paths = readMemoryTags(v.root, gate).get(old.id)!.paths!;
    // The curator compresses the bullet: its id changes, its tag now names no bullet.
    const mem = join(v.root, 'core', '2.memory.md');
    writeFileSync(mem, read(mem).replace('- **Reports lead with the number** (2026-01-02)', '- **Reports open on the number**'));
    resetMemoryIndexMemo();
    expect(orphans()).toBe(true);
    // After it: tag the new bullet, retire the old id (it names no bullet any more).
    const now = buildMemoryIndex(v.root, { gate, home }).records.find((r) => r.title === 'Reports open on the number')!;
    expect(tagRecord(v.root, now.id, { paths, home }).code).toBe(0);
    const removed = tagRecord(v.root, old.id, { remove: true, home });
    expect(removed.code).toBe(0);
    expect(removed.lines[0]).toMatch(/^UNTAGGED/);
    resetMemoryIndexMemo();
    expect(orphans()).toBe(false);
    expect(readMemoryTags(v.root, gate).get(now.id)?.paths).toEqual(paths);
    // An id that never had a tag is still refused.
    expect(tagRecord(v.root, 'b-zzzzzzzzzz', { remove: true, home }).code).toBe(1);
  });

  it('is idempotent: the same paths again write nothing', () => {
    const v = makeVault('v');
    const gate = personGate(v.root, home);
    const friday = buildMemoryIndex(v.root, { gate, home }).records.find((r) => r.title === 'Never push on Friday')!;
    tagRecord(v.root, friday.id, { paths: ['engineering/release'], run: 'sleep-t2', home });
    const before = read(join(v.root, 'core', 'memory-tags.json'));
    const again = tagRecord(v.root, friday.id, { paths: ['engineering/release'], run: 'sleep-t2', home });
    expect(again.lines[0]).toMatch(/^UNCHANGED/);
    expect(read(join(v.root, 'core', 'memory-tags.json'))).toBe(before);
    expect(readRunLog(v.root, 'sleep-t2', home)!.entries.filter((e) => e.id === friday.id)).toHaveLength(1);
  });

  it('writes the soul update notice once, on the first tagged write', () => {
    const v = makeVault('v');
    const gate = personGate(v.root, home);
    const recs = buildMemoryIndex(v.root, { gate, home }).records.filter((r) => r.id.startsWith('b-'));
    tagRecord(v.root, recs[0]!.id, { paths: ['engineering/code'], run: 'sleep-t3', home });
    tagRecord(v.root, recs[1]!.id, { paths: ['engineering/code'], run: 'sleep-t3', home });
    expect(ensureUpdateNotice(v.root, 'sleep-t3', home)).toBe(false);
    const soul = read(join(v.root, 'core', '0.soul.md'));
    expect(soul.split(UPDATE_NOTICE_OPEN)).toHaveLength(2);
    expect(soul).toContain(UPDATE_NOTICE_LINE);
    expect(soul.startsWith('---\nname: soul\n---\n<!-- dc:update-notice -->')).toBe(true);
  });
});

// ─── memory dedupe ──────────────────────────────────────────────────────────

describe('memory dedupe', () => {
  it('removes a memory bullet a rule holds, and undo puts it back byte for byte', () => {
    const v = makeVault('v');
    const gate = personGate(v.root, home);
    const b = buildMemoryIndex(v.root, { gate, home }).records.find((r) => r.title === 'Run the checks before a push' && r.id.startsWith('b-'))!;
    const d = dedupeBullet(v.root, b.id, 'aaaaaaaaaa', { run: 'sleep-d1', home });
    expect(d.code).toBe(0);
    expect(read(join(v.root, 'core', '2.memory.md'))).not.toContain('Run the checks before a push');
    const u = undoRun(v.root, 'sleep-d1', { home });
    expect(u.undone).toContain(b.id);
    expect(read(join(v.root, 'core', '2.memory.md'))).toBe(MEMORY);
  });

  it('never removes the soul positioning bullet', () => {
    const v = makeVault('v');
    const gate = personGate(v.root, home);
    const pos = buildMemoryIndex(v.root, { gate, home }).records.find((r) => r.title === 'Lantern')!;
    const d = dedupeBullet(v.root, pos.id, 'aaaaaaaaaa', { run: 'sleep-d2', home });
    expect(d.code).toBe(1);
    expect(read(join(v.root, 'core', '0.soul.md'))).toBe(SOUL);
  });
});

// ─── memory migrate (AC9) ───────────────────────────────────────────────────

describe('memory migrate', () => {
  it('tags every classifiable record, moves his clearly personal rule, dedupes, gives every rule its agents (his general ones too)', () => {
    const v = makeVault('v');
    const meBefore = read(join(home, '.dreamcontext', 'me', 'rules.json'));
    const r = migrateVault(v.root, { run: 'migrate-a1', home });
    expect(r.failed).toEqual([]);
    expect(r.moved).toEqual(['bbbbbbbbbb']);
    expect(r.deduped.map((d) => d.keep)).toEqual(['aaaaaaaaaa']);
    expect(r.untagged).toContain('file:knowledge/misc.md');
    expect(r.leftForSleep).toEqual([]);
    expect(r.tagged.map((t) => t.id)).toEqual(expect.arrayContaining(['aaaaaaaaaa', 'cccccccccc', 'file:knowledge/release-notes.md']));
    // His general rule is placed by the migration itself (never left for a later sleep): its agents are
    // written, his store copied aside once first.
    expect(r.audience.map((x) => x.id)).toEqual(expect.arrayContaining(['aaaaaaaaaa', 'cccccccccc', 'mmmmmmmmmm']));
    const me = deriveRule(readStore(personalStoreRef(home)).rules.find((x) => x.id === 'mmmmmmmmmm')!);
    expect(me.audience.length).toBeGreaterThan(0);
    expect(read(preMigratePath(home))).toBe(meBefore);
    // The moved rule: active in the person store, the project copy marked moved (an old CLI filters it).
    const person = readStore(personStoreRef(v.root, OWNER, home));
    expect(deriveRule(person.rules.find((x) => x.id === 'bbbbbbbbbb')!).status).toBe('active');
    const proj = readStore(projectStoreRef(v.root, home)).rules.find((x) => x.id === 'bbbbbbbbbb')!;
    expect(eventsOf(proj).some((e) => e.moved_to === 'person')).toBe(true);
    expect(read(join(v.root, 'core', '0.soul.md'))).toContain(UPDATE_NOTICE_LINE);
  });

  it('is idempotent: a second run writes nothing new', () => {
    const v = makeVault('v');
    migrateVault(v.root, { run: 'migrate-a2', home });
    const before = snapshotTree(v.root);
    const again = migrateVault(v.root, { run: 'migrate-a2b', home });
    expect(again.tagged).toEqual([]);
    expect(again.moved).toEqual([]);
    expect(again.deduped).toEqual([]);
    expect(snapshotTree(v.root)).toEqual(before);
    expect(readRunLog(v.root, 'migrate-a2b', home)).toBeNull();
  });

  it('--dry-run writes nothing', () => {
    const v = makeVault('v');
    const before = snapshotTree(v.root);
    const r = migrateVault(v.root, { run: 'migrate-dry', dryRun: true, home });
    expect(r.tagged.length).toBeGreaterThan(0);
    expect(snapshotTree(v.root)).toEqual(before);
  });

  it('a pass cut off halfway and re-run under the same run ends with no duplicate event', () => {
    const v = makeVault('v');
    const gate = personGate(v.root, home);
    const bullets = buildMemoryIndex(v.root, { gate, home }).records.filter((r) => r.id.startsWith('b-'));
    for (const b of bullets.slice(0, 2)) tagRecord(v.root, b.id, { paths: classifyPaths(b.text, b.title).length ? classifyPaths(b.text, b.title) : ['engineering/code'], run: 'sleep-cut', home });
    editRule(projectStoreRef(v.root, home), 'cccccccccc', { paths: ['design/ui'], run: 'sleep-cut' }, { by: 'sleep', conversation: '', owner: true });
    migrateVault(v.root, { run: 'sleep-cut', home });
    for (const rec of parseStore(read(join(v.root, 'core', 'RULES.json'))).rules) {
      const tagEvents = eventsOf(rec).filter((e) => e.run === 'sleep-cut' && e.paths !== undefined && e.moved_to === undefined && e.moved_from === undefined);
      expect(tagEvents.length, rec.id).toBeLessThanOrEqual(1);
    }
    const ids = readRunLog(v.root, 'sleep-cut', home)!.entries.filter((e) => e.kind === 'tag').map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('works on a git vault with a dirty RULES.json and on a non-git vault', () => {
    const git = makeVault('git');
    let gitOk = true;
    try {
      execFileSync('git', ['init', '-q'], { cwd: git.project });
      execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=t', 'add', '-A'], { cwd: git.project });
      execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: git.project });
    } catch { gitOk = false; }
    const dirty = parseStore(read(join(git.root, 'core', 'RULES.json')));
    dirty.rules.push(rule('dddddddddd', 'Write the weekly report') as never);
    writeFileSync(join(git.root, 'core', 'RULES.json'), `${JSON.stringify(dirty, null, 2)}\n`);
    const a = migrateVault(git.root, { run: 'migrate-git', home });
    expect(a.failed).toEqual([]);
    expect(a.tagged.map((t) => t.id)).toContain('dddddddddd');
    if (gitOk) expect(existsSync(join(git.project, '.git'))).toBe(true);
    const plain = makeVault('plain');
    const b = migrateVault(plain.root, { run: 'migrate-plain', home });
    expect(b.failed).toEqual([]);
    expect(b.tagged.length).toBe(a.tagged.length - 1);
  });

  it('on a copied folder: the original stays byte-identical, the copy is tagged, undo restores the copy', () => {
    const v = makeVault('orig');
    const copy = join(tmp, 'copy');
    cpSync(v.project, copy, { recursive: true });
    const croot = join(copy, '_dream_context');
    const orig = snapshotTree(v.project);
    const copyBefore = snapshotTree(croot);
    const meBefore = read(join(home, '.dreamcontext', 'me', 'rules.json'));
    const r = migrateVault(croot, { run: 'migrate-copy', home });
    expect(r.tagged.length).toBeGreaterThan(0);
    expect(snapshotTree(v.project)).toEqual(orig);
    expect(read(join(home, '.dreamcontext', 'me', 'rules.json'))).not.toBe(meBefore);
    undoRun(croot, 'migrate-copy', { home });
    // His shared store: the run's tags reversed (the record reads as before).
    const meView = deriveRule(readStore(personalStoreRef(home)).rules.find((x) => x.id === 'mmmmmmmmmm')!);
    expect(meView.audience).toEqual([]);
    expect(meView.paths).toEqual([]);
    const after = snapshotTree(croot);
    expect(withoutNotice(after.get('core/0.soul.md')!)).toBe(copyBefore.get('core/0.soul.md'));
    for (const f of ['core/2.memory.md', 'knowledge/release-notes.md', 'knowledge/misc.md', `people/${OWNER}.md`]) {
      expect(after.get(f), f).toBe(copyBefore.get(f));
    }
    expect(readMemoryTags(croot, OWNER).size).toBe(0);
  });
});

// ─── memory undo (AC9, C12) ─────────────────────────────────────────────────

describe('memory undo', () => {
  it('after a later learn write: keeps that rule, skips the rule changed since, reverses the rest', () => {
    const v = makeVault('v');
    migrateVault(v.root, { run: 'migrate-u1', home });
    const ref = projectStoreRef(v.root, home);
    // A later `learn`: a new rule, and an edit of a rule the run tagged.
    withStore(ref, (s) => { s.rules.push(rule('nnnnnnnnnn', 'Ship the fix today', { paths: ['engineering/release'] }) as never); return { result: null, changed: true }; });
    editRule(ref, 'cccccccccc', { text: 'Use token colors on every screen, always' }, { by: 'owner', conversation: '', owner: true });

    const u = undoRun(v.root, 'migrate-u1', { home });
    expect(u.skipped.join('\n')).toContain('cccccccccc');
    const store = readStore(ref);
    const fresh = store.rules.find((r) => r.id === 'nnnnnnnnnn')!;
    expect(deriveRule(fresh).status).toBe('active');
    expect(deriveRule(fresh).paths).toEqual(['engineering/release']);
    expect(deriveRule(store.rules.find((r) => r.id === 'aaaaaaaaaa')!).paths).toEqual([]);
    expect(deriveRule(store.rules.find((r) => r.id === 'cccccccccc')!).paths).toContain('design/ui');
    expect(read(join(v.root, 'core', '2.memory.md'))).toBe(MEMORY);
    expect(read(join(v.root, 'knowledge', 'release-notes.md'))).toBe('Release notes: how we deploy and publish.\n');
    expect(readMemoryTags(v.root, OWNER).size).toBe(0);
  });

  it('a move undone by the run: the rule is active in its old store again, for this CLI and an old one', () => {
    const v = makeVault('v');
    migrateVault(v.root, { run: 'migrate-u2', home });
    undoRun(v.root, 'migrate-u2', { home });
    const proj = parseStore(read(join(v.root, 'core', 'RULES.json')));
    const live = proj.rules.filter((r) => eventsOf(r).some((e) => e.headline === 'Answer him with the result first'))
      .filter((r) => !eventsOf(r).some((e) => e.moved_to));
    expect(live).toHaveLength(1);
    const view = deriveRule(live[0]!);
    expect(view.status).toBe('active');
    expect(view.moved_to).toBeNull();
    expect(view.paths).toEqual([]);
    // An old CLI reads a record as moved only by a `moved_to` event: this one has none.
    expect(eventsOf(live[0]!).every((e) => e.moved_to === undefined)).toBe(true);
    const person = readStore(personStoreRef(v.root, OWNER, home)).rules.find((r) => r.id === 'bbbbbbbbbb')!;
    expect(deriveRule(person).moved_to).toBe('project');
    // The soul is as it was (the update notice may stay while a moved-away copy still carries paths).
    expect(withoutNotice(read(join(v.root, 'core', '0.soul.md')))).toBe(SOUL);
  });

  it('card Undo of the run\'s move, then the run undone: the rule is back in its old store with its tags from before the run', () => {
    const v = makeVault('v');
    migrateVault(v.root, { run: 'migrate-u4', home });
    const personRef = personStoreRef(v.root, OWNER, home);
    const moved = readStore(personRef).rules.find((r) => r.id === 'bbbbbbbbbb')!;
    expect(deriveRule(moved).paths.length).toBeGreaterThan(0);
    const back = undoMove(v.root, personRef, moved, { by: 'owner', conversation: 'card', owner: true }, home);
    expect(back && back.ok).toBe(true);
    // Card Undo keeps the run's tags on the fresh record: the rule is tagged, in force, in its old store.
    const fresh = () => readStore(projectStoreRef(v.root, home)).rules
      .filter((r) => eventsOf(r).some((e) => e.headline === 'Answer him with the result first'))
      .find((r) => !deriveRule(r).moved_to)!;
    expect(deriveRule(fresh()).paths.length).toBeGreaterThan(0);
    // No copied event carries an earlier move's marker: only the fresh record's own move does.
    expect(eventsOf(fresh()).filter((e) => e.moved_from !== undefined)).toHaveLength(1);
    const u = undoRun(v.root, 'migrate-u4', { home });
    expect(u.undone).toContain(fresh().id);
    const view = deriveRule(fresh());
    expect(view.status).toBe('active');
    expect(view.paths).toEqual([]);
    expect(view.always).toBe(false);
    // Nothing moved it again.
    expect(deriveRule(readStore(personRef).rules.find((r) => r.id === 'bbbbbbbbbb')!).moved_to).toBe('project');
  });

  it('--item reverses one record only', () => {
    const v = makeVault('v');
    migrateVault(v.root, { run: 'migrate-u3', home });
    const u = undoRun(v.root, 'migrate-u3', { item: 'cccccccccc', home });
    expect(u.undone).toEqual(['cccccccccc']);
    expect(deriveRule(readStore(projectStoreRef(v.root, home)).rules.find((r) => r.id === 'aaaaaaaaaa')!).paths).toEqual(['engineering/release']);
  });

  it('undo in vault B after vault A\'s run loses nothing from me/rules.json', () => {
    const a = makeVault('a');
    const b = makeVault('b');
    // Vault A's sleep tags his person-global rule.
    editRule(personalStoreRef(home), 'mmmmmmmmmm', { paths: ['communication/owner'], run: 'sleep-a' }, { by: 'sleep', conversation: '', owner: true });
    void a;
    migrateVault(b.root, { run: 'migrate-b', home });
    undoRun(b.root, 'migrate-b', { home });
    const me = readStore(personalStoreRef(home));
    const rec = me.rules.find((r) => r.id === 'mmmmmmmmmm')!;
    expect(deriveRule(rec).paths).toEqual(['communication/owner']);
    expect(eventsOf(rec).some((e) => e.run === 'sleep-a')).toBe(true);
    // B's run gave it its agents; B's undo takes back only that.
    expect(deriveRule(rec).audience).toEqual([]);
    expect(runEvents(join(home, '.dreamcontext', 'me', 'rules.json'), 'undo-migrate-b')).toBe(1);
  });

  it('restores me/rules.json from its .pre-migrate copy only on an explicit undo, when it does not parse', () => {
    const v = makeVault('v');
    const good = read(join(home, '.dreamcontext', 'me', 'rules.json'));
    expect(ensurePreMigrate(home)).toBe(true);
    expect(ensurePreMigrate(home)).toBe(false);
    writeFileSync(join(home, '.dreamcontext', 'me', 'rules.json'), '{ broken');
    expect(read(preMigratePath(home))).toBe(good);
    undoRun(v.root, 'sleep-none', { home });
    expect(read(join(home, '.dreamcontext', 'me', 'rules.json'))).toBe(good);
  });
});

// ─── two clones (AC10) ──────────────────────────────────────────────────────

describe('two clones', () => {
  it('derive the same bullet ids, merge to one tag set per id (newer wins), and an undo tombstone survives', () => {
    const a = makeVault('a');
    const b = makeVault('b');
    const gate = personGate(a.root, home);
    const idsA = buildMemoryIndex(a.root, { gate, home }).records.filter((r) => r.id.startsWith('b-')).map((r) => r.id);
    const idsB = buildMemoryIndex(b.root, { gate, home }).records.filter((r) => r.id.startsWith('b-')).map((r) => r.id);
    expect(idsA).toEqual(idsB);
    const [x, y] = idsA as [string, string];
    tagRecord(a.root, x, { paths: ['design/ui'], run: 'sleep-ca', home, now: new Date('2026-12-01T00:00:00Z') });
    tagRecord(b.root, x, { paths: ['engineering/code'], run: 'sleep-cb', home, now: new Date('2026-12-02T00:00:00Z') });
    tagRecord(b.root, y, { paths: ['writing/docs'], run: 'sleep-cb', home, now: new Date('2026-12-02T00:00:00Z') });
    const side = (v: Vault): string => read(join(v.root, 'core', 'memory-tags.json'));
    const merged = JSON.parse(mergeMemoryTags([side(a), side(b)])!) as { entries: Record<string, { paths?: string[] }> };
    expect(Object.keys(merged.entries).sort()).toEqual([x, y].sort());
    expect(merged.entries[x]!.paths).toEqual(['engineering/code']);

    // Clone A takes B's side, then undoes its own run later: the tombstone is newer and survives B.
    writeFileSync(join(a.root, 'core', 'memory-tags.json'), mergeMemoryTags([side(a), side(b)])!);
    tagRecord(a.root, x, { remove: true, run: 'sleep-ca2', home, now: new Date('2026-12-03T00:00:00Z') });
    const again = mergeMemoryTags([side(b), side(a)])!;
    writeFileSync(join(b.root, 'core', 'memory-tags.json'), again);
    expect(readMemoryTags(b.root, gate).has(x)).toBe(false);
    expect(readMemoryTags(b.root, gate).get(y)?.paths).toEqual(['writing/docs']);
  });

  it('a teammate\'s machine tags no record of the owner\'s person file and leaves his store alone', () => {
    const v = makeVault('v', { mate: true });
    // The owner's own tag and person store, as they arrive through git.
    const blt = splitBullets(OWNER_FILE)[0]!;
    const ownerBullet = bulletId(`people/${OWNER}.md`, blt.heading, blt.lead, blt.ordinal);
    writeMemoryTag(v.root, ownerBullet, { file: `people/${OWNER}.md`, paths: ['communication/owner'], at: '2026-12-01T00:00:00.000Z' }, { home });
    mkdirSync(join(v.root, 'people', OWNER), { recursive: true });
    const ownerStore = `${JSON.stringify({ version: 1, rules: [{ ...rule('pppppppppp', 'Lead with the answer'), scope: 'person', person: OWNER }] }, null, 2)}\n`;
    writeFileSync(join(v.root, 'people', OWNER, 'rules.json'), ownerStore);
    const rawBefore = JSON.stringify(readMemoryTagsRaw(v.root).entries[ownerBullet]);

    asPerson(MATE, 'mate@example.test');
    expect(personGate(v.root, home)).toBe(MATE);
    const r = migrateVault(v.root, { run: 'migrate-mate', home });
    expect(r.moved).toEqual([]);
    expect(JSON.stringify(readMemoryTagsRaw(v.root).entries[ownerBullet])).toBe(rawBefore);
    expect(read(join(v.root, 'people', OWNER, 'rules.json'))).toBe(ownerStore);
    expect(tagRecord(v.root, ownerBullet, { paths: ['design/ui'], run: 'migrate-mate', home }).code).toBe(1);
    expect(read(join(v.root, 'people', `${OWNER}.md`))).toBe(OWNER_FILE);
  });
});

// ─── the morning report (AC14 report half) ──────────────────────────────────

describe('the morning report lines', () => {
  it('lists moves as learned cards, other changes with Geri al, a teammate rule with Kisiye tasi, the header once', () => {
    const v = makeVault('v');
    migrateVault(v.root, { run: 'migrate-r1', home });
    const c = runChanges(v.root, 'migrate-r1', home);
    expect(c.moves.map((m) => m.id)).toEqual(['bbbbbbbbbb']);
    expect(c.dedupes).toHaveLength(1);
    expect(c.ruleTags.map((r) => r.id)).toEqual(expect.arrayContaining(['aaaaaaaaaa', 'cccccccccc']));
    const lines = runReportLines('migrate-r1', c, { first: true, offers: [{ id: 'qqqqqqqqqq', title: 'Use tabs', person: MATE }] });
    const text = lines.join('\n');
    expect(lines[0]).toBe('Hafıza yeni yapıya taşındı');
    expect(text).toContain('{"type":"learned","id":"bbbbbbbbbb"}');
    expect(text).toContain('"label":"Geri al","action":"ask","text":"dreamcontext memory undo migrate-r1 --item aaaaaaaaaa"');
    expect(text).toContain('"label":"Kişiye taşı","action":"ask","text":"dreamcontext learn move qqqqqqqqqq --to person"');
    expect(text).toContain('dreamcontext memory undo migrate-r1`');
    expect(runReportLines('migrate-r1', c, { first: false })[0]).not.toBe('Hafıza yeni yapıya taşındı');
    expect(text).not.toContain('—');
  });

  it('is empty when the run changed nothing, and the sleep brief names the work list and the run', () => {
    expect(runReportLines('sleep-x', { tags: [], ruleTags: [], moves: [], dedupes: [] }, { first: true })).toEqual([]);
    const brief = memoryTaggingBrief('sleep-20261214-abcdef', 4, 10).join('\n');
    expect(brief).toContain('dreamcontext memory index --untagged --json');
    expect(brief).toContain('--run sleep-20261214-abcdef');
    expect(brief).toContain('dreamcontext memory dedupe <bullet id> --keep <rule id>');
  });
});

// ─── primal patterns (decision 3) ───────────────────────────────────────────

describe('primal patterns', () => {
  it('writes the five main pattern files with their root path, never over an existing file', () => {
    const v = makeVault('v');
    mkdirSync(join(v.root, 'knowledge', 'patterns'), { recursive: true });
    writeFileSync(join(v.root, 'knowledge', 'patterns', 'design.md'), 'mine\n');
    const wrote = writePrimalPatterns(v.root, '2026-12-14');
    expect(wrote).toHaveLength(4);
    expect(read(join(v.root, 'knowledge', 'patterns', 'design.md'))).toBe('mine\n');
    for (const rel of PRIMAL_PATTERN_RELS.filter((r) => !r.endsWith('design.md'))) {
      const root = rel.split('/').pop()!.replace('.md', '');
      expect(fileTagsOf(read(join(v.root, rel))).paths).toEqual([root]);
      expect(read(join(v.root, rel))).not.toContain('—');
    }
    expect(writePrimalPatterns(v.root, '2026-12-14')).toEqual([]);
  });
});

// ─── the trial script ───────────────────────────────────────────────────────

describe('scripts/memory-trial.mjs', () => {
  const SCRIPT = join(__dirname, '..', '..', 'scripts', 'memory-trial.mjs');

  it('rewrites the copy\'s hook commands to this checkout and runs migrate there, touching nothing else', () => {
    const orig = makeVault('orig');
    const settings = { hooks: { SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'npx dreamcontext hook session-start' }] }], Stop: [{ hooks: [{ type: 'command', command: 'dreamcontext hook stop' }] }] }, other: 'kept' };
    mkdirSync(join(orig.project, '.claude'), { recursive: true });
    writeFileSync(join(orig.project, '.claude', 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);
    const copy = join(tmp, 'copy');
    cpSync(orig.project, copy, { recursive: true });
    const before = snapshotTree(orig.project);

    const fakeDir = join(tmp, 'fake-dist');
    mkdirSync(fakeDir, { recursive: true });
    const fake = join(fakeDir, 'index.js');
    writeFileSync(fake, `require('node:fs').writeFileSync(${JSON.stringify(join(fakeDir, 'called.json'))}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));\nconsole.log(JSON.stringify({ run: 'migrate-fake', undo: 'x' }));\n`);
    writeFileSync(join(fakeDir, 'package.json'), '{"type":"commonjs"}\n');

    const r = spawnSync(process.execPath, [SCRIPT, copy], { encoding: 'utf-8', env: { ...process.env, DREAMCONTEXT_TRIAL_DIST: fake, HOME: home } });
    expect(r.status, r.stderr).toBe(0);
    const s = JSON.parse(read(join(copy, '.claude', 'settings.json')));
    expect(s.hooks.SessionStart[0].hooks[0].command).toBe(`node "${fake}" hook session-start`);
    expect(s.hooks.Stop[0].hooks[0].command).toBe(`node "${fake}" hook stop`);
    expect(s.other).toBe('kept');
    expect(existsSync(join(copy, '.claude', 'settings.json.pre-trial'))).toBe(true);
    const called = JSON.parse(read(join(fakeDir, 'called.json')));
    expect(called.argv).toEqual(['memory', 'migrate', '--json']);
    expect(realpathSync(called.cwd)).toBe(realpathSync(copy));
    expect(r.stdout).toContain('Run: migrate-fake');
    expect(r.stdout).toContain('memory undo migrate-fake');
    expect(snapshotTree(orig.project)).toEqual(before);
  });

  it('refuses a folder with no _dream_context', () => {
    const empty = join(tmp, 'empty');
    mkdirSync(empty);
    const r = spawnSync(process.execPath, [SCRIPT, empty], { encoding: 'utf-8', env: { ...process.env, DREAMCONTEXT_TRIAL_DIST: join(tmp, 'nope.js') } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('_dream_context');
  });
});
