#!/usr/bin/env node
// Checks a rendered file before it goes to a social platform. Usage: node check-output.mjs <video.mp4> [--ratio 9:16]
import {execFileSync} from 'node:child_process';
import {statSync} from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('Usage: node check-output.mjs <video.mp4> [--ratio 9:16|4:5|1:1|16:9]'); process.exit(1); }
const ri = process.argv.indexOf('--ratio');
const ratio = ri > 0 ? process.argv[ri + 1] : '9:16';
const SIZES = {'9:16': [1080, 1920], '4:5': [1080, 1350], '1:1': [1080, 1080], '16:9': [1920, 1080]};
if (!SIZES[ratio]) { console.error(`Unknown ratio: ${ratio}`); process.exit(1); }

const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], {encoding: 'utf8'}));
const v = j.streams.find((s) => s.codec_type === 'video');
const a = j.streams.find((s) => s.codec_type === 'audio');
const bytes = statSync(file).size;
let red = 0;
const line = (good, msg) => { if (!good) red++; console.log(`  ${good ? '✓' : '✗'} ${msg}`); };
const warn = (msg) => console.log(`  ⚠ ${msg}`);

const [w, h] = SIZES[ratio];
line(v && v.width === w && v.height === h, `Size ${v?.width}x${v?.height} (expected ${w}x${h}, ${ratio})`);
line(v?.codec_name === 'h264', `Video codec ${v?.codec_name} (expected h264)`);
line(v?.pix_fmt === 'yuv420p', `Pixel format ${v?.pix_fmt} (expected yuv420p — otherwise some devices won't play it)`);
line(!v?.color_space || v.color_space === 'bt709', `Colour space ${v?.color_space ?? 'untagged'} (expected bt709)`);
const [n, d] = (v?.avg_frame_rate ?? '0/1').split('/').map(Number);
const fps = d ? n / d : 0;
line(fps >= 23.9 && fps <= 60.1, `FPS ${fps.toFixed(2)}`);
const dur = Number(j.format.duration);
dur < 5 || dur > 60 ? warn(`Duration ${dur.toFixed(1)} s — typical short-form range is 5–60 s`) : line(true, `Duration ${dur.toFixed(1)} s`);
a ? line(a.codec_name === 'aac', `Audio ${a.codec_name} ${a.sample_rate} Hz`) : warn('NO audio track — is a silent video intended?');
line(bytes <= 500 * 1024 * 1024, `File ${(bytes / 1e6).toFixed(1)} MB (common platform limits: 500 MB – 1 GB; ~100 MB uploads fastest)`);

console.log(red ? `\n✗ ${red} problem(s) — fix before sharing.` : '\n✓ Output meets the standard.');
process.exit(red ? 1 : 0);
