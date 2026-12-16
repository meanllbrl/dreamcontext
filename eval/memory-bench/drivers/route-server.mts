// The server route path, as the owner's Mac runs it: a loopback HTTP server that answers
// POST /api/recall/prompt with THE SIDE'S OWN `handleRecallPromptPost` (src/server/routes/recall.ts) over the
// snapshot's context root. The prompt hook of that side is pointed here (DREAMCONTEXT_DASHBOARD_PORT), so a
// turn's shortlist crosses the wire (`shortlistFromWire`) exactly as on the owner's Mac. The route runs its in-process
// branch (no model host installed = no worker process); that branch and the worker's `shortlist` op make the
// same call: judgeShortlist(search, prev, buildCorpusCached(root), root, { tier, now, turn: true }).
//
// Known-bad arm `random` (criterion 3) wraps the route: the shortlist's candidates are replaced by random corpus
// documents, same count, with their passages; the hook's own Haiku then picks from those.
//
// Runs under the bench env (fake HOME). argv: --tree <side tree> --ctx <context root> [--arm random] [--seed n]
// Prints `PORT <n>` once listening. GET /bench/stats → request counts.
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const arg = (k: string, d = ''): string => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const TREE = arg('--tree'); const CTX = arg('--ctx'); const ARM = arg('--arm'); let seed = Number(arg('--seed', '7'));
const LOG = arg('--log'); let lastSearch = '';
const imp = (rel: string) => import(pathToFileURL(join(TREE, rel)).href);
const route = await imp('src/server/routes/recall.ts');
const stats = { shortlist: 0, other: 0, errors: 0, randomized: 0 };

let randomize: ((body: any) => any) | null = null;
if (ARM === 'random') {
  const recall = await imp('src/lib/recall.ts');
  const judged = await imp('src/lib/recall-judged.ts');
  const cache = await imp('src/lib/recall-corpus-cache.ts').catch(() => null);
  const corpus: any[] = (cache?.buildCorpusCached ?? recall.buildCorpus)(CTX);
  const pool = corpus.filter((d) => !judged.isPattern?.(d) && !(judged.isRuleRecord?.(d)) && !(judged.isRecallNoise?.(d)));
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  randomize = (body: any) => {
    const sl = body?.shortlist; if (!sl || !Array.isArray(sl.keys)) return body;
    const n = sl.keys.length; const picked = new Set<number>();
    while (picked.size < Math.min(n, pool.length)) picked.add(Math.floor(rnd() * pool.length));
    const docs = [...picked].map((i) => pool[i]);
    const keys = docs.map((d) => recall.docKey(d));
    sl.keys = keys; sl.strong = keys.slice(0, Math.min(3, keys.length));
    sl.docs = docs.map((d) => [recall.docKey(d), { type: d.type, path: d.path, relPath: d.relPath, slug: d.slug, title: d.title,
      description: d.description ?? '', tags: d.tags, bodyChars: d.body.length, section: judged.passageOf(d, '', null) }]);
    stats.randomized++;
    return body;
  };
}

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/bench/stats') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(stats)); return; }
  // Bench-only (plan hafiza-olcum-araclarla C5 S1): the side's own bm25Search at full depth on this corpus, as the
  // turn's keyword channel runs it (collapseFamilies, judge-visible docs only). Never part of the product.
  if (req.method === 'POST' && req.url === '/bench/rank') {
    let raw = ''; for await (const c of req) raw += c;
    try {
      const { search } = JSON.parse(raw);
      const recall = await imp('src/lib/recall.ts'); const judged = await imp('src/lib/recall-judged.ts');
      const cache = await imp('src/lib/recall-corpus-cache.ts').catch(() => null);
      const corpus: any[] = (cache?.buildCorpusCached ?? recall.buildCorpus)(CTX);
      const ok = (d: any) => !judged.isPattern?.(d) && !judged.isRuleRecord?.(d) && !judged.isRecallNoise?.(d);
      const hits = recall.bm25Search(String(search ?? ''), corpus, 450, { collapseFamilies: true, snippets: false }).filter((h: any) => ok(h.doc));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ranked: hits.map((h: any) => ({ key: recall.docKey(h.doc), rel: h.doc.relPath })), keyRel: Object.fromEntries(corpus.map((d: any) => [recall.docKey(d), d.relPath])), listMain: judged.LIST_MAIN ?? 25, listPrev: judged.LIST_PREV ?? 10 }));
    } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ error: String(e).slice(0, 200) })); }
    return;
  }
  if (req.method !== 'POST' || !req.url?.startsWith('/api/recall/prompt')) { res.statusCode = 404; res.end('{}'); stats.other++; return; }
  stats.shortlist++;
  // This request's own search (turns run in parallel: a shared variable would log another turn's words).
  let rawBody = ''; let mySearch = '';
  req.on('data', (b: Buffer) => { rawBody += b.toString('utf8'); try { const j = JSON.parse(rawBody); if (typeof j.search === 'string') { mySearch = j.search.slice(0, 4000); lastSearch = mySearch; } } catch { /* partial */ } });
  // The side's handler writes into a capture; the bench forwards it (rewritten by the `random` arm) and counts
  // the status, so a run can prove every turn's shortlist came from this route (a non-200 = the hook's fallback).
  const cap = { status: 200, headers: {} as Record<string, any>, chunks: [] as Buffer[] };
  const done = new Promise<void>((resolve) => {
    const mock: any = Object.create(res);
    mock.writeHead = (st: number, a?: any, b?: any) => { cap.status = st; const h = typeof a === 'object' ? a : b; if (h) for (const [k, v] of Object.entries(h)) cap.headers[k.toLowerCase()] = v; return mock; };
    mock.setHeader = (k: string, v: any) => { cap.headers[k.toLowerCase()] = v; return mock; };
    mock.getHeader = (k: string) => cap.headers[k.toLowerCase()];
    mock.removeHeader = (k: string) => { delete cap.headers[k.toLowerCase()]; };
    mock.write = (c: any) => { if (c) cap.chunks.push(Buffer.from(c)); return true; };
    mock.end = (c?: any) => { if (c && typeof c !== 'function') cap.chunks.push(Buffer.from(c)); if (typeof mock.statusCode === 'number' && Object.prototype.hasOwnProperty.call(mock, 'statusCode')) cap.status = mock.statusCode; resolve(); return mock; };
    Promise.resolve(route.handleRecallPromptPost(req, mock, {}, CTX)).catch((e: unknown) => { stats.errors++; cap.status = 500; cap.chunks = [Buffer.from(JSON.stringify({ error: String(e).slice(0, 200) }))]; resolve(); });
  });
  await done;
  let body = Buffer.concat(cap.chunks).toString('utf8');
  if (randomize && cap.status === 200) { try { body = JSON.stringify(randomize(JSON.parse(body))); } catch { /* not JSON */ } }
  (stats as any)[`status${cap.status}`] = ((stats as any)[`status${cap.status}`] ?? 0) + 1;
  // The candidates this turn's judge was shown (for the replay diffs): one line per shortlist, in the work dir.
  if (LOG) { try { const j = JSON.parse(body); if (j?.shortlist?.keys) appendFileSync(LOG, JSON.stringify({ q: mySearch, keys: j.shortlist.keys, strong: j.shortlist.strong }) + '\n'); } catch { /* skip */ } }
  delete cap.headers['content-length'];
  res.writeHead(cap.status, { ...cap.headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
});
// Warm the side's corpus cache before the first turn (a cold build under the first batch of parallel hooks
// made those turns time out); the bench measures steady-state turns, as on the owner's running server.
try { const c = await imp('src/lib/recall-corpus-cache.ts'); c.buildCorpusCached?.(CTX); } catch { /* the side has no cache module */ }
server.listen(0, '127.0.0.1', () => {
  const a = server.address();
  process.stdout.write(`PORT ${typeof a === 'object' && a ? a.port : 0}\n`);
});
process.on('SIGTERM', () => { server.close(); process.exit(0); });
