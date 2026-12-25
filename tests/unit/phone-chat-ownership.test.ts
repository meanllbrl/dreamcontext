// Mac mode, server side of AC8 (takeover without ping-pong) and AC11 (revocation by SOCKET).
// A chat child runs in this process for the desktop window; the phone adopts it through the
// same registry. Ownership follows the socket bound RIGHT NOW: a phone socket makes its device
// the owner, a desktop socket clears it. Automatic (passive) opens never evict a live holder;
// since 2026-12-20 nobody is shut out either: a second screen joins as a peer, reads the chat
// live and can write, and its first message makes it the holder (lib/handsfree/mac/peers.ts).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const spawned: FakeChild[] = [];
let nextPid = 616000;

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(), end: vi.fn(), on: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
  pid = nextPid++;
  args: unknown[] = [];
  print(obj: unknown): void { this.stdout.emit('data', Buffer.from(JSON.stringify(obj) + '\n')); }
}

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: vi.fn((...args: unknown[]) => {
      const child = new FakeChild();
      child.args = args;
      spawned.push(child);
      return child as unknown as import('node:child_process').ChildProcess;
    }),
  };
});

/** What macOS says about memory: 1 fine, 2 short, 4 critical (null = could not ask). */
const pressure: { level: number | null } = { level: null };
vi.mock('../../src/lib/heat.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/lib/heat.js')>(),
  readMemoryPressure: async () => pressure.level,
}));

const { startChatSession, tagDeviceSocket, tagSocketPage, passiveAdopt, releasePhoneSessions, DEVICE_REVOKED_CLOSE } = await import('../../src/server/routes/agent-chat.js');
const { findLiveChat, DETACH_IDLE_MS, PHONE_KEEP_MS } = await import('../../src/server/routes/agent-chat-live.js');
const { HandsfreeAuth, hashPassphrase, setMacHandsfreeAuthForTests, sha256Hex } = await import('../../src/server/handsfree-auth.js');
const { HOLDER_PROBE_MS, MAC_CLOSE_MODE_ENDED, MAC_CLOSE_TAKEN_OVER } = await import('../../src/lib/handsfree/mac/contract.js');

class FakeWs extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  /** A live client answers pings; a half-open one (network gone without a FIN) never does. */
  alive = true;
  send = vi.fn();
  close = vi.fn((code?: number) => { void code; if (this.readyState === 1) { this.readyState = 3; this.emit('close'); } });
  ping = vi.fn(() => { if (this.alive) queueMicrotask(() => this.emit('pong')); });
  terminate = vi.fn(() => { this.readyState = 3; this.emit('close'); });
  drop(): void { this.readyState = 3; this.emit('close'); }
  frames(): Array<Record<string, unknown>> {
    return this.send.mock.calls.map(([raw]) => { try { return JSON.parse(String(raw)) as Record<string, unknown>; } catch { return {}; } });
  }
  closedWith(code: number): boolean { return this.close.mock.calls.some((c) => c[0] === code); }
}
const asWs = (ws: FakeWs) => ws as unknown as import('ws').WebSocket;

let dir: string;
let mac: InstanceType<typeof HandsfreeAuth>;
let killSpy: ReturnType<typeof vi.spyOn>;
// The chat reads the machine's account register; a test run on a Mac whose accounts need a
// switch must not move the chat to another child (0.40.5): an empty HOME has no accounts.
const realHome = process.env.HOME;
let groupSignals: Array<[number, string]>;
const flush = () => new Promise((r) => setTimeout(r, 20));
/** Chat children only (an account probe like `claude auth status` is not a chat spawn). */
const chatSpawns = () => spawned.filter((c) => JSON.stringify(c.args).includes('stream-json')).length;
const cut = (child: FakeChild) => groupSignals.some(([pid, sig]) => pid === -child.pid && sig === 'SIGTERM');
const adoptions = (ws: FakeWs) => ws.frames().filter((f) => f.subtype === 'reattached' && f.adopted === true).length;

function phoneSocket(deviceId: string): FakeWs {
  const ws = new FakeWs();
  tagDeviceSocket(ws, { store: 'mac', idHash: sha256Hex(deviceId) });
  return ws;
}

/** A pinned chat the DESKTOP window started (its socket is untagged). */
function desktopChat(opts: { prompt?: string } = {}): { ws: FakeWs; child: FakeChild; id: string } {
  const ws = new FakeWs();
  const id = randomUUID();
  startChatSession(asWs(ws), join(dir, 'proj'), {
    bypass: false, sessionId: id, resumeId: '', model: '', effort: '', mode: 'basic', account: '',
    initialPrompt: opts.prompt ?? '', deferPrompt: false,
  });
  return { ws, child: spawned[spawned.length - 1], id };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'phone-own-'));
  process.env.HOME = join(dir, 'home');
  mac = new HandsfreeAuth({ dir });
  mac.store.setPassphrase(await hashPassphrase('a b c d e f'));
  setMacHandsfreeAuthForTests(mac);
  spawned.length = 0;
  const dead = new Set<number>();
  groupSignals = [];
  killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
    if (sig === 0 || sig === undefined) {
      if (dead.has(Math.abs(pid))) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      return true;
    }
    groupSignals.push([pid, String(sig)]);
    dead.add(Math.abs(pid));
    return true;
  }) as typeof process.kill);
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  for (const c of spawned) c.emit('close', 0);
  killSpy.mockRestore();
  setMacHandsfreeAuthForTests(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('one chat, every screen writes (owner 2026-12-20)', () => {
  const typed = (child: FakeChild, text: string) => child.stdin.write.mock.calls.some((c) => String(c[0]).includes(text));
  const echoes = (ws: FakeWs, text: string) => ws.frames().some((f) => f.subtype === 'owner_echo' && f.text === text);

  it('the phone opens a chat the Mac holds: it joins beside it, writes, and its words reach the CLI and the Mac', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('peered');
    expect(phone.close).not.toHaveBeenCalled();
    phone.emit('message', JSON.stringify({ type: 'user', text: 'from the phone' }));
    await flush(); await flush();
    expect(typed(d.child, 'from the phone')).toBe(true);
    expect(echoes(d.ws, 'from the phone')).toBe(true);
    // The phone drives it now; the Mac stays open beside it and still writes.
    expect(d.ws.close).not.toHaveBeenCalled();
    d.ws.emit('message', JSON.stringify({ type: 'user', text: 'from the mac' }));
    await flush(); await flush();
    expect(typed(d.child, 'from the mac')).toBe(true);
    expect(echoes(phone, 'from the mac')).toBe(true);
    expect(chatSpawns()).toBe(1);
  });

  it('a message from the other screen while a turn runs goes into that turn (no new process, no refusal)', async () => {
    const d = desktopChat({ prompt: 'long job' });
    const phone = phoneSocket(mac.store.createDevice());
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('peered');
    expect(phone.frames()).toContainEqual({ type: '_meta', subtype: 'reattached', adopted: true, busy: true });
    phone.emit('message', JSON.stringify({ type: 'user', text: 'mid-turn note' }));
    await flush(); await flush();
    expect(typed(d.child, 'mid-turn note')).toBe(true);
    expect(chatSpawns()).toBe(1);
  });

  it('a phone beside the Mac gets its link check answered, and that never moves the chat', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('peered');
    phone.emit('message', JSON.stringify({ type: 'app_ping', n: 7 }));
    expect(phone.frames().filter((f) => f.subtype === 'app_pong')).toEqual([{ type: '_meta', subtype: 'app_pong', n: 7 }]);
    expect(findLiveChat(d.id)!.holder!()).toBe(asWs(d.ws));
  });

  it('a message said again on the next socket is taken once, whichever copy comes first', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('peered');
    const heard = (text: string) => d.child.stdin.write.mock.calls.filter((c) => String(c[0]).includes(text)).length;
    const say = (ws: FakeWs, type: string, text: string, sayId: string) => ws.emit('message', JSON.stringify({ type, text, sayId }));
    const said = (ws: FakeWs, id: string) => ws.frames().filter((f) => f.subtype === 'said' && f.id === id).length;
    const [a, b] = [randomUUID(), randomUUID()];
    // The first copy died with its socket: the second is the message.
    say(phone, 'user_again', 'yolda kalan', a);
    await flush();
    expect(heard('yolda kalan')).toBe(1);
    expect(said(phone, a)).toBe(1);
    // It had arrived after all, late and on the older socket: only answered, shown nowhere twice.
    say(d.ws, 'user', 'yolda kalan', a);
    say(phone, 'user', 'varmıştı', b);
    say(phone, 'user_again', 'varmıştı', b);
    await flush();
    expect(heard('yolda kalan')).toBe(1);
    expect(heard('varmıştı')).toBe(1);
    expect(d.ws.frames().filter((f) => f.subtype === 'owner_echo' && f.text === 'varmıştı')).toHaveLength(1);
    expect(said(phone, b)).toBe(2);
  });

  it('a Stop said after a repeated message never passes it; an ordinary Stop never waits', async () => {
    const d = desktopChat();
    expect(d.ws.frames()).toContainEqual({ type: '_meta', subtype: 'said' });
    const order = () => d.child.stdin.write.mock.calls.map((c) => String(c[0])).map((w) => (w.includes('"interrupt"') ? 'stop' : w.includes('önce bu') ? 'words' : '')).filter(Boolean);
    d.ws.emit('message', JSON.stringify({ type: 'interrupt' }));
    expect(order()).toEqual(['stop']);
    d.child.stdout.emit('data', Buffer.from(`${JSON.stringify({ type: 'result' })}\n`));
    d.ws.emit('message', JSON.stringify({ type: 'user_again', text: 'önce bu', sayId: randomUUID() }));
    d.ws.emit('message', JSON.stringify({ type: 'interrupt' }));
    await flush();
    expect(order()).toEqual(['stop', 'words', 'stop']);
    d.child.stdout.emit('data', Buffer.from(`${JSON.stringify({ type: 'result' })}\n`));
  });

  it('the holder closes its tab: the open peer holds the chat and it keeps running', async () => {
    const d = desktopChat({ prompt: 'long job' });
    const phone = phoneSocket(mac.store.createDevice());
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('peered');
    d.ws.emit('message', JSON.stringify({ type: 'end' }));
    d.ws.drop();
    expect(d.child.stdin.end).not.toHaveBeenCalled();
    d.child.print({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'still here' }] } });
    expect(phone.frames().some((f) => f.type === 'assistant')).toBe(true);
    expect(findLiveChat(d.id)!.holder!()).toBe(asWs(phone));
  });

  it('a respawn in place (account, mode, Resume) ends the chat even with the phone open: it is never handed to the phone', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('peered');
    d.ws.emit('message', JSON.stringify({ type: 'end', respawn: true }));
    d.ws.drop();
    expect(d.child.stdin.end).toHaveBeenCalled();
    expect(phone.close).toHaveBeenCalled();
    expect(findLiveChat(d.id)?.holder?.() ?? null).not.toBe(asWs(phone));
  });

  it('the phone starts a turn and the Mac then writes into it: signing the phone out still cuts that turn', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    phone.emit('message', JSON.stringify({ type: 'user', text: 'phone job' }));
    await flush();
    d.ws.emit('message', JSON.stringify({ type: 'user', text: 'mac note' }));
    await flush();
    expect(findLiveChat(d.id)!.holder!()).toBe(asWs(d.ws));
    mac.store.revokeAllLocal();
    await flush();
    expect(cut(d.child)).toBe(true);
  });

  it('a handed-over Super child never passes to a phone peer: the phone is told, a Mac peer may take it', async () => {
    const { SUPER_STATE_REL, readSuperState, resetSuperIndex } = await import('../../src/lib/super/store.js');
    const { emptySuperState } = await import('../../src/lib/super/types.js');
    const { MAC_CLOSE_HANDED_OVER } = await import('../../src/lib/handsfree/mac/contract.js');
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('peered');
    const desk2 = new FakeWs();
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(desk2))).toBe('peered');
    const root = join(dir, 'proj', '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    resetSuperIndex();
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: 'sess-super', enabled: true,
      children: { [d.id]: { sessionId: d.id, brief: 'job', adopted: true, startedAt: 1 } } }));
    await readSuperState(root);
    // The phone's own words into it are refused too.
    phone.emit('message', JSON.stringify({ type: 'user', text: 'phone into child' }));
    await flush();
    expect(phone.closedWith(MAC_CLOSE_HANDED_OVER)).toBe(true);
    expect(d.child.stdin.write.mock.calls.some((c) => String(c[0]).includes('phone into child'))).toBe(false);
    d.ws.drop();
    expect(findLiveChat(d.id)!.holder!()).toBe(asWs(desk2));
    resetSuperIndex();
  });

  it('the Mac is only a peer and restarts the chat (mode, account, Resume): the old process ends, it is not left on the phone', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('peered');
    phone.emit('message', JSON.stringify({ type: 'user', text: 'phone leads' }));
    await flush(); await flush();
    expect(findLiveChat(d.id)!.holder!()).toBe(asWs(phone));
    d.ws.emit('message', JSON.stringify({ type: 'end', respawn: true }));
    d.ws.drop();
    expect(d.child.stdin.end).toHaveBeenCalled();
    expect(phone.close).toHaveBeenCalled();
  });

  it('a peer answers a card: it goes in once, the chat does not move, the other screen drops its card; a second answer is dropped', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('peered');
    d.child.print({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } });
    expect(phone.frames().some((f) => f.type === 'control_request' && f.request_id === 'r1')).toBe(true);
    const answers = () => d.child.stdin.write.mock.calls.filter((c) => String(c[0]).includes('"request_id":"r1"')).length;
    phone.emit('message', JSON.stringify({ type: 'answer', requestId: 'r1', behavior: 'allow' }));
    await flush();
    expect(answers()).toBe(1);
    expect(findLiveChat(d.id)!.holder!()).toBe(asWs(d.ws));
    expect(d.ws.frames().some((f) => f.type === 'control_cancel_request' && f.request_id === 'r1')).toBe(true);
    phone.emit('message', JSON.stringify({ type: 'answer', requestId: 'r1', behavior: 'allow' }));
    await flush();
    expect(answers()).toBe(1);
  });

  it('a signed-out phone peer is closed by the revocation walk before it could take the chat', async () => {
    const { revokeStaleDeviceSessions } = await import('../../src/server/routes/agent-chat.js');
    const d = desktopChat();
    const id = mac.store.createDevice();
    const phone = phoneSocket(id);
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('peered');
    mac.store.revokeAllLocal();
    revokeStaleDeviceSessions();
    expect(phone.closedWith(DEVICE_REVOKED_CLOSE)).toBe(true);
    d.ws.drop();
    expect(findLiveChat(d.id)!.holder!()).toBe(null);
  });
});

describe('AC8 takeover (server side)', () => {
  it('the phone adopts a running desktop chat with zero spawns; the desktop stays on as a peer, both read the turn', () => {
    const d = desktopChat({ prompt: 'long job' });
    const phone = phoneSocket(mac.store.createDevice());
    expect(findLiveChat(d.id)!.adopt(asWs(phone), 'takeover')).toBe(true);
    expect(chatSpawns()).toBe(1);
    expect(d.ws.close).not.toHaveBeenCalled();
    expect(d.ws.terminate).not.toHaveBeenCalled();
    expect(phone.frames()).toContainEqual({ type: '_meta', subtype: 'reattached', adopted: true, busy: true });
    d.child.print({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'still running' }] } });
    expect(phone.frames().some((f) => f.type === 'assistant')).toBe(true);
    expect(d.ws.frames().some((f) => f.type === 'assistant')).toBe(true);
    // An explicit open from the Mac again: the phone is the peer now, never closed.
    const desk2 = new FakeWs();
    expect(findLiveChat(d.id)!.adopt(asWs(desk2), 'takeover')).toBe(true);
    expect(phone.close).not.toHaveBeenCalled();
    expect(chatSpawns()).toBe(1);
  });

  it('a passive open against a LIVE holder evicts nobody and is not turned away: it joins as a peer', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    // The desktop reloads / reconnects on its backoff: passive, the phone still answers pings.
    const desk2 = new FakeWs();
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(desk2))).toBe('peered');
    expect(desk2.closedWith(MAC_CLOSE_TAKEN_OVER)).toBe(false);
    expect(desk2.frames()).toContainEqual({ type: '_meta', subtype: 'reattached', adopted: true, busy: false });
    expect(phone.close).not.toHaveBeenCalled();
    expect(phone.terminate).not.toHaveBeenCalled();
  });

  it('both clients connected: repeated passive opens never move the chat (adoption count stays 1)', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    for (let i = 0; i < 3; i++) {
      const again = new FakeWs();
      expect(await passiveAdopt(findLiveChat(d.id)!, asWs(again))).toBe('peered');
      // A peer's own housekeeping frames (visibility, focus) never move the chat.
      again.emit('message', JSON.stringify({ type: 'visibility', visible: true }));
      again.emit('message', JSON.stringify({ type: 'focus' }));
    }
    expect(adoptions(phone)).toBe(1);
    expect(phone.readyState).toBe(1);
    d.child.print({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'to the holder' }] } });
    expect(phone.frames().some((f) => f.type === 'assistant')).toBe(true);
  });

  it('a holder whose network dropped WITHOUT a FIN gets no pong: the passive open adopts after HOLDER_PROBE_MS, no 4409', async () => {
    vi.useFakeTimers();
    try {
      const d = desktopChat();
      const phone = phoneSocket(mac.store.createDevice());
      findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
      phone.alive = false; // half-open: still "open" to the server, never answers
      const phone2 = phoneSocket(mac.store.createDevice());
      const p = passiveAdopt(findLiveChat(d.id)!, asWs(phone2));
      await vi.advanceTimersByTimeAsync(HOLDER_PROBE_MS - 1);
      expect(adoptions(phone2)).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toBe('adopted');
      expect(adoptions(phone2)).toBe(1);
      expect(phone2.closedWith(MAC_CLOSE_TAKEN_OVER)).toBe(false);
      expect(phone.terminate).toHaveBeenCalled();
      expect(chatSpawns()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a page picks between its own two sockets: the new one takes the chat on its first frame, never on a timer; another screen still gets the probe', async () => {
    vi.useFakeTimers();
    try {
      const d = desktopChat();
      const old = phoneSocket(mac.store.createDevice());
      tagSocketPage(old, 'pageaaaa');
      findLiveChat(d.id)!.adopt(asWs(old), 'takeover');
      old.alive = false;
      const next = phoneSocket(mac.store.createDevice());
      tagSocketPage(next, 'pageaaaa');
      const p = passiveAdopt(findLiveChat(d.id)!, asWs(next));
      // However long the old one is silent, the page may still write into it.
      await vi.advanceTimersByTimeAsync(HOLDER_PROBE_MS * 2);
      expect(old.terminate).not.toHaveBeenCalled();
      expect(adoptions(next)).toBe(0);
      next.emit('message', JSON.stringify({ type: 'app_ping', n: 1 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(await p).toBe('adopted');
      expect(old.terminate).toHaveBeenCalled();
      next.alive = false;
      const other = phoneSocket(mac.store.createDevice());
      tagSocketPage(other, 'pagebbbb');
      const p2 = passiveAdopt(findLiveChat(d.id)!, asWs(other));
      await vi.advanceTimersByTimeAsync(HOLDER_PROBE_MS - 1);
      expect(adoptions(other)).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p2).toBe('adopted');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a page that kept its old socket after all: closing the new one leaves the chat where it was', async () => {
    const d = desktopChat();
    const old = phoneSocket(mac.store.createDevice());
    tagSocketPage(old, 'pageaaaa');
    findLiveChat(d.id)!.adopt(asWs(old), 'takeover');
    const next = phoneSocket(mac.store.createDevice());
    tagSocketPage(next, 'pageaaaa');
    const p = passiveAdopt(findLiveChat(d.id)!, asWs(next));
    await flush();
    old.emit('message', JSON.stringify({ type: 'user', text: 'on the old one' }));
    next.drop();
    expect(await p).toBe('aborted');
    expect(old.terminate).not.toHaveBeenCalled();
    await flush();
    expect(d.child.stdin.write.mock.calls.some((c) => String(c[0]).includes('on the old one'))).toBe(true);
  });

  it('an idle chat a phone left stays ready while memory is fine, ends when it is short, and after 2 h either way', async () => {
    vi.useFakeTimers();
    try {
      const leave = () => {
        const d = desktopChat();
        const phone = phoneSocket(mac.store.createDevice());
        findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
        d.ws.drop();
        phone.drop();
        return d;
      };
      pressure.level = 1;
      const kept = leave();
      await vi.advanceTimersByTimeAsync(DETACH_IDLE_MS * 3);
      expect(kept.child.stdin.end).not.toHaveBeenCalled();
      pressure.level = 2;
      await vi.advanceTimersByTimeAsync(DETACH_IDLE_MS);
      expect(kept.child.stdin.end).toHaveBeenCalledTimes(1);
      pressure.level = 1;
      const long = leave();
      await vi.advanceTimersByTimeAsync(PHONE_KEEP_MS + DETACH_IDLE_MS);
      expect(long.child.stdin.end).toHaveBeenCalledTimes(1);
      // A chat the Mac itself left keeps the 15 minutes it always had.
      const desk = desktopChat();
      desk.ws.drop();
      await vi.advanceTimersByTimeAsync(DETACH_IDLE_MS);
      expect(desk.child.stdin.end).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a detached child is adopted at once by a passive open (no probe)', async () => {
    const d = desktopChat();
    d.ws.drop();
    const phone = phoneSocket(mac.store.createDevice());
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(phone))).toBe('adopted');
    expect(adoptions(phone)).toBe(1);
  });

  it('two passive opens fired at once against a half-open holder: exactly one adopts, no live holder evicted', async () => {
    const d = desktopChat();
    d.ws.alive = false;
    const a = new FakeWs();
    const b = phoneSocket(mac.store.createDevice());
    const results = await Promise.all([passiveAdopt(findLiveChat(d.id)!, asWs(a)), passiveAdopt(findLiveChat(d.id)!, asWs(b))]);
    expect(results.filter((r) => r === 'adopted')).toHaveLength(1);
    expect(results.filter((r) => r === 'peered')).toHaveLength(1);
    const winner = results[0] === 'adopted' ? a : b;
    expect(winner.readyState).toBe(1);
    expect(winner.close).not.toHaveBeenCalled();
    // Only the dead holder was put down; the ping probe shared one ping.
    expect(d.ws.terminate).toHaveBeenCalledTimes(1);
  }, 10_000);

  it('a frame the client sends DURING the probe is held and reaches the chat after the adopt (never dropped)', async () => {
    const d = desktopChat();
    d.ws.alive = false; // half-open holder: the probe waits its full HOLDER_PROBE_MS
    const phone = phoneSocket(mac.store.createDevice());
    const p = passiveAdopt(findLiveChat(d.id)!, asWs(phone));
    await new Promise((r) => setTimeout(r, 50));
    phone.emit('message', JSON.stringify({ type: 'user', text: 'typed during the probe' }));
    expect(await p).toBe('adopted');
    await flush();
    await flush();
    expect(d.child.stdin.write.mock.calls.some((c) => String(c[0]).includes('typed during the probe'))).toBe(true);
  }, 10_000);

  it('a protocol error on the passive socket (during the probe, and after it joined as a peer) never throws', async () => {
    const d = desktopChat();
    d.ws.alive = false;
    const probing = new FakeWs();
    const p = passiveAdopt(findLiveChat(d.id)!, asWs(probing));
    expect(() => probing.emit('error', new Error('MASK must be set'))).not.toThrow();
    probing.drop();
    expect(await p).toBe('aborted');
    const live = desktopChat();
    const loser = new FakeWs();
    expect(await passiveAdopt(findLiveChat(live.id)!, asWs(loser))).toBe('peered');
    expect(() => loser.emit('error', new Error('invalid UTF-8'))).not.toThrow();
  }, 10_000);

  it('a new socket that dies during the probe aborts without adopting', async () => {
    const d = desktopChat();
    d.ws.alive = false;
    const late = new FakeWs();
    const p = passiveAdopt(findLiveChat(d.id)!, asWs(late));
    late.drop();
    expect(await p).toBe('aborted');
    expect(d.ws.terminate).not.toHaveBeenCalled();
  }, 10_000);
});

describe('AC11 revocation by socket (server side)', () => {
  it('phone holds a running turn → revoke-all: 4401 at once and the turn is cut', async () => {
    const d = desktopChat({ prompt: 'job' });
    const phone = phoneSocket(mac.store.createDevice());
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    mac.store.revokeAllLocal();
    await flush();
    expect(phone.closedWith(DEVICE_REVOKED_CLOSE)).toBe(true);
    expect(cut(d.child)).toBe(true);
  });

  it('after "Buraya al" the desktop holds it: revoke-all leaves the desktop socket and its child alone, even though the phone started the turn', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    phone.emit('message', JSON.stringify({ type: 'user', text: 'phone-started turn' }));
    await flush();
    const desk = new FakeWs();
    findLiveChat(d.id)!.adopt(asWs(desk), 'takeover');
    mac.store.revokeAllLocal();
    await flush();
    expect(desk.close).not.toHaveBeenCalled();
    expect(cut(d.child)).toBe(false);
    expect(findLiveChat(d.id)).not.toBeNull();
  });

  it('a phone that disconnects after sending a prompt, then revoke-all: the DETACHED turn is cut', async () => {
    const d = desktopChat({ prompt: 'job' });
    const phone = phoneSocket(mac.store.createDevice());
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    phone.drop();
    mac.store.revokeAllLocal();
    await flush();
    expect(cut(d.child)).toBe(true);
  });

  it('an IDLE phone-held chat: 4401, nothing cut, the desktop can adopt it back', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    mac.store.revokeAllLocal();
    await flush();
    expect(phone.closedWith(DEVICE_REVOKED_CLOSE)).toBe(true);
    expect(cut(d.child)).toBe(false);
    // The Mac's window was open beside it as a peer: it holds the chat again at once.
    expect(findLiveChat(d.id)!.holder!()).toBe(asWs(d.ws));
    const desk = new FakeWs();
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(desk))).toBe('peered');
  });

  it('a revoked phone that never answers the close frame cannot drive the idle chat afterwards', async () => {
    const d = desktopChat();
    d.ws.drop();
    const phone = phoneSocket(mac.store.createDevice());
    // A script, not a browser: close() is ignored, the socket stays OPEN and keeps sending.
    phone.close = vi.fn() as never;
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    mac.store.revokeAllLocal();
    await flush();
    expect(phone.close).toHaveBeenCalledWith(DEVICE_REVOKED_CLOSE, expect.any(String));
    const before = d.child.stdin.write.mock.calls.length;
    phone.emit('message', JSON.stringify({ type: 'user', text: 'after revoke' }));
    await flush();
    await flush();
    expect(d.child.stdin.write.mock.calls.slice(before).some((c) => String(c[0]).includes('after revoke'))).toBe(false);
    // The chat detached and stays adoptable by the desktop; the socket is terminated soon after.
    const desk = new FakeWs();
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(desk))).toBe('adopted');
    await new Promise((r) => setTimeout(r, 1100));
    expect(phone.terminate).toHaveBeenCalled();
  });

  it('a revoked phone holding an IDLE chat with the Mac window open beside it: the Mac holds it, the phone cannot drive it', async () => {
    const d = desktopChat();
    const phone = phoneSocket(mac.store.createDevice());
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    mac.store.revokeAllLocal();
    await flush();
    expect(phone.closedWith(DEVICE_REVOKED_CLOSE)).toBe(true);
    expect(findLiveChat(d.id)!.holder!()).toBe(asWs(d.ws));
    const before = d.child.stdin.write.mock.calls.length;
    phone.emit('message', JSON.stringify({ type: 'user', text: 'after revoke' }));
    await flush(); await flush();
    expect(d.child.stdin.write.mock.calls.slice(before).some((c) => String(c[0]).includes('after revoke'))).toBe(false);
  });

  it('a password change clears every Mac device and acts like revoke-all', async () => {
    const d = desktopChat({ prompt: 'job' });
    const phone = phoneSocket(mac.store.createDevice());
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    mac.store.setPassphrase(await hashPassphrase('g h i j k l'));
    await flush();
    expect(mac.store.listDevices()).toEqual([]);
    expect(phone.closedWith(DEVICE_REVOKED_CLOSE)).toBe(true);
    expect(cut(d.child)).toBe(true);
  });

  it('Return (planned): phone sockets close 4410 (mode ended, not signed out), children DETACH and stay alive; the following revoke cuts nothing', async () => {
    const d = desktopChat({ prompt: 'job' });
    const phone = phoneSocket(mac.store.createDevice());
    findLiveChat(d.id)!.adopt(asWs(phone), 'takeover');
    expect(releasePhoneSessions()).toBe(1);
    mac.store.revokeAllLocal();
    await flush();
    expect(phone.closedWith(MAC_CLOSE_MODE_ENDED)).toBe(true);
    expect(cut(d.child)).toBe(false);
    expect(d.child.stdin.end).not.toHaveBeenCalled();
    // The desktop window, open beside it as a peer, holds the very same child again.
    expect(findLiveChat(d.id)!.holder!()).toBe(asWs(d.ws));
    // With no window left, the desktop reattaches it.
    d.ws.drop();
    const desk = new FakeWs();
    expect(await passiveAdopt(findLiveChat(d.id)!, asWs(desk))).toBe('adopted');
    expect(chatSpawns()).toBe(1);
  });
});
