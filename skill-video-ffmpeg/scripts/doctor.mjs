#!/usr/bin/env node
// What can the ffmpeg on this machine do? Usage: node doctor.mjs
import {execFileSync} from 'node:child_process';
import {FFMPEG, hasFilter, isFull} from './_ff.mjs';

if (!FFMPEG) { console.log('✗ ffmpeg not found — on macOS: brew install ffmpeg-full'); process.exit(1); }
const v = execFileSync(FFMPEG, ['-hide_banner', '-version'], {encoding: 'utf8'}).split('\n')[0];
console.log(`ffmpeg: ${FFMPEG}\n  ${v}${isFull() ? '  (ffmpeg-full)' : ''}\n`);
const enc = execFileSync(FFMPEG, ['-hide_banner', '-encoders'], {encoding: 'utf8'});
const rows = [
	['libx264', /\blibx264\b/.test(enc), 'final output (required)', true],
	['h264_videotoolbox', /h264_videotoolbox/.test(enc), 'fast preview (macOS)'],
	['libvpx-vp9', /libvpx-vp9/.test(enc), 'alpha-channel webm'],
	['loudnorm', hasFilter('loudnorm'), 'audio normalize (required)', true],
	['xfade / acrossfade', hasFilter('xfade') && hasFilter('acrossfade'), 'transitions'],
	['subtitles / ass', hasFilter('subtitles') && hasFilter('ass'), 'text + captions (every script)', false, true],
	['whisper', hasFilter('whisper'), 'speech → captions (SRT)', false, true],
	['libvmaf', hasFilter('libvmaf'), 'compression quality score'],
];
let missingText = false;
for (const [name, ok, why, , text] of rows) {
	console.log(`  ${ok ? '✓' : '✗'} ${name.padEnd(20)} ${why}`);
	if (!ok && text) missingText = true;
}
const core = rows.filter((r) => r[3]).every((r) => r[1]);
if (missingText) console.log('\n⚠ No text / captions / whisper. The standard Homebrew ffmpeg lacks them.\n  Fix: brew install ffmpeg-full && brew upgrade ffmpeg   (keg-only; the scripts find it automatically)');
console.log(core ? '\n✓ Core jobs can run.' : '\n✗ A core encoder/filter is missing.');
process.exit(core ? 0 : 1);
