/**
 * The owner rates the project's Super Agent (plan super-yildiz): the Super is subject `super` of the
 * project's own scorecard file (D1), rated on its replies or as a whole (D2), by words through the
 * CLI (D4), never by itself (D5); a note becomes a lesson in the Super's own chat (D6) that his
 * `learn` rules always win over, and those rules are never touched (D7, zdhxtb2heo).
 *
 * Fictional project only ("Acme").
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const spawned = vi.hoisted(() => ({ jobs: [] as unknown[] }));
vi.mock('../../src/lib/agents/scorecard-judge.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/agents/scorecard-judge.js')>();
  return { ...actual, spawnScorecardJob: (j: unknown) => { spawned.jobs.push(j); } };
});

import { createAgent } from '../../src/lib/agents/store.js';
import { renameAgentLocal } from '../../src/lib/agents/rename.js';
import { readScorecard, resolveScorecard, SUPER_SUBJECT, withScorecard } from '../../src/lib/agents/scorecard.js';
import { addCriterion, rateRun, setGoal, undoLesson, watchInsight } from '../../src/lib/agents/scorecard-ops.js';
import { findChatReply, recentChatReplies, superPin } from '../../src/lib/agents/scorecard-subjects.js';
import { draftLesson, ownerRuleLines, parseRuleFlag, superDraftPrompt, type JudgeFn } from '../../src/lib/agents/scorecard-judge.js';
import { buildOwnerBlock, ownerBlockTurn, renderOwnerBlock, SUPER_OWNER_RULES_LINE } from '../../src/lib/agents/owner-block.js';
import { newEventId, newRuleId, projectStoreRef, withStore, type RuleRecord } from '../../src/lib/rules-store.js';
import { appendOwnerTurn, newOwnerTurnId } from '../../src/lib/owner-words.js';
import { superBriefing } from '../../src/server/chat-modes.js';
import { createProgram } from '../../src/cli/program.js';

let projectRoot: string;
let contextRoot: string;
let home: string;
let cwd: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['HOME', 'CLAUDE_CODE_SESSION_ID', 'DREAMCONTEXT_AGENT_TOOL', 'DREAMCONTEXT_TAB_SESSION', 'CODEX_THREAD_ID'];
const NOW = new Date('2026-12-13T12:00:00.000Z');
const PIN = '5a9e0c1d-aaaa-4bbb-8ccc-0123456789ab';
const OTHER = '7f00aa11-bbbb-4ccc-8ddd-0123456789ab';
const ANSWER_AT = '2026-12-13T09:03:00.000Z';

beforeEach(() => {
  cwd = process.cwd();
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dc-supsc-')));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-supsc-home-')));
  process.env.HOME = home;
  spawned.jobs = [];
});
afterEach(() => {
  process.chdir(cwd);
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** The project's Super record and its chat: he asks, it answers, he rates the answer. */
function superChat(sid = PIN): void {
  writeFileSync(join(contextRoot, 'state', '.super-agent.json'), JSON.stringify({ v: 1, session: PIN, enabled: true }));
  const dir = join(home, '.claude', 'projects', '-acme');
  mkdirSync(dir, { recursive: true });
  const line = (type: string, uuid: string, at: string, content: unknown) => JSON.stringify({ type, uuid, timestamp: at, sessionId: sid, message: { role: type, content } });
  writeFileSync(join(dir, `${sid}.jsonl`), [
    line('user', 'u1', '2026-12-13T09:01:00.000Z', 'Plan the Acme launch'),
    line('assistant', 'a1', ANSWER_AT, [{ type: 'text', text: 'The launch plan is on the board.' }]),
    line('user', 'u2', '2026-12-13T09:05:00.000Z', 'buna 3 yıldız, kısa yaz'),
    // Its "recording it" line in the same turn is never the answer he rates.
    line('assistant', 'a2', '2026-12-13T09:05:20.000Z', [{ type: 'text', text: 'Kaydediyorum.' }]),
  ].join('\n') + '\n');
  appendOwnerTurn({ at: '2026-12-13T09:05:01.000Z', turn: newOwnerTurnId(), vault: projectRoot, surface: 'super', via: 'composer', keys: [PIN], session: PIN, own: 'buna 3 yıldız, kısa yaz' }, { home });
}

async function cli(argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const spies = (['log', 'error', 'warn'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); }));
  process.exitCode = undefined;
  process.chdir(projectRoot);
  try { await createProgram().parseAsync(argv, { from: 'user' }); } finally { for (const s of spies) s.mockRestore(); }
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  return { code, out: lines.join('\n') };
}

function seedRule(text: string): string {
  const id = newRuleId();
  const rec: RuleRecord = {
    id, scope: 'project', created: { at: '2026-12-01T09:00:00.000Z', by: 'agent', person: '' },
    events: [{ eid: newEventId(), at: '2026-12-01T09:00:00.000Z', op: 'create', by: 'agent', conversation: 'c1', status: 'active', headline: text, text, quotes: [{ text, turn: 't1', via: 'composer', occasion: 'o1' }] }],
  } as RuleRecord;
  withStore(projectStoreRef(contextRoot, home), (s) => { s.rules.push(rec); return { result: null, changed: true }; });
  return id;
}

const chatKey = `chat:${PIN}#${Date.parse(ANSWER_AT)}`;

describe('the store (C1)', () => {
  it('the Super is a card of the project file with no manifest; its writes need no AI Team member', () => {
    const { manifest, scope } = resolveScorecard(projectRoot, SUPER_SUBJECT, home);
    expect(manifest).toBeNull();
    expect(scope).toMatchObject({ kind: 'project', member: 'super', prefix: '' });
    expect(scope.file.endsWith('agent-scorecards.json')).toBe(true);
    const r = rateRun(projectRoot, 'super', { general: true, stars: 4, by: 'owner', home, now: NOW });
    expect(r.rating).toMatchObject({ stars: 4, subject: 'general', by: 'owner' });
    const file = JSON.parse(readFileSync(scope.file, 'utf-8'));
    expect(Object.keys(file.members)).toEqual(['super']);
  });

  it('no AI Team member takes the name: create and rename refuse it', () => {
    expect(() => createAgent(contextRoot, { slug: 'super', title: 'Super', prompt: 'A fictional member.', learning: false }, { approve: { now: NOW, home } })).toThrow(/Super Agent's name/);
    createAgent(contextRoot, { slug: 'herodot', title: 'Herodot', prompt: 'Herodot summarises Acme.', learning: false }, { approve: { now: NOW, home } });
    expect(() => renameAgentLocal(contextRoot, 'herodot', 'super')).toThrow(/Super Agent's name/);
  });

  it('lines, checks, a goal and watched insights are refused for the Super (D8)', () => {
    expect(() => addCriterion(projectRoot, 'super', 'Short answers', home)).toThrow(/no lines/);
    expect(() => setGoal(projectRoot, 'super', { insight: 'x', target: 1, baseline: 0 }, home)).toThrow(/no goal/);
    expect(() => watchInsight(projectRoot, 'super', 'weekly-active', 'owner', home)).toThrow(/no watched insights/);
  });
});

describe('its replies (C2)', () => {
  it('reads only the Super record\'s own session; another session is no Super reply', () => {
    superChat();
    expect(superPin(projectRoot)).toBe(PIN);
    expect(findChatReply(projectRoot, 'super', { sessionId: PIN, ms: Date.parse(ANSWER_AT) }, home)?.key).toBe(chatKey);
    expect(findChatReply(projectRoot, 'super', { sessionId: OTHER, ms: Date.parse(ANSWER_AT) }, home)).toBeNull();
    expect(recentChatReplies(projectRoot, 'super', { now: NOW, home }).map((r) => r.key)).toContain(chatKey);
  });

  it('a rotated pane: its current Claude id names the same talk, keyed by the pin', () => {
    superChat(OTHER);
    // The session map's pin -> current (agent-session-map.ts).
    const mapDir = join(contextRoot, 'state', '.agent-session-map');
    mkdirSync(mapDir, { recursive: true });
    writeFileSync(join(mapDir, `${PIN}.json`), JSON.stringify({ current: OTHER, updated: NOW.toISOString() }));
    expect(findChatReply(projectRoot, 'super', { sessionId: OTHER, ms: Date.parse(ANSWER_AT) }, home)?.key).toBe(chatKey);
    expect(findChatReply(projectRoot, 'super', { sessionId: PIN, ms: Date.parse(ANSWER_AT) }, home)?.key).toBe(chatKey);
  });

  it('after a handoff, a reply on the pane\'s older conversation is still the Super\'s, keyed by the pin', () => {
    superChat();
    // The pane took PIN over from OLD by a context handoff (state/.handoff-log.jsonl).
    const dir = join(home, '.claude', 'projects', '-acme');
    const oldAt = '2026-12-13T08:01:00.000Z';
    writeFileSync(join(dir, `${OTHER}.jsonl`), [
      JSON.stringify({ type: 'user', uuid: 'o1', timestamp: '2026-12-13T08:00:00.000Z', sessionId: OTHER, message: { role: 'user', content: 'Size the Acme market' } }),
      JSON.stringify({ type: 'assistant', uuid: 'o2', timestamp: oldAt, sessionId: OTHER, message: { role: 'assistant', content: [{ type: 'text', text: 'The market is two million tutors.' }] } }),
    ].join('\n') + '\n');
    writeFileSync(join(contextRoot, 'state', '.handoff-log.jsonl'), JSON.stringify({ fromSession: OTHER, toSession: PIN, at: '2026-12-13T08:30:00.000Z' }) + '\n');
    const oldKey = `chat:${PIN}#${Date.parse(oldAt)}`;
    expect(findChatReply(projectRoot, 'super', { sessionId: PIN, ms: Date.parse(oldAt) }, home)?.key).toBe(oldKey);
    expect(findChatReply(projectRoot, 'super', { sessionId: PIN, text: 'The market is two million tutors.' }, home)?.key).toBe(oldKey);
    // The Mac holds the older page's conversation id: it names the same pane.
    expect(findChatReply(projectRoot, 'super', { sessionId: OTHER, ms: Date.parse(oldAt) }, home)?.key).toBe(oldKey);
    expect(recentChatReplies(projectRoot, 'super', { now: NOW, home }).map((r) => r.key).slice(-2)).toEqual([chatKey, oldKey]);
    const r = rateRun(projectRoot, 'super', { chat: { sessionId: PIN, text: 'The market is two million tutors.' }, stars: 4, by: 'owner', home, now: NOW });
    expect(r.runKey).toBe(oldKey);
    expect(r.rating).toMatchObject({ title: 'Size the Acme market' });
  });

  it('the chain is read only as far back as the question needs: a transcript older than the window is never parsed', async () => {
    const { talkStats } = await import('../../src/lib/agents/talks.js');
    superChat();
    const dir = join(home, '.claude', 'projects', '-acme');
    const ids = Array.from({ length: 30 }, (_, i) => `0c0c0c0c-${String(i).padStart(4, '0')}-4aaa-8bbb-0123456789ab`);
    const old = new Date(NOW.getTime() - 40 * 86_400_000);
    const log: string[] = [];
    ids.forEach((id, i) => {
      const at = new Date(old.getTime() + i * 60_000).toISOString();
      const f = join(dir, `${id}.jsonl`);
      writeFileSync(f, [
        JSON.stringify({ type: 'user', uuid: `u${i}`, timestamp: at, sessionId: id, message: { role: 'user', content: `Old question ${i}` } }),
        JSON.stringify({ type: 'assistant', uuid: `a${i}`, timestamp: at, sessionId: id, message: { role: 'assistant', content: [{ type: 'text', text: `Old answer ${i}` }] } }),
      ].join('\n') + '\n');
      utimesSync(f, new Date(at), new Date(at));
      log.push(JSON.stringify({ fromSession: id, toSession: ids[i + 1] ?? PIN, at }));
    });
    writeFileSync(join(contextRoot, 'state', '.handoff-log.jsonl'), log.join('\n') + '\n');
    const before = talkStats.talkParses;
    const keys = recentChatReplies(projectRoot, 'super', { now: NOW, home }).map((r) => r.key);
    expect(keys).toContain(chatKey);
    expect(keys.some((k) => k.endsWith(`#${old.getTime()}`))).toBe(false);
    // Only the current transcript was parsed, none of the 30 old ones.
    expect(talkStats.talkParses - before).toBeLessThanOrEqual(1);
    // A reply on an old page is still found by its time, reading back only to it.
    const oldMs = old.getTime() + 29 * 60_000;
    expect(findChatReply(projectRoot, 'super', { sessionId: PIN, ms: oldMs }, home)?.key).toBe(`chat:${PIN}#${oldMs}`);
  });

  it('"this" is the answer to his own turn: never a reply to an injected event turn or a line of a turn his message was folded into', () => {
    writeFileSync(join(contextRoot, 'state', '.super-agent.json'), JSON.stringify({ v: 1, session: PIN, enabled: true }));
    const dir = join(home, '.claude', 'projects', '-acme');
    mkdirSync(dir, { recursive: true });
    const line = (type: string, uuid: string, at: string, content: unknown) => JSON.stringify({ type, uuid, timestamp: at, sessionId: PIN, message: { role: type, content } });
    const folded = (uuid: string, at: string, text: string) => JSON.stringify({ type: 'attachment', uuid, timestamp: at, sessionId: PIN, attachment: { type: 'queued_command', prompt: [{ type: 'text', text }] } });
    writeFileSync(join(dir, `${PIN}.jsonl`), [
      line('user', 'u1', '2026-12-13T09:01:00.000Z', 'Plan the Acme launch'),
      line('assistant', 'a1', ANSWER_AT, [{ type: 'text', text: 'The launch plan is on the board.' }]),
      // The server's batch while he was away: its reply never reached his phone.
      line('user', 'e1', '2026-12-13T09:04:00.000Z', '[super events]\n- child acme-site finished'),
      line('assistant', 'a2', '2026-12-13T09:04:10.000Z', [{ type: 'text', text: 'Acme site child finished; merged nothing yet.' }]),
      // A new turn of his, and his rating folded into it while it still ran.
      line('user', 'u2', '2026-12-13T09:06:00.000Z', 'Write the Acme FAQ'),
      line('assistant', 'a3', '2026-12-13T09:06:05.000Z', [{ type: 'text', text: 'Starting the FAQ.' }]),
      folded('q1', '2026-12-13T09:06:30.000Z', 'buna 3 yıldız'),
      line('assistant', 'a4', '2026-12-13T09:07:00.000Z', [{ type: 'text', text: 'The FAQ is written.' }]),
    ].join('\n') + '\n');
    // Rated at his folded message: the event reply and the FAQ turn's filler are not his answer.
    expect(findChatReply(projectRoot, 'super', { sessionId: PIN, before: Date.parse('2026-12-13T09:06:30.000Z') }, home)?.key).toBe(chatKey);
    // Rated by a turn of his after it all: the answer to his folded message, the turn's real end.
    expect(findChatReply(projectRoot, 'super', { sessionId: PIN, before: Date.parse('2026-12-13T09:10:00.000Z') }, home)?.text).toBe('The FAQ is written.');
    // Which job? lists his turns' answers only.
    expect(recentChatReplies(projectRoot, 'super', { now: NOW, home }).map((r) => r.text)).toEqual(['The FAQ is written.', 'The launch plan is on the board.']);
  });

  it('the Mac\'s Rate on a reply stores subject chat on the Super', () => {
    superChat();
    const r = rateRun(projectRoot, 'super', { chat: { sessionId: PIN, text: 'The launch plan is on the board.' }, stars: 5, note: 'Clear plan', by: 'owner', home, now: NOW });
    expect(r.runKey).toBe(chatKey);
    expect(r.rating).toMatchObject({ stars: 5, subject: 'chat', title: 'Plan the Acme launch', via: 'mac' });
    expect(r.draft).toBe(true);
  });
});

describe('by words (C3, D4, D5)', () => {
  it('"buna 3 yıldız" in the Super chat rates the answer before his message, with his words', async () => {
    superChat();
    process.env.CLAUDE_CODE_SESSION_ID = PIN;
    process.env.DREAMCONTEXT_TAB_SESSION = PIN;
    const r = await cli(['agents', 'rate', 'super', '--chat', 'this', '--stars', '3', '--quote', 'buna 3 yıldız, kısa yaz', '--json']);
    expect(r.code, r.out).toBe(0);
    expect(readScorecard(projectRoot, 'super', home).card.ratings[chatKey]).toMatchObject({ stars: 3, subject: 'chat', quote: 'buna 3 yıldız, kısa yaz', by: 'session' });
  });

  it('the Super never grades itself, and never rates a run of its own', async () => {
    superChat();
    process.env.CLAUDE_CODE_SESSION_ID = PIN;
    const j = await cli(['agents', 'rate', 'super', '--run', 'acme::2026-12-13T09:00:00.000Z', '--judged', '--stars', '2', '--quote', 'buna 3 yıldız, kısa yaz']);
    expect(j.code).toBe(1);
    expect(j.out).toContain('never grades itself');
    const l = await cli(['agents', 'rate', 'super', '--last', '--stars', '2', '--quote', 'buna 3 yıldız, kısa yaz']);
    expect(l.code).toBe(1);
    expect(l.out).toContain('invalid_args');
  });

  it('the Super\'s brief names the command once; words without a number record nothing', () => {
    const b = superBriefing();
    expect(b.split('agents rate super --chat this').length - 1).toBe(1);
    expect(b).toContain('No number ("güzeldi"): ask for it');
    expect(b).toContain('Never `--judged` on yourself');
  });

  it('`scorecard show super` lists its replies and no runs', async () => {
    superChat();
    const r = await cli(['agents', 'scorecard', 'show', 'super', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).runs).toEqual([]);
  });
});

describe('learning (D6, D7, C5, C6)', () => {
  it('an active lesson reaches the Super\'s own block with the rules-win line; Undo removes it', () => {
    superChat();
    rateRun(projectRoot, 'super', { general: true, stars: 3, note: 'kısa yaz', by: 'owner', home, now: NOW });
    const runKey = Object.keys(readScorecard(projectRoot, 'super', home).card.ratings)[0];
    const lesson = withScorecard(projectRoot, 'super', (card) => {
      card.lessons.push({ id: 'le_0000aaaa', text: 'Write short answers.', run: runKey, noteFold: 'kısa yaz', at: NOW.toISOString(), status: 'active' });
      return card.lessons[0];
    }, { home })!;
    const block = buildOwnerBlock({ projectRoot, member: 'super', home });
    expect(block).toContain('Write short answers.');
    expect(block).toContain(SUPER_OWNER_RULES_LINE);
    // A member's block never carries the Super's line.
    expect(renderOwnerBlock(readScorecard(projectRoot, 'super', home).card)).not.toContain(SUPER_OWNER_RULES_LINE);
    // The next owner turn carries it once; after Undo the next turn clears it.
    const first = ownerBlockTurn({ text: 'hello', block, held: 'none', everSet: true });
    expect(first.blocks[0].text).toContain('Write short answers.');
    undoLesson(projectRoot, 'super', lesson.id, home);
    const after = buildOwnerBlock({ projectRoot, member: 'super', home });
    expect(after).toBe('');
    const second = ownerBlockTurn({ text: 'next', block: after, held: first.held, everSet: true });
    expect(second.blocks[0].text).toContain("no longer applies");
  });

  it('a lesson that bends one of his rules is held, one that repeats a rule is held as a duplicate', async () => {
    superChat();
    const rule = seedRule('Always answer the owner in Turkish');
    const lines = ownerRuleLines(projectRoot, home);
    expect(lines.map((l) => l.id)).toContain(rule);
    expect(superDraftPrompt('X\nAnswer with JSON only: {"lesson":null}', lines)).toContain(`${rule}: Always answer the owner in Turkish`);
    expect(parseRuleFlag(`{"lesson":"x","rule":"${rule}","dup":null}`, [rule])).toBe(`rule:${rule}`);
    expect(parseRuleFlag(`{"lesson":"x","rule":null,"dup":"${rule}"}`, [rule])).toBe(`dup:${rule}`);
    expect(parseRuleFlag('{"lesson":"x","rule":"not-shown"}', [rule])).toBeNull();

    rateRun(projectRoot, 'super', { general: true, stars: 2, note: 'answer in English', by: 'owner', home, now: NOW });
    const key = Object.keys(readScorecard(projectRoot, 'super', home).card.ratings)[0];
    let seen = '';
    const judge: JudgeFn = async (p) => { seen = p; return { outcome: 'answered', text: `{"lesson":"answer in English","rule":"${rule}","dup":null}`, usd: 0, ms: 1 }; };
    expect(await draftLesson(projectRoot, 'super', key, { home, now: () => NOW, pid: 4242, startOf: () => 's', judge })).toBe('lesson');
    expect(seen).toContain('HIS RULES');
    const held = readScorecard(projectRoot, 'super', home).card.lessons[0];
    expect(held).toMatchObject({ status: 'held', flags: [`rule:${rule}`] });
    expect(buildOwnerBlock({ projectRoot, member: 'super', home })).toBe('');
  });

  it('rating, a note and Undo leave every learn rule byte-identical (zdhxtb2heo)', async () => {
    superChat();
    seedRule('Always answer the owner in Turkish');
    const store = projectStoreRef(contextRoot, home);
    const before = readFileSync(store.file, 'utf-8');
    const r = rateRun(projectRoot, 'super', { general: true, stars: 2, note: 'kısa yaz', by: 'owner', home, now: NOW });
    const judge: JudgeFn = async () => ({ outcome: 'answered', text: '{"lesson":"kısa yaz","rule":null,"dup":null}', usd: 0, ms: 1 });
    await draftLesson(projectRoot, 'super', r.runKey, { home, now: () => NOW, pid: 4242, startOf: () => 's', judge });
    const l = readScorecard(projectRoot, 'super', home).card.lessons[0];
    expect(l.status).toBe('active');
    undoLesson(projectRoot, 'super', l.id, home);
    expect(readFileSync(store.file, 'utf-8')).toBe(before);
  });
});

describe('the Scorecard card for the Super (C4, C7)', () => {
  it('GET quotes the words of the rule a held lesson names, and only that rule', async () => {
    const { handleScorecardGet } = await import('../../src/server/routes/agent-scorecard.js');
    const { PassThrough } = await import('node:stream');
    const bent = seedRule('Ask only when the work is truly blocked');
    const repeated = seedRule('Write to the owner in Turkish');
    seedRule('A rule no lesson names');
    rateRun(projectRoot, 'super', { general: true, stars: 2, note: 'x', by: 'owner', home, now: NOW });
    withScorecard(projectRoot, 'super', (card) => {
      const run = Object.keys(card.ratings)[0];
      card.lessons.push({ id: 'le-a', text: 'Ask before deciding', run, noteFold: 'x', at: NOW.toISOString(), status: 'held', flags: [`rule:${bent}`] });
      card.lessons.push({ id: 'le-b', text: 'Turkish', run, noteFold: 'x', at: NOW.toISOString(), status: 'held', flags: [`dup:${repeated}`] });
      return true;
    }, { home });
    const r = new PassThrough() as unknown as import('node:http').IncomingMessage & InstanceType<typeof PassThrough>;
    Object.assign(r, { headers: { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' }, socket: { remoteAddress: '127.0.0.1' }, method: 'GET', url: '/' });
    setImmediate(() => r.end(''));
    const out = { status: 0, json: {} as Record<string, unknown> };
    const s = {
      writeHead: (n: number) => { out.status = n; }, setHeader: () => {},
      end: (b?: string) => { out.json = b ? JSON.parse(b) : {}; },
    } as unknown as import('node:http').ServerResponse;
    await handleScorecardGet(r, s, { slug: 'super' }, contextRoot);
    expect(out.status).toBe(200);
    expect(out.json.rules).toEqual({ [bent]: 'Ask only when the work is truly blocked', [repeated]: 'Write to the owner in Turkish' });
  });
});
