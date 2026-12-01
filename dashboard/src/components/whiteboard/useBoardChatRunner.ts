/**
 * One board's message slot and queue (task tahtada-ajanla-calisma, C7). Called at the top of
 * `WhiteboardEditor` (keyed by the board), so it lives exactly as long as one board's editor.
 *
 * The slot is the SUPER's only (owner 27 Nov: "yeni bir session değil mi her mesaj?"): a Quick
 * message is its own job and starts at once; it waits only for its own card's running turn (a
 * follow-up), and the server makes it wait for an earlier job that touches the same shapes or
 * area. Before, every Quick message waited for the one in flight, a Super message's work track
 * included (up to 15 minutes while the Super's turn or its child ran): the held row's "Send now".
 *
 * Moved from `BoardSuperField.tsx` with its semantics unchanged: the `inFlightRef` counter and
 * its `release()`, the held FIFO queue of both modes, the Super's work track with its one-second
 * tick and 3 s hysteresis, `run`, `startSuper`, `askSuper`, the drain and "Send now". Added:
 * (a) the attach gate (it drains and lands only while it holds a canvas; on attach it counts every
 * live turn of this board once, by turn id), (b) the card link (a follow-up `cardId`, an Ask Super
 * `turnOf`), (c) a closed card's items never start, (d) a refusal gives the words back where they
 * were written. A Quick turn's job belongs to the card store (`boardChatsStore.ts`): `run` hands
 * it over and awaits `settled`, so `run`'s `.finally(release)` stays the only release.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { msgRef } from '../../lib/superTypes';
import { openSuperFromPage, sendFromPageAwait, sendToMemberFromPage, startTrack, useSuperPresence, workGoing, type SuperPageRefusal, type WorkTrack } from '../../lib/superPageBridge';
import { memberRefusal } from './boardMembers';
import { commentsMessage, commentsTrackKey, parseCommentsTrack, type AskRefusal, type AskTarget, type CommentsTrack } from './commentsAskLogic';
import { useQuickEdit } from '../../hooks/useQuickEdit';
import { composeFieldMessage, selectionSendable, settleSave, type SaveKind } from './superFieldLogic';
import { QUICK_SCOPE_MAX, addedIds, areaOf, quickEditScope, startRefusalKey, undoRefusalKey, type QuickJobView, type QuickModel, type Region, type ScopeElement } from './quickEditLogic';
import { quickAttachmentPaths } from './boardAttachments';
import type { WhiteboardCanvasApi } from './WhiteboardCanvas';
import {
  cardScope, cardThread, cardTitle, chatId, closeDone, dropCardItems, drainReady, findTurn, isLive, itemBlocked, markSuperAsked, settleTurn, spotOf,
  type BoardChat, type HeldItem, type Turn,
} from './boardChatsLogic';
import {
  readBoardChatsSnapshot, refuseTurn, settled, startTurn, stopTurn, storeAddTurn, storeClose, storeMutate, storeOpenCard, tickCard, useBoardChats,
} from './boardChatsStore';

/** The marks hold this long after the work last read as going (a turn ending, a child starting). */
const WORK_HYSTERESIS_MS = 3000;

export interface FieldWork { box: [number, number, number, number] }

/** A member's work track: the box it marks and the member's name. */
type MemberTrack = WorkTrack & { box: FieldWork['box']; name: string };
/** A face mark at the spot while that member works on the message (Decision 10). */
export interface MemberMark { slug: string; name: string; box: FieldWork['box'] }

/** The comments send's side of the runner (tahta-yorum-ajana C3), read by BoardComments. */
export interface CommentsAskHost {
  /** The board's comments track (kept across a reload in this window's sessionStorage). */
  track: CommentsTrack | null;
  /** The last send's refusal (cleared by the next send or a new target). */
  refusal: { reason: AskRefusal; target: AskTarget } | null;
  clearRefusal: () => void;
  /** A send between the press and its answer. */
  sending: boolean;
  /** Send these comment ids. Nothing goes while a send or a live track runs. */
  send: (target: AskTarget, ids: readonly string[]) => Promise<void>;
  /** BoardComments says whether the track still runs (C2.1); a track that ended is dropped. */
  report: (live: boolean) => void;
  /** The box's own work going now: the Super's slot, and each member with a live mark. */
  boxWorking: { super: boolean; members: readonly string[] };
  bus: EventTarget;
}

/** One message held while a run works: everything it needs is read when it was written. */
export interface Held extends HeldItem { model: QuickModel }

export interface RunnerHandles {
  vault: string;
  bus: EventTarget;
  flush: () => void;
  saveKind: SaveKind;
  /** Clear the board's area if it is still this one (the area a request was sent with). */
  clearRegion: (only: Region) => void;
  /** Put a request's area back on the board (only when the board has none now). */
  giveBackRegion: (area: Region) => void;
  setQuickBox: (box: Region | null) => void;
  setWork: (work: FieldWork | null) => void;
  t: (key: string) => string;
}

export type BoardChatRunner = ReturnType<typeof useBoardChatRunner>;

export function useBoardChatRunner(board: string, handles: RunnerHandles) {
  const { vault, bus, t } = handles;
  const h$ = useRef(handles);
  h$.current = handles;
  const saveRef = useRef(handles.saveKind);
  saveRef.current = handles.saveKind;
  const presence = useSuperPresence(bus);
  const presenceRef = useRef(presence);
  presenceRef.current = presence;
  const quick = useQuickEdit(board);
  const chats = useBoardChats(vault);
  const cards = chats.cards.filter((c) => c.board === board);
  const cardsRef = useRef(chats.cards);
  cardsRef.current = chats.cards;

  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  /** `flight`: this track holds one in-flight count, released once when it ends. */
  const [track, setTrack] = useState<(WorkTrack & { box: FieldWork['box'] | null; flight: boolean }) | null>(null);
  const [working, setWorking] = useState(false);
  const [held, setHeld] = useState<Held[]>([]);
  const heldSeq = useRef(0);
  /** Super messages between `run` and their end (the Super's work track ending), counted
   *  synchronously: the drain and a second Enter read it in the same commit, before any state
   *  flips, so held Super messages go strictly one at a time. Quick turns never count. */
  const inFlightRef = useRef(0);
  const [freed, setFreed] = useState(0);
  const release = () => { inFlightRef.current = Math.max(0, inFlightRef.current - 1); setFreed((n) => n + 1); };
  /** A Super message between Enter and the Super taking it (the save, the send). */
  const [starting, setStarting] = useState(0);

  // ── (a) the attach gate ──
  const canvasRef = useRef<WhiteboardCanvasApi | null>(null);
  const [attached, setAttached] = useState(false);
  /** Turn ids this runner follows to land (its own runs and those found on attach): never twice. */
  const counted = useRef(new Set<string>());
  /** The running Quick turns' areas, oldest first: the Drawing mark shows the oldest still running
   *  (jobs run side by side; a finished one's area is never marked). */
  const quickBoxes = useRef(new Map<string, Region | null>());
  const showQuickBox = () => { const first = quickBoxes.current.values().next(); h$.current.setQuickBox(first.done ? null : first.value); };
  /** The canvas selection, as a key: a landing selects its drawing only when the owner has not
   *  selected something else since its send (he may be composing the next request). */
  const selectionKey = () => {
    const ids = canvasRef.current?.excalidraw.getAppState().selectedElementIds ?? {};
    return Object.keys(ids).filter((k) => ids[k]).sort().join(',');
  };
  const land = (view: QuickJobView | null, before: Set<string> | null, selAtSend: string | null) => {
    const api = canvasRef.current;
    const written = view?.elements ?? [];
    if (!view || view.state !== 'done' || written.length === 0 || !api) return;
    // Applying an element already in the loaded scene is a no-op (reconcileElements).
    api.applyRemoteElements(written);
    if (before && selAtSend !== null && selectionKey() === selAtSend) {
      const added = addedIds(written, before);
      if (added.length) api.selectIds(added);
    }
  };
  const attach = useCallback((api: WhiteboardCanvasApi | null) => {
    canvasRef.current = api;
    setAttached(!!api);
    if (!api) return;
    for (const c of cardsRef.current) {
      if (c.board !== board) continue;
      for (const turn of c.turns) {
        if (!isLive(turn.state) || counted.current.has(turn.id)) continue;
        counted.current.add(turn.id);
        void settled(vault, turn.id).then((view) => land(view, null, null));
      }
    }
  }, [board, vault]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── (d) give-back: the box registers its own; a card's words go back into its field ──
  const giveBackRef = useRef<(text: string) => void>(() => undefined);
  const registerGiveBack = useCallback((fn: (text: string) => void) => { giveBackRef.current = fn; }, []);
  /** Each card's unsent words, kept here, not in the card (review r1): a card folds (its "–",
   *  another card opening) without losing them, and given-back words land exactly once. */
  const draftsRef = useRef(new Map<string, string>());
  /** Bumped only when words come back into a card (review r2): typing writes through quietly, so a
   *  key never re-renders the editor. */
  const [draftRev, setDraftRev] = useState(0);
  const draftOf = (cardId: string): string => draftsRef.current.get(cardId) ?? '';
  const writeDraft = (cardId: string, text: string) => {
    if (text) draftsRef.current.set(cardId, text); else draftsRef.current.delete(cardId);
  };
  const setDraft = (cardId: string, text: string) => writeDraft(cardId, text);
  const restore = (h: Held) => {
    if (h.cardId) {
      // A follow-up's words go back into its card's field; a card closed meanwhile takes them away.
      if (!cardsRef.current.some((c) => c.id === h.cardId)) return;
      const cur = draftOf(h.cardId);
      writeDraft(h.cardId, cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n${h.text}` : h.text);
      setDraftRev((n) => n + 1);
    } else giveBackRef.current(h.text);
    giveArea(h);
  };
  /** A box request's area, taken off the board at its send, comes back when it drew nothing. */
  const giveArea = (h: Held) => { if (!h.cardId && h.area) h$.current.giveBackRegion(h.area); };
  /** The turn's card is still on the board (read from the store now, not the last render). */
  const cardStays = (turnId: string) => !!findTurn(readBoardChatsSnapshot(vault).cards, turnId);

  /** Turns whose Ask Super is queued or on its way (review r1): a second press sends nothing. */
  const askingRef = useRef(new Set<string>());
  const asksRunning = useRef(new Set<string>());
  const [, setAskTick] = useState(0);

  // "Working": re-read every second, held a moment past the last going read (plan Decision 8).
  useEffect(() => {
    if (!track) { setWorking(false); h$.current.setWork(null); return undefined; }
    let lastGoing = Date.now();
    let reported: boolean | null = null;
    const tick = () => {
      const now = Date.now();
      if (workGoing(track, presenceRef.current, now)) lastGoing = now;
      const shown = now - lastGoing < WORK_HYSTERESIS_MS;
      setWorking(shown);
      if (reported !== shown) { reported = shown; h$.current.setWork(shown ? { box: track.box ?? [0, 0, 0, 0] } : null); }
      if (!shown) { setTrack(null); if (track.flight) { track.flight = false; release(); } }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [track]);
  useEffect(() => () => { h$.current.setWork(null); h$.current.setQuickBox(null); }, []);

  // ── the members' marks (plan tahta-uye-sohbet Decision 10): one track per member, read like the
  //    Super's (its turn that took the message, or a child whose origin is it) over that member's
  //    presence entry, 3 s hysteresis, at most WORK_MAX_MS. A newer send to a member replaces its
  //    track; each track drops itself once its mark is gone, so a later turn never revives it.
  const [memberTracks, setMemberTracks] = useState<Record<string, MemberTrack>>({});
  const [memberMarks, setMemberMarks] = useState<MemberMark[]>([]);
  useEffect(() => {
    const entries = Object.entries(memberTracks);
    if (entries.length === 0) { setMemberMarks((cur) => (cur.length ? [] : cur)); return undefined; }
    const lastGoing = new Map(entries.map(([slug, tr]) => [slug, tr.sentAt]));
    let shownKey = '';
    const tick = () => {
      const now = Date.now();
      const shown: MemberMark[] = [];
      const gone: Array<[string, MemberTrack]> = [];
      for (const [slug, tr] of entries) {
        if (workGoing(tr, presenceRef.current?.members?.[slug] ?? null, now)) lastGoing.set(slug, now);
        if (now - (lastGoing.get(slug) ?? 0) < WORK_HYSTERESIS_MS) shown.push({ slug, name: tr.name, box: tr.box });
        else gone.push([slug, tr]);
      }
      const key = JSON.stringify(shown);
      if (key !== shownKey) { shownKey = key; setMemberMarks(shown); }
      if (gone.length) {
        setMemberTracks((cur) => {
          let next = cur;
          for (const [slug, tr] of gone) if (next[slug] === tr) { if (next === cur) next = { ...cur }; delete next[slug]; }
          return next;
        });
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [memberTracks]);

  const refusal = (reason: SuperPageRefusal) => t(`whiteboard.field.${reason}`);

  // ── the comments send (tahta-yorum-ajana C3): its own path, never the box's deliver; it carries
  //    no selection, area, scope or attachment and touches neither the draft nor the mode. ──
  const keptStore = (): Storage | null => { try { return window.sessionStorage; } catch { return null; } };
  const [commentsTrack, setCommentsTrack] = useState<CommentsTrack | null>(() => {
    try { return parseCommentsTrack(keptStore()?.getItem(commentsTrackKey(board))); } catch { return null; }
  });
  const commentsTrackRef = useRef(commentsTrack);
  commentsTrackRef.current = commentsTrack;
  const [commentsLiveNow, setCommentsLiveNow] = useState(false);
  const commentsLiveRef = useRef(false);
  const [askRefusal, setAskRefusal] = useState<CommentsAskHost['refusal']>(null);
  const [askSending, setAskSending] = useState(false);
  const askSendingRef = useRef(false);
  /** Where the member's face mark sits while it answers: the view's centre at the send. */
  const commentsBoxRef = useRef<FieldWork['box']>([0, 0, 0, 0]);
  const keepTrack = (tr: CommentsTrack | null) => {
    try {
      const st = keptStore();
      if (tr) st?.setItem(commentsTrackKey(board), JSON.stringify(tr));
      else st?.removeItem(commentsTrackKey(board));
    } catch { /* private mode: the track lasts this page */ }
    setCommentsTrack(tr);
  };
  const sendComments = async (target: AskTarget, ids: readonly string[]): Promise<void> => {
    if (askSendingRef.current || (commentsTrackRef.current && commentsLiveRef.current)) return;
    askSendingRef.current = true;
    setAskSending(true);
    setAskRefusal(null);
    try {
      const saved = await settleSave(() => saveRef.current, h$.current.flush);
      if (saved === 'deleted') { setAskRefusal({ reason: 'deleted', target }); return; }
      const text = commentsMessage(board, ids);
      if (!text) return;
      let ref: string;
      let entry;
      if (target.kind === 'super') {
        const res = await sendFromPageAwait(bus, text, { show: false });
        if (!res.accepted) { setAskRefusal({ reason: res.reason, target }); return; }
        ref = msgRef(text);
        entry = presenceRef.current;
      } else {
        const res = await sendToMemberFromPage(bus, target.slug, text, { show: false });
        if (!res.accepted) { setAskRefusal({ reason: res.reason, target }); return; }
        ref = res.ref;
        entry = presenceRef.current?.members?.[target.slug] ?? null;
      }
      commentsBoxRef.current = centreBox();
      commentsLiveRef.current = true;
      setCommentsLiveNow(true);
      keepTrack({ target, ids: [...ids], ...startTrack(ref, entry ?? null, Date.now()) });
    } finally {
      askSendingRef.current = false;
      setAskSending(false);
    }
  };
  const reportComments = useCallback((live: boolean) => {
    commentsLiveRef.current = live;
    setCommentsLiveNow(live);
    if (!live && commentsTrackRef.current) keepTrack(null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── the two deliveries ──
  /** The Super: the board reaches the disk first (the Super edits the file), then one send. */
  const startSuper = async (h: Held): Promise<boolean> => {
    const saved = await settleSave(() => saveRef.current, h$.current.flush);
    if (saved === 'deleted') { setNote({ text: t('whiteboard.field.deleted'), bad: true }); restore(h); return false; }
    // The selection read at Enter rides as its structured tail (every id and its box).
    const text = composeFieldMessage(h.text, board, h.sel, h.area);
    if (!text) return false;
    const res = await sendFromPageAwait(bus, text);
    if (!res.accepted) { setNote({ text: refusal(res.reason), bad: true }); restore(h); return false; }
    if (saved === 'unsaved') setNote({ text: t('whiteboard.field.unsaved'), bad: false });
    // Accepted: the Super's own window opens on the right and shows the answer (criterion 7).
    openSuperFromPage(bus);
    if (h.turnOf) storeMutate(vault, (cs) => markSuperAsked(cs, h.turnOf as string));
    // The purple dot marks the spot: the area, the selection, else the view's centre.
    const next = { ...startTrack(msgRef(text), presenceRef.current, Date.now()), box: h.box ?? centreBox(), flight: true };
    // A "Send now" over a live track replaces it: the old track's flight ends here, once.
    setTrack((cur) => { if (cur?.flight) { cur.flight = false; release(); } return next; });
    return true;
  };

  /** An AI Team member (plan tahta-uye-sohbet M4): the same save and the same words Ask Super
   *  sends, delivered into the member's OWN chat (the main window shows it in the dock). Takes no
   *  Super slot and never moves the in-flight count. */
  const startMember = async (h: Held): Promise<void> => {
    const slug = h.member;
    if (!slug) return;
    const name = h.memberName || slug;
    const saved = await settleSave(() => saveRef.current, h$.current.flush);
    if (saved === 'deleted') { setNote({ text: t('whiteboard.field.deleted'), bad: true }); restore(h); return; }
    const text = composeFieldMessage(h.text, board, h.sel, h.area);
    if (!text) return;
    const res = await sendToMemberFromPage(bus, slug, text);
    if (!res.accepted) { setNote({ text: memberRefusal(res.reason, name, t).note, bad: true }); restore(h); return; }
    if (saved === 'unsaved') setNote({ text: t('whiteboard.field.unsaved'), bad: false });
    const tr: MemberTrack = { ...startTrack(res.ref, presenceRef.current?.members?.[slug] ?? null, Date.now()), box: h.box ?? centreBox(), name };
    setMemberTracks((cur) => ({ ...cur, [slug]: tr }));
  };

  /** The quick edit: a turn on its card from this moment, the save, the store starts and
   *  follows its job; the runner awaits `settled` and lands the result. */
  const viewCentre = () => {
    const st = canvasRef.current?.excalidraw.getAppState();
    return st ? { x: Math.round(-st.scrollX + st.width / 2 / st.zoom.value), y: Math.round(-st.scrollY + st.height / 2 / st.zoom.value) } : { x: 0, y: 0 };
  };
  const centreBox = (): FieldWork['box'] => { const c = viewCentre(); return [c.x, c.y, 0, 0]; };

  const startQuick = async (h: Held) => {
    const turnId = chatId('t');
    counted.current.add(turnId);
    const turn: Turn = { id: turnId, ask: h.text, state: 'starting', ids: [], sel: h.sel, area: h.area, scope: h.scope, atts: h.atts, startedAt: Date.now() };
    if (h.cardId) {
      if (!storeAddTurn(vault, h.cardId, turn)) return;
    } else {
      storeOpenCard(vault, { id: chatId('c'), board, anchor: spotOf(h.area, h.sel?.box ?? null, null, viewCentre()), area: h.area, title: cardTitle(h.text), model: h.model, turns: [turn] });
    }
    let begun = false;
    try {
      const saved = await settleSave(() => saveRef.current, h$.current.flush);
      if (saved === 'deleted') { setNote({ text: t('whiteboard.field.deleted'), bad: true }); restore(h); refuseTurn(vault, turnId); return; }
      // A follow-up works on what its card made that still exists (C1/C4).
      let scope = h.scope;
      const card = h.cardId ? cardsRef.current.find((c) => c.id === h.cardId) ?? null : null;
      if (card && !scope) {
        const els = (canvasRef.current?.getElements() ?? []) as unknown as readonly ScopeElement[];
        const live = new Set(els.filter((e) => !e.isDeleted).map((e) => e.id));
        scope = quickEditScope(els, cardScope(card, (id) => live.has(id)));
      }
      if (scope && scope.ids.length > QUICK_SCOPE_MAX) { setNote({ text: t('whiteboard.quick.tooBig'), bad: true }); restore(h); refuseTurn(vault, turnId); return; }
      if (scope !== h.scope) storeMutate(vault, (cs) => settleTurn(cs, turnId, { scope }));
      const thread = card ? cardThread({ ...card, turns: card.turns.filter((x) => x.id !== turnId) }) : [];
      const before = canvasRef.current?.sceneIds() ?? null;
      const selAtSend = h.selKey ?? null;
      const r = await startTurn(vault, board, turnId, {
        text: h.text, scope, area: areaOf(h.area), attachments: quickAttachmentPaths(h.atts), tool: h.model.tool, model: h.model.model,
        ...(thread.length ? { thread } : {}),
      });
      if (!r.ok) {
        // Refused in band: nothing started, the words come back where they were written.
        setNote({ text: t(startRefusalKey(r.status, r.code)), bad: true });
        if (r.code === 'no_claude') void quick.refreshStatus();
        restore(h);
        return;
      }
      begun = true;
      quickBoxes.current.set(turnId, h.box);
      showQuickBox();
      let view: QuickJobView | null;
      try { view = await settled(vault, turnId); } finally { quickBoxes.current.delete(turnId); showQuickBox(); }
      land(view, before, selAtSend);
      // Nothing drawn (failed, stopped): its area comes back for a retry, unless the card was ticked
      // meanwhile (a closed card asks for no retry; review r4).
      if (view?.state !== 'done' && cardStays(turnId)) giveArea(h);
    } catch (err) {
      refuseTurn(vault, turnId);
      // Words come back only when nothing started: after the job took them, a resend would do it twice.
      if (!begun) restore(h);
      else if (cardStays(turnId)) giveArea(h);
      throw err;
    }
  };

  /** Start one message. A Super message holds the slot until its work track ends (or the send
   *  is refused); a quick edit holds nothing: its card follows its own job. */
  const run = (h: Held) => {
    // A member's message: its own delivery, no slot, the counter untouched (Decision 5).
    if (h.mode === 'member') { void startMember(h).catch(() => restore(h)); return; }
    if (h.mode === 'super') {
      inFlightRef.current += 1;
      setStarting((n) => n + 1);
      const asked = h.turnOf ?? null;
      if (asked) asksRunning.current.add(asked);
      void startSuper(h)
        .then((sent) => { if (!sent) release(); }, () => release())
        .finally(() => {
          setStarting((n) => n - 1);
          if (asked) { asksRunning.current.delete(asked); askingRef.current.delete(asked); setAskTick((n) => n + 1); }
        });
      return;
    }
    void startQuick(h).catch(() => undefined);
  };

  const busy = working || starting > 0;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  /** The Super's slot is free (read synchronously: a second Enter in the same commit sees it). */
  const superFree = () => !busyRef.current && inFlightRef.current === 0;
  /** A message from the box or a card: run now, or held (no canvas yet; a follow-up whose card
   *  still runs; a Super message while the Super's slot is taken). */
  const submit = (item: Omit<Held, 'id'>): boolean => {
    const h: Held = { ...item, id: ++heldSeq.current, selKey: selectionKey() };
    // The area belongs to this request from its send (review r3): the box's next request, Quick or
    // Super, never carries it, and no outline sits under the Drawing mark.
    if (!h.cardId && h.area) h$.current.clearRegion(h.area);
    // The owner's new message replaces the box's last note; a queued start never wipes one.
    setNote(null);
    const wait = !canvasRef.current || itemBlocked(h, cardsRef.current) || (h.mode === 'super' && !superFree());
    if (wait) { setHeld((cur) => [...cur, h]); return true; }
    run(h);
    return true;
  };
  // Held messages start as soon as they may (drainReady): Quick ones each on its own, a card's
  // follow-ups one at a time, the Super's one at a time; a closed card's never start.
  useEffect(() => {
    if (held.length === 0) return;
    const { start, drop } = drainReady(held, superFree(), cardsRef.current);
    if (drop.length) { setHeld((cur) => cur.filter((x) => !drop.includes(x))); return; }
    if (!attached || start.length === 0) return;
    setHeld((cur) => cur.filter((x) => !start.includes(x)));
    for (const h of start) run(h);
  }, [busy, held, freed, attached, chats.cards]); // eslint-disable-line react-hooks/exhaustive-deps

  /** "Send now": counted like every run; never a follow-up whose card still runs. */
  const sendNow = (id: number) => {
    const h = held.find((x) => x.id === id);
    if (!h || itemBlocked(h, cardsRef.current) || !canvasRef.current) return;
    setHeld((cur) => cur.filter((x) => x.id !== id));
    setNote(null);
    run(h);
  };
  const editHeld = (id: number, text: string) => setHeld((cur) => (text.trim() ? cur.map((x) => (x.id === id ? { ...x, text } : x)) : cur.filter((x) => x.id !== id)));
  const removeHeld = (id: number) => setHeld((cur) => cur.filter((x) => x.id !== id));
  const clearHeld = () => setHeld([]);

  /** Ask Super on a finished turn: the same words, area and selection to the Super. */
  const askSuper = (turnId: string) => {
    const found = findTurn(cardsRef.current, turnId);
    if (!found) return;
    const { turn } = found;
    if (turn.superAsked || askingRef.current.has(turn.id)) return;
    askingRef.current.add(turn.id);
    setAskTick((n) => n + 1);
    const h: Held = {
      id: ++heldSeq.current, text: turn.ask, mode: 'super', area: turn.area, sel: turn.sel, scope: null, atts: [], model: found.card.model,
      box: turn.area ?? (turn.sel && selectionSendable(turn.sel) ? turn.sel.box : null), turnOf: turn.id,
    };
    if (!superFree()) setHeld((cur) => [...cur, h]);
    else run(h);
  };

  // A queued Ask Super taken off the queue without running (removed, its card closed) can be
  // asked again; one on its way clears itself when its send ends.
  useEffect(() => {
    let changed = false;
    for (const id of askingRef.current) {
      if (!asksRunning.current.has(id) && !held.some((x) => x.turnOf === id)) { askingRef.current.delete(id); changed = true; }
    }
    if (changed) setAskTick((n) => n + 1);
  }, [held]);
  const asking = (turnId: string): boolean => askingRef.current.has(turnId);

  /** The tick: the card's queued items go first, then the C6 tick. */
  const closeCardNow = (cardId: string) => {
    draftsRef.current.delete(cardId);
    setHeld((cur) => dropCardItems(cur, cardId, cardsRef.current));
    tickCard(vault, cardId);
  };
  const closeDoneNow = () => storeClose(vault, closeDone(cardsRef.current, board, held));
  const stop = (turnId: string) => stopTurn(vault, turnId);

  const undo = async (turnId: string) => {
    const found = findTurn(cardsRef.current, turnId);
    const editId = found?.turn.editId;
    if (!editId) return;
    const r = await quick.undo(editId);
    if (!r.ok) { setNote({ text: t(undoRefusalKey(r.code)), bad: true }); return; }
    if (r.elements.length) canvasRef.current?.applyRemoteElements(r.elements);
    storeMutate(vault, (cs) => settleTurn(cs, turnId, { note: 'undone', editId: undefined }));
  };

  // A member answering the comments wears the same face mark on the board as a box send.
  const ct = commentsTrack;
  const marks: MemberMark[] = ct && commentsLiveNow && ct.target.kind === 'member' && !memberMarks.some((m) => m.slug === (ct.target as { slug: string }).slug)
    ? [...memberMarks, { slug: ct.target.slug, name: ct.target.name, box: commentsBoxRef.current }]
    : memberMarks;
  const commentsAsk: CommentsAskHost = {
    track: commentsTrack,
    refusal: askRefusal,
    clearRefusal: () => setAskRefusal(null),
    sending: askSending,
    send: sendComments,
    report: reportComments,
    boxWorking: { super: busy, members: memberMarks.map((m) => m.slug) },
    bus,
  };

  return {
    board, quick, commentsAsk, cards: cards as readonly BoardChat[], says: chats.says, readFailed: chats.readFailed,
    held, note, setNote, busy, working, attached, memberMarks: marks,
    attach, submit, sendNow, editHeld, removeHeld, clearHeld, askSuper, closeCard: closeCardNow, closeDone: closeDoneNow, stop, undo,
    registerGiveBack, draftOf, setDraft, draftRev, asking, canvas: () => canvasRef.current,
  };
}
