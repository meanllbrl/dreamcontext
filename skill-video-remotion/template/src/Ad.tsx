import {AbsoluteFill, Img, Sequence, staticFile, useVideoConfig} from 'remotion';
import {Audio, Video} from '@remotion/media';
import type {Caption} from '@remotion/captions';
import {Captions, Disclaimer, EndCard, HookText, MusicBed, SafeZoneGuide, TweetCard} from './kit';
import type {AdContent} from './schema';

// Props = content/*.json ITSELF. --props shallow-merges at the TOP level: don't nest under {content:…},
// and to switch a section off in a variant don't delete the key — write null (otherwise the default stays).
// Times are seconds; conversion to frames happens here. A variant = a new JSON, zero code change.
export type AdProps = AdContent & {
	// Filled by calculateMetadata — don't write these in JSON:
	captionsData?: Caption[];
	voWindows?: [number, number][];
};

export const Ad: React.FC<AdProps> = (p) => {
	const {fps} = useVideoConfig();
	const f = (s: number) => Math.round(s * fps);
	const bg = p.background;
	const capFrom = p.captions?.fromSec ?? p.vo?.fromSec ?? 0;
	return (
		<AbsoluteFill style={{backgroundColor: bg.color ?? '#000'}}>
			{bg.video ? (
				<Video src={staticFile(bg.video)} objectFit="cover" style={{width: '100%', height: '100%'}} trimBefore={f(bg.trimBeforeSec ?? 0)} playbackRate={bg.playbackRate ?? 1} muted={bg.muted ?? true} loop />
			) : bg.image ? (
				<Img src={staticFile(bg.image)} style={{width: '100%', height: '100%', objectFit: 'cover'}} />
			) : null}

			{p.hook ? (
				<Sequence name="Hook" from={f(p.hook.fromSec)} durationInFrames={f(p.hook.toSec - p.hook.fromSec)} premountFor={fps}>
					<HookText {...p.hook} />
				</Sequence>
			) : null}

			{p.tweet ? (
				<Sequence name="Post card" from={f(p.tweet.fromSec)} durationInFrames={f(p.tweet.toSec - p.tweet.fromSec)} premountFor={fps}>
					<TweetCard {...p.tweet} />
				</Sequence>
			) : null}

			{p.captionsData?.length ? (
				<Sequence name="Captions" from={f(capFrom)} durationInFrames={f(p.endCard.startSec - capFrom)} layout="none">
					<Captions captions={p.captionsData} maxWords={p.captions?.maxWords} style={p.captions?.style} yRatio={p.captions?.yRatio} />
				</Sequence>
			) : null}

			<Sequence name="End card" from={f(p.endCard.startSec)} durationInFrames={f(p.endCard.durationSec)} premountFor={fps}>
				<EndCard {...p.endCard} video={p.endCard.video ?? undefined} />
			</Sequence>

			{p.vo ? (
				<Sequence name="VO" from={f(p.vo.fromSec ?? 0)} layout="none">
					<Audio src={staticFile(p.vo.src)} volume={p.vo.volume ?? 1} />
				</Sequence>
			) : null}
			{p.music ? <MusicBed {...p.music} voWindows={p.voWindows} /> : null}

			{p.disclaimer ? <Disclaimer {...p.disclaimer} /> : null}
			{p.showSafeZone ? <SafeZoneGuide /> : null}
		</AbsoluteFill>
	);
};
