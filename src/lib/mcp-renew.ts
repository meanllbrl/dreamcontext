import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { listClaudeAccounts } from './claude-accounts.js';
import {
  CLIENT_SECTION, OAUTH_SECTION, credentialStore, isSplitBlob, rawEntries, withEntry,
  type CredentialStore, type SignInTarget,
} from './mcp-signin-store.js';
import { probeMcpToken, type TokenVerdict } from './mcp-token-probe.js';
import { writeStatusCache, type RedactContext } from './mcp-live.js';
import type { McpHome, McpLiveServer } from './mcp-wire.js';

/**
 * One MCP sign-in for every account this Mac uses (task mcp-hesap-yeniden-baglan).
 *
 * The root of the four field symptoms (2026-12-09): an MCP server is the Mac's, but its OAuth
 * sign-in was the account's. A reconnect reached only the account it ran on; "connected" came
 * from the CLI's own view of a stored token, never from the server; the sessions already running
 * kept the token they read at startup; and a `run` card's terminal ran as no account at all.
 * So, in one place:
 *   • {@link renewMcpSignIn}: after any sign-in (Settings or a chat's card), the newest sign-in the
 *     SERVER accepts is written to every account, those of running sessions first, and the report
 *     names each account written, already current, or skipped with why;
 *   • {@link tokenStatusOverlay}: an account's status per server from a live probe with THAT
 *     account's token, never from `expiresAt`;
 *   • the session registry: every running chat says its account and which servers it carries; a
 *     sign-in that changed its account's token restarts it in place (the chat arms it), and a
 *     `run` card inherits its posting session's `CLAUDE_CONFIG_DIR` ({@link sessionAccountEnv}).
 * No token value is returned, logged or cached; reports carry account ids and status words only.
 */

// ─── Running sessions ─────────────────────────────────────────────────────────────────

export interface McpSession {
  /** The chat registry id (the id a card record carries as its session). */
  id: string;
  /** The account id ('' when unknown), and its config dir (null = the real `~/.claude`). */
  accountId: string;
  configDir: string | null;
  /** The account env the chat was spawned with (`accountEnvFor`). */
  env: Record<string, string | undefined>;
  /** Does this process load this server (and so hold its token in memory)? */
  carries: (name: string) => boolean;
  /** The account's sign-in for this server changed under the process: restart it in place. */
  renewed: (name: string) => void;
}

const sessions = new Map<string, McpSession>();

export function registerMcpSession(s: McpSession): () => void {
  sessions.set(s.id, s);
  return () => { if (sessions.get(s.id) === s) sessions.delete(s.id); };
}

/** The account env of a running session, for a `run` card it posted (item 4). Null = not running. */
export function sessionAccountEnv(id: string): Record<string, string | undefined> | null {
  const s = sessions.get(id);
  return s ? { ...s.env } : null;
}

/** Tests only. */
export function resetMcpSessionsForTests(): void { sessions.clear(); }

// ─── Accounts and their entries ───────────────────────────────────────────────────────

/** Every account this Mac signs in with: the register, or account #0 alone. */
export function signInTargets(home: string = homedir()): SignInTarget[] {
  const list = listClaudeAccounts(home);
  if (!list.length) return [{ accountId: 'default', configDir: null }];
  // The register's dir is the sandbox dir by construction (parseAccount); the spawn's
  // `CLAUDE_CONFIG_DIR` is its `resolve()`d form, and the CLI names the store after that string.
  return list.map((a) => ({ accountId: a.id, configDir: a.configDir ? resolve(a.configDir) : null }));
}

interface Entry { key: string; raw: string; client?: string; token: string; url: string | null; expiresAt: number }

/** An account's sign-in for this server: of its keys for the name, the one that expires last. */
export function currentEntry(blob: string, name: string): Entry | null {
  let best: Entry | null = null;
  for (const [key, raw] of rawEntries(blob, OAUTH_SECTION, name)) {
    let v: Record<string, unknown>;
    try { v = JSON.parse(raw) as Record<string, unknown>; } catch { continue; }
    if (!v || typeof v !== 'object') continue;
    const token = typeof v.accessToken === 'string' ? v.accessToken : '';
    if (!token && typeof v.refreshToken !== 'string') continue;
    const expiresAt = Number(v.expiresAt) || 0;
    const url = typeof v.serverUrl === 'string' ? v.serverUrl : null;
    if (!best || expiresAt > best.expiresAt) best = { key, raw, token, url, expiresAt };
  }
  if (best) {
    const client = rawEntries(blob, CLIENT_SECTION, name).get(best.key);
    if (client !== undefined) best.client = client;
  }
  return best;
}

export interface RenewDeps {
  home?: string;
  store?: CredentialStore;
  probe?: (url: string, token: string) => Promise<TokenVerdict>;
}

export type SkipReason = 'signed-out' | 'split-store' | 'unreadable' | 'write-failed';

export interface RenewReport {
  /** `valid`: the server accepted the sign-in that was spread. `unverified`: the fresh sign-in
   *  could not be checked (network), spread anyway. `rejected`: every sign-in the accounts hold
   *  was refused. `unreachable`: none could be checked and none is fresh (nothing written).
   *  `none`: no account holds one. */
  verdict: 'valid' | 'unverified' | 'rejected' | 'unreachable' | 'none';
  /** The account whose sign-in was spread. */
  source?: string;
  toolCount?: number;
  wrote: string[];
  current: string[];
  skipped: Array<{ accountId: string; reason: SkipReason }>;
  /** Accounts whose sign-in the server refused (and that got none written). */
  refused: string[];
  /** Running sessions told to restart. */
  restarted: string[];
}

/**
 * Spread the newest sign-in the server accepts to every account. `from` = the account a sign-in
 * just ran on (its entry is tried first, and spread even when the probe cannot reach the server);
 * `except` = the session that ran it in its own process (it already holds the new token).
 */
/** One renewal at a time in this process: two (a Settings ticket and a chat's card) would each
 *  write an account's blob, and the later write would drop what the earlier one added. */
let renewChain: Promise<unknown> = Promise.resolve();

export function renewMcpSignIn(o: { name: string; from?: string; except?: string; url?: string | null } & RenewDeps): Promise<RenewReport> {
  const run = renewChain.then(() => renewNow(o));
  renewChain = run.catch(() => undefined);
  return run;
}

/** The compact form of an entry's raw text: what goes into a blob (the CLI's own JSON has no
 *  whitespace; `-X` would escape a newline of a pretty-printed file into invalid JSON). */
function compact(raw: string): string {
  try { return JSON.stringify(JSON.parse(raw)); } catch { return raw; }
}

async function renewNow(o: { name: string; from?: string; except?: string; url?: string | null } & RenewDeps): Promise<RenewReport> {
  const home = o.home ?? homedir();
  const store = o.store ?? credentialStore(home);
  const probe = o.probe ?? ((url: string, token: string) => probeMcpToken(url, token));
  const report: RenewReport = { verdict: 'none', wrote: [], current: [], skipped: [], refused: [], restarted: [] };

  // Accounts whose running sessions carry the server go first (the brief's order).
  const busy = new Set([...sessions.values()].filter((s) => s.carries(o.name)).map((s) => s.accountId));
  const targets = signInTargets(home).sort((a, b) => Number(busy.has(b.accountId)) - Number(busy.has(a.accountId)));

  const held = new Map<string, { target: SignInTarget; text: string | null; ok: boolean; entry: Entry | null }>();
  for (const t of targets) {
    const r = await store.read(t);
    const text = r.ok ? r.text : null;
    held.set(t.accountId, { target: t, text, ok: r.ok, entry: text ? currentEntry(text, o.name) : null });
  }

  // Candidates, each distinct sign-in once: the fresh one first, then the newest.
  const seen = new Set<string>();
  const candidates: Array<{ accountId: string; entry: Entry }> = [];
  const ordered = [...held.values()].sort((a, b) => {
    if (a.target.accountId === o.from) return -1;
    if (b.target.accountId === o.from) return 1;
    return (b.entry?.expiresAt ?? 0) - (a.entry?.expiresAt ?? 0);
  });
  for (const h of ordered) {
    if (!h.entry || seen.has(h.entry.raw)) continue;
    seen.add(h.entry.raw);
    candidates.push({ accountId: h.target.accountId, entry: h.entry });
  }

  let source: { accountId: string; entry: Entry } | null = null;
  const refusedRaw = new Set<string>();
  for (const c of candidates) {
    const url = c.entry.url ?? o.url ?? null;
    const verdict = url && c.entry.token ? await probe(url, c.entry.token) : null;
    if (verdict?.status === 'connected') { source = c; report.verdict = 'valid'; report.toolCount = verdict.toolCount; break; }
    if (verdict?.status === 'needs-auth') { refusedRaw.add(c.entry.raw); continue; }
    if (c.accountId === o.from) { source = c; report.verdict = 'unverified'; break; }
  }
  for (const h of held.values()) if (h.entry && refusedRaw.has(h.entry.raw)) report.refused.push(h.target.accountId);
  if (!source) {
    report.verdict = !candidates.length ? 'none' : report.refused.length ? 'rejected' : 'unreachable';
    return report;
  }
  report.source = source.accountId;
  const src = source.entry;

  const srcRaw = compact(src.raw);
  const srcClient = src.client === undefined ? undefined : compact(src.client);
  for (const h of held.values()) {
    const id = h.target.accountId;
    if (id === source.accountId) continue;
    // Read AGAIN, right before the write: the probes above took seconds, and a session on this
    // account may have refreshed its Claude or another MCP token meanwhile. Only this entry moves.
    const fresh = await store.read(h.target);
    if (!fresh.ok) { report.skipped.push({ accountId: id, reason: 'unreadable' }); continue; }
    if (fresh.text === null) { report.skipped.push({ accountId: id, reason: 'signed-out' }); continue; }
    const now = currentEntry(fresh.text, o.name);
    if (now?.key === src.key && compact(now.raw) === srcRaw && (srcClient === undefined || (now.client !== undefined && compact(now.client) === srcClient))) {
      report.current.push(id);
      continue;
    }
    const split = isSplitBlob(fresh.text);
    if (split !== false) { report.skipped.push({ accountId: id, reason: split === 'unparsable' ? 'unreadable' : 'split-store' }); continue; }
    let next = withEntry(fresh.text, OAUTH_SECTION, src.key, srcRaw);
    if (next !== null && srcClient !== undefined) next = withEntry(next, CLIENT_SECTION, src.key, srcClient);
    if (next === null) { report.skipped.push({ accountId: id, reason: 'write-failed' }); continue; }
    if (!(await store.write(h.target, next))) {
      // A write that did not read back as written: put the blob back as it was a moment ago.
      try { await store.write(h.target, fresh.text); } catch { /* reported as write-failed */ }
      report.skipped.push({ accountId: id, reason: 'write-failed' });
      continue;
    }
    report.wrote.push(id);
  }
  report.refused = report.refused.filter((id) => !report.wrote.includes(id) && id !== source!.accountId);

  // Sessions holding the old token: every account written, and the account a sign-in ran on.
  const changed = new Set([...report.wrote, ...(o.from ? [o.from] : [])]);
  // The session that ran the sign-in holds the new token only when its sign-in is what spread.
  const spared = source.accountId === o.from ? o.except : undefined;
  for (const s of sessions.values()) {
    if (s.id === spared || !changed.has(s.accountId) || !s.carries(o.name)) continue;
    try { s.renewed(o.name); report.restarted.push(s.id); } catch { /* the session reports its own */ }
  }
  return report;
}

/** Record a renewal in the status cache: connected where the sign-in is now, needs-auth where refused. */
export function recordRenewal(
  report: RenewReport, row: { name: string; home: McpHome; transport: string }, ctx: RedactContext, home: string = homedir(),
): void {
  const ok: McpLiveServer = { ...row, status: 'connected', ...(report.toolCount !== undefined ? { toolCount: report.toolCount } : {}) };
  const bad: McpLiveServer = { ...row, status: 'needs-auth', errorKind: 'auth' };
  const good = report.source ? [report.source, ...report.wrote, ...report.current] : [];
  for (const id of good) { try { writeStatusCache(id, [ok], ctx, home); } catch { /* shown anyway */ } }
  for (const id of report.refused) { try { writeStatusCache(id, [bad], ctx, home); } catch { /* shown anyway */ } }
}

/** One line for a person: which accounts got the sign-in, which did not and why. Ids only. */
export function renewalLine(name: string, r: RenewReport, label: (id: string) => string = (id) => id): string {
  if (r.verdict === 'none') return `${name}: no account holds a sign-in.`;
  if (r.verdict === 'unreachable') return `${name}: the server could not be reached to check the saved sign-ins; nothing was copied.`;
  if (r.verdict === 'rejected') return `${name}: the server refused every saved sign-in (${r.refused.map(label).join(', ')}). Sign in again.`;
  const parts = [`${name} is connected with the sign-in of ${label(r.source ?? '')}`];
  if (r.wrote.length) parts.push(`written to ${r.wrote.map(label).join(', ')}`);
  if (r.current.length) parts.push(`already on ${r.current.map(label).join(', ')}`);
  if (r.skipped.length) parts.push(`not written to ${r.skipped.map((s) => `${label(s.accountId)} (${s.reason})`).join(', ')}`);
  if (r.restarted.length) parts.push(`${r.restarted.length} running session${r.restarted.length === 1 ? '' : 's'} restarting`);
  return `${parts.join('; ')}.`;
}

// ─── Status per account, from the server ─────────────────────────────────────────────

/**
 * An account's reading with every OAuth server's status replaced by a live probe with that
 * account's token. A server the account holds no sign-in for, a claude.ai connector, a stdio
 * server, and a probe that could not tell, keep the CLI's status.
 */
export async function tokenStatusOverlay(
  servers: McpLiveServer[], target: SignInTarget, urlOf: (name: string, home: McpHome) => string | null, deps: RenewDeps = {},
): Promise<McpLiveServer[]> {
  const http = servers.filter((s) => s.home !== 'claudeai' && s.transport !== 'stdio' && s.status !== 'disabled');
  if (!http.length) return servers;
  const store = deps.store ?? credentialStore(deps.home ?? homedir());
  const probe = deps.probe ?? ((url: string, token: string) => probeMcpToken(url, token));
  const r = await store.read(target);
  if (!r.ok || !r.text) return servers;
  const blob = r.text;
  const out: McpLiveServer[] = [];
  for (const s of servers) {
    if (!http.includes(s)) { out.push(s); continue; }
    const entry = currentEntry(blob, s.name);
    const url = entry ? entry.url ?? urlOf(s.name, s.home) : null;
    const verdict = entry && url && entry.token ? await probe(url, entry.token) : null;
    if (verdict?.status === 'connected') {
      const { errorKind: _e, ...rest } = s;
      out.push({ ...rest, status: 'connected', toolCount: verdict.toolCount });
    } else if (verdict?.status === 'needs-auth') {
      out.push({ ...s, status: 'needs-auth', errorKind: 'auth' });
    } else out.push(s);
  }
  return out;
}
