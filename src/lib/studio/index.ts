/**
 * Every Studio version enters the brain's picture store (plan studio-video C6): no index of its
 * own, no search of its own. An image is recorded as a shrunk copy of itself; a video as ONE
 * picture of four of its frames side by side (plus a poster frame for the Library). Both copies are
 * written to the project root's `.studio/<slug>/`, which the picture store already reads (its read
 * roots never widen), whatever repo the video lives in.
 *
 * The record carries `asset` (slug, kind, version), the prompt and the tags; the newest version is
 * `current` under the subject `studio-<slug>` (an older one `superseded`), which keeps a small copy
 * in the synced `media/files/`. It is described once by the existing path: Haiku only when the
 * recall mode already allows the cloud (`captionAllowed`), else by its words (name, prompt, tags).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnCaptionRun } from '../media/caption.js';
import { markCurrent, recordPicture, updateRecord, type MediaRecord } from '../media/store.js';
import { ensureDir, ensureGitignored, type AssetHome, type StudioAsset } from './asset.js';
import { frameAt, indexStrip, probe, shrink } from './frames.js';
import { patchVersion, type Version } from './versions.js';

export interface IndexInput {
  slug: string;
  title: string;
  asset: StudioAsset;
  home: AssetHome;
  version: Version;
  prompt?: string;
  tags?: string[];
  /** The recall mode lets a picture go to the cloud model (`captionAllowed`). */
  captionAllowed: boolean;
}

export interface Indexed {
  record: MediaRecord;
  /** `.studio/<slug>/index-r5.jpg` etc. (absolute). */
  index: string;
  poster: string;
  durationMs: number | null;
  size: [number, number] | null;
}

export const subjectOf = (slug: string): string => `studio-${slug}`;
export const posterName = (home: AssetHome, n: number): string => `poster-${home.prefix}${n}.jpg`;
export const indexName = (home: AssetHome, n: number): string => `index-${home.prefix}${n}.jpg`;

/** The words a record is described by when no model may see it: name, kind, prompt, tags. */
export function wordsOf(input: Pick<IndexInput, 'title' | 'asset' | 'prompt' | 'tags'>): string {
  const tags = input.tags ?? input.asset.tags ?? [];
  return [
    `Studio ${input.asset.kind}: ${input.title}.`,
    input.prompt ? `Prompt: ${input.prompt.replace(/\s+/g, ' ').trim()}.` : '',
    tags.length ? `Tags: ${tags.join(', ')}.` : '',
  ].filter(Boolean).join(' ');
}

/** Write the index picture(s) of a version and record it in the brain. Throws only on ffmpeg errors. */
export function indexVersion(contextRoot: string, input: IndexInput, opts: { spawnCaption?: boolean } = {}): Indexed {
  const { home, version } = input;
  ensureGitignored(contextRoot);
  ensureDir(home.local);
  const index = join(home.local, indexName(home, version.n));
  const poster = join(home.local, posterName(home, version.n));
  const info = probe(version.file);
  const size: [number, number] | null = info.width && info.height ? [info.width, info.height] : null;
  if (input.asset.kind === 'video') {
    const dur = info.durationMs ?? 4000;
    if (!existsSync(index)) indexStrip(version.file, dur, index);
    if (!existsSync(poster)) {
      const at = Math.min(input.asset.posterMs ?? 1000, Math.max(0, dur - 100));
      const raw = join(home.local, `poster-${home.prefix}${version.n}.png`);
      frameAt(version.file, at, raw);
      shrink(raw, poster, 960);
    }
  } else {
    if (!existsSync(index)) shrink(version.file, index, 2048);
    if (!existsSync(poster)) shrink(version.file, poster, 960);
  }
  patchVersion(home, version.n, { ...(size ? { size } : {}), ...(info.durationMs !== null && input.asset.kind === 'video' ? { durationMs: info.durationMs } : {}) });
  const subject = subjectOf(input.slug);
  const words = wordsOf(input);
  const rec = recordPicture(contextRoot, {
    path: index,
    source: 'agent',
    subjects: [subject, ...(input.tags ?? input.asset.tags ?? [])],
    context: words,
    ...(input.captionAllowed ? {} : { caption: words, captionBy: 'words' as const }),
  });
  if (!rec) throw new Error('the index picture could not be recorded (the media folder is not writable here?)');
  const tags = input.tags ?? input.asset.tags;
  const patched = updateRecord(contextRoot, rec.record.id, (f) => ({
    ...f,
    // The same bytes seen for a second asset keep the first one's address.
    asset: f.asset ?? { slug: input.slug, kind: input.asset.kind, version: version.n },
    ...(input.prompt && !f.prompt ? { prompt: input.prompt.slice(0, 1200) } : {}),
    ...(tags && tags.length ? { tags: [...new Set([...(f.tags ?? []), ...tags])].slice(0, 20) } : {}),
    ...(input.asset.kind === 'video' && info.durationMs !== null ? { durationMs: info.durationMs } : {}),
  })) ?? rec.record;
  const marked = markCurrent(contextRoot, patched.id, subject);
  if (input.captionAllowed && (opts.spawnCaption ?? true)) spawnCaptionRun(contextRoot, true);
  return { record: marked.current, index, poster, durationMs: info.durationMs, size };
}
