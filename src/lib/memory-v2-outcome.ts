import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { bulletId, splitBullets } from './memory-record.js';
import { MEMORY_REL } from './memory-index.js';
import { leadInGroupLines, notesCarried, paragraphNotesAsBullets } from './memory-v2-notes.js';
import { bulletSuperseded, liveRecords, loadFold } from './records-store.js';
import { rulesView } from './memory-view.js';
import type { MemoryV2Report } from './memory-version.js';
import { notesMoveMarked } from '../migrations/0.50.4-memory-v2.js';

/**
 * What the move to V2 really did, counted by code (plan v2-tasima-kok, owner 19 Dec): the one line
 * every surface repeats (status, the Settings card, the settle chat's first line, its ledger entry,
 * the done that reaches the Super). An agent never writes "moved" from fixed text: a move that carried
 * nothing is named "NOTHING CARRIED", never a success.
 *
 *   carried   every memory note is a record now (or there was none to carry)
 *   partial   some notes became records, some are still only prose
 *   nothing   no note became a record and nothing was tagged
 */
export type MoveVerdict = 'carried' | 'partial' | 'nothing';

export interface MoveOutcome {
  verdict: MoveVerdict;
  /** Notes of `core/2.memory.md` carried into records. */
  recordsMoved: number;
  /** Notes still only prose in `core/2.memory.md` (not superseded by any record). */
  notesLeft: number;
  /** Live records now (facts, decisions, values; alerts and checks apart). */
  recordsNow: number;
  /** Rules and notes the move tagged; left for the first V2 sleep's tagging. */
  tagged: number;
  leftForSleep: number;
  /** What stays a file by design, read whole or by heading as before. */
  files: { coreFiles: number; knowledge: number; rules: number };
  /** The one line, the same on every surface. */
  line: string;
}

const isLink = (p: string): boolean => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

function countMarkdown(dir: string): number {
  let n = 0;
  const walk = (d: string): void => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const p = join(d, name);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p);
      else if (name.endsWith('.md')) n += 1;
    }
  };
  walk(dir);
  return n;
}

/**
 * Notes of `core/2.memory.md` no record has replaced. `groupsOnly`: only the lead-in groups the move
 * leaves as prose by design (a note written after the move is new prose, never "not carried").
 */
function notesStillProse(root: string, groupsOnly = false): number {
  const file = join(root, MEMORY_REL);
  if (!existsSync(file) || isLink(file)) return 0;
  let fold = null;
  try { fold = loadFold(root).fold; } catch { fold = null; }
  // A note written as a bold-lead paragraph counts as a note too (it is one, with no list marker).
  const text = paragraphNotesAsBullets(readFileSync(file, 'utf-8')).text;
  const grouped = groupsOnly ? leadInGroupLines(text) : null;
  return splitBullets(text)
    .filter((b) => (!grouped || grouped.has(b.line)) && !bulletSuperseded(fold, bulletId(MEMORY_REL, b.heading, b.lead, b.ordinal), b.text)).length;
}

/**
 * The outcome of the move for the brain at `root`, counted now. Never throws. `light`: skip the file
 * counts (knowledge walk, rules read): the app's version route answers every surface's bar, so it
 * counts only the notes and records; its line then leaves the files clause out.
 */
export function moveOutcome(root: string, report: Pick<MemoryV2Report, 'tagged' | 'leftForSleep' | 'notesRemoved' | 'archived'> | null, home: string = homedir(), opts: { light?: boolean } = {}): MoveOutcome {
  const recordsMoved = notesCarried(root);
  // Once the notes step finished (its ledger marker), every note there at the move was carried: a
  // bullet written after it (sleep still writes Known Issues) is new prose, never "not carried".
  // A lead-in group the move could not fold into one note stays prose by design: still counted as left.
  const notesLeft = (() => { try { return notesStillProse(root, notesMoveMarked(root)); } catch { return 0; } })();
  let recordsNow = 0;
  try { recordsNow = liveRecords(loadFold(root).fold).filter((r) => r.kind !== 'alert' && r.kind !== 'check').length; } catch { recordsNow = 0; }
  const coreFiles = (() => { try { return readdirSync(join(root, 'core')).filter((n) => /^\d+\..+\.md$/.test(n) && n !== '0.soul.md' && `core/${n}` !== MEMORY_REL).length; } catch { return 0; } })();
  const knowledge = opts.light ? 0 : countMarkdown(join(root, 'knowledge'));
  let rules = 0;
  if (!opts.light) { try { rules = rulesView(root, { home }).counts.all; } catch { rules = 0; } }
  const tagged = report?.tagged ?? 0;
  const leftForSleep = report?.leftForSleep ?? 0;
  const verdict: MoveVerdict = recordsMoved === 0 && notesLeft > 0 && tagged === 0
    ? 'nothing'
    : notesLeft > 0 ? 'partial' : 'carried';
  const files = `stayed files by design: soul and ${coreFiles} other core file${coreFiles === 1 ? '' : 's'}, ${knowledge} knowledge file${knowledge === 1 ? '' : 's'}, ${rules} rule${rules === 1 ? '' : 's'}`;
  const removed = report?.notesRemoved ?? 0;
  const cut = removed > 0 ? `, ${removed} carried note${removed === 1 ? '' : 's'} taken out of core/2.memory.md` : '';
  const archived = report?.archived?.files.length ? `; old cloud search index (${(report.archived.bytes / 1024 / 1024).toFixed(1)} MB) moved into the backup` : '';
  const counts = `${recordsMoved} note${recordsMoved === 1 ? '' : 's'} became records (${recordsNow} live records now)${cut}, ${notesLeft} note${notesLeft === 1 ? '' : 's'} still only in core/2.memory.md, ${tagged} tagged, ${leftForSleep} left for sleep's tagging at the press${archived}${opts.light ? '' : `; ${files}`}`;
  const line = verdict === 'nothing'
    ? `Outcome: NOTHING CARRIED. The switch is on V2 but no memory note became a record and nothing was tagged: ${counts}. This is not a finished move.`
    : verdict === 'partial'
      ? `Outcome: PARTLY CARRIED. ${counts}.`
      : `Outcome: carried. ${counts}.`;
  return { verdict, recordsMoved, notesLeft, recordsNow, tagged, leftForSleep, files: { coreFiles, knowledge, rules }, line };
}
