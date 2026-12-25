import { useLayoutEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useIsNarrowWindow } from '../../hooks/useIsNarrowWindow';
import { startColumnDrag } from '../../lib/columnDrag';
import { readLayoutPrefs, writeLayoutPrefs } from '../../lib/launcherPrefs';
import { THREAD_PANEL_COMPACT_PX, THREAD_PANEL_STEP, threadPanelLayout, threadPanelOver } from './threadPanelWidth';
import '../layout/columnEdge.css';

/** The thread panel's width and its draggable left edge. `enabled` false (the phone, a window
 *  narrow enough to lay the panel over the feed): neither, the stylesheet decides. `over`: the
 *  window is wider than that but what the feed and the panel share is not, so it lies over too. */
export function useThreadPanelEdge(hostRef: RefObject<HTMLElement | null>, enabled: boolean): { over: boolean; width?: number; edge?: ReactNode } | null {
  const { t } = useI18n();
  const compact = useIsNarrowWindow(THREAD_PANEL_COMPACT_PX);
  const [stored, setStored] = useState<number | null>(() => readLayoutPrefs().threadPanelWidth);
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !enabled) return undefined;
    const measure = () => {
      // A hidden Threads window measures 0: the last room stands.
      if (!host.clientWidth) return;
      setRoom(host.clientWidth - (host.querySelector<HTMLElement>('.th-chan')?.offsetWidth ?? 0));
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(host);
    return () => ro?.disconnect();
  }, [hostRef, enabled]);
  if (!enabled) return null;
  if (threadPanelOver(room)) return { over: true };
  const { width, min, max } = threadPanelLayout(room, stored, compact);
  const keep = (w: number) => { setStored(w); writeLayoutPrefs({ threadPanelWidth: w }); };
  const held = (w: number) => threadPanelLayout(room, Math.max(1, Math.round(w)), compact).width;
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const right = e.currentTarget.parentElement?.getBoundingClientRect().right ?? window.innerWidth;
    startColumnDrag(e, { at: (x) => held(right - x), apply: (w) => { setStored(w); return true; }, keep });
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    // The arrow moves the EDGE: left widens the panel. At a limit nothing is stored.
    const next = held(width + (e.key === 'ArrowLeft' ? THREAD_PANEL_STEP : -THREAD_PANEL_STEP));
    if (next !== width) keep(next);
  };
  return {
    over: false,
    width,
    edge: (
      <div className="tw-edge" role="separator" aria-orientation="vertical" tabIndex={0} aria-label={t('threads.panel.resize')}
        aria-valuenow={width} aria-valuemin={min} aria-valuemax={max} title={t('threads.panel.resizeHint')}
        style={{ left: 0 }} onPointerDown={onPointerDown} onKeyDown={onKeyDown} onDoubleClick={() => keep(0)}
        data-testid="threads-panel-edge" />
    ),
  };
}
