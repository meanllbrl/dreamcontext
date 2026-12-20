import {AbsoluteFill, getRemotionEnvironment, useVideoConfig} from 'remotion';

// Safe zone that keeps text, logos and faces clear of platform UI (captions bar, buttons, profile row).
// 9:16: x 80–1000, y 285–1635. Other ratios: 10 % top/bottom, 5 % sides.
export const safeBox = (width: number, height: number) => {
	const isStory = Math.abs(width / height - 9 / 16) < 0.02;
	const top = isStory ? height * (285 / 1920) : height * 0.1;
	const side = isStory ? width * (80 / 1080) : width * 0.05;
	return {left: side, right: width - side, top, bottom: height - top, width: width - 2 * side, height: height - 2 * top};
};

export const useSafeBox = () => {
	const {width, height} = useVideoConfig();
	return safeBox(width, height);
};

// Drawn only in Studio, never in a render.
export const SafeZoneGuide: React.FC = () => {
	const box = useSafeBox();
	if (!getRemotionEnvironment().isStudio) return null;
	return (
		<AbsoluteFill style={{pointerEvents: 'none'}}>
			<div style={{position: 'absolute', left: box.left, top: box.top, width: box.width, height: box.height, outline: '4px dashed rgba(255,0,80,.9)'}} />
		</AbsoluteFill>
	);
};
