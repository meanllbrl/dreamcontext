/**
 * Connect, deploy and disconnect against a fake Cloudflare (plan tahta-uyku-kopya D1, D10, D11,
 * D21, D22, G1, G3; criterion 2): one account, two accounts, a missing permission, a foreign
 * script, a newer deployed tag, the guard first, and the token in no error, file or call but the
 * Authorization header.
 */
import { mkdtempSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CfApi, CfError } from '../../src/lib/shares/edge/cloudflare-api.js';
import { EDGE_MARKER_TAG, EDGE_SCRIPT_NAME } from '../../src/lib/shares/edge/contract.js';
import { readCredentials } from '../../src/lib/shares/edge/credentials.js';
import { connectEdge, deployedVersion, disconnectEdge, EdgeConnectError, edgeErrorOf, ensureWorkerCurrent, type DeployDeps } from '../../src/lib/shares/edge/deploy.js';
import { fakeCloudflare, type FakeCloudflareOpts } from '../helpers/fake-cloudflare.js';

let home: string;
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-edge-deploy-'))); });

const PROTECTED = () => ({ protected: true, unprotected: [] as string[] });

function setup(o: FakeCloudflareOpts = {}, version = '0.42.0') {
  const cf = fakeCloudflare(o);
  const deps: Partial<DeployDeps> = {
    api: (t) => new CfApi(t, { base: 'https://api.cloudflare.com/client/v4', fetchImpl: cf.fetch }),
    version,
    workerModule: () => 'export default { fetch() { return new Response("x") } }',
    viewerFiles: async () => [
      { path: '/share.html', bytes: new TextEncoder().encode('<!doctype html><title>v</title>'), type: 'text/html' },
      { path: '/assets/share-1.js', bytes: new TextEncoder().encode('console.log(1)'), type: 'text/javascript' },
    ],
    randomLabel: () => 'dc-abc234',
    now: () => 1_700_000_000_000,
  };
  return { cf, deps };
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try { await p; return 'ok'; } catch (e) { return e instanceof EdgeConnectError ? e.code : e instanceof CfError ? e.code : String(e); }
}

describe('connect (D10, D11)', () => {
  it('a valid single-account token ends connected: account, subdomain, namespace, our Worker with its tags', async () => {
    const { cf, deps } = setup();
    const c = await connectEdge(cf.token, { home, deps, guard: PROTECTED });
    expect(c.accountName).toBe('Mehmet test');
    expect(c.subdomain).toBe('mehmet');
    expect(cf.state.namespaces).toEqual([{ id: 'ns1', title: 'dreamcontext-share' }]);
    const script = cf.state.scripts.get(EDGE_SCRIPT_NAME)!;
    expect(script.tags).toEqual([EDGE_MARKER_TAG, 'dcv-0.42.0']);
    expect(script.secrets.K).toMatch(/^[0-9a-f]{64}$/);
    expect((script.metadata.observability as { enabled: boolean }).enabled).toBe(false);
    expect(cf.state.workersDev.has(EDGE_SCRIPT_NAME)).toBe(true);
    expect(readCredentials(home)?.namespaceId).toBe('ns1');
    // 0600 file in a 0700 folder (Windows has no POSIX mode bits).
    if (process.platform !== 'win32') {
      expect(statSync(join(home, '.dreamcontext', 'share-edge')).mode & 0o777).toBe(0o700);
      expect(statSync(join(home, '.dreamcontext', 'share-edge', 'credentials.json')).mode & 0o777).toBe(0o600);
    }
  });

  it('an account without a workers.dev subdomain gets dc-<6>, which names nothing', async () => {
    const { cf, deps } = setup({ subdomain: null });
    const c = await connectEdge(cf.token, { home, deps, guard: PROTECTED });
    expect(c.subdomain).toBe('dc-abc234');
  });

  it('two accounts: token_multi_account; none: token_scope; nothing saved', async () => {
    const two = setup({ accounts: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] });
    expect(await codeOf(connectEdge(two.cf.token, { home, deps: two.deps, guard: PROTECTED }))).toBe('token_multi_account');
    const none = setup({ accounts: [] });
    expect(await codeOf(connectEdge(none.cf.token, { home, deps: none.deps, guard: PROTECTED }))).toBe('token_scope');
    expect(readCredentials(home)).toBeNull();
  });

  it('a missing permission group gives token_scope', async () => {
    for (const missing of ['kv', 'workers', 'subdomain'] as const) {
      const { cf, deps } = setup({ missing: [missing] });
      expect(await codeOf(connectEdge(cf.token, { home, deps, guard: PROTECTED })), missing).toBe('token_scope');
    }
    expect(readCredentials(home)).toBeNull();
  });

  it('a malformed token is refused before any call', async () => {
    const { cf, deps } = setup();
    expect(await codeOf(connectEdge('short', { home, deps, guard: PROTECTED }))).toBe('token_format');
    expect(await codeOf(connectEdge('has spaces in it 0123456789', { home, deps, guard: PROTECTED }))).toBe('token_format');
    expect(cf.state.calls).toHaveLength(0);
  });

  it('the guard comes first: not_protected names the vault and no call goes out', async () => {
    const { cf, deps } = setup();
    let err: unknown;
    try { await connectEdge(cf.token, { home, deps, guard: () => ({ protected: false, unprotected: ['proj-b'] }) }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(EdgeConnectError);
    expect((err as EdgeConnectError).code).toBe('not_protected');
    expect((err as EdgeConnectError).unprotected).toEqual(['proj-b']);
    expect(cf.state.calls).toHaveLength(0);
  });

  it('Cloudflare unreachable and 1027 map to their codes', async () => {
    const down = setup({ down: 'network' });
    expect(await codeOf(connectEdge(down.cf.token, { home, deps: down.deps, guard: PROTECTED }))).toBe('cloudflare_unreachable');
    const spent = setup({ down: 1027 });
    expect(await codeOf(connectEdge(spent.cf.token, { home, deps: spent.deps, guard: PROTECTED }))).toBe('edge_exhausted');
  });

  it('the token is in no error message and no call but the Authorization header', async () => {
    const { cf, deps } = setup({ missing: ['kv'] });
    let err: unknown;
    try { await connectEdge(cf.token, { home, deps, guard: PROTECTED }); } catch (e) { err = e; }
    expect(String((err as Error).message)).not.toContain(cf.token);
    expect(JSON.stringify(err)).not.toContain(cf.token);
    for (const c of cf.state.calls) expect(c.path).not.toContain(cf.token);
    expect(edgeErrorOf(err)).toBe('token_scope');
  });
});

describe('deploy (G3, D21)', () => {
  it('never overwrites a foreign script of our name', async () => {
    const { cf, deps } = setup({ scripts: { [EDGE_SCRIPT_NAME]: { tags: ['someone-else'], module: 'theirs' } } });
    expect(await codeOf(connectEdge(cf.token, { home, deps, guard: PROTECTED }))).toBe('foreign_worker');
    expect(cf.state.scripts.get(EDGE_SCRIPT_NAME)!.module).toBe('theirs');
    expect(readCredentials(home)).toBeNull();
  });

  it('never replaces a newer deployed version, and redeploys an older one keeping K', async () => {
    const { cf, deps } = setup({}, '0.42.0');
    await connectEdge(cf.token, { home, deps, guard: PROTECTED });
    const k = cf.state.scripts.get(EDGE_SCRIPT_NAME)!.secrets.K;
    const creds = readCredentials(home)!;
    expect(await ensureWorkerCurrent(creds, { ...deps, version: '0.41.9' })).toBe('newer');
    expect(cf.state.scripts.get(EDGE_SCRIPT_NAME)!.tags).toContain('dcv-0.42.0');
    expect(await ensureWorkerCurrent(creds, { ...deps, version: '0.42.0' })).toBe('current');
    expect(await ensureWorkerCurrent(creds, { ...deps, version: '0.43.0' })).toBe('deployed');
    const after = cf.state.scripts.get(EDGE_SCRIPT_NAME)!;
    expect(after.tags).toContain('dcv-0.43.0');
    expect(after.metadata.keep_bindings).toEqual(['secret_text']);
    expect(after.secrets.K).toBe(k);
    expect(deployedVersion(['x', 'dcv-1.2.3'])).toBe('1.2.3');
  });
});

describe('disconnect (D22)', () => {
  it('is refused while a record of this install names a live server; otherwise deletes its keys and the token', async () => {
    const { cf, deps } = setup();
    const c = await connectEdge(cf.token, { home, deps, guard: PROTECTED });
    const inst = JSON.parse(readFileSync(join(home, '.dreamcontext', 'share-edge', 'install.json'), 'utf8')).inst as string;
    const kv = cf.kvOf(c.namespaceId);
    const meta = { inst, pid: 4242, boot: 'b1' };
    kv.set('t:'.padEnd(66, 'a'), { value: new TextEncoder().encode('{}'), metadata: meta });
    kv.set('s:'.padEnd(34, 'c'), { value: new TextEncoder().encode('{}'), metadata: meta });
    kv.set('i:'.padEnd(66, 'd'), { value: new Uint8Array([1]), metadata: meta });
    kv.set('t:'.padEnd(66, 'e'), { value: new TextEncoder().encode('{}'), metadata: { inst: 'other', pid: 1, boot: 'x' } });
    expect(await codeOf(disconnectEdge({ home, deps, alive: (pid) => pid === 4242 }))).toBe('open_copies');
    expect(readCredentials(home)).not.toBeNull();
    await disconnectEdge({ home, deps, alive: () => false });
    expect([...kv.keys()].sort()).toEqual(['i:'.padEnd(66, 'd'), 't:'.padEnd(66, 'e')]);
    expect(readCredentials(home)).toBeNull();
  });
});
