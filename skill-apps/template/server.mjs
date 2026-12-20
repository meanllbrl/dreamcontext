// A dreamcontext App backend, zero dependencies. Keep the three rules:
//   1. listen on process.env.PORT at process.env.HOST (127.0.0.1);
//   2. refuse anything without the gateway secret (dcGuard);
//   3. keep data in process.env.DC_DATA_DIR, secrets in .env (never committed).
// Paging is dc.page, a cache of anything fetched from elsewhere is dc.cache: never hand-roll them.
import http from 'node:http';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dc } from './lib/dc.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const DATA = process.env.DC_DATA_DIR || join(ROOT, 'data');
const SECRET = process.env.DC_GATEWAY_SECRET || '';

/** Only the dreamcontext gateway knows the secret: nothing else on this Mac reaches the app. */
function dcGuard(req) {
  return SECRET !== '' && req.headers['x-dc-gateway-secret'] === SECRET;
}

/** Escape text before it goes into HTML. */
export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
const CSP = "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self' http://127.0.0.1:*";

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf-8');
  return text ? JSON.parse(text) : {};
}

// ─── the items: one JSON file, newest first, written whole and atomically ──────────
const ITEMS = join(DATA, 'items.json');
const ID = /^[A-Za-z0-9-]{1,64}$/;

// Only a missing file is an empty list. A file that cannot be read or parsed (a hand edit with a
// trailing comma, a non-array) refuses: an add over it would wipe every row.
async function readItems() {
  let text;
  try { text = await readFile(ITEMS, 'utf-8'); } catch (e) {
    if (e && e.code === 'ENOENT') return [];
    throw Object.assign(new Error('items.json could not be read.'), { status: 500, code: 'items_unreadable' });
  }
  let list;
  try { list = JSON.parse(text); } catch { list = null; }
  if (!Array.isArray(list)) throw Object.assign(new Error('items.json is not a list; fix the file before adding.'), { status: 500, code: 'items_unreadable' });
  return list;
}

// One write at a time, so two adds never overwrite each other.
let writing = Promise.resolve();
function addItem(row) {
  const run = writing.then(async () => {
    const list = await readItems();
    const known = list.find((r) => r.id === row.id);
    if (known) return { item: known, added: false }; // the same id again: a repeated save, no-op
    await mkdir(DATA, { recursive: true });
    const tmp = `${ITEMS}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify([row, ...list]));
    await rename(tmp, ITEMS);
    return { item: row, added: true };
  });
  writing = run.catch(() => {});
  return run;
}

const routes = {
  // dc.health() tells dreamcontext which actions this backend serves (dc.actions below):
  // a tool in the manifest with no route here shows as drift on the app card.
  'GET /health': async (_req, res) => json(res, 200, dc.health()),
  'GET /api/hello': async (_req, res) => {
    await mkdir(DATA, { recursive: true });
    const file = join(DATA, 'visits.json');
    let n = 0;
    try { n = JSON.parse(await readFile(file, 'utf-8')).n; } catch { /* first visit */ }
    await writeFile(file, JSON.stringify({ n: n + 1 }));
    json(res, 200, { hello: 'from the backend', visits: n + 1 });
  },
  // One page of the items for the kit's pages(): {items, next, total}.
  'GET /api/items': async (req, res, url) => json(res, 200, dc.page(await readItems(), url)),
  'POST /api/items': async (req, res) => {
    const body = await readBody(req);
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, 200) : '';
    if (typeof body.id !== 'string' || !ID.test(body.id) || !text) { json(res, 400, { error: 'bad_item', message: 'An item needs an id (letters, digits, -) and a text.' }); return; }
    const at = typeof body.at === 'string' && !Number.isNaN(Date.parse(body.at)) ? body.at : new Date().toISOString();
    const { item, added } = await addItem({ id: body.id, text, at });
    json(res, added ? 201 : 200, item);
  },
  // A number fetched from elsewhere (here: the project's task count), cached for 60 s in DC_DATA_DIR/cache/.
  'GET /api/summary': async (_req, res) => {
    let tasks = null;
    try {
      const r = await dc.cache('task-count', 60, async () => {
        const t = await dc.tasks.list();
        return Array.isArray(t) ? t.length : (t.tasks || []).length;
      });
      tasks = r.data;
    } catch { /* no number: the page shows a dash */ }
    json(res, 200, { items: (await readItems()).length, tasks });
  },
  'POST /api/note': async (req, res) => {
    const body = await readBody(req);
    await dc.notify({ body: `Note: ${String(body.text ?? '').slice(0, 200)}` });
    json(res, 200, { ok: true });
  },
};

// Every manifest action this backend serves, by id. Add the id when you add the route.
dc.actions(['hello']);

const server = http.createServer(async (req, res) => {
  if (!dcGuard(req)) { res.writeHead(401); res.end('unauthorized'); return; }
  const url = new URL(req.url, 'http://app');
  try {
    const route = routes[`${req.method} ${url.pathname}`];
    if (route) { await route(req, res, url); return; }
    // Static files from public/ (no directory escape).
    const rel = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.[/\\])+/, '');
    const file = join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC)) { res.writeHead(404); res.end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' });
    res.end(data);
  } catch (err) {
    if (err && err.code === 'ENOENT') { res.writeHead(404); res.end('not found'); return; }
    if (err instanceof SyntaxError) { json(res, 400, { error: 'bad_json' }); return; }
    if (err && err.code === 'items_unreadable') { json(res, 500, { error: err.code, message: err.message }); return; }
    console.error(err);
    json(res, 500, { error: 'internal' });
  }
});

server.listen(Number(process.env.PORT), process.env.HOST || '127.0.0.1');
