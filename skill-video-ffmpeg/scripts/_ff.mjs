// Shared helpers. Prefers a "full" ffmpeg build (Homebrew ffmpeg-full is keg-only): text, subtitles (libass),
// whisper and libvmaf only exist there. The standard `brew install ffmpeg` does not include them.
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, statSync} from 'node:fs';
import {basename, dirname, extname, join} from 'node:path';

const CANDIDATES = [
	process.env.FFMPEG_BIN,
	'/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg',
	'/usr/local/opt/ffmpeg-full/bin/ffmpeg',
	'ffmpeg',
].filter(Boolean);

const works = (bin) => { try { execFileSync(bin, ['-hide_banner', '-version'], {stdio: 'ignore'}); return true; } catch { return false; } };
export const FFMPEG = CANDIDATES.find((b) => (b.includes('/') ? existsSync(b) : true) && works(b)) ?? null;
export const FFPROBE = FFMPEG ? FFMPEG.replace(/ffmpeg$/, 'ffprobe') : null;
export const isFull = () => !!FFMPEG && FFMPEG.includes('ffmpeg-full');

export const need = () => {
	if (!FFMPEG) { console.error('✗ ffmpeg not found — on macOS: brew install ffmpeg-full (references/setup.md)'); process.exit(1); }
};

let filterCache;
export const hasFilter = (name) => {
	filterCache ??= execFileSync(FFMPEG, ['-hide_banner', '-filters'], {encoding: 'utf8'}).split('\n').map((l) => l.trim().split(/\s+/)[1]);
	return filterCache.includes(name);
};

// Pass arguments as an argv array (no shell → no quoting trouble). Success = exit 0 AND a non-empty output file.
export const run = (args, out) => {
	if (out) mkdirSync(dirname(out), {recursive: true});
	// -nostdin + closed stdin: ffmpeg listens to the keyboard by default; under an agent or in the background this
	// can hang it or slow it down massively (a 45 s video encoded in 12 s alone took 31 min in the background).
	// Progress lines only on a real terminal: piped -stats output made the same job take 400+ s instead of 38 s.
	const stats = process.stderr.isTTY ? '-stats' : '-nostats';
	const r = spawnSync(FFMPEG, ['-nostdin', '-hide_banner', '-loglevel', 'error', stats, ...args], {stdio: ['ignore', 'inherit', 'inherit']});
	if (r.status !== 0 || (out && (!existsSync(out) || statSync(out).size === 0))) {
		console.error(`\n✗ ffmpeg failed (status=${r.status})`);
		process.exit(1);
	}
	if (out) console.log(`✓ ${out} (${(statSync(out).size / 1e6).toFixed(1)} MB)`);
};

export const probe = (file) => {
	if (!existsSync(file)) { console.error(`✗ File not found: ${file}`); process.exit(1); }
	return JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], {encoding: 'utf8'}));
};

export const loudness = (file, extra = []) => {
	const r = spawnSync(FFMPEG, ['-nostdin', '-hide_banner', '-nostats', '-i', file, ...extra, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
	const m = r.stderr.match(/\{[\s\S]*?\}/g);
	return m ? JSON.parse(m[m.length - 1]) : null;
};

// Final delivery standard: H.264, yuv420p, bt709-tagged, tv range, AAC 48 kHz, faststart, clean metadata.
export const ENCODE = [
	'-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
	'-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
	'-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
	'-movflags', '+faststart', '-map_metadata', '-1', '-map_chapters', '-1', '-dn',
];
// Fast preview: macOS hardware encoder (~4x faster, visibly lower quality) — NEVER for final output.
export const PREVIEW = ['-vf', 'scale=out_range=tv,format=yuv420p', '-c:v', 'h264_videotoolbox', '-b:v', '6M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart'];

export const SIZES = {'9:16': [1080, 1920], '4:5': [1080, 1350], '1:1': [1080, 1080], '16:9': [1920, 1080]};

export const args = (argv = process.argv.slice(2)) => {
	const o = {_: []};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a.startsWith('--')) {
			const k = a.slice(2);
			o[k] = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : true;
		} else o._.push(a);
	}
	return o;
};

// Output location: an out/ folder next to the input (or the same folder if the input is already in out/).
// The original is never overwritten.
export const outPath = (inp, tag, ext) => {
	const d = dirname(inp);
	return join(basename(d) === 'out' ? d : join(d, 'out'), `${basename(inp, extname(inp))}-${tag}${ext ?? extname(inp)}`);
};

// Fonts are picked per language in _lang.mjs and downloaded on first use.
export const CACHE = join(process.env.HOME, '.cache/video-ffmpeg');
export const needFull = (filter) => {
	need();
	if (!hasFilter(filter)) { console.error(`✗ This ffmpeg has no "${filter}" filter. Install a full build (doctor.mjs, references/setup.md)`); process.exit(1); }
};

// Visual quality of a compressed file vs. its original (VMAF 0–100). libvmaf exists only in full builds.
export const vmaf = (dist, ref) => {
	if (!hasFilter('libvmaf')) return null;
	const r = spawnSync(FFMPEG, ['-nostdin', '-hide_banner', '-nostats', '-i', dist, '-i', ref, '-lavfi', '[0:v]setpts=PTS-STARTPTS[d];[1:v]setpts=PTS-STARTPTS[r];[d][r]scale2ref=flags=bicubic[d2][r2];[d2][r2]libvmaf=n_threads=8', '-f', 'null', '-'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
	const m = r.stderr.match(/VMAF score: ([\d.]+)/);
	return m ? Number(m[1]) : null;
};
export const vmafNote = (s) => (s >= 93 ? 'visually lossless' : s >= 85 ? 'acceptable, visible on close inspection' : 'clearly degraded — raise the target size');
