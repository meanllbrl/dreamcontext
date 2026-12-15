/**
 * Writes one real Threads post for scripts/verify/phone-widgets.mjs through THE posts writer
 * (`appendPostEntry`), then prints its run id. Run with HOME set to the scratch home:
 *   npx tsx scripts/verify/phone-widgets-threads-seed.ts <contextRoot> <author> '<json input>' <minutesAgo>
 */
import { appendPostEntry } from '../../src/lib/automations/threads.js';

const [root, author, json, minAgo] = process.argv.slice(2);
const input = JSON.parse(json) as Record<string, unknown>;
const entry = appendPostEntry(root, author, {
  ...(input as object),
  now: new Date(Date.now() - Number(minAgo || 0) * 60_000),
  home: process.env.HOME,
} as Parameters<typeof appendPostEntry>[2]);
process.stdout.write(`${entry.runId}\n`);
