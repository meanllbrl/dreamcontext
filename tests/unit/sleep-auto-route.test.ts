import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleSleepAutoGet, handleSleepAutoPut, handleSleepAutoCancel, handleSleepSpecialistsGet } from '../../src/server/routes/sleep.js';
import { mkdirSync as mkdir, writeFileSync } from 'node:fs';
import { readBrainLocal, writeBrainLocal, writeSetupConfig, updateSetupConfig } from '../../src/lib/setup-config.js';
import { writeAutoSleepSidecar } from '../../src/lib/auto-sleep-runner.js';

/**
 * The dashboard half of background sleep (hafiza-yeni-yon D8, D20): on by default with a numeric
 * trigger (100), no approval step and no consent fingerprint, and every off writer stores
 * `{enabled: false}` so a missing block can never read as off.
 */

function makeRes() {
  let statusCode = 0;
  let body: any = null;
  const res = {
    writeHead(c: number) { statusCode = c; },
    end(d: string) { try { body = JSON.parse(d); } catch { body = d; } },
    setHeader() {},
  } as unknown as ServerResponse;
  return { res, status: () => statusCode, body: () => body };
}
const req = (b?: unknown) => (b === undefined
  ? ({ method: 'GET', headers: {} } as unknown as IncomingMessage)
  : Object.assign(Readable.from([Buffer.from(JSON.stringify(b))]), {
      method: 'PUT', headers: { 'content-type': 'application/json' },
    }) as unknown as IncomingMessage);

let project = '';
let ctx = '';
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'dc-auto-rt-'));
  ctx = join(project, '_dream_context');
  mkdirSync(join(ctx, 'state'), { recursive: true });
  markMemoryV2(ctx);
  writeSetupConfig(project, { platforms: ['claude'], packs: [], multiProduct: false, setupVersion: '1.0.0', disableNativeMemory: true });
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

async function get() { const r = makeRes(); await handleSleepAutoGet(req(), r.res, {}, ctx); return r; }
async function put(b: unknown) { const r = makeRes(); await handleSleepAutoPut(req(b), r.res, {}, ctx); return r; }
async function cancel() { const r = makeRes(); await handleSleepAutoCancel(req(), r.res, {}, ctx); return r; }

describe('GET /api/sleep/auto', () => {
  it('reports ON at the default trigger on a fresh brain (no setting = on)', async () => {
    const r = await get();
    expect(r.status()).toBe(200);
    expect(r.body()).toMatchObject({ enabled: true, trigger: 100, consentStale: false, job: null, jobLive: false });
  });

  it('reads an old named trigger as its number', async () => {
    writeBrainLocal(project, { autoSleep: { enabled: true, trigger: 'sleepy' as never } });
    expect((await get()).body()).toMatchObject({ enabled: true, trigger: 67 });
  });

  it('reports off for `enabled: false` in any shape', async () => {
    writeBrainLocal(project, { autoSleep: { enabled: false } as never });
    expect((await get()).body()).toMatchObject({ enabled: false });
  });
});

describe('PUT /api/sleep/auto', () => {
  it('arms it with a numeric trigger and stores no approval', async () => {
    const r = await put({ enabled: true, trigger: 80 });
    expect(r.status()).toBe(200);
    const stored = readBrainLocal(project).autoSleep!;
    expect(stored.enabled).toBe(true);
    expect(stored.trigger).toBe(80);
    expect(stored).not.toHaveProperty('approvedFingerprint');
    expect((await get()).body()).toMatchObject({ enabled: true, trigger: 80, consentStale: false });
  });

  it('accepts an old trigger name and stores its number', async () => {
    await put({ enabled: true, trigger: 'sleepy' });
    expect(readBrainLocal(project).autoSleep!.trigger).toBe(67);
  });

  it('a settings change never pauses it (no consent to go stale)', async () => {
    await put({ enabled: true });
    updateSetupConfig(project, { sleep: { maxNewTasksPerCycle: 2 } });
    expect((await get()).body()).toMatchObject({ enabled: true, consentStale: false });
  });

  it('disables by writing {enabled: false}, keeping the trigger', async () => {
    await put({ enabled: true, trigger: 120 });
    const r = await put({ enabled: false });
    expect(r.status()).toBe(200);
    expect(readBrainLocal(project).autoSleep).toMatchObject({ enabled: false, trigger: 120 });
    expect((await get()).body()).toMatchObject({ enabled: false, consentStale: false });
  });

  it('refuses a bad body', async () => {
    expect((await put({})).status()).toBe(400);
    expect((await put({ enabled: 'yes' })).status()).toBe(400);
    expect((await put({ enabled: true, trigger: 'whenever' })).status()).toBe(400);
    expect((await put({ enabled: true, trigger: 0 })).status()).toBe(400);
  });
});

describe('POST /api/sleep/auto/cancel', () => {
  it('404s when nothing is running', async () => {
    expect((await cancel()).status()).toBe(404);
  });

  it('409s with the reason when the kill is refused', async () => {
    writeAutoSleepSidecar(ctx, { pid: process.pid, pgid: 1, startedAt: new Date().toISOString(), status: 'running', epoch: null });
    const r = await cancel();
    expect(r.status()).toBe(409);
    expect(r.body().message).toContain('refusing to kill');
  });

  it('409s for a job that already finished', async () => {
    writeAutoSleepSidecar(ctx, { pid: process.pid, pgid: process.pid, startedAt: new Date().toISOString(), status: 'ok', epoch: null });
    expect((await cancel()).status()).toBe(409);
  });

  it('surfaces a live job through GET', async () => {
    writeAutoSleepSidecar(ctx, { pid: process.pid, pgid: process.pid, startedAt: new Date().toISOString(), status: 'running', epoch: null });
    expect((await get()).body()).toMatchObject({ jobLive: true });
  });
});


describe('GET /api/sleep/specialists — what "Package default" actually means', () => {
  /**
   * Six dropdowns all reading "Package default" tell you the brain is
   * unconfigured, not what it will run. This route is what lets the picker name
   * the value it falls back to — the same thing `dreamcontext sleep config`
   * prints, from the same source (the installed agent frontmatter).
   */
  async function specialists() {
    const r = makeRes();
    await handleSleepSpecialistsGet(req(), r.res, {}, ctx);
    return r;
  }

  function installAgent(name: string, model: string, effort?: string) {
    mkdir(join(project, '.claude', 'agents'), { recursive: true });
    writeFileSync(join(project, '.claude', 'agents', `${name}.md`),
      `---\nname: ${name}\nmodel: ${model}\n${effort ? `effort: ${effort}\n` : ''}---\n\n# Body\n`);
  }

  it('reports the one coordinator, with nulls when nothing is installed', async () => {
    const r = await specialists();
    expect(r.status()).toBe(200);
    const d = r.body().defaults;
    expect(Object.keys(d)).toEqual(['sleep-coordinator']);
    expect(d).not.toHaveProperty('sleep-federation');
    expect(d).not.toHaveProperty('sleep-tasks');
    expect(d['sleep-coordinator']).toEqual({ model: null, effort: null });
  });

  it('reads the model and effort the installed agent actually declares', async () => {
    installAgent('sleep-coordinator', 'claude-opus-5', 'medium');
    expect((await specialists()).body().defaults['sleep-coordinator']).toEqual({ model: 'claude-opus-5', effort: 'medium' });
  });

  it('an agent with no effort key reports a null effort, not a guess', async () => {
    installAgent('sleep-coordinator', 'claude-sonnet-5');
    expect((await specialists()).body().defaults['sleep-coordinator']).toEqual({ model: 'claude-sonnet-5', effort: null });
  });

  it('malformed frontmatter degrades to nulls rather than throwing', async () => {
    mkdir(join(project, '.claude', 'agents'), { recursive: true });
    writeFileSync(join(project, '.claude', 'agents', 'sleep-coordinator.md'), '---\nname: [broken\n  : : :\n---\n# B\n');
    const r = await specialists();
    expect(r.status()).toBe(200);
    expect(r.body().defaults['sleep-coordinator'].model).toBeNull();
  });
});
