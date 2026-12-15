/**
 * SG1: no owner data enters the code repo (plan hafiza-en-iyi D14, SG1; acceptance criteria 13, 24).
 *
 * Invariant: against the base `main/dev`, no file gains an occurrence of a denylisted token, and no
 * commit message on the branch (`git log main/dev..HEAD`) contains one.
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
 * Counting: for every file that differs between the merge base of main/dev and HEAD (the WORKING
 * TREE, so an uncommitted edit counts) and every untracked, not-ignored file, the denylisted tokens
 * are counted in the base version and in the working tree; a file whose count of any token goes up
 * fails. A file that does not differ cannot gain anything, so it is not read.
 *
 * Self-skips where the machine has no vault registry or the repo has no `main/dev` ref (CI, a fresh
 * clone). The scanner itself is proven on a temp git repo with a fictional denylist: it fails on a
 * planted token in a file and in a commit message and passes without them.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
}

/**
 * A Turkish mobile number with its country or trunk prefix: +90 5xx xxx xx xx, 05xxxxxxxxx, 0090 …
 * Never inside a hex run (a sha or hash holds digit runs like `05206882783` that are no number).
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

function gitConfig(repo: string, key: string): string {
  const r = spawnSync('git', ['-C', repo, 'config', '--get', key], { encoding: 'utf-8', env: gitEnv() });
  return (r.stdout ?? '').trim();
}

/** The caller's git variables never steer these git calls. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  return env;
}

/** `baseRef`: the tree whose tracked files count as already public (main/dev); without it no line is dropped for it. */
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
  addWord(gitConfig(o.repo, 'user.name'));
  addWord(gitConfig(o.repo, 'user.email'));

  const lines = new Set<string>();
  if (o.store && existsSync(join(o.store, 'set.json'))) {
    const casesFile = join(o.store, 'cases.jsonl');
    const raw = existsSync(casesFile) ? readFileSync(casesFile, 'utf-8') : '';
    for (const row of raw.split('\n')) {
      if (!row.trim()) continue;
      let c: { raw?: unknown; prior?: Array<{ text?: unknown }> };
      try { c = JSON.parse(row); } catch { continue; }
      const texts = [c.raw, ...(Array.isArray(c.prior) ? c.prior.map((p) => p?.text) : [])];
      for (const t of texts) {
        if (typeof t !== 'string') continue;
        for (const l of t.split('\n')) { const s = l.trim(); if (s.length >= MIN_LINE && isOwnWords(s)) lines.add(s); }
      }
    }
    // A line the base tree already holds is public product text (a task-notification frame, a
    // pasted hook line), not his words.
    if (o.baseRef && lines.size) for (const l of publicLines(o.repo, o.baseRef, [...lines])) lines.delete(l);
  }
  return { words: [...words], lines: [...lines], patterns: [TR_MOBILE] };
}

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

export function scanLeaks(o: { repo: string; base: string; range: string; deny: Denylist }): LeakReport {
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
      if (n > b) gains.push({ file, token: shown(token), base: b, head: n });
    }
  }
  const messages: LeakReport['messages'] = [];
  const log = git(o.repo, ['log', '--format=%H%x00%B%x01', o.range]);
  for (const rec of log.split('\x01')) {
    const at = rec.indexOf('\0');
    if (at < 0) continue;
    const commit = rec.slice(0, at).trim();
    for (const token of countTokens(rec.slice(at + 1), o.deny).keys()) messages.push({ commit, token: shown(token) });
  }
  return { gains, messages };
}

// ─── the real check ─────────────────────────────────────────────────────────

const HOME = homedir();
const HAS_REGISTRY = existsSync(join(HOME, '.dreamcontext', 'vaults.json'));
const HAS_BASE = spawnSync('git', ['-C', ROOT, 'rev-parse', '--verify', '--quiet', 'main/dev'], { encoding: 'utf-8', env: gitEnv() }).status === 0;

describe('SG1: no owner data in the repo', () => {
  it.skipIf(!HAS_REGISTRY || !HAS_BASE)('no file gains a denylisted token against main/dev, and no branch commit message holds one', () => {
    const base = git(ROOT, ['merge-base', 'main/dev', 'HEAD']).trim();
    const deny = buildDenylist({ home: HOME, repo: ROOT, store: join(HOME, '.dreamcontext', 'eval-frozen', 'bench-202611'), baseRef: 'main/dev' });
    const r = scanLeaks({ repo: ROOT, base, range: 'main/dev..HEAD', deny });
    expect(r.gains, 'files that gained a denylisted token').toEqual([]);
    expect(r.messages, 'commit messages that hold a denylisted token').toEqual([]);
  }, 120_000);

  if (!HAS_REGISTRY || !HAS_BASE) {
    it('says why the real check was skipped', () => {
      // eslint-disable-next-line no-console
      console.warn(`[memory-bench-leak] skipped the real scan: ${!HAS_REGISTRY ? 'no ~/.dreamcontext/vaults.json on this machine' : 'no main/dev ref in this checkout'}`);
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
    expect('call 0532 123 45 67 today'.match(TR_MOBILE)).toHaveLength(1);
    expect('+90 532 123 45 67'.match(TR_MOBILE)).toHaveLength(1);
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

  it('reads no store lines when the store has no set.json', () => {
    const store = join(dir, 'store');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'cases.jsonl'), `${JSON.stringify({ raw: 'the parcel for the blue warehouse never came', prior: [] })}\n`);
    expect(buildDenylist({ home, repo, store }).lines).toEqual([]);
  });
});
