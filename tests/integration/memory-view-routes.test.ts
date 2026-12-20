/**
 * The memory routes of the app (plan hafiza-v2-arayuz D12, C3-C5; criteria 1, 3, 5-7). Fictional vault
 * Orchard: Ayla (owner, this Mac's person) and Kerem.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { loadFold, resetRecordsMemo, writeRecord, RECORDS_REL } from '../../src/lib/records-store.js';
import {
  deriveAll, ensureMeFile, newEventId, newRuleId, projectStoreRef, readStore, writeStore, type RuleRecord,
} from '../../src/lib/rules-store.js';
import { memoryViewHandlers as H, knowledgeRel } from '../../src/server/routes/memory-view.js';
import { handleLearnedKeep } from '../../src/server/routes/learned.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';
import { OWNER_PAGE_HEADERS } from '../helpers/owner-page.js';
import { markPhoneSocket } from '../../src/server/phone-origin.js';
import { claudeProjectDirName } from '../../src/lib/transcript-sessions.js';
import { resetChatMemoryCache } from '../../src/lib/chat-memory.js';

let tmp: string;
let home: string;
let root: string;
const saved: Record<string, string | undefined> = {};
const KEYS = ['HOME', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'DREAMCONTEXT_PERSON', 'DREAMCONTEXT_LEARN_JUDGE', 'DREAMCONTEXT_DESKTOP'];

beforeEach(() => {
  resetRecordsMemo();
  for (const k of KEYS) saved[k] = process.env[k];
  tmp = mkdtempSync(join(tmpdir(), 'dc-memory-routes-'));
  home = join(tmp, 'home');
  root = join(tmp, 'orchard', '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'people'), { recursive: true });
  mkdirSync(join(root, 'knowledge', 'patterns'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(root, 'core', '0.soul.md'), '---\nname: orchard\n---\n\nOrchard grows apples.\n');
  writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({
    version: 1,
    people: {
      'ayla-test': { name: 'Ayla Test', emails: ['ayla@orchard.test'], role: 'owner' },
      'kerem-test': { name: 'Kerem Test', emails: ['kerem@orchard.test'] },
    },
  }));
  ensureMeFile(home, 'ayla@orchard.test');
  process.env.HOME = home;
  process.env.DREAMCONTEXT_PERSON = 'ayla-test';
  process.env.DREAMCONTEXT_LEARN_JUDGE = 'off';
  // The server was started from a Claude Code terminal: the owner's click must still write as him.
  process.env.CLAUDECODE = '1';
  process.env.CLAUDE_CODE_SESSION_ID = 'sess-terminal';
});

afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(tmp, { recursive: true, force: true });
});

function req(body: unknown = {}, headers: Record<string, string> = OWNER_PAGE_HEADERS, url = '/', socket: object = { remoteAddress: '127.0.0.1' }): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket, method: 'POST', url });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  return r;
}
type Res = ServerResponse & { status: number; json: Record<string, any> };
function res(): Res {
  const out = { status: 0, json: {} } as Res;
  (out as any).writeHead = (s: number) => { out.status = s; };
  (out as any).setHeader = () => {};
  (out as any).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}
async function call(h: (typeof H)[keyof typeof H], body: unknown = {}, params: Record<string, string> = {}, opts: { headers?: Record<string, string>; url?: string; socket?: object } = {}): Promise<Res> {
  const out = res();
  await h(req(body, opts.headers ?? OWNER_PAGE_HEADERS, opts.url, opts.socket), out, params, root);
  return out;
}

const v2 = () => writeMemoryV2Mark(root, { by: 'test' });

describe('V1 brain (criterion 1)', () => {
  it('every GET answers { version: 1 } only, every POST refuses and writes nothing', async () => {
    for (const h of [H.handleStart, H.handleRecords, H.handleRules, H.handlePaths, H.handleExplore, H.handleChats]) {
      const r = await call(h);
      expect(r.status).toBe(200);
      expect(r.json).toEqual({ version: 1 });
    }
    expect((await call(H.handleRecord, {}, { id: 'r-x' })).json).toEqual({ version: 1 });
    expect((await call(H.handleChatTrace, {}, { id: '11111111-2222-4333-8444-555555555555' })).json).toEqual({ version: 1 });
    const w = await call(H.handleWrite, { text: 'Apples ship Mondays', kind: 'fact' });
    expect(w.status).toBe(409);
    expect(w.json.message).toMatch(/memory V1/);
    expect((await call(H.handleNewRule, { text: 'x', scope: 'project' })).status).toBe(409);
    expect(() => readFileSync(join(root, RECORDS_REL))).toThrow();
  });
});

describe('V2 brain', () => {
  beforeEach(v2);

  it('a write is refused off the owner\'s page', async () => {
    const r = await call(H.handleWrite, { text: 'Apples ship Mondays', kind: 'fact' }, {}, { headers: {} });
    expect(r.status).toBe(403);
    expect((await call(H.handleRetire, { because: 'x' }, { id: 'r-a' }, { headers: {} })).status).toBe(403);
    expect((await call(H.handleNewRule, { text: 'x', scope: 'project' }, {}, { headers: {} })).status).toBe(403);
    expect((await call(H.handleFileTags, { rel: 'knowledge/a.md', paths: ['design/ui'] }, {}, { headers: {} })).status).toBe(403);
  });

  it('a record from the dialog is the owner\'s even with CLAUDECODE set; only me is his; a twin confirms; a change supersedes with its reason (criterion 3)', async () => {
    const a = await call(H.handleWrite, { text: 'App addresses: 10 live per Mac', kind: 'value', scope: 'project' });
    expect(a.status).toBe(200);
    expect(a.json.action).toBe('write');
    const id = String(a.json.id);
    const ev = loadFold(root).fold.events.find((e) => e.id === id)!;
    expect(ev.by).toBe('person:ayla-test');
    expect(ev.session).toBeUndefined();
    const me = await call(H.handleWrite, { text: 'I read screens on the phone first', kind: 'fact', scope: 'me' });
    expect(me.json.scope).toBe('person:ayla-test');
    const twin = await call(H.handleWrite, { text: 'App addresses: 10 live per Mac.', kind: 'value', scope: 'project' });
    expect(twin.json.action).toBe('confirm');
    const noWhy = await call(H.handleWrite, { text: 'App addresses: 25 live per Mac', kind: 'value', supersedes: id });
    expect(noWhy.status).toBe(409);
    const ch = await call(H.handleWrite, { text: 'App addresses: 25 live per Mac', kind: 'value', supersedes: id, because: 'shared Apps' });
    expect(ch.json).toMatchObject({ action: 'supersede', target: id });
    const d = await call(H.handleRecord, {}, { id: String(ch.json.id) });
    expect(d.json.record.history.map((h: { text: string }) => h.text)).toEqual(['App addresses: 25 live per Mac', 'App addresses: 10 live per Mac']);
  });

  it('retire keeps the record under Replaced with its reason (criterion 4)', async () => {
    writeRecord(root, { text: 'Pears ship Fridays', kind: 'fact', by: 'agent', id: 'r-pear' });
    expect((await call(H.handleRetire, {}, { id: 'r-pear' })).status).toBe(400);
    const r = await call(H.handleRetire, { because: 'no more pears' }, { id: 'r-pear' });
    expect(r.status).toBe(200);
    const rows = (await call(H.handleRecords)).json.rows as Array<{ id: string; status: string; retired?: string }>;
    expect(rows.find((x) => x.id === 'r-pear')).toMatchObject({ status: 'replaced', retired: 'no more pears' });
    const ev = loadFold(root).fold.events.filter((e) => e.id === 'r-pear' && e.ev === 'supersede');
    expect(ev[0]!.by).toBe('person:ayla-test');
  });

  it('a record of another person never reaches this gate, and cannot be retired from here (criterion 5)', async () => {
    writeRecord(root, { text: 'Kerem works from Izmir', kind: 'fact', by: 'person:kerem-test', scope: 'person:kerem-test', id: 'r-kerem' });
    const all = JSON.stringify([(await call(H.handleRecords)).json, (await call(H.handleRecord, {}, { id: 'r-kerem' })).json, (await call(H.handleStart)).json]);
    expect(all).not.toMatch(/Izmir/);
    expect((await call(H.handleRecord, {}, { id: 'r-kerem' })).status).toBe(404);
    expect((await call(H.handleRetire, { because: 'x' }, { id: 'r-kerem' })).status).toBe(404);
  });

  it('a sleep check and an alert open by their own ids; replacing follows retire\'s rule (review r1)', async () => {
    writeRecord(root, { text: 'Every Monday: is the beta cut green?', kind: 'check', by: 'sleep', id: 'check:0a1b2c3d4e.2' });
    writeRecord(root, { text: 'Which phone keyboard rule stays?', kind: 'alert', by: 'sleep', id: 'alert:check:check:0a1b2c3d4e:2026-12-17T04:00:00.000Z' });
    writeRecord(root, { text: 'Kerem works from Izmir', kind: 'fact', by: 'person:kerem-test', scope: 'person:kerem-test', id: 'r-kerem' });
    const c = await call(H.handleRecord, {}, { id: 'check:0a1b2c3d4e.2' });
    expect(c.status).toBe(200);
    expect(c.json.record.kind).toBe('check');
    const a = await call(H.handleRecord, {}, { id: 'alert:check:check:0a1b2c3d4e:2026-12-17T04:00:00.000Z' });
    expect(a.status).toBe(200);
    expect((await call(H.handleRecord, {}, { id: 'r/../x' })).status).toBe(400);
    const overAlert = await call(H.handleWrite, { text: 'Keep both', kind: 'fact', supersedes: 'alert:check:check:0a1b2c3d4e:2026-12-17T04:00:00.000Z', because: 'x' });
    expect(overAlert.status).toBe(409);
    const overKerem = await call(H.handleWrite, { text: 'Kerem moved', kind: 'fact', supersedes: 'r-kerem', because: 'x' });
    expect(overKerem.status).toBe(404);
  });

  it('start: the session view has a core; the sub-agent view has none', async () => {
    writeRecord(root, { text: 'Apples ship Mondays', kind: 'fact', by: 'agent', id: 'r-a' });
    const s = await call(H.handleStart, {}, {}, { url: '/api/memory/start?view=session' });
    expect(s.json.version).toBe(2);
    expect(s.json.core.lines.map((l: { id: string }) => l.id)).toEqual(['r-a']);
    const sub = await call(H.handleStart, {}, {}, { url: '/api/memory/start?view=subagent' });
    expect(sub.json.view).toBe('subagent');
    expect(sub.json.core).toBeUndefined();
  });

  it('a new rule goes through learn as the owner\'s and is in force; a proposed rule is listed and Keep works (criterion 6)', async () => {
    const r = await call(H.handleNewRule, { text: 'Reports open with the numbers', scope: 'project', paths: ['presentation/report'] });
    expect(r.status).toBe(200);
    expect(r.json.status).toBe('active');
    const stored = deriveAll(readStore(projectStoreRef(root, home)));
    expect(stored.map((v) => v.headline)).toContain('Reports open with the numbers');
    expect(stored.find((v) => v.id === r.json.id)!.created.by).toBe('owner');
    const p: RuleRecord = {
      id: newRuleId(), scope: 'project', created: { at: '2026-12-02T09:00:00.000Z', by: 'agent', person: '' },
      events: [{ eid: newEventId(), at: '2026-12-02T09:00:00.000Z', op: 'create', by: 'agent', conversation: 'c1', status: 'proposed', headline: 'Short reports', text: 'Short reports', quotes: [{ text: 'kısa rapor', turn: '', via: '', occasion: '' }] }],
    };
    writeStore(projectStoreRef(root, home), { version: 1, rules: [...readStore(projectStoreRef(root, home)).rules, p] });
    const list = (await call(H.handleRules)).json;
    expect(list.counts.proposed).toBe(1);
    const keep = res();
    await handleLearnedKeep(req({}), keep, { id: p.id }, root);
    expect(keep.json.card.status).toBe('active');
    expect((await call(H.handleRules)).json.counts.proposed).toBe(0);
    expect((await call(H.handleNewRule, { text: 'x', scope: 'team' })).status).toBe(400);
  });

  it('a knowledge file\'s reach is rewritten in its frontmatter; outside knowledge/ or a link is refused (criterion 7)', async () => {
    const file = join(root, 'knowledge', 'patterns', 'checkout.md');
    writeFileSync(file, '---\nname: Checkout safety\ntags: [git]\n---\n\nNever stash bare.\n');
    const r = await call(H.handleFileTags, { rel: 'knowledge/patterns/checkout.md', paths: ['engineering/release'] });
    expect(r.status).toBe(200);
    expect(r.json.entry.paths).toEqual(['engineering/release']);
    expect(r.json.entry.body).toBe('\nNever stash bare.\n');
    expect(readFileSync(file, 'utf-8')).toMatch(/paths:/);
    writeFileSync(join(root, 'core', 'x.md'), 'x');
    expect((await call(H.handleFileTags, { rel: 'core/x.md', paths: ['engineering/release'] })).status).toBe(400);
    expect((await call(H.handleFileTags, { rel: 'knowledge/../core/x.md', paths: ['engineering/release'] })).status).toBe(400);
    symlinkSync(join(root, 'core', 'x.md'), join(root, 'knowledge', 'link.md'));
    expect((await call(H.handleFileTags, { rel: 'knowledge/link.md', paths: ['engineering/release'] })).status).toBe(400);
    expect(knowledgeRel(root, 'knowledge/patterns/checkout.md')).toBe('patterns/checkout');
  });

  it('an empty V2 brain answers empty lists, not an error (criterion 8)', async () => {
    const recs = await call(H.handleRecords);
    expect(recs.json).toMatchObject({ version: 2, rows: [], counts: { all: 0 } });
    const rules = await call(H.handleRules);
    expect(rules.json).toMatchObject({ version: 2, groups: [], counts: { all: 0 } });
  });
});

describe('Core as one explorer (plan core-tek-ekran C1, C3)', () => {
  const ID = '11111111-2222-4333-8444-555555555555';
  const RUN = '22222222-2222-4333-8444-555555555555';
  let projDir: string;
  beforeEach(() => {
    v2();
    resetChatMemoryCache();
    projDir = join(home, '.claude', 'projects', claudeProjectDirName(join(tmp, 'orchard')));
    mkdirSync(projDir, { recursive: true });
    const lines = [
      { type: 'user', timestamp: '2026-12-20T10:00:00.000Z', cwd: join(tmp, 'orchard'), sessionId: ID, message: { role: 'user', content: 'Count the crates' } },
      { type: 'attachment', timestamp: '2026-12-20T10:00:01.000Z', attachment: { type: 'hook_success', hookEvent: 'UserPromptSubmit', content: '- Release from main only [ab12cd34ef, this project]\n- `r-kerem` Kerem works from Izmir' } },
    ];
    writeFileSync(join(projDir, `${ID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  });

  it('the index carries what this person may see, never another person\'s record (criterion 3)', async () => {
    writeRecord(root, { text: 'Kerem works from Izmir', kind: 'fact', by: 'person:kerem-test', scope: 'person:kerem-test', id: 'r-kerem' });
    writeRecord(root, { text: 'Apples ship on Mondays', kind: 'fact', by: 'agent', id: 'r-apple' });
    const r = await call(H.handleExplore);
    expect(r.status).toBe(200);
    expect(r.json.version).toBe(2);
    expect(r.json.items.map((i: { key: string }) => i.key)).toContain('rec:r-apple');
    expect(JSON.stringify(r.json)).not.toMatch(/r-kerem|Izmir/);
  });

  it('a browser host lists no chats and traces none', async () => {
    delete process.env.DREAMCONTEXT_DESKTOP;
    expect((await call(H.handleChats)).json).toEqual({ version: 2, current: null, chats: [] });
    expect((await call(H.handleChatTrace, {}, { id: ID })).status).toBe(404);
  });

  it('the desktop traces a chat of this project; a bad id, a missing, linked or outside transcript is refused', async () => {
    process.env.DREAMCONTEXT_DESKTOP = '1';
    writeRecord(root, { text: 'Kerem works from Izmir', kind: 'fact', by: 'person:kerem-test', scope: 'person:kerem-test', id: 'r-kerem' });
    const t = await call(H.handleChatTrace, {}, { id: ID });
    expect(t.status).toBe(200);
    expect(t.json).toMatchObject({ version: 2, id: ID, turns: 1 });
    expect(JSON.stringify(t.json)).not.toMatch(/Izmir/);
    expect((await call(H.handleChatTrace, {}, { id: '../etc' })).status).toBe(400);
    expect((await call(H.handleChatTrace, {}, { id: '33333333-2222-4333-8444-555555555555' })).status).toBe(404);
    const outside = join(tmp, 'outside.jsonl');
    writeFileSync(outside, '{}\n');
    symlinkSync(outside, join(projDir, `${RUN}.jsonl`));
    expect((await call(H.handleChatTrace, {}, { id: RUN })).status).toBe(404);
    const chats = await call(H.handleChats);
    expect(chats.json.version).toBe(2);
    expect(chats.json.chats.map((c: { id: string }) => c.id)).toContain(ID);
    expect(chats.json.current).toBe(ID);
  });

  it('a phone is never told a run: its trace answers 404', async () => {
    process.env.DREAMCONTEXT_DESKTOP = '1';
    writeFileSync(join(projDir, `${RUN}.jsonl`), JSON.stringify({ type: 'user', message: { role: 'user', content: 'nightly' } }) + '\n');
    mkdirSync(join(root, 'automations', 'cache'), { recursive: true });
    writeFileSync(join(root, 'automations', 'cache', 'nightly.json'), JSON.stringify({ history: [{ sessionId: RUN, firedAt: '2026-12-20T09:00:00.000Z' }] }));
    const socket = { remoteAddress: '127.0.0.1' };
    markPhoneSocket(socket);
    expect((await call(H.handleChatTrace, {}, { id: RUN }, { socket })).status).toBe(404);
    expect((await call(H.handleChatTrace, {}, { id: RUN })).status).toBe(200);
  });
});

describe('the phone (D11)', () => {
  it('reads and writes the memory through the same owner-only doors', () => {
    for (const k of ['GET /api/memory/explore', 'GET /api/memory/chats', 'GET /api/memory/chats/:id', 'GET /api/memory/paths', 'GET /api/memory/start', 'GET /api/memory/records', 'GET /api/memory/records/:id', 'GET /api/memory/rules',
      'POST /api/memory/records', 'POST /api/memory/records/:id/retire', 'POST /api/memory/rules', 'POST /api/memory/files/tags']) {
      expect(ROUTE_POLICY[k]?.allow, k).toBe(true);
    }
  });
});
