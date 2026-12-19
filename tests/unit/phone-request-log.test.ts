/**
 * telefon-sohbetler-1-saniyede-acilir: every phone request leaves one timed line, so a slow open
 * on his iPhone can be read back afterwards (path, start, bytes, ms, status).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _setPhoneLogHomeForTests, lastPhoneRequestAt, loggedPath, timePhoneRequest } from '../../src/lib/phone-request-log';

let home = '';
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'phone-log-')); _setPhoneLogHomeForTests(home); });
afterEach(() => { _setPhoneLogHomeForTests(null); rmSync(home, { recursive: true, force: true }); });

const lines = () => readFileSync(join(home, '.dreamcontext', 'logs', 'phone-requests.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

function fake(url: string) {
  const socket = { bytesWritten: 100 };
  const req = { method: 'get', url, socket } as unknown as IncomingMessage;
  const res = Object.assign(new EventEmitter(), { headersSent: false, statusCode: 200 }) as unknown as ServerResponse & EventEmitter;
  return { socket, req, res };
}

describe('phone request log', () => {
  it('one line per request: start, method, path without its query, status, bytes, ms', () => {
    const { socket, req, res } = fake('/api/agent/chat-history?claudeId=abc&token=x');
    let t = 1_000;
    timePhoneRequest(req, res, () => t);
    t = 1_420;
    socket.bytesWritten = 5_100;
    (res as unknown as { headersSent: boolean }).headersSent = true;
    res.emit('finish');
    res.emit('close');
    const [l] = lines();
    expect(lines()).toHaveLength(1);
    expect(l).toMatchObject({ method: 'GET', path: '/api/agent/chat-history', status: 200, bytes: 5_000, ms: 420 });
    expect(l.start).toBe(new Date(1_000).toISOString());
    expect(typeof l.load1).toBe('number');
  });

  it('a socket closed before any answer is status 0', () => {
    const { req, res } = fake('/api/agent/capabilities');
    timePhoneRequest(req, res);
    res.emit('close');
    expect(lines()[0]).toMatchObject({ status: 0, path: '/api/agent/capabilities' });
  });

  it('remembers when each host last came in (the lease keeper proof that a tunnel works), host case and port aside', () => {
    const a = fake('/api/health');
    (a.req as unknown as { headers: Record<string, string> }).headers = { host: 'AbcDefGhij.dreamcontext.app:443' };
    timePhoneRequest(a.req, a.res, () => 5_000);
    expect(lastPhoneRequestAt('abcdefghij.dreamcontext.app')).toBe(5_000);
    expect(lastPhoneRequestAt('words.trycloudflare.com')).toBeNull();
  });

  it('the logged path never carries a query', () => {
    expect(loggedPath('/a?b=c')).toBe('/a');
    expect(loggedPath(undefined)).toBe('/');
  });
});
