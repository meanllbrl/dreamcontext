#!/usr/bin/env node
// Cuts a range out of a video. Time: seconds (12.5) or 00:00:12.5
//   node trim.mjs <input> --start 2 --end 12.5 [--out x.mp4]          frame-accurate (re-encodes)
//   node trim.mjs <input> --start 2 --duration 10 --fast              instant, no re-encode — snaps to a keyframe (±1–2 s)
import {ENCODE, args, need, run, outPath} from './_ff.mjs';

need();
const a = args();
const inp = a._[0];
if (!inp || (a.end === undefined && a.duration === undefined && a.start === undefined)) { console.error('Usage: node trim.mjs <input> --start <s> [--end <s> | --duration <s>] [--fast]'); process.exit(1); }
const out = a.out ?? outPath(inp, 'trim', '.mp4');
const sec = (t) => Number(String(t).split(':').reduce((s, x) => s * 60 + Number(x), 0));
if (a.fast) {
	const range = [...(a.start ? ['-ss', String(a.start)] : []), ...(a.end ? ['-to', String(a.end)] : a.duration ? ['-t', String(a.duration)] : [])];
	run(['-y', ...range, '-i', inp, '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', out], out);
	console.log('⚠ --fast: the start snapped to the nearest keyframe; rerun without --fast for frame accuracy');
} else {
	// -ss before -i: fast seek, still frame-accurate when re-encoding. -to would then count from the cut start → convert to -t.
	const start = a.start ? sec(a.start) : 0;
	const t = a.duration ? ['-t', String(a.duration)] : a.end ? ['-t', String(sec(a.end) - start)] : [];
	run(['-y', ...(a.start ? ['-ss', String(start)] : []), '-i', inp, ...t, ...ENCODE, out], out);
}
