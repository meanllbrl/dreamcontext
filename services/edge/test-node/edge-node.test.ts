import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THRESHOLDS, alertsFor, main as alertMain } from '../scripts/alert-check.mjs';
import { main as parkMain } from '../scripts/setup-park.mjs';
import { fakeCf } from '../test/fake-cf.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (f: string): string => readFileSync(join(root, f), 'utf8');

/** fetch against the fake Cloudflare API, wherever the script points. */
const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = new URL(String(input));
  u.protocol = 'https:';
  u.host = 'fake-cf.test';
  return fakeCf(new Request(u, init));
}) as typeof fetch;

describe('G8 / AC12: the Worker reads no cookie and logs nothing', () => {
  const files = readdirSync(join(root, 'src')).filter((f) => f.endsWith('.ts'));

  it('no source file reads the Cookie header, logs, or writes to the console', () => {
    for (const f of files) {
      const s = src(`src/${f}`);
      expect(s, f).not.toMatch(/console\./);
      expect(s, f).not.toMatch(/get\(\s*['"]cookie['"]/i);
      expect(s, f).not.toMatch(/\.headers\.cookie/i);
    }
  });

  it('the entry deletes the Cookie header before any handling', () => {
    const s = src('src/index.ts');
    expect(s).toMatch(/headers\.delete\('cookie'\)/);
    expect(s).toMatch(/return route\(env, scrub\(request\)\)/);
  });

  it('wrangler.toml has logs, logpush and tail off and holds no secret', () => {
    const t = src('wrangler.toml');
    expect(t).toMatch(/^logpush = false$/m);
    expect(t).toMatch(/^tail_consumers = \[\]$/m);
    expect(t).toMatch(/\[observability\]\nenabled = false/);
    expect(t).toMatch(/\[observability\.logs\]\nenabled = false/);
    expect(t).not.toMatch(/CF_API_TOKEN\s*=|ADMIN_KEY\s*=|STATS_KEY\s*=/);
    expect(t).toMatch(/^workers_dev = false$/m);
  });

  it('every migration has its down step', () => {
    const ups = readdirSync(join(root, 'migrations')).filter((f) => f.endsWith('.sql'));
    const downs = readdirSync(join(root, 'migrations', 'down'));
    expect(ups.length).toBeGreaterThan(0);
    for (const u of ups) expect(downs).toContain(u);
  });

  it('only lease.ts calls the Cloudflare write functions (G1)', () => {
    for (const f of files.filter((x) => x !== 'lease.ts' && x !== 'cf.ts')) {
      expect(src(`src/${f}`), f).not.toMatch(/\b(createTunnel|createCname|deleteRecord|deleteTunnel|dnsBatch)\b/);
    }
  });
});

describe('AC20: setup-park never prints, logs or writes the park secret', () => {
  let printed: string[];
  let spies: Array<{ mockRestore(): void }>;

  beforeEach(async () => {
    await fakeCf(new Request('https://fake-cf.test/__reset', { method: 'POST' }));
    printed = [];
    const grab = (chunk: unknown): boolean => { printed.push(String(chunk)); return true; };
    spies = [
      vi.spyOn(process.stdout, 'write').mockImplementation(grab as never),
      vi.spyOn(process.stderr, 'write').mockImplementation(grab as never),
      ...(['log', 'error', 'warn', 'info', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { printed.push(a.join(' ')); })),
    ];
  });
  afterEach(() => { for (const s of spies) s.mockRestore(); });

  const env = { CF_API_TOKEN: 'test-token', ACCOUNT_ID: 'acct-test', ZONE_ID: 'zone-test', CF_API_BASE: 'https://fake-cf.test/client/v4' };

  it('creates the park tunnel and the proxied wildcard, and the secret appears nowhere', async () => {
    const out: string[] = [];
    expect(await parkMain([], { env, fetchImpl: fakeFetch, out: (s: string) => out.push(s) })).toBe(0);
    const state = await (await fakeCf(new Request('https://fake-cf.test/__state'))).json() as {
      tunnels: Array<{ id: string; name: string; secret: string }>; records: Array<{ name: string; content: string; proxied: boolean }>;
    };
    const park = state.tunnels.find((t) => t.name === 'dc-park')!;
    expect(park.secret.length).toBeGreaterThan(30);
    const wc = state.records.find((r) => r.name === '*.dreamcontext.app')!;
    expect(wc).toMatchObject({ content: `${park.id}.cfargotunnel.com`, proxied: true });
    const all = [...out, ...printed].join('\n');
    expect(all).not.toContain(park.secret);
    expect(all).not.toContain(Buffer.from(park.secret, 'base64').toString('hex'));
    // A second run changes nothing.
    expect(await parkMain([], { env, fetchImpl: fakeFetch, out: (s: string) => out.push(s) })).toBe(0);
    const again = await (await fakeCf(new Request('https://fake-cf.test/__state'))).json() as { tunnels: unknown[]; records: unknown[] };
    expect(again.tunnels).toHaveLength(1);
    expect(again.records).toHaveLength(1);
    expect([...out, ...printed].join('\n')).not.toContain(park.secret);
  });

  it('adds the *.zone cache-bypass rule once, keeping the zone\'s other cache rules (D18)', async () => {
    const other = { id: 'r1', ref: 'owner_rule', description: 'owner', expression: '(http.host eq "x")', action: 'set_cache_settings', action_parameters: { cache: true }, enabled: true };
    await fakeCf(new Request('https://fake-cf.test/client/v4/zones/zone-test/rulesets/phases/http_request_cache_settings/entrypoint', {
      method: 'PUT', headers: { Authorization: 'Bearer test-token' }, body: JSON.stringify({ rules: [other] }),
    }));
    const out: string[] = [];
    expect(await parkMain([], { env, fetchImpl: fakeFetch, out: (s: string) => out.push(s) })).toBe(0);
    expect(await parkMain([], { env, fetchImpl: fakeFetch, out: (s: string) => out.push(s) })).toBe(0);
    const state = await (await fakeCf(new Request('https://fake-cf.test/__state'))).json() as { cacheRules: Array<Record<string, unknown>> };
    expect(state.cacheRules).toHaveLength(2);
    expect(state.cacheRules[0]).toMatchObject({ ref: 'owner_rule' });
    expect(state.cacheRules[1]).toMatchObject({ ref: 'dc_hosts_cache_bypass', expression: '(ends_with(http.host, ".dreamcontext.app"))', action: 'set_cache_settings', action_parameters: { cache: false } });
    expect(out.join('')).toContain('cache bypass exists');
  });

  it('creates the cache rule in a zone that has none yet (entrypoint 404)', async () => {
    expect(await parkMain([], { env, fetchImpl: fakeFetch, out: () => undefined })).toBe(0);
    const state = await (await fakeCf(new Request('https://fake-cf.test/__state'))).json() as { cacheRules: Array<Record<string, unknown>> };
    expect(state.cacheRules?.map((r) => r.ref)).toEqual(['dc_hosts_cache_bypass']);
  });

  it('the script has no way to write a file', () => {
    const s = src('scripts/setup-park.mjs');
    expect(s).not.toMatch(/writeFile|appendFile|createWriteStream|openSync|fs\/promises/);
    expect(s).not.toMatch(/console\./);
  });

  it('a refused token fails without printing the token', async () => {
    const out: string[] = [];
    expect(await parkMain([], { env: { ...env, CF_API_TOKEN: 'wrong-token-value' }, fetchImpl: fakeFetch, out: (s: string) => out.push(s) })).toBe(1);
    expect(out.join('')).not.toContain('wrong-token-value');
  });
});

describe('AC17: alert-check thresholds', () => {
  const day = '2026-11-29';
  const quiet = { day, counters: {}, liveLeases: 3, registrationsToday: 2 };

  it('stays silent below every threshold', () => {
    expect(alertsFor(quiet, null)).toEqual([]);
    expect(alertsFor({ ...quiet, counters: { cf_error: THRESHOLDS.cf_error }, liveLeases: THRESHOLDS.liveLeases }, null)).toEqual([]);
  });

  it('fires past each threshold', () => {
    for (const code of ['park_connected', 'cf_auth', 'edge_full', 'edge_closed'] as const) {
      expect(alertsFor({ ...quiet, counters: { [code]: 1 } }, null).map((a) => a.code)).toEqual([code]);
    }
    expect(alertsFor({ ...quiet, counters: { cf_error: 21 } }, null).map((a) => a.code)).toEqual(['cf_error']);
    expect(alertsFor({ ...quiet, liveLeases: 151 }, null).map((a) => a.code)).toEqual(['liveLeases']);
  });

  it('alerts on growth since the last check, and a new day starts from zero', () => {
    const prev = { day, counters: { edge_full: 2, cf_error: 30 } };
    expect(alertsFor({ ...quiet, counters: { edge_full: 2, cf_error: 45 } }, prev)).toEqual([]);
    expect(alertsFor({ ...quiet, counters: { edge_full: 3, cf_error: 51 } }, prev).map((a) => a.code)).toEqual(['edge_full', 'cf_error']);
    expect(alertsFor({ ...quiet, day: '2026-11-30', counters: { edge_full: 1 } }, prev).map((a) => a.code)).toEqual(['edge_full']);
  });

  it('main: exit 1 when quiet, 0 with an alert, 2 without a key; the key is never printed', async () => {
    const dir = (await import('node:fs')).mkdtempSync(join((await import('node:os')).tmpdir(), 'dc-alert-'));
    const stateFile = join(dir, 's.json');
    const answer = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
    const out: string[] = [];
    const o = (s: string) => { out.push(s); };
    expect(await alertMain(['--state', stateFile], { env: { STATS_KEY: 'k-secret' }, fetchImpl: answer(quiet), out: o })).toBe(1);
    expect(await alertMain(['--state', stateFile], { env: { STATS_KEY: 'k-secret' }, fetchImpl: answer({ ...quiet, counters: { park_connected: 1 } }), out: o })).toBe(0);
    expect(await alertMain(['--state', stateFile], { env: {}, fetchImpl: answer(quiet), out: o })).toBe(2);
    expect(out.join('')).toContain('park tunnel');
    expect(out.join('')).not.toContain('k-secret');
    (await import('node:fs')).rmSync(dir, { recursive: true, force: true });
  });
});
