/**
 * Threads C3/C5 (server side): who a hand-off reaches and how it is refused, the writer's own-vault
 * rule, and the Global team home refusal. Invented projects ("orchard", "lantern"), scratch HOME.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/threads-handoff-home-`);
});

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resetSuperIndex, sanitizeSuperState, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { buildThreadsFeed } from '../../src/lib/threads/feed.js';
import {
  GLOBAL_HOME_REFUSAL, LONG_REPORT, _resetHandoffEvents, authorOfSuper, cleanIntent, globalVaultFor, inGlobalHome, listThreadTargets, planTarget, sayToThread, threadPostVerb, threadReplyVerb,
} from '../../src/lib/threads/handoff.js';

const HOME = homedir();
let projects: string;

function vault(name: string, superOn = false): string {
  const project = join(projects, name);
  const root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  if (superOn) writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: `sup-${name}`, enabled: true }));
  return root;
}
function register(...names: string[]): void {
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: names.map((n) => ({ name: n, path: join(projects, n) })) }));
}
function globalAgent(slug: string): void {
  mkdirSync(join(HOME, '.dreamcontext', 'agents'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agents', `${slug}.md`), `---\nname: ${slug}\n---\nA global helper.\n`);
}

beforeEach(() => {
  resetSuperIndex();
  _resetSuperInbox();
  _resetHandoffEvents();
  projects = join(HOME, `projects-${Math.random().toString(36).slice(2)}`);
  mkdirSync(projects, { recursive: true });
  rmSync(join(HOME, '.dreamcontext'), { recursive: true, force: true });
});
afterEach(() => { rmSync(projects, { recursive: true, force: true }); });

describe('authors and the Global team home', () => {
  it('main writes as _super, a member as its slug', () => {
    expect(authorOfSuper('main')).toBe('_super');
    expect(authorOfSuper('m:scout' as never)).toBe('scout');
  });

  it('a Super in the Global team home is refused with the one line, nothing written', async () => {
    const c = { who: { vault: '__global__', contextRoot: join(HOME, '.dreamcontext', 'global-team', '_dream_context') }, superId: 'm:helper' as never, state: emptySuperState() };
    expect(inGlobalHome(c)).toBe(true);
    const post = await threadPostVerb(c, { title: 'Weekly numbers' });
    expect(post).toMatchObject({ ok: false, status: 403, message: GLOBAL_HOME_REFUSAL });
    const reply = await threadReplyVerb(c, { ref: 'orchard:_super:2026-12-06T10:00:00.000Z', text: 'done' });
    expect(reply).toMatchObject({ ok: false, status: 403, message: GLOBAL_HOME_REFUSAL });
  });

  it('a post needs a title, and a body over 2000 characters is refused with the long-report line', async () => {
    const root = vault('orchard', true);
    register('orchard');
    const c = { who: { vault: 'orchard', contextRoot: root }, superId: 'main' as const, state: emptySuperState() };
    expect(await threadPostVerb(c, {})).toMatchObject({ ok: false, status: 400 });
    expect(await threadPostVerb(c, { title: 'Report', body: 'x'.repeat(2001) })).toMatchObject({ ok: false, status: 400, message: LONG_REPORT });
    expect(await threadPostVerb(c, { title: 'Report', kind: 'gossip' })).toMatchObject({ ok: false, status: 400 });
    // An older agent's retired kind is published as an ordinary post, never refused.
    expect(await threadPostVerb(c, { title: 'Raise the price?', kind: 'needs-yes' })).toMatchObject({ ok: true });
  });

  it('a post is written into the caller\'s own vault and answers its ref', async () => {
    const root = vault('orchard', true);
    register('orchard');
    const c = { who: { vault: 'orchard', contextRoot: root }, superId: 'main' as const, state: emptySuperState() };
    const out = await threadPostVerb(c, { title: 'Release 0.51 shipped', body: 'Notes attached.', kind: 'announcement' });
    expect(out.ok).toBe(true);
    if (out.ok) expect(String(out.result.ref)).toMatch(/^orchard:_super:\d{4}-\d{2}-\d{2}T/);
  });

  it('a post prunes session-post day files older than 90 days, in a vault with no automations', async () => {
    const root = vault('orchard', true);
    register('orchard');
    const dir = join(root, 'automations', 'posts', '_super');
    mkdirSync(dir, { recursive: true });
    const old = join(dir, '2020-01-01.md');
    writeFileSync(old, '---\nslug: _super\ndate: 2020-01-01\nversion: 1\n---\n\n');
    const c = { who: { vault: 'orchard', contextRoot: root }, superId: 'main' as const, state: emptySuperState() };
    const out = await threadPostVerb(c, { title: 'Fresh report' });
    expect(out.ok).toBe(true);
    expect(existsSync(old)).toBe(false);
  });

  it('a reply is refused on another author\'s post without an open thread-job', async () => {
    const root = vault('orchard', true);
    register('orchard', 'lantern');
    vault('lantern', true);
    const c = { who: { vault: 'orchard', contextRoot: root }, superId: 'main' as const, state: emptySuperState() };
    const out = await threadReplyVerb(c, { ref: 'lantern:_super:2026-12-06T10:00:00.000Z', text: 'here you go' });
    expect(out).toMatchObject({ ok: false, status: 403, error: 'not_your_thread' });
  });
});

describe('target resolution (C5)', () => {
  it('super:<vault> reaches an enabled main record; off and unknown projects are refused with one line', async () => {
    vault('orchard', true);
    vault('lantern', false);
    register('orchard', 'lantern');
    expect(await planTarget('super:orchard', null)).toMatchObject({ ok: true, vault: 'orchard', superId: 'main' });
    expect(await planTarget('super:lantern', null)).toMatchObject({ ok: false, line: "lantern's Super Agent is off" });
    expect(await planTarget('super:nowhere', null)).toMatchObject({ ok: false });
  });

  it('member:<vault>/<slug> refuses a member that is not there', async () => {
    vault('orchard', true);
    register('orchard');
    const out = await planTarget('member:orchard/ghost', null);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.line).toMatch(/No AI Team member "ghost" in orchard/);
  });

  it('global:<slug>: missing agent refused; no project yet refused; the post\'s vault first, else the first registered', async () => {
    expect(await planTarget('global:nobody', null)).toMatchObject({ ok: false, line: 'No global agent "nobody" on this Mac' });
    globalAgent('scribe');
    register();
    expect(await planTarget('global:scribe', null)).toMatchObject({ ok: false, line: 'Not in a project yet' });
    vault('orchard');
    const second = vault('lantern');
    register('orchard', 'lantern');
    expect(globalVaultFor('scribe', 'lantern')?.name).toBe('lantern');
    expect(globalVaultFor('scribe', null)?.name).toBe('orchard');
    // A project member of the same name shadows the global agent there.
    mkdirSync(join(second, 'agents'), { recursive: true });
    writeFileSync(join(second, 'agents', 'scribe.md'), '---\nname: scribe\n---\nlocal\n');
    expect(globalVaultFor('scribe', 'lantern')?.name).toBe('orchard');
  });

  it('never resolves to the Global team home', async () => {
    globalAgent('scribe');
    register();
    const plan = await planTarget('global:scribe', '__global__');
    expect(plan.ok).toBe(false);
    expect(plan.vault).toBeNull();
  });

  it('an unknown target shape is refused', async () => {
    expect(await planTarget('everyone', null)).toMatchObject({ ok: false });
  });

  it('the picker on a phone lists exposed projects only and no global agent', async () => {
    vault('orchard', true);
    vault('lantern', true);
    register('orchard', 'lantern');
    globalAgent('scribe');
    const desk = await listThreadTargets();
    expect(desk.map((t) => t.target)).toEqual(expect.arrayContaining(['super:orchard', 'super:lantern', 'global:scribe']));
    const phone = await listThreadTargets({ phone: { exposed: ['orchard'] } });
    expect(phone.map((t) => t.target)).toContain('super:orchard');
    expect(phone.some((t) => t.project === 'lantern')).toBe(false);
    expect(phone.some((t) => t.kind === 'global')).toBe(false);
    // The name is the agent's alone; the project rides `project` (the UI joins them once).
    expect(desk.find((t) => t.target === 'super:orchard')).toMatchObject({ name: 'Super Agent', project: 'orchard' });
  });

  it('the post\'s author sits in the "This thread" group', async () => {
    vault('orchard', true);
    register('orchard');
    const rows = await listThreadTargets({ postRef: 'orchard:_super:2026-12-06T10:00:00.000Z' });
    expect(rows.find((r) => r.target === 'super:orchard')?.group).toBe('thread');
  });
});

describe('say refusals before any write', () => {
  it('an unknown post is 404; a phone on a project it does not have is 403', async () => {
    vault('orchard', true);
    register('orchard');
    expect(await sayToThread({ ref: 'nowhere:_super:2026-12-06T10:00:00.000Z', text: 'hi', via: 'composer' })).toMatchObject({ ok: false, status: 404 });
    const c = { who: { vault: 'orchard', contextRoot: join(projects, 'orchard', '_dream_context') }, superId: 'main' as const, state: emptySuperState() };
    const post = await threadPostVerb(c, { title: 'A plan' });
    if (!post.ok) throw new Error(post.message);
    const out = await sayToThread({ ref: String(post.result.ref), text: 'hi', via: 'phone', phone: { exposed: [] } });
    expect(out).toMatchObject({ ok: false, status: 403, error: 'phone_unavailable' });
  });

  it('a long voice note goes whole: kept under the post, and handed to the agent with every word', async () => {
    const root = vault('orchard', true);
    register('orchard');
    const c = { who: { vault: 'orchard', contextRoot: root }, superId: 'main' as const, state: emptySuperState() };
    const post = await threadPostVerb(c, { title: 'A plan' });
    if (!post.ok) throw new Error(post.message);
    const words = Array.from({ length: 700 }, (_, i) => `Cümle ${i}: uzun bir ses kaydı.`).join(' ');
    expect(words.length).toBeGreaterThan(20_000);
    const out = await sayToThread({ ref: String(post.result.ref), text: words, via: 'phone', phone: { exposed: ['orchard'] } });
    if (!out.ok) throw new Error(out.message);
    expect(buildThreadsFeed().posts[0]!.said.map((s) => s.text)).toEqual([words]);
    // Read back from disk, as after a restart: the job still carries his words.
    const raw = JSON.parse(readFileSync(join(root, SUPER_STATE_REL), 'utf-8')) as { queue: unknown[] };
    expect(raw.queue.length).toBeGreaterThan(0);
    const job = sanitizeSuperState(raw).queue.find((q) => q.kind === 'thread-job');
    expect(job?.owner?.own).toBe(words);
  });

  it('a later message hands the thread over: the long note he left earlier still arrives with every word', async () => {
    const root = vault('orchard', true);
    register('orchard');
    const c = { who: { vault: 'orchard', contextRoot: root }, superId: 'main' as const, state: emptySuperState() };
    const post = await threadPostVerb(c, { title: 'A plan' });
    if (!post.ok) throw new Error(post.message);
    const words = Array.from({ length: 700 }, (_, i) => `Cümle ${i}: uzun bir ses kaydı.`).join(' ');
    const say = async (text: string) => {
      const out = await sayToThread({ ref: String(post.result.ref), text, via: 'phone', phone: { exposed: ['orchard'] } });
      if (!out.ok) throw new Error(out.message);
    };
    await say(words);
    await say('bunu yap');
    const raw = JSON.parse(readFileSync(join(root, SUPER_STATE_REL), 'utf-8')) as { queue: unknown[] };
    const later = sanitizeSuperState(raw).queue.filter((q) => q.kind === 'thread-job').find((q) => q.owner?.own === 'bunu yap');
    expect(later?.text).toContain(words);
    // Finished, it keeps neither the quote nor the long words: the record stays small.
    const closed = sanitizeSuperState({ ...raw, queue: (raw.queue as object[]).map((q) => ({ ...q, state: 'done' })) }).queue.filter((q) => q.kind === 'thread-job');
    expect(closed).toHaveLength(2);
    expect(JSON.stringify(closed).length).toBeLessThan(4_000);
  });

  it('bad mentions are refused', async () => {
    vault('orchard', true);
    register('orchard');
    const c = { who: { vault: 'orchard', contextRoot: join(projects, 'orchard', '_dream_context') }, superId: 'main' as const, state: emptySuperState() };
    const post = await threadPostVerb(c, { title: 'A plan' });
    if (!post.ok) throw new Error(post.message);
    const out = await sayToThread({ ref: String(post.result.ref), text: 'hi', via: 'composer', mentions: 'super:orchard' });
    expect(out).toMatchObject({ ok: false, status: 400 });
  });
});

describe('the chosen intent (say body)', () => {
  it('absent means job; job and fyi pass; anything else is refused', () => {
    expect(cleanIntent(undefined)).toBe('job');
    expect(cleanIntent(null)).toBe('job');
    expect(cleanIntent('job')).toBe('job');
    expect(cleanIntent('fyi')).toBe('fyi');
    for (const bad of ['FYI', '', 'later', 0, true, {}, []]) expect(cleanIntent(bad), JSON.stringify(bad)).toBeNull();
  });

  it('say refuses a bad intent with 400 invalid_args before any write', async () => {
    vault('orchard', true);
    register('orchard');
    const c = { who: { vault: 'orchard', contextRoot: join(projects, 'orchard', '_dream_context') }, superId: 'main' as const, state: emptySuperState() };
    const post = await threadPostVerb(c, { title: 'A plan' });
    if (!post.ok) throw new Error(post.message);
    const out = await sayToThread({ ref: String(post.result.ref), text: 'hi', via: 'composer', intent: 'urgent' });
    expect(out).toMatchObject({ ok: false, status: 400, error: 'invalid_args' });
  });
});

describe('members and global agents through the server (criteria 2, 5, 7)', () => {
  it('a member and a global agent post through thread-post; the feed names each by its own kind', async () => {
    const root = vault('orchard', true);
    register('orchard');
    createAgent(root, { slug: 'scout', title: 'Scout', prompt: 'You watch onboarding.' }, { approve: { now: new Date() } });
    globalAgent('scribe');
    const asMember = { who: { vault: 'orchard', contextRoot: root }, superId: 'm:scout' as never, state: emptySuperState() };
    const asGlobal = { who: { vault: 'orchard', contextRoot: root }, superId: 'm:scribe' as never, state: emptySuperState() };
    const m = await threadPostVerb(asMember, { title: 'Onboarding drop-off report' });
    const g = await threadPostVerb(asGlobal, { title: 'Memory quality: 78%' });
    expect(m.ok && String(m.result.ref)).toMatch(/^orchard:scout:/);
    expect(g.ok && String(g.result.ref)).toMatch(/^orchard:scribe:/);
    const posts = buildThreadsFeed({ home: HOME }).posts;
    expect(posts.find((p) => p.title === 'Onboarding drop-off report')?.author).toMatchObject({ kind: 'member', slug: 'scout' });
    expect(posts.find((p) => p.title === 'Memory quality: 78%')?.author).toMatchObject({ kind: 'global', slug: 'scribe' });
  });

  it('a plain reply on a member\'s own post is a job handed to that member\'s Super', async () => {
    const root = vault('orchard', true);
    register('orchard');
    createAgent(root, { slug: 'scout', title: 'Scout', prompt: 'You watch onboarding.' }, { approve: { now: new Date() } });
    const asMember = { who: { vault: 'orchard', contextRoot: root }, superId: 'm:scout' as never, state: emptySuperState() };
    const post = await threadPostVerb(asMember, { title: 'Onboarding drop-off report' });
    if (!post.ok) throw new Error(post.message);
    const out = await sayToThread({ ref: String(post.result.ref), text: 'Check step 4 again', via: 'composer' });
    expect(out.ok).toBe(true);
    if (out.ok) {
      const hs = out.result.handoffs as Array<{ target: string; state: string }>;
      expect(hs).toHaveLength(1);
      expect(hs[0]).toMatchObject({ target: 'member:orchard/scout', state: 'queued' });
    }
  });
});
