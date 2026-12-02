/**
 * What an Edit-level live-link guest may write (wb-paylasim-yetki D3, G3): only the board's plain
 * drawing. {@link guestFilter} is pure and has two outcomes:
 *
 *  - REFUSE the whole save ({@link GuestEditRefusal}, 400 `bad_element`) for input no real editor
 *    sends: a bad id, a version or nonce outside the window, a bad fractional index, a duplicate.
 *  - DROP (listed in `dropped`; the answer carries the server copy) an element that loses the merge,
 *    is of a type outside D3, carries `customData`, whose disk copy is a widget, an HTML frame, an
 *    embeddable or locked, that is live over a disk tombstone (no revival), or an image whose
 *    picture the guest has no right to: a NEW image must name a picture live on the board (a copy
 *    of one he sees) or one sent through this link's upload route (`ctx.guestFiles`, owner 2 Dec:
 *    an Edit guest pastes, drops and inserts pictures); an existing image never changes picture.
 *
 * What it keeps is normalised: a link stays only when it is http(s) to a public host (or is the
 * disk copy's own link, or the projected `null` over a disk link the guest never saw); references
 * to an element guests cannot edit are cleared unless the disk copy already holds them; a plain
 * element keeps the disk copy's own `customData` (a group tag); `locked` is never set by a guest.
 */
import { guestElements, guestPictureIds } from './guest-view.js';
import { widgetPayloadOf, type WhiteboardElement } from './widgets.js';

export const GUEST_ELEMENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const GUEST_INDEX_RE = /^[0-9A-Za-z]{1,128}$/;
/** How far one save may move an element's version (Excalidraw bumps it on every pointer move). */
export const GUEST_VERSION_WINDOW = 100_000;
export const GUEST_NONCE_MAX = 2 ** 31 - 1;
/** The element types a guest may write (D3). */
export const GUEST_TYPES: ReadonlySet<string> = new Set(['rectangle', 'ellipse', 'diamond', 'arrow', 'line', 'freedraw', 'text', 'frame', 'image']);

export class GuestEditRefusal extends Error {
  readonly code = 'bad_element';
}

export interface GuestFilterContext {
  /** Hosts a guest link may never point at: the dashboard's and every share's own (lower case). */
  selfHosts?: readonly string[];
  /** Picture ids this link's guests stored through `POST /__share/files/:id`. */
  guestFiles?: ReadonlySet<string>;
}

export interface GuestFilterOutcome {
  /** The normalised copies that win over disk (each strictly newer than its disk copy). */
  accepted: WhiteboardElement[];
  /** Ids whose incoming copy was thrown away (the answer carries the server copy). */
  dropped: string[];
}

/** True when guests may never change this disk element (a widget, an HTML frame, an embeddable, locked, an unknown type). */
export function guestLocked(el: WhiteboardElement): boolean {
  return !GUEST_TYPES.has(el.type) || widgetPayloadOf(el) !== null || el.locked === true;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** A host a guest's link may point at: not loopback, not a private range, not the dashboard or a share. */
export function publicLinkHost(host: string, selfHosts: readonly string[] = []): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0' || h === '::' || h === '::1') return false;
  // IPv6: loopback, unspecified, IPv4-mapped, link-local (fe80::/10) and unique-local (fc00::/7).
  if (h.includes(':') && (h.startsWith('::') || /^fe[89ab]/.test(h) || /^f[cd]/.test(h))) return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127 || a === 10 || a === 0) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 169 && b === 254) return false;
  }
  for (const self of selfHosts) {
    const s = self.toLowerCase();
    if (h === s || h === s.replace(/:\d+$/, '')) return false;
  }
  return true;
}

/** A link a guest may write: http(s) to a public host, else null. */
export function guestLink(v: unknown, selfHosts: readonly string[] = []): string | null {
  if (typeof v !== 'string' || !v) return null;
  let u: URL;
  try { u = new URL(v); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  return publicLinkHost(u.hostname, selfHosts) ? u.href : null;
}

function refuse(why: string): never {
  throw new GuestEditRefusal(why);
}

/** The shape checks that refuse the whole save (only input no real editor sends). */
function checkShape(raw: unknown, disk: WhiteboardElement | undefined): WhiteboardElement {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) refuse('every element must be an object');
  const el = raw as WhiteboardElement;
  if (typeof el.id !== 'string' || !GUEST_ELEMENT_ID_RE.test(el.id)) refuse('an element id is not valid');
  if (typeof el.type !== 'string' || !el.type) refuse(`element ${el.id} needs a type`);
  const ceiling = disk ? (isInt(disk.version) ? disk.version : 0) + GUEST_VERSION_WINDOW : GUEST_VERSION_WINDOW;
  if (!isInt(el.version) || el.version < 1 || el.version > ceiling) refuse(`element ${el.id} has a version outside the window`);
  if (!isInt(el.versionNonce) || el.versionNonce < 0 || el.versionNonce > GUEST_NONCE_MAX) refuse(`element ${el.id} has a bad versionNonce`);
  if (el.index !== undefined && el.index !== null && (typeof el.index !== 'string' || !GUEST_INDEX_RE.test(el.index))) refuse(`element ${el.id} has a bad index`);
  return el;
}

/** Clears references to elements guests cannot edit, unless the disk copy holds the same one. */
function clearRefs(el: WhiteboardElement, disk: WhiteboardElement | undefined, locked: ReadonlySet<string>, lockedGroups: ReadonlySet<string>): void {
  const holds = (key: string, id: unknown): boolean => disk !== undefined && disk[key] === id;
  for (const key of ['containerId', 'frameId'] as const) {
    const id = el[key];
    if (typeof id === 'string' && locked.has(id) && !holds(key, id)) el[key] = null;
  }
  for (const key of ['startBinding', 'endBinding'] as const) {
    const b = el[key] as { elementId?: unknown } | null | undefined;
    if (b && typeof b === 'object' && typeof b.elementId === 'string' && locked.has(b.elementId)) {
      const d = disk?.[key] as { elementId?: unknown } | null | undefined;
      if (!d || d.elementId !== b.elementId) el[key] = null;
    }
  }
  if (Array.isArray(el.boundElements)) {
    const had = new Set(Array.isArray(disk?.boundElements) ? (disk!.boundElements as Array<{ id?: unknown }>).map((b) => b?.id) : []);
    el.boundElements = (el.boundElements as Array<{ id?: unknown }>).filter((b) => !(b && typeof b.id === 'string' && locked.has(b.id) && !had.has(b.id)));
  }
  if (Array.isArray(el.groupIds)) {
    const had = new Set(Array.isArray(disk?.groupIds) ? (disk!.groupIds as unknown[]) : []);
    el.groupIds = (el.groupIds as unknown[]).filter((g) => !(typeof g === 'string' && lockedGroups.has(g) && !had.has(g)));
  }
}

/**
 * G3: the guest's save, checked against the board on disk (live elements AND tombstones). Throws
 * {@link GuestEditRefusal} for a malformed save; otherwise the copies that may be merged and the
 * ids that were dropped.
 */
export function guestFilter(disk: readonly WhiteboardElement[], incoming: unknown, ctx: GuestFilterContext = {}): GuestFilterOutcome {
  if (!Array.isArray(incoming)) refuse('elements must be an array');
  const byId = new Map<string, WhiteboardElement>();
  for (const el of disk) byId.set(el.id, el);
  const locked = new Set<string>();
  const lockedGroups = new Set<string>();
  for (const el of disk) {
    if (!guestLocked(el)) continue;
    locked.add(el.id);
    if (Array.isArray(el.groupIds)) for (const g of el.groupIds) if (typeof g === 'string') lockedGroups.add(g);
  }
  const pictures = guestPictureIds(guestElements(disk));
  const selfHosts = ctx.selfHosts ?? [];
  const guestFiles = ctx.guestFiles ?? new Set<string>();

  // Every element is checked for shape first: one malformed element refuses the whole save.
  const seen = new Set<string>();
  const shaped: WhiteboardElement[] = [];
  for (const raw of incoming) {
    const id = raw && typeof raw === 'object' ? (raw as { id?: unknown }).id : undefined;
    const el = checkShape(raw, typeof id === 'string' ? byId.get(id) : undefined);
    if (seen.has(el.id)) refuse(`duplicate element id: ${el.id}`);
    seen.add(el.id);
    shaped.push(el);
  }

  const accepted: WhiteboardElement[] = [];
  const dropped: string[] = [];
  for (const el of shaped) {
    const cur = byId.get(el.id);
    const drop = (): void => { dropped.push(el.id); };
    if (cur && el.version <= (isInt(cur.version) ? cur.version : 0)) { drop(); continue; }
    if (!GUEST_TYPES.has(el.type)) { drop(); continue; }
    if (el.customData !== undefined && el.customData !== null) { drop(); continue; }
    if (cur && guestLocked(cur)) { drop(); continue; }
    if (cur && cur.isDeleted === true && el.isDeleted !== true) { drop(); continue; }
    if (el.type === 'image' && cur && (cur.type !== 'image' || el.fileId !== cur.fileId)) { drop(); continue; }
    if (el.type === 'image' && !cur && !(typeof el.fileId === 'string' && (pictures.has(el.fileId) || guestFiles.has(el.fileId)))) { drop(); continue; }
    if (el.type === 'image' && cur && el.isDeleted !== true && !(typeof el.fileId === 'string' && (pictures.has(el.fileId) || guestFiles.has(el.fileId)))) { drop(); continue; }

    const out: WhiteboardElement = structuredClone(el);
    // A plain element keeps the disk copy's own customData (a group tag the projection hid).
    if (cur && cur.customData !== undefined) out.customData = structuredClone(cur.customData);
    else delete out.customData;
    // Links: the disk copy's own link stays; the projected null over a link the guest never saw
    // keeps it; anything else must be http(s) to a public host.
    if (cur && out.link === cur.link) { /* unchanged */ }
    else if ((out.link === null || out.link === undefined) && cur && typeof cur.link === 'string' && guestElements([cur])[0]?.link === null) out.link = cur.link;
    else out.link = guestLink(out.link, selfHosts);
    clearRefs(out, cur, locked, lockedGroups);
    out.locked = false;
    // Excalidraw turns a text with an empty `text` into a tombstone on the owner's canvas.
    if (out.type === 'text' && out.isDeleted !== true && (typeof out.text !== 'string' || out.text === '') && typeof out.originalText === 'string') out.text = out.originalText;
    accepted.push(out);
  }
  return { accepted, dropped };
}
