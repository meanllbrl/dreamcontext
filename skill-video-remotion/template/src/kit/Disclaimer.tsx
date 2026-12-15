import {AbsoluteFill, Img, staticFile} from 'remotion';
import {fontFor} from './fonts';
import {useSafeBox} from './safe-zone';

// Optional legal / AI-generated notice. ALWAYS the top layer, exactly one, never painted into the artwork.
// `image`: a transparent full-frame PNG at the video's size in public/ (preferred when a standard notice exists).
// `text`: a short line in the content's language, drawn small at the bottom edge of the safe zone.
export type DisclaimerProps = {image?: string; text?: string};

export const Disclaimer: React.FC<DisclaimerProps> = ({image, text}) => {
	const safe = useSafeBox();
	if (image) {
		return (
			<AbsoluteFill style={{pointerEvents: 'none'}}>
				<Img src={staticFile(image)} style={{width: '100%', height: '100%'}} />
			</AbsoluteFill>
		);
	}
	if (!text) return null;
	const f = fontFor(text, 'Inter');
	return (
		<AbsoluteFill style={{pointerEvents: 'none'}}>
			<div
				style={{
					position: 'absolute',
					left: safe.left,
					width: safe.width,
					top: safe.bottom - 48,
					textAlign: 'center',
					fontFamily: f.fontFamily,
					direction: f.rtl ? 'rtl' : 'ltr',
					fontSize: 26,
					fontWeight: 400,
					color: 'rgba(255,255,255,.85)',
					textShadow: '0 1px 4px rgba(0,0,0,.8)',
				}}
			>
				{text}
			</div>
		</AbsoluteFill>
	);
};
