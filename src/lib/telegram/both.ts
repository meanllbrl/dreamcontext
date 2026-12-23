/**
 * The one shape of a fixed line the OWNER reads: both languages side by side. `both({ tr, en })`
 * does not compile without `en`, or with an `en` whose keys differ, so a line in one language only
 * cannot enter a table. Which language he reads: `langOf(ab)` (server/rooms/owner-lang.ts).
 */
import type { RoomLang } from './room-lines.js';

export type Both<T> = Readonly<Record<RoomLang, T>>;
export function both<T>(lines: { tr: T; en: NoInfer<T> }): Both<T> { return lines; }

/** Is `text` this line of the table, in either language? What a tap answered is told apart by its
 *  words, and his language may have changed between the answer and the check. */
export function isLine<K extends string>(table: Both<Readonly<Record<K, unknown>>>, key: K, text: string): boolean {
  return text === table.tr[key] || text === table.en[key];
}
