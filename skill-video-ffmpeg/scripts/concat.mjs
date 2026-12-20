#!/usr/bin/env node
// Joins clips back to back. Clips of different size/fps/audio format are normalized first.
//   node concat.mjs a.mp4 b.mp4 c.mp4 [--ratio 9:16] [--fps 30] [--transition fade|slideleft|wipeup|... --transition-sec 0.4] [--out x.mp4]
// Uses the concat FILTER / xfade, never the concat DEMUXER: the demuxer accumulates each part's AAC priming delay
// and audio drifts ~0.5 s per part.
import {ENCODE, SIZES, args, need, probe, run, outPath} from './_ff.mjs';

need();
const a = args();
const files = a._;
if (files.length < 2) { console.error('Usage: node concat.mjs a.mp4 b.mp4 [...] [--ratio 9:16] [--transition fade --transition-sec 0.4]'); process.exit(1); }
const [W, H] = SIZES[a.ratio ?? '9:16'];
const fps = Number(a.fps ?? 30);
const T = Number(a['transition-sec'] ?? 0.4);
const info = files.map((f) => {
	const j = probe(f);
	return {dur: Number(j.format.duration), audio: j.streams.some((s) => s.codec_type === 'audio')};
});
const inputs = files.flatMap((f) => ['-i', f]);
let g = '';
files.forEach((_, i) => {
	g += `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${fps},format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v${i}];`;
	// A clip without audio breaks the join or shifts the audio: add a silent track.
	g += info[i].audio
		? `[${i}:a]aformat=sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}];`
		: `anullsrc=r=48000:cl=stereo,atrim=0:${info[i].dur},asetpts=PTS-STARTPTS[a${i}];`;
});
if (a.transition) {
	// xfade: B starts T s before A ends → total = Σduration − (n−1)·T
	let vPrev = 'v0', aPrev = 'a0', off = 0;
	for (let i = 1; i < files.length; i++) {
		off += info[i - 1].dur - T;
		g += `[${vPrev}][v${i}]xfade=transition=${a.transition}:duration=${T}:offset=${off.toFixed(3)}[vx${i}];`;
		g += `[${aPrev}][a${i}]acrossfade=d=${T}[ax${i}];`;
		vPrev = `vx${i}`; aPrev = `ax${i}`;
	}
	g += `[${vPrev}]null[v];[${aPrev}]anull[a]`;
} else {
	g += files.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${files.length}:v=1:a=1[v][a]`;
}
const out = a.out ?? outPath(files[0], `joined-${files.length}clips`, '.mp4');
run(['-y', ...inputs, '-filter_complex', g, '-map', '[v]', '-map', '[a]', ...ENCODE, out], out);
const total = info.reduce((s, x) => s + x.dur, 0) - (a.transition ? (files.length - 1) * T : 0);
console.log(`  expected ${total.toFixed(2)} s · actual ${Number(probe(out).format.duration).toFixed(2)} s`);
