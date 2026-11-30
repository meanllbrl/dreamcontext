import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { findChromium } from '../../src/lib/chromium-shot.js';

/**
 * `whiteboard mockup` and `whiteboard focus` through the built CLI (plan C10, C11, criteria 5-6):
 * two screens shot and placed, a refresh of one swaps only it, and a board agent naming `.env`,
 * a source outside its folders or another board is refused with the board byte-identical. The
 * real shot runs only when this machine has Chromium; the page's attempts to reach the network or
 * another 127.0.0.1 port must never arrive.
 */

const CLI = join(__dirname, '..', '..', 'dist', 'index.js');
const CHROMIUM = findChromium();

let project: string;
let root: string;
let home: string;
let scratch: string;
let sentinel: Server;
let sentinelPort = 0;
let sentinelHits = 0;

function run(args: string[], env: Record<string, string> = {}): { out: string; err: string; code: number } {
  const r = spawnSync('node', [CLI, ...args], {
    cwd: project, encoding: 'utf-8', timeout: 90_000,
    env: { ...process.env, HOME: home, CLAUDE_SESSION_ID: 'mockup-test', DREAMCONTEXT_BRAIN_SYNC: '0', ...env },
  });
  return { out: r.stdout, err: r.stderr, code: r.status ?? 1 };
}
function json<T = any>(args: string[], env: Record<string, string> = {}): T {
  const r = run([...args, '--json'], env);
  if (r.code !== 0) throw new Error(`${args.join(' ')} failed: ${r.out}${r.err}`);
  return JSON.parse(r.out) as T;
}
const boardFile = (slug: string) => join(root, 'whiteboards', slug, `${slug}.excalidraw.md`);
const agent = (board: string) => ({ DREAMCONTEXT_AGENT_BOARD: board, DREAMCONTEXT_AGENT_SCRATCH: scratch, DREAMCONTEXT_AGENT_SELF: 'tahta-ajani' });

beforeAll(async () => {
  project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-mockup-cli-')));
  root = join(project, '_dream_context');
  home = join(project, 'home');
  scratch = join(project, 'scratch');
  for (const d of [join(root, 'knowledge'), home, scratch]) mkdirSync(d, { recursive: true });
  writeFileSync(join(project, '.env'), 'API_KEY=very-secret\n');
  sentinel = createServer((_req, res) => { sentinelHits++; res.end('x'); });
  await new Promise<void>((done) => sentinel.listen(0, '127.0.0.1', () => done()));
  const a = sentinel.address();
  sentinelPort = a && typeof a !== 'string' ? a.port : 0;
  const page = (title: string, extra = '') => `<!doctype html><html><body style="margin:0;font:16px sans-serif">
<h1 style="background:#5b3df5;color:#fff;padding:24px">${title}</h1><p style="padding:24px">Kısa bir ekran.</p>${extra}</body></html>`;
  const leak = `<img src="https://example.com/x.png"><img src="http://127.0.0.1:${sentinelPort}/leak.png">
<iframe src="http://127.0.0.1:${sentinelPort}/frame"></iframe><object data="http://127.0.0.1:${sentinelPort}/obj"></object>
<script>fetch("http://127.0.0.1:${sentinelPort}/fetch").catch(function(){});setTimeout(function(){location.href="http://127.0.0.1:${sentinelPort}/nav";},50);</script>`;
  writeFileSync(join(project, 'a.html'), page('Giriş'));
  writeFileSync(join(project, 'b.html'), page('Sepet', leak));
  writeFileSync(join(scratch, 'c.html'), page('Ajanın ekranı'));
  json(['whiteboard', 'create', 'Ekranlar']);
  json(['whiteboard', 'create', 'Baska']);
});
afterAll(() => {
  sentinel?.close();
  rmSync(project, { recursive: true, force: true });
});

describe('whiteboard mockup / focus (CLI)', { timeout: 180_000 }, () => {
  it('a board agent naming .env, a source outside its folders, or another board is refused; the board stays byte-identical', () => {
    const before = readFileSync(boardFile('ekranlar'));
    const env = agent('ekranlar');
    const kitEnv = run(['whiteboard', 'mockup', 'ekranlar', join(scratch, 'c.html'), '--section', 's', '--kit', join(project, '.env')], env);
    expect(kitEnv.code).not.toBe(0);
    expect(kitEnv.err + kitEnv.out).toMatch(/outside the folders this agent may read from/);
    const outside = run(['whiteboard', 'mockup', 'ekranlar', join(project, 'a.html'), '--section', 's'], env);
    expect(outside.code).not.toBe(0);
    expect(outside.err + outside.out).toMatch(/outside the folders/);
    const other = run(['whiteboard', 'mockup', 'baska', join(scratch, 'c.html'), '--section', 's'], env);
    expect(other.code).not.toBe(0);
    expect(other.err + other.out).toMatch(/only on its own board/);
    const img = run(['whiteboard', 'update', 'ekranlar', 'nope', '--image', join(project, '.env')], env);
    expect(img.code).not.toBe(0);
    expect(readFileSync(boardFile('ekranlar')).equals(before)).toBe(true);
    expect(existsSync(join(root, 'whiteboards', 'ekranlar', 'mockups'))).toBe(false);
  });

  it('focus is a read: it prints a fenced reference and never changes the board', () => {
    const before = readFileSync(boardFile('ekranlar'));
    const r = run(['whiteboard', 'focus', 'ekranlar', '--area', '0,0,400,400']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^--- OWNER'S BOARD REFERENCE [0-9a-f]+ ---/);
    expect(readFileSync(boardFile('ekranlar')).equals(before)).toBe(true);
  });

  it.skipIf(!CHROMIUM)('two screens: shot, stored, placed, PNG paths printed; refresh of one swaps only it; nothing leaves the page', () => {
    const t0 = Date.now();
    const placed = json(['whiteboard', 'mockup', 'ekranlar', 'a.html', 'b.html', '--section', 'akis']);
    const perScreen = (Date.now() - t0) / 2;
    expect(placed.pictures).toHaveLength(2);
    for (const p of placed.pictures) {
      expect(p.file).toMatch(/\.png$/);
      const bytes = readFileSync(join(root, p.file));
      expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    }
    expect(readFileSync(join(root, 'whiteboards', 'ekranlar', 'mockups', 'akis', 'a.html'), 'utf8')).toContain('Giriş');
    expect(perScreen, `per screen ${perScreen} ms`).toBeLessThan(6000);
    expect(sentinelHits, 'the page reached another 127.0.0.1 port').toBe(0);

    const [a, b] = placed.pictures;
    const shownBefore = json(['whiteboard', 'show', 'ekranlar', '--all']);
    writeFileSync(join(root, 'whiteboards', 'ekranlar', 'mockups', 'akis', 'b.html'), '<!doctype html><body><h1>Sepet v2</h1></body>');
    const refreshed = json(['whiteboard', 'mockup', 'ekranlar', '--refresh', b.id]);
    expect(refreshed.pictures.map((p: { id: string }) => p.id)).toEqual([b.id]);
    const shownAfter = json(['whiteboard', 'show', 'ekranlar', '--all']);
    const pick = (s: any, id: string) => s.elements.find((e: any) => e.id === id);
    expect(pick(shownAfter, a.id)).toEqual(pick(shownBefore, a.id));
    expect(pick(shownAfter, b.id).fileId).not.toBe(pick(shownBefore, b.id).fileId);
    expect(pick(shownAfter, b.id).bbox.x).toBe(pick(shownBefore, b.id).bbox.x);
  });
});
