/**
 * Threads: the owner's OWN channel message (`sayToChannel`, `POST /api/threads/say` with `channel`
 * and no `ref`). It is a post of `_owner` in the request's project; each `@` is handed over on the
 * same path as his words under a post; with no `@` it goes to no one. Invented projects
 * ("orchard", "lantern"), scratch HOME.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/threads-channel-say-home-`);
});

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resetSuperIndex, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { appendPostEntry, OWNER_POST_AUTHOR } from '../../src/lib/automations/threads.js';
import { buildThreadsFeed, readThreadDetail } from '../../src/lib/threads/feed.js';
import { _resetHandoffEvents, sayToChannel, sayToThread } from '../../src/lib/threads/handoff.js';

const HOME = homedir();
let projects: string;

function vault(name: string, superOn = false): string {
  const root = join(projects, name, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  if (superOn) writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: `sup-${name}`, enabled: true }));
  return root;
}
function register(...names: string[]): void {
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: names.map((n) => ({ name: n, path: join(projects, n) })) }));
}
const ownerPosts = () => buildThreadsFeed({ home: HOME }).posts.filter((p) => p.author.kind === 'owner');

beforeEach(() => {
  resetSuperIndex();
  _resetSuperInbox();
  _resetHandoffEvents();
  projects = join(HOME, `projects-${Math.random().toString(36).slice(2)}`);
  mkdirSync(projects, { recursive: true });
  rmSync(join(HOME, '.dreamcontext'), { recursive: true, force: true });
});
afterEach(() => { rmSync(projects, { recursive: true, force: true }); });

describe('his own channel message', () => {
  it('with no @ it is his post in the project, goes to no one, its first line shown once', async () => {
    vault('orchard', true);
    register('orchard');
    const out = await sayToChannel({ vault: 'orchard', channel: null, text: 'Refunds look odd\nBoth were annual plans.', via: 'composer' });
    expect(out).toMatchObject({ ok: true, status: 202 });
    if (!out.ok) return;
    expect(String(out.result.ref)).toMatch(/^orchard:_owner:/);
    expect(out.result.handoffs).toEqual([]);
    const [p] = ownerPosts();
    expect(p).toMatchObject({ ref: out.result.ref, project: 'orchard', title: 'Refunds look odd', body: 'Both were annual plans.', handed: [], unread: false });
    expect(p.author).toMatchObject({ kind: 'owner', slug: OWNER_POST_AUTHOR });
    expect(p.author.face).toBeUndefined();
    // His message is the post, never a line under it.
    expect(p.said).toEqual([]);
  });

  it('each @ is handed over as a job on the same path: a member here and another project\'s Super', async () => {
    const root = vault('orchard', true);
    vault('lantern', true);
    register('orchard', 'lantern');
    createAgent(root, { slug: 'scout', title: 'Scout', prompt: 'You watch onboarding.' }, { approve: { now: new Date() } });
    const out = await sayToChannel({
      vault: 'orchard', channel: null, text: '@Scout and @SuperAgent-lantern: why did signups drop?', via: 'composer',
      mentions: [{ target: 'member:orchard/scout' }, { target: 'super:lantern', intent: 'fyi' }],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const hs = out.result.handoffs as Array<{ target: string; state: string }>;
    expect(hs.map((h) => [h.target, h.state])).toEqual([['member:orchard/scout', 'queued'], ['super:lantern', 'queued']]);
    const d = readThreadDetail(String(out.result.ref), { home: HOME });
    expect(d?.entries[0]).toMatchObject({ kind: 'user', handoffs: [{ target: 'member:orchard/scout', intent: 'job' }, { target: 'super:lantern', intent: 'fyi' }] });
    expect(d?.handed.map((h) => ('target' in h ? h.state : 'hidden'))).toEqual(['queued', 'queued']);
  });

  it('an unknown channel lands in All with the notice', async () => {
    vault('orchard', true);
    register('orchard');
    const out = await sayToChannel({ vault: 'orchard', channel: 'nowhere', text: 'hello', via: 'composer' });
    expect(out).toMatchObject({ ok: true, result: { channel: null } });
    if (out.ok) expect(String(out.result.notice ?? '')).not.toBe('');
  });

  it('refusals write nothing: no project, an unknown one, empty, too long, a bad intent or bad mentions', async () => {
    vault('orchard', true);
    register('orchard');
    expect(await sayToChannel({ vault: 'elsewhere', channel: null, text: 'hi', via: 'composer' })).toMatchObject({ ok: false, status: 400, error: 'no_vault' });
    expect(await sayToChannel({ vault: 'orchard', channel: null, text: '   ', via: 'composer' })).toMatchObject({ ok: false, status: 400 });
    expect(await sayToChannel({ vault: 'orchard', channel: null, text: 'x'.repeat(65_537), via: 'composer' })).toMatchObject({ ok: false, status: 400 });
    expect(await sayToChannel({ vault: 'orchard', channel: null, text: 'hi', intent: 'maybe', via: 'composer' })).toMatchObject({ ok: false, status: 400 });
    expect(await sayToChannel({ vault: 'orchard', channel: null, text: 'hi', mentions: 'super:orchard', via: 'composer' })).toMatchObject({ ok: false, status: 400 });
    expect(ownerPosts()).toEqual([]);
  });

  it('a phone keeps it to exposed projects and no global agent', async () => {
    vault('orchard', true);
    vault('lantern', true);
    register('orchard', 'lantern');
    const phone = { exposed: ['orchard'] };
    expect(await sayToChannel({ vault: 'lantern', channel: null, text: 'hi', via: 'phone', phone })).toMatchObject({ ok: false, status: 403 });
    expect(await sayToChannel({ vault: 'orchard', channel: null, text: '@SuperAgent-lantern hi', mentions: [{ target: 'super:lantern' }], via: 'phone', phone })).toMatchObject({ ok: false, status: 403 });
    expect(await sayToChannel({ vault: 'orchard', channel: null, text: '@scribe hi', mentions: [{ target: 'global:scribe' }], via: 'phone', phone })).toMatchObject({ ok: false, status: 403 });
    expect(ownerPosts()).toEqual([]);
    expect(await sayToChannel({ vault: 'orchard', channel: null, text: 'from the phone', via: 'phone', phone })).toMatchObject({ ok: true, status: 202 });
  });

  it('from the Threads window (no project named): kept where the first named agent lives, else the first project', async () => {
    vault('orchard', true);
    vault('lantern', true);
    register('orchard', 'lantern');
    const tagged = await sayToChannel({ vault: null, channel: null, text: '@SuperAgent-lantern why?', mentions: [{ target: 'super:lantern' }], via: 'composer' });
    expect(tagged).toMatchObject({ ok: true, status: 202 });
    if (tagged.ok) expect(String(tagged.result.ref)).toMatch(/^lantern:_owner:/);
    const plain = await sayToChannel({ vault: null, channel: null, text: 'just a note', via: 'composer' });
    if (plain.ok) expect(String(plain.result.ref)).toMatch(/^orchard:_owner:/);
    else throw new Error(plain.message);
    // A phone never keeps it in a project not on the phone.
    const phone = { exposed: ['lantern'] };
    const ph = await sayToChannel({ vault: null, channel: null, text: 'from the phone', via: 'phone', phone });
    if (ph.ok) expect(String(ph.result.ref)).toMatch(/^lantern:_owner:/);
    else throw new Error(ph.message);
    // Nothing registered: nowhere to keep it.
    register();
    expect(await sayToChannel({ vault: null, channel: null, text: 'hi', via: 'composer' })).toMatchObject({ ok: false, status: 400, error: 'no_vault' });
  });

  it('a plain reply under his own message goes to no one (no author to answer it)', async () => {
    vault('orchard', true);
    register('orchard');
    const out = await sayToChannel({ vault: 'orchard', channel: null, text: 'A note to self', via: 'composer' });
    if (!out.ok) throw new Error(out.message);
    const reply = await sayToThread({ ref: String(out.result.ref), text: 'and one more thing', via: 'composer' });
    expect(reply).toMatchObject({ ok: true, result: { handoffs: [] } });
    const d = readThreadDetail(String(out.result.ref), { home: HOME });
    expect(d?.entries.filter((e) => e.kind === 'user').map((e) => e.text)).toEqual(['A note to self', 'and one more thing']);
  });
});

describe('the store keeps _owner his', () => {
  it('only a user entry opens an _owner post, and only _owner opens a post with one', () => {
    const root = vault('orchard');
    expect(() => appendPostEntry(root, OWNER_POST_AUTHOR, { role: 'agent', title: 'Pretending', text: 'x' })).toThrow();
    expect(() => appendPostEntry(root, '_super', { role: 'user', title: 'Pretending', text: 'x' })).toThrow();
    expect(() => appendPostEntry(root, OWNER_POST_AUTHOR, { role: 'user', text: 'x', replyTo: 'orchard:_super:2026-12-06T10:00:00.000Z' })).toThrow();
    expect(appendPostEntry(root, OWNER_POST_AUTHOR, { role: 'user', title: 'Mine', text: 'Mine' })).toMatchObject({ kind: 'user', title: 'Mine' });
  });
});
