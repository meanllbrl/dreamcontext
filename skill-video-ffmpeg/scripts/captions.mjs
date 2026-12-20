#!/usr/bin/env node
// Extracts captions from speech and burns them into the video — any language (full build: whisper + libass).
//   node captions.mjs extract <video|audio> [--lang en|auto] [--transcript script.txt] [--out words.srt]
//        Per-unit timed SRT. --transcript: the text comes verbatim from your script, the timing from whisper
//        (whisper mishears brand names and run-together words — in every language).
//   node captions.mjs burn <video> --srt words.srt [--words 3] [--chars 8] [--style box|outline] [--highlight "#FFD400"] [--shift 0] [--out x.mp4]
//        Short-form style: ≤3 words per page, new page at sentence end / long pause, the spoken unit highlighted.
// Font and direction come from the text (Arabic/Hebrew right-to-left). In languages without spaces (ja/zh/th)
// the unit is a character: whisper returns sentences there, the duration is split across characters, page ≤8 chars.
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {dirname, join} from 'node:path';
import {CACHE, ENCODE, FFMPEG, args, needFull, outPath, probe, run} from './_ff.mjs';
import {langInfo, units} from './_lang.mjs';
import {assColor, assStyle, assTime, subtitlesFilter, writeAss} from './_ass.mjs';

const a = args();
const [cmd, inp] = a._;
const SENT = /[.!?…。！？؟]$/;

const toSec = (t) => { const [h, m, s] = t.replace(',', '.').split(':'); return +h * 3600 + +m * 60 + +s; };
const toSrt = (s) => { const ms = Math.round(s * 1000); const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
const readSrt = (f) => readFileSync(f, 'utf8').trim().split(/\n\s*\n/).map((b) => {
	const l = b.split('\n'); const [s, e] = l[1].split(' --> ');
	return {text: l.slice(2).join(' ').trim(), start: toSec(s), end: toSec(e)};
}).filter((w) => w.text);
const writeSrt = (f, words) => writeFileSync(f, words.map((w, i) => `${i + 1}\n${toSrt(w.start)} --> ${toSrt(w.end)}\n${w.text}\n`).join('\n'));

const whisperModel = () => {
	const p = join(CACHE, 'whisper/ggml-small.bin');
	if (existsSync(p)) return p;
	mkdirSync(dirname(p), {recursive: true});
	console.log('downloading whisper "small" model (~460 MB, once)…');
	execFileSync('curl', ['-fL', '--progress-bar', '-o', p, 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin'], {stdio: 'inherit'});
	return p;
};

if (cmd === 'extract') {
	needFull('whisper');
	const out = a.out ?? outPath(inp, 'words', '.srt');
	mkdirSync(dirname(out), {recursive: true});
	const esc = (p) => p.replace(/\\/g, '/').replace(/:/g, '\\:');
	// max_len=1 → one word per line in spaced languages. queue=10: the default 3 s queue splits words at the boundary.
	execFileSync(FFMPEG, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', inp, '-vn', '-af', `whisper=model=${esc(whisperModel())}:language=${a.lang ?? 'auto'}:queue=10:max_len=1:destination=${esc(out)}:format=srt`, '-f', 'null', '-'], {stdio: ['ignore', 'ignore', 'inherit']});
	let words = readSrt(out);
	const info = langInfo({lang: a.lang, text: a.transcript ? readFileSync(a.transcript, 'utf8') : words.map((w) => w.text).join(' ')});
	// No-space language: whisper returns sentences → split each sentence's time across its characters.
	if (info.nospace) words = words.flatMap((w) => { const ch = [...w.text.replace(/\s+/g, '')]; return ch.map((c, k) => ({text: c, start: w.start + ((w.end - w.start) * k) / ch.length, end: w.start + ((w.end - w.start) * (k + 1)) / ch.length})); });
	if (a.transcript) {
		// Text verbatim from the transcript: both texts are reduced to letter sequences and every transcript letter
		// lands proportionally on whisper's timeline.
		const norm = (s) => s.toLocaleLowerCase(info.locale).replace(/[^\p{L}\p{N}]/gu, '');
		const tl = [];
		for (const w of words) { const n = norm(w.text).length || 1; for (let k = 0; k < n; k++) tl.push(w.start + ((w.end - w.start) * k) / n); }
		tl.push(words[words.length - 1].end);
		const script = units(readFileSync(a.transcript, 'utf8'), info);
		const total = script.reduce((s, w) => s + (norm(w).length || 0), 0);
		const at = (i) => tl[Math.min(tl.length - 1, Math.round((i * (tl.length - 1)) / Math.max(1, total)))];
		let pos = 0;
		words = script.map((w) => { const s = at(pos); pos += norm(w).length; return {text: w, start: s, end: Math.max(at(pos), s + 0.04)}; });
		console.log(`  aligned to transcript (${words.length} units)`);
	}
	writeSrt(out, words);
	console.log(`✓ ${out} · ${words.length} ${info.nospace ? 'chars' : 'words'} · ${info.script} · ${words[0]?.start.toFixed(2)}–${words[words.length - 1]?.end.toFixed(2)} s`);
} else if (cmd === 'burn') {
	needFull('subtitles');
	if (!a.srt) { console.error('Usage: node captions.mjs burn <video> --srt words.srt'); process.exit(1); }
	const shift = Number(a.shift ?? 0);
	const words = readSrt(a.srt).map((w) => ({...w, start: w.start + shift, end: w.end + shift}));
	const info = langInfo({lang: a.lang, text: words.map((w) => w.text).join(' ')});
	// Page limit: words (3) in spaced languages, characters in no-space ones (ja/zh 8, th 14).
	const max = info.nospace ? Number(a.chars ?? info.pageChars) : Number(a.words ?? 3);
	const sep = info.nospace ? '' : ' ';
	// Paging: max · sentence end · pause over 600 ms → new page; an orphan single unit joins the previous page.
	const pages = []; let cur = [];
	words.forEach((w, i) => {
		if (cur.length && w.start - words[i - 1].end > 0.6) { pages.push(cur); cur = []; }
		cur.push(w);
		const next = words[i + 1]?.text ?? '';
		// No-space language: natural break is punctuation (、，。). At max, break on a kana→kanji boundary; force at max+4.
		const soft = info.nospace && cur.length >= max && /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(w.text) && /\p{Script=Han}/u.test(next);
		// Don't split if ≤3 units remain before the sentence end (avoids a clipped tail page).
		let toEnd = 0;
		while (info.nospace && toEnd < 4 && words[i + 1 + toEnd] && !SENT.test(words[i + toEnd].text)) toEnd++;
		const nearEnd = info.nospace && toEnd <= 3 && !SENT.test(w.text);
		if (SENT.test(w.text) || (info.nospace ? !nearEnd && ((/[、，,]/.test(w.text) && cur.length >= 3) || soft || cur.length >= max + 4) : cur.length >= max)) { pages.push(cur); cur = []; }
	});
	if (cur.length) pages.push(cur);
	for (let g = pages.length - 1; g > 0; g--) if (pages[g].length === 1 && !SENT.test(pages[g - 1].at(-1).text) && pages[g - 1].length <= max) pages.splice(g - 1, 2, [...pages[g - 1], ...pages[g]]);
	const v = probe(inp).streams.find((s) => s.codec_type === 'video');
	const [W, H] = [v.width, v.height];
	const hl = assColor(a.highlight ?? '#FFD400');
	const white = assColor('#FFFFFF');
	const size = Math.round(H * (74 / 1920) * info.scale);
	// MarginV 620/1920: sits above the bottom UI of short-form apps.
	const style = assStyle({name: 'A', info, size, box: (a.style ?? 'box') === 'box' ? '#000000' : undefined, align: 2, marginV: Math.round(H * (620 / 1920)), marginLR: Math.round(W * 0.08)});
	const lines = [];
	for (const p of pages) {
		p.forEach((w, i) => {
			const end = i < p.length - 1 ? p[i + 1].start : w.end;
			const txt = p.map((x, j) => (j === i ? `{\\c${hl}}${x.text}{\\c${white}}` : x.text)).join(sep);
			lines.push(`Dialogue: 0,${assTime(w.start)},${assTime(end)},A,,0,0,0,,${txt}`);
		});
	}
	const out = a.out ?? outPath(inp, 'captioned', '.mp4');
	const assFile = out.replace(/\.mp4$/, '.ass');
	writeAss(assFile, {W, H, styles: [style], events: lines});
	run(['-y', '-i', inp, '-vf', subtitlesFilter(assFile, info.fontsdir), '-map', '0:v', '-map', '0:a?', ...ENCODE, out], out);
	console.log(`  ${pages.length} pages · ${info.script}${info.rtl ? ' (right-to-left)' : ''} · ${info.family} · style ${a.style ?? 'box'} (.ass file next to it, hand-editable)`);
} else {
	console.error('Commands: extract | burn'); process.exit(1);
}
