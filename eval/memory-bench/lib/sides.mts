// `bench side <name> --tree <git commit>`: a source tree per side under the scratch root (git archive of the
// code repo at that commit; node_modules symlinked from this worktree: package.json is identical across the
// measured sides), and its adapter table: for every bench row, how this side is driven.
//   fn   = a tsx import of the side's own source function (module + export named below)
//   hook = a process replay of `dreamcontext hook ...` from that tree (the earlier measurement's run.mts way)
//   cli  = a process replay of another `dreamcontext <verb>` from that tree
//   n/a  = the side has neither: the row reports n/a for this side
// The table is computed from the side's source, so a side that lacks a function never breaks a run.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, REPO, SCRATCH, readJson, writeJson } from './core.mts';

export interface Adapter { mode: 'fn' | 'hook' | 'cli' | 'n/a'; module?: string; exports?: string[]; argv?: string[]; why?: string }
export interface Side { name: string; commit: string; tree: string; version: string; createdAt: string; adapters: Record<string, Adapter> }

const REGISTRY = join(BENCH, 'sides.json');
/** What a side's CLI reads at run time: its source, docs (tool-parity.json), agents, skills, hooks, scripts it spawns. */
const TREE_PATHS = ['src', 'docs', 'agents', 'hooks', 'scripts', 'skill', 'skill-agent-core', 'skill-apps', 'skill-council', 'skill-curator',
  'skill-deep-research', 'skill-design', 'skill-draw', 'skill-goal-skill', 'skill-initializer', 'skill-multi-review', 'skill-patterns',
  'skill-sync', 'package.json', 'tsconfig.json'];

/** The rows and, per row, the ways a side may serve it, best first. */
const ROWS: Record<string, Array<Omit<Adapter, 'why'> & { needs?: RegExp }>> = {
  // Session start (criterion 1): the hook as the agent's tool runs it. Codex: the same hook, `--format codex`.
  sessionStart: [{ mode: 'hook', argv: ['hook', 'session-start'] }],
  sessionStartParts: [{ mode: 'hook', argv: ['hook', 'session-start-part'], module: 'src/lib/hook-delivery.ts', needs: /SESSION_START_PART_HOOK = 'session-start-part'/ }],
  codexSessionStart: [{ mode: 'hook', argv: ['hook', 'session-start', '--format', 'codex'], module: 'src/cli/commands/hook.ts', needs: /--format <format>/ }],
  // A turn (criteria 2, 3, 5, 7, 8): the prompt hook, its shortlist served by the bench's route server.
  turn: [{ mode: 'hook', argv: ['hook', 'user-prompt-submit'] }],
  // The server route path the owner's Mac runs (POST /api/recall/prompt kind:'shortlist').
  routeShortlist: [{ mode: 'fn', module: 'src/server/routes/recall.ts', exports: ['handleRecallPromptPost'], needs: /kind === 'shortlist'/ }],
  workerShortlist: [{ mode: 'fn', module: 'src/server/recall-worker/ops.ts', exports: ['runRecallOp'] }],
  corpus: [{ mode: 'fn', module: 'src/lib/recall.ts', exports: ['buildCorpus', 'bm25Search'] }],
  memoryIndex: [{ mode: 'fn', module: 'src/lib/memory-index.ts', exports: ['buildMemoryIndex'] }],
  embed: [{ mode: 'fn', module: 'src/lib/embeddings/embedder.ts', exports: ['embedPassages'] }],
  // Contract names of the `new` side (plan C4, C5, C7, C8, C6). Absent on old/base: n/a there.
  records: [{ mode: 'fn', module: 'src/lib/records-store.ts', exports: ['readRecords', 'foldRecords', 'writeRecord', 'chainOf'] }],
  recallScope: [{ mode: 'fn', module: 'src/lib/recall-scope.ts', exports: ['eventsForTurn', 'scopedShortlist'] }],
  coreBuilder: [{ mode: 'fn', module: 'src/lib/core-builder.ts', exports: ['buildCore'] }],
  sleepScore: [
    { mode: 'fn', module: 'src/lib/sleep-score.ts', exports: ['sleepScore'] },
    { mode: 'fn', module: 'src/lib/auto-sleep.ts', exports: ['sleepScore'] },
  ],
  memoryWrite: [{ mode: 'cli', argv: ['memory', 'write'], module: 'src/cli/commands/memory.ts', needs: /command\('write'/ }],
  memoryResolve: [{ mode: 'cli', argv: ['memory', 'resolve'], module: 'src/cli/commands/memory.ts', needs: /command\('resolve'/ }],
  sleepCoordinator: [{ mode: 'cli', argv: ['sleep', 'start', '--json'], module: 'src/cli/commands/sleep.ts', needs: /coordinator/ }],
  sleepCheck: [{ mode: 'cli', argv: ['sleep', 'check'], module: 'src/cli/commands/sleep.ts', needs: /command\('check'/ }],
  semanticMergeRecords: [{ mode: 'fn', module: 'src/lib/git-sync/semantic-merge.ts', exports: ['mergeRecordsJsonl'], needs: /records-jsonl/ }],
};

function hasExport(src: string, name: string): boolean {
  return new RegExp(`export\\s+(async\\s+)?(function|const|let|class)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`).test(src);
}

export function adapterTable(tree: string): Record<string, Adapter> {
  const out: Record<string, Adapter> = {};
  for (const [row, ways] of Object.entries(ROWS)) {
    let chosen: Adapter | null = null;
    const why: string[] = [];
    for (const w of ways) {
      const file = w.module ? join(tree, w.module) : null;
      const src = file && existsSync(file) ? readFileSync(file, 'utf8') : '';
      if (file && !src) { why.push(`${w.module} absent`); continue; }
      if (w.needs && !w.needs.test(src)) { why.push(`${w.module} lacks ${w.needs}`); continue; }
      const missing = (w.exports ?? []).filter((e) => !hasExport(src, e));
      if (missing.length) { why.push(`${w.module} lacks ${missing.join(', ')}`); continue; }
      chosen = { mode: w.mode, ...(w.module ? { module: w.module } : {}), ...(w.exports ? { exports: w.exports } : {}), ...(w.argv ? { argv: w.argv } : {}) };
      break;
    }
    out[row] = chosen ?? { mode: 'n/a', why: why.join('; ') };
  }
  return out;
}

export function sides(): Record<string, Side> { return readJson(REGISTRY, {}); }
export function getSide(name: string): Side {
  const s = sides()[name];
  if (!s) throw new Error(`no side ${name}: run \`bench side ${name} --tree <commit>\` first`);
  return s;
}

/**
 * Make (or refresh the adapter table of) a side. `--tree` is a commit of the code repo, or `worktree` for this
 * worktree's working files as they are (the `new` side at the End: `bench side new --tree worktree`).
 */
export function makeSide(name: string, treeSpec: string): Side {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('side name: lowercase letters, digits, dashes');
  const dir = join(SCRATCH, 'sides', name);
  let commit: string;
  if (treeSpec === 'worktree') {
    commit = spawnSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim() + '+worktree';
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    // The working files as they are (tracked + untracked, not ignored): rsync of the paths the CLI needs.
    for (const p of TREE_PATHS) {
      if (existsSync(join(REPO, p))) spawnSync('rsync', ['-a', '--exclude', 'node_modules', join(REPO, p), dir + '/']);
    }
  } else {
    commit = spawnSync('git', ['-C', REPO, 'rev-parse', treeSpec], { encoding: 'utf8' }).stdout.trim();
    if (!commit) throw new Error(`no commit ${treeSpec}`);
    const prev = sides()[name];
    if (!(prev && prev.commit === commit && existsSync(join(dir, 'docs')))) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const paths = TREE_PATHS.filter((p) =>
        spawnSync('git', ['-C', REPO, 'cat-file', '-e', `${commit}:${p}`]).status === 0);
      const ar = spawnSync('/bin/sh', ['-c', `git -C '${REPO}' archive ${commit} ${paths.join(' ')} | tar -x -C '${dir}'`]);
      if (ar.status !== 0) throw new Error(`git archive failed: ${ar.stderr}`);
    }
  }
  if (!existsSync(join(dir, 'node_modules'))) symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'));
  const version = readJson<{ version?: string }>(join(dir, 'package.json'), {}).version ?? '?';
  const side: Side = { name, commit, tree: dir, version, createdAt: new Date().toISOString(), adapters: adapterTable(dir) };
  const all = sides(); all[name] = side; writeJson(REGISTRY, all);
  return side;
}
