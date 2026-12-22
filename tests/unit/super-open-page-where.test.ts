/**
 * Owner 2026-12-06: the Super said "rapor ekranında açık" while his panel still showed the tab he
 * had opened himself, and no chip came under the answer. Its `super open web` answer said nothing
 * about where the report was, and the Super's `| grep` left only `"container": {` of it, so the
 * chat had no record to draw the chip from either.
 *  - a page that cannot take his panel waits as its own tab (a queue item) and says so;
 *  - a page put side by side says it is a tab beside his, never that it is open;
 *  - the show verbs print one line, so a grep keeps the whole answer and the chip.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-open-where-home-`);
});

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState, passOwnerShown, queueCards, type SuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { handleSuperVerb } from '../../src/server/routes/super.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { formatResult } from '../../src/cli/commands/super.js';
import { cardsOfCall } from '../../dashboard/src/lib/turnCards.js';

let dir: string;
let root: string;
const SUPER = 'sup-where';
const JOB = 'child-settings-1';
const CHAT = 'chat-settings';
const MINE = 'web-mine';
const REPORT = '_dream_context/tmp/super/finans/rapor.html';
let token = '';
const savedDesktop = process.env.DREAMCONTEXT_DESKTOP;

function makeVault(view: SuperState['view']): void {
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(root, 'tmp', 'super', 'finans'), { recursive: true });
  writeFileSync(join(dir, 'acme', REPORT), '<h1>rapor</h1>');
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({
    ...emptySuperState(), session: SUPER, enabled: true, view,
    children: { [JOB]: { sessionId: JOB, brief: 'settings screen', adopted: false, startedAt: 1 } },
    containers: [
      { id: CHAT, kind: 'chat', ref: JOB, shape: 'tall', place: 'float', title: 'Ayarlar ekranı kodu' },
      { id: MINE, kind: 'web', ref: '_dream_context/tmp/super/finans/onceki.html', shape: 'wide', size: 'large', place: 'float', title: 'Önceki rapor' },
    ],
  }));
  token = mintWindowToken({ send: () => true, vault: 'acme', contextRoot: root, sessionId: SUPER, mode: 'super' }).token;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'super-open-where-'));
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
  resetWindowControl();
  process.env.DREAMCONTEXT_DESKTOP = '1';
});
afterEach(() => {
  if (savedDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedDesktop;
  rmSync(dir, { recursive: true, force: true });
});

function req(body: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  return r;
}
function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}
async function openReport(): Promise<Record<string, unknown>> {
  const r = res();
  await handleSuperVerb(req({ kind: 'web', refs: [REPORT], asIs: true, title: 'Finans: bugün ↔ yeni tasarım' }, { 'x-dreamcontext-window-token': token }), r, { verb: 'open' });
  expect(r.status).toBe(200);
  return (r.json.result ?? r.json) as Record<string, unknown>;
}

describe('super open web: the answer says where the page is for the owner', () => {
  it('his own side by side chat stays; the report waits as its own tab and the answer says NOT on his screen', async () => {
    makeVault({ mode: 'half', card: CHAT, by: 'owner', ownerAt: Date.now() });
    const out = await openReport();
    const where = out.where as { tab: string; note: string; at?: number };
    expect(where.tab).toBe('waiting');
    expect(where.note).toMatch(/NOT on his screen/);
    expect(where.note).toMatch(/never that it is open/);
    const s = await readSuperState(root);
    expect(s.view).toMatchObject({ mode: 'half', card: CHAT });
    const id = (out.container as { id: string }).id;
    expect(s.presentQueue?.items.map((i) => i.cards)).toEqual([[id]]);
    // Opened again: the same waiting tab, never a second one.
    await openReport();
    expect((await readSuperState(root)).presentQueue?.items).toHaveLength(1);
    // His own arrangement is over (the stage floats): opened again, it goes side by side and its
    // waiting tab passes, never two tabs of the same report.
    const raw = JSON.parse(readFileSync(join(root, SUPER_STATE_REL), 'utf-8')) as SuperState;
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...raw, view: { mode: 'float' } }));
    resetSuperIndex();
    const again = await openReport();
    const s2 = await readSuperState(root);
    expect(s2.view).toMatchObject({ mode: 'half', card: (again.container as { id: string }).id });
    expect(s2.presentQueue?.items ?? []).toEqual([]);
    expect((again.where as { tab: string }).tab).toBe('side');
  });

  it('a page HE put side by side stays; the Super\'s page waits as its own dotted tab beside it', async () => {
    makeVault({ mode: 'half', card: MINE, by: 'owner', ownerAt: Date.now() });
    const out = await openReport();
    const id = (out.container as { id: string }).id;
    const s = await readSuperState(root);
    expect(s.view).toMatchObject({ mode: 'half', card: MINE, by: 'owner' });
    expect(s.presentQueue?.items.map((i) => i.cards)).toEqual([[id]]);
    expect((out.where as { tab: string; note: string }).tab).toBe('waiting');
    expect((out.where as { note: string }).note).toMatch(/NOT on his screen/);
    // The explicit `half` verb keeps his page too: the same waiting tab, never a second one.
    const r = res();
    await handleSuperVerb(req({ container: id }, { 'x-dreamcontext-window-token': token }), r, { verb: 'half' });
    expect(r.status).toBe(200);
    const h = (r.json.result ?? r.json) as Record<string, unknown>;
    expect((h.where as { tab: string }).tab).toBe('waiting');
    const s2 = await readSuperState(root);
    expect(s2.view).toMatchObject({ mode: 'half', card: MINE, by: 'owner' });
    expect(s2.presentQueue?.items).toHaveLength(1);
    // `half` on his own page itself leaves his mark: it stays his.
    await handleSuperVerb(req({ container: MINE }, { 'x-dreamcontext-window-token': token }), res(), { verb: 'half' });
    expect((await readSuperState(root)).view).toMatchObject({ mode: 'half', card: MINE, by: 'owner' });
  });

  it('a page the SUPER put side by side is still replaced by its next page', async () => {
    makeVault({ mode: 'half', card: MINE });
    const out = await openReport();
    const id = (out.container as { id: string }).id;
    expect((await readSuperState(root)).view).toMatchObject({ mode: 'half', card: id });
    expect((out.where as { tab: string }).tab).toBe('side');
  });

  it('a free stage: side by side, and the answer still never says it is in front of him', async () => {
    makeVault({ mode: 'float' });
    const out = await openReport();
    const id = (out.container as { id: string }).id;
    expect((await readSuperState(root)).view).toMatchObject({ mode: 'half', card: id });
    const where = out.where as { tab: string; note: string };
    expect(where.tab).toBe('side');
    expect(where.note).toMatch(/tab beside his/);
    expect((await readSuperState(root)).presentQueue?.items ?? []).toEqual([]);
  });
});

describe('queueCards', () => {
  it('appends without showing, counting a presentation on screen that is not a queue item', () => {
    const s = { ...emptySuperState(), view: { mode: 'present' as const, cards: ['a'] } };
    const r = queueCards(s, ['b']);
    expect(r).toMatchObject({ shown: false, at: 2, of: 2 });
    expect(s.view).toEqual({ mode: 'present', cards: ['a'] });
  });
  it('the waiting page leaves once he puts it side by side himself (its chip): never two tabs', () => {
    const s = { ...emptySuperState(), view: { mode: 'float' as const } };
    queueCards(s, ['web-1']);
    s.view = { mode: 'half', card: 'web-1', by: 'owner', ownerAt: Date.now() } as SuperState['view'];
    expect(passOwnerShown(s)).toBe(true);
    expect(s.presentQueue?.items).toEqual([]);
  });
});

describe('the show verbs print one line, so a filtered answer keeps its chip', () => {
  const answer = {
    container: { id: 'web-1', kind: 'web', ref: REPORT, title: 'Finans' },
    containers: [{ id: 'web-1', kind: 'web', ref: REPORT, title: 'Finans' }],
    view: { mode: 'half', card: 'web-1' }, window: 'sent',
  };
  it('open is one line; state stays indented', () => {
    expect(formatResult('open', answer).split('\n')).toHaveLength(1);
    expect(formatResult('state', answer).split('\n').length).toBeGreaterThan(1);
  });
  it('the field grep still yields the card the chat draws under the answer', () => {
    const grep = (text: string) => text.split('\n').filter((l) => /"state"|note|error|queued|container/.test(l)).join('\n');
    const command = `dreamcontext super open web ${REPORT} --title "Finans" 2>&1 | grep -E '"state"|note|error|queued|container'`;
    const before = cardsOfCall({ name: 'Bash', input: { command }, status: 'done', result: grep(formatResult('state', answer)) });
    expect(before).toBeNull();
    const after = cardsOfCall({ name: 'Bash', input: { command }, status: 'done', result: grep(formatResult('open', answer)) });
    expect(after?.ids).toEqual(['web-1']);
    expect(after?.known['web-1']?.title).toBe('Finans');
  });
});
