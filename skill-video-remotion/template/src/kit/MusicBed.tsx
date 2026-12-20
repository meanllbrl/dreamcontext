import {interpolate, staticFile, useVideoConfig} from 'remotion';
import {Audio} from '@remotion/media';

// Music bed: ducks while the VO speaks, fades at the end. Sources must be normalized
// (VO −16, music −18 LUFS); then the bed sits at ~0.6 and ×0.65 under VO
// (harder ducking produced "music too quiet" complaints).
// VO windows are [start, end] in seconds. The music CONTINUES through the end card.
export type MusicBedProps = {
	src: string;
	volume?: number; // level when no VO
	duckTo?: number; // level while the VO speaks
	voWindows?: [number, number][];
	fadeOutSec?: number;
	trimBeforeSec?: number; // start the track at this second (to land its drop on the hook)
};

export const MusicBed: React.FC<MusicBedProps> = ({src, volume = 0.6, duckTo = volume * 0.65, voWindows = [], fadeOutSec = 1.5, trimBeforeSec = 0}) => {
	const {fps, durationInFrames} = useVideoConfig();
	const ramp = 0.25 * fps;
	return (
		<Audio
			src={staticFile(src)}
			trimBefore={Math.round(trimBeforeSec * fps)}
			volume={(f) => {
				let v = volume;
				for (const [a, b] of voWindows) {
					const s = a * fps;
					const e = b * fps;
					if (f >= s - ramp && f <= e + ramp) {
						v = Math.min(v, interpolate(f, [s - ramp, s, e, e + ramp], [volume, duckTo, duckTo, volume], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}));
					}
				}
				const fade = interpolate(f, [durationInFrames - fadeOutSec * fps, durationInFrames], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
				return v * fade;
			}}
		/>
	);
};
