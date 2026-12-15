/**
 * A Threads post's file opens from the project that posted it (threads-dosya-ac, 2026-12-15).
 *
 * The owner could not open a PDF attached to another project's post: the card had no press at
 * all. The fix opens it in the chat's viewers scoped to the post's project; these tests pin the
 * two halves that make that work across projects: the post's stored path becomes the path that
 * project's file route reads, and that route serves it from THAT project only (no symlink out).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleGraphContentGet } from '../../src/server/routes/graph.js';
import { threadFilePath } from '../../dashboard/src/components/threads/threadsModel.js';

function makeRes(preset: Record<string, string> = {}) {
  let statusCode = 0;
  const headers: Record<string, string> = { ...preset };
  const chunks: Buffer[] = [];
  const sink = new PassThrough();
  sink.on('data', (c: Buffer) => { chunks.push(Buffer.from(c)); });
  const finished = new Promise<void>((resolve) => { sink.on('finish', () => resolve()); sink.on('close', () => resolve()); });
  const res = Object.assign(sink, {
    setHeader(n: string, v: string) { headers[n] = v; },
    getHeader(n: string) { return headers[n]; },
    writeHead(code: number) { statusCode = code; return res; },
  }) as unknown as ServerResponse;
  return { res, headers, status: () => statusCode, text: () => Buffer.concat(chunks).toString('utf-8'), done: () => finished };
}

const PDF = '%PDF-1.7\n%%EOF\n';
const POST_PATH = '_dream_context/tmp/super/durum-raporu/durum-15ara-1400.pdf';

describe('threadFilePath', () => {
  it('keeps an attachment written with _dream_context/ and anchors a brain-relative one in the brain', () => {
    expect(threadFilePath(POST_PATH)).toBe(POST_PATH);
    expect(threadFilePath('automations/output/x/REEL.mp4')).toBe('_dream_context/automations/output/x/REEL.mp4');
    expect(threadFilePath('./tools/plan.json')).toBe('_dream_context/tools/plan.json');
  });
  it('reads a body path project-relative, like a chat chip', () => {
    expect(threadFilePath('src/cli.ts', true)).toBe('src/cli.ts');
    expect(threadFilePath(POST_PATH, true)).toBe(POST_PATH);
  });
});

describe('another project\'s post file opens from that project', () => {
  let base: string;
  let other: string;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'dc-threads-file-'));
    other = join(base, 'harbor', '_dream_context');
    mkdirSync(join(other, 'tmp', 'super', 'durum-raporu'), { recursive: true });
    writeFileSync(join(other, 'tmp', 'super', 'durum-raporu', 'durum-15ara-1400.pdf'), PDF);
    writeFileSync(join(base, 'secret.pdf'), PDF);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const open = async (root: string, brainRel: string, preset: Record<string, string> = {}) => {
    const r = makeRes(preset);
    await handleGraphContentGet({ url: `/api/graph/content?path=${encodeURIComponent(brainRel)}&raw=1`, headers: {} } as unknown as IncomingMessage, r.res, {}, root);
    await r.done();
    return r;
  };

  it('serves the posted PDF from the posting project', async () => {
    const brainRel = threadFilePath(POST_PATH).slice('_dream_context/'.length);
    const r = await open(other, brainRel);
    expect(r.status()).toBe(200);
    expect(r.text()).toBe(PDF);
  });

  it('on the phone listener a PDF may be framed by the app\'s own page, never another site', async () => {
    const r = await open(other, 'tmp/super/durum-raporu/durum-15ara-1400.pdf', { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' });
    expect(r.status()).toBe(200);
    expect(r.headers['Content-Security-Policy']).toBe("frame-ancestors 'self'");
    expect(r.headers['X-Frame-Options']).toBe('SAMEORIGIN');
    const desk = await open(other, 'tmp/super/durum-raporu/durum-15ara-1400.pdf');
    expect(desk.headers['Content-Security-Policy']).toBeUndefined();
  });

  it('refuses a symlink that leads out of that project', async () => {
    symlinkSync(join(base, 'secret.pdf'), join(other, 'tmp', 'link.pdf'));
    const r = await open(other, 'tmp/link.pdf');
    expect(r.status()).toBe(400);
    const up = await open(other, '../../secret.pdf');
    expect(up.status()).toBe(400);
  });
});
