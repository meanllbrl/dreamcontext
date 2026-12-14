/**
 * Picture screens (studio-yapi C2): a picture master's `<img data-dc-picture>` has no `src`; every
 * server renderer (Studio's card page, covers, shots) fills it here with the bytes stored in the
 * flow board's `files/` (read through the board file reader: raster only, lstat + realpath
 * contained), as a `data:` URL, after expansion. A file id is the picture's content hash, so the
 * encoded text is cached by id.
 */
import { inlinePictures, pictureIds } from './design.js';
import { readBoardFile } from './files.js';

/** The largest picture a screen takes (C2): a capture is a few hundred KB; 8 MB is far past any. */
export const PICTURE_MAX_BYTES = 8 * 1024 * 1024;

const CACHE_MAX = 48;
const cache = new Map<string, string>();

/** One stored picture of a board as a `data:` URL, or null when it is not there. */
export function pictureDataUrl(root: string, slug: string, id: string): string | null {
  const key = `${root}\u0000${slug}\u0000${id}`;
  const hit = cache.get(key);
  if (hit !== undefined) { cache.delete(key); cache.set(key, hit); return hit; }
  let url: string;
  try {
    const { bytes, mimeType } = readBoardFile(root, slug, id);
    url = `data:${mimeType};base64,${bytes.toString('base64')}`;
  } catch {
    return null;
  }
  cache.set(key, url);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return url;
}

/** An expanded page body with its pictures filled (unchanged when it draws none). */
export function inlineBoardPictures(root: string, slug: string, body: string, scheme: 'light' | 'dark'): string {
  if (!body.includes('data-dc-picture')) return body;
  return inlinePictures(body, scheme, (id) => pictureDataUrl(root, slug, id));
}

/** The picture ids of a body that are missing from the board (a `picture-missing` problem). */
export function missingPictures(root: string, slug: string, body: string): string[] {
  return pictureIds(body).filter((id) => pictureDataUrl(root, slug, id) === null);
}
