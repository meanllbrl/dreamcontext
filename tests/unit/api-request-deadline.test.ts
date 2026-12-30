/**
 * Every request the dashboard's ApiClient sends ends (owner 2026-11-29, "bazen team üyeleri
 * yüklenmiyor"): a member's chat stayed blank and its photo grey because a request that never
 * answered kept its loading state forever. A stalled server cuts the socket at 30 s, but WebKit
 * re-sends the request twice (90 s a request, measured); six of those fill the browser's six
 * connections and every later request (a photo, the member's open) waits in the browser forever.
 *
 * Pinned here: a request with no answer fails at REQUEST_DEADLINE_MS with code `timeout` (so the
 * caller's own error path runs and the connection frees), a held route (the server's own long
 * waits) gets no deadline, and the desktop stage and the avatar draw something while they wait.
 *
 * `fetch` is stubbed: a promise that settles only when its signal aborts, like a stalled socket.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { ApiClient, RequestError, REQUEST_DEADLINE_MS, REQUEST_TIMEOUT, requestDeadlineMs } from '../../dashboard/src/api/client.js';
import { memberOpenRefusal, openMemberSuper } from '../../dashboard/src/components/sleepy/super/memberStageModel.js';

const realFetch = globalThis.fetch;
const api = new ApiClient('Acme');

/** A `fetch` that never answers; it rejects only when its signal aborts, as a browser's does. */
function stallFetch(): { calls: Array<[string, RequestInit]> } {
  const calls: Array<[string, RequestInit]> = [];
  globalThis.fetch = vi.fn((url: unknown, init?: RequestInit) => {
    calls.push([String(url), init ?? {}]);
    return new Promise<Response>((_ok, fail) => {
      init?.signal?.addEventListener('abort', () => fail(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
  }) as unknown as typeof fetch;
  return { calls };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); globalThis.fetch = realFetch; });

describe('ApiClient request deadline', () => {
  it('a GET with no answer fails with code timeout at the deadline, not before', async () => {
    const { calls } = stallFetch();
    const p = api.get('/agents');
    const seen = p.then(() => 'answered', (e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS - 1);
    expect(await Promise.race([seen, Promise.resolve('pending')])).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    const err = await seen;
    expect(err).toBeInstanceOf(RequestError);
    expect((err as RequestError).code).toBe(REQUEST_TIMEOUT);
    expect(calls[0][1].signal).toBeDefined();
  });

  it('the deadline fires before the server cuts the socket at 30 s', () => {
    expect(REQUEST_DEADLINE_MS).toBeLessThan(30_000);
  });

  it('send() ends too, as a timeout, never as an empty 200-shaped answer', async () => {
    stallFetch();
    const seen = api.send('POST', '/knowledge/x', { a: 1 }).then(() => 'answered', (e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
    expect((await seen as RequestError).code).toBe(REQUEST_TIMEOUT);
  });

  it('a body that stalls after its headers ends too (the read is inside the deadline)', async () => {
    globalThis.fetch = vi.fn(async (_u: unknown, init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: () => new Promise((_ok, fail) => {
        init?.signal?.addEventListener('abort', () => fail(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }),
    }) as unknown as Response) as unknown as typeof fetch;
    const seen = api.get('/agents').then(() => 'answered', (e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
    expect((await seen as RequestError).code).toBe(REQUEST_TIMEOUT);
  });

  it('an answer in time is untouched and clears its timer', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: 1 }) }) as unknown as Response) as unknown as typeof fetch;
    await expect(api.get('/agents')).resolves.toEqual({ ok: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a refusal keeps its status and code', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ error: 'member_off', message: 'off' }) }) as unknown as Response) as unknown as typeof fetch;
    await expect(api.post('/super/member', { slug: 'pam' })).rejects.toMatchObject({ status: 409, code: 'member_off' });
  });

  it("the server's held routes get no deadline; every other route does", () => {
    for (const p of ['/apps/requests/abc?wait=110', '/apps/x/launch', '/apps/x/call', '/apps/install', '/assistant/watch?session=a', '/agent/accounts/codex/refresh',
      '/handsfree/mac/setup', '/handsfree/mac/start', '/handsfree/mac/tunnel/fixed', '/handsfree/mac/uninstall', '/lab/sync']) {
      expect(requestDeadlineMs(p), p).toBe(0);
    }
    for (const p of ['/agents', '/super/member', '/super/state', '/agent/capabilities', '/agent/sessions', '/automations/x/thread',
      '/handsfree/mac/status', '/handsfree/mac/stop', '/handsfree/mac/qr', '/handsfree/mac/devices', '/handsfree/mac/startx', '/lab', '/lab/sync-jobs', '/lab/x']) {
      expect(requestDeadlineMs(p), p).toBe(REQUEST_DEADLINE_MS);
    }
  });

  it('every server file that lifts the 30 s cut is one the held list accounts for', () => {
    // A route the server keeps open longer (holdOpen, or a socket time of its own) and the
    // dashboard calls must be exempt in HELD_ROUTE, or its long work reports a false timeout.
    // super.ts's delegate socket is the CLI's (`super delegate`), never the dashboard's; panel.ts's
    // is the CLI's too (`present`, checking a page before it opens).
    const known = ['agent-tool-accounts.ts', 'apps-requests.ts', 'apps-share.ts', 'apps.ts', 'assistant.ts', 'handsfree-mac.ts', 'lab.ts', 'panel.ts', 'super.ts'];
    const dir = resolve(__dirname, '../../src/server/routes');
    const lifts = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => /\bholdOpen\(req\)|\b(req|res)\.setTimeout\(/.test(readFileSync(join(dir, f), 'utf-8')))
      .sort();
    expect(lifts).toEqual(known);
  });

  it('a held route still waits past the deadline', async () => {
    stallFetch();
    const seen = api.get('/apps/requests/abc?wait=110').then(() => 'answered', (e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS * 3);
    expect(await Promise.race([seen, Promise.resolve('pending')])).toBe('pending');
  });
});

describe("a member's open that never answers", () => {
  it('ends as the unreachable refusal, whose line has Retry', async () => {
    stallFetch();
    const p = openMemberSuper(api, 'pam');
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(memberOpenRefusal(r)).toBe('unreachable');
  });
});

describe('what a wait draws', () => {
  const read = (p: string) => readFileSync(resolve(__dirname, '../../dashboard/src', p), 'utf-8');

  it("the desktop stage names the member while its conversation opens, never a blank stage", () => {
    const surface = read('components/sleepy/super/SuperSurface.tsx');
    expect(surface).toMatch(/props\.page && !superSession && !member\.refusal && !remote && !props\.heldChat && <MemberOpeningLine slug=\{member\.slug\} \/>/);
    const stage = read('components/sleepy/super/MemberStage.tsx');
    expect(stage).toMatch(/export function MemberOpeningLine[\s\S]*?t\(slow \? 'superStage\.member\.openingSlow' : 'superStage\.member\.opening'\)/);
  });

  it('a photo on its way shows the figure under it, never a grey square', () => {
    const av = read('components/agents/AgentAvatar.tsx');
    expect(av).toMatch(/\{!loaded && \(last \? <img className="agent-av__last" src=\{last\} alt="" \/> : <AgentFigure slug=\{slug\} face=\{stamped\} size=\{size\} \/>\)\}/);
    expect(av).toMatch(/onLoad=\{\(\) => \{ photoLoaded\(src\); setShown\(\{ who, src \}\); \}\}/);
    expect(av).toMatch(/img\?\.complete && img\.naturalWidth > 0/);
    const css = read('components/agents/AgentAvatar.css');
    expect(css).toMatch(/\.agent-av--loading img \{[^}]*opacity: 0;/);
  });
});
