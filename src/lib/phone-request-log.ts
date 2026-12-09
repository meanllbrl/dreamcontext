/**
 * `~/.dreamcontext/logs/phone-requests.log`: one JSON line per request the phone (Mac mode's
 * tunnel) makes: when it started, its path (never its query), status, the bytes sent back and
 * how long the answer took, with the machine's load and free memory. Owner 2026-12-09: his slow
 * opens could not be measured afterwards because nothing on the Mac recorded a phone request's
 * time (desktop-server.log has no timestamps). Rotated at 1 MB; a failing write never breaks a
 * request.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { freemem, homedir, loadavg } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const PHONE_LOG_MAX_BYTES = 1024 * 1024;

let homeOverride: string | null = null;
/** Test seam: where the log goes (null = the real home). */
export function _setPhoneLogHomeForTests(home: string | null): void { homeOverride = home; }

export interface PhoneRequestLine { start: string; method: string; path: string; status: number; bytes: number; ms: number }

export function appendPhoneRequest(line: PhoneRequestLine): void {
  try {
    const dir = join(homeOverride ?? homedir(), '.dreamcontext', 'logs');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, 'phone-requests.log');
    try { if (statSync(file).size > PHONE_LOG_MAX_BYTES) renameSync(file, `${file}.1`); } catch { /* none yet */ }
    const text = JSON.stringify({
      ...line, load1: Math.round(loadavg()[0] * 10) / 10, freeMB: Math.round(freemem() / 1048576),
    }).slice(0, 600);
    appendFileSync(file, `${text}\n`, { mode: 0o600 });
  } catch { /* the log never breaks a request */ }
}

/** The path without its query (a query may carry ids or tokens; the path is enough to read). */
export function loggedPath(url: string | undefined): string {
  const raw = url || '/';
  const q = raw.indexOf('?');
  return (q >= 0 ? raw.slice(0, q) : raw).slice(0, 200);
}

/** Times one request from its arrival to its last byte (or its socket closing first). */
export function timePhoneRequest(req: IncomingMessage, res: ServerResponse, now: () => number = Date.now): void {
  const t0 = now();
  const sock = req.socket;
  const before = sock?.bytesWritten ?? 0;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    appendPhoneRequest({
      start: new Date(t0).toISOString(),
      method: (req.method || 'GET').toUpperCase(),
      path: loggedPath(req.url),
      // 0 = the socket closed before an answer was sent.
      status: res.headersSent ? res.statusCode : 0,
      bytes: Math.max(0, (sock?.bytesWritten ?? before) - before),
      ms: now() - t0,
    });
  };
  res.once('finish', finish);
  res.once('close', finish);
}
