import { tr, type Translate } from '../../../lib/assignToAgent';
import type { BrowserPointer } from '../../../lib/chatProtocol';
import type { BrowserAction } from './browserLiveStore';

/**
 * The agent's browser steps in the owner's words (plan tarayici-anlasilir B): its Playwright
 * tool calls (`mcp__<server>__browser_<verb>`) carry, in plain language, what they act on
 * (`element: "B yönünü seç düğmesi"`, `text`, `url`), so the card can say "Tıklıyor · …" without
 * reading the page. Code the agent runs on the page is never shown. Typed text fails closed: it
 * shows only once the page itself reported the field as plain text for that step (`revealed`),
 * never when the page flagged it (`secret`) or its name sounds secret.
 */

export type ActionVerb =
  | 'click' | 'type' | 'open' | 'read' | 'shot' | 'key' | 'hover' | 'select' | 'form'
  | 'wait' | 'back' | 'scroll' | 'drag' | 'upload' | 'tabs' | 'run' | 'close' | 'other';

export interface ActionLine {
  verb: ActionVerb;
  /** What it acts on, already quoted where it is a name or a text; '' when there is none. */
  target: string;
  /** Text it typed was withheld. */
  secret: boolean;
}

const VERBS: Record<string, ActionVerb> = {
  click: 'click', type: 'type', navigate: 'open', snapshot: 'read', take_screenshot: 'shot',
  press_key: 'key', hover: 'hover', select_option: 'select', fill_form: 'form', wait_for: 'wait',
  navigate_back: 'back', navigate_forward: 'back', mouse_wheel: 'scroll', scroll: 'scroll',
  drag: 'drag', file_upload: 'upload', tabs: 'tabs', tab_new: 'tabs', tab_select: 'tabs', tab_close: 'tabs', tab_list: 'tabs',
  evaluate: 'run', run_code: 'run', close: 'close', resize: 'other', console_messages: 'read', network_requests: 'read',
};

/** A field whose name says its text is not for the screen. */
const SECRET_NAME = /pass(word|wd)?\b|parola|şifre|sifre|secret|token|api[\s_-]?key|\botp\b|\bpin\b|cvv|cvc|card number|kart numara|iban/i;

/** At most this many characters of a name or a typed text: the line is one line. */
const MAX_TARGET = 80;

function clip(s: string): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > MAX_TARGET ? `${one.slice(0, MAX_TARGET - 1)}…` : one;
}

const quote = (s: string): string => (s ? `“${clip(s)}”` : '');
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A page's address as a person reads it: host and path, no scheme, no query. */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return clip(url);
    const path = u.pathname === '/' ? '' : u.pathname;
    return clip(`${u.host}${path}`);
  } catch {
    return clip(url);
  }
}

/** The tool's own verb: `mcp__playwright__browser_click` → `click`. */
export function toolVerb(tool: string): string {
  const m = /__browser_([a-z_]+)$/.exec(tool);
  return m ? m[1] : tool;
}

export function describeBrowserAction(a: Pick<BrowserAction, 'tool' | 'input'> & { secret?: boolean; revealed?: boolean }): ActionLine {
  const raw = toolVerb(a.tool);
  const verb = VERBS[raw] ?? 'other';
  const i = a.input;
  const element = str(i.element);
  switch (verb) {
    case 'click':
    case 'hover':
      return { verb, target: quote(element), secret: false };
    case 'type': {
      const secret = !!a.secret || SECRET_NAME.test(element);
      if (secret) return { verb, target: '••••', secret };
      // Not yet known to be a plain field: the verb alone, never the text.
      return { verb, target: a.revealed ? quote(str(i.text)) : '', secret: false };
    }
    case 'form': {
      const fields = Array.isArray(i.fields) ? i.fields : [];
      const names = fields.map((f) => (f && typeof f === 'object' ? str((f as Record<string, unknown>).name) : '')).filter(Boolean);
      // A form's values are never shown, only which fields it fills.
      return { verb, target: names.length ? clip(names.join(', ')) : '', secret: !!a.secret || names.some((n) => SECRET_NAME.test(n)) };
    }
    case 'select': {
      const values = Array.isArray(i.values) ? i.values.filter((v): v is string => typeof v === 'string') : [];
      return { verb, target: values.length ? quote(values.join(', ')) : quote(element), secret: false };
    }
    case 'open':
      return { verb, target: str(i.url) ? shortUrl(str(i.url)) : '', secret: false };
    case 'key':
      return { verb, target: str(i.key) ? clip(str(i.key)) : '', secret: false };
    case 'wait':
      return { verb, target: str(i.text) ? quote(str(i.text)) : '', secret: false };
    case 'drag':
      return { verb, target: [str(i.startElement), str(i.endElement)].filter(Boolean).map(quote).join(' → '), secret: false };
    case 'other':
      return { verb, target: raw.replace(/_/g, ' '), secret: false };
    default:
      return { verb, target: '', secret: false };
  }
}

/**
 * The page's typing report (the agent cursor's `secret`) belongs to the typing steps streamed at
 * most this long before it. A secret report withholds them for good (generously: from a little
 * before the step, fail closed). A plain report reveals a step only when it cannot be anyone
 * else's: see {@link revealFor}.
 */
export const SECRET_LINK_MS = 10_000;
/** Steps that put text into the page: a report from the page may be any of theirs. */
const entersText = (tool: string): boolean => { const v = VERBS[toolVerb(tool)]; return v === 'type' || v === 'form' || v === 'key'; };
export function pointerMarksSecret(p: BrowserPointer | null, a: Pick<BrowserAction, 'tool' | 'at'>): boolean {
  if (!p || p.kind !== 'type' || !p.secret) return false;
  return entersText(a.tool) && p.at >= a.at - 2000 && p.at - a.at <= SECRET_LINK_MS;
}

/**
 * The one typing step a plain-field report reveals, or -1. The page cannot say which step made
 * its report, so it is attributed only when exactly ONE text-entering step is in flight (its call
 * streamed before the report, its result not back yet) and that step is a `type`. Two at once
 * (parallel calls, a sub-agent beside the agent), or a form or a key press in flight: nothing
 * is revealed, the text stays hidden (fail closed).
 */
export function revealFor(p: BrowserPointer | null, actions: readonly BrowserAction[]): number {
  if (!p || p.kind !== 'type' || p.secret) return -1;
  const open: number[] = [];
  actions.forEach((a, i) => { if (!a.done && entersText(a.tool) && a.at <= p.at && p.at - a.at <= SECRET_LINK_MS) open.push(i); });
  if (open.length !== 1) return -1;
  const a = actions[open[0]];
  return VERBS[toolVerb(a.tool)] === 'type' && !a.secret ? open[0] : -1;
}

const NOW: Record<ActionVerb, string> = {
  click: 'Clicking', type: 'Typing', open: 'Opening', read: 'Reading the page', shot: 'Taking a screenshot',
  key: 'Pressing', hover: 'Pointing at', select: 'Choosing', form: 'Filling in', wait: 'Waiting for',
  back: 'Going back', scroll: 'Scrolling the page', drag: 'Dragging', upload: 'Uploading a file',
  tabs: 'Handling tabs', run: 'Running code on the page', close: 'Closing the browser', other: 'Using',
};
const PAST: Record<ActionVerb, string> = {
  click: 'Clicked', type: 'Typed', open: 'Opened', read: 'Read the page', shot: 'Took a screenshot',
  key: 'Pressed', hover: 'Pointed at', select: 'Chose', form: 'Filled in', wait: 'Waited for',
  back: 'Went back', scroll: 'Scrolled the page', drag: 'Dragged', upload: 'Uploaded a file',
  tabs: 'Handled tabs', run: 'Ran code on the page', close: 'Closed the browser', other: 'Used',
};

/** The verb in the owner's language: present while it happens, past once it is done. */
export function verbText(t: Translate, verb: ActionVerb, tense: 'now' | 'past'): string {
  return tr(t, `super.browser.act.${verb}.${tense}`, (tense === 'now' ? NOW : PAST)[verb]);
}

/** "şimdi", "12 sn", "3 dk", "2 sa". */
export function agoText(t: Translate, ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 5) return tr(t, 'super.browser.ago.now', 'now');
  if (s < 60) return tr(t, 'super.browser.ago.s', '{n}s', { n: String(s) });
  const m = Math.floor(s / 60);
  if (m < 60) return tr(t, 'super.browser.ago.m', '{n}m', { n: String(m) });
  return tr(t, 'super.browser.ago.h', '{n}h', { n: String(Math.floor(m / 60)) });
}
