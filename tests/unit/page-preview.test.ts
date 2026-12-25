/**
 * A report under a Super answer was an empty tile on the phone (owner 2026-12-13: "Bu rapor
 * onizlemeleri gozuksun telefon appinde"): the preview tile asked `thumb=` of every file, and only
 * a picture had an answer. page-preview.ts draws a page's first screen and a PDF's first page.
 *
 * Proves: a page is drawn once per file version and theme (the kit page, its own text, the theme
 * asked), cached, two asks at once draw once; a PDF ignores the theme; a secret page, a failed
 * shot or a non-page is null; the tile's kind rule; the shared tile asks `thumb=` for pages.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { hasPagePreview, pagePreview, previewSchemeOf, resetPagePreviewForTests } from '../../src/server/page-preview.js';
import { aged } from '../helpers/aged.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

let root: string;
let home: string;
beforeEach(() => {
  root = join(tmpdir(), `dc-page-preview-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(root, 'report.html'), '<!doctype html><html><body><h1 class="dc-h1">Paket detayı</h1></body></html>');
  writeFileSync(join(root, 'doc.pdf'), '%PDF-1.4 fake');
  writeFileSync(join(root, 'note.md'), '# note');
  aged(root);
  resetPagePreviewForTests();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const stOf = (p: string) => statSync(p);

describe('page preview', () => {
  it('draws a page once per version and theme, in the kit page, cached; two asks share one draw', async () => {
    const abs = join(root, 'report.html');
    const pages: string[] = [];
    const shootPage = async (page: string) => { pages.push(page); await new Promise((r) => setTimeout(r, 10)); return JPEG; };
    const [a, b] = await Promise.all([
      pagePreview(abs, stOf(abs), { scheme: 'dark', home, shootPage }),
      pagePreview(abs, stOf(abs), { scheme: 'dark', home, shootPage }),
    ]);
    expect(a?.type).toBe('image/jpeg');
    expect(b?.abs).toBe(a?.abs);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain('Paket detayı');
    expect(pages[0]).toMatch(/dark/);
    expect(readFileSync(a!.abs).equals(JPEG)).toBe(true);
    // The cache answers without a second draw; the other theme is its own picture.
    await pagePreview(abs, stOf(abs), { scheme: 'dark', home, shootPage });
    expect(pages).toHaveLength(1);
    const light = await pagePreview(abs, stOf(abs), { scheme: 'light', home, shootPage });
    expect(light?.abs).not.toBe(a?.abs);
    expect(pages).toHaveLength(2);
    // A changed file is drawn again.
    utimesSync(abs, new Date(), new Date(Date.now() + 5000));
    await pagePreview(abs, stOf(abs), { scheme: 'dark', home, shootPage });
    expect(pages).toHaveLength(3);
    // Nothing written beside the owner's file.
    expect(readdirSync(root).sort()).toEqual(['doc.pdf', 'home', 'note.md', 'report.html']);
  });

  it('the caller writes the page\'s own pictures in before it is drawn', async () => {
    const abs = join(root, 'report.html');
    let seen = '';
    await pagePreview(abs, stOf(abs), { scheme: 'light', home, page: (h) => h.replace('Paket', 'Inlined'), shootPage: async (p) => { seen = p; return JPEG; } });
    expect(seen).toContain('Inlined detayı');
  });

  it('a PDF is its first page, one picture for both themes', async () => {
    const abs = join(root, 'doc.pdf');
    let runs = 0;
    const shootPdf = async (_abs: string, out: string) => { runs++; writeFileSync(out, JPEG); return true; };
    const d = await pagePreview(abs, stOf(abs), { scheme: 'dark', home, shootPdf });
    const l = await pagePreview(abs, stOf(abs), { scheme: 'light', home, shootPdf });
    expect(d?.abs).toBe(l?.abs);
    expect(runs).toBe(1);
  });

  it('no picture: a secret in the page, a failed shot, not JPEG, not a page', async () => {
    const secret = join(root, 'secret.html');
    writeFileSync(secret, '<p>sk-ant-api03-' + 'a'.repeat(90) + '</p>');
    let shot = false;
    expect(await pagePreview(secret, stOf(secret), { scheme: 'light', home, shootPage: async () => { shot = true; return JPEG; } })).toBeNull();
    expect(shot).toBe(false);
    const abs = join(root, 'report.html');
    expect(await pagePreview(abs, stOf(abs), { scheme: 'light', home, shootPage: async () => null })).toBeNull();
    resetPagePreviewForTests();
    expect(await pagePreview(abs, stOf(abs), { scheme: 'light', home, shootPage: async () => Buffer.from('<html>') })).toBeNull();
    const md = join(root, 'note.md');
    expect(await pagePreview(md, stOf(md), { scheme: 'light', home })).toBeNull();
    expect(existsSync(join(home, '.dreamcontext', 'cache', 'image-previews')) ? readdirSync(join(home, '.dreamcontext', 'cache', 'image-previews')).filter((n) => n.endsWith('.tmp.jpg')) : []).toEqual([]);
  });

  it('which files and themes', () => {
    expect(hasPagePreview('/a/b.HTML')).toBe(true);
    expect(hasPagePreview('/a/b.htm')).toBe(true);
    expect(hasPagePreview('/a/b.pdf')).toBe(true);
    expect(hasPagePreview('/a/b.md')).toBe(false);
    expect(previewSchemeOf('dark')).toBe('dark');
    expect(previewSchemeOf('<x>')).toBe('light');
    expect(previewSchemeOf(null)).toBe('light');
  });
});

describe('the shared preview tile', () => {
  it('asks a picture of pictures, report pages and PDFs; a board or a note keeps its mark', async () => {
    const { hasPreviewPicture } = await import('../../dashboard/src/components/sleepy/chat/PresentRow.js');
    expect(hasPreviewPicture('html', 'docs/rapor.html')).toBe(true);
    expect(hasPreviewPicture('html', 'http://localhost:5173/')).toBe(false);
    expect(hasPreviewPicture('pdf', 'a.pdf')).toBe(true);
    expect(hasPreviewPicture('image', 'a.png')).toBe(true);
    expect(hasPreviewPicture('board', 'a.excalidraw.md')).toBe(false);
    expect(hasPreviewPicture('md', 'a.md')).toBe(false);
  });

  it('the tile draws the server\'s picture with a skeleton and falls back to the mark', () => {
    const tsx = readFileSync(new URL('../../dashboard/src/components/sleepy/chat/PresentRow.tsx', import.meta.url), 'utf8');
    expect(tsx).toMatch(/thumb: THUMB_LARGE, \.\.\.\(kind === 'html' \? \{ scheme: resolved \}/);
    expect(tsx).toContain('pg-present-preview-skeleton');
    expect(tsx).toMatch(/onError=\{\(\) => \{ setSeen\(\{ src, state: 'none' \}\);/);
  });
});
