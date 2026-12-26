/**
 * Pure 3-way merge primitives for the sync engine — issue #11 merge rules.
 * Provider-free and I/O-free: operates on markdown bodies and scalar fields.
 */
import { canonicalEntry } from './legacy-journal.js';

export interface SectionBlock {
  /** '' for the preamble before the first `##` header. */
  name: string;
  content: string;
}

/** Split a markdown body into `##`-level sections (preamble keyed ''). */
export function splitSections(body: string): SectionBlock[] {
  const lines = body.split('\n');
  const blocks: SectionBlock[] = [];
  let current: SectionBlock = { name: '', content: '' };
  let currentLines: string[] = [];

  const flush = () => {
    current.content = currentLines.join('\n');
    if (current.name !== '' || current.content.trim() !== '') blocks.push(current);
  };

  for (const line of lines) {
    const h = line.match(/^##\s+(.+)$/);
    if (h) {
      flush();
      current = { name: h[1].trim(), content: '' };
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }
  flush();
  return blocks;
}

export function joinSections(blocks: SectionBlock[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.name === '') {
      parts.push(b.content.trimEnd());
    } else {
      parts.push(`## ${b.name}\n${b.content.trimEnd()}`);
    }
  }
  return parts.join('\n\n').trim() + '\n';
}

export interface BodyMergeResult {
  merged: string;
  /** Sections where BOTH sides diverged from base (remote won). */
  conflictSections: string[];
  /** True when any local change survived into `merged`. */
  localChangesKept: boolean;
}

const norm = (s: string) => s.trim();

/**
 * Section-level 3-way merge of prose bodies.
 *  - local untouched (== base) → remote
 *  - remote untouched (== base) → local
 *  - both touched, same result → that result
 *  - both touched, different → REMOTE WINS (source of truth), section recorded
 *    as a conflict so the caller can preserve + surface the local copy.
 */
export function merge3Bodies(base: string, local: string, remote: string): BodyMergeResult {
  // A heading may stand there twice: the second of a name is a section of its own.
  const [baseMap, localMap, remoteMap] = [base, local, remote].map((body) => {
    const map = new Map<string, string>();
    for (const b of splitSections(body)) {
      let key = b.name;
      while (map.has(key)) key += '\0';
      map.set(key, b.content);
    }
    return map;
  }) as [Map<string, string>, Map<string, string>, Map<string, string>];

  const merged: SectionBlock[] = [];
  const conflictSections: string[] = [];
  let localChangesKept = false;

  // Section order: remote's order first (source of truth), then local-only.
  for (const key of new Set([...remoteMap.keys(), ...localMap.keys()])) {
    const [b, l, r] = [baseMap, localMap, remoteMap].map((m) => m.get(key));
    const name = key.replace(/\0+$/, '');

    let winner: string | undefined;
    if (l !== undefined && r !== undefined) {
      if (b !== undefined && norm(l) === norm(b)) {
        winner = r;
      } else if (b !== undefined && norm(r) === norm(b)) {
        winner = l;
        if (norm(l) !== norm(r)) localChangesKept = true;
      } else if (norm(l) === norm(r)) {
        winner = r;
      } else if (b === undefined) {
        // Section exists on both sides with no base — treat as conflict.
        winner = r;
        conflictSections.push(name || '(preamble)');
      } else {
        winner = r; // both changed differently → remote wins
        conflictSections.push(name || '(preamble)');
      }
    } else if (r !== undefined) {
      // Section only remote: either remote-added (keep) or locally deleted.
      if (b !== undefined && norm(r) === norm(b)) {
        // local deleted an unchanged section → honor the local deletion
        localChangesKept = true;
        continue;
      }
      winner = r;
      if (b !== undefined && l === undefined && norm(r) !== norm(b)) {
        // deleted locally AND changed remotely → conflict, remote wins
        conflictSections.push(name || '(preamble)');
      }
    } else if (l !== undefined) {
      // Section only local: locally added (keep) unless remote deleted a based section.
      if (b !== undefined) {
        if (norm(l) === norm(b)) continue; // remote deleted, local untouched → delete
        conflictSections.push(name || '(preamble)'); // remote deleted, local changed
        continue; // remote wins → stays deleted
      }
      winner = l;
      localChangesKept = true;
    }

    if (winner !== undefined) merged.push({ name, content: winner });
  }

  return { merged: joinSections(merged), conflictSections, localChangesKept };
}

export interface ScalarMergeResult<T> {
  value: T;
  winner: 'local' | 'remote' | 'none';
}

/**
 * Last-write-wins for scalar fields (status/assignee/priority/name/…).
 *  - only one side moved from base → that side wins
 *  - both moved → timestamps decide (remote carries SERVER time; the local
 *    timestamp is the recorded local-mutation instant)
 */
export function mergeScalar<T>(
  base: T | undefined,
  local: T,
  remote: T,
  localChangedAt: number | null,
  remoteChangedAt: number | null,
): ScalarMergeResult<T> {
  const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  if (eq(local, remote)) return { value: remote, winner: 'none' };
  if (base !== undefined && eq(local, base)) return { value: remote, winner: 'remote' };
  if (base !== undefined && eq(remote, base)) return { value: local, winner: 'local' };

  // Both changed (or no base): last write wins; ties + unknown local time → remote
  // (the remote is the source of truth and its timestamp is server time).
  if (localChangedAt !== null && remoteChangedAt !== null && localChangedAt > remoteChangedAt) {
    return { value: local, winner: 'local' };
  }
  return { value: remote, winner: 'remote' };
}

export type AssigneeHealDecision = 'heal' | 'in_sync' | 'pending' | 'local_diverged';

/**
 * Decide whether one task's local assignees should be HEALED to the remote set
 * during a `--reconcile` pass (#78). Assignees are remote-authoritative, but a
 * heal must never clobber a local change that simply hasn't pushed yet:
 *   - local == remote          → already in sync, nothing to do
 *   - a local push is pending   → let the normal sync push it first
 *   - local diverged from base  → a genuine two-sided change → leave it for a
 *                                 full sync/merge (surfaced, not silently healed)
 *   - else (local == base, only the remote moved) → safe to adopt the remote set
 *
 * Slug arrays compare order-insensitively (callers already pass them sorted, but
 * we sort defensively so a caller's ordering can never change the decision).
 */
export function planAssigneeHeal(
  local: string[],
  base: string[] | null,
  remote: string[],
  pendingPush: boolean,
): AssigneeHealDecision {
  const eq = (a: string[], b: string[]) =>
    JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (eq(local, remote)) return 'in_sync';
  if (pendingPush) return 'pending';
  if (base !== null && !eq(local, base)) return 'local_diverged';
  return 'heal';
}

/**
 * The entries of `entries` that `against` does not account for, compared in the
 * canonical form (legacy-journal.ts) and counted as a MULTISET: each entry of
 * `against` covers exactly one equal entry. The canonical form drops a 0.33.0
 * entry's time and `[je_…]` id, so two entries logged the same day with the
 * same words are equal there — and still two entries, never one.
 */
export function changelogEntriesMissingFrom(entries: string[], against: string[]): string[] {
  const left = new Map<string, number>();
  for (const e of against) {
    const n = canonicalEntry(e);
    left.set(n, (left.get(n) ?? 0) + 1);
  }
  return entries.filter((e) => {
    const n = canonicalEntry(e);
    const k = left.get(n) ?? 0;
    if (k === 0) return true;
    left.set(n, k - 1);
    return false;
  });
}

/**
 * Which of a push's new entries may become comments: only those the remote does
 * not already hold. The ledger's base says what THIS machine posted; it says
 * nothing about another machine. A teammate whose ledger predates the 0.33.0
 * journal fold (the ledger is per machine) has a stale base, and diffed against
 * it every folded entry reads as new — while the remote holds each one as a
 * comment already. So the remote's own comments decide, as a multiset over the
 * whole card: an entry is posted only while the card holds more copies of it
 * than the remote does, so a genuinely new entry with the same words as an old
 * one still goes.
 */
export function changelogEntriesToPost(newEntries: string[], cardEntries: string[], remoteComments: string[]): string[] {
  const owed = new Map<string, number>();
  for (const e of changelogEntriesMissingFrom(cardEntries, remoteComments)) {
    const n = canonicalEntry(e);
    owed.set(n, (owed.get(n) ?? 0) + 1);
  }
  return newEntries.filter((e) => {
    const n = canonicalEntry(e);
    const k = owed.get(n) ?? 0;
    if (k === 0) return false;
    owed.set(n, k - 1);
    return true;
  });
}

/**
 * Union-merge changelog entries (conflict-free by construction).
 * Remote-only entries stack on top (LIFO), local order preserved below. A
 * multiset union: an entry held N times on one side and M on the other is
 * held max(N, M) times after the merge (see changelogEntriesMissingFrom).
 */
export function unionChangelog(localEntries: string[], remoteEntries: string[]): string[] {
  return [...changelogEntriesMissingFrom(remoteEntries, localEntries), ...localEntries];
}
