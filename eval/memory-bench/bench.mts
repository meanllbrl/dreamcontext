// The memory replay bench (plan hafiza-yeni-yon C1). Usage (from the repo root):
//   node <tsx> eval/memory-bench/bench.mts snapshot <brain key> --at <commit|now>   (brain keys: <store>/brains.json)
//   node <tsx> eval/memory-bench/bench.mts add <name> --tree <commit> [--agent]   (ONE command: side + quick x2 + grade + dups + new-only + score)
//   node <tsx> eval/memory-bench/bench.mts side <name> --tree <commit|worktree>
//   node <tsx> eval/memory-bench/bench.mts run --side <name> --suite quick|full [--brains k1,k2] [--sets real,negative,lineage] [--arm <known-bad>] [--tag r1]
//   node <tsx> eval/memory-bench/bench.mts grade [--run <id>]
//   node <tsx> eval/memory-bench/bench.mts score --vs old
//   node <tsx> eval/memory-bench/bench.mts knownbad [--side old] [--brains k1,k2]
//   node <tsx> eval/memory-bench/bench.mts mine <real|negative|lineage|zero-tool|learnables|seeded|...>
//   node <tsx> eval/memory-bench/bench.mts new-only --side new [--only 4,9,10,11,12] [--agent]   (rows that need the new code)
//   node <tsx> eval/memory-bench/bench.mts dups [--sides old,base] | zt [--runs ids]
//   node <tsx> eval/memory-bench/bench.mts control (old sleep cost, task lines, D8 inputs) | diff7668 | dups | guard
// See README.md.
import { arg, brainKeys, defaultBrains, flag } from './lib/core.mts';

const cmd = process.argv[2];
switch (cmd) {
  case 'snapshot': {
    const { snapshot } = await import('./lib/snapshot.mts');
    const s = snapshot(process.argv[3], arg('--at', 'now'));
    console.log(JSON.stringify(s, null, 2));
    break;
  }
  case 'side': {
    const { makeSide } = await import('./lib/sides.mts');
    const s = makeSide(process.argv[3], arg('--tree'));
    console.log(JSON.stringify({ name: s.name, commit: s.commit, version: s.version, tree: s.tree, adapters: s.adapters }, null, 2));
    break;
  }
  case 'run': {
    const { runSuite } = await import('./lib/run.mts');
    await runSuite({ side: arg('--side'), suite: (arg('--suite', 'quick') as 'quick' | 'full'), brains: arg('--brains', defaultBrains()).split(','), arm: arg('--arm') || null, tag: arg('--tag') || null, only: arg('--only') || null, ...(arg('--sets') ? { sets: arg('--sets').split(',') } : {}) });
    break;
  }
  case 'grade': {
    const { gradeAll } = await import('./lib/grade.mts');
    await gradeAll({ run: arg('--run') || null });
    break;
  }
  case 'score': {
    const { scoreAll } = await import('./lib/score.mts');
    await scoreAll({ vs: arg('--vs', 'old') });
    break;
  }
  case 'knownbad': {
    const { runKnownBad } = await import('./lib/knownbad.mts');
    await runKnownBad({ side: arg('--side', 'old'), brains: arg('--brains', defaultBrains()).split(','), only: arg('--only') || null, suite: (arg('--suite', 'quick') as 'quick' | 'full') });
    break;
  }
  case 'mine': {
    const { mine } = await import('./mine/index.mts');
    await mine(process.argv[3], { force: flag('--force') });
    break;
  }
  case 'control': {
    const { control } = await import('./lib/control.mts');
    await control();
    break;
  }
  case 'diff7668': {
    const { diff7668 } = await import('./lib/diff7668.mts');
    await diff7668();
    break;
  }
  case 'dups': {
    const { dups } = await import('./lib/dups.mts');
    await dups({ brains: arg('--brains', defaultBrains()).split(','), ...(arg('--sides') ? { sides: arg('--sides').split(',') } : {}), skipContext: flag('--index-only') });
    break;
  }
  case 'zt': {
    const { reanswerZeroTool } = await import('./lib/run.mts');
    const only = arg('--runs'); await reanswerZeroTool((id) => !only || only.split(',').includes(id));
    break;
  }
  case 'guard': {
    const { ownershipCheck } = await import('./lib/guard.mts');
    const r = ownershipCheck(Number(arg('--since', String(Date.now() - 3600_000))), arg('--marker', 'mbench-'));
    console.log(JSON.stringify(r, null, 2));
    if (!r.ok) process.exit(1);
    break;
  }
  case 'add': {
    // One command adds a side and fills every row: the tree, quick x2, grading, duplicates, new-only rows, score.
    const name = process.argv[3]; const tree = arg('--tree', 'HEAD');
    const { makeSide } = await import('./lib/sides.mts');
    const { runSuite } = await import('./lib/run.mts');
    const { gradeAll } = await import('./lib/grade.mts');
    const { dups } = await import('./lib/dups.mts');
    const { runNewOnly } = await import('./runners/new-only.mts');
    const { scoreAll } = await import('./lib/score.mts');
    makeSide(name, tree);
    for (const tag of ['r1', 'r2']) await runSuite({ side: name, suite: (arg('--suite', 'quick') as 'quick' | 'full'), brains: brainKeys(), arm: null, tag, only: null });
    await gradeAll({ run: null });
    await dups({ brains: brainKeys(), sides: [name] });
    await runNewOnly({ side: name, brains: brainKeys(), only: null, agent: flag('--agent') });
    await scoreAll({ vs: 'old' });
    break;
  }
  case 'new-only': {
    const { runNewOnly } = await import('./runners/new-only.mts');
    await runNewOnly({ side: arg('--side', 'new'), brains: arg('--brains', defaultBrains()).split(','), only: arg('--only') || null, agent: flag('--agent') });
    break;
  }
  default:
    console.error('commands: add | snapshot | side | run | grade | score | knownbad | mine | control | diff7668 | dups | guard | new-only');
    process.exit(2);
}
