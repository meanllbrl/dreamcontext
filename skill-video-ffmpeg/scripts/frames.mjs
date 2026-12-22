#!/usr/bin/env node
// Pulls images out of a video.
//   node frames.mjs <video> --sheet [--step 2] [--cols 8]               contact sheet: one frame every N s, one PNG (quick visual check)
//   node frames.mjs <video> --at 0.5,3,12 [--out folder]                full-resolution JPEGs at given seconds
//   node frames.mjs <video> --cover                                     most representative frame as a thumbnail
//   node frames.mjs <video> --gif [--start 0 --duration 4 --width 540 --fps 12]   palette-optimized, sharp GIF
import {mkdirSync} from 'node:fs';
import {basename, dirname, extname, join} from 'node:path';
import {args, need, probe, run, outPath} from './_ff.mjs';

need();
const a = args();
const inp = a._[0];
if (!inp) { console.error('Usage: node frames.mjs <video> --sheet | --at 1,2 | --cover | --gif'); process.exit(1); }
const base = basename(inp, extname(inp));
const dir = dirname(outPath(inp, 'x'));
mkdirSync(dir, {recursive: true});
if (a.sheet) {
	const step = Number(a.step ?? 2), cols = Number(a.cols ?? 8);
	const n = Math.ceil(Number(probe(inp).format.duration) / step);
	const rows = Math.ceil(n / cols);
	const out = a.out ?? join(dir, `${base}-sheet.png`);
	run(['-y', '-i', inp, '-vf', `fps=1/${step},scale=240:-1,tile=${cols}x${rows}:padding=6:margin=6:color=white`, '-frames:v', '1', out], out);
	console.log(`  ${n} frames · left to right, every ${step} s`);
} else if (a.at) {
	const outDir = a.out ?? join(dir, `${base}-frames`);
	mkdirSync(outDir, {recursive: true});
	for (const t of String(a.at).split(',')) {
		const out = join(outDir, `${String(t).replace('.', '_')}s.jpg`);
		run(['-y', '-ss', t, '-i', inp, '-frames:v', '1', '-q:v', '2', out], out);
	}
} else if (a.cover) {
	const out = a.out ?? join(dir, `${base}-cover.jpg`);
	// thumbnail picks the most representative frame per 100-frame batch; skips black/transition frames.
	run(['-y', '-i', inp, '-vf', 'thumbnail=100', '-frames:v', '1', '-q:v', '2', out], out);
} else if (a.gif) {
	const width = a.width ?? 540, fps = a.fps ?? 12;
	const out = a.out ?? join(dir, `${base}.gif`);
	// Generate + apply a palette in one pass: far cleaner than the default 256-color palette.
	run(['-y', ...(a.start ? ['-ss', String(a.start)] : []), '-t', String(a.duration ?? 4), '-i', inp, '-filter_complex', `fps=${fps},scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a`, out], out);
} else {
	console.error('Pick a mode: --sheet | --at | --cover | --gif'); process.exit(1);
}
