import { describe, it, expect } from 'vitest';
import { PassThrough } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { parseJsonBody } from '../../src/server/middleware.js';

const send = (raw: string) => {
  const req = new PassThrough();
  const out = parseJsonBody(req as unknown as IncomingMessage);
  req.end(raw);
  return out;
};

describe('parseJsonBody: only an object is a body', () => {
  it('an object comes back as it was sent', async () => {
    expect(await send('{"add":"A/B"}')).toEqual({ add: 'A/B' });
  });
  it('a bare value, an array, null or broken JSON is no body (the route answers 400, never throws)', async () => {
    for (const raw of ['5', '"x"', 'true', 'null', '[1,2]', '{oops']) expect(await send(raw)).toBeNull();
  });
});
