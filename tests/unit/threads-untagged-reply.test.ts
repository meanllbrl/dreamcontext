/**
 * A reply with no `@` in a thread (owner 2026-12-24): it goes to the agent he LAST gave a job
 * there, else to the post's author as before. Invented projects, scratch HOME.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/threads-untagged-home-`);
});

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resetSuperIndex, superIdOfMember, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { createAgent } from '../../src/lib/agents/store.js';
import * as handoff from '../../src/lib/threads/handoff.js';

const { _resetHandoffEvents, listThreadTargets, sayToChannel, sayToThread, threadPostVerb } = handoff;
const HOME = homedir();
let projects: string;
let root: string;

type Mention = { target: string; intent: 'job' | 'fyi' };

function writeSuper(name: string, on: boolean): string {
  const r = join(projects, name, '_dream_context');
  mkdirSync(join(r, 'state'), { recursive: true });
  writeFileSync(join(r, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: `sup-${name}`, enabled: on }));
  return r;
}

/** Two messages never share a millisecond. */
const tick = () => new Promise((r) => setTimeout(r, 4));
async function say(ref: string, text: string, mentions?: Mention[], phone?: { exposed: string[] }): Promise<string[] | string> {
  await tick();
  const out = await sayToThread({ ref, text, via: 'composer', ...(mentions ? { mentions } : {}), ...(phone ? { phone } : {}) });
  if (!out.ok) return out.error;
  return (out.result.handoffs as { target: string; state: string }[]).map((h) => `${h.target} ${h.state}`);
}
async function ownPost(mentions?: Mention[]): Promise<string> {
  const out = await sayToChannel({ channel: null, text: 'look at this', via: 'composer', ...(mentions ? { mentions } : {}) });
  if (!out.ok) throw new Error(out.message);
  return String(out.result.ref);
}
async function superPost(): Promise<string> {
  const out = await threadPostVerb({ who: { vault: 'orchard', contextRoot: root }, superId: 'main' as const, state: emptySuperState() }, { title: 'Release is out' });
  if (!out.ok) throw new Error(out.message);
  return String(out.result.ref);
}

beforeEach(() => {
  resetSuperIndex();
  _resetSuperInbox();
  _resetHandoffEvents();
  projects = join(HOME, `projects-${Math.random().toString(36).slice(2)}`);
  rmSync(join(HOME, '.dreamcontext'), { recursive: true, force: true });
  root = writeSuper('orchard', true);
  writeSuper('lantern', true);
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: ['orchard', 'lantern'].map((n) => ({ name: n, path: join(projects, n) })) }));
  createAgent(root, { slug: 'scout', title: 'Scout', prompt: 'You watch onboarding.' }, { approve: { now: new Date() } });
});
afterEach(() => { rmSync(projects, { recursive: true, force: true }); });

describe('a reply that names no one', () => {
  it('under his own message goes to the agent he named there, and to the next one once he names another', async () => {
    const ref = await ownPost([{ target: 'super:orchard', intent: 'job' }]);
    expect(await say(ref, 'start with this')).toEqual(['super:orchard queued']);
    expect(await say(ref, 'you too', [{ target: 'member:orchard/scout', intent: 'job' }])).toEqual(['member:orchard/scout queued']);
    expect(await say(ref, 'go on')).toEqual(['member:orchard/scout queued']);
  });

  it('an FYI moves nothing; with nobody named at all it still reaches no one', async () => {
    const ref = await ownPost([{ target: 'super:orchard', intent: 'job' }]);
    await say(ref, 'so you know', [{ target: 'member:orchard/scout', intent: 'fyi' }]);
    expect(await say(ref, 'go on')).toEqual(['super:orchard queued']);
    expect(await say(await ownPost(), 'nobody here')).toEqual([]);
  });

  it('on an agent\'s post: its author, until he gives someone else a job there', async () => {
    const ref = await superPost();
    expect(await say(ref, 'thanks')).toEqual(['super:orchard queued']);
    await say(ref, 'look', [{ target: 'member:orchard/scout', intent: 'job' }]);
    expect(await say(ref, 'go on')).toEqual(['member:orchard/scout queued']);
  });

  it('a closed target is refused as itself, never handed to another', async () => {
    const ref = await ownPost([{ target: 'super:orchard', intent: 'job' }]);
    writeSuper('orchard', false);
    resetSuperIndex();
    expect(await say(ref, 'go on')).toEqual(['super:orchard refused']);
  });

  it('a phone without that project is refused, nothing goes elsewhere', async () => {
    const ref = await superPost();
    await say(ref, 'look', [{ target: 'super:lantern', intent: 'job' }]);
    expect(await say(ref, 'go on', undefined, { exposed: ['orchard'] })).toBe('phone_unavailable');
  });

  it('a global agent\'s own post lists that agent in "this thread", and the server says it is the author', async () => {
    mkdirSync(join(HOME, '.dreamcontext', 'agents'), { recursive: true });
    writeFileSync(join(HOME, '.dreamcontext', 'agents', 'scribe.md'), '---\nname: scribe\n---\nA global helper.\n');
    const out = await threadPostVerb({ who: { vault: 'orchard', contextRoot: root }, superId: superIdOfMember('scribe'), state: emptySuperState() }, { title: 'Draft is up' });
    if (!out.ok) throw new Error(out.message);
    const ref = String(out.result.ref);
    expect(handoff.replyTargetsOf(ref)).toMatchObject({ targets: ['global:scribe'], authorTarget: 'global:scribe' });
    const rows = await listThreadTargets({ postRef: ref });
    expect(rows.filter((r) => r.group === 'thread').map((r) => r.target)).toEqual(['global:scribe']);
  });

  it('the server says who that is, and puts everyone he talked to in "this thread"', async () => {
    const ref = await ownPost([{ target: 'super:orchard', intent: 'job' }]);
    await say(ref, 'so you know', [{ target: 'member:orchard/scout', intent: 'fyi' }]);
    const reply = handoff.replyTargetsOf(ref);
    expect(reply.targets).toEqual(['super:orchard']);
    const rows = await listThreadTargets({ postRef: ref, inThread: reply.handed });
    expect(rows.filter((r) => r.group === 'thread').map((r) => r.target).sort()).toEqual(['member:orchard/scout', 'super:orchard']);
  });
});
