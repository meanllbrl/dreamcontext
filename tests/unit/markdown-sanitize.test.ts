/**
 * One sanitizer for page text (knowledge-jakob C8). The repo's vitest has no DOM, so DOMPurify's
 * own run over the hostile page is proven in real Chromium by `scripts/verify/knowledge-jakob.mjs`.
 * Here: which links may open, and that every place page text becomes HTML goes through the one
 * sanitizer.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isOpenableHref } from '../../dashboard/src/lib/markdownSanitize.js';

const src = (p: string) => readFileSync(join(__dirname, '../../dashboard/src', p), 'utf8');

describe('isOpenableHref', () => {
  it.each(['https://example.com', 'http://x.y/z', 'mailto:a@b.c', 'msa.pdf', '../notes/a.md', 'assets/a.png'])('opens %s', (h) => {
    expect(isOpenableHref(h)).toBe(true);
  });
  it.each(['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', '//evil.example', '', 'tel:1'])('keeps %s inert', (h) => {
    expect(isOpenableHref(h)).toBe(false);
  });
});

describe('every HTML sink for page text goes through markdownSanitize', () => {
  it('the reader uses the shared sanitizer, not its own config', () => {
    const reader = src('components/core/MarkdownPreview.tsx');
    expect(reader).toContain("from '../../lib/markdownSanitize'");
    expect(reader).not.toContain('ALLOWED_URI_REGEXP');
    expect(reader).not.toContain('DOMPurify');
  });
  it('the editor writes HTML only from renderSafeMarkdown', () => {
    const editor = src('pages/knowledge/KnowledgeEditor.tsx');
    const sinks = editor.match(/\.innerHTML\s*=\s*[^;]+;/g) ?? [];
    expect(sinks.length).toBeGreaterThan(0);
    for (const s of sinks) expect(s).toMatch(/innerHTML\s*=\s*renderSafeMarkdown\(/);
    expect(editor).not.toContain('dangerouslySetInnerHTML');
  });
  it('banners, picker rows and chips draw page data as text', () => {
    for (const f of ['pages/knowledge/ConflictBanner.tsx', 'pages/knowledge/PageBody.tsx']) {
      expect(src(f)).not.toContain('dangerouslySetInnerHTML');
      expect(src(f)).not.toContain('innerHTML');
    }
    expect(src('pages/knowledge/KnowledgeEditor.tsx')).toContain('el.textContent = this.label');
  });
});
