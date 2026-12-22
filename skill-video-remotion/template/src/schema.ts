import {z} from 'zod';
import {zColor, zTextarea} from '@remotion/zod-types';

// Studio's Props form (⌘J → Props) is generated from this schema. If you add a field to the JSON, add it here.
// Sections are `.nullable()`: a variant switches one off with null (deleting the key isn't enough because of shallow-merge).
const font = z.enum(['Poppins', 'Inter', 'Roboto', 'Montserrat']);
const sec = z.number().min(0).step(0.1);

export const adSchema = z.object({
	width: z.number().int(),
	height: z.number().int(),
	fps: z.number().int().min(1).max(60),
	background: z.object({
		video: z.string().optional(),
		image: z.string().optional(),
		color: zColor().optional(),
		trimBeforeSec: sec.optional(),
		playbackRate: z.number().min(0.25).max(4).step(0.05).optional(),
		muted: z.boolean().optional(),
	}),
	hook: z
		.object({
			text: zTextarea(),
			highlight: z.string().optional(),
			font: font.optional(),
			color: zColor().optional(),
			highlightColor: zColor().optional(),
			box: z.boolean().optional(),
			y: z.number().optional(),
			maxFontSize: z.number().min(24).max(160).optional(),
			fromSec: sec,
			toSec: sec,
		})
		.nullable()
		.optional(),
	tweet: z
		.object({
			name: z.string(),
			handle: z.string(),
			text: zTextarea(),
			avatar: z.string().optional(),
			likes: z.string().optional(),
			zoom: z.boolean().optional(),
			theme: z.enum(['light', 'dark']).optional(),
			fromSec: sec,
			toSec: sec,
		})
		.nullable()
		.optional(),
	vo: z.object({src: z.string(), fromSec: sec.optional(), volume: z.number().min(0).max(2).step(0.05).optional()}).nullable().optional(),
	captions: z
		.object({
			src: z.string(),
			fromSec: sec.optional(),
			maxWords: z.number().int().min(1).max(6).optional(),
			style: z.enum(['box', 'outline']).optional(),
			yRatio: z.number().min(0).max(1).step(0.01).optional(),
		})
		.nullable()
		.optional(),
	music: z
		.object({
			src: z.string(),
			volume: z.number().min(0).max(1).step(0.01).optional(),
			duckTo: z.number().min(0).max(1).step(0.01).optional(),
			trimBeforeSec: sec.optional(),
		})
		.nullable()
		.optional(),
	endCard: z.object({
		startSec: sec,
		durationSec: sec,
		video: z.string().nullable().optional(),
		logo: z.string().optional(),
		title: zTextarea().optional(),
		cta: z.string().optional(),
		background: zColor().optional(),
		accent: zColor().optional(),
		font: font.optional(),
	}),
	disclaimer: z
		.object({
			image: z.string().optional(),
			text: z.string().optional(),
		})
		.nullable()
		.optional(),
	showSafeZone: z.boolean(),
});

export type AdContent = z.infer<typeof adSchema>;
