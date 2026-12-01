/**
 * `whiteboard export`'s plan, shared by the CLI and Telegram (2026-12-01): a Super showed the
 * owner a board's exported PNG instead of the live board because a whiteboard card reached
 * Telegram only as a text line. A whiteboard card now goes to the phone as these same pictures,
 * so the stage can always show the live board.
 */
import { liveElements } from './ops.js';
import { tagBBox } from './layout.js';
import { contentRegion } from './render.js';
import { exportShots, splitBoard, type ExportShot, type Section, type SplitMode } from './split.js';
import { readWhiteboard } from './store.js';
import { shootBoard } from './board-shots.js';
import type { WhiteboardElement } from './widgets.js';

/**
 * The pictures an export of `live` makes: one tagged group (`tag`), the board split for a phone
 * (`split`), or one overview picture shrunk to fit one photo (neither).
 */
export function boardExportPlan(live: readonly WhiteboardElement[], slug: string, opts: { split?: SplitMode; tag?: string } = {}): { sections: Section[]; shots: ExportShot[] } {
  let sections: Section[];
  if (opts.tag !== undefined) {
    tagBBox(live, opts.tag); // names the tags there are when this one is not
    sections = splitBoard(live, 'tags', { wholeGroups: true }).filter((s) => s.tag === opts.tag);
  } else if (opts.split) {
    sections = splitBoard(live, opts.split, { wholeGroups: opts.split === 'tags' });
  } else {
    sections = [{ label: slug, region: contentRegion(live, 20) }];
  }
  return { sections, shots: exportShots(live, sections, { fit: opts.tag === undefined && !opts.split }) };
}

/** One phone picture of a board: the PNG and its section's label. */
export interface BoardPicture { png: Buffer; label: string }

/**
 * A board as Telegram gets it: `whiteboard export <slug> --split tags`, drawn by the app's own
 * renderer. Null when it has nothing to draw or cannot be drawn (no browser, no dashboard build):
 * the caller falls back to its text line.
 */
export async function boardPhonePictures(contextRoot: string, slug: string): Promise<BoardPicture[] | null> {
  try {
    const live = liveElements(readWhiteboard(contextRoot, slug).board.elements);
    const { shots } = boardExportPlan(live, slug, { split: 'tags' });
    if (!shots.length) return null;
    const { shots: taken } = await shootBoard({
      contextRoot, slug, markBoard: true,
      plans: shots.map((s) => ({ region: s.region, ids: s.ids ?? null, width: s.width })),
    });
    return taken.map((t, i) => ({ png: t.png, label: shots[i].label }));
  } catch (err) {
    // The text line still goes; the log says why the pictures did not.
    process.stderr.write(`[telegram] whiteboard ${slug} not drawn as pictures: ${err instanceof Error ? err.message : String(err)}\n`);
    return null;
  }
}
