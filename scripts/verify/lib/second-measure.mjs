/**
 * Which part of the load measurement is measured a second time, by itself (refetch-load.mjs).
 *
 * On 2026-12-25 a 16-minute run was red over ONE row, 201.2 ms against a limit of 200, and the whole
 * run was started again. A row over its limit by a hair is now measured once more with only the part
 * it belongs to. Every rule here keeps the gate as strict as that second whole run was:
 *   - one second measure per run, never a third;
 *   - only when EVERY red row missed by a hair: one real miss and the run is red at once;
 *   - every row of the repeated part is judged by its second value, also one that was green before;
 *   - a row is repeated under the load it was measured with. The server's rows (the longest pause
 *     among them) are a maximum over the whole desktop part, so they repeat that whole part, on
 *     a server started again: a shorter look, or a warm server, would find fewer pauses.
 */

/** Over the limit by at most this share of it. */
export const HAIR = 0.05;

export const missedByAHair = (r) => !r.ok && typeof r.value === 'number' && r.limit > 0 && r.value > r.limit && r.value <= r.limit * (1 + HAIR);

/** The parts to measure again, or null: nothing is red, or something is red for real. */
export function secondMeasure(results) {
  const red = results.filter((r) => !r.ok);
  if (!red.length || !red.every((r) => r.part && missedByAHair(r))) return null;
  return [...new Set(red.map((r) => r.part))];
}

/** Record a row; a second value of the same row takes its place and keeps the first beside it. */
export function recordRow(results, row) {
  const i = results.findIndex((r) => r.name === row.name);
  if (i < 0) results.push(row);
  else results[i] = { ...row, first: results[i].detail };
}
