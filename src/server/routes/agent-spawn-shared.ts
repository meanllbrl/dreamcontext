import type { IncomingMessage, ServerResponse } from 'node:http';
import { noteSocketRefused } from '../chat-socket-log.js';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { asCatalogTool, effortsAnyAccount, EFFORT_RE } from '../../lib/model-catalog.js';
import { sendJson, sendError } from '../middleware.js';
import { isAgentHost, isDesktop } from '../desktop.js';
import { listVaults } from '../../lib/vaults.js';
import { UUID_RE } from '../../lib/agent-session-map.js';
import { findTranscriptBySessionId } from '../../lib/transcript-locate.js';
import { CHAT_MODES, DEFAULT_CHAT_MODE, type ChatMode } from '../chat-modes.js';
import { assistantExists, assistantProjectRoot, isAssistantVault } from '../../lib/assistant/home.js';
import { globalTeamContextRoot, globalTeamProjectRoot, isGlobalTeamVault } from '../../lib/global-team/home.js';
import { isMacExposed, isPhoneSocket, isTunnelSocket } from '../phone-origin.js';
import { isSameOriginAsHost } from '../remote-access.js';

/**
 * Shared trust-boundary primitives for the two loopback `claude`-spawning surfaces —
 * the embedded PTY terminal (`agent-terminal.ts`) and the headless chat bridge
 * (`agent-chat.ts`). Both are desktop-gated, loopback-only, vault-scoped, and spawn a
 * real `claude` process from strictly-sanitized request input, so the injection
 * guards, the vault resolver, and the prompt hand-off token store live in ONE place —
 * a diverging copy of an injection guard is exactly the kind of drift that turns into
 * a vulnerability later.
 */

// ─── Gating ─────────────────────────────────────────────────────────────────

/** True when the request arrived over the loopback interface — the hard gate every
 *  `claude`-spawning upgrade/route enforces alongside the desktop check. A Mac-mode PHONE
 *  socket is never loopback, although cloudflared dials it from 127.0.0.1 (phone-origin.ts). */
export function isLoopback(req: IncomingMessage): boolean {
  if (isTunnelSocket(req)) return false;
  const remote = req.socket?.remoteAddress || '';
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
}

/** `localhost`, `127.0.0.1` or `[::1]`, with an optional port. Nothing else. */
const LOOPBACK_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;
/** The same three spellings as an `Origin` (scheme + host + optional port). */
const LOOPBACK_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

/**
 * The `Host` header names this machine. A loopback PEER is not enough on its own: a page on
 * some other site can rebind its DNS name to 127.0.0.1 and reach us from the user's own
 * browser, and that request still carries the page's own name in `Host`. Refusing every
 * spelling but the three loopback ones closes that door for the routes that install
 * software or sign accounts in.
 */
export function isLoopbackHostHeader(req: Pick<IncomingMessage, 'headers'>): boolean {
  const host = req.headers.host;
  return typeof host === 'string' && LOOPBACK_HOST_RE.test(host.trim());
}

/**
 * Gate for every route that installs software, edits the user's shell profile or signs an
 * account in (`/api/onboarding/fix`, `/fix/cancel`, `/api/agent/install` and its status):
 * only in the desktop app, only from this machine, and only
 * under a loopback `Host`. Sends the 403 itself; the caller just returns on `false`.
 */
/**
 * The local desktop, as a predicate (widget-ekleme-2 G0): the desktop app, this machine, a
 * loopback `Host`. `write`: also not a cross-site request (another site's page or port).
 */
export function localDesktop(req: IncomingMessage, write = false): boolean {
  return isDesktop() && isLoopback(req) && isLoopbackHostHeader(req) && !(write && isCrossSiteRequest(req));
}

export function requireLocalDesktop(req: IncomingMessage, res: ServerResponse): boolean {
  if (isDesktop() && isLoopback(req) && isLoopbackHostHeader(req)) return true;
  sendError(res, 403, 'forbidden', 'This is only available in the desktop app on this computer.');
  return false;
}

/**
 * Gate for the read-only readiness report. It works in a plain browser tab too (no desktop
 * flag), but only from this machine, under a loopback `Host`, and never as a cross-site
 * request: the read can run pending `git init`s, so another site must not be able to
 * trigger it. `Sec-Fetch-Site: cross-site` and any non-loopback `Origin` are refused.
 */
/**
 * The owner's own window: desktop app, this machine, a loopback Host, and this very origin
 * (port included), not cross-site. A page on another loopback port (an approved dev server in
 * a web card) or a DNS-rebinding page is not the app. Sends the 403.
 */
export function requireOwnerWindow(req: IncomingMessage, res: ServerResponse, message = 'Only this app\'s own window can do this.'): boolean {
  if (!requireLocalDesktop(req, res)) return false;
  if (!isSameOriginStrict(req) || isCrossSiteRequest(req)) {
    sendError(res, 403, 'forbidden', message);
    return false;
  }
  return true;
}

export function requireLocalRead(req: IncomingMessage, res: ServerResponse): boolean {
  if (isLoopback(req) && isLoopbackHostHeader(req) && !isCrossSiteRequest(req)) return true;
  sendError(res, 403, 'forbidden', 'This is only available on this computer.');
  return false;
}

/** A request another site sent: `Sec-Fetch-Site: cross-site` or `same-site` (another port on
 *  this machine is the same site), or an `Origin` that is not the very loopback host this
 *  request was sent to. Port-strict: a page on `localhost:5173` is not this server on
 *  `localhost:4173`. A request with no Origin at all (a CLI) is not cross-site. */
export function isCrossSiteRequest(req: Pick<IncomingMessage, 'headers'>): boolean {
  const site = req.headers['sec-fetch-site'];
  const s = typeof site === 'string' ? site.trim().toLowerCase() : '';
  const crossSite = s === 'cross-site' || s === 'same-site';
  const origin = req.headers.origin;
  const foreignOrigin = typeof origin === 'string' && origin !== ''
    && !(LOOPBACK_ORIGIN_RE.test(origin.trim()) && isSameOriginAsHost(req));
  return crossSite || foreignOrigin;
}

/**
 * The strict same-origin test for the doors that run code or hand out trust: the chat and
 * terminal upgrades, the Super Agent's owner routes, the loopback-grant routes (T0 in the
 * super-agent-mode threat model).
 *
 *  - A loopback peer must name this machine in `Host`: a DNS-rebinding page sends
 *    `Origin = Host = evil.test:PORT`, which an Origin-equals-Host check alone would pass.
 *    This also closes these doors to a TLS proxy dialing from loopback (`tailscale serve`,
 *    Host `*.ts.net`), on purpose.
 *  - No `Origin` (the CLI, a native client) passes; any `Origin` must be the dialed host,
 *    port included: another loopback port is another origin.
 *  - `Sec-Fetch-Site`, when sent, must be `same-origin` or `none`.
 *
 * A tailnet peer is not loopback, so the Host rule does not apply to it; its Origin must still
 * be its own host (`http://100.x:port`), and its trust comes from `isTrustedRemotePeer`.
 */
export function isSameOriginStrict(req: IncomingMessage): boolean {
  if (isLoopback(req) && !isLoopbackHostHeader(req)) return false;
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string' && site.trim() !== '') {
    const s = site.trim().toLowerCase();
    if (s !== 'same-origin' && s !== 'none') return false;
  }
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  return isSameOriginAsHost(req);
}

const UPGRADE_REJECT_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  409: 'Conflict',
  500: 'Internal Server Error',
  501: 'Not Implemented',
};

/** Reject a WebSocket upgrade with a real HTTP status line (not just a silent close),
 *  so a misconfigured client sees why. */
export function rejectUpgrade(socket: import('node:stream').Duplex, code: number): void {
  noteSocketRefused(socket, code);
  socket.write(`HTTP/1.1 ${code} ${UPGRADE_REJECT_TEXT[code] ?? 'Bad Request'}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

// ─── Vault / path helpers ───────────────────────────────────────────────────

/** The project directory `claude` should run in (parent of `_dream_context`). */
export function projectRootOf(contextRoot: string): string {
  return contextRoot.endsWith('_dream_context') ? dirname(contextRoot) : contextRoot;
}

/**
 * Strict name-only vault resolver for WebSocket upgrades. The browser WebSocket API
 * cannot set the `X-Dreamcontext-Vault` header, so the upgrade carries `?vault=<name>`.
 * Mirrors `resolveRequestVault` in index.ts: rejects path-shaped / unknown values, never
 * calls resolve() on raw input (confused-deputy guard). Returns the project ROOT.
 */
export function resolveVaultProjectRoot(
  name: string | null,
  opts: { allowAssistant?: boolean; allowGlobal?: boolean } = {},
): string | null {
  if (!name) return null;
  // The Global team's home (plan ekip-penceresi-v2 C5): only for a caller that has already proven
  // loopback + desktop + this origin AND that the home is ready (the chat upgrade does).
  if (isGlobalTeamVault(name)) {
    return opts.allowGlobal && existsSync(globalTeamContextRoot()) ? globalTeamProjectRoot() : null;
  }
  // The Assistant's HIDDEN vault is reachable only when the caller has already proven the
  // request is loopback + desktop (the chat upgrade does, BEFORE its tailnet OR). Every other
  // caller — the terminal among them — gets null for it, exactly like an unknown name.
  if (isAssistantVault(name)) {
    return opts.allowAssistant && assistantExists() ? assistantProjectRoot() : null;
  }
  if (/[/\\:.\x00]/.test(name)) return null;
  const v = listVaults().find((x) => x.name === name);
  if (!v || !existsSync(v.path)) return null;
  return v.path;
}

// ─── Injection guards (whitelist-sanitize before ANY shell interpolation) ──────

/** Strict UUID gate. Returns the value only when it is a canonical UUID (hex + hyphens,
 *  no shell metacharacters), else '' — so a resume/session id can be interpolated into the
 *  `claude` shell command with zero injection risk. */
export function sanitizeUuid(v: string | null): string {
  return v && UUID_RE.test(v) ? v : '';
}

/** Strict model-token gate — re-exported from `src/lib/claude-args.ts`, which is the ONE
 *  copy of the rule. It lives in `src/lib` because `.config.json`'s sleep specialist models
 *  are gated by the same function and `src/lib` must not import from `src/server`. Kept
 *  exported here so the many `from './agent-spawn-shared.js'` importers keep compiling. */
export { sanitizeModel } from '../../lib/claude-args.js';

/**
 * Account-id gate, mirroring {@link sanitizeModel}'s shape discipline: anything that is not a
 * kebab slug becomes '' (= "no account requested", which resolves to the preferred account).
 *
 * This is the OUTER of two checks, not the only one. `resolveConfigDir` re-validates the shape
 * and additionally refuses an id that is not in the register, because the login endpoint and
 * the automations runner reach it WITHOUT passing through any WebSocket query boundary.
 */
export function sanitizeAccountId(v: string | null): string {
  return v && v.length <= 64 && /^[a-z0-9][a-z0-9-]*$/.test(v) && !v.includes('--') && !v.endsWith('-') ? v : '';
}

/** Effort-level gate. `claude --effort` accepts exactly this documented set; anything else
 *  (including empty) → '' (no flag), so the value is safe to interpolate unquoted.
 *
 *  D10: with the tool and model given, a level the tool itself lists for that model in the
 *  catalog (`model-catalog.ts`, any signed-in account) passes too, when it is a plain word
 *  ({@link EFFORT_RE}): Codex's `ultra` reaches the run. A saved level the model no longer lists
 *  but that is in the set still passes (the menu just stops offering it). */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
export function sanitizeEffort(v: string | null, of?: { tool: string | null | undefined; model: string | null | undefined }): string {
  if (!v) return '';
  if (EFFORT_LEVELS.includes(v)) return v;
  if (!of || !of.model || !EFFORT_RE.test(v)) return '';
  const tool = asCatalogTool(of.tool || 'claude');
  if (!tool) return '';
  try { return effortsAnyAccount(tool, of.model).includes(v) ? v : ''; } catch { return ''; }
}

/**
 * Chat-mode gate. Anything outside {@link CHAT_MODES} resolves to {@link DEFAULT_CHAT_MODE}
 * (`basic`). The value never reaches a shell (it selects a briefing string, not an argv
 * element), so this is an allowlist for CORRECTNESS rather than for injection: an unknown
 * mode must degrade to plain Claude Code, never to a half-applied one.
 *
 * IDENTITY IS BOUND BOTH WAYS for the dreamcontext Assistant. Its mode carries a briefing
 * that describes the `/api/assistant/*` tool contract, so a chat in any OTHER vault asking for
 * `assistant` is downgraded to `basic` — and the hidden `__assistant__` vault always runs in
 * `assistant`, whatever the URL asked for. `jarvis` is retired and falls to `basic` like any
 * unknown value, so saved sessions carrying it reopen as Basic.
 *
 * It lives HERE, beside `sanitizeUuid`/`sanitizeModel`/`sanitizeEffort`, because this file is
 * the single trust boundary every `claude`-spawning upgrade reads its URL params through —
 * one place to audit. The BRIEFING PROSE stays in `src/server/chat-modes.ts`: a route module
 * has no business carrying a system prompt.
 */
export function sanitizeChatMode(v: string | null, vault?: string | null): ChatMode {
  if (isAssistantVault(vault)) return 'assistant';
  if (!v || v === 'assistant') return DEFAULT_CHAT_MODE;
  return (CHAT_MODES as readonly string[]).includes(v) ? (v as ChatMode) : DEFAULT_CHAT_MODE;
}

/** Ceiling on an opening prompt, in CHARACTERS. It is a REFUSAL line, never a slice: a prompt
 *  over it is refused out loud at mint (`prompt_too_large`), because a child that silently
 *  gets the head of its brief is worse than one that does not start. It used to be 8000 and
 *  sliced, so a long brief or owner message quietly lost its end. Neither transport needs a
 *  lower one: the Chat path writes the text as one stdin JSON frame (no limit), the terminal
 *  path passes it as one argv element (macOS ARG_MAX is 1 MB; 100k chars of UTF-8 is at most
 *  ~300 KB, and the inline URL path stays under its own 6000-byte client cap). */
export const MAX_PROMPT_CHARS = 100_000;

/**
 * Sanitize an auto-submit initial prompt. It is NEVER interpolated into the shell command
 * string — it is passed as the login shell's `$0` positional and referenced as `"$0"` (see
 * `startPtySession` / `startChatSession`), exactly like the headless title/capture spawns, so
 * shell metacharacters can't inject. We only guard against runaway size and strip control
 * chars (a NUL truncates a C arg; a CR/LF passed to Claude's readline as one arg would submit
 * a partial line). Kept as a single logical line: collapse any newlines/tabs to spaces (a bare
 * strip would FUSE the words around a tab), drop other control bytes. It never shortens the
 * text: the size gate is {@link mintPrompt}'s refusal (the inline `?prompt=` path is already
 * bounded by the request line, far under {@link MAX_PROMPT_CHARS}).
 */
export function sanitizePrompt(v: string | null): string {
  if (!v) return '';
  return v
    .replace(/[\r\n\t]+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim();
}

/** Cap on a `kind=exec` command, in characters. Mirrored by `MAX_RUN_COMMAND_CHARS` in
 *  `dashboard/src/lib/chatViewSpec.ts`, which refuses to draw a card past it. */
export const MAX_EXEC_COMMAND_CHARS = 2000;

/**
 * Sanitize the command a `kind=exec` PTY will run — the Chat surface's RUN card, where the
 * user pressed ▶ on a command they were shown in full.
 *
 * What this does NOT do is vet the command. There is no allowlist to write: the string IS a
 * shell command, it is the one the user read on the card before pressing the button, and the
 * PTY it lands in is the same desktop+loopback-gated bridge that already hands out a bare
 * interactive shell (`kind=shell`). A filter that blocked `rm` and allowed `sh -c …` would
 * add no safety and would teach the surface's users that something had been checked.
 *
 * What it does do is keep the command to ONE line and a sane size. CR/LF are stripped rather
 * than collapsed to spaces (unlike {@link sanitizePrompt}): a newline inside a shell command
 * is a statement separator, so turning it into a space would silently FUSE two commands into
 * one different command — the card must run what it showed, or nothing. The client refuses a
 * multi-line command outright; anything that still arrives with one here is a client that did
 * not, so the tail is dropped at the first break instead of being quietly welded on.
 */
export function sanitizeExecCommand(v: string | null): string {
  if (!v) return '';
  const firstLine = v.split(/[\r\n]/)[0] ?? '';
  return firstLine
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .slice(0, MAX_EXEC_COMMAND_CHARS)
    .trim();
}

/**
 * A `kind=exec` working directory: a RELATIVE path inside the project, or '' for the project
 * root. Rejects anything absolute, any `..` segment, and any byte outside a boring path
 * charset — the caller then resolves it against the project root and realpath-contains it,
 * which is the check that actually holds.
 */
export function sanitizeRelativeDir(v: string | null): string {
  if (!v) return '';
  const raw = v.trim().replace(/^\.\//, '').replace(/\/+$/, '');
  if (!raw || raw === '.') return '';
  if (raw.length > 200 || raw.startsWith('/') || raw.includes('\\')) return '';
  const segments = raw.split('/');
  if (segments.some((seg) => !seg || seg === '..' || !/^[A-Za-z0-9_.][A-Za-z0-9._-]*$/.test(seg))) return '';
  return segments.join('/');
}

// ─── Prompt hand-off tokens (the `?prompt=` escape hatch) ─────────────────────
//
// The initial prompt USED to ride the WS upgrade URL as `&prompt=<encoded>`, which puts it
// in the HTTP REQUEST LINE. Node caps the request line + all headers at
// `--max-http-header-size` (16384 bytes by default), and overflow is silent and total: the
// parser destroys the socket with HPE_HEADER_OVERFLOW *before* the `upgrade` handler ever
// runs. No PTY/process, no `claude`, no error — just a dead session and a lost prompt. The
// client therefore had to pre-truncate every prompt to 6000 encoded bytes, which is a real
// UX ceiling: a task's full spec (description + why + stories + acceptance criteria) does
// not fit, so the agent got a head-sliced copy.
//
// So a prompt of any size is now POSTed to `/api/agent/prompt` (a normal request BODY — no
// header limit) and exchanged for a short opaque token. The client then puts only that
// token in the upgrade URL (`&promptToken=<uuid>`, ~45 bytes), and the upgrade handler
// redeems it back into the full text. `&prompt=` still works for the short fixed-constant
// callers (Sleep, brain-resolve) and as a no-server-change fallback.
//
// Trust model, mirroring `installRuns` (agent-terminal.ts):
//   - Desktop + loopback gated at both ends (the POST route and each upgrade handler).
//   - Vault-scoped: the token records the vault it was minted for and the upgrade REJECTS a
//     token redeemed against a different vault — a confused-deputy guard, so a token minted
//     for vault A can never seed a session rooted in vault B.
//   - Single-use: deleted on redeem, so a token can't be replayed into a second session.
//   - Short TTL: a token is a hand-off between two legs of ONE user action, not a credential.
//   - Sanitized at MINT, not at redeem, so the stored text is already safe to hand the
//     spawned process and the size cap applies exactly once at the boundary where the text
//     enters.

interface PromptToken {
  /** Already-sanitized prompt text — safe to pass straight to the spawned process as `$0`. */
  prompt: string;
  /** The vault this token was minted for. Redeeming against any other vault is rejected. */
  vault: string;
  expiresAt: number;
}

const promptTokens = new Map<string, PromptToken>();
/** Long enough to cover the POST round-trip + the upgrade that immediately follows;
 *  short enough that a leaked token is inert by the time anyone could use it. */
const PROMPT_TOKEN_TTL_MS = 2 * 60 * 1000;
const PROMPT_TOKENS_MAX = 50;

function prunePromptTokens(): void {
  const now = Date.now();
  for (const [id, t] of promptTokens) if (t.expiresAt <= now) promptTokens.delete(id);
  // Map iterates in insertion order, so the first key is the oldest.
  while (promptTokens.size > PROMPT_TOKENS_MAX) {
    const oldest = promptTokens.keys().next().value;
    if (oldest === undefined) break;
    promptTokens.delete(oldest);
  }
}

/**
 * POST /api/agent/prompt  { vault, prompt }  ->  { ok, token, expiresInMs }
 *
 * Mints a single-use, vault-scoped, short-TTL token for an initial prompt of any size, so
 * the caller can hand it to a spawn upgrade without putting the text in the upgrade URL.
 */
export async function handleAgentPromptToken(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  // The phone gate already demanded a device session for this route; the desktop keeps its
  // own posture (loopback, or a token-bearing tailnet peer when remote access is on).
  if (!isAgentHost()) {
    sendError(res, 403, 'desktop_only', 'The embedded agent terminal is only available in the desktop app.');
    return;
  }

  let body: { vault?: unknown; prompt?: unknown } = {};
  try {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const c of req) {
      bytes += (c as Buffer).length;
      // Reject a runaway body up front rather than buffering it — the useful ceiling is
      // MAX_PROMPT_CHARS, and 4 bytes/char covers the worst-case UTF-8 + JSON escaping.
      if (bytes > MAX_PROMPT_CHARS * 4) { sendError(res, 413, 'prompt_too_large', `The opening message is over ${MAX_PROMPT_CHARS} characters. Nothing was sent: shorten it, or put the long part in a file and name its path.`); return; }
      chunks.push(c as Buffer);
    }
    if (chunks.length) body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as typeof body;
  } catch {
    sendError(res, 400, 'bad_body', 'Body must be JSON { vault, prompt }.');
    return;
  }

  const { vault, prompt } = body;
  if (typeof vault !== 'string' || !vault) {
    sendError(res, 400, 'bad_vault', 'Body must name a vault.');
    return;
  }
  // AC16: the phone opens chats in the chosen projects only.
  if (isPhoneSocket(req) && !isMacExposed(vault)) {
    sendError(res, 403, 'phone_unavailable', 'Hands-free does not serve that project.');
    return;
  }
  // Resolve the vault HERE, at mint time, with the same strict resolver the upgrade uses —
  // so an unknown or path-shaped vault is rejected before a token exists for it.
  if (!resolveVaultProjectRoot(vault)) {
    sendError(res, 400, 'unknown_vault', 'Unknown vault.');
    return;
  }
  const minted = mintPrompt(vault, typeof prompt === 'string' ? prompt : null);
  if ('error' in minted) {
    if (minted.error === 'prompt_too_large') {
      sendError(res, 413, 'prompt_too_large', `The opening message is ${minted.chars} characters; at most ${MAX_PROMPT_CHARS} reach a new chat. Nothing was sent: shorten it, or put the long part in a file and name its path.`);
    } else {
      sendError(res, 400, 'empty_prompt', 'Prompt is empty after sanitization.');
    }
    return;
  }
  sendJson(res, 200, { ok: true, token: minted.token, expiresInMs: PROMPT_TOKEN_TTL_MS });
}

/**
 * Store a sanitized opening prompt under a fresh single-use token (the half of
 * {@link handleAgentPromptToken} past its host and vault gates). The WHOLE text is kept or
 * nothing is: over {@link MAX_PROMPT_CHARS} is `prompt_too_large`, never a shortened copy.
 * `ttlMs` only lengthens the usual life (a delegate frame's token lives as long as the window
 * may still open its child).
 */
export function mintPrompt(vault: string, raw: string | null, ttlMs: number = PROMPT_TOKEN_TTL_MS): { token: string } | { error: 'empty_prompt' | 'prompt_too_large'; chars: number } {
  const clean = sanitizePrompt(raw);
  if (!clean) return { error: 'empty_prompt', chars: 0 };
  if (clean.length > MAX_PROMPT_CHARS) return { error: 'prompt_too_large', chars: clean.length };
  prunePromptTokens();
  const token = randomUUID();
  promptTokens.set(token, { prompt: clean, vault, expiresAt: Date.now() + Math.max(PROMPT_TOKEN_TTL_MS, ttlMs) });
  return { token };
}

/**
 * Redeem a `promptToken` back into its prompt text. Single-use and vault-scoped.
 *
 * Returns `null` — meaning REJECT THE UPGRADE — when a token was supplied but is unknown,
 * expired, or minted for a different vault. That is deliberate: a caller that asked for a
 * seeded session and silently got an empty one is the exact failure the token exists to
 * prevent, so a bad token must fail loudly rather than degrade to a blank prompt.
 * Returns `''` when no token was supplied at all (the normal un-seeded case).
 */
export function redeemPromptToken(raw: string | null, vault: string | null): string | null {
  if (!raw) return '';
  prunePromptTokens();
  const entry = promptTokens.get(raw);
  if (!entry) return null;
  promptTokens.delete(raw); // single-use: consumed whether or not it validates below
  if (entry.expiresAt <= Date.now()) return null;
  if (entry.vault !== vault) return null;
  return entry.prompt;
}

// ─── Transcript-existence lookup (resume vs fresh-pin decisions) ──────────────

/** One projects-dir listing serving several candidate ids in priority order — callers
 *  with a fallback id (mapped → pinned) pay ONE scan instead of one per candidate.
 *  This sits behind polled per-tab endpoints, so the scan count matters. Returns the
 *  first candidate that has a transcript, else null. */
export function findFirstTranscriptPath(ids: string[]): string | null {
  return findTranscriptBySessionId(ids);
}

/**
 * Does `claude` actually have a stored transcript for this conversation id? Claude Code
 * persists each conversation at `~/.claude/projects/<cwd-slug>/<session-uuid>.jsonl`, but
 * ONLY after the first turn — a tab/pane that was opened and never used has NO transcript.
 * So `claude --resume <id>` on such an id fails with "No conversation found with session
 * ID". Callers scan for `<id>.jsonl` (the uuid is globally unique, so we needn't reproduce
 * claude's exact cwd-slug encoding) and only `--resume` when it truly exists; otherwise they
 * start fresh PINNED to that id so the session stays resumable going forward.
 */
export function claudeConversationExists(id: string): boolean {
  return findFirstTranscriptPath([id]) !== null;
}
