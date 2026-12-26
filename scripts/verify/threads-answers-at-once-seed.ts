/**
 * The fixture of scripts/verify/threads-answers-at-once.mjs (invented members and posts):
 *   tsx threads-answers-at-once-seed.ts <proj>
 * A member, and one post per width that a ROUTINE of its made, in no channel of the member's.
 */
import { join } from 'node:path';
import { createAgent } from '../../src/lib/agents/store.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { appendThreadEntry } from '../../src/lib/automations/threads.js';

const brain = join(process.argv[2]!, '_dream_context');
createAgent(brain, { slug: 'pilot', title: 'Pilot · Phone app', prompt: 'You keep the phone app.' }, { approve: { now: new Date() } });
createAutomation(brain, { slug: 'pilot-morning', title: 'Morning look', days: 'daily', at: '09:00', prompt: 'go', agent: 'pilot' });
for (const [i, w] of ['phone', 'desktop'].entries()) {
  const now = new Date(Date.now() - (3 + i) * 3600_000);
  appendThreadEntry(brain, 'pilot-morning', {
    runId: now.toISOString(), kind: 'agent', via: 'cli', now, title: `Two fixes for today (${w})`,
    text: '1. The bar is slow to follow the finger.\n2. A tap on a notification opens the wrong chat.\n\nSay the word and I start.',
  });
}
process.stdout.write('{"ok":true}\n');
