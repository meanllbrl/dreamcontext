#!/usr/bin/env node
// Produces every aspect-ratio variant from one master video and checks each one.
//   node variants.mjs <master.mp4> [--ratios 9:16,4:5,1:1] [--mode blur|crop|pad] [--target-mb 95]
// Outputs go to the out/ folder next to the master. The master is never touched.
import {execFileSync} from 'node:child_process';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {args, need, outPath} from './_ff.mjs';

need();
const a = args();
const inp = a._[0];
if (!inp) { console.error('Usage: node variants.mjs <master.mp4> [--ratios 9:16,4:5,1:1] [--mode blur] [--target-mb 95]'); process.exit(1); }
const here = dirname(fileURLToPath(import.meta.url));
const node = (script, argv) => execFileSync(process.execPath, [join(here, script), ...argv], {stdio: 'inherit'});
const mode = a.mode ?? 'blur';
const results = [];
for (const ratio of String(a.ratios ?? '9:16,4:5,1:1').split(',')) {
	console.log(`\n── ${ratio} ──`);
	let out = outPath(inp, `${ratio.replace(':', 'x')}-${mode}`, '.mp4');
	node('ratio.mjs', [inp, '--ratio', ratio, '--mode', mode, '--out', out]);
	if (a['target-mb']) {
		const small = outPath(inp, `${ratio.replace(':', 'x')}-${mode}-${a['target-mb']}mb`, '.mp4');
		node('compress.mjs', [out, '--target-mb', String(a['target-mb']), '--out', small]);
		out = small;
	}
	let ok = true;
	try { node('inspect.mjs', [out]); } catch { ok = false; }
	results.push([ratio, out, ok]);
}
console.log('\nSummary:');
for (const [ratio, out, ok] of results) console.log(`  ${ok ? '✓' : '✗'} ${ratio.padEnd(5)} ${out}`);
