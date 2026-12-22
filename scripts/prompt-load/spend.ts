/**
 * The one spend ledger of the talimat-yuku measurement (D10): every paid call of every runner
 * (events suite, owner-turn replay, position product arm) appends its cost here, outside $TMPDIR so
 * a cleaned temp folder never resets it. The hard cap is the owner's ($135); a runner also takes a
 * per-invocation cap (the priced trial runs under $5).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// 135 -> 165 (owner, 2026-12-19 card: "Sınırı ~30 $ artır, bitir, sonra kur").
export const SPEND_CAP_USD = 165;
export const SPEND_LEDGER = process.env.TALIMAT_YUKU_SPEND_LEDGER
  ?? join(homedir(), '.dreamcontext', 'eval-frozen', 'talimat-yuku', 'spend.jsonl');

export interface SpendRow { at: string; runner: string; run: string; scenario: string; usd: number }

export function spentUsd(file = SPEND_LEDGER): number {
  if (!existsSync(file)) return 0;
  let sum = 0;
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    try { sum += Number((JSON.parse(line) as SpendRow).usd) || 0; } catch { /* a torn line counts nothing */ }
  }
  return sum;
}

export function recordSpend(row: Omit<SpendRow, 'at'>, file = SPEND_LEDGER): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`);
}

/** Room left for this invocation: the smaller of the run cap and what the ledger cap leaves. */
export function roomUsd(runCap: number, file = SPEND_LEDGER): number {
  return Math.max(0, Math.min(runCap, SPEND_CAP_USD - spentUsd(file)));
}
