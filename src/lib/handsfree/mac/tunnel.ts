/**
 * Mac mode's tunnel manager: a pinned, sha256-verified `cloudflared` pointed at the PHONE
 * listener (127.0.0.1:<phonePort>), never at the main dashboard port.
 *
 *  • Binary: `assets/cloudflared-pins.json` pins the release archive's sha256 (the trust
 *    anchor) and the binary's. Only the `cloudflared` entry is extracted — a traversal, a link
 *    or any non-regular entry refuses the whole archive — into a 0700 temp dir, then renamed
 *    to `~/.dreamcontext/bin/cloudflared-<version>`.
 *  • Quick tunnel (default): `cloudflared tunnel --no-autoupdate --config <our file> --url …`;
 *    the first `https://<name>.trycloudflare.com` it prints is the address (random per start).
 *  • Fixed address (optional): a LOCALLY-MANAGED named tunnel on the owner's own domain. Setup
 *    runs `tunnel login` with HOME pointed at a private dir inside the Mac dir (login writes
 *    `$HOME/.cloudflared/cert.pem` and has no flag for it — verified against 2026.10.1), creates
 *    the tunnel with its credentials JSON in the Mac dir (0600), routes DNS, then DELETES the
 *    zone-wide cert. Nothing is ever written to the owner's `~/.cloudflared`. At every start we
 *    write the ingress config ourselves: the phone port, then a 404 catch-all.
 *  • Every child gets an env built per spawn; `process.env` is never touched.
 *  • A watchdog (`/bin/sh`, polling the server pid every 2 s) SIGTERMs cloudflared when the
 *    server dies, so a crashed app never leaves a public tunnel behind.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import dns from 'node:dns';
import { EDGE_ZONE } from './edge-contract.js';
import https from 'node:https';
import { downloadVerified, DownloadError } from '../../onboarding/download.js';
import { isScratchHome } from '../../scratch-home.js';

// ─── Pins ───────────────────────────────────────────────────────────────────

export interface CloudflaredPin { asset: string; sha256: string; binarySha256: string; size: number }
export interface CloudflaredPins { version: string; base: string; files: Record<string, CloudflaredPin> }

const HERE = fileURLToPath(new URL('.', import.meta.url));

/** `assets/cloudflared-pins.json`, found upward from this module (src/ in dev, dist/ shipped). */
export function loadCloudflaredPins(): CloudflaredPins {
  let dir = HERE;
  for (let i = 0; i < 8; i++) {
    const p = join(dir, 'assets', 'cloudflared-pins.json');
    if (existsSync(p)) return (JSON.parse(readFileSync(p, 'utf8')) as { cloudflared: CloudflaredPins }).cloudflared;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  throw new Error('cloudflared pins not found (assets/cloudflared-pins.json)');
}

export function platformKey(arch: string = process.arch): string {
  return arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
}

// ─── Paths ──────────────────────────────────────────────────────────────────

export function binDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'bin');
}

export function cloudflaredPath(version: string, home: string = homedir()): string {
  return join(binDir(home), `cloudflared-${version}`);
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

// ─── Safe extraction (ustar/pax, gzip) ──────────────────────────────────────

export class ArchiveRefused extends Error {
  constructor(message: string) { super(message); this.name = 'ArchiveRefused'; }
}

function cstr(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul < 0 ? slice.length : nul).toString('utf8');
}

function octal(buf: Buffer, start: number, len: number): number {
  const s = cstr(buf, start, len).trim();
  return s ? parseInt(s, 8) : 0;
}

function unsafeName(name: string): boolean {
  if (!name || name.includes('\0') || name.startsWith('/') || name.includes('\\')) return true;
  return name.split('/').some((seg) => seg === '..');
}

/**
 * The `cloudflared` file inside a release `.tgz`, refusing the WHOLE archive on any entry that
 * could write outside where we put it: an absolute or `..` path, a hard or symbolic link, a
 * device, a FIFO. Returns the binary's bytes (nothing touches the disk here).
 */
export function readCloudflaredFromTgz(tgz: Buffer): Buffer {
  let tar: Buffer;
  try { tar = gunzipSync(tgz); } catch { throw new ArchiveRefused('not a gzip archive'); }
  let off = 0;
  let found: Buffer | null = null;
  let paxPath: string | null = null;
  let longName: string | null = null;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const size = octal(h, 124, 12);
    const type = String.fromCharCode(h[156] || 0x30);
    const prefix = cstr(h, 345, 155);
    let name = longName ?? paxPath ?? (prefix ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100));
    const body = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x' || type === 'g') {
      // A pax header can rename the next entry: read its path= record.
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
      if (type === 'x') paxPath = m ? m[1] : null;
      if (m && unsafeName(m[1])) throw new ArchiveRefused(`unsafe entry: ${m[1]}`);
      continue;
    }
    if (type === 'L') { longName = cstr(body, 0, body.length); if (unsafeName(longName)) throw new ArchiveRefused(`unsafe entry: ${longName}`); continue; }
    paxPath = null;
    longName = null;
    name = name.replace(/^\.\//, '');
    if (unsafeName(name)) throw new ArchiveRefused(`unsafe entry: ${name}`);
    if (type === '1' || type === '2') throw new ArchiveRefused(`link entry refused: ${name}`);
    if (type === '5') continue; // a directory carries no bytes
    if (type !== '0' && type !== '\0' && type !== '7') throw new ArchiveRefused(`non-regular entry refused: ${name}`);
    if (name === 'cloudflared') {
      if (found) throw new ArchiveRefused('two cloudflared entries');
      found = Buffer.from(body);
    }
  }
  if (!found) throw new ArchiveRefused('no cloudflared entry');
  return found;
}

/** A download with no byte for this long has stopped; the caller fails and tries again later. */
export const DOWNLOAD_STALL_MS = 20_000;

/** The tunnel program could not be had (download, checksum, disk): `cause` says why. */
export class TunnelProgramError extends Error {
  constructor(cause: unknown) { super((cause as Error)?.message ?? String(cause), { cause }); this.name = 'TunnelProgramError'; }
}

/** cloudflared runs, but this network lets it out over neither UDP nor TCP (port 7844). */
export class TunnelBlockedError extends Error {
  constructor(message: string) { super(message); this.name = 'TunnelBlockedError'; }
}

export interface EnsureOptions {
  home?: string;
  pins?: CloudflaredPins;
  arch?: string;
  fetchImpl?: typeof fetch;
  /** The verify/test seam: a 127.0.0.1 http base instead of GitHub. */
  baseOverride?: string;
  /** This caller stops waiting (a share closed while starting). The download goes on while another
   *  caller still waits for it. */
  signal?: AbortSignal;
  /** Give up when the server sends nothing for this long ({@link DOWNLOAD_STALL_MS}; tests). */
  stallMs?: number;
  /** The download's own deadline, set by the caller that starts it (a share: 120 s). None = none. */
  deadlineMs?: number;
}

/**
 * The verified cloudflared binary's path, downloading it first when needed. An installed binary
 * is reused only when its sha256 still equals the pin. On ANY failure no executable is left
 * behind (the archive and the temp dir are removed; the final name appears only by rename).
 */
export async function ensureCloudflared(o: EnsureOptions = {}): Promise<string> {
  const home = o.home ?? homedir();
  const pins = o.pins ?? loadCloudflaredPins();
  const key = cloudflaredPath(pins.version, home);
  let flight = inflight.get(key);
  if (!flight) {
    const ac = new AbortController();
    const timer = o.deadlineMs ? setTimeout(() => ac.abort(), o.deadlineMs) : null;
    timer?.unref?.();
    const p = ensureCloudflaredOnce({ ...o, home, pins }, ac.signal).finally(() => {
      if (timer) clearTimeout(timer);
      if (inflight.get(key) === created) inflight.delete(key);
    });
    const created: Flight = { p, waiters: 0, ac };
    flight = created;
    inflight.set(key, flight);
  }
  return joinFlight(flight, o.signal);
}

interface Flight { p: Promise<string>; waiters: number; ac: AbortController }
/** One download per binary path at a time (a share and a Mac-mode start asking at once download
 *  once). Dropped when it settles, so a failed download is retried by the next caller. */
const inflight = new Map<string, Flight>();

/** A caller's abort detaches only that caller; the download itself is aborted only when no
 *  waiter is left (or by its own deadline). */
function joinFlight(f: Flight, signal: AbortSignal | undefined): Promise<string> {
  f.waiters++;
  return new Promise<string>((resolveJoin, reject) => {
    let left = false;
    const leave = (): void => {
      if (left) return;
      left = true;
      f.waiters--;
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = (): void => {
      leave();
      if (f.waiters <= 0) f.ac.abort();
      reject(new DownloadError('failed', 'Canceled.'));
    };
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    f.p.then((v) => { leave(); resolveJoin(v); }, (e) => { leave(); reject(e); });
  });
}

async function ensureCloudflaredOnce(o: EnsureOptions & { home: string; pins: CloudflaredPins }, signal: AbortSignal): Promise<string> {
  const home = o.home;
  const pins = o.pins;
  const pin = pins.files[platformKey(o.arch)];
  if (!pin) throw new Error(`no cloudflared pin for ${platformKey(o.arch)}`);
  const dir = binDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* best-effort */ }
  if (lstatSync(dir).isSymbolicLink()) throw new ArchiveRefused('bin dir is a symlink');
  const finalPath = cloudflaredPath(pins.version, home);
  if (existsSync(finalPath)) {
    const st = lstatSync(finalPath);
    if (st.isFile() && sha256File(finalPath) === pin.binarySha256) return finalPath;
    rmSync(finalPath, { force: true });
  }
  const tmp = join(dir, `.cloudflared-${randomBytes(6).toString('hex')}`);
  mkdirSync(tmp, { mode: 0o700 });
  try {
    const archive = join(tmp, pin.asset);
    const base = o.baseOverride ?? pins.base;
    await downloadVerified(new URL(pin.asset, base).toString(), {
      sha256: pin.sha256, maxBytes: pin.size + 1024 * 1024, dest: archive, fetchImpl: o.fetchImpl, signal, stallMs: o.stallMs ?? DOWNLOAD_STALL_MS,
      allowLoopback: !!o.baseOverride && /^http:\/\/127\.0\.0\.1[:/]/.test(o.baseOverride),
    });
    const bytes = readCloudflaredFromTgz(readFileSync(archive));
    const out = join(tmp, 'cloudflared');
    const fd = openSync(out, 'wx', 0o700);
    try { writeSync(fd, bytes); } finally { closeSync(fd); }
    const st = lstatSync(out);
    if (!st.isFile()) throw new ArchiveRefused('extracted entry is not a regular file');
    if (sha256File(out) !== pin.binarySha256) throw new ArchiveRefused('the binary does not match its pinned checksum');
    chmodSync(out, 0o700);
    renameSync(out, finalPath);
    return finalPath;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export { DownloadError };

// ─── Child env ──────────────────────────────────────────────────────────────

/**
 * The env every cloudflared child gets, built from scratch per spawn. Nothing of the server's
 * env passes but these (no dreamcontext secret, no token, no CLAUDE_* variable), and
 * `process.env` itself is never written.
 */
export function cloudflaredEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    HOME: home,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8',
    NO_AUTOUPDATE: 'true',
    ...extra,
  };
}

// ─── Config files (written by us, never by the owner) ───────────────────────

export function quickConfigPath(macDir: string): string {
  return join(macDir, 'cloudflared-quick.yml');
}

export function writeQuickConfig(macDir: string): string {
  const p = quickConfigPath(macDir);
  // Explicit, so cloudflared never reads a config.yml the owner keeps elsewhere.
  writeFileSync(p, 'no-autoupdate: true\n', { mode: 0o600 });
  chmodSync(p, 0o600);
  return p;
}

export interface FixedTunnelRecord { hostname: string; tunnelId: string; name: string }

export function fixedRecordPath(macDir: string): string { return join(macDir, 'fixed.json'); }
export function fixedCredentialsPath(macDir: string): string { return join(macDir, 'tunnel.json'); }
export function fixedConfigPath(macDir: string): string { return join(macDir, 'cloudflared-fixed.yml'); }

export function readFixedRecord(macDir: string): FixedTunnelRecord | null {
  try {
    const r = JSON.parse(readFileSync(fixedRecordPath(macDir), 'utf8')) as Partial<FixedTunnelRecord>;
    if (typeof r.hostname === 'string' && typeof r.tunnelId === 'string' && typeof r.name === 'string' && existsSync(fixedCredentialsPath(macDir))) {
      return { hostname: r.hostname, tunnelId: r.tunnelId, name: r.name };
    }
  } catch { /* none */ }
  return null;
}

const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export function isValidHostname(h: string): boolean {
  return HOSTNAME_RE.test(h.trim().toLowerCase());
}

const isPort = (p: unknown): p is number => Number.isInteger(p) && (p as number) > 0 && (p as number) <= 65535;

/** The wildcard every App host `<slug>-<key>.dreamcontext.app` is routed by (C4): one rule, so
 *  adding or removing an App host never changes the ingress (C2). */
export const APP_HOSTS_WILDCARD = `*.${EDGE_ZONE}`;

/**
 * The ingress config, written at EVERY start, rules in order: the hostname to the phone port
 * (`phonePort` null = no base rule: a lease whose hands-free reason is not held, C4; with
 * `baseOff` the hostname answers 503 instead, so a base record held for the standby reads "the Mac
 * is off" on the phone and never falls through to the App rule), then `"*.dreamcontext.app"` to the
 * App host listener (`appPort`, a lease only), then 404 for anything else. At least one rule is
 * required.
 */
export function fixedConfigYaml(rec: FixedTunnelRecord, credentialsFile: string, phonePort: number | null, o: { appPort?: number | null; baseOff?: boolean; slack?: { host: string; port: number | null } | null } = {}): string {
  if (!isValidHostname(rec.hostname)) throw new Error('invalid hostname');
  if (!/^[0-9a-f-]{36}$/.test(rec.tunnelId)) throw new Error('invalid tunnel id');
  const appPort = o.appPort ?? null;
  if (phonePort !== null && !isPort(phonePort)) throw new Error('invalid port');
  if (appPort !== null && !isPort(appPort)) throw new Error('invalid port');
  const baseOff = phonePort === null && o.baseOff === true;
  // The Slack host (slack-uye-botlari C3 H1): an exact rule BEFORE the App wildcard, to the Slack
  // ingress only, or 503 while it has no listener (never falls through to the App listener).
  const slack = o.slack ?? null;
  if (slack && (!isValidHostname(slack.host) || (slack.port !== null && !isPort(slack.port)))) throw new Error('invalid slack rule');
  if (phonePort === null && appPort === null && !baseOff && !slack) throw new Error('no ingress rule');
  return [
    `tunnel: ${rec.tunnelId}`,
    `credentials-file: ${JSON.stringify(credentialsFile)}`,
    'no-autoupdate: true',
    'ingress:',
    ...(phonePort !== null ? [`  - hostname: ${rec.hostname}`, `    service: http://127.0.0.1:${phonePort}`] : []),
    ...(baseOff ? [`  - hostname: ${rec.hostname}`, '    service: http_status:503'] : []),
    ...(slack ? [`  - hostname: ${slack.host}`, slack.port !== null ? `    service: http://127.0.0.1:${slack.port}` : '    service: http_status:503'] : []),
    ...(appPort !== null ? [`  - hostname: ${JSON.stringify(APP_HOSTS_WILDCARD)}`, `    service: http://127.0.0.1:${appPort}`] : []),
    '  - service: http_status:404',
    '',
  ].join('\n');
}

export function writeFixedConfig(macDir: string, rec: FixedTunnelRecord, phonePort: number): string {
  const p = fixedConfigPath(macDir);
  writeFileSync(p, fixedConfigYaml(rec, fixedCredentialsPath(macDir), phonePort), { mode: 0o600 });
  chmodSync(p, 0o600);
  return p;
}

// ─── Running a tunnel ───────────────────────────────────────────────────────

export type SpawnImpl = (file: string, args: string[], opts: { env: Record<string, string>; cwd: string }) => ChildProcess;

/**
 * A trial run (HOME in a temp folder) never reaches Cloudflare: the fake project stays local.
 * A verify script whose subject IS the real tunnel is run with
 * `DREAMCONTEXT_VERIFY_REAL_TUNNEL=1` by whoever means to expose it.
 */
function assertMayExpose(): void {
  if (process.env.DREAMCONTEXT_VERIFY_REAL_TUNNEL === '1' || !isScratchHome()) return;
  throw new Error('trial run (HOME is in a temp folder): no tunnel to the outside is opened (DREAMCONTEXT_VERIFY_REAL_TUNNEL=1 allows one)');
}

/** The only real cloudflared tunnel spawn (tests pass their own `spawnImpl`). */
const defaultSpawn: SpawnImpl = (file, args, opts) => {
  assertMayExpose();
  return spawn(file, args, { env: opts.env, cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
};

export const QUICK_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

/** `lease` = the dreamcontext.app address (D2): a named tunnel the edge lent for this run. */
export type TunnelMode = 'quick' | 'fixed' | 'lease';

export interface RunningTunnel { child: ChildProcess; url: string; mode: TunnelMode }

/** A lease run's tunnel (lease.ts wrote its credentials and config, 0600, in the Mac store). */
export interface LeaseTunnelOptions { hostname: string; tunnelId: string; credentialsFile: string; configFile: string }

/** What the address service says of the lease a tunnel runs on; `unknown` = it could not be asked. */
export type LeaseVerdict = 'stands' | 'gone' | 'unknown';

export interface StartTunnelOptions {
  bin: string;
  macDir: string;
  phonePort: number;
  home?: string;
  /** Fixed address: the record from setup. Absent = a quick tunnel. */
  fixed?: FixedTunnelRecord | null;
  /** A dreamcontext.app lease (wins over `fixed` only when `fixed` is absent; the session decides). */
  lease?: LeaseTunnelOptions | null;
  spawnImpl?: SpawnImpl;
  timeoutMs?: number;
  /** Quick tunnel: resolve once it is CONNECTED, not when its URL is printed (see {@link startChild}). */
  confirm?: boolean;
  /** Lease: does it still stand at the address service? Asked before a {@link REAPED_TUNNEL_RE} line
   *  ends anything. Absent = not asked. */
  leaseStands?: () => Promise<LeaseVerdict>;
}

/**
 * Start cloudflared and resolve once its public URL is known (quick: the first trycloudflare URL
 * it prints, within `timeoutMs`; fixed and lease: `https://<hostname>` once a connection
 * registers). Rejects (and kills the child) on timeout or early exit. Never logs a line of its output.
 */
export async function startTunnel(o: StartTunnelOptions): Promise<RunningTunnel> {
  const fixed = o.fixed ?? null;
  const lease = fixed ? null : o.lease ?? null;
  if (!fixed && !lease) return startQuickTunnel({ bin: o.bin, dir: o.macDir, port: o.phonePort, home: o.home, spawnImpl: o.spawnImpl, timeoutMs: o.timeoutMs, confirm: o.confirm });
  const home = o.home ?? join(o.macDir, 'cf-home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const named = lease ? { hostname: lease.hostname, tunnelId: lease.tunnelId, name: 'lease' } : fixed!;
  if (lease && (!isValidHostname(lease.hostname) || !/^[0-9a-f-]{36}$/.test(lease.tunnelId))) return Promise.reject(new Error('invalid lease'));
  const config = lease ? lease.configFile : writeFixedConfig(o.macDir, fixed!, o.phonePort);
  const spawnIt = (extra: string[]): ChildProcess => (o.spawnImpl ?? defaultSpawn)(o.bin, ['tunnel', '--no-autoupdate', '--config', config, ...extra, 'run', named.tunnelId], { env: cloudflaredEnv(home), cwd: o.macDir });
  return startChild(spawnIt, (child, quic) => awaitTunnelUrl(child, named, o.timeoutMs ?? 30_000, undefined, lease ? 'lease' : 'fixed', { quic, leaseStands: o.leaseStands }));
}

/** cloudflared's line for one failed try over UDP, about one every 5 s. */
const QUIC_FAIL_RE = /Failed to dial a quic connection/g;
/** This many failed tries over UDP, with none that worked, and the tunnel starts again over TCP. */
export const QUIC_FAILS_BEFORE_TCP = 2;
/** After UDP failed, every start goes over TCP for this long (then UDP, the faster way, is tried again). */
export const TCP_PREFERRED_MS = 30 * 60_000;
let tcpUntil = 0;
/** Tests: forget what the last network was like. */
export function forgetNetworkForTests(): void { tcpUntil = 0; }

/** Internal: this start got nowhere over UDP. */
class QuicFailedError extends Error {}

/**
 * One start, over UDP (QUIC) first and over TCP (http2) when the network drops UDP. cloudflared was
 * measured asking over UDP for 50 s and more on such a network (2026-12-24, 2026.10.1) while the
 * same tunnel over TCP got through in one second; we stop it after 30 s, so it never connected
 * there, on any retry. A network that lets neither out is a {@link TunnelBlockedError}.
 */
async function startChild(spawnIt: (extra: string[]) => ChildProcess, wait: (child: ChildProcess, quic: boolean) => Promise<RunningTunnel>): Promise<RunningTunnel> {
  if (Date.now() >= tcpUntil) {
    try { return await wait(spawnIt([]), true); }
    catch (e) { if (!(e instanceof QuicFailedError)) throw e; }
  }
  try {
    const run = await wait(spawnIt(['--protocol', 'http2']), false);
    tcpUntil = Date.now() + TCP_PREFERRED_MS;
    return run;
  } catch (e) {
    tcpUntil = 0;
    const msg = (e as Error).message;
    if (msg === 'lease_reaped' || msg === 'aborted') throw e;
    throw new TunnelBlockedError(`no way out over UDP or TCP (${msg})`);
  }
}

/**
 * cloudflared's lines when the tunnel it runs no longer exists or its secret is no longer valid
 * (the edge's cron reaped the lease while the Mac was away): it keeps retrying instead of
 * exiting, so the supervisor watches for these and restarts with a fresh lease (D2).
 */
export const REAPED_TUNNEL_RE = /tunnel not found|Unauthorized: Failed to get tunnel|failed to authenticate|Invalid tunnel secret|tunnel credentials.*invalid/i;

/**
 * The error line that matched {@link REAPED_TUNNEL_RE}, safe to write down: plain words only. An id,
 * a hostname, an ip, a path and a secret all hold a digit, a dot, a dash or a slash, or are far
 * longer than a word, so each becomes `…`.
 */
export function safeErrorLine(text: string): string {
  const line = text.split('\n').find((l) => REAPED_TUNNEL_RE.test(l)) ?? '';
  const words = line.split(/[\s"'=]+/).filter(Boolean).map((w) => (/^[A-Z]{0,4}[a-z]{0,14}[:,.]?$/.test(w) ? w : '…'));
  return words.join(' ').replace(/…(?: …)+/g, '…').slice(0, 200);
}

/** What the tunnel's own public address answered: ours (`alive`), another server's (`other`), and in words for the log. */
export interface AddressAnswer { alive: boolean; saw: string; other?: boolean }

const REGISTERED_RE = /\bRegistered tunnel connection/i;
const LOST_RE = /\bUnregistered tunnel connection|Retrying connection in up to|Register tunnel error/i;
const CONN_INDEX_RE = /connIndex=(?:\x1b\[[0-9;]*m)*(\d+)/;

/** Which of cloudflared's connections (it holds up to four) are up after this line. A refusal that
 *  names no connection counts against all of them. */
function noteConnection(live: Set<string>, line: string): void {
  const index = CONN_INDEX_RE.exec(line)?.[1];
  if (REGISTERED_RE.test(line)) live.add(index ?? '0');
  else if (index) { if (LOST_RE.test(line) || REAPED_TUNNEL_RE.test(line)) live.delete(index); }
  else if (REAPED_TUNNEL_RE.test(line)) live.clear();
}

/** An error line's question to the address takes at most this long; no answer by then = gone. */
export const REAPED_CHECK_MS = 10_000;
/** A line kept because the address still answered is asked again after these: Cloudflare may go on
 *  serving a tunnel for a moment after it was deleted. */
export const REAPED_RECHECK_MS: readonly number[] = [20_000, 60_000];

/**
 * Does the address still reach THIS Mac? Asks until our nonce comes back or `budgetMs` is over.
 * Another value is final at once: another server holds the address now.
 */
export async function askAddress(t: ProbeTarget, o: { budgetMs?: number; stepMs?: number; get?: typeof getWithFreshDns } = {}): Promise<AddressAnswer> {
  const ac = new AbortController();
  let other = false;
  let last = 'no answer';
  const get = o.get ?? getWithFreshDns;
  const alive = await probeReachable(t.url, t.nonce, {
    header: t.header, path: t.path, budgetMs: o.budgetMs ?? REAPED_CHECK_MS - 1000, stepMs: o.stepMs ?? 1000, signal: ac.signal,
    get: async (url, header) => {
      const r = await get(url, header);
      if (r.value !== null && r.value !== t.nonce) { other = true; ac.abort(); }
      return r;
    },
    onMiss: (m) => { last = m.last; },
  });
  if (alive) return { alive: true, saw: 'it answers' };
  return other ? { alive: false, other: true, saw: 'another server answers there' } : { alive: false, saw: last };
}

export interface QuickTunnelOptions {
  bin: string;
  /** Its own dir (0700): the config and `cf-home` live here, nothing else. */
  dir: string;
  /** The ONE local port it points at (127.0.0.1). */
  port: number;
  home?: string;
  spawnImpl?: SpawnImpl;
  timeoutMs?: number;
  /** Aborting kills the child and rejects (a share closed while its tunnel starts). */
  signal?: AbortSignal;
  /** Called right after the spawn, before any URL: the caller starts its watchdog here. */
  onSpawn?: (child: ChildProcess) => void;
  /** Resolve once the tunnel is connected, going over TCP when UDP is dropped. A share does not
   *  ask for it: it watches one child from its spawn. */
  confirm?: boolean;
}

/**
 * A quick tunnel (`--url http://127.0.0.1:<port>`) in its own dir: resolves with the first
 * trycloudflare URL it prints. Mac mode's quick branch and every live-link share use this.
 */
export async function startQuickTunnel(o: QuickTunnelOptions): Promise<RunningTunnel> {
  if (!Number.isInteger(o.port) || o.port <= 0 || o.port > 65535) return Promise.reject(new Error('invalid port'));
  const home = o.home ?? join(o.dir, 'cf-home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const args = ['tunnel', '--no-autoupdate', '--config', writeQuickConfig(o.dir), '--url', `http://127.0.0.1:${o.port}`];
  if (o.signal?.aborted) return Promise.reject(new Error('aborted'));
  const spawnIt = (extra: string[]): ChildProcess => {
    const child = (o.spawnImpl ?? defaultSpawn)(o.bin, [...args, ...extra], { env: cloudflaredEnv(home), cwd: o.dir });
    try { o.onSpawn?.(child); } catch { /* the caller's own bookkeeping */ }
    return child;
  };
  const ms = o.timeoutMs ?? 30_000;
  if (o.confirm) return startChild(spawnIt, (child, quic) => awaitTunnelUrl(child, null, ms, o.signal, 'fixed', { quic, confirm: true }));
  return awaitTunnelUrl(spawnIt(Date.now() < tcpUntil ? ['--protocol', 'http2'] : []), null, ms, o.signal);
}

function awaitTunnelUrl(child: ChildProcess, fixed: FixedTunnelRecord | null, timeoutMs: number, signal?: AbortSignal, namedMode: 'fixed' | 'lease' = 'fixed', how: { quic?: boolean; confirm?: boolean; leaseStands?: () => Promise<LeaseVerdict> } = {}): Promise<RunningTunnel> {
  return new Promise<RunningTunnel>((resolveRun, reject) => {
    let settled = false;
    let buf = '';
    let quickUrl: string | null = null;
    let quicFails = 0;
    let doubted = false;
    const done = (err: Error | null, url?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) {
        try { child.kill('SIGTERM'); } catch { /* gone */ }
        reject(err);
      } else {
        resolveRun({ child, url: url!, mode: fixed ? namedMode : 'quick' });
      }
    };
    const onData = (d: Buffer): void => {
      if (settled) return;
      const text = d.toString('utf8');
      buf = (buf + text).slice(-16_384);
      if (how.quic) {
        quicFails += (text.match(QUIC_FAIL_RE) ?? []).length;
        if (quicFails >= QUIC_FAILS_BEFORE_TCP && !/Registered tunnel connection/i.test(buf)) { done(new QuicFailedError('UDP did not get out')); return; }
      }
      if (fixed) {
        if (/Registered tunnel connection/i.test(buf)) done(null, `https://${fixed.hostname}`);
        else if (namedMode === 'lease' && !doubted && REAPED_TUNNEL_RE.test(buf)) {
          doubted = true;
          if (!how.leaseStands) { done(new Error('lease_reaped')); return; }
          // A new tunnel may not be known everywhere yet, and cloudflared tries again by itself: only
          // the address service's "gone" ends the wait early.
          void how.leaseStands().then((v) => { if (v === 'gone') done(new Error('lease_reaped')); }, () => { /* the wait's own end decides */ });
        }
        return;
      }
      const m = QUICK_URL_RE.exec(buf);
      if (m && !/api\.trycloudflare\.com/.test(m[0])) quickUrl = m[0];
      if (quickUrl && (!how.confirm || /Registered tunnel connection/i.test(buf))) done(null, quickUrl);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('error', (e) => done(e));
    child.once('exit', (code) => done(new Error(`cloudflared exited early (${code})`)));
    const timer = setTimeout(() => {
      if (doubted) done(new Error('lease_reaped')); // refused for the whole wait
      else if (quicFails) done(new QuicFailedError('UDP did not get out'));
      else if (quickUrl) done(null, quickUrl); // the caller's own probe decides
      else done(new Error('cloudflared did not report a URL in time'));
    }, timeoutMs);
    const onAbort = (): void => done(new Error('aborted'));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Public resolvers asked first: never the Mac's own (negative-)cached answer. */
const PUBLIC_RESOLVERS = ['1.1.1.1', '1.0.0.1', '8.8.8.8'];

export interface ZoneQuery { ns: (name: string) => Promise<string[]>; a: (name: string) => Promise<string[]> }

/**
 * The IPv4 addresses of the nameservers authoritative for the zone that holds `hostname`: walk
 * up from its parent (never the bare TLD) until a name has an NS set. Null when none answers.
 */
export async function zoneServers(hostname: string, q: ZoneQuery): Promise<string[] | null> {
  const labels = hostname.split('.');
  for (let i = 1; i <= labels.length - 2; i++) {
    const zone = labels.slice(i).join('.');
    const ns = await q.ns(zone).catch(() => [] as string[]);
    if (!ns.length) continue;
    const ips = (await Promise.all(ns.slice(0, 4).map((n) => q.a(n).catch(() => [] as string[])))).flat();
    return ips.length ? ips : null;
  }
  return null;
}

/** No answer from a stage within this → the next stage. Short, so the system resolver is reached
 *  even where port 53 to anything but the network's own resolver is dropped. */
export const DNS_STAGE_MS = 1500;
/** The system resolver's share of one ask. */
const SYSTEM_DNS_MS = 5_000;
/** A zone whose servers did not answer is skipped for this long (no 3-stage cost per attempt). */
const ZONE_UNREACHABLE_MS = 60_000;

/** Resolves to `fallback` when `p` takes longer than `ms` (or rejects). */
function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((done) => {
    const t = setTimeout(() => done(fallback), ms);
    p.then((v) => { clearTimeout(t); done(v); }, () => { clearTimeout(t); done(fallback); });
  });
}

/** One resolver's IPv4 answers, or the error code ('ENOTFOUND', 'ETIMEOUT', …). */
function resolve4At(servers: string[], hostname: string): Promise<string[] | string> {
  const r = new dns.promises.Resolver({ timeout: DNS_STAGE_MS, tries: 1 });
  try { r.setServers(servers.slice(0, 2)); } catch { return Promise.resolve('EBADSERVERS'); }
  return r.resolve4(hostname).catch((e: NodeJS.ErrnoException) => e.code ?? 'EFAIL');
}

export interface FreshDnsStages {
  zone: (hostname: string) => Promise<string[] | null>;
  at: (servers: string[], hostname: string) => Promise<string[] | string>;
  system: (hostname: string) => Promise<string>;
  stageMs?: number;
}

const zoneCache = new Map<string, { at: number; servers: string[] | null }>();
async function cachedZoneServers(hostname: string): Promise<string[] | null> {
  const parent = hostname.split('.').slice(1).join('.');
  const hit = zoneCache.get(parent);
  if (hit && (hit.servers || Date.now() - hit.at < ZONE_UNREACHABLE_MS)) return hit.servers;
  const r = new dns.promises.Resolver({ timeout: DNS_STAGE_MS, tries: 1 });
  try { r.setServers(PUBLIC_RESOLVERS.slice(0, 2)); } catch { /* keep defaults */ }
  const servers = await within(zoneServers(hostname, { ns: (n) => r.resolveNs(n), a: (n) => r.resolve4(n) }), DNS_STAGE_MS * 2, null);
  zoneCache.set(parent, { at: Date.now(), servers });
  return servers;
}

const realStages: FreshDnsStages = {
  zone: cachedZoneServers,
  at: resolve4At,
  system: (h) => dns.promises.lookup(h, { family: 4 }).then((r) => r.address),
};

/**
 * Resolve a fresh tunnel name at the zone's AUTHORITATIVE nameservers, then public resolvers,
 * then the system's, each stage on its own short timer. Why: a quick tunnel's name is printed a
 * few seconds BEFORE its DNS record exists, and any caching resolver asked in that window caches
 * the NXDOMAIN for the zone's negative TTL (trycloudflare.com: 60 s) — macOS's mDNSResponder and
 * 1.1.1.1/8.8.8.8 alike — so every probe in the next minute fails (measured 2026-10-16: the URL
 * in ~5 s, a public answer only at ~67 s, three runs out of three). Authoritative servers cache
 * nothing, and asking them leaves no negative answer in the public resolvers the phone may use.
 * Only an authoritative NXDOMAIN is final (the name is not there yet); anything else — no answer,
 * ENODATA (e.g. a CNAME out of the zone), a refused query — falls through to the next stage.
 */
export async function resolveFreshName(hostname: string, st: FreshDnsStages = realStages): Promise<string> {
  const ms = st.stageMs ?? DNS_STAGE_MS;
  const servers = await within(st.zone(hostname), ms * 2, null);
  if (servers?.length) {
    const r = await within(st.at(servers, hostname), ms, 'ETIMEOUT');
    if (Array.isArray(r) && r.length) return r[0];
    if (r === 'ENOTFOUND') throw Object.assign(new Error(`${hostname} is not published yet`), { code: 'ENOTFOUND' });
  }
  const pub = await within(st.at(PUBLIC_RESOLVERS, hostname), ms, 'ETIMEOUT');
  if (Array.isArray(pub) && pub.length) return pub[0];
  // The Mac's own resolver has no timer of its own: a network that swallows the question must not
  // hold the probe past its budget.
  const sys = await within(st.system(hostname).catch((e: NodeJS.ErrnoException) => e), SYSTEM_DNS_MS, null);
  if (typeof sys === 'string') return sys;
  throw sys ?? Object.assign(new Error(`no answer for ${hostname}`), { code: 'ETIMEOUT' });
}

/**
 * One GET over https to a fresh name: resolved FIRST ({@link resolveFreshName}, its own timers),
 * so `timeoutMs` covers only the connection and the answer. TLS is still verified against the
 * hostname; only the address comes from the lookup.
 *
 * Every ask opens its OWN connection (`agent: false`). Node's shared https agent keeps sockets
 * alive, and asks 1 s apart never let one idle out: the long-running server reused the socket of
 * its first ask, opened while cloudflared was still connecting, for the whole 90 s budget and saw
 * the tunnel as dead while the same probe from a fresh process passed in 2.5 s (owner report
 * 2026-12-13; measured: one local port for every ask without it, a new one per ask with it).
 */
export async function getWithFreshDns(url: string, header: string, timeoutMs = 5000, st: FreshDnsStages = realStages): Promise<{ status: number; value: string | null }> {
  const u = new URL(url);
  const address = await resolveFreshName(u.hostname, st);
  return new Promise((resolveGet, reject) => {
    const lookup = (_h: string, opts: { all?: boolean } | ((...a: unknown[]) => void), cb?: (...a: unknown[]) => void): void => {
      const done = (typeof opts === 'function' ? opts : cb)!;
      if (typeof opts === 'object' && opts?.all) done(null, [{ address, family: 4 }]); else done(null, address, 4);
    };
    const req = https.request({
      host: u.hostname, servername: u.hostname, port: 443, path: u.pathname + u.search, method: 'GET',
      agent: false, lookup: lookup as never, timeout: timeoutMs, headers: { 'Cache-Control': 'no-store' },
    }, (res) => {
      res.resume();
      const raw = res.headers[header.toLowerCase()];
      resolveGet({ status: res.statusCode ?? 0, value: typeof raw === 'string' ? raw : null });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/** A quick tunnel's DNS record is published 4-8 s after cloudflared prints its URL (measured
 *  2026-10-16); the probe asks nobody before this. */
export const QUICK_DNS_GRACE_MS = 10_000;
/** Covers the grace plus one 60 s negative-cache miss, should the record still come late. */
export const QUICK_PROBE_BUDGET_MS = 85_000;

/**
 * The reachability probe: GET `<url>/api/health` until the phone listener's per-start value
 * comes back in {@link MAC_PROBE_HEADER} (retrying within `budgetMs`; a quick tunnel's first ask
 * waits {@link QUICK_DNS_GRACE_MS} so it never caches the name's absence). Proves the tunnel reaches THIS listener; the value is
 * public and never authenticates anything.
 */
export async function probeReachable(url: string, nonce: string, o: { header: string; budgetMs?: number; get?: typeof getWithFreshDns; stepMs?: number; firstAskAfterMs?: number; path?: string; signal?: AbortSignal; onMiss?: (last: ProbeMiss) => void }): Promise<boolean> {
  const get = o.get ?? getWithFreshDns;
  const until = Date.now() + (o.budgetMs ?? 30_000);
  const path = o.path ?? '/api/health';
  let asks = 0;
  let last = 'never asked';
  // Asking before the record is published caches the NXDOMAIN for the zone's negative TTL, even
  // at Cloudflare's authoritative edge (see resolveFreshName): wait first, ask once it exists.
  if (o.firstAskAfterMs) await abortableSleep(o.firstAskAfterMs, o.signal);
  while (Date.now() < until && !o.signal?.aborted) {
    asks += 1;
    try {
      const r = await get(`${url.replace(/\/+$/, '')}${path}`, o.header);
      if (r.value === nonce) return !o.signal?.aborted;
      last = `HTTP ${r.status}, ${r.value === null ? 'no probe header' : 'a different probe value'}`;
    } catch (e) {
      /* not resolvable yet */
      const x = e as NodeJS.ErrnoException;
      last = `error ${x?.code ?? x?.message ?? String(e)}`;
    }
    await abortableSleep(o.stepMs ?? 1000, o.signal);
  }
  o.onMiss?.({ asks, last });
  return false;
}

/** Why a probe gave up: how often it asked and its last answer (a log line, never shown raw). */
export interface ProbeMiss { asks: number; last: string }

/** The App host listener's probe path (C2, C4): answers the keeper's nonce on any live App host. */
export const APP_PROBE_PATH = '/__share/probe';
/** The Slack ingress's probe path (slack-uye-botlari C3 H2). */
export const SLACK_HOST_PROBE_PATH = '/slack/probe';

/** What a lease run's reachability probe asks: `url` + `path`, expecting `nonce` in `header`. */
export interface ProbeTarget { url: string; path: string; header: string; nonce: string }

/**
 * The probe target of a lease run (C2): the phone listener's `/api/health` on the base host while
 * the hands-free reason is held, else the App host listener's {@link APP_PROBE_PATH} on the first
 * App host. Null when neither can be asked (no host, or no nonce for it).
 */
export function leaseProbeTarget(o: {
  hosts: readonly string[];
  baseHostname: string;
  phone: { nonce: string; header: string } | null;
  apps: { nonce: string; header: string } | null;
  /** The Slack host (never probed as an App host): asked at {@link SLACK_HOST_PROBE_PATH} when nothing else can be. */
  slack?: { host: string; nonce: string; header: string } | null;
}): ProbeTarget | null {
  if (o.phone && o.hosts.includes(o.baseHostname)) return { url: `https://${o.baseHostname}`, path: '/api/health', header: o.phone.header, nonce: o.phone.nonce };
  const app = o.hosts.find((h) => h !== o.baseHostname && h !== o.slack?.host);
  if (o.apps && app) return { url: `https://${app}`, path: APP_PROBE_PATH, header: o.apps.header, nonce: o.apps.nonce };
  if (o.slack && o.hosts.includes(o.slack.host)) return { url: `https://${o.slack.host}`, path: SLACK_HOST_PROBE_PATH, header: o.slack.header, nonce: o.slack.nonce };
  return null;
}

/** setTimeout as a promise that ends early (resolves) when `signal` aborts. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((r) => {
    if (signal?.aborted) { r(); return; }
    const t = setTimeout(done, ms);
    function done(): void { clearTimeout(t); signal?.removeEventListener('abort', done); r(); }
    signal?.addEventListener('abort', done, { once: true });
  });
}

// ─── Watchdog ───────────────────────────────────────────────────────────────

/**
 * A `/bin/sh` loop that outlives a crashed server: every 2 s it checks the server pid; once that
 * is gone it SIGTERMs the tunnel pid — only if that pid is still OUR cloudflared (its command
 * names `binPath`), never a process that reused the number. Detached and unref'd.
 */
export function watchdogScript(serverPid: number, tunnelPid: number, binPath: string): string {
  if (!Number.isInteger(serverPid) || !Number.isInteger(tunnelPid) || serverPid <= 1 || tunnelPid <= 1) throw new Error('invalid pid');
  if (!/^\/[A-Za-z0-9._/ -]+$/.test(binPath)) throw new Error('invalid binary path');
  const quoted = `'${binPath.replace(/'/g, `'\\''`)}'`;
  return [
    `while /bin/kill -0 ${serverPid} 2>/dev/null; do /bin/sleep 2; done`,
    `case "$(/bin/ps -o command= -p ${tunnelPid} 2>/dev/null)" in ${quoted}*) /bin/kill -TERM ${tunnelPid} 2>/dev/null;; esac`,
  ].join('\n');
}

export function startWatchdog(serverPid: number, tunnelPid: number, binPath: string, spawnImpl: typeof spawn = spawn): ChildProcess {
  const child = spawnImpl('/bin/sh', ['-c', watchdogScript(serverPid, tunnelPid, binPath)], {
    stdio: 'ignore', detached: true, env: { PATH: '/usr/bin:/bin' },
  });
  child.unref();
  return child;
}

// ─── Supervisor ─────────────────────────────────────────────────────────────

export const MAX_RESTARTS = 5;
export const RESTART_WINDOW_MS = 10 * 60_000;

export interface SupervisorEvents {
  /** A (re)start produced this URL (a quick tunnel's changes on every restart). */
  onUrl: (url: string, restarted: boolean) => void;
  /** The tunnel stopped for good (restart budget spent, or a restart failed). */
  onGiveUp: (reason: string) => void;
}

/**
 * Keeps one tunnel running until {@link stop}: an unexpected exit restarts it, at most
 * {@link MAX_RESTARTS} times per {@link RESTART_WINDOW_MS}. It NEVER closes the tunnel on its
 * own for being idle (owner decision) — only `stop` (Return) does.
 */
export type SupervisorOptions = StartTunnelOptions & {
  serverPid: number;
  now?: () => number;
  startImpl?: typeof startTunnel;
  watchdogImpl?: typeof startWatchdog;
  /**
   * The credentials-refresh seam (lease mode): a reaped lease is replaced by a fresh one for the
   * same hostname (D2), at most once per {@link RESTART_WINDOW_MS}. Returns the new lease, or null
   * when none could be had.
   */
  refreshLease?: () => Promise<LeaseTunnelOptions | null>;
  /**
   * Asked before an error line ends a running tunnel: does its address still reach this Mac? While
   * it does, the tunnel stays. Absent = the line alone decides.
   */
  checkAddress?: () => Promise<AddressAnswer>;
  /** Tests: the check's bound and the later asks. */
  checkMs?: number;
  recheckMs?: readonly number[];
  log?: (line: string) => void;
};

export class TunnelSupervisor {
  private current: RunningTunnel | null = null;
  private watchdog: ChildProcess | null = null;
  private stopped = false;
  private restarts: number[] = [];
  /** The run's options; a re-lease swaps `lease` (every restart reuses the rest). */
  private opts: SupervisorOptions;
  private reaped = false;
  /** When the last re-lease was made; a second one soon after means the lease does not hold. */
  private releasedAt: number | null = null;
  private restarting = false;

  constructor(opts: SupervisorOptions, private readonly events: SupervisorEvents) { this.opts = { ...opts }; }

  /** The tunnel is up or a restart is in flight; false once stopped or gone for good. */
  get running(): boolean {
    if (this.stopped) return false;
    if (this.restarting) return true;
    const c = this.current?.child;
    return !!c && c.exitCode === null && c.signalCode === null;
  }

  get pid(): number | null { return this.current?.child.pid ?? null; }
  get watchdogPid(): number | null { return this.watchdog?.pid ?? null; }
  get url(): string | null { return this.current?.url ?? null; }

  async start(): Promise<RunningTunnel> {
    const run = await (this.opts.startImpl ?? startTunnel)(this.opts);
    this.attach(run);
    this.events.onUrl(run.url, false);
    return run;
  }

  private attach(run: RunningTunnel): void {
    this.current = run;
    if (run.child.pid) {
      try { this.watchdog?.kill('SIGTERM'); } catch { /* gone */ }
      this.watchdog = (this.opts.watchdogImpl ?? startWatchdog)(this.opts.serverPid, run.child.pid, this.opts.bin);
    }
    if (run.mode === 'lease') {
      // cloudflared keeps retrying a deleted tunnel instead of exiting: end it ourselves.
      const live = new Set(['0']); // the run resolved on its first connection, which is index 0
      const watcher = (): ((d: Buffer) => void) => {
        let rest = '';
        return (d) => {
          if (this.reaped || this.current !== run) return;
          const lines = (rest + d.toString('utf8')).split('\n');
          rest = lines.pop()!.slice(-4096);
          for (const l of lines) {
            noteConnection(live, l);
            if (!REAPED_TUNNEL_RE.test(l)) continue;
            const line = safeErrorLine(l);
            if (this.judging?.run === run) { this.judging.again = line; this.judging.wake?.(); }
            else void this.judge(run, line, live);
          }
        };
      };
      run.child.stdout?.on('data', watcher());
      run.child.stderr?.on('data', watcher());
    }
    run.child.once('exit', () => { if (!this.stopped && this.current === run) void this.restart(); });
  }

  /** The error line being judged; a new one meanwhile (`again`) is asked about at once. */
  private judging: { run: RunningTunnel; again: string | null; wake: (() => void) | null } | null = null;

  /** An error line said the tunnel is gone: its address decides, now and twice more while it answers. */
  private async judge(run: RunningTunnel, line: string, live: ReadonlySet<string>): Promise<void> {
    const mine = (): boolean => !this.stopped && !this.reaped && this.current === run && run.child.exitCode === null && run.child.signalCode === null;
    const waits = this.opts.recheckMs ?? REAPED_RECHECK_MS;
    const j: NonNullable<TunnelSupervisor['judging']> = { run, again: null, wake: null };
    this.judging = j;
    try {
      for (let i = 0; ;) {
        const a = await this.ask(live);
        if (!mine()) return;
        this.log(`${i ? 'asked again after' : 'error line'} "${line}"; the address: ${a.saw}; ${a.alive ? 'the connection is kept' : 'the connection is replaced'}`);
        if (!a.alive) {
          this.reaped = true;
          try { run.child.kill('SIGTERM'); } catch { /* gone */ }
          return;
        }
        if (j.again === null) {
          if (i >= waits.length) return;
          await new Promise<void>((r) => { const t = setTimeout(r, waits[i]); t.unref?.(); j.wake = () => { clearTimeout(t); r(); }; });
          j.wake = null;
          if (!mine()) return;
        }
        if (j.again !== null) { line = j.again; j.again = null; i = 0; } else i++;
      }
    } finally { if (this.judging === j) this.judging = null; }
  }

  /**
   * The address and the address service are asked together, both within the bound. Another server at
   * the address, or a lease the service no longer knows, is final. An address that answers keeps the
   * tunnel; one that is only silent (a busy Mac, a slow lookup) keeps it only while the lease stands
   * and one of cloudflared's own connections is up.
   */
  private async ask(live: ReadonlySet<string>): Promise<AddressAnswer> {
    const ms = this.opts.checkMs ?? REAPED_CHECK_MS;
    const bounded = <T>(p: Promise<T> | undefined, late: T): Promise<T> => (p ? within(p, ms, late) : Promise.resolve(late));
    const address = bounded(this.opts.checkAddress?.(), { alive: false, saw: 'no answer in time' } as AddressAnswer);
    const lease = bounded(this.opts.leaseStands?.(), 'unknown' as LeaseVerdict);
    const gone: AddressAnswer = { alive: false, saw: 'the address service no longer knows it' };
    const final = await Promise.race([
      address.then((a) => (a.other ? a : null)),
      lease.then((v) => (v === 'gone' ? gone : null)),
    ]);
    if (final) return final;
    const [a, v] = await Promise.all([address, lease]);
    if (a.other) return a;
    if (v === 'gone') return gone;
    if (!a.alive && v === 'stands' && live.size > 0) return { alive: true, saw: `${a.saw}, but the lease stands and ${live.size} connection(s) are up` };
    return a;
  }

  private log(line: string): void {
    (this.opts.log ?? console.warn)(`[tunnel] ${new Date().toISOString()} ${line}`);
  }

  /** Gone for good: nothing is left to watch, so the watchdog ends too. */
  private giveUp(reason: string): void {
    this.current = null;
    try { this.watchdog?.kill('SIGTERM'); } catch { /* gone */ }
    this.watchdog = null;
    this.events.onGiveUp(reason);
  }

  private mayRelease(now: number): boolean {
    return !!this.opts.refreshLease && (this.releasedAt === null || now - this.releasedAt >= RESTART_WINDOW_MS);
  }

  private async restart(): Promise<void> {
    this.restarting = true;
    try { await this.restartOnce(); } finally { this.restarting = false; }
  }

  private async restartOnce(): Promise<void> {
    const now = (this.opts.now ?? Date.now)();
    this.restarts = this.restarts.filter((t) => t > now - RESTART_WINDOW_MS);
    if (this.restarts.length >= MAX_RESTARTS) { this.giveUp('restart_budget'); return; }
    this.restarts.push(now);
    try {
      if (this.reaped) {
        this.reaped = false;
        if (!this.mayRelease(now)) { this.giveUp('lease_reaped'); return; }
        this.releasedAt = now;
        const lease = await this.opts.refreshLease!();
        if (this.stopped) return;
        if (!lease) { this.giveUp('lease_reaped'); return; }
        this.opts = { ...this.opts, lease };
      }
      const run = await (this.opts.startImpl ?? startTunnel)(this.opts);
      if (this.stopped) { try { run.child.kill('SIGTERM'); } catch { /* gone */ } return; }
      this.attach(run);
      this.events.onUrl(run.url, true);
    } catch (err) {
      // The restart itself found the tunnel gone: the one re-lease, then the same restart.
      if ((err as Error).message === 'lease_reaped' && this.mayRelease(now) && !this.stopped) {
        this.reaped = true;
        return this.restartOnce();
      }
      if (this.stopped) return;
      this.giveUp((err as Error).message);
    }
  }

  /** Return: the tunnel and its watchdog end; resolves once cloudflared exited (SIGKILL after 3 s). */
  async stop(): Promise<void> {
    this.stopped = true;
    const run = this.current;
    this.current = null;
    try { this.watchdog?.kill('SIGTERM'); } catch { /* gone */ }
    this.watchdog = null;
    if (!run) return;
    const child = run.child;
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((r) => {
      const kill = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 3000);
      child.once('exit', () => { clearTimeout(kill); r(); });
      try { child.kill('SIGTERM'); } catch { clearTimeout(kill); r(); }
    });
  }
}

// ─── Fixed address setup ────────────────────────────────────────────────────

export type CommandRunner = (file: string, args: string[], opts: { env: Record<string, string>; cwd: string; timeoutMs?: number; onLine?: (line: string) => void }) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export const defaultCommandRunner: CommandRunner = (file, args, opts) => new Promise((resolveRun, reject) => {
  assertMayExpose(); // login / create / route make real tunnels and DNS records
  const child = spawn(file, args, { env: opts.env, cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  const timer = opts.timeoutMs ? setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, opts.timeoutMs) : null;
  const lines = (d: Buffer, acc: 'o' | 'e') => {
    const s = d.toString('utf8');
    if (acc === 'o') stdout += s; else stderr += s;
    if (opts.onLine) for (const l of s.split('\n')) if (l.trim()) opts.onLine(l);
  };
  child.stdout.on('data', (d: Buffer) => lines(d, 'o'));
  child.stderr.on('data', (d: Buffer) => lines(d, 'e'));
  child.once('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
  child.once('close', (code) => { if (timer) clearTimeout(timer); resolveRun({ code, stdout, stderr }); });
});

export const FIXED_TUNNEL_NAME = 'dreamcontext-hf';

/** The hostname already has a DNS record: routing it to the tunnel would replace that record. */
export class HostnameInUseError extends Error {
  constructor(readonly hostname: string) { super(`${hostname} already has a DNS record`); }
}

/** Does the hostname already answer in public DNS (A, AAAA or CNAME)? Asked of public resolvers,
 *  so a stale local cache cannot hide a live site. A lookup that fails says "no record". */
export async function hostnameHasRecord(hostname: string): Promise<boolean> {
  const resolver = new dns.promises.Resolver({ timeout: 3000, tries: 2 });
  try { resolver.setServers(PUBLIC_RESOLVERS); } catch { /* keep defaults */ }
  const any = (p: Promise<unknown[]>) => p.then((r) => r.length > 0, () => false);
  const answers = await Promise.all([any(resolver.resolve4(hostname)), any(resolver.resolve6(hostname)), any(resolver.resolveCname(hostname))]);
  return answers.some(Boolean);
}

/**
 * Set up the fixed address (a locally-managed named tunnel): `login` (the owner's browser opens
 * the URL it prints), `create`, `route dns`, then the zone-wide cert is deleted. `login` runs with
 * HOME = a private dir inside the Mac dir, so it writes its cert THERE, never to the owner's
 * `~/.cloudflared`. The credentials JSON lands 0600 in the Mac dir; its contents are never read
 * back into any response or log. The hostname's DNS record is NEVER replaced unless
 * `overwriteDns` (the owner confirmed it): a name that already resolves is refused with
 * {@link HostnameInUseError} before the login, and Cloudflare's own "already exists" on
 * `route dns` maps to the same error.
 */
export async function setupFixedTunnel(o: { bin: string; macDir: string; hostname: string; overwriteDns?: boolean; hostnameInUse?: (hostname: string) => Promise<boolean>; run?: CommandRunner; onLoginUrl?: (url: string) => void; loginTimeoutMs?: number }): Promise<FixedTunnelRecord> {
  const hostname = o.hostname.trim().toLowerCase();
  if (!isValidHostname(hostname)) throw new Error('invalid hostname');
  if (!o.overwriteDns && await (o.hostnameInUse ?? hostnameHasRecord)(hostname)) throw new HostnameInUseError(hostname);
  const run = o.run ?? defaultCommandRunner;
  const loginHome = join(o.macDir, 'cf-login');
  rmSync(loginHome, { recursive: true, force: true });
  mkdirSync(loginHome, { recursive: true, mode: 0o700 });
  const cert = join(loginHome, '.cloudflared', 'cert.pem');
  const env = cloudflaredEnv(loginHome);
  try {
    const login = await run(o.bin, ['tunnel', 'login'], {
      env, cwd: o.macDir, timeoutMs: o.loginTimeoutMs ?? 10 * 60_000,
      onLine: (l) => { const m = /https:\/\/dash\.cloudflare\.com\/\S+/.exec(l); if (m) o.onLoginUrl?.(m[0]); },
    });
    if (login.code !== 0 || !existsSync(cert)) throw new Error('cloudflare login did not finish');
    const creds = fixedCredentialsPath(o.macDir);
    rmSync(creds, { force: true });
    const created = await run(o.bin, ['tunnel', '--origincert', cert, 'create', '--credentials-file', creds, FIXED_TUNNEL_NAME], { env, cwd: o.macDir, timeoutMs: 60_000 });
    const id = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(created.stdout + created.stderr)?.[1];
    if (created.code !== 0 || !id || !existsSync(creds)) throw new Error('could not create the tunnel');
    chmodSync(creds, 0o600);
    const routed = await run(o.bin, ['tunnel', '--origincert', cert, 'route', 'dns', ...(o.overwriteDns ? ['--overwrite-dns'] : []), FIXED_TUNNEL_NAME, hostname], { env, cwd: o.macDir, timeoutMs: 60_000 });
    if (routed.code !== 0 && /already exists/i.test(routed.stdout + routed.stderr)) {
      // The tunnel we just created must not outlive the refusal: the owner's confirmed retry
      // creates it again under the same name, which Cloudflare refuses while this one exists.
      await run(o.bin, ['tunnel', '--origincert', cert, 'delete', '-f', FIXED_TUNNEL_NAME], { env, cwd: o.macDir, timeoutMs: 60_000 }).catch(() => null);
      rmSync(creds, { force: true });
      throw new HostnameInUseError(hostname);
    }
    if (routed.code !== 0) throw new Error('could not route the hostname to the tunnel');
    const rec: FixedTunnelRecord = { hostname, tunnelId: id, name: FIXED_TUNNEL_NAME };
    writeFileSync(fixedRecordPath(o.macDir), JSON.stringify(rec), { mode: 0o600 });
    return rec;
  } finally {
    // The zone-wide cert can manage every tunnel on the account: it never outlives setup.
    rmSync(loginHome, { recursive: true, force: true });
  }
}

/** Forget the fixed address locally (the credentials JSON and our record). */
export function removeFixedTunnel(macDir: string): void {
  for (const p of [fixedRecordPath(macDir), fixedCredentialsPath(macDir), fixedConfigPath(macDir)]) {
    try { unlinkSync(p); } catch { /* absent */ }
  }
}

/** True when `pid`'s command line is one of our pinned cloudflared binaries. */
export function isOurCloudflared(command: string, home: string = homedir()): boolean {
  const prefix = resolve(binDir(home), 'cloudflared-');
  return command.trim().startsWith(prefix);
}
