// Language and script: font choice, writing direction, languages without spaces. Detected from the text;
// --lang wins when given.
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {CACHE} from './_ff.mjs';

const N = 'https://github.com/notofonts/notofonts.github.io/raw/main/fonts';
const CJK = 'https://github.com/notofonts/noto-cjk/raw/main/Sans/OTF';
// family = font family name libass looks up · em = average glyph width (for line-fit estimates)
// scale = factor that makes the same point size look as big as Latin (Arabic/Thai fonts have tall line metrics and look small)
const SCRIPTS = {
	latin: {family: 'Poppins ExtraBold', file: 'Poppins.ttf', url: 'https://github.com/google/fonts/raw/main/ofl/poppins/Poppins-ExtraBold.ttf', em: 0.56},
	latinx: {family: 'Noto Sans', bold: true, file: 'NotoSans-Bold.ttf', url: `${N}/NotoSans/hinted/ttf/NotoSans-Bold.ttf`, em: 0.58}, // extended Latin, e.g. Vietnamese
	cyrillic: {family: 'Noto Sans', bold: true, file: 'NotoSans-Bold.ttf', url: `${N}/NotoSans/hinted/ttf/NotoSans-Bold.ttf`, em: 0.6},
	greek: {family: 'Noto Sans', bold: true, file: 'NotoSans-Bold.ttf', url: `${N}/NotoSans/hinted/ttf/NotoSans-Bold.ttf`, em: 0.6},
	arabic: {family: 'Noto Sans Arabic', bold: true, file: 'NotoSansArabic-Bold.ttf', url: `${N}/NotoSansArabic/hinted/ttf/NotoSansArabic-Bold.ttf`, em: 0.5, rtl: true, scale: 1.35},
	hebrew: {family: 'Noto Sans Hebrew', bold: true, file: 'NotoSansHebrew-Bold.ttf', url: `${N}/NotoSansHebrew/hinted/ttf/NotoSansHebrew-Bold.ttf`, em: 0.55, rtl: true},
	devanagari: {family: 'Noto Sans Devanagari', bold: true, file: 'NotoSansDevanagari-Bold.ttf', url: `${N}/NotoSansDevanagari/hinted/ttf/NotoSansDevanagari-Bold.ttf`, em: 0.6},
	thai: {family: 'Noto Sans Thai', bold: true, file: 'NotoSansThai-Bold.ttf', url: `${N}/NotoSansThai/hinted/ttf/NotoSansThai-Bold.ttf`, em: 0.6, nospace: true, pageChars: 14, scale: 1.2},
	ja: {family: 'Noto Sans CJK JP', bold: true, file: 'NotoSansCJKjp-Bold.otf', url: `${CJK}/Japanese/NotoSansCJKjp-Bold.otf`, em: 1, nospace: true, pageChars: 8},
	zh: {family: 'Noto Sans CJK SC', bold: true, file: 'NotoSansCJKsc-Bold.otf', url: `${CJK}/SimplifiedChinese/NotoSansCJKsc-Bold.otf`, em: 1, nospace: true, pageChars: 8},
	ko: {family: 'Noto Sans CJK KR', bold: true, file: 'NotoSansCJKkr-Bold.otf', url: `${CJK}/Korean/NotoSansCJKkr-Bold.otf`, em: 0.95},
};
const LANG_SCRIPT = {ar: 'arabic', fa: 'arabic', ur: 'arabic', he: 'hebrew', hi: 'devanagari', th: 'thai', ja: 'ja', zh: 'zh', ko: 'ko', kr: 'ko',
	ru: 'cyrillic', uk: 'cyrillic', bg: 'cyrillic', sr: 'cyrillic', kk: 'cyrillic', el: 'greek', vi: 'latinx'};

export const detectScript = (text) => {
	const c = (re) => (text.match(re) || []).length;
	const counts = {
		arabic: c(/\p{Script=Arabic}/gu), hebrew: c(/\p{Script=Hebrew}/gu), thai: c(/\p{Script=Thai}/gu), devanagari: c(/\p{Script=Devanagari}/gu),
		ko: c(/\p{Script=Hangul}/gu), ja: c(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu), han: c(/\p{Script=Han}/gu),
		cyrillic: c(/\p{Script=Cyrillic}/gu), greek: c(/\p{Script=Greek}/gu), vi: c(/[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/giu),
	};
	if (counts.ja) return 'ja'; // any kana → Japanese (kanji is Han too)
	if (counts.han) return 'zh';
	const top = Object.entries(counts).filter(([k]) => k !== 'han' && k !== 'ja').sort((a, b) => b[1] - a[1])[0];
	if (top && top[1] > 0) return top[0] === 'vi' ? 'latinx' : top[0];
	return 'latin';
};

// language code (en, ar, ja…) or text → {script, family, bold, file (path), rtl, nospace, em, locale}
export const langInfo = ({lang, text = ''}) => {
	const code = lang && lang !== 'auto' ? String(lang).toLowerCase().slice(0, 2) : null;
	const script = (code && LANG_SCRIPT[code]) || (text ? detectScript(text) : 'latin');
	const s = SCRIPTS[script];
	const dir = join(CACHE, 'fonts');
	const file = join(dir, s.file);
	if (!existsSync(file)) {
		mkdirSync(dir, {recursive: true});
		console.log(`  downloading font: ${s.family} (${script})`);
		execFileSync('curl', ['-fsSL', '-o', file, s.url]);
	}
	return {scale: 1, ...s, script, file, fontsdir: dir, locale: code ?? (script === 'latin' ? 'en' : script.slice(0, 2))};
};

// Splits text into units. In languages without spaces (ja/zh/th) the unit is a character.
export const units = (text, info) => (info.nospace ? [...text.replace(/\s+/g, '')] : text.trim().split(/\s+/));
