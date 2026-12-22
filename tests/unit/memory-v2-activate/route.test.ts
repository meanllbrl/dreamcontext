/**
 * Plan hafiza-v2-ayar C5 and criterion 3: POST /api/memory/v2 answers 202 at once and runs the move
 * in the background; a second POST while moving is `busy` with the same press; the owner's click only;
 * no body lowers the version; GET reports phase, report, session and the app prompt until it is
 * claimed, once. The move itself runs through the runner seam (the worker in the app).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';

const gate = vi.hoisted(() => ({
  ownerPage: true,
  superCaller: null as null | Record<string, unknown>,
  child: { status: 409, json: { ok: false, error: 'no_migration_due' } as Record<string, unknown> },
}));
vi.mock('../../../src/server/routes/agent-spawn-shared.js', () => ({ requireLocalDesktop: () => true }));
vi.mock('../../../src/server/routes/assistant.js', () => ({
  fromOwnerPage: () => gate.ownerPage,
  ownerRefusalMessage: (_req: unknown, otherwise: string) => otherwise,
}));
vi.mock('../../../src/server/routes/super.js', () => ({
  mainSuperCaller: async () => gate.superCaller,
  startMigrationChild: async () => gate.child,
}));

const { handlePress, handleClaim, memoryVersionView, settlePrompt, _resetMemoryVersionRoutesForTests, _setSettleSessionStarterForTests, _setMemoryV2BetaForTests } = await import('../../../src/server/routes/memory-version.js');
const { setMemoryV2Runner } = await import('../../../src/server/memory-v2-worker/client.js');
const { activateMemoryV2 } = await import('../../../src/lib/memory-v2-activate.js');
const { memoryVersion, MEMORY_V2_MIN_VERSION } = await import('../../../src/lib/memory-version.js');
const { compareVersions } = await import('../../../src/lib/version-check.js');
const { makeFixture } = await import('./fixture.js');
type Fixture = ReturnType<typeof makeFixture>;

function req(body: unknown): IncomingMessage {
  const r = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  (r as unknown as { headers: Record<string, string> }).headers = { 'content-type': 'application/json' };
  (r as unknown as { method: string }).method = 'POST';
  return r;
}

function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = {
    status: 0,
    json: {} as Record<string, unknown>,
    writeHead(s: number) { out.status = s; return out; },
    setHeader() { return out; },
    end(b?: string | Buffer) { try { out.json = JSON.parse(String(b ?? '{}')); } catch { out.json = {}; } },
  };
  return out as unknown as ServerResponse & { status: number; json: Record<string, unknown> };
}

let f: Fixture;
let release: (() => void) | null = null;
let sessions = 0;

beforeEach(() => {
  f = makeFixture();
  gate.ownerPage = true;
  gate.superCaller = null;
  gate.child = { status: 409, json: { ok: false, error: 'no_migration_due' } };
  sessions = 0;
  _resetMemoryVersionRoutesForTests();
  // The move is offered on the Beta channel only (stable cut 2026-12-21): these tests run on Beta.
  _setMemoryV2BetaForTests(() => true);
  _setSettleSessionStarterForTests(async () => { sessions++; return 'app'; });
  // The move waits for the test to release it, then runs the real C4 on the fixture.
  setMemoryV2Runner(async (a) => {
    await new Promise<void>((done) => { release = done; });
    return activateMemoryV2(a.root, { by: a.by, press: a.press, home: f.home, localHalf: async () => ({ installed: [], removed: [] }) });
  });
});
afterEach(() => {
  _setMemoryV2BetaForTests(null);
  setMemoryV2Runner(null);
  _setSettleSessionStarterForTests(null);
  release = null;
  f.done();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 200 && memoryVersionView(f.root).phase === 'moving'; i++) {
    release?.();
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('POST /api/memory/v2', () => {
  it('answers 202 moving within a second, then GET shows the move done with its report', async () => {
    const r = res();
    const t0 = Date.now();
    await handlePress(req({}), r, {}, f.root);
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ ok: true, phase: 'moving' });
    expect(typeof r.json.press).toBe('string');
    expect(memoryVersionView(f.root).phase).toBe('moving');

    // A second press while moving: busy, with the same press id.
    const again = res();
    await handlePress(req({}), again, {}, f.root);
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ error: 'busy', press: r.json.press });

    await settle();
    const v = memoryVersionView(f.root);
    expect(v.phase).toBe('done');
    expect(v.version).toBe(2);
    expect(v.report?.press).toBe(r.json.press);
    expect(v.byName).toBe('Fixture Owner');
    expect(sessions).toBe(1);
    expect(v.session).toBe('app');
    expect(v.prompt).toBe(settlePrompt());
    expect(v.ownVersion).toMatch(/^\d+\.\d+\.\d+/);
    // The mark asks for MEMORY_V2_MIN_VERSION; whether that is above this build depends on
    // package.json (0.50.5 before the release bump), so the flag must follow the comparison.
    expect(v.requires).toBe(MEMORY_V2_MIN_VERSION);
    expect(v.requiresNewer).toBe(compareVersions(MEMORY_V2_MIN_VERSION, v.ownVersion) > 0);
  });

  it('the app prompt is claimed once; GET then carries no prompt, and a restart never offers it again', async () => {
    await handlePress(req({}), res(), {}, f.root);
    await settle();
    const p = memoryVersionView(f.root).report!.press;
    const first = res();
    await handleClaim(req({ press: p }), first, {}, f.root);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ ok: true, prompt: settlePrompt() });
    const second = res();
    await handleClaim(req({ press: p }), second, {}, f.root);
    expect(second.status).toBe(409);
    expect(second.json.error).toBe('claimed');
    expect(memoryVersionView(f.root).prompt).toBeUndefined();
    _resetMemoryVersionRoutesForTests(); // a server restart: the claim is on disk with the report
    expect(memoryVersionView(f.root).prompt).toBeUndefined();
    expect(memoryVersionView(f.root).phase).toBe('done');
  });

  it('a pressed V2 brain pressed again starts no second session', async () => {
    await handlePress(req({}), res(), {}, f.root);
    await settle();
    await handlePress(req({}), res(), {}, f.root);
    await settle();
    expect(sessions).toBe(1);
  });

  it('only the owner\'s click presses', async () => {
    gate.ownerPage = false;
    const r = res();
    await handlePress(req({}), r, {}, f.root);
    expect(r.status).toBe(403);
    expect(memoryVersionView(f.root).phase).toBe('v1');
  });

  it('no body lowers the version (D11)', async () => {
    const r = res();
    await handlePress(req({ version: 1 }), r, {}, f.root);
    expect(r.status).toBe(400);
    expect(r.json.error).toBe('one_way');
    await handlePress(req({}), res(), {}, f.root);
    await settle();
    const low = res();
    await handlePress(req({ version: 1 }), low, {}, f.root);
    expect(low.status).toBe(400);
    expect(memoryVersion(f.root).version).toBe(2);
  });

  it('a running sleep is refused at once, before any move', async () => {
    const { writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    writeFileSync(join(f.root, 'state', '.sleep.json'), JSON.stringify({ sleep_started_at: new Date().toISOString() }));
    const r = res();
    await handlePress(req({}), r, {}, f.root);
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('sleeping');
    expect(memoryVersionView(f.root).phase).toBe('v1');
  });

  it('a move that fails shows phase failed with its code; the brain stays V1', async () => {
    setMemoryV2Runner(async () => ({ ok: false, code: 'backup_failed', message: 'The backup could not be saved, so nothing changed.' }));
    await handlePress(req({}), res(), {}, f.root);
    for (let i = 0; i < 50 && memoryVersionView(f.root).phase === 'moving'; i++) await new Promise((r) => setTimeout(r, 5));
    const v = memoryVersionView(f.root);
    expect(v.phase).toBe('failed');
    expect(v.error?.code).toBe('backup_failed');
    expect(v.version).toBe(1);
  });
});

describe('refusals never outlive their cause (class refusal-face-has-no-way-out)', () => {
  const waitMoved = async (): Promise<void> => {
    for (let i = 0; i < 50 && memoryVersionView(f.root).phase === 'moving'; i++) await new Promise((r) => setTimeout(r, 5));
  };

  it('a worker\'s `sleeping` shows while the sleep runs, and is dropped once it ends: V1 with Move', async () => {
    const { writeFileSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    setMemoryV2Runner(async () => {
      // The sleep starts between the route's check and the worker's (the worker refuses under its lock).
      writeFileSync(join(f.root, 'state', '.sleep.json'), JSON.stringify({ sleep_started_at: new Date().toISOString() }));
      return { ok: false, code: 'sleeping', message: 'A sleep is running; try again when it ends.' };
    });
    await handlePress(req({}), res(), {}, f.root);
    await waitMoved();
    expect(memoryVersionView(f.root)).toMatchObject({ phase: 'failed', error: { code: 'sleeping' } });
    rmSync(join(f.root, 'state', '.sleep.json'));
    const v = memoryVersionView(f.root);
    expect(v.phase).toBe('v1');
    expect(v.error).toBeUndefined();
  });

  it('a worker\'s `busy` is dropped when no live process holds the press lock', async () => {
    setMemoryV2Runner(async () => ({ ok: false, code: 'busy', message: 'A move is already running for this project.' }));
    await handlePress(req({}), res(), {}, f.root);
    await waitMoved();
    expect(memoryVersionView(f.root).phase).toBe('v1');
  });

  it('a real failure stays (the card offers Try again), and its words say what is true', async () => {
    const { stoppedMessage } = await import('../../../src/lib/memory-v2-activate.js');
    setMemoryV2Runner(async () => ({ ok: false, code: 'failed', message: stoppedMessage('x') }));
    await handlePress(req({}), res(), {}, f.root);
    await waitMoved();
    const v = memoryVersionView(f.root);
    expect(v.phase).toBe('failed');
    expect(v.error?.message).not.toMatch(/nothing changed/);
    expect(v.error?.message).toMatch(/still V1/);
  });

  it('a linked mark: the read names what to fix', async () => {
    const { writeFileSync, symlinkSync } = await import('node:fs');
    const { join } = await import('node:path');
    const elsewhere = join(f.tmp, 'elsewhere.json');
    writeFileSync(elsewhere, '{"version":2}');
    symlinkSync(elsewhere, join(f.root, 'core', 'memory.json'));
    const v = memoryVersionView(f.root);
    expect(v.error).toMatchObject({ code: 'mark_blocked' });
    expect(v.error?.message).toMatch(/dreamcontext doctor/);
  });
});

describe('the settle session', () => {
  it('a worker killed after the mark still starts the session (not left to the next start)', async () => {
    setMemoryV2Runner(async (a) => {
      // Runs the real press to its mark, then dies before it answers.
      await activateMemoryV2(a.root, { by: a.by, press: a.press, home: f.home, localHalf: async () => ({ installed: [], removed: [] }), onStep: (s) => { if (s === 'post-mark') throw new Error('killed'); } });
      return { ok: false, code: 'failed', message: 'the worker stopped before it answered' };
    });
    await handlePress(req({}), res(), {}, f.root);
    for (let i = 0; i < 100 && memoryVersionView(f.root).phase === 'moving'; i++) await new Promise((r) => setTimeout(r, 10));
    const v = memoryVersionView(f.root);
    expect(v.version).toBe(2);
    expect(v.phase).toBe('done');
    expect(sessions).toBe(1);
    expect(v.session).toBe('app');
  });

  it('a Super whose slots are full keeps the job in its pool: session super, no app chat', async () => {
    _setSettleSessionStarterForTests(null);
    gate.superCaller = { token: 't' };
    gate.child = { status: 409, json: { ok: false, error: 'held', pooled: 'job-1', kept: true } };
    await handlePress(req({}), res(), {}, f.root);
    await settle();
    const v = memoryVersionView(f.root);
    expect(v.session).toBe('super');
    expect(v.prompt).toBeUndefined();
  });

  it('a held job that was NOT kept falls back to the app chat', async () => {
    _setSettleSessionStarterForTests(null);
    gate.superCaller = { token: 't' };
    gate.child = { status: 409, json: { ok: false, error: 'held', kept: false } };
    await handlePress(req({}), res(), {}, f.root);
    await settle();
    expect(memoryVersionView(f.root).session).toBe('app');
  });

  it('once the settle is recorded the read carries no session and no prompt', async () => {
    const { appendLedger } = await import('../../../src/lib/migration-ledger.js');
    const { MEMORY_V2_SETTLE_ID, MEMORY_V2_VERSION } = await import('../../../src/migrations/0.50.4-memory-v2.js');
    await handlePress(req({}), res(), {}, f.root);
    await settle();
    expect(memoryVersionView(f.root).session).toBe('app');
    appendLedger(f.root, { version: MEMORY_V2_VERSION, step: MEMORY_V2_SETTLE_ID, executor: 'agent', timestamp: new Date().toISOString(), filesTouched: [], summary: 'told the owner' });
    const v = memoryVersionView(f.root);
    expect(v.session).toBeUndefined();
    expect(v.prompt).toBeUndefined();
  });

  it('a claim from a Mac whose press is not the report\'s is refused', async () => {
    const { readFileSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    await handlePress(req({}), res(), {}, f.root);
    await settle();
    const p = memoryVersionView(f.root).report!.press;
    // Another Mac's report (another press) synced over this one.
    const file = join(f.root, 'state', '.memory-v2-report.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf-8')), press: 'pothermac1' }));
    const r = res();
    await handleClaim(req({ press: 'pothermac1' }), r, {}, f.root);
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('not_offered');
    expect(p).not.toBe('pothermac1');
  });
});

describe('GET /api/memory/version on a V1 brain', () => {
  it('is v1 with no report, session or prompt', () => {
    const v = memoryVersionView(f.root);
    expect(v).toMatchObject({ version: 1, phase: 'v1', requiresNewer: false });
    expect(v.report).toBeUndefined();
    expect(v.session).toBeUndefined();
    expect(v.prompt).toBeUndefined();
  });

  it('says a newer version is needed when the mark asks above this server', async () => {
    const { writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    writeFileSync(join(f.root, 'core', 'memory.json'), JSON.stringify({ version: 2, since: '2026-12-17T00:00:00Z', by: 'x', requires: '99.0.0' }));
    const v = memoryVersionView(f.root);
    expect(v.requiresNewer).toBe(true);
    expect(v.requires).toBe('99.0.0');
  });
});

describe('stable cut 2026-12-21: the move to V2 is Beta only', () => {
  it('off Beta a V1 project is offered no move and a press is refused; on Beta both are open', async () => {
    _setMemoryV2BetaForTests(() => false);
    expect(memoryVersionView(f.root).pressOpen).toBe(false);
    const r = res();
    await handlePress(req({}), r, {}, f.root);
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('beta_only');
    expect(memoryVersionView(f.root).version).toBe(1);
    _setMemoryV2BetaForTests(() => true);
    expect(memoryVersionView(f.root).pressOpen).toBe(true);
  });
});
