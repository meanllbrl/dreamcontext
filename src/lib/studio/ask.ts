/**
 * A Studio asset's comments as the agent reads them (plan studio-video C2, decision 9): each
 * comment with its place (second, version, point, box), the frame it was left on as a PNG, the
 * region's crop, and (P3) the layers on screen at that second, so the agent fixes what it SEES.
 * Frames are made once per comment and version, in `.studio/<slug>/frames/`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BoardComment } from '../whiteboards/comments.js';
import { ensureDir, isProblem, readStudio, resolveAssetHome } from './asset.js';
import { cropRegion, frameAt } from './frames.js';
import { studioPointer } from './pointer.js';
import { layersAt, parseTimeline, type Timeline } from './timeline.js';
import { listVersions } from './versions.js';

export function fmtTime(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(3).padStart(6, '0')}`;
}

export interface StudioAskPlace { line: string; frame?: string; crop?: string; layers?: string[]; note?: string }

/** For an asset board: the pointer and a function giving each comment's place; null for any other board. */
export function studioCommentPlace(contextRoot: string, slug: string, frontmatter: Record<string, unknown>): { pointer: string; place: (c: BoardComment) => StudioAskPlace } | null {
  if (frontmatter['design-role'] !== 'asset') return null;
  const asset = readStudio(frontmatter, slug);
  if (isProblem(asset)) return { pointer: `Studio asset ${slug}: ${asset.problem} (fix: ${asset.fix})`, place: (c) => ({ line: placeLine(c, 'image') }) };
  const home = resolveAssetHome(contextRoot, slug, asset);
  // Renderable exactly as render.ts decides it: a project folder, an entry and a composition.
  const project = isProblem(home) ? Boolean(asset.composition) : Boolean(home.project && home.entry && home.composition);
  const pointer = studioPointer(contextRoot, asset.kind, slug, { project });
  if (isProblem(home)) return { pointer, place: (c) => ({ line: placeLine(c, asset.kind), note: home.problem }) };
  const versions = listVersions(home);
  let timeline: Timeline | null = null;
  if (home.timeline && existsSync(home.timeline)) { try { timeline = parseTimeline(readFileSync(home.timeline, 'utf-8')); } catch { timeline = null; } }
  return {
    pointer,
    place: (c) => {
      const line = placeLine(c, asset.kind);
      const v = (c.version ? versions.find((x) => x.n === c.version) : undefined) ?? versions[versions.length - 1];
      if (!v) return { line, note: 'no version file yet' };
      const out: StudioAskPlace = { line };
      try {
        const dir = join(home.local, 'frames');
        ensureDir(dir);
        if (asset.kind === 'video') {
          const t = c.t ?? 0;
          const f = join(dir, `${c.id}-${home.prefix}${v.n}.png`);
          if (!existsSync(f)) frameAt(v.file, t, f);
          out.frame = f;
          if (c.w && c.h) {
            const cr = join(dir, `${c.id}-${home.prefix}${v.n}-crop.png`);
            if (!existsSync(cr)) cropRegion(f, { x: c.x, y: c.y, w: c.w, h: c.h }, cr);
            out.crop = cr;
          }
          if (timeline) out.layers = layersAt(timeline, t).map((l) => `${l.id} (${l.kind}${l.name !== l.id ? `, ${l.name}` : ''})`);
        } else {
          out.frame = v.file;
          if (c.w && c.h) {
            const cr = join(dir, `${c.id}-${home.prefix}${v.n}-crop.png`);
            if (!existsSync(cr)) cropRegion(v.file, { x: c.x, y: c.y, w: c.w, h: c.h }, cr);
            out.crop = cr;
          }
        }
      } catch (e) {
        out.note = (e as Error).message;
      }
      return out;
    },
  };
}

function placeLine(c: BoardComment, kind: 'image' | 'video'): string {
  const parts: string[] = [];
  if (kind === 'video' && typeof c.t === 'number') parts.push(`at ${fmtTime(c.t)}`);
  if (c.version) parts.push(`on ${kind === 'video' ? 'r' : 'v'}${c.version}`);
  parts.push(`point (${Math.round(c.x)}, ${Math.round(c.y)})`);
  if (c.w && c.h) parts.push(`box ${Math.round(c.w)}×${Math.round(c.h)}`);
  if (c.layer) parts.push(`layer ${c.layer}`);
  return parts.join(', ');
}
