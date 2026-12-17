/**
 * Plan puan-hafiza D6, C6, G4: sleep reads his ratings from the scorecard (a labelled, fenced
 * block in both packets), and `learn --by sleep --rating` takes a rating note of his as named
 * evidence: two occasions write an active rule (a member's without a card), one occasion waits,
 * the wrong layer, an agent's reading and an uncovered rating are refused.
 *
 * Fictional project and agents only ("Orchard", "scout", "heron").
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgent } from '../../src/lib/agents/store.js';
import { learn, type LearnContext, type LearnFlags } from '../../src/cli/commands/learn.js';
import type { OwnerTurnLine } from '../../src/lib/owner-words.js';
import { memberStoreRef, readStore, undoRule, visibleStores } from '../../src/lib/rules-store.js';
import { projectScorecardPath } from '../../src/lib/agents/scorecard-peek.js';
import { matchRatings, ratingCite, ratingsPacketBlock, renderRatingsBlock, splitRatingRef, type RatingEvidence } from '../../src/lib/sleep-ratings.js';
import { emptyCard, type Lesson, type MemberCard, type Rating } from '../../src/lib/agents/scorecard.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');

let tmp: string;
let home: string;
let project: string;
let root: string;

function rating(over: Partial<Rating> = {}): Rating {
  return {
    stars: 1, firstAt: '2026-12-01T10:00:00.000Z', at: '2026-12-01T10:00:00.000Z', by: 'owner', title: 'Price page copy',
    runAt: '2026-12-01T09:00:00.000Z', status: 'ok', project: { key: '0123456789abcdef', vault: 'orchard', name: 'Orchard' }, ...over,
  };
}
const card = (ratings: Record<string, Rating>, lessons: Lesson[] = []): MemberCard => ({ ...emptyCard(), ratings, lessons });
function writeCards(members: Record<string, MemberCard>): void {
  const f = projectScorecardPath(project, home);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, JSON.stringify({ v: 1, members }));
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dc-sleep-ratings-')));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(home, { recursive: true });
  createAgent(root, { slug: 'scout', title: 'Scout', prompt: 'You are Scout. You write pricing copy.' }, { approve: { now: NOW, home } });
  createAgent(root, { slug: 'heron', title: 'Heron', prompt: 'You are Heron. You read the data.' }, { approve: { now: NOW, home } });
  // A sleep holds the vault (`sleep start`), so `--by sleep` is accepted.
  writeFileSync(join(root, 'state', '.sleep.json'), JSON.stringify({ sleep_started_at: new Date(NOW.getTime() - 60_000).toISOString() }));
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const ctx = (turns: OwnerTurnLine[] = []): LearnContext => ({ contextRoot: root, home, env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'sleep-1' }, now: NOW, turns, gitEmail: 'robin@orchard.test' });
const sleepFlags = (over: Partial<LearnFlags>): LearnFlags => ({ by: 'sleep', scope: 'member', member: 'scout', paths: ['writing/copy'], new: true, ...over });

const NOTE_A = 'The price page is far too wordy, keep the body short.';
const NOTE_B = 'Again a wall of text on the plans screen, keep the body short.';

describe('the packet block (D6, C6)', () => {
  it('fresh items and the same subject\'s older not-liked ones, labelled and fenced; undone never', () => {
    writeCards({
      scout: card({
        'price::old': rating({ note: 'old wordy', noteFold: 'o', at: '2026-10-01T10:00:00.000Z' }),
        'price::liked-old': rating({ stars: 5, note: 'old liked', noteFold: 'l', at: '2026-10-02T10:00:00.000Z' }),
        'price::new': rating({ note: NOTE_A, noteFold: 'a', at: '2026-12-09T10:00:00.000Z' }),
        'price::undone': rating({ note: 'undone words', noteFold: 'u', at: '2026-12-09T11:00:00.000Z' }),
      }, [{ id: 'le_1', text: 'x', run: 'price::undone', noteFold: 'u', at: '2026-12-09T11:00:05.000Z', status: 'undone' }]),
      heron: card({ 'read::old': rating({ note: 'nothing new here', noteFold: 'h', at: '2026-10-01T10:00:00.000Z' }) }),
    });
    const b = ratingsPacketBlock(root, { since: '2026-12-08T00:00:00.000Z', home, now: NOW })!;
    const text = renderRatingsBlock(b).join('\n');
    expect(text).toContain(`<ratings-${b.nonce}>`);
    expect(text).toContain('- rating · scout · 1★ · Price page copy · 2026-12-01 · not liked · ref scout::price::new');
    expect(text).toContain(`his words: ${NOTE_A}`);
    expect(text).toContain('old wordy');
    expect(text).not.toContain('old liked');
    expect(text).not.toContain('undone words');
    // A subject with nothing new since the last sleep brings nothing.
    expect(text).not.toContain('heron');
    expect(text).toMatch(/never a pattern line/i);
  });

  it('an agent\'s reading is marked as no evidence', () => {
    writeCards({ super: card({ 'chat:s#1': rating({ note: 'my reading', noteFold: 'r', noteBy: 'agent', noteQuote: 'two stars for you', at: '2026-12-09T10:00:00.000Z' }) }) });
    const text = renderRatingsBlock(ratingsPacketBlock(root, { since: null, home, now: NOW })!).join('\n');
    expect(text).toContain('his words the agent read (not evidence): two stars for you');
    expect(text).toContain("the recording agent's reading (not his words): my reading");
  });

  it('nothing rated: no block', () => {
    expect(ratingsPacketBlock(root, { since: null, home, now: NOW })).toBeNull();
  });

  it('a --rating value splits at its first ::', () => {
    expect(splitRatingRef('scout::daily::2026-12-01T09:00')).toEqual({ subject: 'scout', runKey: 'daily::2026-12-01T09:00' });
    expect(splitRatingRef('scout')).toBeNull();
  });
});

describe('learn --by sleep --rating (G4)', () => {
  it('two ratings on two occasions write an ACTIVE member rule, with no card', () => {
    writeCards({ scout: card({
      'price::1': rating({ note: NOTE_A, noteFold: 'a', firstAt: '2026-12-01T10:00:00.000Z' }),
      'plans::2': rating({ note: NOTE_B, noteFold: 'b', by: 'session', firstAt: '2026-12-05T10:00:00.000Z' }),
    }) });
    const r = learn('Keep the page body short', sleepFlags({ rating: ['scout::price::1', 'scout::plans::2'], quote: ['far too wordy, keep the body short', 'a wall of text on the plans screen'] }), ctx());
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(r.status).toBe('active');
    const rec = readStore(memberStoreRef({ slug: 'scout', scope: 'project' }, root, home)).rules[0]!;
    expect(rec.events[0]!.quotes!.map((q) => q.via)).toEqual(['rating', 'rating']);
  });

  it('one occasion waits: the same chat\'s two answers, or the same words in the ledger and the note', () => {
    writeCards({ scout: card({
      'chat:sx#1': rating({ note: NOTE_A, noteFold: 'a' }),
      'chat:sx#2': rating({ note: NOTE_B, noteFold: 'b' }),
      'price::3': rating({ note: NOTE_A, noteFold: 'a', quoteTurn: 'tt1' }),
    }) });
    const sameChat = learn('Keep the page body short', sleepFlags({ rating: ['scout::chat:sx#1', 'scout::chat:sx#2'], quote: ['far too wordy, keep the body short', 'a wall of text on the plans screen'] }), ctx());
    expect(sameChat.code).toBe(1);
    expect(sameChat.lines.join('\n')).toMatch(/next sleep|one occasion/i);
    const ledger: OwnerTurnLine = { at: '2026-12-01T10:00:00.000Z', turn: 'tt1', vault: project, surface: 'member', via: 'composer', keys: ['sy'], session: 'sy', own: NOTE_A };
    const both = learn('Keep the page body short', sleepFlags({ rating: ['scout::price::3'], quote: ['far too wordy, keep the body short'] }), ctx([ledger]));
    expect(both.code).toBe(1);
  });

  it('the wrong layer is refused: a member\'s ratings never write a project rule, nor another member\'s', () => {
    writeCards({ scout: card({ 'price::1': rating({ note: NOTE_A, noteFold: 'a' }) }) });
    const asProject = learn('Keep the page body short', sleepFlags({ scope: 'project', member: undefined, rating: ['scout::price::1'], quote: ['keep the body short'] }), ctx());
    expect(asProject.code).toBe(1);
    expect(asProject.lines.join('\n')).toContain('--scope member --member scout');
    const other = learn('Keep the page body short', sleepFlags({ member: 'heron', rating: ['scout::price::1'], quote: ['keep the body short'] }), ctx());
    expect(other.code).toBe(1);
  });

  it('an agent\'s reading is no evidence; an uncovered rating and a rating outside sleep are refused', () => {
    writeCards({ scout: card({
      'price::1': rating({ note: NOTE_A, noteFold: 'a', noteBy: 'agent', noteQuote: 'one star' }),
      'price::2': rating({ note: NOTE_B, noteFold: 'b' }),
      'price::3': rating({ note: NOTE_A, noteFold: 'a', firstAt: '2026-12-07T10:00:00.000Z' }),
    }) });
    const agentNote = learn('Keep it short', sleepFlags({ rating: ['scout::price::1'], quote: ['keep the body short'] }), ctx());
    expect(agentNote.code).toBe(1);
    expect(agentNote.lines.join('\n')).toMatch(/not his words/);
    const uncovered = learn('Keep it short', sleepFlags({ rating: ['scout::price::2', 'scout::price::3'], quote: ['far too wordy, keep the body short'] }), ctx());
    expect(uncovered.code).toBe(1);
    expect(uncovered.lines.join('\n')).toContain('scout::price::2');
    const awake = learn('Keep it short', { scope: 'member', member: 'scout', paths: ['writing/copy'], rating: ['scout::price::2'], quote: ['wall of text'] }, ctx());
    expect(awake.code).toBe(1);
    expect(awake.lines.join('\n')).toContain('--by sleep');
    expect(readFileSync(projectScorecardPath(project, home), 'utf-8')).toContain('price::1');
  });
});

describe('review r1: a rating-backed rule cites its ratings; quotes match ratings as a set', () => {
  const SAME = 'Too long again, cut it down to the point.';
  const SAME2 = 'Too long again, cut it down to the point please.';

  it('the same complaint on two runs writes an active rule, whatever the flags\' order', () => {
    for (const order of [['scout::a::1', 'scout::b::2'], ['scout::b::2', 'scout::a::1']]) {
      rmSync(join(root, 'agents', 'scout.rules.json'), { force: true });
      writeCards({ scout: card({
        'a::1': rating({ note: SAME, noteFold: 'a', firstAt: '2026-12-01T10:00:00.000Z' }),
        'b::2': rating({ note: SAME2, noteFold: 'b', firstAt: '2026-12-06T10:00:00.000Z' }),
      }) });
      const r = learn('Keep answers to the point', sleepFlags({ rating: order, quote: ['too long again, cut it down', 'cut it down to the point'] }), ctx());
      expect(r.code, r.lines.join('\n')).toBe(0);
      expect(r.status).toBe('active');
      const rec = readStore(memberStoreRef({ slug: 'scout', scope: 'project' }, root, home)).rules[0]!;
      expect(new Set(rec.events[0]!.quotes!.map((q) => q.turn))).toEqual(new Set([ratingCite('scout', 'a::1'), ratingCite('scout', 'b::2')]));
    }
  });

  it('matchRatings gives each quote its own rating and reports only ratings no quote fits', () => {
    const ev = (ref: string, words: string[]): RatingEvidence => ({ ref, subject: 'scout', runKey: ref, words, occasion: ref, cite: ref });
    const a = ev('a', [SAME]);
    const b = ev('b', [SAME2]);
    const c = ev('c', ['Nothing about length here at all.']);
    const m = matchRatings(['too long again, cut it down', 'cut it down to the point'], [a, b, c]);
    expect(new Set(m.byQuote.map((e) => e?.ref))).toEqual(new Set(['a', 'b']));
    expect(m.uncovered.map((e) => e.ref)).toEqual(['c']);
  });

  it('after he undoes it, a later sleep never writes it again from the same ratings, and the packet marks them', () => {
    writeCards({ scout: card({
      'a::1': rating({ note: SAME, noteFold: 'a', firstAt: '2026-12-01T10:00:00.000Z', at: '2026-12-09T10:00:00.000Z' }),
      'b::2': rating({ note: SAME2, noteFold: 'b', firstAt: '2026-12-06T10:00:00.000Z', at: '2026-12-09T11:00:00.000Z' }),
    }) });
    const flags = sleepFlags({ rating: ['scout::a::1', 'scout::b::2'], quote: ['too long again, cut it down', 'cut it down to the point'] });
    const first = learn('Keep answers to the point', flags, ctx());
    expect(first.code, first.lines.join('\n')).toBe(0);
    const marked = renderRatingsBlock(ratingsPacketBlock(root, { since: null, home, now: NOW })!).join('\n');
    expect(marked).toContain(`in rule ${first.id}`);
    const ref = memberStoreRef({ slug: 'scout', scope: 'project' }, root, home);
    const undone = undoRule(ref, first.id!, { by: 'owner', conversation: 'owner-chat', now: NOW }, { locate: visibleStores(root, home) });
    expect(undone.ok, JSON.stringify(undone)).toBe(true);
    const again = learn('Keep every answer to the point', flags, ctx());
    expect(again.code).toBe(1);
    expect(again.lines.join('\n')).toMatch(/he undid/);
    expect(readStore(ref).rules).toHaveLength(1);
    expect(renderRatingsBlock(ratingsPacketBlock(root, { since: null, home, now: NOW })!).join('\n')).toContain(`undone (rule ${first.id})`);
  });

  it('words whose lesson he undid are no evidence', () => {
    writeCards({ scout: card({ 'a::1': rating({ note: SAME, noteFold: 'a' }) }, [{ id: 'le_1', text: 'x', run: 'a::1', noteFold: 'a', at: '2026-12-01T10:00:05.000Z', status: 'undone' }]) });
    const r = learn('Keep answers to the point', sleepFlags({ rating: ['scout::a::1'], quote: ['too long again, cut it down'] }), ctx());
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/not his words|no evidence/);
  });
});
