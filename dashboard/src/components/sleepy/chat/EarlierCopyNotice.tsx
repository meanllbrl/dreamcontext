import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { RequestError } from '../../../api/client';
import { confirmAction } from '../../../lib/desktop';

/** What the server says of a chat that waits (server/routes/earlier-copy.ts). */
interface EarlierCopyWire { state: 'none' | 'finished' | 'running'; closable: boolean }

const ASK_EVERY_MS = 5000;

/**
 * Why a chat says "Reconnecting…" after the app's server died hard: an earlier process still has it
 * open. Said in place of the bare chip (`fallback`), with one button. A process whose turn is over
 * is closed by the server on its own; the button only spares the wait. One that still works is
 * closed only after the owner says so once more, because its running turn is lost. `onGone` runs
 * when nothing holds the chat any more, so it opens at once instead of on its next try.
 */
export function EarlierCopyNotice({ claudeId, onGone, fallback }: { claudeId: string; onGone?: () => void; fallback: ReactNode }) {
  const { t } = useI18n();
  const api = useApi();
  const [copy, setCopy] = useState<EarlierCopyWire | null>(null);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState('');
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  useEffect(() => {
    let over = false;
    let held = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const now = await api.get<EarlierCopyWire>(`/agent/earlier-copy?claudeId=${encodeURIComponent(claudeId)}`).catch(() => null);
      if (over) return;
      if (now) {
        setCopy(now);
        if (held && now.state === 'none') goneRef.current?.();
        held = now.state !== 'none';
      }
      timer = setTimeout(() => { void ask(); }, ASK_EVERY_MS);
    };
    void ask();
    return () => { over = true; clearTimeout(timer); };
  }, [api, claudeId]);

  if (!copy || copy.state === 'none') return <>{fallback}</>;

  const askFirst = () => confirmAction({
    title: t('chat.earlierCopy.confirmTitle'), body: t('chat.earlierCopy.confirmBody'),
    confirmLabel: t('chat.earlierCopy.close'), cancelLabel: t('chat.earlierCopy.keep'), destructive: true,
  });
  const close = async () => {
    setError('');
    let running = copy.state === 'running';
    if (running && !(await askFirst())) return;
    setClosing(true);
    try {
      try {
        await api.ownerPost('/agent/earlier-copy/close', { claudeId, running });
      } catch (e) {
        // It began to work again since the last look: he is asked, as for any running one.
        if (running || !(e instanceof RequestError) || e.code !== 'turn_running') throw e;
        running = true;
        if (!(await askFirst())) return;
        await api.ownerPost('/agent/earlier-copy/close', { claudeId, running });
      }
      setCopy({ state: 'none', closable: false });
      goneRef.current?.();
    } catch (e) {
      setError((e as Error).message);
    } finally { setClosing(false); }
  };
  return (
    <div className="chat-banner-reconnecting chat-banner-mirror-refused" role="status" data-testid="earlier-copy" data-state={copy.state}>
      <span>{error || t(copy.state === 'running' ? 'chat.earlierCopy.running' : 'chat.earlierCopy.open')}</span>
      {copy.closable && (
        <button type="button" className="chat-banner-mirror-retry" data-testid="earlier-copy-close" disabled={closing} onClick={() => { void close(); }}>
          {t(closing ? 'chat.earlierCopy.closing' : 'chat.earlierCopy.close')}
        </button>
      )}
    </div>
  );
}
