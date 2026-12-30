import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { currentLogin } from '../agents/owner.js';
import { automationsRegistryPath } from '../automations/registry.js';
import { readFileCachedSync } from '../live-data/file-cache.js';

/**
 * The mention picker's rows, KEPT between asks (owner 2026-12-26: Threads froze as a post opened).
 *
 * Every opened post asks for the whole list, and each ask read every member's manifest, prompt,
 * approval and face again on the server's one thread: 150 to 250 ms here, seconds on a loaded Mac,
 * with every other request waiting behind it. Now a project's rows are built again only when a file
 * they come from changed: its members, their photos, the approvals, the approved texts, the global
 * agents, or who is signed in. No watcher (the CLI and a team pull write the same files): one stamp
 * per ask, as in `file-cache.ts`.
 *
 * The list only OFFERS a target. A send plans its target again from the files (`planTarget`), so a
 * member that was just closed is refused there whatever this list says.
 */

type Line = string;

function stampFile(abs: string, out: Line[]): void {
  try {
    const st = lstatSync(abs, { bigint: true });
    out.push(`${abs}\t${st.ino}\t${st.size}\t${st.mtimeNs}\t${st.ctimeNs}`);
  } catch { out.push(`${abs}\t-`); }
}

/** A missing folder is one with no files. A folder's direct files; `deep`: the files one folder down too (an agent's own folder). */
function stampFolder(dir: string, out: Line[], deep = false): void {
  let list: import('node:fs').Dirent[];
  try { list = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of list) {
    if (d.name === '.DS_Store' || d.name.endsWith('.tmp')) continue;
    if (!d.isDirectory()) stampFile(join(dir, d.name), out);
    else if (deep) stampFolder(join(dir, d.name), out);
  }
}

const digest = (lines: readonly Line[]): string => createHash('sha1').update(lines.join('\n')).digest('base64url');

/** What every project's rows depend on: the approvals, the approved texts, the global agents, who is
 *  signed in. The registry goes in by its TEXT: it is written again with the same words often. */
export function machineStamp(home: string = homedir()): string {
  const dc = join(home, '.dreamcontext');
  const out: Line[] = [];
  try { out.push(readFileCachedSync(automationsRegistryPath(home), 'sha1', (text) => createHash('sha1').update(text).digest('base64url'))); }
  catch { stampFile(automationsRegistryPath(home), out); }
  stampFolder(join(dc, 'approved-texts'), out);
  stampFolder(join(dc, 'agents'), out, true);
  try { out.push(currentLogin()); } catch { out.push('-'); }
  return digest(out);
}

/** What one project's member rows depend on beside the machine's: its members, its automations (one
 *  may share a member's slug and then wins) and their photos. Never its posts, runs or output. */
export function teamStamp(contextRoot: string): string {
  const out: Line[] = [];
  stampFolder(join(contextRoot, 'agents'), out, true);
  stampFolder(join(contextRoot, 'automations'), out);
  stampFolder(join(contextRoot, 'automations', 'photos'), out);
  return digest(out);
}

/** The Super's record: on or off, and nothing else of it, is what a row says. */
export function fileStamp(path: string): string {
  const out: Line[] = [];
  stampFile(path, out);
  return out[0];
}

/** What a build gives. `whole: false`: something could not be read just now, so it answers this ask and
 *  is not kept (a member with a passing read error would be missing until a file changed). */
export interface Built<T> { value: T; whole: boolean }
interface Kept { stamp: string; at: number; built: Promise<Built<unknown>> }
const kept = new Map<string, Kept>();
/** More projects than a Mac has; the oldest goes first. */
const KEEP = 400;
/** Even with no file changed a value is built again after this long: a reader below that answers a
 *  read error with "none" is healed, whatever it did not say. */
const KEEP_MS = 10 * 60_000;
let builds = 0;

/** `build`'s value for `key` while `stamp` stands. The stamp is taken BEFORE the build, so a file
 *  that changes meanwhile is a new stamp on the next ask. Callers copy what they change. Two asks at
 *  once share one build. */
export async function keptFor<T>(key: string, stamp: string, build: () => Promise<Built<T>>): Promise<T> {
  const had = kept.get(key);
  if (had && had.stamp === stamp && Date.now() - had.at < KEEP_MS) return (await had.built).value as T;
  builds += 1;
  const entry: Kept = { stamp, at: Date.now(), built: build() };
  const drop = (): void => { if (kept.get(key) === entry) kept.delete(key); };
  kept.delete(key);
  kept.set(key, entry);
  if (kept.size > KEEP) kept.delete(kept.keys().next().value as string);
  try {
    const out = await entry.built;
    if (!out.whole) drop();
    return out.value as T;
  } catch (err) { drop(); throw err; }
}

/** Tests only: how many times something was built. */
export function keptBuilds(): number { return builds; }
/** Tests only. */
export function _resetKept(): void { kept.clear(); builds = 0; }
