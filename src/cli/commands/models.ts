/**
 * `dreamcontext models` (D13): the models each tool offers each signed-in account, as the tool
 * itself named them (`model-catalog.ts`), with where the list came from, when, and the last error
 * code. The pickers, the Super's `## Tools on this Mac` block and every model check read the same
 * catalog, so this is what they all see.
 *
 *   dreamcontext models [--tool claude|codex|antigravity] [--account <id>] [--json] [--refresh]
 *
 * Without `--refresh` it only reads: no probe starts, so the command leaves no process behind.
 * `--refresh` asks every chosen account now (Claude and Codex answer in about 2 s, Antigravity
 * starts its runtime) and waits for each answer or its timeout.
 */
import type { Command } from 'commander';
import {
  allEntries, asCatalogTool, catalogAccounts, CATALOG_TOOLS, isCatalogAccount, modelsFor, refreshAll,
  type CatalogEntry, type CatalogTool,
} from '../../lib/model-catalog.js';

interface ModelsOpts { tool?: string; account?: string; json?: boolean; refresh?: boolean }

/** The entries the options name, in tool then account order. Exported for the test. */
export function selectedEntries(tools: readonly CatalogTool[], account: string | undefined): CatalogEntry[] {
  const out: CatalogEntry[] = [];
  for (const tool of tools) {
    if (account) {
      if (isCatalogAccount(tool, account)) out.push(modelsFor(tool, account));
      continue;
    }
    out.push(...allEntries(tool));
  }
  return out;
}

const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** One account's block as the terminal prints it. Exported for the test. */
export function renderEntry(e: CatalogEntry): string {
  const when = e.source === 'tool' && e.checkedAt
    ? `from ${e.tool}, ${hhmm(e.checkedAt)}`
    : e.source === 'tool-cache' ? `offline list (the tool's own cache${e.checkedAt ? `, ${hhmm(e.checkedAt)}` : ''})` : 'offline list (this build)';
  const err = e.lastError ? ` · last try: ${e.lastError}${e.lastErrorAt ? ` at ${hhmm(e.lastErrorAt)}` : ''}` : '';
  const sub = e.subscription ? ` · ${e.subscription}` : '';
  const head = `${e.tool} · ${e.accountId} · ${when}${sub}${err}`;
  const rows = e.models.map((m) => {
    const marks = [m.isDefault ? 'default' : '', m.legacy ? 'legacy' : '', m.resolvedId ? `= ${m.resolvedId}` : ''].filter(Boolean).join(', ');
    const efforts = m.efforts.length ? ` [${m.efforts.join('|')}]` : '';
    return `  ${m.id}  ${m.label}${efforts}${marks ? `  (${marks})` : ''}`;
  });
  return [head, ...rows].join('\n');
}

export function registerModelsCommand(program: Command): void {
  program
    .command('models')
    .description('The models each tool offers each signed-in account, as the tool itself lists them')
    .option('--tool <tool>', 'claude, codex or antigravity (default: all three)')
    .option('--account <id>', "one account's list (an id from Settings > Models)")
    .option('--json', 'machine-readable output')
    .option('--refresh', 'ask the tools now and wait for their answers')
    .action(async (opts: ModelsOpts) => {
      let tools: CatalogTool[] = [...CATALOG_TOOLS];
      if (opts.tool !== undefined) {
        const t = asCatalogTool(opts.tool);
        if (!t) { console.error('models: --tool is claude, codex or antigravity'); process.exitCode = 2; return; }
        tools = [t];
      }
      const account = opts.account?.trim() || undefined;
      if (account && !tools.some((t) => isCatalogAccount(t, account))) {
        const ids = tools.flatMap((t) => catalogAccounts(t).map((a) => `${t}:${a.id}`));
        console.error(`models: no account "${account}"${opts.tool ? ` for ${opts.tool}` : ''}. Accounts: ${ids.join(', ') || 'none'}`);
        process.exitCode = 2;
        return;
      }
      if (opts.refresh) await refreshAll(tools, account ? { account } : {});
      const entries = selectedEntries(tools, account);
      if (opts.json) {
        console.log(JSON.stringify({
          accounts: entries.map((e) => ({
            tool: e.tool, account: e.accountId, source: e.source,
            asOf: e.checkedAt === null ? null : new Date(e.checkedAt).toISOString(),
            toolVersion: e.toolVersion, subscription: e.subscription,
            lastError: e.lastError, lastErrorAt: e.lastErrorAt === null ? null : new Date(e.lastErrorAt).toISOString(),
            models: e.models,
          })),
        }, null, 2));
        return;
      }
      if (!entries.length) { console.log('No signed-in account for these tools.'); return; }
      console.log(entries.map(renderEntry).join('\n\n'));
    });
}
