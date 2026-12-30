/**
 * The phone's run gate reads each file once per request, and never loosens for it: a run that
 * appears later is hidden, a chat that changed is asked again. Reads are counted, not timed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const reads = vi.hoisted(() => [] as string[]);
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const counting = (fn: unknown) => (p: unknown, ...rest: unknown[]): unknown => {
    reads.push(String(p));
    return (fn as (...a: unknown[]) => unknown)(p, ...rest);
  };
  const counted = { ...fs, readFileSync: counting(fs.readFileSync), openSync: counting(fs.openSync) };
  return { ...counted, default: counted };
});

import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { phoneReadsAsRun, runChecks } from '../../src/lib/automations/run-chat.js';
import { noteRunSession } from '../../src/lib/automations/run-session.js';
import { recordAutomationSession } from '../../src/lib/automations/session-registry.js';

const RUN = '2026-10-30T09:00:00.000Z';
const BRIEF = 'You are scheduled dreamcontext automation "watch".';
const HIS = 'fix the login page';
let home: string;
let root: string;

const said = (text: string): string => `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`;
const chat = (text: string | null, id: string = randomUUID()): { id: string; path: string } => {
  const dir = join(home, '.claude', 'projects', '-scratch');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(path, text === null ? '{}\n' : said(text));
  return { id, path };
};
const cache = (slug: string, sessionId: string): void => {
  mkdirSync(join(root, 'automations', 'cache'), { recursive: true });
  writeFileSync(join(root, 'automations', 'cache', `${slug}.json`), JSON.stringify({ history: [{ firedAt: RUN, sessionId, status: 'ok' }] }));
};
const bind = (slug: string, id: string): void => { recordAutomationSession(slug, id, home, Date.now(), undefined, RUN); };
const readsOf = (part: string): number => reads.filter((p) => p.includes(part)).length;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'run-reads-home-')));
  root = join(realpathSync(mkdtempSync(join(tmpdir(), 'run-reads-'))), '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  reads.length = 0;
});

describe('many jobs do not repeat the reads', () => {
  it('one request reads each bindings file and each run cache once', () => {
    for (const slug of ['one', 'two']) { bind(slug, randomUUID()); cache(slug, randomUUID()); }
    const jobs = Array.from({ length: 60 }, () => chat(HIS).id);
    reads.length = 0;
    const checks = runChecks(home);
    expect(jobs.filter((id) => checks.phoneReadsAsRun(root, [id]))).toEqual([]);
    expect(readsOf('.sessions.json')).toBe(2);
    expect(readsOf('automations/cache/')).toBe(2);
  });

  it('a finished chat is not opened again by the next request', () => {
    const jobs = [...Array.from({ length: 20 }, () => chat(HIS).id), chat(BRIEF).id];
    const ask = (): boolean[] => { const c = runChecks(home); return jobs.map((id) => c.phoneReadsAsRun(root, [id])); };
    reads.length = 0;
    const first = ask();
    expect(first.filter(Boolean)).toHaveLength(1);
    expect(readsOf('/-scratch/')).toBe(21);
    reads.length = 0;
    expect(ask()).toEqual(first);
    expect(readsOf('/-scratch/')).toBe(0);
  });
});

describe('the gate does not loosen', () => {
  it('a run that appears after the first answer is hidden: bound, or only in the cache', () => {
    const bound = chat(HIS).id;
    const retired = chat(HIS).id;
    for (const id of [bound, retired]) expect(phoneReadsAsRun(root, [id], home)).toBe(false);
    bind('watcher', bound);
    cache('old', retired);
    for (const id of [bound, retired]) expect(phoneReadsAsRun(root, [id], home)).toBe(true);
  });

  it('a run noted in the middle of a request is hidden in that request', () => {
    const { id } = chat(HIS);
    const checks = runChecks(home);
    expect(checks.phoneReadsAsRun(root, [id])).toBe(false);
    noteRunSession(root, 'watcher', RUN, id, Date.now(), home);
    expect(checks.phoneReadsAsRun(root, [id])).toBe(true);
  });

  it('a changed file is read again: an unfinished chat whose first prompt lands later', () => {
    const { id, path } = chat(null);
    expect(phoneReadsAsRun(root, [id], home)).toBe(false);
    appendFileSync(path, said(BRIEF));
    expect(phoneReadsAsRun(root, [id], home)).toBe(true);
  });

  it('a file rewritten to the same length is read again', () => {
    const { id } = chat('x'.repeat(said(BRIEF).length - said('').length));
    expect(phoneReadsAsRun(root, [id], home)).toBe(false);
    const { path } = chat(BRIEF, id);
    // A coarse file clock may give both writes one time.
    utimesSync(path, new Date(), new Date(Date.now() + 5000));
    expect(phoneReadsAsRun(root, [id], home)).toBe(true);
  });

  it('one project\'s runs are not another\'s, within one request', () => {
    const { id } = chat(HIS);
    cache('old', id);
    const other = join(realpathSync(mkdtempSync(join(tmpdir(), 'run-reads-b-'))), '_dream_context');
    const checks = runChecks(home);
    expect(checks.phoneReadsAsRun(other, [id])).toBe(false);
    expect(checks.phoneReadsAsRun(root, [id])).toBe(true);
  });
});
