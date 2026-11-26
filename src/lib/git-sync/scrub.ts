import { execFileSync } from 'node:child_process';
import { getStagedFiles } from '../marketing/git-guard.js';

/**
 * The mandatory pre-commit/pre-push scrub gate for the sync engine.
 * Deterministic, no network. Called before EVERY commit — in-tree (S2),
 * full-repo whole-project push, and after a merge (a merge can reintroduce a
 * secret).
 *
 * Two severities:
 *  - BLOCK: a real, structured credential shape (GitHub/AWS/Google/Slack/
 *    OpenAI/Anthropic/Stripe API keys, private-key headers, 3-part JWTs).
 *    Aborts the commit/push loudly, everywhere.
 *  - WARN: a generic pattern that's OFTEN sensitive but sometimes legitimate
 *    prose (a home-directory path, a `token = "..."` style assignment).
 *    Non-blocking in every FOREGROUND mode (a human is present to judge);
 *    headless pull-only applies effective-`--strict` (amendment 4) where the
 *    caller treats warns as blocking too.
 *
 * A home-directory path is never a secret (2026-11-25: the daily background
 * sync ran `--strict` and stopped every day on `/Users/...` in notes, so two
 * projects went unsynced for weeks). Its rules stay WARN and are reported, but
 * `--strict` never escalates them: see `escalatesUnderStrict`.
 */

export interface ScrubHit {
  file: string;
  line: number;
  rule: string;
  severity: 'block' | 'warn';
  /** Redacted — the rule name + line context, NEVER the secret itself. */
  excerpt: string;
}

interface ScrubPattern {
  rule: string;
  severity: 'block' | 'warn';
  re: RegExp;
}

const PATTERNS: ScrubPattern[] = [
  { rule: 'github-pat', severity: 'block', re: /ghp_[A-Za-z0-9]{36}/ },
  { rule: 'github-pat-fine-grained', severity: 'block', re: /github_pat_[A-Za-z0-9_]{20,}/ },
  { rule: 'github-oauth-token', severity: 'block', re: /gh[ousr]_[A-Za-z0-9]{36,}/ },
  { rule: 'aws-access-key', severity: 'block', re: /AKIA[0-9A-Z]{16}/ },
  { rule: 'google-api-key', severity: 'block', re: /AIza[0-9A-Za-z\-_]{35}/ },
  { rule: 'slack-token', severity: 'block', re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { rule: 'anthropic-key', severity: 'block', re: /sk-ant-[A-Za-z0-9\-_]{20,}/ },
  { rule: 'stripe-live-key', severity: 'block', re: /sk_live_[A-Za-z0-9]{10,}/ },
  { rule: 'openai-key', severity: 'block', re: /sk-[A-Za-z0-9]{20,}/ },
  { rule: 'private-key-header', severity: 'block', re: /-----BEGIN[A-Z ]*PRIVATE KEY-----/ },
  { rule: 'jwt', severity: 'block', re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { rule: 'home-path', severity: 'warn', re: /\/(?:Users|home)\/[A-Za-z0-9._-]+\// },
  { rule: 'windows-home-path', severity: 'warn', re: /C:\\Users\\[A-Za-z0-9._-]+\\/ },
  {
    rule: 'generic-secret-assignment',
    severity: 'warn',
    re: /(?:password|secret|token|api[_-]?key)\s*[:=]\s*['"][^'"]{12,}['"]/i,
  },
];

/** WARN rules that stay a warning under `--strict` too: a path names a folder, never a credential. */
const NEVER_STRICT_RULES: ReadonlySet<string> = new Set(['home-path', 'windows-home-path']);

/** Does `--strict` (or a headless effective-strict gate) turn this WARN hit into a stop? */
export function escalatesUnderStrict(hit: Pick<ScrubHit, 'rule' | 'severity'>): boolean {
  return hit.severity === 'warn' && !NEVER_STRICT_RULES.has(hit.rule);
}

function redactLine(line: string, match: string, rule: string): string {
  const redacted = line.split(match).join('[REDACTED]');
  const trimmed = redacted.length > 140 ? `${redacted.slice(0, 137)}...` : redacted;
  return `${rule}: ${trimmed.trim()}`;
}

/** Scrub in-memory content for one file. Pure — no I/O. */
export function scrubContent(relPath: string, content: string): ScrubHit[] {
  const hits: ScrubHit[] = [];
  const lines = content.split('\n');
  lines.forEach((line, idx) => {
    for (const p of PATTERNS) {
      const m = line.match(p.re);
      if (m) {
        hits.push({
          file: relPath,
          line: idx + 1,
          rule: p.rule,
          severity: p.severity,
          excerpt: redactLine(line, m[0], p.rule),
        });
      }
    }
  });
  return hits;
}

/**
 * Scrub every currently-staged file, reading each from the git INDEX (what's
 * actually about to be committed, not just the working tree) via
 * `git show :<path>`. Binary/unreadable/deleted entries are skipped.
 *
 * `pathPrefix`, when given, scopes scrubbing to staged paths under that prefix
 * (in-tree mode stages `_dream_context/` only, but other unrelated files may
 * already be staged in the code repo — scrub must not report on those).
 */
export function scrubStagedFiles(cwd: string, opts?: { pathPrefix?: string }): ScrubHit[] {
  const staged = getStagedFiles(cwd).filter((p) => !opts?.pathPrefix || p.startsWith(opts.pathPrefix));
  const hits: ScrubHit[] = [];
  for (const relPath of staged) {
    let content: string;
    try {
      content = execFileSync('git', ['show', `:${relPath}`], {
        cwd,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      continue; // binary / deleted / unreadable — skip
    }
    hits.push(...scrubContent(relPath, content));
  }
  return hits;
}

/**
 * Scrub every file changed across a commit RANGE (e.g. `origin/main..HEAD`), reading
 * each file's content from HEAD. This is the pre-push gate for commits that never went
 * through our staged-commit scrub — a human-finished merge, or any locally-committed
 * work being pushed. Best-effort: a missing range/ref (e.g. an unborn remote branch)
 * yields no hits rather than throwing.
 */
export function scrubCommitRange(cwd: string, range: string): ScrubHit[] {
  let raw: string;
  try {
    raw = execFileSync('git', ['diff', '--name-only', '-z', range], {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return [];
  }
  const files = raw.split('\0').filter((p) => p.length > 0);
  const hits: ScrubHit[] = [];
  for (const relPath of files) {
    let content: string;
    try {
      content = execFileSync('git', ['show', `HEAD:${relPath}`], {
        cwd,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      continue; // deleted in HEAD / binary / unreadable — skip
    }
    hits.push(...scrubContent(relPath, content));
  }
  return hits;
}

export function summarizeScrub(hits: ScrubHit[]): { blocks: ScrubHit[]; warns: ScrubHit[] } {
  return {
    blocks: hits.filter((h) => h.severity === 'block'),
    warns: hits.filter((h) => h.severity === 'warn'),
  };
}
