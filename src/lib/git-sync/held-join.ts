/**
 * THE ONE JOIN of more than two versions of a held file: mine and every version of the team's it met,
 * or the team's alone where this Mac has no text of it.
 *
 * All of them are compared with the base at once. They are never joined two by two with a marked text
 * in between: git would read the lines of its `before` part as the file's own, and a change of mine
 * could end up there, shown to nobody.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGitBuffer } from './sync-run.js';

export interface Joined {
  text: string;
  /** Places where two versions differ. */
  places: number;
}

interface Hunk { v: number; from: number; to: number; lines: string[] }

const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const whole = (text: string): string => (text === '' || text.endsWith('\n') ? text : `${text}\n`);

/** What each version changed of the base, in the base's line numbers. */
function changesOf(base: string, versions: readonly string[]): Hunk[] {
  const dir = mkdtempSync(join(tmpdir(), 'dc-held-'));
  try {
    writeFileSync(join(dir, 'base'), base, { mode: 0o600 });
    return versions.flatMap((text, v) => {
      if (text === base) return [];
      writeFileSync(join(dir, 'version'), text, { mode: 0o600 });
      // Exactly the bytes, whatever this Mac's git settings say about line ends, tools or context.
      const diff = runGitBuffer(dir, ['-c', 'core.autocrlf=false', '-c', 'core.attributesFile=/dev/null', 'diff', '--no-index', '--text', '--no-color', '--no-ext-diff', '--no-textconv', '--inter-hunk-context=0', '-U0', '--', 'base', 'version'], { okUpTo: 1 }).toString('utf-8');
      const lines = linesOf(text);
      return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map((m) => {
        const [had, has] = [Number(m[2] ?? 1), Number(m[4] ?? 1)];
        // git names the line BEFORE an empty range.
        const [from, at] = [Number(m[1]) - (had ? 1 : 0), Number(m[3]) - (has ? 1 : 0)];
        return { v, from, to: from + had, lines: lines.slice(at, at + has) };
      });
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** `past`: for each version of the team's the texts its own line of work had before it (a null text: one
 *  nobody can compare), read only where it is asked for: that can be a long history. */
function joinLines(base: string, versions: readonly string[], past: ReadonlyArray<(() => readonly (string | null)[]) | null>, differ: (texts: string[], before: string) => string): Joined {
  const was = linesOf(base);
  const read = new Map<number, Hunk[] | null>();
  const wentBack = (v: number, from: number, to: number): boolean => {
    if (!read.has(v)) {
      const texts = [...new Set(past[v]!())];
      read.set(v, texts.includes(null) ? null : changesOf(base, texts as string[]));
    }
    const had = read.get(v)!;
    return had === null || had.some((h) => h.from <= to && h.to >= from);
  };
  const cut = (from: number, to: number): string => was.slice(from, to).join('');
  const all = changesOf(base, versions).sort((a, b) => a.from - b.from || a.to - b.to);
  let [text, pos, places] = ['', 0, 0];
  for (let i = 0; i < all.length;) {
    // Changes that touch are one place, as git's own merge has it.
    const from = all[i]!.from;
    let to = all[i]!.to;
    const here: Hunk[] = [];
    while (i < all.length && all[i]!.from <= to) { to = Math.max(to, all[i]!.to); here.push(all[i++]!); }
    const texts = versions.map((_t, v) => {
      let [out, at] = ['', from];
      for (const h of here) if (h.v === v) { out += cut(at, h.from) + h.lines.join(''); at = h.to; }
      return out + cut(at, to);
    });
    const changed = new Set(here.map((h) => texts[h.v]!));
    // As the base has it, but its own line had changed it before: a step back, somebody's change like any
    // other. It is one to ask about where another of the team's versions still has a change there.
    past.forEach((p, v) => {
      if (p && !here.some((h) => h.v === v) && here.some((h) => past[h.v]) && wentBack(v, from, to)) changed.add(texts[v]!);
    });
    if (changed.size > 1) places++;
    text += cut(pos, from) + (changed.size > 1 ? differ(texts, cut(from, to)) : [...changed][0]!);
    pos = to;
  }
  return { text: text + cut(pos, was.length), places };
}

/**
 * Every version in one text. Where two differ: `marked`, each one under its own name (mine, before,
 * team), for whoever joins them; `both`, their lines one after the other, unmarked: nothing is missing
 * from it, but it need not be a program or valid JSON, so it is only ever compared, never a result.
 * `mine` null: this Mac has no text of it. `past`: for each of the team's versions the texts it grew
 * from since the base; where it went back to the base's text while another version
 * has a change, that is a place too.
 *
 * Line by line in every file. The merges that know a format (a note's frontmatter key by key, a JSON by
 * its entries' ids) pick a side in silence where both set one field; between two versions of the team's
 * that put the older one back. Here such a field is a place like any other, for sleep to say.
 */
export function joinVersions(base: string, mine: string | null, team: readonly string[], differ: 'marked' | 'both', past: (i: number) => readonly (string | null)[] = () => []): Joined {
  const names = [...(mine === null ? [] : ['mine']), ...team.map((_t, i) => `team, ${i + 1} of ${team.length}`)];
  const grew = [...(mine === null ? [] : [null]), ...team.map((_t, i) => () => past(i))];
  return joinLines(base, [...(mine === null ? [] : [mine]), ...team], grew, (texts, before) => {
    if (differ === 'both') return [...new Set(texts.map(whole))].join('');
    const teams = new Set(texts.slice(mine === null ? 0 : 1));
    if (mine !== null && teams.size === 1) return `<<<<<<< mine\n${whole(texts[0]!)}||||||| before\n${whole(before)}=======\n${whole(texts[1]!)}>>>>>>> team\n`;
    return `<<<<<<< ${names[0]}\n${whole(texts[0]!)}||||||| before\n${whole(before)}${texts.slice(1).map((t, i) => `======= ${names[i + 1]}\n${whole(t)}`).join('')}>>>>>>> team\n`;
  });
}
