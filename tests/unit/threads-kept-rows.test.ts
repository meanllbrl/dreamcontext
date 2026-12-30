/**
 * The picker's rows are kept between asks and built again only when a file they come from changed
 * (owner 2026-12-26: Threads froze as a post opened). Invented projects, scratch HOME.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/threads-kept-home-`);
});

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createAgent, setAgentCallEnabled } from '../../src/lib/agents/store.js';
import { SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { _resetKept, keptBuilds, keptFor } from '../../src/lib/threads/kept-rows.js';
import { listThreadTargets, planTarget, sayToChannel, sayToThread } from '../../src/lib/threads/handoff.js';
import { buildThreadsFeed, readThreadDetail } from '../../src/lib/threads/feed.js';

const HOME = homedir();
let projects: string;
const brain = (name: string): string => join(projects, name, '_dream_context');
const superOn = (name: string, on: boolean, note = ''): void =>
  writeFileSync(join(brain(name), SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: `sup-${name}`, enabled: on, note }));

beforeEach(() => {
  rmSync(join(HOME, '.dreamcontext'), { recursive: true, force: true });
  projects = join(HOME, `p-${Math.random().toString(36).slice(2)}`);
  for (const n of ['orchard', 'lantern']) { mkdirSync(join(brain(n), 'state'), { recursive: true }); superOn(n, true); }
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: ['orchard', 'lantern'].map((n) => ({ name: n, path: join(projects, n) })) }));
  createAgent(brain('orchard'), { slug: 'scout', title: 'Scout', prompt: 'You watch.' }, { approve: { now: new Date() } });
  _resetKept();
});
afterEach(() => { rmSync(projects, { recursive: true, force: true }); });

const row = async (target: string) => (await listThreadTargets()).find((r) => r.target === target);

describe('the kept rows', () => {
  it('a second ask builds nothing and says the same', async () => {
    const first = await listThreadTargets();
    const built = keptBuilds();
    expect(built).toBeGreaterThan(0);
    expect(await listThreadTargets()).toEqual(first);
    expect(keptBuilds()).toBe(built);
  });

  it('a post groups its own copy: the next ask is not marked by it', async () => {
    const mine = await listThreadTargets({ postRef: 'orchard:scout:2026-12-06T10:00:00.000Z' });
    expect(mine.find((r) => r.target === 'member:orchard/scout')?.group).toBe('thread');
    expect((await row('member:orchard/scout'))?.group).toBe('team');
  });

  it('a member turned off is off in the very next ask, and only its project is read again', async () => {
    expect((await row('member:orchard/scout'))?.available).toBe(true);
    const built = keptBuilds();
    setAgentCallEnabled(brain('orchard'), 'scout', false);
    expect((await row('member:orchard/scout'))?.available).toBe(false);
    expect(keptBuilds()).toBe(built + 1);
    // A send never trusts the list.
    expect((await planTarget('member:orchard/scout', null)).ok).toBe(false);
  });

  it('an approval taken back shows at once', async () => {
    expect((await row('member:orchard/scout'))?.available).toBe(true);
    writeFileSync(join(HOME, '.dreamcontext', 'automations.json'), JSON.stringify({ projects: {} }));
    expect((await row('member:orchard/scout'))?.available).toBe(false);
  });

  it('a new member and a Super turned off show at once', async () => {
    await listThreadTargets();
    createAgent(brain('lantern'), { slug: 'quill', title: 'Quill', prompt: 'You write.' }, { approve: { now: new Date() } });
    superOn('orchard', false, 'off now');
    expect(await row('member:lantern/quill')).toBeDefined();
    expect((await row('super:orchard'))?.available).toBe(false);
    expect((await row('super:lantern'))?.available).toBe(true);
  });

  it('posts, runs and the same approvals written again build nothing', async () => {
    await listThreadTargets();
    const built = keptBuilds();
    for (const d of ['posts', 'threads', 'output', 'cache']) {
      mkdirSync(join(brain('orchard'), 'automations', d), { recursive: true });
      writeFileSync(join(brain('orchard'), 'automations', d, 'x.json'), '{}');
    }
    const reg = join(HOME, '.dreamcontext', 'automations.json');
    writeFileSync(reg, readFileSync(reg, 'utf8'));
    await listThreadTargets();
    expect(keptBuilds()).toBe(built);
  });

  it('an answer read with something missing, or a build that threw, is for that ask alone', async () => {
    expect(await keptFor('k', 's', async () => ({ value: 1, whole: false }))).toBe(1);
    await expect(keptFor('k', 's', async () => { throw new Error('EMFILE'); })).rejects.toThrow('EMFILE');
    expect(await keptFor('k', 's', async () => ({ value: 2, whole: true }))).toBe(2);
    expect(await keptFor('k', 's', async () => ({ value: 3, whole: true }))).toBe(2);
  });
});

describe('a message keeps the id its window gave it', () => {
  const [A, B] = ['aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'];
  it('his channel message and his words under it come back with their ids, in the feed and on the page', async () => {
    const post = await sayToChannel({ channel: null, vault: 'orchard', text: 'See [the plan](https://x.io/p) today', sayId: A, via: 'composer' });
    if (!post.ok) throw new Error(post.message);
    const ref = String(post.result.ref);
    const under = await sayToThread({ ref, text: 'yes', sayId: B, via: 'composer' });
    expect(under.ok).toBe(true);
    const row = buildThreadsFeed().posts.find((p) => p.ref === ref);
    expect(row?.sayId).toBe(A);
    expect(row?.said.map((x) => x.sayId)).toEqual([B]);
    expect(readThreadDetail(ref)?.entries.flatMap((e) => (e.sayId ? [e.sayId] : []))).toEqual([A, B]);
  });
  it('an id of another shape is never stored', async () => {
    const post = await sayToChannel({ channel: null, vault: 'orchard', text: 'hello', sayId: '../x', via: 'composer' });
    if (!post.ok) throw new Error(post.message);
    expect(readThreadDetail(String(post.result.ref))?.entries[0].sayId).toBeUndefined();
  });
});
