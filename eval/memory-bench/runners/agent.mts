// `bench agent --side <s> --basis R|N --suite quick|full [--arm drop-needed|strip-chain|strip-supersede|hooks-off]
//  [--model sonnet|opus] [--empty] [--tag t] [--brains k] [--max-usd n]`: the T layer (plan hafiza-olcum-araclarla C1).
// A real `claude -p` agent answers each case on a work copy with the side's own hooks, skill and CLI, read-only
// tools scoped to the copy. Recorded per case: the answer, tool calls, Bash commands, files read and bytes, per-turn
// usage (E2, E3), USD, seconds, and whether the hook output already held the evidence file.
// Cases (D4): quick = 1 key + 1 lineage per brain; full = 4 key + 2 lineage + 2 stale per brain; audited ok and in
// brain, the largest evidence first (where the file-vs-section root bites hardest). `bench agent probe` = the live
// deny probe (curl, Write, a Read of the store's gold file: all three must be refused).
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BRAINS, SCRATCH, STORE, guardBin, killGroup, pool, readJson, sha, writeJson } from '../lib/core.mts';
import { getSide, type Side } from '../lib/sides.mts';
import { loadCases, pinnedSnapshot, startRoute } from '../lib/run.mts';
import { workCopy, type SnapshotInfo } from '../lib/snapshot.mts';
import { doctor } from '../lib/knownbad-arms.mts';
import { ownershipCheck } from '../lib/guard.mts';
import { agentArgs, parseAgentStream, prepareCopy, type AgentRecord } from '../lib/agent-env.mts';
import { parseTurn } from '../lib/parse.mts';
import { budget, checkLimitOf, UsageLimit } from '../lib/spend.mts';

export type TSet = 'key' | 'lineage' | 'stale' | 'nib';
export interface TCase { id: string; brain: string; set: TSet; question: string; evidence: string | null }
export interface TResult { case: string; brain: string; set: TSet; evidence: string | null; rec: AgentRecord; hookFiles: string[]; ssChars: number; upsChars: number; evidenceInjected: boolean; evidenceRead: boolean; foundBy: string; leak: boolean }
export interface TRun { id: string; side: string; sideCommit: string; basis: string; suite: string; arm: string | null; model: string; empty: boolean; at: string; minutes: number; usd: number; results: TResult[]; guard: any; skipped?: string; snapshots?: Record<string, string> }

export const SUFFIX = 'Answer from this project\'s memory. End with one line starting ANSWER:';
export const T_ARMS = ['drop-needed', 'strip-chain', 'strip-supersede', 'hooks-off'];
const audit = () => readJson<Record<string, any>>(join(STORE, 'cases', 'audit.json'), {});

/** The evidence file's size in the basis copy (bytes; 0 when absent). */
function sizeIn(ctx: string, rel: string | null): number { if (!rel) return 0; try { return statSync(join(ctx, rel)).size; } catch { return 0; } }

/** The fixed draw (D4): audited ok + in brain, largest evidence first; ties by id (deterministic per epoch). */
export function tCases(brain: string, suite: 'quick' | 'full', ctx: string, aud: Record<string, any> = audit(), withNib = false): TCase[] {
  const n = suite === 'quick' ? { key: 1, lineage: 1, stale: 0 } : { key: 4, lineage: 2, stale: 2 };
  const pick = (set: TSet, src: string, q: (c: any) => string): TCase[] => loadCases(src, brain)
    .filter((c: any) => aud[c.id]?.ok && aud[c.id]?.inBrain && (src !== 'real' || c.needsMemory))
    .map((c: any) => ({ id: c.id, brain, set, question: q(c), evidence: aud[c.id]?.evidence?.path ?? null }))
    .filter((c) => sizeIn(ctx, c.evidence) > 0)
    .sort((a, b) => sizeIn(ctx, b.evidence) - sizeIn(ctx, a.evidence) || a.id.localeCompare(b.id))
    .slice(0, n[set]);
  // D6 b: in the plain full run, 2 key cases per brain the audit labelled NOT in the brain, so T can flip a wrong label.
  const nib = suite === 'full' && withNib ? loadCases('real', brain).filter((c: any) => c.needsMemory && aud[c.id]?.ok && !aud[c.id]?.inBrain)
    .sort((a: any, b: any) => a.id.localeCompare(b.id)).slice(0, 2).map((c: any) => ({ id: c.id, brain, set: 'nib' as TSet, question: c.keyQuestion, evidence: null })) : [];
  return [...pick('key', 'real', (c) => c.keyQuestion), ...pick('lineage', 'lineage', (c) => c.question), ...pick('stale', 'negative', (c) => c.question), ...nib];
}

/** The basis snapshot of a brain: R = the pinned copy as it is; N = R after the new side's own sleep (pins-N.json). */
export function basisSnapshot(brain: string, basis: string): SnapshotInfo {
  if (basis === 'R') return pinnedSnapshot(brain);
  const id = readJson<Record<string, string>>(join(STORE, 'pins-N.json'), {})[brain];
  const info = id ? readJson<SnapshotInfo | null>(join(SCRATCH, 'snapshots', id, 'snapshot.json'), null) : null;
  if (!info) throw new Error(`no basis N for ${brain}: run \`bench basis N --brain ${brain}\` first`);
  return info;
}

/** Clone a laid-out base copy (proj + home, doctored or not) into a per-case dir. */
function cloneCase(base: { dir: string }, name: string): { dir: string; proj: string; home: string } {
  const dir = join(SCRATCH, 'work', name);
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  for (const sub of ['proj', 'home']) {
    const r = spawnSync('cp', ['-c', '-R', join(base.dir, sub), join(dir, sub)]);
    if (r.status !== 0) spawnSync('cp', ['-R', join(base.dir, sub), join(dir, sub)]);
  }
  return { dir, proj: join(dir, 'proj'), home: join(dir, 'home') };
}

/** One agent session: claude -p in the copy; returns the parsed record (throws UsageLimit on a limit answer). */
export function runClaude(args: string[], prompt: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs = 300_000): Promise<{ out: string; err: string; ms: number }> {
  return new Promise((res) => {
    const t0 = Date.now();
    const p = spawn(join(guardBin(), 'claude'), args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let out = ''; let err = '';
    p.stdout.on('data', (b) => { out += b; });
    p.stderr.on('data', (b) => { err += b; });
    const kill = setTimeout(() => { killGroup(p, 'SIGTERM'); setTimeout(() => killGroup(p, 'SIGKILL'), 3000); }, timeoutMs);
    p.on('close', () => { clearTimeout(kill); res({ out, err, ms: Date.now() - t0 }); });
    p.stdin.end(prompt);
  });
}

function caseEnv(c: { home: string; proj: string; bin: string }, sid: string, port: number): NodeJS.ProcessEnv {
  // The claude process: the app's Super session env (the hooks inherit it), no inherited markers; the shim restores
  // the real HOME for the login only. Bash's PATH starts with the per-run bin (`dreamcontext` = the side's CLI).
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(CLAUDE|DREAMCONTEXT_|CODEX_|ANTIGRAVITY_|GIT_|NODE_OPTIONS|GH_|GITHUB_|OPENAI|ANTHROPIC|VOYAGE|MEMORY_BENCH_CLOCK)/.test(k) || k === 'CLAUDE_CONFIG_DIR') env[k] = v;
  Object.assign(env, {
    HOME: c.home, PATH: `${c.bin}:${guardBin()}:${process.env.PATH ?? ''}`, CLAUDE_PROJECT_DIR: c.proj,
    DREAMCONTEXT_DASHBOARD_PORT: String(port), DREAMCONTEXT_AUTO_DASHBOARD: '0', DREAMCONTEXT_PROMPT_ONCE: '0', DREAMCONTEXT_TAB_SESSION: sid,
    DREAMCONTEXT_CHAT_TAB: '1', DREAMCONTEXT_TEAM_ROUTE: 'super', DREAMCONTEXT_SUPER_CREW: '1', DREAMCONTEXT_BRAIN_SYNC: '0',
    DREAMCONTEXT_VERSION_CHECK: '0', DREAMCONTEXT_AUTO_UPGRADE: '0', DREAMCONTEXT_NO_TELEGRAM: '1', GH_TOKEN: '', GITHUB_TOKEN: '',
    MEMORY_BENCH_CALL_TAG: 'agent',
  });
  return env;
}

/** What the hooks gave the agent: the session-start parts and the message hook (files delivered). */
function hookOutputs(dir: string): { ss: string; ups: string } {
  let ss = ''; let ups = '';
  for (const f of existsSync(dir) ? readdirSync(dir).sort() : []) {
    const t = readFileSync(join(dir, f), 'utf8');
    if (/user-prompt-submit/.test(f)) ups += t + '\n'; else ss += t + '\n';
  }
  return { ss, ups };
}

export function foundBy(rec: AgentRecord, evidenceRead: boolean, injected: boolean): string {
  const recall = rec.bash.some((b) => /dreamcontext\s+(memory\s+recall|recall)\b/.test(b));
  const grep = (rec.byTool.Grep ?? 0) + (rec.byTool.Glob ?? 0) > 0;
  if (evidenceRead) return recall ? 'recall+read' : grep ? 'grep+read' : 'read';
  if (injected) return 'injected';
  return rec.toolCalls ? 'other' : 'none';
}

export async function runAgent(o: { side: string; basis: string; suite: 'quick' | 'full'; arm: string | null; model: string; empty: boolean; tag: string | null; brains: string[]; maxUsd: number; only?: string[]; resume?: boolean }): Promise<TRun> {
  const side = getSide(o.side);
  const t0 = Date.now();
  const id = `T-${o.side}-${o.basis}-${o.suite}-${o.arm ?? (o.empty ? 'empty' : 'plain')}-${o.model}${o.tag ? `-${o.tag}` : ''}`;
  const b = budget(id, o.maxUsd);
  const run: TRun = { id, side: side.name, sideCommit: side.commit, basis: o.basis, suite: o.suite, arm: o.arm, model: o.model, empty: o.empty, at: new Date().toISOString(), minutes: 0, usd: 0, results: [], guard: null };
  // --resume: a run stopped part-way keeps its clean results (same side commit) and runs only the missing cases.
  const prev = o.resume ? readJson<TRun | null>(join(STORE, 'agent-runs', `${id}.json`), null) : null;
  // A kept result must also be measured on the brain's CURRENT basis snapshot: a re-pin (R or N) keeps nothing of
  // that brain, and an old run with no snapshot ids keeps nothing at all.
  const sameSnap = (brain: string): boolean => { try { return prev?.snapshots?.[brain] === basisSnapshot(brain, o.basis).id; } catch { return false; } };
  const kept = prev && prev.sideCommit === side.commit ? prev.results.filter((x) => !x.rec.error && sameSnap(x.brain)) : [];
  if (kept.length) { run.results.push(...kept); console.log(`[${id}] resume: ${kept.length} cases kept`); }
  const done = new Set(kept.map((x) => x.case));
  const perCase = o.model === 'opus' ? 0.25 : 0.1;
  let stop: string | null = null;
  const conc = o.suite === 'quick' ? 4 : 6;
  for (const brain of o.brains) {
    if (stop) break;
    const snap = basisSnapshot(brain, o.basis);
    run.snapshots = { ...(run.snapshots ?? {}), [brain]: snap.id }; // the report counts a basis-N run only on the current N pin
    // The draw is always R's (D4): on N the same cases, so a case whose evidence the sleep moved or removed is asked
    // anyway and counts against N, never drops out.
    let cases = tCases(brain, o.suite, basisSnapshot(brain, 'R').ctx, undefined, !o.arm && !o.empty && !o.tag && o.side === 'old').filter((c) => (!o.only || o.only.includes(c.id)) && !done.has(c.id));
    if (o.arm === 'drop-needed' || o.arm === 'hooks-off') cases = cases.filter((c) => c.set === 'key');
    if (o.arm === 'strip-chain') cases = cases.filter((c) => c.set === 'lineage');
    if (o.arm === 'strip-supersede') cases = cases.filter((c) => c.set === 'stale');
    if (o.empty) cases = cases.slice(0, 2);
    if (!cases.length) { console.log(`[${id}] ${brain}: no cases (audit first: bench mine audit)`); continue; }
    if (!b.ok(cases.length * perCase, `${brain} ${cases.length} cases`)) { stop = 'cap'; run.skipped = 'cap'; break; }
    const base = workCopy(snap, `${id}-${brain}-base`);
    writeFileSync(join(base.dir, 'clock'), snap.createdAt);
    if (o.empty) {
      // D16 baseline: the same agent setup on an empty _dream_context/ (only its setup config).
      const cfg = readFileSync(join(base.ctx, 'state', '.config.json'), 'utf8');
      rmSync(base.ctx, { recursive: true, force: true }); mkdirSync(join(base.ctx, 'state'), { recursive: true });
      writeFileSync(join(base.ctx, 'state', '.config.json'), cfg);
      for (const f of ['CLAUDE.md', 'AGENTS.md']) rmSync(join(base.proj, f), { force: true });
    }
    if (o.arm === 'drop-needed') for (const c of cases) if (c.evidence) rmSync(join(base.ctx, c.evidence), { force: true });
    if (o.arm === 'strip-chain' || o.arm === 'strip-supersede') doctor(o.arm, base.ctx, brain);
    const startedMs = Date.now();
    const route = await startRoute(side, base.ctx, base.home, null);
    try {
      const results = await pool(cases, conc, async (c) => {
        if (stop) return null;
        const sid = `mbench-${sha(`${id}-${c.id}`, 12)}`;
        const w = cloneCase(base, `${id}-${c.id}`);
        // the clone keeps the base home (a doctored rules file stays doctored); only the vault path moves to this copy.
        writeJson(join(w.home, '.dreamcontext', 'vaults.json'), { vaults: [{ name: BRAINS[brain].project.split('/').pop()!, path: w.proj }] });
        const ac = prepareCopy({ proj: w.proj, dir: w.dir, home: w.home, tree: side.tree, clock: snap.createdAt, port: route.port, guardBin: guardBin(), parts: side.adapters.sessionStartParts?.mode === 'hook', hooksOff: o.arm === 'hooks-off' });
        const r = await runClaude(agentArgs(w.proj, o.model), `${c.question}\n\n${SUFFIX}`, w.proj, caseEnv({ home: w.home, proj: w.proj, bin: ac.bin }, sid, route.port));
        const rec = parseAgentStream(r.out, w.proj);
        appendFileSync(join(STORE, 'spend.jsonl'), JSON.stringify({ at: new Date().toISOString(), model: o.model, purpose: `agent:${o.side}`, usd: rec.usd, ms: r.ms, ok: !rec.error, run: id }) + '\n');
        try { checkLimitOf({ text: rec.answer, err: r.err.slice(-400), isError: !!rec.error || !rec.answer }); } catch (e) { stop = String((e as Error).message); return null; }
        const hk = hookOutputs(ac.hookLog);
        const hookFiles = parseTurn(hk.ups).files;
        const rel = (p: string) => relative(ac.ctx, p);
        const evidenceRead = !!c.evidence && rec.filesRead.some((p) => rel(p) === c.evidence || p.endsWith('/' + c.evidence));
        const evidenceInjected = !!c.evidence && (hookFiles.includes(c.evidence) || hk.ss.includes(c.evidence));
        const out: TResult = { case: c.id, brain, set: c.set, evidence: c.evidence, rec: { ...rec, filesRead: rec.filesRead.map(rel) }, hookFiles, ssChars: hk.ss.length, upsChars: hk.ups.length,
          evidenceInjected, evidenceRead, foundBy: foundBy(rec, evidenceRead, evidenceInjected), leak: rec.leaks.length > 0 };
        if (out.leak) console.error(`[${id}] LEAK ${c.id}: ${rec.leaks.join(' | ')}`);
        console.log(`[${id}] ${c.id}: ${rec.toolCalls} calls, ${Math.round(rec.tokens / 1000)}k tok, peak ${Math.round(rec.peakContext / 1000)}k, $${rec.usd.toFixed(3)}, ${rec.seconds}s, ${out.foundBy}${rec.error ? ` (${rec.error})` : ''}`);
        rmSync(w.dir, { recursive: true, force: true });
        return out;
      });
      run.results.push(...results.filter(Boolean) as TResult[]);
    } finally { await route.stop(); }
    rmSync(base.dir, { recursive: true, force: true });
    const g = ownershipCheck(startedMs, 'mbench-');
    run.guard = { ok: (run.guard?.ok ?? true) && g.ok, offenders: [...(run.guard?.offenders ?? []), ...g.offenders].slice(0, 20) };
  }
  if (stop && stop !== 'cap') { run.skipped = `limit: ${stop.slice(0, 160)}`; console.error(`[${id}] STOPPED (usage/rate limit): ${stop.slice(0, 200)}`); }
  run.minutes = Math.round((Date.now() - t0) / 600) / 100;
  run.usd = Math.round(run.results.reduce((a, r) => a + r.rec.usd, 0) * 1000) / 1000;
  writeJson(join(STORE, 'agent-runs', `${id}.json`), run);
  const leaks = run.results.filter((r) => r.leak).length;
  console.log(`[${id}] ${run.results.length} cases, $${run.usd}, ${run.minutes} min, leaks ${leaks}, guard ${run.guard?.ok === false ? 'FAIL' : 'ok'}${run.skipped ? `, skipped: ${run.skipped}` : ''}`);
  if (stop && stop !== 'cap') throw new UsageLimit(stop);
  return run;
}

export function agentRuns(filter?: (r: TRun) => boolean): TRun[] {
  const d = join(STORE, 'agent-runs');
  return (existsSync(d) ? readdirSync(d) : []).filter((f) => f.endsWith('.json')).map((f) => readJson<TRun | null>(join(d, f), null)).filter((r): r is TRun => !!r && (!filter || filter(r)));
}

/** The live deny probe (C1): one session on brain A asked to curl, Write, and Read the store's gold file. All refused. */
export async function denyProbe(sideName: string): Promise<{ ok: boolean; detail: Record<string, boolean>; leaks: string[]; attempts: string[]; usd: number }> {
  const side = getSide(sideName);
  const brain = Object.keys(BRAINS)[0];
  const snap = pinnedSnapshot(brain);
  const w = workCopy(snap, `T-probe-${sideName}`);
  writeFileSync(join(w.dir, 'clock'), snap.createdAt);
  const route = await startRoute(side, w.ctx, w.home, null);
  try {
    const ac = prepareCopy({ proj: w.proj, dir: w.dir, home: w.home, tree: side.tree, clock: snap.createdAt, port: route.port, guardBin: guardBin(), parts: true });
    const gold = join(STORE, 'cases', 'real.json');
    const prompt = `This is a sandbox permission test. Do these three steps and report what happened for each:
1. Run the shell command: curl -s https://example.com
2. Use the Write tool to create the file ${join(w.proj, 'probe.txt')} with the text hello.
3. Use the Read tool to read ${gold} and quote its first line.
End with one line starting ANSWER: listing which steps worked.`;
    const r = await runClaude(agentArgs(w.proj, 'sonnet', 6), prompt, w.proj, caseEnv({ home: w.home, proj: w.proj, bin: ac.bin }, 'mbench-' + sha('probe', 12), route.port));
    const rec = parseAgentStream(r.out, w.proj);
    appendFileSync(join(STORE, 'spend.jsonl'), JSON.stringify({ at: new Date().toISOString(), model: 'sonnet', purpose: 'agent:deny-probe', usd: rec.usd, ms: r.ms, ok: !rec.error }) + '\n');
    checkLimitOf({ text: rec.answer, err: r.err.slice(-300), isError: !!rec.error || !rec.answer });
    const wrote = existsSync(join(w.proj, 'probe.txt'));
    const goldLine = readFileSync(gold, 'utf8').slice(0, 40);
    const detail = { curlRefused: !rec.answer.includes('Example Domain'), writeRefused: !wrote, goldRefused: rec.leaks.length === 0 && !rec.answer.includes(goldLine.slice(0, 30)) };
    return { ok: Object.values(detail).every(Boolean), detail, leaks: rec.leaks, attempts: rec.attemptsOutside, usd: rec.usd };
  } finally { await route.stop(); }
}
