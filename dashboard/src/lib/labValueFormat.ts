/**
 * A Lab value written for reading (moved from components/lab/chartBody.tsx, telefon-kucuk-paket C2:
 * the phone's insight widget face writes its number with it, never drawing a Lab chart). Named apart
 * from the two other `formatValue`s (lab/chart/format.ts, lib/scorecardModel.ts).
 */
export function formatValue(v: number | null, unit: string | null): string {
  if (v === null) return '\u2014';
  return `${v.toLocaleString()}${unit ? ` ${unit}` : ''}`;
}

/** What stands beside a number: "x · Autumn", "$", or '' (mirror of `src/lib/lab/headline.ts`): a part's number never goes without its name. */
export function unitWithPart(unit: string | null | undefined, part: string | null | undefined): string {
  return [unit, part].filter(Boolean).join(' · ');
}
