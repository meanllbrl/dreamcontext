import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../context/VaultContext';
import { HandsfreeQr } from '../handsfree/HandsfreeParts';
import { Toggle } from '../settings/SettingRow';
import { Sheet, errText, useShareT } from './Sheet';
import '../handsfree/handsfree.css';

/** `GET /api/apps/:slug/widget` (src/server/apps/widget-service.ts `WidgetStatus`, `WidgetRowStatus`). */
type Tone = 'ok' | 'warn' | 'bad' | 'muted' | 'accent';
type Size = 'small' | 'medium' | 'large';
type Block =
  | { type: 'ring' | 'bar'; value: number; max: number; label?: string; unit?: string; tone?: Tone }
  | { type: 'dots'; items: Array<{ label?: string; on: boolean; tone?: Tone }>; label?: string }
  | { type: 'spark'; points: number[]; tone?: Tone; label?: string }
  | { type: 'image'; src?: string; url?: string; alt?: string };
interface WidgetDocView {
  title?: string;
  status?: { text: string; tone?: Tone };
  big?: { value: string; label?: string; sub?: string; tone?: Tone };
  rows?: Array<{ label: string; value: string; tone?: Tone }>;
  blocks?: Block[];
  fallback?: true;
}
interface WidgetWarning { field: string; problem: string }
export interface WidgetRowView {
  id: string;
  title: string;
  sizes: Size[];
  every: number;
  state: 'off' | 'on' | 'changed';
  lastAt: string | null;
  error: { code: string; text: string } | null;
  warnings: WidgetWarning[];
  doc: WidgetDocView | null;
}
export interface WidgetStatusView {
  declared: boolean;
  on: boolean;
  widgets: WidgetRowView[];
  needsReinstall: boolean;
  installed: boolean;
  /** The QR minted last can still be opened (the server's truth: unused, unexpired, same address). */
  installPending: boolean;
  address: { state: 'off' | 'starting' | 'on' | 'error'; url: string | null; temporary: boolean; error?: string };
  stoppedByOwner: boolean;
}
/** `POST /api/apps/:slug/widget/preview` (widget-service.ts `previewWidget`). */
interface PreviewView { doc: WidgetDocView; warnings: WidgetWarning[]; declSha: string; image: string | null }

function clock(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** As the phone prints a ring or bar value (phone-script.ts n1): whole, or one decimal. */
const n1 = (v: number) => String(Math.round(v * 10) / 10);

const toneClass = (tone: Tone | undefined, fallback: Tone = 'accent') => `widget-tone--${tone ?? fallback}`;

/** A ring as the phone draws it (phone-script.ts drawBlocks): a track and an arc from the top. */
function Ring({ b }: { b: Extract<Block, { type: 'ring' | 'bar' }> }) {
  const f = b.max > 0 ? Math.max(0, Math.min(1, b.value / b.max)) : 0;
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    <div className="widget-prev__ring">
      <svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true" className={toneClass(b.tone)}>
        <circle cx="20" cy="20" r={r} fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="5" />
        <circle cx="20" cy="20" r={r} fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round"
          strokeDasharray={`${c * f} ${c}`} transform="rotate(-90 20 20)" />
      </svg>
      <span><strong>{n1(b.value)}{b.unit ? ` ${b.unit}` : ''}</strong>{b.label && <span className="widget-tone--muted"> {b.label}</span>}</span>
    </div>
  );
}

function Bar({ b }: { b: Extract<Block, { type: 'ring' | 'bar' }> }) {
  const f = b.max > 0 ? Math.max(0, Math.min(1, b.value / b.max)) : 0;
  return (
    <div className="widget-prev__bar">
      <div className="widget-prev__barhead"><span>{b.label}</span><span>{n1(b.value)}{b.unit ? ` ${b.unit}` : ''}</span></div>
      <div className={`widget-prev__track ${toneClass(b.tone)}`}><span style={{ width: `${f * 100}%` }} /></div>
    </div>
  );
}

function Spark({ b }: { b: Extract<Block, { type: 'spark' }> }) {
  const pts = b.points;
  if (pts.length < 2) return null;
  const lo = Math.min(...pts);
  const hi = Math.max(...pts);
  const span = hi - lo || 1;
  const W = 120;
  const H = 36;
  const xy = pts.map((p, i) => `${((i / (pts.length - 1)) * W).toFixed(1)},${(H - ((p - lo) / span) * (H - 4) - 2).toFixed(1)}`);
  return (
    <figure className="widget-prev__spark">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" className={toneClass(b.tone, 'ok')}>
        <polygon points={`0,${H} ${xy.join(' ')} ${W},${H}`} fill="currentColor" fillOpacity="0.15" />
        <polyline points={xy.join(' ')} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
      {b.label && <figcaption className="widget-tone--muted">{b.label}</figcaption>}
    </figure>
  );
}

function Dots({ b }: { b: Extract<Block, { type: 'dots' }> }) {
  return (
    <div className="widget-prev__dots">
      {b.label && <span className="widget-tone--muted">{b.label}</span>}
      <span className="widget-prev__dotrow">
        {b.items.map((d, i) => (
          <span key={i} className={`widget-prev__dot${d.on ? ' widget-prev__dot--on' : ''} ${toneClass(d.tone)}`} title={d.label} />
        ))}
      </span>
    </div>
  );
}

/**
 * What the phone's widget draws, small enough to sit beside its consent (approved drawing
 * app-sheet.png): the blocks first, then the big value and the rows. A doc whose big/rows were
 * derived from its blocks (`fallback`) shows the blocks only, as the v2 script does.
 */
function WidgetPreview({ title, doc, image }: { title: string; doc: WidgetDocView; image: string | null }) {
  const blocks = doc.blocks ?? [];
  const text = !doc.fallback;
  return (
    <div className="widget-prev">
      <div className="widget-prev__title">{doc.title || title}</div>
      {blocks.map((b, i) => {
        if (b.type === 'ring') return <Ring key={i} b={b} />;
        if (b.type === 'bar') return <Bar key={i} b={b} />;
        if (b.type === 'spark') return <Spark key={i} b={b} />;
        if (b.type === 'dots') return <Dots key={i} b={b} />;
        return b.type === 'image' && image ? <img key={i} className="widget-prev__img" src={image} alt={b.alt ?? ''} /> : null;
      })}
      {text && doc.big && (
        <div>
          <span className={`widget-prev__big${doc.big.tone ? ` widget-tone--${doc.big.tone}` : ''}`}>{doc.big.value}</span>
          {(doc.big.label || doc.big.sub) && <div className="widget-tone--muted">{[doc.big.label, doc.big.sub].filter(Boolean).join(' · ')}</div>}
        </div>
      )}
      {text && doc.status && <div className={toneClass(doc.status.tone, 'muted')}>{doc.status.text}</div>}
      {text && (doc.rows ?? []).map((r, i) => (
        <div key={i} className="widget-prev__row"><span>{r.label}</span><span className={r.tone ? `widget-tone--${r.tone}` : undefined}>{r.value}</span></div>
      ))}
    </div>
  );
}

/**
 * An App's phone widgets (telefon-widget D7; app-telefon-widget-lari C4): one card per widget the
 * App declares. Turning one on shows its preview first; "Telefona gönder" is the owner's consent
 * to exactly that declaration (`ownerPost` .../consent with the preview's declSha). Off is one
 * click. One script on the phone serves every widget, each picked by the widget's Parameter.
 */
export function WidgetSheet({ slug, name, onClose }: { slug: string; name: string; onClose: () => void }) {
  const api = useApi();
  const t = useShareT();
  const path = `/apps/${encodeURIComponent(slug)}/widget`;
  const [busy, setBusy] = useState<null | string>(null);
  const [err, setErr] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  /** The widget whose preview waits for "Telefona gönder" (one at a time). */
  const [pending, setPending] = useState<{ id: string; prev: PreviewView } | null>(null);
  const q = useQuery({
    queryKey: ['app-widget', slug],
    queryFn: () => api.get<WidgetStatusView>(path),
    // While the address starts the sheet follows it closely; once on, a slow beat is enough.
    refetchInterval: (query) => (query.state.data?.address.state === 'starting' ? 1_500 : 5_000),
  });
  const st = q.data;

  const act = async (kind: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind); setErr(null);
    try { await fn(); } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };
  const preview = (id: string) => act(`preview:${id}`, async () => {
    setPending({ id, prev: await api.post<PreviewView>(`${path}/preview`, { id }) });
  });
  const consent = (id: string, declSha: string) => act(`consent:${id}`, async () => {
    try {
      await api.ownerPost<WidgetStatusView>(`${path}/consent`, { id, declSha });
    } catch (e) {
      // The declaration changed after the preview: show the new one, ask again.
      if ((e as { code?: unknown })?.code === 'decl_changed') {
        setPending({ id, prev: await api.post<PreviewView>(`${path}/preview`, { id }) });
        return;
      }
      throw e;
    }
    setPending(null);
    await q.refetch();
  });
  const off = (id: string) => act(`off:${id}`, async () => {
    const next = await api.post<WidgetStatusView>(path, { id, on: false });
    if (!next.on) setLink(null);
    await q.refetch();
  });
  const mint = () => act('qr', async () => {
    setLink(await api.ownerPost<{ url: string; expiresAt: string }>(`${path}/install`, {}));
    // The QR shows once the server's status carries the new ticket, not one poll later.
    await q.refetch();
  });

  const on = !!st?.on;
  const addr = st?.address.state ?? 'off';
  // A QR is shown only while the server would still open it: once a phone opened it, it expired,
  // or the address changed, it is gone from the screen and "New QR" is there instead.
  const liveLink = link && st?.installPending && st.address.url && link.url.startsWith(`${st.address.url}/`) ? link : null;
  const many = (st?.widgets.length ?? 0) > 1;
  const sizes = (w: WidgetRowView) => `${w.sizes.map((s) => t(`widget.size.${s}`)).join(', ')} · ${t('widget.everyShort', { every: String(w.every) })}`;
  const warnLine = (ws: WidgetWarning[]) => t(ws.length === 1 ? 'widget.warnings.one' : 'widget.warnings.other', {
    n: String(ws.length), list: ws.map((w) => `${w.field} (${w.problem})`).join(', '),
  });

  return (
    <Sheet title={t('widget.title', { name })} onClose={onClose} foot={
      <div className="widget-sheet__foot">
        <button type="button" className={liveLink ? 'share-link' : 'app-card__launch'} disabled={busy !== null || !on || addr !== 'on'} onClick={() => void mint()}>
          {busy === 'qr' ? t('share.checking') : t(st?.installed || liveLink ? 'widget.qr.new' : 'widget.qr.show')}
        </button>
        {st && !on && <span className="app-card__muted">{t('widget.qr.needOn')}</span>}
        {st?.needsReinstall && <span className="app-card__muted">{t('widget.reinstall')}</span>}
      </div>
    }>
      {!st && !q.error && <p className="share-lede">{t('share.checking')}</p>}
      {q.error && <p className="app-card__note app-card__note--bad">{errText(q.error)}</p>}
      {st && (
        <>
          <p className="share-lede">{t('widget.lede')}</p>
          {st.stoppedByOwner && <p className="app-card__note app-card__note--warn">{t('widget.stopped')}</p>}
          <ul className="widget-sheet__list">
            {st.widgets.map((w) => {
              const p = pending?.id === w.id ? pending.prev : null;
              const checked = w.state !== 'off' || !!p;
              return (
                <li key={w.id} className={`widget-row${p ? ' widget-row--pending' : ''}`}>
                  <div className="widget-row__head">
                    <span className="widget-row__icon" aria-hidden="true">{Array.from(w.title)[0]?.toLocaleUpperCase() ?? '·'}</span>
                    <span className="widget-row__name">
                      <strong>{w.title}</strong>
                      <span className="app-card__muted">{sizes(w)}</span>
                    </span>
                    <Toggle
                      label={w.title}
                      checked={checked}
                      disabled={busy !== null || (!checked && st.stoppedByOwner) || !!p}
                      onChange={(next) => void (next ? preview(w.id) : off(w.id))}
                    />
                  </div>
                  {(busy === `preview:${w.id}` || busy === `off:${w.id}`) && <p className="app-card__muted" role="status">{t('share.checking')}</p>}
                  {w.state === 'on' && !p && (
                    <div className="widget-sheet__status">
                      <span className={`widget-sheet__dot widget-sheet__dot--${w.error || addr === 'error' ? 'bad' : addr === 'starting' ? 'busy' : 'ok'}`} aria-hidden="true" />
                      <span>{w.error ? w.error.text : t('widget.last', { when: clock(w.lastAt) })}</span>
                    </div>
                  )}
                  {w.state === 'changed' && !p && (
                    <p className="app-card__note app-card__note--warn">
                      {t('widget.changed')}{' '}
                      <button type="button" className="share-link" disabled={busy !== null || st.stoppedByOwner} onClick={() => void preview(w.id)}>{t('widget.send')}</button>
                    </p>
                  )}
                  {w.state === 'on' && !p && w.warnings.length > 0 && <p className="app-card__note app-card__note--warn">{warnLine(w.warnings)}</p>}
                  {p && (
                    <div className="widget-row__pending">
                      <WidgetPreview title={w.title} doc={p.doc} image={p.image} />
                      <div className="widget-row__consent">
                        <p><strong>{t('widget.consent.lead')}</strong> {t('widget.consent.text')}</p>
                        {p.warnings.length > 0 && <p className="app-card__note app-card__note--warn">{warnLine(p.warnings)}</p>}
                        <div className="widget-row__actions">
                          <button type="button" className="app-card__launch" disabled={busy !== null} onClick={() => void consent(w.id, p.declSha)}>
                            {busy === `consent:${w.id}` ? t('share.checking') : t('widget.send')}
                          </button>
                          <button type="button" className="share-link" disabled={busy !== null} onClick={() => setPending(null)}>{t('widget.cancel')}</button>
                        </div>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {on && addr === 'starting' && <p className="app-card__muted">{t('widget.addr.starting')}</p>}
          {on && addr === 'error' && <p className="app-card__note app-card__note--bad">{t('widget.addr.error', { why: st.address.error ?? '' })}</p>}
          {/* The steps stay once a QR was made here: the phone opening it ends the QR, not the owner's setup. */}
          {on && addr === 'on' && (liveLink || link || st.address.temporary) && (
            <section className="widget-sheet__phone">
              {liveLink && (
                <div className="widget-sheet__qr">
                  <HandsfreeQr value={liveLink.url} label={t('widget.qr.label')} />
                  <p className="app-card__muted">{t('widget.qr.hint')}</p>
                </div>
              )}
              {(liveLink || link) && (
              <ol className="widget-sheet__steps">
                <li>{t('widget.step.1')}</li>
                <li>{t('widget.step.2')}</li>
                <li>{t('widget.step.3', { name })}</li>
                <li>{t('widget.step.4')}</li>
                <li>{t('widget.step.5', { name })}</li>
                {many && <li>{t('widget.step.6')}</li>}
              </ol>
              )}
              {st.installed && (liveLink || link) && <p className="app-card__muted">{t('widget.qr.newNote')}</p>}
              {st.address.temporary && <p className="app-card__note app-card__note--warn">{t('widget.temporary')}</p>}
            </section>
          )}
          {err && <p className="app-card__note app-card__note--bad" role="alert">{err}</p>}
        </>
      )}
    </Sheet>
  );
}
