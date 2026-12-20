/**
 * `design master <flow> <screen> --picture <png> [--picture-dark <png>] [--device tablet|desktop]`
 * (studio-yapi D2, C3): a screen whose body is a picture, the home of a capture of the real app.
 *
 * Invariant: a screen's light and dark pictures are ONE pair of the same pixel size. A rewrite
 * MERGES: the stored areas, `nav` and the theme picture not given are kept; `--no-dark` drops the
 * dark one; a light rewrite at a new size while a dark one is stored is refused unless the call
 * names `--picture-dark` or `--no-dark`. Write order: the files, then the master, then the use
 * cards (one per flow theme scheme), so a rerun completes a half-written screen.
 */
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  pictureBox,
  pictureHtml,
  resolveTheme,
  SIZE_MAX,
  SIZE_MIN,
  type DesignMaster,
  type DeviceLayout,
  type DeviceName,
  type MasterPicture,
} from './design.js';
import { designOf, fitUsesToSize, placeUses, upsertMaster } from './design-ops.js';
import { designWithLibraries } from './design-libraries.js';
import { keepBeforeUpsert } from './design-versions.js';
import { PICTURE_MAX_BYTES } from './design-pictures.js';
import { fileIdFor, imageSize, sniffImageType, writeBoardFile } from './files.js';
import { WhiteboardValidationError } from './errors.js';
import { listWhiteboards, mutateWhiteboard, readWhiteboard } from './store.js';
import type { Whiteboard } from './format.js';

export interface PictureWriteOptions {
  picture?: string;
  pictureDark?: string;
  noDark?: boolean;
  device?: DeviceLayout;
  title?: string;
}

export interface PictureWriteResult {
  flow: string;
  master: string;
  created: boolean;
  size: [number, number];
  density: 1 | 2 | 3;
  px: [number, number];
  dark: 'new' | 'kept' | 'removed' | 'none';
  kept: number | null;
  uses: string[];
  /** Areas that now fall outside the picture (kept, reported `area-outside`). */
  outside: number;
}

interface Pic { id: string; bytes: Buffer; px: [number, number] }

function readPicture(file: string, flag: string): Pic {
  const abs = resolve(file);
  let st;
  try { st = statSync(abs); } catch { throw new WhiteboardValidationError(`${flag} ${file}: no such file`); }
  if (!st.isFile()) throw new WhiteboardValidationError(`${flag} ${file} is not a file`);
  if (st.size > PICTURE_MAX_BYTES) throw new WhiteboardValidationError(`${flag} ${file} is ${st.size} bytes; a screen picture is at most ${PICTURE_MAX_BYTES}`);
  const bytes = readFileSync(abs);
  const mime = sniffImageType(bytes);
  if (!mime) throw new WhiteboardValidationError(`${flag} ${file} is not a PNG, JPEG, GIF or WebP picture`);
  const size = imageSize(bytes, mime);
  if (!size) throw new WhiteboardValidationError(`${flag} ${file}: its pixel size cannot be read`);
  return { id: fileIdFor(bytes), bytes, px: [size.width, size.height] };
}

const samePx = (a: readonly [number, number], b: readonly [number, number]) => a[0] === b[0] && a[1] === b[1];

/** The flow's theme names to place a screen in: the default of each scheme (light, dark); none = the board's default. */
export function schemeThemes(root: string, board: Whiteboard, slug: string): (string | undefined)[] {
  const d = designWithLibraries(root, board, slug);
  if (d.themes.size === 0) return [undefined];
  const names = [d.defaultTheme, ...[...d.themes.keys()].filter((n) => n !== d.defaultTheme)].filter((n): n is string => !!n);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of names) {
    const scheme = resolveTheme(d, n).scheme;
    if (seen.has(scheme)) continue;
    seen.add(scheme);
    out.push(n);
  }
  return out.length ? out : [undefined];
}

/** Write (or rewrite) a picture screen. Refused on a board that is not a flow. */
export async function writePictureScreen(root: string, flow: string, screen: string, opts: PictureWriteOptions): Promise<PictureWriteResult> {
  if (!opts.picture && !opts.pictureDark && !opts.noDark) throw new WhiteboardValidationError('name a picture: --picture <file> (and --picture-dark <file> for its dark shot)');
  if (opts.pictureDark && opts.noDark) throw new WhiteboardValidationError('--picture-dark and --no-dark cannot go together');
  readWhiteboard(root, flow);
  const role = listWhiteboards(root).find((b) => b.slug === flow)?.role ?? null;
  if (role !== 'flow') throw new WhiteboardValidationError(`a picture screen goes on a flow; '${flow}' is ${role === 'system' ? 'the design system' : role ? `a ${role} board` : 'not a design flow'} (design status lists the flows)`);
  const name = opts.device ? `${screen}-${opts.device}` : screen;
  const deviceName: DeviceName = opts.device ?? 'phone';
  const light = opts.picture ? readPicture(opts.picture, '--picture') : null;
  const dark = opts.pictureDark ? readPicture(opts.pictureDark, '--picture-dark') : null;

  // Files first: an id names its bytes for good, so a rerun after a failed master write is safe.
  if (light) writeBoardFile(root, flow, light.id, light.bytes);
  if (dark) writeBoardFile(root, flow, dark.id, dark.bytes);

  let result: PictureWriteResult | null = null;
  await mutateWhiteboard(root, flow, (board) => {
    const cur = designOf(board).masters.get(name)?.master;
    const prev = cur?.picture;
    const lightId = light?.id ?? prev?.light;
    const px = light?.px ?? prev?.px;
    if (!lightId || !px) throw new WhiteboardValidationError(`'${name}' on ${flow} has no light picture yet: give --picture <file> first (--picture-dark needs one of the same pixel size)`);
    let darkId: string | undefined;
    let darkState: PictureWriteResult['dark'];
    if (dark) {
      if (!samePx(dark.px, px)) throw new WhiteboardValidationError(`the dark picture is ${dark.px[0]}x${dark.px[1]} px; the light one is ${px[0]}x${px[1]}: a screen's two themes are one pair of the same size`);
      darkId = dark.id;
      darkState = 'new';
    } else if (opts.noDark) {
      darkId = undefined;
      darkState = prev?.dark ? 'removed' : 'none';
    } else if (prev?.dark) {
      if (light && !samePx(light.px, prev.px)) {
        throw new WhiteboardValidationError(`'${name}' has a dark picture of ${prev.px[0]}x${prev.px[1]} px; the new light one is ${light.px[0]}x${light.px[1]}. Give its dark shot too (--picture-dark <file>) or drop it (--no-dark)`);
      }
      darkId = prev.dark;
      darkState = 'kept';
    } else {
      darkState = 'none';
    }
    const box = pictureBox(px, deviceName);
    if (box.size[1] > SIZE_MAX || box.size[0] > SIZE_MAX) throw new WhiteboardValidationError(`the picture is ${box.size[0]}x${box.size[1]} design px; a screen is at most ${SIZE_MAX} tall (cut it into screens, or use a shorter capture)`);
    if (box.size[0] < SIZE_MIN || box.size[1] < SIZE_MIN) throw new WhiteboardValidationError(`the picture is ${box.size[0]}x${box.size[1]} design px; a screen is at least ${SIZE_MIN} each way`);
    const picture: MasterPicture = { light: lightId, ...(darkId ? { dark: darkId } : {}), density: box.density, px, ...(prev?.areas?.length ? { areas: prev.areas } : {}) };
    const screens = { ...(cur?.screens ?? {}) };
    if (opts.title !== undefined) {
      const t = opts.title.trim();
      const meta = { ...(screens['*'] ?? {}) };
      if (t) meta.title = t; else delete meta.title;
      screens['*'] = meta;
    }
    const master: DesignMaster = {
      ...(cur ?? {}),
      name,
      level: 'screen',
      size: box.size,
      picture,
      ...(Object.keys(screens).length ? { screens } : {}),
      ...(opts.device ? { device: { of: screen, size: opts.device } } : {}),
    };
    const title = opts.title?.trim() || cur?.screens?.['*']?.title || screen;
    const html = pictureHtml(picture, box.size, title);
    const kept = keepBeforeUpsert(root, flow, board, { master, html });
    const up = upsertMaster(board, master, html);
    // A stored fit and an old box give way to the picture's size.
    fitUsesToSize(board, name, box.size);
    // One use per flow theme scheme, when missing (existing cards are kept).
    const have = new Set(board.elements.filter((e) => e.isDeleted !== true).map((e) => {
      const dc = (e.customData as { dc?: { use?: { master?: string; variant?: string; theme?: string; lib?: string } } } | undefined)?.dc;
      return dc?.use && dc.use.master === name && !dc.use.variant && !dc.use.lib ? `t:${dc.use.theme ?? ''}` : null;
    }).filter((k): k is string => !!k));
    const uses: string[] = [];
    const drawn = designWithLibraries(root, board, flow);
    for (const t of schemeThemes(root, board, flow)) {
      if (have.has(`t:${t ?? ''}`)) continue;
      uses.push(...placeUses(board, { master: name, themes: [t], states: [[]], drawn }).ids);
    }
    const outside = (picture.areas ?? []).filter((a) => a.x + a.w > px[0] || a.y + a.h > px[1]).length;
    result = { flow, master: name, created: up.created, size: box.size, density: box.density, px, dark: darkState, kept, uses, outside };
  });
  return result!;
}
