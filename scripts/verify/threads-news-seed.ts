/**
 * The fixture of scripts/verify/threads-news.mjs (invented members and posts):
 *   tsx threads-news-seed.ts <proj> [post]
 * Two members and three channels nobody was SET as the owner of (the owner's own setup of 26 Dec).
 * With `post`: each member's routine posts its plan in its channel, as `automations post` writes it.
 */
import { join } from 'node:path';
import { createAgent } from '../../src/lib/agents/store.js';
import { appendThreadEntry } from '../../src/lib/automations/threads.js';
import { writeChannel } from '../../src/lib/threads/channels.js';

const brain = join(process.argv[2]!, '_dream_context');
if (process.argv[3] === 'post') {
  const at = (min: number) => new Date(Date.now() - min * 60_000);
  for (const [slug, channel, title, text, min] of [
    ['juno', 'garden', 'The gate opens too slowly: my plan', 'It takes 4 seconds. I would start with the hinge.', 40],
    ['otto', 'kitchen', 'Half the recipes have no photo', 'I would add them in two days, the ten most read ones first.', 25],
  ] as const) {
    appendThreadEntry(brain, slug, { runId: at(min + 5).toISOString(), now: at(min), kind: 'agent', via: 'cli', title, text, postKind: 'report', channel });
  }
} else {
  for (const [slug, title] of [['juno', 'Juno'], ['otto', 'Otto']] as const) {
    createAgent(brain, { slug, title, prompt: `You are ${title}.` }, { approve: { now: new Date() } });
  }
  for (const [name, purpose] of [['Garden', 'Juno: the garden'], ['Kitchen', 'Otto: the kitchen'], ['Numbers', 'What we measure']] as const) {
    writeChannel('create', { name, purpose });
  }
}
process.stdout.write('{"ok":true}\n');
