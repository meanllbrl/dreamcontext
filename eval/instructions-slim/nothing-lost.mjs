#!/usr/bin/env node
/**
 * nothing-lost.mjs: prove every rule and fact removed from an instruction file
 * still exists in a file the reader can reach.
 *
 *   node eval/instructions-slim/nothing-lost.mjs --target skill|skills|sleep-agents|agents|briefings|events|hook [--strict] [--root <dir>] [--render <dir>]
 *
 * `events` and `hook` (talimat-yuku K1) compare RENDERED text, not source: the base tree's
 * compose-turn render frozen into the baseline as `render.<part>.txt` (scripts/prompt-load/
 * freeze-base.mjs), against the tree under test's render (`--render`, default
 * tmp/prompt-load/current). A sentence that left an event note may live in the Super prompt; one
 * that left a turn's hook output may live in the session-start block or a system prompt.
 *
 * `briefings` (2026-11-12, gece-duzeltme B7) checks the chat surface briefing, the mode and Super
 * briefings, the Super orchestration guide, and every product skill's `description:` (units read
 * from the frontmatter, which the other targets skip) against where each cut now lives.
 *
 * Units are sentences (25+ normalized chars) taken from the headings, list
 * items, table cells, paragraphs and code lines of the BASELINE file. Each unit
 * must pass one of three checks against its home set:
 *   1. exact  : its normalized text is a substring of a home file;
 *   2. fuzzy  : (not under --strict) with 5+ distinct 4+ char words, at least
 *               80% of them sit inside ONE window of a home file (a paragraph
 *               of at most 1,500 chars, or two adjacent sentences); with fewer
 *               words, all of them must;
 *   3. ledger : an entry in ledger.<target>.json explains it, either as
 *               `deleted` (with a reason) or `corrected-stale-fact` (with a
 *               home file and an anchor that resolves there).
 *
 * Exit 0 when nothing is missing; exit 1 on a missing unit, an unresolved
 * anchor or a ledger entry that matches nothing; exit 2 on bad input or a
 * baseline that moved since capture.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BaselineError, DEFAULT_ROOT, MIN_UNIT_CHARS, UsageError, extractBlocks, normalize,
  readBaseline, resolveInsideRoot, splitSentences, tokenize, verifyBaseline,
} from './lib.mjs';

const FUZZY_THRESHOLD = 0.8;
const FUZZY_MIN_WORDS = 5;
const WINDOW_MAX_CHARS = 1_500;
const WEAKEST_SHOWN = 20;
const MIN_LEDGER_MATCH_CHARS = 20;
const DISPOSITIONS = new Set(['deleted', 'corrected-stale-fact']);
const LEDGER_DIR = dirname(fileURLToPath(import.meta.url));

const SLEEP_SHARED_HOMES = [
  'skill/references/sleep-specialists.md',
  'skill/references/sleep-conditional.md',
  'skill/references/sleep.md',
  '_dream_context/knowledge/features/sleep-fanout-architecture.md',
  '_dream_context/knowledge/features/sleep-consolidation.md',
];

/** Product skills whose listing description the `briefings` target checks (folder names). */
const DESCRIBED_SKILLS = [
  'skill', 'skill-apps', 'skill-council', 'skill-curator', 'skill-deep-research', 'skill-design',
  'skill-draw', 'skill-goal-skill', 'skill-initializer', 'skill-multi-review', 'skill-sync', 'skill-video-watching',
];

/** What each target compares: baseline file → home files (repo-relative). A home written
 *  `description:<path>` is that file's frontmatter description; a group with `description: true`
 *  takes its units from the baseline's description instead of its body. */
function targetGroups(target, root, verified, render) {
  if (target === 'events' || target === 'hook') {
    const cur = (part) => relative(root, join(render, `${part}.txt`));
    const prefix = target === 'events' ? 'render.events.' : 'render.hook.';
    const sys = ['sys.super', 'sys.surface', 'sys.super-member', 'sys.develop', 'sys.plan', 'sys.basic'].map((n) => cur(n.replace('.', '/')));
    return [...verified].filter((n) => n.startsWith(prefix)).sort().map((n) => {
      const part = n.slice('render.'.length, -'.txt'.length).replace('.', '/');
      const homes = target === 'events'
        ? [cur(part), ...sys, 'skill/references/super-orchestration.md', cur('events/telegram-turn')]
        : [cur(part), cur('hook/session-start'), ...sys];
      return { baseline: n, homes };
    });
  }
  if (target === 'briefings') {
    return [
      { baseline: 'chat-surface.ts', homes: ['src/server/chat-surface.ts', 'skill-draw/references/chat-html.md', 'skill-draw/SKILL.md'] },
      { baseline: 'chat-modes.ts', homes: ['src/server/chat-modes.ts', 'skill/references/super-orchestration.md', 'src/server/chat-surface.ts', 'src/lib/super/telegram-turn.ts', 'src/lib/super/event-rules.ts'] },
      { baseline: 'super-orchestration.md', homes: ['skill/references/super-orchestration.md', 'src/server/chat-modes.ts'] },
      { baseline: 'skill-draw.SKILL.md', homes: ['skill-draw/SKILL.md', 'skill-draw/references/chat-html.md'] },
      ...DESCRIBED_SKILLS.map((d) => ({
        baseline: `${d}.SKILL.md`, description: true, homes: [`description:${d}/SKILL.md`, `${d}/SKILL.md`],
      })),
    ];
  }
  if (target === 'skill') {
    const refsDir = join(root, 'skill', 'references');
    const refs = existsSync(refsDir)
      ? readdirSync(refsDir).filter((f) => f.endsWith('.md')).sort().map((f) => `skill/references/${f}`)
      : [];
    return [{ baseline: 'SKILL.md', homes: ['skill/SKILL.md', ...refs, 'skill-agent-core/SKILL.md'] }];
  }
  if (target === 'sleep-agents') {
    return ['sleep-tasks', 'sleep-product', 'sleep-state', 'sleep-coordinator', 'sleep-learn']
      .filter((name) => verified.has(`${name}.md`)).map((name) => ({
      baseline: `${name}.md`,
      homes: [`agents/${name}.md`, ...SLEEP_SHARED_HOMES],
    }));
  }
  if (target === 'agents') {
    // Non-sleep agents and the agent-core skill (audit 2026-11-12, IN-1/IN-7/IN-13): a unit
    // dropped from an agent may live in the skill that dispatches it or in the packet's rules.
    const skillOf = (name) => {
      if (name.startsWith('council-')) return ['skill-council/SKILL.md'];
      if (name.startsWith('curator-')) return ['skill-curator/SKILL.md'];
      if (name.startsWith('initializer-')) return ['skill-initializer/SKILL.md'];
      if (name.startsWith('review-')) return ['skill-multi-review/SKILL.md'];
      if (name.startsWith('goal-')) return ['skill-goal-skill/SKILL.md'];
      return [];
    };
    const packet = { reviewer: ['src/lib/code-review-rules.ts'], 'goal-plan-reviewer': ['src/lib/plan-review-rules.ts'] };
    const agentsDir = join(root, 'agents');
    const names = existsSync(agentsDir)
      ? readdirSync(agentsDir).filter((f) => f.endsWith('.md') && !f.startsWith('sleep-')).sort().map((f) => f.slice(0, -3))
      : [];
    return [
      ...names.map((name) => ({
        baseline: `agent-${name}.md`,
        homes: [`agents/${name}.md`, ...skillOf(name), ...(packet[name] ?? [])],
      })),
      { baseline: 'agent-core-SKILL.md', homes: ['skill-agent-core/SKILL.md', 'src/lib/agent-guidance.ts'] },
    ];
  }
  if (target === 'skills') {
    // Every product skill but the main one (skill-denetimi 2026-12): a unit dropped from a
    // SKILL.md may live in that skill's own reference files or, for the agent-core skill, in the
    // main skill.
    const mdIn = (dir) => {
      const out = [];
      const walk = (rel) => {
        const abs = join(root, rel);
        if (!existsSync(abs)) return;
        for (const e of readdirSync(abs, { withFileTypes: true })) {
          const r = `${rel}/${e.name}`;
          if (e.isDirectory() && e.name !== 'template' && e.name !== 'node_modules') walk(r);
          else if (e.isFile() && e.name.endsWith('.md') && r !== `${dir}/SKILL.md`) out.push(r);
        }
      };
      walk(dir);
      return out.sort();
    };
    return [...verified].filter((n) => n.startsWith('skill-') && n.endsWith('.SKILL.md')).sort().map((n) => {
      const dir = n.slice(0, -'.SKILL.md'.length);
      return { baseline: n, homes: [`${dir}/SKILL.md`, ...mdIn(dir)] };
    });
  }
  throw new UsageError('--target must be `skill`, `skills`, `sleep-agents`, `agents`, `briefings`, `events` or `hook`');
}

/** A SKILL.md's frontmatter `description:` as one line ('' when it has none). */
function frontmatterDescription(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return '';
  const d = /^description:[ \t]*(?:[>|][-+]?[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))+)|(.*))/m.exec(m[1]);
  if (!d) return '';
  const raw = d[1] !== undefined ? d[1] : d[2];
  return raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' ').replace(/^"(.*)"$/, '$1');
}

function parseArgs(argv) {
  const opts = { target: null, strict: false, root: DEFAULT_ROOT, render: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--strict') opts.strict = true;
    else if (arg === '--target') opts.target = argv[++i] ?? null;
    else if (arg === '--render') opts.render = resolve(argv[++i] ?? '');
    else if (arg === '--root') {
      const value = argv[++i];
      if (!value) throw new UsageError('--root needs a directory');
      opts.root = resolve(value);
    } else throw new UsageError(`Unknown argument: ${arg}`);
  }
  if (!['skill', 'skills', 'sleep-agents', 'agents', 'briefings', 'events', 'hook'].includes(opts.target)) {
    throw new UsageError('--target must be `skill`, `skills`, `sleep-agents`, `agents`, `briefings`, `events` or `hook`');
  }
  opts.render ??= join(opts.root, 'tmp', 'prompt-load', 'current');
  return opts;
}

/** Sentence units of a baseline file; table rows contribute their cells, not the row. */
function extractUnits(text, label) {
  const units = [];
  const seen = new Set();
  // A rendered turn (`render.*`, the events and hook targets) is line-based, never markdown
  // paragraphs: a server data line (`- item=…`, no closing period) must not swallow the rule
  // sentence on the next line into one unit (talimat-yuku C1 moved those rules).
  const blocks = label.startsWith('render.')
    ? text.split('\n').map((t, i) => ({ kind: 'item', text: t, line: i + 1 })).filter((bl) => bl.text.trim() !== '')
    : extractBlocks(text);
  for (const block of blocks) {
    const pieces = block.kind === 'row' ? block.cells : [block.text];
    for (const piece of pieces) {
      for (const sentence of splitSentences(piece)) {
        const norm = normalize(sentence);
        if (norm.length < MIN_UNIT_CHARS || seen.has(norm)) continue;
        seen.add(norm);
        units.push({ label, line: block.line, raw: sentence.replace(/\s+/g, ' ').trim(), norm, words: tokenize(norm) });
      }
    }
  }
  return units;
}

/** A home file as exact-match text plus fuzzy windows. */
function loadHome(root, home) {
  const described = home.startsWith('description:');
  const rel = described ? home.slice('description:'.length) : home;
  const abs = join(root, rel);
  if (!existsSync(abs)) return null;
  const raw = readFileSync(abs, 'utf8');
  const text = described ? frontmatterDescription(raw) : raw;
  const windows = [];
  for (const block of extractBlocks(text)) {
    const blockNorm = normalize(block.text);
    if (blockNorm.length <= WINDOW_MAX_CHARS) windows.push({ file: rel, line: block.line, words: tokenize(blockNorm) });
    const sentences = splitSentences(block.text).map(normalize);
    if (sentences.length === 1 && blockNorm.length > WINDOW_MAX_CHARS) {
      windows.push({ file: rel, line: block.line, words: tokenize(sentences[0]) });
    }
    for (let i = 0; i + 1 < sentences.length; i++) {
      windows.push({ file: rel, line: block.line, words: tokenize(`${sentences[i]} ${sentences[i + 1]}`) });
    }
  }
  return { rel, norm: normalize(text), windows };
}

/** Inverted index word → window ids, so a unit only scores windows it shares words with. */
function indexWindows(homes) {
  const windows = homes.flatMap((h) => h.windows);
  const index = new Map();
  windows.forEach((w, id) => {
    for (const word of w.words) {
      const list = index.get(word);
      if (list) list.push(id);
      else index.set(word, [id]);
    }
  });
  return { windows, index };
}

function bestWindow(unit, windows, index) {
  const hits = new Map();
  for (const word of unit.words) {
    for (const id of index.get(word) ?? []) hits.set(id, (hits.get(id) ?? 0) + 1);
  }
  let best = null;
  for (const [id, count] of hits) {
    if (!best || count > best.count) best = { id, count };
  }
  if (!best) return { coverage: 0, window: null };
  return { coverage: best.count / unit.words.length, window: windows[best.id] };
}

function fuzzyPasses(unit, coverage) {
  if (unit.words.length === 0) return false;
  const needed = unit.words.length >= FUZZY_MIN_WORDS ? FUZZY_THRESHOLD : 1;
  return coverage >= needed;
}

function loadLedger(target) {
  const path = join(LEDGER_DIR, `ledger.${target}.json`);
  if (!existsSync(path)) throw new UsageError(`Missing ledger ${relative(DEFAULT_ROOT, path)} (start it as []).`);
  let entries;
  try {
    entries = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new UsageError(`Ledger ${path} is not valid JSON: ${err.message}`);
  }
  if (!Array.isArray(entries)) throw new UsageError(`Ledger ${path} must be a JSON array`);
  return entries.map((entry, i) => {
    const where = `ledger.${target}.json[${i}]`;
    if (!entry || typeof entry !== 'object') throw new UsageError(`${where} is not an object`);
    const { match, disposition, reason, home, anchor } = entry;
    if (typeof match !== 'string' || normalize(match).length < MIN_LEDGER_MATCH_CHARS) {
      throw new UsageError(`${where}.match must be a string of at least ${MIN_LEDGER_MATCH_CHARS} normalized chars`);
    }
    if (!DISPOSITIONS.has(disposition)) throw new UsageError(`${where}.disposition must be deleted or corrected-stale-fact`);
    if (typeof reason !== 'string' || reason.trim() === '') throw new UsageError(`${where}.reason is required`);
    if (disposition === 'corrected-stale-fact' && (typeof home !== 'string' || typeof anchor !== 'string' || anchor.trim() === '')) {
      throw new UsageError(`${where}: corrected-stale-fact needs home and anchor`);
    }
    return { where, match: normalize(match), disposition, reason, home, anchor, used: 0 };
  });
}

/** Anchor check for corrected-stale-fact entries: the corrected truth must exist where the entry says. */
function unresolvedAnchors(root, ledger) {
  const problems = [];
  for (const entry of ledger) {
    if (entry.disposition !== 'corrected-stale-fact') continue;
    const abs = resolveInsideRoot(root, entry.home);
    if (!existsSync(abs)) {
      problems.push(`${entry.where}: home ${entry.home} does not exist`);
    } else if (!normalize(readFileSync(abs, 'utf8')).includes(normalize(entry.anchor))) {
      problems.push(`${entry.where}: anchor not found in ${entry.home}`);
    }
  }
  return problems;
}

function run(opts) {
  const verified = verifyBaseline(opts.root);
  const ledger = loadLedger(opts.target);
  const results = [];
  const skippedHomes = new Set();

  for (const group of targetGroups(opts.target, opts.root, verified, opts.render)) {
    const baseText = readBaseline(opts.root, verified, group.baseline);
    const units = extractUnits(group.description ? frontmatterDescription(baseText) : baseText, group.baseline);
    const homes = [];
    for (const rel of group.homes) {
      const home = loadHome(opts.root, rel);
      if (home) homes.push(home);
      else skippedHomes.add(rel);
    }
    const exactText = homes.map((h) => h.norm).join('\u0000');
    const { windows, index } = indexWindows(homes);

    for (const unit of units) {
      if (exactText.includes(unit.norm)) {
        results.push({ unit, verdict: 'exact' });
        continue;
      }
      const best = bestWindow(unit, windows, index);
      if (!opts.strict && fuzzyPasses(unit, best.coverage)) {
        results.push({ unit, verdict: 'fuzzy', coverage: best.coverage, window: best.window });
        continue;
      }
      const entry = ledger.find((e) => unit.norm.includes(e.match));
      if (entry) {
        entry.used++;
        results.push({ unit, verdict: entry.disposition, entry });
        continue;
      }
      results.push({ unit, verdict: 'missing', coverage: best.coverage, window: best.window });
    }
  }

  return {
    results,
    skippedHomes: [...skippedHomes],
    anchorProblems: unresolvedAnchors(opts.root, ledger),
    unmatchedLedger: ledger.filter((e) => e.used === 0).map((e) => e.where),
  };
}

function short(text, max = 160) {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

function report(opts, outcome) {
  const count = (verdict) => outcome.results.filter((r) => r.verdict === verdict).length;
  const missing = outcome.results.filter((r) => r.verdict === 'missing');
  console.log(`nothing-lost --target ${opts.target}${opts.strict ? ' --strict' : ''}`);
  console.log(`units ${outcome.results.length} | exact ${count('exact')} | fuzzy ${count('fuzzy')} | ` +
    `ledger deleted ${count('deleted')} | ledger corrected ${count('corrected-stale-fact')} | missing ${missing.length}`);
  if (outcome.skippedHomes.length > 0) console.log(`home files not present (skipped): ${outcome.skippedHomes.join(', ')}`);

  const weakest = outcome.results
    .filter((r) => r.verdict === 'fuzzy')
    .sort((a, b) => a.coverage - b.coverage)
    .slice(0, WEAKEST_SHOWN);
  if (weakest.length > 0) {
    console.log(`\nWeakest ${weakest.length} fuzzy passes (spot-check these):`);
    for (const r of weakest) {
      console.log(`  ${(r.coverage * 100).toFixed(0)}%  ${r.unit.label}:${r.unit.line} -> ${r.window.file}:${r.window.line}`);
      console.log(`       ${short(r.unit.raw)}`);
    }
  }
  if (missing.length > 0) {
    console.log(`\nMISSING (${missing.length}): not found exactly, not fuzzy, not in the ledger:`);
    for (const r of missing) {
      const near = r.window ? ` (closest ${(r.coverage * 100).toFixed(0)}% at ${r.window.file}:${r.window.line})` : '';
      console.log(`  ${r.unit.label}:${r.unit.line}${near}`);
      console.log(`       ${short(r.unit.raw)}`);
    }
  }
  for (const p of outcome.anchorProblems) console.log(`UNRESOLVED ANCHOR: ${p}`);
  for (const w of outcome.unmatchedLedger) console.log(`UNMATCHED LEDGER ENTRY: ${w} matches no failing unit`);
  return missing.length === 0 && outcome.anchorProblems.length === 0 && outcome.unmatchedLedger.length === 0;
}

try {
  const opts = parseArgs(process.argv.slice(2));
  const ok = report(opts, run(opts));
  process.exit(ok ? 0 : 1);
} catch (err) {
  if (err instanceof BaselineError || err instanceof UsageError) {
    console.error(`nothing-lost: ${err.message}`);
    process.exit(2);
  }
  throw err;
}
