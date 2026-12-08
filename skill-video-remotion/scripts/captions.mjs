#!/usr/bin/env node
// Word-timed captions from a voice-over (whisper.cpp, local, free). Text is corrected against the script.
// Usage (from the project folder):
//   npx remotion add @remotion/install-whisper-cpp        (once)
//   ffmpeg -nostdin -i public/vo.mp3 -ar 16000 -ac 1 /tmp/vo16k.wav -y
//   node <skill>/scripts/captions.mjs /tmp/vo16k.wav public/captions.json [script.txt] [--lang en|tr|ar|ja|auto]
// Works in any language. In languages without spaces (ja/zh/th) the unit is the character.
// The first run compiles whisper.cpp and downloads the 'small' model (~460 MB) into ~/.cache/remotion-whisper.
import path from 'node:path';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';

// Load the package from the PROJECT's node_modules (this script lives in the skill folder, where a static import fails).
const req = createRequire(path.join(process.cwd(), 'package.json'));
let whisperPkg;
try { whisperPkg = await import(pathToFileURL(req.resolve('@remotion/install-whisper-cpp')).href); }
catch { console.error('✗ @remotion/install-whisper-cpp missing — in the project folder: npx remotion add @remotion/install-whisper-cpp'); process.exit(1); }
const {downloadWhisperModel, installWhisperCpp, transcribe, toCaptions} = whisperPkg;

const to = path.join(process.env.HOME, '.cache/remotion-whisper');
const argv = process.argv.slice(2);
const li = argv.indexOf('--lang');
const lang = li >= 0 ? argv.splice(li, 2)[1] : 'auto';
const [input, out, scriptFile] = argv;
if (!input || !out) { console.error('Usage: node captions.mjs <vo16k.wav> <out.json> [script.txt] [--lang xx]'); process.exit(1); }
const scriptText = scriptFile ? fs.readFileSync(scriptFile, 'utf8').trim() : '';
const hasNoSpaceScript = (s) => /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Thai}]/u.test(s);
await installWhisperCpp({to, version: '1.5.5'});
await downloadWhisperModel({model: 'small', folder: to});
const whisperCppOutput = await transcribe({model: 'small', whisperPath: to, whisperCppVersion: '1.5.5', inputPath: input, tokenLevelTimestamps: true, language: lang});
let {captions} = toCaptions({whisperCppOutput});

const nospace = ['ja', 'zh', 'th'].includes(lang) || hasNoSpaceScript(scriptText || captions.map((c) => c.text).join(''));
if (nospace) {
	// No-space language: don't merge pieces (everything would become one "word") — split each piece across its characters.
	captions = captions.flatMap((c) => {
		const ch = [...c.text.replace(/\s+/g, '')];
		return ch.map((x, k) => ({...c, text: x, startMs: Math.round(c.startMs + ((c.endMs - c.startMs) * k) / ch.length), endMs: Math.round(c.startMs + ((c.endMs - c.startMs) * (k + 1)) / ch.length)}));
	});
} else {
	// Whisper returns sub-word pieces: a piece starting with a space is a new word; others (and punctuation) join the previous word.
	captions = captions
		.reduce((acc, c) => {
			const prev = acc[acc.length - 1];
			if (prev && !c.text.startsWith(' ')) {
				prev.text += c.text;
				prev.endMs = c.endMs;
			} else acc.push({...c});
			return acc;
		}, [])
		.filter((c) => c.text.trim().replace(/[.,!?…:]/g, '').length > 0);
}

// With a script, text comes verbatim from the script and timing from whisper: both are reduced to letter
// sequences and each script letter is placed at its proportional position on whisper's timeline. Misheard or
// merged words are corrected this way.
if (scriptFile) {
	const locale = lang !== 'auto' ? lang : /[İıŞşĞğ]/.test(scriptText) ? 'tr' : undefined;
	const norm = (s) => s.toLocaleLowerCase(locale).replace(/[^\p{L}\p{N}]/gu, '');
	const timeline = [];
	for (const c of captions) {
		const n = norm(c.text).length || 1;
		for (let k = 0; k < n; k++) timeline.push(c.startMs + ((c.endMs - c.startMs) * k) / n);
	}
	timeline.push(captions[captions.length - 1].endMs);
	const words = nospace ? [...scriptText.replace(/\s+/g, '')] : scriptText.split(/\s+/);
	const total = words.reduce((s, w) => s + norm(w).length, 0);
	const at = (idx) => timeline[Math.min(timeline.length - 1, Math.round((idx * (timeline.length - 1)) / total))];
	let pos = 0;
	captions = words.map((w, i) => {
		const len = norm(w).length;
		const startMs = Math.round(at(pos));
		pos += len;
		const endMs = Math.round(at(pos));
		return {text: (i && !nospace ? ' ' : '') + w, startMs, endMs, timestampMs: Math.round((startMs + endMs) / 2), confidence: 1};
	});
	console.log('aligned to script:', words.length, nospace ? 'characters' : 'words');
}
fs.writeFileSync(out, JSON.stringify(captions, null, 2));
console.log('✓', out);
