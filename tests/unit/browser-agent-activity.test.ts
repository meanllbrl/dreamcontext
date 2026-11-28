/**
 * The agent's browser card says WHO does WHAT, WHERE (plan tarayici-anlasilir B, the owner's
 * pick): its steps in his words (browserActions.ts), kept on a channel beside the frames
 * (browserLiveStore's activity), the tab named for the agent (superTitles.ts), and the cursor's
 * report read strictly off the wire (chatProtocol.ts).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { agoText, describeBrowserAction, pointerMarksSecret, revealFor, shortUrl, toolVerb, verbText } from '../../dashboard/src/components/sleepy/chat/browserActions.js';
import {
  __resetBrowserLiveForTests, dropBrowserLive, finishBrowserActions, pushBrowserAction, pushBrowserFrame, pushBrowserPointer,
  readBrowserActivity, subscribeBrowserActivity, subscribeBrowserLive,
} from '../../dashboard/src/components/sleepy/chat/browserLiveStore.js';
import { cardTitle } from '../../dashboard/src/components/sleepy/super/superTitles.js';
import { parseChatLine, type BrowserPointer } from '../../dashboard/src/lib/chatProtocol.js';

const T = (k: string) => k; // no locale: the English fallbacks
const tool = (v: string) => `mcp__playwright__browser_${v}`;
const pointer = (o: Partial<BrowserPointer> = {}): BrowserPointer => ({ kind: 'click', x: 1, y: 2, box: null, vw: 800, vh: 600, secret: false, at: 1000, ...o });

describe('describeBrowserAction: its steps in the owner words', () => {
  it('a click names the element, typing quotes the text, a page its host and path', () => {
    expect(describeBrowserAction({ tool: tool('click'), input: { element: 'B yönünü seç düğmesi', ref: 'e12' } })).toEqual({ verb: 'click', target: '“B yönünü seç düğmesi”', secret: false });
    expect(describeBrowserAction({ tool: tool('type'), input: { element: 'Not alanı', text: 'Model seçici en üstte dursun' }, revealed: true })).toMatchObject({ verb: 'type', target: '“Model seçici en üstte dursun”' });
    expect(describeBrowserAction({ tool: tool('navigate'), input: { url: 'http://127.0.0.1:8765/uye-paneli?x=1' } })).toMatchObject({ verb: 'open', target: '127.0.0.1:8765/uye-paneli' });
    expect(describeBrowserAction({ tool: tool('snapshot'), input: {} })).toMatchObject({ verb: 'read', target: '' });
  });

  it('never shows a password, a token, a form value or code it runs', () => {
    for (const element of ['Password field', 'Parola', 'Şifre kutusu', 'API key', 'Card number']) {
      expect(describeBrowserAction({ tool: tool('type'), input: { element, text: 'hunter2' }, revealed: true })).toEqual({ verb: 'type', target: '••••', secret: true });
    }
    // Fail closed: until the page says the field is plain text, the text never shows, whatever its name.
    for (const element of ['Passwort', 'Mot de passe', 'Giriş kutusu', '']) {
      expect(describeBrowserAction({ tool: tool('type'), input: { element, text: 'hunter2' } }).target).not.toContain('hunter2');
    }
    // The page flagged the field (the cursor's secret): withheld though the name looks harmless.
    expect(describeBrowserAction({ tool: tool('type'), input: { element: 'Alan', text: 'hunter2' }, secret: true }).target).toBe('••••');
    const form = describeBrowserAction({ tool: tool('fill_form'), input: { fields: [{ name: 'E-posta', type: 'textbox', value: 'a@b.c' }, { name: 'Parola', type: 'textbox', value: 'x' }] } });
    expect(form.target).toBe('E-posta, Parola');
    expect(JSON.stringify(form)).not.toContain('a@b.c');
    expect(describeBrowserAction({ tool: tool('evaluate'), input: { function: '() => document.cookie' } })).toEqual({ verb: 'run', target: '', secret: false });
  });

  it('a long text is one line; an unknown tool says its own verb', () => {
    expect(describeBrowserAction({ tool: tool('type'), input: { element: 'x', text: 'a'.repeat(200) } }).target.length).toBeLessThanOrEqual(82);
    expect(describeBrowserAction({ tool: tool('pdf_save'), input: {} })).toEqual({ verb: 'other', target: 'pdf save', secret: false });
    expect(toolVerb('mcp__pw__browser_press_key')).toBe('press_key');
    expect(shortUrl('not a url')).toBe('not a url');
  });

  it('present while it happens, past once done; ages read short', () => {
    expect(verbText(T, 'click', 'now')).toBe('Clicking');
    expect(verbText(T, 'click', 'past')).toBe('Clicked');
    expect(agoText(T, 1200)).toBe('now');
    expect(agoText(T, 12_000)).toBe('12s');
    expect(agoText(T, 3 * 60_000)).toBe('3m');
  });

  it('a password report marks only the typing step it belongs to', () => {
    const typing = { tool: tool('type'), at: 1000 };
    expect(pointerMarksSecret(pointer({ kind: 'type', secret: true, at: 1500 }), typing)).toBe(true);
    expect(pointerMarksSecret(pointer({ kind: 'type', secret: false, at: 1500 }), typing)).toBe(false);
    expect(pointerMarksSecret(pointer({ kind: 'type', secret: true, at: 1500 }), { tool: tool('click'), at: 1000 })).toBe(false);
    expect(pointerMarksSecret(pointer({ kind: 'type', secret: true, at: 60_000 }), typing)).toBe(false);
  });
});

describe('browserLiveStore activity: beside the frames, never through them', () => {
  beforeEach(() => __resetBrowserLiveForTests());

  it('steps are newest first; a call streamed again keeps its place and its time', () => {
    pushBrowserAction('s', { id: 'a', tool: tool('navigate'), input: {}, at: 1 });
    pushBrowserAction('s', { id: 'b', tool: tool('click'), input: {}, at: 2 });
    pushBrowserAction('s', { id: 'a', tool: tool('navigate'), input: { url: 'https://x.test/' }, at: 9 });
    const a = readBrowserActivity('s')!;
    expect(a.actions.map((x) => x.id)).toEqual(['b', 'a']);
    expect(a.actions[1]).toMatchObject({ at: 1, input: { url: 'https://x.test/' } });
  });

  it('a frame never wakes the activity listeners, and a pointer never wakes the frame listeners', () => {
    let acts = 0; let frames = 0;
    subscribeBrowserActivity('s', () => { acts += 1; });
    subscribeBrowserLive('s', () => { frames += 1; });
    pushBrowserFrame('s', { data: 'J', width: 10, height: 10, url: '', title: '', at: 1 });
    pushBrowserPointer('s', pointer());
    expect({ acts, frames }).toEqual({ acts: 1, frames: 1 });
  });

  it('a plain-field report reveals the one typing step in flight, and only after it streamed', () => {
    const at = Date.now();
    pushBrowserPointer('s', pointer({ kind: 'type', secret: false, at: at - 500 }));
    pushBrowserAction('s', { id: 't', tool: tool('type'), input: { element: 'Alan', text: 'merhaba' }, at });
    expect(readBrowserActivity('s')!.actions[0].revealed).toBeUndefined();
    pushBrowserPointer('s', pointer({ kind: 'type', secret: false, at: at + 200 }));
    expect(readBrowserActivity('s')!.actions[0].revealed).toBe(true);
  });

  it('two typing steps in flight at once (parallel calls): a plain report reveals neither', () => {
    const at = Date.now();
    pushBrowserAction('s', { id: 'u', tool: tool('type'), input: { element: 'Kullanıcı adı', text: 'ali' }, at });
    pushBrowserAction('s', { id: 'p', tool: tool('type'), input: { element: 'Passwort', text: 'hunter2' }, at: at + 1 });
    pushBrowserPointer('s', pointer({ kind: 'type', secret: false, at: at + 300 }));
    expect(readBrowserActivity('s')!.actions.some((a) => a.revealed)).toBe(false);
  });

  it('a step whose result came back is not the report owner; a form in flight reveals nothing', () => {
    const at = Date.now();
    // An iframe password step (no report from the iframe) finished, then a form fills the top page.
    pushBrowserAction('s', { id: 'i', tool: tool('type'), input: { element: 'Kartennummer', text: '4242' }, at });
    finishBrowserActions('s', ['i']);
    pushBrowserAction('s', { id: 'f', tool: tool('fill_form'), input: { fields: [{ name: 'Ad' }] }, at: at + 100 });
    pushBrowserPointer('s', pointer({ kind: 'type', secret: false, at: at + 400 }));
    const acts = readBrowserActivity('s')!.actions;
    expect(acts.find((a) => a.id === 'i')!.revealed).toBeUndefined();
    expect(describeBrowserAction(acts.find((a) => a.id === 'i')!).target).not.toContain('4242');
    // Pure rule: a key press in flight beside a typing step makes the owner ambiguous too.
    expect(revealFor(pointer({ kind: 'type', at: at + 50 }), [
      { id: 'k', tool: tool('press_key'), input: {}, at: at + 10 },
      { id: 't', tool: tool('type'), input: {}, at },
    ])).toBe(-1);
  });

  it('a password report withholds the typing step for good, later reports do not unmask it', () => {
    pushBrowserAction('s', { id: 't', tool: tool('type'), input: { element: 'Alan', text: 'hunter2' }, at: Date.now() });
    pushBrowserPointer('s', pointer({ kind: 'type', secret: true, at: Date.now() }));
    pushBrowserPointer('s', pointer({ kind: 'click', at: Date.now() }));
    expect(readBrowserActivity('s')!.actions[0].secret).toBe(true);
  });

  it('the browser closing takes its cursor and steps with it', () => {
    pushBrowserFrame('s', { data: 'J', width: 10, height: 10, url: '', title: '', at: 1 });
    pushBrowserAction('s', { id: 'a', tool: tool('click'), input: {}, at: 1 });
    dropBrowserLive('s');
    expect(readBrowserActivity('s')).toBeNull();
  });
});

describe('the browser card is named for who uses it', () => {
  const from = { chat: () => '', team: () => undefined, task: () => undefined };
  it('"Claude · tarayıcı", never the session id; the id only when no name is given', () => {
    expect(cardTitle({ kind: 'browser', ref: '661273b7-aaaa', title: undefined }, { ...from, browser: () => 'Claude · tarayıcı' })).toBe('Claude · tarayıcı');
    expect(cardTitle({ kind: 'browser', ref: '661273b7-aaaa', title: undefined }, from)).toBe('661273b7');
  });
});

describe('browser_pointer on the wire', () => {
  it('reads the cursor report; a broken one is ignored', () => {
    const ev = parseChatLine(JSON.stringify({ type: '_meta', subtype: 'browser_pointer', kind: 'type', x: 5, y: 6, box: [1, 2, 3, 4], vw: 800, vh: 600, secret: true, at: 3 }));
    expect(ev).toMatchObject({ kind: 'browser-pointer', pointer: { kind: 'type', x: 5, y: 6, box: [1, 2, 3, 4], vw: 800, vh: 600, secret: true } });
    expect(parseChatLine(JSON.stringify({ type: '_meta', subtype: 'browser_pointer', kind: 'type', x: 5, y: 6, vw: 0, vh: 600 }))).toEqual({ kind: 'ignored', rawType: '_meta:browser_pointer' });
    expect(parseChatLine(JSON.stringify({ type: '_meta', subtype: 'browser_pointer', kind: 'scroll', x: 5, y: 6, vw: 9, vh: 9 }))).toEqual({ kind: 'ignored', rawType: '_meta:browser_pointer' });
  });
});
