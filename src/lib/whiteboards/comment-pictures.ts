/**
 * Pictures in a comment or a reply (Studio's composer). The composer uploads them the way the chat
 * does (`POST /api/agent/drop`, a path in the project's temp folder, pruned after a week); a posted
 * comment keeps its own copy beside the board, in the board's `files/` (files.ts), named by its
 * bytes, and the comment stores only those ids.
 *
 * A path comes from the page, so it is checked like every vault path: absolute and literal, a plain
 * file (never a symlink), its realpath inside the project, a picture by its BYTES. All or nothing:
 * one that may not be read refuses the comment, so no picture is ever dropped silently.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute, sep } from 'node:path';
import { WhiteboardValidationError } from './errors.js';
import { fileIdFor, locateBoardFile, sniffImageType, WHITEBOARD_MAX_FILE_BYTES, writeBoardFile } from './files.js';
import { isValidFileId } from './validate.js';
import { realPath } from '../real-path.js';

/** The stored ids of a comment's pictures, each kept only when it is a file id, once. */
export function readPictureIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((v): v is string => typeof v === 'string' && isValidFileId(v)))];
}

/** One picture's bytes, read only when it is a plain picture file inside `projectRoot`. */
function readProjectPicture(projectRoot: string, path: unknown): Buffer {
  const refuse = (why: string) => new WhiteboardValidationError(`a picture of this comment ${why}`);
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) throw refuse('has no readable path');
  let fd: number;
  try {
    if (!lstatSync(path).isFile()) throw new Error('not a plain file');
    if (!realPath(path).startsWith(realPath(projectRoot) + sep)) throw new Error('outside the project');
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    throw refuse('is gone or not in this project; add it again');
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw refuse('is not a file');
    if (st.size > WHITEBOARD_MAX_FILE_BYTES) throw refuse('is too large (100 MB at most)');
    const bytes = readFileSync(fd);
    if (!sniffImageType(bytes)) throw refuse('is not a PNG, JPEG, GIF or WebP');
    return bytes;
  } finally { closeSync(fd); }
}

/** Copies the composer's uploaded pictures beside the board and returns their ids, in order. */
export function keepCommentPictures(root: string, slug: string, projectRoot: string, paths: readonly unknown[]): string[] {
  const read = paths.map((p) => readProjectPicture(projectRoot, p));
  return [...new Set(read.map((bytes) => writeBoardFile(root, slug, fileIdFor(bytes), bytes).id))];
}

/** Where a comment's pictures are on disk, absolute, for an agent to open; a missing one is left out. */
export function commentPictureFiles(root: string, slug: string, ids: readonly string[] | undefined): string[] {
  return (ids ?? []).flatMap((id) => { try { return [locateBoardFile(root, slug, id).file]; } catch { return []; } });
}
