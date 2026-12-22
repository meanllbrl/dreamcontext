/** `dreamcontext report new`: the one page every agent starts from, and where it is written. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkReportText } from '../../src/lib/report/check.js';
import { reportTemplate, writeNewReport } from '../../src/lib/report/template.js';

const KIT = readFileSync(join(__dirname, '../../dashboard/src/components/sleepy/chat/chat-html-kit.css'), 'utf-8');
let dir: string;
let brain: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'report-new-')); brain = join(dir, 'acme', '_dream_context'); mkdirSync(brain, { recursive: true }); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the template', () => {
  const html = reportTemplate('Phone orders get lost');
  it('passes the text half as written, with nothing to note', () => {
    expect(checkReportText(html, 'x.html')).toEqual({ mockup: false, blocking: [], notes: [] });
  });
  it('uses only classes the kit defines, and no style or colour of its own', () => {
    const used = new Set([...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
    const missing = [...used].filter((c) => !new RegExp(`\\.${c}(?![\\w-])`).test(KIT));
    expect(missing).toEqual([]);
    expect(html).not.toMatch(/<style|#[0-9a-f]{3,6}\b(?![^<]*id=)/i);
    expect([...html.matchAll(/style="([^"]+)"/g)].every((m) => /^--dc-now:\d+%;--dc-target:\d+%$/.test(m[1]))).toBe(true);
  });
  it('writes the claim as text, never as markup', () => {
    expect(reportTemplate('A <b>"claim"</b> & more')).toContain('<h1>A &lt;b&gt;&quot;claim&quot;&lt;/b&gt; &amp; more</h1>');
  });
});

describe('writeNewReport', () => {
  it('writes the page where the stage can open it, once', () => {
    const r = writeNewReport(brain, 'late-orders', 'Orders arrive late');
    expect(r).toMatchObject({ ok: true, rel: '_dream_context/tmp/super/late-orders.html' });
    expect(readFileSync(join(brain, 'tmp/super/late-orders.html'), 'utf-8')).toContain('<h1>Orders arrive late</h1>');
    expect(writeNewReport(brain, 'late-orders', 'Again')).toMatchObject({ ok: false, error: 'exists' });
    expect(readFileSync(join(brain, 'tmp/super/late-orders.html'), 'utf-8')).toContain('Orders arrive late');
  });
  it('refuses a topic that is a path, and an empty claim', () => {
    for (const t of ['../x', 'a/b', 'A b', '', '-x', 'x.html']) expect(writeNewReport(brain, t, 'x'), t).toMatchObject({ ok: false, error: 'invalid_topic' });
    expect(writeNewReport(brain, 'x', '  ')).toMatchObject({ ok: false, error: 'invalid_title' });
  });
  it('never writes through a linked folder that leaves the project', () => {
    const out = join(dir, 'elsewhere');
    mkdirSync(out);
    symlinkSync(out, join(brain, 'tmp'));
    expect(writeNewReport(brain, 'x', 'Claim')).toMatchObject({ ok: false, error: 'outside_project' });
    expect(existsSync(join(out, 'super'))).toBe(false);
  });
});
