#!/usr/bin/env node
// Overlays an image or video on top of a video.
//   node overlay.mjs <video> --png logo.png [--x center|left|right|<px>] [--y <px>|top|bottom] [--width 240] [--start 0 --end 5] [--out x.mp4]
//   node overlay.mjs <video> --png label.png --full           full-frame transparent PNG (e.g. a legal label), top layer
//   node overlay.mjs <video> --video avatar.mp4 --green [--x left --y 800 --width 700]   key out a green-screen clip and overlay it
//   node overlay.mjs <video> --video alpha.webm [...]          overlay an alpha-channel webm (VP9)
// Default placement stays inside the 9:16 safe zone (285 px top/bottom, 80 px sides).
import {ENCODE, args, need, probe, run, outPath} from './_ff.mjs';

need();
const a = args();
const inp = a._[0];
if (!inp || (!a.png && !a.video)) { console.error('Usage: node overlay.mjs <video> --png x.png | --video x.mp4 [--full] [--green]'); process.exit(1); }
const v = probe(inp).streams.find((s) => s.codec_type === 'video');
const [W, H] = [v.width, v.height];
const top = Math.round(H * (285 / 1920)), side = Math.round(W * (80 / 1080));
const width = a.full ? W : Number(a.width ?? Math.round(W * 0.22));
const X = a.full ? '0' : a.x === 'left' ? String(side) : a.x === 'right' ? `W-w-${side}` : /^\d+$/.test(a.x ?? '') ? a.x : '(W-w)/2';
const Y = a.full ? '0' : a.y === 'bottom' ? `H-h-${top}` : /^\d+$/.test(a.y ?? '') ? a.y : String(top);
const when = a.start !== undefined || a.end !== undefined ? `:enable='between(t,${a.start ?? 0},${a.end ?? 1e9})'` : '';
const src = a.png ?? a.video;
// VP9 alpha: the default (native) vp9 decoder DROPS alpha → force the libvpx-vp9 decoder.
const pre = src.endsWith('.webm') ? ['-c:v', 'libvpx-vp9'] : [];
const loop = a.png ? ['-loop', '1'] : [];
let fg = a.full ? `scale=${W}:${H}` : `scale=${width}:-1`;
// Green screen: typical studio green 0x00B140; similarity 0.12 / blend 0.04, then remove green spill (despill).
if (a.green) fg = `chromakey=${a['key-color'] ?? '0x00B140'}:0.12:0.04,despill=type=green:mix=0.4,${fg}`;
const g = `[1:v]${fg},format=yuva420p[fg];[0:v][fg]overlay=x=${X}:y=${Y}:shortest=0${when}:eof_action=pass,format=yuv420p[v]`;
const out = a.out ?? outPath(inp, 'overlay', '.mp4');
run(['-y', '-i', inp, ...loop, ...pre, '-i', src, '-filter_complex', g, '-map', '[v]', '-map', '0:a?', '-shortest', ...ENCODE, out], out);
