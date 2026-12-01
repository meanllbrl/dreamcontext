// A sub-agent's browser call drives the chat's own browser (one Playwright server per process),
// but its steps never reach the parent transcript. Owner 2026-11-28: "sub agent'lar da ... kendi
// browser'larını kullanabilmeliler ve biz de takip edebilmeliyiz". Its Agent call is marked
// `browses`, and that call hosts the live view (`lastBrowserToolId`), under the sub-agent card.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { lastBrowserToolId, isBrowserTool } from '../../dashboard/src/components/sleepy/chat/browserHost';

class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static all: FakeWebSocket[] = [];
  readonly OPEN = 1;
  readyState = 0;
  url: string;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor(url: string) { this.url = url; FakeWebSocket.all.push(this); }
  send(d: string) { this.sent.push(d); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
}

beforeEach(() => {
  FakeWebSocket.all = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('location', { protocol: 'http:', host: '127.0.0.1:1', assign: vi.fn() });
  vi.stubGlobal('document', {
    createElement: () => ({ className: '', remove() {}, style: {}, appendChild() {} }),
    addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', querySelector: () => null,
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ messages: [], items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
});

afterEach(() => { vi.unstubAllGlobals(); });

const toolUse = (id: string, name: string, input: unknown, parent: string | null = null) => JSON.stringify({
  type: 'assistant', parent_tool_use_id: parent, session_id: 's',
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
});

describe('lastBrowserToolId', () => {
  it('a browser tool step or a browsing Agent call, whichever is newest', () => {
    expect(isBrowserTool('mcp__playwright__browser_navigate')).toBe(true);
    expect(isBrowserTool('Agent')).toBe(false);
    const items = [
      { kind: 'tool', id: 'a', name: 'mcp__playwright__browser_navigate' },
      { kind: 'tool', id: 'b', name: 'Agent', browses: true },
      { kind: 'tool', id: 'c', name: 'Read' },
    ];
    expect(lastBrowserToolId(items)).toBe('b');
    expect(lastBrowserToolId([...items, { kind: 'tool', id: 'd', name: 'mcp__pw__browser_click' }])).toBe('d');
    expect(lastBrowserToolId([{ kind: 'tool', id: 'e', name: 'Agent' }])).toBeNull();
  });
});

describe('a sub-agent browsing in a live chat', () => {
  it('marks its Agent call, which then hosts the live view; other sub-agent calls mark nothing', async () => {
    const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
    const s = createChatSession('demo', false, () => {}, '6f1c2e9a-a001-4a5b-8c9d-0123456789ab');
    const ws = FakeWebSocket.all[0];
    ws.open();
    const send = (data: string) => ws.onmessage?.({ data });
    send(toolUse('toolu_agent1', 'Agent', { description: 'search', prompt: 'x', subagent_type: 'general-purpose' }));
    send(toolUse('toolu_sub_read', 'Read', { file_path: '/a' }, 'toolu_agent1'));
    const agentItem = () => s.getModel().items.find((i) => i.kind === 'tool' && i.toolUseId === 'toolu_agent1');
    expect(agentItem()).toMatchObject({ kind: 'tool', name: 'Agent' });
    expect((agentItem() as { browses?: boolean }).browses).toBeUndefined();
    send(toolUse('toolu_sub_nav', 'mcp__playwright__browser_navigate', { url: 'https://www.youtube.com' }, 'toolu_agent1'));
    expect((agentItem() as { browses?: boolean }).browses).toBe(true);
    // The sub-agent's own steps still stay out of the transcript.
    expect(s.getModel().items.some((i) => i.kind === 'tool' && i.toolUseId === 'toolu_sub_nav')).toBe(false);
    expect(lastBrowserToolId(s.getModel().items)).toBe(agentItem()!.id);
    s.dispose();
  });
});
