/**
 * The board's composer (whiteboard Tur 3, owner 2026-11-24: "composer'ı bizim chat'lerde bulunan
 * composer'ı kullanmalısın, sadece override edip bir iki şeyi düzenle ... ben her element
 * seçtiğimde o chip düşmeli"). The Chat's own `<Composer>` floats at the bottom of a ready board,
 * overridden in two places: its leading trigger picks Quick or Super, and in Quick its model
 * trigger is the quick edit's own model pick. Every element selected on the canvas drops a chip
 * into the words (an About ref, coloured by its order); the canvas frames and numbers it in the
 * same colour.
 *
 * Two deliveries (task tahtada-ajanla-calisma): Quick opens a small chat card at the spot it was
 * sent (BoardChats.tsx), pinned there until its tick; Super hands the message to this project's
 * Super chat and opens the Super's own window. The box is never busy: the board's runner
 * (useBoardChatRunner.ts) holds the one-message slot, and a message written while one runs waits
 * in the box's own queue row.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { publishFieldBox, useSuperPresence } from '../../lib/superPageBridge';
import type { SelectionRef } from './agentDrop';
import { composeFieldMessage, fieldLayout, selectionSendable, type CanvasBox } from './superFieldLogic';
import {
  effectiveMode, quickReady, readFieldMode, readQuickModel, writeFieldMode,
  writeQuickModel, type FieldMode, type QuickModel, type QuickTool, type Region,
} from './quickEditLogic';
import { ModelChip } from '../settings/window/ModelChip';
import { useAgentTools } from '../../hooks/useAgentCapabilities';
import type { WhiteboardCanvasApi, ChipMark } from './WhiteboardCanvas';
import { insertRef, nextAttachmentId, readScratch, subscribeScratch } from '../sleepy/chat/composerScratch';
import type { ComposerHost, ComposerHostModel } from '../sleepy/chat/composerHost';
import { Composer } from '../sleepy/chat/Composer';
import { QueuedRow } from '../sleepy/chat/QueuedMessages';
import { FALLBACK_MODEL_CONFIG } from '../../lib/agentComposer';
import { boardAttachConv, fieldAttachments } from './boardAttachments';
import { chipFor, chipOrder, chippedIds, elementRefText, foldInnerText, groupRefText, newlySelected, slotOf, type ChipElement } from './boardComposerLogic';
import { askLabel, itemBlocked } from './boardChatsLogic';
import type { BoardChatRunner } from './useBoardChatRunner';
import '../sleepy/chat/composer.css';
import '../sleepy/chat/cards.css';
import './BoardSuperField.css';

export type { FieldWork } from './useBoardChatRunner';

/** The gap kept between the field's top and Excalidraw's "Scroll back to content" button. */
const SCROLL_BACK_GAP_PX = 8;
/** After a send, the chips the composer takes off are not the owner unselecting their elements. */
const SENT_QUIET_MS = 600;
/** A selection that holds still this long (pointer up) drops its chip. */
const SELECTION_SETTLE_MS = 220;

/** The empty board's start buttons: words and a mode put in the box (`n` changes per press). */
export interface FieldSeed { n: number; mode: FieldMode; text: string }

const storage = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

/** Shown in a queued row: each element block as its label, the words as written. */
const heldDisplay = askLabel;

export function BoardSuperField({ bus, board, selection, canvas, region, canvasApi, onChipMarks, seed, runner }: {
  bus: EventTarget;
  /** The canvas's measured box (the page measures it once for its controls and this field). */
  canvas: CanvasBox | null;
  board: string;
  /** The canvas's live selection (null: nothing selected). */
  selection: SelectionRef | null;
  /** The empty region the owner dragged out (null: none). */
  region: Region | null;
  /** The canvas's handle: the quick edit's scope, applying its result, selecting what it added. */
  canvasApi: () => WhiteboardCanvasApi | null;
  /** The element chips in the box, for the canvas to frame and number in their colours. */
  onChipMarks: (marks: ChipMark[]) => void;
  /** Words and a mode the page puts in the box (the empty board's "Draw a flow", "Ask Super"). */
  seed?: FieldSeed | null;
  /** The board's runner: its slot, queue, Super track and cards (C7). */
  runner: BoardChatRunner;
}) {
  const { t } = useI18n();
  const presence = useSuperPresence(bus);
  const note = runner.note;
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
    interrupt: () => undefined,
  }), [conv]);
  // A new board starts an empty box (its chips are under its own conversation id).
  useEffect(() => { draftRef.current = ''; epochRef.current += 1; rerender(); }, [conv]);

  // ── the mode and the quick edit ──
  const quick = runner.quick;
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

  // The corner pill keeps clear of the box: its painted box, published on every move (C2/C3).
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return undefined;
    const read = () => {
      const r = wrap.getBoundingClientRect();
      // Stepped aside (covered: display none) the box has no place: a zero rect read as "top 0"
      // made the board's cards think the whole canvas was under the box (390, Super window open).
      if (layout.covered || (r.width === 0 && r.height === 0)) { publishFieldBox(bus, null); return; }
      publishFieldBox(bus, { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top) });
    };
    read();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    ro?.observe(wrap);
    window.addEventListener('resize', read);
    return () => { ro?.disconnect(); window.removeEventListener('resize', read); };
  }, [bus, layout.left, layout.bottom, layout.width, layout.covered]);
  useEffect(() => () => publishFieldBox(bus, null), [bus]);
  useEffect(() => () => onChipMarksRef.current([]), []);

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
  // A box drag grows the selection step by step while the pointer is still down: the elements it
  // adds wait here until the selection holds still and the pointer is up, then drop as ONE chip
  // (owner 27 Nov: a big selection filled the box with a chip per shape). One element, one chip.
  const pendingAdded = useRef<string[]>([]);
  const settleTimer = useRef<number | null>(null);
  const pointerIsDown = useRef(false);
  const flushPending = useRef<() => void>(() => undefined);
  flushPending.current = () => {
    settleTimer.current = null;
    if (pointerIsDown.current) { settleTimer.current = window.setTimeout(() => flushPending.current(), SELECTION_SETTLE_MS); return; }
    const live = new Set(prevSel.current);
    const ids = pendingAdded.current.filter((id) => live.has(id));
    pendingAdded.current = [];
    if (!ids.length) return;
    const els = (canvasApi()?.getElements() ?? []) as unknown as readonly ChipElement[];
    // A drawn step is its shape plus the words lying inside it: one thing to look at.
    const shownIds = foldInnerText(ids, els);
    const chips = ids.map((id) => chipFor(id, els)).filter((c): c is NonNullable<typeof c> => !!c);
    if (chips.length >= 2) {
      // Every id rides the block (a free text inside a shape stays in the send's scope); a lone
      // drawn step is named by its words, several by their count.
      const lone = shownIds.length === 1 ? chips.find((c) => c.id === shownIds[0]) : undefined;
      const name = lone ? lone.label : t('whiteboard.field.groupChip').replace('{n}', String(shownIds.length));
      insertRef(conv, { id: nextAttachmentId(), kind: 'about', name, text: groupRefText(board, chips, name) });
    } else if (chips.length === 1) {
      insertRef(conv, { id: nextAttachmentId(), kind: 'about', name: chips[0].label, text: elementRefText(board, chips[0]) });
    }
  };
  useEffect(() => {
    prevSel.current = [];
    pendingAdded.current = [];
    const down = () => { pointerIsDown.current = true; };
    const up = () => { pointerIsDown.current = false; };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
      settleTimer.current = null;
    };
  }, [conv]);
  useEffect(() => {
    // The whole selection, never the wire's capped list: a box drag of 40 shapes is 40 here.
    const next = canvasApi()?.selectedUnits() ?? selection?.ids ?? [];
    const added = newlySelected(prevSel.current, next);
    prevSel.current = next;
    if (!added.length) return;
    for (const id of added) if (!pendingAdded.current.includes(id)) pendingAdded.current.push(id);
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => flushPending.current(), SELECTION_SETTLE_MS);
  }, [selection, conv, board]); // eslint-disable-line react-hooks/exhaustive-deps

  // The chips in the box, in order: the canvas marks each element in its chip's colour; a chip
  // the owner took off (its ✕, or deleted in the text) unselects its element.
  // Each chip as its elements joined with `+` (a group chip names several): one mark per chip.
  const [chipIds, setChipIds] = useState<string[]>([]);
  useEffect(() => {
    const read = () => chipOrder(draftRef.current, readScratch(conv).attachments, board).map((x) => x.ids.join('+'));
    const flat = (l: string[]) => l.flatMap((k) => k.split('+'));
    let last = read();
    setChipIds(last);
    reorderRef.current = () => { const now = read(); setChipIds((cur) => (cur.join() === now.join() ? cur : now)); };
    return subscribeScratch(conv, () => {
      const now = read();
      const gone = flat(last).filter((id) => !flat(now).includes(id));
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
    onChipMarksRef.current(chipIds.map((key, k) => { const ids = key.split('+'); return { id: ids[0], slot: slotOf(k), n: k + 1, ...(ids.length > 1 ? { ids } : {}) }; }));
  }, [chipIds]);

    // ── the deliveries: the board's runner (useBoardChatRunner) holds the slot, the queue, the
  //    Super's track and the cards' turns; this box builds the message and hands it over ──
  // What the box sends: read now (the selection, the area, the files), run now or held.
  deliverRef.current = (message: string): boolean => {
    const usable = mode === 'quick' ? quickOk : superOn;
    if (!usable) { runner.setNote({ text: t(mode === 'quick' ? 'whiteboard.quick.noClaude' : 'whiteboard.quick.superOff'), bad: true }); return false; }
    // What the send is about: every chipped element (a chip outlives the selection) and the full
    // live selection, built in one place by the canvas (`sendTargets`).
    const staged = readScratch(conv).attachments;
    const targets = canvasApi()?.sendTargets(chippedIds(staged, board)) ?? null;
    const sel = targets ? targets.sel : selection;
    const area = region;
    const box: Region | null = area ?? (sel && (mode === 'quick' || selectionSendable(sel)) ? sel.box : null);
    quietUntil.current = Date.now() + SENT_QUIET_MS;
    if (mode === 'super' && !composeFieldMessage(message, board, sel, area)) return false;
    return runner.submit({
      text: message, mode, area, box, sel,
      scope: mode === 'quick' ? targets?.scope ?? null : null,
      atts: fieldAttachments(staged),
      model: qModel,
    });
  };
  // A refusal after the box let go gives the words back here.
  useEffect(() => { runner.registerGiveBack(restore); }); // eslint-disable-line react-hooks/exhaustive-deps

  const held = runner.held;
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
            <button type="button" className="chat-queue-btn" onClick={runner.clearHeld}>{t('whiteboard.queue.clear')}</button>
          </div>
          <ul className="chat-queue-rows">
            {held.map((h, i) => {
              const blocked = itemBlocked(h, runner.cards) === 'running';
              return (
                <QueuedRow
                  key={h.id}
                  index={i}
                  text={h.text}
                  display={heldDisplay(h.text)}
                  superSid={null}
                  sendNowTitle={blocked ? t('whiteboard.chat.stillRunning') : null}
                  onSendNow={() => runner.sendNow(h.id)}
                  onSave={(next) => runner.editHeld(h.id, next)}
                  onRemove={() => runner.removeHeld(h.id)}
                />
              );
            })}
          </ul>
        </div>
      )}
      {(note || offReason) && (
        <div className="bsf-strip" data-testid="board-composer-strip">
          {offReason && <p className="bsf-note bsf-note--bad" role="status" data-testid="board-quick-off">{offReason}</p>}
          {note && <p className={note.bad ? 'bsf-note bsf-note--bad' : 'bsf-note'} role={note.bad ? 'alert' : 'status'}>{note.text}</p>}
        </div>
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
          busy={false}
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
