/**
 * The board's composer (whiteboard Tur 3, owner 2026-11-24: "composer'ı bizim chat'lerde bulunan
 * composer'ı kullanmalısın, sadece override edip bir iki şeyi düzenle ... ben her element
 * seçtiğimde o chip düşmeli"). The Chat's own `<Composer>` floats at the bottom of a ready board,
 * overridden in two places: its leading trigger picks Quick or Super, and in Quick its model
 * trigger is the quick edit's own model pick. What the owner picks on the canvas drops a chip into
 * the words (an About ref, coloured by its order); the canvas draws no mark of its own for it.
 *
 * Two deliveries (task tahtada-ajanla-calisma): Quick opens a small chat card at the spot it was
 * sent (BoardChats.tsx), pinned there until its tick; Super hands the message to this project's
 * Super chat and opens the Super's own window. The box is never busy: the board's runner
 * (useBoardChatRunner.ts) holds the one-message slot, and a message written while one runs waits
 * in the box's own queue row.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useI18n } from '../../context/I18nContext';
import { publishFieldBox, useSuperPresence } from '../../lib/superPageBridge';
import { selectionUnitIds, type DropElement, type SelectionRef } from './agentDrop';
import { composeFieldMessage, fieldLayout, PILL_BESIDE_PX, selectionSendable, type CanvasBox } from './superFieldLogic';
import {
  effectiveMode, quickReady, readFieldMember, readFieldMode, readQuickModel, writeFieldMember, writeFieldMode,
  writeQuickModel, type FieldMode, type QuickModel, type QuickTool, type Region,
} from './quickEditLogic';
import { memberPickState, memberRows, type MemberRow } from './boardMembers';
import { useAgents } from '../../hooks/useAgents';
import { AgentAvatar } from '../agents/AgentAvatar';
import { requestOpenAgents } from '../../lib/openAgents';
import type { AgentFace } from '../../../../src/lib/agents/figure.js';
import { ModelChip } from '../settings/window/ModelChip';
import { useAgentTools } from '../../hooks/useAgentCapabilities';
import type { WhiteboardCanvasApi } from './WhiteboardCanvas';
import { dropRefs, insertRef, nextAttachmentId, readScratch, restoreRefs, subscribeScratch, type Attachment } from '../sleepy/chat/composerScratch';
import { parseRefTokens, refToken, refTokenId } from '../sleepy/chat/composerRefs';
import type { ComposerHost, ComposerHostModel } from '../sleepy/chat/composerHost';
import { Composer } from '../sleepy/chat/Composer';
import { QueuedRow } from '../sleepy/chat/QueuedMessages';
import { FALLBACK_MODEL_CONFIG } from '../../lib/agentComposer';
import { boardAttachConv, fieldAttachments } from './boardAttachments';
import { PICK_TOOLS, chipFor, chipOrder, chippedIds, elementIdOf, elementIdsOf, elementRefText, foldInnerText, groupRefText, newlySelected, resolvePick, swapToken, travelled, uncommentedLastChip, type ChipElement, type PickKind } from './boardComposerLogic';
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

export function BoardSuperField({ bus, board, selection, sceneTick = 0, canvas, region, canvasApi, seed, runner, chatConv, ownWindow = false, besideColumn = false }: {
  bus: EventTarget;
  /** The board runs in its own window (PresentWindow): members are reached from the main window only. */
  ownWindow?: boolean;
  /** The comments column is open on the canvas's right (direction A): the Super pill sits beside
   *  the field in the bottom row, so the field leaves it room. */
  besideColumn?: boolean;
  /** The canvas's measured box (the page measures it once for its controls and this field). */
  canvas: CanvasBox | null;
  board: string;
  /** The canvas's live selection (null: nothing selected). */
  selection: SelectionRef | null;
  /** Moves on every scene change: a chip of a deleted shape leaves the box. */
  sceneTick?: number;
  /** The empty region the owner dragged out (null: none). */
  region: Region | null;
  /** The canvas's handle: the quick edit's scope, applying its result, selecting what it added. */
  canvasApi: () => WhiteboardCanvasApi | null;
  /** Words and a mode the page puts in the box (the empty board's "Draw a flow", "Ask Super"). */
  seed?: FieldSeed | null;
  /** The board's runner: its slot, queue, Super track and cards (C7). */
  runner: BoardChatRunner;
  /** Set in a chat's right panel (task tahta-sag-panel): no box is drawn, the chat's own composer
   *  sits beside the board, and a pick drops its chip in that composer (its scratch id; null: no
   *  chat to drop it in). Left out on the Whiteboard page. */
  chatConv?: string | null;
}) {
  const { t } = useI18n();
  const presence = useSuperPresence(bus);
  const note = runner.note;
  const inChat = chatConv !== undefined;
  const conv = inChat ? chatConv ?? '' : boardAttachConv(board);

  // ── the Chat composer's host: a draft of its own, every send through `deliver` ──
  const draftRef = useRef('');
  const epochRef = useRef(0);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const focusRef = useRef<HTMLElement | null>(null);
  const deliverRef = useRef<(message: string) => boolean>(() => false);
  const giveBackRef = useRef<(text: string) => void>(() => undefined);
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
    syncDraft: (text) => { draftRef.current = text; },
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
  // The AI Team members (plan tahta-uye-sohbet M4): offered where this window answers member
  // sends (`membersOn`); the roster unanswered reads as loading and keeps the pick (Decision 11).
  const membersOn = !!presence?.membersOn;
  const roster = useAgents().data;
  const rows = useMemo(() => (roster ? memberRows(roster) : undefined), [roster]);
  const [pickedMember, setPickedMember] = useState<string | null>(() => readFieldMember(storage()));
  const memberRow = pickedMember ? rows?.find((r) => r.slug === pickedMember) ?? null : null;
  const mode = effectiveMode(picked, superOn, quickOk, picked === 'member' ? { on: membersOn, state: memberPickState(rows, pickedMember) } : null);
  const memberName = memberRow?.title || pickedMember || '';
  const pick = (m: FieldMode) => { setPicked(m); writeFieldMode(storage(), m); };
  const pickMember = (slug: string) => {
    setPickedMember(slug);
    writeFieldMember(storage(), slug);
    pick('member');
  };
  useEffect(() => {
    if (!seed) return;
    pick(seed.mode);
    setDraftExternal(seed.text);
    requestAnimationFrame(() => focusRef.current?.focus());
  }, [seed?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  // Where the box sits: one rule for every canvas width, with the dock window open or not.
  const layout = fieldLayout(canvas, !!presence?.dockOpen, besideColumn && presence?.on ? PILL_BESIDE_PX : 0);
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
  // In a chat's panel the box is not drawn, so it never published a place to take back (the
  // page's box, open in the same window, keeps its own).
  useEffect(() => () => { if (!inChat) publishFieldBox(bus, null); }, [bus]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // ── element chips: what the owner PICKS drops a chip (owner 27 Nov: "sadece seçtiklerim
  //    composer'a düşmeli"), never what Excalidraw selects by itself after a draw, a paste or the
  //    agent's drawing (`resolvePick`): a pick is read when his gesture ENDS (a click, a box,
  //    select-all), never from a selection change. A chip he wrote words after stays when the selection moves on
  //    (owner 26 Nov: "ikinci görseli seçtim birinci gitti"); the last chip with no words after it
  //    is REPLACED by the next pick, so the box never fills up (owner 27 Nov). ──
  const prevSel = useRef<string[]>([]);
  /** The selected elements the owner picked (a subset of `prevSel`). */
  const pickedSel = useRef<string[]>([]);
  /** His press: made with a pick tool, where, the elements the scene held and the selection then
   *  (`resolvePick`). */
  const press = useRef<{ ok: boolean; ids: ReadonlySet<string>; sel: string[]; x: number; y: number }>({ ok: false, ids: new Set(), sel: [], x: 0, y: 0 });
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
    const live = new Set(pickedSel.current);
    const added = pendingAdded.current.filter((id) => live.has(id));
    pendingAdded.current = [];
    if (!added.length) return;
    const staged = readScratch(conv).attachments;
    // The last chip with no words after it gives way: the new chip names his whole live pick
    // (a shift-click grows it), less what a chip he wrote about already names.
    const old = uncommentedLastChip(draftRef.current, staged, board);
    const kept = chippedIds(staged.filter((a) => a !== old), board);
    const ids = (old ? pickedSel.current : added).filter((id) => !kept.includes(id));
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
      placeChip({ id: nextAttachmentId(), kind: 'about', name, text: groupRefText(board, chips, name) }, old);
    } else if (chips.length === 1) {
      placeChip({ id: nextAttachmentId(), kind: 'about', name: chips[0].label, text: elementRefText(board, chips[0]) }, old);
    }
  };
  /** A new chip: in the replaced chip's place (staged first, so its elements never read as taken
   *  off the box and unselected), else at the caret. */
  const placeChip = (att: Attachment, old: Attachment | null) => {
    const swapped = old ? swapToken(draftRef.current, refTokenId(old), refToken(att)) : null;
    if (!old || swapped === null) { insertRef(conv, att); return; }
    restoreRefs(conv, [att]);
    setDraftExternal(swapped);
    dropRefs(conv, [old.id]);
  };
  /** His gesture ended: what it picked, read from the selection it left. A click on a lone element
   *  he had already chipped flashes that chip. */
  const endPick = (kind: PickKind, hitId: string | null, existed: ReadonlySet<string>, before: string[]) => {
    const api = canvasApi();
    if (!api || !conv) return;
    const selected = api.selectedUnits();
    const hit = hitId ? selectionUnitIds(api.getElements() as unknown as readonly DropElement[], [hitId])[0] ?? null : null;
    const next = resolvePick(kind, selected, pickedSel.current, existed, before);
    const added = newlySelected(pickedSel.current, next);
    pickedSel.current = next;
    if (!added.length) {
      const chip = kind === 'click' && hit && next.includes(hit) ? readScratch(conv).attachments.find((a) => elementIdOf(a, board) === hit) : undefined;
      if (chip) insertRef(conv, { ...chip, id: nextAttachmentId() });
      return;
    }
    for (const id of added) if (!pendingAdded.current.includes(id)) pendingAdded.current.push(id);
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => flushPending.current(), SELECTION_SETTLE_MS);
  };
  const endPickRef = useRef(endPick);
  endPickRef.current = endPick;
  useEffect(() => {
    prevSel.current = [];
    pickedSel.current = [];
    pendingAdded.current = [];
    press.current = { ok: false, ids: new Set(), sel: [], x: 0, y: 0 };
    // The reads scheduled after a release: cleared with the box (a board change), never run on
    // the next board's picks.
    const timers = new Set<number>();
    const later = (fn: () => void) => { const id = window.setTimeout(() => { timers.delete(id); fn(); }, 0); timers.add(id); };
    // Excalidraw's own pointer-up, which knows what the press hit, whether it dragged, resized or
    // drew a box. Subscribed on the first press (the canvas may mount after this box).
    let hooked: unknown = null;
    let unhook: (() => void) | null = null;
    const hook = () => {
      const ex = canvasApi()?.excalidraw;
      if (!ex || ex === hooked) return;
      unhook?.();
      hooked = ex;
      unhook = ex.onPointerUp((_tool, st, event) => {
        if (!press.current.ok || event.button !== 0 || st.resize.handleType) return;
        const box = st.boxSelection.hasOccurred;
        // Moving a shape is not picking it; a click's jitter is still a click (review r2).
        if (!box && travelled(press.current, { x: event.clientX, y: event.clientY })) return;
        const kind: PickKind = event.shiftKey ? 'shift' : 'click';
        const hitId = st.hit.element?.id ?? null;
        const { ids: existed, sel: before } = press.current;
        // Read once Excalidraw has applied the selection this release leaves.
        later(() => endPickRef.current(kind, hitId, existed, before));
      });
    };
    // Captured on the window, so they run before Excalidraw's own handlers: the tool and the
    // scene as they were when he pressed, before a drawing tool makes its new shape.
    const down = (e: PointerEvent) => {
      pointerIsDown.current = true;
      hook();
      const api = canvasApi();
      const tool = api?.excalidraw.getAppState().activeTool.type ?? '';
      press.current = PICK_TOOLS.has(tool) && api
        ? { ok: true, ids: api.sceneIds(), sel: api.selectedUnits(), x: e.clientX, y: e.clientY }
        : { ok: false, ids: new Set(), sel: [], x: 0, y: 0 };
    };
    const up = () => { pointerIsDown.current = false; };
    const key = (e: KeyboardEvent) => {
      // Select-all on the canvas is a pick: only with the canvas focused, never in a text field or
      // a text being edited.
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'a') return;
      const target = e.target as HTMLElement | null;
      if (!target?.closest?.('.excalidraw') || target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      const api = canvasApi();
      if (!api || api.excalidraw.getAppState().editingTextElement) return;
      const existed = api.sceneIds();
      later(() => endPickRef.current('all', null, existed, []));
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('keydown', key, true);
    return () => {
      unhook?.();
      timers.forEach((id) => window.clearTimeout(id));
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
      settleTimer.current = null;
    };
  }, [conv]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // The whole selection, never the wire's capped list. A selection change itself picks nothing
    // (`endPick` does); what he picked and no longer has selected stops being picked.
    const next = canvasApi()?.selectedUnits() ?? selection?.ids ?? [];
    prevSel.current = next;
    pickedSel.current = pickedSel.current.filter((id) => next.includes(id));
  }, [selection, conv, board]); // eslint-disable-line react-hooks/exhaustive-deps

  // A shape deleted from the board leaves the box too: its chip (and token) goes at once, whatever
  // the selection did (a chip outlives its selection, so the selection alone never clears it).
  useEffect(() => {
    const els = canvasApi()?.getElements();
    if (!els) return;
    const deleted = new Set(els.filter((e) => e.isDeleted).map((e) => e.id));
    if (!deleted.size) return;
    const dead = readScratch(conv).attachments.filter((a) => {
      const ids = elementIdsOf(a, board);
      return ids.length > 0 && ids.every((id) => deleted.has(id));
    });
    if (!dead.length) return;
    let text = draftRef.current;
    for (const a of dead) {
      const span = parseRefTokens(text).find((tk) => tk.id === refTokenId(a));
      if (span) text = text.slice(0, span.start) + text.slice(span.end);
    }
    if (text !== draftRef.current) setDraftExternal(text);
    dropRefs(conv, dead.map((a) => a.id));
  }, [sceneTick, conv, board]); // eslint-disable-line react-hooks/exhaustive-deps

  // A chip the owner took off (its ✕, or deleted in the text) unselects its elements. The canvas
  // draws no mark of its own for a chip: Excalidraw's selection is the only "selected" look.
  useEffect(() => {
    const read = () => chipOrder(draftRef.current, readScratch(conv).attachments, board).flatMap((x) => x.ids);
    let last = read();
    return subscribeScratch(conv, () => {
      const now = read();
      const gone = last.filter((id) => !now.includes(id));
      last = now;
      if (!gone.length || Date.now() < quietUntil.current) return;
      const sel = prevSel.current.filter((id) => !gone.includes(id));
      if (sel.length === prevSel.current.length) return;
      prevSel.current = sel;
      pickedSel.current = pickedSel.current.filter((id) => !gone.includes(id));
      canvasApi()?.selectIds(sel);
    });
  }, [conv, board]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── the deliveries: the board's runner (useBoardChatRunner) holds the slot, the queue, the
  //    Super's track and the cards' turns; this box builds the message and hands it over ──
  // What the box sends: read now (the selection, the area, the files), run now or held.
  deliverRef.current = (message: string): boolean => {
    const usable = mode === 'quick' ? quickOk : mode === 'member' ? membersOn && !!pickedMember : superOn;
    if (!usable) {
      const off = mode === 'quick' ? 'whiteboard.quick.noClaude' : mode === 'member' ? (ownWindow ? 'board.members.ownWindow' : 'board.members.needSuper') : 'whiteboard.quick.superOff';
      runner.setNote({ text: t(off), bad: true });
      return false;
    }
    // What the send is about: every chipped element (a chip outlives the selection) and his picks
    // still selected, built in one place by the canvas (`sendTargets`).
    const staged = readScratch(conv).attachments;
    const targets = canvasApi()?.sendTargets(chippedIds(staged, board), pickedSel.current) ?? null;
    const sel = targets ? targets.sel : selection;
    const area = region;
    const box: Region | null = area ?? (sel && (mode === 'quick' || selectionSendable(sel)) ? sel.box : null);
    quietUntil.current = Date.now() + SENT_QUIET_MS;
    if ((mode === 'super' || mode === 'member') && !composeFieldMessage(message, board, sel, area)) return false;
    return runner.submit({
      text: message, mode, area, box, sel,
      ...(mode === 'member' && pickedMember ? { member: pickedMember, memberName } : {}),
      scope: mode === 'quick' ? targets?.scope ?? null : null,
      atts: fieldAttachments(staged),
      model: qModel,
    });
  };
  // A refusal after the box let go gives the words back here.
  useEffect(() => { runner.registerGiveBack(restore); }); // eslint-disable-line react-hooks/exhaustive-deps

  const held = runner.held;
  const offReason = !quickOk && !superOn ? t('whiteboard.quick.noClaude') : null;

  const lead = (
    <ModePick
      mode={mode} quickOk={quickOk} superOn={superOn} onPick={pick} t={t}
      members={rows} membersOn={membersOn} ownWindow={ownWindow} member={mode === 'member' ? memberRow : null}
      memberSlug={mode === 'member' ? pickedMember : null}
      onPickMember={pickMember}
      onOpenMember={(slug) => requestOpenAgents({ slug })}
      onAddMember={() => requestOpenAgents({ create: true })}
    />
  );
  const modelSlot = mode === 'quick' ? (
    <ModelChip
      value={{ tool: qModel.tool, model: qModel.model, effort: '' }}
      fallback={qModel.model ? undefined : { model: '', effort: '', text: t('whiteboard.quick.toolDefault') }}
      target={{ efforts: [] }}
      onPick={(tool, model) => pickModel(tool, model)}
      onEffort={() => undefined}
      surface="board-quick"
      className="bsf-model"
      label={t('whiteboard.quick.model')}
      testId="board-quick-model"
    />
  ) : null;

  if (inChat) return null;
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
                  display={h.memberName ? `${h.memberName} · ${heldDisplay(h.text)}` : heldDisplay(h.text)}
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
          idlePlaceholder={mode === 'quick' ? t('whiteboard.quick.placeholder') : mode === 'member' ? t('board.members.placeholder').replace('{name}', memberName) : t('whiteboard.field.placeholder')}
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

/** The leading trigger, in the Chat's mode-trigger dress: Quick, Super or an AI Team member
 *  (plan tahta-uye-sohbet M4), with a small menu. */
function ModePick({ mode, quickOk, superOn, onPick, t, members, membersOn, ownWindow, member, memberSlug, onPickMember, onOpenMember, onAddMember }: {
  mode: FieldMode; quickOk: boolean; superOn: boolean; onPick: (m: FieldMode) => void; t: (key: string) => string;
  /** The roster's rows; undefined while it loads. */
  members: readonly MemberRow[] | undefined;
  membersOn: boolean;
  ownWindow: boolean;
  /** The picked member's row while the box runs in member mode. */
  member: MemberRow | null;
  memberSlug: string | null;
  onPickMember: (slug: string) => void;
  onOpenMember: (slug: string) => void;
  /** The empty roster's way in: the create step. */
  onAddMember: () => void;
}) {
  const [open, setOpen] = useState(false);
  /** The menu's step: the modes, or (after the AI Team row) the members, in the same dropdown. A
   *  drill-in rather than a side flyout, so one pattern holds on a 390 px phone too. */
  const [step, setStep] = useState<'modes' | 'team'>('modes');
  const ref = useRef<HTMLSpanElement | null>(null);
  const menuRef = useRef<HTMLSpanElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  /** Where the next render's focus goes: the step's checked or first row, the AI Team row, or (a
   *  mouse press) the menu itself, so arrows still work and no row wears a focus ring. */
  const focusNext = useRef<'step' | 'teamrow' | 'menu' | null>(null);
  const close = (refocus = false) => { setOpen(false); if (refocus) triggerRef.current?.focus(); };
  const goTo = (next: 'modes' | 'team', byKey: boolean) => { focusNext.current = !byKey ? 'menu' : next === 'team' ? 'step' : 'teamrow'; setStep(next); };
  useEffect(() => {
    if (!open) return undefined;
    // The open menu reaches the window's corner on a phone (the AI Team rows): the Super's corner
    // pill (an app layer above the board) steps aside while it is open (SuperDock.css).
    const root = document.documentElement;
    root.dataset.boardMenu = 'open';
    const off = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc);
    return () => { delete root.dataset.boardMenu; window.removeEventListener('pointerdown', off, true); window.removeEventListener('keydown', esc); };
  }, [open]);
  useEffect(() => {
    const want = focusNext.current;
    const menu = menuRef.current;
    if (!open || !want || !menu) return;
    focusNext.current = null;
    const first = (sel: string) => menu.querySelector<HTMLElement>(sel);
    const target = want === 'menu' ? menu : want === 'teamrow'
      ? first('[data-testid="board-mode-team"]')
      : first('button[aria-checked="true"]:not(:disabled), button[data-picked="true"]') ?? first('button[role^="menuitem"]:not(:disabled)') ?? first('button:not(:disabled)');
    target?.focus();
  }, [open, step, members]);
  /** Arrows walk the rows, Right opens the AI Team step, Left or Escape comes back. Read here: the
   *  box stops its keys from reaching the window (Excalidraw's shortcuts). */
  const onMenuKey = (e: ReactKeyboardEvent) => {
    const rows = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const move = (i: number) => rows[(i + rows.length) % rows.length]?.focus();
    if (e.key === 'ArrowDown') move(at + 1);
    else if (e.key === 'ArrowUp') move(at < 0 ? -1 : at - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(-1);
    else if (e.key === 'ArrowRight' && step === 'modes' && rows[at]?.dataset.testid === 'board-mode-team') goTo('team', true);
    else if (e.key === 'ArrowLeft' && step === 'team') goTo('modes', true);
    else if (e.key === 'Escape') { if (step === 'team') goTo('modes', true); else close(true); }
    else if (e.key === 'Tab') { close(true); return; }
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const item = (m: FieldMode, label: string, hint: string, ok: boolean, off: string) => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={mode === m}
      className="bsf-modemenu-item"
      disabled={!ok}
      title={ok ? undefined : off}
      data-testid={`board-mode-${m}`}
      onClick={() => { onPick(m); close(true); }}
    >
      <span className="bsf-modemenu-label">{m === 'quick' ? <BoltGlyph /> : <GemGlyph />}{label}</span>
      <span className="bsf-modemenu-hint">{ok ? hint : off}</span>
    </button>
  );
  const offLine = t(ownWindow ? 'board.members.ownWindow' : 'board.members.needSuper');
  const count = members?.length ?? 0;
  const teamHint = !membersOn ? offLine
    : members === undefined ? t('board.members.loading')
      : member ? member.name
        : count === 0 ? t('board.members.none')
          : count === 1 ? t('board.members.countOne') : t('board.members.count').replace('{n}', String(count));
  const face = (row: MemberRow, size: number) => (
    <AgentAvatar key={row.slug} of="agent" slug={row.slug} title={row.title} hasPhoto={row.hasPhoto} size={size} face={(row.face ?? null) as AgentFace | null} />
  );
  return (
    <span className="bsf-modepick" ref={ref} data-testid="board-field-modes">
      <button
        ref={triggerRef}
        type="button"
        className="chat-cmp-modeltrigger chat-cmp-modetrigger bsf-modetrigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('whiteboard.quick.modes')}
        data-testid="board-mode-trigger"
        // A key press clicks with no pointer count (`detail` 0).
        onClick={(e) => { if (!open) { setStep('modes'); focusNext.current = e.detail === 0 ? 'step' : 'menu'; } setOpen(!open); }}
      >
        {mode === 'member' && memberSlug ? (
          <>
            <AgentAvatar of="agent" slug={memberSlug} title={member?.title || memberSlug} hasPhoto={!!member?.hasPhoto} size={18} face={(member?.face ?? null) as AgentFace | null} />
            <span className="bsf-modetrigger-name" data-testid="board-mode-member-name">{member?.title || memberSlug}</span>
          </>
        ) : mode === 'quick' ? t('whiteboard.quick.modeQuickShort') : t('whiteboard.quick.modeSuperShort')}
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m4 6 4 4 4-4" /></svg>
      </button>
      {open && (
        <span className="bsf-modemenu" role="menu" ref={menuRef} tabIndex={-1} onKeyDown={onMenuKey}>
          {step === 'modes' ? (
            <>
              {item('quick', t('whiteboard.quick.modeQuick'), t('whiteboard.quick.modeQuickHint'), quickOk, t('whiteboard.quick.noClaude'))}
              {item('super', t('whiteboard.quick.modeSuper'), t('whiteboard.quick.modeSuperHint'), superOn, t('whiteboard.quick.superOff'))}
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={false}
                className="bsf-modemenu-item bsf-modemenu-teamrow"
                data-testid="board-mode-team"
                data-picked={member ? 'true' : undefined}
                onClick={(e) => goTo('team', e.detail === 0)}
              >
                {membersOn && count > 0 && (
                  <span className="bsf-modemenu-faces" aria-hidden="true">
                    {(member ? [member] : (members ?? []).slice(0, 3)).map((row) => face(row, 22))}
                  </span>
                )}
                <span className="bsf-modemenu-membertext">
                  <span className="bsf-modemenu-label">{t('board.members.team')}</span>
                  <span className="bsf-modemenu-hint">{teamHint}</span>
                </span>
                <span className="bsf-modemenu-chevron" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m6 4 4 4-4 4" /></svg></span>
              </button>
            </>
          ) : (
            <span className="bsf-modemenu-team" role="group" aria-label={t('board.members.team')} data-testid="board-mode-members">
              <button type="button" className="bsf-modemenu-back" aria-label={`${t('board.members.back')}: ${t('board.members.team')}`} data-testid="board-mode-back" onClick={(e) => goTo('modes', e.detail === 0)}>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m10 4-4 4 4 4" /></svg>
                {t('board.members.team')}
              </button>
              {!membersOn ? (
                <span className="bsf-modemenu-off" role="menuitem" aria-disabled="true" data-testid="board-mode-members-off">{offLine}</span>
              ) : members === undefined ? (
                <span className="bsf-modemenu-off" role="status">{t('board.members.loading')}</span>
              ) : count === 0 ? (
                <>
                  <span className="bsf-modemenu-off">{t('board.members.none')}</span>
                  <button type="button" role="menuitem" className="bsf-modemenu-item" data-testid="board-mode-add-member" onClick={() => { close(); onAddMember(); }}>
                    <span className="bsf-modemenu-label">+ {t('board.members.add')}</span>
                  </button>
                </>
              ) : members.map((row) => {
                const ready = row.state === 'ready';
                const checked = mode === 'member' && memberSlug === row.slug;
                return (
                  <button
                    key={row.slug}
                    type="button"
                    role={ready ? 'menuitemradio' : 'menuitem'}
                    aria-checked={ready ? checked : undefined}
                    className="bsf-modemenu-item bsf-modemenu-member"
                    data-testid={`board-mode-member-${row.slug}`}
                    data-state={row.state}
                    onClick={() => {
                      close(ready);
                      // Off or waiting for its card: its own stage, where it is turned on or approved.
                      if (ready) onPickMember(row.slug); else onOpenMember(row.slug);
                    }}
                  >
                    {face(row, 22)}
                    <span className="bsf-modemenu-membertext">
                      <span className="bsf-modemenu-label">
                        <span className="bsf-modemenu-membername">{row.name}</span>
                        {row.scope === 'global' && <span className="bsf-modemenu-global">{t('board.members.allProjects')}</span>}
                        {!ready && <span className="bsf-modemenu-state">{t(row.state === 'off' ? 'board.members.off' : 'board.members.waiting')}</span>}
                      </span>
                      {row.field && <span className="bsf-modemenu-hint">{row.field}</span>}
                    </span>
                  </button>
                );
              })}
            </span>
          )}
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
