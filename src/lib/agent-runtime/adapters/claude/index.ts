/**
 * The Claude adapter (plan gemini-esitlik D8): our own CLI spawn, unchanged in behaviour, every
 * capability `yes`. It is also the source of every surface's limits (C1 row 18,
 * `surfaceArgv`): the argv its launch sites build is what `core/surface-policy.ts` reads.
 */
import { homedir } from 'node:os';
import { listClaudeAccounts } from '../../../claude-accounts.js';
import { MODEL_FACTS } from '../../../model-facts.js';
import type { AccountInfo, AgentAdapter, CapabilitiesFile, ModelInfo, SurfacePolicy } from '../../contract.js';
import capabilitiesJson from './capabilities.json' with { type: 'json' };
import { claudeHistory } from './history.js';
import { classifyClaude } from './outcome.js';
import { runClaudeHeadless } from './spawn.js';
import { claudeSurfaceArgv } from './surface-argv.js';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** The Claude permission mode a policy reads as (Claude is native: its policy came from its own argv). */
export function claudeModeFor(policy: SurfacePolicy): { mode: string } {
  if (policy.write.scope === 'any' && policy.shell.base === 'all' && policy.unlisted === 'allow') return { mode: 'bypassPermissions' };
  if (policy.write.scope === 'roots' && policy.shell.base === 'reads') return { mode: 'auto' };
  if (policy.write.scope === 'roots') return { mode: 'acceptEdits' };
  // A headless `default` turns its `ask` into `deny`: the same reach as `dontAsk`.
  return { mode: policy.unlisted === 'deny' ? 'dontAsk' : 'default' };
}

export const claudeAdapter: AgentAdapter = {
  id: 'claude',
  label: 'Claude',
  vendor: 'Anthropic',
  storedIds: [],
  capabilities: capabilitiesJson as unknown as CapabilitiesFile,
  async accounts(): Promise<AccountInfo[]> {
    let list: ReturnType<typeof listClaudeAccounts> = [];
    try { list = listClaudeAccounts(homedir()); } catch { /* no register: the machine's own account */ }
    // No emails on the wire (C5): the id is the label. Signed-in state is not probed here.
    if (!list.length) return [{ id: 'default', label: 'Ana hesap', current: true, signedIn: true }];
    return list.map((a) => ({ id: a.id, label: a.configDir === null ? 'Ana hesap' : a.id, current: a.preferred, signedIn: true }));
  },
  async models(): Promise<ModelInfo[]> {
    return MODEL_FACTS.map((m) => ({ id: m.alias, label: m.label, family: m.family, efforts: EFFORTS.map((id) => ({ id })) }));
  },
  familyOrder: ['opus', 'sonnet', 'haiku', 'fable'],
  runHeadless: (req) => runClaudeHeadless(req),
  classify: (input) => classifyClaude(input),
  history: claudeHistory,
  permissions: { map: (policy) => claudeModeFor(policy) },
  text: (s) => s,
  surfaceArgv: (spec) => claudeSurfaceArgv(spec),
};
