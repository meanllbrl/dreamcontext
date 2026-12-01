/**
 * A slide deck in a sandboxed page steps (owner video, 2026-11-28: "Önceki / Sonraki" moved the
 * counter, never the slide). The roots, each pinned here; the browser half (one slide shown,
 * Next and the arrow keys step it, a `#4` link stays in the document, Chromium and WebKit) is
 * scripts/verify/sandbox-deck.mjs.
 *   1. The kit's fullscreen slide layout outranked the author's "hide the other slides" rule
 *      (and on paper every slide must still print).
 *   2. A srcdoc's base is the app's, so `history.replaceState('#3')` threw and `<a href="#3">`
 *      left the document; in WebKit even an in-document fragment navigation fires the frame's
 *      `load`, which the host reads as the page leaving.
 *   3. A page that pasted the kit kept the old rule after the kit was fixed.
 */
import { describe, expect, it } from 'vitest';
import { CHAT_HTML_KIT_CSS } from '../../dashboard/src/components/sleepy/chat/chatHtmlKit.js';
import {
  buildSandboxSrcdoc, KIT_COPY_PATTERN, SRCDOC_BASE, withoutKitCopy,
} from '../../dashboard/src/lib/sandboxHtml.js';
import { buildReportSrcdocServer } from '../../src/lib/telegram/chat-kit.js';

const KIT_HEAD = 'chat-html-kit.css — the class kit';

describe('a deck in a sandboxed page', () => {
  it('the fullscreen slide layout weighs one class, so an author rule hiding a slide wins', () => {
    expect(CHAT_HTML_KIT_CSS).toContain(':where(html[data-dc-mode="full"]) .dc-slide {');
    // No unwrapped mode rule sets a slide's display on screen.
    const rules = CHAT_HTML_KIT_CSS.match(/(?:^|\n)html\[data-dc-mode="full"\] \.dc-slide \{[^}]*\}/g) ?? [];
    for (const r of rules) expect(r).not.toMatch(/display:/);
  });

  it('on paper every slide is shown, whatever the author hides on screen', () => {
    const print = CHAT_HTML_KIT_CSS.match(/@media print \{[^@]*?\n\}/)?.[0] ?? '';
    expect(print).toContain('html:not([data-dc-mode="full"]) .dc-slide { display: block !important; }');
    expect(print).toContain('html[data-dc-mode="full"] .dc-slide { display: flex !important; }');
  });

  it('a srcdoc frame takes its own address as base, before any author markup', () => {
    const doc = buildSandboxSrcdoc({ html: '<a href="#s3">3</a>', css: '', tokens: {} });
    const base = doc.indexOf(SRCDOC_BASE);
    expect(base).toBeGreaterThan(doc.indexOf('Content-Security-Policy'));
    expect(base).toBeLessThan(doc.indexOf('<body>'));
    // Only a real srcdoc (the Telegram builders serve the same text over http), fragment or not.
    expect(SRCDOC_BASE).toContain("location.href.split('#')[0] !== 'about:srcdoc'");
    expect(SRCDOC_BASE.indexOf('</script')).toBe(SRCDOC_BASE.length - '</script>'.length);
  });

  it('an in-page link moves the address without a navigation, after the author had its say', () => {
    expect(SRCDOC_BASE).toContain("window.addEventListener('click'");
    expect(SRCDOC_BASE).toContain('e.defaultPrevented');
    expect(SRCDOC_BASE).toContain("href.charAt(0) !== '#'");
    expect(SRCDOC_BASE).toContain('history.replaceState(history.state, \'\', href)');
    expect(SRCDOC_BASE).toContain("new HashChangeEvent('hashchange'");
  });

  it('a pasted copy of the kit is dropped and the author CSS around it stays', () => {
    expect(CHAT_HTML_KIT_CSS.replace(KIT_COPY_PATTERN, '').trim()).toBe('');
    const page = `<style>:root { --x: 1; }\n${CHAT_HTML_KIT_CSS}\n.dc-slide:not(.on) { display: none; }</style><p>hi</p>`;
    const out = withoutKitCopy(page, CHAT_HTML_KIT_CSS);
    expect(out).not.toContain(KIT_HEAD);
    expect(out).toContain(':root { --x: 1; }');
    expect(out).toContain('.dc-slide:not(.on) { display: none; }');
    expect(out).toContain('<p>hi</p>');
    // A page that only names the file keeps everything.
    expect(withoutKitCopy('<p>see chat-html-kit.css</p>', CHAT_HTML_KIT_CSS)).toBe('<p>see chat-html-kit.css</p>');
  });

  it('the span never crosses a </style>: a quoted header line keeps the markup after it', () => {
    const quoted = `<pre>/**\n * ${KIT_HEAD}</pre><section class="dc-slide">keep me</section>`;
    const page = `${quoted}<style>${CHAT_HTML_KIT_CSS}</style>`;
    const out = withoutKitCopy(page, CHAT_HTML_KIT_CSS);
    expect(out).toContain('keep me');
    expect(out.split(KIT_HEAD).length - 1).toBe(1); // the quoted line stays, the copy goes
  });

  it('a frame whose own kit is not the chat kit (Lab) keeps a pasted copy: nothing stands in for it', () => {
    const page = `<style>${CHAT_HTML_KIT_CSS}</style>`;
    expect(withoutKitCopy(page, '.lk-card { padding: 4px; }')).toBe(page);
  });

  it('the Telegram mirror drops the copy and carries the base the same way', () => {
    const page = `<style>${CHAT_HTML_KIT_CSS}\n.mine { color: red; }</style>`;
    const doc = buildReportSrcdocServer(page, {});
    expect(doc).toContain(SRCDOC_BASE);
    expect(doc).toContain('.mine { color: red; }');
    // The host kit is in once (its own <style>), the pasted one is gone.
    expect(doc.split(KIT_HEAD).length - 1).toBe(1);
  });
});
