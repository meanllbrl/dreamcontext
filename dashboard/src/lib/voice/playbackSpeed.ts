/**
 * The speed of a voice message (owner 2026-12-13: "hız ayarlayamıyorum"): tap the chip to step
 * 1x -> 1.5x -> 2x -> 1x. One choice per device, kept for every voice message after.
 */
export const SPEEDS = [1, 1.5, 2] as const;
export type Speed = (typeof SPEEDS)[number];

export const SPEED_KEY = 'dc-voice-speed';

export function nextSpeed(s: number): Speed {
  const i = SPEEDS.indexOf(s as Speed);
  return SPEEDS[(i + 1) % SPEEDS.length];
}

export function readSpeed(): Speed {
  try {
    const n = Number(localStorage.getItem(SPEED_KEY));
    return (SPEEDS as readonly number[]).includes(n) ? (n as Speed) : 1;
  } catch { return 1; }
}

export function saveSpeed(s: Speed): void {
  try { localStorage.setItem(SPEED_KEY, String(s)); } catch { /* storage off: it stays for this page */ }
}

/** "1x", "1.5x", "2x". */
export function speedLabel(s: number): string { return `${s}x`; }

/** Speed on an audio element with the pitch left natural. */
export function applySpeed(a: HTMLAudioElement, s: number): void {
  a.playbackRate = s;
  a.preservesPitch = true;
}
