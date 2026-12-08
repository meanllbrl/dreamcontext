/**
 * The generation catalog (plan studio-video decision 14, C9): fal only in v1, two models per kind,
 * fixed in code. Each model's parameters were written from its schema, read with fal's free schema
 * call (`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=<id>`) on 2026-12-08; only the
 * parameters that drive cost or result are exposed, each with its type and range. Prices are a
 * dated table (`PRICES_AS_OF`), and every card says "estimate": fal changes prices.
 *
 * A price is ALWAYS computed here, from the validated parameters; a price written in a proposal
 * file is never read.
 */

export type GenKind = 'image' | 'image-edit' | 'video' | 'audio';
export const PRICES_AS_OF = '2026-12-08';
/**
 * How many outputs one run may ask for: a run keeps ONE result (one version, one asset or one layer
 * file), so a price never counts an image that would be thrown away. Raise it only together with
 * `resultUrl` and the run keeping every output.
 */
export const KEPT_OUTPUTS = 1;

export interface ParamSpec {
  type: 'enum' | 'int' | 'number' | 'string';
  enum?: readonly string[];
  min?: number;
  max?: number;
  default: string | number;
  label: string;
}

export interface Price { unit: number; unitLabel: string; qty: number; qtyLabel: string; total: number }

export interface GenModel {
  id: string;
  kind: GenKind;
  label: string;
  /** fal endpoint id (queue.fal.run/<endpoint>). */
  endpoint: string;
  params: Readonly<Record<string, ParamSpec>>;
  /** How references go to fal: none, a list of images, or one image. */
  refs: 'none' | 'image_urls' | 'image_url';
  refsMin: number;
  refsMax: number;
  /** Where the prompt goes in the input (`prompt`, or `text` for speech). */
  promptField: 'prompt' | 'text';
  price: (params: Record<string, string | number>, prompt: string) => Price;
  /** What the result is. */
  output: 'image' | 'video' | 'audio';
  note?: string;
}

const ASPECT = ['9:16', '4:5', '1:1', '16:9', '3:4', '4:3', '2:3', '3:2', '21:9', '5:4'] as const;
const usd = (n: number) => Math.round(n * 10000) / 10000;

const FLUX_SIZES: Record<string, [number, number]> = {
  portrait_16_9: [576, 1024], portrait_4_3: [768, 1024], square: [512, 512], square_hd: [1024, 1024], landscape_4_3: [1024, 768], landscape_16_9: [1024, 576],
};

export const MODELS: readonly GenModel[] = [
  {
    id: 'nano-banana', kind: 'image', label: 'Nano Banana', endpoint: 'fal-ai/nano-banana', output: 'image',
    params: {
      aspect_ratio: { type: 'enum', enum: ASPECT, default: '9:16', label: 'Aspect' },
      num_images: { type: 'int', min: 1, max: KEPT_OUTPUTS, default: 1, label: 'Images' },
    },
    refs: 'none', refsMin: 0, refsMax: 0, promptField: 'prompt',
    price: (p) => { const q = Number(p.num_images ?? 1); return { unit: 0.0398, unitLabel: 'per image', qty: q, qtyLabel: `${q} image${q > 1 ? 's' : ''}`, total: usd(0.0398 * q) }; },
  },
  {
    id: 'flux-schnell', kind: 'image', label: 'FLUX schnell (draft)', endpoint: 'fal-ai/flux/schnell', output: 'image',
    params: {
      image_size: { type: 'enum', enum: Object.keys(FLUX_SIZES), default: 'portrait_16_9', label: 'Size' },
      num_images: { type: 'int', min: 1, max: KEPT_OUTPUTS, default: 1, label: 'Images' },
    },
    refs: 'none', refsMin: 0, refsMax: 0, promptField: 'prompt',
    price: (p) => {
      const [w, h] = FLUX_SIZES[String(p.image_size)] ?? [1024, 1024];
      const mp = Math.ceil((w * h) / 1_000_000);
      const q = Number(p.num_images ?? 1);
      return { unit: usd(0.003 * mp), unitLabel: `per image (${mp} MP)`, qty: q, qtyLabel: `${q} image${q > 1 ? 's' : ''}`, total: usd(0.003 * mp * q) };
    },
  },
  {
    id: 'nano-banana-edit', kind: 'image-edit', label: 'Nano Banana edit', endpoint: 'fal-ai/nano-banana/edit', output: 'image',
    params: { num_images: { type: 'int', min: 1, max: KEPT_OUTPUTS, default: 1, label: 'Images' } },
    refs: 'image_urls', refsMin: 1, refsMax: 4, promptField: 'prompt',
    note: 'Edits by instruction: "change only X, keep everything else identical".',
    price: (p) => { const q = Number(p.num_images ?? 1); return { unit: 0.0398, unitLabel: 'per image', qty: q, qtyLabel: `${q} image${q > 1 ? 's' : ''}`, total: usd(0.0398 * q) }; },
  },
  {
    id: 'seedream-edit', kind: 'image-edit', label: 'Seedream 4 edit', endpoint: 'fal-ai/bytedance/seedream/v4/edit', output: 'image',
    params: { num_images: { type: 'int', min: 1, max: KEPT_OUTPUTS, default: 1, label: 'Images' } },
    refs: 'image_urls', refsMin: 1, refsMax: 4, promptField: 'prompt',
    price: (p) => { const q = Number(p.num_images ?? 1); return { unit: 0.03, unitLabel: 'per image', qty: q, qtyLabel: `${q} image${q > 1 ? 's' : ''}`, total: usd(0.03 * q) }; },
  },
  {
    id: 'hailuo-02', kind: 'video', label: 'Hailuo 02 (text to video)', endpoint: 'fal-ai/minimax/hailuo-02/standard/text-to-video', output: 'video',
    params: { duration: { type: 'enum', enum: ['6', '10'], default: '6', label: 'Seconds' } },
    refs: 'none', refsMin: 0, refsMax: 0, promptField: 'prompt',
    price: (p) => { const s = Number(p.duration ?? 6); return { unit: 0.045, unitLabel: 'per second', qty: s, qtyLabel: `${s} s`, total: usd(0.045 * s) }; },
  },
  {
    id: 'kling-21-i2v', kind: 'video', label: 'Kling 2.1 (image to video)', endpoint: 'fal-ai/kling-video/v2.1/standard/image-to-video', output: 'video',
    params: { duration: { type: 'enum', enum: ['5', '10'], default: '5', label: 'Seconds' } },
    refs: 'image_url', refsMin: 1, refsMax: 1, promptField: 'prompt',
    price: (p) => { const s = Number(p.duration ?? 5); return { unit: 0.05, unitLabel: 'per second', qty: s, qtyLabel: `${s} s`, total: usd(0.05 * s) }; },
  },
  {
    id: 'elevenlabs-tts', kind: 'audio', label: 'ElevenLabs voice', endpoint: 'fal-ai/elevenlabs/tts/multilingual-v2', output: 'audio',
    params: {
      voice: { type: 'enum', enum: ['Rachel', 'Aria', 'Sarah', 'Roger', 'George', 'Charlie'], default: 'Rachel', label: 'Voice' },
      speed: { type: 'number', min: 0.7, max: 1.2, default: 1, label: 'Speed' },
    },
    refs: 'none', refsMin: 0, refsMax: 0, promptField: 'text',
    price: (_p, prompt) => { const c = prompt.length; return { unit: 0.1, unitLabel: 'per 1,000 characters', qty: c, qtyLabel: `${c} characters`, total: usd((0.1 * c) / 1000) }; },
  },
];

/** The default model of each kind (the first). */
export function defaultModel(kind: GenKind): GenModel {
  return MODELS.find((m) => m.kind === kind)!;
}

export function modelById(id: string): GenModel | null {
  return MODELS.find((m) => m.id === id) ?? null;
}

/** The other model of the same kind when it is cheaper for the same job, with its total. */
export function cheaperOption(model: GenModel, params: Record<string, string | number>, prompt: string): { id: string; label: string; total: number } | null {
  let best: { id: string; label: string; total: number } | null = null;
  const mine = model.price(params, prompt).total;
  for (const m of MODELS) {
    if (m.id === model.id || m.kind !== model.kind) continue;
    const p = defaultsFor(m);
    for (const k of Object.keys(m.params)) if (k in params) {
      const v = checkParam(m.params[k]!, params[k]);
      if (v !== null) p[k] = v;
    }
    const total = m.price(p, prompt).total;
    if (total < mine && (!best || total < best.total)) best = { id: m.id, label: m.label, total };
  }
  return best;
}

export function defaultsFor(m: GenModel): Record<string, string | number> {
  return Object.fromEntries(Object.entries(m.params).map(([k, s]) => [k, s.default]));
}

/** A parameter's value when it fits its spec, else null. */
export function checkParam(spec: ParamSpec, v: unknown): string | number | null {
  if (spec.type === 'enum') { const s = String(v); return spec.enum!.includes(s) ? s : null; }
  if (spec.type === 'string') return typeof v === 'string' && v.length <= 200 ? v : null;
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return null;
  if (spec.type === 'int' && !Number.isInteger(n)) return null;
  if (spec.min !== undefined && n < spec.min) return null;
  if (spec.max !== undefined && n > spec.max) return null;
  return n;
}
