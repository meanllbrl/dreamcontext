/**
 * The layer map on disk (plan studio-video C4, P3): read a video's `timeline.json` and write one
 * field of one layer under a lock. The pure parsing and the surgical write are in timeline.ts; this
 * file adds S1 (the map and every `src` stay inside the project, no symlink) and the lock. Used by
 * the Layers route and by a generation whose target is a layer ("Use in layer").
 */
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { acquireFileLockWithin, releaseFileLock } from '../file-lock.js';
import { inside, resolveAssetFile, type AssetHome } from './asset.js';
import { parseTimeline, setLayerField, TimelineError, type Timeline } from './timeline.js';
import { layerCopy, layerView, type LayerView, type ViewCopy } from './view.js';

export type MapRead = { timeline: Timeline; text: string } | { problem: string } | null;

/** The asset's layer map, a problem with it, or null when the video has none. */
export function readLayerMap(home: AssetHome): MapRead {
  if (!home.timeline || !home.project) return null;
  try {
    const st = lstatSync(home.timeline);
    if (st.isSymbolicLink() || !st.isFile()) return { problem: 'the layer map is not a plain file inside the project' };
  } catch {
    return { problem: 'the layer map file is missing' };
  }
  if (!inside(home.project, home.timeline)) return { problem: 'the layer map is outside the project' };
  if (lstatSync(home.timeline).size > 2 * 1024 * 1024) return { problem: 'the layer map is larger than 2 MB' };
  const text = readFileSync(home.timeline, 'utf-8');
  try {
    return { timeline: parseTimeline(text), text };
  } catch (e) {
    return { problem: (e as Error).message };
  }
}

/** Write one field of one layer (C4). A new `src` must be a media file under the project's public/. */
export async function writeLayerField(home: AssetHome, id: string, field: string, value: unknown): Promise<Timeline> {
  const map = readLayerMap(home);
  if (!map) throw new TimelineError('this video has no layer map');
  if ('problem' in map) throw new TimelineError(map.problem);
  if (field === 'src') {
    const layer = map.timeline.layers.find((l) => l.id === id);
    const f = typeof value === 'string' ? resolveAssetFile(home, `public:${value.replace(/^public\//, '')}`) : null;
    if (!f) throw new TimelineError('src is a media file under the project\'s public/ folder');
    const want = layer?.kind === 'audio' ? 'audio' : layer?.kind === 'video' ? 'video' : layer?.kind === 'image' ? 'image' : null;
    if (want && f.media !== want) throw new TimelineError(`the ${layer!.kind} layer takes a${want === 'audio' ? 'n audio' : ` ${want}`} file`);
  }
  const lock = join(dirname(home.timeline!), '.timeline.lock');
  const held = await acquireFileLockWithin(lock, { waitMs: 5_000, staleMs: 30_000, verifyPidLiveness: true });
  if (!held) throw new TimelineError('the layer map is being changed; try again');
  try {
    const text = readFileSync(home.timeline!, 'utf-8');
    const next = setLayerField(text, id, field, value);
    const tmp = `${home.timeline}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, next, 'utf-8');
    renameSync(tmp, home.timeline!);
    return parseTimeline(next);
  } finally {
    releaseFileLock(lock);
  }
}

export interface LayerState {
  view: LayerView;
  copy: ViewCopy;
  timeline?: Timeline;
  /** Each audio layer's file as Studio serves it (Live mix), by layer id. */
  audio?: Record<string, string>;
}

/** What the Layers view draws (C8 layer sub-state), with each audio layer's served URL. */
export function layerState(home: AssetHome, slug: string): LayerState {
  const map = readLayerMap(home);
  if (!map) { const view = layerView({ map: false, drives: false }); return { view, copy: layerCopy(view) }; }
  if ('problem' in map) { const view = layerView({ map: true, drives: false, problem: true }); return { view, copy: layerCopy(view, map.problem) }; }
  const view = layerView({ map: true, drives: map.timeline.drives });
  const audio: Record<string, string> = {};
  for (const l of map.timeline.layers) {
    if (l.kind !== 'audio' || !l.src) continue;
    if (resolveAssetFile(home, `public:${l.src}`)?.media === 'audio') audio[l.id] = `/api/studio/assets/${encodeURIComponent(slug)}/file?path=${encodeURIComponent(`public:${l.src}`)}`;
  }
  return { view, copy: layerCopy(view), timeline: map.timeline, audio };
}
