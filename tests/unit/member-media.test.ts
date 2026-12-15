/**
 * What one AI Team member made (plan uye-medya-gecmisi C1, C2): the pure kind map, the transcript
 * reader, the collector behind the real list gate, and the route. Fictional project and agents only.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  _resetMemberMediaCache, collectMemberMedia, extractFromTranscriptLines, mediaBucketOf, type MemberMedia,
} from '../../src/lib/agents/member-media.js';
import { handleAgentsMedia, mediaListable } from '../../src/server/routes/agents.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { createAutomation, recordRun } from '../../src/lib/automations/store.js';
import { appendThreadEntry } from '../../src/lib/automations/threads.js';
import type { RunEvent } from '../../src/lib/automations/types.js';
import { recordAgentSession } from '../../src/lib/local-store.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';

const NOW = new Date('2026-12-03T12:00:00.000Z');

// ─── mediaBucketOf (criterion 1) ──────────────────────────────────────────

describe('mediaBucketOf', () => {
  const cases: Array<[string, string, string]> = [
    ['a.png', 'media', 'image'], ['a.JPG', 'media', 'image'], ['a.jpeg', 'media', 'image'], ['a.gif', 'media', 'image'],
    ['a.webp', 'media', 'image'], ['a.svg', 'media', 'image'],
    ['a.mp4', 'media', 'video'], ['a.mov', 'media', 'video'], ['a.webm', 'media', 'video'],
    ['a.mp3', 'media', 'audio'], ['a.m4a', 'media', 'audio'], ['a.wav', 'media', 'audio'],
    ['a.pdf', 'docs', 'pdf'], ['a.md', 'docs', 'text'], ['a.txt', 'docs', 'text'], ['a.csv', 'docs', 'text'], ['a.tsv', 'docs', 'text'],
    ['x/funnel.excalidraw.md', 'boards', 'board'],
    ['a.html', 'pages', 'html'], ['a.htm', 'pages', 'html'],
    ['https://neonbi.example/d', 'links', 'link'], ['http://example.org/x.png', 'links', 'link'],
  ];
  it.each(cases)('%s → %s/%s', (p, bucket, kind) => {
    expect(mediaBucketOf(p)).toEqual({ bucket, kind });
  });
  it.each(['src/x.ts', 'a.json', 'a.docx', 'a.pptx', 'Makefile', '.env', 'http://localhost:5173/', 'http://127.0.0.1/a', 'http://[::1]:3000/',
    'file:///etc/passwd', 'javascript:alert(1)', 'data:image/png;base64,AAA', ''])('%s → null', (p) => {
    expect(mediaBucketOf(p)).toBeNull();
  });
});

// ─── extractFromTranscriptLines (criterion 2) ─────────────────────────────

const asst = (content: unknown, ts = '2026-12-01T10:00:00.000Z') => JSON.stringify({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content } });
const tool = (name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id: `t-${name}`, name, input });
const text = (t: string) => ({ type: 'text', text: t });

describe('extractFromTranscriptLines', () => {
  it('reads what the member wrote, presented, drew and put in its replies', () => {
    const lines = [
      asst([tool('Write', { file_path: '/p/out/a.png', content: 'x' })]),
      asst([tool('NotebookEdit', { notebook_path: '/p/nb.ipynb' })]),
      asst([tool('Edit', { file_path: '/p/report.html', old_string: 'a', new_string: 'b' })]),
      asst([tool('Bash', { command: 'cd /p && dreamcontext present a.html b.png --title "Two things"' })]),
      asst([tool('Bash', { command: 'npx dreamcontext super open pdf --size large --present x.pdf' })]),
      asst([tool('Bash', { command: 'dreamcontext whiteboard draw funnel --spec /tmp/s.json' })]),
      asst([text('Here: ![](shot.png) and [NeonBI](https://neonbi.com/d).')]),
    ];
    const got = extractFromTranscriptLines(lines).map((s) => [s.via, s.ref]);
    expect(got).toEqual([
      ['write', '/p/out/a.png'], ['write', '/p/nb.ipynb'], ['edit', '/p/report.html'],
      ['present', 'a.html'], ['present', 'b.png'], ['present', 'x.pdf'], ['board', 'funnel'],
      ['text', 'shot.png'], ['text', 'https://neonbi.com/d'],
    ]);
    expect(extractFromTranscriptLines([lines[6]])[1].label).toBe('NeonBI');
  });

  it('skips an Edit of code, a bare URL, fenced shapes, a user line and a super open without --present', () => {
    const fenced = 'Look:\n```md\n![](fenced.png) [x](https://fenced.example/)\n```\nand `![](inline.png)` done';
    const lines = [
      asst([tool('Edit', { file_path: '/p/src/x.ts' })]),
      asst([text('See https://bare.example/page for more.')]),
      asst([text(fenced)]),
      asst([tool('Bash', { command: 'echo "```"; dreamcontext super open image a.png' })]),
      JSON.stringify({ type: 'user', timestamp: '2026-12-01T10:00:00.000Z', message: { role: 'user', content: [text('![](owner.png) [o](https://owner.example/)'), tool('Write', { file_path: '/p/o.png' })] } }),
      'not json',
    ];
    expect(extractFromTranscriptLines(lines)).toEqual([]);
  });
});

// ─── The collector behind the real gate (criteria 3, 4) ───────────────────

let projectRoot: string;
let contextRoot: string;
let home: string;
let outside: string;
let realHome: string | undefined;

beforeEach(() => {
  _resetMemberMediaCache();
  projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dc-media-')));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-media-home-')));
  outside = realpathSync(mkdtempSync(join(tmpdir(), 'dc-media-out-')));
  realHome = process.env.HOME;
  process.env.HOME = home;
  createAgent(contextRoot, { slug: 'herodot', title: 'Herodot', prompt: 'herodot charts the fictional Acme numbers.', learning: false }, { approve: { now: NOW, home } });
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  for (const d of [projectRoot, home, outside]) rmSync(d, { recursive: true, force: true });
});

function file(rel: string, body = 'x'): string {
  const abs = join(projectRoot, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, body);
  return abs;
}

let seq = 0;
function transcript(lines: string[]): string {
  const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  recordAgentSession(projectRoot, 'herodot', id, 'chat', home, NOW);
  const dir = join(home, '.claude', 'projects', '-tmp-fictional-acme');
  mkdirSync(dir, { recursive: true });
  const p = join(dir, `${id}.jsonl`);
  writeFileSync(p, lines.join('\n') + '\n');
  return p;
}

const collect = (): MemberMedia => collectMemberMedia({ projectRoot, contextRoot }, 'herodot', { listable: mediaListable(contextRoot) }, { home });
const paths = (m: MemberMedia) => m.items.map((i) => i.path ?? i.url);

describe('collectMemberMedia with the real list gate', () => {
  it('lists only regular project files the viewer would serve', () => {
    const kept = file('out/chart.png');
    file('out/gone.png');
    const secret = join(outside, 'secret.png'); writeFileSync(secret, 'x');
    const granted = join(outside, 'granted.png'); writeFileSync(granted, 'x');
    writeFileSync(join(contextRoot, 'state', '.file-grants.json'), JSON.stringify({ paths: [granted] }));
    symlinkSync(secret, join(projectRoot, 'out', 'link.png'));
    mkdirSync(join(projectRoot, 'out', 'dir.png'));
    file('_dream_context/apps/acme/data/pic.png');
    const wt = join(outside, 'wt'); mkdirSync(wt); writeFileSync(join(wt, 'only.png'), 'x');
    transcript([
      asst([tool('Write', { file_path: kept })]),
      asst([tool('Write', { file_path: join(projectRoot, 'out', 'gone.png') })]),
      asst([tool('Write', { file_path: join(projectRoot, 'out', 'link.png') })]),
      asst([tool('Write', { file_path: join(projectRoot, 'out', 'dir.png') })]),
      asst([tool('Write', { file_path: '../' + 'escape.png' })]),
      asst([tool('Write', { file_path: secret })]),
      asst([tool('Write', { file_path: granted })]),
      asst([tool('Write', { file_path: join(projectRoot, '_dream_context/apps/acme/data/pic.png') })]),
      asst([tool('Write', { file_path: join(wt, 'only.png') })]),
    ]);
    rmSync(join(projectRoot, 'out', 'gone.png'));
    expect(paths(collect())).toEqual(['out/chart.png']);
  });

  it('a project registered through a symlink still lists a write named by its real path (review r1 nit 3)', () => {
    file('out/real.pdf');
    const link = join(outside, 'proj-link');
    symlinkSync(projectRoot, link);
    transcript([asst([tool('Write', { file_path: join(projectRoot, 'out', 'real.pdf') })])]);
    const ctx = join(link, '_dream_context');
    const m = collectMemberMedia({ projectRoot: link, contextRoot: ctx }, 'herodot', { listable: mediaListable(ctx) }, { home });
    expect(paths(m)).toEqual(['out/real.pdf']);
  });

  it('a deleted scratch file never credits the member with a project file of the same name (review r1)', () => {
    file('README.md');
    file('index.html');
    file('_dream_context/assets/shot.png');
    transcript([
      asst([tool('Write', { file_path: join(outside, 'scratch', 'README.md') })]),
      asst([tool('Write', { file_path: join(outside, 'scratch', 'index.html') })]),
      asst([text('Here: ![](shot.png)')]),
    ]);
    expect(paths(collect())).toEqual([]);
  });

  it('drops inferred brain-internal writes and owner drops, keeps a delivered knowledge document', () => {
    file('_dream_context/state/x.md');
    file('_dream_context/knowledge/report.md');
    file('_dream_context/tmp/agent-drops/shot.png');
    transcript([
      asst([tool('Write', { file_path: join(contextRoot, 'state', 'x.md') })]),
      asst([text('Your shot: ![](shot.png)')]),
    ]);
    writeFileSync(join(contextRoot, 'state', 'q1-prices.md'), [
      '---', 'id: task_Acme01', 'name: Q1 prices', 'status: in_review',
      'deliveries:', '  - round: 1', '    at: "2026-12-02T09:00:00.000Z"', '    by: herodot', '    note: done',
      '    refs:', '      - kind: doc', '        path: knowledge/report.md', '      - kind: branch', '        path: feat/x',
      '  - round: 1', '    at: "2026-12-02T09:00:00.000Z"', '    by: someone-else', '    note: theirs',
      '    refs:', '      - kind: doc', '        path: state/x.md',
      '---', '', '## Why', 'Fictional.', '',
    ].join('\n'));
    const m = collect();
    expect(paths(m)).toEqual(['_dream_context/knowledge/report.md']);
    expect(m.items[0].origin).toEqual({ type: 'task', task: 'q1-prices', label: 'Q1 prices' });
  });

  it('one item per path: newest time, origin task > routine > chat; brain-relative and absolute agree', () => {
    createAutomation(contextRoot, { slug: 'morning-note', title: 'Morning note', agent: 'herodot', days: 'daily', at: '08:30', timeoutMinutes: 5 }, { approve: { now: NOW, home } });
    file('_dream_context/automations/output/morning-note/chart.png');
    transcript([
      asst([tool('Write', { file_path: join(contextRoot, 'automations/output/morning-note/chart.png') })], '2026-12-03T11:00:00.000Z'),
      asst([text('Read [the board](https://neonbi.example/d) and again [NeonBI](https://neonbi.example/d)')], '2026-12-01T08:00:00.000Z'),
    ]);
    const RUN = '2026-11-20T08:30:00.000Z';
    appendThreadEntry(contextRoot, 'morning-note', { runId: RUN, kind: 'system', event: 'started', text: '', via: 'runner', now: new Date(RUN) });
    appendThreadEntry(contextRoot, 'morning-note', { runId: RUN, kind: 'agent', text: 'chart', via: 'runner', now: new Date('2026-11-20T08:31:00.000Z'), files: ['automations/output/morning-note/chart.png'] });
    const m = collect();
    const chart = m.items.find((i) => i.path?.endsWith('chart.png'))!;
    expect(m.items.filter((i) => i.path?.endsWith('chart.png'))).toHaveLength(1);
    expect(chart.at).toBe('2026-12-03T11:00:00.000Z');
    expect(chart.origin).toEqual({ type: 'routine', routine: 'morning-note', label: 'Morning note' });
    expect(chart).toMatchObject({ bucket: 'media', kind: 'image', path: '_dream_context/automations/output/morning-note/chart.png', name: 'chart.png', size: 1 });
    const link = m.items.find((i) => i.kind === 'link')!;
    expect(link).toMatchObject({ url: 'https://neonbi.example/d', name: 'the board', bucket: 'links' });
    expect(m.counts).toEqual({ media: 1, docs: 0, boards: 0, pages: 0, links: 1 });
    expect(m.items.map((i) => i.at)).toEqual([...m.items.map((i) => i.at)].sort().reverse());
  });

  it('a run document older than 14 days and six run files over two posts are all listed', () => {
    createAutomation(contextRoot, { slug: 'morning-note', title: 'Morning note', agent: 'herodot', days: 'daily', at: '08:30', timeoutMinutes: 5 }, { approve: { now: NOW, home } });
    const RUN = '2026-10-01T08:30:00.000Z';
    const out = 'automations/output/morning-note';
    const names = ['a.png', 'b.png', 'c.pdf', 'd.md', 'e.html', 'f.csv'];
    for (const n of names) file(`_dream_context/${out}/${n}`);
    const doc = file(`_dream_context/${out}/run.md`, '# Report\n\nQuiet.\n\n## Detail\n\n- nothing moved\n');
    appendThreadEntry(contextRoot, 'morning-note', { runId: RUN, kind: 'system', event: 'started', text: '', via: 'runner', now: new Date(RUN) });
    appendThreadEntry(contextRoot, 'morning-note', { runId: RUN, kind: 'agent', text: 'one', via: 'runner', now: new Date('2026-10-01T08:31:00.000Z'), files: names.slice(0, 3).map((n) => `${out}/${n}`) });
    appendThreadEntry(contextRoot, 'morning-note', { runId: RUN, kind: 'agent', text: 'two', via: 'runner', now: new Date('2026-10-01T08:32:00.000Z'), files: names.slice(3).map((n) => `${out}/${n}`) });
    appendThreadEntry(contextRoot, 'morning-note', { runId: RUN, kind: 'system', event: 'ok', text: '', via: 'runner', now: new Date('2026-10-01T08:33:00.000Z') });
    recordRun(contextRoot, 'morning-note', {
      firedAt: RUN, startedAt: RUN, finishedAt: '2026-10-01T08:33:00.000Z', status: 'ok', exitCode: 0, outputPath: doc, error: null,
      sessionId: null, costUsd: null, numTurns: null, permissionDenials: 0, durationMs: 180_000,
    } as RunEvent);
    const got = paths(collect()).sort();
    expect(got).toEqual([...names, 'run.md'].map((n) => `_dream_context/${out}/${n}`).sort());
  });

  it('a board drawn by slug resolves to its file; an unknown slug is dropped', () => {
    file('_dream_context/whiteboards/funnel/funnel.excalidraw.md');
    transcript([
      asst([tool('Bash', { command: 'dreamcontext whiteboard draw funnel --spec s.json && dreamcontext whiteboard add ghost note' })]),
    ]);
    const m = collect();
    expect(m.items).toMatchObject([{ bucket: 'boards', kind: 'board', path: '_dream_context/whiteboards/funnel/funnel.excalidraw.md' }]);
  });

  it('re-reads a transcript that grew', () => {
    file('out/a.png'); file('out/b.png');
    const p = transcript([asst([tool('Write', { file_path: join(projectRoot, 'out/a.png') })])]);
    expect(paths(collect())).toEqual(['out/a.png']);
    writeFileSync(p, [asst([tool('Write', { file_path: join(projectRoot, 'out/a.png') })]), asst([tool('Write', { file_path: join(projectRoot, 'out/b.png') })], '2026-12-02T10:00:00.000Z')].join('\n') + '\n');
    const later = new Date(Date.now() + 5000); utimesSync(p, later, later);
    expect(paths(collect())).toEqual(['out/b.png', 'out/a.png']);
  });
});

// ─── The route (criterion 5) ──────────────────────────────────────────────

function fakeRes(): { res: ServerResponse; status: () => number; body: () => unknown; headers: Record<string, unknown> } {
  let code = 0;
  let body: unknown = null;
  const headers: Record<string, unknown> = {};
  const r = {
    statusCode: 200,
    setHeader(k: string, v: unknown) { headers[k.toLowerCase()] = v; },
    getHeader(k: string) { return headers[k.toLowerCase()]; },
    writeHead(c: number, h?: Record<string, unknown>) { code = c; for (const [k, v] of Object.entries(h ?? {})) headers[k.toLowerCase()] = v; return r; },
    write() { return true; },
    end(d?: string | Buffer) { if (d !== undefined) { const s = String(d); try { body = JSON.parse(s); } catch { body = s; } } },
  };
  return { res: r as unknown as ServerResponse, status: () => code || r.statusCode, body: () => body, headers };
}
const desktopReq = (url: string) => ({ url, method: 'GET', headers: { host: '127.0.0.1', 'x-dreamcontext-desktop': '1' }, socket: { remoteAddress: '127.0.0.1' } }) as unknown as IncomingMessage;

describe('GET /api/agents/:slug/media', () => {
  let desktop: string | undefined;
  beforeEach(() => { desktop = process.env.DREAMCONTEXT_DESKTOP; process.env.DREAMCONTEXT_DESKTOP = '1'; });
  afterEach(() => { if (desktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = desktop; });

  it('403 off the desktop', async () => {
    delete process.env.DREAMCONTEXT_DESKTOP;
    const r = fakeRes();
    await handleAgentsMedia(desktopReq('/api/agents/herodot/media'), r.res, { slug: 'herodot' }, contextRoot);
    expect(r.status()).toBe(403);
  });

  it('404 for an unknown slug; 200 with names, kinds and origins (no contents) for a member', async () => {
    file('out/note.md', 'SECRET-BODY-TEXT');
    transcript([asst([tool('Write', { file_path: join(projectRoot, 'out/note.md') })])]);
    const miss = fakeRes();
    await handleAgentsMedia(desktopReq('/api/agents/nobody/media'), miss.res, { slug: 'nobody' }, contextRoot);
    expect(miss.status()).toBe(404);
    const hit = fakeRes();
    await handleAgentsMedia(desktopReq('/api/agents/herodot/media'), hit.res, { slug: 'herodot' }, contextRoot);
    expect(hit.status()).toBe(200);
    const body = hit.body() as MemberMedia;
    expect(body.items).toMatchObject([{ path: 'out/note.md', kind: 'text', bucket: 'docs', origin: { type: 'chat' } }]);
    expect(JSON.stringify(body)).not.toContain('SECRET-BODY-TEXT');
    expect(hit.headers['cache-control']).toBe('no-store');
  });

  it('has its route-policy row', () => {
    expect(ROUTE_POLICY['GET /api/agents/:slug/media']).toBeTruthy();
  });
});
