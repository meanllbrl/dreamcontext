import {Easing, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {fitText} from '@remotion/layout-utils';
import {fontFor, type FontName} from './fonts';
import {useSafeBox} from './safe-zone';

// Text card of the first 1–3 s. Text is fitted to the safe-zone width (overflow impossible);
// the word(s) in `highlight` are painted in the highlight colour.
export type HookTextProps = {
	text: string;
	highlight?: string;
	font?: FontName;
	color?: string;
	highlightColor?: string;
	box?: boolean; // box behind the text (not needed on a plain background, needed over video)
	y?: number; // top edge of the text block (px); default: upper third of the safe zone
	maxFontSize?: number;
};

export const HookText: React.FC<HookTextProps> = ({text, highlight, font = 'Poppins', color = '#fff', highlightColor = '#FFD400', box = false, y, maxFontSize = 96}) => {
	const frame = useCurrentFrame();
	const {fps} = useVideoConfig();
	const safe = useSafeBox();
	const f = fontFor(`${text} ${highlight ?? ''}`, font);
	const fontFamily = f.fontFamily;
	// The longest piece that must fit on one line: the longest word in spaced languages, ~half a line in ja/zh/th.
	const longest = f.nospace ? [...text].slice(0, Math.max(f.pageChars, Math.ceil([...text].length / 2))).join('') : text.split(/\s+/).reduce((a, b) => (b.length > a.length ? b : a), '');
	const byWord = fitText({text: longest, withinWidth: safe.width * 0.9, fontFamily, fontWeight: '800'}).fontSize;
	const fontSize = Math.min(maxFontSize, byWord);
	const words = f.nospace ? [text] : text.split(' ');

	return (
		<div
			style={{
				position: 'absolute',
				left: safe.left,
				width: safe.width,
				top: y ?? safe.top + safe.height * 0.18,
				textAlign: 'center',
				fontFamily,
				direction: f.rtl ? 'rtl' : 'ltr',
				wordBreak: f.nospace ? 'break-all' : 'normal',
				fontWeight: 800,
				fontSize,
				lineHeight: 1.18,
				color,
				opacity: interpolate(frame, [0, 0.25 * fps], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}),
				scale: interpolate(frame, [0, 0.35 * fps], [0.85, 1], {
					extrapolateLeft: 'clamp',
					extrapolateRight: 'clamp',
					easing: Easing.spring({damping: 200}),
					output: 'perceptual-scale',
				}),
				textShadow: box ? undefined : '0 4px 24px rgba(0,0,0,.6)',
			}}
		>
			<span style={{background: box ? 'rgba(0,0,0,.78)' : undefined, padding: box ? '0.12em 0.35em' : undefined, borderRadius: 18, boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone'}}>
				{f.nospace && highlight
					? text.split(highlight).flatMap((part, i, arr) => (i < arr.length - 1 ? [part, <span key={i} style={{color: highlightColor}}>{highlight}</span>] : [part]))
					: words.map((w, i) => (
							<span key={i} style={{color: highlight && highlight.split(' ').includes(w.replace(/[.,!?…؟،]/g, '')) ? highlightColor : undefined}}>
								{w}
								{i < words.length - 1 ? ' ' : ''}
							</span>
						))}
			</span>
		</div>
	);
};
