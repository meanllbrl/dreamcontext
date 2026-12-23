import { getStagedFiles } from '../marketing/git-guard.js';
import { rethrowBroken, runGit, runGitBuffer } from './sync-run.js';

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
  /** Only in an EARLIER version of the file, inside a commit the push would send. */
  past?: true;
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
    const content = shown(cwd, `:${relPath}`);
    if (content !== null) hits.push(...scrubContent(relPath, content));
  }
  return hits;
}

/**
 * The text of `spec`, or null when nothing is there (a deletion). A file of any size up to the
 * run's 256 MB is read: until 2026-12-23 one over 1 MB overflowed the default buffer, and the
 * failure was read as "nothing to check", so it went out unscrubbed. A read that fails while the
 * object IS there stops the sync.
 */
function shown(cwd: string, spec: string): string | null {
  try {
    return runGit(cwd, ['show', spec]);
  } catch (err) {
    rethrowBroken();
    let type: string;
    try { type = runGit(cwd, ['cat-file', '-t', spec]).trim(); } catch { rethrowBroken(); return null; }
    if (type !== 'blob') return null; // a submodule's commit
    throw err;
  }
}

/** The canonical empty tree: `<it>..<commit>` is a branch the remote does not have. */
const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * Scrub what a push of `<remote>..<commit>` sends: every file that differs at the range's end, and
 * every EARLIER version of any file its commits bring along. This is the pre-push gate for commits
 * that never went through our staged-commit scrub: a human-finished merge, or any locally-committed
 * work being pushed. A missing range or ref (an unborn remote branch) yields no hits.
 *
 * The earlier versions (2026-12-23): a key typed in, committed and taken out again is in no file at
 * the end, yet it is on the remote for good once the commits are. Such a hit carries `past`. The
 * disk is not read: a secret in no commit goes nowhere.
 */
export function scrubCommitRange(cwd: string, range: string): ScrubHit[] {
  const [from, tip = 'HEAD'] = range.split(/\.{2,3}/) as [string, string?];
  let raw: string;
  try {
    raw = runGit(cwd, ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', range]);
  } catch {
    rethrowBroken();
    return [];
  }
  const past = new Map<string, string>();
  // Exactly the objects the remote lacks, each once, however the commits are merged.
  const not = from === EMPTY_TREE_SHA ? ['--remotes=origin'] : [from];
  for (const line of runGit(cwd, ['rev-list', '--objects', tip || 'HEAD', '--not', ...not]).split('\n')) {
    const m = /^([0-9a-f]{40,64}) (.+)$/.exec(line);
    if (m) past.set(m[1]!, m[2]!);
  }
  // Of these, what the range's end still has. A file the remote has already is nobody's news.
  const end = new Map<string, string>();
  const parts = raw.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) /.exec(parts[i]!);
    if (m && m[1] !== '000000' && past.delete(m[2]!)) end.set(m[2]!, parts[i + 1]!);
  }
  const hits: ScrubHit[] = [];
  readBlobs(cwd, end, (path, text) => { hits.push(...scrubContent(path, text)); });
  const known = new Set(hits.map((h) => `${h.file} ${h.excerpt}`));
  readBlobs(cwd, past, (path, text) => {
    for (const h of scrubContent(path, text)) {
      if (known.has(`${h.file} ${h.excerpt}`)) continue;
      known.add(`${h.file} ${h.excerpt}`);
      hits.push({ ...h, past: true });
    }
  });
  return hits;
}

const BATCH_BYTES = 64 * 1024 * 1024;

/** The text of every BLOB of `ids` (id → its path), a few git calls for any number. THROWS. */
function readBlobs(cwd: string, ids: ReadonlyMap<string, string>, each: (path: string, text: string) => void): void {
  if (!ids.size) return;
  const lines = (list: readonly string[]): string => list.map((id) => `${id}\n`).join('');
  const sized = runGit(cwd, ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { stdin: lines([...ids.keys()]) }).split('\n').filter(Boolean).map((l) => l.split(' '));
  let batch: string[] = [];
  let bytes = 0;
  const flush = (): void => {
    if (!batch.length) return;
    const out = runGitBuffer(cwd, ['cat-file', '--batch'], { stdin: lines(batch) });
    let at = 0;
    for (const id of batch) {
      const nl = out.indexOf(10, at);
      const size = Number(out.subarray(at, nl).toString('utf-8').split(' ')[2]);
      if (nl === -1 || !Number.isFinite(size)) throw new Error(`git did not answer for ${ids.get(id)}: it could not be checked for secrets.`);
      each(ids.get(id)!, out.subarray(nl + 1, nl + 1 + size).toString('utf-8'));
      at = nl + 1 + size + 1;
    }
    batch = [];
    bytes = 0;
  };
  for (const [id, type, size] of sized) {
    if (type === 'tree' || type === 'commit' || type === 'tag') continue;
    if (type !== 'blob') throw new Error(`git cannot read ${ids.get(id!) ?? id}: it could not be checked for secrets.`);
    if (batch.length && bytes + Number(size) > BATCH_BYTES) flush();
    batch.push(id!);
    bytes += Number(size);
  }
  flush();
}

export function summarizeScrub(hits: ScrubHit[]): { blocks: ScrubHit[]; warns: ScrubHit[] } {
  return {
    blocks: hits.filter((h) => h.severity === 'block'),
    warns: hits.filter((h) => h.severity === 'warn'),
  };
}
