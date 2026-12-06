import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { api } from '../../api/client';
import { CopyButton, fill } from './HandsfreeParts';
import { macAction, macDevices, readMacStatusFresh, refreshMacStatus, useMacStatus } from './macStore';
import { MAC_BAG_MODE_DEFAULT, isHotState, type MacAddressInfo, type MacDevice, type MacStatus } from './macContract';
import { STUCK_LINES, isStuckReason, waitsForPermanent } from './macAddressWait';
import { Toggle } from '../settings/SettingRow';
import { HandsfreeMark } from '../brand/HandsfreeMark';
import { LiveBadge } from './LiveBadge';
import { MacAddressCard } from './MacAddressCard';
import { MacDevices } from './MacDevices';
import { MacFixedAddress } from './MacFixedAddress';
import { confirmAction } from '../../lib/desktop';

/** How long a pairing QR stays on screen (the token's own life on the server). */
const QR_SHOWN_MS = 5 * 60_000;

/**
 * The Hands-free sheet's Mac panel (D20, the "link a device" pattern): ONE main action,
 * "Telefonu bağla", then the Mac's state is shown, not operated. Every project opens on the
 * phone (D18), so there is no project list. The pairing tap runs, in order, stopping at the
 * first failure: setup if missing (its one admin prompt), registration of the permanent address
 * when the edge offers it (D13), a `pairing` start if off (only Return or "Vazgeç" ends it; a
 * message on the Mac never does), then the QR. On a temporary address the QR waits for the
 * permanent one while the Mac can still get it ({@link waitsForPermanent}). Everything else sits
 * under "Gelişmiş". The calls that mint what pairs a KEPT phone carry the owner key (D16,
 * `owner: true`).
 */
export function MacPanel() {
  const { t } = useI18n();
  const status = useMacStatus();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** One line that does not stop the tap (the permanent address could not be had). */
  const [notice, setNotice] = useState<string | null>(null);
  /** The passphrase, held only until the sheet closes (shown once). */
  const [passphrase, setPassphrase] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [devices, setDevices] = useState<MacDevice[]>([]);
  const [devicesLoaded, setDevicesLoaded] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [ownDomain, setOwnDomain] = useState(false);
  /** Bag mode as just flipped here; otherwise the server's reading. */
  const [bag, setBag] = useState<boolean | null>(null);
  const qrTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** A pairing whose run came up on a temporary address: the QR waits for the permanent one. */
  const [waitPermanent, setWaitPermanent] = useState(false);
  const showQrRef = useRef<(() => Promise<void>) | null>(null);

  const phase = status?.phase ?? 'off';
  const deviceCount = status?.deviceCount ?? 0;

  // Opening the panel reads the state fresh: setup or start may have run from the CLI since the
  // last poll (up to 30 s ago while off).
  useEffect(() => { void refreshMacStatus(); }, []);
  const loadDevices = useCallback(async () => { setDevices(await macDevices()); setDevicesLoaded(true); }, []);
  useEffect(() => { void loadDevices(); }, [phase, deviceCount, loadDevices]);

  // The QR is a one-time login: hidden after the first sign-in, or after its 5 minutes.
  const shownAtCount = useRef<number | null>(null);
  useEffect(() => {
    if (qr && shownAtCount.current !== null && deviceCount > shownAtCount.current) setQr(null);
  }, [deviceCount, qr]);
  useEffect(() => () => { if (qrTimer.current) clearTimeout(qrTimer.current); }, []);
  // The permanent address came back (the run's own retry): the waiting pairing shows its QR there.
  // The run ending meanwhile drops the wait and says so (never a card that just vanishes). The
  // store may still hold the "off" read from before this tap's start (its refresh after an action
  // is not awaited, and it polls every 30 s while off), so "ended" is decided only on a FRESH read
  // taken now, never on the store's last one.
  const runMode = status?.mode ?? null;
  const waitRef = useRef(false);
  waitRef.current = waitPermanent;
  useEffect(() => {
    if (!waitPermanent) return;
    if (phase === 'on' || phase === 'starting') {
      if (phase === 'on' && runMode === 'lease') void showQrRef.current?.();
      return;
    }
    let live = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    // A failed read decides nothing: it asks again until the server answers.
    const decide = (): void => {
      void readMacStatusFresh().then((fresh) => {
        if (!live || !waitRef.current) return;
        if (!fresh) { retry = setTimeout(decide, 3_000); return; }
        if (fresh.phase === 'on' || fresh.phase === 'starting') return;
        setWaitPermanent(false);
        setNotice(t('handsfree.mac.waitEnded'));
      });
    };
    decide();
    return () => { live = false; if (retry) clearTimeout(retry); };
  }, [waitPermanent, phase, runMode, t]);

  if (!status) return <section className="hf-sheet-body hf-mac" data-testid="hf-mac-panel" data-phase="off" />;

  const call = async <T,>(key: string, method: 'post' | 'delete', path: string, body: Record<string, unknown> = {}, owner = false): Promise<T | null> => {
    setBusy(key);
    setError(null);
    const r = await macAction<T>(method, path, body, { owner });
    setBusy(null);
    if (!r.ok) { setError(fill(t('handsfree.mac.error'), { msg: r.message })); return null; }
    return r.value;
  };

  const bagChoice = bag ?? status.bagMode ?? MAC_BAG_MODE_DEFAULT;
  const ready = status.setup.sudoers && status.setup.passphrase;
  const registeredHost = status.address?.hostname ?? null;
  const permanentUrl = registeredHost ? `https://${registeredHost}` : status.fixedHostname ? `https://${status.fixedHostname}` : null;
  const on = phase === 'on' || phase === 'stopping';
  const onPermanent = on && (status.mode === 'lease' || status.mode === 'fixed');
  const shownUrl = on ? (status.url ?? permanentUrl) : permanentUrl;
  const canWake = !!registeredHost && devices.some((d) => d.kept && d.wake);
  const firstTime = phase === 'off' && devicesLoaded && devices.length === 0 && !qr && !passphrase && !waitPermanent;
  const pairing = !!qr || waitPermanent;

  /** "Telefonu bağla" and "Telefon ekle": one flow (D20), stopping at the first failure. */
  const pair = async () => {
    shownAtCount.current = null;
    setBusy('pair');
    setError(null);
    setNotice(null);
    const fail = (msg: string) => { setError(fill(t('handsfree.mac.error'), { msg })); setBusy(null); };
    let shown: string | null = null;
    if (!ready) {
      const r = await macAction<{ passphrase: string | null }>('post', 'setup', {}, { owner: true });
      if (!r.ok) { fail(r.message); return; }
      shown = r.value.passphrase;
    }
    const offer = await api.get<MacAddressInfo>('/handsfree/mac/address').catch(() => null);
    let registeredNow = false;
    if (offer?.offer) {
      const r = await macAction<{ passphrase: string | null }>('post', 'address', {}, { owner: true });
      // Registration's passphrase replaces setup's (only one is shown, D13).
      if (r.ok) { registeredNow = true; if (r.value.passphrase) shown = r.value.passphrase; }
      else setNotice(t('handsfree.mac.registerFailed'));
    } else if (offer?.edgeDown) {
      // The edge did not answer: this pairing goes on a temporary address, and the owner is told (D9).
      setNotice(t('handsfree.mac.registerFailed'));
    }
    const now = await refreshMacStatus();
    let mode = now?.mode ?? null;
    let reason = now?.addressReason ?? null;
    if ((now?.phase ?? 'off') === 'off') {
      const r = await macAction<MacStatus>('post', 'start', { pairing: true, bagMode: bagChoice }, { owner: true });
      if (!r.ok) { if (shown) setPassphrase(shown); fail(r.message); return; }
      mode = r.value.mode ?? mode;
      reason = r.value.addressReason ?? null;
    }
    // 7 Dec: a phone linked on a temporary address is stranded once the permanent one comes back
    // (the "random link"). While the Mac can still get it the QR waits; the temporary one is the
    // owner's explicit choice. Read fresh: this very tap may have registered the address.
    const hasPermanent = registeredNow || !!offer?.registered || !!now?.address?.hostname;
    if (waitsForPermanent({ hasPermanent, mode, reason })) {
      if (shown) setPassphrase(shown);
      setWaitPermanent(true);
      setBusy(null);
      return;
    }
    await showQr(shown);
  };

  /** The pairing QR on the address the run is on now. */
  const showQr = async (shown: string | null = null) => {
    setBusy('pair');
    const fail = (msg: string) => { setError(fill(t('handsfree.mac.error'), { msg })); setBusy(null); };
    const q = await macAction<{ url: string }>('post', 'qr', {}, { owner: true });
    if (shown) setPassphrase(shown);
    // A failed QR keeps the wait card (and "Vazgeç") with the error under it.
    if (!q.ok) { fail(q.message); return; }
    setWaitPermanent(false);
    // The baseline is fixed BEFORE the QR shows: set after it, the effect would compare the new
    // count with an earlier pairing's baseline and hide the new QR at once (a second phone).
    shownAtCount.current = (await refreshMacStatus())?.deviceCount ?? deviceCount;
    setQr(q.value.url);
    if (qrTimer.current) clearTimeout(qrTimer.current);
    qrTimer.current = setTimeout(() => setQr(null), QR_SHOWN_MS);
    setBusy(null);
  };

  showQrRef.current = () => showQr();

  /** "Vazgeç" while pairing: the QR (or the wait for the permanent address) goes, and a run this pairing opened ends. */
  const cancelPair = async () => {
    setQr(null);
    setWaitPermanent(false);
    if (status.openedBy === 'pairing' && phase === 'on') await call('stop', 'post', 'stop');
  };
  const openNow = async () => { await call('start', 'post', 'start', { bagMode: bagChoice }); };
  const stop = async () => { await call('stop', 'post', 'stop'); setQr(null); void refreshMacStatus(); };
  const newPassword = async () => {
    const ok = await confirmAction({
      title: t('handsfree.mac.newPassTitle'),
      body: t('handsfree.mac.newPassBody'),
      confirmLabel: t('handsfree.mac.newPassword'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    const r = await call<{ passphrase: string }>('password', 'post', 'password', {}, true);
    if (r?.passphrase) setPassphrase(r.passphrase);
    void loadDevices();
  };
  const flipBag = async (v: boolean) => {
    setBag(v);
    if (!(await call('prefs', 'post', 'prefs', { bagMode: v }))) setBag(null);
  };
  const release = async () => {
    if (!registeredHost) return;
    const ok = await confirmAction({
      title: fill(t('handsfree.mac.releaseTitle'), { host: registeredHost }),
      body: t('handsfree.mac.releaseBody'),
      confirmLabel: t('handsfree.mac.release'),
      cancelLabel: t('common.cancel'),
      destructive: true,
    });
    if (!ok) return;
    await call('release', 'delete', 'address', {}, true);
    void loadDevices();
  };

  const badge = phase === 'starting'
    ? <LiveBadge tone="busy" live={false} label={t('handsfree.mac.starting')} testId="hf-mac-live" />
    : phase === 'stopping'
      ? <LiveBadge tone="busy" live={false} label={t('handsfree.mac.badgeStopping')} testId="hf-mac-live" />
      : phase === 'on'
        ? <LiveBadge
            tone="ok"
            live={!!status.url}
            testId="hf-mac-live"
            label={qr ? t('handsfree.mac.badgeWaiting')
              : status.openedBy === 'phone' && status.wokenBy ? fill(t('handsfree.mac.badgeWoken'), { label: status.wokenBy.deviceLabel })
                : t('handsfree.mac.badgeOnPlain')}
          />
        : <span className="hf-chip" data-testid="hf-mac-live">{t('handsfree.mac.badgeOff')}</span>;
  const stateLine = phase === 'off'
    ? (canWake ? t('handsfree.mac.offLine') : t('handsfree.mac.offLineNoWake'))
    : null;
  // Why this run is on a temporary address, in one line. A reason the Mac can still fix says it
  // keeps trying (and not to install the temporary address, unless the owner chose its QR); one
  // it cannot fix today says what to do.
  const reason = on && !onPermanent ? status.addressReason ?? null : null;
  const stuck = isStuckReason(reason);
  const reasonLine = !reason ? null
    : stuck ? t(STUCK_LINES[reason]!)
      : qr ? null : t('handsfree.mac.addressFallback');

  const qrLines = [
    onPermanent ? t('handsfree.mac.qrPair') : t('handsfree.mac.qrQuick'),
    t('handsfree.mac.qrValid'),
    t('handsfree.mac.notifyThenBack'),
  ];
  // The fallback when iOS drops the token (D6): only on a fixed host, where the app is installed.
  const fallback = qr && onPermanent && !passphrase
    ? (
      <div className="hf-mac-row">
        <p className="hf-quiet" data-testid="hf-mac-fallback">{status.setup.passphraseKept ? t('handsfree.mac.fallbackKept') : t('handsfree.mac.fallbackNew')}</p>
        {!status.setup.passphraseKept && <button type="button" className="hf-btn hf-btn--sm" disabled={!!busy} onClick={() => void newPassword()}>{t('handsfree.mac.newPassword')}</button>}
      </div>
    )
    : null;

  return (
    <section className="hf-sheet-body hf-mac" data-testid="hf-mac-panel" data-phase={phase}>
      {firstTime ? (
        <>
          <div className="hf-card hf-card--hero" data-testid="hf-mac-hero">
            <HandsfreeMark height={40} />
            <div className="hf-hero-text">
              <p className="hf-hero-title">{t('handsfree.mac.pairTitle')}</p>
              <p className="hf-lead">{t('handsfree.mac.pairLead')}</p>
            </div>
          </div>
          <button type="button" className="hf-btn hf-btn--primary hf-btn--block" data-testid="hf-mac-pair" disabled={!!busy} onClick={() => void pair()}>
            {busy === 'pair' ? t('handsfree.mac.pairBusy') : t('handsfree.mac.pair')}
          </button>
          {!status.setup.sudoers && <p className="hf-quiet hf-center">{t('handsfree.mac.adminOnce')}</p>}
        </>
      ) : (
        <div className="hf-card hf-card--hero hf-mac-state" data-testid="hf-mac-hero">
          <div className="hf-card-row">
            <HandsfreeMark height={28} />
            {badge}
          </div>
          {stateLine && <p className="hf-lead" data-testid="hf-mac-state-line">{stateLine}</p>}
        </div>
      )}

      {waitPermanent && (
        <div className="hf-card hf-mac-address" data-testid="hf-mac-wait-permanent">
          <div className="hf-mac-row">
            <p className="hf-quiet">{t('handsfree.mac.phoneAddress')}</p>
            {!stuck && <LiveBadge tone="busy" live={false} label={t('handsfree.mac.waitPermanent')} testId="hf-mac-wait-badge" />}
          </div>
          {registeredHost && <code className="hf-mono hf-url">{registeredHost}</code>}
          <p className="hf-quiet" data-testid="hf-mac-wait-line">{stuck && reason ? t(STUCK_LINES[reason]!) : t('handsfree.mac.waitPermanentLine')}</p>
          <div className="hf-actions">
            <button type="button" className="hf-btn hf-btn--sm" data-testid="hf-mac-pair-temporary" disabled={!!busy} onClick={() => void showQr()}>{t('handsfree.mac.pairTemporary')}</button>
          </div>
        </div>
      )}

      {!firstTime && !waitPermanent && shownUrl && (qr || phase === 'off' || !onPermanent) && (
        <MacAddressCard
          url={shownUrl}
          temporary={on && !onPermanent && !!registeredHost}
          permanent={on ? onPermanent : !!permanentUrl}
          qr={qr}
          qrLines={qrLines}
          foot={<>
            {reasonLine && <p className="hf-quiet" data-testid="hf-mac-address-fallback">{reasonLine}</p>}
            {fallback}
          </>}
        />
      )}

      {passphrase && (
        <div className="hf-card hf-mac-pass" data-testid="hf-mac-pass">
          <p className="hf-quiet">{t('handsfree.mac.passShownOnce')}</p>
          <code className="hf-mono hf-mac-pass-value">{passphrase}</code>
          <div className="hf-actions"><CopyButton text={passphrase} testId="hf-mac-copy-pass" plain /></div>
          {onPermanent && <p className="hf-quiet">{t('handsfree.mac.fallbackShown')}</p>}
        </div>
      )}
      {notice && <p className="hf-quiet" role="status" data-testid="hf-mac-notice">{notice}</p>}

      {on && !pairing && (
        <div className="hf-card hf-mac-power" data-testid="hf-mac-power">
          <p className="hf-quiet">
            {status.sleepAllowed ? t('handsfree.mac.sleepAllowed') : t('handsfree.mac.power')}
            {status.battery.percent !== null && <> · {fill(t('handsfree.mac.battery'), { pct: String(status.battery.percent) })}</>}
            {' · '}
            <span data-testid="hf-mac-bag" data-bag={status.bagMode ? 'on' : 'off'}>{status.bagMode ? t('handsfree.mac.bagShortOn') : t('handsfree.mac.bagShortOff')}</span>
          </p>
          {isHotState(status.thermal?.state) && (
            <p className="hf-mac-heat" data-testid="hf-mac-heat">{t('handsfree.mac.heatLine')}</p>
          )}
          {(status.thermal?.slowed ?? 0) > 0 && (
            <p className="hf-quiet" data-testid="hf-mac-thermal">{fill(t('handsfree.mac.thermalSlowed'), { n: String(status.thermal.slowed) })}</p>
          )}
        </div>
      )}

      {!firstTime && !pairing && <MacDevices devices={devices} busy={!!busy} act={call} onChanged={() => void loadDevices()} />}

      {on && !pairing && <p className="hf-mac-risk" data-testid="hf-mac-risk">{t('handsfree.mac.risk')}</p>}
      {phase === 'off' && !firstTime && !pairing && <p className="hf-quiet" data-testid="hf-mac-bounds">{t('handsfree.mac.bounds')}</p>}

      {pairing ? (
        <div className="hf-actions hf-actions--end">
          <button type="button" className="hf-btn" data-testid="hf-mac-cancel-pair" disabled={!!busy} onClick={() => void cancelPair()}>{t('handsfree.cancel')}</button>
        </div>
      ) : !firstTime && (
        <div className="hf-actions hf-mac-main">
          <button type="button" className="hf-btn" data-testid="hf-mac-add-phone" disabled={!!busy || phase === 'starting' || phase === 'stopping'} onClick={() => void pair()}>
            {busy === 'pair' ? t('handsfree.mac.pairBusy') : t('handsfree.mac.addPhone')}
          </button>
          <span className="hf-mac-main-end">
            {phase === 'off' && <span className="hf-quiet">{t('handsfree.mac.openNowHint')}</span>}
            {phase === 'off'
              ? <button type="button" className="hf-btn hf-btn--primary" data-testid="hf-mac-open-now" disabled={!!busy} onClick={() => void openNow()}>{busy === 'start' ? t('handsfree.mac.starting') : t('handsfree.mac.openNow')}</button>
              : <button type="button" className="hf-btn hf-btn--primary" data-testid="hf-mac-return" disabled={!!busy || phase !== 'on'} onClick={() => void stop()}>{t('handsfree.mac.return')}</button>}
          </span>
        </div>
      )}

      {!pairing && (phase === 'off' || phase === 'on') && (
        <div className="hf-mac-advanced" data-testid="hf-mac-advanced" data-open={advanced ? 'true' : 'false'}>
          <button type="button" className="hf-mac-advanced-head" aria-expanded={advanced} onClick={() => setAdvanced((v) => !v)}>
            <span>{t('handsfree.mac.advanced')}</span>
            <span aria-hidden="true">{advanced ? '⌃' : '›'}</span>
          </button>
          {advanced && (
            <div className="hf-card hf-mac-advanced-body">
              <label className="hf-mac-bag hf-mac-adv-row" data-testid="hf-mac-bag-row">
                <span className="hf-mac-bag-text">
                  <span className="hf-mac-bag-title">{t('handsfree.mac.bag')}</span>
                  <span className="hf-quiet">{t('handsfree.mac.bagNext')}</span>
                </span>
                <Toggle checked={bagChoice} disabled={!!busy} onChange={(v) => void flipBag(v)} />
              </label>
              {bagChoice && <p className="hf-mac-bag-note" data-testid="hf-mac-bag-note">{t('handsfree.mac.bagNote')}</p>}
              <div className="hf-mac-row hf-mac-adv-row">
                <span className="hf-mac-bag-text">
                  <span className="hf-mac-bag-title">{t('handsfree.mac.passTitle')}</span>
                  <span className="hf-quiet">{t('handsfree.mac.passChange')}</span>
                </span>
                <button type="button" className="hf-btn hf-btn--sm" data-testid="hf-mac-new-password" disabled={!!busy || !status.setup.passphrase} onClick={() => void newPassword()}>{t('handsfree.mac.newPassword')}</button>
              </div>
              {/* D20 + the approved S1 state 5: own domain is offered on a registered Mac too (D9: it wins over the dreamcontext.app address). */}
              <div className="hf-mac-adv-row">
                <div className="hf-mac-row">
                  <span className="hf-mac-bag-text">
                    <span className="hf-mac-bag-title">{t('handsfree.mac.ownDomain')}</span>
                    <span className="hf-quiet">{status.fixedHostname ? fill(t('handsfree.mac.fixedCurrent'), { host: status.fixedHostname }) : t('handsfree.mac.ownDomainHint')}</span>
                  </span>
                  <button type="button" className="hf-btn hf-btn--sm" data-testid="hf-mac-own-domain" aria-expanded={ownDomain} onClick={() => setOwnDomain((v) => !v)}>{t('handsfree.mac.ownDomainSetup')} {ownDomain ? '⌃' : '›'}</button>
                </div>
                {ownDomain && <MacFixedAddress />}
              </div>
              {registeredHost && (
                <div className="hf-mac-row hf-mac-adv-row">
                  <span className="hf-mac-bag-text">
                    <span className="hf-mac-bag-title">{t('handsfree.mac.permanent')}</span>
                    <span className="hf-quiet">{t('handsfree.mac.releaseHint')}</span>
                  </span>
                  <button type="button" className="hf-btn hf-btn--sm hf-btn--danger-quiet" data-testid="hf-mac-release" disabled={!!busy || phase !== 'off'} onClick={() => void release()}>{t('handsfree.mac.release')}</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {error && <div className="hf-error" role="alert">{error}</div>}
    </section>
  );
}
