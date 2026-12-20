/**
 * One Studio image or video (plan studio-video C2, C3, C8; criteria 8-11, 21): the version in the
 * middle, the version strip below, the comments on the right. C (or Comment) starts a comment: a
 * click leaves a point, a drag a region, both on the version shown and, on a video, at its second.
 * A video plays its last render with sound; Space, ← → (a frame), Shift+← → (a second), the range
 * scrubs, the numbered marks seek. "Send N open comments to Claude" hands them over in one message.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useApi, useVault } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { useBoardComments, noteCommentsRev, type BoardComment } from '../../../hooks/useBoardComments';
import { LoadingSkeleton } from '../../../components/common/LoadingSkeleton';
import { publishPageDetail, studioPlace } from '../../../lib/pageContext';
import { useBox } from '../ScreenStage';
import { fmt, type DesignView } from '../designModel';
import {
  commentSecond, dragRegion, fitSize, onFrame, regionOf, seekTarget, stepTime, storedT, timeLabel, timeMarks, toStage, toVersionPx, DEFAULT_FPS, type Box, type Size,
} from './assetComments';
import { mediaUrl, revealAssetFile, useAsset, useStudioRefresh, type AssetState, type VersionRow, type ViewButton } from './studioApi';
import { StateBlock, whenLabel } from './LibraryPage';
import { askAboutAsset } from './StudioAsk';
import { DownloadGlyph, FolderGlyph, SpinnerGlyph } from './ViewerGlyphs';
import { EditBarHandle, ViewerChromeButtons, markSeen, useViewerChrome } from './Gallery';
import { LayersView } from './LayersView';
import { CommentOverlay } from './CommentOverlay';
import { CommentGlyph, SendCommentsButton, ThreadStatus, useSendComments } from './CommentsPanel';
import { LiveMix, type MixState } from './liveMix';
import { ZoomControl } from './ZoomControl';
import { revealLabel } from '../../../lib/reveal';
import { usePanZoom, type View } from '../../../components/layout/usePanZoom';
import { useEscCancel } from './useEscCancel';

const FIT: View = { scale: 1, x: 0, y: 0 };
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 8;
const ZOOM_STEP = 1.25;

interface Draft { at: { x: number; y: number }; box: Box | null; pt: { x: number; y: number }; t?: number; text: string; busy: boolean; error: string | null }

const versionName = (a: Pick<AssetState, 'kind'>, v: Pick<VersionRow, 'n' | 'file'>): string => {
  const p = /^([a-z]+)\d/.exec(v.file ?? '')?.[1] ?? (a.kind === 'video' ? 'r' : 'v');
  return `${p}${v.n}`;
};

function SendGlyph() {
  return <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>;
}

/** Keys belong to a text field; a scrubber, checkbox or button with focus still lets the player's keys through. */
const NOT_TEXT = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file']);
const typing = (el: EventTarget | null): boolean => {
  const n = el as HTMLElement | null;
  if (!n) return false;
  if (n.tagName === 'INPUT') return !NOT_TEXT.has((n as HTMLInputElement).type);
  return n.tagName === 'TEXTAREA' || n.tagName === 'SELECT' || n.isContentEditable;
};

export function AssetPage({ slug, comment, go, barSlot, narrow }: { slug: string; comment?: string; go: (v: DesignView) => void; barSlot: HTMLElement | null; narrow: boolean }) {
  const asset = useAsset(slug);
  const { t } = useI18n();
  const a = asset.data;
  if (!a) {
    return asset.isError
      ? <div className="std-state" data-testid="std-asset-missing"><h2>{t('std.assetGone')}</h2><p>{(asset.error as Error).message}</p><button type="button" className="dsn-btn" onClick={() => go({ kind: 'library', filter: 'all' })}>{t('std.backToLibrary')}</button></div>
      : <LoadingSkeleton shape="canvas" label={t('studio.loading')} />;
  }
  return <AssetBody key={slug} a={a} barSlot={barSlot} narrow={narrow} openAt={comment} />;
}

function AssetBody({ a, barSlot, narrow, openAt }: { a: AssetState; barSlot: HTMLElement | null; narrow: boolean; openAt?: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const { vault, bus, isActive } = useVault();
  const { t } = useI18n();
  const refresh = useStudioRefresh();
  const slug = a.slug;
  const comments = useBoardComments(slug);
  const [shownN, setShownN] = useState<number | null>(null);
  const latest = a.versions[a.versions.length - 1] ?? null;
  const base = a.versions.find((v) => v.n === a.current) ?? latest;
  const shown = a.versions.find((v) => v.n === shownN) ?? base;
  const [mode, setMode] = useState<'watch' | 'layers'>('watch');
  const [commenting, setCommenting] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  useEscCancel(!!draft, () => setDraft(null));
  const [focusId, setFocusId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  const [error, setError] = useState<string | null>(null);
  const [layer, setLayer] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // The video clock, read from the element.
  const video = useRef<HTMLVideoElement | null>(null);
  const [now, setNow] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [natural, setNatural] = useState<Size | null>(null);
  const fps = a.layers?.timeline?.fps ?? DEFAULT_FPS;
  const chrome = useViewerChrome(isActive, typing);
  const [mix, setMix] = useState<MixState>({ muted: new Set(), solo: new Set() });
  const mixer = useRef<LiveMix | null>(null);

  // His place, for every chat's place chip (Part 4, blocker 6): the asset, the version shown, the
  // second (only while paused, so playing does not churn the chip) and the comment in focus.
  // Each viewer its own key: the Studio page and a stage card may show two assets at once.
  const placeKey = `studio-place-${useId()}`;
  const placeT = a.kind === 'video' && !playing ? Math.round(now) : null;
  useEffect(() => {
    publishPageDetail(bus, placeKey, { page: 'design', place: studioPlace({ slug, version: shown?.n ?? null, t: placeT, comment: focusId }) });
    return () => publishPageDetail(bus, placeKey, null);
  }, [bus, placeKey, slug, shown?.n, placeT, focusId]);

  // A new version arrives (a render finished, Claude added one): the newest shows unless he picked one.
  const lastN = latest?.n ?? null;
  const seen = useRef(lastN);
  useEffect(() => { if (lastN !== seen.current) { seen.current = lastN; setShownN(null); } }, [lastN]);
  // `studio version current` moved the pin: the pinned version shows again.
  const pin = useRef(a.current);
  useEffect(() => { if (a.current !== pin.current) { pin.current = a.current; setShownN(null); } }, [a.current]);
  // Opened here: the newest version is seen, so it leaves "Seni bekleyen".
  useEffect(() => { if (lastN !== null) markSeen(slug, lastN); }, [slug, lastN]);

  // Agent replies, another window: the comments follow the board's rev (only while this project is on screen).
  useEffect(() => {
    if (!isActive) return undefined;
    let live = true;
    const id = window.setInterval(() => {
      void api.get<{ commentsRev?: string }>(`/whiteboards/${encodeURIComponent(slug)}/rev`).then((r) => { if (live) noteCommentsRev(qc, slug, r.commentsRev); }).catch(() => {});
    }, 3000);
    return () => { live = false; window.clearInterval(id); };
  }, [api, qc, slug, isActive]);

  const open = comments.comments.filter((c) => !c.resolvedAt);
  const resolved = comments.comments.filter((c) => !!c.resolvedAt);
  const numberOf = useMemo(() => new Map(open.map((c, i) => [c.id, i + 1])), [open]);
  const own: Size | null = shown?.size ? { w: shown.size[0], h: shown.size[1] } : natural;
  const sizeOf = useCallback((n: number | undefined): Size | undefined => {
    const v = a.versions.find((x) => x.n === n);
    return v?.size ? { w: v.size[0], h: v.size[1] } : undefined;
  }, [a.versions]);

  // The stage: the version fitted into what is left of the pane.
  const [stageRef, stageBox] = useBox<HTMLDivElement>();
  const reserve = a.kind === 'video' ? 64 : 0;
  // Memoised: the zoom hook and the key handlers below depend on its identity, a new object per render re-attaches them all.
  const ownW = own?.w; const ownH = own?.h;
  const drawn: Size = useMemo(() => (ownW && ownH ? fitSize({ w: ownW, h: ownH }, { w: Math.max(0, stageBox.w - 32), h: Math.max(0, stageBox.h - 24 - reserve) }) : { w: 0, h: 0 }), [ownW, ownH, stageBox.w, stageBox.h, reserve]);

  // Zoom and pan (the viewers' shared hook): a pinch, Ctrl/Cmd + wheel, two-finger scroll and a drag
  // move the canvas as one piece, so pins and boxes stay on the same spot of the asset at any zoom.
  const boxEl = useRef<HTMLDivElement | null>(null);
  const setBoxEl = useCallback((el: HTMLDivElement | null) => { boxEl.current = el; stageRef(el); }, [stageRef]);
  const pz = usePanZoom({
    stageRef: boxEl, content: drawn.w > 0 ? drawn : null, stage: stageBox.w > 0 ? stageBox : null,
    minScale: ZOOM_MIN, maxScale: ZOOM_MAX, wheel: 'pan', fit: FIT, enabled: !!shown,
  });
  const { view, setView, zoomAround } = pz;
  const actual = own && drawn.w > 0 ? Math.max(1, own.w / drawn.w) : 1;
  const zoomed = Math.abs(view.scale - 1) > 0.01;
  // Space held: a ref for the handlers and state so the layer redraws when it goes down and up.
  const space = useRef(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const toActual = (cx?: number, cy?: number) => zoomAround(() => (Math.abs(view.scale - actual) < 0.01 ? 1 : actual), cx, cy);

  // Live mix: built for the video and its audio layers, torn down when it goes. A mixer built again
  // (a layer write, another version, a new render) starts from the mix on screen, so what is shown
  // pressed is what is heard.
  const mixNow = useRef(mix);
  mixNow.current = mix;
  useEffect(() => {
    const v = video.current;
    const tl = a.layers?.timeline;
    if (!v || !tl) return undefined;
    const m = new LiveMix(v, tl.layers, a.layers?.audio ?? {}, tl.fps);
    mixer.current = m;
    m.set(mixNow.current);
    return () => { m.stop(); mixer.current = null; };
  }, [a.layers, shown?.n]);
  useEffect(() => { mixer.current?.set(mix); }, [mix]);

  const seek = useCallback((sec: number, pause = true) => {
    const v = video.current;
    if (!v) return;
    if (pause) v.pause();
    v.currentTime = Math.min(Math.max(0, sec), v.duration || sec);
    setNow(v.currentTime);
  }, []);
  const toggle = useCallback(() => {
    const v = video.current;
    if (!v) return;
    if (v.paused) { setDraft(null); void v.play().catch(() => undefined); } else v.pause();
  }, []);

  const startComment = useCallback((on: boolean) => {
    setCommenting(on);
    if (!on) setDraft(null);
    else video.current?.pause();
  }, []);

  // Space held is let go when this viewer stops listening (another project, another asset).
  useEffect(() => () => { space.current = false; setSpaceDown(false); }, [isActive, a.kind]);

  // Keys: Space plays, ← → a frame, Shift a second, C comments, Esc steps back. Only the project on
  // screen listens: a hidden one never plays or swallows a key.
  useEffect(() => {
    if (!isActive) return undefined;
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !typing(e.target)) {
        if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomAround((s) => s * ZOOM_STEP); return; }
        if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomAround((s) => s / ZOOM_STEP); return; }
        if (e.key === '0') { e.preventDefault(); setView(FIT); return; }
      }
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '1') { e.preventDefault(); zoomAround(() => actual); return; }
      if (e.key === 'Escape') { if (draft) setDraft(null); else if (commenting) setCommenting(false); return; }
      if (e.key === 'c' || e.key === 'C') { e.preventDefault(); startComment(!commenting); return; }
      if (a.kind !== 'video' || !video.current) return;
      if (e.key === ' ') { e.preventDefault(); toggle(); return; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const v = video.current;
        seek(stepTime(v.currentTime, e.key === 'ArrowLeft' ? -1 : 1, { shift: e.shiftKey, fps, duration: v.duration || duration }));
      }
    };
    // Space held pans a picture even in comment mode (a video keeps Space for play).
    const down = (e: KeyboardEvent) => { if (e.key === ' ' && a.kind === 'image' && !typing(e.target) && !(e.target as HTMLElement | null)?.closest?.('button, a')) { space.current = true; setSpaceDown(true); e.preventDefault(); } };
    const up = (e: KeyboardEvent) => { if (e.key === ' ') { space.current = false; setSpaceDown(false); } };
    window.addEventListener('keydown', on);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', on); window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [a.kind, actual, commenting, draft, duration, fps, seek, setView, startComment, toggle, isActive, zoomAround]);

  // Drawing a comment (the shared layer, D7 takvim): a drag is a region, a click is a point.
  const onPick = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    if (!own) return;
    const box = dragRegion(from, to, drawn, own);
    const pt = box ? { x: box.x, y: box.y } : toVersionPx(from, drawn, own);
    const at = box ? { x: Math.max(from.x, to.x), y: Math.max(from.y, to.y) } : from;
    setDraft((d) => ({ at, box, pt, t: a.kind === 'video' ? (video.current?.currentTime ?? now) : undefined, text: d?.text ?? '', busy: false, error: null }));
  };

  const leave = async () => {
    const d = draft;
    if (!d || d.busy || !shown) return;
    const text = d.text.trim();
    if (!text) { setDraft(null); return; }
    setDraft({ ...d, busy: true, error: null });
    try {
      const c = await comments.add({
        text, x: d.pt.x, y: d.pt.y, version: shown.n,
        ...(d.box ? { w: d.box.w, h: d.box.h } : {}),
        ...(typeof d.t === 'number' ? { t: storedT(d.t) } : {}),
        ...(layer && mode === 'layers' ? { layer } : {}),
      });
      setDraft(null);
      if (c) { setFocusId(c.id); setFilter('open'); setSheetOpen(true); }
    } catch (e) {
      setDraft((cur) => (cur ? { ...cur, busy: false, error: (e as Error).message || t('std.notSent') } : cur));
    }
  };

  // A comment on another render: its source loads first (which resets the clock to 0), then the
  // player goes to the comment's second, so the wait is held here until the new source is ready.
  const pendingSeek = useRef<number | null>(null);
  const focus = (c: BoardComment) => {
    setFocusId(c.id);
    const sec = a.kind === 'video' ? commentSecond(c) : undefined;
    const target = typeof sec === 'number' ? seekTarget(sec, fps) : null;
    if (typeof c.version === 'number' && c.version !== shown?.n && a.versions.some((v) => v.n === c.version)) {
      video.current?.pause();
      pendingSeek.current = target;
      setShownN(c.version === base?.n ? null : c.version);
      return;
    }
    // The player not ready yet (opened from a chat card): seek once its metadata arrives.
    if (target !== null && (!video.current || video.current.readyState < 1)) { pendingSeek.current = target; return; }
    if (target !== null) seek(target);
  };

  // Opened from a sent-comments card in a chat: that comment in focus (its version, its second),
  // its thread shown, once per comment asked for.
  const openedAt = useRef<string | null>(null);
  useEffect(() => {
    if (!openAt || openedAt.current === openAt) return;
    const c = comments.comments.find((x) => x.id === openAt);
    if (!c) return;
    openedAt.current = openAt;
    setFilter(c.resolvedAt ? 'resolved' : 'open');
    setSheetOpen(true);
    focus(c);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the comment it waits for arrives
  }, [openAt, comments.comments]);

  const landedAt = latest?.at ? Date.parse(latest.at) : null;
  const sender = useSendComments(slug, a.title, '', (msg) => (vault ? askAboutAsset(bus, vault, slug, a.title, msg) : Promise.resolve(false)), 'asset', undefined, Number.isFinite(landedAt) ? landedAt : null);

  const render = async (kind: 'preview' | 'export' = 'preview') => {
    setError(null);
    try { await api.ownerPost(`/studio/assets/${encodeURIComponent(slug)}/render`, { kind }); await refresh(); } catch (e) { setError((e as Error).message); }
  };
  const ask = (line: string) => { if (vault) void askAboutAsset(bus, vault, slug, a.title, line); };
  // "Claude'a sor": a new chat with the place he is on (version, second, region) and the focused
  // comment as the prompt. Claude states the cost; his "yap" in that chat is the approval.
  const askHere = () => {
    const c = open.find((x) => x.id === focusId) ?? null;
    const r = c ? regionOf(c) : null;
    const sec = a.kind === 'video' ? (c ? commentSecond(c) : video.current?.currentTime ?? now) : undefined;
    const place = [
      shown ? `version=${versionName(a, shown)}` : null,
      typeof sec === 'number' ? `t=${timeLabel(sec, true)}` : null,
      r ? `region=${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)}x${Math.round(r.h)}` : null,
      c ? `comment=${c.id}` : null,
    ].filter(Boolean).join(' ');
    ask(`${c ? c.text : t('std.askDefault')}\n\n${t('std.askPlace')}: ${place || '-'}`);
  };
  const onAction = (b: ViewButton) => {
    if (b.action === 'render' || b.action === 'retry') void render();
    else if (b.action === 'open-generate') askHere();
    else if (b.action === 'copy-fix') void navigator.clipboard?.writeText(a.asset.fix ?? '').catch(() => {});
    else if (b.action === 'ask-claude') ask(`${a.copy.title}. ${a.copy.body}`);
  };

  // The head bar: version, Watch | Layers, Comment, Ask Claude, then icons (Finder, Render, comments column, full screen). The edit bar's own handle sits at the foot.
  const bar = (
    <>
      {shown && <span className="dsn-chip" data-testid="std-version-chip">{versionName(a, shown)} · {whenLabel(shown.at, t)}</span>}
      {a.kind === 'video' && (
        <div className="dsn-seg" role="tablist" aria-label={t('std.view')}>
          {(['watch', 'layers'] as const).map((m) => <button key={m} type="button" role="tab" className="dsn-seg-btn" aria-selected={mode === m} onClick={() => setMode(m)} data-testid={`std-mode-${m}`}>{t(`std.mode.${m}`)}</button>)}
        </div>
      )}
      <button type="button" className="dsn-btn" data-on={commenting ? '' : undefined} aria-pressed={commenting} onClick={() => startComment(!commenting)} disabled={!shown} title={t('studio.commentKey')} data-testid="std-comment">
        <CommentGlyph /> <span className="dsn-btn-label">{t('studio.comment')}</span> {open.length > 0 ? <span className="dsn-btn-n">{open.length}</span> : !narrow && <kbd>C</kbd>}
      </button>
      <button type="button" className="dsn-btn" onClick={askHere} title={t('std.askClaudeHint')} data-testid="std-ask-claude">{t('std.askClaude')}</button>
      {shown && !a.phone && (
        <button type="button" className="dsn-icon-btn" onClick={() => { setError(null); void revealAssetFile(api, slug, shown.n).then((err) => { if (err) setError(err); }); }} title={revealLabel()} aria-label={revealLabel()} data-testid="std-reveal"><FolderGlyph /></button>
      )}
      {a.kind === 'video' && a.canRender && (
        <button type="button" className="dsn-icon-btn" onClick={() => void render()} disabled={a.view === 'rendering'} aria-busy={a.view === 'rendering'} aria-label={a.view === 'rendering' ? t('std.rendering') : t('std.render')} title={a.view === 'rendering' ? t('std.rendering') : `${t('std.render')}${a.project ? ` · ${a.project.path} · ${a.project.composition}` : ''}`} data-testid="std-render">
          {a.view === 'rendering' ? <SpinnerGlyph /> : <DownloadGlyph />}
        </button>
      )}
      <ViewerChromeButtons c={chrome} narrow={narrow} t={t} />
    </>
  );

  const list = filter === 'open' ? open : resolved;
  const onThisVersion = (c: BoardComment) => (typeof c.version !== 'number' || c.version === shown?.n) && (a.kind !== 'video' || (!playing && onFrame(c, now)));
  const marks = a.kind === 'video' ? timeMarks(open, duration) : [];
  const shownMedia = shown ? mediaUrl(vault, shown.url) : null;
  const noVersion = !shown;

  const stage: ReactNode = noVersion
    ? <StateBlock copy={a.copy} onAction={onAction} disabled={a.phone && a.copy.buttons.some((b) => b.action === 'render') ? a.phone : null} />
    : (
      <div className="std-stage-wrap">
        <div className="std-canvas" style={{ width: drawn.w, height: drawn.h, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, ['--zi' as string]: String(1 / view.scale) }} data-testid="std-canvas" data-scale={view.scale.toFixed(3)}>
          {a.kind === 'image'
            ? <img src={shownMedia!} alt={a.title} draggable={false} onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
            : <video ref={video} src={shownMedia!} playsInline preload="auto" data-testid="std-video"
                onLoadedMetadata={(e) => { setDuration(e.currentTarget.duration || 0); setNatural({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight }); const p = pendingSeek.current; pendingSeek.current = null; if (p !== null) seek(p); else setNow(e.currentTarget.currentTime); }}
                onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)} onSeeked={(e) => setNow(e.currentTarget.currentTime)}
                onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />}
          <CommentOverlay commenting={commenting && !!own && !spaceDown} scale={view.scale} busy={draft?.busy} onPick={onPick} onMark={(id) => { const c = open.find((x) => x.id === id); if (c) focus(c); }}
            draftBox={draft?.box && own ? toStage(draft.box, drawn, own) : null}
            marks={own ? open.filter(onThisVersion).map((c) => {
              const n = numberOf.get(c.id) ?? 0;
              const r = regionOf(c);
              const b = toStage(r ?? { x: c.x, y: c.y, w: 0, h: 0 }, drawn, own, sizeOf(c.version));
              return { id: c.id, n, x: b.x, y: b.y, ...(r ? { w: b.w, h: b.h } : {}), focus: focusId === c.id, work: sender.of(c) === 'working', label: fmt(t('studio.commentN'), { n }) };
            }) : []} />
          {draft && (
            <form className="dsn-draft std-draft" style={{ left: Math.min(draft.at.x + 8, Math.max(0, drawn.w - 260)), top: Math.min(draft.at.y + 8, Math.max(0, drawn.h - 48)) }} data-testid="std-draft" data-error={draft.error ? '' : undefined} onSubmit={(e) => { e.preventDefault(); void leave(); }}>
              <div className="dsn-draft-row">
                {typeof draft.t === 'number' && <span className="dsn-meta">{timeLabel(draft.t, true)}</span>}
                <input autoFocus placeholder={draft.box ? t('std.regionComment') : t('studio.addComment')} aria-label={t('studio.comment')} value={draft.text} disabled={draft.busy}
                  onChange={(e) => { const v = e.target.value; setDraft((d) => (d ? { ...d, text: v } : d)); }}
                  />
                <button type="submit" aria-label={t('studio.post')} disabled={draft.busy}><SendGlyph /></button>
              </div>
              {draft.error && <p className="dsn-draft-error" role="alert" title={draft.error}>{t('std.notSent')}</p>}
            </form>
          )}
        </div>
        {a.kind === 'video' && (
          <VideoTransport now={now} duration={duration} playing={playing} marks={marks} focusId={focusId}
            onToggle={toggle} onSeek={(s) => seek(s, false)} onMark={(id) => { const c = open.find((x) => x.id === id); if (c) focus(c); }}
            live={mix.muted.size > 0 || mix.solo.size > 0} />
        )}
      </div>
    );

  const panel = chrome.full || (!narrow && !chrome.side) ? null : (
      <aside className="dsn-comments" data-testid="std-comments" data-sheet={narrow ? '' : undefined} data-open={narrow ? String(sheetOpen) : undefined}>
        <div className="dsn-comments-head">
          {narrow
            ? <button type="button" className="dsn-sheet-toggle" aria-expanded={sheetOpen} onClick={() => setSheetOpen(!sheetOpen)} data-testid="std-sheet-toggle">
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
          {list.length === 0 && <p className="dsn-hint">{filter === 'open' ? (a.kind === 'video' ? t('std.noOpenVideo') : t('std.noOpenImage')) : t('studio.noResolved')}</p>}
          {list.map((c, i) => {
            const v = a.versions.find((x) => x.n === c.version);
            const other = typeof c.version === 'number' && c.version !== shown?.n;
            return (
              <article key={c.id} className="dsn-thread" data-work={sender.of(c) ?? undefined} data-focus={focusId === c.id ? '' : undefined} data-other={other ? '' : undefined} onClick={() => focus(c)} data-testid={`std-thread-${c.id}`}>
                <div className="dsn-thread-head"><span className="dsn-avatar">{c.author.charAt(0).toUpperCase()}<i>{filter === 'open' ? i + 1 : '·'}</i></span><b>{c.author}</b><time>{new Date(c.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></div>
                <p>{c.text}</p>
                <div className="dsn-thread-meta">
                  {typeof c.t === 'number' && <span className="dsn-chip">{timeLabel(commentSecond(c) ?? 0)}</span>}
                  {v && <span className="dsn-chip">{fmt(t('std.onVersion'), { v: versionName(a, v) })}</span>}
                  {regionOf(c) && <span className="dsn-chip">{t('std.region')}</span>}
                  {c.layer && <span className="dsn-chip">{c.layer}</span>}
                  <ThreadStatus s={sender.of(c)} />
                  {!c.resolvedAt && <button type="button" className="dsn-link" onClick={(e) => { e.stopPropagation(); void comments.act(c.id, 'resolve'); }}>{t('studio.resolve')}</button>}
                </div>
                {c.replies.map((r) => <div key={r.id} className="dsn-reply"><b>{r.by === 'agent' ? 'Claude' : r.author}</b><p>{r.text}</p></div>)}
              </article>
            );
          })}
        </div>
        <SendCommentsButton open={open} send={sender} testId="std-send-comments" landedName={latest ? versionName(a, latest) : undefined} />
      </aside>
    );

  // A drag pans, except in comment mode (it draws there) unless Space is held on a picture.
  const stageHandlers = {
    ...pz.handlers,
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if ((commenting && !space.current) || (e.target as HTMLElement).closest('button, input, form, .std-transport')) return;
      pz.handlers.onPointerDown?.(e);
    },
    // The pan holds the pointer, so a click lands on the stage: a click on the video still plays it.
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      const v = video.current;
      if (!v || commenting || pz.pressMoved() || (e.target as HTMLElement).closest('button, input, form, .std-transport')) return;
      const r = v.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) toggle();
    },
  };

  return (
    <div className="dsn-stage std-asset" data-kind={a.kind} data-narrow={narrow ? '' : undefined} data-max={chrome.full ? '' : undefined} data-testid="std-asset">
      {barSlot && !chrome.full && createPortal(bar, barSlot)}
      {chrome.full && <div className="std-full-bar"><ViewerChromeButtons c={chrome} narrow t={t} /></div>}
      <div className="dsn-stage-main std-main" style={narrow ? { paddingBottom: 68 } : undefined}>
        {(a.view === 'rendering' || a.view === 'failed' || a.view === 'problem') && shown && (
          <div className="std-banner" data-state={a.view} data-testid={`std-banner-${a.view}`}>
            <b>{a.copy.title}</b><span>{a.copy.body}</span>
            {a.view === 'rendering' && typeof a.job?.progress === 'number' && <span className="std-progress"><i style={{ width: `${Math.round(a.job.progress * 100)}%` }} /></span>}
            {a.copy.buttons.map((b) => <button key={b.action} type="button" className={`dsn-btn${b.primary ? ' dsn-btn--primary' : ''}`} disabled={!!a.phone && (b.action === 'retry' || b.action === 'render')} onClick={() => onAction(b)}>{b.label}</button>)}
          </div>
        )}
        {error && <p className="dsn-error" role="alert">{error}</p>}
        {a.phone && !chrome.full && <div className="std-phone-ask" data-testid="std-phone-line"><button type="button" className="dsn-btn dsn-btn--primary" onClick={askHere}>{t('std.askClaude')}</button></div>}
        <div className="std-stage-box" ref={setBoxEl} data-zoomed={zoomed ? '' : undefined} data-grabbing={pz.grabbing && zoomed ? '' : undefined} data-testid="std-stage-box"
          {...stageHandlers}
          onDoubleClick={(e) => { if (commenting || !shown) return; if (zoomed) setView(FIT); else toActual(e.clientX, e.clientY); }}>
          {stage}
          {!noVersion && own && (
            <ZoomControl percent={Math.round(view.scale * (drawn.w > 0 && own ? drawn.w / own.w : 1) * 100)} fitted={!zoomed}
              canOut={view.scale > ZOOM_MIN + 1e-3} canIn={view.scale < ZOOM_MAX - 1e-3}
              onOut={() => zoomAround((s) => s / ZOOM_STEP)} onIn={() => zoomAround((s) => s * ZOOM_STEP)} onFit={() => setView(FIT)} onPercent={() => toActual()} />
          )}
        </div>
        {mode === 'layers' && a.kind === 'video' && a.layers && chrome.bar && !chrome.full && (
          <LayersView a={a} layers={a.layers} now={now} duration={duration || (a.layers.timeline ? a.layers.timeline.durationInFrames / a.layers.timeline.fps : 0)}
            selected={layer} onSelect={setLayer} mix={mix} setMix={setMix} onSeek={(s) => seek(s)} onAsk={ask} />
        )}
        {a.versions.length > 0 && chrome.bar && !chrome.full && <VersionStrip a={a} shownN={shown?.n ?? null} onPick={(n) => { setDraft(null); setShownN(n === base?.n ? null : n); }} vault={vault ?? null} />}
        {!narrow && !chrome.full && (a.versions.length > 0 || (mode === 'layers' && !!a.layers)) && <EditBarHandle c={chrome} t={t} />}
      </div>
      {panel}
    </div>
  );
}

function VideoTransport({ now, duration, playing, marks, focusId, onToggle, onSeek, onMark, live }: {
  now: number; duration: number; playing: boolean; marks: ReturnType<typeof timeMarks>; focusId: string | null;
  onToggle: () => void; onSeek: (s: number) => void; onMark: (id: string) => void; live: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="std-transport" data-testid="std-transport">
      <button type="button" className="dsn-icon-btn std-play" onClick={onToggle} aria-label={playing ? t('std.pause') : t('std.play')} data-testid="std-play">
        {playing ? <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M4 3h3v10H4zM9 3h3v10H9z" fill="currentColor" /></svg> : <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M4 2.5v11l9-5.5z" fill="currentColor" /></svg>}
      </button>
      <span className="std-time" data-testid="std-time">{timeLabel(now, true)} / {timeLabel(duration)}</span>
      <div className="std-scrub">
        <input type="range" min={0} max={duration || 0} step={0.01} value={Math.min(now, duration || 0)} onChange={(e) => onSeek(Number(e.target.value))} aria-label={t('std.scrub')} data-testid="std-range" />
        {marks.map((m) => (
          <button key={m.id} type="button" className="std-mark" data-focus={focusId === m.id ? '' : undefined} style={{ left: `${m.left}%` }} onClick={() => onMark(m.id)} title={timeLabel(m.t, true)} aria-label={fmt(t('studio.commentN'), { n: m.n })} data-testid={`std-mark-${m.n}`}>{m.n}</button>
        ))}
      </div>
      {live && <span className="dsn-chip std-live" data-testid="std-live-mix">{t('std.liveMix')}</span>}
    </div>
  );
}

function VersionStrip({ a, shownN, onPick, vault }: { a: AssetState; shownN: number | null; onPick: (n: number) => void; vault: string | null }) {
  const { t } = useI18n();
  return (
    <div className="std-versions" role="list" aria-label={t('std.versions')} data-testid="std-versions">
      {[...a.versions].reverse().map((v) => {
        const thumb = v.poster ?? (a.kind === 'image' ? v.url : null);
        return (
          <button key={v.n} type="button" role="listitem" className="std-version" aria-current={v.n === shownN ? 'true' : undefined} onClick={() => onPick(v.n)} title={v.prompt ?? undefined} data-testid={`std-version-${v.n}`}>
            <span className="std-version-thumb">{thumb ? <img src={mediaUrl(vault, thumb)} alt="" loading="lazy" /> : null}</span>
            <span className="std-version-name">{versionName(a, v)}</span>
            <span className="dsn-meta">{v.render === 'export' ? t('std.export') : whenLabel(v.at, t)}</span>
          </button>
        );
      })}
      {a.failed.map((f) => <span key={`f${f.n}`} className="std-version std-version--failed" title={f.error ?? undefined}>{t('std.failedN').replace('{n}', String(f.n))}</span>)}
    </div>
  );
}
