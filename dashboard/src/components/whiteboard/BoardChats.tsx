/**
 * The board chats on the canvas (task tahtada-ajanla-calisma, approved drawing f2, f3, f5): a
 * Quick request's small chat grows out of the spot it was sent, in the notch pill's island look,
 * and stays pinned there through pan and zoom until its tick. One card is open per board; the
 * others are pills on their own spots. A Quick message waiting for the slot shows a Waiting pill
 * at its spot. With more than one card, a bar says how many and closes the finished ones.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { useFieldBox } from '../../lib/superPageBridge';
import { askLabel, bottomStrip, clearOfCard, focusCard, pastWall, isLive, liveTurn, modelLabel, placeCard, stackPills, toScreen, topStrip, type BoardChat, type StripRect, type Turn, type View } from './boardChatsLogic';
import { storeMutate } from './boardChatsStore';
import type { BoardChatRunner } from './useBoardChatRunner';
import './BoardChats.css';

const CARD_W = 340;
const CARD_H_GUESS = 300;
const PILL_H = 32;
const PILL_W = 220;

/** Space kept between the cards or pills and the board's bottom box. */
const BOX_GAP = 8;
/** The bars drawn over the canvas top: Excalidraw's toolbar and the board's title row. */
const TOP_STRIP = '.wbp-canvas .App-menu_top, .wbp-canvas .App-top-bar, [data-testid="wb-top-name"], [data-testid="wb-top-right"]';
/** Excalidraw's properties panel, on the canvas's left while something is selected. */
const LEFT_WALL = '.wbp-canvas .App-menu__left';

export function BoardChatsLayer({ runner, vault, bus, view, size, t, superOn }: {
  runner: BoardChatRunner;
  vault: string;
  bus: EventTarget;
  view: View;
  size: { width: number; height: number };
  t: (key: string) => string;
  superOn: boolean;
}) {
  const cards = runner.cards;
  const live = cards.some((c) => !!liveTurn(c));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [live]);

  // The bottom strip (review r2, redesign): the box, the board bars and the corner Super pill are
  // measured together in one place; cards and pills stay above the highest of them, and the bars
  // rise above the pill when they would meet. Measured after paint, again on resize and once a
  // second while the board has cards (the pill can appear or move without this layer rendering).
  const layerRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const badRef = useRef<HTMLDivElement | null>(null);
  const fieldBox = useFieldBox(bus);
  const [strip, setStrip] = useState<{ floor: number; barLift: number; ceiling: number; wall: number }>({ floor: size.height, barLift: 0, ceiling: 0, wall: 0 });
  const liftRef = useRef(0);
  liftRef.current = strip.barLift;
  const fieldRef = useRef(fieldBox);
  fieldRef.current = fieldBox;
  const measure = useCallback(() => {
    const layer = layerRef.current?.getBoundingClientRect();
    if (!layer) return;
    const pillEl = document.querySelector('[data-testid="super-dock-pill"]');
    const p = pillEl?.getBoundingClientRect() ?? null;
    const lift = liftRef.current;
    const bars = [barRef.current, badRef.current].filter((el): el is HTMLDivElement => !!el).map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top + lift, bottom: r.bottom + lift, left: r.left, right: r.right };
    });
    const next = bottomStrip({
      layer: { top: layer.top, height: layer.height },
      box: fieldRef.current,
      pill: p && p.width > 0 ? { top: p.top, bottom: p.bottom, left: p.left, right: p.right } : null,
      bars,
      gap: BOX_GAP,
      minFloor: PILL_H,
    });
    // The top strip, measured in the same pass: the toolbar and the board's title row are drawn
    // over the canvas, so a card or pill stays below them (at 390 a card's head went under them).
    const topBars = [...document.querySelectorAll(TOP_STRIP)].map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    });
    const ceiling = Math.min(topStrip({ layer: { top: layer.top, height: layer.height }, bars: topBars, gap: BOX_GAP }), Math.max(0, next.floor - PILL_H));
    // The left wall, in the same pass: the properties panel's right edge, when it is drawn.
    const panel = document.querySelector(LEFT_WALL)?.getBoundingClientRect() ?? null;
    const wall = panel && panel.width > 0 && panel.height > 0 ? Math.max(0, Math.round(panel.right - layer.left + BOX_GAP)) : 0;
    setStrip((cur) => (cur.floor === next.floor && cur.barLift === next.barLift && cur.ceiling === ceiling && cur.wall === wall ? cur : { ...next, ceiling, wall }));
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    window.addEventListener('resize', measure);
    const id = cards.length || runner.held.length ? window.setInterval(measure, 1000) : null;
    return () => { window.removeEventListener('resize', measure); if (id !== null) window.clearInterval(id); };
  }, [measure, cards.length, runner.held.length]);
  const floor = strip.floor;
  const barLift = strip.barLift;
  const ceiling = strip.ceiling;
  const area = { width: size.width, height: floor, top: ceiling, left: strip.wall };

  const spotOfCard = (c: BoardChat) => (c.anchor ? toScreen(c.anchor, view) : { x: size.width / 2, y: size.height / 3 });
  const pills = cards.filter((c) => !c.open).map((c) => { const p = spotOfCard(c); return { id: c.id, left: pastWall(p.x + 8, PILL_W, strip.wall, size.width), top: p.y - PILL_H / 2, width: PILL_W }; });
  const waiting = runner.held.filter((h) => h.mode === 'quick' && !h.cardId).map((h) => {
    const p = h.box ? toScreen({ x: h.box[0] + h.box[2], y: h.box[1] }, view) : { x: size.width / 2, y: size.height / 3 };
    return { id: `w${h.id}`, left: pastWall(p.x + 8, PILL_W, strip.wall, size.width), top: p.y - PILL_H / 2, width: PILL_W, text: h.text, itemId: h.id };
  });
  // The open card's box (layer coordinates), reported by the card after it is placed: pills keep
  // clear of it, so none hides under the card (one owner: clearOfCard).
  const [openBox, setOpenBox] = useState<StripRect | null>(null);
  const openId = cards.find((c) => c.open)?.id ?? null;
  const stacked = stackPills([...pills, ...waiting], PILL_H, floor);
  const tops = clearOfCard([...pills, ...waiting], new Map([...stacked].map(([id, top]) => [id, Math.max(ceiling, top)])), openId ? openBox : null, PILL_H, { floor, ceiling });
  const pillTop = (id: string, top: number) => Math.max(ceiling, tops.get(id) ?? Math.min(top, floor - PILL_H));
  const done = cards.filter((c) => !liveTurn(c)).length;

  return (
    <div ref={layerRef} className="wbc-layer" data-testid="board-chats" style={barLift ? { ['--wbc-bar-lift' as string]: `${barLift}px` } : undefined}>
      {cards.filter((c) => c.open).map((c) => (
        <ChatCard key={c.id} card={c} spot={spotOfCard(c)} size={area} now={now} runner={runner} vault={vault} t={t} superOn={superOn} onBox={setOpenBox} />
      ))}
      {pills.map((p) => {
        const c = cards.find((x) => x.id === p.id) as BoardChat;
        const running = !!liveTurn(c);
        return (
          <div key={p.id} className="wbc-pill" style={{ left: p.left, top: pillTop(p.id, p.top) }} data-testid="board-chat-pill" data-state={running ? 'running' : 'done'}>
            <button type="button" className="wbc-pill-open" onClick={() => storeMutate(vault, (cs) => focusCard(cs, c.id))}>
              {running ? <span className="wbc-spin" aria-hidden /> : <span className="wbc-ok" aria-hidden>✓</span>}
              <span className="wbc-pill-title">{c.title || t('whiteboard.chat.untitled')}</span>
            </button>
            <button type="button" className="wbc-tick wbc-tick--small" aria-label={running ? t('whiteboard.chat.stopClose') : t('whiteboard.chat.doneClose')} title={running ? t('whiteboard.chat.stopClose') : t('whiteboard.chat.doneClose')} onClick={() => runner.closeCard(c.id)} data-testid="board-chat-pill-tick">✓</button>
          </div>
        );
      })}
      {waiting.map((w) => (
        <div key={w.id} className="wbc-pill wbc-pill--waiting" style={{ left: w.left, top: pillTop(w.id, w.top) }} data-testid="board-chat-waiting">
          <span className="wbc-spin wbc-spin--idle" aria-hidden />
          <span className="wbc-pill-title">{t('whiteboard.chat.waiting')} · {askLabel(w.text)}</span>
          <button type="button" className="wbc-stop-sq" aria-label={t('whiteboard.chat.removeWaiting')} title={t('whiteboard.chat.removeWaiting')} onClick={() => runner.removeHeld(w.itemId)} />
        </div>
      ))}
      {cards.length > 1 && (
        <div ref={barRef} className="wbc-done-bar" data-testid="board-chats-bar">
          <span>{t('whiteboard.chat.count').replace('{n}', String(cards.length)).replace('{m}', String(done))}</span>
          <button type="button" className="wbc-btn" disabled={done === 0} onClick={runner.closeDone} data-testid="board-chats-close-done">{t('whiteboard.chat.closeDone')}</button>
        </div>
      )}
      {runner.readFailed && <div ref={badRef} className="wbc-done-bar wbc-done-bar--bad" role="alert">{t('whiteboard.chat.readFailed')}</div>}
    </div>
  );
}

function ChatCard({ card, spot, size, now, runner, vault, t, superOn, onBox }: {
  /** Its placed box (layer coordinates), so the layer keeps the pills clear of it. */
  onBox: Dispatch<SetStateAction<StripRect | null>>;
  card: BoardChat;
  spot: { x: number; y: number };
  size: { width: number; height: number; top: number; left: number };
  now: number;
  runner: BoardChatRunner;
  vault: string;
  t: (key: string) => string;
  superOn: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [h, setH] = useState(CARD_H_GUESS);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => setH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const width = Math.min(CARD_W, Math.max(240, size.width - 24));
  const pos = placeCard(spot, { width, height: h }, size);
  // The box it occupies, for the layer's pills: re-reported only when it changes.
  const shown = Math.min(h, Math.max(160, Math.min(520, size.height - size.top - 24)));
  useLayoutEffect(() => {
    onBox((cur) => (cur && cur.left === pos.left && cur.top === pos.top && cur.right === pos.left + width && cur.bottom === pos.top + shown
      ? cur : { left: pos.left, top: pos.top, right: pos.left + width, bottom: pos.top + shown }));
  }, [pos.left, pos.top, width, shown]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => () => onBox(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const live = liveTurn(card);
  const says = runner.says[card.id] ?? null;
  const notSaved = card.saved === 'failed' || says === 'notSaved';
  // The field's words are kept by the runner (a fold keeps them; given-back words land there once,
  // bumping draftRev); typing writes through without re-rendering the editor (review r2).
  const [draft, setLocal] = useState(() => runner.draftOf(card.id));
  useEffect(() => { setLocal(runner.draftOf(card.id)); }, [runner.draftRev, card.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const setDraft = (text: string) => { setLocal(text); runner.setDraft(card.id, text); };
  const queued = runner.held.filter((x) => x.cardId === card.id);
  const newest = card.turns[card.turns.length - 1];
  const send = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    runner.submit({ text, mode: 'quick', cardId: card.id, area: card.area, box: card.area, sel: null, scope: null, atts: [], model: card.model });
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
  };
  const elapsed = live ? Math.max(0, Math.round((now - live.startedAt) / 1000)) : null;
  const tickLabel = live ? t('whiteboard.chat.stopClose') : t('whiteboard.chat.doneClose');
  return (
    <div
      ref={ref}
      className="wbc-card"
      style={{ left: pos.left, top: pos.top, width, maxHeight: Math.max(160, Math.min(520, size.height - size.top - 24)) }}
      data-testid="board-chat-card"
      data-state={live ? 'running' : newest.state}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <span className="wbc-spot" style={{ left: spot.x - pos.left, top: spot.y - pos.top }} aria-hidden />
      <div className="wbc-head">
        {live ? <span className="wbc-bolt" aria-hidden>⚡</span> : <span className="wbc-ok" aria-hidden>✓</span>}
        <span className="wbc-title">{card.title || t('whiteboard.chat.untitled')}</span>
        <span className="wbc-meta">
          {says === 'stopping' ? t('whiteboard.chat.stopping')
            : says === 'couldNotStop' ? t('whiteboard.chat.couldNotStop')
              : elapsed !== null ? t('whiteboard.chat.drawing').replace('{s}', String(elapsed)) : ''}
          {notSaved && <span className="wbc-bad" data-testid="board-chat-not-saved"> · {t('whiteboard.chat.notSaved')}</span>}
        </span>
        <button type="button" className="wbc-min" aria-label={t('whiteboard.chat.minimize')} title={t('whiteboard.chat.minimize')} onClick={() => storeMutate(vault, (cs) => focusCard(cs, card.id, false))}>–</button>
        <button type="button" className="wbc-tick" aria-label={tickLabel} title={tickLabel} onClick={() => runner.closeCard(card.id)} data-testid="board-chat-tick">✓</button>
      </div>
      <div className="wbc-turns">
        {card.turns.map((turn) => (
          <TurnView key={turn.id} turn={turn} newest={turn.id === newest.id} card={card} runner={runner} t={t} superOn={superOn} />
        ))}
        {queued.map((q) => (
          <div key={q.id} className="wbc-turn" data-testid="board-chat-queued">
            <div className="wbc-ask">{askLabel(q.text)}</div>
            <div className="wbc-line wbc-line--quiet"><span className="wbc-spin wbc-spin--idle" aria-hidden />{t('whiteboard.chat.waiting')}</div>
          </div>
        ))}
      </div>
      <div className="wbc-field">
        <textarea
          className="wbc-input"
          rows={1}
          value={draft}
          placeholder={t('whiteboard.chat.placeholder')}
          aria-label={t('whiteboard.chat.placeholder')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          data-testid="board-chat-input"
        />
        <button type="button" className="wbc-send" aria-label={t('whiteboard.chat.send')} disabled={!draft.trim()} onClick={send} data-testid="board-chat-send">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>
        </button>
      </div>
    </div>
  );
}

function TurnView({ turn, newest, card, runner, t, superOn }: {
  turn: Turn;
  newest: boolean;
  card: BoardChat;
  runner: BoardChatRunner;
  t: (key: string) => string;
  superOn: boolean;
}) {
  const live = isLive(turn.state);
  const meta = [modelLabel(card.model), turn.ids.length ? t('whiteboard.chat.touched').replace('{n}', String(turn.ids.length)) : ''].filter(Boolean).join(' · ');
  return (
    <div className="wbc-turn" data-testid="board-chat-turn" data-state={turn.state}>
      <div className="wbc-ask">{askLabel(turn.ask)}</div>
      {live && (
        <div className="wbc-line" data-testid="board-chat-running">
          <span className="wbc-dots" aria-hidden><i /><i /><i /></span>
          <span>{t('whiteboard.chat.isDrawing').replace('{model}', modelLabel(card.model))}</span>
          {turn.state === 'running' && <button type="button" className="wbc-btn" onClick={() => runner.stop(turn.id)} data-testid="board-chat-stop"><span className="wbc-stop-glyph" aria-hidden />{t('whiteboard.quick.stop')}</button>}
        </div>
      )}
      {!live && (
        <>
          <div className={turn.state === 'failed' ? 'wbc-reply wbc-reply--bad' : 'wbc-reply'} data-testid={`board-chat-${turn.state}`} data-note={turn.note} role="status">
            {turn.state === 'unknown' ? t('whiteboard.chat.unknown')
              : turn.note === 'undone' ? t('whiteboard.quick.undone')
                : turn.reply ?? ''}
          </div>
          {turn.state === 'done' && meta && <div className="wbc-meta-line">{meta}</div>}
          {newest && (
            <div className="wbc-actions">
              {turn.editId && turn.note === 'done' && <button type="button" className="wbc-btn" onClick={() => void runner.undo(turn.id)} data-testid="board-quick-undo">↶ {t('whiteboard.quick.undo')}</button>}
              {turn.superAsked
                ? <span className="wbc-sent" data-testid="board-chat-sent-super">{t('whiteboard.chat.sentToSuper')}</span>
                : runner.asking(turn.id)
                  ? <span className="wbc-sent wbc-sent--quiet" data-testid="board-chat-asking-super">{t('whiteboard.chat.askingSuper')}</span>
                  : (
                  <button type="button" className="wbc-btn" disabled={!superOn} title={superOn ? undefined : t('whiteboard.quick.superOff')} onClick={() => runner.askSuper(turn.id)} data-testid="board-quick-ask-super">
                    <span className="wbc-gem" aria-hidden>◆</span>{t('whiteboard.quick.askSuper')}
                  </button>
                )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
