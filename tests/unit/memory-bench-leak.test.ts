/**
 * SG1: no owner data enters the code repo (plan hafiza-en-iyi D14, SG1; acceptance criteria 13, 24).
 *
 * Invariant: against the newest published branch HEAD builds on ({@link publishedBase}: a remote's
 * dev, beta or main), no file gains an occurrence of a denylisted token, and no commit message on the
 * branch (`git log <base>..HEAD`) contains one.
 *
 * The denylist is read at RUN TIME from this machine and is never written into the repo:
 *   - the names in ~/.dreamcontext/vaults.json, except the product's own (`dreamcontext…`);
 *   - linked repo names (~/.dreamcontext/linked-repos.json: each URL's repo name and each folder's name);
 *   - the git identity (user.name, user.email of the repo);
 *   - the people files of every registered vault (`_dream_context/people/people.json`: names, emails);
 *   - Turkish mobile numbers, by pattern;
 *   - when <store>/set.json exists (the bench-202611 store), the store's case texts, line by line.
 *     The case file is read raw here, NOT through schema.ts readCases: this is a denylist scan, not a
 *     measurement; it scores nothing and so does not enter the held-read log.
 *
 * Counting: for every file that differs between the merge base of that branch and HEAD (the WORKING
 * TREE, so an uncommitted edit counts) and every untracked, not-ignored file, the denylisted tokens
 * are counted in the base version and in the working tree; a file whose count of any token goes up
 * fails. A file that does not differ cannot gain anything, so it is not read.
 *
 * Self-skips where the machine has no vault registry or the repo has no published branch ref (CI, a fresh
 * clone). The scanner itself is proven on a temp git repo with a fictional denylist: it fails on a
 * planted token in a file and in a commit message and passes without them.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');

// ─── the denylist ───────────────────────────────────────────────────────────

export interface Denylist {
  /** Names: matched case-insensitively, as whole words (no letter or digit on either side). */
  words: string[];
  /** Case texts: matched exactly, as substrings. */
  lines: string[];
  /** Patterns (Turkish mobile numbers). */
  patterns: RegExp[];
  /**
   * Case lines (a subset of `lines`) that rode into {@link FRAME_SESSIONS}+ sessions: most likely text the
   * product injects. They stay denylisted; {@link scanLeaks} lets one through only in a product-text
   * file or when another tracked file holds it too (a pasted private block line is neither).
   */
  frames?: string[];
}

/**
 * A Turkish mobile number with its country or trunk prefix: +90 5xx xxx xx xx, 05xxxxxxxxx, 0090 …
 * Never inside a hex run (a sha or hash holds 11-digit runs starting with 05 that are no number).
 */
export const TR_MOBILE = /(?<![0-9A-Fa-f])(?:\+90|0090|90|0)[\s.-]?\(?5\d{2}\)?[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}(?![0-9A-Fa-f])/g;

/** Names shorter than this are too common to scan for (and no vault or person is named so). */
const MIN_WORD = 4;
/** Case lines shorter than this are ordinary words ("ok", "devam et"), not owner data. */
const MIN_LINE = 24;

const isProductName = (s: string): boolean => /^dreamcontext/i.test(s.trim());

/**
 * Generic role words a people file or registry may use as a display name ("Owner", "Kullanıcı"): an
 * ordinary word of every codebase, not owner data. Dropped only as a single-word name; a multi-word or
 * proper name is always kept.
 */
export const GENERIC_ROLE_WORDS: ReadonlySet<string> = new Set([
  'owner', 'user', 'admin', 'administrator', 'me', 'you', 'team', 'assistant', 'agent', 'claude',
  'sahip', 'kullanıcı', 'kullanici', 'yönetici', 'yonetici', 'ekip', 'asistan', 'ajan', 'ben', 'sen',
]);
/** Case-insensitive in both the plain and the Turkish sense ("ADMIN" and "KULLANICI" both fold to the list). */
const isGenericRoleWord = (s: string): boolean => {
  const t = s.trim();
  if (/\s/.test(t)) return false;
  return GENERIC_ROLE_WORDS.has(t.toLowerCase()) || GENERIC_ROLE_WORDS.has(t.toLocaleLowerCase('tr'));
};

function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf-8')); } catch { return null; }
}

/** Read as the owner of `home` sees it: the suite runs with a scratch HOME of its own (tests/setup/run-tmp.ts). */
function gitConfig(repo: string, key: string, home: string): string {
  const r = spawnSync('git', ['-C', repo, 'config', '--get', key], { encoding: 'utf-8', env: { ...gitEnv(), HOME: home } });
  return (r.stdout ?? '').trim();
}

/** The caller's git variables never steer these git calls. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  return env;
}

/** `baseRef`: the tree whose tracked files count as already public (the published base); without it no line is dropped for it. */
export function buildDenylist(o: { home: string; repo: string; store?: string; baseRef?: string }): Denylist {
  const words = new Set<string>();
  const addWord = (w: unknown): void => {
    if (typeof w !== 'string') return;
    const t = w.trim();
    if (t.length >= MIN_WORD && !isProductName(t) && !isGenericRoleWord(t)) words.add(t);
  };
  const reg = readJson(join(o.home, '.dreamcontext', 'vaults.json')) as { vaults?: Array<{ name?: unknown; path?: unknown }> } | null;
  const vaults = Array.isArray(reg?.vaults) ? reg!.vaults : [];
  for (const v of vaults) {
    addWord(v.name);
    if (typeof v.path === 'string') {
      const people = readJson(join(v.path, '_dream_context', 'people', 'people.json')) as { people?: Record<string, { name?: unknown; emails?: unknown }> } | null;
      for (const p of Object.values(people?.people ?? {})) {
        addWord(p?.name);
        if (Array.isArray(p?.emails)) for (const e of p.emails) addWord(e);
      }
    }
  }
  const linked = readJson(join(o.home, '.dreamcontext', 'linked-repos.json')) as { repos?: Record<string, unknown> } | null;
  for (const [url, path] of Object.entries(linked?.repos ?? {})) {
    addWord(basename(url.replace(/\.git$/, '').replace(/\/+$/, '')));
    if (typeof path === 'string') addWord(basename(path));
  }
  addWord(gitConfig(o.repo, 'user.name', o.home));
  addWord(gitConfig(o.repo, 'user.email', o.home));

  const lines = new Set<string>();
  const frames = new Set<string>();
  if (o.store && existsSync(join(o.store, 'set.json'))) {
    const casesFile = join(o.store, 'cases.jsonl');
    const raw = existsSync(casesFile) ? readFileSync(casesFile, 'utf-8') : '';
    const sessionsOf = new Map<string, Set<string>>();
    for (const row of raw.split('\n')) {
      if (!row.trim()) continue;
      let c: { id?: unknown; session?: unknown; raw?: unknown; prior?: Array<{ text?: unknown }> };
      try { c = JSON.parse(row); } catch { continue; }
      const session = String(c.session ?? c.id ?? '');
      const texts = [c.raw, ...(Array.isArray(c.prior) ? c.prior.map((p) => p?.text) : [])];
      for (const t of texts) {
        if (typeof t !== 'string') continue;
        for (const l of t.split('\n')) {
          const s = l.trim();
          if (s.length < MIN_LINE || !isOwnWords(s)) continue;
          lines.add(s);
          let set = sessionsOf.get(s);
          if (!set) { set = new Set(); sessionsOf.set(s, set); }
          set.add(session);
        }
      }
    }
    // A line that rides into FRAME_SESSIONS or more different sessions may be text the product injects
    // into every turn (the Super briefing), but the same lines also carry private data the server
    // pastes into every turn (child replies, the roster), so it is only MARKED here, never dropped.
    // His learned rules are never a frame: injected into every session, yet his words (`[<id>]`).
    for (const [l, set] of sessionsOf) if (set.size >= FRAME_SESSIONS && !RULE_MARK.test(l)) frames.add(l);
    // A line the base tree already holds is public product text (a task-notification frame, a
    // pasted hook line), not his words.
    if (o.baseRef && lines.size) for (const l of publicLines(o.repo, o.baseRef, [...lines])) lines.delete(l);
  }
  return { words: [...words], lines: [...lines], patterns: [TR_MOBILE], frames: [...frames].filter((l) => lines.has(l)) };
}

/** A case line seen in this many different sessions may be injected product text (a frame). */
const FRAME_SESSIONS = 3;
/** Files that ARE the product's own prompt text: a frame line may sit in them without a second copy. */
const PRODUCT_TEXT_FILES = /^(?:skill\/|tests\/fixtures\/super-briefing)/;
/** A learned-rule line as the snapshot injects it ends in its id: `… [ldhaczm4ik]` (also `[id, said again]`). */
const RULE_MARK = /\[[a-z0-9]{10}(?:,[^\]]*)?\]\s*$|\[[a-z0-9]{10}[,\]…]/;

/** At least this many natural-language words (letters only, 3+ letters) for a line to be his words. */
const MIN_NATURAL_WORDS = 4;
/** More than this share of symbol characters (not a letter, digit or space): code or markup. */
const MAX_SYMBOL_SHARE = 0.3;

/**
 * A case line that is the owner's own words, not pasted code or markup: at least
 * {@link MIN_NATURAL_WORDS} letters-only words, at most {@link MAX_SYMBOL_SHARE} symbol characters,
 * and not wholly inside one XML-like tag (`<status>completed</status>`, `<voice-take id="v1">`).
 */
export function isOwnWords(line: string): boolean {
  const s = line.trim();
  if (/^<[^<>]+>$/.test(s) || /^<([A-Za-z][\w:-]*)\b[^<>]*>[^<>]*<\/\1>$/.test(s)) return false;
  // Code that keeps under the symbol share (`if (!x) { return { ok: false }; }`): braces, arrows,
  // strict equality, a call written `name(…)`, a statement ending in `;`.
  if (/[{}]|=>|[!=]==|;\s*$|[A-Za-z_$][\w$]*\([^()]*\)/.test(s)) return false;
  const chars = [...s];
  const symbols = chars.filter((ch) => !/[\p{L}\p{N}\s]/u.test(ch)).length;
  if (chars.length === 0 || symbols / chars.length > MAX_SYMBOL_SHARE) return false;
  const natural = s.split(/\s+/)
    .map((w) => w.replace(/^[.,;:!?'"“”‘’()…«»-]+|[.,;:!?'"“”‘’()…«»-]+$/gu, ''))
    .filter((w) => /^\p{L}{3,}$/u.test(w)).length;
  return natural >= MIN_NATURAL_WORDS;
}

/**
 * The candidate lines that are a line of a tracked text file of `baseRef`'s tree, both trimmed (one
 * `git grep -e ''` dump of the base, about 1.5M lines in 0.2 s). An exact-line match, not a substring
 * search: `git grep -F -f` with the store's ~30k case lines did not finish in five minutes, and a
 * pasted frame or hook line is a whole line of the file it came from.
 */
function publicLines(repo: string, baseRef: string, candidates: readonly string[]): Set<string> {
  const r = spawnSync('git', ['-C', repo, 'grep', '-h', '-I', '--no-color', '-e', '', baseRef, '--'], { encoding: 'utf-8', maxBuffer: 1 << 30, env: gitEnv() });
  const base = new Set<string>();
  for (const l of (r.stdout ?? '').split('\n')) { const s = l.trim(); if (s.length >= MIN_LINE) base.add(s); }
  return new Set(candidates.filter((c) => base.has(c)));
}

// ─── counting ───────────────────────────────────────────────────────────────

/** Letters and digits only: the same sentence re-wrapped, re-quoted or split into string pieces still matches. */
const flatten = (s: string): string => s.replace(/[^\p{L}\p{N}]+/gu, '');
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRes = new Map<string, RegExp>();
function wordRe(w: string): RegExp {
  let re = wordRes.get(w);
  if (!re) { re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(w)}(?![\\p{L}\\p{N}])`, 'giu'); wordRes.set(w, re); }
  return re;
}

function countSub(text: string, sub: string): number {
  let n = 0;
  for (let i = text.indexOf(sub); i >= 0; i = text.indexOf(sub, i + sub.length)) n++;
  return n;
}

/** token label -> occurrences. Labels never carry the token itself for patterns (a number stays out of the report). */
export function countTokens(text: string, d: Denylist): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of d.words) { const n = (text.match(wordRe(w)) ?? []).length; if (n) out.set(`word:${w}`, n); }
  for (const l of d.lines) { const n = countSub(text, l); if (n) out.set(`line:${l}`, n); }
  d.patterns.forEach((p, i) => {
    const re = new RegExp(p.source, p.flags.includes('g') ? p.flags : `${p.flags}g`);
    const n = (text.match(re) ?? []).length;
    if (n) out.set(`pattern:${i}`, n);
  });
  return out;
}

const MAX_SCAN_BYTES = 4 * 1024 * 1024;

function git(repo: string, args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf-8', maxBuffer: 1 << 28, env: gitEnv() });
}

function baseText(repo: string, base: string, path: string): string {
  const r = spawnSync('git', ['-C', repo, 'show', `${base}:${path}`], { encoding: 'buffer', maxBuffer: 1 << 28, env: gitEnv() });
  if (r.status !== 0 || !r.stdout) return '';
  return textOf(r.stdout);
}

function textOf(b: Buffer): string {
  if (b.length > MAX_SCAN_BYTES || b.subarray(0, 8000).includes(0)) return '';
  return b.toString('utf-8');
}

export interface LeakReport {
  /** Files whose count of a token went up (the token is described, never quoted for patterns). */
  gains: Array<{ file: string; token: string; base: number; head: number }>;
  /** Commits whose message holds a token. */
  messages: Array<{ commit: string; token: string }>;
}

/** Labels that are safe to print: a word or a pattern index; a case line is shown only by its length. */
const shown = (label: string): string => (label.startsWith('line:') ? `a case line (${label.length - 5} chars)` : label);

/**
 * `publicRef`: a case line that the tree of this ref already holds anywhere inside a file is public
 * product text, not his words, even when it is no whole line there (a prompt the product writes as
 * quoted string pieces: the owner's session carries it assembled, line by line). buildDenylist drops
 * the exact-line matches cheaply; this catches the rest, checked only for a line that would fail.
 * In a commit MESSAGE a name the published tree already shows is no new owner data either (the
 * message is published with that tree; a branch named after an already public project said nothing
 * new). A FILE still may not gain one: the per-file count is how a name stops spreading.
 */
export function scanLeaks(o: { repo: string; base: string; range: string; deny: Denylist; publicRef?: string }): LeakReport {
  let dump: string | null = null;
  let flat: string | null = null;
  const publicText = (): string => {
    if (dump === null) {
      const r = spawnSync('git', ['-C', o.repo, 'grep', '-h', '-I', '--no-color', '-e', '', o.publicRef!, '--'], { encoding: 'utf-8', maxBuffer: 1 << 30, env: gitEnv() });
      dump = r.stdout ?? '';
    }
    return dump;
  };
  let treeFlat: string | null = null;
  /** A frame line another tracked file of the working tree holds as well (a second copy, counted flattened). */
  const heldElsewhere = (line: string, file: string): boolean => {
    if (treeFlat === null) {
      const r = spawnSync('git', ['-C', o.repo, 'grep', '-h', '-I', '--no-color', '-e', '', '--'], { encoding: 'utf-8', maxBuffer: 1 << 30, env: gitEnv() });
      treeFlat = flatten(r.stdout ?? '');
    }
    const needle = flatten(line);
    const abs = join(o.repo, file);
    const own = existsSync(abs) ? countSub(flatten(textOf(readFileSync(abs))), needle) : 0;
    return countSub(treeFlat, needle) - own > 0;
  };
  const isFrame = (line: string, file?: string): boolean => {
    if (!file || !o.deny.frames?.includes(line)) return false;
    return PRODUCT_TEXT_FILES.test(file) || heldElsewhere(line, file);
  };
  const isPublic = (token: string, inMessage = false, file?: string): boolean => {
    if (token.startsWith('line:') && isFrame(token.slice(5), file)) return true;
    if (!o.publicRef) return false;
    if (token.startsWith('line:')) {
      const line = token.slice(5);
      return publicText().includes(line) || (flat !== null || (flat = flatten(publicText())), flat.includes(flatten(line)));
    }
    if (inMessage && token.startsWith('word:')) return wordRe(token.slice(5)).test(publicText());
    return false;
  };
  const changed = git(o.repo, ['diff', '--name-only', '-z', o.base]).split('\0').filter(Boolean);
  const untracked = git(o.repo, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  const gains: LeakReport['gains'] = [];
  for (const file of [...new Set([...changed, ...untracked])]) {
    const abs = join(o.repo, file);
    const head = existsSync(abs) ? countTokens(textOf(readFileSync(abs)), o.deny) : new Map<string, number>();
    if (head.size === 0) continue;
    const before = countTokens(baseText(o.repo, o.base, file), o.deny);
    for (const [token, n] of head) {
      const b = before.get(token) ?? 0;
      if (n > b && !isPublic(token, false, file)) gains.push({ file, token: shown(token), base: b, head: n });
    }
  }
  const messages: LeakReport['messages'] = [];
  const log = git(o.repo, ['log', '--format=%H%x00%B%x01', o.range]);
  for (const rec of log.split('\x01')) {
    const at = rec.indexOf('\0');
    if (at < 0) continue;
    const commit = rec.slice(0, at).trim();
    for (const token of countTokens(rec.slice(at + 1), o.deny).keys()) if (!isPublic(token, true)) messages.push({ commit, token: shown(token) });
  }
  return { gains, messages };
}

/**
 * The newest published state HEAD builds on: of every remote's `dev`, `beta` and `main` branch
 * (the remote's name flips between `origin` and `main` on the owner's Mac), the one with the fewest
 * commits between it and HEAD. Pinned to `main/dev` before 2026-12-17, the scan grew with every
 * commit published through beta after dev's last push (1,207 commits, 80 "gains" and commit
 * messages that were already public and can never be rewritten). Null when there is none.
 */
export function publishedBase(repo: string): string | null {
  const r = spawnSync('git', ['-C', repo, 'for-each-ref', '--format=%(refname:short)', 'refs/remotes'], { encoding: 'utf-8', env: gitEnv() });
  let best: { ref: string; ahead: number } | null = null;
  for (const ref of (r.stdout ?? '').split('\n').map((l) => l.trim()).filter((l) => /^[^/]+\/(dev|beta|main)$/.test(l))) {
    const c = spawnSync('git', ['-C', repo, 'rev-list', '--count', `${ref}..HEAD`], { encoding: 'utf-8', env: gitEnv() });
    const ahead = Number((c.stdout ?? '').trim());
    if (c.status !== 0 || !Number.isFinite(ahead)) continue;
    if (!best || ahead < best.ahead) best = { ref, ahead };
  }
  return best?.ref ?? null;
}

// ─── the real check ─────────────────────────────────────────────────────────

/** The tracked files the package ships as code or prompt text: src, dashboard/src, agents, `skill` and every `skill-*` folder. */
export function shippedFiles(repo: string): string[] {
  const roots = ['src', 'dashboard/src', 'agents', 'skill', ...readdirSync(repo).filter((n) => n.startsWith('skill-'))];
  return git(repo, ['ls-files', '-z', '--', ...roots]).split('\0').filter((f) => f && existsSync(join(repo, f)));
}

// The developer's real home: the run itself has an empty one (tests/setup/run-tmp.ts), and this
// scan is about what is on THIS machine.
const HOME = process.env.DREAMCONTEXT_TEST_REAL_HOME ?? homedir();
const HAS_REGISTRY = existsSync(join(HOME, '.dreamcontext', 'vaults.json'));
const BASE_REF = publishedBase(ROOT);

describe('SG1: no owner data in the repo', () => {
  it.skipIf(!HAS_REGISTRY || !BASE_REF)('no file gains a denylisted token against the newest published branch, and no branch commit message holds one', () => {
    const ref = BASE_REF!;
    const base = git(ROOT, ['merge-base', ref, 'HEAD']).trim();
    const deny = buildDenylist({ home: HOME, repo: ROOT, store: join(HOME, '.dreamcontext', 'eval-frozen', 'bench-202611'), baseRef: ref });
    const r = scanLeaks({ repo: ROOT, base, range: `${ref}..HEAD`, deny, publicRef: ref });
    expect(r.gains, `files that gained a denylisted token against ${ref}`).toEqual([]);
    expect(r.messages, `commit messages in ${ref}..HEAD that hold a denylisted token`).toEqual([]);
  }, 120_000);

  // The gains check above only sees a file that CHANGED, so a name that was already in shipped source
  // stayed for good (a connected project's name sat in code comments after it was spread by them).
  // This one reads every shipped file whole: the app code, the dashboard, the agent definitions and
  // every skill folder the package ships. Names only: case lines are the owner's words in sessions,
  // which a fixture or a product prompt may legitimately hold.
  it.skipIf(!HAS_REGISTRY)('no shipped source file (src, dashboard/src, agents, skill folders) holds a denylisted name', () => {
    const deny = buildDenylist({ home: HOME, repo: ROOT });
    const hits = shippedFiles(ROOT).flatMap((file) => {
      const text = textOf(readFileSync(join(ROOT, file)));
      return [...countTokens(text, { ...deny, lines: [], patterns: [] }).keys()].map((token) => ({ file, token }));
    });
    expect(hits, 'shipped files that name a denylisted word: use a synthetic name (knowledge/patterns/synthetic-fixtures-for-published-artifacts.md)').toEqual([]);
  }, 120_000);

  if (!HAS_REGISTRY || !BASE_REF) {
    it('says why the real check was skipped', () => {
      // eslint-disable-next-line no-console
      console.warn(`[memory-bench-leak] skipped the real scan: ${!HAS_REGISTRY ? 'no ~/.dreamcontext/vaults.json on this machine' : 'no published dev, beta or main branch of a remote in this checkout'}`);
      expect(true).toBe(true);
    });
  }
});

// ─── proof of the scanner (a temp repo, a fictional denylist) ──────────────

describe('SG1 scanner proof', () => {
  let dir: string;
  let repo: string;
  let home: string;

  const run = (args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf-8', env: { ...gitEnv(), GIT_CONFIG_NOSYSTEM: '1', HOME: home } });
  const commit = (msg: string): string => { run(['add', '-A']); run(['commit', '-q', '--no-verify', '-m', msg]); return run(['rev-parse', 'HEAD']).trim(); };

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'bench-leak-')));
    repo = join(dir, 'repo');
    home = join(dir, 'home');
    mkdirSync(repo, { recursive: true });
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    run(['init', '-q', '-b', 'trunk']);
    run(['config', 'user.name', 'Kerem Çınar']);
    run(['config', 'user.email', 'kerem@example.com']);
    run(['config', 'commit.gpgsign', 'false']);
    writeFileSync(join(repo, 'notes.md'), 'A note that already names Zorbaville once.\n');
    writeFileSync(join(repo, 'clean.md'), 'Nothing to see.\n');
    commit('base');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const deny: Denylist = { words: ['Zorbaville'], lines: ['the parcel for the blue warehouse never came'], patterns: [TR_MOBILE] };
  const base = (): string => run(['rev-list', '--max-parents=0', 'HEAD']).trim();

  it('passes on a branch that adds no token (a token already at the base is not a gain)', () => {
    const b = base();
    writeFileSync(join(repo, 'clean.md'), 'Still nothing to see, now longer.\n');
    commit('tidy the clean note');
    const r = scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny });
    expect(r).toEqual({ gains: [], messages: [] });
  });

  it('a phone number counts, a digit run inside a sha does not', () => {
    // Built from parts so this test file itself never holds a number of that shape.
    const local = ['0', '532 ', '123 ', '45 ', '67'].join('');
    expect(`call ${local} today`.match(TR_MOBILE)).toHaveLength(1);
    expect(['+', '90 ', '532 ', '123 ', '45 ', '67'].join('').match(TR_MOBILE)).toHaveLength(1);
    expect("'e7641fb6b05206882783f265f4ead04a'".match(TR_MOBILE)).toBeNull();
  });

  it('fails on a planted name in a file, committed or only in the working tree', () => {
    const b = base();
    writeFileSync(join(repo, 'clean.md'), 'Ask zorbaville about it.\n');
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny }).gains).toEqual([{ file: 'clean.md', token: 'word:Zorbaville', base: 0, head: 1 }]);
    commit('neutral message');
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny }).gains).toEqual([{ file: 'clean.md', token: 'word:Zorbaville', base: 0, head: 1 }]);
  });

  it('fails when a file that already had the name gains one more, and on a new untracked file', () => {
    const b = base();
    writeFileSync(join(repo, 'notes.md'), 'A note that already names Zorbaville once. And Zorbaville again.\n');
    writeFileSync(join(repo, 'new.md'), 'Zorbaville\n');
    const files = scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny }).gains.map((g) => g.file).sort();
    expect(files).toEqual(['new.md', 'notes.md']);
  });

  it('a name inside a longer word is not a match', () => {
    const b = base();
    writeFileSync(join(repo, 'clean.md'), 'Zorbavilleish is another word.\n');
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny }).gains).toEqual([]);
  });

  it('with publicRef: a message naming a name the published tree shows passes, a file still may not gain it, a private name still fails', () => {
    const b = base();
    writeFileSync(join(repo, 'clean.md'), 'A neutral change.\n');
    commit('merge the zorbaville branch');
    const deny2: Denylist = { ...deny, words: ['Zorbaville', 'Quillbury'] };
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny: deny2, publicRef: b }).messages).toEqual([]);
    writeFileSync(join(repo, 'clean.md'), 'Another neutral change.\n');
    const sha = commit('ask quillbury');
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny: deny2, publicRef: b }).messages).toEqual([{ commit: sha, token: 'word:Quillbury' }]);
    writeFileSync(join(repo, 'clean.md'), 'Ask Zorbaville.\n');
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny: deny2, publicRef: b }).gains).toEqual([{ file: 'clean.md', token: 'word:Zorbaville', base: 0, head: 1 }]);
  });

  it('with publicRef: a case line the published tree holds inside a quoted string is no gain', () => {
    writeFileSync(join(repo, 'prompt.ts'), "export const P = 'the parcel for the blue warehouse never came' + ' twice';\n");
    const b = commit('product prompt');
    writeFileSync(join(repo, 'copy.ts'), "const Q = 'the parcel for the blue warehouse never came';\n");
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny, publicRef: b }).gains).toEqual([]);
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny }).gains.map((g) => g.token)).toEqual(['a case line (44 chars)']);
  });

  it('fails on a planted name in a commit message', () => {
    const b = base();
    writeFileSync(join(repo, 'clean.md'), 'A neutral change.\n');
    const sha = commit('fix the checkout for Zorbaville');
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny }).messages).toEqual([{ commit: sha, token: 'word:Zorbaville' }]);
  });

  it('fails on a planted case line and on a Turkish mobile number, and never prints either', () => {
    const b = base();
    // Built from parts so this test file itself never holds a number of that shape.
    const number = ['+', '90', ' 5', '00 ', '000 ', '00 ', '00'].join('');
    writeFileSync(join(repo, 'clean.md'), `Call ${number}.\nShe wrote: the parcel for the blue warehouse never came\n`);
    const r = scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny });
    expect(r.gains.map((g) => g.token).sort()).toEqual(['a case line (44 chars)', 'pattern:0']);
    expect(JSON.stringify(r)).not.toContain('500');
    expect(JSON.stringify(r)).not.toContain('blue warehouse');
  });

  it('builds the denylist from a machine: registry names but not the product\'s, people, linked repos, git identity, store lines', () => {
    const vault = join(dir, 'acme-shop');
    mkdirSync(join(vault, '_dream_context', 'people'), { recursive: true });
    writeFileSync(join(vault, '_dream_context', 'people', 'people.json'), JSON.stringify({ version: 1, people: { 'ada-yilmaz': { name: 'Ada Yılmaz', emails: ['ada@example.com'] } } }));
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme-shop', path: vault }, { name: 'dreamcontext', path: join(dir, 'product') }, { name: 'abc', path: join(dir, 'abc') }] }));
    writeFileSync(join(home, '.dreamcontext', 'linked-repos.json'), JSON.stringify({ repos: { 'https://github.com/example/acme-storefront.git': join(dir, 'acme-storefront-local'), 'https://github.com/example/dreamcontext.git': join(dir, 'dc') } }));
    const store = join(dir, 'store');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'set.json'), '{}');
    writeFileSync(join(store, 'cases.jsonl'), `${JSON.stringify({ raw: 'ok\nthe parcel for the blue warehouse never came', prior: [{ text: 'where is the order for the corner shop' }] })}\n`);
    const d = buildDenylist({ home, repo, store });
    expect(d.words.sort()).toEqual(['Ada Yılmaz', 'Kerem Çınar', 'acme-shop', 'acme-storefront', 'acme-storefront-local', 'ada@example.com', 'kerem@example.com'].sort());
    expect(d.lines.sort()).toEqual(['the parcel for the blue warehouse never came', 'where is the order for the corner shop']);
    expect(d.patterns).toEqual([TR_MOBILE]);
  });

  it('drops a single generic role word as a name (Owner, KULLANICI, Admin), keeps multi-word and proper names', () => {
    const vault = join(dir, 'acme-shop');
    mkdirSync(join(vault, '_dream_context', 'people'), { recursive: true });
    writeFileSync(join(vault, '_dream_context', 'people', 'people.json'), JSON.stringify({ version: 1, people: {
      owner: { name: 'Owner', emails: [] }, k: { name: 'KULLANICI', emails: [] }, a: { name: 'ADMIN', emails: [] },
      t: { name: 'Team', emails: [] }, s: { name: 'Sahip', emails: [] }, lead: { name: 'Owner Team Lead', emails: [] }, z: { name: 'Zorbaville', emails: [] },
    } }));
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme-shop', path: vault }] }));
    const d = buildDenylist({ home, repo });
    for (const w of ['Owner', 'KULLANICI', 'ADMIN', 'Team', 'Sahip']) expect(d.words, w).not.toContain(w);
    for (const w of ['Owner Team Lead', 'Zorbaville', 'acme-shop', 'Kerem Çınar']) expect(d.words, w).toContain(w);
  });

  it('a case line that is pasted code, markup or already public base text is not denylisted; his own sentence is', () => {
    // Public product text already in the base tree.
    writeFileSync(join(repo, 'frame.md'), 'The finished-task frame: the background task finished and its summary follows below\n');
    const b = commit('product text');
    const store = join(dir, 'store');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'set.json'), '{}');
    const raw = [
      '<status>completed</status>',
      '<task-notification><task-id>bg01</task-id></task-notification>',
      'const rows = readJsonl(join(store, "cases.jsonl")).filter((r) => r.half === "train");',
      'if (!existsSync(p)) { return { ok: false, why: "missing" }; }',
      'The finished-task frame: the background task finished and its summary follows below',
      'kerem said the blue gift paper must ship before friday or the launch slips',
    ].join('\n');
    writeFileSync(join(store, 'cases.jsonl'), `${JSON.stringify({ raw, prior: [] })}\n`);
    const d = buildDenylist({ home, repo, store, baseRef: b });
    expect(d.lines).toEqual(['kerem said the blue gift paper must ship before friday or the launch slips']);
    expect(isOwnWords('<status>completed</status>')).toBe(false);
    expect(isOwnWords('const rows = readJsonl(join(store, "cases.jsonl")).filter((r) => r.half === "train");')).toBe(false);
    expect(isOwnWords('hediye paketi ödeme adımında görünmüyor, yarın sabaha kadar düzelt')).toBe(true);
  });

  it('a line seen in three or more sessions is marked a frame and stays denylisted; a learned-rule line is never a frame', () => {
    const store = join(dir, 'store');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'set.json'), '{}');
    const frame = 'The briefing says every child question waits behind an open card';
    const rule = '- The blue gift paper must ship before friday or the launch slips [abcde12345]';
    const twice = 'kerem pasted this same long sentence into two different sessions once';
    const rows = ['s1', 's2', 's3', 's4'].map((session, i) => ({
      id: `c${i}`, session, raw: `${frame}\n${rule}\n${i < 2 ? twice : 'something else entirely different here today'}`, prior: [],
    }));
    writeFileSync(join(store, 'cases.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const d = buildDenylist({ home, repo, store });
    expect(d.lines).toEqual(expect.arrayContaining([frame, rule, twice]));
    expect(d.frames).toEqual([frame]);
  });

  it('a frame line passes in a product-text file or when another tracked file holds it; pasted into an ordinary file it is a gain', () => {
    const frame = 'The briefing says every child question waits behind an open card';
    const d: Denylist = { words: [], lines: [frame], patterns: [], frames: [frame] };
    writeFileSync(join(repo, 'start.md'), 'start\n');
    const b = commit('start');
    mkdirSync(join(repo, 'skill', 'references'), { recursive: true });
    writeFileSync(join(repo, 'skill', 'references', 'guide.md'), `${frame}\n`);
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny: d }).gains).toEqual([]);
    rmSync(join(repo, 'skill'), { recursive: true });
    writeFileSync(join(repo, 'note.md'), `${frame}\n`);
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny: d }).gains.map((g) => g.file)).toEqual(['note.md']);
    writeFileSync(join(repo, 'a.md'), `The briefing says every\n child question waits behind an open card\n`);
    run(['add', 'a.md', 'note.md']);
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny: d }).gains.map((g) => g.file)).toEqual([]);
    run(['rm', '-q', '-f', 'a.md']);
    // a plain (non-frame) case line gets no such pass
    const plain: Denylist = { words: [], lines: [frame], patterns: [] };
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny: plain }).gains.map((g) => g.file)).toEqual(['note.md']);
  });

  it('with publicRef: a case line the published tree holds re-wrapped over several lines is no gain', () => {
    writeFileSync(join(repo, 'guide.md'), 'the parcel for the blue\n  warehouse never came\n');
    const b = commit('guide');
    writeFileSync(join(repo, 'copy.md'), 'the parcel for the blue warehouse never came\n');
    expect(scanLeaks({ repo, base: b, range: `${b}..HEAD`, deny, publicRef: b }).gains).toEqual([]);
  });

  it('reads no store lines when the store has no set.json', () => {
    const store = join(dir, 'store');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'cases.jsonl'), `${JSON.stringify({ raw: 'the parcel for the blue warehouse never came', prior: [] })}\n`);
    expect(buildDenylist({ home, repo, store }).lines).toEqual([]);
  });
});
