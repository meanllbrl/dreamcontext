/**
 * The fixture of scripts/verify/threads-going.mjs (an invented member and post):
 *   tsx threads-going-seed.ts <proj>
 * One AI Team member, its post in a channel of no one with a picture under it.
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgent } from '../../src/lib/agents/store.js';
import { appendPostEntry } from '../../src/lib/automations/threads.js';
import { writeChannel } from '../../src/lib/threads/channels.js';

const brain = join(process.argv[2]!, '_dream_context');
createAgent(brain, { slug: 'trinity', title: 'Trinity · Phone app', prompt: 'You are Trinity.' }, { approve: { now: new Date() } });
writeChannel('create', { name: 'phone-app', purpose: 'Everything about the phone app' });
const out = join(brain, 'automations', 'output', 'trinity');
mkdirSync(out, { recursive: true });
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dashboard', 'public', 'logo.png'), join(out, 'chart.png'));
appendPostEntry(brain, 'trinity', {
  title: 'Two things worth doing today', text: '1. The bar is slow to follow the finger.\n2. A tap on a notification opens the wrong chat.',
  files: ['_dream_context/automations/output/trinity/chart.png'], channel: 'phone-app', now: new Date(Date.now() - 3 * 3600_000),
});
process.stdout.write('{"ok":true}\n');
