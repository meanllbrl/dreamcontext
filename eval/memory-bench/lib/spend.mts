// The spend cap (plan hafiza-olcum-araclarla D19): every bench command takes `--max-usd` and reads spend.jsonl live;
// a phase that would start past its cap (or past the night cap) is skipped and printed "skipped: cap", never run.
// A usage-limit or rate-limit answer stops the run at once (UsageLimit), never a retry loop.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STORE, SCRATCH } from './core.mts';

/** The in-hook model call's price when only its count is known (the product's Haiku judge; K row target). */
export const HOOK_CALL_USD = 0.003;

export class UsageLimit extends Error {}
export const LIMIT_RE = /usage limit|rate limit|rate_limit|Not logged in|credit balance|overloaded_error|429/i;
export function checkLimit(text: string): void { if (LIMIT_RE.test(text)) throw new UsageLimit(`model unavailable: ${text.slice(0, 200)}`); }
/** A session's limit check: stderr always; the answer only when the session errored or came back empty (a good
 *  answer may well mention a rate limit or an API: a project's own memory talks about them). */
export function checkLimitOf(o: { text: string; err?: string; isError: boolean }): void {
  if (o.err) checkLimit(o.err);
  if (o.isError) checkLimit(o.text);
}

/** USD logged in spend.jsonl since `sinceIso` (bench calls; T sessions; sleeps). */
export function spentSince(sinceIso: string, file = join(STORE, 'spend.jsonl')): number {
  if (!existsSync(file)) return 0;
  let t = 0;
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const j = JSON.parse(l); if (String(j.at) >= sinceIso) t += Number(j.usd ?? 0); } catch { /* skip */ }
  }
  return Math.round(t * 1000) / 1000;
}

/** In-hook model calls since `sinceIso` from the guard shim's call log (calls without a bench tag), priced at HOOK_CALL_USD. */
export function hookCallsSince(sinceIso: string, file = callLogPath()): { n: number; usd: number; ms: number[] } {
  const out = { n: 0, usd: 0, ms: [] as number[] };
  if (!existsSync(file)) return out;
  const since = Date.parse(sinceIso);
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const j = JSON.parse(l); if (j.tag || Number(j.end) < since) continue; out.n++; out.ms.push(Number(j.ms)); } catch { /* skip */ }
  }
  out.usd = Math.round(out.n * HOOK_CALL_USD * 1000) / 1000;
  return out;
}
export const callLogPath = (): string => process.env.MEMORY_BENCH_CALL_LOG ?? join(STORE, 'model-calls.jsonl');

/** The night's start (written once by the first command of a night run). No night cap unless MEMORY_BENCH_NIGHT_CAP is set
 *  (owner, 16 Dec: no spend cap stops the job); a command's own --max-usd only stops a runaway. */
export function nightStart(): string | null { const f = join(SCRATCH, 'night-start'); return existsSync(f) ? readFileSync(f, 'utf8').trim() : null; }
export const NIGHT_CAP = (): number => (process.env.MEMORY_BENCH_NIGHT_CAP ? Number(process.env.MEMORY_BENCH_NIGHT_CAP) : Infinity);

/** The night's total so far: bench spend + in-hook calls (priced). */
export function nightTotal(): number | null {
  const s = nightStart(); if (!s) return null;
  return Math.round((spentSince(s) + hookCallsSince(s).usd) * 100) / 100;
}

/** A command's budget: `ok(next)` says whether a phase that may cost `next` more can start. */
export function budget(name: string, maxUsd: number) {
  const t0 = new Date().toISOString();
  const used = () => spentSince(t0) + hookCallsSince(t0).usd;
  return {
    t0, used,
    ok(next: number, phase: string): boolean {
      const u = used(); const night = nightTotal();
      if (u + next > maxUsd) { console.log(`skipped: cap (${name}/${phase}: used $${u.toFixed(2)} + next ~$${next.toFixed(2)} > $${maxUsd})`); return false; }
      if (night !== null && night + next > NIGHT_CAP()) { console.log(`skipped: cap (night: $${night.toFixed(2)} + next ~$${next.toFixed(2)} > $${NIGHT_CAP()})`); return false; }
      return true;
    },
  };
}
