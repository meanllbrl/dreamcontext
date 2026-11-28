import { tr, type Translate } from '../../../lib/assignToAgent';
import type { BrowserAction } from './browserLiveStore';

/**
 * The agent's browser steps in the owner's words (plan tarayici-anlasilir B): its Playwright
 * tool calls (`mcp__<server>__browser_<verb>`) carry, in plain language, what they act on
 * (`element: "B yönünü seç düğmesi"`, `text`, `url`), so the card can say "Tıklıyor · …" without
 * reading the page. Code the agent runs on the page is never shown, and NEITHER IS ANY TEXT IT
 * TYPES (owner, 2026-11-28: "metni hiç gösterme"): a typing step names the field it types into,
 * never what goes in it, so a password can never reach the card by any path.
 */

export type ActionVerb =
  | 'click' | 'type' | 'open' | 'read' | 'shot' | 'key' | 'hover' | 'select' | 'form'
  | 'wait' | 'back' | 'scroll' | 'drag' | 'upload' | 'tabs' | 'run' | 'close' | 'other';

export interface ActionLine {
  verb: ActionVerb;
  /** What it acts on, already quoted where it is a name or a text; '' when there is none. */
  target: string;
}

const VERBS: Record<string, ActionVerb> = {
  click: 'click', type: 'type', navigate: 'open', snapshot: 'read', take_screenshot: 'shot',
  press_key: 'key', hover: 'hover', select_option: 'select', fill_form: 'form', wait_for: 'wait',
  navigate_back: 'back', navigate_forward: 'back', mouse_wheel: 'scroll', scroll: 'scroll',
  drag: 'drag', file_upload: 'upload', tabs: 'tabs', tab_new: 'tabs', tab_select: 'tabs', tab_close: 'tabs', tab_list: 'tabs',
  evaluate: 'run', run_code: 'run', close: 'close', resize: 'other', console_messages: 'read', network_requests: 'read',
};

/** At most this many characters of a name: the line is one line. */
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

/** Keys that put no text in the page; a combination shows only when its last key is one of them. */
const NAMED_KEY = /^(Enter|Tab|Escape|Backspace|Delete|Insert|Space|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|PageUp|PageDown|Home|End|F([1-9]|1[0-2])|Shift|Control|Alt|Meta|CapsLock)$/;
export function namedKey(key: string): string {
  const parts = key.split('+').filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  return parts.length > 0 && parts.length <= 4 && NAMED_KEY.test(last) && parts.slice(0, -1).every((m) => /^(Shift|Control|Alt|Meta|ControlOrMeta)$/.test(m)) ? key : '';
}

/** The tool's own verb: `mcp__playwright__browser_click` → `click`. */
export function toolVerb(tool: string): string {
  const m = /__browser_([a-z_]+)$/.exec(tool);
  return m ? m[1] : tool;
}

export function describeBrowserAction(a: Pick<BrowserAction, 'tool' | 'input'>): ActionLine {
  const raw = toolVerb(a.tool);
  const verb = VERBS[raw] ?? 'other';
  const i = a.input;
  const element = str(i.element);
  switch (verb) {
    case 'click':
    case 'hover':
      return { verb, target: quote(element) };
    case 'type':
      // The field, never the text.
      return { verb, target: quote(element) };
    case 'form': {
      const fields = Array.isArray(i.fields) ? i.fields : [];
      const names = fields.map((f) => (f && typeof f === 'object' ? str((f as Record<string, unknown>).name) : '')).filter(Boolean);
      // A form's values are never shown, only which fields it fills.
      return { verb, target: names.length ? clip(names.join(', ')) : '' };
    }
    case 'select': {
      const values = Array.isArray(i.values) ? i.values.filter((v): v is string => typeof v === 'string') : [];
      return { verb, target: values.length ? quote(values.join(', ')) : quote(element) };
    }
    case 'open':
      return { verb, target: str(i.url) ? shortUrl(str(i.url)) : '' };
    case 'key':
      // A named key only ("Enter", "Shift+Tab"): a character pressed one at a time is typing too.
      return { verb, target: namedKey(str(i.key)) };
    case 'wait':
      return { verb, target: str(i.text) ? quote(str(i.text)) : '' };
    case 'drag':
      return { verb, target: [str(i.startElement), str(i.endElement)].filter(Boolean).map(quote).join(' → ') };
    case 'other':
      return { verb, target: raw.replace(/_/g, ' ') };
    default:
      return { verb, target: '' };
  }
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
