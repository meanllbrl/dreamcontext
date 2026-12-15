import { execFileSync } from 'node:child_process';
import type { Command } from 'commander';
import { AGENT_SLICE_S, URL_SLICE_S, ciWait, realGh, realProbe } from '../../lib/ci-wait.js';
import { inAgentSession } from '../../lib/session-id.js';
import { findTool } from '../../lib/tool-finder.js';
import { resolveContextRoot } from '../../lib/context-path.js';
import { opsRootFromIntent } from '../../lib/lane-intent.js';
import { credentialsFor, readOpsCard } from '../../lib/ops-card.js';

/** The ops card's staging/preview login for this URL's own origin, exactly as `shots` sends it. */
function loginFor(raw: string): ReturnType<typeof credentialsFor> {
  try {
    const cwd = process.cwd();
    return credentialsFor(new URL(raw), readOpsCard(opsRootFromIntent(cwd) ?? resolveContextRoot(cwd), { worktree: cwd }), process.env);
  } catch { return null; }
}

export function registerCiCommand(program: Command): void {
  const ci = program
    .command('ci')
    .description('Continuous integration from an agent session, without holding it past the shell tool\'s ceiling');

  ci
    .command('wait')
    .argument('[run-id]', 'The GitHub Actions run id (digits)')
    .option('--branch <branch>', 'Wait on every run of one commit on this branch instead')
    .option('--sha <sha>', 'With --branch: that commit (default: this checkout\'s HEAD; a short sha is resolved to the full one)')
    .option('--url <url>', `Wait on a deploy instead: GET the URL (the ops card's staging login sent, as shots does) every 10 s, at most ${URL_SLICE_S}s by default: exit 0 "live <url>" (or "up <url>" with no --expect: the old build answers too), 3 = up but the --expect text is not in its HTML, 1 = "failed <url>" with its last answer; never run it again`)
    .option('--expect <text>', 'With --url: text only the new version has in its served HTML (a build id, a /version answer; a JS-drawn page holds its visible text only in the browser)')
    .option('--slice <seconds>', `How long this call may wait (in an agent session at most ${AGENT_SLICE_S}, the default; ${URL_SLICE_S} for --url)`)
    .description(`Wait for a CI run to finish, polling gh run view (never gh run watch): exit 0 = green, 1 = red (failed jobs and the failed log, as data), 4 = still running after the slice (run the same command again), 2 = bad input or no gh. In an agent session a call stops at ${AGENT_SLICE_S}s, before the 600 s tool ceiling. Never reruns a run. With --url: a deploy's one bounded wait, live or failed with the URL`)
    .action(async (runId: string | undefined, opts: { branch?: string; sha?: string; slice?: string; url?: string; expect?: string }) => {
      // A branch wait is for one commit: HEAD unless named, always the full sha.
      let sha = opts.sha;
      if (opts.branch !== undefined && (sha === undefined || /^[0-9a-f]{4,39}$/.test(sha))) {
        try { sha = execFileSync('git', ['rev-parse', '--verify', '--quiet', `${sha ?? 'HEAD'}^{commit}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim(); } catch { /* ciWait names what is missing */ }
      }
      const r = await ciWait({ runId, branch: opts.branch, sha, slice: opts.slice, url: opts.url, expect: opts.expect }, {
        gh: opts.url !== undefined ? null : realGh(findTool(['gh'])),
        probe: realProbe(opts.url !== undefined ? loginFor(opts.url) : null),
        now: Date.now,
        sleep: (ms) => new Promise((done) => { setTimeout(done, ms); }),
        inAgent: inAgentSession(),
      });
      for (const l of r.lines) (r.exit === 0 ? process.stdout : process.stderr).write(`${l}\n`);
      process.exitCode = r.exit;
    });
}
