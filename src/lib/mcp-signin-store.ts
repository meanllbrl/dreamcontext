import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

/**
 * Where a Claude account keeps its MCP sign-ins, and the ONE surgical write into it
 * (task mcp-hesap-yeniden-baglan).
 *
 * ── Why this exists ────────────────────────────────────────────────────────────────────
 * An MCP server belongs to the Mac (claude-multi-account, 2026-10-27), but its OAuth sign-in is
 * kept by the CLI per account: `mcpOAuth["<name>|<hash>"]` inside that account's credential item.
 * A sign-in on one account therefore reached that account only, and a provider that revokes the
 * older grant when it issues a new one (PostHog, field 2026-12-09) silently broke every other
 * account. The sign-in has to follow the server: copied, as the CLI wrote it, to every account.
 *
 * ── The store, as the CLI keeps it (read off CLI 2.1.337) ──────────────────────────────
 * macOS: a generic password, service `Claude Code-credentials` plus `-<sha256(CLAUDE_CONFIG_DIR)[:8]>`
 * when the account runs with `CLAUDE_CONFIG_DIR`; account `$USER`. The CLI writes it through
 * `security -i` on stdin (`add-generic-password -U ... -X <hex>`), or on argv when the line is past
 * `security -i`'s 4032-byte limit. Elsewhere (and the CLI's own fallback): `<configDir>/.credentials.json`.
 *
 * ── Secrets ────────────────────────────────────────────────────────────────────────────
 * The blob is held in memory only, for the length of one copy or one probe. Nothing here logs,
 * returns to a caller outside this module's two consumers, or writes the blob anywhere but its
 * own store. A write changes exactly `mcpOAuth[key]` (and its paired `mcpOAuthClientConfig[key]`,
 * which the CLI itself always moves with it); every other byte of the blob is kept, and the result
 * is re-parsed and compared before it is written (fail closed).
 */

/** One account's credential store. `configDir` null = the real `~/.claude` (account #0). */
export interface SignInTarget { accountId: string; configDir: string | null }

export type StoreRead = { ok: true; text: string | null } | { ok: false };

export interface CredentialStore {
  /** The account's whole credential blob, `null` when it has none (signed out). */
  read(t: SignInTarget): Promise<StoreRead>;
  /** Replace the blob. True only when a read-back returns exactly `text`. */
  write(t: SignInTarget, text: string): Promise<boolean>;
}

// ─── The CLI's naming ─────────────────────────────────────────────────────────────────

/** The keychain service of an account's credentials, as the CLI names it. */
export function credentialService(configDir: string | null): string {
  const base = 'Claude Code-credentials';
  if (configDir === null) return base;
  return `${base}-${createHash('sha256').update(configDir.normalize('NFC')).digest('hex').slice(0, 8)}`;
}

/** The keychain account field, as the CLI picks it. */
export function keychainAccountName(): string {
  let name = '';
  try { name = process.env.USER || userInfo().username; } catch { name = ''; }
  return /^[a-zA-Z0-9._-]+$/.test(name) ? name : 'claude-code-user';
}

/** The plaintext store's path (non-macOS, or the CLI's own fallback). */
export function credentialFile(configDir: string | null, home: string = homedir()): string {
  return join(configDir ?? join(home, '.claude'), '.credentials.json');
}

// ─── Real stores ──────────────────────────────────────────────────────────────────────

const SECURITY = '/usr/bin/security';
const SECURITY_TIMEOUT_MS = 5000;
/** `security -i` reads one command line of at most this many bytes (the CLI's own limit). */
const SECURITY_STDIN_LIMIT = 4032;
/** `security`'s exit code for "no such item". */
const NO_ITEM = 44;

function runSecurity(args: string[], input?: string): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    if (input === undefined) {
      execFile(SECURITY, args, { timeout: SECURITY_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, encoding: 'utf-8' }, (err, stdout) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
        resolve({ code, stdout: String(stdout ?? '') });
      });
      return;
    }
    let child;
    try { child = spawn(SECURITY, args, { stdio: ['pipe', 'ignore', 'ignore'] }); } catch { resolve({ code: 1, stdout: '' }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, SECURITY_TIMEOUT_MS);
    child.on('error', () => { clearTimeout(timer); resolve({ code: 1, stdout: '' }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout: '' }); });
    child.stdin?.on('error', () => { /* the child went away */ });
    child.stdin?.end(input);
  });
}

/** `security -w` prints a value with non-printable bytes as hex; the CLI's JSON never has any. */
function decodeSecurityValue(out: string): string {
  const v = out.replace(/\n$/, '');
  if (/^[0-9a-fA-F]+$/.test(v) && v.length % 2 === 0) {
    const text = Buffer.from(v, 'hex').toString('utf-8');
    if (text.trimStart().startsWith('{')) return text;
  }
  return v;
}

/** The CLI's own encoding of a blob for `-X`: non-ASCII as `\uXXXX`, then hex. */
function cliHex(text: string): string {
  const ascii = text.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return Buffer.from(ascii, 'utf-8').toString('hex');
}

export const keychainStore: CredentialStore = {
  async read(t) {
    const r = await runSecurity(['find-generic-password', '-a', keychainAccountName(), '-w', '-s', credentialService(t.configDir)]);
    if (r.code === NO_ITEM) return { ok: true, text: null };
    if (r.code !== 0) return { ok: false };
    return { ok: true, text: decodeSecurityValue(r.stdout) };
  },
  async write(t, text) {
    const acct = keychainAccountName();
    const service = credentialService(t.configDir);
    const hex = cliHex(text);
    const line = `add-generic-password -U -a "${acct}" -s "${service}" -X "${hex}"\n`;
    // Past the stdin limit the CLI itself writes on argv; the value is no more exposed there than
    // to `security find-generic-password`, which any process of this user can run without a prompt.
    if (line.length <= SECURITY_STDIN_LIMIT) await runSecurity(['-i'], line);
    else await runSecurity(['add-generic-password', '-U', '-a', acct, '-s', service, '-X', hex]);
    const back = await keychainStore.read(t);
    // `security -i` exits 0 even when its command failed: only the read-back proves the write.
    return back.ok && back.text !== null && cliHex(back.text) === hex;
  },
};

/** The plaintext store: never through a symlink, written 0600 by temp + rename. */
export function fileStore(home: string = homedir()): CredentialStore {
  return {
    async read(t) {
      const path = credentialFile(t.configDir, home);
      try {
        const st = lstatSync(path);
        if (!st.isFile()) return { ok: false };
        return { ok: true, text: readFileSync(path, 'utf-8') };
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { ok: true, text: null } : { ok: false };
      }
    },
    async write(t, text) {
      const path = credentialFile(t.configDir, home);
      try {
        const st = lstatSync(path);
        if (!st.isFile()) return false;
      } catch { return false; }
      const tmp = join(dirname(path), `.credentials.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
      try {
        const fd = openSync(tmp, 'wx', 0o600);
        try { writeSync(fd, text); } finally { closeSync(fd); }
        renameSync(tmp, path);
      } catch {
        try { rmSync(tmp, { force: true }); } catch { /* gone */ }
        return false;
      }
      try { return readFileSync(path, 'utf-8') === text; } catch { return false; }
    },
  };
}

/** macOS: the keychain, and the file only when the keychain has no item but the file exists. */
function machineStore(home: string = homedir()): CredentialStore {
  if (process.platform !== 'darwin') return fileStore(home);
  const file = fileStore(home);
  const where = new Map<string, 'keychain' | 'file'>();
  const keyOf = (t: SignInTarget) => `${t.accountId}\0${t.configDir ?? ''}`;
  return {
    async read(t) {
      const k = await keychainStore.read(t);
      if (!k.ok || k.text !== null) { where.set(keyOf(t), 'keychain'); return k; }
      const f = await file.read(t);
      where.set(keyOf(t), f.ok && f.text !== null ? 'file' : 'keychain');
      return f.ok && f.text !== null ? f : k;
    },
    async write(t, text) {
      return where.get(keyOf(t)) === 'file' ? file.write(t, text) : keychainStore.write(t, text);
    },
  };
}

let storeOverride: CredentialStore | null = null;

/** The store every caller uses: the machine's, or a test's fake. Tests never reach the keychain. */
export function credentialStore(home: string = homedir()): CredentialStore {
  return storeOverride ?? machineStore(home);
}

/** Tests only. */
export function setCredentialStoreForTests(store: CredentialStore | null): void { storeOverride = store; }

// ─── The blob: read an entry, write an entry ──────────────────────────────────────────

export const OAUTH_SECTION = 'mcpOAuth';
export const CLIENT_SECTION = 'mcpOAuthClientConfig';

interface Member { key: string; start: number; valStart: number; valEnd: number }
interface ObjectSpan { open: number; close: number; members: Member[] }

function skipWs(s: string, i: number): number {
  while (i < s.length && (s[i] === ' ' || s[i] === '\n' || s[i] === '\r' || s[i] === '\t')) i += 1;
  return i;
}

function stringEnd(s: string, i: number): number {
  if (s[i] !== '"') throw new Error('json');
  i += 1;
  while (i < s.length) {
    if (s[i] === '\\') { i += 2; continue; }
    if (s[i] === '"') return i + 1;
    i += 1;
  }
  throw new Error('json');
}

function valueEnd(s: string, i: number): number {
  const c = s[i];
  if (c === '"') return stringEnd(s, i);
  if (c === '{' || c === '[') {
    const close = c === '{' ? '}' : ']';
    i = skipWs(s, i + 1);
    if (s[i] === close) return i + 1;
    for (;;) {
      if (c === '{') { i = skipWs(s, stringEnd(s, i)); if (s[i] !== ':') throw new Error('json'); i = skipWs(s, i + 1); }
      i = skipWs(s, valueEnd(s, i));
      if (s[i] === ',') { i = skipWs(s, i + 1); continue; }
      if (s[i] === close) return i + 1;
      throw new Error('json');
    }
  }
  const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(s.slice(i, i + 64));
  if (!m) throw new Error('json');
  return i + m[0].length;
}

function objectAt(s: string, open: number): ObjectSpan {
  if (s[open] !== '{') throw new Error('json');
  const members: Member[] = [];
  let i = skipWs(s, open + 1);
  if (s[i] === '}') return { open, close: i, members };
  for (;;) {
    const start = i;
    const kEnd = stringEnd(s, i);
    const key = JSON.parse(s.slice(i, kEnd)) as string;
    i = skipWs(s, kEnd);
    if (s[i] !== ':') throw new Error('json');
    const valStart = skipWs(s, i + 1);
    const valEnd = valueEnd(s, valStart);
    members.push({ key, start, valStart, valEnd });
    i = skipWs(s, valEnd);
    if (s[i] === ',') { i = skipWs(s, i + 1); continue; }
    if (s[i] === '}') return { open, close: i, members };
    throw new Error('json');
  }
}

function topObject(s: string): ObjectSpan {
  const open = skipWs(s, 0);
  const span = objectAt(s, open);
  if (skipWs(s, span.close + 1) !== s.length) throw new Error('json');
  return span;
}

/** The raw text of every entry of one section whose key starts with `<name>|`. */
export function rawEntries(blob: string, section: string, name: string): Map<string, string> {
  const out = new Map<string, string>();
  let top: ObjectSpan;
  try { top = topObject(blob); } catch { return out; }
  const sec = top.members.find((m) => m.key === section);
  if (!sec || blob[sec.valStart] !== '{') return out;
  let inner: ObjectSpan;
  try { inner = objectAt(blob, sec.valStart); } catch { return out; }
  for (const m of inner.members) if (m.key.startsWith(`${name}|`)) out.set(m.key, blob.slice(m.valStart, m.valEnd));
  return out;
}

/** The blob keeps part of itself in sealed overflow items (a CLI feature), or is no JSON object
 *  at all: either way it is never written here. False = an ordinary blob. */
export function isSplitBlob(blob: string): boolean | 'unparsable' {
  try { return topObject(blob).members.some((m) => m.key === 'keychainOverflow'); } catch { return 'unparsable'; }
}

/**
 * `blob` with `section[key]` set to `valueRaw` (exact text) and nothing else changed. Null when
 * the blob is not a JSON object, the section is not an object, or the re-parsed result differs
 * from the intended change in any other way.
 */
export function withEntry(blob: string, section: string, key: string, valueRaw: string): string | null {
  let before: Record<string, unknown>;
  let value: unknown;
  try {
    before = JSON.parse(blob) as Record<string, unknown>;
    value = JSON.parse(valueRaw);
    if (!before || typeof before !== 'object' || Array.isArray(before)) return null;
  } catch { return null; }
  let out: string;
  try {
    const top = topObject(blob);
    const sec = top.members.find((m) => m.key === section);
    const pair = `${JSON.stringify(key)}:${valueRaw}`;
    if (!sec) {
      out = `${blob.slice(0, top.close)}${top.members.length ? ',' : ''}${JSON.stringify(section)}:{${pair}}${blob.slice(top.close)}`;
    } else {
      if (blob[sec.valStart] !== '{') return null;
      const inner = objectAt(blob, sec.valStart);
      const hit = inner.members.find((m) => m.key === key);
      out = hit
        ? `${blob.slice(0, hit.valStart)}${valueRaw}${blob.slice(hit.valEnd)}`
        : `${blob.slice(0, inner.close)}${inner.members.length ? ',' : ''}${pair}${blob.slice(inner.close)}`;
    }
  } catch { return null; }
  // Fail closed: the result must be exactly the old blob with this one entry set.
  try {
    const after = JSON.parse(out) as Record<string, unknown>;
    const expected = { ...before, [section]: { ...((before[section] as Record<string, unknown> | undefined) ?? {}), [key]: value } };
    if (!isDeepStrictEqual(after, expected)) return null;
  } catch { return null; }
  return out;
}
