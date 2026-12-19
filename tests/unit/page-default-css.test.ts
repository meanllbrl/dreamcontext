/**
 * A project web page with no CSS of its own reads with margins and a rhythm (owner 2026-10-31,
 * "padding vs."), a page with CSS is left alone, and the default moves neither the sandbox nor
 * the CSP.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageDefaultCss } from '../../dashboard/src/lib/pageDefaultCss.js';
import { SANDBOX_CSP, buildSandboxSrcdoc } from '../../dashboard/src/lib/sandboxHtml.js';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf-8');

describe('pageDefaultCss', () => {
  it('a page on a card brings its margin; a reader column does not double it', () => {
    expect(pageDefaultCss(true)).toContain('padding: var(--space-6);');
    expect(pageDefaultCss(false)).toContain('padding: 0;');
  });

  it('every rule is gated on a body with no CSS of its own, or on a kit page', () => {
    const selectors = (pageDefaultCss(true).match(/^\S[^{\n]*\{/gm) ?? []).filter((s) => !s.startsWith('/*'));
    expect(selectors.length).toBeGreaterThan(10);
    for (const s of selectors) {
      expect(
        s.includes(':root:not([style]):not(:has(style:not([data-dc-host]), [style]:not(.dc-doc *))) body')
        || s.startsWith('body:where(:has(> .dc-doc))'),
        s,
      ).toBe(true);
    }
  });

  it('a kit page keeps its inset and stays inside the panel even with a <style> of its own (owner 2026-12-08)', () => {
    const css = pageDefaultCss(true);
    // Weighs what the kit's own `body` rule weighs: later than the kit, earlier than the page.
    expect(css).toMatch(/^body:where\(:has\(> \.dc-doc\)\) \{\n  max-width: calc\(960px \+ 2 \* var\(--space-6\)\);\n  margin-inline: auto;\n  padding: var\(--space-6\);/m);
    expect(pageDefaultCss(false)).toMatch(/^body:where\(:has\(> \.dc-doc\)\) \{[^}]*padding: 0;/m);
    // A code block wider than its column scrolls inside itself; a self-drawn box (a mockup) never
    // does: it keeps its width and is scaled to the column (lib/fitWide.ts, owner 2026-12-17).
    expect(css).toContain('body:where(:has(> .dc-doc)) :where(.dc-doc, .dc-stack, .dc-grid, .dc-card) > :where(pre):where(:not([class*="dc-"])) {\n  max-width: 100%;\n  overflow-x: auto;');
    expect(css).not.toContain(':where(div, figure, section, pre)');
  });

  it('a two-up grid of pictures, stacks or self-drawn mockups stacks in a narrow panel (kit)', () => {
    const kit = read('dashboard/src/components/sleepy/chat/chat-html-kit.css');
    expect(kit).toContain('.dc-grid--2:has(> .dc-stack, > figure, > .dc-img, > :not([class*="dc-"])),');
    expect(kit).toContain('grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr));');
  });

  it('bare elements have zero specificity, so a dc- class beats them', () => {
    const bare = (pageDefaultCss(true).match(/^\S[^{\n]*\{/gm) ?? []).filter((s) => !s.startsWith(':root') && !s.startsWith('body') && !s.startsWith('/*'));
    expect(bare.length).toBeGreaterThan(5);
    for (const s of bare) expect(s).toMatch(/^:where\(.+\) :where\(.+\) \{/);
  });

  it('marks every style of the host, so any other is the page\'s', () => {
    const doc = buildSandboxSrcdoc({ html: '', css: '.kit{}', tokens: {}, overrideCss: '.o{}' });
    const tags = doc.match(/<style[^>]*>/g) ?? [];
    expect(tags.length).toBe(4);
    for (const tag of tags) expect(tag).toBe('<style data-dc-host>');
  });

  it('holds no colour of its own', () => {
    expect(pageDefaultCss(true)).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i);
  });

  it('every token it names reaches the frame', () => {
    const kit = read('dashboard/src/components/sleepy/chat/chatHtmlKit.ts');
    const names = new Set(pageDefaultCss(true).match(/--[a-z0-9-]+/g));
    for (const n of names) expect(kit, n).toContain(`'${n}'`);
  });

  it('comes after the kit and the sandbox stays as it was', () => {
    const doc = buildSandboxSrcdoc({ html: '<p>x</p>', css: '.kit{}', tokens: {}, overrideCss: pageDefaultCss(true) });
    expect(doc.indexOf('.kit{}')).toBeLessThan(doc.indexOf('.dc-doc > * +'));
    expect(doc).toContain(`content="${SANDBOX_CSP}"`);
    expect(SANDBOX_CSP).toContain("default-src 'none'");
    expect(pageDefaultCss(true)).not.toMatch(/url\(|@import/);
  });

  it("leaves the kit graph's svg alone (its engine sizes it) and still fits every other svg", () => {
    expect(pageDefaultCss(true)).toContain(':where(img, svg:not(.dc-graph-svg), video) { max-width: 100%; height: auto; }');
  });

  it('both page surfaces carry the kit runtime with the kit CSS (graph and tabs work as in a chat block)', () => {
    const reader = read('dashboard/src/components/appLink/DocumentReader.tsx');
    expect(reader).toMatch(/headScript: \[HEIGHT_BRIDGE,[^\n]*KIT_BEHAVIOUR\]\.join/);
    // The file viewer builds its page through buildReportSrcdoc (shared with the Telegram kit).
    expect(read('dashboard/src/components/layout/FrameViewer.tsx')).toContain('buildReportSrcdoc(html, ');
    expect(read('dashboard/src/lib/reportSrcdoc.ts')).toContain("${ZOOM_BRIDGE}\\n${FIT_WIDE_BRIDGE}\\n${KIT_BEHAVIOUR}`");
    // The sandbox does not move with it.
    for (const p of ['dashboard/src/components/appLink/DocumentReader.tsx', 'dashboard/src/components/layout/FrameViewer.tsx']) {
      const src = read(p);
      expect(src).toContain('sandbox={CHAT_HTML_SANDBOX}');
      expect(src).toContain('allow={SANDBOX_ALLOW}');
      expect(src).not.toContain('allow-same-origin');
    }
  });

  it('both page surfaces use it', () => {
    expect(read('dashboard/src/components/appLink/DocumentReader.tsx')).toContain('overrideCss: pageDefaultCss(fill)');
    expect(read('dashboard/src/components/layout/FrameViewer.tsx')).toContain('buildReportSrcdoc(html, ');
    expect(read('dashboard/src/lib/reportSrcdoc.ts')).toContain('pageDefaultCss(true)');
  });
});
