/** The memory views' pure filters (plan hafiza-v2-arayuz): no React, so a test reads them alone. */
import type { RecordRow, RuleLayer, RuleRow } from '../../hooks/useMemoryView';

/**
 * The one "Waiting for you" predicate: an open question this Mac's person may answer (`forYou`,
 * the server's own `alertAccess === 'act'`, the same one its count uses). An open question for
 * someone else is only "Open".
 */
export function waitsForYou(r: Pick<RecordRow, 'status' | 'forYou'>): boolean {
  return r.status === 'waiting' && r.forYou;
}

export type KindFilter = 'all' | 'fact' | 'decision' | 'value' | 'check' | 'waiting';
export type StatusFilter = 'current' | 'replaced' | 'all';

/** The Records table's rows: a kind chip, Current | Replaced | All, and a search on text or id. */
export function filterRecords(rows: RecordRow[], kind: KindFilter, status: StatusFilter, q: string): RecordRow[] {
  const needle = q.trim().toLowerCase();
  return rows.filter((r) => {
    if (kind === 'waiting' ? !waitsForYou(r) : kind !== 'all' && r.kind !== kind) return false;
    if (status === 'current' && !(r.status === 'current' || r.status === 'waiting')) return false;
    if (status === 'replaced' && !(r.status === 'replaced' || r.status === 'answered')) return false;
    if (needle && !r.text.toLowerCase().includes(needle) && !r.id.toLowerCase().includes(needle)) return false;
    return true;
  });
}

export type RuleFilter = 'all' | RuleLayer | 'proposed';
export interface RuleListRow extends RuleRow { layer: RuleLayer; member?: string }

export const WHOSE: Record<RuleLayer, string> = { person: 'Yours, this project', 'person-global': 'Yours, every project', project: 'Project', member: 'Teammate' };

/** Every layer in one list: rules in force newest first, then the proposed ones that wait on him. */
export function flattenRules(groups: { layer: RuleLayer; member?: string; rows: RuleRow[] }[]): RuleListRow[] {
  const out: RuleListRow[] = [];
  for (const g of groups) for (const r of g.rows) out.push({ ...r, layer: g.layer, ...(g.member ? { member: g.member } : {}) });
  return out.sort((a, b) => (a.status === b.status ? b.updatedAt.localeCompare(a.updatedAt) : a.status === 'proposed' ? 1 : -1));
}
