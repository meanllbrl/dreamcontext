/**
 * Plan puan-hafiza, rule v3s7civbqy (his words never go anywhere verbatim): a note with no lesson
 * (a liked note, a failed draft) is read short once, by the model, and an agent's prompt shows that
 * reading instead of his sentence. The reading never copies his sentence, never adds a name or a
 * number, holds only for the words it was written from, and a sweep writes the missing ones.
 *
 * Fictional project and agent only ("Acme", "herodot").
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createAgent } from '../../src/lib/agents/store.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { newThreadEntryId, threadSlugDir } from '../../src/lib/automations/threads.js';
import { THREAD_ENTRY_MARKER, type ThreadEntry } from '../../src/lib/automations/types.js';
import { readScorecard } from '../../src/lib/agents/scorecard.js';
import { rateRun } from '../../src/lib/agents/scorecard-ops.js';
import { draftLesson, parseGist, pendingGists, sweepGists, writeGist, type JudgeFn } from '../../src/lib/agents/scorecard-judge.js';
import { buildOwnerBlock } from '../../src/lib/agents/owner-block.js';
import { DRAFT_RUNNING_MAX_MS } from '../../src/lib/agents/rating-items.js';

let projectRoot: string;
let contextRoot: string;
let home: string;
let realHome: string | undefined;
const NOW = new Date('2026-11-20T12:00:00.000Z');
/** After a draft's running window: a draft that never finished leaves its note to the sweep. */
const LATER = NOW.getTime() + DRAFT_RUNNING_MAX_MS + 1;
const opts = () => ({ home, now: () => NOW, pid: 4242, startOf: () => 'start-a' });
const NOTE = 'why is the campaign going badly, show me a quick visual summary when I ask, and you never said how the A/B test ended';

beforeEach(() => {
  projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dc-gist-')));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-gist-home-')));
  realHome = process.env.HOME;
  process.env.HOME = home;
  createAgent(contextRoot, { slug: 'herodot', title: 'Herodot', prompt: 'Herodot reviews the fictional Acme ad account.', learning: false }, { approve: { now: NOW, home } });
  createAutomation(contextRoot, { slug: 'daily-review', title: 'Daily review', agent: 'herodot', days: 'daily', at: '09:00' }, { approve: { now: NOW, home } });
});
afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function run(firedAt: string): string {
  const dir = threadSlugDir(contextRoot, 'daily-review');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${firedAt.slice(0, 10)}-aaaaaaaaaaaa.md`);
  const end = new Date(Date.parse(firedAt) + 60_000).toISOString();
  const entries = [
    { runId: firedAt, kind: 'system', event: 'started', at: firedAt, text: '' },
    { runId: firedAt, kind: 'agent', at: end, text: 'Spend was flat.' },
    { runId: firedAt, kind: 'system', event: 'ok', at: end, text: '' },
  ] as Array<Omit<ThreadEntry, 'id' | 'via'>>;
  const prev = existsSync(path) ? readFileSync(path, 'utf-8') : '';
  writeFileSync(path, prev + entries.map((e, i) => `${THREAD_ENTRY_MARKER}\n\`\`\`json\n${JSON.stringify({ ...e, id: newThreadEntryId(Date.parse(e.at) + i), via: 'runner' })}\n\`\`\`\n\n`).join(''));
  return `daily-review::${firedAt}`;
}
const answered = (text: string): JudgeFn => async () => ({ outcome: 'answered', text, usd: 0.001, ms: 5 });
const GIST = 'He wants the reason a campaign is going badly, a quick visual overview, and the A/B test outcome.';

describe('parseGist', () => {
  it('takes one indirect sentence; refuses his sentence again, an empty or a missing gist', () => {
    expect(parseGist(`{"gist":"${GIST}"}`, NOTE)).toBe(GIST);
    expect(parseGist('{"gist":"show me a quick visual summary when I ask"}', NOTE)).toBeUndefined();
    expect(parseGist('{"gist":""}', NOTE)).toBeUndefined();
    expect(parseGist('{"lesson":"x"}', NOTE)).toBeUndefined();
  });
});

describe('writeGist and the block', () => {
  it('writes the reading once; the block shows it and never his sentence', async () => {
    const key = run('2026-11-19T09:00:00.000Z');
    rateRun(projectRoot, 'herodot', { run: key, stars: 1, note: NOTE, by: 'owner', home, now: NOW });
    expect(buildOwnerBlock({ projectRoot, member: 'herodot', home })).not.toContain('campaign going badly');
    expect(await writeGist(projectRoot, 'herodot', key, { ...opts(), judge: answered(`{"gist":"${GIST}"}`) })).toBe('gist');
    expect(await writeGist(projectRoot, 'herodot', key, { ...opts(), judge: answered('{"gist":"never asked"}') })).toBe('fresh');
    const block = buildOwnerBlock({ projectRoot, member: 'herodot', home });
    expect(block).toContain(GIST);
    expect(block).not.toContain(NOTE);
  });

  it('a re-rate with the same note keeps its reading; new words drop it (review r3)', async () => {
    const key = run('2026-11-19T09:00:00.000Z');
    rateRun(projectRoot, 'herodot', { run: key, stars: 1, note: NOTE, by: 'owner', home, now: NOW });
    expect(await writeGist(projectRoot, 'herodot', key, { ...opts(), judge: answered(`{"gist":"${GIST}"}`) })).toBe('gist');
    rateRun(projectRoot, 'herodot', { run: key, stars: 2, note: NOTE, by: 'owner', home, now: NOW });
    expect(readScorecard(projectRoot, 'herodot', home).card.ratings[key]!.gist?.text).toBe(GIST);
    expect(buildOwnerBlock({ projectRoot, member: 'herodot', home })).toContain(GIST);
    rateRun(projectRoot, 'herodot', { run: key, stars: 2, note: 'Shorter please, much shorter.', by: 'owner', home, now: NOW });
    expect(readScorecard(projectRoot, 'herodot', home).card.ratings[key]!.gist).toBeUndefined();
  });

  it('a gist that adds a number or a name his note lacks is asked again, then refused', async () => {
    const key = run('2026-11-19T09:00:00.000Z');
    rateRun(projectRoot, 'herodot', { run: key, stars: 1, note: NOTE, by: 'owner', home, now: NOW });
    expect(await writeGist(projectRoot, 'herodot', key, { ...opts(), judge: answered('{"gist":"He wants a summary within 30 minutes from Zelda."}') })).toBe('failed');
    expect(readScorecard(projectRoot, 'herodot', home).card.ratings[key]!.gist).toBeUndefined();
  });

  it('his note changing meanwhile writes nothing; a new note needs a new reading', async () => {
    const key = run('2026-11-19T09:00:00.000Z');
    rateRun(projectRoot, 'herodot', { run: key, stars: 1, note: NOTE, by: 'owner', home, now: NOW });
    const racing: JudgeFn = async () => {
      rateRun(projectRoot, 'herodot', { run: key, stars: 1, note: 'Shorter please, much shorter.', by: 'owner', home, now: NOW });
      return { outcome: 'answered', text: `{"gist":"${GIST}"}`, usd: 0.001, ms: 5 };
    };
    expect(await writeGist(projectRoot, 'herodot', key, { ...opts(), judge: racing })).toBe('moved');
    expect(pendingGists(readScorecard(projectRoot, 'herodot', home).card, LATER)).toHaveLength(1);
  });

  it('a draft that gives no lesson writes the reading in the same process', async () => {
    const key = run('2026-11-19T09:00:00.000Z');
    rateRun(projectRoot, 'herodot', { run: key, stars: 4, note: 'I liked the presentation itself, not the routine.', by: 'owner', home, now: NOW });
    let calls = 0;
    const judge: JudgeFn = async () => {
      calls += 1;
      return { outcome: 'answered', text: calls === 1 ? '{"lesson":null}' : '{"gist":"He liked how the results were presented."}', usd: 0.001, ms: 5 };
    };
    expect(await draftLesson(projectRoot, 'herodot', key, { ...opts(), judge })).toBe('nothing');
    expect(readScorecard(projectRoot, 'herodot', home).card.ratings[key]!.gist?.text).toBe('He liked how the results were presented.');
  });

  it('the sweep writes every pending reading and leaves done ones alone', async () => {
    const a = run('2026-11-18T09:00:00.000Z');
    const b = run('2026-11-19T09:00:00.000Z');
    rateRun(projectRoot, 'herodot', { run: a, stars: 1, note: NOTE, by: 'owner', home, now: NOW });
    rateRun(projectRoot, 'herodot', { run: b, stars: 2, note: 'Too slow to answer, again.', by: 'owner', home, now: NOW });
    expect(pendingGists(readScorecard(projectRoot, 'herodot', home).card, LATER)).toHaveLength(2);
    const out = await sweepGists(projectRoot, { ...opts(), judge: answered('{"gist":"He found the work lacking in what he asked for."}') });
    expect(out.gist).toBe(2);
    expect(pendingGists(readScorecard(projectRoot, 'herodot', home).card, LATER)).toHaveLength(0);
  });
});
