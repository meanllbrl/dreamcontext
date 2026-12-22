/**
 * `dreamcontext openrouter` (plan openrouter-modeller D12): the agent's way to the same OpenRouter
 * models the picker connects. Same leaf as the routes (`lib/openrouter/catalog.ts`); the key is
 * never printed, only whether there is one.
 *
 *   dreamcontext openrouter list [query] [--json]      OpenRouter's models, searched ("deepseek1214")
 *   dreamcontext openrouter connect <id|query>          connects when the query names one base model
 *   dreamcontext openrouter disconnect <id>
 */
import type { Command } from 'commander';
import {
  connectModel, connectedModels, disconnectModel, openRouterCatalog, resolveQuery, searchModels, type OpenRouterModel,
} from '../../lib/openrouter/catalog.js';
import { openRouterKey } from '../../lib/openrouter/key.js';
import { isOpenRouterId } from '../../lib/model-id.js';

const price = (n: number | null): string => (n === null ? '?' : `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`);
const ctx = (n: number | null): string => (n === null ? '?' : n >= 1_000_000 ? `${Math.round(n / 104857.6) / 10}M` : `${Math.round(n / 1000)}k`);
const day = (s: number | null): string => (s === null ? '?' : new Date(s * 1000).toISOString().slice(0, 10));

/** One model as the terminal prints it. Exported for the test. */
export function renderModel(m: OpenRouterModel, connected: boolean): string {
  return `${connected ? '●' : ' '} ${m.id}  ${m.name}  ${day(m.created)}  ctx ${ctx(m.contextLength)}  ${price(m.priceIn)}/${price(m.priceOut)} per 1M${m.tools ? '' : '  (no tools: cannot run an agent)'}`;
}

export function registerOpenrouterCommand(program: Command): void {
  const cmd = program
    .command('openrouter')
    .description('OpenRouter models: search, connect and disconnect the models the picker runs (on your OpenRouter key)');

  cmd.command('list [query...]')
    .description('OpenRouter\'s models, newest first; a query matches every word and number in it ("deepseek1214")')
    .option('--json', 'machine-readable output')
    .action(async (query: string[] | undefined, o: { json?: boolean }) => {
      const q = (query ?? []).join(' ');
      const cat = await openRouterCatalog();
      const connected = new Set(connectedModels().map((m) => m.id));
      const rows = searchModels(cat.models, q);
      if (o.json) {
        console.log(JSON.stringify({ models: rows.map((m) => ({ ...m, connected: connected.has(m.id) })), fetchedAt: cat.fetchedAt, stale: cat.stale, key: !!openRouterKey() }, null, 2));
        return;
      }
      if (!cat.models.length) { console.error('OpenRouter\'s model list could not be read. Try again in a minute.'); process.exitCode = 1; return; }
      if (!rows.length) { console.log(`No OpenRouter model matches "${q}".`); return; }
      for (const m of rows.slice(0, 30)) console.log(renderModel(m, connected.has(m.id)));
      if (rows.length > 30) console.log(`… ${rows.length - 30} more; narrow the query.`);
      if (cat.stale) console.log(`(OpenRouter did not answer; this list is from ${cat.fetchedAt ?? 'an earlier read'}.)`);
      if (!openRouterKey()) console.log('No OpenRouter key on this Mac yet: add it in Settings › Voice.');
    });

  cmd.command('connect <query...>')
    .description('Connect a model so the picker and agents can run it')
    .action(async (query: string[]) => {
      const q = query.join(' ').trim();
      let id = q;
      if (!isOpenRouterId(q)) {
        const cat = await openRouterCatalog();
        const r = resolveQuery(cat.models, q);
        if (!r.one) {
          if (!r.candidates.length) console.error(`No OpenRouter model matches "${q}".`);
          else {
            console.error(`"${q}" names more than one model; connect one by its id:`);
            for (const m of r.candidates.slice(0, 15)) console.error(`  ${renderModel(m, false)}`);
          }
          process.exitCode = 2;
          return;
        }
        id = r.one.id;
      }
      const res = await connectModel(id);
      if (!res.ok) { console.error(res.message); process.exitCode = 1; return; }
      console.log(`${res.already ? 'Already connected' : 'Connected'}: ${res.model.name} (${res.model.id}).`);
      if (!openRouterKey()) console.log('Add your OpenRouter key in Settings › Voice to run it.');
    });

  cmd.command('disconnect <id>')
    .description('Disconnect a model (a chat already running on it keeps going)')
    .action((id: string) => {
      if (!disconnectModel(id.trim())) { console.error(`${id} is not connected.`); process.exitCode = 1; return; }
      console.log(`Disconnected ${id}.`);
    });
}
