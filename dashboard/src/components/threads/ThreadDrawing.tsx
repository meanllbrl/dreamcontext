import { useEffect, useRef, useState } from 'react';
import { HtmlView } from '../sleepy/chat/HtmlView';
import { HTML_PENDING_HEIGHT } from '../sleepy/chat/chatHtmlKit';
import { DRAWING_LINE } from '../../../../src/lib/threads/post-blocks.js';

/** How far outside the view a drawing is built, so it stands before he reaches it. */
const NEAR_PX = 1200;

/** The height each drawing had when it was last drawn: a row drawn again (its thread, the way back)
 *  takes its room at once. */
const heights = new Map<string, number>();
const KEEP = 200;
function noteHeight(html: string, height: number): void {
  heights.delete(html);
  heights.set(html, height);
  if (heights.size > KEEP) heights.delete(heights.keys().next().value as string);
}

/**
 * A `dream-html` drawing in a Threads post, by the chat's own component and in its sandbox
 * (`HtmlView`), `locked`: a post is data and may come from a teammate's synced file, so in the page it
 * is a picture; a press opens it large, where its tabs work. No script of its own runs.
 *
 * It is built only once it is near the view (a feed may hold many); until then its card holds the
 * room. `data-hold-part` lets the lists keep his place while it grows (`captureRowAnchor`).
 */
export function ThreadDrawing({ html }: { html: string }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);
  const [full, setFull] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el || near) return undefined;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return undefined; }
    const io = new IntersectionObserver((seen) => { if (seen.some((e) => e.isIntersecting)) setNear(true); }, {
      root: el.closest('.th-stream, .th-pchat-stream, .th-tbody'), rootMargin: `${NEAR_PX}px 0px`,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);

  const height = heights.get(html) ?? HTML_PENDING_HEIGHT;
  return (
    // The large view's presses bubble here through React too: only one on the picture opens it, and
    // none is a press on the message. A row that shows only the line (its card is hidden, so never
    // near) leaves the press to the message.
    <div className="th-drawing" data-thread-drawing="" data-hold-part="" data-testid="threads-drawing"
      onClick={(e) => { if (!near) return; e.stopPropagation(); if (!full && e.currentTarget.contains(e.target as Node)) setFull(true); }}>
      {near
        ? <HtmlView html={html} locked full={full} onFull={setFull} pendingHeight={height} onHeight={(h) => noteHeight(html, h)} />
        : <div className="chat-htmlview" ref={box}><div style={{ height }} /></div>}
      <p className="th-drawing-line">{DRAWING_LINE}</p>
    </div>
  );
}
