/**
 * Moved assets (studio-yapi C7): a Studio image that was really a product screen moves into its
 * design as a picture screen; the asset stays, hidden, as an archive with its comments, and its
 * `studio.movedTo` names the screen (`<flow>/<screen>`). Every list (Home, Library, folders,
 * Waiting on you, folder suggestions) leaves it out while that screen exists; a write to it is
 * refused with the command that writes the screen; opening it opens the screen. A `movedTo` that
 * no longer resolves puts the asset back in its folder with a note (`moved-unresolved`).
 */
import { resolveGo, type LinkScreen } from '../whiteboards/design-links.js';
import { designState, type DesignState, type StateProblem } from '../whiteboards/design-state.js';
import { designOf } from '../whiteboards/design-ops.js';
import { readWhiteboard } from '../whiteboards/store.js';
import { assetBoards, isProblem, type AssetRow, type StudioAsset } from './asset.js';

export const MOVED_TO_RE = /^[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}(?::[a-z0-9][a-z0-9-]{0,63})?$/;

function flowsOf(s: DesignState): Record<string, LinkScreen[]> {
  const out: Record<string, LinkScreen[]> = {};
  for (const f of s.flows) out[f.slug] = f.groups.flatMap((g) => g.screens.map((sc) => ({ key: sc.key, master: sc.master, variant: sc.variant, step: sc.step })));
  return out;
}

/** Where a `movedTo` leads now (its flow and screen key), or null when it does not resolve. */
export function movedScreen(s: DesignState, movedTo: string): { flow: string; key: string } | null {
  if (!MOVED_TO_RE.test(movedTo)) return null;
  const flows = flowsOf(s);
  const r = resolveGo(movedTo, { flow: '', screens: [], flows });
  return r.target && r.target !== 'back' ? r.target : null;
}

/** The moved assets whose screen exists now (slug → its screen). */
export function movedAssets(root: string, s: DesignState = designState(root), rows: readonly AssetRow[] = assetBoards(root)): Map<string, { flow: string; key: string; movedTo: string }> {
  const out = new Map<string, { flow: string; key: string; movedTo: string }>();
  for (const row of rows) {
    if (isProblem(row.asset) || !row.asset.movedTo) continue;
    const hit = movedScreen(s, row.asset.movedTo);
    if (hit) out.set(row.slug, { ...hit, movedTo: row.asset.movedTo });
  }
  return out;
}

/** `design status`'s `moved-unresolved` rows: a moved asset whose screen is gone. */
export function movedProblems(root: string, s: DesignState): StateProblem[] {
  const out: StateProblem[] = [];
  for (const row of assetBoards(root)) {
    if (isProblem(row.asset) || !row.asset.movedTo) continue;
    if (!movedScreen(s, row.asset.movedTo)) out.push({ code: 'moved-unresolved', text: `Studio image '${row.name}' (studio:${row.slug}) moved to ${row.asset.movedTo}, which is not a screen now: it is back in its folder. Point it at its screen (studio set ${row.slug} --moved-to <flow>/<screen>) or clear it (--moved-to "")`, board: row.slug });
  }
  return out;
}

/** The refusal a write to a moved asset gets: the command that writes its screen. */
export function movedRefusal(root: string, slug: string, asset: StudioAsset, s: DesignState = designState(root)): string | null {
  if (!asset.movedTo) return null;
  const hit = movedScreen(s, asset.movedTo);
  if (!hit) return null;
  const master = hit.key.split(':')[0]!;
  let dark = '';
  try { if (designOf(readWhiteboard(root, hit.flow).board).masters.get(master)?.master.picture?.dark) dark = ' --picture-dark <file>'; } catch { /* no hint */ }
  return `studio:${slug} moved to the design screen ${hit.flow}/${hit.key}: a product screen is a design screen now. Write its new picture there: dreamcontext design master ${hit.flow} ${master} --picture <file>${dark}`;
}
