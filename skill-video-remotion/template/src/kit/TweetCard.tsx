import {Easing, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import {fontFor} from './fonts';
import {useSafeBox} from './safe-zone';

// Social-post hook card (post hook / slow-zoom post / post over avatar).
// No real platform logo or verification badge is copied — generic look only.
export type TweetCardProps = {
	name: string;
	handle: string;
	text: string;
	avatar?: string; // file in public/
	likes?: string;
	zoom?: boolean; // card slowly zooms in
	theme?: 'light' | 'dark';
};

export const TweetCard: React.FC<TweetCardProps> = ({name, handle, text, avatar, likes = '12.4K', zoom = false, theme = 'light'}) => {
	const frame = useCurrentFrame();
	const {fps, durationInFrames} = useVideoConfig();
	const safe = useSafeBox();
	const dark = theme === 'dark';
	const f = fontFor(`${name} ${text}`, 'Inter');
	return (
		<div
			style={{
				position: 'absolute',
				left: safe.left + 20,
				width: safe.width - 40,
				top: safe.top + safe.height * 0.22,
				background: dark ? '#15181c' : '#fff',
				color: dark ? '#e7e9ea' : '#0f1419',
				borderRadius: 36,
				padding: 44,
				boxShadow: '0 24px 80px rgba(0,0,0,.35)',
				fontFamily: f.fontFamily,
				translate: interpolate(frame, [0, 0.4 * fps], ['0px 80px', '0px 0px'], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.bezier(0.16, 1, 0.3, 1)}),
				opacity: interpolate(frame, [0, 0.25 * fps], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}),
				scale: zoom
					? interpolate(frame, [0, durationInFrames], [1, 1.12], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', output: 'perceptual-scale'})
					: undefined,
			}}
		>
			<div style={{display: 'flex', alignItems: 'center', gap: 24}}>
				{avatar ? (
					<Img src={staticFile(avatar)} style={{width: 104, height: 104, borderRadius: 999, objectFit: 'cover'}} />
				) : (
					<div style={{width: 104, height: 104, borderRadius: 999, background: '#8b98a5'}} />
				)}
				<div>
					<div style={{fontSize: 40, fontWeight: 800}}>{name}</div>
					<div style={{fontSize: 34, color: '#71767b'}}>@{handle}</div>
				</div>
			</div>
			<div style={{fontSize: 50, lineHeight: 1.3, marginTop: 30, whiteSpace: 'pre-wrap', direction: f.rtl ? 'rtl' : 'ltr'}}>{text}</div>
			<div style={{fontSize: 32, color: '#71767b', marginTop: 30}}>♥ {likes}</div>
		</div>
	);
};
