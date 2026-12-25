/**
 * The auto-switch restart must not restart the session it just created, and must not drop
 * the turn it was created to carry.
 *
 * ── What broke, and why it was invisible ─────────────────────────────────────────────────
 * `AgentSurface.armAccountSwitch` watches `conv.accountSwitch` and, on a `switched: true`
 * notice, respawns the conversation on the named account. It then does two things to the
 * REPLACEMENT: copies the notice onto it (so the switch stays visible) and hands it the turn
 * the server held back.
 *
 * Both of those had a defect that no reading of the call site reveals, because in both cases
 * the damage is done by code that is somewhere else:
 *
 *   1. THE NOTICE RE-TRIGGERS THE WATCHER. Every chat session gets its own `armAccountSwitch`
 *      at spawn, reading the same field the copy is written into — and `noteAccountSwitch`
 *      FLUSHES its subscribers rather than coalescing them. So the copy restarted the new
 *      session synchronously, which copied the notice again, until the stack overflowed.
 *      `createChatSession.fireSubscribers` wraps every subscriber in a try/catch, so the
 *      overflow was swallowed and the only evidence was the end state: a roster entry whose
 *      session had been disposed — an amber `starting` tab over an empty pane, unrecoverable.
 *      The guard is the server's own rule: it never announces a switch to the account a
 *      session is already on, so a notice naming this session's `accountId` is the carried
 *      copy and nothing else.
 *
 *   2. THE RESUBMIT WAS DROPPED. The replacement's WebSocket is CONNECTING for as long as it
 *      takes to open, and `writeUser` refuses every frame on a socket that is not OPEN. So
 *      `next.send(pendingText)` returned `false` — not sometimes, every time — and the user's
 *      message vanished at exactly the moment the feature promises to preserve it. It is
 *      enqueued instead, and `chatSession`'s open edge drains the queue.
 *
 * Checked against the SOURCE, like `chat-draft-carry.test.ts` beside it and for the same
 * reason: root vitest runs under plain Node, and `AgentSurface.tsx` is a React module with CSS
 * imports it could not load. The live behaviour is asserted against a real Chromium and real
 * processes by `scripts/verify/claude-auth-switch.mjs`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountSwitchKey } from '../../dashboard/src/components/sleepy/chatSession';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string) => readFileSync(join(ROOT, p), 'utf-8');

const SURFACE = 'dashboard/src/components/sleepy/AgentSurface.tsx';
const SESSION = 'dashboard/src/components/sleepy/chatSession.ts';

/** Source with comments stripped, so a scan can never pass on the prose that explains a rule
 *  instead of the code that holds it (which would teach the next reader to delete the
 *  explanation rather than the property). Strings are kept — call shapes live in them. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

/** The body of `const <name> = useCallback((…) => { … })`, brace-matched. */
function callbackBody(src: string, name: string): string {
  const start = src.indexOf(`const ${name} = useCallback(`);
  expect(start, `${name} not found in ${SURFACE}`).toBeGreaterThan(-1);
  const open = src.indexOf('{', src.indexOf('=>', start));
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (depth === 0) return src.slice(open, i + 1); }
  }
  throw new Error(`unbalanced braces in ${name}`);
}

describe('auto-switch restart', () => {
  const surface = code(read(SURFACE));
  const arm = callbackBody(surface, 'armAccountSwitch');

  it('refuses a notice that names the account this session is already running on', () => {
    // Written either way round; both are the same comparison.
    const guard = /move\.accountId === cs\.accountId|cs\.accountId === move\.accountId/;
    expect(guard.test(arm), 'armAccountSwitch must ignore a carried notice').toBe(true);
  });

  it('makes that refusal BEFORE it can respawn', () => {
    // A guard after the restart is not a guard — the recursion happens inside the restart.
    const guardAt = arm.search(/move\.accountId === cs\.accountId|cs\.accountId === move\.accountId/);
    const respawnAt = arm.indexOf('resumeChatRef.current');
    expect(respawnAt).toBeGreaterThan(-1);
    expect(guardAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(respawnAt);
  });

  it('leaves the watcher armed for a genuine later switch', () => {
    // `stop()` unsubscribes for the session's life. The carried-notice arm must not use it:
    // the account this session just moved to can hit a limit of its own.
    const line = arm.split('\n').find((l) => /move\.accountId === cs\.accountId|cs\.accountId === move\.accountId/.test(l)) ?? '';
    expect(line.includes('stop()'), 'the carried-notice guard must not disarm the watcher').toBe(false);
  });

  it('a reported-only notice does NOT disarm the watcher (2026-10-04)', () => {
    // "Stayed put" / "every account is full" is followed, often a minute later, by a REAL
    // switch. When this line called `stop()`, that later switch was announced and never
    // performed: the server held the message for a restart nobody did, and every message after
    // it went into the refused account — thirteen minutes of the same limit error, three
    // accounts free.
    const line = arm.split('\n').find((l) => /!move\.switched/.test(l)) ?? '';
    expect(line, 'the reported-only guard must exist').not.toBe('');
    expect(line.includes('stop()'), 'a reported-only notice must not disarm the watcher').toBe(false);
  });

  it('hands EVERY held turn to the respawn, the list first and the single text as fallback', () => {
    expect(arm).toMatch(/move\.pendingTexts \?\? \(move\.pendingText \? \[move\.pendingText\] : \[\]\)/);
    expect(arm).toMatch(/resumeChatRef\.current\?\.\(cs, undefined, move\.accountId, held\)/);
    expect(arm.includes('next.send('), 'send() cannot reach a CONNECTING socket').toBe(false);
  });
});

describe('every chat respawn carries what was waiting to be sent', () => {
  const surface = code(read(SURFACE));
  const resume = callbackBody(surface, 'resumeChatSession');
  const carryAt = surface.indexOf('function carryQueueInto');
  const carry = surface.slice(carryAt, surface.indexOf('\n}\n', carryAt) + 2);

  it('reads the outgoing queue BEFORE dispose', () => {
    const readAt = resume.indexOf('cs.getModel().queued');
    const disposeAt = resume.indexOf('cs.dispose({ respawn: true })');
    expect(readAt).toBeGreaterThan(-1);
    expect(readAt).toBeLessThan(disposeAt);
  });

  it('carries it onto the new session beside the draft', () => {
    expect(resume).toMatch(/carryQueueInto\(s as ChatSession, held, carriedQueue\)/);
    // A row still held from an earlier switch rides as held again, ahead of this switch's.
    expect(resume).toMatch(/const held = \[\.\.\.oldQueued\.filter\(\(q\) => q\.resubmit\)\.map\(\(q\) => q\.text\), \.\.\.heldTexts\]/);
  });

  it('enqueues the held turns AHEAD of the old queue, and never sends', () => {
    const heldAt = carry.indexOf('for (const text of held) next.enqueue(text, { resubmit: true })');
    const queuedAt = carry.indexOf('for (const r of queued.rows) next.enqueue(r.text');
    expect(heldAt).toBeGreaterThan(-1);
    expect(queuedAt).toBeGreaterThan(heldAt);
    expect(carry.includes('.send('), 'send() cannot reach a CONNECTING socket').toBe(false);
  });

  it('keeps a paused queue paused', () => {
    expect(carry).toMatch(/queued\.paused[^\n]*next\.pauseQueue\(\)/);
  });
});

describe('chat session', () => {
  const session = code(read(SESSION));

  it('drains the queue on the socket open edge', () => {
    const open = session.indexOf('ws.onopen');
    expect(open).toBeGreaterThan(-1);
    const next = session.indexOf('ws.onmessage', open);
    const handler = session.slice(open, next > -1 ? next : session.length);
    expect(handler).toMatch(/onSocketOpen\(\)/);
    const edge = session.indexOf('function onSocketOpen(');
    expect(edge).toBeGreaterThan(-1);
    expect(session.slice(edge, session.indexOf('function onSocketClosed(', edge))).toMatch(/maybeFlushQueue\(\)/);
  });

  it('still refuses to write a user frame on a socket that is not open', () => {
    // The property the enqueue exists to work WITH — if this ever softened, a resubmit could
    // be "sent" into a void again and the queue would stop being the safety net.
    expect(session).toMatch(/ws\.readyState !== WebSocket\.OPEN\) return false/);
  });
});

/**
 * A CLOSED NOTICE STAYS CLOSED.
 *
 * Owner, 2026-09-14, with a screenshot of the same card for the third time: "kapata basıyorum
 * … aynı mesaj aynı kartta aynı şekilde gözükmeye devam ediyor … kapattığım zaman gitsin ve
 * aynı mesaj olduğu sürece hesap değişmediği sürece bir daha gelmesin."
 *
 * A switch is announced once and ARRIVES more than once by design: the restart copies the
 * notice onto the session it creates (`armAccountSwitch`, above), and the server announces a
 * standing refusal again on later turns. Clearing the field could therefore only hide the card
 * until the next copy landed — and clearing it did something worse besides, because the
 * restart gate reads that same field: a dismissal during the wait for the turn boundary
 * cancelled the switch and stranded the held message with it.
 *
 * So the dismissal is an IDENTITY that is remembered, and the notice is MARKED rather than
 * deleted.
 */
describe('a dismissed account-switch notice', () => {
  const session = code(read(SESSION));
  const pane = code(read('dashboard/src/components/sleepy/ChatPane.tsx'));
  const surface = code(read(SURFACE));

  it('is identified by outcome and the two accounts, NOT by the sentence it rendered', () => {
    const a = { switched: true, reason: 'limit_hit', accountId: 'to', fromAccountId: 'from' };
    // Same move, different numbers in the sentence: the destination's window ticks between
    // turns, and a card that came back because 79% became 80% is the same nuisance.
    expect(accountSwitchKey({ ...a })).toBe(accountSwitchKey({ ...a }));
    // A different destination, a different origin, or a different outcome is genuinely new.
    expect(accountSwitchKey({ ...a, accountId: 'other' })).not.toBe(accountSwitchKey(a));
    expect(accountSwitchKey({ ...a, fromAccountId: 'other' })).not.toBe(accountSwitchKey(a));
    expect(accountSwitchKey({ ...a, reason: 'limit_known' })).not.toBe(accountSwitchKey(a));
    expect(accountSwitchKey({ ...a, switched: false })).not.toBe(accountSwitchKey(a));
  });

  it('is MARKED, never deleted — the restart gate reads the same field', () => {
    const start = session.indexOf('function dismissAccountSwitch');
    expect(start).toBeGreaterThan(-1);
    const body = session.slice(start, session.indexOf('function ', start + 30));
    expect(body).toMatch(/dismissed: true/);
    expect(body).toMatch(/accountSwitchDismissed: accountSwitchKey\(/);
    expect(body.includes('accountSwitch: undefined'),
      'deleting the notice cancels a switch that is still waiting for the turn boundary').toBe(false);
  });

  it('does not re-open when the server announces the same move again', () => {
    const arm = session.slice(session.indexOf("case 'account-switch'"));
    expect(arm).toMatch(/accountSwitchDismissed === accountSwitchKey\(/);
  });

  it('travels with the notice onto the session the restart creates', () => {
    // The card is on screen for the whole wait for the turn boundary, so it can be closed
    // BEFORE the replacement exists. Without the carry the copy lands re-opened.
    expect(surface).toMatch(/next\.noteAccountSwitch\(move, cs\.getModel\(\)\.accountSwitchDismissed\)/);
    const note = session.slice(session.indexOf('function noteAccountSwitch'));
    expect(note.slice(0, 700)).toMatch(/accountSwitchKey\(rest\)/);
  });

  it('is not drawn by the pane', () => {
    expect(pane).toMatch(/conv\.accountSwitch && !conv\.accountSwitch\.dismissed/);
  });
});

describe('the held-text list on the wire', () => {
  it('is parsed in order, and an older single-text frame still parses', async () => {
    const { parseChatLine } = await import('../../dashboard/src/lib/chatProtocol');
    const frame = { type: '_meta', subtype: 'account_switch', switched: true, reason: 'limit_hit', accountId: 'spare', turnInFlight: false };
    const listed = parseChatLine(JSON.stringify({ ...frame, pendingText: 'devam', pendingTexts: ['devam', 'alo', 42, ''] }));
    expect(listed).toMatchObject({ kind: 'account-switch', pendingText: 'devam', pendingTexts: ['devam', 'alo'], turnInFlight: false });
    const single = parseChatLine(JSON.stringify({ ...frame, pendingText: 'devam' }));
    expect(single).toMatchObject({ kind: 'account-switch', pendingText: 'devam' });
    expect(single).not.toHaveProperty('pendingTexts');
  });

  it('is dropped with the single text when the notice is carried onto the new session', () => {
    const session = code(read(SESSION));
    expect(session).toMatch(/const \{ pendingText: _drop, pendingTexts: _dropAll, \.\.\.rest \} = move/);
  });
});

/**
 * THE 00:05 FRAME (owner's recording, 2026-10-23): an already-sent long message showed in the
 * composer area for about a second. Pinned here which path put it there: NOT the draft carry —
 * a send clears `conv.draft`, so `carryDraftInto` has nothing sent to carry — but the held
 * turn `carryQueueInto` enqueues, drawn as a queue row until the new socket opened. Those rows
 * are now `resubmit` rows: hidden while the new session can send them by itself, sent once,
 * and ordinary visible rows the moment it cannot.
 */
describe('a respawn\'s held, already-sent text (resubmit rows)', () => {
  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static all: FakeWebSocket[] = [];
    readonly OPEN = 1;
    readyState = 0;
    url: string;
    onopen: (() => void) | null = null;
    onclose: ((e: { code: number }) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    sent: string[] = [];
    constructor(url: string) { this.url = url; FakeWebSocket.all.push(this); }
    send(d: string) { this.sent.push(d); }
    close() { this.readyState = 3; }
    open() { this.readyState = 1; this.onopen?.(); }
    drop(code: number) { this.readyState = 3; this.onclose?.({ code }); }
    frame(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
  }
  const last = () => FakeWebSocket.all[FakeWebSocket.all.length - 1];
  const userFrames = () => FakeWebSocket.all.flatMap((w) => w.sent.map((d) => JSON.parse(d)).filter((f) => f.type === 'user'));

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.all = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('location', { protocol: 'http:', host: '127.0.0.1:4173', assign: vi.fn() });
    vi.stubGlobal('document', {
      createElement: () => ({ className: '', remove() {}, style: {}, appendChild() {} }),
      addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', querySelector: () => null,
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ messages: [], items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function respawnWithHeld(text: string) {
    const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
    const s = createChatSession('demo', false, () => {}, '6f1c2e9a-a001-4a5b-8c9d-0123456789ab', true, '', '', '', '', false, 'basic', '', '', null, '');
    s.enqueue(text, { resubmit: true });   // what carryQueueInto does with a held turn
    return s;
  }
  async function visible(s: Awaited<ReturnType<typeof respawnWithHeld>>) {
    const { visibleQueued, queueAutoDrainable } = await import('../../dashboard/src/components/sleepy/chat/chatQueue');
    const conv = s.getModel();
    return visibleQueued(conv.queued, {
      autoDrainable: queueAutoDrainable({ paused: conv.queuePaused, ended: !!conv.exited || !!conv.authRequired, status: s.status }),
    }).map((q) => q.text);
  }

  it('a send clears the draft, so the draft carry can never put a sent text back', async () => {
    const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
    const s = createChatSession('demo', false, () => {}, '6f1c2e9a-a001-4a5b-8c9d-0123456789ab', false, '', '', '', '', false, 'basic', '', '', null, '');
    last().open();
    s.sendText('a long message');
    expect(s.getModel().draft).toContain('a long message');
    s.send('a long message');
    expect(s.getModel().draft).toBe('');
    s.dispose();
  });

  it('a queued message leaving by itself keeps the draft he is writing (user report 2026-12-21)', async () => {
    const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
    const s = createChatSession('demo', false, () => {}, '6f1c2e9a-a001-4a5b-8c9d-0123456789ac', false, '', '', '', '', false, 'basic', '', '', null, '');
    last().open();
    s.send('first turn');
    s.enqueue('the queued one');
    const long = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n');
    s.syncDraft(long);   // what the composer mirrors on every keystroke
    last().frame({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1 });
    expect(userFrames().map((f) => f.text)).toContain('the queued one');
    // A ↩ quote builds the box from this mirror: clearing it here replaced the draft with the quote.
    expect(s.getModel().draft).toBe(long);
    s.dispose();
  });

  it('never visible while auto-drainable, never in the draft, sent exactly once on open', async () => {
    const s = await respawnWithHeld('the held one');
    expect(s.status).toBe('connecting');
    expect(await visible(s)).toEqual([]);
    expect(s.getModel().draft).toBe('');
    last().open();
    expect(userFrames().map((f) => f.text)).toEqual(['the held one']);
    last().frame({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1 });
    expect(userFrames()).toHaveLength(1);
    expect(s.getModel().queued).toEqual([]);
    s.dispose();
  });

  it('the socket never opens: after 15 s a notify fires and the row is visible', async () => {
    const s = await respawnWithHeld('the held one');
    let notified = 0;
    s.subscribe(() => { notified += 1; });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(await visible(s)).toEqual([]);
    const before = notified;
    await vi.advanceTimersByTimeAsync(1);
    expect(notified).toBeGreaterThan(before);
    expect(await visible(s)).toEqual(['the held one']);
    s.dispose();
  });

  it('a paused carry shows the held rows as paused rows', async () => {
    const s = await respawnWithHeld('the held one');
    s.enqueue('mine');
    s.pauseQueue();
    expect(await visible(s)).toEqual(['the held one', 'mine']);
    last().open();
    expect(userFrames()).toHaveLength(0);
    s.dispose();
  });

  it('signed out (authRequired) or ended: the row is visible; a 4409 just reconnects and sends it', async () => {
    const b = await respawnWithHeld('held b');
    last().frame({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } });
    expect(b.getModel().authRequired).toBeTruthy();
    expect(await visible(b)).toEqual(['held b']);
    b.dispose();
    const c = await respawnWithHeld('held c');
    last().frame({ type: '_meta', subtype: 'exit', code: 1 });
    last().drop(1000);
    expect(await visible(c)).toEqual(['held c']);
    c.dispose();
    const d = await respawnWithHeld('held d');
    last().drop(4409);
    expect(await visible(d)).toEqual([]);
    d.dispose();
  });

  it('Stop turns a held row back into an ordinary one', async () => {
    const s = await respawnWithHeld('the held one');
    s.interrupt();
    expect(s.getModel().queued.map((q) => q.resubmit)).toEqual([undefined]);
    expect(await visible(s)).toEqual(['the held one']);
    s.dispose();
  });
});
