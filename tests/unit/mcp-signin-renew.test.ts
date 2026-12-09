/**
 * An MCP OAuth (re)connect reaches the account the project's sessions run on (task
 * mcp-hesap-yeniden-baglan; owner's field report 2026-12-09, his item 5).
 *
 * Two fake accounts and one project on a fake HOME, an in-memory credential store standing in
 * for the keychain (the real one is never reached), and a fake MCP server that accepts only the
 * newest token. Token values are fixtures and are asserted ABSENT from every report and log.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  credentialService, isSplitBlob, rawEntries, setCredentialStoreForTests, withEntry,
  type CredentialStore, type SignInTarget,
} from '../../src/lib/mcp-signin-store.js';
import {
  registerMcpSession, renewMcpSignIn, renewalLine, resetMcpSessionsForTests, sessionAccountEnv, signInTargets, tokenStatusOverlay,
} from '../../src/lib/mcp-renew.js';
import { probeMcpToken, type FetchFn } from '../../src/lib/mcp-token-probe.js';
import type { McpLiveServer } from '../../src/lib/mcp-wire.js';
import { _resetCardsForTests, listCards, noteAssistantCards, setCardsHomeForTests } from '../../src/lib/cards/records.js';
import { _resetRunsForTests, configureRuns, runCardEnv, startRun, type RunPty, type SpawnRequest } from '../../src/server/runs/registry.js';

const NEW = 'fixture-new-access-token-0001';
const OLD = 'fixture-old-access-token-0002';
const KEY = 'posthog|b66af36bf9e35c01';
const URL_ = 'https://mcp.posthog.com/mcp';

const entry = (token: string, expiresAt: number) => JSON.stringify({
  serverName: 'posthog', serverUrl: URL_, accessToken: token, refreshToken: `${token}-r`, expiresAt, clientId: 'cid', scope: 'read',
});
/** A blob the way the CLI writes it, with other sections around the MCP one. */
const blob = (mcp: string | null, extra = '') =>
  `{"claudeAiOauth":{"accessToken":"sk-ant-fixture","expiresAt":1},${mcp === null ? '' : `"mcpOAuth":{"other|0000000000000000":{"accessToken":"keep-me"},${JSON.stringify(KEY)}:${mcp}},`}"organizationUuid":"org"${extra}}`;

let home: string;
let items: Map<string, string>;
let reads: string[];
const store: CredentialStore = {
  async read(t) { reads.push(credentialService(t.configDir)); return { ok: true, text: items.get(credentialService(t.configDir)) ?? null }; },
  async write(t, text) { items.set(credentialService(t.configDir), text); return true; },
};
/** The fake server: only the newest sign-in is good (a new grant revoked the old one). */
const probe = vi.fn(async (_url: string, token: string) => (token === NEW ? { status: 'connected' as const, toolCount: 7 } : { status: 'needs-auth' as const }));

function writeRegister(ids: string[]): void {
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'claude-accounts.json'), JSON.stringify({
    accounts: ids.map((id, i) => ({
      id, accountUuid: `u-${id}`, email: `${id}@example.com`, organizationUuid: 'o', organizationName: 'O', tier: 'max',
      configDir: join(home, '.dreamcontext', 'claude-accounts', id), preferred: i === 0,
    })),
  }));
}
const dirOf = (id: string) => resolve(join(home, '.dreamcontext', 'claude-accounts', id));
const serviceOf = (id: string) => credentialService(dirOf(id));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mcp-renew-'));
  items = new Map();
  reads = [];
  probe.mockClear();
  resetMcpSessionsForTests();
  setCredentialStoreForTests(store);
  // "acme-studio" signed in again just now; "project" (the project's sessions' account) holds the old one.
  writeRegister(['acme-studio', 'project']);
  items.set(serviceOf('acme-studio'), blob(entry(NEW, 2_000)));
  items.set(serviceOf('project'), blob(entry(OLD, 9_000)));
});
afterEach(() => {
  setCredentialStoreForTests(null);
  resetMcpSessionsForTests();
  rmSync(home, { recursive: true, force: true });
});

describe('the CLI\'s store naming', () => {
  it('names an account\'s keychain item after sha256(CLAUDE_CONFIG_DIR)[:8], account #0 without a suffix', () => {
    const dir = '/Users/kerem/.dreamcontext/claude-accounts/kerem-example-com';
    expect(credentialService(dir)).toBe(`Claude Code-credentials-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`);
    expect(credentialService(null)).toBe('Claude Code-credentials');
  });

  it('targets every registered account by the dir its spawns use', () => {
    expect(signInTargets(home)).toEqual([{ accountId: 'acme-studio', configDir: dirOf('acme-studio') }, { accountId: 'project', configDir: dirOf('project') }]);
  });
});

describe('the surgical write', () => {
  it('changes only mcpOAuth[key]: every other byte of the blob is kept', () => {
    const before = blob(entry(OLD, 9_000));
    const raw = entry(NEW, 2_000);
    const after = withEntry(before, 'mcpOAuth', KEY, raw)!;
    expect(after).toBe(before.replace(entry(OLD, 9_000), raw));
    expect(rawEntries(after, 'mcpOAuth', 'posthog').get(KEY)).toBe(raw);
    expect(rawEntries(after, 'mcpOAuth', 'other').get('other|0000000000000000')).toBe('{"accessToken":"keep-me"}');
  });

  it('adds the section or the key when missing, and refuses a blob that is not an object', () => {
    const none = blob(null);
    const added = withEntry(none, 'mcpOAuth', KEY, '{"a":1}')!;
    expect(JSON.parse(added)).toEqual({ ...JSON.parse(none), mcpOAuth: { [KEY]: { a: 1 } } });
    expect(added.startsWith(none.slice(0, -1))).toBe(true);
    expect(withEntry('[1,2]', 'mcpOAuth', KEY, '{}')).toBeNull();
    expect(withEntry('{"mcpOAuth":"x"}', 'mcpOAuth', KEY, '{}')).toBeNull();
    expect(withEntry('{"a":1} trailing', 'mcpOAuth', KEY, '{}')).toBeNull();
  });

  it('knows a split (overflow) blob, which it never writes', () => {
    expect(isSplitBlob('{"keychainOverflow":{"slot":"a"}}')).toBe(true);
    expect(isSplitBlob(blob(entry(OLD, 1)))).toBe(false);
  });
});

describe('a reconnect on one account (owner item 1 and 5)', () => {
  it('writes the new sign-in to the project\'s account too, and the live check there passes', async () => {
    const before = items.get(serviceOf('project'))!;
    const report = await renewMcpSignIn({ name: 'posthog', from: 'acme-studio', home, probe });
    expect(report).toMatchObject({ verdict: 'valid', source: 'acme-studio', wrote: ['project'], current: [], skipped: [] });
    const after = items.get(serviceOf('project'))!;
    expect(after).toBe(before.replace(entry(OLD, 9_000), entry(NEW, 2_000)));

    const row: McpLiveServer = { name: 'posthog', status: 'connected', home: 'computer', transport: 'http' };
    const checked = await tokenStatusOverlay([row], { accountId: 'project', configDir: dirOf('project') }, () => URL_, { home, probe });
    expect(checked).toEqual([{ ...row, status: 'connected', toolCount: 7 }]);
    expect(probe).toHaveBeenLastCalledWith(URL_, NEW);
  });

  it('spreads the newest ACCEPTED sign-in even from an account that was not the one clicked', async () => {
    // The click ran on "project" but its CLI kept the old (revoked) token: the server says so.
    const report = await renewMcpSignIn({ name: 'posthog', from: 'project', home, probe });
    expect(report).toMatchObject({ verdict: 'valid', source: 'acme-studio', wrote: ['project'], refused: [] });
  });

  it('reads already-current, signed-out and split accounts apart, and writes none of them', async () => {
    writeRegister(['acme-studio', 'project', 'same', 'out', 'split']);
    items.set(serviceOf('same'), blob(entry(NEW, 2_000)));
    items.set(serviceOf('split'), blob(entry(OLD, 1), ',"keychainOverflow":{"slot":"a"}'));
    const splitBefore = items.get(serviceOf('split'));
    const report = await renewMcpSignIn({ name: 'posthog', from: 'acme-studio', home, probe });
    expect(report.wrote).toEqual(['project']);
    expect(report.current).toEqual(['same']);
    expect(report.skipped).toEqual([{ accountId: 'out', reason: 'signed-out' }, { accountId: 'split', reason: 'split-store' }]);
    expect(items.get(serviceOf('split'))).toBe(splitBefore);
    expect(items.has(serviceOf('out'))).toBe(false);
  });

  it('a sign-in the server refuses everywhere is reported refused and written nowhere', async () => {
    items.set(serviceOf('acme-studio'), blob(entry(OLD, 2_000)));
    const snapshot = new Map(items);
    const report = await renewMcpSignIn({ name: 'posthog', from: 'acme-studio', home, probe });
    expect(report.verdict).toBe('rejected');
    expect(report.refused.sort()).toEqual(['acme-studio', 'project']);
    expect(items).toEqual(snapshot);
  });

  it('a fresh sign-in the probe cannot reach is still spread (unverified), never a stale one', async () => {
    const unreachable = vi.fn(async () => null);
    const report = await renewMcpSignIn({ name: 'posthog', from: 'acme-studio', home, probe: unreachable });
    expect(report).toMatchObject({ verdict: 'unverified', source: 'acme-studio', wrote: ['project'] });
    const none = await renewMcpSignIn({ name: 'posthog', home, probe: unreachable });
    expect(none).toMatchObject({ verdict: 'unreachable', wrote: [] });
  });

  it('never puts a token in a report, a line or a log', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const report = await renewMcpSignIn({ name: 'posthog', from: 'acme-studio', home, probe });
    const text = JSON.stringify(report) + renewalLine('posthog', report) + JSON.stringify([...log.mock.calls, ...warn.mock.calls]);
    for (const secret of [NEW, OLD, `${NEW}-r`, 'sk-ant-fixture']) expect(text).not.toContain(secret);
    log.mockRestore();
    warn.mockRestore();
  });
});

describe('running sessions (owner item 3)', () => {
  it('restarts every session on a changed account that loaded the server, except the one that signed in', async () => {
    const renewed: string[] = [];
    const add = (id: string, accountId: string, carries: boolean) => registerMcpSession({
      id, accountId, configDir: dirOf(accountId), env: { CLAUDE_CONFIG_DIR: dirOf(accountId) },
      carries: (n) => carries && n === 'posthog', renewed: () => { renewed.push(id); },
    });
    add('super-on-project', 'project', true);
    add('child-on-project', 'project', true);
    add('no-posthog', 'project', false);
    add('signer', 'acme-studio', true);
    add('other-on-acme-studio', 'acme-studio', true);
    const report = await renewMcpSignIn({ name: 'posthog', from: 'acme-studio', except: 'signer', home, probe });
    expect(renewed.sort()).toEqual(['child-on-project', 'other-on-acme-studio', 'super-on-project']);
    expect(report.restarted.sort()).toEqual(renewed);
  });

  it('writes the accounts of running sessions first', async () => {
    writeRegister(['a1', 'a2', 'project']);
    items.set(serviceOf('a1'), blob(entry(NEW, 2_000)));
    items.set(serviceOf('a2'), blob(entry(OLD, 1)));
    registerMcpSession({ id: 's', accountId: 'project', configDir: dirOf('project'), env: {}, carries: () => true, renewed: () => {} });
    const report = await renewMcpSignIn({ name: 'posthog', from: 'a1', home, probe });
    expect(reads[0]).toBe(serviceOf('project'));
    expect(report.wrote).toEqual(['project', 'a2']);
  });
});

describe('the live probe (owner item 2)', () => {
  const res = (status: number, body: string, headers: Record<string, string> = {}) => ({
    status, ok: status >= 200 && status < 300, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => body,
  });

  it('a 401 is needs-auth, whatever the token\'s expiry says', async () => {
    const f: FetchFn = async () => res(401, 'unauthorized');
    expect(await probeMcpToken(URL_, OLD, { fetchImpl: f })).toEqual({ status: 'needs-auth' });
  });

  it('initialize + tools/list over SSE is connected, and PostHog\'s token tool decides a lazy server', async () => {
    const calls: Array<{ method: string; auth: string; session?: string }> = [];
    const make = (toolText: string | null): FetchFn => async (_u, init) => {
      const msg = JSON.parse(init.body!) as { id?: number; method: string };
      calls.push({ method: msg.method, auth: init.headers.authorization, session: init.headers['mcp-session-id'] });
      if (msg.method === 'initialize') return res(200, `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } })}\n\n`, { 'mcp-session-id': 'S1' });
      if (msg.method === 'tools/list') return res(200, JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'projects-get' }, { name: 'x' }] } }));
      if (msg.method === 'tools/call') return res(200, JSON.stringify({ jsonrpc: '2.0', id: 3, result: toolText ? { isError: true, content: [{ type: 'text', text: toolText }] } : { content: [] } }));
      return res(202, '');
    };
    expect(await probeMcpToken(URL_, NEW, { fetchImpl: make(null) })).toEqual({ status: 'connected', toolCount: 2 });
    expect(calls.map((c) => c.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
    expect(calls[2].session).toBe('S1');
    expect(calls[0].auth).toBe(`Bearer ${NEW}`);
    expect(await probeMcpToken(URL_, OLD, { fetchImpl: make('Invalid access token') })).toEqual({ status: 'needs-auth' });
  });

  it('sends a token only over https or to this machine', async () => {
    const f = vi.fn<FetchFn>();
    expect(await probeMcpToken('http://evil.example/mcp', NEW, { fetchImpl: f })).toBeNull();
    expect(await probeMcpToken('https://user:pw@x.example/mcp', NEW, { fetchImpl: f })).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it('keeps the CLI\'s status for a server the account holds no sign-in for, or a stdio one', async () => {
    const rows: McpLiveServer[] = [
      { name: 'linear', status: 'connected', home: 'computer', transport: 'http' },
      { name: 'posthog', status: 'connected', home: 'computer', transport: 'stdio' },
      { name: 'notion', status: 'connected', home: 'claudeai', transport: 'http' },
    ];
    expect(await tokenStatusOverlay(rows, { accountId: 'project', configDir: dirOf('project') }, () => URL_, { home, probe })).toEqual(rows);
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('a run card takes its session\'s account (owner item 4)', () => {
  const SID = '11111111-2222-4333-8444-555555555555';
  class FakePty implements RunPty {
    pid = 1; onData() {} onExit() {} write() {} resize() {} kill() {}
  }
  let spawned: SpawnRequest[];
  beforeEach(() => {
    setCardsHomeForTests(home);
    _resetCardsForTests();
    _resetRunsForTests();
    spawned = [];
    configureRuns({
      spawner: (req) => { spawned.push(req); return new FakePty(); },
      projectRootOf: () => '/projects/acme', resolveCwd: () => null, delivery: null, trackChild: () => () => {},
      sessionEnv: sessionAccountEnv,
    });
    noteAssistantCards(SID, 'acme', 'm1', `\`\`\`dream-view\n${JSON.stringify({ type: 'run', id: 'mcp', command: 'claude "/mcp"' })}\n\`\`\``);
  });
  afterEach(() => { _resetRunsForTests(); setCardsHomeForTests(null); configureRuns({ sessionEnv: undefined }); });

  it('runs with the posting session\'s CLAUDE_CONFIG_DIR', () => {
    registerMcpSession({ id: SID, accountId: 'project', configDir: dirOf('project'), env: { CLAUDE_CONFIG_DIR: dirOf('project') }, carries: () => false, renewed: () => {} });
    const r = startRun(SID, listCards(SID)[0].cardRef, 'mac');
    expect('refused' in r).toBe(false);
    expect(spawned[0].env.CLAUDE_CONFIG_DIR).toBe(dirOf('project'));
    expect(runCardEnv({ CLAUDE_CONFIG_DIR: '/elsewhere' }, spawned[0].env).CLAUDE_CONFIG_DIR).toBe(dirOf('project'));
  });

  it('account #0 removes a CLAUDE_CONFIG_DIR the server inherited', () => {
    registerMcpSession({ id: SID, accountId: 'default', configDir: null, env: { CLAUDE_CONFIG_DIR: undefined }, carries: () => false, renewed: () => {} });
    startRun(SID, listCards(SID)[0].cardRef, 'mac');
    expect('CLAUDE_CONFIG_DIR' in runCardEnv({ CLAUDE_CONFIG_DIR: '/elsewhere', PATH: '/bin' }, spawned[0].env)).toBe(false);
  });
});

describe('the write never loses what changed meanwhile (end review r1)', () => {
  it('re-reads the account right before writing: a Claude token refreshed during the probes is kept', async () => {
    const slowProbe = vi.fn(async (url: string, token: string) => {
      // A running session on "project" refreshes its Claude sign-in while the probe runs.
      items.set(serviceOf('project'), items.get(serviceOf('project'))!.replace('sk-ant-fixture', 'sk-ant-refreshed'));
      return probe(url, token);
    });
    const report = await renewMcpSignIn({ name: 'posthog', from: 'acme-studio', home, probe: slowProbe });
    expect(report.wrote).toEqual(['project']);
    const after = items.get(serviceOf('project'))!;
    expect(after).toContain('sk-ant-refreshed');
    expect(rawEntries(after, 'mcpOAuth', 'posthog').get(KEY)).toBe(entry(NEW, 2_000));
  });

  it('a write that does not read back puts the blob back and says write-failed', async () => {
    const before = items.get(serviceOf('project'))!;
    let first = true;
    setCredentialStoreForTests({
      read: store.read,
      async write(t, text) {
        if (first && credentialService(t.configDir) === serviceOf('project')) { first = false; items.set(serviceOf('project'), text.slice(0, 20)); return false; }
        return store.write(t, text);
      },
    });
    const report = await renewMcpSignIn({ name: 'posthog', from: 'acme-studio', home, probe });
    expect(report.skipped).toEqual([{ accountId: 'project', reason: 'write-failed' }]);
    expect(items.get(serviceOf('project'))).toBe(before);
  });

  it('two renewals at once (a Settings ticket and a chat card) both land', async () => {
    const LIN = 'fixture-linear-token-0003';
    const lin = (t: string) => JSON.stringify({ serverName: 'linear', serverUrl: 'https://mcp.linear.example/mcp', accessToken: t, expiresAt: 5 });
    items.set(serviceOf('acme-studio'), withEntry(items.get(serviceOf('acme-studio'))!, 'mcpOAuth', 'linear|1111111111111111', lin(LIN))!);
    const both = vi.fn(async (_u: string, token: string) => (token === NEW || token === LIN ? { status: 'connected' as const, toolCount: 1 } : { status: 'needs-auth' as const }));
    await Promise.all([
      renewMcpSignIn({ name: 'posthog', from: 'acme-studio', home, probe: both }),
      renewMcpSignIn({ name: 'linear', from: 'acme-studio', home, probe: both }),
    ]);
    const after = items.get(serviceOf('project'))!;
    expect(rawEntries(after, 'mcpOAuth', 'posthog').get(KEY)).toBe(entry(NEW, 2_000));
    expect(rawEntries(after, 'mcpOAuth', 'linear').get('linear|1111111111111111')).toBe(lin(LIN));
  });

  it('with no sign-in to start from (a Check), only a sign-in the server accepts is spread', async () => {
    // "acme-studio" refreshed and rotated the grant: "project" holds the dead copy.
    const report = await renewMcpSignIn({ name: 'posthog', home, probe });
    expect(report).toMatchObject({ verdict: 'valid', source: 'acme-studio', wrote: ['project'] });
    items.set(serviceOf('acme-studio'), blob(entry(OLD, 1)));
    items.set(serviceOf('project'), blob(entry(OLD, 2)));
    const snapshot = new Map(items);
    expect((await renewMcpSignIn({ name: 'posthog', home, probe })).verdict).toBe('rejected');
    expect(items).toEqual(snapshot);
  });
});

// Keep the type import used: a target is what the store is keyed by.
void ((t: SignInTarget) => t);
