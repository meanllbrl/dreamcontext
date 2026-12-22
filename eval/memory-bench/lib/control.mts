// `bench control`: the controls taken from the owner's past (plan D3), read-only.
//   sleep cost   the owner's last 10 real sleeps per brain: .sleep-runs.jsonl (session, start, end, cost) + that session's
//                transcript and its sub-agent transcripts (tokens deduped by message id, agent count, wall time)
//   task lines   criterion 14: sleep-written task changelog entries ("Session Update") per sleep, and how many
//                repeat a Handoff of the same task file (token overlap >= 0.5)
//   D8 inputs    per day, last 14 days of this brain: sessions, sessions with no learn/memory write, owner-words
//                lines, brain-diff lines, sleeps run; then weights so a trigger of 100 gives no more sleeps/day
//                than today's 60 (fit on the debt each real sleep started with, replayed day by day)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, BRAINS, REAL_HOME, median, readJson, writeJson, STORE, brainKeys } from './core.mts';

const dirOf = (project: string) => project.replace(/[/_.]/g, '-');
function transcriptRoots(): string[] {
  const roots = [join(REAL_HOME, '.claude', 'projects')];
  const acc = join(REAL_HOME, '.dreamcontext', 'claude-accounts');
  for (const a of existsSync(acc) ? readdirSync(acc) : []) roots.push(join(acc, a, 'projects'));
  return roots.filter((r) => existsSync(r));
}
function findTranscript(sid: string, project: string, account?: string): string | null {
  const roots = account ? [join(account, 'projects'), ...transcriptRoots()] : transcriptRoots();
  for (const r of roots) { const p = join(r, dirOf(project), `${sid}.jsonl`); if (existsSync(p)) return p; }
  for (const r of roots) for (const d of readdirSync(r)) { const p = join(r, d, `${sid}.jsonl`); if (existsSync(p)) return p; }
  return null;
}
interface Usage { tokens: number; input: number; output: number; cacheWrite: number; cacheRead: number; models: Record<string, number>; first: string | null; last: string | null; toolErrors: number }
function usageOf(file: string): Usage {
  const u: Usage = { tokens: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, models: {}, first: null, last: null, toolErrors: 0 };
  const seen = new Set<string>();
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    if (!l) continue;
    let e: any; try { e = JSON.parse(l); } catch { continue; }
    if (e.timestamp) { u.first ??= e.timestamp; u.last = e.timestamp; }
    if (e.type === 'user' && Array.isArray(e.message?.content)) for (const c of e.message.content) if (c?.type === 'tool_result' && c.is_error) u.toolErrors++;
    if (e.type !== 'assistant') continue;
    const m = e.message ?? {}; const id = m.id ?? e.uuid;
    if (seen.has(id)) continue; seen.add(id);
    const us = m.usage ?? {};
    u.input += us.input_tokens ?? 0; u.output += us.output_tokens ?? 0; u.cacheWrite += us.cache_creation_input_tokens ?? 0; u.cacheRead += us.cache_read_input_tokens ?? 0;
    if (m.model) u.models[m.model] = (u.models[m.model] ?? 0) + 1;
  }
  u.tokens = u.input + u.output + u.cacheWrite + u.cacheRead;
  return u;
}

function sleepRuns(brain: string): any[] {
  const p = join(BRAINS[brain].project, '_dream_context', 'state', '.sleep-runs.jsonl');
  const runs = new Map<string, any>();
  for (const l of existsSync(p) ? readFileSync(p, 'utf8').split('\n') : []) {
    if (!l.trim()) continue;
    let e: any; try { e = JSON.parse(l); } catch { continue; }
    if (!e.run) continue;
    runs.set(e.run, { ...(runs.get(e.run) ?? {}), ...e });
  }
  return [...runs.values()].filter((r) => r.startedAt).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export function sleepCost(brain: string, n = 10) {
  const done = sleepRuns(brain).filter((r) => r.endedAt && r.session);
  const last = done.slice(-n);
  const rows = last.map((r) => {
    const t = findTranscript(r.session, BRAINS[brain].project, r.account);
    const main = t ? usageOf(t) : null;
    const subDir = t ? join(t.replace(/\.jsonl$/, ''), 'subagents') : null;
    const subs = subDir && existsSync(subDir) ? readdirSync(subDir).filter((f) => f.endsWith('.jsonl')) : [];
    const subU = subs.map((f) => usageOf(join(subDir!, f)));
    const tokens = (main?.tokens ?? 0) + subU.reduce((a, x) => a + x.tokens, 0);
    return { run: r.run, trigger: r.trigger ?? null, startedAt: r.startedAt, wallMin: Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 600) / 100,
      debtBefore: r.debtBefore ?? null, debtAfter: r.debtAfter ?? null, costUsd: r.costUsd ?? null, transcript: !!t,
      tokens, mainTokens: main?.tokens ?? 0, subTokens: tokens - (main?.tokens ?? 0), subAgents: subs.length,
      toolErrors: (main?.toolErrors ?? 0) + subU.reduce((a, x) => a + x.toolErrors, 0), models: main?.models ?? {} };
  });
  const ok = rows.filter((r) => r.transcript);
  return { brain, sleeps: rows, median: { tokens: median(ok.map((r) => r.tokens)), wallMin: median(rows.map((r) => r.wallMin)), subAgents: median(ok.map((r) => r.subAgents)), costUsd: median(rows.filter((r) => r.costUsd != null).map((r) => r.costUsd)) } };
}

const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3));
const overlap = (a: Set<string>, b: Set<string>) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / Math.max(1, Math.min(a.size, b.size)); };

/** Criterion 14 control: sleep-written changelog entries per sleep, and repeats of a same-file handoff. */
export function taskLines(brain: string, n = 10) {
  const state = join(BRAINS[brain].project, '_dream_context', 'state');
  const runs = sleepRuns(brain).filter((r) => r.endedAt).slice(-n);
  const days = new Map<string, number>();
  for (const r of runs) days.set(r.startedAt.slice(0, 10), (days.get(r.startedAt.slice(0, 10)) ?? 0) + 1);
  let entries = 0; let repeats = 0; const perDay: Record<string, { entries: number; repeats: number; sleeps: number }> = {};
  for (const f of readdirSync(state).filter((x) => x.endsWith('.md'))) {
    const t = readFileSync(join(state, f), 'utf8');
    const at = t.search(/^## Changelog\b/m); if (at < 0) continue;
    const blocks = t.slice(at).split(/^(?=### \d{4}-\d{2}-\d{2})/m).slice(1);
    const handoffs = blocks.filter((b) => / - Handoff/.test(b.split('\n')[0])).map((b) => ({ day: b.slice(4, 14), w: words(b) }));
    for (const b of blocks) {
      const head = b.split('\n')[0];
      if (!/Session Update/i.test(head)) continue;
      const day = head.slice(4, 14);
      if (!days.has(day)) continue;
      entries++; perDay[day] = perDay[day] ?? { entries: 0, repeats: 0, sleeps: days.get(day)! }; perDay[day].entries++;
      const w = words(b);
      if (handoffs.some((h) => h.day === day && overlap(w, h.w) >= 0.5)) { repeats++; perDay[day].repeats++; }
    }
  }
  const sleeps = [...days.values()].reduce((a, x) => a + x, 0);
  return { brain, sleeps, sessionUpdateEntries: entries, perSleep: sleeps ? Math.round((10 * entries) / sleeps) / 10 : null, repeatingHandoff: repeats, perDay };
}

/** The D8 inputs per day (last 14 days) and the weights proposal. */
export function d8(brain = brainKeys()[0], days = 14) {
  const proj = BRAINS[brain].project;
  const since = Date.now() - days * 86400_000;
  const dayOf = (iso: string) => iso.slice(0, 10);
  const rows = new Map<string, any>();
  const row = (d: string) => { if (!rows.has(d)) rows.set(d, { day: d, sessions: 0, sessionsNoWrite: 0, ownerWords: 0, diffLines: 0, sleeps: 0, debtAtSleeps: [] as number[] }); return rows.get(d); };
  for (let i = days - 1; i >= 0; i--) row(new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10));
  // Sessions: every transcript of this brain's project dir, by its first timestamp.
  const sessionsByInterval: Array<{ at: number; wrote: boolean }> = [];
  const seenSid = new Set<string>(); // the account roots share transcripts (symlinks): one session counts once
  for (const r of transcriptRoots()) {
    const d = join(r, dirOf(proj));
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).filter((x) => x.endsWith('.jsonl'))) {
      if (seenSid.has(f)) continue; seenSid.add(f);
      const p = join(d, f);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.mtimeMs < since) continue;
      const t = readFileSync(p, 'utf8');
      const m = /"timestamp":"([^"]+)"/.exec(t);
      if (!m || Date.parse(m[1]) < since) continue;
      // A write = a Bash tool call that ran it (the injected skill text names the commands too, so not any mention).
      const wrote = /"name":"Bash","input":\{"command":"[^"]*dreamcontext (learn|memory (write|remember))\b/.test(t);
      const x = row(dayOf(m[1])); x.sessions++; if (!wrote) x.sessionsNoWrite++;
      sessionsByInterval.push({ at: Date.parse(m[1]), wrote });
    }
  }
  // Owner-words lines of this vault.
  const ow = join(REAL_HOME, '.dreamcontext', 'owner-words');
  const owLines: number[] = [];
  for (const f of existsSync(ow) ? readdirSync(ow).filter((x) => x.endsWith('.jsonl')) : []) {
    for (const l of readFileSync(join(ow, f), 'utf8').split('\n')) {
      if (!l) continue; let e: any; try { e = JSON.parse(l); } catch { continue; }
      if (e.relay_of || !e.at || Date.parse(e.at) < since) continue;
      if (e.vault && !String(e.vault).startsWith(proj)) continue;
      row(dayOf(e.at)).ownerWords++; owLines.push(Date.parse(e.at));
    }
  }
  // Brain diff lines (memory parts only), per day.
  const log = spawnSync('git', ['-C', proj, 'log', `--since=${days} days ago`, '--numstat', '--format=@%aI', '--', '_dream_context/core', '_dream_context/knowledge', '_dream_context/state', '_dream_context/theses', '_dream_context/people'], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout;
  let cur = ''; const diffAt: Array<{ at: number; n: number }> = [];
  for (const l of log.split('\n')) {
    if (l.startsWith('@')) { cur = l.slice(1); continue; }
    const m = /^(\d+)\t(\d+)\t/.exec(l); if (!m || !cur) continue;
    const n = Number(m[1]) + Number(m[2]); row(dayOf(cur)).diffLines += n; diffAt.push({ at: Date.parse(cur), n });
  }
  // Sleeps.
  const runs = sleepRuns(brain).filter((r) => Date.parse(r.startedAt) >= since);
  for (const r of runs) { const x = row(dayOf(r.startedAt)); x.sleeps++; if (typeof r.debtBefore === 'number') x.debtAtSleeps.push(r.debtBefore); }
  const table = [...rows.values()].sort((a, b) => a.day.localeCompare(b.day));

  // Fit: per interval between two real sleeps, the debt today's scorer had accrued (debtBefore - previous
  // debtAfter) against that interval's signals; scaled by 100/60 so the new trigger fires at the same work.
  const all = sleepRuns(brain);
  const X: number[][] = []; const Y: number[] = [];
  for (let i = 1; i < all.length; i++) {
    const a = Date.parse(all[i - 1].endedAt ?? all[i - 1].startedAt); const b = Date.parse(all[i].startedAt);
    if (b < since || typeof all[i].debtBefore !== 'number') continue;
    const acc = all[i].debtBefore - (all[i - 1].debtAfter ?? 0);
    if (acc <= 0) continue;
    const sNo = sessionsByInterval.filter((s) => s.at >= a && s.at < b && !s.wrote).length;
    const sYes = sessionsByInterval.filter((s) => s.at >= a && s.at < b && s.wrote).length;
    const owN = owLines.filter((t) => t >= a && t < b).length;
    const dN = diffAt.filter((d) => d.at >= a && d.at < b).reduce((x, d) => x + d.n, 0) / 1000;
    X.push([sNo, sYes, owN, dN]); Y.push((acc * 100) / 60);
  }
  // Non-negative least squares by projected coordinate descent.
  const w = [10, 5, 1, 1];
  for (let it = 0; it < 20000; it++) for (let k = 0; k < w.length; k++) {
    let num = 0; let den = 0;
    for (let i = 0; i < X.length; i++) { const pred = X[i].reduce((s, x, j) => s + x * w[j], 0); num += X[i][k] * (Y[i] - pred + X[i][k] * w[k]); den += X[i][k] * X[i][k]; }
    w[k] = den > 0 ? Math.max(0, num / den) : 0;
  }
  const names = ['sessionNoWrite', 'sessionWithWrite', 'ownerWordsLine', 'brainDiffKLines'];
  const fitted = Object.fromEntries(names.map((n, i) => [n, Math.round(w[i] * 100) / 100]));
  // Replay the 14 days: the score accrues event by event; a sleep fires at >= 100 (2 h cooldown, as today) and resets it.
  const events = [
    ...sessionsByInterval.map((s) => ({ at: s.at, v: s.wrote ? w[1] : w[0] })),
    ...owLines.map((t) => ({ at: t, v: w[2] })),
    ...diffAt.map((d) => ({ at: d.at, v: (d.n / 1000) * w[3] })),
  ].sort((a, b) => a.at - b.at);
  const simulate = (scale: number) => {
    let score = 0; let lastSleep = 0; const per: Record<string, number> = {};
    for (const e of events) {
      score += e.v * scale;
      if (score >= 100 && e.at - lastSleep >= 2 * 3600_000) { per[new Date(e.at).toISOString().slice(0, 10)] = (per[new Date(e.at).toISOString().slice(0, 10)] ?? 0) + 1; score = 0; lastSleep = e.at; }
    }
    return per;
  };
  const todayPerDay = Object.fromEntries(table.map((r) => [r.day, r.sleeps]));
  let scale = 1; let sim = simulate(scale);
  const over = (s: Record<string, number>) => table.some((r) => (s[r.day] ?? 0) > r.sleeps) || Object.values(s).reduce((a, x) => a + x, 0) > table.reduce((a, r) => a + r.sleeps, 0);
  while (over(sim) && scale > 0.2) { scale = Math.round((scale - 0.05) * 100) / 100; sim = simulate(scale); }
  const weights = Object.fromEntries(names.map((n, i) => [n, Math.round(w[i] * scale * 100) / 100]));
  return { brain, days, table: table.map((r) => ({ ...r, debtAtSleeps: r.debtAtSleeps })), fit: { intervals: X.length, fitted, scaleApplied: scale }, weights, replay: { todaySleepsPerDay: todayPerDay, newSleepsPerDay: Object.fromEntries(table.map((r) => [r.day, sim[r.day] ?? 0])), todayTotal: table.reduce((a, r) => a + r.sleeps, 0), newTotal: Object.values(sim).reduce((a, x) => a + x, 0) } };
}

export async function control(): Promise<void> {
  const out: any = { at: new Date().toISOString(), sleepCost: {}, taskLines: {} };
  for (const b of brainKeys()) { out.sleepCost[b] = sleepCost(b); out.taskLines[b] = taskLines(b); }
  const d = d8(brainKeys()[0]);
  out.d8 = d;
  writeJson(join(STORE, 'results', 'control.json'), out);
  writeJson(join(BENCH, 'd8-weights.json'), {
    about: 'D8 sleep score weights, tuned on the last 14 real days of this brain (bench control). Score = sum of weight x signal since the synced review mark; trigger 100. Fit: per interval between two real sleeps, today\'s debt at the next sleep x 100/60 against that interval\'s signals (non-negative least squares), then scaled down until a replay of the 14 days gives no day more sleeps than today (2 h cooldown as today). dueCheck is a fixed policy weight (not in the history). Every signal excludes what the synced review mark already covers (C4).',
    trigger: 100,
    weights: { ...d.weights, dueCheck: 25 },
    units: { sessionNoWrite: 'per session on this Mac with no live write or handoff since the mark', sessionWithWrite: 'per session that did write (discounted)', ownerWordsLine: 'per unprocessed owner-words line', brainDiffKLines: 'per 1,000 brain-diff lines not in the reviewed commit tree', dueCheck: 'per due checklist item' },
    fit: d.fit, replay: d.replay,
  });
  console.log(JSON.stringify({ sleepCostMedian: Object.fromEntries(brainKeys().map((k) => [k, out.sleepCost[k].median])), taskLines: Object.fromEntries(brainKeys().map((k) => [k, out.taskLines[k].perSleep])), d8: { weights: d.weights, replay: { today: d.replay.todayTotal, new: d.replay.newTotal } } }, null, 1));
}
