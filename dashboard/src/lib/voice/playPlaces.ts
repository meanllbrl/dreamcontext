/**
 * Where he left each voice message or audio file (owner 2026-12-26: another page and back, and it
 * started from the beginning), kept on this device: a page change, another audio taking over or
 * closing the app never sends him back to the start. A finished audio has no place, so its next
 * play starts at the beginning.
 */
export interface PlayPlace { sec: number; dur: number }

export const PLACES_KEY = 'dc-voice-places';
const KEEP = 200;
/** Closer to the end than this counts as finished: playing the last blink of an audio helps nobody. */
const END_SEC = 0.5;

/** [key, second, length], the oldest first. */
type Row = [string, number, number];

function rows(): Row[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(PLACES_KEY) ?? '[]');
    return Array.isArray(v)
      ? v.filter((r): r is Row => Array.isArray(r) && typeof r[0] === 'string' && Number.isFinite(r[1]) && Number.isFinite(r[2]))
      : [];
  } catch { return []; }
}

export function readPlace(key: string): PlayPlace | null {
  const r = rows().find((x) => x[0] === key);
  return r ? { sec: r[1], dur: r[2] } : null;
}

/** Keep the place, or drop it when it is the start or the end. The list is read again on every
 *  write: another window of the app keeps its own audios in it. */
export function savePlace(key: string, sec: number, dur: number): void {
  try {
    const rest = rows().filter((r) => r[0] !== key);
    if (sec > 0 && dur > 0 && sec < dur - END_SEC) rest.push([key, Math.round(sec * 100) / 100, Math.round(dur * 100) / 100]);
    localStorage.setItem(PLACES_KEY, JSON.stringify(rest.slice(-KEEP)));
  } catch { /* storage off: nothing to remember with */ }
}

/** The place still belongs to an audio of this length (a file written again under the same name
 *  is another audio). A recorder's own clock and the file's length differ a little. */
export function placeFits(place: PlayPlace, dur: number): boolean {
  return Math.abs(place.dur - dur) <= Math.max(1.5, dur * 0.03);
}
