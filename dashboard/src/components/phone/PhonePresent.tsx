import { forwardRef, useMemo, useRef, useState, type ReactNode, type TouchEvent } from 'react';
import { useI18n } from '../../context/I18nContext';
import { agentFileUrl, THUMB_SMALL } from '../../api/client';
import { DocumentReader } from '../appLink/DocumentReader';
import type { ChatPanelCard, ChatPanelPresentation } from '../sleepy/chat/chatPanelStore';
import { GlassButton } from './glass/GlassButton';
import './phoneChat.css';

/**
 * The phone's full-screen viewer (plan pwa-liquid-glass D17, pwa-04 `present`): what an agent
 * presented, on a phone that has no right panel. A glass top bar (close, "n of m", share) over the
 * files, in the presentation's own layout: spotlight (one file, swipe sideways), compare (A over
 * B) or filmstrip (one file and its strip). Swipe down closes. Each file is the Mac's own reader
 * (`DocumentReader`: picture zoom, PDF, sandboxed HTML, live board), so nothing renders twice.
 *
 * Share sends the file's BYTES (`navigator.share({files})`) or is not drawn: never a URL, since
 * every URL here is on the Mac's address, which means nothing outside this phone.
 */

export type PresentLayout = 'spotlight' | 'compare' | 'filmstrip';
const LAYOUTS: PresentLayout[] = ['spotlight', 'compare', 'filmstrip'];

/** The layout a presentation opens in: its own; a single file is always a spotlight. */
export function presentLayoutOf(p: Pick<ChatPanelPresentation, 'layout' | 'cards'>, pair?: boolean): PresentLayout {
  if (p.cards.length < 2) return 'spotlight';
  if (pair) return 'compare';
  return p.layout ?? 'spotlight';
}

/** The files on screen: one, or two for compare (the shown one and the next; the last pairs back). */
export function shownCards(cards: ChatPanelCard[], at: number, layout: PresentLayout): ChatPanelCard[] {
  if (cards.length === 0) return [];
  const i = Math.min(Math.max(0, at), cards.length - 1);
  if (layout !== 'compare' || cards.length < 2) return [cards[i]];
  return i === cards.length - 1 ? [cards[i - 1], cards[i]] : [cards[i], cards[i + 1]];
}

/** What a finished touch means: a step sideways, a close downwards, or nothing. */
export function swipeOf(dx: number, dy: number): 'next' | 'prev' | 'close' | null {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (dy > 90 && ay > ax * 1.5) return 'close';
  if (ax > 50 && ax > ay * 1.5) return dx < 0 ? 'next' : 'prev';
  return null;
}

interface ShareNav { share?: unknown; canShare?: unknown }
/** The phone can share files (Web Share Level 2). Without it the share button is not drawn. */
export function canShareFiles(nav: ShareNav | undefined): boolean {
  return !!nav && typeof nav.share === 'function' && typeof nav.canShare === 'function';
}

/** The one thing ever handed to `navigator.share`: the file itself, no url, no text. */
export function sharePayload(file: File): { files: File[] } {
  return { files: [file] };
}

function baseName(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

async function shareCard(vault: string | null, session: string, card: ChatPanelCard): Promise<void> {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  if (!canShareFiles(nav as ShareNav | undefined)) return;
  const res = await fetch(agentFileUrl(vault, card.path, { raw: true, session }), { credentials: 'same-origin' });
  if (!res.ok) return;
  const blob = await res.blob();
  const file = new File([blob], baseName(card.path), { type: blob.type || 'application/octet-stream' });
  const payload = sharePayload(file);
  if (!(nav as unknown as { canShare: (d: unknown) => boolean }).canShare(payload)) return;
  try { await (nav as unknown as { share: (d: unknown) => Promise<void> }).share(payload); } catch { /* he dismissed the sheet */ }
}

function thumbOf(vault: string | null, session: string, c: ChatPanelCard): ReactNode {
  // A 56 px slot asks for the small copy: the original of a real screenshot is megabytes over the phone's tunnel.
  if (c.kind === 'image') return <img src={agentFileUrl(vault, c.path, { raw: true, session, thumb: THUMB_SMALL })} alt="" decoding="async" />;
  return <span className="pg-present-glyph">{c.kind === 'pdf' ? 'PDF' : c.kind === 'video' ? '▶' : c.kind === 'board' ? '◇' : '▤'}</span>;
}

const defaultSlide = (c: ChatPanelCard) => (
  <DocumentReader path={c.path} onOpen={() => undefined} onClose={() => undefined} embedded fill hostFileActions />
);

export interface PhonePresentProps {
  p: ChatPanelPresentation;
  vault: string | null;
  session: string;
  slide: string;
  pair: boolean;
  onSlide: (path: string) => void;
  onPair: (pair: boolean) => void;
  onClose: () => void;
  /** Tests draw a stand-in for the reader (it needs the window's API and query client). */
  renderSlide?: (c: ChatPanelCard) => ReactNode;
  /** Tests say whether the phone can share files; the window's navigator otherwise. */
  shareable?: boolean;
}

export const PhonePresent = forwardRef<HTMLDivElement, PhonePresentProps>(function PhonePresent(
  { p, vault, session, slide, pair, onSlide, onPair, onClose, renderSlide = defaultSlide, shareable }, ref,
) {
  const { t } = useI18n();
  const n = p.cards.length;
  const at = Math.max(0, p.cards.findIndex((c) => c.path === slide));
  const [layout, setLayout] = useState<PresentLayout>(() => presentLayoutOf(p, pair));
  const shown = useMemo(() => shownCards(p.cards, at, layout), [p.cards, at, layout]);
  const canShare = shareable ?? canShareFiles(typeof navigator !== 'undefined' ? (navigator as ShareNav) : undefined);
  const touch = useRef<{ x: number; y: number } | null>(null);

  const step = (d: -1 | 1) => { if (n >= 2) onSlide(p.cards[(at + d + n) % n].path); };
  const pick = (l: PresentLayout) => { setLayout(l); onPair(l === 'compare'); };
  const onTouchStart = (e: TouchEvent) => { const x = e.touches[0]; touch.current = x ? { x: x.clientX, y: x.clientY } : null; };
  const onTouchEnd = (e: TouchEvent) => {
    const s = touch.current;
    const x = e.changedTouches[0];
    touch.current = null;
    if (!s || !x) return;
    const what = swipeOf(x.clientX - s.x, x.clientY - s.y);
    if (what === 'close') onClose();
    else if (what === 'next') step(1);
    else if (what === 'prev') step(-1);
  };
  // One picture on screen out of several: the bar names THAT picture ("App alanı: sonra · 2 of 4"),
  // never the first one's name over another; two side by side keep the presentation's name.
  const name = n >= 2 && shown.length === 1 ? (shown[0].title || p.title) : p.title;
  const count = t('phone.present.count').replace('{n}', String(at + 1)).replace('{m}', String(n));

  return (
    <div ref={ref} className="chat-panel-sheet pg-present" data-testid="phone-present" data-layout={layout}
      role="dialog" aria-modal="true" aria-label={p.title}>
      <div className="pg-present-bar">
        <GlassButton icon="close" label={t('phone.present.close')} onClick={onClose} testId="present-close" />
        <span className="pg-present-title">
          <span className="pg-present-name" title={name} data-testid="phone-present-name">{name}</span>
          {n >= 2 && <span className="pg-present-count" data-testid="phone-present-count">{count}</span>}
        </span>
        {canShare
          ? <GlassButton icon="share" label={t('phone.present.share')} testId="phone-present-share"
              onClick={() => { const c = p.cards[at]; if (c) void shareCard(vault, session, c); }} />
          : <span className="pg-present-bar-gap" aria-hidden="true" />}
      </div>
      <div className="pg-present-stage" data-count={shown.length} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {shown.map((c) => (
          <section key={c.path} className="pg-present-slide chat-panel-slide" data-testid="chat-panel-slide" data-path={c.path} aria-label={c.title}>
            {renderSlide(c)}
          </section>
        ))}
      </div>
      {n >= 2 && layout === 'filmstrip' && (
        <div className="pg-present-strip" data-testid="phone-present-strip">
          {p.cards.map((c, i) => (
            <button key={c.path} type="button" className="pg-present-thumb" aria-label={c.title}
              aria-current={i === at ? 'true' : undefined} onClick={() => onSlide(c.path)}>
              {thumbOf(vault, session, c)}
            </button>
          ))}
        </div>
      )}
      {n >= 2 && (
        <div className="pg-present-modes" role="group" aria-label={p.title}>
          {LAYOUTS.map((l) => (
            <button key={l} type="button" className="pg-present-mode" aria-pressed={l === layout}
              data-testid={`phone-present-${l}`} onClick={() => pick(l)}>
              {t(`phone.present.${l}`)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
