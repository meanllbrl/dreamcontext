/**
 * A screen on its stage: the screen page (a3: big preview, size switch, pins, its comments), the
 * live prototype (d, d2, d3: Phone | Tablet | Desktop, Comment, theme; hotspots lead on; ← → Esc C R)
 * and comment mode (e: a click leaves a pin on that screen's card, with its size). One component, so
 * the three never drift. Comments are the flow board's own (`<flow>.comments.json`).
 *
 * Narrow (a phone, a narrow pane): the prototype fills the screen in the app's FullscreenOverlay
 * (under the app bar, so the window's own controls stay free; focus trapped; Esc steps back), and
 * the comments are a bottom sheet over the stage (a peeking head that opens), so the screen keeps its size.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useVault } from '../../context/VaultContext';
import { useI18n } from '../../context/I18nContext';
import { useBoardComments, type BoardComment } from '../../hooks/useBoardComments';
import { sendFromPageAwait } from '../../lib/superPageBridge';
import { handOff } from '../../components/apps/askAgent';
import { commentsMessage } from '../../components/whiteboard/commentsAskLogic';
import { FullscreenOverlay } from '../../components/layout/FullscreenOverlay';
import { DesignFrame, type DesignFrameHandle } from './DesignFrame';
import { ViewerChromeButtons, useViewerChrome } from './studio/Gallery';
import { useCardPage } from './useDesign';
import {
  DEVICE_SIZES, cardFor, commentSize, drawWidth, layoutAt, fmt, followGo, frameChrome, frameOf, pinToPoint, playOrder, pointToPin,
  screenOf, screenTitle, sizeOfWidth, type DesignStateDto, type DesignView, type DeviceSize, type ProtoMessage,
} from './designModel';

/** An element's size, kept current; a callback ref, so a remounted element (a portal) is followed. */
export function useBox<T extends HTMLElement>(): [(el: T | null) => void, { w: number; h: number }] {
  const [el, setEl] = useState<T | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    if (!el) return undefined;
    const read = () => setBox((b) => (b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }));
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  }, [el]);
  return [setEl, box];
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
function MoonGlyph() {
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden><path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z" /></svg>;
}

/** Keys belong to a text field (one function, so the chrome's key listener is bound once). */
const typingIn = (el: EventTarget | null): boolean => { const n = el as HTMLElement | null; return !!n && (/^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName) || n.isContentEditable); };

export interface StageProps {
  state: DesignStateDto;
  flow: string;
  screenKey: string;
  mode: 'page' | 'proto';
  commenting: boolean;
  setCommenting: (on: boolean) => void;
  theme: 'light' | 'dark';
  setTheme: (t: 'light' | 'dark') => void;
  go: (v: DesignView) => void;
  /** The head bar's right side (the page's element): the stage draws its controls there. */
  barSlot: HTMLElement | null;
  /** A phone or a narrow pane: the prototype goes full screen, the comments become a sheet. */
  narrow: boolean;
}

/** A draft comment: where it was clicked, what is typed, and why the last post failed. */
interface Draft { x: number; y: number; text: string; busy: boolean; error: string | null }

export function ScreenStage({ state, flow, screenKey, mode, commenting, setCommenting, theme, setTheme, go, barSlot, narrow }: StageProps) {
  const { bus, isActive, vault } = useVault();
  const { t } = useI18n();
  const found = screenOf(state, flow, screenKey);
  const screen = found?.screen ?? null;
  const own = sizeOfWidth(screen?.size?.[0]);
  const [picked, setPicked] = useState<DeviceSize | null>(null);
  // The sizes this screen is really drawn at (owner, 2026-12-09: Tablet showed the phone, taller):
  // its own and its device layouts. Another size is never offered as a stretched phone.
  const drawnAt = DEVICE_SIZES.filter((s) => s === own || (s !== 'phone' && !!screen?.devices?.[s]));
  const size = picked && drawnAt.includes(picked) ? picked : own;
  // Blocker 11: the chosen device's layout of this screen when it has one (one frame, device pills).
  const shownLayout = screen ? (layoutAt(screen, size) ?? screen) : null;
  const card = shownLayout ? cardFor(shownLayout, theme) : null;
  const page = useCardPage(flow, card?.id ?? null, state.rev);
  const comments = useBoardComments(flow);
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  // The frame's scroll top (design px): the pin layer moves with the page.
  const [scrollY, setScrollY] = useState(0);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  // Narrow: the comments sheet peeks; a tap on its head (or a new comment) opens it.
  const [sheetOpen, setSheetOpen] = useState(false);
  const frame = useRef<DesignFrameHandle | null>(null);
  const history = useRef<{ flow: string; key: string }[]>([]);
  const [stageRef, box] = useBox<HTMLDivElement>();
  // Full screen: the button or F on any size (the same chrome the image and video viewers use), and a
  // phone's prototype always. The comments column and the bottom bar fold the same way, remembered here.
  const chrome = useViewerChrome(isActive, typingIn);
  const full = (narrow && mode === 'proto') || chrome.full;

  // A new screen: the size it was picked at stays (owner, comment #9), the draft goes.
  // The scroll top resets with the screen; a size switch keeps the same document, so its scroll stays.
  useEffect(() => { setDraft(null); setScrollY(0); }, [flow, screenKey]);
  useEffect(() => { setDraft(null); }, [size]);
  // The mode reaches the frame on a toggle and on every new document (its `dc-proto-ready`).
  const postMode = () => frame.current?.post({ type: 'dc-proto-mode', mode: commenting ? 'comment' : 'nav' });
  useEffect(() => { postMode(); }, [commenting]); // eslint-disable-line react-hooks/exhaustive-deps

  const ids = useMemo(() => new Set([...(screen?.cardIds ?? []), ...Object.values(screen?.devices ?? {}).flatMap((d) => d?.cardIds ?? [])]), [screen]);
  const mine = comments.comments.filter((c) => c.elementId && ids.has(c.elementId));
  const open = mine.filter((c) => !c.resolvedAt);
  const resolved = mine.filter((c) => !!c.resolvedAt);
  const countBy = (s: DeviceSize) => open.filter((c) => commentSize(c, own) === s).length;

  const drawW = screen ? drawWidth(screen, size) : 390;
  const designH = page.data?.size?.[1] ?? 844;
  const frameKind = frameOf(drawW);
  const { bezel, head } = frameChrome(frameKind);
  // Narrow: the sheet's peeking head sits over the stage's foot, so the screen fits above it.
  const sheetPeek = narrow && (mode === 'page' || commenting) ? 60 : 0;
  const fitW = Math.max(120, box.w - (narrow ? 16 : 48) - bezel * 2);
  const fitH = Math.max(160, box.h - (narrow ? 84 : 96) - sheetPeek - bezel * 2 - head);
  const drawnSize = sizeOfWidth(drawW);
  const viewH = drawnSize === 'phone' ? Math.min(designH, 844) : drawnSize === 'tablet' ? 1112 : 900;
  const scale = Math.min(1, fitW / drawW, fitH / viewH);
  // The draft sits on the stage, outside the scaled and clipped screen: unscaled at every size,
  // never wider than the stage, and pulled back inside it near an edge, so Post always shows.
  const deviceRef = useRef<HTMLDivElement>(null);
  const draftBox = (d: Draft) => {
    const dev = deviceRef.current;
    const w = Math.max(120, Math.min(248, box.w - 16));
    const x = (dev?.offsetLeft ?? 0) + bezel + d.x * scale;
    const y = (dev?.offsetTop ?? 0) + bezel + head + (d.y - scrollY) * scale;
    const tall = d.error ? 104 : 52;
    return { width: w, left: Math.max(8, Math.min(x, box.w - w - 8)), top: Math.max(8, Math.min(y, box.h - tall - sheetPeek)) };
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
    if (m.type === 'dc-proto-point') {
      // A new spot keeps what was typed (a failed post's text is never lost to a second click).
      if (commenting) setDraft((d) => (d?.busy ? d : { x: m.x, y: m.y, text: d?.text ?? '', busy: false, error: null }));
      return;
    }
    if (m.type === 'dc-proto-scroll') { setScrollY(m.y); return; }
    if (m.type === 'dc-proto-miss') { if (mode === 'proto') frame.current?.post({ type: 'dc-proto-flash' }); return; }
    if (m.type === 'dc-proto-go' && mode === 'proto') {
      const tgt = followGo(state, flow, m.go);
      if (tgt === 'back') { const prev = history.current.pop(); if (prev) go({ kind: 'proto', ...prev }); return; }
      if (tgt) { history.current.push({ flow, key: screenKey }); go({ kind: 'proto', flow: tgt.flow, key: tgt.key }); }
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
    if (!isActive) return;
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key === 'C' ? 'c' : e.key === 'R' ? 'r' : e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Escape' || k === 'c' || k === 'r') { e.preventDefault(); onKey(k); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  // Post: the draft stays until the server has the comment; a failure keeps the text and says why.
  const leave = async () => {
    const d = draft;
    if (!d || d.busy) return;
    const text = d.text.trim();
    if (!text) { setDraft(null); return; }
    if (!card || !page.data) { setDraft({ ...d, error: t('studio.notReady') }); return; }
    const pin = pointToPin(d, drawW, card, page.data.size, page.data.hasUx);
    setDraft({ ...d, busy: true, error: null });
    try {
      const c = await comments.add({ text, elementId: card.id, ox: pin.ox, oy: pin.oy, size });
      setDraft(null);
      if (c) { setFocusId(c.id); setFilter('open'); setSheetOpen(true); }
    } catch (e) {
      setDraft((cur) => (cur ? { ...cur, busy: false, error: (e as Error).message || t('studio.notReady') } : cur));
    }
  };
  const send = async () => {
    const msg = commentsMessage(flow, open.map((c) => c.id));
    if (!msg || sending) return;
    setSending(true);
    try {
      const r = await sendFromPageAwait(bus, msg, { show: false });
      if (r.accepted) { setSent(fmt(t('studio.sentN'), { n: open.length })); return; }
      // No Super to take it: the same message starts a new chat, never a dead end.
      const ok = vault ? await handOff(bus, vault, `Studio: ${screenTitle(screen!)}`, `${msg}\n\nscreen=${flow}/${screenKey} size=${size}`) : false;
      setSent(ok ? t('std.sentNewChat') : t('studio.notTaken'));
    } catch {
      setSent(t('studio.notTaken'));
    } finally { setSending(false); }
  };

  // The bar: the screen page's actions, or the prototype's (size, Comment, theme). Full screen draws it on the stage.
  const sizeSeg = (<>
    <div className="dsn-seg" role="tablist" aria-label={t('studio.size')}>
      {DEVICE_SIZES.map((s) => (
        <button key={s} type="button" role="tab" aria-selected={size === s} className="dsn-seg-btn" disabled={!drawnAt.includes(s)} title={drawnAt.includes(s) ? undefined : fmt(t('studio.sizeMissing'), { size: t(`studio.size.${s}`).toLocaleLowerCase() })} onClick={() => setPicked(s === own ? null : s)} data-testid={`dsn-size-${s}`}>
          {t(`studio.size.${s}`)}{countBy(s) > 0 ? <span className="dsn-seg-n"> · {countBy(s)}</span> : null}
        </button>
      ))}
    </div>
    {drawnAt.length < DEVICE_SIZES.length && <span className="dsn-meta" data-testid="dsn-size-only">{fmt(t('studio.sizeOnly'), { size: drawnAt.map((s) => t(`studio.size.${s}`).toLocaleLowerCase()).join(' · ') })}</span>}
  </>);
  const commentBtn = (
    <button type="button" className="dsn-btn" data-on={commenting ? '' : undefined} aria-pressed={commenting} onClick={() => setCommenting(!commenting)} title={t('studio.commentKey')} data-testid="dsn-comment">
      <CommentGlyph /> <span className="dsn-btn-label">{t('studio.comment')}</span> {mode === 'page' && open.length > 0 ? <span className="dsn-btn-n">{open.length}</span> : !narrow && <kbd>C</kbd>}
    </button>
  );
  const moon = (
    <button type="button" className="dsn-icon-btn dsn-theme" aria-pressed={theme === 'dark'} title={theme === 'dark' ? t('studio.showLight') : t('studio.showDark')} aria-label={t('studio.themeToggle')} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} data-testid="dsn-theme-toggle">
      <MoonGlyph />
    </button>
  );
  const bar = mode === 'proto' ? <>{sizeSeg}{commentBtn}<span className="dsn-bar-end">{moon}</span>{!narrow && <ViewerChromeButtons c={chrome} narrow t={t} />}</> : (<>
    {commentBtn}
    <button type="button" className="dsn-btn" onClick={() => go({ kind: 'flow', flow })} data-testid="dsn-open-canvas">{t('studio.openCanvas')}</button>
    <button type="button" className="dsn-btn dsn-btn--primary" onClick={() => go({ kind: 'proto', flow, key: screenKey })} data-testid="dsn-present">▷ {t('studio.present')}</button>
    <ViewerChromeButtons c={chrome} narrow={narrow} t={t} />
  </>);

  if (!found || !screen) return <div className="dsn-empty-note">{t('studio.screenGone')}</div>;
  const showPanel = (mode === 'page' || commenting) && (narrow || commenting || (chrome.side && !chrome.full));
  const list = filter === 'open' ? open : resolved;

  const stage = (
    <div className="dsn-stage" data-mode={mode} data-narrow={narrow ? '' : undefined} data-full={full ? '' : undefined} data-testid={full ? 'dsn-proto-full' : undefined}>
      {!full && barSlot && createPortal(bar, barSlot)}
      <div className="dsn-stage-main" ref={stageRef} style={sheetPeek ? { paddingBottom: sheetPeek + 8 } : undefined}>
        {mode === 'page' && <div className="dsn-stage-top">{sizeSeg}</div>}
        {mode === 'proto' && <p className="dsn-hint">{commenting ? t('studio.hintComment') : t('studio.hintTap')}</p>}
        <div ref={deviceRef} className={`dsn-device dsn-device--${frameKind}`} style={{ padding: bezel }} data-testid="dsn-device" data-frame={frameKind}>
          {frameKind === 'window' && <div className="dsn-window-bar" style={{ width: Math.round(drawW * scale) }}><i /><i /><i /></div>}
          <div className="dsn-device-screen" style={{ width: Math.round(drawW * scale), height: Math.round(viewH * scale) }}>
            <DesignFrame ref={frame} page={shownPage} width={drawW} fitW={drawW * scale} fitH={viewH * scale} bridge interactive title={screenTitle(screen)} onMessage={onMessage} />
            <div className="dsn-pins" style={{ transform: `scale(${scale}) translateY(${-scrollY}px)`, width: drawW, height: viewH + scrollY }}>
              {open.map((c, i) => {
                const p = pinOf(c);
                return p ? <button key={c.id} type="button" className="dsn-pin" data-focus={focusId === c.id ? '' : undefined} style={{ left: p.x, top: p.y }} onClick={() => { setFocusId(c.id); setSheetOpen(true); }} aria-label={fmt(t('studio.commentN'), { n: i + 1 })}>{i + 1}</button> : null;
              })}
            </div>
          </div>
        </div>
        {draft && (
          <form className="dsn-draft" style={draftBox(draft)} data-testid="dsn-draft" data-error={draft.error ? '' : undefined} onSubmit={(e) => { e.preventDefault(); void leave(); }}>
            <div className="dsn-draft-row">
              <input name="t" autoFocus placeholder={t('studio.addComment')} aria-label={t('studio.comment')} value={draft.text} disabled={draft.busy}
                onChange={(e) => { const v = e.target.value; setDraft((d) => (d ? { ...d, text: v } : d)); }}
                onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setDraft(null); } }} />
              <button type="submit" aria-label={t('studio.post')} disabled={draft.busy}><SendGlyph /></button>
            </div>
            {draft.error && <p className="dsn-draft-error" role="alert" title={draft.error}>{t('studio.notSent')}</p>}
          </form>
        )}
        {mode === 'proto' && (narrow || chrome.bar) && (
          <div className="dsn-steps">
            <div className="dsn-step-pill">
              <button type="button" onClick={() => step(-1)} disabled={at <= 0} aria-label={t('studio.prev')}>‹</button>
              <span><b>{at + 1}</b> / {order.length}</span>
              <span className="dsn-step-name">{screenTitle(screen)}</span>
              <button type="button" onClick={() => step(1)} disabled={at >= order.length - 1} aria-label={t('studio.next')}>›</button>
            </div>
            {!commenting && <button type="button" className="dsn-icon-btn" onClick={restart} title={t('studio.restart')} aria-label={t('studio.restartLabel')}><RestartGlyph /></button>}
          </div>
        )}
      </div>
      {showPanel && (
        <aside className="dsn-comments" data-testid="dsn-comments" data-sheet={narrow ? '' : undefined} data-open={narrow ? String(sheetOpen) : undefined}>
          <div className="dsn-comments-head">
            {narrow
              ? <button type="button" className="dsn-sheet-toggle" aria-expanded={sheetOpen} onClick={() => setSheetOpen(!sheetOpen)} title={sheetOpen ? t('studio.hideComments') : t('studio.showComments')} data-testid="dsn-sheet-toggle">
                  <span className="dsn-sheet-grip" aria-hidden /><span className="dsn-sheet-title">{t('studio.comments')}</span><span className="dsn-meta">{fmt(t('studio.openN'), { n: open.length })}</span>
                </button>
              : <h3>{t('studio.comments')}</h3>}
            {(!narrow || sheetOpen) && (
              <div className="dsn-seg">
                <button type="button" className="dsn-seg-btn" aria-selected={filter === 'open'} onClick={() => setFilter('open')}>{fmt(t('studio.openN'), { n: open.length })}</button>
                <button type="button" className="dsn-seg-btn" aria-selected={filter === 'resolved'} onClick={() => setFilter('resolved')}>{fmt(t('studio.resolvedN'), { n: resolved.length })}</button>
              </div>
            )}
          </div>
          <div className="dsn-comments-list">
            {list.length === 0 && <p className="dsn-hint">{filter === 'open' ? t('studio.noOpen') : t('studio.noResolved')}</p>}
            {list.map((c, i) => {
              const cs = commentSize(c, own);
              const other = cs !== size;
              return (
                <article key={c.id} className="dsn-thread" data-focus={focusId === c.id ? '' : undefined} data-other={other ? '' : undefined}
                  onClick={() => { setFocusId(c.id); if (other) setPicked(cs === own ? null : cs); }}>
                  <div className="dsn-thread-head"><span className="dsn-avatar">{c.author.charAt(0).toUpperCase()}<i>{i + 1}</i></span><b>{c.author}</b><time>{new Date(c.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></div>
                  <p>{c.text}</p>
                  <div className="dsn-thread-meta">{fmt(t('studio.onScreen'), { screen: screenTitle(screen) })} <span className="dsn-chip">{t(`studio.size.${cs}`)}</span>
                    {!c.resolvedAt && <button type="button" className="dsn-link" onClick={(e) => { e.stopPropagation(); void comments.act(c.id, 'resolve'); }}>{t('studio.resolve')}</button>}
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
              {open.length === 1 ? t('studio.sendOne') : fmt(t('studio.sendN'), { n: open.length })}
            </button>
            <p className="dsn-hint">{sent ?? t('studio.answersHint')}</p>
          </div>
        </aside>
      )}
    </div>
  );
  // Full screen: the app's overlay, inside this project's instance (a hidden project hides it too).
  // Its Esc and close step back as Esc does here: the draft, then comment mode, then the screen page.
  return full
    ? <FullscreenOverlay label={screenTitle(screen)} actions={<div className="dsn-full-actions">{bar}</div>} onClose={() => (chrome.full ? chrome.setFull(false) : onKey('Escape'))}>{stage}</FullscreenOverlay>
    : stage;
}
