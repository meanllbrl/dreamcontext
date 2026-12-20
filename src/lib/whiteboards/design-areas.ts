/**
 * A picture screen's link areas as every command names them (studio-yapi C3): numbered from 1 in
 * their stored order, so `design links` lists, `design status` reports and `design link rm --area <n>`
 * removes the same area. One place, so the number an agent reads is the one it removes.
 */
import type { MasterPicture } from './design.js';

/** One link area as a line names it: its number (1-based, what `design link rm --area` takes), box and target. */
export interface AreaRow { n: number; box: string; go: string; outside: boolean }

/** A picture's link areas, numbered as `design links` prints them and `design link rm --area <n>` removes them. */
export function areaRows(p: MasterPicture): AreaRow[] {
  return (p.areas ?? []).map((a, i) => ({ n: i + 1, box: `${a.x},${a.y},${a.w},${a.h}`, go: a.go, outside: a.x + a.w > p.px[0] || a.y + a.h > p.px[1] }));
}

/** The line `design links` and `design status` name one area by: `#2 0,2400,585,132 → hafta`. */
export function areaLabel(r: AreaRow): string {
  return `#${r.n} ${r.box} → ${r.go}`;
}
