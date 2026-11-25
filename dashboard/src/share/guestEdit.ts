/**
 * The Edit-level guest page's scene rules (wb-paylasim-yetki G4, D4). No React, no Excalidraw
 * import: Excalidraw's `restoreElements` and `reconcileElements` are INJECTED, so root vitest runs
 * this against the real ones.
 *
 * The page converges on the server's truth by exactly three apply paths, and nothing else
 * touches the scene from an answer:
 *  (a) {@link applyRemote}: a poll's elements, and the accepted copies of a save's answer, go
 *      through `reconcileRemoteScene` (a newer server copy or a tombstone wins; an unsaved local
 *      edit survives);
 *  (b) {@link applySaveAnswer}: every id the server `dropped` is SERVER-WINS whatever its version
 *      or nonce: the local copy is thrown away and the answer's copy (a tombstone included) folds
 *      in, or the element leaves the scene when the answer has none;
 *  (c) {@link replaceScene}: a level change, `access_changed` or a refused save replaces the
 *      whole scene with the board answer.
 * `restoreElements` is never given local elements (it bumps versions), and the lock this page
 * puts on cards and owner-locked shapes never moves a version, so a local copy never outgrows the
 * server's.
 */
import { reconcileRemoteScene, sceneSignature, type ReconcileFns } from '../components/whiteboard/sceneSync';

/** The element fields these rules read; everything else rides along. */
export interface GuestEl {
  id: string;
  type: string;
  version: number;
  versionNonce: number;
  isDeleted?: boolean;
  locked?: boolean;
  customData?: unknown;
}

/** A save waits this long after the last change (D4). */
export const SAVE_DEBOUNCE_MS = 1_000;
/** The Edit page polls this often (D4): each side sees the other within about 6 s. */
export const EDIT_POLL_MS = 3_000;

/** One element's save signature (the same hash the owner's save loop uses, over one element). */
export function elementSig(el: unknown): number {
  return sceneSignature([el]);
}

/**
 * True for what a guest can never change (D3): a card (any `customData`), an HTML frame, a web
 * embed, and a shape the owner locked. The page draws them locked; the server refuses them anyway.
 */
export function guestCannotEdit(el: GuestEl, serverLocked: ReadonlySet<string>): boolean {
  return el.customData !== undefined && el.customData !== null
    || el.type === 'iframe' || el.type === 'embeddable'
    || serverLocked.has(el.id);
}

/**
 * Keep the set of ids the server holds locked (the owner's lock) current from server copies: a
 * copy that is locked adds its id, one that is not removes it. Fed only server answers, never the
 * local scene (whose cards this page locks itself).
 */
export function trackServerLocks(set: Set<string>, server: readonly unknown[]): void {
  for (const el of server) {
    const id = idOf(el);
    if (id === null) continue;
    if ((el as { locked?: unknown }).locked === true) set.add(id); else set.delete(id);
  }
}

/**
 * Lock every element a guest cannot edit, WITHOUT a version bump (a new object with `locked: true`
 * and the same version and nonce), so a reconcile against the server's copy keeps the lock and a
 * newer server copy still wins. Already-locked elements are returned as they are.
 */
export function applyGuestLocks<E extends GuestEl>(elements: readonly E[], serverLocked: ReadonlySet<string>): E[] {
  return elements.map((el) => (guestCannotEdit(el, serverLocked) && el.locked !== true ? { ...el, locked: true } : el));
}

/** Path (a): fold server copies into the local scene; local unsaved edits survive. */
export function applyRemote<E extends GuestEl, A>(fns: ReconcileFns<E, A>, local: readonly E[], remote: readonly unknown[], appState: A, serverLocked: ReadonlySet<string>): E[] {
  return applyGuestLocks([...reconcileRemoteScene(fns, local, remote, appState)], serverLocked);
}

/** Path (c): the whole scene becomes the server's (unsaved local edits are dropped). */
export function replaceScene<E extends GuestEl>(fns: Pick<ReconcileFns<E, unknown>, 'restoreElements'>, remote: readonly unknown[], serverLocked: ReadonlySet<string>): E[] {
  return applyGuestLocks([...fns.restoreElements(remote, null)], serverLocked);
}

/** The body of a 200 save answer: the server's copies of every id sent, and the ids it dropped. */
export interface SaveAnswer { rev?: string; access?: string; elements: unknown[]; dropped: string[] }

export function readSaveAnswer(body: unknown): SaveAnswer | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { elements?: unknown; dropped?: unknown; rev?: unknown; access?: unknown };
  if (!Array.isArray(b.elements) || !Array.isArray(b.dropped)) return null;
  return {
    elements: b.elements,
    dropped: b.dropped.filter((d): d is string => typeof d === 'string'),
    ...(typeof b.rev === 'string' ? { rev: b.rev } : {}),
    ...(typeof b.access === 'string' ? { access: b.access } : {}),
  };
}

const idOf = (e: unknown): string | null => (e && typeof e === 'object' && typeof (e as { id?: unknown }).id === 'string' ? (e as { id: string }).id : null);

/**
 * Paths (a) and (b) for one save answer. Accepted copies fold in by (a); every dropped id is
 * removed from the local array first and its server copy (restored alone, never against local
 * elements) folded back in with `reconcileElements`, which orders by fractional index, so nothing
 * is re-indexed and no version moves. A dropped new id with no server copy leaves the scene.
 */
export function applySaveAnswer<E extends GuestEl, A>(fns: ReconcileFns<E, A>, local: readonly E[], answer: SaveAnswer, appState: A, serverLocked: ReadonlySet<string>): E[] {
  const dropped = new Set(answer.dropped);
  const accepted = answer.elements.filter((e) => { const id = idOf(e); return id !== null && !dropped.has(id); });
  const serverDropped = answer.elements.filter((e) => { const id = idOf(e); return id !== null && dropped.has(id); });
  let scene: E[] = accepted.length ? [...reconcileRemoteScene(fns, local, accepted, appState)] : [...local];
  if (dropped.size) {
    const kept = scene.filter((e) => !dropped.has(e.id));
    const restored = fns.restoreElements(serverDropped, null);
    scene = [...fns.reconcileElements(kept, restored, appState)];
  }
  return applyGuestLocks(scene, serverLocked);
}

/**
 * What the page last saved (or took from the server), per element: its signature. A save sends
 * only the elements whose signature moved since, and every server copy the page takes (a poll,
 * a save answer, a whole-scene replace) is recorded, so an owner's change that arrived by a poll
 * is never echoed back.
 */
export class SavedSigs {
  private readonly sigs = new Map<string, number>();

  /** Record these copies as the server's (and so already saved). */
  take(elements: readonly unknown[]): void {
    for (const el of elements) {
      const id = idOf(el);
      if (id !== null) this.sigs.set(id, elementSig(el));
    }
  }

  /** Forget everything and take this whole scene (path c, or the first load). */
  reset(elements: readonly unknown[]): void {
    this.sigs.clear();
    this.take(elements);
  }

  /**
   * The local elements a save must send: new ids, and ids whose signature moved. The lock this
   * page puts on cards never moves a signature; a card the guest unlocked and moved anyway is sent,
   * so the server drops it and path (b) puts its copy back.
   */
  changed<E extends GuestEl>(local: readonly E[]): E[] {
    return local.filter((el) => {
      const was = this.sigs.get(el.id);
      // A new element that is already a tombstone (drawn and erased before any save) is nothing.
      if (was === undefined) return el.isDeleted !== true;
      return was !== elementSig(el);
    });
  }
}

/** The fetch options every guest write uses: same-origin referrer so the server's Origin check holds (G2). */
export function guestWriteInit(method: 'PUT' | 'POST', body: unknown): RequestInit {
  return {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    referrerPolicy: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}
