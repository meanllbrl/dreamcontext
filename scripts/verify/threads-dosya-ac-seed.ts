/**
 * The fixture of scripts/verify/threads-dosya-ac.mjs: an hourly status post (invented), written by
 * `harbor`'s Super through the app's own post store, with its PDF (and a picture) inside
 * THAT project's brain. Prints ONE JSON line: the post's ref.
 *
 *   tsx threads-dosya-ac-seed.ts <harborProj> <pdfFile> <pngFile>
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { appendPostEntry } from '../../src/lib/automations/threads.js';
import { writeChannel } from '../../src/lib/threads/channels.js';
import { formatRef } from '../../src/lib/threads/ref.js';

const [proj, pdf, png] = process.argv.slice(2);
const brain = join(proj, '_dream_context');
const dir = join(brain, 'tmp', 'super', 'status');
mkdirSync(dir, { recursive: true });
copyFileSync(pdf, join(dir, 'status-1400.pdf'));
copyFileSync(png, join(dir, 'hourly-chart.png'));
writeChannel('create', { name: 'status', purpose: 'Hourly numbers' });
const e = appendPostEntry(brain, '_super', {
  title: '14:00 status report', postKind: 'report', channel: 'status',
  text: [
    '**Verdict: today is below the line.** Score 1.1 against a bar of 1.3.',
    '',
    '- **Volume:** twice yesterday at the same hour.',
    '- **Groups:** A 1.2 · B 1.0 · C 1.4.',
    '',
    'Report (2 pages): `_dream_context/tmp/super/status/status-1400.pdf`',
  ].join('\n'),
  files: ['_dream_context/tmp/super/status/status-1400.pdf', 'tmp/super/status/hourly-chart.png'],
  now: new Date(Date.now() - 10 * 60_000),
}) as unknown as { runId: string };
process.stdout.write(`${JSON.stringify({ ref: formatRef('harbor', '_super', e.runId) })}\n`);
