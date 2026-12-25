import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Outcome } from './handoff.js';

/**
 * One message of his is taken ONCE, however often its window sends it.
 *
 * The window keeps a message until it hears that the server has it, and sends it again under the
 * same id when it did not hear (the answer was lost on a slow tunnel, the page reloaded). The first
 * accepted answer for an id is kept in `~/.dreamcontext/threads-said.json` (this machine, never
 * synced) and given again: no second entry, no second job. A refusal is not kept, because nothing
 * was written and the next try may be fine.
 *
 * The answer is kept after his words landed and their jobs were queued. A server that dies between
 * the two takes the message again: twice is mended by a look, a job that never started is not.
 */

/** Longer than a message waits on a phone nobody opens. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const SAY_ID = /^[A-Za-z0-9-]{16,64}$/;

type Taken = Extract<Outcome, { ok: true }>;
interface Kept { at: number; status: number; result: Record<string, unknown> }

/** Being taken right now: a second send of the same id waits for the same answer. */
const running = new Map<string, Promise<Outcome>>();

export function threadsSaidPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'threads-said.json');
}

function readSaid(home: string): Record<string, Kept> {
  const path = threadsSaidPath(home);
  try {
    if (!existsSync(path) || !lstatSync(path).isFile()) return {};
    const raw: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, Kept> = {};
    for (const [id, v] of Object.entries(raw as Record<string, Partial<Kept> | null>)) {
      if (SAY_ID.test(id) && v && typeof v.at === 'number' && typeof v.status === 'number' && v.result && typeof v.result === 'object') out[id] = v as Kept;
    }
    return out;
  } catch { return {}; }
}

function keepSaid(home: string, id: string, out: Taken, now: number): void {
  const said = readSaid(home);
  for (const [k, v] of Object.entries(said)) if (now - v.at > KEEP_MS) delete said[k];
  said[id] = { at: now, status: out.status, result: out.result };
  const path = threadsSaidPath(home);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(said)}\n`, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tmp, path);
}

/** Take the message `id` names, or answer as the first time. No id (an older window) = take it. */
export async function sayOnce(id: unknown, take: () => Promise<Outcome>, home: string = homedir()): Promise<Outcome> {
  if (id === undefined || id === null) return take();
  if (typeof id !== 'string' || !SAY_ID.test(id)) return { ok: false, status: 400, error: 'invalid_args', message: 'sayId is the message\'s own id' };
  const now = running.get(id);
  if (now) return now;
  const before = readSaid(home)[id];
  if (before) return { ok: true, status: before.status, result: before.result };
  const work = take().then((out) => {
    if (out.ok) { try { keepSaid(home, id, out, Date.now()); } catch { /* his message landed: a full disk never turns that into a failure */ } }
    return out;
  });
  running.set(id, work);
  try { return await work; } finally { running.delete(id); }
}
