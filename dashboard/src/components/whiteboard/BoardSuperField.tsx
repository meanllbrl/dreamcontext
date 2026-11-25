/**
 * The board's composer (whiteboard Tur 3, owner 2026-11-24: "composer'ı bizim chat'lerde bulunan
 * composer'ı kullanmalısın, sadece override edip bir iki şeyi düzenle ... ben her element
 * seçtiğimde o chip düşmeli"). The Chat's own `<Composer>` floats at the bottom of a ready board,
 * overridden in two places: its leading trigger picks Quick or Super, and in Quick its model
 * trigger is the quick edit's own model pick. Every element selected on the canvas drops a chip
 * into the words (an About ref, coloured by its order); the canvas frames and numbers it in the
 * same colour. Progress shows on the board (the dashed outline), never as a line in the box.
 *
 * Two deliveries (task tahta-hizli-duzenle): Quick sends the message to the board's quick edit,
 * a server job that draws in a few seconds with one click back; Super hands it to this project's
 * Super chat. A message written while one runs waits in the box's own queue (the Chat's rows).
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { msgRef } from '../../lib/superTypes';
import {
  openSuperFromPage, publishFieldMounted, sendFromPage, startTrack, useSuperPresence, workGoing,
  type SuperPageRefusal, type WorkTrack,
} from '../../lib/superPageBridge';
import { selectionRef, type DropElement, type SelectionRef } from './agentDrop';
import { composeFieldMessage, fieldLayout, selectionSendable, settleSave, type CanvasBox, type SaveKind } from './superFieldLogic';
import {
  QUICK_SCOPE_MAX, addedIds, areaOf, effectiveMode, lineOfJob, quickReady, readFieldMode, readQuickModel, startRefusalKey, undoRefusalKey, writeFieldMode,
  writeQuickModel, type FieldMode, type QuickJobView, type QuickLine, type QuickModel, type QuickScope, type QuickTool, type Region,
} from './quickEditLogic';
import { ModelChip } from '../settings/window/ModelChip';
import { useAgentTools } from '../../hooks/useAgentCapabilities';
import { useQuickEdit } from '../../hooks/useQuickEdit';
import type { WhiteboardCanvasApi, ChipMark } from './WhiteboardCanvas';
import { insertRef, nextAttachmentId, readScratch, subscribeScratch, type Attachment } from '../sleepy/chat/composerScratch';
import type { ComposerHost, ComposerHostModel } from '../sleepy/chat/composerHost';
import { Composer } from '../sleepy/chat/Composer';
import { QueuedRow } from '../sleepy/chat/QueuedMessages';
import { FALLBACK_MODEL_CONFIG } from '../../lib/agentComposer';
import { boardAttachConv, fieldAttachments, quickAttachmentPaths } from './boardAttachments';
import { chipFor, chipOrder, elementRefText, newlySelected, sendIds, slotOf, type ChipElement } from './boardComposerLogic';
import '../sleepy/chat/composer.css';
import '../sleepy/chat/cards.css';
import './BoardSuperField.css';

/** The marks hold this long after the work last read as going (a turn ending, a child starting). */
const WORK_HYSTERESIS_MS = 3000;
/** The gap kept between the field's top and Excalidraw's "Scroll back to content" button. */
const SCROLL_BACK_GAP_PX = 8;
/** After a send, the chips the composer takes off are not the owner unselecting their elements. */
const SENT_QUIET_MS = 600;

/** The empty board's start buttons: words and a mode put in the box (`n` changes per press). */
export interface FieldSeed { n: number; mode: FieldMode; text: string }

export interface FieldWork {
  box: [number, number, number, number];
}

/** What a quick edit asked, kept so "Ask Super" can send the same words and area. */
interface LastAsk { message: string; area: Region | null; sel: SelectionRef | null }

/** One message held while a run works: everything it needs is read when it was written (the
 *  selection in every mode: a quick edit's "Ask Super" sends the same selection tail). */
interface Held { id: number; text: string; mode: FieldMode; area: Region | null; sel: SelectionRef | null; scope: QuickScope | null; atts: Attachment[]; box: Region | null }

const storage = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

/** Shown in a queued row: each element block as its label, the words as written. */
const heldDisplay = (text: string): string => text.replace(/\[Board element [^\]]*?: [^"\]]*"([^"]*)"\]\s*/g, '[$1] ').trim();

export function BoardSuperField({ bus, board, selection, saveKind, flush, onWork, canvas, region, onClearRegion, canvasApi, onQuickBox, onChipMarks, seed }: {
  bus: EventTarget;
  /** The canvas's measured box (the page measures it once for its controls and this field). */
  canvas: CanvasBox | null;
  board: string;
  /** The canvas's live selection (null: nothing selected). */
  selection: SelectionRef | null;
  saveKind: SaveKind;
  flush: () => void;
  /** The area to outline while this field's message is being worked on (null: none). */
  onWork: (work: FieldWork | null) => void;
  /** The empty region the owner dragged out (null: none). */
  region: Region | null;
  onClearRegion: () => void;
  /** The canvas's handle: the quick edit's scope, applying its result, selecting what it added. */
  canvasApi: () => WhiteboardCanvasApi | null;
  /** The box a quick edit is drawing in (it glows), or null. */
  onQuickBox: (box: Region | null) => void;
  /** The element chips in the box, for the canvas to frame and number in their colours. */
  onChipMarks: (marks: ChipMark[]) => void;
  /** Words and a mode the page puts in the box (the empty board's "Draw a flow", "Ask Super"). */
  seed?: FieldSeed | null;
}) {
  const { t } = useI18n();
  const presence = useSuperPresence(bus);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  /** `flight`: this track holds one in-flight count, released once when it ends. */
  const [track, setTrack] = useState<(WorkTrack & { box: FieldWork['box'] | null; flight: boolean }) | null>(null);
  const [working, setWorking] = useState(false);
  const saveRef = useRef(saveKind);
  saveRef.current = saveKind;
  const presenceRef = useRef(presence);
  presenceRef.current = presence;
  const onWorkRef = useRef(onWork);
  onWorkRef.current = onWork;
  const onQuickBoxRef = useRef(onQuickBox);
  onQuickBoxRef.current = onQuickBox;
  const onChipMarksRef = useRef(onChipMarks);
  onChipMarksRef.current = onChipMarks;
  const conv = boardAttachConv(board);

  // ── the Chat composer's host: a draft of its own, every send through `deliver` ──
  const draftRef = useRef('');
  const epochRef = useRef(0);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const focusRef = useRef<HTMLElement | null>(null);
  const deliverRef = useRef<(message: string) => boolean>(() => false);
  const giveBackRef = useRef<(text: string) => void>(() => undefined);
  const stopRef = useRef<() => void>(() => undefined);
  /** The chips' order follows the draft: re-read whenever the composer hands its text back. */
  const reorderRef = useRef<() => void>(() => undefined);
  /** Replace the draft wholesale: the composer adopts it (and reads its chips back). */
  const setDraftExternal = useCallback((text: string) => {
    draftRef.current = text;
    epochRef.current += 1;
    rerender();
  }, []);
  const host = useMemo<ComposerHost>(() => ({
    claudeId: '',
    scratchId: conv,
    getModel: (): ComposerHostModel => ({ draft: draftRef.current, draftEpoch: epochRef.current, history: [], items: [], context: null }),
    syncDraft: (text) => { draftRef.current = text; reorderRef.current(); },
    setFocusTarget: (el) => { focusRef.current = el; },
    send: (text) => deliverRef.current(text),
    steer: () => false,
    // The box's own queue: a refusal gives the words back (the composer has already let go).
    enqueue: (text) => { if (!deliverRef.current(text)) giveBackRef.current(text); },
    interrupt: () => stopRef.current(),
  }), [conv]);
  // A new board starts an empty box (its chips are under its own conversation id).
  useEffect(() => { draftRef.current = ''; epochRef.current += 1; rerender(); }, [conv]);

  // ── the mode and the quick edit ──
  const quick = useQuickEdit(board);
  const superOn = !!presence?.on;
  // The model the quick edit runs on: one pick for this Mac, every board (Sonnet until changed).
  const [qModel, setQModel] = useState<QuickModel>(() => readQuickModel(storage()));
  const pickModel = (tool: QuickTool, model: string) => { const next = { tool, model }; setQModel(next); writeQuickModel(storage(), next); };
  // The mode needs ANY ready tool; a Claude pick with Claude signed out is refused at send with
  // "pick another model" (review r1), never by hiding the way to pick one.
  const agentTools = useAgentTools().data;
  const quickOk = quickReady(quick.status?.ok !== false, agentTools);
  const [picked, setPicked] = useState<FieldMode>(() => readFieldMode(storage()));
  const mode = effectiveMode(picked, superOn, quickOk);
  const pick = (m: FieldMode) => { setPicked(m); writeFieldMode(storage(), m); };
  useEffect(() => {
    if (!seed) return;
    pick(seed.mode);
    setDraftExternal(seed.text);
    requestAnimationFrame(() => focusRef.current?.focus());
  }, [seed?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Jobs this field started that have not ended (one runs, one may wait on the server). */
  const [runs, setRuns] = useState<{ job: string; startedAt: number }[]>([]);
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const [line, setLine] = useState<QuickLine | null>(null);
  const [lastAsk, setLastAsk] = useState<LastAsk | null>(null);
  const [held, setHeld] = useState<Held[]>([]);
  const heldSeq = useRef(0);
  /** Messages between `run` and their end (a quick edit's job landing, the Super's work track
   *  ending), counted synchronously: the drain and a second Enter read it in the same commit,
   *  before any state flips, so held messages go strictly one at a time. */
  const inFlightRef = useRef(0);
  const [freed, setFreed] = useState(0);
  const release = () => { inFlightRef.current = Math.max(0, inFlightRef.current - 1); setFreed((n) => n + 1); };
  /** Between Enter and the work starting (the save, the server taking it): shown as busy. */
  const [starting, setStarting] = useState(0);
  const followers = useRef<{ stopped: boolean }[]>([]);
  useEffect(() => () => { followers.current.forEach((f) => { f.stopped = true; }); onQuickBoxRef.current(null); onChipMarksRef.current([]); }, []);
  // The running box goes when the last run ends (not at mount: nothing ran yet).
  const hadRuns = useRef(false);
  useEffect(() => {
    if (runs.length > 0) { hadRuns.current = true; return; }
    if (hadRuns.current) { hadRuns.current = false; onQuickBoxRef.current(null); }
  }, [runs.length]);
  // "Undo" survives a reload: the board's latest edit not yet undone.
  useEffect(() => {
    let live = true;
    void quick.last().then((edit) => {
      if (live && edit) setLine((cur) => cur ?? { kind: 'done', reply: edit.reply, editId: edit.id, skipped: 0, dropped: 0 });
    });
    return () => { live = false; };
  }, [board]); // eslint-disable-line react-hooks/exhaustive-deps

  // Where the box sits: one rule for every canvas width, with the dock window open or not.
  const layout = fieldLayout(canvas, !!presence?.dockOpen);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // Excalidraw's "Scroll back to content" button sits bottom-centre too: lifted above the box.
  useEffect(() => {
    const wrap = wrapRef.current;
    const hostEl = wrap?.parentElement;
    if (!wrap || !hostEl) return undefined;
    const read = () => {
      const clear = layout.covered ? 0 : hostEl.getBoundingClientRect().bottom - wrap.getBoundingClientRect().top + SCROLL_BACK_GAP_PX;
      if (clear > 0) hostEl.style.setProperty('--bsf-clear', `${Math.round(clear)}px`);
      else hostEl.style.removeProperty('--bsf-clear');
    };
    read();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    ro?.observe(wrap);
    ro?.observe(hostEl);
    return () => { ro?.disconnect(); hostEl.style.removeProperty('--bsf-clear'); };
  }, [layout.covered, layout.bottom, layout.width]);

  // The corner pill steps aside while the box is on screen.
  useEffect(() => {
    publishFieldMounted(bus, true);
    return () => publishFieldMounted(bus, false);
  }, [bus]);

  // "Working": re-read every second, held a moment past the last going read (plan Decision 8).
  useEffect(() => {
    if (!track) { setWorking(false); onWorkRef.current(null); return undefined; }
    let lastGoing = Date.now();
    let reported: boolean | null = null;
    const tick = () => {
      const now = Date.now();
      if (workGoing(track, presenceRef.current, now)) lastGoing = now;
      const shown = now - lastGoing < WORK_HYSTERESIS_MS;
      setWorking(shown);
      if (reported !== shown) { reported = shown; onWorkRef.current(shown ? { box: track.box ?? [0, 0, 0, 0] } : null); }
      if (!shown) { setTrack(null); if (track.flight) { track.flight = false; release(); } }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [track]);
  useEffect(() => () => onWorkRef.current(null), []);

  const refusal = (reason: SuperPageRefusal) => t(`whiteboard.field.${reason}`);
  /** A send refused after the box let go: the words come back, never lost. Deferred, so the
   *  composer's own clear after a send lands first; words the owner typed meanwhile stay, the
   *  returned ones after them. */
  const restore = (text: string) => {
    window.setTimeout(() => {
      const cur = draftRef.current;
      setDraftExternal(cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n${text}` : text);
    }, 0);
  };
  giveBackRef.current = restore;

  // ── element chips: every element selected drops a chip, and the chip STAYS when the canvas
  //    selection moves on (owner 26 Nov video: "ikinci görseli seçtim birinci gitti"). Clicking a
  //    second picture replaces Excalidraw's selection, but the first chip is words he already wrote
  //    about: only its ✕ or Backspace in the text takes it off. ──
  const prevSel = useRef<string[]>([]);
  const quietUntil = useRef(0);
  useEffect(() => { prevSel.current = []; }, [conv]);
  useEffect(() => {
    const next = selection?.ids ?? [];
    const added = newlySelected(prevSel.current, next);
    prevSel.current = next;
    if (!added.length) return;
    const els = (canvasApi()?.getElements() ?? []) as unknown as readonly ChipElement[];
    for (const id of added) {
      const chip = chipFor(id, els);
      if (chip) insertRef(conv, { id: nextAttachmentId(), kind: 'about', name: chip.label, text: elementRefText(board, chip) });
    }
  }, [selection, conv, board]); // eslint-disable-line react-hooks/exhaustive-deps

  // The chips in the box, in order: the canvas marks each element in its chip's colour; a chip
  // the owner took off (its ✕, or deleted in the text) unselects its element.
  const [chipIds, setChipIds] = useState<string[]>([]);
  useEffect(() => {
    const read = () => chipOrder(draftRef.current, readScratch(conv).attachments, board).map((x) => x.id);
    let last = read();
    setChipIds(last);
    reorderRef.current = () => { const now = read(); setChipIds((cur) => (cur.join() === now.join() ? cur : now)); };
    return subscribeScratch(conv, () => {
      const now = read();
      const gone = last.filter((id) => !now.includes(id));
      last = now;
      setChipIds((cur) => (cur.join() === now.join() ? cur : now));
      if (!gone.length || Date.now() < quietUntil.current) return;
      const sel = prevSel.current.filter((id) => !gone.includes(id));
      if (sel.length === prevSel.current.length) return;
      prevSel.current = sel;
      canvasApi()?.selectIds(sel);
    });
  }, [conv, board]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    onChipMarksRef.current(chipIds.map((id, k) => ({ id, slot: slotOf(k), n: k + 1 })));
  }, [chipIds]);

  // ── the two deliveries ──
  /** The Super: the board reaches the disk first (the Super edits the file), then one send. */
  const startSuper = async (h: Held): Promise<boolean> => {
    const saved = await settleSave(() => saveRef.current, flush);
    if (saved === 'deleted') { setNote({ text: t('whiteboard.field.deleted'), bad: true }); restore(h.text); return false; }
    // The selection read at Enter rides as its structured tail (every id and its box).
    const text = composeFieldMessage(h.text, board, h.sel, h.area);
    if (!text) return false;
    const res = sendFromPage(bus, text);
    if (!res.accepted) { setNote({ text: refusal(res.reason), bad: true }); restore(h.text); return false; }
    if (saved === 'unsaved') setNote({ text: t('whiteboard.field.unsaved'), bad: false });
    const next = { ...startTrack(msgRef(text), presenceRef.current, Date.now()), box: h.box, flight: true };
    // A "Send now" over a live track replaces it: the old track's flight ends here, once.
    setTrack((cur) => { if (cur?.flight) { cur.flight = false; release(); } return next; });
    return true;
  };

  /** The quick edit: save first (the identities it sends must be on disk), start, follow, apply. */
  const startQuick = async (h: Held, onStarted: () => void) => {
    const saved = await settleSave(() => saveRef.current, flush);
    if (saved === 'deleted') { setNote({ text: t('whiteboard.field.deleted'), bad: true }); restore(h.text); return; }
    if (h.scope && h.scope.ids.length > QUICK_SCOPE_MAX) { setNote({ text: t('whiteboard.quick.tooBig'), bad: true }); restore(h.text); return; }
    const r = await quick.start({ text: h.text, scope: h.scope, area: areaOf(h.area), attachments: quickAttachmentPaths(h.atts), tool: qModel.tool, model: qModel.model });
    if (!r.ok) {
      // Refused in band: nothing started, the words come back to the box.
      setNote({ text: t(startRefusalKey(r.status, r.code)), bad: true });
      if (r.code === 'no_claude') void quick.refreshStatus();
      restore(h.text);
      return;
    }
    const job = r.job;
    setLastAsk({ message: h.text, area: h.area, sel: h.sel });
    setLine(null);
    setRuns((cur) => [...cur, { job, startedAt: Date.now() }]);
    onStarted();
    onQuickBoxRef.current(h.box);
    const before = canvasApi()?.sceneIds() ?? new Set<string>();
    const signal = { stopped: false };
    followers.current.push(signal);
    const view = await quick.follow(job, () => {}, signal);
    followers.current = followers.current.filter((f) => f !== signal);
    if (signal.stopped) return;
    setRuns((cur) => cur.filter((x) => x.job !== job));
    if (!view) { setLine({ kind: 'failed', text: t('whiteboard.quick.failed') }); return; }
    landJob(view, before);
  };

  /** A finished job lands at once: its elements into the scene, what it added selected, the
   *  region cleared when the edit wrote something. */
  const landJob = (view: QuickJobView, before: Set<string>) => {
    const api = canvasApi();
    const written = view.elements ?? [];
    if (view.state === 'done' && written.length > 0 && api) {
      api.applyRemoteElements(written);
      const added = addedIds(written, before);
      if (added.length) api.selectIds(added);
      onClearRegion();
    }
    setLine(lineOfJob(view, t));
  };

  /** Start one message. A quick edit's flight ends when its job lands (or is refused); the
   *  Super's when its work track ends (or the send is refused). */
  const run = (h: Held) => {
    setNote(null);
    inFlightRef.current += 1;
    setStarting((n) => n + 1);
    if (h.mode === 'super') {
      void startSuper(h)
        .then((sent) => { if (!sent) release(); }, () => release())
        .finally(() => setStarting((n) => n - 1));
      return;
    }
    let started = false;
    void startQuick(h, () => { if (!started) { started = true; setStarting((n) => n - 1); } })
      .finally(() => { if (!started) setStarting((n) => n - 1); release(); });
  };

  const busy = runs.length > 0 || working || starting > 0;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  // What the box sends: read now (the selection, the area, the files), run now or held.
  deliverRef.current = (message: string): boolean => {
    const usable = mode === 'quick' ? quickOk : superOn;
    if (!usable) { setNote({ text: t(mode === 'quick' ? 'whiteboard.quick.noClaude' : 'whiteboard.quick.superOff'), bad: true }); return false; }
    // What the send is about: every chipped element (a chip outlives the selection) and the live
    // selection, one list for the quick edit's scope and the Super's selection tail and box.
    const staged = readScratch(conv).attachments;
    const api = canvasApi();
    const ids = sendIds(staged, board, selection?.ids ?? []);
    const sel = ids.length && api ? selectionRef(api.getElements() as unknown as readonly DropElement[], ids) : selection;
    const area = region;
    const box: Region | null = area ?? (sel && (mode === 'quick' || selectionSendable(sel)) ? sel.box : null);
    const h: Held = {
      id: ++heldSeq.current, text: message, mode, area, box, sel,
      scope: mode === 'quick' ? api?.quickScope(ids) ?? null : null,
      atts: fieldAttachments(staged),
    };
    quietUntil.current = Date.now() + SENT_QUIET_MS;
    if (mode === 'super' && !composeFieldMessage(message, board, h.sel, area)) return false;
    if (busyRef.current || inFlightRef.current > 0) { setHeld((cur) => [...cur, h]); return true; }
    run(h);
    return true;
  };
  // Held messages go one at a time, each when nothing is in flight (read synchronously: the
  // effect can fire again in the same commit, before `busy` flips).
  useEffect(() => {
    if (busy || inFlightRef.current > 0 || held.length === 0) return;
    const [next, ...rest] = held;
    setHeld(rest);
    run(next);
  }, [busy, held, freed]); // eslint-disable-line react-hooks/exhaustive-deps

  const stopAll = useCallback(() => {
    for (const r of runsRef.current) void quick.stop(r.job);
  }, [quick]);
  // Stop: the quick edit's runs stop here; the Super's work is stopped in its own chat.
  stopRef.current = () => { if (runsRef.current.length) stopAll(); else openSuperFromPage(bus); };

  const undo = useCallback(async (editId: string) => {
    const r = await quick.undo(editId);
    if (!r.ok) { setNote({ text: t(undoRefusalKey(r.code)), bad: true }); return; }
    if (r.elements.length) canvasApi()?.applyRemoteElements(r.elements);
    setLine({ kind: 'undone', skipped: r.skipped.length });
  }, [quick, canvasApi, t]);

  const askSuper = (ask: LastAsk) => {
    setLine(null);
    const h: Held = { id: ++heldSeq.current, text: ask.message, mode: 'super', area: ask.area, sel: ask.sel, scope: null, atts: [], box: ask.area ?? (ask.sel && selectionSendable(ask.sel) ? ask.sel.box : null) };
    if (inFlightRef.current > 0) setHeld((cur) => [...cur, h]);
    else run(h);
  };

  const offReason = !quickOk && !superOn ? t('whiteboard.quick.noClaude') : null;

  const lead = <ModePick mode={mode} quickOk={quickOk} superOn={superOn} onPick={pick} t={t} />;
  const modelSlot = mode === 'quick' ? (
    <ModelChip
      value={{ tool: qModel.tool, model: qModel.model, effort: '' }}
      fallback={qModel.model ? undefined : { model: '', effort: '', text: t('whiteboard.quick.toolDefault') }}
      target={{ efforts: [] }}
      onPick={(tool, model) => pickModel(tool, model)}
      onEffort={() => undefined}
      withAntigravity
      className="bsf-model"
      label={t('whiteboard.quick.model')}
      testId="board-quick-model"
    />
  ) : null;

  return (
    <div
      ref={wrapRef}
      className="bsf-wrap chat-pane"
      data-testid="board-composer"
      data-narrow={layout.narrow ? 'true' : undefined}
      data-covered={layout.covered ? 'true' : undefined}
      data-mode={mode}
      style={{ left: layout.left, bottom: layout.bottom, width: layout.width }}
      // Keys typed in the box are the box's: Excalidraw's shortcuts never see them.
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      // A file dropped on the box is attached to the request, never placed on the canvas.
      onDrop={(e) => e.stopPropagation()}
      onPaste={(e) => e.stopPropagation()}
    >
      {held.length > 0 && (
        <div className="chat-queue bsf-queue" data-testid="board-queue">
          <div className="chat-queue-head">
            <span className="chat-queue-glyph" aria-hidden>◷</span>
            <span className="chat-queue-title">
              {held.length === 1 ? t('whiteboard.queue.heldOne') : t('whiteboard.queue.held').replace('{n}', String(held.length))}
              <span className="chat-queue-when"> · {t('whiteboard.queue.when')}</span>
            </span>
            <button type="button" className="chat-queue-btn" onClick={() => setHeld([])}>{t('whiteboard.queue.clear')}</button>
          </div>
          <ul className="chat-queue-rows">
            {held.map((h, i) => (
              <QueuedRow
                key={h.id}
                index={i}
                text={h.text}
                display={heldDisplay(h.text)}
                superSid={null}
                sendNowTitle={null}
                onSendNow={() => { setHeld((cur) => cur.filter((x) => x.id !== h.id)); run(h); }}
                onSave={(next) => setHeld((cur) => (next.trim() ? cur.map((x) => (x.id === h.id ? { ...x, text: next } : x)) : cur.filter((x) => x.id !== h.id)))}
                onRemove={() => setHeld((cur) => cur.filter((x) => x.id !== h.id))}
              />
            ))}
          </ul>
        </div>
      )}
      {!busy && (line || note || offReason) && (
        <div className="bsf-strip" data-testid="board-composer-strip">
          {line && (
            <QuickLineView
              line={line}
              t={t}
              superOn={superOn}
              onUndo={(id) => void undo(id)}
              onAskSuper={lastAsk ? () => askSuper(lastAsk) : null}
            />
          )}
          {offReason && <p className="bsf-note bsf-note--bad" role="status" data-testid="board-quick-off">{offReason}</p>}
          {note && <p className={note.bad ? 'bsf-note bsf-note--bad' : 'bsf-note'} role={note.bad ? 'alert' : 'status'}>{note.text}</p>}
        </div>
      )}
      {busy && note && (
        <div className="bsf-strip"><p className={note.bad ? 'bsf-note bsf-note--bad' : 'bsf-note'} role={note.bad ? 'alert' : 'status'}>{note.text}</p></div>
      )}
      <div className="bsf-box">
        <Composer
          session={host}
          model=""
          effort=""
          modelConfig={FALLBACK_MODEL_CONFIG}
          onModelChange={() => {}}
          onEffortChange={() => {}}
          showModel={false}
          busy={busy}
          connected
          leadSlot={lead}
          quietRefs
          modelSlot={modelSlot}
          idlePlaceholder={mode === 'quick' ? t('whiteboard.quick.placeholder') : t('whiteboard.field.placeholder')}
          quote={null}
          onClearQuote={() => {}}
          // No `@` here: the board's box talks to the board, not to other projects.
          mentions={[]}
          onSignIn={() => {}}
        />
      </div>
    </div>
  );
}

/** The leading trigger, in the Chat's mode-trigger dress: Quick or Super, with a small menu. */
function ModePick({ mode, quickOk, superOn, onPick, t }: {
  mode: FieldMode; quickOk: boolean; superOn: boolean; onPick: (m: FieldMode) => void; t: (key: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    const off = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', off, true); window.removeEventListener('keydown', esc); };
  }, [open]);
  const item = (m: FieldMode, label: string, hint: string, ok: boolean, off: string) => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={mode === m}
      className="bsf-modemenu-item"
      disabled={!ok}
      title={ok ? undefined : off}
      data-testid={`board-mode-${m}`}
      onClick={() => { onPick(m); setOpen(false); }}
    >
      <span className="bsf-modemenu-label">{m === 'quick' ? <BoltGlyph /> : <GemGlyph />}{label}</span>
      <span className="bsf-modemenu-hint">{ok ? hint : off}</span>
    </button>
  );
  return (
    <span className="bsf-modepick" ref={ref} data-testid="board-field-modes">
      <button
        type="button"
        className="chat-cmp-modeltrigger chat-cmp-modetrigger bsf-modetrigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('whiteboard.quick.modes')}
        data-testid="board-mode-trigger"
        onClick={() => setOpen((o) => !o)}
      >
        {mode === 'quick' ? t('whiteboard.quick.modeQuickShort') : t('whiteboard.quick.modeSuperShort')}
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m4 6 4 4 4-4" /></svg>
      </button>
      {open && (
        <span className="bsf-modemenu" role="menu">
          {item('quick', t('whiteboard.quick.modeQuick'), t('whiteboard.quick.modeQuickHint'), quickOk, t('whiteboard.quick.noClaude'))}
          {item('super', t('whiteboard.quick.modeSuper'), t('whiteboard.quick.modeSuperHint'), superOn, t('whiteboard.quick.superOff'))}
        </span>
      )}
    </span>
  );
}

/** The quick edit's last line: what it did and Geri al, or why it wrote nothing and Super'e sor. */
function QuickLineView({ line, t, superOn, onUndo, onAskSuper }: {
  line: QuickLine;
  t: (key: string) => string;
  superOn: boolean;
  onUndo: (editId: string) => void;
  onAskSuper: (() => void) | null;
}) {
  const skippedText = (n: number) => (n === 1 ? t('whiteboard.quick.skippedOne') : t('whiteboard.quick.skipped').replace('{n}', String(n)));
  const ask = onAskSuper && (
    <button
      type="button"
      className="bsf-btn bsf-btn--accent"
      disabled={!superOn}
      title={superOn ? undefined : t('whiteboard.quick.superOff')}
      onClick={onAskSuper}
      data-testid="board-quick-ask-super"
    >
      {t('whiteboard.quick.askSuper')}
    </button>
  );
  if (line.kind === 'done') {
    return (
      <div className="bsf-line" role="status" data-testid="board-quick-done">
        <span className="bsf-line-ok" aria-hidden>✓</span>
        <span className="bsf-line-text">
          {line.reply}
          {line.skipped > 0 && <>{' '}{skippedText(line.skipped)}</>}
          {line.dropped > 0 && <>{' '}{t('whiteboard.quick.dropped').replace('{n}', String(line.dropped))}</>}
        </span>
        {line.editId && <button type="button" className="bsf-btn" onClick={() => onUndo(line.editId as string)} data-testid="board-quick-undo">{t('whiteboard.quick.undo')}</button>}
      </div>
    );
  }
  if (line.kind === 'notBoard' || line.kind === 'outOfScope' || line.kind === 'nothing') {
    const id = line.kind === 'notBoard' ? 'board-quick-notboard' : line.kind === 'outOfScope' ? 'board-quick-outofscope' : 'board-quick-nothing';
    return (
      <div className="bsf-line" role="status" data-testid={id}>
        <span className="bsf-line-text">{line.reply}</span>
        {ask}
      </div>
    );
  }
  if (line.kind === 'undone') {
    return (
      <div className="bsf-line" role="status" data-testid="board-quick-undone">
        <span className="bsf-line-ok" aria-hidden>✓</span>
        <span className="bsf-line-text">
          {t('whiteboard.quick.undone')}
          {line.skipped > 0 && <>{' '}{skippedText(line.skipped)}</>}
        </span>
      </div>
    );
  }
  if (line.kind === 'stopped') {
    return <div className="bsf-line" role="status" data-testid="board-quick-stopped"><span className="bsf-line-text">{t('whiteboard.quick.stopped')}</span></div>;
  }
  if (line.kind === 'failed') {
    return (
      <div className="bsf-line bsf-line--bad" role="alert" data-testid="board-quick-failed">
        <span className="bsf-line-text">{line.text}</span>
        {ask}
      </div>
    );
  }
  return null;
}

function BoltGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M9.2 1.5 3 9h4.3l-.9 5.5L13 7H8.6l.6-5.5Z" />
    </svg>
  );
}

function GemGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M8 1.5 13 6.5 8 14.5 3 6.5Z" />
    </svg>
  );
}
