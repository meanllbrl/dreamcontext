import {Composition, Folder, type CalculateMetadataFunction, staticFile} from 'remotion';
import type {Caption} from '@remotion/captions';
import {Ad, type AdProps} from './Ad';
import {adSchema, type AdContent} from './schema';
import base from '../content/content.json';

// EVERY JSON in content/ becomes its own composition in Studio:
//   content.json → "Ad"      content/v-tweet.json → "Ad-v-tweet"
// A variant is layered over the base at the TOP level (same rule as --props on the CLI).
declare const require: {context: (dir: string, deep: boolean, re: RegExp) => {keys: () => string[]; (k: string): AdContent}};
const ctx = require.context('../content', false, /\.json$/);
const variants = ctx
	.keys()
	.filter((k) => !k.endsWith('/content.json'))
	.map((k) => ({id: `Ad-${k.replace(/^\.\//, '').replace(/\.json$/, '').replace(/[^a-zA-Z0-9-]/g, '-')}`, props: {...(base as AdContent), ...ctx(k)}}));

// VO speech windows: a gap longer than 0.4 s between caption tokens opens a new window → music ducks inside windows.
const toWindows = (captions: Caption[], offsetSec: number): [number, number][] => {
	const out: [number, number][] = [];
	for (const c of captions) {
		const s = offsetSec + c.startMs / 1000;
		const e = offsetSec + c.endMs / 1000;
		const last = out[out.length - 1];
		if (last && s - last[1] < 0.4) last[1] = e;
		else out.push([s, e]);
	}
	return out;
};

// Duration from content (end of the end card) → a long variant never loses its CTA. Caption JSON is read here.
const calculateMetadata: CalculateMetadataFunction<AdProps> = async ({props}) => {
	let captionsData: Caption[] | undefined;
	if (props.captions?.src) {
		const res = await fetch(staticFile(props.captions.src));
		if (!res.ok) throw new Error(`Caption file missing: public/${props.captions.src}`);
		captionsData = (await res.json()) as Caption[];
	}
	const offset = props.captions?.fromSec ?? props.vo?.fromSec ?? 0;
	return {
		durationInFrames: Math.max(1, Math.round((props.endCard.startSec + props.endCard.durationSec) * props.fps)),
		fps: props.fps,
		width: props.width,
		height: props.height,
		props: {...props, captionsData, voWindows: captionsData ? toWindows(captionsData, offset) : []},
	};
};

export const RemotionRoot: React.FC = () => (
	<>
		<Composition id="Ad" component={Ad} schema={adSchema} defaultProps={base as AdProps} calculateMetadata={calculateMetadata} durationInFrames={1} fps={30} width={1080} height={1920} />
		<Folder name="Variants">
			{variants.map((v) => (
				<Composition key={v.id} id={v.id} component={Ad} schema={adSchema} defaultProps={v.props as AdProps} calculateMetadata={calculateMetadata} durationInFrames={1} fps={30} width={1080} height={1920} />
			))}
		</Folder>
	</>
);
