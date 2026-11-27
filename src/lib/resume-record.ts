/**
 * The durable half of "continue at reset" for Super work (owner rule, 2026-11-27: a usage limit
 * never makes work wait; work starts again as soon as it can).
 *
 * The pane's own timer (resume-at-reset.ts) lives in its process and dies with it: a windowless
 * Super reaped while it waits, a weekly wall days away, an app restart. So every arm of a Super or
 * of one of its children is also written here, one file per conversation
 * (`~/.dreamcontext/resume-at-reset/<hash>.json`, this machine only, never synced): what to
 * resume, when, why. The server's waker (server/resume-waker.ts) reads them every minute and at
 * boot; a conversation with no process when its reset is due is started again, and the pane that
 * comes up re-arms from its record and sends the one continue turn itself.
 *
 * One continue per reset: only the pane writes the turn, and it removes the record as it does;
 * a pane that is live is never started again, only reminded to re-arm. A chat the owner drives
 * never has a record: it follows his "When every account is out" rule (Stop by default).
 */
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RESUME_GRACE_MS } from './resume-at-reset.js';

export interface ResumeRecord {
  v: 1;
  /** The conversation to resume (the Super's recorded session, or the child's). */
  session: string;
  /** The vault's `_dream_context` root. */
  contextRoot: string;
  kind: 'super' | 'child';
  /** The super that owns it (a super key: main's root, or root NUL member id); null when unknown. */
  superKey: string | null;
  /** The reset it waits for (epoch ms); the wake is a minute after it. */
  until: number;
  /** The tool and account of the wall, for the account decision at the fire. */
  tool: string;
  accountId: string | null;
  estimated?: boolean;
  armedAt: number;
  /** When the waker last started its process (a start that never came up is tried again later). */
  wokenAt?: number;
}

/** A started process gets this long to come up and take its record before the waker tries again. */
export const WAKE_RETRY_MS = 10 * 60_000;
/** A record whose reset went by this long ago without a resume is dropped (nothing to continue). */
export const RECORD_STALE_MS = 2 * 24 * 3_600_000;

const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function resumeRecordDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'resume-at-reset');
}

function recordPath(session: string, home: string): string {
  return join(resumeRecordDir(home), `${createHash('sha1').update(session).digest('hex').slice(0, 24)}.json`);
}

function parse(raw: string): ResumeRecord | null {
  let o: Record<string, unknown>;
  try { o = JSON.parse(raw) as Record<string, unknown>; } catch { return null; }
  if (!o || typeof o !== 'object' || o.v !== 1) return null;
  if (typeof o.session !== 'string' || !SESSION_RE.test(o.session)) return null;
  if (typeof o.contextRoot !== 'string' || !o.contextRoot) return null;
  if (o.kind !== 'super' && o.kind !== 'child') return null;
  if (typeof o.until !== 'number' || !Number.isFinite(o.until) || o.until <= 0) return null;
  if (typeof o.armedAt !== 'number' || !Number.isFinite(o.armedAt)) return null;
  return {
    v: 1, session: o.session, contextRoot: o.contextRoot, kind: o.kind,
    superKey: typeof o.superKey === 'string' && o.superKey ? o.superKey : null,
    until: o.until, tool: typeof o.tool === 'string' && o.tool ? o.tool : 'claude',
    accountId: typeof o.accountId === 'string' ? o.accountId : null,
    ...(o.estimated === true ? { estimated: true } : {}),
    armedAt: o.armedAt,
    ...(typeof o.wokenAt === 'number' && Number.isFinite(o.wokenAt) ? { wokenAt: o.wokenAt } : {}),
  };
}

function readFile(file: string): ResumeRecord | null {
  try {
    // A plain file only: never follow a link planted in the folder.
    if (!lstatSync(file).isFile()) return null;
    return parse(readFileSync(file, 'utf-8'));
  } catch { return null; }
}

/** Write (or replace) the record of `rec.session`. A new arm clears any earlier wake. Never throws. */
export function saveResumeRecord(rec: Omit<ResumeRecord, 'v'>, home: string = homedir()): boolean {
  if (!SESSION_RE.test(rec.session)) return false;
  try {
    const dir = resumeRecordDir(home);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = recordPath(rec.session, home);
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify({ v: 1, ...rec }), { mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch { return false; }
}

export function readResumeRecord(session: string, home: string = homedir()): ResumeRecord | null {
  if (!SESSION_RE.test(session)) return null;
  const r = readFile(recordPath(session, home));
  return r && r.session === session ? r : null;
}

/** Remove the record of `session` (the continue went out, or the owner spoke). Never throws. */
export function dropResumeRecord(session: string, home: string = homedir()): void {
  if (!SESSION_RE.test(session)) return;
  try { unlinkSync(recordPath(session, home)); } catch { /* none */ }
}

export function listResumeRecords(home: string = homedir()): ResumeRecord[] {
  let names: string[] = [];
  try { names = readdirSync(resumeRecordDir(home)).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out: ResumeRecord[] = [];
  for (const n of names) {
    const r = readFile(join(resumeRecordDir(home), n));
    if (r) out.push(r);
  }
  return out;
}

/**
 * What the waker does with one record now:
 *  - `wait`: its reset (plus the grace) is not here yet, or a start it made is still coming up;
 *  - `pane`: its process is live, so the pane resumes it;
 *  - `remind`: live and well past its reset (a fire that found the pane busy): re-arm it;
 *  - `wake`: no process holds it: start it (the pane that comes up re-arms and continues);
 *  - `drop`: its reset went by long ago and nothing resumed it.
 */
export type WakeStep = 'wait' | 'pane' | 'remind' | 'wake' | 'drop';

export function wakeStep(rec: Pick<ResumeRecord, 'until' | 'wokenAt'>, now: number, live: boolean): WakeStep {
  const due = rec.until + RESUME_GRACE_MS;
  if (now < due) return 'wait';
  if (now - rec.until > RECORD_STALE_MS) return 'drop';
  if (live) return now - due >= WAKE_RETRY_MS ? 'remind' : 'pane';
  if (rec.wokenAt !== undefined && now - rec.wokenAt < WAKE_RETRY_MS) return 'wait';
  return 'wake';
}

/** Live panes of Super work, by session: the waker reminds an overdue one to re-arm from its record. */
const reminders = new Map<string, () => void>();

export function registerResumePane(session: string, remind: () => void): () => void {
  reminders.set(session, remind);
  return () => { if (reminders.get(session) === remind) reminders.delete(session); };
}

export function remindResumePane(session: string): boolean {
  const fn = reminders.get(session);
  if (!fn) return false;
  try { fn(); } catch { /* the pane's own business */ }
  return true;
}
