import { DEFAULT_CHAT_MODE } from '../../lib/chatModes';
import { softFocus } from '../../lib/softFocus';
import { registerUnsentSource } from '../../lib/unsentText';
import { carryPendingVoice, readPendingVoice, subscribePendingVoice } from '../../lib/voice/pendingVoice';
import { appendQueued } from './chat/chatQueue';
import { watchLink } from './chat/linkWatch';
import { persistDraft, withHeld } from './chat/composerDrafts';
import { armTypedSend, disarmTypedSend, dropScratch, readScratch, typedOwnFor } from './chat/composerScratch';
import { historyChatItem, superHistoryItem, type ChatItem, type ChatSession, type ConversationModel, type HistoryEntry } from './chatSession';

/**
 * A conversation that has NO process, drawn by the same ChatPane a live chat uses: a finished
 * Super child (it did its job and exited, `gone`; a relaunch brings it back as a dormant tab) has
 * only its transcript on disk. Its card used to mount an empty slot (bug 2026-10-25: "a big empty
 * white area, Read only. and nothing under it").
 *
 * The object speaks ChatSession so the pane needs no second code path, but it never opens a
 * socket and never starts `claude`: every verb is a no-op, and what changes it is
 * {@link TranscriptSession.load}, fed from `/agent/chat-history`, and the composer's draft. The replay lands in `items`,
 * not `history`, so the pane draws no "earlier conversation · resumed" divider over a chat that
 * was never resumed.
 */
export interface TranscriptSession extends ChatSession {
  /** Replace what it shows with this transcript (the chat-history wire). */
  load: (entries: readonly HistoryEntry[]) => void;
  /** His caret in the box when the waiting pane left the screen (null: he was not typing). */
  leftCaret?: { start: number; end: number } | null;
  /** A waiting chat's sent rows, in order, with his own words' mark (`typedOwnFor`), taken out. */
  takeQueued: () => Array<{ text: string; own: string | null }>;
  /** Tells whether the microphone still holds a take of his here, or a voice message is still being
   *  written out: the live chat takes over only after (a pane that leaves cuts the take off). */
  watchVoice: (fn: (on: boolean) => void) => () => void;
  /** The server answered: a wait that goes on is for his own voice, no lost link. */
  answered: () => void;
}

/** Hand everything a waiting chat holds to the live one that takes over: what he sent goes into its
 *  queue (sent on its open edge), what he was typing into its box, his view into its opening. */
export function handOverWaiting(from: TranscriptSession, to: ChatSession): void {
  // Before its composer mounts: a voice message still being written out goes on there.
  to.tookOver = true;
  carryPendingVoice(from, to);
  for (const q of from.takeQueued()) {
    if (q.own) armTypedSend(q.text, q.own);
    try { to.enqueue(q.text, { steerWhenPossible: true, outbox: true }); } finally { disarmTypedSend(); }
  }
  // Read as its first text, with no focus taken.
  const draft = from.getModel().draft;
  if (draft && !to.getModel().draft) to.syncDraft(draft);
  if (from.claudeId === to.claudeId) to.openAt = from.openAt ?? null;
}

/** No live chat will take a waiting one's place (the Super was turned off, the project left this
 *  window): what he sent there comes back as this conversation's draft, ahead of what he was typing. */
export function keepWaitingAsDraft(from: TranscriptSession, vault: string | null): void {
  const sent = from.takeQueued().map((q) => ({ draft: q.text, chips: [], quote: null }));
  // A message still waiting for its voice notes' words was sent too, and is in the draft already.
  const voiced = readPendingVoice(from).flatMap((p) => (p.held ? [p.held] : []));
  if (!sent.length && !voiced.length && !from.getModel().draft.trim()) return; // an empty box clears nothing
  const { attachments, quote } = readScratch(from.claudeId);
  const kept = persistDraft(vault, from.claudeId, withHeld({ text: from.getModel().draft, attachments, quote }, [...sent, ...voiced]));
  // The draft carries the chips and the quote now: left staged, the box would read as not empty
  // when it comes back and never take the draft.
  if (kept === 'kept' || kept === 'unchanged') dropScratch(from.claudeId);
}

let transcriptSeq = 0;

export function createTranscriptSession(
  claudeId: string,
  /** The pane's portal target. Injectable so a test runs without a DOM. */
  makeContainer: () => HTMLDivElement = () => {
    const el = document.createElement('div');
    el.className = 'agent-pane-chat';
    return el;
  },
  /** `waits`: the Super's chat before the server confirmed its record (super/HeldSuperChat.tsx). It
   *  reads exactly like the live chat while that one connects (`connecting`, the kept rows as its
   *  history), so the live one takes its place with nothing moving; what he sends is held in
   *  `queued` as his bubble ({@link handOverWaiting}). */
  opts: { waits?: boolean } = {},
): TranscriptSession {
  const waits = !!opts.waits;
  let conv: ConversationModel = {
    items: [], history: [], pending: [], queued: [], draft: '', draftEpoch: 0, capabilities: [], subAgents: [],
    ...(waits ? { historyPending: true } : {}),
  };
  const owns = new Map<string, string>();
  let queuedSeq = 0;
  /** The live chat took over: a send that still waited on its upload is refused, so its words and
   *  chip stay in the live chat's box instead of going nowhere. */
  let handed = false;
  /** What he sent here lives only here: a self-started reload asks first, until it is
   *  taken (its pane can leave the screen and come back meanwhile). */
  const unregisterUnsent = waits ? registerUnsentSource(() => conv.queued.length > 0) : () => { /* holds nothing */ };
  const subscribers = new Set<() => void>();
  const notify = () => subscribers.forEach((cb) => { try { cb(); } catch { /* a broken subscriber must not stop the rest */ } });
  const noop = () => { /* a finished conversation: nothing to do */ };
  let focusTarget: HTMLElement | null = null;
  // A wait this long is said over the chat, as the live chat says its own (`linkLost`).
  const link = waits ? watchLink((lost) => { if (!!session.linkLost !== lost) { session.linkLost = lost; notify(); } }) : null;
  link?.down();
  let holdsTake = false;
  const voiceSubs = new Set<() => void>();
  const off = () => noop;
  const session: TranscriptSession = {
    id: `transcript-${++transcriptSeq}`,
    bypass: false,
    kind: 'chat',
    claudeId,
    container: makeContainer(),
    // 'open', not 'closed': closed draws "Session ended · Resume", and a card read only has
    // nothing to resume from here (the Super Agent does that with `super resume`).
    status: waits ? 'connecting' : 'open',
    ...(waits ? { waits: true as const } : {}),
    handedOver: false,
    setOnScreen: noop,
    opened: true,
    busy: false,
    asking: false,
    attention: false,
    agentsWorking: false,
    agentWork: false,
    minimized: false,
    seen: false,
    capabilities: [],
    mcp: null,
    mcpAuth: {},
    mcpVersion: 0,
    offeredTitle: null,
    mcpConnect: noop,
    mcpReconnect: noop,
    mcpRefresh: noop,
    model: '',
    effort: '',
    accountId: '',
    adoptLaunch: () => {},
    mode: waits ? 'super' : DEFAULT_CHAT_MODE,
    agent: '',
    tool: '',
    superMirror: false,
    superDigest: null,
    onSuperDigest: off,
    clearDraftEpochReason: noop,
    ensureOpen: noop,
    fitAndResize: noop,
    applyZoom: noop,
    // The DRAFT is real: a parked chat (ParkedChat.tsx) draws its composer on this object, and
    // its first message wakes the conversation. An answer's `ask` button fills that composer
    // through `sendText` exactly as on a live chat (a no-op here was a dead button, owner
    // 2026-11-12); `syncDraft` keeps the mirror `sendText` appends to accurate.
    sendText: (data) => {
      if (!data) return;
      conv = { ...conv, draft: conv.draft + data, draftEpoch: conv.draftEpoch + 1, draftEpochReason: 'external' };
      notify();
    },
    syncDraft: (text) => { conv = { ...conv, draft: text }; },
    dismissBranchNotice: noop,
    dismissHandoff: noop,
    dismissAccountSwitch: noop,
    noteAccountSwitch: noop,
    focus: () => { softFocus(focusTarget); },
    dispose: () => { subscribers.clear(); },
    subscribe: (cb) => { subscribers.add(cb); return () => { subscribers.delete(cb); }; },
    getModel: () => conv,
    // A read-only transcript delivers nothing: `false`, as a chat with its socket down says.
    send: () => false,
    steer: () => false,
    canSteer: () => false,
    enqueue: (text) => {
      if (!waits) return undefined;
      if (handed) return false;
      const id = `q-${session.id}-${++queuedSeq}`;
      const own = typedOwnFor(text);
      const next = appendQueued(conv.queued, text, id, Date.now(), { steerWhenPossible: true, outbox: true });
      if (next === conv.queued) return undefined;
      if (own) owns.set(id, own);
      conv = { ...conv, queued: next };
      notify();
      return undefined;
    },
    takeQueued: () => {
      handed = true;
      unregisterUnsent();
      link?.up();
      const rows = conv.queued.map((q) => ({ text: q.text, own: owns.get(q.id) ?? null }));
      conv = { ...conv, queued: [] };
      return rows;
    },
    ...(waits ? { holdsTake: (on: boolean) => { holdsTake = on; voiceSubs.forEach((f) => f()); } } : {}),
    watchVoice: (fn) => {
      const tell = () => fn(holdsTake || readPendingVoice(session).some((p) => p.status === 'transcribing'));
      voiceSubs.add(tell);
      const off = subscribePendingVoice(session, tell);
      return () => { voiceSubs.delete(tell); off(); };
    },
    answered: () => { link?.up(); if (session.linkLost) { session.linkLost = false; notify(); } },
    pauseQueue: noop,
    sendQueuedNow: noop,
    editQueued: noop,
    removeQueued: noop,
    flushQueue: noop,
    setCommandHandler: noop,
    setOwnerWordsHook: noop,
    setWindowHandler: noop,
    setParkHandler: noop,
    markFocus: noop,
    hasLiveWork: () => false,
    setSuperHandler: noop,
    onSuper: off,
    superChild: false,
    setSuperChild: noop,
    setDraftListener: noop,
    answer: () => false,
    answerQuestion: () => false,
    reconnectSoon: noop,
    interrupt: noop,
    bargeInSpeech: noop,
    armSpoken: noop,
    typedAt: () => 0,
    onSpeaking: off,
    onSpokenChunk: off,
    onPresent: off,
    setModel: noop,
    setEffort: noop,
    setContextHandoff: noop,
    setPermissionMode: noop,
    stopTask: noop,
    rewind: async () => { /* nothing to rewind */ },
    retry: async () => { /* nothing to retry */ },
    savedOnly: true,
    alwaysAllow: noop,
    clearAttention: noop,
    setAgentsWorking: noop,
    liveWorkError: () => 'queued',
    setFocusTarget: (el) => { focusTarget = el; },
    setTranscriptRepin: noop,
    load: (entries) => {
      let seq = 0;
      const items = entries.map((h) => historyChatItem(h, `tr-${++seq}`)).filter((x): x is ChatItem => !!x);
      conv = waits
        ? { ...conv, history: items.map(superHistoryItem).filter((x): x is ChatItem => !!x) }
        : { ...conv, items };
      notify();
    },
  };
  return session;
}
