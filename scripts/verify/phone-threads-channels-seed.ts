/**
 * The fixtures of scripts/verify/phone-threads-channels.mjs, written through the app's own stores
 * under the scratch HOME. Invented projects and agents only.
 *   vite-node phone-threads-channels-seed.ts posts <proj>...      26 agents, scheduled runs, a deleted agent
 *   vite-node phone-threads-channels-seed.ts channels <proj>...   3 channels and a few posts in them
 */
import { basename, join } from 'node:path';
import { createAgent } from '../../src/lib/agents/store.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { appendPostEntry, appendThreadEntry } from '../../src/lib/automations/threads.js';
import { writeChannel } from '../../src/lib/threads/channels.js';

const [verb, ...projects] = process.argv.slice(2);
const ago = (min: number): Date => new Date(Date.now() - min * 60_000);
const root = (p: string): string => join(p, '_dream_context');
const NAMES = ['Scout', 'Ledger', 'Mira', 'Atlas', 'Pip', 'Juno', 'Orla', 'Finch', 'Sable', 'Wren', 'Koda', 'Basil', 'Nova', 'Tully', 'Iris', 'Otto', 'Lark', 'Hazel', 'Rune', 'Sage', 'Bram', 'Cleo', 'Dune', 'Echo', 'Fern', 'Gale'];

if (verb === 'posts') {
  NAMES.forEach((title, i) => {
    const at = root(projects[i % projects.length]);
    const slug = title.toLowerCase();
    createAgent(at, { slug, title, prompt: `${title} reports.` });
    appendPostEntry(at, slug, { title: `${title}: the weekly report is ready`, text: 'Signups are up 6% and the paid share held. Two screens lose the most people; numbers are in the board.', now: ago(60 + i * 95) });
  });
  // The Super's scheduled jobs, titled as the owner's words were on the company Mac.
  projects.forEach((p, k) => {
    [['1000', true], ['1100', false], ['1200', true]].forEach(([hhmm, onSuper], i) => {
      const slug = `super-is-${hhmm}-${k}${i}abcd`;
      createAutomation(root(p), { slug, title: `Owner: 'every hour from 10 to 6 tell me' ${hhmm}`, days: 'daily', at: '10:00', prompt: 'x', ...(onSuper ? { target: 'super' as const } : {}) });
      appendThreadEntry(root(p), slug, { runId: ago(31 + k * 7 + i).toISOString(), kind: 'agent', text: 'Checked: nothing new since the last hour.', title: `Hourly check ${hhmm}`, via: 'cli', now: ago(30 + k * 7 + i) });
    });
  });
  appendPostEntry(root(projects[0]), 'retired-one', { title: 'An old report of a deleted agent', text: 'Kept.', now: ago(5000) });
} else if (verb === 'channels') {
  for (const [name, purpose] of [['growth', 'Funnels and prices'], ['design', 'Screens'], ['engineering', 'Releases']]) writeChannel('create', { name, purpose });
  appendPostEntry(root(projects[0]), 'scout', { title: 'Trial price test: 14 days in', text: 'Conversion held, revenue per visitor +11%.', channel: 'growth', priority: 'priority', now: ago(9) });
  appendPostEntry(root(projects[1]), 'ledger', { title: 'Raise the trial price in two markets?', text: 'Yes or no.', channel: 'growth', postKind: 'needs-yes', now: ago(8) });
  appendPostEntry(root(projects[2]), 'mira', { title: 'Three new home screens', text: 'In the board.', channel: 'design', now: ago(7) });
  appendPostEntry(root(projects[0]), '_super', { title: 'Release 0.9 is out', text: 'Offline sync and faster search.', channel: 'engineering', now: ago(6) });
} else throw new Error(`unknown verb ${String(verb)} for ${projects.map((p) => basename(p)).join()}`);
process.stdout.write('{"ok":true}\n');
