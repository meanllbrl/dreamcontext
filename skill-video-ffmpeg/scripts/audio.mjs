#!/usr/bin/env node
// Audio jobs. Sources are ALWAYS normalized first (TTS output often arrives around −29 LUFS).
//   node audio.mjs normalize <input> [--target -16] [--out x.mp3]     two-pass loudnorm (measure → apply)
//   node audio.mjs mix --video v.mp4 --vo vo.mp3 [--music m.mp3] [--vo-start 0.3] [--music-db -6] [--duck] [--out x.mp4]
//   node audio.mjs extract <video> [--out x.mp3]                       pull the audio out
//   node audio.mjs mute <video> [--out x.mp4]                          drop the audio entirely
import {extname} from 'node:path';
import {args, loudness, need, probe, run, outPath} from './_ff.mjs';

need();
const a = args();
const [cmd, inp] = a._;
const outOf = (file, tag, ext) => a.out ?? outPath(file, tag, ext);

// Two-pass loudnorm: single pass runs dynamically and misses the target by 2–3 LU (asked −16, got −19).
const normFilter = (file, I, TP = -1.5, LRA = 11) => {
	const m = loudness(file);
	return `loudnorm=I=${I}:TP=${TP}:LRA=${LRA}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
};

if (cmd === 'normalize') {
	const I = Number(a.target ?? -16);
	const out = outOf(inp, `norm${Math.abs(I)}`, extname(inp) === '.mp4' ? '.mp4' : '.mp3');
	const af = `${normFilter(inp, I)},aresample=48000`;
	const codec = out.endsWith('.mp4') ? ['-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k'] : ['-c:a', 'libmp3lame', '-b:a', '192k'];
	run(['-y', '-i', inp, '-af', af, ...codec, '-map_metadata', '-1', '-map_chapters', '-1', '-dn', out], out);
	console.log(`  measured: ${loudness(out).input_i} LUFS (target ${I}; ±1.5 LU is normal — the −1.5 dBTP peak ceiling wins)`);
} else if (cmd === 'mix') {
	if (!a.video || !a.vo) { console.error('Usage: node audio.mjs mix --video v.mp4 --vo vo.mp3 [--music m.mp3]'); process.exit(1); }
	const dur = Number(probe(a.video).format.duration);
	const voMs = Math.round(Number(a['vo-start'] ?? 0) * 1000);
	const musicDb = Number(a['music-db'] ?? -6);
	const fadeSt = Math.max(0, dur - 1.5).toFixed(2);
	// VO normalized to −16, music normalized to −16 then lowered by music-db (default −6 → ~−22 LUFS).
	const inputs = ['-i', a.video, '-i', a.vo, ...(a.music ? ['-i', a.music] : [])];
	let g = `[1:a]${normFilter(a.vo, -16)},aformat=sample_rates=48000:channel_layouts=stereo,adelay=${voMs}:all=1,apad[vo]`;
	if (a.music) {
		g += `;[2:a]${normFilter(a.music, -16)},volume=${musicDb}dB,aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${dur},afade=t=out:st=${fadeSt}:d=1.5[m0]`;
		// --duck: music dips automatically while the VO speaks (sidechain, ~35% reduction).
		g += a.duck ? `;[vo]asplit=2[vo][sc];[m0][sc]sidechaincompress=threshold=0.05:ratio=4:attack=20:release=400[m]` : `;[m0]anull[m]`;
		// normalize=0: amix's default divides every input by n and the mix comes out quiet. alimiter catches peaks.
		g += `;[vo][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.89,atrim=0:${dur}[a]`;
	} else g += `;[vo]alimiter=limit=0.89,atrim=0:${dur}[a]`;
	const out = outOf(a.video, 'mix', '.mp4');
	run(['-y', ...inputs, '-filter_complex', g, '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', '-map_metadata', '-1', '-map_chapters', '-1', '-dn', '-shortest', out], out);
	console.log(`  mix: ${loudness(out).input_i} LUFS (target −14…−16)`);
} else if (cmd === 'extract') {
	const out = outOf(inp, 'audio', '.mp3');
	run(['-y', '-i', inp, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-map_metadata', '-1', '-map_chapters', '-1', out], out);
} else if (cmd === 'mute') {
	const out = outOf(inp, 'muted', '.mp4');
	run(['-y', '-i', inp, '-c:v', 'copy', '-an', '-movflags', '+faststart', out], out);
} else {
	console.error('Commands: normalize | mix | extract | mute'); process.exit(1);
}
