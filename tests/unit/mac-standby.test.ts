/**
 * The Mac's standby socket (D7, `standby.ts`) against a local ws server standing in for MacBox:
 * challenge → hello signed with the identity over C1 (verifiable with the registered pub),
 * ready → onReady, wake → onWake → ack with the same nonce; a wake before ready is never acked,
 * a throwing onWake acks `refused:wake_bad_frame`, a dropped socket reconnects, stop() stays off.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';
import { StandbySocket } from '../../src/lib/handsfree/mac/standby.js';
import { boxHelloString } from '../../src/lib/handsfree/mac/edge-contract.js';
import { ensureIdentity, type MacIdentity } from '../../src/lib/handsfree/mac/identity.js';

let home: string;
let id: MacIdentity;
let wss: WebSocketServer;
let url: string;
let sockets: ServerSocket[];
let frames: Array<Record<string, unknown> | string>;
let standby: StandbySocket | null;

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const lastOf = (type: string) => [...frames].reverse().find((f) => typeof f === 'object' && f.type === type) as Record<string, unknown> | undefined;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'mac-standby-'));
  id = ensureIdentity(home);
  sockets = [];
  frames = [];
  standby = null;
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/box`;
  wss.on('connection', (ws) => {
    sockets.push(ws);
    ws.on('message', (d) => {
      const t = d.toString();
      try { frames.push(JSON.parse(t) as Record<string, unknown>); } catch { frames.push(t); }
    });
    ws.send(JSON.stringify({ type: 'challenge', n: `n-${sockets.length}` }));
  });
});

afterEach(async () => {
  standby?.stop();
  for (const s of wss.clients) s.terminate();
  await new Promise<void>((r) => wss.close(() => r()));
  rmSync(home, { recursive: true, force: true });
});

function make(onWake: (f: unknown) => Promise<string>, onReady?: () => void): StandbySocket {
  standby = new StandbySocket({ url, slug: 'kind-otter-42', identity: id, onWake, onReady, nowS: () => 1_800_000_000, minBackoffMs: 20, maxBackoffMs: 40 });
  return standby;
}

describe('standby socket (D7)', () => {
  it('answers the challenge with a hello signed over C1 that the registered pub verifies', async () => {
    make(async () => 'woken').start();
    await until(() => !!lastOf('hello'));
    const hello = lastOf('hello')!;
    expect(hello).toMatchObject({ type: 'hello', slug: 'kind-otter-42', ts: 1_800_000_000 });
    const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: id.pub }, format: 'jwk' });
    const msg = boxHelloString('kind-otter-42', 'n-1', 1_800_000_000);
    expect(verify(null, Buffer.from(msg), pub, Buffer.from(String(hello.sig), 'base64url'))).toBe(true);
    // A signature over another challenge does not verify: the hello is bound to this one.
    expect(verify(null, Buffer.from(boxHelloString('kind-otter-42', 'n-2', 1_800_000_000)), pub, Buffer.from(String(hello.sig), 'base64url'))).toBe(false);
  });

  it('a wake before ready is ignored; after ready onReady runs and a wake is acked with its nonce', async () => {
    let readies = 0;
    const seen: unknown[] = [];
    const s = make(async (f) => { seen.push(f); return 'woken'; }, () => { readies += 1; });
    s.start();
    await until(() => !!lastOf('hello'));
    sockets[0].send(JSON.stringify({ type: 'wake', nonce: 'early' }));
    await new Promise((r) => setTimeout(r, 80));
    expect(seen).toHaveLength(0);
    expect(lastOf('ack')).toBeUndefined();
    sockets[0].send(JSON.stringify({ type: 'ready' }));
    await until(() => s.ready);
    expect(readies).toBe(1);
    sockets[0].send(JSON.stringify({ type: 'wake', nonce: 'abc123', kid: 'k1' }));
    await until(() => !!lastOf('ack'));
    expect(lastOf('ack')).toEqual({ type: 'ack', nonce: 'abc123', result: 'woken' });
    expect(seen).toEqual([{ type: 'wake', nonce: 'abc123', kid: 'k1' }]);
  });

  it('a throwing onWake acks refused:wake_bad_frame; an over-long nonce or junk frame is never acked', async () => {
    const s = make(async () => { throw new Error('boom'); });
    s.start();
    await until(() => sockets.length === 1);
    sockets[0].send(JSON.stringify({ type: 'ready' }));
    await until(() => s.ready);
    sockets[0].send('not json');
    sockets[0].send(JSON.stringify({ type: 'wake', nonce: 'x'.repeat(65) }));
    sockets[0].send(JSON.stringify({ type: 'wake', nonce: 'n1' }));
    await until(() => !!lastOf('ack'));
    await new Promise((r) => setTimeout(r, 50));
    expect(frames.filter((f) => typeof f === 'object' && f.type === 'ack')).toEqual([{ type: 'ack', nonce: 'n1', result: 'refused:wake_bad_frame' }]);
  });

  it('a dropped socket reconnects and signs the new challenge; stop() closes it and stays off', async () => {
    const s = make(async () => 'woken');
    s.start();
    await until(() => sockets.length === 1);
    sockets[0].send(JSON.stringify({ type: 'ready' }));
    await until(() => s.ready);
    sockets[0].terminate();
    await until(() => sockets.length === 2 && frames.filter((f) => typeof f === 'object' && f.type === 'hello').length === 2);
    expect(s.ready).toBe(false);   // ready again only after the box says so
    const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: id.pub }, format: 'jwk' });
    expect(verify(null, Buffer.from(boxHelloString('kind-otter-42', 'n-2', 1_800_000_000)), pub, Buffer.from(String(lastOf('hello')!.sig), 'base64url'))).toBe(true);
    s.stop();
    expect(s.running).toBe(false);
    await new Promise((r) => setTimeout(r, 150));
    expect(sockets).toHaveLength(2);   // no reconnect after stop
  });
});
