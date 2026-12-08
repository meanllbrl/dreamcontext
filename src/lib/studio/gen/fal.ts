/**
 * fal, the one provider (plan studio-video S4, S5).
 *
 * S4: `FAL_KEY` is read at call time from the VAULT's project-root `.env` only (never a linked
 * repo's or a Remotion project's), and goes only in the `Authorization` header of a request to an
 * address listed here. It is never in an answer, a log line, a proposal, a record or an index.
 *
 * S5: requests go only to the queue host listed here; references (already through S1, sniffed,
 * size-bounded) travel as data URIs of shrunk copies; a result is downloaded only from fal's media
 * hosts listed here (https, a redirect must stay on that list), with no auth header, a timeout and a
 * byte cap (over it: failed, the partial file removed).
 */
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectRootOf } from '../asset.js';

export const QUEUE_HOST = 'queue.fal.run';
const MEDIA_HOST_RE = /^(?:[a-z0-9-]+\.)*fal\.media$/;
export const MAX_RESULT_BYTES: Record<'image' | 'video' | 'audio', number> = { image: 25 * 1024 * 1024, video: 300 * 1024 * 1024, audio: 60 * 1024 * 1024 };
export const DOWNLOAD_TIMEOUT_MS = 120_000;
export const RUN_TIMEOUT_MS = 15 * 60_000;

export class FalError extends Error {
  constructor(public code: 'no_key' | 'refused_host' | 'http' | 'timeout' | 'too_big' | 'bad_answer' | 'failed', message: string, public status?: number) { super(message); }
}

/** `FAL_KEY` from the vault's project-root `.env`, or null. Never cached, never logged. */
export function readFalKey(contextRoot: string): string | null {
  const file = join(projectRootOf(contextRoot), '.env');
  try {
    if (lstatSync(file).isSymbolicLink()) return null;
    for (const line of readFileSync(file, 'utf-8').split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?FAL_KEY\s*=\s*(.*)\s*$/.exec(line);
      if (!m) continue;
      const v = m[1]!.trim().replace(/^(['"])(.*)\1$/, '$2');
      return v || null;
    }
  } catch { /* no .env */ }
  return null;
}

export function allowedMediaUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    return MEDIA_HOST_RE.test(u.hostname) ? u : null;
  } catch {
    return null;
  }
}

export function allowedQueueUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === QUEUE_HOST && !u.username && !u.password && !u.port ? u : null;
  } catch {
    return null;
  }
}

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; redirect?: 'manual' | 'follow' | 'error'; signal?: AbortSignal }) => Promise<{
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
  body?: unknown;
}>;

/** No key text in any message: every error string passes through here. */
function scrub(text: string, key: string): string {
  return key ? text.split(key).join('[FAL_KEY]') : text;
}

async function falJson(fetchFn: FetchLike, url: string, key: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<Record<string, unknown>> {
  if (!allowedQueueUrl(url)) throw new FalError('refused_host', 'refused: not a fal queue address');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  try {
    const res = await fetchFn(url, {
      method: init.method,
      headers: { Authorization: `Key ${key}`, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      redirect: 'error',
      signal: ctrl.signal,
    });
    let body: unknown = null;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok) {
      const detail = body && typeof body === 'object' ? JSON.stringify((body as Record<string, unknown>).detail ?? body).slice(0, 300) : '';
      throw new FalError('http', scrub(`fal answered ${res.status}${detail ? `: ${detail}` : ''}`, key), res.status);
    }
    return body && typeof body === 'object' ? body as Record<string, unknown> : {};
  } catch (e) {
    if (e instanceof FalError) throw e;
    throw new FalError(ctrl.signal.aborted ? 'timeout' : 'http', scrub(`fal request failed: ${(e as Error).message}`, key));
  } finally {
    clearTimeout(timer);
  }
}

/** Submit ONE job to the queue (each submit is a bill). Returns fal's request id and its addresses. */
export async function submit(fetchFn: FetchLike, key: string, endpoint: string, input: Record<string, unknown>): Promise<{ requestId: string; statusUrl: string; responseUrl: string }> {
  const r = await falJson(fetchFn, `https://${QUEUE_HOST}/${endpoint}`, key, { method: 'POST', body: input });
  const requestId = typeof r.request_id === 'string' ? r.request_id : '';
  if (!/^[A-Za-z0-9-]{8,80}$/.test(requestId)) throw new FalError('bad_answer', 'fal did not return a request id');
  return {
    requestId,
    statusUrl: typeof r.status_url === 'string' && allowedQueueUrl(r.status_url) ? r.status_url : queueUrl(endpoint, requestId, '/status'),
    responseUrl: typeof r.response_url === 'string' && allowedQueueUrl(r.response_url) ? r.response_url : queueUrl(endpoint, requestId, ''),
  };
}

/** The queue address of a request (fal's documented shape, on the base app id). */
export function queueUrl(endpoint: string, requestId: string, tail: '' | '/status'): string {
  const app = endpoint.split('/').slice(0, 2).join('/');
  return `https://${QUEUE_HOST}/${app}/requests/${requestId}${tail}`;
}

/** Wait for a submitted job (status reads are free) and return its output JSON. Never resubmits. */
export async function waitResult(fetchFn: FetchLike, key: string, endpoint: string, requestId: string, opts: { pollMs?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<Record<string, unknown>> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = Date.now() + (opts.timeoutMs ?? RUN_TIMEOUT_MS);
  for (;;) {
    const s = await falJson(fetchFn, queueUrl(endpoint, requestId, '/status'), key, { method: 'GET' });
    const status = String(s.status ?? '');
    if (status === 'COMPLETED') break;
    if (status === 'FAILED' || status === 'ERROR' || status === 'CANCELLED') throw new FalError('failed', `fal says the job ${status.toLowerCase()}`);
    if (Date.now() > deadline) throw new FalError('timeout', 'fal did not finish in time; it is not paid again: reopen to check');
    await sleep(opts.pollMs ?? 2000);
  }
  return falJson(fetchFn, queueUrl(endpoint, requestId, ''), key, { method: 'GET' });
}

/** The first media URL of an output (`images[0].url`, `image.url`, `video.url`, `audio.url`). */
export function resultUrl(out: Record<string, unknown>): string | null {
  const pick = (v: unknown): string | null => (v && typeof v === 'object' && typeof (v as { url?: unknown }).url === 'string' ? (v as { url: string }).url : null);
  if (Array.isArray(out.images) && out.images.length) return pick(out.images[0]);
  return pick(out.image) ?? pick(out.video) ?? pick(out.audio) ?? pick(out.audio_file);
}

/** Download a result from fal's media hosts to `dest`: https, listed host (a redirect too), no auth, bounded. */
export async function download(fetchFn: FetchLike, url: string, dest: string, kind: 'image' | 'video' | 'audio'): Promise<string> {
  let target: URL | null = allowedMediaUrl(url);
  if (!target) throw new FalError('refused_host', 'refused: the result is not on a fal media address');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    for (let hop = 0; hop < 3 && target; hop++) {
      const here: URL = target;
      const res = await fetchFn(here.toString(), { method: 'GET', redirect: 'manual', signal: ctrl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        const next: URL | null = loc ? allowedMediaUrl(new URL(loc, here).toString()) : null;
        if (!next) throw new FalError('refused_host', 'refused: the result redirected off fal\'s media hosts');
        target = next;
        continue;
      }
      if (!res.ok) throw new FalError('http', `the result download answered ${res.status}`, res.status);
      const len = Number(res.headers.get('content-length') ?? '0');
      if (len > MAX_RESULT_BYTES[kind]) throw new FalError('too_big', 'the result is larger than Studio takes');
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_RESULT_BYTES[kind]) throw new FalError('too_big', 'the result is larger than Studio takes');
      writeFileSync(dest, buf);
      return dest;
    }
    throw new FalError('refused_host', 'too many redirects');
  } catch (e) {
    if (e instanceof FalError) throw e;
    throw new FalError(ctrl.signal.aborted ? 'timeout' : 'http', `the result download failed: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}
