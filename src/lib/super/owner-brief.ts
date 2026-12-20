/**
 * A job's one-line brief is its title for the owner everywhere (agenda, phone, Telegram, job card).
 * The Super once wrote `--brief "<job> · <mode> <model>/<effort>"` (telefon-ajanda-duzen C4): the
 * machine fields left on the end are dropped here; the mode, model and effort stay in their own
 * fields on the job. Any other text is returned unchanged (a "·" in the middle stays). Pure.
 */
export const MACHINE_TAIL = /\s+·\s+(basic|plan|develop|review|council)(\s+[\w.-]+\/[\w-]+)?\s*$/i;

export function ownerBrief(line: string): string {
  const m = MACHINE_TAIL.exec(line);
  if (!m) return line;
  const kept = line.slice(0, m.index);
  // A brief that is only the machine fields keeps itself: a title is never emptied.
  return kept.trim() ? kept : line;
}
