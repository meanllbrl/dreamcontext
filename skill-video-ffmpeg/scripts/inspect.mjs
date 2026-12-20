#!/usr/bin/env node
// Summarizes a video/audio file in plain words and says whether it fits a platform.
// Usage: node inspect.mjs <file> [--platform tiktok|meta] [--loudness]   (--loudness measures LUFS, slower)
import {statSync} from 'node:fs';
import {args, loudness, need, probe} from './_ff.mjs';

need();
const a = args();
const file = a._[0];
if (!file) { console.error('Usage: node inspect.mjs <file> [--platform tiktok|meta] [--loudness]'); process.exit(1); }
const j = probe(file);
const v = j.streams.find((s) => s.codec_type === 'video');
const au = j.streams.find((s) => s.codec_type === 'audio');
const dur = Number(j.format.duration);
const mb = statSync(file).size / 1e6;
const [fn, fd] = (v?.avg_frame_rate || '0/1').split('/').map(Number);
const fps = fd ? fn / fd : 0;
// Published upload limits at time of writing; check the platform's current spec if in doubt.
const LIMIT = {tiktok: 500, meta: 1024};
const platform = a.platform ?? 'tiktok';
let red = 0;
const line = (ok, msg, fix) => { if (ok === false) red++; console.log(`  ${ok === true ? '✓' : ok === false ? '✗' : '⚠'} ${msg}${ok !== true && fix ? `\n      → ${fix}` : ''}`); };

console.log(`${file}\n`);
if (v) {
	const r = v.width / v.height;
	const name = Math.abs(r - 9 / 16) < 0.02 ? '9:16' : Math.abs(r - 4 / 5) < 0.02 ? '4:5' : Math.abs(r - 1) < 0.02 ? '1:1' : Math.abs(r - 16 / 9) < 0.02 ? '16:9' : 'non-standard';
	line(name !== 'non-standard', `Picture ${v.width}×${v.height} (${name})`, 'convert with ratio.mjs to 9:16 / 4:5 / 1:1');
	const short = Math.min(v.width, v.height);
	line(short >= 1080 || null, `Resolution ${short >= 1080 ? 'full HD' : 'below 1080'}`, 'produce at 1080 on the short side');
	line(v.codec_name === 'h264' || null, `Codec ${v.codec_name}`, 'convert to H.264 with compress.mjs');
	line(v.pix_fmt === 'yuv420p' ? true : v.pix_fmt === 'yuvj420p' ? null : false, `Pixel format ${v.pix_fmt}${v.color_range ? ` · ${v.color_range}` : ''}`, 'yuvj420p/yuv444p look washed out or do not play on some phones → compress.mjs');
	line(fps >= 23.9 && fps <= 60.1, `FPS ${fps.toFixed(2)}`);
	if (v.side_data_list?.some((d) => d.rotation) || v.tags?.rotate) line(null, 'Rotation tag present (phone video)', 'ratio.mjs / compress.mjs bake the rotation into the pixels');
} else line(false, 'No video stream');
if (au) line(true, `Audio ${au.codec_name} ${au.sample_rate} Hz ${au.channels} ch`);
else line(null, 'NO audio stream', 'is a silent video intended?');
line(dur >= 5 && dur <= 60 ? true : null, `Duration ${dur.toFixed(1)} s`, 'typical short-form ad range is 5–60 s');
line(mb <= LIMIT[platform], `File ${mb.toFixed(1)} MB (${platform} limit ${LIMIT[platform]} MB)`, `compress.mjs --target-mb ${Math.floor(LIMIT[platform] * 0.9)}`);
if (j.format.nb_streams > (v ? 1 : 0) + (au ? 1 : 0)) line(null, `${j.format.nb_streams - (v ? 1 : 0) - (au ? 1 : 0)} extra stream(s) (data/cover/chapters)`, 'QuickTime may show a wrong duration → compress.mjs cleans them');
if (a.loudness && au) {
	const l = loudness(file);
	const I = Number(l.input_i);
	line(I >= -17 && I <= -13 ? true : null, `Loudness ${I.toFixed(1)} LUFS · peak ${Number(l.input_tp).toFixed(1)} dBTP`, 'social target −14…−16 LUFS → audio.mjs normalize');
}
console.log(red ? `\n✗ ${red} problem(s)` : '\n✓ OK');
process.exit(red ? 1 : 0);
