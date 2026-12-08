#!/usr/bin/env node
// Converts a video to another aspect ratio.
//   node ratio.mjs <input> --ratio 9:16 [--mode blur|crop|pad] [--focus 0.5] [--color black] [--fps 30] [--out x.mp4]
// blur (default) · original fully visible in the middle, empty space filled with a blurred copy — best for landscape→vertical
// crop · fills the frame, edges are cut; --focus 0=left 0.5=center 1=right (horizontal pan)
// pad  · original in the middle, empty space in a flat color (--color)
import {ENCODE, SIZES, args, need, run, outPath} from './_ff.mjs';

need();
const a = args();
const inp = a._[0];
const ratio = a.ratio ?? '9:16';
if (!inp || !SIZES[ratio]) { console.error('Usage: node ratio.mjs <input> --ratio 9:16|4:5|1:1|16:9 [--mode blur|crop|pad]'); process.exit(1); }
const [W, H] = SIZES[ratio];
const mode = a.mode ?? 'blur';
const focus = Math.min(1, Math.max(0, Number(a.focus ?? 0.5)));
const out = a.out ?? outPath(inp, `${ratio.replace(':', 'x')}-${mode}`, '.mp4');
const fps = a.fps ? `,fps=${a.fps}` : '';

const graph = {
	crop: `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:(iw-${W})*${focus}:(ih-${H})/2,setsar=1${fps},format=yuv420p[v]`,
	pad: `[0:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${a.color ?? 'black'},setsar=1${fps},format=yuv420p[v]`,
	// Background: the same video scaled to fill, softly blurred and slightly darkened.
	// Blurring at 1/8 size then scaling up is much faster than gblur at full size.
	blur: `[0:v]split=2[a][b];[a]scale=${Math.round(W / 8)}:${Math.round(H / 8)}:force_original_aspect_ratio=increase,crop=${Math.round(W / 8)}:${Math.round(H / 8)},boxblur=6:2,scale=${W}:${H},eq=brightness=-0.06:saturation=1.1[bg];[b]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1${fps},format=yuv420p[v]`,
}[mode];
if (!graph) { console.error(`Unknown mode: ${mode}`); process.exit(1); }

run(['-y', '-i', inp, '-filter_complex', graph, '-map', '[v]', '-map', '0:a?', ...ENCODE, out], out);
