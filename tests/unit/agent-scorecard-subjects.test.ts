/**
 * What a rating is about (plan serbest-puan): a run, a reply of the member's chat, or the member
 * in general; all three count in the average, a note on any becomes a lesson, and a rating given
 * the wrong job moves with its note and lesson.
 *
 * Fictional project and agents only ("Acme", "herodot").
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createAgent } from '../../src/lib/agents/store.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { newThreadEntryId, threadSlugDir } from '../../src/lib/automations/threads.js';
import { THREAD_ENTRY_MARKER, type ThreadEntry } from '../../src/lib/automations/types.js';
import { recordAgentSession } from '../../src/lib/local-store.js';
import { isSubjectKey, readScorecard, sessionKeyOf, subjectOfKey, withScorecard } from '../../src/lib/agents/scorecard.js';
import { commitLesson, moveRating, rateRun, trendOf } from '../../src/lib/agents/scorecard-ops.js';
import { findChatReply, recentChatReplies } from '../../src/lib/agents/scorecard-subjects.js';
import { readRunText } from '../../src/lib/agents/scorecard-judge.js';

let projectRoot: string;
let contextRoot: string;
let home: string;
let realHome: string | undefined;
const NOW = new Date('2026-11-20T12:00:00.000Z');
const SID = '0b1c2d3e-aaaa-4bbb-8ccc-123456789abc';

beforeEach(() => {
  projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dc-subj-')));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-subj-home-')));
  realHome = process.env.HOME;
  process.env.HOME = home;
  createAgent(contextRoot, { slug: 'herodot', title: 'Herodot', prompt: 'herodot summarises the fictional Acme channel.', learning: false }, { approve: { now: NOW, home } });
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** A chat with herodot: two owner turns, the first answered in two text blocks. */
function chat(): void {
  recordAgentSession(projectRoot, 'herodot', SID, 'chat', home, new Date('2026-11-20T09:00:00.000Z'));
  const dir = join(home, '.claude', 'projects', '-acme');
  mkdirSync(dir, { recursive: true });
  const user = (text: string, at: string, uuid: string) => JSON.stringify({ type: 'user', uuid, timestamp: at, sessionId: SID, message: { role: 'user', content: text } });
  const said = (text: string, at: string, uuid: string) => JSON.stringify({ type: 'assistant', uuid, timestamp: at, sessionId: SID, message: { role: 'assistant', content: [{ type: 'text', text }] } });
  writeFileSync(join(dir, `${SID}.jsonl`), [
    user('Present today\'s campaign status', '2026-11-20T09:01:00.000Z', 'u1'),
    said('Looking at the campaigns now.', '2026-11-20T09:01:30.000Z', 'a1'),
    said('**Both campaigns stop now.** The deck is ready.', '2026-11-20T09:03:00.000Z', 'a2'),
    user('Thanks, and the hooks?', '2026-11-20T09:10:00.000Z', 'u2'),
    said('Hook test is still running.', '2026-11-20T09:11:00.000Z', 'a3'),
  ].join('\n') + '\n');
}

let seq = 0;
function put(slug: string, e: Omit<ThreadEntry, 'id' | 'via'>): void {
  const id = newThreadEntryId(Date.parse(e.at) + (seq++ % 7));
  const dir = threadSlugDir(contextRoot, slug);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${e.at.slice(0, 10)}-aaaaaaaaaaaa.md`);
  const prev = existsSync(path) ? readFileSync(path, 'utf-8') : '';
  writeFileSync(path, `${prev}${THREAD_ENTRY_MARKER}\n\`\`\`json\n${JSON.stringify({ ...e, id, via: 'runner' })}\n\`\`\`\n\n`);
}
function run(slug: string, firedAt: string): string {
  createAutomation(contextRoot, { slug, title: `Routine ${slug}`, agent: 'herodot', days: 'daily', at: '09:00' }, { approve: { now: NOW, home } });
  const postAt = new Date(Date.parse(firedAt) + 60_000).toISOString();
  put(slug, { runId: firedAt, kind: 'system', event: 'started', at: firedAt, text: '' } as Omit<ThreadEntry, 'id' | 'via'>);
  put(slug, { runId: firedAt, kind: 'agent', at: postAt, text: `post ${firedAt}` } as Omit<ThreadEntry, 'id' | 'via'>);
  put(slug, { runId: firedAt, kind: 'system', event: 'ok', at: postAt, text: '' } as Omit<ThreadEntry, 'id' | 'via'>);
  return `${slug}::${firedAt}`;
}

describe('subject keys', () => {
  it('tells run, chat and general keys apart, with or without a project prefix', () => {
    expect(subjectOfKey('daily::2026-11-20T09:00:00.000Z')).toBe('run');
    expect(subjectOfKey(`chat:${SID}#1795000000000`)).toBe('chat');
    expect(subjectOfKey(`0123456789abcdef/chat:${SID}#1795000000000`)).toBe('chat');
    expect(subjectOfKey('general:0a1b2c3d')).toBe('general');
    expect(subjectOfKey('general:nothex!')).toBeNull();
    expect(isSubjectKey('chat:x#1')).toBe(false);
    expect(sessionKeyOf(`0123456789abcdef/chat:${SID}#1795000000000`)).toBe(`chat:${SID}#1795000000000`);
    expect(sessionKeyOf('0123456789abcdef/daily::2026-11-20T09:00:00.000Z')).toBe('daily::2026-11-20T09:00:00.000Z');
  });
});

describe('chat replies', () => {
  it('lists the answer of each owner turn, titled by his message', () => {
    chat();
    const replies = recentChatReplies(projectRoot, 'herodot', { now: NOW, home });
    expect(replies.map((r) => r.title)).toEqual(['Thanks, and the hooks?', 'Present today\'s campaign status']);
    expect(replies[1].text).toContain('Both campaigns stop now');
  });

  it('finds a reply by the text the chat shows, and never one of another member or session', () => {
    chat();
    const hit = findChatReply(projectRoot, 'herodot', { sessionId: SID, text: 'Both campaigns stop now. The deck is ready.' }, home);
    expect(hit?.key).toBe(`chat:${SID}#${Date.parse('2026-11-20T09:03:00.000Z')}`);
    expect(findChatReply(projectRoot, 'herodot', { sessionId: SID, text: 'words never said' }, home)).toBeNull();
    expect(findChatReply(projectRoot, 'other', { sessionId: SID, text: 'Both' }, home)).toBeNull();
  });

  it('with no time or text it names the answer that ended before his words, never a line written after them', () => {
    chat();
    const first = `chat:${SID}#${Date.parse('2026-11-20T09:03:00.000Z')}`;
    const second = `chat:${SID}#${Date.parse('2026-11-20T09:11:00.000Z')}`;
    // He spoke at 09:10 (his second turn): the answer before it is the first turn's LAST reply.
    expect(findChatReply(projectRoot, 'herodot', { sessionId: SID, before: Date.parse('2026-11-20T09:10:30.000Z') }, home)?.key).toBe(first);
    expect(findChatReply(projectRoot, 'herodot', { sessionId: SID, before: Date.parse('2026-11-20T09:12:00.000Z') }, home)?.key).toBe(second);
    expect(findChatReply(projectRoot, 'herodot', { sessionId: SID, before: Date.parse('2026-11-20T09:00:00.000Z') }, home)).toBeNull();
  });

  it('never parses a talk whose transcript is older than the window', () => {
    chat();
    const file = join(home, '.claude', 'projects', '-acme', `${SID}.jsonl`);
    const old = new Date(NOW.getTime() - 30 * 86_400_000);
    utimesSync(file, old, old);
    expect(recentChatReplies(projectRoot, 'herodot', { now: NOW, home })).toEqual([]);
  });
});

describe('rating a chat reply and the member in general', () => {
  it('rates a reply, keeps its title and time, and the lesson draft reads the reply', () => {
    chat();
    const r = rateRun(projectRoot, 'herodot', { chat: { sessionId: SID, text: '**Both campaigns stop now.**' }, stars: 4, note: 'Good deck, keep it short', by: 'owner', home, now: NOW });
    expect(r.rating?.subject).toBe('chat');
    expect(r.rating?.title).toBe('Present today\'s campaign status');
    expect(r.draft).toBe(true);
    expect(readRunText(projectRoot, r.runKey, { home, member: 'herodot' }).final).toContain('Both campaigns stop now');
    // A re-rate by its key keeps it a chat rating.
    const again = rateRun(projectRoot, 'herodot', { run: r.runKey, stars: 5, by: 'owner', home, now: NOW });
    expect(again.rating?.subject).toBe('chat');
    expect(again.rating?.note).toBe('Good deck, keep it short');
  });

  it('rates the member in general, each time a new rating, all in the average', () => {
    const key = run('daily', '2026-11-19T09:00:00.000Z');
    rateRun(projectRoot, 'herodot', { run: key, stars: 2, by: 'owner', home, now: NOW });
    const g1 = rateRun(projectRoot, 'herodot', { general: true, stars: 4, note: 'Look at the campaigns daily', by: 'owner', home, now: NOW });
    const g2 = rateRun(projectRoot, 'herodot', { general: true, stars: 3, by: 'owner', home, now: NOW });
    expect(g1.runKey).not.toBe(g2.runKey);
    expect(g1.rating?.subject).toBe('general');
    expect(g1.draft).toBe(true);
    const { card } = readScorecard(projectRoot, 'herodot', home);
    expect(trendOf(card, NOW)).toMatchObject({ average: 3, count: 3 });
  });

  it('refuses two subjects at once and a general key it never wrote', () => {
    expect(() => rateRun(projectRoot, 'herodot', { general: true, run: 'daily::x', stars: 3, by: 'owner', home })).toThrow(/one thing/);
    expect(() => rateRun(projectRoot, 'herodot', { run: 'general:0a1b2c3d', stars: 3, by: 'owner', home })).toThrow(/No such rating/);
  });

  it('an agent rating in general still needs his words', () => {
    expect(() => rateRun(projectRoot, 'herodot', { general: true, stars: 3, by: 'session', home, turns: [] })).toThrow(/a piece of his message|owner's words/);
  });
});

describe('moving a rating', () => {
  it('moves a run rating to a chat reply with its note and lesson; the run is left unrated', () => {
    chat();
    const key = run('evening-check', '2026-11-20T08:00:00.000Z');
    const r = rateRun(projectRoot, 'herodot', { run: key, stars: 4, note: 'This was for the deck, not this routine', by: 'owner', home, now: NOW });
    withScorecard(projectRoot, 'herodot', (card) => { commitLesson(card, r.runKey, 'Keep decks short.', r.rating!.noteFold!, NOW); }, { home });
    const to = `chat:${SID}#${Date.parse('2026-11-20T09:03:00.000Z')}`;
    const m = moveRating(projectRoot, 'herodot', key, to, { home, now: NOW });
    expect(m.rating).toMatchObject({ stars: 4, subject: 'chat', title: 'Present today\'s campaign status', note: 'This was for the deck, not this routine' });
    const { card } = readScorecard(projectRoot, 'herodot', home);
    expect(card.ratings[key]).toBeUndefined();
    expect(card.lessons.find((l) => l.text === 'Keep decks short.')?.run).toBe(m.to);
  });

  it('moves to general and back to a run; refuses a place that already has a rating', () => {
    const a = run('daily', '2026-11-19T09:00:00.000Z');
    rateRun(projectRoot, 'herodot', { run: a, stars: 4, by: 'owner', home, now: NOW });
    const g = moveRating(projectRoot, 'herodot', a, 'general', { home, now: NOW });
    expect(g.rating.subject).toBe('general');
    const back = moveRating(projectRoot, 'herodot', g.to, a, { home, now: NOW });
    expect(back.rating.subject).toBeUndefined();
    rateRun(projectRoot, 'herodot', { general: true, stars: 2, by: 'owner', home, now: NOW });
    const gen = Object.keys(readScorecard(projectRoot, 'herodot', home).card.ratings).find((k) => k.startsWith('general:'))!;
    expect(() => moveRating(projectRoot, 'herodot', gen, a, { home })).toThrow(/already has your rating/);
    expect(() => moveRating(projectRoot, 'herodot', 'daily::nope', 'general', { home })).toThrow();
  });
});
