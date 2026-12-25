import { request } from 'node:http';
import { WINDOW_SERVER_ENV, provenServer } from '../../lib/window-hello.js';

/**
 * One call from a chat's process to the app's server, with that chat's token: what `window`,
 * `super`, `present` and `voice retry` all do. The token goes only to a server that proved itself
 * (lib/window-hello.ts), and to the one running NOW when an earlier one started this chat.
 */

export interface CallResult { status: number; body: Record<string, unknown> }
export interface ChatDoor { url: string; token: string }

export const NOT_REACHABLE = 'the app is not reachable right now, so nothing was done; try again in a minute';

/** The address of the server to talk to for this chat, or null when none proved itself. Only a chat
 *  of the app's own server carries the mark; any other keeps its one address. */
export async function chatServer(door: ChatDoor, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return env[WINDOW_SERVER_ENV] === 'desktop' ? provenServer(door.url, door.token) : door.url;
}

export async function callFromChat(
  door: ChatDoor,
  path: string,
  body: Record<string, unknown>,
  onError: (err: Error & { code?: string }) => Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<CallResult> {
  const base = await chatServer(door, env);
  if (!base) return { status: 0, body: { error: 'unreachable', message: NOT_REACHABLE } };
  const payload = JSON.stringify(body);
  return new Promise((resolve) => {
    const req = request(new URL(path, base), {
      method: 'POST',
      headers: {
        'x-dreamcontext-window-token': door.token,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
      },
    }, (res) => {
      let data = '';
      res.setEncoding('utf-8');
      res.on('data', (c: string) => { data += c; });
      res.on('end', () => {
        let parsed: Record<string, unknown> = {};
        try { parsed = JSON.parse(data) as Record<string, unknown>; } catch { parsed = { message: data }; }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on('error', (err) => resolve({ status: 0, body: onError(err) }));
    req.write(payload);
    req.end();
  });
}
