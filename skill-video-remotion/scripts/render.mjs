#!/usr/bin/env node
// Render with the standard output settings. Run from the project folder:
//   node <skill>/scripts/render.mjs [--comp Ad] [--props content/content.json] [--out out/ad.mp4] [--still 90] [--concurrency 2]
// The CLI's JS entry point is run with node INSTEAD of npx: npx can swallow a crashed child and exit 0.
// Success is measured by the output file actually existing.
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, statSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const comp = arg('comp', 'Ad');
const props = resolve(arg('props', 'content/content.json'));
const still = arg('still', null);
const out = resolve(arg('out', still ? `out/${comp}-frame${still}.png` : `out/${comp}-${new Date().toISOString().slice(0, 16).replace(/[:T-]/g, '')}.mp4`));

const cli = resolve('node_modules/@remotion/cli/remotion-cli.js');
if (!existsSync(cli)) { console.error('✗ node_modules/@remotion/cli missing — are you in the project folder? npm install'); process.exit(1); }
if (!existsSync(props)) { console.error(`✗ props file missing: ${props}`); process.exit(1); }
mkdirSync(dirname(out), {recursive: true});

const common = [`--props=${props}`, '--log=info'];
const conc = arg('concurrency', null);
if (conc) common.push(`--concurrency=${conc}`);
if (process.env.REMOTION_BROWSER_EXECUTABLE) common.push(`--browser-executable=${process.env.REMOTION_BROWSER_EXECUTABLE}`);
const args = still
	? [cli, 'still', comp, out, `--frame=${still}`, ...common]
	: [cli, 'render', comp, out, '--codec=h264', '--crf=18', '--pixel-format=yuv420p', '--color-space=bt709', '--audio-codec=aac', '--audio-bitrate=192k', ...common];

const t0 = Date.now();
const r = spawnSync(process.execPath, args, {stdio: 'inherit'});
const produced = existsSync(out) && statSync(out).size > 0;
if (r.status !== 0 || !produced) {
	console.error(`\n✗ Render failed (status=${r.status}${r.error ? ` err=${r.error.code}` : ''}, output=${produced ? 'present' : 'MISSING'})`);
	process.exit(1);
}
console.log(`\n✓ ${out} (${(statSync(out).size / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
if (!still) console.log(`  Next: node ${join(dirname(process.argv[1]), 'check-output.mjs')} "${out}"`);
