#!/usr/bin/env node
// Burns text onto a video — any language (needs a full build: libass). Font and direction come from the text.
//   node text.mjs <video> --text "15 MINUTES" [--lang ar] [--position top|middle|bottom] [--size 96] [--color "#FFFFFF"]
//                 [--box "#EF3472"] [--start 13.3 --end 15.6] [--out x.mp4]
// Text stays within the safe-zone width: it wraps when it doesn't fit, and shrinks if a single word still overflows.
// Put \n in the text for a line break. Appears with a 0.25 s soft fade-in.
import {ENCODE, args, needFull, outPath, probe, run} from './_ff.mjs';
import {langInfo} from './_lang.mjs';
import {assEscape, assStyle, assTime, subtitlesFilter, writeAss} from './_ass.mjs';

needFull('subtitles');
const a = args();
const inp = a._[0];
if (!inp || !a.text) { console.error('Usage: node text.mjs <video> --text "..." [--lang xx] [--position top|middle|bottom] [--start s --end s]'); process.exit(1); }
const text = String(a.text).replace(/\\n/g, '\n');
const info = langInfo({lang: a.lang, text});
const j = probe(inp);
const v = j.streams.find((s) => s.codec_type === 'video');
const [W, H] = [v.width, v.height];
const dur = Number(j.format.duration);
const top = Math.round(H * (285 / 1920)), side = Math.round(W * (80 / 1080));
const position = a.position ?? 'top';
const align = {top: 8, middle: 5, bottom: 2}[position];
if (!align) { console.error(`Unknown position: ${position}`); process.exit(1); }
const marginV = position === 'middle' ? 0 : top + 60;
// The longest single word (longest line in no-space languages) must fit the box; libass wraps longer text.
const widest = Math.max(...text.split('\n').map((l) => (info.nospace ? [...l].length : Math.max(...l.split(/\s+/).map((w) => [...w].length)))));
const fit = Math.floor(((W - 2 * side) * 0.9) / Math.max(1, widest * info.em));
const want = Number(a.size ?? 96);
const size = Math.round(Math.min(want, fit) * info.scale);
if (Math.min(want, fit) < want) console.log(`  size ${want} → ${Math.min(want, fit)} to fit`);
const start = Number(a.start ?? 0), end = a.end !== undefined ? Number(a.end) : dur;
const out = a.out ?? outPath(inp, 'text', '.mp4');
const assFile = out.replace(/\.mp4$/, '.text.ass');
writeAss(assFile, {
	W, H,
	styles: [assStyle({name: 'Y', info, size, color: a.color ?? '#FFFFFF', box: a.box, align, marginV, marginLR: side})],
	events: [`Dialogue: 0,${assTime(start)},${assTime(end)},Y,,0,0,0,,{\\fad(250,0)}${assEscape(text)}`],
});
run(['-y', '-i', inp, '-vf', subtitlesFilter(assFile, info.fontsdir), '-map', '0:v', '-map', '0:a?', ...ENCODE, out], out);
console.log(`  ${info.script}${info.rtl ? ' · right-to-left' : ''} · ${info.family}`);
