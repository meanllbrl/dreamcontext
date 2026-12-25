/**
 * One message of his, sent twice under the same id (the answer was lost on the way, he pressed Try
 * again, the window reloaded): the server takes it once. One entry, one job, the same answer.
 * Invented project ("orchard"), scratch HOME.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/threads-say-once-home-`);
});

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { readSuperState, resetSuperIndex, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { appendPostEntry } from '../../src/lib/automations/threads.js';
import { _resetHandoffEvents } from '../../src/lib/threads/handoff.js';
import { buildThreadsFeed, readThreadDetail } from '../../src/lib/threads/feed.js';
import { THREADS_HANDLERS } from '../../src/server/routes/threads.js';

const HOME = homedir();
const KEY = 'c3'.repeat(32);
const ID = '7f1c2a34-0000-4000-8000-00000000abcd';
let projects: string;
let root: string;
let ref: string;

const req = () => ({
  headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', [OWNER_KEY_HEADER]: KEY },
  url: '/', method: 'POST', socket: { remoteAddress: '127.0.0.1' },
}) as unknown as IncomingMessage;
async function say(body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
  const out = { status: 0, json: {} as Record<string, unknown> };
  const res = { headersSent: false, writeHead: (s: number) => { out.status = s; }, setHeader: () => {}, end: (b?: string) => { out.json = b ? JSON.parse(b) : {}; } };
  await THREADS_HANDLERS.say(req(), res as unknown as ServerResponse, body, {});
  return out;
}
const jobs = async () => (await readSuperState(root)).queue.filter((q) => q.kind === 'thread-job');
const his = () => (readThreadDetail(ref, { home: HOME })?.entries ?? []).filter((e) => (e as { kind?: string }).kind === 'user');

beforeEach(() => {
  resetSuperIndex();
  _resetSuperInbox();
  _resetHandoffEvents();
  setOwnerKey(KEY);
  rmSync(join(HOME, '.dreamcontext'), { recursive: true, force: true });
  projects = join(HOME, `p-${Math.random().toString(36).slice(2)}`);
  root = join(projects, 'orchard', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sup-orchard', enabled: true }));
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'orchard', path: join(projects, 'orchard') }] }));
  ref = `orchard:_super:${appendPostEntry(root, '_super', { role: 'agent', text: 'Body.', title: 'Plan for the launch' }).runId}`;
});
afterEach(() => { rmSync(projects, { recursive: true, force: true }); });

describe('the same message twice', () => {
  it('after its answer was lost: no second job, no second line, the first answer again', async () => {
    const first = await say({ ref, sayId: ID, text: 'Ship it on Monday.', intent: 'job' });
    const again = await say({ ref, sayId: ID, text: 'Ship it on Monday.', intent: 'job' });
    expect(first.status).toBe(202);
    expect(again).toEqual(first);
    expect(await jobs()).toHaveLength(1);
    expect(his()).toHaveLength(1);
  });
  it('while the first is still being taken: both get the one answer', async () => {
    const [a, b] = await Promise.all([1, 2].map(() => say({ ref, sayId: ID, text: 'Ship it on Monday.', intent: 'job' })));
    expect(b).toEqual(a);
    expect(await jobs()).toHaveLength(1);
  });
  it('his own channel message: one post', async () => {
    for (let i = 0; i < 2; i++) expect((await say({ channel: null, sayId: ID, text: 'Refunds look odd', intent: 'job' })).status).toBe(202);
    expect(buildThreadsFeed({ home: HOME }).posts.filter((p) => p.author.kind === 'owner')).toHaveLength(1);
  });
  it('a refused one is not remembered: sent again it is judged again', async () => {
    expect((await say({ ref: 'orchard:_super:nope', sayId: ID, text: 'Ship it', intent: 'job' })).status).toBe(404);
    expect((await say({ ref, sayId: ID, text: 'Ship it', intent: 'job' })).status).toBe(202);
    expect(await jobs()).toHaveLength(1);
  });
  it('two messages with the same words, and a window that names no id, are each taken', async () => {
    await say({ ref, sayId: ID, text: 'Again', intent: 'job' });
    await say({ ref, sayId: `${ID.slice(0, -1)}e`, text: 'Again', intent: 'job' });
    await say({ ref, text: 'Again', intent: 'job' });
    expect(his()).toHaveLength(3);
  });
  it('an id that is not one is refused before anything is written', async () => {
    expect((await say({ ref, sayId: '../x', text: 'Ship it', intent: 'job' })).status).toBe(400);
    expect(his()).toHaveLength(0);
  });
});
