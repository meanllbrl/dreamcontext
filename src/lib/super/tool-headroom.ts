/**
 * WHICH ACCOUNTS OF A TOOL HAVE ROOM FOR A CHILD NOW (plan model-bilgisi D5, C3).
 *
 * Headroom is per account, never per tool: one Codex account may offer only `gpt-6-luna` while
 * another offers every model, so a cell is a candidate only through an account that offers it and
 * has room. Local files only (the usage readings, the account registers, the model catalog), never
 * a probe: this runs on a delegate's path. An unreadable reading is room (fail open toward the
 * work). Threshold: Claude's agent threshold; Codex its own rule (reads through to Claude's until
 * the owner pins one); Antigravity has none of its own, so it reads Claude's. 100 = always room.
 * Never throws.
 */
import { homedir } from 'node:os';
import { codexRules } from '../account-rules.js';
import { readToolRejections } from '../account-switch.js';
import { agentThresholdFor } from '../claude-accounts.js';
import { provenPastThreshold } from '../claude-account-switch.js';
import { claudeAccountsWithRoom } from '../automations/account.js';
import { codexLimitsFor, listCodexAccounts, readCodexUsage } from '../codex-accounts.js';
import { instanceLimitsFor, listInstanceAccounts, readInstanceUsage } from '../instance-accounts.js';
import { modelsFor, type CatalogTool } from '../model-catalog.js';
import { listTools } from '../t3-bridge/registry.js';

export interface AccountRoom {
  /** The account id the catalog and `--account` use ('default' = Claude with no register). */
  id: string;
  /** The model ids its catalog entry offers (Claude: current models only, no legacy ids). */
  offered: string[];
}

/** The tool's agent threshold, in percent. */
export function thresholdOf(tool: CatalogTool, home: string = homedir()): number {
  try { return tool === 'codex' ? codexRules(home).agentThreshold : agentThresholdFor(home); } catch { return 100; }
}

function offeredBy(tool: CatalogTool, id: string, home: string): string[] {
  try {
    const e = modelsFor(tool, id === 'default' ? null : id, home);
    return e.models.filter((m) => !m.legacy).map((m) => m.id);
  } catch { return []; }
}

/** The signed-in accounts of `tool` a child may start on now, each with the ids it offers. */
export function accountsWithRoom(tool: CatalogTool, home: string = homedir(), now: number = Date.now()): AccountRoom[] {
  try {
    const threshold = thresholdOf(tool, home);
    if (tool === 'claude') {
      return claudeAccountsWithRoom({ home, now, threshold }).map((id) => ({ id: id ?? 'default', offered: offeredBy('claude', id ?? 'default', home) }));
    }
    const rejected = readToolRejections(tool, home, now);
    const accounts = tool === 'codex' ? listCodexAccounts(home) : listInstanceAccounts('antigravity', home);
    const out: AccountRoom[] = [];
    for (const a of accounts) {
      if (!a.signedIn) continue;
      const r = rejected[a.id];
      if (r && r.until > now) continue;
      if (threshold < 100) {
        let reading;
        try { reading = tool === 'codex' ? codexLimitsFor(readCodexUsage(a.id, home)) : instanceLimitsFor(readInstanceUsage('antigravity', a.id, home)); } catch { reading = null; }
        if (reading && provenPastThreshold(reading, threshold, now)) continue;
      }
      out.push({ id: a.id, offered: offeredBy(tool, a.id, home) });
    }
    return out;
  } catch { return []; }
}

/** "Claude near its limit": no Claude account has room for a child. */
export function claudeNearLimit(home: string = homedir(), now: number = Date.now()): boolean {
  if (thresholdOf('claude', home) >= 100) return false;
  return accountsWithRoom('claude', home, now).length === 0;
}

/** The tools other than Claude that can start a child now (read only when a reroute is weighed). */
export function readyOtherTools(): ('codex' | 'antigravity')[] {
  try { return listTools().filter((t) => t.ready && t.tool !== 'claude').map((t) => t.tool as 'codex' | 'antigravity'); } catch { return []; }
}
