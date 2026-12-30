/**
 * An App's conditional routine keeps its condition (app-ortak-kutuphane D8). The fictional app
 * `oven-watch` of "Northwind Bakery" creates routines through the real gateway door
 * (`/__dc/automations`); the approve route and the runner are the real ones, the shell and the
 * model are injected.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { registerApp } from '../../src/lib/apps/registry.js';
import { runtimeFor, stopAllRuntimes, type AppRuntime } from '../../src/lib/apps/supervisor.js';
import { closeAllGateways, configureGateways, gatewayFor, type AppGateway } from '../../src/server/apps/gateway.js';
import { configureGatewayW3 } from '../../src/server/apps/gateway-w3.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { getAutomation } from '../../src/lib/automations/store.js';
import { getApproval } from '../../src/lib/automations/registry.js';
import { runAutomation, type SpawnImpl } from '../../src/lib/automations/runner.js';
import type { ConditionResult, runCondition } from '../../src/lib/automations/condition.js';
import { handleAutomationsApprove, handleAutomationsCreate, handleAutomationsList, handleAutomationsShow } from '../../src/server/routes/automations.js';
import { superApprovals } from '../../dashboard/src/components/sleepy/super/superApprovals.js';
import { OWNER_PAGE_HEADERS } from '../helpers/owner-page.js';

vi.mock('../../src/lib/claude-launch.js', async (importOriginal) =>
  (await import('../helpers/launch-argv.js')).pinClaudeBin(await importOriginal(), '/fake/bin/claude'));
vi.mock('../../src/lib/t3-bridge/node-floor.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/t3-bridge/node-floor.js')>()),
  bridgeNode: () => '/fake/bin/node',
}));

const SCRIPT = '# any new orders?\ntest -s orders/new.csv && cat orders/new.csv';
const OK = JSON.stringify({ session_id: 'sess_nw', result: '# Orders\n\nTwo new.\n\nRUN OK', is_error: false, permission_denials: [], total_cost_usd: 0.01, num_turns: 1, duration_ms: 500, subtype: 'success' });

let home: string;
let project: string;
let contextRoot: string;
let app: AppRuntime;
let gw: AppGateway;
let realHome: string | undefined;

type Row = Record<string, unknown>;
function makeRes() {
  let code = 0;
  let out: unknown = null;
  const res = { writeHead(c: number) { code = c; }, end(d: string) { out = JSON.parse(d); }, setHeader() {} } as unknown as ServerResponse;
  return { res, status: () => code, body: () => out as Row };
}
const ownerPost = (body: unknown) =>
  Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { ...OWNER_PAGE_HEADERS } }) as unknown as IncomingMessage;
const get = { method: 'GET', headers: {} } as unknown as IncomingMessage;

/** What the app's backend sends: its DC_TOKEN, no Origin. */
function fromApp(body: unknown): Promise<{ status: number; json: Row }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: gw.port, method: 'POST', path: '/__dc/automations', agent: false, headers: { host: `127.0.0.1:${gw.port}`, authorization: `Bearer ${app.dcToken}`, 'content-type': 'application/json' } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString()) as Row }));
    });
    r.on('error', reject);
    r.end(JSON.stringify(body));
  });
}
const own = (extra: Row = {}) => ({ title: 'New orders', prompt: 'Summarise the new orders.', days: 'daily', at: '09:00', ...extra });
const bound = (extra: Row = {}) => ({ title: 'New orders', agent: 'baker', job: 'Summarise the new orders.', days: 'daily', at: '09:00', ...extra });
const member = () => createAgent(contextRoot, { slug: 'baker', title: 'Baker', prompt: 'You run the bakery desk.' }, { approve: { now: new Date() } });

async function waiting(): Promise<string[]> {
  const l = makeRes();
  await handleAutomationsList(get, l.res, {}, contextRoot);
  return superApprovals([], l.body().automations as never).map((r) => r.key);
}
async function approveAsShown(slug: string): Promise<number> {
  const show = makeRes();
  await handleAutomationsShow(get, show.res, { slug }, contextRoot);
  const ok = makeRes();
  await handleAutomationsApprove(ownerPost({ shownHash: show.body().manifestHash }), ok.res, { slug }, contextRoot);
  return ok.status();
}
/** One scheduled fire whose script answers `verdict`: its status, how often the script and the model ran. */
async function fire(slug: string, verdict: ConditionResult['verdict'], hour: number) {
  let checks = 0;
  let turns = 0;
  const conditionImpl = (async () => { checks++; return { verdict, data: '', stderrTail: '', exitCode: verdict === 'true' ? 0 : 1 }; }) as unknown as typeof runCondition;
  const spawnImpl = vi.fn(() => {
    turns++;
    const stdout = new EventEmitter();
    const child = Object.assign(new EventEmitter(), { pid: 9100, stdout, stderr: new EventEmitter(), kill: () => {} });
    setImmediate(() => { stdout.emit('data', Buffer.from(OK)); child.emit('close', 0); });
    return child;
  }) as unknown as SpawnImpl;
  const at = new Date(Date.UTC(2027, 0, 5, hour));
  const out = await runAutomation(contextRoot, slug, { now: () => at, fireAt: at, home, spawnImpl, killImpl: vi.fn(), log: () => {}, notify: () => {}, scheduledFire: true, conditionImpl });
  return { status: out.status, checks, turns };
}

beforeEach(async () => {
  realHome = process.env.HOME;
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-app-cond-home-')));
  process.env.HOME = home;
  process.env.DREAMCONTEXT_CLI = '/fake/cli.js';
  project = join(realpathSync(mkdtempSync(join(tmpdir(), 'dc-app-cond-'))), 'northwind');
  contextRoot = join(project, '_dream_context');
  mkdirSync(contextRoot, { recursive: true });
  const root = join(`${project}-apps`, 'oven-watch');
  mkdirSync(join(root, 'public'), { recursive: true });
  writeFileSync(join(root, 'public', 'index.html'), '<!doctype html><title>Oven watch</title>');
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({ slug: 'oven-watch', name: 'Oven watch' }));
  configureGatewayW3({ home });
  const { buildRouter } = await import('../../src/server/index.js');
  configureGateways({ home, dashboardPort: 1, router: buildRouter(), theme: () => 'dark' });
  app = runtimeFor(registerApp(home, { projectRoot: project, vault: 'northwind', slug: 'oven-watch', name: 'Oven watch', root }), { home, loginPath: async () => process.env.PATH ?? '', noWatch: true });
  gw = await gatewayFor(app);
}, 60_000);
afterEach(async () => {
  stopAllRuntimes();
  await closeAllGateways();
  process.env.HOME = realHome;
  delete process.env.DREAMCONTEXT_CLI;
  rmSync(home, { recursive: true, force: true });
  rmSync(join(project, '..'), { recursive: true, force: true });
});

describe.each([['its own prompt', own, () => {}], ['a team member\'s job', bound, member]] as const)('an app\'s conditional routine with %s', (_name, body, setup) => {
  it('keeps the condition, waits for the owner, then runs only when the condition says so', async () => {
    setup();
    const r = await fromApp(body({ condition: SCRIPT }));
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.automation).toMatchObject({ slug: 'new-orders', approved: false, approvalReason: 'never-approved' });
    expect(getAutomation(contextRoot, 'new-orders')).toMatchObject({ condition: SCRIPT, app: 'oven-watch' });
    expect(getApproval(project, 'new-orders')).toBeNull();
    expect(await waiting()).toEqual(['routine:new-orders']);

    // Not approved: neither the script nor the model runs.
    expect(await fire('new-orders', 'true', 8)).toMatchObject({ checks: 0, turns: 0 });

    expect(await approveAsShown('new-orders')).toBe(200);
    expect(await waiting()).toEqual([]);
    expect(await fire('new-orders', 'false', 9)).toEqual({ status: 'condition-false', checks: 1, turns: 0 });
    expect(await fire('new-orders', 'true', 10)).toEqual({ status: 'ok', checks: 1, turns: 1 });
  });

  it('conditionWake: false is kept', async () => {
    setup();
    expect((await fromApp(body({ condition: SCRIPT, conditionWake: false }))).status).toBe(200);
    expect(getAutomation(contextRoot, 'new-orders')).toMatchObject({ condition: SCRIPT, conditionWake: false });
  });

  it('without a condition it is approved here, as before', async () => {
    setup();
    const r = await fromApp(body());
    expect(r.status).toBe(200);
    expect(r.json.automation).toMatchObject({ approved: true, approvalReason: null });
    const m = getAutomation(contextRoot, 'new-orders')!;
    expect(m.condition).toBeUndefined();
    expect(m.app).toBe('oven-watch');
  });

  it('a condition that cannot be stored is a 400 and writes nothing', async () => {
    setup();
    for (const bad of [{ condition: 42 }, { condition: '  ' }, { condition: SCRIPT, conditionWake: 'false' }, { conditionWake: false }]) {
      const r = await fromApp(body(bad));
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.json.error).toBe('invalid');
    }
    expect(getAutomation(contextRoot, 'new-orders')).toBeNull();
  });

  it('a dashboard body that carries one is a 400 naming why, never dropped, and `app` in it changes nothing', async () => {
    setup();
    for (const extra of [{ condition: SCRIPT }, { conditionWake: false }, { condition: SCRIPT, app: 'oven-watch' }]) {
      const r = makeRes();
      await handleAutomationsCreate(ownerPost(body(extra)), r.res, {}, contextRoot);
      expect(r.status(), JSON.stringify(extra)).toBe(400);
      expect(r.body()).toMatchObject({ error: 'invalid', message: expect.stringContaining('condition cannot be set here') });
    }
    expect(getAutomation(contextRoot, 'new-orders')).toBeNull();
  });
});
