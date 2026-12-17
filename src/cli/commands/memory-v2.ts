import type { Command } from 'commander';
import { ensureContextRoot } from '../../lib/context-path.js';
import { memoryVersion } from '../../lib/memory-version.js';

/**
 * `dreamcontext memory v2 status` (plan hafiza-v2-ayar C6): read-only. There is no CLI turn-on
 * (D11): the move runs only from Settings › Memory › Memory search.
 *
 * W1 stub (C9): registers the command and prints the version. Lane D prints the move's report.
 */
export function registerMemoryV2Command(memory: Command): void {
  const v2 = memory
    .command('v2')
    .description('The new memory (V2): see whether this project moved and what the move did');

  v2
    .command('status')
    .description("Show this project's memory version and the move's report (read-only)")
    .option('--json', 'Emit JSON')
    .action((opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const info = memoryVersion(root);
      if (opts.json) {
        console.log(JSON.stringify(info));
        return;
      }
      console.log(info.version === 2
        ? `Memory V2${info.since ? ` since ${info.since}` : ''}${info.by ? ` (by ${info.by})` : ''}.`
        : 'Memory V1. Move to V2 in Settings › Memory › Memory search.');
    });
}
