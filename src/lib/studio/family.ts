/**
 * Where a new Studio asset is filed when nobody names a folder (owner, 2026-12-09: 114 videos in
 * one flat list, "ben nasıl bulacağım bunları"). The same rule as a design and its sections: a set
 * of related items is ONE folder with its parts inside. A new asset joins the folder its family
 * already sits in; a new family gets a folder of its own name; a title with no family stays
 * unfiled (the CLI says so and names `studio folder add`).
 */
import { cleanFolders } from './asset.js';

const fold = (s: string) => s.toLocaleLowerCase('tr').normalize('NFKD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim();

/** A title's family: the part before its first ` · `, `:` or ` (` ("Reklam PR1 · VP kurgusu: …" → "Reklam PR1"). Null: no such part. */
export function familyOf(title: string): string | null {
  const m = /^(.+?)(?:\s+·\s+|\s*:\s+|\s+\()/u.exec(title.trim());
  const lead = m?.[1]?.trim();
  return lead && lead.length >= 2 ? lead : null;
}

/** The first two words, letters and digits only ("Reklam görseli HW1A: …" → "reklam gorseli"). */
function lead2(title: string): string {
  return fold(title).replace(/[^\p{L}\p{N} ]+/gu, ' ').split(' ').filter(Boolean).slice(0, 2).join(' ');
}

function mostCommon(lists: readonly string[][]): string | null {
  const n = new Map<string, number>();
  for (const l of lists) for (const f of l) n.set(f, (n.get(f) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'tr'))[0]?.[0] ?? null;
}

/** A family without its trailing number and suffix ("Reklam PR13" / "Reklam PA2-R" → "reklam pr" / "reklam pa"). */
function series(fam: string): string {
  return fold(fam).replace(/[\d]+(?:-[a-z0-9]+)?$/u, '').trim();
}

/** The folder a new asset titled `title` goes in, from the assets already filed. */
export function suggestFolder(title: string, existing: readonly { title: string; folders?: readonly string[] }[]): string | null {
  const filed = existing.filter((e) => e.folders && e.folders.length > 0);
  const fam = familyOf(title);
  if (fam) {
    const f = fold(fam);
    const same = filed.filter((e) => { const ef = familyOf(e.title); return ef !== null && fold(ef) === f; });
    const hit = mostCommon(same.map((e) => [...e.folders!]));
    if (hit) return hit;
  }
  // The same series with another number ("Reklam PR13" beside PR1..PR12): it joins the folder
  // the series sits in, unless each of those folders is named for its own family (then the new
  // family gets its own, below).
  if (fam && series(fam) !== fold(fam)) {
    const ser = series(fam);
    const same = filed.filter((e) => { const ef = familyOf(e.title); return ef !== null && series(ef) === ser && ser !== fold(ef); });
    const shared = same.filter((e) => !e.folders!.some((f) => fold(f) === fold(familyOf(e.title)!)));
    const hit = mostCommon(shared.map((e) => [...e.folders!]));
    if (hit) return hit;
  }
  const two = lead2(title);
  if (two.includes(' ')) {
    const same = filed.filter((e) => lead2(e.title) === two);
    const hit = mostCommon(same.map((e) => [...e.folders!]));
    if (hit) return hit;
  }
  return fam ? cleanFolders([fam])[0] ?? null : null;
}
