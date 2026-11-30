/**
 * apps-tek-yer, end review r2 (duplicate-slug-addressed-by-slug-only, handoff-names-app-without-
 * its-project): an app's ADDRESS is its slug plus, when another app on this Mac holds the slug,
 * its project. Every command printed for an agent about one app (the job steps, the grant's spend
 * command) and the secret card carry it, and one resolver (`findAppAt`) reads it back.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/apps-address-home-`);
});

import type { IncomingMessage, ServerResponse } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { addressProject, appCliWords, appRef, findAppAt, isResolved, type AppRecord } from '../../src/lib/apps/registry.js';
import { publishJob, settingsJob } from '../../src/lib/apps/share/job.js';
import { spendCommand, type ActionPlan } from '../../src/lib/apps/share/app-request.js';
import { parseViewBlock } from '../../src/lib/chat-view-spec.js';
import { handleAgentSecret } from '../../src/server/routes/agent-secret.js';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { addDuplicate, makeApp, makeProject } from '../helpers/mac-apps.js';

const home = process.env.HOME!;
const KEY = 'c3'.repeat(32);
const OWNER_PAGE = { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin', [OWNER_KEY_HEADER]: KEY };
const SECRET_MANIFEST = { config: [{ key: 'API_KEY', type: 'secret', label: 'API key', required: true }] };

let alpha: string; let beta: string;
let twinA: AppRecord; let twinB: AppRecord; let kasa: AppRecord;

function gitInit(dir: string): void { execFileSync('git', ['init', '-q', dir]); }

beforeEach(() => {
  rmSync(join(home, '.dreamcontext'), { recursive: true, force: true });
  alpha = makeProject(home, 'alpha');
  beta = makeProject(home, 'beta');
  twinA = makeApp(home, alpha, 'alpha', 'twin', SECRET_MANIFEST);
  twinB = addDuplicate(home, twinA, beta, 'beta', SECRET_MANIFEST);
  kasa = makeApp(home, beta, 'beta', 'kasa', SECRET_MANIFEST);
  // The app folders outlive the HOME reset: a key an earlier case wrote must not carry over.
  for (const r of [twinA, twinB, kasa]) { gitInit(r.root); rmSync(join(r.root, '.env'), { force: true }); }
  setOwnerKey(KEY);
  process.env.DREAMCONTEXT_DESKTOP = '1';
});
afterEach(() => { setOwnerKey(null); });

describe('the address of an app', () => {
  it('names the project only for a slug another app on this Mac holds', () => {
    expect(appRef(home, kasa)).toBe('kasa');
    expect(appRef(home, twinA)).toBe('twin --project alpha');
    expect(appRef(home, twinB)).toBe('twin --project beta');
    expect(addressProject(home, kasa)).toBeUndefined();
    expect(appCliWords('twin', "it's mine")).toBe(`twin --project 'it'\\''s mine'`);
  });

  it('resolves back to the same record from any project', () => {
    const fromA = findAppAt(home, 'twin', { project: 'beta', callerProjectRoot: alpha });
    expect(isResolved(fromA) && fromA.hash).toBe(twinB.hash);
    const bare = findAppAt(home, 'twin', { callerProjectRoot: alpha });
    expect(isResolved(bare) && bare.hash).toBe(twinA.hash);
    expect(findAppAt(home, 'twin', { project: 'nope' })).toMatchObject({ error: 'project_not_found' });
    expect(findAppAt(home, 'kasa', { project: 'alpha' })).toMatchObject({ error: 'not_found' });
  });
});

describe('every step a job prints names the project', () => {
  const bare = (text: string) => text.split('\n').filter((l) => /dreamcontext apps [a-z]+ twin(?! --project beta)/.test(l));

  it('settings: every command and the secret card name beta', () => {
    const out = settingsJob({ slug: 'twin', name: 'Twin', fields: [{ key: 'API_KEY', type: 'secret', label: 'API key', required: true }], missing: ['API_KEY'], project: 'beta' });
    expect(bare(out)).toEqual([]);
    expect(out).toContain('dreamcontext apps config twin --project beta --set key=value');
    expect(out).toContain('"app":"twin","project":"beta"');
  });

  it('publish (first and next version): every command names beta', () => {
    for (const published of [null, { fullName: 'me/twin-app', public: false }]) {
      const out = publishJob({ slug: 'twin', name: 'Twin', grant: 'g'.repeat(20), visibility: 'private', published, project: 'beta' });
      expect(bare(out)).toEqual([]);
      expect(out).toContain('dreamcontext apps publish twin --project beta --go --grant');
    }
  });

  it("publish: step 2 names the record's own folder, and says when it is another project's", () => {
    for (const published of [null, { fullName: 'me/twin-app', public: false }]) {
      const out = publishJob({ slug: 'twin', name: 'Twin', grant: 'g'.repeat(20), visibility: 'private', published, project: 'beta', root: twinB.root, outside: true });
      const step2 = out.split('\n').find((l) => l.startsWith('2. '))!;
      expect(step2).toContain(`\`${twinB.root}\``);
      expect(step2).toContain('belongs to another project');
      const here = publishJob({ slug: 'twin', name: 'Twin', grant: 'g'.repeat(20), visibility: 'private', published, project: 'beta', root: twinB.root, outside: false });
      expect(here).not.toContain('belongs to another project');
    }
  });

  it('the secret card carries the exact project name, or none when a card cannot hold it', () => {
    const fields = [{ key: 'API_KEY', type: 'secret', label: 'API key', required: true }];
    const odd = 'my  `proj`';
    const out = settingsJob({ slug: 'twin', name: 'Twin', fields, missing: [], project: odd });
    expect(out).toContain(`"app":"twin","project":${JSON.stringify(odd)}`);
    const long = settingsJob({ slug: 'twin', name: 'Twin', fields, missing: [], project: 'p'.repeat(65) });
    expect(long).not.toContain('secret card naming');
    expect(long).toContain("in the app's settings on its page");
  });

  it('a project word drops the Unicode line separators, like the dashboard words', () => {
    expect(appCliWords('twin', 'be\u2028ta\u2029')).toBe('twin --project beta');
  });

  it('without a project the steps stay as before', () => {
    const out = settingsJob({ slug: 'kasa', name: 'Kasa', fields: [], missing: [] });
    expect(out).toContain('dreamcontext apps config kasa --set key=value');
    expect(out).toContain('"app":"kasa" and that key');
  });

  it("the grant's spend command names the plan's app", () => {
    const plan = { vault: 'beta', projectRoot: beta, key: 'twin', appName: 'Twin', title: 't', lines: [], appRef: appRef(home, twinB), body: { action: 'publish', slug: 'twin' } } as unknown as ActionPlan;
    expect(spendCommand(plan, 'G1')).toBe('dreamcontext apps publish twin --project beta --go --grant G1');
    expect(spendCommand({ ...plan, appRef: undefined }, 'G1')).toBe('dreamcontext apps publish twin --go --grant G1');
  });
});

describe('the secret card reaches the app it names, on this Mac', () => {
  function req(body: unknown): IncomingMessage {
    return Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url: '/api/agent/secret', headers: OWNER_PAGE, socket: { remoteAddress: '127.0.0.1', setTimeout() {} }, setTimeout() {},
    }) as unknown as IncomingMessage;
  }
  async function press(body: unknown, caller: string) {
    let status = 0; let out: Record<string, unknown> = {};
    const res = { writeHead(c: number) { status = c; return res; }, setHeader() {}, end(d?: string) { try { out = JSON.parse(String(d)); } catch { out = {}; } } } as unknown as ServerResponse;
    await handleAgentSecret(req(body), res, {}, join(caller, '_dream_context'));
    return { status, body: out };
  }
  const entries = [{ key: 'API_KEY', value: 'sk_test_1' }];

  it('the card parses the project beside the app', () => {
    const v = parseViewBlock(JSON.stringify({ type: 'secret', id: 'k', title: 'Key', file: '.env', fields: [{ key: 'API_KEY' }], app: 'twin', project: 'beta' }));
    expect(v.view).toMatchObject({ app: 'twin', project: 'beta' });
  });

  it("from alpha's chat: beta's unique app gets the key, and --project picks beta's twin, never alpha's", async () => {
    const a = await press({ file: '.env', title: 'Key', app: 'kasa', entries }, alpha);
    expect(a.status).toBe(200);
    expect(readFileSync(join(kasa.root, '.env'), 'utf-8')).toContain('API_KEY=');
    const b = await press({ file: '.env', title: 'Key', app: 'twin', project: 'beta', entries }, alpha);
    expect(b.status).toBe(200);
    expect(existsSync(join(twinB.root, '.env'))).toBe(true);
    expect(existsSync(join(twinA.root, '.env'))).toBe(false);
  });

  it('a project with no such app, or none of that name, writes nothing', async () => {
    const r = await press({ file: '.env', title: 'Key', app: 'kasa', project: 'alpha', entries }, alpha);
    expect(r).toMatchObject({ status: 404, body: { error: 'app_not_found' } });
    const s = await press({ file: '.env', title: 'Key', app: 'kasa', project: 'gone', entries }, alpha);
    expect(s.status).toBe(404);
    expect(existsSync(join(kasa.root, '.env'))).toBe(false);
  });
});
