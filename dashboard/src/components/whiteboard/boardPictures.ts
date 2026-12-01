import { classifySaveFailure, reasonOf } from '../../hooks/whiteboardSaveLoop';

/**
 * A board's pictures in the page (owner, 2026-10-06: "free Excalidraw images, files stored in
 * the board's folder"). The scene holds an `image` element naming a `fileId`; the bytes live
 * beside the board on disk (`src/lib/whiteboards/files.ts`) and reach the page on their own
 * route, never inside a board body.
 *
 * Two directions, both keyed by file id:
 * - UP: a picture pasted or dropped onto the board is held by Excalidraw as a data URL. Before
 *   the save that first carries its element, its bytes go up. A refusal that cannot change
 *   (a type the board does not take, too large) is reported once and the picture is dropped
 *   from the scene; a failure that may pass (network, 5xx) throws, so the save loop retries.
 * - DOWN: an image element whose bytes the page does not hold (opened from disk, added by the
 *   CLI or another window) is fetched once and handed to Excalidraw.
 *
 * Injected I/O, no React and no Excalidraw import, so root vitest runs it as it is.
 */

/** The pictures a board stores, by type. The server reads the type from the bytes again. */
export const BOARD_PICTURE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export interface PictureFile {
  id: string;
  mimeType: string;
  dataURL: string;
  /** The bytes as they came down, for a preview (pictureLod.ts). */
  blob?: Blob;
  /** Set when these are the picture's SMALL copy (the server's, `?size=small`): the ORIGINAL's
   *  size, which every element of the picture is drawn and cropped against. */
  original?: { width: number; height: number };
}

export interface PictureDeps {
  /** Store a picture's bytes under its id; rejects with the HTTP status on a refusal. */
  upload: (id: string, bytes: Uint8Array, mimeType: string) => Promise<void>;
  /** Read a stored picture back as a data URL: the original, or with `'small'` its small copy
   *  when the server has one (the answer's `original` says which came). */
  download: (id: string, size?: 'small') => Promise<PictureFile>;
}

interface ImageLike {
  type?: unknown;
  isDeleted?: unknown;
  fileId?: unknown;
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
}

/** A point on the board (scene coordinates): where the owner is looking. */
export interface BoardPoint {
  x: number;
  y: number;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * The live pictures' file ids, nearest to `near` first (the distance from the point to the
 * picture's box; 0 inside it). A board opens with every picture to fetch (113 of 400 KB on a real
 * one): fetched in drawing order, the ones on screen waited behind the rest (task: opening a board
 * is slow, 2026-11-23). Without `near`, drawing order.
 */
export function picturesNearestFirst(elements: readonly unknown[], near?: BoardPoint | null): string[] {
  if (!near) return liveFileIds(elements);
  const best = new Map<string, number>();
  for (const raw of elements) {
    const el = raw as ImageLike | null;
    if (!el || el.type !== 'image' || el.isDeleted === true || typeof el.fileId !== 'string' || !el.fileId) continue;
    const x = num(el.x); const y = num(el.y);
    const w = Math.abs(num(el.width)); const h = Math.abs(num(el.height));
    const dx = Math.max(x - near.x, 0, near.x - (x + w));
    const dy = Math.max(y - near.y, 0, near.y - (y + h));
    const d = Math.hypot(dx, dy);
    const had = best.get(el.fileId);
    if (had === undefined || d < had) best.set(el.fileId, d);
  }
  return [...best].sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

/**
 * Where a board OPENS, before the canvas has placed its view (Excalidraw reads its default view,
 * scroll 0,0, until its scene is set up): the saved view when it shows any element (the page puts
 * the owner back there), else the middle of the live elements (the page fits the content). Null
 * for an empty board. `width`/`height`: the window, the canvas's size to within its panels.
 */
export function openViewCentre(
  elements: readonly unknown[],
  saved: { scrollX: number; scrollY: number; zoom: number } | null,
  width: number,
  height: number,
): BoardPoint | null {
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  const boxes: { x: number; y: number; width: number; height: number }[] = [];
  for (const raw of elements) {
    const el = raw as ImageLike | null;
    if (!el || el.isDeleted === true) continue;
    const b = { x: num(el.x), y: num(el.y), width: num(el.width), height: num(el.height) };
    boxes.push(b);
    x1 = Math.min(x1, b.x, b.x + b.width); x2 = Math.max(x2, b.x, b.x + b.width);
    y1 = Math.min(y1, b.y, b.y + b.height); y2 = Math.max(y2, b.y, b.y + b.height);
  }
  if (boxes.length === 0) return null;
  if (saved && saved.zoom > 0 && width > 0 && height > 0) {
    const left = -saved.scrollX; const top = -saved.scrollY;
    const right = left + width / saved.zoom; const bottom = top + height / saved.zoom;
    if (boxes.some((b) => Math.max(b.x, b.x + b.width) >= left && Math.min(b.x, b.x + b.width) <= right
      && Math.max(b.y, b.y + b.height) >= top && Math.min(b.y, b.y + b.height) <= bottom)) {
      return { x: (left + right) / 2, y: (top + bottom) / 2 };
    }
  }
  return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
}

/** The file ids of the live pictures in `elements`, each once. */
export function liveFileIds(elements: readonly unknown[]): string[] {
  const ids = new Set<string>();
  for (const raw of elements) {
    const el = raw as ImageLike | null;
    if (el && el.type === 'image' && el.isDeleted !== true && typeof el.fileId === 'string' && el.fileId) ids.add(el.fileId);
  }
  return [...ids];
}

/** True for an element that is a picture whose id is in `ids`. */
export function isPictureOf(raw: unknown, ids: ReadonlySet<string>): boolean {
  const el = raw as ImageLike | null;
  return !!el && el.type === 'image' && typeof el.fileId === 'string' && ids.has(el.fileId);
}

/** The bytes of a base64 data URL, or null for anything else. */
export function dataUrlBytes(dataURL: string): Uint8Array | null {
  const m = /^data:[^,;]*(?:;[^,;]*)*;base64,(.*)$/s.exec(dataURL);
  if (!m) return null;
  try {
    const bin = atob(m[1]!);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function statusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

/**
 * Small copies this page has held, across its boards: a picture copied from one board and pasted
 * on another carries whatever bytes the page held for it. If those are a small copy, the board it
 * lands on stores the ORIGINAL, fetched from where the copy came from, never the copy. Kept after
 * the original arrives (a clipboard may still hold the copy); the exits are held back while a
 * picture is small (usePicturesLeaveWhole.ts), so this is the last line, not the first.
 */
const smallCopies = new Map<string, { length: number; original: () => Promise<PictureFile> }>();

/** Put an original where the canvas keeps its pictures' bytes (Excalidraw's `getFiles()`, the
 *  live object every export and copy reads). False when the canvas does not hold the picture. */
export function putOriginal(files: Record<string, unknown> | null | undefined, file: PictureFile): boolean {
  const cur = files?.[file.id] as Record<string, unknown> | undefined;
  if (!files || !cur) return false;
  files[file.id] = { ...cur, mimeType: file.mimeType, dataURL: file.dataURL };
  return true;
}

/** Originals fetched at once by one board. */
export const FULL_AT_ONCE = 4;

export class BoardPictures {
  /** On disk beside the board: never sent again. */
  private readonly stored = new Set<string>();
  /** Refused for good, with the reason the owner is told. */
  private readonly refused = new Map<string, string>();
  /** Bytes this page holds, so a save after the canvas is gone can still send them. */
  private readonly held = new Map<string, PictureFile>();
  private readonly loading = new Set<string>();
  /** Asked for and not there (deleted on disk): not asked again this open. */
  private readonly absent = new Set<string>();
  /** Held by the page as their small copy: the original's size, by id. */
  private readonly small = new Map<string, { width: number; height: number }>();
  /** An original on its way down, by id: one request each. */
  private readonly fetching = new Map<string, Promise<PictureFile | null>>();
  /** An original that came down while the page had nowhere to put it yet. */
  private readonly fullWaiting = new Map<string, PictureFile>();
  /** Small copies are asked for only while the board's exits are guarded (usePicturesLeaveWhole.ts). */
  private smallOk = false;

  constructor(private readonly deps: PictureDeps) {}

  /** Ids the board already holds (it was loaded with them). */
  markStored(ids: Iterable<string>): void {
    for (const id of ids) this.stored.add(id);
  }

  /** Keep the page's picture data (Excalidraw's `getFiles()`), the copy a final save sends. */
  remember(files: Readonly<Record<string, { id?: unknown; mimeType?: unknown; dataURL?: unknown }>> | null | undefined): void {
    if (!files) return;
    for (const [id, f] of Object.entries(files)) {
      if (this.held.has(id) || this.stored.has(id)) continue;
      if (typeof f?.mimeType === 'string' && typeof f.dataURL === 'string') {
        this.held.set(id, { id, mimeType: f.mimeType, dataURL: f.dataURL });
      }
    }
  }

  /** Why a picture was refused, if it was. */
  refusal(id: string): string | undefined {
    return this.refused.get(id);
  }

  /**
   * Send every live picture in `elements` the board does not hold yet. Resolves with the ids
   * refused for good (the caller drops those pictures and says so); throws when a failure may
   * pass, so the save is retried. A picture whose bytes this page never had (another window's,
   * not loaded yet) is not this page's to send.
   */
  async uploadPending(elements: readonly unknown[]): Promise<string[]> {
    const refusedNow: string[] = [];
    for (const id of liveFileIds(elements)) {
      if (this.stored.has(id)) continue;
      if (this.refused.has(id)) {
        refusedNow.push(id);
        continue;
      }
      let file = this.held.get(id);
      if (!file) continue;
      const copy = smallCopies.get(id);
      if (copy && copy.length === file.dataURL.length) file = await copy.original();
      const bytes = BOARD_PICTURE_TYPES.includes(file.mimeType) ? dataUrlBytes(file.dataURL) : null;
      if (!bytes) {
        this.refused.set(id, 'a board takes PNG, JPEG, GIF or WebP pictures only');
        refusedNow.push(id);
        continue;
      }
      try {
        await this.deps.upload(id, bytes, file.mimeType);
        this.stored.add(id);
        this.held.delete(id);
      } catch (err) {
        if (classifySaveFailure(statusOf(err)) !== 'terminal') throw err;
        this.refused.set(id, reasonOf(err));
        refusedNow.push(id);
      }
    }
    return refusedNow;
  }

  /**
   * Fetch every live picture in `elements` that `has` says the page lacks, one request at a
   * time per id, and hand what arrives to `onLoaded`. One missing on disk stays a placeholder.
   * The requests go out nearest to `near` (the middle of the view) first, so the pictures on
   * screen arrive before the ones off it.
   */
  load(elements: readonly unknown[], has: (id: string) => boolean, onLoaded: (file: PictureFile) => void, near?: BoardPoint | null): void {
    // A cropped element's crop is in the original's pixels: its picture comes whole.
    const cropped = croppedFileIds(elements);
    for (const id of picturesNearestFirst(elements, near)) {
      if (has(id) || this.loading.has(id) || this.absent.has(id) || this.refused.has(id)) continue;
      // Ours and not sent yet: Excalidraw holds it, nothing to fetch.
      if (this.held.has(id)) continue;
      this.loading.add(id);
      const waiting = this.fullWaiting.get(id);
      const got = waiting ? Promise.resolve(waiting) : this.deps.download(id, cropped.has(id) || !this.smallOk ? undefined : 'small');
      got.then(
        (got) => {
          this.stored.add(id);
          // An original that came down while its small copy was on the way wins over it.
          const file = got.original ? this.fullWaiting.get(id) ?? got : got;
          this.fullWaiting.delete(id);
          if (file.original) {
            this.small.set(id, file.original);
            smallCopies.set(id, { length: file.dataURL.length, original: () => this.deps.download(id) });
          } else this.small.delete(id);
          onLoaded(file);
        },
        // Gone on disk: a placeholder for good. Anything else (offline, busy) is asked again
        // on the next change or poll.
        (err) => { if (statusOf(err) === 404) this.absent.add(id); },
      ).finally(() => { this.loading.delete(id); });
    }
  }

  /** Originals on their way down at once: a whole board's are asked for in one go (an export). */
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  private async limited<T>(fetch: () => Promise<T>): Promise<T> {
    // A slot freed is handed straight to the next in line, so never more than FULL_AT_ONCE run.
    if (this.running >= FULL_AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    else this.running += 1;
    try {
      return await fetch();
    } finally {
      const next = this.waiting.shift();
      if (next) next(); else this.running -= 1;
    }
  }

  /** Whether pictures may come as their small copy: only once nothing can take one off the board. */
  allowSmall(on: boolean): void {
    this.smallOk = on;
  }

  /** Whether any of `ids` is held as its small copy. */
  anySmall(ids: Iterable<string>): boolean {
    for (const id of ids) if (this.small.has(id)) return true;
    return false;
  }

  /** Whether the page holds `id` as its small copy (its original not fetched yet). */
  isSmall(id: string): boolean {
    return this.small.has(id);
  }

  /** The original size of a picture held as its small copy. */
  originalSize(id: string): { width: number; height: number } | undefined {
    return this.small.get(id);
  }

  /**
   * Bring down the ORIGINAL of each picture in `ids` the page holds as a small copy and hand it to
   * `put`, which puts it where whatever takes a picture off the board reads it (an export, a
   * copy). `put` answers false when the page has no place for it yet; it is then kept for the
   * picture's load. One request per picture however often this is asked; a failed one is asked
   * again next time. Resolves once every one has been put or has failed.
   */
  async ensureFull(ids: Iterable<string>, put: (file: PictureFile) => boolean): Promise<void> {
    const want = [...new Set(ids)].filter((id) => this.small.has(id));
    await Promise.all(want.map(async (id) => {
      let pending = this.fetching.get(id);
      if (!pending) {
        pending = this.limited(() => this.deps.download(id)).then((f) => f, () => null);
        this.fetching.set(id, pending);
        void pending.finally(() => { if (this.fetching.get(id) === pending) this.fetching.delete(id); });
      }
      const file = await pending;
      if (!file || !this.small.has(id)) return;
      if (put(file)) { this.small.delete(id); this.fullWaiting.delete(id); } else this.fullWaiting.set(id, file);
    }));
  }
}

/** File ids of live pictures drawn through a crop. */
export function croppedFileIds(elements: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const raw of elements) {
    const el = raw as (ImageLike & { crop?: unknown }) | null;
    if (el && el.type === 'image' && el.isDeleted !== true && typeof el.fileId === 'string' && el.crop) ids.add(el.fileId);
  }
  return ids;
}
