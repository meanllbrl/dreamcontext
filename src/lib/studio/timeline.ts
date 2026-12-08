/**
 * The layer map (plan studio-video C4, P3): `timeline.json` beside a Remotion project lists the
 * video's layers and their times, because the code computes them and nothing can read them
 * statically. Pure: parse, the layers at a second, and a surgical write of one field.
 *
 *   { "version": 1, "drives": true, "unmappedAudio": false, "fps": 30, "size": [1080, 1920],
 *     "durationInFrames": 450,
 *     "layers": [{ "id": "music", "kind": "audio", "name": "Music", "from": 0, "dur": 450,
 *                  "src": "music/bed.mp3", "volume": 0.6 }] }
 *
 * `drives: true` means the code READS this file: Studio may then write `hidden`, `muted`, `volume`
 * and `src` (and only those, type-checked, `src` only under the project's `public/`). With
 * `drives: false` the map only describes the video and Studio writes nothing.
 */

export type LayerKind = 'video' | 'image' | 'text' | 'audio';
export const LAYER_KINDS: readonly LayerKind[] = ['video', 'image', 'text', 'audio'];
export const WRITABLE_FIELDS = ['hidden', 'muted', 'volume', 'src'] as const;
export type WritableField = (typeof WRITABLE_FIELDS)[number];

export interface Layer {
  id: string;
  kind: LayerKind;
  name: string;
  /** First frame and length in frames. */
  from: number;
  dur: number;
  /** A file under the project's `public/` (relative to it). */
  src?: string;
  /** Seconds into the source a clip starts at. */
  trim?: number;
  text?: string;
  volume?: number;
  muted?: boolean;
  hidden?: boolean;
  /** How it was made (a prompt, a model), free text. */
  gen?: string;
  /** For audio: voice | music | sfx (the row it sits on). */
  role?: string;
}

export interface Timeline {
  version: 1;
  drives: boolean;
  unmappedAudio?: boolean;
  fps: number;
  size: [number, number];
  durationInFrames: number;
  layers: Layer[];
}

export class TimelineError extends Error {}

const ID_RE = /^[a-z0-9_-]{1,64}$/;

function safeSrc(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim().replace(/\\/g, '/').replace(/^public\//, '');
  if (!t || t.includes('\0') || t.startsWith('/') || t.startsWith('~') || /^[a-z]+:/i.test(t)) return null;
  if (t.split('/').some((p) => p === '..' || p === '')) return null;
  return t;
}

/** The map from its text, or a TimelineError saying what is wrong. Unknown fields are ignored. */
export function parseTimeline(text: string): Timeline {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new TimelineError(`timeline.json is not JSON: ${(e as Error).message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TimelineError('timeline.json is not an object');
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) throw new TimelineError('timeline.json needs "version": 1');
  const fps = typeof o.fps === 'number' && o.fps > 0 && o.fps <= 240 ? o.fps : null;
  if (!fps) throw new TimelineError('timeline.json needs "fps"');
  const dif = typeof o.durationInFrames === 'number' && o.durationInFrames > 0 ? Math.round(o.durationInFrames) : null;
  if (!dif) throw new TimelineError('timeline.json needs "durationInFrames"');
  const size: [number, number] = Array.isArray(o.size) && o.size.length === 2 && o.size.every((n) => typeof n === 'number' && n > 0) ? [o.size[0] as number, o.size[1] as number] : [1080, 1920];
  if (!Array.isArray(o.layers)) throw new TimelineError('timeline.json needs "layers": [...]');
  const layers: Layer[] = [];
  const seen = new Set<string>();
  for (const l of o.layers) {
    if (!l || typeof l !== 'object') continue;
    const r = l as Record<string, unknown>;
    if (typeof r.id !== 'string' || !ID_RE.test(r.id) || seen.has(r.id)) continue;
    if (!LAYER_KINDS.includes(r.kind as LayerKind)) continue;
    const from = typeof r.from === 'number' && r.from >= 0 ? Math.round(r.from) : 0;
    const dur = typeof r.dur === 'number' && r.dur > 0 ? Math.round(r.dur) : dif - from;
    seen.add(r.id);
    const layer: Layer = { id: r.id, kind: r.kind as LayerKind, name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 80) : r.id, from, dur };
    const src = safeSrc(r.src);
    if (src) layer.src = src;
    if (typeof r.trim === 'number' && r.trim >= 0) layer.trim = r.trim;
    if (typeof r.text === 'string') layer.text = r.text.slice(0, 400);
    if (typeof r.volume === 'number' && r.volume >= 0 && r.volume <= 2) layer.volume = r.volume;
    if (r.muted === true) layer.muted = true;
    if (r.hidden === true) layer.hidden = true;
    if (typeof r.gen === 'string') layer.gen = r.gen.slice(0, 400);
    if (typeof r.role === 'string' && ['voice', 'music', 'sfx'].includes(r.role)) layer.role = r.role;
    layers.push(layer);
  }
  return { version: 1, drives: o.drives === true, ...(o.unmappedAudio === true ? { unmappedAudio: true } : {}), fps, size, durationInFrames: dif, layers };
}

/** The layers on screen (or sounding) at `tMs`, not hidden. */
export function layersAt(tl: Timeline, tMs: number): Layer[] {
  const f = Math.floor((tMs / 1000) * tl.fps);
  return tl.layers.filter((l) => !l.hidden && f >= l.from && f < l.from + l.dur);
}

/** The row a layer sits on in the Layers view: Video, Text, Image, Voice, Music, Sound effects. */
export function layerRow(l: Layer): 'Video' | 'Text' | 'Image' | 'Voice' | 'Music' | 'Sound effects' {
  if (l.kind === 'video') return 'Video';
  if (l.kind === 'text') return 'Text';
  if (l.kind === 'image') return 'Image';
  if (l.role === 'voice') return 'Voice';
  if (l.role === 'sfx') return 'Sound effects';
  return 'Music';
}

function checkValue(field: WritableField, value: unknown): unknown {
  if (field === 'hidden' || field === 'muted') {
    if (typeof value !== 'boolean') throw new TimelineError(`${field} is true or false`);
    return value;
  }
  if (field === 'volume') {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 2) throw new TimelineError('volume is a number from 0 to 2');
    return Math.round(value * 100) / 100;
  }
  const src = safeSrc(value);
  if (!src) throw new TimelineError('src is a file under the project\'s public/ folder');
  return src;
}

/** Where a JSON value sits in the text, and (objects, arrays) where its members sit. */
interface Span {
  start: number;
  end: number;
  /** Object members in order, each with its key's start and its value's span. */
  members?: { key: string; keyStart: number; value: Span }[];
  items?: Span[];
}

/** Spans of an already valid JSON text (parseTimeline ran JSON.parse first). */
function spanOf(text: string, at: number): Span {
  const ws = (i: number): number => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
    return i;
  };
  const str = (i: number): number => {
    i++;
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    return i + 1;
  };
  const value = (i0: number): Span => {
    const i = ws(i0);
    const c = text[i];
    if (c === '"') return { start: i, end: str(i) };
    if (c === '{') {
      const members: NonNullable<Span['members']> = [];
      let j = ws(i + 1);
      while (text[j] !== '}') {
        const keyEnd = str(j);
        const key = JSON.parse(text.slice(j, keyEnd)) as string;
        const v = value(ws(keyEnd) + 1);
        members.push({ key, keyStart: j, value: v });
        j = ws(v.end);
        if (text[j] === ',') j = ws(j + 1);
      }
      return { start: i, end: j + 1, members };
    }
    if (c === '[') {
      const items: Span[] = [];
      let j = ws(i + 1);
      while (text[j] !== ']') {
        const v = value(j);
        items.push(v);
        j = ws(v.end);
        if (text[j] === ',') j = ws(j + 1);
      }
      return { start: i, end: j + 1, items };
    }
    let j = i;
    while (j < text.length && !/[\s,}\]]/.test(text[j]!)) j++;
    return { start: i, end: j };
  };
  return value(at);
}

/**
 * Write ONE field of ONE layer into the map's own text, byte-surgically: a key the layer has gets
 * only its value replaced; a missing key goes in front of the layer's first key, on that key's own
 * line. Whatever the file's formatting, the diff is one line. Refused on a `drives: false` map, on
 * any other field and on a wrong type.
 */
export function setLayerField(text: string, id: string, field: string, value: unknown): string {
  const tl = parseTimeline(text);
  if (!tl.drives) throw new TimelineError('this layer map does not drive the video ("drives": false): ask Claude to change the code');
  if (!(WRITABLE_FIELDS as readonly string[]).includes(field)) throw new TimelineError(`only ${WRITABLE_FIELDS.join(', ')} can be changed here`);
  if (!tl.layers.some((l) => l.id === id)) throw new TimelineError(`no layer '${id}' in the map`);
  const v = JSON.stringify(checkValue(field as WritableField, value));
  const root = spanOf(text, 0);
  // JSON.parse keeps the LAST of duplicate keys: find what it read.
  const last = <T extends { key: string }>(list: T[] | undefined, key: string): T | undefined =>
    [...(list ?? [])].reverse().find((m) => m.key === key);
  const layers = last(root.members, 'layers')?.value.items ?? [];
  const layer = layers.find((l) => {
    const idSpan = last(l.members, 'id')?.value;
    return idSpan && JSON.parse(text.slice(idSpan.start, idSpan.end)) === id;
  });
  if (!layer) throw new TimelineError(`no layer '${id}' in the map`);
  const had = last(layer.members, field);
  if (had) return text.slice(0, had.value.start) + v + text.slice(had.value.end);
  const first = layer.members?.[0];
  if (first) return `${text.slice(0, first.keyStart)}${JSON.stringify(field)}: ${v}, ${text.slice(first.keyStart)}`;
  return `${text.slice(0, layer.start + 1)}${JSON.stringify(field)}: ${v}${text.slice(layer.start + 1)}`;
}
