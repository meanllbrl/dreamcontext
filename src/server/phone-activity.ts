/**
 * A phone in use keeps an awake Mac awake (plan telefon-handsfree-ayir D8). The doors call
 * {@link notePhoneActivity} ONLY after the device-session check passed (the HTTP phone gate, the
 * chat upgrade) and on an authenticated phone socket's app ping; never for `/login`,
 * `/api/health`, the service worker, the manifest or the off page. The Mac session wires the
 * sink (the phone link's `touch`, which holds caffeinate for kept devices only).
 */
import type { IncomingMessage } from 'node:http';
import { deviceIdHash } from './handsfree-auth.js';
import { isPhoneSocket } from './phone-origin.js';

let sink: ((deviceHash: string) => void) | null = null;

/** The Mac session's touch (null clears it: tests, a server with no Mac session). */
export function setPhoneActivitySink(fn: ((deviceHash: string) => void) | null): void {
  sink = fn;
}

/** An authenticated phone request or socket: by its device cookie's hash. */
export function notePhoneActivity(req: IncomingMessage): void {
  if (!sink || !isPhoneSocket(req)) return;
  const h = deviceIdHash(req);
  if (h) notePhoneActivityHash(h);
}

/** The same by a device hash a live socket already holds (never the raw cookie). */
export function notePhoneActivityHash(deviceHash: string | null | undefined): void {
  if (!sink || !deviceHash) return;
  try { sink(deviceHash); } catch { /* a touch never fails a request */ }
}
