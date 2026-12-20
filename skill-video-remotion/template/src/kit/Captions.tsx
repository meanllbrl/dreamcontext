import {useMemo} from 'react';
import {Sequence, useCurrentFrame, useVideoConfig} from 'remotion';
import type {Caption, TikTokPage} from '@remotion/captions';
import {fontFor, type FontInfo, type FontName} from './fonts';
import {useSafeBox} from './safe-zone';

// Short-form burned captions. At most `maxWords` words per page (rule: ≤3; rarely +1 when an orphan merges),
// the spoken word is highlighted. `captions` = @remotion/captions Caption[] (milliseconds).
export type CaptionsProps = {
	captions: Caption[];
	maxWords?: number;
	font?: FontName;
	fontSize?: number;
	color?: string;
	activeColor?: string;
	style?: 'box' | 'outline';
	yRatio?: number; // vertical position inside the safe zone (0 = top, 1 = bottom); default 0.62
};

// Paging straight from words (createTikTokStyleCaptions' time window produced one-word orphan pages when it
// collided with word boundaries). New page: when maxWords is reached, at sentence end, or after a pause > 600 ms.
// An orphan single word joins the previous page.
// No-space languages (ja/zh/th): the unit is the character; ~8 chars per page, break on punctuation (、，) or
// a kana→kanji boundary; if ≤3 chars remain before the sentence end, don't split.
const SENT = /[.!?…。！？؟]\s*$/;
const toPages = (captions: Caption[], maxWords: number, f: FontInfo): TikTokPage[] => {
	const max = f.nospace ? f.pageChars : maxWords;
	const groups: Caption[][] = [];
	let cur: Caption[] = [];
	captions.forEach((c, i) => {
		const prev = captions[i - 1];
		if (cur.length && prev && c.startMs - prev.endMs > 600) {
			groups.push(cur);
			cur = [];
		}
		cur.push(c);
		let brk = SENT.test(c.text) || (!f.nospace && cur.length >= max);
		if (f.nospace && !brk) {
			let toEnd = 0;
			while (toEnd < 4 && captions[i + 1 + toEnd] && !SENT.test(captions[i + toEnd].text)) toEnd++;
			const next = captions[i + 1]?.text ?? '';
			const soft = cur.length >= max && /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(c.text) && /\p{Script=Han}/u.test(next);
			brk = toEnd > 3 && ((/[、，,]/.test(c.text) && cur.length >= 3) || soft || cur.length >= max + 4);
		}
		if (brk) {
			groups.push(cur);
			cur = [];
		}
	});
	if (cur.length) groups.push(cur);
	for (let g = groups.length - 1; g > 0; g--) {
		const orphan = groups[g].length === 1 && !SENT.test(groups[g - 1][groups[g - 1].length - 1].text);
		if (orphan && groups[g - 1].length < max + 1) groups.splice(g - 1, 2, [...groups[g - 1], ...groups[g]]);
	}
	return groups.map((g) => ({
		text: g.map((c) => c.text).join(''),
		startMs: g[0].startMs,
		durationMs: g[g.length - 1].endMs - g[0].startMs,
		tokens: g.map((c) => ({text: c.text, fromMs: c.startMs, toMs: c.endMs})),
	}));
};

const Page: React.FC<{page: TikTokPage; f: FontInfo} & Required<Omit<CaptionsProps, 'captions' | 'maxWords' | 'font'>>> = ({page, f, fontSize, color, activeColor, style, yRatio}) => {
	const frame = useCurrentFrame();
	const {fps} = useVideoConfig();
	const safe = useSafeBox();
	const nowMs = page.startMs + (frame / fps) * 1000;
	return (
		<div style={{position: 'absolute', left: safe.left, width: safe.width, top: safe.top + safe.height * yRatio, display: 'flex', justifyContent: 'center'}}>
			<div
				style={{
					fontFamily: f.fontFamily,
					direction: f.rtl ? 'rtl' : 'ltr',
					fontWeight: 800,
					fontSize,
					lineHeight: 1.15,
					whiteSpace: 'pre-wrap',
					textAlign: 'center',
					color,
					background: style === 'box' ? 'rgba(0,0,0,.85)' : undefined,
					padding: style === 'box' ? '0.18em 0.45em' : undefined,
					borderRadius: 16,
					WebkitTextStroke: style === 'outline' ? `${Math.round(fontSize / 12)}px #000` : undefined,
					paintOrder: 'stroke fill',
				}}
			>
				{page.tokens.map((t, i) => (
					<span key={`${t.fromMs}-${i}`} style={{color: t.fromMs <= nowMs && t.toMs > nowMs ? activeColor : undefined}}>
						{t.text}
					</span>
				))}
			</div>
		</div>
	);
};

export const Captions: React.FC<CaptionsProps> = ({captions, maxWords = 3, font = 'Poppins', fontSize = 72, color = '#fff', activeColor = '#FFD400', style = 'box', yRatio = 0.62}) => {
	const {fps} = useVideoConfig();
	const f = useMemo(() => fontFor(captions.map((c) => c.text).join(' '), font), [captions, font]);
	const pages = useMemo(() => toPages(captions, maxWords, f), [captions, maxWords, f]);
	return (
		<>
			{pages.map((page, i) => {
				const next = pages[i + 1];
				const from = Math.round((page.startMs / 1000) * fps);
				const end = Math.round(((next ? next.startMs : page.startMs + page.durationMs) / 1000) * fps);
				if (end <= from) return null;
				return (
					<Sequence key={i} from={from} durationInFrames={end - from} layout="none" name={`Caption ${i + 1}`}>
						<Page page={page} f={f} fontSize={fontSize} color={color} activeColor={activeColor} style={style} yRatio={yRatio} />
					</Sequence>
				);
			})}
		</>
	);
};
