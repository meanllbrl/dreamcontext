/**
 * The look an agent's page gets before the owner sees it (owner 2026-12-22: reports were hard to
 * read, ugly, and the "Öneri" diagram was broken on screen). Text half here on markup alone; drawn
 * half in the real headless Chromium, against pages broken on purpose, one per finding.
 */
import { describe, it, expect } from 'vitest';
import { CHECK_WIDTHS, NOT_DRAWN_NOTE, checkReport, codeWords, checkReportText, newReportLine, readReply, type ReportCode } from '../../src/lib/report/check.js';
import { findChromium } from '../../src/lib/chromium-shot.js';
import { reportTemplate } from '../../src/lib/report/template.js';

const REL = '_dream_context/tmp/super/orders.html';
const page = (body: string, head = ''): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Orders</title>${head}</head><body><div class="dc-doc">${body}</div></body></html>`;
const report = (body: string): string => page(`<article class="dc-report"><header class="dc-report-top"><h1>Orders arrive late</h1><div class="dc-report-ask"><p>No decision needed</p></div></header>${body}</article>`);
const finding = (picture: string, title = 'Phone orders get lost'): string => `<section class="dc-report-section dc-report-finding"><div class="dc-report-finding-no">1</div><div><h2>${title}</h2>${picture}</div></section>`;
const TILES = '<figure class="dc-report-figure"><div class="dc-report-tiles"><div class="dc-report-tile">1<small>day</small></div></div></figure>';
const codes = (html: string): ReportCode[] => checkReportText(html, REL).blocking.map((f) => f.code);

describe('the text half', () => {
  it('refuses a page of the old kind: not on the template, codes and tables in the main part', () => {
    const old = page('<h1>Memory proposal</h1><p>See src/lib/recall.ts:120 and commit 1f6587160.</p><table class="dc-table"><tr><th>File</th></tr><tr><td>a</td></tr></table>');
    expect(codes(old)).toEqual(expect.arrayContaining(['no_report', 'code_in_main', 'table_in_main']));
  });

  it('refuses a slide deck and a page of inline styles as not on the template', () => {
    expect(codes(page('<div class="dc-slides"><section class="dc-slide"><h1>One</h1></section></div>'))).toContain('no_report');
    expect(codes('<!doctype html><body style="font:16px Arial"><h1 style="color:#123">Report</h1><p>Words.</p></body>')).toContain('no_report');
  });

  it('names the exact command that starts the page again, safe to paste in a shell', () => {
    expect(newReportLine(page('<h1>Say "$(rm -rf x)" `now`</h1>'), REL)).toBe('dreamcontext report new orders-report --title "Say (rm -rf x) now"');
    expect(newReportLine('<p>x</p>', '_dream_context/tmp/super/Sipariş Özeti.html')).toBe('dreamcontext report new siparis-ozeti-report --title "What came out, as one claim"');
    const f = checkReportText(page('<h1>Orders</h1>'), REL).blocking.find((x) => x.code === 'no_report');
    expect(f?.fix).toContain('dreamcontext report new orders-report --title "Orders"');
  });

  it('lets a page that says it is a mockup through', () => {
    const r = checkReportText(page('<div style="width:300px">A screen</div>', '<meta name="dc-page" content="mockup">'), REL);
    expect(r).toEqual({ mockup: true, blocking: [], notes: [] });
  });

  it('wants an answer first and a picture in every finding', () => {
    expect(codes(page(`<article class="dc-report"><h1>Late</h1>${finding(TILES)}</article>`))).toEqual(['no_answer']);
    expect(codes(report(finding('<p class="dc-report-say">Only words.</p>')))).toEqual(['finding_without_picture']);
    expect(codes(report(finding(TILES)))).toEqual([]);
    expect(codes(report(finding('<figure class="dc-report-figure"><div class="mk-phone"><p>Screen</p></div></figure>')))).toEqual([]);
  });

  it('keeps codes and tables to the closed end, and leaves a web address, a date and a number alone', () => {
    const end = '<footer class="dc-report-end"><details><summary>Detail</summary><p>src/lib/recall.ts:12, 1f6587160</p><pre>npm test</pre><table><tr><td>x</td></tr></table></details></footer>';
    expect(codes(report(finding(TILES) + end))).toEqual([]);
    expect(codes(report(finding(TILES) + '<pre>npm test</pre>'))).toEqual(['code_in_main']);
    expect(codes(report('<p>On 2026-12-22 we counted 1234567 orders at https://example.com/a/b.html and/or 3/4 of them.</p>'))).toEqual([]);
  });

  it('only notes a bare file name: it may be a product', () => {
    const r = checkReportText(report('<p>Built on Next.js and notes.md</p>'), REL);
    expect(r.blocking).toEqual([]);
    expect(r.notes.join()).toContain('notes.md');
  });

  it.each(['We move to Node.js 20 in May', 'Next.js 15 and D3.js 7', 'React/Next.js or Vue.js/Nuxt.js', 'See acme.com/pricing/index.html', 'www.acme.co.uk/a.md, https://x.io/src/a.ts:3', 'and/or, TCP/IP, 3/4, 24/7, 12.400,00'])('no developer word in: %s', (words) => {
    expect(codeWords(words).codes).toEqual([]);
    expect(codes(report(`<p>${words}</p>`))).toEqual([]);
  });

  it.each([['(src/lib/recall.ts:120-140)', 'src/lib/recall.ts:120-140'], ['recall.ts:12.', 'recall.ts:12'], ['“docs/plan.md”', 'docs/plan.md'], ['commit:1f6587160,', '1f6587160'], ['~/projects/acme', '~/projects/acme'], ['src/lib/index.js', 'src/lib/index.js'], ['.github/workflows/ci.yml', '.github/workflows/ci.yml']])('a developer word: %s', (words, code) => {
    expect(codeWords(`Look at ${words} now`).codes).toEqual([code]);
  });

  // It runs on the app server's own thread: 260 KB of log once took 2 s, 1 MB took 29 s.
  it('costs in step with the page, whatever it holds', () => {
    const N = 400_000;
    const pages: Record<string, string> = {
      letters: 'a'.repeat(N), hex: 'a1'.repeat(N / 2), dots: 'a.'.repeat(N / 2), slashes: 'a/'.repeat(N / 2), files: 'a.ts'.repeat(N / 4), spaces: ' '.repeat(N),
      log: `<pre>${Array.from({ length: 20_000 }, (_, i) => `src/lib/file${i}.ts:${i} ok`).join('\n')}</pre>`,
      paths: Array.from({ length: 20_000 }, (_, i) => `src/lib/file${i}.ts:${i}`).join(' '),
      table: `<table>${Array.from({ length: 10_000 }, (_, i) => `<tr><td>src/a${i}.ts</td></tr>`).join('')}</table>`,
      code: '<code>x</code>'.repeat(20_000), deep: '<p>a'.repeat(50_000), deepCode: '<code>a'.repeat(50_000), deepTable: '<table><tr><td>a'.repeat(20_000),
      cutTags: '<a '.repeat(N / 3), cutClose: '</a'.repeat(N / 3), quotes: '<a "'.repeat(N / 4), lt: '<'.repeat(N), amp: '&a'.repeat(N / 2),
    };
    for (const [name, body] of Object.entries(pages)) {
      const at = performance.now();
      checkReportText(report(body), REL);
      expect(performance.now() - at, name).toBeLessThan(1_500);
    }
  }, 60_000);

  it('reads past the nesting limit without losing what follows', () => {
    expect(codes(report(`${'<div>'.repeat(3_000)}x${'</div>'.repeat(3_000)}<table><tr><td>a</td></tr></table>`))).toEqual(['table_in_main']);
  });

  it('reads unclosed paragraphs as a browser does, the closed end included', () => {
    expect(codes(report(finding(TILES) + '<p>word '.repeat(600) + finding(TILES) + '<footer class="dc-report-end"><p>src/a.ts:1</footer>'))).toEqual([]);
  });

  it('counts nothing: a long report with many sections passes', () => {
    expect(codes(report(Array.from({ length: 40 }, () => finding(TILES) + '<p>word </p>'.repeat(50)).join('')))).toEqual([]);
  });
});

describe('checkReport', () => {
  const good = report(finding(TILES));

  it('says when the drawn half did not run, and does not hold it against the page', async () => {
    expect(await checkReport(good, REL, { chromium: () => null })).toEqual({ ok: true, blocking: [], notes: [NOT_DRAWN_NOTE], rendered: false });
    expect(await checkReport(good, REL, { chromium: () => '/bin/x', draw: async () => { throw new Error('crash'); } })).toMatchObject({ ok: true, rendered: false });
  });

  it('one finding per kind, naming the width when only one width has it', async () => {
    const draw = async () => [{ width: 390, found: [{ code: 'overflow' as const, where: 'the grid' }] }, { width: 700, found: [] }];
    const r = await checkReport(good, REL, { chromium: () => '/bin/x', draw });
    expect(r.blocking).toEqual([{ code: 'overflow', where: 'the grid (at 390 px)', fix: expect.any(String) }]);
  });

  it('holds a mockup only to overflow and script errors', async () => {
    const draw = async () => CHECK_WIDTHS.map((width) => ({ width, found: [{ code: 'small_text' as const, where: 'a' }, { code: 'overflow' as const, where: 'b' }] }));
    const r = await checkReport(page('<p>x</p>', '<meta name="dc-page" content="mockup">'), REL, { chromium: () => '/bin/x', draw });
    expect(r.blocking.map((f) => f.code)).toEqual(['overflow']);
  });

  it('a reply that did not come from both widths is no reply', () => {
    expect(readReply('nope')).toBeNull();
    expect(readReply(JSON.stringify([{ width: 390, found: [] }]))).toBeNull();
    expect(readReply(JSON.stringify([{ width: 500, found: [] }, { width: 700, found: [] }]))).toBeNull();
    expect(readReply(JSON.stringify([{ width: 390, found: [] }, { width: 700, found: [] }]))).toHaveLength(2);
  });
});

// The real browser, each page broken in ONE way. A machine with no Chromium skips these.
describe.skipIf(!findChromium())('the drawn half, in the real browser', () => {
  const drawn = async (html: string): Promise<{ rendered: boolean; codes: ReportCode[]; where: string }> => {
    const r = await checkReport(html, REL);
    return { rendered: r.rendered, codes: r.blocking.map((f) => f.code), where: r.blocking.map((f) => f.where).join(' | ') };
  };
  const graph = (edge: string): string => `<figure class="dc-report-figure"><div class="dc-graph"><div class="dc-node" id="a">Order</div><div class="dc-node" id="b">Packing</div>${edge}</div></figure>`;
  const EDGE = '<div class="dc-edge" data-from="a" data-to="b"></div>';

  it('passes a sound page, its diagram in a tab included', async () => {
    const tabs = `<div class="dc-tabs"><div class="dc-tablist"><button class="dc-tab">Now</button><button class="dc-tab">Next</button></div><div class="dc-panels"><div class="dc-panel">${graph(EDGE)}</div><div class="dc-panel">${graph(EDGE).replace(/"a"/g, '"c"').replace(/"b"/g, '"d"')}</div></div></div>`;
    expect(await drawn(report(finding(TILES) + tabs))).toEqual({ rendered: true, codes: [], where: '' });
  }, 30_000);

  it('keeps a long value whole in its tile, at both widths', async () => {
    const tile = (kind: string, v: string) => `<div class="dc-report-tile${kind}">${v}<small>Zamanında</small></div>`;
    const row = `<div class="dc-report-tiles">${tile('', '₺12.400')}${tile(' dc-report-tile--good', 'Zamanında')}${tile(' dc-report-tile--late', '₺118.250')}${tile(' dc-report-tile--none', 'Kayboldu')}</div>`;
    const figure = `<figure class="dc-report-figure dc-report-duo"><div><h3>Bir</h3>${row}</div><div><h3>İki</h3>${row}</div></figure>`;
    expect(await drawn(report(finding(figure) + `<figure class="dc-report-figure">${row}</figure>`))).toEqual({ rendered: true, codes: [], where: '' });
  }, 30_000);

  it('keeps ordinary bar labels and funnel numbers whole', async () => {
    const bar = (l: string) => `<div class="dc-bar"><span class="dc-bar-label">${l}</span><span class="dc-bar-track"><span class="dc-bar-fill" style="width:40%"></span></span><span class="dc-bar-value">40</span></div>`;
    const funnel = '<div class="dc-funnel"><div class="dc-funnel-step"><span>Ödendi</span><div class="dc-funnel-bar" style="width:4%">₺12.400</div></div></div>';
    expect(await drawn(report(finding(bar('Telefon siparişleri zamanında') + bar('Website orders on time') + funnel)))).toEqual({ rendered: true, codes: [], where: '' });
  }, 30_000);

  it('answers for a page with thousands of bad words too', async () => {
    const r = await drawn(report(finding(TILES) + '<div style="font-size:9px;color:#444">' + Array.from({ length: 3_000 }, (_, i) => `<span>word ${i}</span> `).join('') + '</div>'));
    expect(r.rendered).toBe(true);
    expect(r.codes).toEqual(['small_text', 'low_contrast']);
  }, 30_000);

  it('passes the template as it is written', async () => {
    expect(await drawn(reportTemplate('Phone orders get lost'))).toEqual({ rendered: true, codes: [], where: '' });
  }, 30_000);

  it('passes a report that uses every kit text class', async () => {
    const all = `<div class="dc-stack"><h1 class="dc-h1">Heading one</h1><h2 class="dc-h2">Heading two</h2><h3 class="dc-h3">Heading three</h3>
      <p class="dc-lede">A lede.</p><p class="dc-p">A line with <mark class="dc-mark">a mark</mark> and <b class="dc-strong">weight</b>.</p><p class="dc-muted">Quiet words.</p>
      <div class="dc-label">Label</div><ul class="dc-list"><li>One thing</li></ul><p class="dc-caption">Caption</p><div class="dc-divider-label">Next</div></div>
      <div class="dc-grid dc-grid--2"><div class="dc-card"><div class="dc-card-title">Card</div><div class="dc-card-sub">Under it</div><div class="dc-card-foot">Foot</div></div>
      <div class="dc-stat"><div class="dc-stat-label">Orders</div><div class="dc-value dc-value--lg">42<span class="dc-unit">a day</span></div><span class="dc-delta dc-delta--up">3 more</span><span class="dc-delta dc-delta--down">2 less</span><span class="dc-delta dc-delta--flat">same</span><div class="dc-stat-note">since May</div></div></div>
      <div class="dc-row"><span class="dc-chip">Plain</span><span class="dc-chip dc-chip--accent">New</span><span class="dc-chip dc-chip--good">Good</span><span class="dc-chip dc-chip--bad">Bad</span><span class="dc-chip dc-chip--warn">Late</span></div>
      <div class="dc-callout">Note</div><div class="dc-callout dc-callout--good">Good</div><div class="dc-callout dc-callout--bad">Bad</div><div class="dc-callout dc-callout--warn">Careful</div>
      <dl class="dc-kv"><dt>From</dt><dd>Phone</dd></dl><button class="dc-btn">Show</button><div class="dc-empty">Nothing yet</div><p class="dc-low-sample">Few orders</p><p class="dc-figcaption">Under a picture</p>
      <ol class="dc-steps"><li class="dc-step"><div class="dc-step-body">First step</div></li></ol>
      <div class="dc-timeline"><div class="dc-tl"><span class="dc-tl-dot"></span><div class="dc-tl-body"><span class="dc-tl-when">Monday</span> It began</div></div></div>
      <div class="dc-compare"><div class="dc-option dc-option--pick"><div class="dc-option-head"><div class="dc-option-title">One list</div></div><ul class="dc-pros"><li>Simple</li></ul><ul class="dc-cons"><li>Slow</li></ul></div><div class="dc-option"><div class="dc-option-head"><div class="dc-option-title">Three lists</div></div></div></div>
      <div class="dc-bar"><span class="dc-bar-label">Shop</span><span class="dc-bar-track"><span class="dc-bar-fill" style="width:40%"></span></span><span class="dc-bar-value">40</span></div>
      <div class="dc-funnel"><div class="dc-funnel-step"><span>Ordered</span><div class="dc-funnel-bar" style="width:100%">100</div></div><div class="dc-funnel-step"><span>Paid</span><div class="dc-funnel-bar" style="width:60%">60</div><span class="dc-funnel-drop">40 left</span></div></div>
      <svg class="dc-svg" viewBox="0 0 320 60"><rect class="dc-bg1 dc-f1" width="80" height="30"></rect><text class="dc-axis-text" x="0" y="55">May</text></svg>
      <div class="dc-axis-row"><span>May</span><span>June</span></div><div class="dc-legend"><span><i class="dc-legend-swatch dc-bg1"></i>Orders</span></div>`;
    const end = '<footer class="dc-report-end"><details><summary>Detail</summary><p>A <code class="dc-code">code</code></p><pre class="dc-pre">npm test</pre><div class="dc-table-wrap"><table class="dc-table"><tr><th>Day</th><td class="dc-num">1</td></tr></table></div></details></footer>';
    expect(await drawn(report(finding(TILES) + all + end))).toEqual({ rendered: true, codes: [], where: '' });
  }, 30_000);

  it.each<[ReportCode, string, string]>([
    ['overflow', 'a block placed past the edge', report(finding(TILES) + '<div style="position:absolute;left:0;width:1400px"><p>Far out</p></div>')],
    ['small_text', 'a line that never wraps, shrunk to fit', report(finding(TILES) + `<p style="white-space:nowrap">${'orders that never arrive '.repeat(12)}</p>`)],
    // The app shrinks a fixed-width block to its column: no sideways scroll, but nobody can read it.
    ['small_text', 'a wide block shrunk to fit a phone', report(finding(TILES) + '<div style="width:900px"><p>Words in a wide block</p></div>')],
    ['text_cut', 'a number wider than its box', report(finding(TILES) + '<div style="width:90px;overflow:hidden;border:1px solid"><b style="font-size:40px;white-space:nowrap">₺12.400</b></div>')],
    ['graph_not_drawn', 'an edge that names no node', report(finding(graph('<div class="dc-edge" data-from="a" data-to="nobody"></div>')))],
    ['small_text', 'a font size of its own', report(finding(TILES) + '<p style="font-size:9px">Hard to read</p>')],
    ['low_contrast', 'grey on dark', report(finding(TILES) + '<p style="color:#333">Hard to see</p>')],
    ['script_error', 'a script that throws', report(`${finding(TILES)}<script>nothingHere.go()</script>`)],
  ])('%s: %s', async (code, _why, html) => {
    const r = await drawn(html);
    expect(r.rendered).toBe(true);
    expect(r.codes, r.where).toContain(code);
  }, 30_000);
});
