import {AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import {Video} from '@remotion/media';
import {fontFor, type FontName} from './fonts';
import {useSafeBox} from './safe-zone';

// Closing card. If a ready closing video exists (`video`), only it plays — the right file per language.
// Otherwise a generated CTA: logo + title + button. Rule: the end card enters AFTER the VO and captions end.
export type EndCardProps = {
	video?: string;
	logo?: string;
	title?: string;
	cta?: string;
	background?: string;
	accent?: string;
	font?: FontName;
};

export const EndCard: React.FC<EndCardProps> = ({video, logo, title, cta, background = '#0b0b14', accent = '#FFD400', font = 'Poppins'}) => {
	const frame = useCurrentFrame();
	const {fps} = useVideoConfig();
	const safe = useSafeBox();
	if (video) return <Video src={staticFile(video)} objectFit="cover" style={{width: '100%', height: '100%'}} />;
	const f = fontFor(`${title ?? ''} ${cta ?? ''}`, font);
	const inAt = (s: number) => ({
		opacity: interpolate(frame, [s * fps, (s + 0.3) * fps], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}),
		translate: interpolate(frame, [s * fps, (s + 0.4) * fps], ['0px 40px', '0px 0px'], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.bezier(0.16, 1, 0.3, 1)}),
	});
	return (
		<AbsoluteFill style={{background, alignItems: 'center', justifyContent: 'center', fontFamily: f.fontFamily, direction: f.rtl ? 'rtl' : 'ltr'}}>
			<div style={{width: safe.width, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 56}}>
				{logo ? <Img src={staticFile(logo)} style={{maxWidth: safe.width * 0.55, maxHeight: 260, objectFit: 'contain', ...inAt(0)}} /> : null}
				{title ? <div style={{fontSize: 76, fontWeight: 800, color: '#fff', textAlign: 'center', lineHeight: 1.15, whiteSpace: 'pre-line', ...inAt(0.2)}}>{title}</div> : null}
				{cta ? (
					<div
						style={{
							fontSize: 56,
							fontWeight: 800,
							color: '#111',
							background: accent,
							padding: '30px 72px',
							borderRadius: 999,
							...inAt(0.45),
							scale: interpolate(frame % fps, [0, fps / 2, fps], [1, 1.05, 1], {easing: Easing.bezier(0.45, 0, 0.55, 1)}),
						}}
					>
						{cta}
					</div>
				) : null}
			</div>
		</AbsoluteFill>
	);
};
