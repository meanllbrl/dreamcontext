import { useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { haptic } from '../../lib/haptics';

/** A steady waveform from the take's ref: the same bars every time it is drawn. */
function bars(ref: string, n = 28): number[] {
  let h = 2166136261;
  for (let i = 0; i < ref.length; i++) { h ^= ref.charCodeAt(i); h = Math.imul(h, 16777619); }
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    out.push(0.25 + ((h >>> 0) % 1000) / 1333);
  }
  return out;
}

/** Sideways this far is a drag of the place, not a finger that came to scroll the chat. */
const DRAG_PX = 4;
const KEY_STEP_SEC = 5;

/** The share of the audio under `x` (pure). */
export function wavePart(x: number, left: number, width: number): number {
  return width > 0 ? Math.max(0, Math.min(1, (x - left) / width)) : 0;
}

/** Where a key moves the place, in seconds, or null for a key that is not the slider's (pure). */
export function waveKey(key: string, sec: number, dur: number): number | null {
  const to = key === 'ArrowRight' || key === 'ArrowUp' ? sec + KEY_STEP_SEC
    : key === 'ArrowLeft' || key === 'ArrowDown' ? sec - KEY_STEP_SEC
    : key === 'PageUp' ? sec + dur / 10
    : key === 'PageDown' ? sec - dur / 10
    : key === 'Home' ? 0
    : key === 'End' ? dur
    : null;
  return to === null ? null : Math.max(0, Math.min(dur, to));
}

/**
 * The waveform as the slider it looks like: a tap or a drag, by mouse or finger, puts the audio at
 * that place, and so do the arrow keys. `onDrag` follows the finger (null: let go, or the browser
 * took the touch for a scroll), `onSeek` is the place he chose.
 *
 * A finger that moves up or down still scrolls the chat (`touch-action: pan-y`); once it moves
 * sideways the drag owns it and the page holds still. The message's own swipe and long press and
 * the page swipes leave a `role="slider"` alone.
 */
export function VoiceWave({ id, sec, dur, label, valueText, dragging, onDrag, onSeek }: {
  id: string; sec: number; dur: number; label: string; valueText: string; dragging: boolean;
  onDrag: (sec: number | null) => void; onSeek: (sec: number) => void;
}) {
  const wave = useMemo(() => bars(id), [id]);
  const host = useRef<HTMLSpanElement | null>(null);
  const press = useRef<{ id: number; x: number; moved: boolean } | null>(null);
  const part = dur > 0 ? Math.min(1, sec / dur) : 0;
  const at = (x: number) => {
    const r = host.current?.getBoundingClientRect();
    return r ? wavePart(x, r.left, r.width) * dur : 0;
  };
  // React listens to touchmove passively: only a native listener may hold the page still.
  useEffect(() => {
    const el = host.current;
    if (!el) return undefined;
    const hold = (e: TouchEvent) => { if (press.current?.moved && e.cancelable) e.preventDefault(); };
    el.addEventListener('touchmove', hold, { passive: false });
    return () => { el.removeEventListener('touchmove', hold); };
  }, []);

  const down = (e: PointerEvent<HTMLSpanElement>) => {
    if (!e.isPrimary || e.button !== 0 || !(dur > 0)) return;
    press.current = { id: e.pointerId, x: e.clientX, moved: false };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* released already */ }
  };
  const move = (e: PointerEvent<HTMLSpanElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    if (!p.moved) {
      if (Math.abs(e.clientX - p.x) < DRAG_PX) return;
      p.moved = true;
      haptic('light');
    }
    onDrag(at(e.clientX));
  };
  const up = (e: PointerEvent<HTMLSpanElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    if (!p.moved) haptic('light');
    onSeek(at(e.clientX));
    onDrag(null);
  };
  const cancel = () => { if (press.current) { press.current = null; onDrag(null); } };
  const key = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (!(dur > 0) || e.metaKey || e.ctrlKey || e.altKey) return;
    const to = waveKey(e.key, sec, dur);
    if (to === null) return;
    // The chat's own arrow keys (scroll, history) are not for a press on the slider.
    e.preventDefault();
    e.stopPropagation();
    onSeek(to);
  };

  return (
    <span
      ref={host} className="pg-voice-wave" role="slider" tabIndex={0} data-testid="pg-voice-wave"
      aria-label={label} aria-valuemin={0} aria-valuemax={Math.round(dur)} aria-valuenow={Math.round(sec)} aria-valuetext={valueText}
      aria-disabled={dur > 0 ? undefined : true} data-dragging={dragging || undefined}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} onKeyDown={key}
    >
      {wave.map((v, i) => <i key={i} style={{ height: `${Math.round(v * 100)}%` }} data-on={i / wave.length < part ? '' : undefined} />)}
      <span className="pg-voice-knob" aria-hidden="true" style={{ left: `${part * 100}%` }} />
    </span>
  );
}
