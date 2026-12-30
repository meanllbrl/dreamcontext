import { fileSessionParam } from '../lib/chatAppBinding';
import { phoneAllows, serverAnswered } from '../lib/phoneSurface';

const BASE_URL = '/api';

interface ApiError {
  error: string;
  message: string;
}

/**
 * A non-2xx answer from the local API, carrying the route's machine-readable `error` slug
 * alongside its prose. Still an `Error` with the server's `message`, so every existing
 * `catch (err: Error) { … err.message }` keeps working untouched.
 */
/** What the owner reads when his own click in the app is refused for want of the owner key. */
export const OWNER_REOPEN_LINE = 'dreamcontext has to be reopened before it can do this for you: quit it (⌘Q), open it again and try once more.';

export class RequestError extends Error {
  /** `step`: where a still-running server step stands (the phone's App open, `host_not_ready`). */
  constructor(message: string, readonly status: number, readonly code: string, readonly step?: string) {
    super(message);
    this.name = 'RequestError';
  }
}

/**
 * The vault this WINDOW was pinned to at boot.
 *
 * @deprecated Legacy single-vault state. One window now holds N live projects, so the vault
 * is a property of the CLIENT (`new ApiClient(vault)`), not of the module — see
 * `context/VaultContext.tsx`'s `useApi()`. This variable exists solely to keep the two
 * deprecated accessors below working while the call sites migrate; it is deleted, together
 * with them, at the end of Faz 2. Nothing else in this module reads it.
 */
let activeVault: string | null = null;

/** @deprecated Removed at the end of Faz 2 — construct an `ApiClient` with the vault instead. */
export function setActiveVault(v: string | null): void {
  activeVault = v;
}

/**
 * The pinned vault name, for callers that can't use the header — notably the
 * agent-terminal WebSocket (the browser WS API can't set request headers), which
 * carries the vault as a `?vault=<name>` query param instead.
 *
 * @deprecated Removed at the end of Faz 2 — take the vault from `useVault()` and thread it.
 */
export function getActiveVault(): string | null {
  return activeVault;
}

/**
 * The URL for one project file, ready to hand to the BROWSER rather than to `fetch`.
 *
 * `<img src>`, `<video src>` and `<audio src>` are fetched by the browser itself, which
 * sends no custom headers — so the vault has to travel in the URL or the server has no way
 * to know which project the path belongs to. In launcher mode (nothing pinned server-side)
 * that was the entire failure: every inline picture and every clip in Chat came back 400
 * `no_vault`, and the transcript showed a can't-load card for a file sitting right there.
 * Anything that reaches the file endpoint as an element `src` must be built here.
 *
 * Deliberately a MODULE FUNCTION taking the vault, not an `ApiClient` method: two of its
 * callers are pure, non-React helpers (`chatEntities.ts`'s `rawUrl`, `PageView.tsx`'s
 * `resolveImage`) that render markdown and have no business holding a client just to read
 * one scalar. Same one-parameter shape as `uploadAgentFile`/`mintPromptToken` — one pattern.
 *
 * `raw` asks for the bytes (range-streamed, so video seeks); without it the endpoint
 * answers the JSON text preview that `api.get` reads.
 *
 * `thumb` (with `raw`): a picture drawn small (a tile, a filmstrip slot, a thumbnail) asks for
 * a downscaled copy whose SHORT side is at least this many pixels (snapped up to 256, 512, 1024
 * or 2048), instead of a several-megabyte original; the server sends the original when the
 * picture is already that small or it has no copy. Pass twice the box's longer CSS side (a
 * Retina screen), via {@link THUMB_SMALL} or {@link THUMB_LARGE}: then the copy is sharp in that
 * box whether it is painted `cover` or `contain`, landscape or portrait. A view that zooms or
 * goes full screen never passes it.
 */
export function agentFileUrl(vault: string | null, path: string, opts: { raw?: boolean; page?: boolean; session?: string | null; thumb?: number; scheme?: 'light' | 'dark' } = {}): string {
  // `scheme`: a page's preview picture is drawn in this theme (page-preview.ts); a picture ignores it.
  const raw = opts.raw ? `&raw=1${opts.thumb ? `&thumb=${Math.round(opts.thumb)}${opts.scheme ? `&scheme=${opts.scheme}` : ''}` : ''}` : '';
  // `page`: a web page served as itself, streamed, for a frame's `src` (its size never matters).
  const page = opts.page ? '&page=1' : '';
  const scope = vault ? `&vault=${encodeURIComponent(vault)}` : '';
  // The chat session the path was written in: a child working in its own worktree names files
  // relative to THAT tree, which only the server can map back (session-worktree.ts).
  const session = opts.session ? `&session=${encodeURIComponent(opts.session)}` : fileSessionParam();
  return `${BASE_URL}/agent/file?path=${encodeURIComponent(path)}${raw}${page}${scope}${session}`;
}

/** A box up to 256 CSS px on its longer side: a small stage tile, a filmstrip slot, a strip
 *  thumbnail, a turn card. */
export const THUMB_SMALL = 512;
/** A box up to 512 CSS px: a wide or floating stage card, a chat picture, a chip's hover peek. */
export const THUMB_LARGE = 1024;

/**
 * The URL for one file INSIDE the vault (`path` relative to `_dream_context/`), for the same
 * hand-it-to-the-browser reason as {@link agentFileUrl} — an `<iframe src>` is fetched by the
 * browser, which sends none of `api.get`'s headers, so the vault has to ride in the URL.
 *
 * Distinct from {@link agentFileUrl} because the two routes have different reach and different
 * gates: `/agent/file` covers the whole PROJECT and is desktop-only, while this one covers the
 * vault and works in a browser dashboard too. A knowledge note's link to the document it was
 * distilled from is a vault file being read by a vault page, so it belongs here — routing it
 * through the chat surface's endpoint would answer "desktop only" outside the app.
 */
export function graphContentUrl(vault: string | null, path: string, opts: { raw?: boolean } = {}): string {
  const raw = opts.raw ? '&raw=1' : '';
  const scope = vault ? `&vault=${encodeURIComponent(vault)}` : '';
  return `${BASE_URL}/graph/content?path=${encodeURIComponent(path)}${raw}${scope}`;
}

/**
 * The URL for one task attachment (`state/assets/<slug>/<path>`), for an `<img>`/`<video>`/
 * PDF frame — the same hand-it-to-the-browser reason as {@link graphContentUrl}: the vault
 * rides in `?vault=`. The route serves images, audio, video and PDF only (415 otherwise).
 */
export function taskAssetUrl(vault: string | null, slug: string, path: string): string {
  const scope = vault ? `&vault=${encodeURIComponent(vault)}` : '';
  return `${BASE_URL}/tasks/${encodeURIComponent(slug)}/assets/raw?path=${encodeURIComponent(path)}${scope}`;
}

/**
 * The URL for a connected PEER vault's logo (`_dream_context/assets/logo.*` in the peer's
 * own tree), for the same hand-it-to-the-browser reason as {@link agentFileUrl}: an
 * `<img src>` carries no headers, so the requesting vault rides in `?vault=` and the peer's
 * name in `?peer=`. The server gates on an active connection — same consent line as mail.
 */
export function peerLogoUrl(vault: string | null, peer: string): string {
  const scope = vault ? `&vault=${encodeURIComponent(vault)}` : '';
  return `${BASE_URL}/peer/logo?peer=${encodeURIComponent(peer)}${scope}`;
}

/**
 * A REGISTERED vault's logo, for the launcher's cards and Space chips. Distinct from
 * {@link peerLogoUrl} because the two routes have different gates: this one serves the
 * user their own registry (registration is the only check), while the peer route serves
 * another vault's file and rides the federation consent line.
 */
export function launcherLogoUrl(name: string): string {
  return `${BASE_URL}/launcher/logo?vault=${encodeURIComponent(name)}`;
}

/** The `vault` project's own logo, for the phone's `<img>` (`ts` = its stamp, cached for good). */
export function projectLogoUrl(vault: string, stamp: number): string {
  return `${BASE_URL}/project-logo?vault=${encodeURIComponent(vault)}&ts=${stamp}`;
}

/**
 * One project's view of the local API. The vault is bound at CONSTRUCTION and forwarded on
 * every request as `X-Dreamcontext-Vault`, which the server resolves per-request to that
 * project's context root.
 *
 * Per-instance rather than a module singleton because one window now hosts several live
 * projects at once: a module-level "active vault" would make every in-flight request race
 * whichever chip the user touched last. Components get theirs from `useApi()`; the `null`
 * client below is the launcher/browser case, where no project is pinned.
 */
/**
 * Each local `phone_unavailable` refusal, counted on `window.__dcPhoneRefused`. The network log
 * cannot see one (no request leaves), so this is how a check proves the phone's screens never
 * ask for a route the phone cannot have: the count stays 0 over a whole session.
 */
function countPhoneRefusal(): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as { __dcPhoneRefused?: number };
  w.__dcPhoneRefused = (w.__dcPhoneRefused ?? 0) + 1;
}

/**
 * How long one request may go unanswered before it fails with {@link REQUEST_TIMEOUT}.
 *
 * Without it a request that never answers is a loading state that never ends (owner 2026-11-29: a
 * member's chat and photo stayed blank and grey). A stalled server (a machine deep in swap, a
 * record lock that never frees) cuts the socket at 30 s, but WebKit then sends the same request
 * again, twice: 90 s per request, measured. Six of those fill the browser's six connections to
 * the server, and every request after them (a photo, a member's open) waits in the browser
 * forever. Failing at 25 s, before the server's cut, frees the connection, and the caller's own
 * error path (React Query's retry, a Retry line) takes over.
 */
export const REQUEST_DEADLINE_MS = 25_000;
/** The {@link RequestError} code of a request that hit {@link REQUEST_DEADLINE_MS}. */
export const REQUEST_TIMEOUT = 'timeout';

/**
 * Routes the server itself keeps open past its 30 s cut, by either door: `holdOpen` (an app's
 * launch, build, call or install, the Assistant's long verbs, an account refresh) or a longer
 * socket time of their own (Mac mode's setup and start, its fixed address's browser sign-in, its
 * uninstall: `guarded(…, longMs)` in src/server/routes/handsfree-mac.ts), and one insight's sync
 * (`POST /lab/sync`, the phone's insight ↻: one source may run 180 s). These answer when their
 * work does, so no deadline applies to them. tests/unit/api-request-deadline.test.ts fails when a
 * server file starts lifting the cut and is not accounted for here.
 */
const HELD_ROUTE = /^\/(apps|assistant)\/|^\/agent\/accounts\/|^\/handsfree\/mac\/(setup|start|tunnel\/fixed|uninstall)\b|^\/lab\/sync$/;

/** The deadline a request to `path` gets: none for a held route, else {@link REQUEST_DEADLINE_MS}. */
export function requestDeadlineMs(path: string): number {
  return HELD_ROUTE.test(path) ? 0 : REQUEST_DEADLINE_MS;
}

function isAbort(e: unknown): boolean {
  return (e as { name?: unknown } | null)?.name === 'AbortError';
}

/** The last request got no answer at all (refused, dropped, timed out). */
let serverDown = false;
const serverBack = new Set<() => void>();
/** Called when the server answers again after a request that got no answer. */
export function onServerBack(fn: () => void): () => void {
  serverBack.add(fn);
  return () => { serverBack.delete(fn); };
}
function noteServer(answered: boolean): void {
  if (!answered) { serverDown = true; return; }
  if (!serverDown) return;
  serverDown = false;
  for (const fn of [...serverBack]) fn();
}
async function noted(p: Promise<Response>): Promise<Response> {
  try {
    const res = await p;
    noteServer(serverAnswered(res));
    return res;
  } catch (err) {
    if (!isAbort(err)) noteServer(false);
    throw err;
  }
}

/**
 * `fetch` that fails with a `timeout` {@link RequestError} once `deadlineMs` passes (0 = none),
 * the body's read included: `read` runs inside the deadline, so a response whose body stalls
 * ends too. A caller's own `signal` still aborts it.
 */
async function fetchWithin<T>(url: string, init: RequestInit, deadlineMs: number, read: (res: Response) => Promise<T>): Promise<T> {
  if (!deadlineMs) return read(await noted(fetch(url, init)));
  const ctl = new AbortController();
  const outer = init.signal;
  const follow = () => ctl.abort(outer?.reason);
  if (outer?.aborted) follow();
  else outer?.addEventListener('abort', follow, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, deadlineMs);
  try {
    return await read(await noted(fetch(url, { ...init, signal: ctl.signal })));
  } catch (err) {
    if (timedOut) noteServer(false);
    if (timedOut) throw new RequestError('The app did not answer in time. Try again.', 0, REQUEST_TIMEOUT);
    throw err;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', follow);
  }
}

export class ApiClient {
  constructor(private readonly vault: string | null) {}

  private async request<T>(path: string, options?: RequestInit, deadlineMs = requestDeadlineMs(path)): Promise<T> {
    // On the phone only the allowed routes exist for this page: answer the
    // server's own refusal locally instead of sending a request it is built to refuse.
    if (!phoneAllows(options?.method ?? 'GET', `${BASE_URL}${path}`)) {
      countPhoneRefusal();
      throw new RequestError('Not available on the phone.', 403, 'phone_unavailable');
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options?.headers as Record<string, string> | undefined),
    };
    if (this.vault) {
      headers['X-Dreamcontext-Vault'] = this.vault;
    }
    return fetchWithin(`${BASE_URL}${path}`, { ...options, headers }, deadlineMs, async (res) => {
      if (!res.ok) {
        let message = `Request failed: ${res.status}`;
        let code = '';
        let step: string | undefined;
        try {
          const err = await res.json() as ApiError & { step?: unknown };
          if (err.message) message = err.message;
          if (err.error) code = err.error;
          if (typeof err.step === 'string') step = err.step;
        } catch (e) { if (isAbort(e)) throw e; /* else a non-JSON error response */ }
        // The route's own `error` slug rides along. Callers that show a failure to a PERSON
        // need to pick their own words for it — matching on the English of `message` would be
        // a UI that breaks when a route reworded itself.
        throw new RequestError(message, res.status, code, step);
      }
      return await res.json() as T;
    });
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>(path);
  }

  /**
   * A request whose error answers carry data the caller needs (the Knowledge body save's 409
   * `conflict` holds both versions): never throws on an HTTP status, only on a network failure.
   * The phone gate still answers locally, as `request` does.
   */
  async send<T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    if (!phoneAllows(method, `${BASE_URL}${path}`)) {
      countPhoneRefusal();
      return { status: 403, data: { error: 'phone_unavailable' } as T };
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.vault) headers['X-Dreamcontext-Vault'] = this.vault;
    const init: RequestInit = { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
    return fetchWithin(`${BASE_URL}${path}`, init, requestDeadlineMs(path), async (res) => {
      let data: T;
      try { data = await res.json() as T; } catch (e) { if (isAbort(e)) throw e; data = {} as T; }
      return { status: res.status, data };
    });
  }

  post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  /**
   * A POST in the owner's name (shared apps: publish, install, update…): carries the key only the
   * shell holds, so an agent's request to the same route is refused. Null key = refused there.
   */
  async ownerPost<T>(path: string, body: unknown): Promise<T> {
    const { ownerKey, isDesktop } = await import('../lib/desktop');
    const key = await ownerKey();
    try {
      return await this.request<T>(path, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: key ? { 'X-Dreamcontext-Owner-Key': key } : {},
      });
    } catch (e) {
      // In the app this is the owner's own click: a refusal means this window holds no key the
      // server knows (a shell older than the page, a server it did not start). Only reopening
      // mends that, so the owner reads that, never "only the owner can" (2026-11-09).
      if (e instanceof RequestError && e.code === 'owner_page_only' && isDesktop()) {
        throw new RequestError(OWNER_REOPEN_LINE, e.status, e.code);
      }
      throw e;
    }
  }

  /** A GET in the owner's name (the first-read offer, plan ilk-acilis C17): the same key
   *  {@link ownerPost} carries, for a read only the app's own window may make. */
  async ownerGet<T>(path: string): Promise<T> {
    const { ownerKey } = await import('../lib/desktop');
    const key = await ownerKey();
    return this.request<T>(path, { headers: key ? { 'X-Dreamcontext-Owner-Key': key } : {} });
  }

  /** A PATCH in the owner's name (a task's status by hand, a kanban drag): the same key
   *  {@link ownerPost} carries, so his hand changes ride his next message to the Super. */
  async ownerPatch<T>(path: string, body: unknown): Promise<T> {
    const { ownerKey } = await import('../lib/desktop');
    const key = await ownerKey();
    return this.request<T>(path, {
      method: 'PATCH',
      body: JSON.stringify(body),
      headers: key ? { 'X-Dreamcontext-Owner-Key': key } : {},
    });
  }

  patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  put<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  del<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, { method: 'DELETE', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }

  /** A DELETE in the owner's name ("Adresi bırak"): the same key {@link ownerPost} carries. */
  async ownerDel<T>(path: string): Promise<T> {
    const { ownerKey, isDesktop } = await import('../lib/desktop');
    const key = await ownerKey();
    try {
      return await this.request<T>(path, { method: 'DELETE', headers: key ? { 'X-Dreamcontext-Owner-Key': key } : {} });
    } catch (e) {
      if (e instanceof RequestError && e.code === 'owner_page_only' && isDesktop()) {
        throw new RequestError(OWNER_REOPEN_LINE, e.status, e.code);
      }
      throw e;
    }
  }

  /**
   * POST raw bytes — a file, not a JSON envelope.
   *
   * Base64-in-JSON was the alternative and is worse on both ends: it inflates
   * the payload by a third, and it would make the server decode a string
   * before it could sniff the magic bytes it actually trusts. The vault still
   * rides the header, because this is a POST and the `?vault=` query channel
   * is deliberately GET-only (see `requestedVaultName`).
   *
   * `Content-Type` is `application/octet-stream` and is NOT a claim about what
   * the file is: the server derives the real type from the bytes.
   */
  postBytes<T>(path: string, bytes: Blob | ArrayBuffer): Promise<T> {
    return this.request<T>(path, {
      method: 'POST',
      body: bytes,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
  }

  /** {@link postBytes} in the owner's name (an app's logo): the same key {@link ownerPost} carries. */
  async ownerPostBytes<T>(path: string, bytes: Blob | ArrayBuffer): Promise<T> {
    const { ownerKey } = await import('../lib/desktop');
    const key = await ownerKey();
    return this.request<T>(path, {
      method: 'POST',
      body: bytes,
      headers: { 'Content-Type': 'application/octet-stream', ...(key ? { 'X-Dreamcontext-Owner-Key': key } : {}) },
    });
  }
}

/**
 * An agent's photo, as a URL an `<img>` can load.
 *
 * `?vault=` rather than the header for the reason `launcherLogoUrl` documents:
 * a browser subresource carries no custom headers, and the server accepts the
 * query channel on GET only.
 *
 * `v` is the photo FILE's version (`photoVersion` of the lists, or the phone's stamp): the server
 * lets the browser keep an address that names the current one for good, so a face seen once is
 * drawn with no request, and a replaced photo has another address. Without it the server is asked
 * each time. Always the small copy (`thumb`): the original can be megabytes, for a 40 px face.
 */
export function automationPhotoUrl(vault: string | null, slug: string, v?: string | number): string {
  return photoUrl('automations', vault, slug, v);
}

/**
 * An AGENT's photo (`GET /api/agents/:slug/photo`), for the same `<img>` reasons as
 * {@link automationPhotoUrl}. Distinct because an agent may exist with no automation file of
 * its own slug (a new-format agent you only call), where the automations route answers 404.
 */
export function agentPhotoUrl(vault: string | null, slug: string, v?: string | number): string {
  return photoUrl('agents', vault, slug, v);
}

/** Written exactly as src/lib/super/notice-face.ts writes it, so a notice shows the kept copy. */
function photoUrl(route: 'agents' | 'automations', vault: string | null, slug: string, v?: string | number): string {
  const params = new URLSearchParams();
  if (vault) params.set('vault', vault);
  if (v !== undefined) params.set('v', String(v));
  params.set('thumb', '256');
  return `${BASE_URL}/${route}/${encodeURIComponent(slug)}/photo?${params.toString()}`;
}

/**
 * The unpinned client — no vault header, so the server answers for its own pinned root.
 * This is what the launcher, the capture bar, the perch and the checklist window use (and
 * what `useApi()` returns outside a `VaultProvider`), which is why it must stay exported.
 */
export const api = new ApiClient(null);
