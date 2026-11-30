import { useInAppChat } from '../../sleepy/chat/appChatContext';
import { ModelHtmlOff } from '../../sleepy/chat/ModelHtmlOff';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SANDBOX_ALLOW } from '../../../lib/sandboxHtml';
import { HEIGHT_REQUEST_KEY } from '../../sleepy/chat/chatHtmlKit';
import { designLayout, type DesignPage } from '../../../lib/whiteboardDesign';
import { BOARD_HTML_SANDBOX, buildDesignSrcdoc, readBoardFrameMessage, readBoardWheelMessage, type BoardWheel } from '../htmlWidgetFrame';
import { designPage, fnv, nextBoardDesign } from '../boardDesign';
import { useBoardDesign } from '../BoardDesignContext';
import { useWbText, useWhiteboardHost } from '../whiteboardHost';
import { WidgetButton, WidgetFrame } from './WidgetFrame';
import type { WidgetProps } from './types';

/**
 * A design card (C6, C7): a theme's specimen, a master drawn in its default state, or an instance
 * resolved against the board's current design. The page reads the board design through context,
 * so a token edit on the theme card redraws every instance on that theme and nothing else (an
 * unaffected card's srcdoc is the same string, so React leaves its frame alone).
 *
 * The frame is laid out at the master's design size and drawn uniformly scaled into the card
 * body (`designLayout`), top-left aligned, so a comment pin maps back with `pinToFrame`. The
 * header is exactly DESIGN_HEAD_H (widgets.css), the UX note is plain text in a footer of
 * DESIGN_FOOT_H. Only a master offers "Edit code" (its `dc.html`; the meta stays as it is). A
 * design card never opens the empty-html editor.
 */
export function DesignCard({ elementId, payload, active, size }: WidgetProps) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const ctx = useBoardDesign();
  const dc = payload as unknown as Record<string, unknown>;
  // Outside a board that provides the design (a lone preview), the card resolves itself.
  const state = useMemo(
    () => ctx ?? nextBoardDesign(null, [{ id: elementId, customData: { dc } }]),
    [ctx, elementId, dc],
  );
  const page = useMemo(() => designPage(state.design, elementId, dc), [state, elementId, dc]);
  const [draft, setDraft] = useState<string | null>(null);
  if (!page) return null;

  const chip = page.role === 'theme'
    ? tx('whiteboard.design.theme', 'Theme')
    : page.role === 'master' ? tx('whiteboard.design.master', 'Master') : tx('whiteboard.design.instance', 'Instance');
  const editing = active && draft !== null && page.role === 'master';
  const save = () => {
    if (draft === null) return;
    const next = draft;
    host.commitWidget(elementId, (cur) => ({ ...cur, html: next }));
    setDraft(null);
  };
  const problems = page.problems.length > 0 ? (
    <span className="wb-design-problems" title={page.problems.map((p) => p.message).join('\n')}>
      {tx('whiteboard.design.problems', '{n} problems').replace('{n}', String(page.problems.length))}
    </span>
  ) : null;

  return (
    <WidgetFrame
      kind="html"
      variant="design"
      label={chip}
      title={page.label}
      active={active}
      size={size}
      meta={problems}
      actions={page.role === 'master' && !editing && (
        <WidgetButton onClick={() => setDraft(payload.html ?? '')}>{tx('whiteboard.html.editCode', 'Edit code')}</WidgetButton>
      )}
    >
      {editing ? (
        <div className="wb-editor wb-html-body">
          <textarea
            className="wb-textarea"
            value={draft ?? ''}
            autoFocus
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="wb-editor-actions">
            <WidgetButton onClick={() => setDraft(null)}>{tx('whiteboard.widget.cancel', 'Cancel')}</WidgetButton>
            <WidgetButton onClick={save}>{tx('whiteboard.widget.save', 'Save')}</WidgetButton>
          </div>
        </div>
      ) : (
        <div className="wb-design-col">
          <DesignFrame elementId={elementId} page={page} />
          {page.ux && <div className="wb-design-ux">{page.ux}</div>}
        </div>
      )}
    </WidgetFrame>
  );
}

/** An app chat draws no supplied HTML: the notice stands where the frame would have been. */
function DesignFrame(props: { elementId: string; page: DesignPage }) {
  return useInAppChat() ? <ModelHtmlOff compact /> : <DesignFrameBox {...props} />;
}

function DesignFrameBox({ elementId, page }: { elementId: string; page: DesignPage }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const srcDoc = useMemo(() => buildDesignSrcdoc(page), [page]);
  const key = useMemo(() => fnv(srcDoc), [srcDoc]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setBox((prev) => (prev && Math.abs(prev.w - width) < 1 && Math.abs(prev.h - height) < 1 ? prev : { w: width, h: height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const lay = box ? designLayout(page.size, box) : null;
  return (
    <div ref={boxRef} className="wb-design-fit">
      {lay && (
        // Keyed by the document: a changed page is a new frame with a fresh load count.
        <DesignIframe key={key} elementId={elementId} title={page.label} srcDoc={srcDoc} scheme={page.scheme} lay={lay} />
      )}
    </div>
  );
}

function DesignIframe({ elementId, title, srcDoc, scheme, lay }: {
  elementId: string;
  title: string;
  srcDoc: string;
  scheme: 'light' | 'dark';
  lay: { w: number; h: number; scale: number };
}) {
  const tx = useWbText();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const loads = useRef(0);
  const overRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [torn, setTorn] = useState(false);
  const { wheelBoard } = useWhiteboardHost();
  const wheelBoardRef = useRef(wheelBoard);
  wheelBoardRef.current = wheelBoard;

  // Before the frame's parser can post: the first height report marks the card drawn (print waits on it).
  useLayoutEffect(() => {
    function onMessage(event: MessageEvent) {
      const win = frameRef.current?.contentWindow ?? null;
      const wheel = readBoardWheelMessage(event, win, overRef.current);
      if (wheel && frameRef.current) { wheelBoardRef.current?.(wheel, anchorOf(frameRef.current, wheel)); return; }
      if (readBoardFrameMessage(event, win) !== null) setReady(true);
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const onLoad = useCallback(() => {
    loads.current += 1;
    if (loads.current >= 2) { setTorn(true); return; }
    frameRef.current?.contentWindow?.postMessage({ [HEIGHT_REQUEST_KEY]: true }, '*');
  }, []);

  if (torn) {
    return (
      <div className="wb-widget-notice wb-widget-notice--error" role="alert">
        {tx('whiteboard.html.navigated', 'This block tried to open a web page')}
      </div>
    );
  }
  return (
    <iframe
      ref={frameRef}
      className="wb-html-frame wb-design-frame"
      name={elementId}
      title={title}
      sandbox={BOARD_HTML_SANDBOX}
      allow={SANDBOX_ALLOW}
      srcDoc={srcDoc}
      onLoad={onLoad}
      onPointerEnter={() => { overRef.current = true; }}
      onPointerLeave={() => { overRef.current = false; }}
      data-dc-design=""
      data-dc-ready={ready ? '' : undefined}
      data-scale={lay.scale.toFixed(3)}
      style={{
        width: lay.w,
        height: lay.h,
        transform: `scale(${lay.scale})`,
        colorScheme: scheme,
      }}
    />
  );
}

function anchorOf(frame: HTMLIFrameElement, wheel: BoardWheel): { clientX: number; clientY: number } {
  const r = frame.getBoundingClientRect();
  if (!wheel.at || !(frame.clientWidth > 0) || !(frame.clientHeight > 0)) {
    return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  }
  const x = Math.min(frame.clientWidth, Math.max(0, wheel.at.x));
  const y = Math.min(frame.clientHeight, Math.max(0, wheel.at.y));
  return { clientX: r.left + (x * r.width) / frame.clientWidth, clientY: r.top + (y * r.height) / frame.clientHeight };
}
