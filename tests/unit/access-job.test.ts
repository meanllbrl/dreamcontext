/**
 * What one job opens, and what its cards say (plan izin-varsayilan C2, C8, C9): the pure rules behind
 * `tests/integration/room-job.test.ts`. Fictional people only.
 */
import { describe, expect, it } from 'vitest';
import { JOB_KEEP_MS, JOB_TEXT_MAX, cutText, jobAdds, jobAsks, jobOpens, readJob, withJobYes, type JobPerson, type JobRoot } from '../../src/lib/access/job.js';
import { jobSentence } from '../../src/lib/access/card-text.js';
import { covers, domainLines, egressVerdict, withTeam, yesStands, type Check, type DomainMap, type MessageDomain } from '../../src/lib/access/domains.js';

const NOW = 1_000_000;
const row = (state: 'grant' | 'refusal' | 'ask') => ({ state, source: 'page' as const, at: 1 });
const person = (domains: DomainMap = {}, more: Partial<JobPerson> = {}): JobPerson => ({ status: 'allowed', since: 1, lines: [], domains, ...more });
const pressed = (open: Partial<Record<MessageDomain, number>> = { work: 10 }, more: object = {}): JobRoot => ({ job: { asked: 'x', touched: NOW, yes: { at: 10, open }, ...more } });
const check = (...named: MessageDomain[]): Check => ({ named, refused: false, failed: false, of: 'a'.repeat(64) });
const byGrant = (named: MessageDomain[], at = 10): JobRoot => ({ job: { asked: 'x', touched: NOW }, yes: { basis: 'grant', at }, check: check(...named) });

describe('what a job opens', () => {
  it('his press: ordinary work and what the card named, words and answers alike; never revenue or spend by itself', () => {
    for (const dir of ['message', 'answer'] as const) {
      expect(jobOpens(pressed(), person(), dir, NOW)).toEqual(['data', 'work', 'product', 'other']);
      expect(jobOpens(pressed({ 'data.revenue': 10 }), person(), dir, NOW)).toContain('data.revenue');
    }
  });
  it('less a Never always, less an own Ask me until a card named it', () => {
    expect(jobOpens(pressed({}), person({ work: row('ask'), product: row('refusal') }), 'answer', NOW)).toEqual(['data', 'other']);
    expect(jobOpens(pressed({ work: 10 }), person({ work: row('ask') }), 'answer', NOW)).toContain('work');
  });
  it('by a standing permission: the person\'s words only, while it stands', () => {
    const p = person({ work: row('grant') });
    expect(jobOpens(byGrant(['work']), p, 'message', NOW)).toEqual(['data', 'work', 'product', 'other']);
    expect(jobOpens(byGrant(['work']), p, 'answer', NOW)).toBeNull();
    expect(jobOpens(byGrant(['work']), person(), 'message', NOW)).toBeNull();
    expect(jobOpens(byGrant(['work']), person({ work: row('grant') }, { cuts: { work: 11 } }), 'message', NOW)).toBeNull();
  });
  it.each([
    ['ended', pressed({}, { ended: 20 }), person()],
    ['three days of nothing', pressed({}, { touched: NOW - JOB_KEEP_MS - 1 }), person()],
    ['silenced since', pressed(), person({}, { cuts: { person: 11 } })],
    ['a named row taken back', pressed(), person({}, { cuts: { work: 11 } })],
    ['"Everything" taken back', pressed(), person({}, { cuts: { all: 11 } })],
    ['forgotten and back', pressed(), person({}, { since: 11 })],
    ['forgotten', pressed(), person({}, { since: null })],
    ['not answered any more', pressed(), person({}, { status: 'asked' })],
    ['no job', {} as JobRoot, person()],
  ])('nothing once it is over: %s', (_n, root, p) => {
    expect(jobOpens(root, p, 'message', NOW)).toBeNull();
    expect(jobOpens(root, p, 'answer', NOW)).toBeNull();
  });
  it('a row cut after the yes that no card named closes that row alone', () => {
    expect(jobOpens(pressed(), person({}, { cuts: { product: 11 } }), 'answer', NOW)).toEqual(['data', 'work', 'other']);
  });
});

describe('what a press writes, and what its card says', () => {
  it('names what still asks, for this person', () => {
    expect(jobAsks(undefined, check('work'), person(), NOW)).toEqual(['data.revenue', 'data.spend']);
    expect(jobAsks(undefined, check('product'), person({ work: row('ask') }), NOW)).toEqual(['data.revenue', 'data.spend', 'work']);
    expect(jobAsks(undefined, check('data.revenue'), person({ 'data.spend': row('grant') }), NOW)).toEqual([]);
    expect(jobAsks(undefined, check('work'), person({ 'data.spend': row('refusal') }), NOW)).toEqual(['data.revenue']);
  });
  it('its sentence names exactly that, and says nothing of asking when nothing is left', () => {
    const still = ['data.revenue', 'data.spend', 'work'] as const;
    expect(jobSentence({ kind: 'yes', names: still }, 'Fatih Tan', 'en')).toBe('The agent does it. What Fatih adds about this job in the thread goes on without asking you; revenue, spend and work still ask.');
    expect(jobSentence({ kind: 'yes', names: [] }, 'Fatih Tan', 'en')).toBe('The agent does it. What Fatih adds about this job in the thread goes on without asking you.');
    expect(jobSentence({ kind: 'yes', names: [] }, 'Fatih Tan', 'tr')).toBe('Ajan yapar. Fatih bu iş için konuşmaya ne eklerse sana sormadan sürer.');
    expect(jobSentence({ kind: 'rest', names: [] }, 'Fatih Tan', 'en')).not.toMatch(/ask(?:s)?\.$/);
    expect(jobSentence({ kind: 'adds', names: ['data.revenue'] }, 'Fatih Tan', 'en')).toBe('Sends exactly this text. Later answers in this job may include revenue.');
  });
  it('a later press adds what its card named and keeps the first yes; after an end it starts anew', () => {
    const first = withJobYes({ job: { asked: 'x', touched: 1 } }, check('work', 'private', 'secret', 'files'), person(), 10)!;
    expect(first.yes).toEqual({ at: 10, open: { work: 10 } });
    const more = withJobYes({ job: first }, check('data.revenue'), person(), 20)!;
    expect(more.yes).toEqual({ at: 10, open: { work: 10, 'data.revenue': 20 } });
    expect(jobAdds({ job: more }, check('data.revenue', 'data.spend'), person(), 20)).toEqual(['data.spend']);
    const anew = withJobYes({ job: { ...more, ended: 25 } }, check('product'), person(), 30)!;
    expect(anew).toMatchObject({ yes: { at: 30, open: { product: 30 } } });
    expect(anew.ended).toBeUndefined();
  });
  it('a yes never lifts "Stop answering"', () => {
    expect(withJobYes({ job: { asked: 'x', touched: 1 } }, check('work'), person({}, { status: 'silent' }), 10)!.yes).toBeUndefined();
  });
});

describe('the one coverage rule inside a job', () => {
  it('a check that names nothing passes only inside one; a failed or refused one never', () => {
    const p = person();
    const open: MessageDomain[] = ['work', 'other'];
    expect([covers(check(), p, open), covers(check(), p, open, true)]).toEqual([false, true]);
    expect(covers({ ...check('work'), failed: true }, p, open, true)).toBe(false);
    expect(covers({ ...check('work'), refused: true }, p, open, true)).toBe(false);
    for (const d of ['private', 'secret', 'files'] as const) expect(covers(check('work', d), p, [...open, d], true)).toBe(false);
  });
  it('a yes that rests on a job stands only while the job opens', () => {
    const req = { yes: { basis: 'job' as const, at: 10 }, check: check('work'), words: 'x' };
    expect(yesStands(req, person(), null)).toBe(false);
    // Another text than the one checked: no.
    expect(yesStands(req, person(), ['work'])).toBe(false);
  });
  it('an own Ask me under a team "Everything": the judge\'s pass does not carry it, and its line names it as asked, never refused', () => {
    const p = withTeam({ status: 'allowed' as const, lines: [], asks: { 'data.revenue': { source: 'page' as const, at: 1 } } }, { status: 'allowed', domains: { all: row('grant') } });
    expect(egressVerdict(check('data.revenue'), true, p, [], false)).toBe('card');
    expect(egressVerdict(check('data'), false, p)).toBe('send');
    const lines = domainLines(p.domains, { grants: true });
    expect(lines.map((l) => l.kind)).toEqual(['grant']);
    expect(lines[0].text).toContain('sahibine sorulur: Gelir');
  });
});

describe('a stored job', () => {
  it('reads back whole; out of shape is no job; long words are cut', () => {
    const job = { asked: 'a', last: 'b', touched: 5, yes: { at: 1, open: { work: 1 } } };
    expect(readJob(JSON.parse(JSON.stringify(job)))).toEqual(job);
    for (const bad of [null, 'x', {}, { asked: 'a' }, { ...job, yes: { at: 1 } }, { ...job, yes: { at: 1, open: { private: 1 } } }, { ...job, ended: 'x' }]) expect(readJob(bad)).toBeUndefined();
    expect(cutText('x'.repeat(9_000))).toHaveLength(JOB_TEXT_MAX);
  });
});
