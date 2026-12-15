/**
 * Blocker 11: a screen's desktop and tablet layouts belong to ONE frame, not to separate masters.
 * Tilki drew them as twins by name (`ekran-p-gun-bireysel` and `ekran-d-gun-bireysel`); `fold`
 * marks each desktop/tablet twin as a device layout of its phone screen (`device: { of, size }`),
 * so the flow shows one frame with device pills. Only a mark is added; `unfold` removes it.
 */
import { normalizeLevel, type DeviceLayout } from './design.js';
import { designOf } from './design-ops.js';
import type { Whiteboard } from './format.js';

export interface FoldStep { master: string; of: string; size: DeviceLayout }

const SEG: Record<string, DeviceLayout> = { d: 'desktop', t: 'tablet' };

/** The phone twin's name of a desktop (`d`) or tablet (`t`) master, by its one-letter segment. */
export function phoneTwin(name: string): { of: string; size: DeviceLayout } | null {
  const parts = name.split('-');
  const i = parts.findIndex((p) => p in SEG);
  if (i < 0) return null;
  const size = SEG[parts[i]];
  const twin = [...parts];
  twin[i] = 'p';
  return { of: twin.join('-'), size };
}

/** Which masters of a flow board `fold` would mark (screens with a phone twin, not yet marked). */
export function foldPlan(board: Whiteboard): FoldStep[] {
  const masters = designOf(board).masters;
  const out: FoldStep[] = [];
  for (const [name, e] of masters) {
    if (e.master.device || normalizeLevel(e.master.level) !== 'screen') continue;
    const t = phoneTwin(name);
    if (!t) continue;
    const twin = masters.get(t.of);
    if (!twin || twin.master.device || normalizeLevel(twin.master.level) !== 'screen') continue;
    out.push({ master: name, of: t.of, size: t.size });
  }
  return out.sort((a, b) => a.master.localeCompare(b.master));
}
