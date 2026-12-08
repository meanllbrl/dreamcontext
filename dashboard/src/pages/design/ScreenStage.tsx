/**
 * A screen on its stage: the screen page (a3: big preview, size switch, pins, its comments), the
 * live prototype (d, d2, d3: Phone | Tablet | Desktop, Comment, theme; hotspots lead on; ← → Esc C R)
 * and comment mode (e: a click leaves a pin on that screen's card, with its size). One component, so
 * the three never drift. Comments are the flow board's own (`<flow>.comments.json`).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useVault } from '../../context/VaultContext';
import { useBoardComments, type BoardComment } from '../../hooks/useBoardComments';
import { sendFromPageAwait } from '../../lib/superPageBridge';
import { commentsMessage } from '../../components/whiteboard/commentsAskLogic';
import { DesignFrame, type DesignFrameHandle } from './DesignFrame';
import { useCardPage } from './useDesign';
import {
  DEVICE_SIZES, cardFor, commentSize, drawWidth, followGo, frameOf, pinToPoint, playOrder, pointToPin,
  screenOf, screenTitle, sizeOfWidth, type DesignStateDto, type DesignView, type DeviceSize, type ProtoMessage,
} from './designModel';

const SIZE_LABEL: Record<DeviceSize, string> = { phone: 'Phone', tablet: 'Tablet', desktop: 'Desktop' };

export function useBox<T extends HTMLElement>(): [React.RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  return [ref, box];
}

function CommentGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden><path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" /></svg>;
}
function RestartGlyph() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M3 8a5 5 0 1 0 1.6-3.7M3 2.5v3h3" /></svg>;
}
function SendGlyph() {
  return <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>;
}

export interface StageProps {
  state: DesignStateDto;
  flow: string;
  screenKey: string;
  mode: 'page' | 'proto';
  commenting: boolean;
  setCommenting: (on: boolean) => void;
  theme: 'light' | 'dark';
  go: (v: DesignView) => void;
  /** The head bar's right side (the page's element): the stage draws its controls there. */
  barSlot: HTMLElement | null;
  phone: boolean;
}

export function ScreenStage({ state, flow, screenKey, mode, commenting, setCommenting, theme, go, barSlot, phone }: StageProps) {
  const { bus } = useVault();
  const found = screenOf(state, flow, screenKey);
  const screen = found?.screen ?? null;
  const own = sizeOfWidth(screen?.size?.[0]);
  const [picked, setPicked] = useState<DeviceSize | null>(null);
  const size = picked ?? own;
  const card = screen ? cardFor(screen, theme) : null;
  const page = useCardPage(flow, card?.id ?? null, state.rev);
  const comments = useBoardComments(flow);
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  const [draft, setDraft] = useState<null | { x: number; y: number }>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  // The frame's scroll top (design px): the pin layer moves with the page.
  const [scrollY, setScrollY] = useState(0);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const frame = useRef<DesignFrameHandle | null>(null);
  const history = useRef<{ flow: string; key: string }[]>([]);
  const [stageRef, box] = useBox<HTMLDivElement>();

  // A new screen: the size it was picked at stays (owner, comment #9), the draft goes.
  // The scroll top resets with the screen; a size switch keeps the same document, so its scroll stays.
  useEffect(() => { setDraft(null); setScrollY(0); }, [flow, screenKey]);
  useEffect(() => { setDraft(null); }, [size]);
  // The mode reaches the frame on a toggle and on every new document (its `dc-proto-ready`).
  const postMode = () => frame.current?.post({ type: 'dc-proto-mode', mode: commenting ? 'comment' : 'nav' });
  useEffect(() => { postMode(); }, [commenting]); // eslint-disable-line react-hooks/exhaustive-deps

  const ids = useMemo(() => new Set(screen?.cardIds ?? []), [screen]);
  const mine = comments.comments.filter((c) => c.elementId && ids.has(c.elementId));
  const open = mine.filter((c) => !c.resolvedAt);
  const resolved = mine.filter((c) => !!c.resolvedAt);
  const countBy = (s: DeviceSize) => open.filter((c) => commentSize(c, own) === s).length;

  const drawW = screen ? drawWidth(screen, size) : 390;
  const designH = page.data?.size?.[1] ?? 844;
  const frameKind = frameOf(drawW);
  const bezel = frameKind === 'phone' ? 12 : 0;
  const head = frameKind === 'window' ? 28 : 0;
  const fitW = Math.max(120, box.w - 48 - bezel * 2);
  const fitH = Math.max(160, box.h - 96 - bezel * 2 - head);
  const viewH = size === 'phone' ? Math.min(designH, 844) : size === 'tablet' ? 1112 : 900;
  const scale = Math.min(1, fitW / drawW, fitH / viewH);
  // The draft sits on the stage, outside the scaled and clipped screen: unscaled at every size,
  // never wider than the stage, and pulled back inside it near an edge, so Post always shows.
  const deviceRef = useRef<HTMLDivElement>(null);
  const draftBox = (d: { x: number; y: number }) => {
    const dev = deviceRef.current;
    const w = Math.max(120, Math.min(248, box.w - 16));
    const x = (dev?.offsetLeft ?? 0) + bezel + d.x * scale;
    const y = (dev?.offsetTop ?? 0) + bezel + head + (d.y - scrollY) * scale;
    return { width: w, left: Math.max(8, Math.min(x, box.w - w - 8)), top: Math.max(8, Math.min(y, box.h - 52)) };
  };
  const shownPage = useMemo(() => (page.data ? { ...page.data, size: [drawW, viewH] as [number, number] } : undefined), [page.data, drawW, viewH]);

  const order = playOrder(found?.flow);
  const at = order.findIndex((s) => s.key === screenKey);
  const step = (d: number) => {
    const next = order[at + d];
    if (next) go({ kind: mode === 'proto' ? 'proto' : 'screen', flow, key: next.key });
  };
  const restart = () => { history.current = []; if (order[0]) go({ kind: 'proto', flow, key: order[0].key }); };

  const pinOf = (c: BoardComment) => {
    if (commentSize(c, own) !== size || c.ox === undefined || c.oy === undefined) return null;
    const cc = screen?.cards.find((k) => k.id === c.elementId);
    if (!cc || !page.data) return null;
    return pinToPoint({ ox: c.ox, oy: c.oy }, drawW, cc, page.data.size, page.data.hasUx);
  };

  // DesignFrame keeps the newest handler in a ref: a plain function is enough.
  const onMessage = (m: ProtoMessage) => {
    if (m.type === 'dc-proto-ready') { postMode(); return; }
    if (m.type === 'dc-proto-key') { onKey(m.key); return; }
    if (m.type === 'dc-proto-point') { if (commenting) setDraft({ x: m.x, y: m.y }); return; }
    if (m.type === 'dc-proto-scroll') { setScrollY(m.y); return; }
    if (m.type === 'dc-proto-miss') { if (mode === 'proto') frame.current?.post({ type: 'dc-proto-flash' }); return; }
    if (m.type === 'dc-proto-go' && mode === 'proto') {
      const t = followGo(state, flow, m.go);
      if (t === 'back') { const prev = history.current.pop(); if (prev) go({ kind: 'proto', ...prev }); return; }
      if (t) { history.current.push({ flow, key: screenKey }); go({ kind: 'proto', flow: t.flow, key: t.key }); }
      else frame.current?.post({ type: 'dc-proto-flash' });
    }
  };

  function onKey(k: 'ArrowLeft' | 'ArrowRight' | 'Escape' | 'c' | 'r') {
    if (k === 'ArrowLeft') step(-1);
    else if (k === 'ArrowRight') step(1);
    else if (k === 'c') setCommenting(!commenting);
    else if (k === 'r' && mode === 'proto') restart();
    else if (k === 'Escape') {
      if (draft) setDraft(null);
      else if (commenting) setCommenting(false);
      else if (mode === 'proto') go({ kind: 'screen', flow, key: screenKey });
      else go({ kind: 'flow', flow });
    }
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key === 'C' ? 'c' : e.key === 'R' ? 'r' : e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Escape' || k === 'c' || k === 'r') { e.preventDefault(); onKey(k); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  const leave = async (text: string) => {
    if (!draft || !card || !page.data || !text.trim()) { setDraft(null); return; }
    const pin = pointToPin(draft, drawW, card, page.data.size, page.data.hasUx);
    setDraft(null);
    const c = await comments.add({ text: text.trim(), elementId: card.id, ox: pin.ox, oy: pin.oy, size });
    if (c) setFocusId(c.id);
  };
  const send = async () => {
    const msg = commentsMessage(flow, open.map((c) => c.id));
    if (!msg || sending) return;
    setSending(true);
    try {
      const r = await sendFromPageAwait(bus, msg, { show: false });
      setSent(r.accepted ? `Sent ${open.length} to Claude` : 'Claude could not take it now');
    } finally { setSending(false); }
  };

  // The head bar's right side: the screen page's actions, or the prototype's bar (size, Comment, theme).
  const sizeSeg = (
    <div className="dsn-seg" role="tablist" aria-label="Size">
      {DEVICE_SIZES.map((s) => (
        <button key={s} type="button" role="tab" aria-selected={size === s} className="dsn-seg-btn" onClick={() => setPicked(s === own ? null : s)} data-testid={`dsn-size-${s}`}>
          {SIZE_LABEL[s]}{countBy(s) > 0 ? <span className="dsn-seg-n"> · {countBy(s)}</span> : null}
        </button>
      ))}
    </div>
  );
  const commentBtn = (
    <button type="button" className="dsn-btn" data-on={commenting ? '' : undefined} aria-pressed={commenting} onClick={() => setCommenting(!commenting)} title="Comment · C" data-testid="dsn-comment">
      <CommentGlyph /> Comment {mode === 'page' && open.length > 0 ? <span className="dsn-btn-n">{open.length}</span> : <kbd>C</kbd>}
    </button>
  );
  const bar = mode === 'proto' ? <>{sizeSeg}{commentBtn}</> : (<>
    {commentBtn}
    <button type="button" className="dsn-btn" onClick={() => go({ kind: 'flow', flow })}>Open in canvas</button>
    <button type="button" className="dsn-btn dsn-btn--primary" onClick={() => go({ kind: 'proto', flow, key: screenKey })} data-testid="dsn-present">▷ Present</button>
  </>);

  if (!found || !screen) return <div className="dsn-empty-note">This screen is not in the flow any more.</div>;
  const showPanel = mode === 'page' || commenting;
  const list = filter === 'open' ? open : resolved;

  return (
    <div className="dsn-stage" data-mode={mode} data-phone={phone ? '' : undefined}>
      {barSlot && createPortal(bar, barSlot)}
      <div className="dsn-stage-main" ref={stageRef}>
        {mode === 'page' && <div className="dsn-stage-top">{sizeSeg}</div>}
        {mode === 'proto' && <p className="dsn-hint">{commenting ? 'Click a spot on the screen to comment · Esc to stop' : 'Click anywhere to see what you can tap'}</p>}
        <div ref={deviceRef} className={`dsn-device dsn-device--${frameKind === 'phone' ? size : 'window'}`} style={{ padding: bezel }}>
          {frameKind === 'window' && <div className="dsn-window-bar" style={{ width: Math.round(drawW * scale) }}><i /><i /><i /></div>}
          <div className="dsn-device-screen" style={{ width: Math.round(drawW * scale), height: Math.round(viewH * scale) }}>
            <DesignFrame ref={frame} page={shownPage} width={drawW} fitW={drawW * scale} fitH={viewH * scale} bridge interactive title={screenTitle(screen)} onMessage={onMessage} />
            <div className="dsn-pins" style={{ transform: `scale(${scale}) translateY(${-scrollY}px)`, width: drawW, height: viewH + scrollY }}>
              {open.map((c, i) => {
                const p = pinOf(c);
                return p ? <button key={c.id} type="button" className="dsn-pin" data-focus={focusId === c.id ? '' : undefined} style={{ left: p.x, top: p.y }} onClick={() => setFocusId(c.id)} aria-label={`Comment ${i + 1}`}>{i + 1}</button> : null;
              })}
            </div>
          </div>
        </div>
        {draft && (
          <form className="dsn-draft" style={draftBox(draft)} data-testid="dsn-draft" onSubmit={(e) => { e.preventDefault(); void leave(new FormData(e.currentTarget).get('t') as string); }}>
            <input name="t" autoFocus placeholder="Add a comment" aria-label="Comment" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setDraft(null); } }} />
            <button type="submit" aria-label="Post"><SendGlyph /></button>
          </form>
        )}
        {mode === 'proto' && (
          <div className="dsn-steps">
            <div className="dsn-step-pill">
              <button type="button" onClick={() => step(-1)} disabled={at <= 0} aria-label="Previous screen">‹</button>
              <span><b>{at + 1}</b> / {order.length}</span>
              <span className="dsn-step-name">{screenTitle(screen)}</span>
              <button type="button" onClick={() => step(1)} disabled={at >= order.length - 1} aria-label="Next screen">›</button>
            </div>
            {!commenting && <button type="button" className="dsn-icon-btn" onClick={restart} title="Restart · R" aria-label="Restart"><RestartGlyph /></button>}
          </div>
        )}
      </div>
      {showPanel && (
        <aside className="dsn-comments" data-testid="dsn-comments">
          <div className="dsn-comments-head">
            <h3>Comments</h3>
            <div className="dsn-seg">
              <button type="button" className="dsn-seg-btn" aria-selected={filter === 'open'} onClick={() => setFilter('open')}>Open · {open.length}</button>
              <button type="button" className="dsn-seg-btn" aria-selected={filter === 'resolved'} onClick={() => setFilter('resolved')}>Resolved · {resolved.length}</button>
            </div>
          </div>
          <div className="dsn-comments-list">
            {list.length === 0 && <p className="dsn-hint">{filter === 'open' ? 'No open comments on this screen.' : 'Nothing resolved yet.'}</p>}
            {list.map((c, i) => {
              const cs = commentSize(c, own);
              const other = cs !== size;
              return (
                <article key={c.id} className="dsn-thread" data-focus={focusId === c.id ? '' : undefined} data-other={other ? '' : undefined}
                  onClick={() => { setFocusId(c.id); if (other) setPicked(cs === own ? null : cs); }}>
                  <div className="dsn-thread-head"><span className="dsn-avatar">{c.author.charAt(0).toUpperCase()}<i>{i + 1}</i></span><b>{c.author}</b><time>{new Date(c.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></div>
                  <p>{c.text}</p>
                  <div className="dsn-thread-meta">on {screenTitle(screen)} <span className="dsn-chip">{SIZE_LABEL[cs]}</span>
                    {!c.resolvedAt && <button type="button" className="dsn-link" onClick={(e) => { e.stopPropagation(); void comments.act(c.id, 'resolve'); }}>Resolve</button>}
                  </div>
                  {c.replies.map((r) => (
                    <div key={r.id} className="dsn-reply"><b>{r.by === 'agent' ? 'Claude' : r.author}</b><p>{r.text}</p></div>
                  ))}
                </article>
              );
            })}
          </div>
          <div className="dsn-comments-foot">
            <button type="button" className="dsn-btn dsn-btn--primary dsn-btn--block" disabled={open.length === 0 || sending} onClick={() => void send()} data-testid="dsn-send-comments">
              Send {open.length} open comment{open.length === 1 ? '' : 's'} to Claude
            </button>
            <p className="dsn-hint">{sent ?? 'Claude answers in each thread; you resolve.'}</p>
          </div>
        </aside>
      )}
    </div>
  );
}
