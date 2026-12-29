import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useVault } from '../../context/VaultContext';
import { whiteboardSlugOf } from '../../lib/boardFit';
import { joinSuperRelay } from '../../lib/superWindowRelay';
import { startTitleBarDrag } from '../../lib/desktop';
import { readPresentPayload } from './presentPayload';
import type { PresentWindowSlide } from '../../lib/desktop';
import { BoardFaceView } from '../../pages/design/DesignCard';
import { DocumentReader } from './DocumentReader';
import { pairOf, stepIndex } from '../sleepy/super/presentTabs';
import '../sleepy/chat/cards.css';
import '../sleepy/chat/overlays.css';
import './ViewerWindow.css';
import './PresentWindow.css';

const WhiteboardEditor = lazy(() => import('../whiteboard/WhiteboardEditor').then((m) => ({ default: m.WhiteboardEditor })));

/**
 * A presentation tab in its own window (`?present=`, label `viewer-present-<hash>`, owner 25 Nov:
 * "O tablar window halinde de olabilmeli"). Read only under the viewer's narrow capability: its
 * pictures drawn by the document reader, ← → to walk them, Tek / Yan yana. Closing the window
 * closes its tab in the main window; "Buraya al" there brings it back.
 *
 * A whiteboard is the exception (owner 29 Nov: "aynı whiteboard ekranındaki gibi aç da
 * kullanabilelim"): it is the Whiteboard page's own editor, full window, drawn on and saved to
 * the same file through the same save loop (the server merges every save element by element, so
 * the board open in the main window too stays consistent), with its board chats and composer.
 * The composer's "Ask Super" reaches the main window's Super through superWindowRelay.ts.
 */
export default function PresentWindow({ payload: raw }: { payload: string }) {
  const { t } = useI18n();
  const payload = useMemo(() => readPresentPayload(raw), [raw]);
  const [at, setAt] = useState(payload?.at ?? 0);
  const [pair, setPair] = useState(payload?.pair ?? false);
  const slides = payload?.slides ?? [];
  const n = slides.length;
  useEffect(() => { if (payload) document.title = payload.name; }, [payload]);
  const { bus, vault } = useVault();
  const hasBoard = slides.some((s) => !!s.path && !!whiteboardSlugOf(s.path));
  useEffect(() => (hasBoard && vault ? joinSuperRelay(bus, vault) : undefined), [hasBoard, bus, vault]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || n < 2) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      setAt((a) => stepIndex(a, e.key === 'ArrowRight' ? 1 : -1, n));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [n]);
  if (!payload) return <div className="viewer-window"><p className="viewer-status viewer-status--error">{t('viewer.invalid')}</p></div>;
  const ids = slides.map((s) => s.id);
  const shown = pair && n >= 2 ? (pairOf(ids, ids[at]) ?? [ids[at]]) : [ids[at]];
  const boardShown = shown.some((id) => { const p = slides.find((x) => x.id === id)?.path; return !!p && !!whiteboardSlugOf(p); });
  const pos = pair && n >= 2 ? `${ids.indexOf(shown[0]) + 1}–${ids.indexOf(shown[1] ?? shown[0]) + 1} / ${n}` : `${at + 1} / ${n}`;
  return (
    <div className="viewer-window present-window" data-testid="present-window">
      <div className="viewer-bar present-window-bar" onMouseDown={startTitleBarDrag}>
        <div className="viewer-bar-inset" aria-hidden="true" />
        <span className="viewer-bar-title" title={payload.name}>{payload.name}</span>
        <span className="present-window-pos">{pos}</span>
        {n >= 2 && (
          <>
            <button type="button" className="present-window-btn" aria-label={t('super.present.prev')} onClick={() => setAt((a) => stepIndex(a, -1, n))}>‹</button>
            <button type="button" className="present-window-btn" aria-label={t('super.present.next')} onClick={() => setAt((a) => stepIndex(a, 1, n))}>›</button>
            <span className="present-seg" role="group" aria-label={t('super.present.view')}>
              <button type="button" aria-pressed={!pair} onClick={() => setPair(false)}>{t('super.present.single')}</button>
              <button type="button" aria-pressed={pair} onClick={() => setPair(true)}>{t('super.present.pair')}</button>
            </span>
          </>
        )}
      </div>
      <div className="present-window-body" data-pair={shown.length > 1 ? 'true' : undefined} data-board={boardShown ? 'true' : undefined}>
        {shown.map((id) => {
          const s = slides.find((x) => x.id === id)!;
          const slug = s.path ? whiteboardSlugOf(s.path) : null;
          if (slug) {
            return (
              <section key={id} className="present-window-slide present-window-slide--board" aria-label={s.title} data-testid="present-window-board">
                <BoardSlide slug={slug} design={s.design} focus={s.focus} />
              </section>
            );
          }
          return (
            <section key={id} className="present-window-slide" aria-label={s.title}>
              {s.path
                ? <DocumentReader path={s.path} onOpen={() => undefined} onClose={() => undefined} embedded fill />
                : <p className="viewer-status">{s.href ? `${s.title} · ${s.href}` : s.title}</p>}
            </section>
          );
        })}
      </div>
      {n >= 2 && (
        <div className="present-window-strip" role="tablist">
          {slides.map((s, i) => (
            <button key={s.id} type="button" role="tab" aria-selected={shown.includes(s.id)} onClick={() => setAt(i)}>{s.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/** One whiteboard, the page's editor: a board link on it opens that board here. */
function BoardSlide({ slug: first, design, focus }: { slug: string; design?: PresentWindowSlide['design']; focus?: PresentWindowSlide['focus'] }) {
  const [slug, setSlug] = useState(first);
  // "Open in canvas" stays in this window: there is no app page here to go to.
  const [canvas, setCanvas] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // A board deleted elsewhere moves here like on the page (onGone, then onOpen) and says so there.
  const goneRef = useRef(false);
  useEffect(() => { setSlug(first); setNote(null); }, [first]);
  const editor = () => (
    <Suspense fallback={null}>
      <WhiteboardEditor key={slug} slug={slug} ownWindow openAt="start" goneNote={note} focus={slug === first ? focus : undefined}
        onOpen={(next) => { if (goneRef.current) goneRef.current = false; else setNote(null); setCanvas(true); setSlug(next); }}
        onGone={(_next, text) => { goneRef.current = true; setNote(text); }} />
    </Suspense>
  );
  return canvas ? editor() : <BoardFaceView slug={slug} design={design} alone onCanvas={() => setCanvas(true)} canvas={editor} />;
}
