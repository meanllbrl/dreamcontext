/**
 * `PATCH /api/config` sleep pins by memory version (plan hafiza-v2-ayar): a V1 brain takes a pin for
 * one of its four sleep agents and pushes it into the installed agent file; a V2 brain keeps the
 * coordinator-only rule it had.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleConfigUpdate } from '../../../src/server/routes/config.js';
import { readSetupConfig, writeSetupConfig } from '../../../src/lib/setup-config.js';
import { writeMemoryV2Mark } from '../../../src/lib/memory-version.js';

const PIN = 'claude-sonnet-5-5';
const AGENT_TEXT = (name: string) => `---\nname: ${name}\ndescription: test copy\nmodel: claude-opus-5-5\neffort: high\n---\n\nBody of ${name}.\n`;

function makeRes(): { res: ServerResponse; status: () => number; body: () => any } {
  let statusCode = 0;
  let responseBody: unknown = null;
  const res = {
    writeHead(code: number) { statusCode = code; },
    end(data: string) { try { responseBody = JSON.parse(data); } catch { responseBody = data; } },
    setHeader() {},
  } as unknown as ServerResponse;
  return { res, status: () => statusCode, body: () => responseBody as any };
}

function makePatchReq(bodyObj: unknown): IncomingMessage {
  const readable = Readable.from([Buffer.from(JSON.stringify(bodyObj))]);
  return Object.assign(readable, { method: 'PATCH', headers: { 'content-type': 'application/json' } }) as unknown as IncomingMessage;
}

let tmpDir: string;
let contextRoot: string;

beforeEach(() => {
  tmpDir = join(tmpdir(), `mv1-cfg-rt-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  contextRoot = join(tmpDir, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  mkdirSync(join(contextRoot, 'core'), { recursive: true });
  mkdirSync(join(tmpDir, '.claude', 'agents'), { recursive: true });
  for (const name of ['sleep-tasks', 'sleep-coordinator']) {
    writeFileSync(join(tmpDir, '.claude', 'agents', `${name}.md`), AGENT_TEXT(name), 'utf-8');
  }
  writeSetupConfig(tmpDir, { platforms: ['claude'], packs: [], multiProduct: false, setupVersion: '1.0.0', disableNativeMemory: true });
});
afterEach(() => rmSync(tmpDir, { recursive: true, force: true }));

async function patch(body: unknown) {
  const r = makeRes();
  await handleConfigUpdate(makePatchReq(body), r.res, {}, contextRoot);
  return r;
}

const agentModel = (name: string): string | null =>
  /^model:\s*['"]?([^'"\n]+)/m.exec(readFileSync(join(tmpDir, '.claude', 'agents', `${name}.md`), 'utf-8'))?.[1]?.trim() ?? null;

describe('V1 brain (no mark)', () => {
  it('a sleep-tasks pin is accepted, saved, and lands on the installed agent', async () => {
    const r = await patch({ sleep: { specialists: { 'sleep-tasks': { model: PIN } } } });
    expect(r.status(), JSON.stringify(r.body())).toBe(200);
    const saved = readSetupConfig(tmpDir)?.sleep?.specialists as Record<string, { model?: string }> | undefined;
    expect(saved?.['sleep-tasks']?.model).toBe(PIN);
    expect(agentModel('sleep-tasks')).toBe(PIN);
  });
});

describe('V2 brain (mark written)', () => {
  beforeEach(() => { writeMemoryV2Mark(contextRoot, { by: 'test' }); });

  it('a sleep-tasks pin is still refused and the agent file is untouched', async () => {
    const r = await patch({ sleep: { specialists: { 'sleep-tasks': { model: PIN } } } });
    expect(r.status()).toBe(400);
    expect(readFileSync(join(tmpDir, '.claude', 'agents', 'sleep-tasks.md'), 'utf-8')).toBe(AGENT_TEXT('sleep-tasks'));
  });

  it('a coordinator pin is accepted and lands on the coordinator', async () => {
    const r = await patch({ sleep: { specialists: { 'sleep-coordinator': { model: PIN } } } });
    expect(r.status(), JSON.stringify(r.body())).toBe(200);
    expect(agentModel('sleep-coordinator')).toBe(PIN);
  });
});
