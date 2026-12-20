import { useLayoutEffect, useMemo, useState } from 'react';
import type { PhoneRow } from '../sleepy/phoneHome';

/** Keep only identities. A refresh replaces every preview, drops closed chats and
 * appends newcomers without moving a surviving row to the head under a tap. */
export function inReadingOrder<T extends { key: string }>(latest: T[], keys: readonly string[]): T[] {
  if (!keys.length || keys.every((key, i) => latest[i]?.key === key)) return latest;
  const pending = new Map(latest.map(row => [row.key, row]));
  const rows: T[] = [];
  for (const key of keys) {
    const row = pending.get(key);
    if (row) { rows.push(row); pending.delete(key); }
  }
  return rows.concat([...pending.values()]);
}

/** One visit to a project list includes background/foreground transitions.
 * An actual navigation, or an explicit refresh, accepts the latest sort. */
export function useChatOrder(latest: PhoneRow[], scope: string | null) {
  const [held, setHeld] = useState<{ scope: string; keys: string[] } | null>(null);
  const rows = useMemo(() => held && held.scope === scope
    ? inReadingOrder(latest, held.keys) : latest, [latest, held, scope]);
  useLayoutEffect(() => {
    if (!scope) { if (held) setHeld(null); return; }
    if (held?.scope === scope && rows.length === held.keys.length && rows.every((r, i) => r.key === held.keys[i])) return;
    setHeld({ scope, keys: rows.map(r => r.key) });
  }, [held, scope, rows]);
  return { rows, changed: rows.some((row, i) => row !== latest[i]), accept: () => setHeld(null) };
}
