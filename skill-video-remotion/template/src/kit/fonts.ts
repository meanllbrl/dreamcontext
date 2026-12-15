import {loadFont as inter} from '@remotion/google-fonts/Inter';
import {loadFont as poppins} from '@remotion/google-fonts/Poppins';
import {loadFont as roboto} from '@remotion/google-fonts/Roboto';
import {loadFont as montserrat} from '@remotion/google-fonts/Montserrat';
import {loadFont as notoSans} from '@remotion/google-fonts/NotoSans';
import {loadFont as notoArabic} from '@remotion/google-fonts/NotoSansArabic';
import {loadFont as notoHebrew} from '@remotion/google-fonts/NotoSansHebrew';
import {loadFont as notoJP} from '@remotion/google-fonts/NotoSansJP';
import {loadFont as notoKR} from '@remotion/google-fonts/NotoSansKR';
import {loadFont as notoSC} from '@remotion/google-fonts/NotoSansSC';
import {loadFont as notoThai} from '@remotion/google-fonts/NotoSansThai';
import {loadFont as notoDeva} from '@remotion/google-fonts/NotoSansDevanagari';

// Videos ship in many languages. Latin design fonts (Poppins etc.) cover only the Latin alphabet:
// Cyrillic/Arabic/CJK/Thai text renders as empty boxes or a fallback font. fontFor(text) detects the script
// and loads the right font ON FIRST USE (an English video doesn't download Japanese font slices).
const weights: ('400' | '700' | '800')[] = ['400', '700', '800'];
const latin: ('latin' | 'latin-ext')[] = ['latin', 'latin-ext'];

export const FONTS = {
	Inter: inter('normal', {weights: ['400', '600', '800'], subsets: latin}).fontFamily,
	Poppins: poppins('normal', {weights: ['400', '600', '800'], subsets: latin}).fontFamily,
	Roboto: roboto('normal', {weights: ['400', '700', '900'], subsets: latin}).fontFamily,
	Montserrat: montserrat('normal', {weights: ['400', '600', '800'], subsets: latin}).fontFamily,
} as const;
export type FontName = keyof typeof FONTS;

export type Script = 'latin' | 'latinx' | 'cyrillic' | 'greek' | 'arabic' | 'hebrew' | 'devanagari' | 'thai' | 'ja' | 'zh' | 'ko';

export const detectScript = (text: string): Script => {
	const c = (re: RegExp) => (text.match(re) || []).length;
	if (c(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)) return 'ja';
	if (c(/\p{Script=Han}/gu)) return 'zh';
	const counts: [Script, number][] = [
		['arabic', c(/\p{Script=Arabic}/gu)], ['hebrew', c(/\p{Script=Hebrew}/gu)], ['thai', c(/\p{Script=Thai}/gu)],
		['devanagari', c(/\p{Script=Devanagari}/gu)], ['ko', c(/\p{Script=Hangul}/gu)], ['cyrillic', c(/\p{Script=Cyrillic}/gu)],
		['greek', c(/\p{Script=Greek}/gu)], ['latinx', c(/[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/giu)],
	];
	const top = counts.sort((a, b) => b[1] - a[1])[0];
	return top[1] > 0 ? top[0] : 'latin';
};

const loaders: Record<Exclude<Script, 'latin'>, () => string> = {
	latinx: () => notoSans('normal', {weights, subsets: ['latin', 'latin-ext', 'vietnamese']}).fontFamily,
	cyrillic: () => notoSans('normal', {weights, subsets: ['cyrillic', 'cyrillic-ext', 'latin']}).fontFamily,
	greek: () => notoSans('normal', {weights, subsets: ['greek', 'greek-ext', 'latin']}).fontFamily,
	arabic: () => notoArabic('normal', {weights, subsets: ['arabic', 'latin']}).fontFamily,
	hebrew: () => notoHebrew('normal', {weights, subsets: ['hebrew', 'latin']}).fontFamily,
	devanagari: () => notoDeva('normal', {weights, subsets: ['devanagari', 'latin']}).fontFamily,
	thai: () => notoThai('normal', {weights, subsets: ['thai', 'latin']}).fontFamily,
	ja: () => notoJP('normal', {weights: ['700', '800'], subsets: ['japanese', 'latin']}).fontFamily,
	zh: () => notoSC('normal', {weights: ['700', '800'], subsets: ['chinese-simplified', 'latin']}).fontFamily,
	ko: () => notoKR('normal', {weights: ['700', '800'], subsets: ['korean', 'latin']}).fontFamily,
};
const cache = new Map<Script, string>();

export type FontInfo = {fontFamily: string; script: Script; rtl: boolean; nospace: boolean; pageChars: number};

// Latin text uses the preferred design font; other scripts use that script's Noto font.
export const fontFor = (text: string, preferred: FontName = 'Poppins'): FontInfo => {
	const script = detectScript(text);
	let fontFamily: string = FONTS[preferred];
	if (script !== 'latin') {
		if (!cache.has(script)) cache.set(script, loaders[script]());
		fontFamily = cache.get(script)!;
	}
	return {fontFamily, script, rtl: script === 'arabic' || script === 'hebrew', nospace: script === 'ja' || script === 'zh' || script === 'thai', pageChars: script === 'thai' ? 14 : 8};
};
