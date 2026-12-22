/**
 * A normal chat's right panel, its route layer (task normal-sohbet-super-in-sag-panelini-paylasir,
 * plan C1, C2, C4, criterion 9): `/api/panel/v/:verb` with the chat's own window token, the
 * stage resolved from the token only, project refs checked like the Super's, and the owner's
 * browser door open only to the app's own page.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { handleChatPanelBrowser, handleChatPanelState, handlePanelVerb } from '../../src/server/routes/panel.js';
import { handleSuperVerb } from '../../src/server/routes/super.js';
import { chatBrowserOp, chatStage, checkFileRef, noteChatBrowserTabs, noteChatTurnEnd, registerChatBrowser, resetChatPanelsForTests } from '../../src/server/chat-panel.js';
import type { BrowserMirror } from '../../src/server/browser-mirror.js';

type Res = ServerResponse & { status: number; json: Record<string, unknown> };

function req(o: { body?: unknown; token?: string; remote?: string; url?: string; method?: string; headers?: Record<string, string> }): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, {
    headers: { host: '127.0.0.1:4173', ...(o.token ? { 'x-dreamcontext-window-token': o.token } : {}), ...(o.headers ?? {}) },
    socket: { remoteAddress: o.remote ?? '127.0.0.1' },
    method: o.method ?? 'POST',
    url: o.url ?? '/',
  });
  setImmediate(() => { (r as unknown as PassThrough).end(o.body === undefined ? '' : JSON.stringify(o.body)); });
  return r;
}

function res(): Res {
  const out = { status: 0, json: {} } as Res;
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { setHeader: () => void }).setHeader = () => {};
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}

describe('/api/panel/v/:verb — a chat presents on its own panel only', () => {
  let dir: string;
  let project: string;
  let ctx: string;
  let tokenA = '';
  let tokenB = '';
  let superToken = '';
  const framesA: Record<string, unknown>[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'panel-route-'));
    project = join(dir, 'Orbit');
    ctx = join(project, '_dream_context');
    mkdirSync(join(ctx, 'state'), { recursive: true });
    mkdirSync(join(project, 'docs'), { recursive: true });
    writeFileSync(join(project, 'docs', 'page.html'), '<meta name="dc-page" content="mockup"><p>hi</p>');
    for (const n of ['a', 'b', 'c']) writeFileSync(join(project, 'docs', `${n}.png`), 'png');
    writeFileSync(join(dir, 'secret.png'), 'outside');
    symlinkSync(join(dir, 'secret.png'), join(project, 'docs', 'link.png'));
    process.env.DREAMCONTEXT_CHROMIUM = join(dir, 'no-chromium'); // the look itself: report-gate.test.ts
    resetWindowControl();
    resetChatPanelsForTests();
    framesA.length = 0;
    tokenA = mintWindowToken({ send: (f) => { framesA.push(f); return true; }, vault: 'Orbit', contextRoot: ctx, sessionId: 'chat-a', mode: 'basic' }).token;
    tokenB = mintWindowToken({ send: () => true, vault: 'Orbit', contextRoot: ctx, sessionId: 'chat-b', mode: 'basic' }).token;
    superToken = mintWindowToken({ send: () => true, vault: 'Orbit', contextRoot: ctx, sessionId: 'sup-1', mode: 'super' }).token;
  });
  afterEach(() => {
    delete process.env.DREAMCONTEXT_CHROMIUM;
    resetWindowControl();
    resetChatPanelsForTests();
    rmSync(dir, { recursive: true, force: true });
  });

  async function verb(v: string, token: string | undefined, body: unknown = {}, remote?: string): Promise<Res> {
    const out = res();
    await handlePanelVerb(req({ body, token, remote }), out, { verb: v });
    return out;
  }

  it('refuses no token, an unknown token and a remote caller', async () => {
    expect((await verb('present', undefined, { refs: ['docs/page.html'] })).status).toBe(401);
    expect((await verb('present', 'f'.repeat(48), { refs: ['docs/page.html'] })).status).toBe(401);
    expect((await verb('present', tokenA, { refs: ['docs/page.html'] }, '10.0.0.5')).status).toBe(403);
  });

  it('sends a Super chat to its own verbs (409 super_chat)', async () => {
    const r = await verb('present', superToken, { refs: ['docs/page.html'] });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('super_chat');
  });

  it('a normal chat\'s token does not reach the Super verbs', async () => {
    const out = res();
    await handleSuperVerb(req({ body: {}, token: tokenA }), out, { verb: 'state' });
    expect(out.status).toBe(403);
  });

  it('presents files as ONE tab on the token\'s chat, pushed down its socket; chat B sees none of it', async () => {
    const r = await verb('present', tokenA, { refs: ['docs/a.png', 'docs/b.png', './docs/c.png'], title: 'Homepage variants', titles: ['A · Hero', 'B · Proof'] });
    expect(r.status).toBe(200);
    const presented = (r.json.result as { presented: { count: number; title: string; kinds: string[] } }).presented;
    expect(presented).toMatchObject({ count: 3, title: 'Homepage variants', kinds: ['image', 'image', 'image'] });
    const st = chatStage('chat-a');
    expect(st.presentations).toHaveLength(1);
    expect(st.presentations[0].cards.map((c) => c.title)).toEqual(['A · Hero', 'B · Proof', 'c']);
    expect(framesA.some((f) => f.subtype === 'chat_panel')).toBe(true);
    expect(chatStage('chat-b').presentations).toHaveLength(0);
    // B's own state never shows A's, and a body field cannot name another chat.
    const b = await verb('state', tokenB, { chat: 'chat-a' });
    expect((b.json.result as { presentations: unknown[] }).presentations).toHaveLength(0);
  });

  it('the same set again replaces its older tab', async () => {
    await verb('present', tokenA, { refs: ['docs/page.html'] });
    await verb('present', tokenA, { refs: ['docs/page.html'] });
    expect(chatStage('chat-a').presentations).toHaveLength(1);
  });

  it('refuses a ref outside the project, a .. step, an absolute path and a symlink, all or nothing', async () => {
    for (const ref of ['../secret.png', 'docs/../../secret.png', join(dir, 'secret.png'), 'docs/link.png', 'docs/missing.png', 'docs/x.exe']) {
      const r = await verb('present', tokenA, { refs: ['docs/a.png', ref] });
      expect(r.status, ref).toBe(400);
      expect(r.json.error, ref).toBe('invalid_ref');
    }
    expect(chatStage('chat-a').presentations).toHaveLength(0);
  });

  it('a web address goes to the Browser tab: no browser yet = 409 no_browser with what to do; this app\'s own ports refused', async () => {
    const r = await verb('present', tokenA, { refs: ['https://example.com'] });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('no_browser');
    expect(String(r.json.todo)).toMatch(/browser_navigate/);
    const mixed = await verb('present', tokenA, { refs: ['https://example.com', 'docs/a.png'] });
    expect(mixed.status).toBe(400);
  });

  it('a web address navigates the chat\'s running browser and marks the Browser tab', async () => {
    const calls: Array<[string, unknown]> = [];
    const mirror = { shownPage: () => ({ id: 't1' }), command: async (m: string, p: unknown) => { calls.push([m, p]); return {}; }, setFast: () => {} } as unknown as BrowserMirror;
    registerChatBrowser('chat-a', mirror, () => false);
    const r = await verb('present', tokenA, { refs: ['https://example.com/x'] });
    expect(r.status).toBe(200);
    expect(calls[0]).toEqual(['Page.navigate', { url: 'https://example.com/x' }]);
    expect(chatStage('chat-a').browserAt).toBeGreaterThan(0);
    // Chat B's present never drives A's browser.
    expect((await verb('present', tokenB, { refs: ['https://example.com/y'] })).status).toBe(409);
    expect(calls).toHaveLength(1);
  });

  it('a web address before the agent\'s first browser call attaches the chat\'s Chrome when it runs', async () => {
    let page: { id: string } | null = null;
    const calls: string[] = [];
    const mirror = {
      shownPage: () => page,
      attachNow: async () => { page = { id: 't1' }; return true; },
      command: async (m: string) => { calls.push(m); return {}; },
      setFast: () => {},
    } as unknown as BrowserMirror;
    registerChatBrowser('chat-a', mirror, () => false);
    expect((await verb('present', tokenA, { refs: ['https://example.com/x'] })).status).toBe(200);
    expect(calls).toEqual(['Page.navigate']);
  });

  it('no Chrome to attach to: the owner\'s Browser tab ops answer no_browser, never a silent no-op', async () => {
    const mirror = { shownPage: () => null, attachNow: async () => false, command: async () => null, setFast: () => {} } as unknown as BrowserMirror;
    registerChatBrowser('chat-a', mirror, () => false);
    const r = await chatBrowserOp('chat-a', { op: 'navigate', url: 'https://example.com' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('no_browser');
  });

  it('the Browser tab\'s viewport draws the page at the window\'s ratio and captures the pane in device pixels; a tab shown later gets the same', async () => {
    // Owner 2026-11-30: the chat's own browser stayed 1x and soft after the Super panel's was fixed.
    const calls: Array<[string, unknown]> = [];
    const captures: unknown[] = [];
    let tab = 't1';
    const mirror = {
      shownPage: () => ({ id: tab }), shownTab: () => tab,
      command: async (m: string, p: unknown) => { calls.push([m, p]); return {}; },
      setCapture: (c: unknown) => { captures.push(c); }, setFast: () => {},
    } as unknown as BrowserMirror;
    registerChatBrowser('chat-a', mirror, () => false);
    noteChatBrowserTabs('chat-a', mirror);
    expect(calls).toHaveLength(0);
    expect((await chatBrowserOp('chat-a', { op: 'viewport', width: 430, height: 760, scale: 2 })).status).toBe(200);
    expect(calls).toEqual([['Emulation.setDeviceMetricsOverride', { width: 430, height: 760, deviceScaleFactor: 2, mobile: false }]]);
    expect(captures).toEqual([{ width: 860, height: 1520, quality: 80, moving: { width: 430, height: 760 } }]);
    // The same tab again: nothing re-sent. The agent's new tab: sized like the last.
    noteChatBrowserTabs('chat-a', mirror);
    expect(calls).toHaveLength(1);
    tab = 't2';
    noteChatBrowserTabs('chat-a', mirror);
    await new Promise((r) => setImmediate(r));
    expect(calls).toHaveLength(2);
    expect(captures).toHaveLength(2);
    // A displaced process's mirror never sizes this chat's browser.
    tab = 't3';
    noteChatBrowserTabs('chat-a', { ...mirror } as BrowserMirror);
    expect(calls).toHaveLength(2);
    // No ratio from an older window: 1x, captured at its CSS size.
    await chatBrowserOp('chat-a', { op: 'viewport', width: 800, height: 600 });
    expect(calls[calls.length - 1][1]).toEqual({ width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
    expect(captures[captures.length - 1]).toEqual({ width: 800, height: 600, quality: 80 });
  });

  it('an attach that would poll the port for its long window gives up within the request budget', async () => {
    const mirror = { shownPage: () => null, attachNow: () => new Promise<boolean>(() => { /* Chrome never comes up */ }), command: async () => null, setFast: () => {} } as unknown as BrowserMirror;
    registerChatBrowser('chat-a', mirror, () => false);
    const t0 = Date.now();
    const r = await chatBrowserOp('chat-a', { op: 'viewport', width: 800, height: 600 });
    expect(r.status).toBe(409);
    expect(Date.now() - t0).toBeLessThan(2500);
  });

  it('a ✕ mid-call waits for the turn end, from the process that registered it, and any later op cancels it', async () => {
    let busy = true;
    const calls: string[] = [];
    const mirror = { shownPage: () => ({ id: 't1' }), attachNow: async () => true, command: async (m: string) => { calls.push(m); return {}; }, setFast: () => {} } as unknown as BrowserMirror;
    const older = { shownPage: () => null } as unknown as BrowserMirror;
    registerChatBrowser('chat-a', mirror, () => busy);
    expect((await chatBrowserOp('chat-a', { op: 'close' })).body.closing).toBe('after_agent');
    noteChatTurnEnd('chat-a', mirror); // still busy: nothing
    busy = false;
    noteChatTurnEnd('chat-a', older); // a displaced process: nothing
    expect(calls).toEqual([]);
    noteChatTurnEnd('chat-a', mirror);
    expect(calls).toEqual(['Browser.close']);
    // ✕ mid-call, then he uses the browser again: the close is cancelled.
    calls.length = 0;
    busy = true;
    await chatBrowserOp('chat-a', { op: 'close' });
    await chatBrowserOp('chat-a', { op: 'nav', to: 'reload' });
    busy = false;
    noteChatTurnEnd('chat-a', mirror);
    expect(calls).toEqual(['Page.reload']);
  });

  it('close takes one presentation or all', async () => {
    const p = await verb('present', tokenA, { refs: ['docs/page.html'] });
    await verb('present', tokenA, { refs: ['docs/a.png'] });
    const id = (p.json.result as { presented: { id: string } }).presented.id;
    expect((await verb('close', tokenA, { tab: id })).json.result).toEqual({ ok: true, closed: 1 });
    expect((await verb('close', tokenA, { tab: '../x' })).status).toBe(400);
    expect((await verb('close', tokenA, {})).json.result).toEqual({ ok: true, closed: 1 });
    expect(chatStage('chat-a').presentations).toHaveLength(0);
  });

  it('the window\'s state route reads this project\'s chat; a bad id is refused', async () => {
    await verb('present', tokenA, { refs: ['docs/page.html'] });
    const out = res();
    await handleChatPanelState(req({ method: 'GET', url: '/api/chat-panel/state?chat=chat-a' }), out, {}, ctx);
    expect(out.status).toBe(200);
    expect((out.json.stage as { presentations: unknown[] }).presentations).toHaveLength(1);
    const other = res();
    await handleChatPanelState(req({ method: 'GET', url: '/api/chat-panel/state?chat=chat-a' }), other, {}, join(dir, 'Other', '_dream_context'));
    expect(other.status).toBe(400);
    const bad = res();
    await handleChatPanelState(req({ method: 'GET', url: '/api/chat-panel/state?chat=../../x' }), bad, {}, ctx);
    expect(bad.status).toBe(400);
  });

  it('owner input into a chat\'s browser: 403 off the app\'s own page', async () => {
    const out = res();
    await handleChatPanelBrowser(req({ body: { chat: 'chat-a', op: 'close' } }), out, {}, ctx);
    expect(out.status).toBe(403);
    expect(out.json.error).toBe('owner_page_only');
  });
});

describe('checkFileRef', () => {
  it('accepts a project file and names its kind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'panel-ref-'));
    try {
      mkdirSync(join(dir, 'w'));
      writeFileSync(join(dir, 'w', 'flow.excalidraw.md'), '#');
      writeFileSync(join(dir, 'w', 'notes.md'), '#');
      expect(checkFileRef(dir, 'w/flow.excalidraw.md')).toEqual({ ok: true, path: 'w/flow.excalidraw.md', kind: 'board' });
      expect(checkFileRef(dir, 'w/notes.md')).toEqual({ ok: true, path: 'w/notes.md', kind: 'md' });
      expect(checkFileRef(dir, 'w\\notes.md').ok).toBe(false);
      expect(checkFileRef(dir, 'w//notes.md').ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
