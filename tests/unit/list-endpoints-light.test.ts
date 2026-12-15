/**
 * The light lists (plan yeniden-indirme-kok C3): the knowledge list without bodies (`?full=1`
 * keeps today's answer byte for byte), the rail's summaries, the version names, and the ETag
 * every GET 200 now carries (an unchanged poll costs a 304).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleKnowledgeList } from '../../src/server/routes/knowledge.js';
import { handleThesesSummary } from '../../src/server/routes/theses.js';
import { handleReleaseNamesGet } from '../../src/server/routes/changelog.js';
import { buildKnowledgeIndex } from '../../src/lib/knowledge-index.js';
import { sendJson } from '../../src/server/middleware.js';

interface Captured { status: number; headers: Record<string, unknown>; body: string }
function fakeRes(): { res: ServerResponse; out: Captured } {
  const out: Captured = { status: 0, headers: {}, body: '' };
  const res = {
    writeHead(status: number, headers?: Record<string, unknown>) { out.status = status; out.headers = headers ?? {}; return this; },
    end(payload?: string | Buffer) { out.body = payload ? payload.toString() : ''; },
  } as unknown as ServerResponse;
  return { res, out };
}
const get = (url: string, headers: Record<string, string> = {}) => ({ method: 'GET', url, headers, socket: { remoteAddress: '127.0.0.1' } }) as unknown as IncomingMessage;

let dir: string;
let ctx: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'light-lists-'));
  ctx = join(dir, '_dream_context');
  mkdirSync(join(ctx, 'knowledge'), { recursive: true });
  mkdirSync(join(ctx, 'core'), { recursive: true });
  writeFileSync(join(ctx, 'knowledge', 'alpha.md'), `---\nname: Alpha\ndescription: first\ntags: [a]\n---\n# Alpha heading\n\n${'body text '.repeat(200)}`);
  writeFileSync(join(ctx, 'knowledge', 'data-structures.md'), '---\nname: Schema\n---\n```sql\ncreate table t (id int);\n```\n');
  writeFileSync(join(ctx, 'core', 'RELEASES.json'), JSON.stringify([
    { id: 'r1', version: '0.1.0', date: '2026-01-01', summary: 'first', status: 'released', breaking: false, features: ['f'.repeat(1000)], tasks: ['t'] },
    { id: 'r2', version: '0.2.0', date: '2026-02-01', summary: 'next', status: 'planning', breaking: false, features: [], tasks: [] },
  ]));
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('GET /api/knowledge', () => {
  it('the list carries no body: frontmatter fields, a 200-character excerpt and the diagram verdict', async () => {
    const { res, out } = fakeRes();
    await handleKnowledgeList(get('/api/knowledge'), res, {}, ctx);
    const { entries } = JSON.parse(out.body) as { entries: Array<Record<string, unknown>> };
    const alpha = entries.find((e) => e.slug === 'alpha')!;
    expect(alpha.content).toBeUndefined();
    expect(alpha.name).toBe('Alpha');
    expect(typeof alpha.excerpt).toBe('string');
    expect((alpha.excerpt as string).length).toBeLessThanOrEqual(200);
    expect(alpha.excerpt).toMatch(/^# Alpha heading/);
    expect(alpha.diagram).toBe(false);
  });

  it('?full=1 is today\'s answer, byte for byte', async () => {
    const { res, out } = fakeRes();
    await handleKnowledgeList(get('/api/knowledge?full=1'), res, {}, ctx);
    expect(out.body).toBe(JSON.stringify({ entries: buildKnowledgeIndex(ctx) }));
  });
});

describe('the rail and the version pickers', () => {
  it('GET /api/theses/summary → { enabled, open, total }', async () => {
    const { res, out } = fakeRes();
    await handleThesesSummary(get('/api/theses/summary'), res, {}, ctx);
    const body = JSON.parse(out.body);
    expect(Object.keys(body).sort()).toEqual(['enabled', 'open', 'total']);
    expect(body.total).toBe(0);
  });

  it('GET /api/releases/names → the rows without feature and task lists', async () => {
    const { res, out } = fakeRes();
    await handleReleaseNamesGet(get('/api/releases/names'), res, {}, ctx);
    const body = JSON.parse(out.body);
    expect(body.releases).toEqual([
      { version: '0.1.0', name: '0.1.0', status: 'released', summary: 'first', date: '2026-01-01' },
      { version: '0.2.0', name: '0.2.0', status: 'planning', summary: 'next', date: '2026-02-01' },
    ]);
    expect(out.body).not.toContain('fff');
  });
});

describe('ETag', () => {
  it('a GET 200 carries a weak ETag; the same tag back gets a 304 with no body and Vary', () => {
    const a = fakeRes();
    sendJson(a.res, 200, { x: 1 }, get('/api/x'));
    const tag = a.out.headers.ETag as string;
    expect(tag).toMatch(/^W\/"/);
    const b = fakeRes();
    sendJson(b.res, 200, { x: 1 }, get('/api/x', { 'if-none-match': tag }));
    expect(b.out.status).toBe(304);
    expect(b.out.body).toBe('');
    expect(b.out.headers.Vary).toBe('Accept-Encoding');
  });

  it('the request is read off the response when the caller passes none', () => {
    const a = fakeRes();
    (a.res as unknown as { req: IncomingMessage }).req = get('/api/x');
    sendJson(a.res, 200, { x: 1 });
    expect(a.out.headers.ETag).toMatch(/^W\/"/);
  });

  it('a non-GET or an error carries none', () => {
    const a = fakeRes();
    sendJson(a.res, 500, { e: 1 }, get('/api/x'));
    expect(a.out.headers.ETag).toBeUndefined();
  });
});
