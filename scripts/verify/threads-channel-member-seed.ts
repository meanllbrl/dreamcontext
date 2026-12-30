/**
 * The fixture of scripts/verify/threads-channel-member.mjs (invented members and posts):
 *   tsx threads-channel-member-seed.ts <proj>
 * Two AI Team members, a member's routine post in its own channel, and a channel whose member is gone.
 */
import { join } from 'node:path';
import { createAgent } from '../../src/lib/agents/store.js';
import { appendPostEntry } from '../../src/lib/automations/threads.js';
import { writeChannel } from '../../src/lib/threads/channels.js';

const brain = join(process.argv[2]!, '_dream_context');
for (const [slug, title] of [['trinity', 'Trinity · Phone app'], ['edna', 'Edna · Studio']] as const) {
  createAgent(brain, { slug, title, prompt: `You are ${title}.` }, { approve: { now: new Date() } });
}
writeChannel('create', { name: 'phone-app', purpose: 'Everything about the phone app', member: { project: 'proj', slug: 'trinity' } });
writeChannel('create', { name: 'studio', purpose: 'Pictures and videos' });
writeChannel('create', { name: 'old-part', purpose: 'A part nobody owns now', member: { project: 'proj', slug: 'gone' } });
appendPostEntry(brain, 'trinity', { title: 'Two things worth doing today', text: '1. The bar is slow to follow the finger.\n2. A tap on a notification opens the wrong chat.', channel: 'phone-app', now: new Date(Date.now() - 3 * 3600_000) });
process.stdout.write('{"ok":true}\n');
