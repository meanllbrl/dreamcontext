import { useEffect, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { useVaultId } from '../../../context/VaultContext';
import { agentFileUrl } from '../../../api/client';
import { tr } from '../../../lib/assignToAgent';
import { hostOf, type PresentRow as Row } from '../../../lib/presentRow';
import { readBrowserLive, subscribeBrowserLive } from './browserLiveStore';
import { useChatPanelBus } from './ChatSidePanel';
import { usePhoneGlass } from '../../../hooks/usePhoneLayout';
import './PresentRow.css';

/**
 * The transcript row a `dreamcontext present` leaves in a normal chat (plan D8, ekran-1/3): a
 * small picture, the presentation's name, "shown on the right" and Show, which brings it back
 * when he closed it. A web ref's row reads "Live on the right · host · Show" (ekran-2).
 */
export function PresentRow({ row, session }: { row: Row; session: string }) {
  const { t } = useI18n();
  const { vault } = useVaultId();
  const bus = useChatPanelBus();
  const glass = usePhoneGlass();
  if (row.kind === 'browser') {
    // "Live on the right" only while the panel hosts a live page; otherwise what happened, no dead Show.
    if (bus?.hostsBrowser && bus.browserLive) return <LiveRightLine host={hostOf(row.url)} onShow={bus.showBrowser} />;
    return <OpenedLine host={hostOf(row.url)} />;
  }
  const firstImage = row.paths.find((_, i) => row.kinds[i] === 'image');
  const images = row.kinds.filter((k) => k === 'image').length;
  // "shown on the right" while it is the one on screen; "shown earlier" once it is not. Show always brings it (back).
  const onScreen = !!bus?.isShown(row.id);
  const parts = [
    images >= 2 ? tr(t, 'chat.panel.images', '{n} images').replace('{n}', String(images)) : '',
    // The glass phone has no right panel: Show opens the full-screen viewer (D17).
    glass ? '' : onScreen ? tr(t, 'chat.panel.shownRight', 'shown on the right') : tr(t, 'chat.panel.shownEarlier', 'shown earlier'),
  ].filter(Boolean);
  const imagePaths = row.paths.filter((_, i) => row.kinds[i] === 'image');
  return (
    <div className="chat-present-row" data-testid="chat-present-row" data-id={row.id} data-glass={glass ? 'true' : undefined}>
      {glass && imagePaths.length > 0 && (
        <button type="button" className="pg-present-preview" data-count={Math.min(imagePaths.length, 4)} data-testid="chat-present-preview"
          aria-label={row.title} onClick={() => bus?.show(row)}>
          {imagePaths.slice(0, imagePaths.length > 1 ? 4 : 1).map((p, i) => (
            <span key={p} className="pg-present-preview-cell">
              <img src={agentFileUrl(vault ?? null, p, { raw: true, session })} alt="" loading="lazy" />
              {i === 3 && imagePaths.length > 4 && <span className="pg-present-more">+{imagePaths.length - 4}</span>}
            </span>
          ))}
        </button>
      )}
      <span className="chat-present-thumb" aria-hidden="true">
        {firstImage
          ? <img src={agentFileUrl(vault ?? null, firstImage, { raw: true, session })} alt="" loading="lazy" />
          : <span className="chat-present-glyph">{glyphOf(row.kinds[0])}</span>}
      </span>
      <span className="chat-present-name" title={row.title}>{row.title}</span>
      <span className="chat-present-meta">· {parts.join(' · ')}</span>
      {bus && (
        <button type="button" className="chat-present-show" data-testid="chat-present-show" onClick={() => bus.show(row)}>
          {tr(t, 'chat.panel.show', 'Show')}
        </button>
      )}
    </div>
  );
}

function glyphOf(kind: string | undefined): string {
  if (kind === 'pdf') return 'PDF';
  if (kind === 'video') return '▶';
  if (kind === 'board') return '◇';
  return '▤';
}

/** "● Live on the right · youtube.com · Show": the browser step's line while the panel hosts it. */
export function LiveRightLine({ host, onShow }: { host: string; onShow?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="chat-present-row chat-live-right" data-testid="chat-live-right">
      <span className="chat-live-dot" aria-hidden="true" />
      <span className="chat-present-name">{tr(t, 'chat.panel.liveRight', 'Live on the right')}</span>
      {host && <span className="chat-present-meta">· {host}</span>}
      {onShow && (
        <button type="button" className="chat-present-show" data-testid="chat-live-right-show" onClick={onShow}>
          {tr(t, 'chat.panel.show', 'Show')}
        </button>
      )}
    </div>
  );
}

/** "Opened in the browser · youtube.com": a web row once its page is not live on the right. */
function OpenedLine({ host }: { host: string }) {
  const { t } = useI18n();
  return (
    <div className="chat-present-row" data-testid="chat-opened-row">
      <span className="chat-present-name">{tr(t, 'chat.panel.opened', 'Opened in the browser')}</span>
      {host && <span className="chat-present-meta">· {host}</span>}
    </div>
  );
}

/** The live-right line for a browser step, its host read from the chat's live frame. */
export function BrowserRightLine({ sessionId, onShow }: { sessionId: string; onShow: () => void }) {
  // null: no live frame, so there is nothing on the right to point at.
  const read = (): string | null => {
    const f = readBrowserLive(sessionId)?.frame;
    return f ? hostOf(f.url ?? '') : null;
  };
  const [host, setHost] = useState(read);
  useEffect(() => {
    setHost(read());
    return subscribeBrowserLive(sessionId, (x) => setHost(x ? hostOf(x.frame.url ?? '') : null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);
  if (host === null) return null;
  return <LiveRightLine host={host} onShow={onShow} />;
}
