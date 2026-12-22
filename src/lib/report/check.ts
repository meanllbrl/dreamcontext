/**
 * Is this page fit to be put in front of the owner? (owner 2026-12-22: agents' reports were hard to
 * read, ugly and broken, and nothing looked at the drawn page before he did.)
 *
 * ONE function, run by the server on the very path it is about to open (`super open web`,
 * `present`), and by `dreamcontext report check`. Two halves:
 *
 *  - TEXT, from the markup alone: is it on the report template, does it lead with an answer, does
 *    each finding have a picture, do codes and tables stay in the closed end. Judged by what a
 *    thing is and where it stands, never by counting words or sections (his standing rule).
 *  - DRAWN, in headless Chromium at a phone's and the panel's width, dark: sideways overflow,
 *    words cut by their box, a diagram that is not drawn (every tab opened, left and reopened), text too small or too faint,
 *    a script error.
 *
 * It never locks a page: a finding is something the writer can fix, `--as-is` opens anyway, and a
 * drawn half that could not run (no Chromium, a timeout, a crash) is said, never held against it.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChromium, runChromium, shotArgs } from '../chromium-shot.js';
import { OWN_CANVAS_CSS, pageOwnsPalette } from '../page-canvas.js';
import { SANDBOX_CSP, buildReportSrcdocServer } from '../telegram/chat-kit.js';
import { reportTokens } from '../telegram/kit-tokens.js';
import { REPORT_PROBE } from './probe.js';
import { findAll, hasClass, oneLine, rawText, scanHtml, textOf, type ScanElement } from './scan.js';

export type ReportCode = 'no_report' | 'no_answer' | 'finding_without_picture' | 'code_in_main' | 'table_in_main'
  | 'overflow' | 'text_cut' | 'graph_not_drawn' | 'small_text' | 'low_contrast' | 'script_error';
export interface ReportFinding { code: ReportCode; where: string; fix: string }
export interface ReportCheck { ok: boolean; blocking: ReportFinding[]; notes: string[]; rendered: boolean }

/** The widths he reads at: the phone, and the stage's side panel. */
export const CHECK_WIDTHS = [390, 700] as const;
export const CHECK_TIMEOUT_MS = 15_000;

const FIX: Record<Exclude<ReportCode, 'no_report'>, string> = {
  no_answer: 'start with the result: an <h1> that says it in one claim, and a dc-report-ask box with the decision you want ("No decision needed" is an answer too)',
  finding_without_picture: 'give each finding one picture in a dc-report-figure (tiles, cells, a goal bar, a dc-graph, a screenshot), or make it a sentence of another finding',
  code_in_main: 'say it in plain words; the path, line, commit id or command goes in the closed dc-report-end',
  table_in_main: 'show the one thing the table proves as a picture (goal bars, tiles, cells); the table itself goes in the closed dc-report-end',
  overflow: 'the page is wider than the screen: no fixed widths, a long word or a wide block must wrap or shrink',
  text_cut: 'a word or number runs out of its box: a shorter value (12.4K, not 12.400,00), or fewer boxes side by side',
  graph_not_drawn: 'every dc-edge needs data-from and data-to that name two dc-node ids of the same dc-graph',
  small_text: 'text is drawn under 13 px: a diagram with fewer nodes side by side or shorter names, an svg with a viewBox near its drawn width, no font size of your own',
  low_contrast: 'text is too faint on its background: use the kit\'s own classes, no colour of your own',
  script_error: 'a script on the page fails: fix it, or take it out',
};

const SOURCE_EXT = '(?:tsx?|jsx?|mjs|cjs|py|rb|go|rs|swift|kt|java|css|scss|json|ya?ml|toml|md|html?|sh|sql|txt|csv|plist|lock|ndjson)';
/** A word that ends as a source file, with or without its line. */
const FILE = new RegExp(`\\.${SOURCE_EXT}(:\\d[\\d:-]*|#L?\\d+)?$`, 'i');
const CODE_FOLDER = /^(?:~|\.{1,2}|_dream_context|src|dist|node_modules)\/[\w.@-]/;
const COMMIT = /^(?=.*\d)(?=.*[a-f])[0-9a-f]{7,40}$/;
/** `https://…`, or an address written without it (`acme.com/pricing/index.html`). */
const ADDRESS = /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,24}(?::\d+)?\/)/i;
/** Longer than any path a person would read out: a blob, not a name. */
const MAX_WORD = 300;

/**
 * What only a developer reads (a path, a file with its line, a commit id), and the bare names that
 * may be a product ("Node.js 22", "React/Next.js"), which are only said, never held against the
 * page. One look at each word: the cost is in step with the text.
 */
export function codeWords(text: string): { codes: string[]; names: string[] } {
  const codes = new Set<string>();
  const names = new Set<string>();
  for (const raw of text.split(/[\s,;()[\]{}<>"'`“”‘’«»|]+/)) {
    if (raw.length < 4 || raw.length > MAX_WORD || ADDRESS.test(raw)) continue;
    const word = raw.replace(/[.:!?…]{1,9}$/, '');
    const file = FILE.exec(word);
    const parts = word.split('/');
    if (file && file.index > 0 && parts.length > 1 && !file[1] && parts.every((p) => /^[A-Z0-9]/.test(p) || /^[\w-]+\.js$/i.test(p)) && /\.js$/i.test(word)) names.add(word);
    else if ((file && (parts.length > 1 || (file[1] && file.index > 0))) || CODE_FOLDER.test(word)) codes.add(word);
    else if (file && file.index > 0) names.add(word);
    else for (const p of word.split(/[^\w#-]+/)) if (COMMIT.test(p)) codes.add(p);
  }
  return { codes: [...codes], names: [...names] };
}

const PICTURE_CLASSES = new Set(['dc-graph', 'dc-flow', 'dc-report-tiles', 'dc-report-cells', 'dc-report-goal', 'dc-bar', 'dc-funnel', 'dc-timeline', 'dc-stat', 'dc-value', 'dc-compare']);
const PICTURE_TAGS = new Set(['img', 'svg', 'canvas', 'video', 'picture']);
const WORDS_ONLY = new Set(['p', 'span', 'b', 'strong', 'em', 'i', 'small', 'a', 'br', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'figcaption', 'blockquote', 'pre', 'code']);

const quote = (s: string): string => { const t = oneLine(s); return `"${t.length > 70 ? `${t.slice(0, 69)}…` : t}"`; };
/** One finding per kind, naming its first places: twenty tables are one thing to fix, not twenty. */
function placed(code: Exclude<ReportCode, 'no_report'>, places: string[]): ReportFinding[] {
  const all = [...new Set(places)];
  if (!all.length) return [];
  return [{ code, where: all.slice(0, 5).join(', ') + (all.length > 5 ? ` and ${all.length - 5} more` : ''), fix: FIX[code] }];
}

function holdsPicture(e: ScanElement): boolean {
  if (findAll(e, (x) => PICTURE_TAGS.has(x.tag) || x.classes.some((c) => PICTURE_CLASSES.has(c))).length) return true;
  // A drawing of the page's own (a mockup in divs) inside the figure.
  return findAll(e, (x) => hasClass(x, 'dc-report-figure')).some((f) => findAll(f, (x) => !WORDS_ONLY.has(x.tag)).length > 0);
}

/** A page that is a mockup or a picture, not a report, says so itself. */
const isMockup = (root: ScanElement): boolean =>
  findAll(root, (x) => x.tag === 'meta' && x.attrs.name?.toLowerCase() === 'dc-page' && x.attrs.content?.trim().toLowerCase() === 'mockup').length > 0;

/** Safe between double quotes in any shell: the words come from the page. */
const shellWords = (s: string): string => oneLine(s.replace(/["$`\\!\u0000-\u001f]/g, ' ')).slice(0, 120).trim();

/** The exact command that starts this page again on the template (its name plus `-report`). */
export function newReportLine(html: string, rel: string): string {
  const root = scanHtml(html);
  const named = findAll(root, (x) => x.tag === 'h1').map((x) => textOf(x))[0] ?? findAll(root, (x) => x.tag === 'title').map(rawText)[0] ?? '';
  const topic = (rel.split('/').pop() ?? '').replace(/\.html?$/i, '').toLowerCase().normalize('NFKD').replace(/ı/g, 'i').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-').replace(/^-+/, '').slice(0, 70).replace(/-+$/, '') || 'new';
  return `dreamcontext report new ${topic}-report --title "${shellWords(named) || 'What came out, as one claim'}"`;
}

/** The text half. Pure: no file, no browser. */
export function checkReportText(html: string, rel: string): { mockup: boolean; blocking: ReportFinding[]; notes: string[] } {
  const root = scanHtml(html);
  if (isMockup(root)) return { mockup: true, blocking: [], notes: [] };
  const blocking: ReportFinding[] = [];
  const report = findAll(root, (x) => hasClass(x, 'dc-report'))[0];
  if (!report) {
    blocking.push({
      code: 'no_report', where: rel,
      fix: `this page is not on the report template. Run: ${newReportLine(html, rel)}\nthen move what it says into that page and open it. (A mockup or a picture page, not a report: put <meta name="dc-page" content="mockup"> in its <head>.)`,
    });
  } else {
    const top = findAll(report, (x) => hasClass(x, 'dc-report-top'))[0];
    const says = (test: (x: ScanElement) => boolean): boolean => !!top && findAll(top, test).some((x) => oneLine(textOf(x)) !== '');
    blocking.push(...placed('no_answer', [
      ...(says((x) => x.tag === 'h1') ? [] : ['no title in dc-report-top']),
      ...(says((x) => hasClass(x, 'dc-report-ask')) ? [] : ['no dc-report-ask in dc-report-top']),
    ]));
    blocking.push(...placed('finding_without_picture', findAll(report, (x) => hasClass(x, 'dc-report-finding')).filter((f) => !holdsPicture(f))
      .map((f) => quote(textOf(findAll(f, (x) => /^h[1-3]$/.test(x.tag))[0] ?? f)))));
  }
  const inEnd = (x: ScanElement): boolean => hasClass(x, 'dc-report-end');
  const isCode = (x: ScanElement): boolean => x.tag === 'code' || x.tag === 'pre' || hasClass(x, 'dc-code') || hasClass(x, 'dc-pre');
  const written = findAll(root, isCode, { skip: inEnd, outer: true }).map((x) => oneLine(textOf(x))).filter(Boolean);
  const { codes, names } = codeWords(textOf(root, (x) => inEnd(x) || isCode(x)));
  blocking.push(...placed('code_in_main', [...codes, ...written].map(quote)));
  blocking.push(...placed('table_in_main', findAll(root, (x) => x.tag === 'table', { skip: inEnd, outer: true }).map((t) => quote(textOf(findAll(t, (x) => x.tag === 'tr')[0] ?? t)))));
  return { mockup: false, blocking, notes: names.length ? [`reads like a file name in the main part: ${names.slice(0, 5).join(', ')}. Fine for a product's name, else use plain words`] : [] };
}

/** What the probe sends back, per width. */
export interface ProbeReply { width: number; found: { code: ReportCode; where: string }[] }
const DRAWN: readonly Exclude<ReportCode, 'no_report'>[] = ['script_error', 'overflow', 'text_cut', 'graph_not_drawn', 'small_text', 'low_contrast'];

/** The page as the stage draws it in the dark app, with the probe ahead of everything of its own. */
export function probedPage(html: string): string {
  const own = pageOwnsPalette(html);
  const scheme = own ? 'light' : 'dark';
  const doc = buildReportSrcdocServer(html, reportTokens(scheme), scheme);
  const i = doc.indexOf('</head>');
  // The reader's surface, under a page with no background of its own.
  return `${doc.slice(0, i)}<style data-dc-host>${OWN_CANVAS_CSS}</style>\n<script>${REPORT_PROBE}</script>\n${doc.slice(i)}`;
}

/** A reply counts only when each frame really had its width. */
export function readReply(body: string): ProbeReply[] | null {
  try {
    const all = JSON.parse(body) as ProbeReply[];
    if (!Array.isArray(all) || all.length !== CHECK_WIDTHS.length || all.some((r, i) => r?.width !== CHECK_WIDTHS[i] || !Array.isArray(r.found))) return null;
    return all.map((r) => ({
      width: r.width,
      found: r.found.filter((f) => (DRAWN as readonly string[]).includes(f?.code)).slice(0, 200).map((f) => ({ code: f.code, where: String(f.where ?? '').slice(0, 200) })),
    }));
  } catch { return null; }
}

/** The page that frames the report once per width and hands both replies back in one. */
const hostPage = (id: string): string => `<!doctype html><meta charset="utf-8"><body style="margin:0">
${CHECK_WIDTHS.map((w) => `<iframe sandbox="allow-scripts" src="/${id}/page" style="border:0;display:block;width:${w}px;height:900px"></iframe>`).join('\n')}
<script>
var got = 0, all = [], frames = [].slice.call(document.querySelectorAll('iframe'));
addEventListener('message', function (e) {
  if (!e.data || e.data.type !== 'dc-report-probe') return;
  var i = frames.findIndex(function (f) { return f.contentWindow === e.source; });
  if (i < 0 || all[i]) return;
  all[i] = e.data.reply;
  if (++got === frames.length) fetch('/${id}/reply', { method: 'POST', body: JSON.stringify(all) });
});
</script>`;

/**
 * Both widths in ONE Chromium: a small host page frames the report at each width, sandboxed as the
 * app frames it. Frames, not windows, because a headless browser's smallest window is wider than a
 * phone. Null = it could not be looked at.
 */
export async function drawnFindings(bin: string, page: string, timeoutMs = CHECK_TIMEOUT_MS): Promise<ProbeReply[] | null> {
  const id = randomBytes(16).toString('hex');
  let reply: ProbeReply[] | null = null;
  const stop = new AbortController();
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === `/${id}/reply`) {
      let body = '';
      req.setEncoding('utf-8');
      req.on('data', (c: string) => { if (body.length < 256 * 1024) body += c; });
      req.on('end', () => { reply = readReply(body); res.writeHead(204).end(); stop.abort(); });
      return;
    }
    const send = (text: string, headers: Record<string, string> = {}): void => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers }).end(text); };
    if (req.method === 'GET' && req.url === `/${id}`) send(hostPage(id));
    else if (req.method === 'GET' && req.url === `/${id}/page`) send(page, { 'Content-Security-Policy': SANDBOX_CSP });
    else res.writeHead(404).end();
  });
  let dir: string | null = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'dc-report-check-'));
    const port = await new Promise<number>((done, fail) => {
      server.once('error', fail);
      server.listen(0, '127.0.0.1', () => { const a = server.address(); if (a && typeof a !== 'string') done(a.port); else fail(new Error('no port')); });
    });
    await runChromium(bin, shotArgs(dir, `http://127.0.0.1:${port}/${id}`, 800, 1900, null, 1, true), timeoutMs, stop.signal);
    return reply;
  } catch {
    return null;
  } finally {
    server.closeAllConnections?.();
    server.close();
    if (dir) try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the OS temp cleaner takes it */ }
  }
}

export interface CheckDeps {
  chromium?: () => string | null;
  draw?: (bin: string, page: string) => Promise<ProbeReply[] | null>;
  /** The page with its own local pictures written in, as the stage writes them. */
  withAssets?: (html: string) => string;
}

export const NOT_READ_NOTE = 'the text half did not run (the page could not be read): only the drawn page was checked';
export const NOT_DRAWN_NOTE = 'the drawn half did not run (no Chromium here, or it did not answer): only the text was checked';

let queue: Promise<unknown> = Promise.resolve();
/** One Chromium at a time. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const job = queue.then(fn);
  queue = job.catch(() => null);
  return job;
}

export async function checkReport(html: string, rel: string, deps: CheckDeps = {}): Promise<ReportCheck> {
  let read: ReturnType<typeof checkReportText>;
  // A look that fails is the check's own fault, never the page's.
  try { read = checkReportText(html, rel); } catch { read = { mockup: false, blocking: [], notes: [NOT_READ_NOTE] }; }
  const { mockup, blocking, notes } = read;
  // Not on the template: it is written again anyway, so drawing the old one would only add noise.
  if (blocking.some((f) => f.code === 'no_report')) return { ok: false, blocking, notes: [...notes, 'the drawn half runs once the page is on the template'], rendered: false };
  let replies: ProbeReply[] | null = null;
  const bin = (deps.chromium ?? findChromium)();
  if (bin) {
    try {
      const page = probedPage(deps.withAssets ? deps.withAssets(html) : html);
      replies = await serial(() => (deps.draw ?? drawnFindings)(bin, page));
    } catch { replies = null; }
  }
  if (!replies) return { ok: !blocking.length, blocking, notes: [...notes, NOT_DRAWN_NOTE], rendered: false };
  for (const code of DRAWN) {
    if (mockup && code !== 'overflow' && code !== 'script_error') continue;
    // The same place at both widths is one place.
    const at = new Map<string, Set<number>>();
    for (const r of replies) for (const f of r.found) if (f.code === code) at.set(f.where, (at.get(f.where) ?? new Set()).add(r.width));
    blocking.push(...placed(code, [...at].map(([where, ws]) => (ws.size === CHECK_WIDTHS.length ? where : `${where} (at ${[...ws][0]} px)`))));
  }
  return { ok: !blocking.length, blocking, notes, rendered: true };
}
