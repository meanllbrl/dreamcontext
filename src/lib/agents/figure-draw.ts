/**
 * The 8 agent figures as plain drawing steps, for a drawer that has no SVG (the Threads widget's
 * Scriptable copy on the iPhone Home Screen, threads-widget T7). Copied from the small drawings
 * `dashboard/src/components/agents/figure/shape-<n>-24.svg` (viewBox `5 11 82 82`: no dream-stone,
 * thicker eyes); `tests/unit/apps-widget-phone.test.ts` checks every body path and eye against
 * those files, so a redrawn figure fails the test until this table follows it.
 *
 * `b`: the body, a path (`d`, its round stroke `w`), a circle with a bite (`c`, `bite`) or a
 * rotated ellipse (`e`: cx, cy, rx, ry, degrees). `k`: the eyes, stroked paths or filled rects
 * (`r`: x, y, w, h, corner radius).
 */
export type FigureBody = { d: string; w: number } | { c: [number, number, number]; bite: [number, number, number] } | { e: [number, number, number, number, number] };
export type FigureEye = { d: string; w: number } | { r: [number, number, number, number, number] };
export interface FigureDraw { b: FigureBody; k: FigureEye[] }

/** The drawings' frame: x, y and side of the `-24` viewBox. */
export const FIGURE_FRAME = [5, 11, 82] as const;

export const FIGURE_DRAW: readonly FigureDraw[] = [
  {
    b: { d: 'M14 28 Q14 18 26 20 Q46 24 66 20 Q78 18 78 28 Q74 50 78 72 Q78 82 66 80 Q46 76 26 80 Q14 82 14 72 Q18 50 14 28 Z', w: 6 },
    k: [{ d: 'M24 46 Q33 57 42 46', w: 10 }, { d: 'M50 46 Q59 57 68 46', w: 10 }],
  },
  {
    b: { c: [45, 54, 35], bite: [80, 22, 17] },
    k: [{ r: [25.5, 47.5, 13, 17, 6.5] }, { r: [25.5, 47.5, 13, 8.5, 0] }, { r: [48.5, 47.5, 13, 17, 6.5] }, { r: [48.5, 47.5, 13, 8.5, 0] }],
  },
  {
    b: { d: 'M10 76 Q10 30 46 28 Q82 30 82 76 Q46 84 10 76 Z', w: 6 },
    k: [{ r: [27.5, 41, 13, 16, 6.5] }, { r: [51.5, 41, 13, 16, 6.5] }],
  },
  {
    b: { d: 'M22 32 C32 14 60 16 72 30 C86 48 80 78 56 84 C38 88 42 68 28 68 C12 68 12 46 22 32 Z', w: 6 },
    k: [{ r: [31.5, 35, 13, 20, 6.5] }, { d: 'M52.5 42 Q61 52.5 69.5 42', w: 10 }],
  },
  {
    b: { d: 'M46 14 Q55 40 82 50 Q55 58 46 86 Q37 58 10 50 Q37 40 46 14 Z', w: 24 },
    k: [{ d: 'M29 47 Q36 56 43 47', w: 9 }, { d: 'M49 47 Q56 56 63 47', w: 9 }],
  },
  {
    b: { d: 'M12 78 L12 48 Q12 24 46 24 Q80 24 80 48 L80 78 Z', w: 10 },
    k: [{ d: 'M24 57 Q33 45 42 57', w: 10 }, { d: 'M50 57 Q59 45 68 57', w: 10 }],
  },
  {
    b: { e: [46, 54, 31, 36, -14] },
    k: [{ r: [28.5, 44.5, 13, 17, 6.5] }, { r: [28.5, 44.5, 13, 8.5, 0] }, { r: [51.5, 41.5, 13, 17, 6.5] }, { r: [51.5, 41.5, 13, 8.5, 0] }],
  },
  {
    b: { d: 'M46 20 L76 52 L46 82 L16 52 Z', w: 22 },
    k: [{ r: [28.5, 40.5, 13, 21, 6.5] }, { r: [50.5, 40.5, 13, 21, 6.5] }],
  },
];

/** The identity tones (`FIGURE_TONES` order) as `--agent-face-<tone>` sets them, light and dark (tokens.css). */
/** An author's initials face (threadsModel tintSlot) on the Home Screen: the app's
 *  `--agent-tint-N` tokens (dashboard/src/styles/tokens.css), each tint mixed half with onyx
 *  (#202023) so white initials read on it; caution is the one tint that changes with the theme. */
export const AGENT_TINT_HEX = {
  light: ['#105991', '#1f673b', '#393652', '#903e2d', '#4e4489', '#4e4489', '#43348a', '#904d12'],
  dark: ['#105991', '#1f673b', '#393652', '#903e2d', '#4e4489', '#4e4489', '#43348a', '#90672f'],
} as const;

export const FIGURE_TONE_HEX = {
  light: ['#7b68ee', '#8200a6', '#2535e2', '#0091ff', '#0e9a9a', '#ff5b36', '#e08c0c', '#d63f95'],
  dark: ['#9d8cff', '#c26be0', '#7280ff', '#38a9ff', '#22d3ee', '#ff7a5c', '#ffae3b', '#f472b6'],
} as const;
