import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../context/VaultContext';
import { useShareT } from '../apps/Sheet';
import { Toggle } from '../settings/SettingRow';
import { openExternalUrl } from '../../lib/desktop';
import { connectEdge, disconnectEdge, EDGE_STATUS_KEY, type EdgeStatus, type LiveShare } from '../../lib/sharesApi';
import { copyLine, edgeErrorKey, edgeHost, EDGE_TOKEN_PAGE, pendingFor } from './shareSheetModel';

/**
 * The board sheet's "Mac uyurken son hâli göster" row (tahta-uyku-kopya, approved drawing frames
 * 1-3). Not connected: one row with "Bağlan", which opens the three steps and the key field in
 * place. Connected: the switch, the account and address, "Bağlantıyı kes". The key is pasted here
 * only (D10, the owner's own page) and never comes back to any screen.
 */

/** A refusal's code and the request's own message (shown when the code has no line of its own). */
function errOf(e: unknown): { code: string; message: string } {
  const code = typeof (e as { code?: unknown })?.code === 'string' ? (e as { code: string }).code : '';
  const message = e instanceof Error ? e.message : '';
  return { code, message };
}

/** Before the link opens (frames 1 and 2). */
export function EdgeFormRow({ status, on, onChange, board }: { status: EdgeStatus | undefined; on: boolean; onChange: (on: boolean) => void; board: string }): ReactNode {
  const t = useShareT();
  const api = useApi();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<'connect' | 'disconnect' | null>(null);
  const [err, setErr] = useState<{ code: string; message: string } | null>(null);
  // An older server (no edge route) or a failed read: the sheet is today's.
  if (!status) return null;

  const pending = pendingFor(status, board);
  const pendingLines = pending.map((p) => <p key={`${p.board}-${p.since}`} className="live-share__note" role="status" data-testid="edge-pending">{t('liveShare.edge.pending')}</p>);
  const errKey = err ? edgeErrorKey(err.code) : null;
  const errLine = err && (
    <p className="live-share__err" role="alert" data-testid="edge-error">
      {errKey
        ? t(errKey, { names: status.unprotected?.length ? ` (${status.unprotected.join(', ')})` : '' })
        : err.message || t('liveShare.edge.err.unreachable')}
    </p>
  );

  const connect = async () => {
    const token = key.trim();
    if (!token || busy) return;
    setBusy('connect'); setErr(null);
    try {
      const next = await connectEdge(api, token);
      qc.setQueryData(EDGE_STATUS_KEY, next);
      setKey(''); setOpen(false); onChange(true);
    } catch (e) {
      // not_protected: the projects whose settings could not be read come with the status read.
      setErr(errOf(e));
      void qc.invalidateQueries({ queryKey: EDGE_STATUS_KEY });
    } finally { setBusy(null); }
  };
  const disconnect = async () => {
    if (busy) return;
    setBusy('disconnect'); setErr(null);
    try {
      const next = await disconnectEdge(api);
      qc.setQueryData(EDGE_STATUS_KEY, next);
    } catch (e) { setErr(errOf(e)); } finally { setBusy(null); }
  };

  if (status.connected) {
    const exhausted = status.lastError === 'edge_exhausted';
    return (
      <div className="live-edge" data-testid="edge-row" data-state="connected">
        <div className="live-share__switch">
          <span>
            {t('liveShare.edge.title')}
            <span className="live-share__hint">{t('liveShare.edge.onHint')}</span>
          </span>
          <Toggle checked={on && !exhausted} disabled={exhausted} onChange={onChange} label={t('liveShare.edge.title')} />
        </div>
        <p className="live-share__note live-edge__account" data-testid="edge-account">
          <span>{t('liveShare.edge.connected')} <b>{status.account?.name ?? ''} · {edgeHost(status.address)}</b></span>
          <button type="button" className="live-edge__link" disabled={busy !== null} onClick={() => void disconnect()}>{t('liveShare.edge.disconnect')}</button>
        </p>
        {exhausted && <p className="live-share__note" role="status" data-testid="edge-fallback">{t('liveShare.edge.exhausted')}</p>}
        {pendingLines}
        {errLine}
      </div>
    );
  }

  if (!open) {
    return (
      <div className="live-edge" data-testid="edge-row" data-state="off">
        <div className="live-share__switch">
          <span>
            {t('liveShare.edge.title')}
            <span className="live-share__hint">{t('liveShare.edge.offHint')}</span>
          </span>
          <button type="button" className="app-card__stop" onClick={() => { setOpen(true); setErr(null); }} data-testid="edge-connect-open">{t('liveShare.edge.connect')}</button>
        </div>
        {pendingLines}
      </div>
    );
  }

  return (
    <div className="live-edge live-edge--open" data-testid="edge-row" data-state={busy === 'connect' ? 'connecting' : 'steps'}>
      <div className="live-share__switch">
        <span>
          {t('liveShare.edge.connectTitle')}
          <span className="live-share__hint">{t('liveShare.edge.connectHint')}</span>
        </span>
        <button type="button" className="live-edge__link" disabled={busy !== null} onClick={() => { setOpen(false); setErr(null); setKey(''); }}>{t('liveShare.cancel')}</button>
      </div>
      <ol className="live-edge__steps">
        <li>
          <button type="button" className="live-edge__link live-edge__link--strong" onClick={() => { void openExternalUrl(EDGE_TOKEN_PAGE); }}>{t('liveShare.edge.step1')} ↗</button>
          {' '}{t('liveShare.edge.step1Note')}
        </li>
        <li>{t('liveShare.edge.step2')}</li>
        <li>{t('liveShare.edge.step3')}</li>
      </ol>
      <label className="live-share__lbl" htmlFor="live-edge-key">{t('liveShare.edge.keyLabel')}</label>
      <div className="live-share__field">
        <input
          id="live-edge-key"
          className="live-share__input"
          type="password"
          value={key}
          placeholder={t('liveShare.edge.keyPlaceholder')}
          autoComplete="off"
          spellCheck={false}
          disabled={busy !== null}
          onChange={(e) => { setKey(e.target.value); setErr(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void connect(); } }}
        />
        <button type="button" className="app-card__launch" disabled={!key.trim() || busy !== null} onClick={() => void connect()} data-testid="edge-connect">{t('liveShare.edge.connectBtn')}</button>
      </div>
      {busy === 'connect'
        ? <p className="live-share__sub" role="status"><span className="live-share__spin" aria-hidden="true" />{t('liveShare.edge.connecting')}</p>
        : <p className="live-share__hint">{t('liveShare.edge.keyNote')}</p>}
      {errLine}
      {pendingLines}
    </div>
  );
}

/** The open link's copy row (frame 3): the switch shown on, its last copy's time or its trouble. */
export function EdgeOpenRow({ share }: { share: LiveShare }): ReactNode {
  const t = useShareT();
  const line = copyLine(share.copy);
  if (!line) return null;
  return (
    <div className="live-edge" data-testid="edge-open" data-state={share.copy?.state}>
      <div className="live-share__switch">
        <span>
          {t('liveShare.edge.title')}
          {!line.bad && <span className="live-share__hint" role="status">{t(line.key, { time: line.time })}</span>}
        </span>
        <Toggle checked={share.copy?.state !== 'fallback'} disabled onChange={() => {}} label={t('liveShare.edge.title')} />
      </div>
      {line.bad && <p className="live-share__err" role="status">{t(line.key, { time: line.time })}</p>}
    </div>
  );
}
