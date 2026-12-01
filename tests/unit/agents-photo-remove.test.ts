/**
 * The member panel's "Remove photo" (owner, 28 Nov): `POST /api/agents/:slug/photo/remove` is the
 * CLI's `agents edit --photo none` over HTTP, for a project member and for a global one.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createAgent, createGlobalAgent, getAgent } from '../../src/lib/agents/store.js';
import { globalAgentHome } from '../../src/lib/agents/scope.js';
import { storeAgentPhoto } from '../../src/lib/agents/photo.js';
import { registerProject } from '../../src/lib/automations/registry.js';
import { handleAgentsPhotoRemove, listAgentSummaries } from '../../src/server/routes/agents.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const NOW = new Date('2026-11-28T09:00:00.000Z');

let realHome: string | undefined;
let fakeHome: string;
let project: string;
let context: string;

function post(slug: string): Promise<{ status: number; body: string }> {
  let status = 0;
  let body = '';
  const res = {
    writeHead(code: number) { status = code; },
    end(data: unknown) { body = String(data ?? ''); },
    setHeader() {},
  } as unknown as ServerResponse;
  const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage;
  return handleAgentsPhotoRemove(req, res, { slug }, context).then(() => ({ status, body }));
}

beforeEach(() => {
  realHome = process.env.HOME;
  fakeHome = realpathSync(mkdtempSync(join(tmpdir(), 'dc-prm-home-')));
  process.env.HOME = fakeHome;
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-prm-proj-')));
  context = join(project, '_dream_context');
  mkdirSync(join(context, 'state'), { recursive: true });
  registerProject(project);
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  for (const d of [fakeHome, project]) rmSync(d, { recursive: true, force: true });
});

describe('POST /api/agents/:slug/photo/remove', () => {
  it('takes a project member\'s photo away: the file and the summary flag', async () => {
    createAgent(context, { slug: 'pam', title: 'Pam', prompt: 'You answer the phone.' }, { approve: { now: NOW } });
    const { updateAgent } = await import('../../src/lib/agents/store.js');
    updateAgent(context, 'pam', { photo: storeAgentPhoto(context, 'pam', { buf: PNG, ext: '.png' } as never) });
    expect(listAgentSummaries(context).find((x) => x.slug === 'pam')?.hasPhoto).toBe(true);

    const r = await post('pam');
    expect(r.status).toBe(200);
    expect(listAgentSummaries(context).find((x) => x.slug === 'pam')?.hasPhoto).toBe(false);
    expect(getAgent(context, 'pam')?.photo ?? null).toBeNull();
  });

  it('takes a global member\'s photo away from its home', async () => {
    createGlobalAgent({ slug: 'dwight', title: 'Dwight', prompt: 'You keep the farm.' }, { approve: { now: NOW } });
    const { updateAgent } = await import('../../src/lib/agents/store.js');
    updateAgent(context, 'dwight', { photo: storeAgentPhoto(context, 'dwight', { buf: PNG, ext: '.png' } as never) });
    const file = join(globalAgentHome('dwight'), 'automations', 'photos', 'dwight.png');
    expect(existsSync(file)).toBe(true);

    expect((await post('dwight')).status).toBe(200);
    expect(existsSync(file)).toBe(false);
  });

  it('answers 404 for a member that does not exist', async () => {
    expect((await post('nobody')).status).toBe(404);
  });
});
