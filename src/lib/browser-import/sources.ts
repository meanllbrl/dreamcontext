/**
 * The owner's Chromium browsers on this Mac (plan chrome-cookie-aktar D3, G5).
 *
 * One fixed table: id, display name and data folder under `~/Library/Application Support`. The
 * same ids as the shell's table (desktop/src-tauri/src/browser_import.rs `SOURCES`), which adds
 * the Keychain service and account; this side never touches the Keychain or a cookie value.
 *
 * Paths are fixed and contained: the data folder comes from the table, a profile must be a key
 * of that folder's `Local State` `profile.info_cache` and a plain directory name, and the data
 * folder, the profile folder and the `Cookies` file are no symlinks and stay inside the folder.
 */

import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';

export type SourceId = 'chrome' | 'brave' | 'edge' | 'arc' | 'vivaldi' | 'chromium';

export const SOURCES: ReadonlyArray<{ id: SourceId; name: string; folder: string }> = [
  { id: 'chrome', name: 'Chrome', folder: 'Google/Chrome' },
  { id: 'brave', name: 'Brave', folder: 'BraveSoftware/Brave-Browser' },
  { id: 'edge', name: 'Edge', folder: 'Microsoft Edge' },
  { id: 'arc', name: 'Arc', folder: 'Arc/User Data' },
  { id: 'vivaldi', name: 'Vivaldi', folder: 'Vivaldi' },
  { id: 'chromium', name: 'Chromium', folder: 'Chromium' },
];

export interface SourceProfile {
  dir: string;
  name: string;
  account?: string;
}

export interface Source {
  id: SourceId;
  name: string;
  profiles: SourceProfile[];
  lastUsed?: string;
}

/** `Local State` and profile files are small; anything bigger is not Chrome's. */
const LOCAL_STATE_CAP = 16 * 1024 * 1024;

export function isSourceId(v: unknown): v is SourceId {
  return typeof v === 'string' && SOURCES.some((s) => s.id === v);
}

export function supportDir(home: string = homedir()): string {
  return join(home, 'Library', 'Application Support');
}

function isRealDir(p: string): boolean {
  try { const st = lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; }
}

function isRealFile(p: string): boolean {
  try { const st = lstatSync(p); return st.isFile() && !st.isSymbolicLink(); } catch { return false; }
}

/** A profile folder name as `Local State` lists it: a plain directory name. */
export function plainDirName(name: unknown): name is string {
  return typeof name === 'string'
    && name.length > 0
    && name.length <= 255
    && name !== '.' && name !== '..'
    && !name.includes('/') && !name.includes('\\')
    && !name.startsWith('.')
    // eslint-disable-next-line no-control-regex
    && !/[\u0000-\u001f\u007f]/.test(name);
}

function dataDir(id: SourceId, home: string): string {
  const s = SOURCES.find((x) => x.id === id)!;
  return join(supportDir(home), s.folder);
}

function readLocalState(data: string): Record<string, unknown> | null {
  const file = join(data, 'Local State');
  if (!isRealFile(file)) return null;
  try {
    if (lstatSync(file).size > LOCAL_STATE_CAP) return null;
    const v = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}

function infoCache(state: Record<string, unknown>): Record<string, Record<string, unknown>> {
  const profile = state.profile as Record<string, unknown> | undefined;
  const cache = profile?.info_cache;
  return cache && typeof cache === 'object' ? (cache as Record<string, Record<string, unknown>>) : {};
}

/** The installed browsers and their profiles. Off macOS: none. */
export function listSources(home: string = homedir(), platform: string = process.platform): Source[] {
  if (platform !== 'darwin') return [];
  const out: Source[] = [];
  for (const s of SOURCES) {
    const data = dataDir(s.id, home);
    if (!isRealDir(data)) continue;
    const state = readLocalState(data);
    if (!state) continue;
    const cache = infoCache(state);
    const profiles: SourceProfile[] = [];
    for (const [dir, info] of Object.entries(cache)) {
      if (!plainDirName(dir) || !isRealDir(join(data, dir))) continue;
      const name = typeof info?.name === 'string' && info.name.trim() ? info.name.trim().slice(0, 80) : dir;
      const account = typeof info?.user_name === 'string' && info.user_name.trim() ? info.user_name.trim().slice(0, 120) : undefined;
      profiles.push(account ? { dir, name, account } : { dir, name });
    }
    if (profiles.length === 0) continue;
    profiles.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    const last = (state.profile as Record<string, unknown> | undefined)?.last_used;
    const lastUsed = typeof last === 'string' && profiles.some((p) => p.dir === last) ? last : undefined;
    out.push(lastUsed ? { id: s.id, name: s.name, profiles, lastUsed } : { id: s.id, name: s.name, profiles });
  }
  return out;
}

export type CookiesFileResult =
  | { ok: true; file: string }
  | { ok: false; reason: 'unknown_source' | 'not_installed' | 'unknown_profile' | 'site_not_signed_in' | 'read_failed' };

/**
 * The profile's `Cookies` file, by the same rule the shell applies: listed in `info_cache`, a
 * plain name, no symlink at the data folder, the profile folder or the file, canonical path
 * inside the data folder. Newer Chrome keeps it under `Network/`, older beside the profile.
 */
export function cookiesFile(source: unknown, profile: unknown, home: string = homedir()): CookiesFileResult {
  if (!isSourceId(source)) return { ok: false, reason: 'unknown_source' };
  const data = dataDir(source, home);
  if (!isRealDir(data)) return { ok: false, reason: 'not_installed' };
  if (!plainDirName(profile)) return { ok: false, reason: 'unknown_profile' };
  const state = readLocalState(data);
  if (!state) return { ok: false, reason: 'not_installed' };
  if (!Object.prototype.hasOwnProperty.call(infoCache(state), profile)) return { ok: false, reason: 'unknown_profile' };
  const dir = join(data, profile);
  if (!isRealDir(dir)) return { ok: false, reason: 'unknown_profile' };
  const net = join(dir, 'Network');
  const file = isRealDir(net) && isRealFile(join(net, 'Cookies')) ? join(net, 'Cookies') : join(dir, 'Cookies');
  if (!isRealFile(file)) return { ok: false, reason: 'site_not_signed_in' };
  try {
    const root = realpathSync(data);
    const real = realpathSync(file);
    if (!real.startsWith(root + sep)) return { ok: false, reason: 'unknown_profile' };
  } catch { return { ok: false, reason: 'read_failed' }; }
  return { ok: true, file };
}

/** "Chrome · Work": how a source profile is named on the sheet and in the import record. */
export function sourceLabel(source: SourceId, profile: string, home: string = homedir()): string {
  const s = SOURCES.find((x) => x.id === source);
  const p = listSources(home).find((x) => x.id === source)?.profiles.find((x) => x.dir === profile);
  return `${s?.name ?? source} · ${p?.name ?? profile}`;
}
