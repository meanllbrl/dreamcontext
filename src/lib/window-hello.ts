import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { request } from 'node:http';
import { readDesktopServerFile } from '../server/desktop-server-file.js';

/**
 * Finding the app's server from inside a chat, before the chat's token is sent anywhere.
 *
 * A chat process carries the address of the server that started it (`DREAMCONTEXT_WINDOW_URL`). A
 * server that died hard comes back on another port while that process lives on, so its
 * `dreamcontext super …` and `dreamcontext window …` spoke to nobody (field 2026-12-25), and the
 * port they still named could by then be anybody's. So a chat started by the app's own server
 * (`DREAMCONTEXT_WINDOW_SERVER=desktop`) asks first, `GET /api/window/hello`, and sends its token
 * only to a server that proved itself with a key a stranger does not have:
 *
 *  1. the address it was given, proven by the chat's own token (that server minted it);
 *  2. else the server `~/.dreamcontext/desktop-server.json` names (0600), proven by the launch
 *     token in that same file.
 *
 * The proof is an HMAC over a fresh nonce and the port the server itself listens on, so a stranger
 * on the old port cannot pass on the real server's answer. Neither proven = not reachable.
 */

export const WINDOW_SERVER_ENV = 'DREAMCONTEXT_WINDOW_SERVER';
export const HELLO_PATH = '/api/window/hello';
export const NONCE_RE = /^[0-9a-f]{32}$/;
/** A server too busy to say hello in this long would not answer the verb either. */
const HELLO_TIMEOUT_MS = 15_000;

/** What stands for a token where the token itself must not: in a hello, and as its record's name. */
export const windowTokenId = (token: string): string => createHash('sha256').update(token).digest('hex');

/** The proof a server that knows `key` gives for `nonce`, on the port it listens on. */
export function helloProof(key: string, port: number, nonce: string): string {
  return createHmac('sha256', key).update(`dreamcontext window hello\n${port}\n${nonce}`).digest('hex');
}

function proves(given: unknown, key: string, port: number, nonce: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(helloProof(key, port, nonce));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Ask one loopback port who it is. Null = nobody, or nobody that speaks hello. */
function hello(port: number, token: string, nonce: string): Promise<{ token?: unknown; server?: unknown } | null> {
  return new Promise((done) => {
    const req = request({ host: '127.0.0.1', port, path: `${HELLO_PATH}?id=${windowTokenId(token)}&n=${nonce}`, method: 'GET', timeout: HELLO_TIMEOUT_MS }, (res) => {
      let data = '';
      res.setEncoding('utf-8');
      res.on('data', (c: string) => { data += c; if (data.length > 4_096) req.destroy(); });
      res.on('end', () => {
        try { const v = JSON.parse(data) as unknown; done(v && typeof v === 'object' ? v as { token?: unknown; server?: unknown } : null); } catch { done(null); }
      });
      res.on('close', () => done(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => done(null));
    req.end();
  });
}

/** The base URL of the app's server that proved itself, or null when none did. */
export async function provenServer(url: string, token: string, home?: string): Promise<string | null> {
  const own = Number(new URL(url).port);
  const nonce = randomBytes(16).toString('hex');
  if (proves((await hello(own, token, nonce))?.token, token, own, nonce)) return url;
  const file = readDesktopServerFile(home);
  if (!file || !Number.isInteger(file.port) || file.port <= 0 || file.port > 65535 || !file.launchToken) return null;
  const again = randomBytes(16).toString('hex');
  return proves((await hello(file.port, token, again))?.server, file.launchToken, file.port, again) ? `http://127.0.0.1:${file.port}` : null;
}
