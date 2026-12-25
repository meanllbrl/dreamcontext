import { useEffect, useRef } from 'react';
import { createFramePainter, type FramePainter } from './framePainter';

/** A live browser frame drawn from a prop: the small views (the browser step, the Super's tile). */
export function FrameCanvas({ data, className }: { data: string; className: string }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const painter = useRef<FramePainter | null>(null);
  useEffect(() => {
    const p = createFramePainter();
    painter.current = p;
    p.attach(canvas.current);
    return () => { p.dispose(); painter.current = null; };
  }, []);
  useEffect(() => { painter.current?.paint(data); }, [data]);
  return <canvas ref={canvas} className={className} aria-hidden="true" />;
}
