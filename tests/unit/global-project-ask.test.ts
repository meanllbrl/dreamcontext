/**
 * `super project <project> <job>` (owner 14 Dec: "global team'deki agent neden iş yapamıyor veya
 * paslayamıyor"): a global member's OWN chat in the Global team runs the owner's job in a project
 * without him moving.
 *
 *  - the job lands as a `request` (global) in the member's own Super IN THAT PROJECT, born there;
 *  - its turn there says it is the owner's job from the Global chat, with no extra approval;
 *  - its `team done` comes back to the Global chat as ONE `project-result` event, never to main;
 *  - refused from a project chat (main or member), for a project this Mac lacks, and for the
 *    Global home itself;
 *  - the Global chat's briefing names the command and never sends the owner off.
 *
 * Scratch HOME and vaults only.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const HOME = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  const home = fs.realpathSync(fs.mkdtempSync(`${os.tmpdir()}/global-project-ask-home-`));
  process.env.HOME = home;
  return home;
});

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import {
  GLOBAL_REQUEST_LAST_LINE, PROJECT_RESULT_LINE, _resetSuperInbox, _superInboxDrained, setMemberGateForTest, superBatchText, superEventText, wireSuperInbox, writeSuper,
} from '../../src/lib/super/inbox.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { handleSuperVerb, superVerbRefusal } from '../../src/server/routes/super.js';
import { createAgent, createGlobalAgent } from '../../src/lib/agents/store.js';
import { addVault, listVaults, removeVault } from '../../src/lib/vaults.js';
import { _resetDelegating } from '../../src/lib/super/delegating.js';
import { _resetOwnerQuestions } from '../../src/lib/super/owner-question.js';
import { GLOBAL_HOME_BRIEFING, globalTeamContextRoot } from '../../src/lib/global-team/home.js';

const HOME_CTX = globalTeamContextRoot(HOME);
const PROJECT = join(HOME, 'projects', 'Second-brain');
const PROJECT_CTX = join(PROJECT, '_dream_context');
const HOME_SESSION = 'sess-global-mira';
const MAIN = 'sess-main-sb';
const PROMPT = 'You help with any project.';

function req(body: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(body === undefined ? '' : JSON.stringify(body)); });
  return r;
}
function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}
const tokenFor = (contextRoot: string, vault: string, sessionId: string, superId?: 'main' | `m:${string}`) =>
  mintWindowToken({ send: () => true, vault, contextRoot, sessionId, mode: 'super', ...(superId ? { superId } : {}) }).token;
const homeToken = () => tokenFor(HOME_CTX, '__global__', HOME_SESSION, 'm:mira');
async function verb(token: string, name: string, body: Record<string, unknown> = {}) {
  const r = res();
  await handleSuperVerb(req(body, { 'x-dreamcontext-window-token': token }), r, { verb: name });
  return r;
}

beforeEach(async () => {
  rmSync(join(HOME, '.dreamcontext'), { recursive: true, force: true });
  rmSync(PROJECT, { recursive: true, force: true });
  mkdirSync(join(PROJECT_CTX, 'state'), { recursive: true });
  mkdirSync(join(HOME_CTX, 'state'), { recursive: true });
  for (const v of listVaults(HOME)) removeVault(v.name, HOME);
  addVault('Second-brain', PROJECT, HOME);
  process.env.DREAMCONTEXT_DESKTOP = '1';
  resetWindowControl();
  resetSuperIndex();
  _resetSuperInbox();
  _resetChatRegistry();
  _resetDelegating();
  _resetOwnerQuestions();
  setMemberGateForTest(null);
  wireSuperInbox();
  writeFileSync(join(PROJECT_CTX, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: MAIN, enabled: true }));
  createGlobalAgent({ slug: 'mira', title: 'Mira', prompt: PROMPT }, { approve: { now: new Date() } });
  // The member's own Global team chat (its record in the home).
  await writeSuper(HOME_CTX, 'm:mira', (s) => { s.session = HOME_SESSION; s.enabled = true; });
});
afterEach(async () => {
  await _superInboxDrained();
  setMemberGateForTest(null);
});

describe('a global member runs the owner\'s job in a project from its Global team chat', () => {
  it('the job becomes a global request in the member\'s own Super in that project, and its turn says it is the owner\'s', async () => {
    const r = await verb(homeToken(), 'project-ask', { project: 'second-brain', text: 'Add a weekly review note to the brain.' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const out = r.json.result as { project: string; request: string; status: string; note: string };
    expect(out).toMatchObject({ project: 'Second-brain', status: 'started' });
    expect(out.note).toContain('Second-brain');
    const there = await readSuperState(PROJECT_CTX, 'm:mira');
    expect(there.enabled).toBe(true);
    expect(there.session).toBeTruthy();
    const q = there.queue.find((x) => x.id === out.request)!;
    expect(q).toMatchObject({ kind: 'request', global: true, text: 'Add a weekly review note to the brain.' });
    const turn = superEventText(PROJECT_CTX, there, q, Date.now(), 'b-1');
    expect(turn).toMatch(new RegExp(`^- item=${q.id} event=request from=global-chat$`, 'm'));
    expect(turn).toContain(GLOBAL_REQUEST_LAST_LINE);
    expect(turn).not.toContain('not the owner\'s');
    // Main gave nothing: no team job on the project's Super.
    expect((await readSuperState(PROJECT_CTX)).team).toHaveLength(0);
  });

  it('a folder path finds the project too, and the same open job is never sent twice', async () => {
    const a = await verb(homeToken(), 'project-ask', { project: '~/projects/Second-brain', text: 'Fix the README.' });
    expect(a.status, JSON.stringify(a.json)).toBe(200);
    const b = await verb(homeToken(), 'project-ask', { project: 'Second-brain', text: 'Fix the README.' });
    expect(b.status).toBe(200);
    expect(b.json.result).toMatchObject({ repeated: true, request: (a.json.result as { request: string }).request });
    expect((await readSuperState(PROJECT_CTX, 'm:mira')).queue.filter((q) => q.kind === 'request')).toHaveLength(1);
  });

  it('its team done comes back to the Global chat as ONE project-result event, never to main', async () => {
    const a = await verb(homeToken(), 'project-ask', { project: 'Second-brain', text: 'Write the weekly review.' });
    const request = (a.json.result as { request: string }).request;
    const session = (await readSuperState(PROJECT_CTX, 'm:mira')).session as string;
    const done = await verb(tokenFor(PROJECT_CTX, 'Second-brain', session, 'm:mira'), 'team-done', { item: request, result: 'Weekly review written to knowledge/weekly-review.md.' });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    await vi.waitFor(async () => {
      const home = await readSuperState(HOME_CTX, 'm:mira');
      expect(home.queue.filter((q) => q.kind === 'project-result')).toHaveLength(1);
    });
    const home = await readSuperState(HOME_CTX, 'm:mira');
    const item = home.queue.find((q) => q.kind === 'project-result')!;
    expect(item.project).toEqual({ name: 'Second-brain', request, done: true });
    const text = superBatchText(HOME_CTX, home, [item], 'b-r');
    expect(text).toMatch(new RegExp(`^- item=${item.id} event=project-result project=Second-brain request=${request} status=done$`, 'm'));
    expect(text).toContain('Result: Weekly review written to knowledge/weekly-review.md.');
    expect(text).toContain(PROJECT_RESULT_LINE);
    const main = await readSuperState(PROJECT_CTX);
    expect(main.queue.some((q) => q.kind === 'done' || q.kind === 'member-note')).toBe(false);
  });

  it('refused from a project chat, for a project this Mac lacks, and for the Global home itself', async () => {
    expect(superVerbRefusal('main', 'project-ask')).toMatchObject({ error: 'global_only' });
    createAgent(PROJECT_CTX, { slug: 'rota', title: 'Rota', prompt: PROMPT }, { approve: { now: new Date() } });
    await writeSuper(PROJECT_CTX, 'm:rota', (s) => { s.session = 'sess-rota'; s.enabled = true; });
    const fromMember = await verb(tokenFor(PROJECT_CTX, 'Second-brain', 'sess-rota', 'm:rota'), 'project-ask', { project: 'Second-brain', text: 'x' });
    expect(fromMember.status).toBe(403);
    expect(fromMember.json).toMatchObject({ error: 'global_only' });
    const unknown = await verb(homeToken(), 'project-ask', { project: 'Nowhere', text: 'x' });
    expect(unknown.status).toBe(404);
    expect(String(unknown.json.message)).toContain('Second-brain');
    const self = await verb(homeToken(), 'project-ask', { project: join(HOME, '.dreamcontext', 'global-team'), text: 'x' });
    expect(self.status).toBe(404);
    const empty = await verb(homeToken(), 'project-ask', { project: 'Second-brain', text: '  ' });
    expect(empty.status).toBe(400);
  });

  it('a project agent with the same slug shadows the member there: refused, nothing queued', async () => {
    mkdirSync(join(PROJECT_CTX, 'agents'), { recursive: true });
    writeFileSync(join(PROJECT_CTX, 'agents', 'mira.md'), '---\nname: mira\n---\nA project agent.\n');
    const r = await verb(homeToken(), 'project-ask', { project: 'Second-brain', text: 'Do it.' });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: 'slug_taken' });
    expect((await readSuperState(PROJECT_CTX, 'm:mira')).queue).toHaveLength(0);
  });

  it('the Global chat\'s briefing names the command and never sends the owner off to do it', () => {
    expect(GLOBAL_HOME_BRIEFING).toContain('dreamcontext super project <project>');
    expect(GLOBAL_HOME_BRIEFING).toContain('never send the owner off');
    expect(GLOBAL_HOME_BRIEFING).not.toContain('give the owner its link');
  });
});
