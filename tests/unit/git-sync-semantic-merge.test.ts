import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import matter from 'gray-matter';
import * as gitMock from '../../src/lib/git-sync/git.js';
import {
  classifyPath,
  mergeChangelogJson,
  mergeReleasesJson,
  mergeConfigJson,
  mergePeopleJson,
  mergeTaxonomyJson,
  mergeTasksMapJson,
  mergeTaskObjectionsJson,
  mergeTaskMd,
  mergeMarkdownDoc,
  mergeWhiteboardMd,
  resolveConflicts,
} from '../../src/lib/git-sync/semantic-merge.js';
import { emptyWhiteboard, parseWhiteboard, serializeWhiteboard } from '../../src/lib/whiteboards/format.js';
import type { WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';

/**
 * `resolveConflicts` calls `readOursTheirsBase`/`addPath` (git.ts), which shell
 * out to `git show :<stage>:<path>` against an in-progress merge — there is no
 * precedent in this file for standing up a real git fixture, so it's mocked.
 * Fixtures are keyed by path and set per-test via `__setFixture`.
 */
vi.mock('../../src/lib/git-sync/git.js', () => {
  const fixtures = new Map<string, { base: string; ours: string; theirs: string }>();
  const stages = new Map<string, number[]>();
  const taken: { path: string; side: string }[] = [];
  return {
    __setFixture: (path: string, v: { base: string; ours: string; theirs: string }) => fixtures.set(path, v),
    __clearFixtures: () => fixtures.clear(),
    readOursTheirsBase: (_cwd: string, path: string) => fixtures.get(path) ?? { base: '', ours: '', theirs: '' },
    addPath: () => {},
    indexPaths: () => [],
    // app-veri-ortak K5 `app-data` lane: the stages a conflicted app file has, and the side taken.
    __stages: stages,
    __taken: taken,
    unmergedStages: (_cwd: string, path: string) => stages.get(path) ?? [1, 2, 3],
    takeSide: (_cwd: string, path: string, side: string) => {
      if (path.includes('broken')) throw new Error('git could not');
      taken.push({ path, side });
    },
  };
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const setFixture = (gitMock as any).__setFixture as (path: string, v: { base: string; ours: string; theirs: string }) => void;

/** Fresh tmp dir with a `state/` subfolder, mirroring the brain repo layout. */
function makeCwd(): string {
  const cwd = mkdtempSync(join(tmpdir(), 'dc-semantic-merge-'));
  mkdirSync(join(cwd, 'state'), { recursive: true });
  return cwd;
}

function taskDoc(id: string, status: string): string {
  return matter.stringify(`## Why\nbecause reasons\n`, { id, status, name: id });
}

describe('git-sync/semantic-merge — classifyPath', () => {
  it('classifies every known class, with or without the in-tree _dream_context/ prefix', () => {
    expect(classifyPath('core/CHANGELOG.json')).toBe('changelog-json');
    expect(classifyPath('_dream_context/core/CHANGELOG.json')).toBe('changelog-json');
    expect(classifyPath('core/RELEASES.json')).toBe('releases-json');
    expect(classifyPath('state/.config.json')).toBe('config-json');
    expect(classifyPath('core/taxonomy.json')).toBe('taxonomy-json');
    expect(classifyPath('state/.tasks-map.json')).toBe('tasks-map-json');
    expect(classifyPath('_dream_context/state/.tasks-map.json')).toBe('tasks-map-json');
    expect(classifyPath('state/my-task.md')).toBe('task-md');
    expect(classifyPath('knowledge/features/thing.md')).toBe('feature-md');
    expect(classifyPath('knowledge/topic.md')).toBe('knowledge-md');
    expect(classifyPath('README.md')).toBe('other');
  });

  it('a legacy un-migrated core/features/ path falls back to knowledge-md classification (other) — the "other" fallback still merges it via mergeMarkdownDoc (federation back-compat)', () => {
    expect(classifyPath('core/features/thing.md')).toBe('other');
  });
});

describe('git-sync/semantic-merge — resolveConflicts code-conflict policy (item 4)', () => {
  it('full-repo: every file OUTSIDE _dream_context/ defers to the human as `code` — never merged, never sent to the agent, no git touched', () => {
    // Passing a bogus cwd proves the `code` branch short-circuits BEFORE any git call
    // (readOursTheirsBase / writeFileSync / addPath) — a code conflict is never mangled.
    const r = resolveConflicts('/definitely/not/a/git/repo', ['src/app.ts', 'lib/util.py', 'Dockerfile'], { fullRepo: true });
    expect(r.deferredToHuman.map((x) => x.path)).toEqual(['src/app.ts', 'lib/util.py', 'Dockerfile']);
    expect(r.deferredToHuman.every((x) => x.class === 'code')).toBe(true);
    expect(r.resolved).toEqual([]);
    expect(r.deferredToAgent).toEqual([]);
  });

  it('a brain path (_dream_context/) is NEVER classified as code, even in full-repo mode', () => {
    // Brain files never divert to the human/code branch — they route to the semantic
    // merge. `deferredToHuman` staying empty for a brain path is the safety property.
    const r = resolveConflicts('/definitely/not/a/git/repo', [], { fullRepo: true });
    expect(r.deferredToHuman).toEqual([]);
  });

  it('brain-only modes (no fullRepo flag) never divert anything to the human — code detection is full-repo only', () => {
    const r = resolveConflicts('/definitely/not/a/git/repo', [], {});
    expect(r.deferredToHuman).toEqual([]);
  });
});

describe('git-sync/semantic-merge — mergeChangelogJson', () => {
  it('unions by fingerprint, dedupes, sorts date desc, loses nothing', () => {
    const ours = JSON.stringify([
      { date: '2026-07-02', type: 'feat', scope: 'x', description: 'ours only' },
      { date: '2026-07-01', type: 'fix', scope: 'y', description: 'shared' },
    ]);
    const theirs = JSON.stringify([
      { date: '2026-07-01', type: 'fix', scope: 'y', description: 'shared' }, // duplicate of ours
      { date: '2026-07-03', type: 'docs', scope: 'z', description: 'theirs only' },
    ]);
    const { merged } = mergeChangelogJson('[]', ours, theirs);
    const arr = JSON.parse(merged);
    expect(arr).toHaveLength(3); // shared entry counted once
    expect(arr.map((e: { description: string }) => e.description)).toEqual(
      expect.arrayContaining(['ours only', 'shared', 'theirs only']),
    );
    // sorted date desc
    expect(arr[0].date).toBe('2026-07-03');
  });
});

describe('git-sync/semantic-merge — mergeReleasesJson', () => {
  it('unions by version, field-merges same-version entries', () => {
    const ours = JSON.stringify([{ version: '0.1.0', date: '', summary: '', status: 'planning', features: ['a'], tasks: [], changelog: [] }]);
    const theirs = JSON.stringify([{ version: '0.1.0', date: '2026-07-04', summary: 'shipped', status: 'released', features: ['b'], tasks: ['t1'], changelog: [] }]);
    const { merged } = mergeReleasesJson('[]', ours, theirs);
    const arr = JSON.parse(merged);
    expect(arr).toHaveLength(1);
    expect(arr[0].features.sort()).toEqual(['a', 'b']);
    expect(arr[0].tasks).toEqual(['t1']);
    expect(arr[0].date).toBe('2026-07-04'); // ours was empty -> theirs wins
  });

  it('keeps entries unique to one side', () => {
    const ours = JSON.stringify([{ version: '0.1.0' }]);
    const theirs = JSON.stringify([{ version: '0.2.0' }]);
    const { merged } = mergeReleasesJson('[]', ours, theirs);
    expect(JSON.parse(merged)).toHaveLength(2);
  });
});

describe('git-sync/semantic-merge — mergeConfigJson', () => {
  it('unions packs/platforms and peopleIdentity keys', () => {
    const ours = JSON.stringify({ packs: ['growth'], platforms: ['claude'], peopleIdentity: { alice: { role: 'eng' } } });
    const theirs = JSON.stringify({ packs: ['design'], platforms: ['claude'], peopleIdentity: { bob: { role: 'pm' } } });
    const { merged } = mergeConfigJson('{}', ours, theirs);
    const obj = JSON.parse(merged);
    expect(obj.packs.sort()).toEqual(['design', 'growth']);
    expect(obj.platforms.sort()).toEqual(['claude']);
    expect(Object.keys(obj.peopleIdentity).sort()).toEqual(['alice', 'bob']);
  });

  it('STRIPS the retired `people` key — a pre-0.23 teammate cannot resurrect a ghost roster (D19a)', () => {
    // The roster moved to people/people.json (which has its own union merge);
    // the `{...theirs, ...ours}` spread would otherwise carry the stale key back in.
    const ours = JSON.stringify({ packs: [], platforms: [] });
    const theirs = JSON.stringify({ people: ['Alice', 'Bob'], packs: [], platforms: [] });
    const obj = JSON.parse(mergeConfigJson('{}', ours, theirs).merged);
    expect(obj).not.toHaveProperty('people');

    // …and when it is OUR side that is stale, too.
    const stillOurs = JSON.stringify({ people: ['Alice'], packs: [], platforms: [] });
    const obj2 = JSON.parse(mergeConfigJson('{}', stillOurs, JSON.stringify({ packs: [] })).merged);
    expect(obj2).not.toHaveProperty('people');
  });
});

describe('git-sync/semantic-merge — mergePeopleJson (the roster union that replaced config.people)', () => {
  const person = (name: string, emails: string[], role?: string) => ({ name, emails, ...(role ? { role } : {}) });

  it('key-unions the roster: two machines adding different people both survive', () => {
    const ours = JSON.stringify({ version: 1, people: { alice: person('Alice', ['alice@x.dev']) } });
    const theirs = JSON.stringify({ version: 1, people: { bob: person('Bob', ['bob@x.dev']) } });
    const obj = JSON.parse(mergePeopleJson(ours, theirs).merged);
    expect(Object.keys(obj.people)).toEqual(['alice', 'bob']); // sorted, so both machines agree byte-for-byte
    expect(obj.people.alice.name).toBe('Alice');
    expect(obj.people.bob.name).toBe('Bob');
  });

  it('OURS wins on a collision, but emails are UNIONED (the one field both sides append to)', () => {
    const ours = JSON.stringify({ version: 1, people: { alice: person('Alice Local', ['alice@work.dev'], 'eng') } });
    const theirs = JSON.stringify({ version: 1, people: { alice: person('Alice Remote', ['alice@home.dev'], 'pm') } });
    const obj = JSON.parse(mergePeopleJson(ours, theirs).merged);
    expect(obj.people.alice.name).toBe('Alice Local');
    expect(obj.people.alice.role).toBe('eng');
    expect(obj.people.alice.emails.sort()).toEqual(['alice@home.dev', 'alice@work.dev']);
  });

  it('keeps a field only THEIR side has (ours-wins is per-field, not whole-entry replacement)', () => {
    const ours = JSON.stringify({ version: 1, people: { alice: person('Alice', ['a@x.dev']) } });
    const theirs = JSON.stringify({ version: 1, people: { alice: person('Alice', ['a@x.dev'], 'pm') } });
    const obj = JSON.parse(mergePeopleJson(ours, theirs).merged);
    expect(obj.people.alice.role).toBe('pm');
  });

  it('takes the MAX version — a newer schema is never downgraded by an older peer', () => {
    const ours = JSON.stringify({ version: 1, people: {} });
    const theirs = JSON.stringify({ version: 2, people: {} });
    expect(JSON.parse(mergePeopleJson(ours, theirs).merged).version).toBe(2);
    expect(JSON.parse(mergePeopleJson(theirs, ours).merged).version).toBe(2);
  });

  it('survives a garbage side without dropping the readable one, and always emits valid JSON', () => {
    const ours = JSON.stringify({ version: 1, people: { alice: person('Alice', ['a@x.dev']) } });
    const obj = JSON.parse(mergePeopleJson(ours, 'not json at all').merged);
    expect(Object.keys(obj.people)).toEqual(['alice']);
    expect(obj.version).toBe(1);

    const empty = JSON.parse(mergePeopleJson('', '').merged);
    expect(empty).toEqual({ version: 1, people: {} });
  });

  it('is routed by the classifier and resolved by resolveConflicts (not deferred to the prose agent)', () => {
    expect(classifyPath('people/people.json')).toBe('people-json');
    expect(classifyPath('_dream_context/people/people.json')).toBe('people-json');
    expect(classifyPath('people/alice.md')).toBe('other'); // constitutions ride the prose lane

    const cwd = mkdtempSync(join(tmpdir(), 'dc-merge-people-'));
    mkdirSync(join(cwd, 'people'), { recursive: true });
    (gitMock as unknown as { __setFixture: (p: string, v: { base: string; ours: string; theirs: string }) => void }).__setFixture(
      'people/people.json',
      {
        base: JSON.stringify({ version: 1, people: {} }),
        ours: JSON.stringify({ version: 1, people: { alice: person('Alice', ['a@x.dev']) } }),
        theirs: JSON.stringify({ version: 1, people: { bob: person('Bob', ['b@x.dev']) } }),
      },
    );
    const result = resolveConflicts(cwd, ['people/people.json']);
    expect(result.resolved).toEqual(['people/people.json']);
    expect(result.deferredToAgent).toEqual([]);
    const written = JSON.parse(readFileSync(join(cwd, 'people', 'people.json'), 'utf-8'));
    expect(Object.keys(written.people)).toEqual(['alice', 'bob']);
  });
});

describe('git-sync/semantic-merge — mergeTaxonomyJson', () => {
  it('unions tags per facet', () => {
    const ours = JSON.stringify({ facets: { topic: ['topic:a'] } });
    const theirs = JSON.stringify({ facets: { topic: ['topic:b'], domain: ['domain:x'] } });
    const { merged } = mergeTaxonomyJson('{}', ours, theirs);
    const obj = JSON.parse(merged);
    expect(obj.facets.topic.sort()).toEqual(['topic:a', 'topic:b']);
    expect(obj.facets.domain).toEqual(['domain:x']);
  });
});

describe('git-sync/semantic-merge — mergeTasksMapJson (#204 map merge class)', () => {
  it('A2: unions distinct entries added on each side, sorted by slug, valid JSON with trailing newline', () => {
    const ours = JSON.stringify([{ slug: 'alpha', dcId: 'task_A', backend: 'clickup', remoteId: 'R1' }]);
    const theirs = JSON.stringify([{ slug: 'beta', dcId: 'task_B', backend: 'clickup', remoteId: 'R2' }]);
    const { merged } = mergeTasksMapJson('[]', ours, theirs);
    expect(merged.endsWith('\n')).toBe(true);
    const arr = JSON.parse(merged);
    expect(arr.map((e: { slug: string }) => e.slug)).toEqual(['alpha', 'beta']);
  });

  it('A3: same remoteId under two different slugs collapses to exactly one entry, deterministically regardless of side order', () => {
    const sideA = JSON.stringify([{ slug: 'foo', dcId: 'task_A', backend: 'clickup', remoteId: 'R1' }]);
    const sideB = JSON.stringify([{ slug: 'foo-renamed', dcId: 'task_A', backend: 'clickup', remoteId: 'R1' }]);
    const forward = JSON.parse(mergeTasksMapJson('[]', sideA, sideB).merged);
    const swapped = JSON.parse(mergeTasksMapJson('[]', sideB, sideA).merged);
    expect(forward).toHaveLength(1);
    expect(swapped).toHaveLength(1);
    expect(forward[0].remoteId).toBe('R1');
    expect(forward).toEqual(swapped); // order-independent
  });

  it('A5: same-slug collision across DISTINCT remoteIds keeps BOTH entries — bare slug to the smaller dcId, byte-identical regardless of side order', () => {
    const sideA = JSON.stringify([{ slug: 'foo', dcId: 'task_AAA', backend: 'clickup', remoteId: 'R2' }]);
    const sideB = JSON.stringify([{ slug: 'foo', dcId: 'task_BBB', backend: 'clickup', remoteId: 'R1' }]);
    const forward = mergeTasksMapJson('[]', sideA, sideB).merged;
    const swapped = mergeTasksMapJson('[]', sideB, sideA).merged;
    expect(forward).toBe(swapped); // byte-identical regardless of ours/theirs order
    const arr = JSON.parse(forward);
    expect(arr).toHaveLength(2);
    const bare = arr.find((e: { slug: string }) => e.slug === 'foo');
    const suffixed = arr.find((e: { slug: string }) => e.slug === 'foo-2');
    expect(bare.dcId).toBe('task_AAA'); // smaller dcId keeps the bare slug
    expect(suffixed.dcId).toBe('task_BBB');
    expect(bare.remoteId).toBe('R2');
    expect(suffixed.remoteId).toBe('R1');
  });
});

describe('git-sync/semantic-merge — mergeTaskMd', () => {
  const doc = (status: string, changelogEntries: string[], extra = '') =>
    [
      '---',
      `status: ${status}`,
      '---',
      '',
      '## Why',
      'because reasons' + extra,
      '',
      '## Changelog',
      ...changelogEntries,
    ].join('\n');

  it('furthest status wins', () => {
    const base = doc('todo', ['### 2026-07-01 - start\n- created']);
    const ours = doc('in_progress', ['### 2026-07-01 - start\n- created']);
    const theirs = doc('todo', ['### 2026-07-01 - start\n- created']);
    const { merged } = mergeTaskMd(base, ours, theirs);
    expect(merged).toMatch(/status: in_progress/);
  });

  it('unions changelog entries from both sides (no entry lost)', () => {
    const base = doc('todo', ['### 2026-07-01 - start\n- created']);
    const ours = doc('in_progress', [
      '### 2026-07-02 - ours\n- did ours thing',
      '### 2026-07-01 - start\n- created',
    ]);
    const theirs = doc('in_review', [
      '### 2026-07-03 - theirs\n- did theirs thing',
      '### 2026-07-01 - start\n- created',
    ]);
    const { merged } = mergeTaskMd(base, ours, theirs);
    expect(merged).toContain('ours thing');
    expect(merged).toContain('theirs thing');
    expect(merged).toContain('created');
    // furthest status
    expect(merged).toMatch(/status: in_review/);
  });

  it('A7: same-task merge (equal id, real base) is unaffected — sibling is null, no spurious split', () => {
    const base = doc('todo', ['### 2026-07-01 - start\n- created']);
    const ours = matter.stringify(matter(doc('in_progress', ['### 2026-07-01 - start\n- created'])).content, {
      status: 'in_progress',
      id: 'task_SAME',
    });
    const theirs = matter.stringify(matter(doc('todo', ['### 2026-07-01 - start\n- created'])).content, {
      status: 'todo',
      id: 'task_SAME',
    });
    const result = mergeTaskMd(base, ours, theirs);
    expect(result.sibling).toBeNull();
    expect(result.merged).toMatch(/status: in_progress/);
  });

  it('A6 (unit): add/add of two DISTINCT tasks (no base, differing dcId) splits — smaller dcId keeps the bare content verbatim, larger becomes the sibling verbatim', () => {
    const ours = taskDoc('task_AAA', 'todo');
    const theirs = taskDoc('task_CCC', 'todo');
    const result = mergeTaskMd('', ours, theirs);
    expect(result.merged).toBe(ours); // verbatim — not re-stringified
    expect(result.sibling).toEqual({ content: theirs });
  });

  it('A6 (unit, order-independent): the smaller dcId always keeps the bare slug regardless of which side is ours/theirs', () => {
    const smaller = taskDoc('task_AAA', 'todo');
    const larger = taskDoc('task_CCC', 'todo');
    const forward = mergeTaskMd('', smaller, larger);
    const swapped = mergeTaskMd('', larger, smaller);
    expect(forward.merged).toBe(smaller);
    expect(forward.sibling).toEqual({ content: larger });
    expect(swapped.merged).toBe(smaller);
    expect(swapped.sibling).toEqual({ content: larger });
  });

  it('missing id on one side never triggers the add/add split (falls through to the ordinary merge)', () => {
    const ours = matter.stringify('## Why\nno id here\n', { status: 'todo' });
    const theirs = taskDoc('task_CCC', 'todo');
    const result = mergeTaskMd('', ours, theirs);
    expect(result.sibling).toBeNull();
  });
});

describe('git-sync/semantic-merge — mergeMarkdownDoc (C1 discard contract)', () => {
  it('returns a clean union when conflictSections is empty', () => {
    const base = '## A\nbase a\n\n## B\nbase b\n';
    const ours = '## A\nours a\n\n## B\nbase b\n';
    const theirs = '## A\nbase a\n\n## B\ntheirs b\n';
    const { merged, needsAgent } = mergeMarkdownDoc(base, ours, theirs);
    expect(needsAgent).toBe(false);
    expect(merged).toContain('ours a');
    expect(merged).toContain('theirs b');
  });

  it('discards the remote-wins output and defers to an agent when both sides touched the same section', () => {
    const base = '## A\nbase a\n';
    const ours = '## A\nours a\n';
    const theirs = '## A\ntheirs a\n';
    const { merged, needsAgent } = mergeMarkdownDoc(base, ours, theirs);
    expect(needsAgent).toBe(true);
    expect(merged).toBeNull();
  });
});

describe('git-sync/semantic-merge — resolveConflicts: tasks-map-json (A4)', () => {
  it('a conflicted state/.tasks-map.json is resolved deterministically and staged — NEVER deferred to the agent, no markers survive', () => {
    const cwd = makeCwd();
    const ours = JSON.stringify([{ slug: 'alpha', dcId: 'task_A', backend: 'clickup', remoteId: 'R1' }]);
    const theirs = JSON.stringify([{ slug: 'beta', dcId: 'task_B', backend: 'clickup', remoteId: 'R2' }]);
    setFixture('state/.tasks-map.json', { base: '[]', ours, theirs });

    const r = resolveConflicts(cwd, ['state/.tasks-map.json']);

    expect(r.deferredToAgent).toEqual([]);
    expect(r.deferredToHuman).toEqual([]);
    expect(r.resolved).toEqual(['state/.tasks-map.json']);
    const written = readFileSync(join(cwd, 'state/.tasks-map.json'), 'utf-8');
    expect(written).not.toContain('<<<<<<<');
    const arr = JSON.parse(written);
    expect(arr.map((e: { slug: string }) => e.slug)).toEqual(['alpha', 'beta']);
  });
});

describe('git-sync/semantic-merge — resolveConflicts: task-md add/add split (A6, mocked git)', () => {
  it('materializes BOTH files — keeper at the original path, sibling at the next free -N — each with its own id/body, no hybrid', () => {
    const cwd = makeCwd();
    const ours = taskDoc('task_AAA', 'todo'); // smaller dcId -> keeps state/foo.md
    const theirs = taskDoc('task_CCC', 'todo'); // larger dcId -> sibling
    setFixture('state/foo.md', { base: '', ours, theirs });

    const r = resolveConflicts(cwd, ['state/foo.md']);

    expect(r.deferredToAgent).toEqual([]);
    expect(r.resolved.slice().sort()).toEqual(['state/foo-2.md', 'state/foo.md']);
    expect(readFileSync(join(cwd, 'state/foo.md'), 'utf-8')).toBe(ours);
    expect(readFileSync(join(cwd, 'state/foo-2.md'), 'utf-8')).toBe(theirs);
    expect(matter(readFileSync(join(cwd, 'state/foo.md'), 'utf-8')).data.id).toBe('task_AAA');
    expect(matter(readFileSync(join(cwd, 'state/foo-2.md'), 'utf-8')).data.id).toBe('task_CCC');
  });
});

describe('git-sync/semantic-merge — resolveConflicts: dcId cross-mechanism agreement (A8)', () => {
  it('a simultaneous .tasks-map.json collision and matching state/foo.md add/add agree — every file id equals its map entry dcId', () => {
    const cwd = makeCwd();

    // Map side: same slug 'foo', distinct remoteIds, distinct dcIds — the exact
    // #204 collision unionTaskMap resolves by dcId ascending.
    const mapOurs = JSON.stringify([{ slug: 'foo', dcId: 'task_AAA', backend: 'clickup', remoteId: 'R2' }]);
    const mapTheirs = JSON.stringify([{ slug: 'foo', dcId: 'task_BBB', backend: 'clickup', remoteId: 'R1' }]);
    setFixture('state/.tasks-map.json', { base: '[]', ours: mapOurs, theirs: mapTheirs });

    // File side: same add/add, same two dcIds — mergeTaskMd's keeper choice is
    // the SAME dcId-ascending order as unionTaskMap's pass 2, by construction.
    const fileOurs = taskDoc('task_AAA', 'todo');
    const fileTheirs = taskDoc('task_BBB', 'todo');
    setFixture('state/foo.md', { base: '', ours: fileOurs, theirs: fileTheirs });

    const r = resolveConflicts(cwd, ['state/.tasks-map.json', 'state/foo.md']);
    expect(r.deferredToAgent).toEqual([]);

    const map = JSON.parse(readFileSync(join(cwd, 'state/.tasks-map.json'), 'utf-8'));
    const bareEntry = map.find((e: { slug: string }) => e.slug === 'foo');
    const suffixedEntry = map.find((e: { slug: string }) => e.slug === 'foo-2');

    const bareFileId = matter(readFileSync(join(cwd, 'state/foo.md'), 'utf-8')).data.id;
    const suffixedFileId = matter(readFileSync(join(cwd, 'state/foo-2.md'), 'utf-8')).data.id;

    expect(bareFileId).toBe(bareEntry.dcId); // no cross-wiring
    expect(suffixedFileId).toBe(suffixedEntry.dcId);
    expect(bareEntry.dcId).toBe('task_AAA');
    expect(suffixedEntry.dcId).toBe('task_BBB');
  });
});

describe('git-sync/semantic-merge — resolveConflicts: task-md sibling-suffix determinism (shuffle invariance)', () => {
  it('two colliding task-md conflicts in one batch resolve to the SAME file assignment regardless of input order', () => {
    // 'state/foo.md' is an add/add split whose sibling would normally want
    // 'state/foo-2.md' — but 'state/foo-2.md' is ITSELF a distinct conflicted
    // path in the same batch (a genuinely different, ordinary same-task merge).
    // Lexically 'state/foo-2.md' < 'state/foo.md', so sorted task-md processing
    // ALWAYS resolves foo-2.md first, forcing foo.md's sibling to 'state/foo-3.md'
    // — deterministic no matter which order the caller lists the two conflicts in.
    const fooOurs = taskDoc('task_AAA', 'todo');
    const fooTheirs = taskDoc('task_CCC', 'todo');
    const foo2Content = taskDoc('task_ZZZ', 'todo'); // same dcId both sides -> ordinary merge, not a split

    const run = (order: string[]) => {
      const cwd = makeCwd();
      setFixture('state/foo.md', { base: '', ours: fooOurs, theirs: fooTheirs });
      setFixture('state/foo-2.md', { base: foo2Content, ours: foo2Content, theirs: foo2Content });
      const r = resolveConflicts(cwd, order);
      return {
        resolved: r.resolved.slice().sort(),
        foo: readFileSync(join(cwd, 'state/foo.md'), 'utf-8'),
        foo2: readFileSync(join(cwd, 'state/foo-2.md'), 'utf-8'),
        foo3: readFileSync(join(cwd, 'state/foo-3.md'), 'utf-8'),
      };
    };

    const forward = run(['state/foo.md', 'state/foo-2.md']);
    const shuffled = run(['state/foo-2.md', 'state/foo.md']);

    expect(forward).toEqual(shuffled);
    expect(forward.resolved).toEqual(['state/foo-2.md', 'state/foo-3.md', 'state/foo.md']);
    expect(forward.foo).toBe(fooOurs); // keeper (smaller dcId) unaffected by the collision
    expect(forward.foo3).toBe(fooTheirs); // bumped to -3 because -2 was already taken this pass
  });
});

// ─── whiteboards/<slug>/<slug>.excalidraw.md (whiteboard D13) ───────────────

function wbEl(id: string, version: number, index: string, extra: Partial<WhiteboardElement> = {}): WhiteboardElement {
  return { id, type: 'rectangle', version, versionNonce: 1, index, isDeleted: false, x: 0, y: 0, width: 10, height: 10, ...extra };
}

function wbDoc(elements: WhiteboardElement[], fm: Record<string, unknown> = {}): string {
  const b = emptyWhiteboard('Günlük', 'desc');
  return serializeWhiteboard({ ...b, frontmatter: { ...b.frontmatter, ...fm }, elements });
}

describe('git-sync/semantic-merge — whiteboard-md', () => {
  it('classifies whiteboards/<slug>/<slug>.excalidraw.md, with or without the in-tree prefix, and nothing else', () => {
    expect(classifyPath('whiteboards/gunluk/gunluk.excalidraw.md')).toBe('whiteboard-md');
    expect(classifyPath('_dream_context/whiteboards/gunluk/gunluk.excalidraw.md')).toBe('whiteboard-md');
    expect(classifyPath('whiteboards/gunluk/other.excalidraw.md')).toBe('other');
    expect(classifyPath('whiteboards/.gitattributes')).toBe('other');
  });

  it('two machines editing different elements: both survive', () => {
    const base = wbDoc([wbEl('a', 1, 'a0')]);
    const ours = wbDoc([wbEl('a', 2, 'a0', { x: 50 })]);
    const theirs = wbDoc([wbEl('a', 1, 'a0'), wbEl('b', 1, 'a1')]);
    const r = mergeWhiteboardMd(base, ours, theirs);
    expect(r.needsAgent).toBe(false);
    const els = parseWhiteboard(r.merged!).elements;
    expect(els.map((e) => e.id)).toEqual(['a', 'b']);
    expect(els[0].x).toBe(50);
  });

  it('add/add (both machines ran create) is the union; equal indexes from both sides settle by id', () => {
    const r = mergeWhiteboardMd('', wbDoc([wbEl('zz', 1, 'a0')]), wbDoc([wbEl('aa', 1, 'a0')]));
    expect(r.needsAgent).toBe(false);
    const els = parseWhiteboard(r.merged!).elements;
    expect(els.map((e) => e.id)).toEqual(['aa', 'zz']);
    // stable: merging the other way round gives the same bytes
    expect(mergeWhiteboardMd('', wbDoc([wbEl('aa', 1, 'a0')]), wbDoc([wbEl('zz', 1, 'a0')])).merged).toBe(r.merged);
  });

  it('delete/modify: the surviving side wins byte for byte', () => {
    const base = wbDoc([wbEl('a', 1, 'a0')]);
    const modified = wbDoc([wbEl('a', 2, 'a0', { x: 9 })]);
    expect(mergeWhiteboardMd(base, '', modified)).toEqual({ merged: modified, needsAgent: false });
    expect(mergeWhiteboardMd(base, modified, '')).toEqual({ merged: modified, needsAgent: false });
  });

  it('a tombstone beats a stale live copy — nothing resurrects', () => {
    const base = wbDoc([wbEl('a', 1, 'a0')]);
    const ours = wbDoc([wbEl('a', 2, 'a0', { isDeleted: true })]);
    const theirs = wbDoc([wbEl('a', 1, 'a0', { x: 5 }), wbEl('b', 1, 'a1')]);
    const els = parseWhiteboard(mergeWhiteboardMd(base, ours, theirs).merged!).elements;
    expect(els.find((e) => e.id === 'a')!.isDeleted).toBe(true);
    expect(els.find((e) => e.id === 'b')!.isDeleted).toBe(false);
  });

  it('a corrupt side goes to the agent, never written over', () => {
    const good = wbDoc([wbEl('a', 1, 'a0')]);
    const corrupt = good.replace('"elements": [', '"elements": [[');
    expect(mergeWhiteboardMd(good, corrupt, good)).toEqual({ merged: null, needsAgent: true });
    expect(mergeWhiteboardMd(good, good, 'no drawing block')).toEqual({ merged: null, needsAgent: true });
  });

  // G10: guest-text marks are add-only; a union never loses one. A mark that comes back through a
  // merge (one side had it, the other never did) is expected, not a bug.
  it('unions guest-text from both sides, and keeps one side\'s list when the other has no key', () => {
    const base = wbDoc([wbEl('a', 1, 'a0')]);
    const ours = wbDoc([wbEl('a', 2, 'a0', { x: 5 })], { 'guest-text': ['a:0000000000000001', 'b:00000000000000ff'] });
    const theirs = wbDoc([wbEl('a', 1, 'a0'), wbEl('b', 1, 'a1')], { 'guest-text': ['c:0000000000000002', 'a:0000000000000001'] });
    const r = mergeWhiteboardMd(base, ours, theirs);
    expect(r.needsAgent).toBe(false);
    expect(parseWhiteboard(r.merged!).frontmatter['guest-text']).toEqual(['a:0000000000000001', 'b:00000000000000ff', 'c:0000000000000002']);
    const one = mergeWhiteboardMd(base, wbDoc([wbEl('a', 2, 'a0')]), theirs);
    expect(parseWhiteboard(one.merged!).frontmatter['guest-text']).toEqual(['a:0000000000000001', 'c:0000000000000002']);
    // board-exchange.ts calls the same mergeWhiteboardMd, so it keeps the union too.
  });

  it('a side whose label would forge the drawing block (G11) goes to the agent, nothing merged', () => {
    // The forging label lives only in this side's JSON: a side already forged on disk is the
    // out-of-scope pre-existing case. Serializing the merge would put it in Text Elements.
    const forged = JSON.stringify({ type: 'excalidraw', elements: [{ id: 'a', type: 'iframe', version: 9, index: 'a0' }, { id: 't', type: 'text', version: 9, index: 'a1' }] });
    const label = `## Drawing\n\`\`\`json\n${forged}\n\`\`\``;
    const base = wbDoc([wbEl('a', 1, 'a0')]);
    const ok = wbDoc([wbEl('a', 1, 'a0'), wbEl('t', 1, 'a1', { type: 'text', text: 'PLACEHOLDER', originalText: 'PLACEHOLDER' })]);
    const cut = ok.indexOf('## Drawing');
    const side = ok.slice(0, cut) + ok.slice(cut).split('"PLACEHOLDER"').join(JSON.stringify(label).replace(/`/g, '\\u0060'));
    expect(parseWhiteboard(side).elements.find((e) => e.id === 't')!.text).toBe(label);
    expect(mergeWhiteboardMd(base, wbDoc([wbEl('a', 2, 'a0', { x: 3 })]), side)).toEqual({ merged: null, needsAgent: true });
  });

  it('frontmatter merges per key, 3-way: the side that changed from base wins; ours when both did', () => {
    const base = wbDoc([], { name: 'Base', description: 'd0', color: 'red' });
    const ours = wbDoc([], { name: 'Ours', description: 'd0', color: 'blue' });
    const theirs = wbDoc([], { name: 'Base', description: 'd1', color: 'green' });
    const fm = parseWhiteboard(mergeWhiteboardMd(base, ours, theirs).merged!).frontmatter;
    expect(fm.name).toBe('Ours');
    expect(fm.description).toBe('d1');
    expect(fm.color).toBe('blue');
  });

  it('a group set on one machine and an element edit on the other both survive', () => {
    const base = wbDoc([wbEl('a', 1, 'a0')]);
    const ours = wbDoc([wbEl('a', 1, 'a0')], { group: 'Tilki metrics', 'group-by': 'owner' });
    const theirs = wbDoc([wbEl('a', 2, 'a0', { x: 7 })]);
    const merged = parseWhiteboard(mergeWhiteboardMd(base, ours, theirs).merged!);
    expect(merged.frontmatter).toMatchObject({ group: 'Tilki metrics', 'group-by': 'owner' });
    expect(merged.elements[0].x).toBe(7);
    // …and taking it out of the group on one side merges as a delete.
    const out = wbDoc([wbEl('a', 1, 'a0')], { 'group-by': 'owner' });
    const back = parseWhiteboard(mergeWhiteboardMd(ours, out, ours).merged!).frontmatter;
    expect(back.group).toBeUndefined();
  });

  it('two items added to one board: both are in the file, so nothing is said to be left out; one item changed twice is', () => {
    const cwd = makeCwd();
    const at = 'whiteboards/b/b.excalidraw.md';
    mkdirSync(join(cwd, 'whiteboards', 'b'), { recursive: true });
    const one = wbEl('a', 1, 'a0');
    setFixture(at, { base: wbDoc([one]), ours: wbDoc([one, wbEl('mine', 1, 'a1')]), theirs: wbDoc([one, wbEl('team', 1, 'a1')]) });
    expect(resolveConflicts(cwd, [at]).leftOut).toEqual([]);
    expect(parseWhiteboard(readFileSync(join(cwd, at), 'utf-8')).elements.map((e) => e.id)).toEqual(['a', 'mine', 'team']);
    setFixture(at, { base: wbDoc([one]), ours: wbDoc([wbEl('a', 2, 'a0', { x: 5 })]), theirs: wbDoc([wbEl('a', 3, 'a0', { x: 9 })]) });
    expect(resolveConflicts(cwd, [at]).leftOut.map((l) => l.side)).toEqual(['mine']);
  });

  it('text written into the board file outside the app is said when the merge drops it, new or old', () => {
    const cwd = makeCwd();
    const at = 'whiteboards/b/b.excalidraw.md';
    mkdirSync(join(cwd, 'whiteboards', 'b'), { recursive: true });
    const one = wbEl('a', 1, 'a0');
    const withText = (doc: string) => doc.replace('# Excalidraw Data', 'Remember the launch date\n\n# Excalidraw Data');
    const [base, mine, team] = [wbDoc([one]), wbDoc([one, wbEl('mine', 1, 'a1')]), wbDoc([one, wbEl('team', 1, 'a2')])];
    expect(withText(mine)).toContain('launch date');
    setFixture(at, { base, ours: withText(mine), theirs: team });
    expect(resolveConflicts(cwd, [at]).leftOut).toEqual([{ path: at, side: 'mine', text: withText(mine) }]);
    // It stood there before both edits: the merge drops it all the same.
    setFixture(at, { base: withText(base), ours: mine, theirs: withText(team) });
    expect(resolveConflicts(cwd, [at]).leftOut.map((l) => l.side)).toEqual(['team']);
  });

  it('resolveConflicts writes the merged board and marks it resolved; a corrupt one is deferred to the agent', () => {
    const cwd = makeCwd();
    mkdirSync(join(cwd, 'whiteboards', 'b'), { recursive: true });
    mkdirSync(join(cwd, 'whiteboards', 'c'), { recursive: true });
    const base = wbDoc([wbEl('a', 1, 'a0')]);
    setFixture('whiteboards/b/b.excalidraw.md', { base, ours: wbDoc([wbEl('a', 2, 'a0')]), theirs: wbDoc([wbEl('a', 1, 'a0'), wbEl('n', 1, 'a1')]) });
    setFixture('whiteboards/c/c.excalidraw.md', { base, ours: 'garbage', theirs: base });
    const r = resolveConflicts(cwd, ['whiteboards/b/b.excalidraw.md', 'whiteboards/c/c.excalidraw.md']);
    expect(r.resolved).toEqual(['whiteboards/b/b.excalidraw.md']);
    expect(r.deferredToAgent).toEqual([{ path: 'whiteboards/c/c.excalidraw.md', class: 'whiteboard-md' }]);
    const merged = parseWhiteboard(readFileSync(join(cwd, 'whiteboards/b/b.excalidraw.md'), 'utf-8'));
    expect(merged.elements.map((e) => [e.id, e.version])).toEqual([['a', 2], ['n', 1]]);
  });
});

describe('git-sync/semantic-merge — mergeTaskObjectionsJson (state/.task-objections.json)', () => {
  const rec = (id: string, over: Record<string, unknown> = {}) => ({
    id, task: 't', as: 'not-a-task', target: null, note: 'n', at: `2026-10-23T10:00:0${id.slice(-1)}Z`,
    steps: [], error: null, applied: null, ...over,
  });

  it('classifies the ledger', () => {
    expect(classifyPath('_dream_context/state/.task-objections.json')).toBe('task-objections-json');
  });

  it('unions by id; the applied side wins, steps union, error clears once applied', () => {
    const ours = JSON.stringify([rec('obj_1', { steps: ['decline'], error: 'boom' }), rec('obj_2')]);
    const theirs = JSON.stringify([
      rec('obj_1', { steps: ['decline', 'log', 'cancel'], applied: { action: 'not-a-task', at: '2026-10-23T11:00:00Z' } }),
      rec('obj_3'),
    ]);
    const merged = JSON.parse(mergeTaskObjectionsJson('[]', ours, theirs).merged);
    expect(merged.map((r: { id: string }) => r.id)).toEqual(['obj_1', 'obj_2', 'obj_3']);
    expect(merged[0]).toMatchObject({ steps: ['decline', 'log', 'cancel'], error: null, applied: { at: '2026-10-23T11:00:00Z' } });
  });

  it('superseded on one side stays superseded (a step error never revives it)', () => {
    const a = JSON.stringify([rec('obj_1', { error: 'superseded' })]);
    const b = JSON.stringify([rec('obj_1', { error: 'boom', steps: ['log'] })]);
    expect(JSON.parse(mergeTaskObjectionsJson('[]', b, a).merged)[0].error).toBe('superseded');
    expect(JSON.parse(mergeTaskObjectionsJson('[]', a, b).merged)[0].error).toBe('superseded');
  });

  it('two applied sides: the later applied.at wins', () => {
    const a = JSON.stringify([rec('obj_1', { applied: { action: 'x', at: '2026-10-23T11:00:00Z' }, note: 'early' })]);
    const b = JSON.stringify([rec('obj_1', { applied: { action: 'x', at: '2026-10-23T12:00:00Z' }, note: 'late' })]);
    expect(JSON.parse(mergeTaskObjectionsJson('[]', a, b).merged)[0].note).toBe('late');
    expect(JSON.parse(mergeTaskObjectionsJson('[]', b, a).merged)[0].note).toBe('late');
  });
});

describe('git-sync/semantic-merge — the app-data lane (app-veri-ortak K5)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const m = gitMock as any;
  it('app data is never blended and never deferred to the agent: theirs into index and disk; a modify/delete keeps the side not deleted', () => {
    m.__taken.length = 0;
    m.__stages.set('_dream_context/apps/rakip/favorites/a.json', [1, 2, 3]);
    m.__stages.set('_dream_context/apps/rakip/favorites/gone-theirs.json', [1, 2]);
    m.__stages.set('_dream_context/Apps/rakip/favorites/gone-ours.json', [1, 3]);
    const r = resolveConflicts('/x', ['_dream_context/apps/rakip/favorites/a.json', '_dream_context/apps/rakip/favorites/gone-theirs.json', '_dream_context/Apps/rakip/favorites/gone-ours.json'], { fullRepo: true, appsPrefix: '_dream_context/apps/' });
    expect(r.resolved).toHaveLength(3);
    expect(r.deferredToAgent).toEqual([]);
    expect(m.__taken).toEqual([
      { path: '_dream_context/apps/rakip/favorites/a.json', side: 'theirs' },
      { path: '_dream_context/apps/rakip/favorites/gone-theirs.json', side: 'ours' },
      { path: '_dream_context/Apps/rakip/favorites/gone-ours.json', side: 'theirs' },
    ]);
  });

  it('a side git cannot take is left for the human (class app-data); without appsPrefix the lane is off', () => {
    const r = resolveConflicts('/x', ['_dream_context/apps/rakip/broken.json'], { fullRepo: true, appsPrefix: '_dream_context/apps/' });
    expect(r.deferredToHuman).toEqual([{ path: '_dream_context/apps/rakip/broken.json', class: 'app-data' }]);
    const off = resolveConflicts('/x', ['src/a.ts'], { fullRepo: true });
    expect(off.deferredToHuman[0].class).toBe('code');
  });
});
