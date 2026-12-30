/**
 * A design an agent shows (plan tasarimi-dogru-ac C7, C9): Studio's own viewer (ScreenStage) on
 * exactly the card's screens, wherever a card is drawn: the side panel, its full screen, its own
 * window, the reader, the phone. The same comments as in Studio, since it is the same stage.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { emitInstance, useVault } from '../../context/VaultContext';
import { useI18n } from '../../context/I18nContext';
import { useTheme } from '../../context/ThemeContext';
import { LoadingSkeleton } from '../../components/common/LoadingSkeleton';
import type { DesignShown } from '../../lib/designShown';
import { useBoardFace } from '../../hooks/useBoardFace';
import { ScreenStage, useBox } from './ScreenStage';
import { useDesignState } from './useDesign';
import { NARROW_PX, coverUrl, cardFor, flowOf, fmt, layoutAt, playOrder, screenTitle, viewId, type DesignView } from './designModel';
import '../DesignPage.css';
import './studio/Studio.css';

/** The screen on the card now, as its host names it (the phone's bar). */
export interface CardScreen { at: number; n: number; title: string; mark: DesignShown['mark'] }

export interface DesignCardProps {
  slug: string;
  screens: readonly DesignShown[];
  /** "Open in canvas" where there is no app page to open (its own window): the host draws the canvas. */
  onCanvas?: () => void;
  /** Its own window: no way to Studio. */
  alone?: boolean;
  /** He went to Studio or to the canvas (a full screen closes behind him). */
  onLeave?: () => void;
  /** The phone's full-screen viewer: its bar names the screen and holds the Comment button. */
  phone?: { bar: HTMLElement | null; onScreen: (s: CardScreen) => void };
}

export function DesignCard({ slug, screens, onCanvas, alone = false, onLeave, phone }: DesignCardProps) {
  const { bus } = useVault();
  const { t } = useI18n();
  const { resolved } = useTheme();
  const design = useDesignState();
  const [boxRef, box] = useBox<HTMLDivElement>();
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(resolved === 'dark' ? 'dark' : 'light');
  const [commenting, setCommenting] = useState(false);
  const flow = flowOf(design.data, slug);
  // By content: a stage record read again is the same set.
  const sig = JSON.stringify(screens);
  const only = useMemo(() => {
    const have = new Set(playOrder(flow).map((s) => s.key));
    return (JSON.parse(sig) as DesignShown[]).filter((s) => have.has(s.key));
  }, [flow, sig]);
  const [picked, setPicked] = useState<string | null>(null);
  // An agent put a new set on this card: it starts at its first screen.
  useEffect(() => { setPicked(null); }, [sig]);
  const key = only.some((s) => s.key === picked) ? picked! : only[0]?.key;

  const at = only.findIndex((s) => s.key === key);
  const onScreen = phone?.onScreen;
  const now = playOrder(flow).find((s) => s.key === key);
  const title = now ? screenTitle(now) : '';
  const mark = only[at]?.mark ?? null;
  useEffect(() => { if (title) onScreen?.({ at, n: only.length, title, mark }); }, [onScreen, at, only.length, title, mark]);

  const leave = useCallback((v: DesignView) => {
    onLeave?.();
    emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'design', id: viewId(v) });
  }, [bus, onLeave]);
  const go = useCallback((v: DesignView) => {
    // A step stays on the card; only the canvas leaves it.
    if (v.kind === 'screen') setPicked(v.key);
    else if (v.kind === 'canvas') { if (onCanvas) onCanvas(); else leave(v); }
  }, [leave, onCanvas]);

  let body: ReactNode;
  if (design.isError && !design.data) body = <p className="dsn-empty-note" role="alert">{fmt(t('studio.loadFailed'), { why: (design.error as Error)?.message ?? '' })}</p>;
  else if (!design.data) body = <LoadingSkeleton shape="canvas" label={t('studio.loading')} />;
  else if (!key) {
    body = <div className="dsn-empty-note"><p>{t('studio.cardGone')}</p>
      <button type="button" className="dsn-btn" onClick={() => go({ kind: 'canvas', flow: slug })}>{t('studio.openCanvas')}</button></div>;
  } else {
    body = (
      <ScreenStage key={slug} state={design.data} flow={slug} screenKey={key} mode="page" only={only}
        commenting={commenting} setCommenting={setCommenting} theme={theme} setTheme={setTheme} go={go}
        barSlot={phone ? phone.bar : bar} narrow={!!phone || (box.w > 0 && box.w < NARROW_PX)} phone={!!phone}
        onStudio={alone || phone ? undefined : () => leave({ kind: 'screen', flow: slug, key })} />
    );
  }
  return (
    <div className="dsn-shown" ref={boxRef} data-phone={phone ? '' : undefined} data-testid="design-card">
      {!phone && <header className="dsn-shown-bar" ref={setBar} />}
      <div className="dsn-shown-body">{body}</div>
    </div>
  );
}

/** The design system has no screens: its card says so and opens Studio's Components. */
export function DesignSystemCard({ slug, onLeave, onCanvas }: { slug: string; onLeave?: () => void; onCanvas?: () => void }) {
  const { bus } = useVault();
  const { t } = useI18n();
  const design = useDesignState();
  const open = (v: DesignView) => { onLeave?.(); emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'design', id: viewId(v) }); };
  const masters = design.data?.system?.slug === slug ? design.data.system.masters : [];
  return (
    <div className="dsn-shown" data-testid="design-system-card">
      <header className="dsn-shown-bar">
        <b>{design.data?.system?.title ?? slug}</b>
        <span className="dsn-bar-end">
          <button type="button" className="dsn-btn" onClick={() => (onCanvas ? onCanvas() : open({ kind: 'archive', slug }))} data-testid="dsn-open-canvas">{t('studio.openCanvas')}</button>
          {!onCanvas && <button type="button" className="dsn-btn" onClick={() => open({ kind: 'overview', tab: 'components' })} data-testid="dsn-open-studio">{t('studio.openStudio')}</button>}
        </span>
      </header>
      <div className="dsn-shown-body dsn-shown-system">
        <div className="dsn-grid dsn-grid--comps">
          {masters.map((m) => (
            <button key={m.name} type="button" className="dsn-tile dsn-tile--row" disabled={!!onCanvas} onClick={() => open({ kind: 'component', name: m.name })}>
              <span className="dsn-tile-title">{m.name}</span>
              <span className="dsn-tile-sub">{t(`studio.levelOne.${m.level}`)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** How many covers an inline card shows before it counts the rest. */
const ROW_MAX = 6;

/** An inline `![board](…)` of a design: its new and changed screens as a row of covers; a click opens the viewer. */
export function DesignRow({ slug, screens, onOpen }: { slug: string; screens: readonly DesignShown[]; onOpen: () => void }) {
  const { t } = useI18n();
  const { resolved } = useTheme();
  const design = useDesignState();
  const flow = flowOf(design.data, slug);
  const all = playOrder(flow);
  const rows = screens.flatMap((s) => { const screen = all.find((x) => x.key === s.key); return screen ? [{ s, screen }] : []; });
  return (
    <button type="button" className="dsn-row" onClick={onOpen} data-testid="design-row" aria-label={`${flow?.title ?? slug} · ${fmt(t('studio.nScreens'), { n: rows.length })}`}>
      {rows.slice(0, ROW_MAX).map(({ s, screen }) => {
        const src = coverUrl(flow, cardFor((s.size && layoutAt(screen, s.size)) || screen, resolved === 'dark' ? 'dark' : 'light')?.id);
        return (
          <span key={s.key} className="dsn-row-one">
            <span className="dsn-row-pic">{src && <img src={src} alt="" loading="lazy" decoding="async" />}</span>
            <span className="dsn-row-name"><span>{screenTitle(screen)}</span>{s.mark && <span className="dsn-mark" data-mark={s.mark}>{t(s.mark === 'new' ? 'studio.markNew' : 'studio.markChanged')}</span>}</span>
          </span>
        );
      })}
      {rows.length > ROW_MAX && <span className="dsn-row-more">+{rows.length - ROW_MAX}</span>}
    </button>
  );
}

/**
 * A whiteboard at a door that shows it: the face its role gives it, or `canvas`, what that door
 * drew before. `design` is what the card carries; `keys` the screens an embed names.
 */
export function BoardFaceView({ slug, design, keys, row, canvas, ...rest }: Omit<DesignCardProps, 'slug' | 'screens'> & {
  slug: string | null;
  design?: { screens: DesignShown[] };
  keys?: readonly string[];
  /** Inline in the transcript: a row of covers instead of the viewer. */
  row?: { onOpen: () => void };
  canvas: () => ReactNode;
}) {
  const face = useBoardFace(slug, { design, keys });
  const { t } = useI18n();
  switch (face.kind) {
    case 'asking': return <LoadingSkeleton shape="canvas" label={t('common.loading')} />;
    case 'design': return row ? <DesignRow slug={face.slug} screens={face.screens} onOpen={row.onOpen} /> : <DesignCard slug={face.slug} screens={face.screens} {...rest} />;
    case 'system': return row ? <>{canvas()}</> : <DesignSystemCard slug={face.slug} onLeave={rest.onLeave} onCanvas={rest.onCanvas} />;
    case 'board': return <>{canvas()}</>;
  }
}
