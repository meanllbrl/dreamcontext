import { Command } from 'commander';
import { callFromChat, type CallResult } from '../lib/window-call.js';
import { notAChat, windowEnv } from './window.js';
import { callSuper, droppedOrUnreachable } from './super.js';
import { isWebRef, panelKindOf } from '../../lib/panel-ref.js';
import { designRefOf } from '../../lib/super/board-ref.js';

/**
 * `dreamcontext present <refs…>` — put something in front of the owner on the chat's right panel
 * (task normal-sohbet-super-in-sag-panelini-paylasir, plan D3).
 *
 * Files (images, PDFs, videos, HTML pages, Markdown, boards) become ONE presentation tab; a web
 * address opens in this chat's Browser tab. A thin client, like `window` and `super`: one call to
 * `/api/panel/v/<verb>` with the chat's window token; the server picks the chat from the token.
 * In a Super Agent chat the server answers 409 `super_chat` and this runs the Super's own
 * `super open <kind> … --present` instead, so one command works in both.
 */

const NOT_A_CHAT = '`dreamcontext present` works only from an agent running in a dreamcontext chat';

export function callPanel(verb: string, body: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): Promise<CallResult> {
  const e = windowEnv(env);
  if (!e) return Promise.resolve({ status: 401, body: { ok: false, ...notAChat(NOT_A_CHAT, env) } });
  return callFromChat(e, `/api/panel/v/${verb}`, body, droppedOrUnreachable, env);
}

/** The Super's `open` kind a ref goes to: pictures, PDFs and clips present; a page or a file card
 *  opens; a whiteboard's slug or a design's `<flow>/<screen>` is a whiteboard card. */
export function superKindOf(ref: string): 'image' | 'pdf' | 'video' | 'web' | 'board' | 'whiteboard' {
  if (isWebRef(ref)) return 'web';
  const k = panelKindOf(ref);
  if (k === 'image' || k === 'pdf' || k === 'video' || k === 'board') return k;
  return k === null && designRefOf(ref) ? 'whiteboard' : 'web';
}

export interface PresentBody { refs: string[]; title?: string; titles?: string[]; layout?: string; asIs?: boolean; at?: string }

/** Several screens of one design are ONE card: a title names it, never a group. */
const oneBoard = (kind: string, refs: readonly string[]) => kind === 'whiteboard' && new Set(refs.map((r) => designRefOf(r)?.slug)).size === 1;

/** The Super's calls for one `present`: one `open` per kind, in the refs' order. */
export function superOpenCalls(b: PresentBody): Array<Record<string, unknown>> {
  const groups = new Map<string, { refs: string[]; titles: string[] }>();
  b.refs.forEach((ref, i) => {
    const kind = superKindOf(ref);
    const g = groups.get(kind) ?? { refs: [], titles: [] };
    g.refs.push(ref);
    g.titles.push(b.titles?.[i] ?? '');
    groups.set(kind, g);
  });
  return [...groups].map(([kind, g]) => {
    const present = kind === 'image' || kind === 'pdf' || kind === 'video' ? { present: true } : kind === 'web' && b.asIs ? { asIs: true }
      : (kind === 'whiteboard' || kind === 'board') && b.at ? { at: b.at } : {};
    const titled = g.titles.some(Boolean);
    return g.refs.length === 1
      ? { kind, ref: g.refs[0], ...present, ...(b.title || g.titles[0] ? { title: b.title ?? g.titles[0] } : {}) }
      : { kind, refs: g.refs, ...present, ...(b.title ? (oneBoard(kind, g.refs) ? { title: b.title } : { group: b.title }) : {}), ...(titled ? { titles: g.titles } : {}) };
  });
}

/** Present from a chat; a Super chat's 409 runs its own verbs instead. */
export async function present(b: PresentBody, env: NodeJS.ProcessEnv = process.env): Promise<CallResult> {
  const r = await callPanel('present', { ...b }, env);
  if (r.status !== 409 || r.body.error !== 'super_chat') return r;
  const out: Record<string, unknown>[] = [];
  const calls = superOpenCalls(b);
  // Pages among other files are looked at before anything opens: a refusal never leaves half a set.
  const pages = b.refs.filter((x) => panelKindOf(x) === 'html' && !isWebRef(x));
  if (calls.length > 1 && pages.length && !b.asIs) {
    const s = await callSuper('open', { kind: 'web', refs: pages, checkOnly: true }, env);
    if (s.status >= 400 || s.status === 0 || s.body.ok === false) return s;
  }
  for (const call of calls) {
    const s = await callSuper('open', call, env);
    if (s.status >= 400 || s.status === 0 || s.body.ok === false) return s;
    out.push((s.body.result ?? s.body) as Record<string, unknown>);
  }
  return { status: 200, body: { ok: true, result: out.length === 1 ? out[0] : { opened: out } } };
}

function print(r: CallResult): void {
  if (r.status >= 400 || r.status === 0 || r.body.ok === false) {
    process.stderr.write(`${JSON.stringify(r.body, null, 2)}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${JSON.stringify(r.body.result ?? r.body, null, 2)}\n`);
}

export function registerPresentCommand(program: Command): void {
  const p = program
    .command('present')
    .description('Show files or a web page to the owner on the chat\'s right panel: several files in one call are ONE tab; an https address or a localhost dev server opens in this chat\'s Browser tab')
    .argument('[refs...]', 'Project-relative files (image, pdf, video, html, md, .excalidraw.md), a design\'s screens (<flow>/<screen>, several of one flow are one tab), a whiteboard slug, or ONE web address')
    .option('--title <text>', 'The tab\'s name')
    .option('--titles <a|b|c>', 'One label per file, in order, separated by |')
    .option('--layout <name>', 'spotlight | compare | filmstrip (unnamed, 2+ pictures open as a filmstrip)')
    .option('--at <place>', 'One plain whiteboard: open it on this element id, tag or section title (unnamed: what an agent wrote last)')
    .option('--as-is', 'Show an HTML page without the look the app takes first (`dreamcontext report check`); a refusal (report_not_ready) names what to fix')
    .action((refs: string[], o: { title?: string; titles?: string; layout?: string; asIs?: boolean; at?: string }) => {
      if (!refs.length) { print({ status: 400, body: { ok: false, error: 'invalid_args', message: 'name at least one file or a web address' } }); return; }
      const body: PresentBody = {
        refs,
        ...(o.title ? { title: o.title } : {}),
        ...(o.titles ? { titles: o.titles.split('|').map((t) => t.trim()) } : {}),
        ...(o.layout ? { layout: o.layout } : {}),
        ...(o.asIs ? { asIs: true } : {}),
        ...(o.at ? { at: o.at } : {}),
      };
      return present(body).then(print);
    });

  p.command('close [tab]')
    .description('Take a presentation off the panel: its id (from present), or all (the default)')
    .action(async (tab: string | undefined) => {
      const r = await callPanel('close', tab ? { tab } : {});
      if (r.status === 409 && r.body.error === 'super_chat') {
        print(await callSuper('present', { containers: [] }));
        return;
      }
      print(r);
    });
}
