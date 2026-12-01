#!/usr/bin/env node
/**
 * The fake Cloudflare API (tunnels + DNS records) of the edge's own tests, served on loopback for
 * `handsfree-fixed-address.mjs`: the local edge (`wrangler dev --local`) points CF_API_BASE here.
 * Every request is handed to `services/edge/test/fake-cf.ts` under its expected host, so the
 * verify and the Worker tests share one fake. Needs Node >= 22.6 (`--experimental-strip-types`).
 *
 *   node --experimental-strip-types scripts/verify/handsfree-fake-cf.mjs <port>
 */
import http from 'node:http';
import { fakeCf, FAKE_CF_HOST } from '../../services/edge/test/fake-cf.ts';

const port = Number(process.argv[2] || 0);
const srv = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  const r = new Request(`https://${FAKE_CF_HOST}${req.url}`, {
    method: req.method, headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
  });
  try {
    const out = await fakeCf(r);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end(String(e));
  }
});
srv.listen(port, '127.0.0.1', () => { process.stdout.write(`fake-cf listening ${srv.address().port}\n`); });
process.on('SIGTERM', () => srv.close(() => process.exit(0)));
