#!/usr/bin/env node
/**
 * Run eval/skill-audit/run.mjs over (case, arm) pairs, N at a time, old and new of a case side by side.
 *   node eval/skill-audit/pool.mjs [--jobs 6] [--cases a,b] [--rep N] [--arms old,new]
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const jobs = Number(opt('--jobs', '6'));
const rep = opt('--rep', '1');
const arms = opt('--arms', 'old,new').split(',');
const pick = opt('--cases', null)?.split(',');
const ids = JSON.parse(readFileSync(join(HERE, 'cases.json'), 'utf8')).map((c) => c.id).filter((id) => !pick || pick.includes(id));
const queue = ids.flatMap((id) => arms.map((arm) => ({ id, arm })));
let running = 0;
function next() {
  while (running < jobs && queue.length) {
    const { id, arm } = queue.shift();
    running++;
    const p = spawn(process.execPath, [join(HERE, 'run.mjs'), arm, '--cases', id, '--rep', rep], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', () => { running--; process.stdout.write(out.trim().split('\n').pop() + '\n'); next(); });
  }
}
next();
