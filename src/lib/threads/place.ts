/**
 * Where the owner stands in the Threads window (owner 24 Dec: another page and back opened Threads
 * on All again): the list, its filters, the open thread and whether Archived is unfolded. Kept in
 * `~/.dreamcontext/launcher-ui.json` beside the window's other layout, so it outlives a restart (a
 * phone keeps its own in its own storage: neither moves the other).
 * Small facts only. The server's write and the window's read share this one check; a value that
 * does not fit reads as "nothing kept". No imports: the dashboard loads this file too.
 */
/** What a phone opened from its Threads home. */
export type PhonePlace = { kind: 'channel' | 'agent'; id: string } | { kind: 'unreads' | 'all' | 'sent' };

export interface ThreadsPlace {
  /** `all`, or a channel's id. */
  sel: string;
  filters: { unreadOnly: boolean; priorityOnly: boolean; from: string | null; project: string | null };
  /** The open thread's post ref, or null. */
  thread: string | null;
  /** The Archived list is unfolded. */
  archived: boolean;
  /** The phone's screen over its Threads home; absent: the home, or a Mac. */
  phone?: PhonePlace;
}

const MAX = 400;
const word = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= MAX && !/[\x00-\x1f]/.test(v) ? v : null);

function phonePlace(v: unknown): PhonePlace | null {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  if (o.kind === 'unreads' || o.kind === 'all' || o.kind === 'sent') return { kind: o.kind };
  const id = word(o.id);
  return id && (o.kind === 'channel' || o.kind === 'agent') ? { kind: o.kind, id } : null;
}

export function coerceThreadsPlace(v: unknown): ThreadsPlace | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const sel = word(o.sel);
  if (!sel) return null;
  const f = (o.filters && typeof o.filters === 'object' ? o.filters : {}) as Record<string, unknown>;
  const phone = phonePlace(o.phone);
  return {
    sel,
    filters: { unreadOnly: f.unreadOnly === true, priorityOnly: f.priorityOnly === true, from: word(f.from), project: word(f.project) },
    thread: word(o.thread),
    archived: o.archived === true,
    ...(phone ? { phone } : {}),
  };
}
