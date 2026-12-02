import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../context/VaultContext';
import { HandsfreeQr } from '../handsfree/HandsfreeParts';
import { Sheet, errText, useShareT } from './Sheet';
import '../handsfree/handsfree.css';

/** `GET /api/apps/:slug/widget` (src/server/apps/widget-service.ts `WidgetStatus`). */
interface WidgetTone { tone?: 'ok' | 'warn' | 'bad' | 'muted' | 'accent' }
export interface WidgetStatusView {
  declared: boolean;
  every: number | null;
  on: boolean;
  installed: boolean;
  /** The QR minted last can still be opened (the server's truth: unused, unexpired, same address). */
  installPending: boolean;
  address: { state: 'off' | 'starting' | 'on' | 'error'; url: string | null; temporary: boolean; error?: string };
  lastAt: string | null;
  error: { code: string; text: string } | null;
  doc: {
    title?: string;
    status?: { text: string } & WidgetTone;
    big?: { value: string; label?: string; sub?: string } & WidgetTone;
    rows?: Array<{ label: string; value: string } & WidgetTone>;
  } | null;
  stoppedByOwner: boolean;
}

function clock(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/**
 * An App's phone widget (telefon-widget D7): the owner turns it on, scans a one-time QR with the
 * iPhone camera and follows the steps; the Mac then keeps the App awake and its summary fresh.
 * On and the QR are the owner's own clicks (`ownerPost`); the server refuses them from anyone else.
 */
export function WidgetSheet({ slug, name, onClose }: { slug: string; name: string; onClose: () => void }) {
  const api = useApi();
  const t = useShareT();
  const path = `/apps/${encodeURIComponent(slug)}/widget`;
  const [busy, setBusy] = useState<null | 'toggle' | 'qr' | 'refresh'>(null);
  const [err, setErr] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const q = useQuery({
    queryKey: ['app-widget', slug],
    queryFn: () => api.get<WidgetStatusView>(path),
    // While the address starts the sheet follows it closely; once on, a slow beat is enough.
    refetchInterval: (query) => (query.state.data?.address.state === 'starting' ? 1_500 : 5_000),
  });
  const st = q.data;

  const act = async (kind: 'toggle' | 'qr' | 'refresh', fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind); setErr(null);
    try { await fn(); } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };
  const toggle = (on: boolean) => act('toggle', async () => {
    const next = await api.ownerPost<WidgetStatusView>(path, { on });
    q.refetch();
    if (!next.on) setLink(null);
  });
  const mint = () => act('qr', async () => {
    setLink(await api.ownerPost<{ url: string; expiresAt: string }>(`${path}/install`, {}));
    // The QR shows once the server's status carries the new ticket, not one poll later.
    await q.refetch();
  });
  const refresh = () => act('refresh', async () => { await api.post(`${path}/refresh`, {}); await q.refetch(); });

  const on = !!st?.on;
  const addr = st?.address.state ?? 'off';
  const doc = st?.doc;
  // A QR is shown only while the server would still open it: once a phone opened it, it expired,
  // or the address changed, it is gone from the screen and "New QR" is there instead.
  const liveLink = link && st?.installPending && st.address.url && link.url.startsWith(`${st.address.url}/`) ? link : null;
  // One ranking for the dot and the line: the address first, then the App's last read.
  const tone = addr === 'starting' ? 'busy' : addr === 'error' || st?.error ? 'bad' : 'ok';
  return (
    <Sheet title={t('widget.title', { name })} onClose={onClose} foot={
      <button type="button" className="app-card__launch" onClick={onClose}>{t('widget.done')}</button>
    }>
      {!st && !q.error && <p className="share-lede">{t('share.checking')}</p>}
      {q.error && <p className="app-card__note app-card__note--bad">{errText(q.error)}</p>}
      {st && (
        <>
          <label className="share-check">
            <input type="checkbox" checked={on} disabled={busy !== null || (!on && st.stoppedByOwner)} onChange={(e) => void toggle(e.target.checked)} />
            <span>
              <strong>{t('widget.show')}</strong>
              <br />
              <span className="app-card__muted">{t('widget.every', { every: String(st.every ?? 15) })}</span>
            </span>
          </label>
          {!on && st.stoppedByOwner && <p className="app-card__note app-card__note--warn">{t('widget.stopped')}</p>}
          {on && (
            <>
              <div className="widget-sheet__status">
                <span className={`widget-sheet__dot widget-sheet__dot--${tone}`} aria-hidden="true" />
                <span>
                  {addr === 'starting' ? t('widget.addr.starting')
                    : addr === 'error' ? t('widget.addr.error', { why: st.address.error ?? '' })
                    : st.error ? st.error.text
                    : t('widget.last', { when: clock(st.lastAt) })}
                </span>
                <button type="button" className="share-link" disabled={busy !== null} onClick={() => void refresh()}>{busy === 'refresh' ? t('share.checking') : t('widget.refresh')}</button>
              </div>
              {doc && (
                // What the phone's medium widget draws (phone-script.ts): the title or the App's name,
                // the big value with "label · sub", the status, up to 6 rows.
                <figure className="widget-sheet__figure">
                  <figcaption className="app-card__muted">{t('widget.preview')}</figcaption>
                  <div className="widget-sheet__preview">
                    <div className="widget-sheet__ptitle">{doc.title || name}</div>
                    {doc.big && <div className={`widget-sheet__big${doc.big.tone ? ` widget-tone--${doc.big.tone}` : ''}`}>{doc.big.value}</div>}
                    {doc.big && (doc.big.label || doc.big.sub) && <div className="widget-tone--muted">{[doc.big.label, doc.big.sub].filter(Boolean).join(' · ')}</div>}
                    {doc.status && <div className={`widget-tone--${doc.status.tone ?? 'muted'}`}>{doc.status.text}</div>}
                    {(doc.rows ?? []).slice(0, 6).map((r, i) => (
                      <div key={i} className="widget-sheet__row"><span>{r.label}</span><span className={r.tone ? `widget-tone--${r.tone}` : undefined}>{r.value}</span></div>
                    ))}
                  </div>
                </figure>
              )}
              {addr === 'on' && (
                <section className="widget-sheet__phone">
                  {liveLink && (
                    <div className="widget-sheet__qr">
                      <HandsfreeQr value={liveLink.url} label={t('widget.qr.label')} />
                      <p className="app-card__muted">{t('widget.qr.hint')}</p>
                    </div>
                  )}
                  <button type="button" className={liveLink ? 'share-link' : 'app-card__launch'} disabled={busy !== null} onClick={() => void mint()}>{busy === 'qr' ? t('share.checking') : t(st.installed || liveLink ? 'widget.qr.new' : 'widget.qr.show')}</button>
                  {st.installed && <p className="app-card__muted">{t('widget.qr.newNote')}</p>}
                  <ol className="widget-sheet__steps">
                    <li>{t('widget.step.1')}</li>
                    <li>{t('widget.step.2')}</li>
                    <li>{t('widget.step.3', { name })}</li>
                    <li>{t('widget.step.4')}</li>
                    <li>{t('widget.step.5', { name })}</li>
                  </ol>
                  {st.address.temporary && <p className="app-card__note app-card__note--warn">{t('widget.temporary')}</p>}
                </section>
              )}
            </>
          )}
          {err && <p className="app-card__note app-card__note--bad" role="alert">{err}</p>}
        </>
      )}
    </Sheet>
  );
}
