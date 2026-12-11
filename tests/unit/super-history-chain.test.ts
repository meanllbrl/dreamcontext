// super-gecmis-kayip (owner 2026-12-11, phone Super chat: "Mesaj geçmişi kayboluyor !!!"): a context
// handoff starts a new Claude conversation in the Super's pane, and the chat showed only that one:
// the whole evening vanished and the server's English handoff note sat there as his message.
// The pane is ONE conversation: the history walks the handoff chain back (one conversation per
// page, newest first) and the handoff note is never drawn.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleAgentChatHistory } from '../../src/server/routes/agent-chat';
import { parseTranscriptHistory, isHandoffContinueText } from '../../src/lib/transcript-history';
import { handoffContinuePrompt } from '../../src/lib/context-watch';
import { withOwnerLanguage } from '../../src/lib/super/owner-language';
import { inHandoffChain, handoffPredecessor } from '../../src/lib/handoff-chain';
import { historyChatItem, isHandoffContinueText as clientIsHandoff, pageOf } from '../../dashboard/src/components/sleepy/chatSession';

const jsonl = (entries: unknown[]) => entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const FOREIGN = '44444444-4444-4444-8444-444444444444';
const user = (uuid: string, text: string, iso: string) => ({ type: 'user', uuid, timestamp: iso, message: { role: 'user', content: text } });
const reply = (text: string, iso: string) => ({ type: 'assistant', timestamp: iso, message: { role: 'assistant', content: [{ type: 'text', text }] } });

const SUPER_NOTE = withOwnerLanguage(handoffContinuePrompt({ task: 'super', title: 'Super Agent', kind: 'super' }), 'tr' as never);

describe('the handoff note is never a message of his', () => {
  it('every kind of continue turn the server writes is recognised (drift guard on the builder)', () => {
    const notes = [
      SUPER_NOTE,
      handoffContinuePrompt({ task: 'super', title: 'Super Agent', kind: 'super' }, { fallback: true }),
      handoffContinuePrompt({ task: 'job', title: 'Super child job', kind: 'job' }),
      handoffContinuePrompt({ task: 'my-task', title: 'My task' }),
    ];
    for (const n of notes) {
      expect(isHandoffContinueText(n)).toBe(true);
      expect(clientIsHandoff(n)).toBe(true);
    }
    // His own words that merely start alike stay his.
    expect(isHandoffContinueText('Handoff: bunu yarına bırakalım')).toBe(false);
    expect(clientIsHandoff('handoff nedir?')).toBe(false);
  });

  it('the transcript replay drops it; a kept copy from an older build drops it too', () => {
    const items = parseTranscriptHistory(jsonl([
      user('n1', SUPER_NOTE, '2026-12-11T19:52:10.000Z'),
      reply('Döndüm; iki iş sürüyor.', '2026-12-11T19:52:20.000Z'),
    ]));
    expect(items.map((i) => i.kind)).toEqual(['text']);
    expect(historyChatItem({ kind: 'user', text: SUPER_NOTE, at: 1 }, 'h1')).toBeNull();
    expect(historyChatItem({ kind: 'user', text: 'Selam', at: 1 }, 'h2')).not.toBeNull();
  });
});

describe('the history route walks the handoff chain', () => {
  const HOME0 = process.env.HOME;
  let home = '';
  let ctx = '';
  beforeEach(() => {
    home = join(tmpdir(), `super-history-chain-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const proj = join(home, '.claude', 'projects', '-x');
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, `${A}.jsonl`), jsonl([user('a1', 'Selam', '2026-12-11T18:37:00.000Z'), reply('Selam! Şu an çalışan iş yok.', '2026-12-11T18:37:10.000Z')]));
    writeFileSync(join(proj, `${B}.jsonl`), jsonl([user('b1', 'Nabersin', '2026-12-11T19:37:00.000Z'), reply('İyiyim, uyku bitti.', '2026-12-11T19:37:10.000Z')]));
    writeFileSync(join(proj, `${C}.jsonl`), jsonl([user('c0', SUPER_NOTE, '2026-12-11T19:52:10.000Z'), reply('Döndüm.', '2026-12-11T19:52:20.000Z')]));
    writeFileSync(join(proj, `${FOREIGN}.jsonl`), jsonl([user('f1', 'someone else', '2026-12-11T10:00:00.000Z')]));
    ctx = join(home, 'vault', '_dream_context');
    mkdirSync(join(ctx, 'state'), { recursive: true });
    writeFileSync(join(ctx, 'state', '.handoff-log.jsonl'), jsonl([
      { title: 'Super Agent', fromSession: A, toSession: B, at: 'x', consumedAt: 'x', contextTokens: 1 },
      { title: 'Super Agent', fromSession: B, toSession: C, at: 'x', consumedAt: 'x', contextTokens: 1 },
    ]));
    process.env.HOME = home;
    process.env.DREAMCONTEXT_DESKTOP = '1';
  });
  afterEach(() => { process.env.HOME = HOME0; delete process.env.DREAMCONTEXT_DESKTOP; rmSync(home, { recursive: true, force: true }); });

  async function get(q: string): Promise<{ items: Array<{ kind: string; text?: string }>; session?: string; older?: string }> {
    let body = '';
    const res = { writeHead: () => res, setHeader: () => undefined, end: (b?: string) => { body = b ?? ''; } } as unknown as ServerResponse;
    const req = { url: `/api/agent/chat-history?${q}`, headers: { host: '127.0.0.1' }, socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage;
    await handleAgentChatHistory(req, res, {}, ctx);
    return JSON.parse(body || '{}');
  }

  it('the chain helpers: a predecessor, and membership that never leaves the chain', () => {
    expect(handoffPredecessor(ctx, C)).toBe(B);
    expect(handoffPredecessor(ctx, A)).toBeNull();
    expect(inHandoffChain(ctx, C, A)).toBe(true);
    expect(inHandoffChain(ctx, C, FOREIGN)).toBe(false);
    expect(inHandoffChain(ctx, A, C)).toBe(false);
  });

  it('the current page names itself and the conversation before it; each earlier page names the next', async () => {
    const cur = await get(`claudeId=${C}`);
    expect(cur.session).toBe(C);
    expect(cur.older).toBe(B);
    // The handoff note is not in it.
    expect(cur.items.map((i) => i.text)).toEqual(['Döndüm.']);
    const b = await get(`claudeId=${C}&session=${B}`);
    expect(b.items.map((i) => i.text)).toEqual(['Nabersin', 'İyiyim, uyku bitti.']);
    expect(b.older).toBe(A);
    const a = await get(`claudeId=${C}&session=${A}`);
    expect(a.items.map((i) => i.text)).toEqual(['Selam', 'Selam! Şu an çalışan iş yok.']);
    expect(a.older).toBeUndefined();
  });

  it('only a conversation of this pane\'s own chain is served', async () => {
    expect((await get(`claudeId=${C}&session=${FOREIGN}`)).items).toEqual([]);
    expect((await get(`claudeId=${A}&session=${C}`)).items).toEqual([]);
    expect((await get(`claudeId=${C}&session=../../etc`)).items).toEqual([]);
  });

  it('an agenda line\'s earlier read goes on from the oldest page the pane holds (from=)', async () => {
    const since = Date.parse('2026-12-11T18:00:00.000Z');
    const all = await get(`claudeId=${C}&earlier=${since}`);
    expect(all.items.map((i) => i.text)).toEqual(['Selam', 'Selam! Şu an çalışan iş yok.', 'Nabersin', 'İyiyim, uyku bitti.']);
    const fromB = await get(`claudeId=${C}&earlier=${since}&from=${B}`);
    expect(fromB.items.map((i) => i.text)).toEqual(['Selam', 'Selam! Şu an çalışan iş yok.']);
    // A foreign `from` is ignored: the walk starts at the pane's own conversation.
    expect((await get(`claudeId=${C}&earlier=${since}&from=${FOREIGN}`)).items).toHaveLength(4);
  });
});

describe('the chat client keeps the earlier conversations after a handoff', () => {
  const PANE = '6f1c2e9a-a001-4a5b-8c9d-0123456789ab';
  const pages: Record<string, unknown> = {};
  let served = C;

  class FakeWebSocket {
    static OPEN = 1;
    static all: FakeWebSocket[] = [];
    readonly OPEN = 1;
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: ((e: { code: number }) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public url: string) { FakeWebSocket.all.push(this); }
    send() {}
    close() { this.readyState = 3; }
  }

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.all = [];
    const at = (iso: string) => Date.parse(iso);
    pages[A] = { items: [{ kind: 'user', text: 'Selam', at: at('2026-12-11T18:37:00Z'), uuid: 'a1' }, { kind: 'text', text: 'Selam! Şu an çalışan iş yok.', at: at('2026-12-11T18:37:10Z') }], session: A };
    pages[B] = { items: [{ kind: 'user', text: 'Nabersin', at: at('2026-12-11T19:37:00Z'), uuid: 'b1' }, { kind: 'text', text: 'İyiyim, uyku bitti.', at: at('2026-12-11T19:37:10Z') }], session: B, older: A };
    pages[C] = { items: [{ kind: 'user', text: SUPER_NOTE, at: at('2026-12-11T19:52:10Z') }, { kind: 'text', text: 'Döndüm.', at: at('2026-12-11T19:52:20Z') }], session: C, older: B };
    served = C;
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('location', { protocol: 'http:', host: '127.0.0.1:4999', assign() {} });
    vi.stubGlobal('document', {
      createElement: () => ({ className: '', remove() {}, style: {}, appendChild() {} }),
      addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', querySelector: () => null,
    });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = String(input);
      let body: unknown = { items: [] };
      if (url.includes('/agent/chat-history')) {
        const m = /[?&]session=([0-9a-f-]+)/.exec(url);
        body = m ? (pages[m[1]] ?? { items: [] }) : pages[served];
      }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const texts = (s: { getModel(): { history: Array<{ kind: string; text?: string }> } }) => s.getModel().history.map((i) => i.text ?? i.kind);

  it('a reopen after a handoff draws the earlier conversations above the fresh one, without the note', async () => {
    const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
    const s = createChatSession('demo', false, () => {}, PANE, true, '', '', '', '', false, 'basic', '', '', null, '');
    await vi.advanceTimersByTimeAsync(50);
    // The fresh conversation is short: both earlier ones come along before the first paint.
    expect(texts(s)).toEqual(['Selam', 'Selam! Şu an çalışan iş yok.', 'Nabersin', 'İyiyim, uyku bitti.', 'Döndüm.']);
    expect(s.getModel().historyMore).toBeUndefined();
    // An earlier conversation's rows are never rewind anchors.
    expect(s.getModel().history.filter((i) => (i as { uuid?: string }).uuid)).toEqual([]);
    s.dispose();
  });

  it('a long current conversation paints alone; the earlier one loads when he reads up', async () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ kind: 'text', text: `satır ${i}`, at: Date.parse('2026-12-11T19:53:00Z') + i }));
    pages[C] = { items: [...(pages[C] as { items: unknown[] }).items, ...many], session: C, older: B };
    const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
    const s = createChatSession('demo', false, () => {}, PANE, true, '', '', '', '', false, 'basic', '', '', null, '');
    await vi.advanceTimersByTimeAsync(50);
    expect(texts(s)[0]).toBe('Döndüm.');
    expect(s.getModel().historyMore).toBe(true);
    s.loadOlderHistory?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(texts(s).slice(0, 3)).toEqual(['Nabersin', 'İyiyim, uyku bitti.', 'Döndüm.']);
    expect(s.getModel().historyMore).toBe(true);
    s.loadOlderHistory?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(texts(s).slice(0, 2)).toEqual(['Selam', 'Selam! Şu an çalışan iş yok.']);
    expect(s.getModel().historyMore).toBeUndefined();
    s.dispose();
  });

  it('says where the fresh conversation opens, so the event turn before it ends there', async () => {
    const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
    const { groupSuperEventTurns } = await import('../../dashboard/src/components/sleepy/super/superHandover');
    pages[B] = { items: [...(pages[B] as { items: unknown[] }).items, { kind: 'user', text: '[super events] batch=b1\n- child c1 idle', at: Date.parse('2026-12-11T19:40:00Z') }, { kind: 'tool', toolUseId: 't1', name: 'Bash', at: Date.parse('2026-12-11T19:40:05Z') }], session: B, older: A };
    pages[C] = { items: [{ kind: 'user', text: SUPER_NOTE, at: Date.parse('2026-12-11T19:52:10Z') }, { kind: 'tool', toolUseId: 't2', name: 'Bash', at: Date.parse('2026-12-11T19:52:15Z') }, { kind: 'text', text: 'Döndüm.', at: Date.parse('2026-12-11T19:52:20Z') }], session: C, older: B };
    const s = createChatSession('demo', false, () => {}, PANE, true, '', '', '', '', false, 'basic', '', '', null, '');
    await vi.advanceTimersByTimeAsync(50);
    const m = s.getModel();
    const fresh = m.history.find((i) => i.kind === 'tool' && (i as { toolUseId?: string }).toolUseId === 't2');
    expect(fresh).toBeTruthy();
    // The fresh conversation's first row (its hidden note dropped) is the break.
    expect(m.historyBreaks).toContain(fresh!.id);
    const items = m.history as Array<{ id: string; kind: 'user' | 'text' | 'tool' | 'thinking' | 'compact'; text?: string }>;
    const without = groupSuperEventTurns(items, { ownerBatches: [], expanded: new Set() });
    const withBreaks = groupSuperEventTurns(items, { ownerBatches: [], expanded: new Set(), breaks: new Set(m.historyBreaks) });
    // Without the break the fresh session's step was filed under the earlier event; now it is not.
    expect(without.kept.map((i) => i.id)).not.toContain(fresh!.id);
    expect(withBreaks.kept.map((i) => i.id)).toContain(fresh!.id);
    expect(withBreaks.kept.map((i) => i.text)).toContain('Döndüm.');
    s.dispose();
  });

  it('a loop in the handoff log never pages a conversation twice', async () => {
    pages[A] = { ...(pages[A] as object), older: C };
    const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
    const s = createChatSession('demo', false, () => {}, PANE, true, '', '', '', '', false, 'basic', '', '', null, '');
    await vi.advanceTimersByTimeAsync(50);
    expect(texts(s)).toEqual(['Selam', 'Selam! Şu an çalışan iş yok.', 'Nabersin', 'İyiyim, uyku bitti.', 'Döndüm.']);
    expect(s.getModel().historyMore).toBeUndefined();
    s.dispose();
  });

  it('pageOf keeps only conversation ids', () => {
    expect(pageOf({ items: [], session: B, older: '../x' })).toEqual({ items: [], session: B });
    expect(pageOf(null)).toEqual({ items: [] });
  });
});
