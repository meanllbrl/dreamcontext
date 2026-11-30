/**
 * Whose limit rule a chat's tool follows (end review r1, class tool-rule-owner-mismatch): the
 * dashboard reads and writes the SAME rule the server applies to that tool.
 *
 * Server truth (src/server/routes/agent-chat.ts `rulesOfTool` / `toolAutoSwitch`): a tool with its
 * own entry in `GET /api/agent/accounts/rules` follows that entry (Codex today); every other tool
 * follows the default tool's switch (Claude's `/api/agent/accounts/auto-switch`), and so does
 * Gemini until the rules file gains an entry for it. `POST /api/agent/accounts/rules` accepts only
 * a tool that has an entry, so a write goes to the owner of the rule, never to the chat's tool id.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { useClaudeAccounts, useToolAccounts } from '../hooks/useAgentCapabilities';
import { isDefaultTool, sameTool, type RuntimeTool } from './runtimeTools';

/** `GET /api/agent/accounts/rules`: each tool's own rules, keyed by its id. */
export type RulesResponse = Record<string, { autoSwitch?: boolean } | undefined>;
export const RULES_KEY = ['agent-account-rules'] as const;
const DEFAULT_ACCOUNTS_KEY = ['agent-claude-accounts'] as const;

/**
 * - `default`: the default tool's own switch and accounts.
 * - `own`: the tool's own entry, under `key` (the id the rules file holds).
 * - `unknown`: a tool other than the default while the rules have not arrived: no control is drawn,
 *   so a click can never flip the wrong rule.
 */
export type RuleOwner = { kind: 'default' } | { kind: 'own'; key: string } | { kind: 'unknown' };

/** Whose limit rule `tool` follows, given the rules response (undefined = not read yet). */
export function ruleOwner(tool: string | null | undefined, rules: RulesResponse | undefined, tools?: readonly RuntimeTool[]): RuleOwner {
  if (isDefaultTool(tool, tools)) return { kind: 'default' };
  if (!rules) return { kind: 'unknown' };
  const id = tool as string;
  if (rules[id]) return { kind: 'own', key: id };
  // An entry under another id of the same tool (`gemini` for a chat holding `antigravity`).
  const key = Object.keys(rules).find((k) => !!rules[k] && !isDefaultTool(k, tools) && sameTool(k, id, tools));
  return key ? { kind: 'own', key } : { kind: 'default' };
}

/** The request that sets the owner's auto-switch, and the cache it refreshes. */
export function ruleWrite(owner: RuleOwner, enabled: boolean): { path: string; body: Record<string, unknown>; refresh: readonly string[] } | null {
  if (owner.kind === 'unknown') return null;
  if (owner.kind === 'own') return { path: '/agent/accounts/rules', body: { tool: owner.key, patch: { autoSwitch: enabled } }, refresh: RULES_KEY };
  return { path: '/agent/accounts/auto-switch', body: { enabled }, refresh: DEFAULT_ACCOUNTS_KEY };
}

export interface ToolRule {
  owner: RuleOwner;
  /** The owner's auto-switch, or undefined while it is unknown. */
  on: boolean | undefined;
  /** How many accounts the owner's rule can move between. */
  count: number;
  /** Sets the owner's auto-switch; resolves false (and sets `error`) when the server refused. */
  set: (enabled: boolean) => Promise<boolean>;
  busy: boolean;
  /** The last failed write's reason, shown on the card or the toggle; '' when none. */
  error: string;
}

/**
 * The one hook every limit-rule control uses (the limit card, the picker toggle). `enabled` = the
 * control is on screen (the picker mounts its part only while open).
 */
export function useToolRule(tool: string | null | undefined, enabled = true): ToolRule {
  const api = useApi();
  const qc = useQueryClient();
  const other = !isDefaultTool(tool);
  const rules = useQuery({
    queryKey: RULES_KEY,
    queryFn: () => api.get<RulesResponse>('/agent/accounts/rules'),
    enabled: enabled && other,
  });
  const owner = ruleOwner(tool, other ? rules.data : undefined);
  const ownAccounts = useToolAccounts(owner.kind === 'own' ? owner.key : '', enabled && owner.kind === 'own').data?.accounts ?? [];
  const defaults = useClaudeAccounts(enabled && owner.kind === 'default').data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const on = owner.kind === 'own' ? rules.data?.[owner.key]?.autoSwitch === true
    : owner.kind === 'default' ? (defaults ? defaults.autoSwitch === true : undefined)
      : undefined;
  const count = owner.kind === 'own' ? ownAccounts.length : owner.kind === 'default' ? (defaults?.accounts?.length ?? 0) : 0;
  const set = async (next: boolean): Promise<boolean> => {
    const w = ruleWrite(owner, next);
    if (!w) return false;
    setBusy(true);
    setError('');
    try {
      await api.post(w.path, w.body);
      return true;
    } catch (e) {
      setError((e as Error)?.message || 'Could not change auto-switch.');
      return false;
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: [...w.refresh] });
    }
  };
  return { owner, on, count, set, busy, error };
}
