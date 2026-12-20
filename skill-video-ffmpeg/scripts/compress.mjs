#!/usr/bin/env node
// Re-encodes to the delivery standard (H.264 · yuv420p · bt709 · AAC · faststart · clean metadata).
//   node compress.mjs <input> [--out x.mp4]                    quality first (CRF 18)
//   node compress.mjs <input> --target-mb 95 [--out x.mp4]     size target (two-pass)
//   node compress.mjs <input> --preview                        fast, lower quality (macOS hardware) — NOT FINAL
import {mkdtempSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ENCODE, PREVIEW, args, need, probe, run, outPath, vmaf, vmafNote} from './_ff.mjs';

need();
const a = args();
const inp = a._[0];
if (!inp) { console.error('Usage: node compress.mjs <input> [--target-mb N] [--preview] [--out x.mp4]'); process.exit(1); }
const target = a['target-mb'];
const tag = a.preview ? 'preview' : target ? `${target}mb` : 'std';
const out = a.out ?? outPath(inp, tag, '.mp4');

if (a.preview) {
	run(['-y', '-i', inp, ...PREVIEW, out], out);
} else if (target) {
	const dur = Number(probe(inp).format.duration);
	const audioK = 128;
	// 96%: container (mp4) overhead. Video bitrate = total − audio.
	const totalK = (Number(target) * 8 * 1000 * 0.96) / dur;
	const videoK = Math.floor(totalK - audioK);
	if (videoK < 500) { console.error(`✗ ${target} MB is too small for ${dur.toFixed(0)} s: video would be ${videoK} kbps (min ~500)`); process.exit(1); }
	// Drop the CRF and the 192k audio bitrate from the standard; bitrate mode replaces them.
	const std = [];
	for (let i = 0; i < ENCODE.length; i++) {
		if ((ENCODE[i] === '-crf') || (ENCODE[i] === '-b:a')) { i++; continue; }
		std.push(ENCODE[i]);
	}
	const tmp = mkdtempSync(join(tmpdir(), 'ff2pass-'));
	const log = join(tmp, 'pass');
	const rate = ['-b:v', `${videoK}k`, '-maxrate', `${Math.round(videoK * 1.5)}k`, '-bufsize', `${videoK * 2}k`];
	console.log(`Two-pass · video ${videoK} kbps + audio ${audioK} kbps`);
	run(['-y', '-i', inp, ...std, ...rate, '-pass', '1', '-passlogfile', log, '-an', '-f', 'null', '/dev/null']);
	run(['-y', '-i', inp, ...std, ...rate, '-pass', '2', '-passlogfile', log, '-b:a', `${audioK}k`, out], out);
	rmSync(tmp, {recursive: true, force: true});
	const mb = statSync(out).size / 1e6;
	console.log(mb <= Number(target) ? `✓ under target (${mb.toFixed(1)} / ${target} MB)` : `⚠ ${(mb - target).toFixed(1)} MB over target — lower the target slightly and rerun`);
	const s = vmaf(out, inp);
	if (s !== null) console.log(`  quality (VMAF): ${s.toFixed(1)} / 100 → ${vmafNote(s)}`);
} else {
	run(['-y', '-i', inp, ...ENCODE, out], out);
}
