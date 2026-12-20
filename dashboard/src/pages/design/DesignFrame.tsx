/**
 * One drawn design page in the board's own sandbox (buildDesignSrcdoc's shell: CSP, no app tokens),
 * laid out at its design width and scaled down to its box. With `bridge`, the prototype's script
 * rides along (C7) and the host reads only this frame's messages.
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { buildSandboxSrcdoc } from '../../lib/sandboxHtml';
import { HEIGHT_BRIDGE, readHeightMessage } from '../../components/sleepy/chat/chatHtmlKit';
import { BOARD_HTML_SANDBOX } from '../../components/whiteboard/htmlWidgetFrame';
import { escapeHtml, styleText } from '../../lib/whiteboardDesign';
import { useInAppChat } from '../../components/sleepy/chat/appChatContext';
import { ModelHtmlOff } from '../../components/sleepy/chat/ModelHtmlOff';
import { PROTO_BRIDGE, readProtoMessage, type PagePayload, type ProtoMessage } from './designModel';

export function designSrcdoc(page: PagePayload, bridge: boolean): string {
  const styles = page.css.map((c) => `<style>${styleText(c)}</style>`).join('\n');
  const body = page.notice ? `<div class="dc-use-missing">${escapeHtml(page.notice)}</div>` : page.body;
  return buildSandboxSrcdoc({
    html: `${styles}\n${body}`,
    css: '',
    tokens: {},
    scheme: page.scheme,
    headScript: bridge ? `${HEIGHT_BRIDGE}\n${PROTO_BRIDGE}` : HEIGHT_BRIDGE,
  });
}

export interface DesignFrameHandle { post: (msg: unknown) => void; focus: () => void }

interface Props {
  page: PagePayload | undefined;
  /** The width it is laid out at (default: the page's own design width, else 390). */
  width?: number;
  /** The box it must fit in; the frame scales down, never up. */
  fitW: number;
  fitH?: number;
  /** Its height: the page's own measured height (scrolls inside when taller than fitH). */
  bridge?: boolean;
  onMessage?: (m: ProtoMessage) => void;
  /** The measured content height (design px), for pins and long screens. */
  onHeight?: (h: number) => void;
  title: string;
  interactive?: boolean;
}

export const DesignFrame = forwardRef<DesignFrameHandle, Props>(function DesignFrame(
  { page, width, fitW, fitH, bridge = false, onMessage, onHeight, title, interactive = false }, ref,
) {
  // An app chat draws no HTML an agent wrote (app-chat-html-off): a design page is agent-written.
  const htmlOff = useInAppChat();
  const frame = useRef<HTMLIFrameElement | null>(null);
  const w = width ?? page?.size?.[0] ?? 390;
  const designH = page?.size?.[1] ?? Math.round(w * 0.6);
  const [measured, setMeasured] = useState<number | null>(null);
  const h = page?.size ? designH : (measured ?? designH);
  const scale = Math.min(1, fitW / w, fitH ? fitH / h : Infinity);
  const doc = useMemo(() => (page ? designSrcdoc(page, bridge) : ''), [page, bridge]);
  const cb = useRef({ onMessage, onHeight });
  cb.current = { onMessage, onHeight };

  useEffect(() => {
    const on = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win) return;
      const height = readHeightMessage(e.data);
      if (height !== null) { setMeasured(height); cb.current.onHeight?.(height); return; }
      const m = readProtoMessage(e, win);
      if (m) cb.current.onMessage?.(m);
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);

  useImperativeHandle(ref, () => ({
    post: (msg) => frame.current?.contentWindow?.postMessage(msg, '*'),
    focus: () => frame.current?.focus(),
  }), []);

  return (
    <div className="dsn-frame" style={{ width: Math.round(w * scale), height: Math.round(h * scale) }} data-interactive={interactive ? '' : undefined}>
      {page && htmlOff && <ModelHtmlOff compact />}
      {page && !htmlOff && (
        <iframe
          ref={frame}
          title={title}
          sandbox={BOARD_HTML_SANDBOX}
          srcDoc={doc}
          tabIndex={interactive ? 0 : -1}
          style={{ width: w, height: h, transform: `scale(${scale})`, pointerEvents: interactive ? 'auto' : 'none' }}
        />
      )}
    </div>
  );
});
