import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

/**
 * Guard tests that read the files they protect BY PATH (`readFileSync(join(ROOT, 'src', …))`,
 * `new URL('../../dashboard/src', import.meta.url)`), not by import. `vitest related` follows the
 * import graph only, so a change to a briefing, a manifest, a hash table or a CSS file never
 * selected the test that pins it, and branches merged green while the suite was red (18 red files
 * on the installed cut, 2026-12-19).
 *
 * The fix is a static scan of every test file's string literals: each one (and each run of
 * literals passed side by side to one `join`/`resolve` call) that names an existing repo path is
 * a path the test watches. A test that walks a directory (`readdirSync`, a glob, a `walk`) watches
 * every file under the directories it names. No declaration to keep in sync, so a new guard test
 * is covered the moment it is written.
 */

export interface GuardIndex {
  /** Test file (repo-relative) -> the repo-relative files it names. */
  files: Map<string, Set<string>>;
  /** Test file (repo-relative) -> the repo-relative directories it walks. */
  dirs: Map<string, Set<string>>;
}

const LITERAL = /(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
const WALKS = /\b(?:readdirSync|readdir|opendirSync|globSync|glob|fg|fastGlob|walk\w*|listFiles\w*|collect\w*Files)\s*\(/;
/** Directories a test is never taken to watch: whole-repo walks would select it for every change. */
const TOO_WIDE = new Set(['.', 'src', 'dashboard', 'tests', 'scripts', 'dist', 'node_modules', '.git']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'fixtures']);
/** Folders shipped as text (the skills, the agent prompts, the templates, the V1 memory mirror):
 *  small, and pinned by the few tests that walk them, so a `named` run keeps those walkers too
 *  (2026-12-23: a changed studio.md ran neither). */
const SHIPPED_TEXT = /^(skill(-[a-z0-9-]+)?|agents|src\/templates|assets\/memory-v1)(\/|$)/;
/** A skill folder named on its own (`join(ROOT, 'skill')`): no slash and no extension, still a path. */
const SKILL_NAME = /^skill(-[a-z0-9-]+)?$/;
/** `agents` alone is also a vault folder and a CLI word: it names the repo's only when joined to the root. */
const ROOT_AGENTS = /\b(?:ROOT|REPO|REPO_ROOT|repoRoot)\s*,\s*['"`]agents['"`]\s*\)/;

/** A walker that finds the skill folders by filtering the repo root (`startsWith('skill-')`,
 *  `/^skill(…)/`) or takes them from an imported table names none of them. */
const SKILL_FILTER = /startsWith\(\s*['"`]skill-?['"`]\s*\)|\/\^skill(?=[(\-$\/])|\b(?:TOOL_SKILL_SOURCES|GUARDED_SKILLS|FIRST_READ_SKILLS)\b/;

const toPosix = (p: string) => p.split(sep).join('/');

function testFiles(dir: string, out: string[] = []): string[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (SKIP_DIRS.has(n)) continue;
    const p = join(dir, n);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) testFiles(p, out);
    else if (/\.test\.[cm]?[tj]sx?$/.test(n)) out.push(p);
  }
  return out;
}

/** The literals of one source file with their offsets; a template literal counts up to its first `${`. */
function literals(text: string): { value: string; start: number; end: number }[] {
  const out: { value: string; start: number; end: number }[] = [];
  for (const m of text.matchAll(LITERAL)) {
    let value = m[2];
    if (m[1] === '`') { const cut = value.indexOf('${'); if (cut === 0) continue; if (cut > 0) value = value.slice(0, cut); }
    out.push({ value, start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/** Candidate path strings: every literal, and every run of literals separated only by commas. */
function candidates(text: string): string[] {
  const lits = literals(text);
  const out = new Set<string>();
  for (let i = 0; i < lits.length; i++) {
    out.add(lits[i].value);
    let joined = lits[i].value;
    for (let j = i + 1; j < lits.length && /^\s*,\s*$/.test(text.slice(lits[j - 1].end, lits[j].start)); j++) {
      joined = `${joined}/${lits[j].value}`;
      out.add(joined);
    }
  }
  return [...out].filter((s) => s.length > 1 && s.length < 240 && !/[\s*?<>|:{}()[\]]/.test(s) && (s.includes('/') || /\.[A-Za-z]{1,6}$/.test(s) || SKILL_NAME.test(s)));
}

function inside(root: string, abs: string): string | null {
  const r = relative(root, abs);
  if (!r || r.startsWith('..') || resolve(root, r) !== abs) return null;
  return toPosix(r);
}

/** Scan the test files of one test package (the repo root for this project). */
export function buildGuardIndex(root: string, pkgDir = root): GuardIndex {
  const files = new Map<string, Set<string>>();
  const dirs = new Map<string, Set<string>>();
  for (const abs of testFiles(join(pkgDir, 'tests'))) {
    let text: string;
    try { text = readFileSync(abs, 'utf-8'); } catch { continue; }
    if (!/\b(?:readFileSync|readFile|readdirSync|readdir|existsSync|statSync|globSync|createReadStream|import\.meta\.url|__dirname)\b/.test(text)) continue;
    const testRel = toPosix(relative(root, abs));
    const walks = WALKS.test(text);
    const seen = new Set<string>();
    const bases: string[] = [];
    const found: string[] = [];
    const tryPath = (abs2: string): boolean => {
      const r = inside(root, abs2);
      if (!r || r === testRel) return false;
      if (seen.has(r)) return true;
      if (!existsSync(abs2)) return false;
      seen.add(r);
      found.push(r);
      return true;
    };
    const cands = candidates(text);
    const filtersSkills = walks && SKILL_FILTER.test(text);
    if (filtersSkills) {
      let names: string[] = [];
      try { names = readdirSync(root); } catch { /* gone */ }
      for (const n of names) if (SKILL_NAME.test(n)) tryPath(join(root, n));
    }
    // A test that lists `agents` beside the skill folders walks the shipped prompts too.
    if (ROOT_AGENTS.test(text) || ((filtersSkills || cands.some((c) => SKILL_NAME.test(c))) && /['"`]agents['"`]/.test(text))) tryPath(join(root, 'agents'));
    for (const c of cands) {
      const clean = c.replace(/^\/+/, '');
      if (c.startsWith('.')) tryPath(resolve(dirname(abs), c));
      tryPath(resolve(root, clean)) || tryPath(resolve(pkgDir, clean)) || tryPath(resolve(dirname(abs), clean));
    }
    // Directory constants (`const SRC = …/dashboard/src`) are bases for the bare relative literals joined to them.
    for (const r of found) { try { if (statSync(join(root, r)).isDirectory()) bases.push(r); } catch { /* gone */ } }
    for (const b of bases) for (const c of cands) if (!c.startsWith('.') && !c.startsWith('/')) tryPath(resolve(root, b, c));
    const f = new Set<string>();
    const d = new Set<string>();
    for (const r of found) {
      let isDir = false;
      try { isDir = statSync(join(root, r)).isDirectory(); } catch { continue; }
      if (!isDir) f.add(r);
      else if (walks && !TOO_WIDE.has(r)) d.add(r);
    }
    if (f.size) files.set(testRel, f);
    if (d.size) dirs.set(testRel, d);
  }
  return { files, dirs };
}

/** The guard tests (repo-relative, sorted) that read any of `changed` (repo-relative) by path. */
export function guardTestsFor(index: GuardIndex, changed: string[], o: { keepChanged?: boolean; named?: boolean } = {}): string[] {
  const want = new Set(changed.map(toPosix));
  const out = new Set<string>();
  for (const [test, fs] of index.files) for (const f of fs) if (want.has(f)) { out.add(test); break; }
  // `named`: only a test that names a changed FILE. A folder walker (a lint over dashboard/src, a
  // token scan) is the release suite's: it made 44 of a 4-file phone fix's 48 install guards
  // (2026-12-20, owner: a small job's install runs its build and its related tests only).
  // Shipped text folders are the exception (SHIPPED_TEXT).
  for (const [test, ds] of index.dirs) {
    if (out.has(test)) continue;
    for (const d of ds) if ((!o.named || SHIPPED_TEXT.test(d)) && [...want].some((c) => c.startsWith(`${d}/`))) { out.add(test); break; }
  }
  // A changed test file runs as itself through `vitest related`; listing it twice is noise. A
  // caller with no related run (install:cut) keeps it, and adds the changed guards themselves.
  if (o.keepChanged) { for (const c of want) if (index.files.has(c) || index.dirs.has(c)) out.add(c); }
  else for (const c of want) out.delete(c);
  return [...out].sort();
}
