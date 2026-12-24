/**
 * The fixture of scripts/verify/threads-place.mjs (invented posts), through the app's own post store.
 *
 *   tsx threads-place-seed.ts <proj> <picture> <other>     two channels, long lists, a long thread, his message with a
 *     picture saved in <other>, the project that was on screen
 *   tsx threads-place-seed.ts <proj> --late <ref>  what arrives while he is away: three Priority posts (they count
 *     as unread) and an answer under <ref>
 *
 * Prints ONE JSON line: `{ref}`, the long thread's post.
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { appendPostEntry } from '../../src/lib/automations/threads.js';
import { writeChannel } from '../../src/lib/threads/channels.js';
import { formatRef } from '../../src/lib/threads/ref.js';

const [proj, second, lateRef] = process.argv.slice(2);
const brain = join(proj, '_dream_context');
const ago = (min: number) => new Date(Date.now() - min * 60_000);
const body = (n: number) => `Note ${n}: the numbers are on the board.\n\n- first point of note ${n}\n- second point\n- third point`;

if (second === '--late') {
  for (let i = 0; i < 3; i++) appendPostEntry(brain, '_super', { title: `Late report ${i + 1}`, text: body(100 + i), channel: 'design', priority: 'priority', now: ago(0) });
  appendPostEntry(brain, '_super', { text: 'Late answer.\n\n- one\n- two', replyTo: lateRef, now: ago(0) });
  process.stdout.write(`${JSON.stringify({ ref: lateRef })}\n`);
} else {
  writeChannel('create', { name: 'Design' });
  writeChannel('create', { name: 'Growth' });
  let ref = '';
  for (let i = 0; i < 16; i++) {
    const e = appendPostEntry(brain, '_super', { title: `Report ${i + 1}`, text: body(i + 1), channel: i % 5 === 4 ? 'growth' : 'design', now: ago(600 - i * 20) });
    if (i !== 12) continue;
    ref = formatRef('proj', '_super', e.runId);
    for (let r = 0; r < 14; r++) {
      appendPostEntry(brain, '_super', { text: `Answer ${r + 1}.\n\n- what changed\n- what is next\n- who has it`, replyTo: ref, now: ago(300 - r * 5) });
    }
  }
  const drops = join(lateRef, '_dream_context', 'tmp', 'agent-drops');
  mkdirSync(drops, { recursive: true });
  const pic = join(drops, '1798108156730-image.png');
  copyFileSync(second, pic);
  appendPostEntry(brain, '_owner', { role: 'user', title: '@SuperAgent-proj', text: `@SuperAgent-proj\n[Picture 1: ${pic}]\nlook at this`, channel: 'design', now: ago(30) });
  process.stdout.write(`${JSON.stringify({ ref })}\n`);
}
