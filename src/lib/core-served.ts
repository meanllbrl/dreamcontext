/**
 * Which record ids a session's core already carried (plan hafiza-yeni-yon C5, C8).
 *
 * The session-start core (`buildCore`) writes the ids it rendered to
 * `~/.dreamcontext/core-served/<session>.json`; the per-message recall reads them so a record the agent
 * already holds is never a candidate again. A missing, linked or unreadable file is "no core ids",
 * never an error. Temp + rename, 0600 in a 0700 dir.
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

function dirOf(home: string): string {
  return join(home, '.dreamcontext', 'core-served');
}

function fileOf(sessionId: string, home: string): string | null {
  const s = sessionId.replace(/[^\w-]/g, '');
  return s ? join(dirOf(home), `${s}.json`) : null;
}

function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** The ids the session's core carried, or an empty set. Never throws. */
export function readCoreServedIds(sessionId: string | null | undefined, home: string = homedir()): Set<string> {
  if (!sessionId) return new Set();
  const file = fileOf(sessionId, home);
  if (!file || isLink(join(home, '.dreamcontext')) || isLink(dirOf(home)) || isLink(file)) return new Set();
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { ids?: unknown };
    return new Set(Array.isArray(raw.ids) ? raw.ids.filter((x): x is string => typeof x === 'string') : []);
  } catch { return new Set(); }
}

/** Record the ids a session's core carried. False when nothing could be written. */
export function writeCoreServedIds(sessionId: string | null | undefined, ids: readonly string[], home: string = homedir()): boolean {
  if (!sessionId) return false;
  const file = fileOf(sessionId, home);
  if (!file) return false;
  try {
    if (isLink(join(home, '.dreamcontext')) || isLink(dirOf(home)) || isLink(file)) return false;
    mkdirSync(dirOf(home), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify({ v: 1, at: new Date().toISOString(), ids: [...new Set(ids)] }), { encoding: 'utf-8', mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch { return false; }
}
