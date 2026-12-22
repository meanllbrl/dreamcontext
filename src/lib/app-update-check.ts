import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The last "Check for updates" result (Settings › General › Software update, and the app menu's
 * "Check for Updates…"), and what `dreamcontext app update` did after it. One small JSON in
 * `~/.dreamcontext`, so the Settings card shows the truth after a restart too: when it was
 * checked, what runs, what is published on its channel, and whether a newer build is on its way.
 */

export type AppUpdateCheckState = 'current' | 'installing' | 'installed' | 'error';

export interface AppUpdateCheck {
  checkedAt: number;
  /** The version the check compared: the app bundle on disk. */
  running: string;
  /** The newest version published on `channel`; null when the feed could not be read. */
  published: string | null;
  channel: 'stable' | 'beta';
  state: AppUpdateCheckState;
  /** A failure's reason, in words the owner can act on. */
  message?: string;
}

export function appUpdateCheckPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'app-update-check.json');
}

const STATES: readonly AppUpdateCheckState[] = ['current', 'installing', 'installed', 'error'];

/** The last result, or null when none was recorded or the file is not a plain, well-formed record. */
export function readAppUpdateCheck(home: string = homedir()): AppUpdateCheck | null {
  const file = appUpdateCheckPath(home);
  try {
    if (!lstatSync(file).isFile()) return null;
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Partial<AppUpdateCheck>;
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.checkedAt !== 'number' || typeof raw.running !== 'string') return null;
    if (raw.channel !== 'stable' && raw.channel !== 'beta') return null;
    if (!STATES.includes(raw.state as AppUpdateCheckState)) return null;
    return {
      checkedAt: raw.checkedAt,
      running: raw.running,
      published: typeof raw.published === 'string' ? raw.published : null,
      channel: raw.channel,
      state: raw.state as AppUpdateCheckState,
      ...(typeof raw.message === 'string' ? { message: raw.message.slice(0, 300) } : {}),
    };
  } catch {
    return null;
  }
}

/** Write the record (temp file + rename). Never throws: a check that cannot be recorded still ran. */
export function writeAppUpdateCheck(check: AppUpdateCheck, home: string = homedir()): void {
  const dir = join(home, '.dreamcontext');
  const file = appUpdateCheckPath(home);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (lstatSync(dir).isSymbolicLink()) return;
    writeFileSync(tmp, JSON.stringify(check) + '\n', { encoding: 'utf-8', mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    rmSync(tmp, { force: true });
  }
}

/** An install started this long ago with no outcome is taken as lost, so a new check may start one. */
export const INSTALL_STALE_MS = 10 * 60 * 1000;

/** True while an install a check started is still on its way (so a second click starts no second one). */
export function installInFlight(check: AppUpdateCheck | null, now: number = Date.now()): boolean {
  return !!check && check.state === 'installing' && now - check.checkedAt < INSTALL_STALE_MS;
}
