/**
 * Connecting and deploying the edge copy (plan tahta-uyku-kopya D1, D10, D11, D21, D22, G3).
 *
 *   connectEdge     the owner's click in the share sheet (never the CLI, never an agent): the
 *                   guard first (D12: the deny entries in the user's and every vault's settings,
 *                   refused with `not_protected` while one cannot be written), then the token's
 *                   accounts (exactly one, D11), the workers.dev subdomain (reused, or `dc-<6>`),
 *                   the namespace titled `dreamcontext-share`, the Worker, and last the saved file.
 *   deployWorker    uploads the viewer assets and the Worker module. Never over a script of our
 *                   name without our marker tag (`foreign_worker`), never over a newer version
 *                   tag (D21). K, the cookie secret, is made at the first deploy and kept after
 *                   (`keep_bindings`); it never touches the Mac's disk.
 *   disconnectEdge  refused while a copy of this install is open in a live server (D5, D22);
 *                   otherwise deletes this install's records, copies and file indexes, then the
 *                   saved token. The Worker stays; with no record every link reads "kapandı".
 */
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions } from '../../version-check.js';
import { readDreamcontextVersionFromDisk } from '../../manifest.js';
import { listVaults } from '../../vaults.js';
import { ensureShareEdgeDeny, type ShareEdgeProtection } from '../../claude-settings.js';
import { CfApi, CfError, type AssetFile } from './cloudflare-api.js';
import {
  ASSET_HEADERS_FILE, CF_TOKEN_RE, EDGE_ASSETS_BINDING, EDGE_COMPAT_DATE, EDGE_KV_BINDING, EDGE_MARKER_TAG, EDGE_NAMESPACE_TITLE,
  EDGE_SCRIPT_NAME, EDGE_SECRET_BINDING, EDGE_VERSION_TAG_PREFIX, RUN_WORKER_FIRST, type EdgeError, type KeyMeta,
} from './contract.js';
import { deleteCredentials, installId, readCredentials, writeCredentials, type EdgeCredentials } from './credentials.js';

export class EdgeConnectError extends Error {
  constructor(readonly code: EdgeError | 'open_copies', readonly unprotected: string[] = []) {
    super(`edge: ${code}`);
    this.name = 'EdgeConnectError';
  }
}

/** A CfError (or anything) as the owner-facing code; never a message that could hold a body. */
export function edgeErrorOf(e: unknown): EdgeError {
  if (e instanceof EdgeConnectError && e.code !== 'open_copies') return e.code;
  if (e instanceof CfError) {
    if (e.code === 'token_scope' || e.code === 'edge_exhausted' || e.code === 'cloudflare_unreachable') return e.code;
    if (e.code === 'not_found') return 'token_scope';
  }
  return 'cloudflare_unreachable';
}

// ─── what is deployed ───────────────────────────────────────────────────────

const here = dirname(fileURLToPath(import.meta.url));

/** The built Worker module (scripts/build-edge-copy.mjs): beside the CLI bundle, or the checkout's dist. */
export function workerModulePath(): string | null {
  for (const c of [join(here, 'edge-copy', 'worker.mjs'), resolve(here, '..', '..', '..', '..', 'dist', 'edge-copy', 'worker.mjs')]) {
    if (existsSync(c)) return c;
  }
  return null;
}

const ASSET_TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.wasm': 'application/wasm',
};

/**
 * The viewer's static assets: `share.html`, every file its build manifest entry loads, and
 * Excalidraw's fonts. The same closure the live share serves (board-kind.ts viewerAssets).
 */
export async function collectViewerFiles(): Promise<AssetFile[]> {
  const { shareViewerDir, viewerAssets } = await import('../../../server/shares/board-kind.js');
  const dir = shareViewerDir();
  if (!dir) throw new EdgeConnectError('cloudflare_unreachable');
  const files: AssetFile[] = [];
  const add = (rel: string): void => {
    const abs = join(dir, ...rel.split('/'));
    const st = lstatSync(abs);
    if (st.isSymbolicLink() || !st.isFile()) return;
    const type = ASSET_TYPES[extname(rel).toLowerCase()];
    if (!type) return;
    files.push({ path: `/${rel}`, bytes: readFileSync(abs), type });
  };
  add('share.html');
  for (const rel of viewerAssets(dir)) add(rel);
  const walk = (rel: string): void => {
    const abs = join(dir, ...rel.split('/'));
    let names: string[] = [];
    try { names = readdirSync(abs); } catch { return; }
    for (const n of names) {
      if (n.startsWith('.')) continue;
      const r = `${rel}/${n}`;
      const st = lstatSync(join(abs, n));
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(r); else add(r);
    }
  };
  walk('excalidraw-assets');
  return files;
}

export interface DeployDeps {
  api: (token: string) => CfApi;
  version: string;
  workerModule: () => string;
  viewerFiles: () => Promise<AssetFile[]>;
  randomLabel: () => string;
  now: () => number;
}

function defaultDeps(): DeployDeps {
  return {
    api: (token) => new CfApi(token),
    version: readDreamcontextVersionFromDisk(),
    workerModule: () => {
      const p = workerModulePath();
      if (!p) throw new EdgeConnectError('cloudflare_unreachable');
      return readFileSync(p, 'utf8');
    },
    viewerFiles: collectViewerFiles,
    randomLabel: () => `dc-${base32(randomBytes(4)).slice(0, 6)}`,
    now: () => Date.now(),
  };
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function base32(b: Uint8Array): string {
  let bits = 0; let value = 0; let out = '';
  for (const x of b) {
    value = (value << 8) | x; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** The deployed version from a script's tags (`dcv-<semver>`), or null. */
export function deployedVersion(tags: readonly string[]): string | null {
  const t = tags.find((x) => x.startsWith(EDGE_VERSION_TAG_PREFIX));
  return t ? t.slice(EDGE_VERSION_TAG_PREFIX.length) : null;
}

export type DeployOutcome = 'deployed' | 'current' | 'newer';

/**
 * Deploys the Worker when it is missing or older than this version. A script of our name
 * without our marker is someone else's and is never touched (`foreign_worker`).
 */
export async function deployWorker(api: CfApi, accountId: string, namespaceId: string, deps: Pick<DeployDeps, 'version' | 'workerModule' | 'viewerFiles'>): Promise<DeployOutcome> {
  const tags = await api.scriptTags(accountId, EDGE_SCRIPT_NAME);
  const first = tags === null;
  if (!first && !tags.includes(EDGE_MARKER_TAG)) throw new EdgeConnectError('foreign_worker');
  if (!first) {
    const deployed = deployedVersion(tags);
    if (deployed) {
      const cmp = compareVersions(deployed, deps.version);
      if (cmp > 0) return 'newer';
      if (cmp === 0) return 'current';
    }
  }
  const jwt = await api.uploadAssets(accountId, EDGE_SCRIPT_NAME, await deps.viewerFiles());
  const bindings: Array<Record<string, unknown>> = [
    { type: 'kv_namespace', name: EDGE_KV_BINDING, namespace_id: namespaceId },
    { type: 'assets', name: EDGE_ASSETS_BINDING },
    { type: 'plain_text', name: 'VERSION', text: deps.version },
  ];
  // K is made here once and never leaves this call: later deploys keep it (keep_bindings).
  if (first) bindings.push({ type: 'secret_text', name: EDGE_SECRET_BINDING, text: randomBytes(32).toString('hex') });
  await api.putScript(accountId, EDGE_SCRIPT_NAME, {
    moduleName: 'worker.mjs',
    module: deps.workerModule(),
    metadata: {
      main_module: 'worker.mjs',
      compatibility_date: EDGE_COMPAT_DATE,
      bindings,
      ...(first ? {} : { keep_bindings: ['secret_text'] }),
      assets: { jwt, config: { run_worker_first: RUN_WORKER_FIRST, html_handling: 'none', not_found_handling: 'none', _headers: ASSET_HEADERS_FILE } },
      tags: [EDGE_MARKER_TAG, `${EDGE_VERSION_TAG_PREFIX}${deps.version}`],
      observability: { enabled: false },
      logpush: false,
    },
  });
  await api.enableWorkersDev(accountId, EDGE_SCRIPT_NAME);
  return 'deployed';
}

export interface ConnectOptions {
  home?: string;
  deps?: Partial<DeployDeps>;
  /** D12: the settings guard, written before anything else. */
  guard?: () => ShareEdgeProtection;
}

/** The owner's connect (D10). Throws {@link EdgeConnectError} or {@link CfError}; never saves half. */
export async function connectEdge(token: string, opts: ConnectOptions = {}): Promise<EdgeCredentials> {
  const home = opts.home ?? homedir();
  const deps = { ...defaultDeps(), ...opts.deps };
  if (typeof token !== 'string' || !CF_TOKEN_RE.test(token)) throw new EdgeConnectError('token_format');
  const guard = (opts.guard ?? (() => ensureShareEdgeDeny(listVaults(home), home)))();
  if (!guard.protected) throw new EdgeConnectError('not_protected', guard.unprotected);
  const api = deps.api(token);
  const accounts = await api.accounts();
  if (accounts.length === 0) throw new EdgeConnectError('token_scope');
  if (accounts.length > 1) throw new EdgeConnectError('token_multi_account');
  const account = accounts[0];
  const subdomain = (await api.subdomain(account.id)) ?? (await api.createSubdomain(account.id, deps.randomLabel()));
  const ns = (await api.namespaces(account.id)).find((n) => n.title === EDGE_NAMESPACE_TITLE)?.id
    ?? (await api.createNamespace(account.id, EDGE_NAMESPACE_TITLE));
  await deployWorker(api, account.id, ns, deps);
  installId(home);
  const creds: EdgeCredentials = { v: 1, token, accountId: account.id, accountName: account.name, subdomain, namespaceId: ns, connectedAt: deps.now() };
  writeCredentials(creds, home);
  return creds;
}

/** D21: at a share's first open after an update, redeploy only forward. */
export async function ensureWorkerCurrent(creds: EdgeCredentials, deps: Partial<DeployDeps> = {}): Promise<DeployOutcome> {
  const d = { ...defaultDeps(), ...deps };
  return deployWorker(d.api(creds.token), creds.accountId, creds.namespaceId, d);
}

/** D5: a key is an orphan of this install when its pid is not alive here. */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * D22. Refused (`open_copies`) while a record of this install names a live server. `i:` keys are
 * content-addressed and may serve another Mac's copy: they are left to their 30-day TTL.
 */
export async function disconnectEdge(opts: { home?: string; deps?: Partial<DeployDeps>; alive?: (pid: number) => boolean } = {}): Promise<void> {
  const home = opts.home ?? homedir();
  const creds = readCredentials(home);
  if (!creds) return;
  const d = { ...defaultDeps(), ...opts.deps };
  const alive = opts.alive ?? pidAlive;
  const inst = installId(home);
  const api = d.api(creds.token);
  const mine = (m: KeyMeta | undefined): boolean => !!m && m.inst === inst;
  const records = await api.kvList(creds.accountId, creds.namespaceId, 't:');
  if (records.some((k) => mine(k.metadata) && alive((k.metadata as KeyMeta).pid))) throw new EdgeConnectError('open_copies');
  const keys: string[] = [];
  for (const prefix of ['t:', 's:', 'f:']) {
    const list = prefix === 't:' ? records : await api.kvList(creds.accountId, creds.namespaceId, prefix);
    for (const k of list) if (mine(k.metadata)) keys.push(k.name);
  }
  // Records first: with the record gone a link is closed, whatever happens to the rest.
  keys.sort((a, b) => Number(b.startsWith('t:')) - Number(a.startsWith('t:')));
  await api.kvBulkDelete(creds.accountId, creds.namespaceId, keys);
  deleteCredentials(home);
}
