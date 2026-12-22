/**
 * An agent's page is looked at before the owner sees it, at both doors that open one
 * (`super open web`, `present`), on the path the server itself resolved. A refusal opens nothing
 * and carries what to fix; `--as-is` and the owner's own clicks are never held.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/report-gate-home-`);
});

import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { handleSuperVerb } from '../../src/server/routes/super.js';
import { handlePanelVerb } from '../../src/server/routes/panel.js';
import { chatStage, resetChatPanelsForTests } from '../../src/server/chat-panel.js';
import { gatePages } from '../../src/server/report-gate.js';
import { NOT_DRAWN_NOTE, type ReportCheck } from '../../src/lib/report/check.js';
import { writeNewReport } from '../../src/lib/report/template.js';

type Json = Record<string, unknown>;
interface Refusal { ok: false; error: string; message: string; asIs: string; pages: { page: string; fixes: { code: string; fix: string }[] }[] }
let dir: string;
let project: string;
let brain: string;
let superToken = '';
let chatToken = '';
const saved = { desktop: process.env.DREAMCONTEXT_DESKTOP, chromium: process.env.DREAMCONTEXT_CHROMIUM };
const OLD = '_dream_context/tmp/super/old.html';
const GOOD = '_dream_context/tmp/super/good.html';
const MOCK = 'docs/mock.html';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'report-gate-'));
  project = join(dir, 'acme');
  brain = join(project, '_dream_context');
  mkdirSync(join(brain, 'state'), { recursive: true });
  mkdirSync(join(project, 'docs'), { recursive: true });
  writeNewReport(brain, 'good', 'Orders arrive late');
  writeFileSync(join(project, OLD), '<!doctype html><body><div class="dc-doc"><h1>Memory proposal</h1><p>See src/a.ts:12</p><table><tr><td>x</td></tr></table></div></body>');
  writeFileSync(join(project, MOCK), '<!doctype html><head><meta name="dc-page" content="mockup"></head><body><p>screen</p></body>');
  writeFileSync(join(project, 'docs/a.png'), 'png');
  writeFileSync(join(brain, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sup-1', enabled: true }));
  _resetChatRegistry(); resetSuperIndex(); _resetSuperInbox(); resetWindowControl(); resetChatPanelsForTests();
  process.env.DREAMCONTEXT_DESKTOP = '1';
  process.env.DREAMCONTEXT_CHROMIUM = join(dir, 'no-chromium'); // the text half only, and it says so
  superToken = mintWindowToken({ send: () => true, vault: 'acme', contextRoot: brain, sessionId: 'sup-1', mode: 'super' }).token;
  chatToken = mintWindowToken({ send: () => true, vault: 'acme', contextRoot: brain, sessionId: 'chat-1', mode: 'basic' }).token;
});
afterEach(() => {
  const back = (k: string, v: string | undefined): void => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  back('DREAMCONTEXT_DESKTOP', saved.desktop); back('DREAMCONTEXT_CHROMIUM', saved.chromium);
  resetWindowControl(); resetChatPanelsForTests();
  rmSync(dir, { recursive: true, force: true });
});

async function call(h: typeof handleSuperVerb, verb: string, token: string, body: unknown): Promise<{ status: number; json: Json }> {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', 'x-dreamcontext-window-token': token }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  const out = { status: 0, json: {} as Json };
  const res = { writeHead: (s: number) => { out.status = s; }, setHeader: () => {}, end: (b?: string) => { out.json = b ? JSON.parse(b) as Json : {}; } } as unknown as ServerResponse;
  await h(r, res, { verb });
  return out;
}
const open = (body: Json) => call(handleSuperVerb, 'open', superToken, { kind: 'web', ...body });
const present = (body: Json) => call(handlePanelVerb as typeof handleSuperVerb, 'present', chatToken, body);
const cards = async (): Promise<string[]> => (await readSuperState(brain)).containers.map((c) => c.ref);

describe('super open web', () => {
  it('refuses a page off the template: nothing opens, and the answer is the exact command to run', async () => {
    const r = await open({ ref: OLD });
    expect(r.status).toBe(409);
    const j = r.json as unknown as Refusal;
    expect(j.error).toBe('report_not_ready');
    expect(j.pages[0].fixes.map((f) => f.code)).toEqual(['no_report', 'code_in_main', 'table_in_main']);
    expect(j.pages[0].fixes[0].fix).toContain('dreamcontext report new old-report --title "Memory proposal"');
    expect(j.asIs).toBe('--as-is');
    expect(j.message).toContain('run the same command again with --as-is');
    expect(await cards()).not.toContain(OLD);
  });

  it('opens it with asIs, a page from the template, and a mockup; with no Chromium it says the look was partial', async () => {
    expect((await open({ ref: OLD, asIs: true })).status).toBe(200);
    const good = await open({ ref: GOOD });
    expect(good.status).toBe(200);
    expect(((good.json.result ?? good.json) as { check: Json }).check).toMatchObject({ rendered: false, notes: [NOT_DRAWN_NOTE] });
    expect((await open({ ref: MOCK })).status).toBe(200);
    expect(await cards()).toEqual(expect.arrayContaining([OLD, GOOD, MOCK]));
  });

  it('one page of a set is not ready: none of the set opens', async () => {
    const r = await open({ refs: [GOOD, OLD] });
    expect(r.status).toBe(409);
    expect((r.json as unknown as Refusal).pages.map((p) => p.page)).toEqual([OLD]);
    expect(await cards()).toEqual([]);
  });

  it('checkOnly answers and opens nothing', async () => {
    expect((await open({ refs: [GOOD], checkOnly: true })).status).toBe(200);
    expect((await open({ refs: [OLD], checkOnly: true })).status).toBe(409);
    expect(await cards()).toEqual([]);
  });

  it('a file that is not there is answered as before, and a bad asIs is refused', async () => {
    const r = await open({ ref: 'docs/none.html' });
    expect(r.json.error).not.toBe('report_not_ready');
    expect(((r.json.result ?? r.json) as Json).check).toBeUndefined();
    expect((await open({ ref: OLD, asIs: 'yes' })).status).toBe(400);
  });
});

describe('present, a normal chat', () => {
  it('refuses the whole set for one page, then opens it with asIs', async () => {
    const r = await present({ refs: ['docs/a.png', OLD] });
    expect(r.status).toBe(409);
    expect((r.json as unknown as Refusal).pages[0].fixes[0].fix).toContain('dreamcontext report new old-report');
    expect((r.json as unknown as Refusal).asIs).toBe('--as-is');
    expect(chatStage('chat-1', project).presentations).toEqual([]);
    expect((await present({ refs: ['docs/a.png', OLD], asIs: true })).status).toBe(200);
    expect((await present({ refs: [GOOD] })).status).toBe(200);
  });

  it('`root` names the brain of the chat\'s own project, for a normal and a Super chat', async () => {
    for (const token of [chatToken, superToken]) {
      const r = await call(handlePanelVerb as typeof handleSuperVerb, 'root', token, {});
      expect(r).toMatchObject({ status: 200, json: { result: { contextRoot: brain } } });
    }
    expect((await call(handlePanelVerb as typeof handleSuperVerb, 'root', 'f'.repeat(48), {})).status).toBe(401);
  });
});

describe('gatePages', () => {
  const ok: ReportCheck = { ok: true, blocking: [], notes: [], rendered: true };
  it('checks the very bytes of the file that opens, through a link inside the project', async () => {
    symlinkSync(join(project, GOOD), join(project, 'docs/link.html'));
    const seen: string[] = [];
    const r = await gatePages(brain, ['docs/link.html', 'https://example.com/x.html', 'docs/a.png'], async (html) => { seen.push(html); return ok; });
    expect(seen).toEqual([readFileSync(join(project, GOOD), 'utf-8')]);
    expect(r).toMatchObject({ ok: true, check: { rendered: true } });
  });
  it('leaves a link out of the project, and a set with no page, to the open itself', async () => {
    writeFileSync(join(dir, 'secret.html'), 'x');
    symlinkSync(join(dir, 'secret.html'), join(project, 'docs/out.html'));
    const never = async (): Promise<ReportCheck> => { throw new Error('read'); };
    expect(await gatePages(brain, ['docs/out.html', 'docs/a.png'], never)).toEqual({ ok: true });
  });
});
