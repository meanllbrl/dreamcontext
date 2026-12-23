/**
 * The release restarts itself only when GitHub never gave build-macos a machine
 * (scripts/release-restart.mjs, .github/workflows/desktop-release-restart.yml). The job and
 * annotation shapes are those of runs 51274106426 and 51356270106.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
// @ts-expect-error plain .mjs script without types
import { githubApi, restart, whyNotDropped, whyNotSafe } from '../../scripts/release-restart.mjs';

const ROOT = join(__dirname, '..', '..');
const DROPPED = { id: 7, name: 'build-macos', conclusion: 'cancelled', runner_id: 0, steps: [] };
const NOTES = [
  { message: 'The job was not acquired by Runner of type hosted even after multiple attempts' },
  { message: 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.' },
];
const RUN = { id: 100, run_attempt: 1, status: 'completed', conclusion: 'failure', head_branch: 'v0.50.10' };

function world(over: { run?: object; job?: object; notes?: object[]; runs?: object[][]; released?: boolean; states?: object[] } = {}) {
  const posts: string[] = [];
  const states = [...(over.states ?? [{ ...RUN, ...over.run }])];
  const lists = [...(over.runs ?? [[RUN]])];
  const next = <T>(queue: T[]) => (queue.length > 1 ? queue.shift()! : queue[0]);
  const api = async (path: string, opts: { method?: string } = {}) => {
    if (opts.method === 'POST') { posts.push(path); return {}; }
    if (path.endsWith('/actions/runs/100')) return next(states);
    if (path.includes('/attempts/1/jobs')) return { jobs: [{ ...DROPPED, ...over.job }] };
    if (path.includes('/check-runs/7/annotations')) return over.notes ?? NOTES;
    if (path.includes('/workflows/desktop-release.yml/runs')) return { workflow_runs: next(lists) };
    if (path.endsWith('/releases/tags/v0.50.10')) return over.released ? { id: 1 } : null;
    throw new Error(`unexpected ${path}`);
  };
  const sleep = vi.fn(async () => {});
  const log = vi.fn();
  const go = () => restart({ api, repo: 'o/r', runId: 100, attempt: 1, sleep, log });
  return { go, posts, sleep, log };
}

describe('which Mac job counts as never picked up', () => {
  it('the dropped job of the real runs', () => {
    expect(whyNotDropped(DROPPED, NOTES)).toBeNull();
  });
  it.each([
    ['a build that ran and failed', { ...DROPPED, conclusion: 'failure', runner_id: 5, steps: [{}] }, []],
    ['a running build a person cancelled', { ...DROPPED, runner_id: 5, steps: [{}] }, []],
    ['a waiting job a person cancelled', DROPPED, [NOTES[1]]],
    ['a skipped job (a gate failed)', { ...DROPPED, conclusion: 'skipped' }, NOTES],
    ['a built app', { ...DROPPED, conclusion: 'success' }, NOTES],
    ['no job', undefined, NOTES],
  ])('never %s', (_name, job, notes) => {
    expect(whyNotDropped(job, notes)).toEqual(expect.any(String));
  });
});

describe('one tag is never published twice', () => {
  const other = (o: object) => [RUN, { id: 101, head_branch: 'v0.50.10', status: 'completed', conclusion: 'failure', ...o }];
  it('restarts beside an older or failed run of the tag, and another tag’s run', () => {
    expect(whyNotSafe(RUN, other({}), false)).toBeNull();
    expect(whyNotSafe(RUN, other({ id: 99, conclusion: 'success' }), false)).toBeNull();
    expect(whyNotSafe(RUN, other({ head_branch: 'v0.51.0', status: 'in_progress' }), false)).toBeNull();
  });
  it('stands down for a published tag, or a run started by hand', () => {
    expect(whyNotSafe(RUN, [RUN], true)).toContain('already exists');
    expect(whyNotSafe(RUN, other({ status: 'in_progress', conclusion: null }), false)).toContain('101');
    expect(whyNotSafe(RUN, other({ conclusion: 'success' }), false)).toContain('101');
  });
  it('a dry run from a branch publishes nothing, so nothing holds it back', () => {
    expect(whyNotSafe({ ...RUN, head_branch: 'dev' }, [], true)).toBeNull();
  });
});

describe('restart', () => {
  const RERUN = '/repos/o/r/actions/runs/100/rerun-failed-jobs';

  it('re-runs the failed jobs of a dropped run, once it has ended', async () => {
    const w = world({ states: [{ ...RUN, status: 'in_progress' }, RUN] });
    await expect(w.go()).resolves.toBe(true);
    expect(w.sleep).toHaveBeenCalledTimes(1);
    expect(w.posts).toEqual([RERUN]);
  });

  it('waits while another release is queued, so it is not replaced', async () => {
    const queued = { id: 102, head_branch: 'v0.51.0', status: 'pending', conclusion: null };
    const w = world({ runs: [[RUN, queued], [RUN, { ...queued, status: 'in_progress' }]] });
    await expect(w.go()).resolves.toBe(true);
    expect(w.sleep).toHaveBeenCalledWith(60_000);
    expect(w.posts).toEqual([RERUN]);
  });

  it.each([
    ['a failed build', { job: { conclusion: 'failure', runner_id: 9, steps: [{}] }, notes: [] }],
    ['a run somebody already re-ran', { run: { run_attempt: 2 } }],
    ['a run cancelled after the drop', { run: { conclusion: 'cancelled' } }],
    ['a published tag', { released: true }],
  ])('leaves %s alone', async (_name, over) => {
    const w = world(over);
    await expect(w.go()).resolves.toBe(false);
    expect(w.posts).toEqual([]);
    expect(w.log).toHaveBeenCalledWith(expect.stringContaining('Not restarting'));
  });
});

describe('the GitHub calls', () => {
  const reply = (status: number, body = '') => new Response(body, { status });
  const sleep = async () => {};

  it('retries a read, never the re-run itself', async () => {
    const read = vi.fn().mockResolvedValueOnce(reply(502)).mockResolvedValueOnce(reply(200, '{"a":1}'));
    await expect(githubApi('t', { fetchImpl: read, sleep })('/x')).resolves.toEqual({ a: 1 });
    const write = vi.fn(async () => reply(502));
    await expect(githubApi('t', { fetchImpl: write, sleep })('/x', { method: 'POST' })).rejects.toThrow('502');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('a missing release is null only when asked for', async () => {
    const gone = vi.fn(async () => reply(404));
    await expect(githubApi('t', { fetchImpl: gone, sleep })('/x', { allow404: true })).resolves.toBeNull();
    await expect(githubApi('t', { fetchImpl: gone, sleep })('/x')).rejects.toThrow('404');
  });
});

describe('the two workflows', () => {
  const wf = (f: string) => parseYaml(readFileSync(join(ROOT, '.github', 'workflows', f), 'utf-8')) as any;
  const release = wf('desktop-release.yml');
  const helper = wf('desktop-release-restart.yml');

  it('the release asks for a restart only after a Mac job that did not succeed', () => {
    const job = release.jobs['restart-if-no-mac'];
    expect(job.needs).toEqual(['build-macos']);
    expect(job.if).toContain("needs.build-macos.result != 'success'");
    expect(job.if).toContain('!inputs.promote');
    expect(job.environment).toBeUndefined();
    expect(job.permissions).toEqual({ actions: 'write' });
    expect(job.steps[0].run).toContain('desktop-release-restart.yml');
  });

  it('the helper takes no secret and passes its inputs through env', () => {
    expect(Object.keys(helper.on)).toEqual(['workflow_dispatch']);
    expect(helper.jobs.restart.environment).toBeUndefined();
    expect(JSON.stringify(helper)).not.toContain('secrets.');
    for (const step of helper.jobs.restart.steps) expect(step.run ?? '').not.toContain('${{');
  });
});
