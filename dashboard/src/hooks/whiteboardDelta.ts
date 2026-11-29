/**
 * What a board save sends: only the elements whose `(version, versionNonce)` differs from the
 * copy the page knows is on disk (owner, 2026-11-28: a big board saves fast and never hits a size
 * wall). The server merges per element and keeps every id a save leaves out, so a delta is a
 * complete save; `base` (the rev that knowledge is of) lets it tell "the page left it out" from
 * "disk has something the page lacks".
 *
 * The record is only ever replaced by what disk is known to hold: the loaded board, a save that
 * landed (what it sent), a merged answer or a polled scene (the whole file). A failed save
 * changes nothing, so its elements ride along with the next one.
 */

interface Identified {
  id?: unknown;
  version?: unknown;
  versionNonce?: unknown;
}

type Identity = readonly [version: number, nonce: number];

function keyOf(el: unknown): [string, Identity] | null {
  const e = el as Identified | null;
  if (!e || typeof e.id !== 'string') return null;
  const v = typeof e.version === 'number' ? e.version : -1;
  const n = typeof e.versionNonce === 'number' ? e.versionNonce : 0;
  return [e.id, [v, n]];
}

/** The server's merge rule (`merge.ts` `beats`): higher version, or equal and the lower nonce. */
function beats(a: Identity, b: Identity): boolean {
  return a[0] !== b[0] ? a[0] > b[0] : a[1] < b[1];
}

export class DiskIdentities {
  private known = new Map<string, Identity>();
  private gone = new Set<string>();

  constructor(elements: readonly unknown[] = []) {
    this.reset(elements);
  }

  /** Disk holds exactly these elements now (a load, a merged answer, a polled scene). An id
   *  disk held before and no longer does was purged there (an old tombstone, merge.ts
   *  `pruneTombstones`): it is noted for {@link takeGone}, so the scene lets go of it too. */
  reset(elements: readonly unknown[], trackGone = true): void {
    const before = this.known;
    this.known = new Map();
    this.adopt(elements);
    if (trackGone) for (const id of before.keys()) if (!this.known.has(id)) this.gone.add(id);
    for (const id of this.known.keys()) this.gone.delete(id);
  }

  /** Disk refused these ids as stale copies of a purged deletion: the scene lets go of them. */
  markGone(ids: readonly string[]): void {
    for (const id of ids) if (!this.known.has(id)) this.gone.add(id);
  }

  /** The ids disk dropped since the last call (each reported once). */
  takeGone(): Set<string> {
    const out = this.gone;
    this.gone = new Set();
    return out;
  }

  /** These landed on disk (a save's sent elements). */
  adopt(elements: readonly unknown[]): void {
    for (const el of elements) {
      const k = keyOf(el);
      if (k) this.known.set(k[0], k[1]);
    }
  }

  /** The elements that would win over disk's copy (new, edited, deleted since). One the server
   *  would keep disk's copy of (an older one the page has not folded in yet), or a tombstone of
   *  an id disk does not hold, is not sent. */
  changed<E>(elements: readonly E[]): E[] {
    return elements.filter((el) => {
      const k = keyOf(el);
      if (!k) return true;
      // Disk already said it is gone (refused or purged): the scene is about to let go of it.
      if (this.gone.has(k[0])) return false;
      const held = this.known.get(k[0]);
      // A tombstone of an id disk does not hold deletes nothing there (never saved, or purged
      // already): sending it would only grow the file back.
      if (!held) return (el as { isDeleted?: unknown } | null)?.isDeleted !== true;
      return beats(k[1], held);
    });
  }
}

export interface DeltaAnswer {
  rev: string;
  elements?: unknown[];
  /** Sent ids the server refused as stale copies of a purged deletion. */
  gone?: string[];
}

/** The page's save: a delta against what disk holds, with `base` the rev that is of. */
export class DeltaSaver {
  readonly ids: DiskIdentities;
  private rev: string;
  private readonly put: (body: { elements: readonly unknown[]; base: string }) => Promise<DeltaAnswer>;

  constructor(put: (body: { elements: readonly unknown[]; base: string }) => Promise<DeltaAnswer>, loaded: readonly unknown[], rev: string) {
    this.put = put;
    this.ids = new DiskIdentities(loaded);
    this.rev = rev;
  }

  /** Saves that have landed so far: a poll takes this before its read (see {@link sawDisk}). */
  private landed = 0;

  /** The token a poll takes before it reads the file. */
  beginRead(): number {
    return this.landed;
  }

  /** A poll read the whole file. Read before a save of this page landed (`token` is older), it
   *  may lack what that save wrote: it never reports an id gone then. */
  sawDisk(elements: readonly unknown[], rev: string, token?: number): void {
    this.ids.reset(elements, token === undefined || token === this.landed);
    this.rev = rev;
  }

  /** Save the scene `all`: sends only what disk lacks; answers like a full PUT would. */
  async save(all: readonly unknown[]): Promise<DeltaAnswer> {
    const sent = this.ids.changed(all);
    const res = await this.send(sent);
    if (!res.elements) return res;
    // Disk moved under the page (another writer): what the page holds that disk now lacks goes
    // up at once, against the fresh rev, rather than waiting for the next edit.
    const missing = this.ids.changed(all);
    if (missing.length === 0) return res;
    const again = await this.send(missing);
    return { rev: again.rev, elements: again.elements ?? res.elements };
  }

  private async send(elements: readonly unknown[]): Promise<DeltaAnswer> {
    const res = await this.put({ elements, base: this.rev });
    this.landed += 1;
    this.rev = res.rev;
    const gone = Array.isArray(res.gone) ? res.gone.filter((id): id is string => typeof id === 'string') : [];
    const refused = new Set(gone);
    if (res.elements) this.ids.reset(res.elements);
    else this.ids.adopt(refused.size ? elements.filter((el) => !refused.has(keyOf(el)?.[0] ?? '')) : elements);
    this.ids.markGone(gone);
    return res;
  }
}
