import type { ChatItem, ChatResultInfo } from '../chatSession';
import type { ContextUsage } from '../../../lib/agentComposer';

/**
 * WHAT THE COMPOSER NEEDS FROM WHATEVER IT IS COMPOSING INTO.
 *
 * `Composer` used to take a `ChatSession` — a WebSocket, a child process, a turn state
 * machine. That was the only thing it ever composed into, so the narrower truth was never
 * worth spelling out: it reads a draft, a transcript and a slash-command list, and it sends.
 * The AGENTS CHANNEL is a caller with none of the session: a post there is an HTTP write and
 * the answers arrive from the agents it names, each in its own project directory.
 *
 * So this interface is the seam, and it is deliberately STRUCTURAL — `ChatSession` satisfies
 * it as-is, with no adapter, no wrapper and no change at any existing call site. Widening the
 * prop's type was the whole edit on the chat's side.
 *
 * WHY A SEAM RATHER THAN A SECOND COMPOSER: the peer-session panel already answered this
 * question once (see PeerSessionCard's header — "a peer session is a chat; it gets the
 * chat"). A hand-rolled box means no `/` menu, no `@` picker, no prompt history, no
 * auto-grow, no drag handle, no model/effort trigger, no attachment chips — every one of them
 * rebuilt worse, and drifting the moment the real one moves.
 *
 * WHAT IS NOT HERE is as load-bearing as what is. A host has no `rewind`, `retry`,
 * `dismissBranchNotice` or permission answering: those belong to the transcript and the
 * cards, not to the composer, and a host that cannot do them must still be able to compose.
 */
export interface ComposerHost {
  /** The tool this chat runs on (`codex`), '' or absent for Claude (Track T). */
  readonly tool?: string;
  /** A turn runs right now. */
  readonly busy?: boolean;
  /** Where the transport stands. `connecting` ⇒ a send is held and goes on the open edge. */
  readonly status?: string;
  /** The Super's chat before its record is confirmed, and the live one that took its place. */
  readonly waits?: true;
  readonly tookOver?: true;
  /**
   * Stable id for everything keyed by CONVERSATION rather than by component: the attachment
   * chips and reply quote in `composerScratch`, and the session-stats poll.
   *
   * A host with no live agent behind it (the agents channel) returns `''`, which is not a
   * placeholder — `useAgentSessionStats` is gated on a truthy id, so an empty one means "there
   * is no conversation to measure" and the context ring simply isn't drawn.
   */
  claudeId: string;
  /**
   * What `composerScratch` keys the attachment chips and the reply quote by, when the
   * conversation id cannot be it.
   *
   * Absent (a `ChatSession`) ⇒ {@link claudeId}, which is the honest owner of anything staged
   * against a conversation and the one id no respawn changes. Supplied ⇒ a host that reports
   * `claudeId: ''` and therefore has NO conversation to key by: `''` is not an id, it is the
   * absence of one, so every such host would otherwise share a single bucket and a file
   * staged in one of them would reappear in another.
   *
   * Deliberately NOT folded into `claudeId`: that field is also the session-stats poll's key,
   * and a truthy value there starts a 5-second `/agent/session-stats` request for a
   * conversation that does not exist.
   */
  scratchId?: string;
  /**
   * Where the kept draft (`composerDrafts`) of this box lives, when it is not the project the box
   * works under: a box that moves between projects has ONE draft, or a sent message would come
   * back from the other project's copy. Absent = the project's. Read once, at mount.
   */
  readonly draftHome?: string | null;
  /** The live model, re-read on every render — never a snapshot (see Composer's header). */
  getModel(): ComposerHostModel;
  /** Mirror every keystroke back to the host, so an EXTERNAL append (a dropped file's path,
   *  a page-level insert) composes against an accurate draft rather than clobbering it. */
  syncDraft(text: string): void;
  /** The composer read a rewound draft back as chips (`draftEpochReason: 'rewind'`): the next
   *  adoption counts as external. OPTIONAL: a host that never rewinds (the agents channel) bumps
   *  its epoch with no reason, which is external. */
  clearDraftEpochReason?(): void;
  /** Register the textarea so the host can focus it (click-to-focus on the transcript). */
  setFocusTarget(el: HTMLElement | null): void;
  /**
   * Send now. The only delivery a host MUST implement.
   *
   * Return `false` to REFUSE the delivery — the agents channel does this for a message that
   * names no agent, because a channel post nobody is listening to would land, sit there and
   * never be answered. A refusal means NOTHING left the composer, so the composer clears
   * nothing: the draft, the attachment chips and the reply quote all stay exactly as the user
   * left them. Anything else is the surface taking the message away without delivering it.
   *
   * Returning nothing, or `true`, means "delivered". `ChatSession.send` returns `true` when its
   * socket took the text and `false` when the socket is down (nothing left: the draft stays).
   */
  send(text: string): void | boolean;
  /**
   * Send a message that is NOT what the field shows: a voice note's words, or a message that was
   * waiting for its voice chip. The field, and whatever he writes in it meanwhile, is none of its
   * business. Same answer as {@link send}; a host without it gets these through `send`.
   *
   * NO send, this one or `send`, touches the host's draft: only `syncDraft` writes it (the
   * composer empties the field after its own send), so the draft always equals the field.
   */
  sendApart?(text: string): void | boolean;
  /**
   * The three BUSY-ONLY deliveries: steer into the running turn, hold for the next one, stop.
   * Every control that reaches them is drawn only while the `busy` prop is true, so a host
   * that has no turn to steer (one that reports `busy: false` — its agents' progress is not
   * a turn) can implement them as no-ops that are never called.
   */
  steer(text: string): boolean;
  /** `false` = refused, as for {@link send}: a waiting chat whose live one already took over. */
  enqueue(text: string, opts?: { steerWhenPossible?: boolean }): void | boolean;
  interrupt(): void;
  /**
   * Silence spoken audio and bank the browser's autoplay activation, both synchronously.
   *
   * OPTIONAL because only a `ChatSession` in assistant mode has anything to silence — a host
   * with no speech queue, asked to implement a no-op, would be asked to know about a feature
   * it does not have. The composer calls it with `?.()` from the mic
   * press and from Stop; a host without it simply has nothing playing.
   */
  bargeInSpeech?(): void;
  /** The next message written with exactly this text was SPOKEN (a push-to-talk take sent
   *  untouched): its frame carries `voice: true`, so the Super Agent answers aloud (K1). */
  armSpoken?(text: string): void;
  /** The microphone holds a take of his for this box (being recorded, written out into the box, or
   *  kept with Try again): true until it is a bubble, a chip or words. In a waiting chat (`waits`)
   *  also a send that waits for its file's upload. */
  holdsTake?(on: boolean): void;
  /** A message written with exactly this text is the dictated take `ref`, sent unchanged: its
   *  frame carries `voiceTake`, so the agent may retranscribe it (`dreamcontext voice retry`). */
  armVoiceTake?(text: string, ref: string): void;
  /**
   * Subscribe to "is this turn speaking". Returns the unsubscribe.
   *
   * OPTIONAL for the same reason as {@link bargeInSpeech}: only a `ChatSession` in
   * assistant mode has a speech queue. A host without it is a host with nothing playing,
   * and the composer simply never shows the speaking controls.
   */
  onSpeaking?(fn: (speaking: boolean) => void): () => void;
}

/** The slice of `ConversationModel` the composer reads. Mirrors those fields exactly. */
export interface ComposerHostModel {
  draft: string;
  /** Bumped when the host replaced the draft WHOLESALE; the composer adopts it rather than
   *  keeping what is in the box. */
  draftEpoch: number;
  /** Why the epoch last moved (chatSession.ts): only `'rewind'` is read back as chips. */
  draftEpochReason?: 'rewind' | 'external';
  /** Replayed transcript (a resumed conversation) — feeds ↑/↓ prompt history above `items`. */
  history: ChatItem[];
  /** A resumed chat whose `history` is still on its way: not an empty chat. */
  historyPending?: boolean;
  items: ChatItem[];
  /** The `/` menu's list. Absent/empty ⇒ no menu, which is correct for a host with no CLI
   *  behind it to report commands. */
  slashCommands?: string[];
  lastResult?: ChatResultInfo;
  context?: ContextUsage | null;
  model?: string;
}
