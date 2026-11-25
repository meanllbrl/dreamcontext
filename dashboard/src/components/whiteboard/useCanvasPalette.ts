import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { getCommonBounds, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';

/** Where the widget palette is open, in the canvas wrapper's pixel space, and the scene point
 *  a picked widget lands on. */
export interface PaletteState {
  left: number;
  top: number;
  scene: { x: number; y: number };
  /** The right-click that opened it, so "Canvas menu" can hand it back to Excalidraw. */
  origin?: { target: EventTarget; clientX: number; clientY: number };
}

const PALETTE_W = 352;
const PALETTE_H = 520;
const HIT_SLOP_PX = 4;

/**
 * The canvas's right-click (D8): on empty canvas our widget palette opens, on an element
 * Excalidraw's own menu; "Canvas menu" in the palette hands the click back to Excalidraw.
 * The "+ Add" button opens the palette at the board's centre. A double-click on empty board
 * opens it where it was clicked (instead of Excalidraw's new text: the T tool still writes), and
 * `/` opens it at the pointer (whiteboard Tur 2 §R3).
 */
export function useCanvasPalette(
  wrapRef: RefObject<HTMLDivElement | null>,
  apiRef: RefObject<ExcalidrawImperativeAPI | null>,
) {
  const passThrough = useRef(false);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const [palette, setPalette] = useState<PaletteState | null>(null);

  const sceneAt = useCallback((clientX: number, clientY: number) => {
    const api = apiRef.current;
    if (!api) return null;
    return viewportCoordsToSceneCoords({ clientX, clientY }, api.getAppState());
  }, []);

  const hitsElement = useCallback((clientX: number, clientY: number) => {
    const api = apiRef.current;
    const p = sceneAt(clientX, clientY);
    if (!api || !p) return true; // unsure: leave it to Excalidraw
    const slop = HIT_SLOP_PX / api.getAppState().zoom.value;
    return api.getSceneElements().some((el) => {
      const [x1, y1, x2, y2] = getCommonBounds([el]);
      return p.x >= x1 - slop && p.x <= x2 + slop && p.y >= y1 - slop && p.y <= y2 + slop;
    });
  }, [sceneAt]);

  const placePalette = useCallback((clientX: number, clientY: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return { left: 0, top: 0 };
    return {
      left: Math.max(0, Math.min(clientX - rect.left, rect.width - PALETTE_W)),
      top: Math.max(0, Math.min(clientY - rect.top, rect.height - PALETTE_H)),
    };
  }, []);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const onContextMenu = (e: MouseEvent) => {
      if (passThrough.current) { passThrough.current = false; return; }
      const target = e.target as HTMLElement | null;
      if (!target || target.tagName !== 'CANVAS') return; // toolbars, menus, widgets: untouched
      if (hitsElement(e.clientX, e.clientY)) return; // Excalidraw's element menu
      const scene = sceneAt(e.clientX, e.clientY);
      if (!scene) return;
      e.preventDefault();
      e.stopPropagation();
      setPalette({
        ...placePalette(e.clientX, e.clientY),
        scene,
        origin: { target, clientX: e.clientX, clientY: e.clientY },
      });
    };
    // A double-click on empty board, with the select tool: the palette, where it was clicked.
    // Taken in the capture phase, before Excalidraw's own handler would start a text there.
    const onDblClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || target.tagName !== 'CANVAS') return;
      const api = apiRef.current;
      if (!api || api.getAppState().activeTool.type !== 'selection') return;
      if (hitsElement(e.clientX, e.clientY)) return;
      const scene = sceneAt(e.clientX, e.clientY);
      if (!scene) return;
      e.preventDefault();
      e.stopPropagation();
      setPalette({ ...placePalette(e.clientX, e.clientY), scene });
    };
    // The pointer's last place over the board: where `/` opens the palette.
    const onMove = (e: PointerEvent) => { lastPointer.current = { x: e.clientX, y: e.clientY }; };
    const onLeave = () => { lastPointer.current = null; };
    wrap.addEventListener('contextmenu', onContextMenu, true);
    wrap.addEventListener('dblclick', onDblClick, true);
    wrap.addEventListener('pointermove', onMove, true);
    wrap.addEventListener('pointerleave', onLeave);
    return () => {
      wrap.removeEventListener('contextmenu', onContextMenu, true);
      wrap.removeEventListener('dblclick', onDblClick, true);
      wrap.removeEventListener('pointermove', onMove, true);
      wrap.removeEventListener('pointerleave', onLeave);
    };
  }, [hitsElement, sceneAt, placePalette]);

  // `/` on the board (never while typing in a field or a card): the palette at the pointer, or
  // under the toolbar when the pointer is off the board.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const wrap = wrapRef.current;
      const api = apiRef.current;
      if (!wrap || !api || !wrap.isConnected || wrap.getBoundingClientRect().width === 0) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (el && el !== document.body && !wrap.contains(el)) return;
      if (api.getAppState().editingTextElement) return;
      e.preventDefault();
      e.stopPropagation();
      const at = lastPointer.current;
      if (at) {
        const scene = sceneAt(at.x, at.y);
        if (scene) { setPalette({ ...placePalette(at.x, at.y), scene }); return; }
      }
      openPaletteFromButtonRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [sceneAt, placePalette]);

  const openCanvasMenu = useCallback(() => {
    const origin = palette?.origin;
    setPalette(null);
    if (!origin) return;
    passThrough.current = true;
    origin.target.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: origin.clientX, clientY: origin.clientY, view: window,
    }));
    passThrough.current = false;
  }, [palette]);

  const openPaletteFromButton = useCallback(() => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const scene = sceneAt(cx, cy);
    if (!scene) return;
    setPalette({ left: Math.max(0, rect.width - PALETTE_W - 16), top: 56, scene });
  }, [sceneAt]);
  const openPaletteFromButtonRef = useRef(openPaletteFromButton);
  openPaletteFromButtonRef.current = openPaletteFromButton;

  /** The pointer's last place over the board (client pixels), or null when it is off it. */
  const pointer = useCallback(() => lastPointer.current, []);
  return { palette, setPalette, openCanvasMenu, openPaletteFromButton, pointer, sceneAt };
}
