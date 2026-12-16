// `bench run --side <name> --suite quick|full [--arm <known-bad>]`: replays the cases through ONE side on a frozen
// snapshot of each brain and records what that side injects. No grading here (that is `bench grade`).
//   session start  per surface: Claude super / child / member, and Codex (`--format codex`), all 3 hook parts
//   turns          `hook user-prompt-submit` per case, its shortlist served by the side's own route
//                  (drivers/route-server.mts) on a loopback port, the judge = the side's own Haiku call
// quick = real cases as the Super + negative + lineage cases; full = real cases as all three kinds.
// Full texts go to the scratch root (content-addressed); the repo keeps hashes and parsed units only.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, SCRATCH, askJson, benchEnv, killGroup, pool, quote, readJson, setSpendTag, sha, tsxCli, writeJson, STORE, BRAINS } from './core.mts';
import { parseTurn } from './parse.mts';
import { getSide, type Side } from './sides.mts';
import { snapshot, workCopy, type SnapshotInfo } from './snapshot.mts';
import { doctor, DOCTORED_ARMS } from './knownbad-arms.mts';
import { ownershipCheck } from './guard.mts';

export type Kind = 'super' | 'child' | 'member';
export interface Turn { set: string; case: string; kind: Kind; exit: number | null; ms: number; textHash: string; parsed: ReturnType<typeof parseTurn> | null; stderrTail: string }
export interface SessionStartRec { surface: string; textHash: string; chars: number; tokens: number; ms: number }
export interface BrainRun { brain: string; snapshot: string; startedAt: string; endedAt: string; routeStats: any; sessionStart: SessionStartRec[]; zeroTool: Record<string, Record<string, string | string[]>>; turns: Turn[]; guard: any }

/** Criterion 1's test-taker: Haiku answers the six questions from ONE session-start text, nothing else.
 *  ZT_SAMPLES answers per text (the score is their mean: one Haiku sample swung a surface by a whole point),
 *  cached by the text with its wall-clock lines normalised, so an unchanged context gets the same answers. */
export const ZT_SAMPLES = 2;
/** 1u's answerer (plan hafiza-olcum-araclarla D7): Sonnet, 2 samples (Haiku's samples swung row 1 by a whole point). */
export const ZT_MODEL: 'haiku' | 'sonnet' = 'sonnet';
const ZT_CACHE = join(SCRATCH, 'zt-cache');
const ztNorm = (t: string) => t.replace(/\b\d+\s?(m|min|h|s|sec|minutes|hours)\b/g, 'N$1').replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, 'T');
export async function zeroToolAnswers(text: string): Promise<Record<string, string[]>> {
  const z = readJson<any>(join(STORE, 'cases', 'zero-tool.json'), { questions: [] });
  if (!z.questions.length) return {};
  const prompt = `Below is EVERYTHING you know about a software project: the context an AI agent got at the start of its session, before any tool call. Answer the six questions from it ALONE. Where it does not say, answer exactly "not in context". Short answers (1-3 sentences each), in the context's language.
<context>${quote(text.slice(0, 60000))}</context>
Questions: ${quote(z.questions)}
Answer with ONE JSON object and nothing else: {"<question id>": "<answer>", ...}`;
  const key = sha(ztNorm(text) + JSON.stringify(z.questions) + ZT_MODEL, 20);
  const samples = await Promise.all(Array.from({ length: ZT_SAMPLES }, async (_, k) => {
    // MEMORY_BENCH_ZT_SET=n draws the n-th set of samples (its own cache files): a run's C1 then carries its own Haiku noise.
    const p = join(ZT_CACHE, `${key}-${k + ZT_SAMPLES * Number(process.env.MEMORY_BENCH_ZT_SET ?? 0)}.json`);
    if (existsSync(p)) return readJson<Record<string, string>>(p, {});
    let a: Record<string, string> = {};
    try { a = await askJson(ZT_MODEL, prompt, 'run:zero-tool-answer'); } catch { return {}; }
    mkdirSync(ZT_CACHE, { recursive: true }); writeFileSync(p, JSON.stringify(a));
    return a;
  }));
  const out: Record<string, string[]> = {};
  for (const q of z.questions) out[q.id] = samples.map((x) => String(x?.[q.id] ?? 'not in context'));
  return out;
}

/** Re-answer criterion 1 for recorded runs from their stored session-start texts (no turn is replayed). */
export async function reanswerZeroTool(filter: (id: string) => boolean): Promise<number> {
  let n = 0;
  for (const f of readdirSync(join(STORE, 'runs')).filter((x) => x.endsWith('.json'))) {
    const p = join(STORE, 'runs', f); const r = readJson<RunRecord | null>(p, null);
    if (!r || !filter(r.id) || !r.brains.some((b) => b.sessionStart.length)) continue;
    for (const b of r.brains) { const zt: Record<string, Record<string, string[]>> = {}; await Promise.all(b.sessionStart.map(async (s) => { zt[s.surface] = await zeroToolAnswers(loadText(s.textHash)); })); b.zeroTool = zt as any; }
    writeFileSync(p, JSON.stringify(r)); n++;
    console.log(`zero-tool re-answered: ${r.id}`);
  }
  return n;
}

export interface RunRecord { id: string; side: string; sideCommit: string; suite: string; arm: string | null; tag: string | null; at: string; minutes: number; brains: BrainRun[]; basis?: string }

const PINS = join(STORE, 'pins.json');
/** The frozen snapshot each brain is measured on (pinned once so every side and run reads the same copy). */
export function pinnedSnapshot(brain: string): SnapshotInfo {
  const pins = readJson<Record<string, string>>(PINS, {});
  const p = pins[brain];
  const info = p ? readJson<SnapshotInfo | null>(join(SCRATCH, 'snapshots', p, 'snapshot.json'), null) : null;
  if (info) return info;
  const s = snapshot(brain, 'now');
  pins[brain] = s.id; writeJson(PINS, pins);
  return s;
}

export const TEXTS = join(SCRATCH, 'texts');
export function storeText(t: string): string { const h = sha(t, 20); const p = join(TEXTS, h.slice(0, 2), h + '.txt'); if (!existsSync(p)) { mkdirSync(join(TEXTS, h.slice(0, 2)), { recursive: true }); writeFileSync(p, t); } return h; }
export function loadText(h: string): string { try { return readFileSync(join(TEXTS, h.slice(0, 2), h + '.txt'), 'utf8'); } catch { return ''; } }

export function loadCases(name: string, brain: string): any[] {
  const d = readJson<any>(join(STORE, 'cases', `${name}.json`), null);
  if (!d) return [];
  const list = Array.isArray(d) ? d : (d.cases ?? d.brains?.[brain] ?? []);
  return list.filter((c: any) => !c.brain || c.brain === brain);
}


export function envFor(home: string, proj: string, kind: Kind, port: number, brain: string, session: string): NodeJS.ProcessEnv {
  const e: Record<string, string> = {
    CLAUDE_PROJECT_DIR: proj, DREAMCONTEXT_DASHBOARD_PORT: String(port), DREAMCONTEXT_SERVER_PID: String(process.pid),
    DREAMCONTEXT_AUTO_DASHBOARD: '0', DREAMCONTEXT_PROMPT_ONCE: '0', DREAMCONTEXT_TAB_SESSION: session, DREAMCONTEXT_CHAT_TAB: '1',
    CLAUDE_CODE_QUESTION_EXTENDED: '1', CLAUDE_CODE_QUESTION_PREVIEW_FORMAT: 'html',
  };
  if (kind === 'super') Object.assign(e, { DREAMCONTEXT_TEAM_ROUTE: 'super', DREAMCONTEXT_SUPER_CREW: '1' });
  if (kind === 'child') Object.assign(e, { DREAMCONTEXT_TEAM_ROUTE: '', DREAMCONTEXT_SUPER_CREW: '1' });
  if (kind === 'member') Object.assign(e, { DREAMCONTEXT_TEAM_ROUTE: 'super', DREAMCONTEXT_SUPER_CREW: '1', DREAMCONTEXT_MEMBER_SUPER: BRAINS[brain]?.member ?? '' });
  return benchEnv(home, e);
}

function proc(argv: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; input?: string; timeoutMs?: number }): Promise<{ out: string; err: string; code: number | null; ms: number }> {
  return new Promise((res) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, argv, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let out = ''; let err = '';
    p.stdout.on('data', (b) => { out += b; });
    p.stderr.on('data', (b) => { err += b; });
    const kill = setTimeout(() => killGroup(p, 'SIGKILL'), opts.timeoutMs ?? 120_000);
    p.on('close', (code) => { clearTimeout(kill); res({ out, err, code, ms: Date.now() - t0 }); });
    p.stdin.end(opts.input ?? '');
  });
}

/** Run `dreamcontext <argv>` from the side's source tree (tsx), in the bench env. */
export function sideCli(side: Side, argv: string[], o: { cwd: string; env: NodeJS.ProcessEnv; input?: string; timeoutMs?: number }) {
  return proc([tsxCli(), join(side.tree, 'src', 'cli', 'index.ts'), ...argv], o);
}

export async function startRoute(side: Side, ctx: string, home: string, arm: string | null): Promise<{ port: number; stop: () => Promise<any> }> {
  const env = benchEnv(home, { DREAMCONTEXT_AUTO_DASHBOARD: '0' });
  const p = spawn(process.execPath, [tsxCli(), join(BENCH, 'drivers', 'route-server.mts'), '--tree', side.tree, '--ctx', ctx, '--log', join(ctx, '..', '..', 'shortlists.jsonl'), ...(arm === 'random' ? ['--arm', 'random'] : [])], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  p.stderr.on('data', (b) => { err += b; });
  const port = await new Promise<number>((res, rej) => {
    let buf = '';
    const t = setTimeout(() => rej(new Error(`route server did not start: ${err.slice(-400)}`)), Number(process.env.MEMORY_BENCH_ROUTE_START_MS ?? 300_000));
    p.stdout.on('data', (b) => { buf += b; const m = /PORT (\d+)/.exec(buf); if (m) { clearTimeout(t); res(Number(m[1])); } });
    p.on('exit', () => rej(new Error(`route server exited: ${err.slice(-400)}`)));
  });
  return {
    port,
    stop: async () => {
      let stats: any = null;
      try { stats = await (await fetch(`http://127.0.0.1:${port}/bench/stats`)).json(); } catch { /* gone */ }
      p.kill('SIGTERM');
      return stats;
    },
  };
}

export async function sessionStarts(side: Side, w: { proj: string; home: string }, brain: string, runId: string, port: number, surfaces: string[]): Promise<SessionStartRec[]> {
  const out: SessionStartRec[] = [];
  for (const surface of surfaces) {
    const kind: Kind = surface === 'codex' ? 'super' : (surface as Kind);
    const sid = `mbench-${sha(runId + surface, 12)}`;
    const input = JSON.stringify({ session_id: sid, transcript_path: '/dev/null', cwd: w.proj, hook_event_name: 'SessionStart', source: 'startup' });
    const env = envFor(w.home, w.proj, kind, port, brain, sid);
    let text = ''; let ms = 0;
    const parts: string[][] = surface === 'codex'
      ? [['hook', 'session-start', '--format', 'codex']]
      : [['hook', 'session-start'], ...(side.adapters.sessionStartParts?.mode === 'hook' ? [['hook', 'session-start-part', '2'], ['hook', 'session-start-part', '3']] : [])];
    for (const a of parts) { const r = await sideCli(side, a, { cwd: w.proj, env, input }); text += r.out + '\n'; ms += r.ms; }
    const h = storeText(text);
    out.push({ surface, textHash: h, chars: text.length, tokens: Math.round(text.length / 4), ms });
  }
  return out;
}

export interface RunOpts { side: string; suite: 'quick' | 'full'; brains: string[]; arm: string | null; tag: string | null; only: string | null; sets?: string[]; surfaces?: string[]; basis?: string }

export async function runSuite(o: RunOpts): Promise<RunRecord> {
  const side = getSide(o.side);
  const t0 = Date.now();
  const id = `${o.side}-${o.suite}-${o.arm ?? 'plain'}-${o.tag ?? new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)}${o.basis && o.basis !== 'R' ? `-${o.basis}` : ''}`;
  const { basisSnapshot } = await import('../runners/agent.mts');
  setSpendTag(id);
  const rec: RunRecord = { id, side: side.name, sideCommit: side.commit, suite: o.suite, arm: o.arm, tag: o.tag, at: new Date().toISOString(), minutes: 0, brains: [], basis: o.basis ?? 'R' };
  const jobsN = Number(process.env.MEMORY_BENCH_JOBS ?? 8);
  // Brains run side by side: each has its own copy, home and route server.
  await Promise.all(o.brains.map(async (brain) => {
    const startedMs = Date.now();
    const snap = basisSnapshot(brain, o.basis ?? 'R');
    const w = workCopy(snap, `${id}-${brain}`);
    writeFileSync(join(w.dir, 'clock'), snap.createdAt); // the side's clock = the snapshot's moment (core.benchEnv)
    if (o.arm && DOCTORED_ARMS.includes(o.arm)) doctor(o.arm, w.ctx, brain);
    const route = await startRoute(side, w.ctx, w.home, o.arm);
    try {
      const surfaces = o.surfaces ?? ['super', 'child', 'member', 'codex'];
      const ss = surfaces.length ? await sessionStarts(side, w, brain, id, route.port, surfaces) : [];
      const zt: Record<string, Record<string, string>> = {};
      await Promise.all(ss.map(async (s) => { zt[s.surface] = await zeroToolAnswers(loadText(s.textHash)); }));
      const sets = o.sets ?? ['real', 'negative', 'lineage'];
      const jobs: Array<{ set: string; c: any; kind: Kind }> = [];
      for (const set of sets) {
        const cs = loadCases(set, brain).filter((c) => !o.only || o.only.split(',').includes(c.id));
        for (const c of cs) {
          // full = every set as the three agent kinds (more items per cell: C2/C3 from real, C5/C7 from negative, C8 from lineage).
          const kinds: Kind[] = o.suite === 'full' ? ['super', 'child', 'member'] : ['super'];
          for (const kind of kinds) jobs.push({ set, c, kind });
        }
      }
      const turns = await pool(jobs, jobsN, async ({ set, c, kind }) => {
        const sid = `mbench-${sha(`${id}-${brain}-${set}-${c.id}-${kind}`, 12)}`;
        // The Super gets the server's wrapper (`<owner-msg>`) when the case carries it; a child his bare words.
        const prompt = kind === 'child' ? (c.words ?? c.question) : (c.prompt ?? c.question ?? c.words);
        const input = JSON.stringify({ session_id: sid, transcript_path: '/dev/null', cwd: w.proj, hook_event_name: 'UserPromptSubmit', prompt });
        const r = await sideCli(side, ['hook', 'user-prompt-submit'], { cwd: w.proj, env: envFor(w.home, w.proj, kind, route.port, brain, sid), input, timeoutMs: 150_000 });
        const textHash = storeText(r.out);
        const parsed = parseTurn(r.out);
        // The repo keeps hashes only; the text stays in the scratch store (storeText) and is re-parsed to grade.
        const slim = { ...parsed, units: parsed.units.map((u) => ({ kind: u.kind, path: u.path, hash: u.hash, must: u.must, text: '' })) };
        return { set, case: c.id, kind, exit: r.code, ms: r.ms, textHash, parsed: slim, stderrTail: r.err.slice(-300).replace(/\/(private\/)?tmp\/[^\s'"]+/g, '<scratch>') } as Turn;
      });
      const routeStats = await route.stop();
      const guard = ownershipCheck(startedMs, 'mbench-');
      // Every turn's shortlist must have come from the side's route (a non-200 = the hook built its own list).
      if (routeStats && turns.length && (routeStats.status200 ?? 0) !== turns.length) console.error(`[${id}] ${brain}: route answered 200 to ${routeStats.status200 ?? 0}/${turns.length} turns`);
      if (o.arm === 'random' && routeStats && routeStats.randomized !== turns.length) console.error(`[${id}] ${brain}: random arm applied to ${routeStats.randomized}/${turns.length}`);
      rec.brains.push({ brain, snapshot: snap.id, startedAt: new Date(startedMs).toISOString(), endedAt: new Date().toISOString(), routeStats, sessionStart: ss, zeroTool: zt, turns, guard });
      console.log(`[${id}] ${brain}: ${turns.length} turns, route shortlists ${routeStats?.shortlist ?? '?'}, guard ${guard.ok ? 'ok' : 'FAIL'}`);
    } catch (e) {
      await route.stop();
      throw e;
    }
  }));
  rec.minutes = Math.round((Date.now() - t0) / 600) / 100;
  // A run may be made one brain at a time (`--brains k`, same tag): the brains of an earlier part are kept and
  // the minutes add up (the parts ran one after the other).
  const prev = readJson<RunRecord | null>(join(STORE, 'runs', `${id}.json`), null);
  if (prev && prev.side === rec.side && prev.arm === rec.arm) {
    const keep = prev.brains.filter((b) => !o.brains.includes(b.brain));
    // A part with other sets of the same brain (`--sets`): its turns of the sets this part did not run stay.
    const ran = new Set(o.sets ?? ['real', 'negative', 'lineage']);
    for (const b of rec.brains) { const p = prev.brains.find((x) => x.brain === b.brain); if (p) b.turns = [...p.turns.filter((t) => !ran.has(t.set)), ...b.turns]; }
    const sameBrainParts = rec.brains.some((b) => prev.brains.some((x) => x.brain === b.brain));
    if (keep.length) rec.brains = [...keep, ...rec.brains];
    if (keep.length || sameBrainParts) rec.minutes = Math.round(100 * (rec.minutes + (prev.minutes ?? 0))) / 100;
  }
  writeJson(join(STORE, 'runs', `${id}.json`), rec);
  console.log(`wrote <store>/runs/${id}.json (${rec.minutes} min)`);
  return rec;
}

// ── single-message latency (plan hafiza-olcum-araclarla D10, C7) ──────────────────────────────────────────────

/** `bench latency --side <s> [--n 5|10]`: messages ONE at a time on a warm route server, brains one after the other.
 *  Per turn: the hook's ms, and the in-hook model call's ms from the guard shim's call log. Plus one session start. */
export async function runLatency(o: { side: string; brains: string[]; n: number }): Promise<any> {
  const side = getSide(o.side);
  const out: any = { side: side.name, commit: side.commit, at: new Date().toISOString(), brains: {} };
  for (const brain of o.brains) {
    const snap = pinnedSnapshot(brain);
    const w = workCopy(snap, `latency-${side.name}-${brain}`);
    writeFileSync(join(w.dir, 'clock'), snap.createdAt);
    const log = join(w.dir, 'model-calls.jsonl');
    const route = await startRoute(side, w.ctx, w.home, null);
    try {
      const ss = await sessionStarts(side, w, brain, `latency-${side.name}`, route.port, ['super']);
      const cases = loadCases('real', brain).filter((c: any) => c.needsMemory).slice(0, o.n);
      const turns: any[] = [];
      for (const c of cases) {
        const sid = `mbench-${sha(`lat-${side.name}-${brain}-${c.id}`, 12)}`;
        const input = JSON.stringify({ session_id: sid, transcript_path: '/dev/null', cwd: w.proj, hook_event_name: 'UserPromptSubmit', prompt: c.prompt ?? c.words });
        const t0 = Date.now();
        const r = await sideCli(side, ['hook', 'user-prompt-submit'], { cwd: w.proj, env: { ...envFor(w.home, w.proj, 'super', route.port, brain, sid), MEMORY_BENCH_CALL_LOG: log }, input, timeoutMs: 150_000 });
        const t1 = Date.now();
        const calls = (existsSync(log) ? readFileSync(log, 'utf8').split('\n') : []).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
          .filter((x: any) => x && x.start >= t0 - 50 && x.end <= t1 + 50);
        turns.push({ case: c.id, ms: r.ms, exit: r.code, modelMs: calls.reduce((a: number, x: any) => a + Number(x.ms), 0), modelCalls: calls.length });
      }
      const ms = turns.map((t) => t.ms).sort((a, b) => a - b);
      const q = (p: number) => ms.length ? ms[Math.min(ms.length - 1, Math.ceil(p * ms.length) - 1)] : null;
      const model = turns.reduce((a, t) => a + t.modelMs, 0); const tot = turns.reduce((a, t) => a + t.ms, 0);
      out.brains[brain] = { snapshot: snap.id, sessionStartMs: ss[0]?.ms ?? null, p50: q(0.5), p95: q(0.95), modelShare: tot ? Math.round((1000 * model) / tot) / 10 : null, modelCallsPerTurn: turns.length ? turns.reduce((a, t) => a + t.modelCalls, 0) / turns.length : null, turns };
      console.log(`[latency ${side.name}] ${brain}: p50 ${out.brains[brain].p50} ms, p95 ${out.brains[brain].p95} ms, model ${out.brains[brain].modelShare}% of hook time, session start ${out.brains[brain].sessionStartMs} ms`);
    } finally { await route.stop(); }
  }
  writeJson(join(STORE, 'results', `latency-${side.name}.json`), out);
  return out;
}
