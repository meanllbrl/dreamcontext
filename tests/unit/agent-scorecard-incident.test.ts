/**
 * The incident line (plan puan-olay-satiri, owner 29 Nov: "olayın detaylarını vermen lazım"): a
 * rating an agent records with his words carries, beside them, the recorder's own account of what
 * happened, labelled as the recorder's. His words stay verbatim and separate; the account never
 * passes as his words and never feeds the lesson's text; a general rating names its job(s).
 *
 * Fictional project and agents only ("Acme", "herodot", "Hermes").
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createAgent } from '../../src/lib/agents/store.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { newThreadEntryId, threadSlugDir } from '../../src/lib/automations/threads.js';
import { THREAD_ENTRY_MARKER, type ThreadEntry } from '../../src/lib/automations/types.js';
import { readScorecard, withScorecard } from '../../src/lib/agents/scorecard.js';
import { cleanIncident, commitLesson, incidentLine, lessonIncident, rateRun } from '../../src/lib/agents/scorecard-ops.js';
import { recorderOf } from '../../src/cli/commands/agents-scorecard.js';
import { lessonIncidentOf, lessonWordsOf } from '../../dashboard/src/lib/scorecardModel.js';
import type { OwnerTurnLine } from '../../src/lib/owner-words.js';

let projectRoot: string;
let contextRoot: string;
let home: string;
let realHome: string | undefined;
const NOW = new Date('2026-11-20T12:00:00.000Z');
const env = { CLAUDE_CODE_SESSION_ID: 'sess-1' } as NodeJS.ProcessEnv;
const RECORDER = { by: 'hermes', byName: 'Hermes' };

beforeEach(() => {
  projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dc-incident-')));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-incident-home-')));
  realHome = process.env.HOME;
  process.env.HOME = home;
  createAgent(contextRoot, { slug: 'herodot', title: 'Herodot', prompt: 'herodot writes the fictional Acme site copy.', learning: false }, { approve: { now: NOW, home } });
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

let seq = 0;
const turn = (own: string, at: string, id = `t-${seq++}`): OwnerTurnLine => ({ at, turn: id, vault: projectRoot, surface: 'super', via: 'mac', keys: ['sess-1'], session: 'sess-1', own });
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

const SAID = 'bir yıldız ver, bu fikir güçlü de senden neden bu tip öneriler gelmedi? kendini eleştir';
const NOTE = 'bu fikir güçlü de senden neden bu tip öneriler gelmedi? kendini eleştir';
const ACCOUNT = 'The owner brought a stronger hero idea for the site; Herodot shipped the copy as briefed and proposed no idea of its own.';

describe('a general rating with his note (the Acme site example)', () => {
  it('needs the incident and the job; stores both beside his verbatim words, labelled as the recorder', () => {
    const turns = [turn(SAID, '2026-11-20T11:00:00.000Z')];
    const base = { general: true, stars: 1, by: 'session' as const, quote: SAID, note: NOTE, home, now: NOW, env, turns };
    // His note alone says nothing of what happened: refused, nothing stored.
    expect(() => rateRun(projectRoot, 'herodot', base)).toThrow(expect.objectContaining({ code: 'rate_needs_incident' }));
    // A general rating has no job link: the incident must name the job.
    expect(() => rateRun(projectRoot, 'herodot', { ...base, incident: { text: ACCOUNT, ...RECORDER } }))
      .toThrow(expect.objectContaining({ code: 'rate_needs_incident' }));
    expect(() => rateRun(projectRoot, 'herodot', { ...base, incident: { text: '   ', jobs: ['Acme site'], ...RECORDER } }))
      .toThrow(expect.objectContaining({ code: 'rate_needs_incident' }));
    expect(Object.keys(readScorecard(projectRoot, 'herodot', home).card.ratings)).toHaveLength(0);

    const r = rateRun(projectRoot, 'herodot', { ...base, incident: { text: ` ${ACCOUNT}\n`, jobs: ['Acme site', 'Acme site', ' '], ...RECORDER } });
    expect(r.rating).toMatchObject({ stars: 1, subject: 'general', note: NOTE });
    expect(r.rating).not.toHaveProperty('quote'); // his words are never stored verbatim (v3s7civbqy)
    expect(r.rating!.incident).toEqual({ text: ACCOUNT, jobs: ['Acme site'], by: 'hermes', byName: 'Hermes', at: NOW.toISOString() });
    // His words are untouched by the account.
    expect(r.rating!.note).toBe(NOTE);
    expect(r.rating!.note).not.toContain('Herodot');
    expect(r.draft).toBe(true);
  });

  it('the lesson carries the incident of its words, and its text stays the drafter\'s', () => {
    const turns = [turn(SAID, '2026-11-20T11:00:00.000Z')];
    const r = rateRun(projectRoot, 'herodot', { general: true, stars: 1, by: 'session', quote: SAID, note: NOTE, home, now: NOW, env, turns, incident: { text: ACCOUNT, jobs: ['Acme site'], ...RECORDER } });
    const lesson = withScorecard(projectRoot, 'herodot', (card) => commitLesson(card, r.runKey, 'Propose ideas of your own.', card.ratings[r.runKey].noteFold!, NOW, undefined, card.ratings[r.runKey].incident), { home })!;
    expect(lesson.text).toBe('Propose ideas of your own.');
    expect(lesson.incident?.text).toBe(ACCOUNT);
    const card = readScorecard(projectRoot, 'herodot', home).card;
    expect(lessonIncident(card, lesson)?.jobs).toEqual(['Acme site']);
    expect(incidentLine(lessonIncident(card, lesson)!)).toBe(`Acme site · ${ACCOUNT}`);
    // The dashboard reads the same pair: his words and the recorder's line, apart.
    const ratings = card.ratings as unknown as Parameters<typeof lessonIncidentOf>[1];
    expect(lessonWordsOf(lesson, ratings)).toBe(NOTE);
    expect(lessonIncidentOf(lesson, ratings)?.byName).toBe('Hermes');
  });
});

describe('the incident on a run', () => {
  it('a stars-only re-rate keeps it, a new one replaces it, his cleared note drops it', () => {
    const a = run('site-copy', '2026-11-19T09:00:00.000Z');
    const turns = [turn('iki yıldız, CTA eksikti', '2026-11-20T10:00:00.000Z', 'turn-1'), turn('üç yıldız olsun', '2026-11-20T10:30:00.000Z', 'turn-2')];
    const first = rateRun(projectRoot, 'herodot', { run: a, stars: 2, by: 'session', quote: 'iki yıldız, CTA eksikti', note: 'CTA eksikti', home, now: NOW, env, turns, incident: { text: 'The landing copy shipped with no call to action.', ...RECORDER } });
    expect(first.rating!.incident?.text).toBe('The landing copy shipped with no call to action.');
    // An incident on a run needs no job: the run is the job.
    expect(first.rating!.incident?.jobs).toBeUndefined();
    const again = rateRun(projectRoot, 'herodot', { run: a, stars: 3, by: 'session', quote: 'üç yıldız olsun', home, now: NOW, env, turns });
    expect(again.rating!.incident?.text).toBe('The landing copy shipped with no call to action.');
    const owner = rateRun(projectRoot, 'herodot', { run: a, stars: 3, note: '', by: 'owner', home, now: NOW });
    expect(owner.rating!.note).toBeUndefined();
    expect(owner.rating!.incident).toBeUndefined();
  });

  it('his words added beside his note get their own incident; the note keeps its own', () => {
    const a = run('site-copy', '2026-11-19T09:00:00.000Z');
    rateRun(projectRoot, 'herodot', { run: a, stars: 4, note: 'Shorter next time', by: 'owner', home, now: NOW });
    const turns = [turn('hero başlığı da zayıftı', '2026-11-20T10:00:00.000Z', 'turn-c')];
    const r = rateRun(projectRoot, 'herodot', { run: a, stars: 4, by: 'session', quote: 'hero başlığı da zayıftı', note: 'hero başlığı da zayıftı', home, now: NOW, env, turns, incident: { text: 'The hero title repeated the product name only.', ...RECORDER } });
    expect(r.slot).toMatch(/^c:/);
    expect(r.rating!.note).toBe('Shorter next time');
    expect(r.rating!.incident).toBeUndefined();
    expect(r.rating!.corrections![0].incident?.text).toBe('The hero title repeated the product name only.');
    const card = readScorecard(projectRoot, 'herodot', home).card;
    expect(lessonIncident(card, { run: r.runKey, slot: r.slot })?.text).toBe('The hero title repeated the product name only.');
  });

  it('from his own card the incident line is refused: it is the recorder\'s', () => {
    const a = run('site-copy', '2026-11-19T09:00:00.000Z');
    expect(() => rateRun(projectRoot, 'herodot', { run: a, stars: 4, by: 'owner', home, now: NOW, incident: { text: 'x', ...RECORDER } }))
      .toThrow(expect.objectContaining({ code: 'invalid_args' }));
  });
});

describe('cleanIncident and the recorder', () => {
  it('bounds the text and drops an empty one', () => {
    expect(cleanIncident(undefined, NOW.toISOString())).toBeNull();
    expect(cleanIncident({ text: ' \n ', ...RECORDER }, NOW.toISOString())).toBeNull();
    expect(cleanIncident({ text: 'a'.repeat(5000), ...RECORDER }, NOW.toISOString())!.text).toHaveLength(600);
  });

  it('names the member whose chat it is, else the Super', () => {
    expect(recorderOf(contextRoot, { DREAMCONTEXT_AGENT_CHAT: 'herodot' } as NodeJS.ProcessEnv)).toEqual({ by: 'herodot', byName: 'Herodot' });
    expect(recorderOf(contextRoot, {} as NodeJS.ProcessEnv)).toEqual({ by: 'super', byName: 'Super' });
    expect(recorderOf(contextRoot, { DREAMCONTEXT_AGENT_CHAT: 'app-funnel' } as NodeJS.ProcessEnv)).toEqual({ by: 'super', byName: 'Super' });
  });
});
