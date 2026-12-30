#!/usr/bin/env node
/**
 * Re-runs a desktop-release run whose Mac job GitHub never gave a machine to.
 *
 *   node scripts/release-restart.mjs <run-id> <attempt>     (GH_TOKEN, GITHUB_REPOSITORY)
 *
 * GitHub drops such a job after about 15 minutes ("The job was not acquired by Runner of type
 * hosted"), and the release fails with nothing built. Only that case restarts: a build that
 * ran and failed, or a run a person cancelled, stays as it is. `rerun-failed-jobs` keeps the
 * run's id, tag and dispatch inputs, so the gates, signing and channel are the same release.
 * The 15 minutes are GitHub's, and nothing here gives up sooner: of 40 Mac jobs up to 2026-12-25 four
 * got their machine only after 5 to 13 minutes, and a new request after a drop was no faster (three
 * dropped in a row on 2026-12-23), so an earlier restart would throw away a place that comes.
 * GitHub's own limits end the loop (50 re-runs, 30 days); cancelling the run ends it by hand.
 */
import { pathToFileURL } from 'node:url';

const WORKFLOW = 'desktop-release.yml';
const MAC_JOB = 'build-macos';
export const NOT_ACQUIRED = 'was not acquired by Runner of type hosted';
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/;

/** Why this attempt's Mac job must not be restarted, or null when GitHub never picked it up. */
export function whyNotDropped(job, annotations) {
  if (!job) return `the run has no ${MAC_JOB} job`;
  if (job.conclusion !== 'cancelled' && job.conclusion !== 'failure') return `${MAC_JOB} ended as ${job.conclusion}`;
  if (job.runner_id || job.steps?.length) return `${MAC_JOB} got a machine: a real failure or a cancel`;
  if (!annotations.some((a) => String(a.message).includes(NOT_ACQUIRED))) {
    return `${MAC_JOB} never started, but not because GitHub had no machine (a person cancelled it?)`;
  }
  return null;
}

/**
 * Why re-running could publish this tag a second time, or null. `runs` are the workflow's
 * recent runs; a run dispatched from a branch is a dry run and publishes nothing.
 */
export function whyNotSafe(run, runs, released) {
  const tag = run.head_branch;
  if (!RELEASE_TAG.test(tag ?? '')) return null;
  if (released) return `release ${tag} already exists`;
  const other = runs.find((r) => r.id !== run.id && r.head_branch === tag
    && (r.status !== 'completed' || (r.id > run.id && r.conclusion === 'success')));
  return other ? `run ${other.id} is already handling ${tag}` : null;
}

export async function restart({ api, repo, runId, attempt, sleep, log }) {
  const base = `/repos/${repo}`;
  // A run cannot be re-run until all of it has ended (a Windows build may still be going).
  let run = await api(`${base}/actions/runs/${runId}`);
  while (run.run_attempt === attempt && run.status !== 'completed') {
    await sleep(20_000);
    run = await api(`${base}/actions/runs/${runId}`);
  }
  const stop = (why) => { log(`Not restarting: ${why}.`); return false; };
  if (run.run_attempt !== attempt) return stop('somebody already re-ran it');
  // The job keeps its "not acquired" annotation: only the run says a person cancelled it since.
  if (run.conclusion === 'cancelled') return stop('the run was cancelled');

  const { jobs } = await api(`${base}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`);
  const job = jobs.find((j) => j.name === MAC_JOB);
  const annotations = job ? await api(`${base}/check-runs/${job.id}/annotations?per_page=100`) : [];
  const notDropped = whyNotDropped(job, annotations);
  if (notDropped) return stop(notDropped);

  const listRuns = async () => (await api(`${base}/actions/workflows/${WORKFLOW}/runs?per_page=50`)).workflow_runs;
  // GitHub keeps ONE run waiting per concurrency group: re-running now would cancel it.
  let runs = await listRuns();
  while (runs.some((r) => r.id !== run.id && r.status === 'pending')) {
    await sleep(60_000);
    runs = await listRuns();
  }
  const released = RELEASE_TAG.test(run.head_branch ?? '')
    && (await api(`${base}/releases/tags/${run.head_branch}`, { allow404: true })) !== null;
  const unsafe = whyNotSafe(run, runs, released);
  if (unsafe) return stop(unsafe);

  await api(`${base}/actions/runs/${runId}/rerun-failed-jobs`, { method: 'POST' });
  log(`GitHub had no Mac machine for attempt ${attempt}: run ${runId} restarted.`);
  return true;
}

/** GitHub REST with the job's token. A read is tried three times; the one write, once. */
export function githubApi(token, { fetchImpl = fetch, sleep }) {
  return async function api(path, { method = 'GET', allow404 = false } = {}) {
    for (let tries = 1; ; tries++) {
      let failure;
      try {
        const res = await fetchImpl(`https://api.github.com${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
        });
        if (res.status === 404 && allow404) return null;
        if (res.ok) { const text = await res.text(); return text ? JSON.parse(text) : {}; }
        failure = new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
      } catch (err) {
        failure = err;
      }
      if (method !== 'GET' || tries === 3) throw failure;
      await sleep(10_000);
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [runId, attempt] = process.argv.slice(2);
  const { GH_TOKEN, GITHUB_REPOSITORY } = process.env;
  if (!/^\d+$/.test(runId ?? '') || !/^\d+$/.test(attempt ?? '') || !GH_TOKEN || !GITHUB_REPOSITORY) {
    console.error('usage: GH_TOKEN=… GITHUB_REPOSITORY=owner/repo release-restart.mjs <run-id> <attempt>');
    process.exit(2);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await restart({
    api: githubApi(GH_TOKEN, { sleep }),
    repo: GITHUB_REPOSITORY,
    runId: Number(runId),
    attempt: Number(attempt),
    sleep,
    log: (m) => console.log(`::notice::${m}`),
  });
}
