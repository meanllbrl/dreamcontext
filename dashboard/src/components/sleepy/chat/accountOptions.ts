/**
 * Accounts as the composer's account chip lists them: the default tool's (Claude) and any other
 * tool's (Codex, Gemini), from their routes' wire rows. One mapping, read by the chat's own chip
 * and by the model picker's rail tab of another tool, so both name an account the same way.
 *
 * `sessionPercent` comes off each account's OWN cached reading, which is what makes a non-active
 * account's usage visible without switching to it. Nothing cached carries `null`, drawn as "—" and
 * never as 0%: 0% would read as "plenty left" about a number we do not have.
 */
import type { ClaudeAccountWire, ToolAccountWire } from '../../../hooks/useAgentCapabilities';
import { accountChipName, accountChipOrg } from '../../../lib/optionalTools';
import type { AccountOption } from './ComposerMenus';

export function claudeAccountOptions(accounts: readonly ClaudeAccountWire[] | undefined): AccountOption[] {
  return (accounts ?? []).map((a) => ({
    id: a.id,
    email: a.email,
    organizationName: a.organizationName,
    preferred: a.preferred,
    state: a.state,
    ...(a.signedInAs ? { signedInAs: a.signedInAs } : {}),
    sessionPercent: a.limits.find((l) => l.key === 'session')?.percent ?? null,
    ...(a.noSessionWindow
      ? { noSessionWindow: true, weeklyPercent: a.limits.find((l) => l.key === 'weekly')?.percent ?? null }
      : {}),
  }));
}

export function toolAccountOptions(tool: string | null | undefined, accounts: readonly ToolAccountWire[] | undefined, t: (key: string) => string): AccountOption[] {
  return (accounts ?? []).map((a) => ({
    id: a.id,
    email: accountChipName(tool, a, t, '~/.codex'),
    organizationName: accountChipOrg(tool, a),
    preferred: a.preferred,
    state: a.state,
    sessionPercent: a.limits.find((l) => l.key === 'session')?.percent ?? null,
  }));
}
