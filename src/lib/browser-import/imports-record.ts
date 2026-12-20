/**
 * What was imported into an agent browser, never a value (plan chrome-cookie-aktar D10).
 *
 * `<profile>/.dreamcontext-imports.json` (0600): `[{ site, from: "Chrome · Work", at, count }]`.
 * The profile folder comes from `existingProfile` (symlink-refusing, contained); here the file
 * itself is refused when it is a link, and written through a temp file and a rename.
 */

import { chmodSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isValidSite } from './sites.js';

export const IMPORTS_FILE = '.dreamcontext-imports.json';
const CAP = 1024 * 1024;

export interface ImportEntry {
  site: string;
  from: string;
  /** ISO time of the import. */
  at: string;
  count: number;
}

function clean(e: unknown): ImportEntry | null {
  if (!e || typeof e !== 'object') return null;
  const o = e as Record<string, unknown>;
  if (!isValidSite(o.site) || typeof o.from !== 'string' || typeof o.at !== 'string' || typeof o.count !== 'number') return null;
  return { site: o.site, from: o.from.slice(0, 120), at: o.at.slice(0, 40), count: Math.max(0, Math.floor(o.count)) };
}

export function readImports(profileDir: string): ImportEntry[] {
  const file = join(profileDir, IMPORTS_FILE);
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > CAP) return [];
    const v = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    return Array.isArray(v) ? v.map(clean).filter((x): x is ImportEntry => x !== null) : [];
  } catch { return []; }
}

function write(profileDir: string, entries: ImportEntry[]): boolean {
  const file = join(profileDir, IMPORTS_FILE);
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) return false;
  } catch { /* absent: fine */ }
  const staged = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(staged, JSON.stringify(entries, null, 2) + '\n', { mode: 0o600 });
    chmodSync(staged, 0o600);
    renameSync(staged, file);
    return true;
  } catch {
    rmSync(staged, { force: true });
    return false;
  }
}

/** Add or replace these sites' entries; the newest import of a site wins. */
export function recordImports(profileDir: string, added: ReadonlyArray<ImportEntry>): boolean {
  const sites = new Set(added.map((a) => a.site));
  const kept = readImports(profileDir).filter((e) => !sites.has(e.site));
  return write(profileDir, [...added.map((a) => clean(a)).filter((x): x is ImportEntry => x !== null), ...kept]);
}

export function forgetImport(profileDir: string, site: string): boolean {
  return write(profileDir, readImports(profileDir).filter((e) => e.site !== site));
}
