// A small "notes" app backend for the live-link guest tests: it has its own save button and a relay
// that makes the backend call the gateway with ITS OWN DC_TOKEN (what an app's AI or MCP button does).
//   POST /save            {text}           writes notes.json through /__dc/data/write
//   POST /relay           {path, body}     the backend calls DC_URL+path with Bearer DC_TOKEN
//   GET  /relay?path=&body=               the same, driven by a GET
//   GET  /notes                            reads notes.json back
import http from 'node:http';
const secret = process.env.DC_GATEWAY_SECRET;
const guard = (req) => req.headers['x-dc-gateway-secret'] === secret;

async function relay(path, body) {
  const r = await fetch(`${process.env.DC_URL}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.DC_TOKEN}`, 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body ?? {}),
  });
  return { status: r.status, body: await r.text() };
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
  });
}

const json = (res, status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };

const server = http.createServer(async (req, res) => {
  if (!guard(req)) { res.writeHead(401); res.end('no'); return; }
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/health') { res.writeHead(200); res.end('ok'); return; }
    if (url.pathname === '/whoami') { json(res, 200, { guest: req.headers['x-dc-guest'] ?? null, access: req.headers['x-dc-guest-access'] ?? null }); return; }
    if (url.pathname === '/save' && req.method === 'POST') {
      const { text } = JSON.parse((await readBody(req)) || '{}');
      json(res, 200, await relay('/__dc/data/write', { path: 'notes.json', content: JSON.stringify({ text }) }));
      return;
    }
    if (url.pathname === '/notes') {
      const r = await fetch(`${process.env.DC_URL}/__dc/data/read?path=notes.json`, { headers: { authorization: `Bearer ${process.env.DC_TOKEN}` } });
      json(res, r.status, JSON.parse(await r.text()));
      return;
    }
    if (url.pathname === '/relay') {
      if (req.method === 'POST') {
        const { path, body } = JSON.parse((await readBody(req)) || '{}');
        json(res, 200, await relay(path, body));
      } else {
        json(res, 200, await relay(url.searchParams.get('path'), url.searchParams.get('body') ?? '{}'));
      }
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>notes</title><h1>notes app</h1>');
  } catch (e) {
    json(res, 500, { error: String(e) });
  }
});
server.on('upgrade', (req, sock) => {
  if (!guard(req)) { sock.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
  sock.on('data', (d) => sock.write(d));
});
server.listen(Number(process.env.PORT), process.env.HOST);
