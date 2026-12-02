import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiClient } from '../../api/client';
import { useApi } from '../../context/VaultContext';
import { Sheet, useShareT } from '../apps/Sheet';
import { Toggle } from '../settings/SettingRow';
import { copyPreservingUnicode } from '../../lib/clipboard';
import { confirmAction } from '../../lib/desktop';
import { useI18n } from '../../context/I18nContext';
import {
  changeSharePassword, closeLiveShare, EDGE_STATUS_KEY, fetchGuestChanges, guestChangesKey, openLiveShare, renewLiveShare, revealLiveShare, revokeShareDevice, setShareAccess, undoGuestRound, useEdgeStatus, useLiveShares, useRefreshShares,
  type LiveShare, type ShareAccess, type ShareKind, type ShareSecret,
} from '../../lib/sharesApi';
import {
  clock, connectedNames, copyWanted, deviceSeen, edgeRetrying, errorKey, isFixed, levelKey, levelOf, newLevel, openRound, passwordFace, passwordOk, phoneNarrowed, quickReasonShown, shareDevices, sheetPhase, shareFor, shownLevels, stageStep, suggestPassword, PASSWORD_MIN,
} from './shareSheetModel';
import { EdgeFormRow, EdgeOpenRow } from './EdgeConnect';
import './ShareSheet.css';

/**
 * The live-link sheet (tunel-paylasim, approved drawing rapor.html section 2): before opening
 * (what the guest can do, the AI switch for an app with an agent, the optional password), while
 * starting (the stage, never a link that does not answer yet), open (link, password, Kopyala,
 * who is connected, Linki kapat) and failed (the reason, Tekrar dene).
 */
export interface ShareSheetProps {
  kind: ShareKind;
  vault: string;
  slug: string;
  name: string;
  onClose: () => void;
  /** app: the settings the app reads with the owner's keys (its store's `settings` line), if any. */
  settingsLine?: string | null;
  /** app: the agent its questions reach (shows the AI switch), or null. */
  agent?: string | null;
  /** app: stopped by the owner (no link until it runs again). */
  stopped?: boolean;
  /** A link being opened again (the pill's Yeniden aç): its AI and password choices seed the form. */
  prior?: { ai: boolean; password: boolean; access?: ShareAccess };
}

interface AppFacts { agent: string | null; settingsLine: string | null; stopped: boolean; loading: boolean }

/**
 * app: what the form says about the app (its agent, the keys line, stopped). Taken from the
 * caller when it passed them (the app page); otherwise read from the app itself by vault and slug,
 * so a form opened from anywhere (the pill) never shows less than the app page's form does.
 * Same query keys as the Apps page and the app page: one cache.
 */
function useAppFacts(kind: ShareKind, vault: string, slug: string, given: Pick<ShareSheetProps, 'agent' | 'settingsLine' | 'stopped'>): AppFacts {
  const vapi = useMemo(() => new ApiClient(vault), [vault]);
  const needRow = kind === 'app' && (given.agent === undefined || given.stopped === undefined);
  const needStore = kind === 'app' && given.settingsLine === undefined;
  const apps = useQuery({
    queryKey: ['apps', 'mac'],
    queryFn: () => vapi.get<{ apps: Array<{ slug: string; vault?: string; agent?: string | null; stoppedByOwner?: boolean }> }>('/apps'),
    enabled: needRow,
    staleTime: 3000,
  });
  const store = useQuery({
    queryKey: ['app-store', vault, slug],
    queryFn: () => vapi.get<{ can?: Array<{ kind: string; text: string }> }>(`/apps/${encodeURIComponent(slug)}/store`),
    enabled: needStore,
    staleTime: 10_000,
  });
  // The list is every app on this Mac (apps-tek-yer C2): the one of THIS project, never a namesake.
  const row = apps.data?.apps.find((a) => a.slug === slug && (a.vault ?? vault) === vault);
  return {
    agent: given.agent !== undefined ? given.agent : (row?.agent ?? null),
    stopped: given.stopped !== undefined ? given.stopped : !!row?.stoppedByOwner,
    settingsLine: given.settingsLine !== undefined ? given.settingsLine : (store.data?.can?.find((c) => c.kind === 'settings')?.text ?? null),
    loading: (needRow && apps.isPending) || (needStore && store.isPending),
  };
}

export function ShareSheet({ kind, vault, slug, name, onClose, prior, ...given }: ShareSheetProps) {
  const api = useApi();
  const t = useShareT();
  const refresh = useRefreshShares();
  const rows = useLiveShares();
  const share = shareFor(rows.data, kind, vault, slug);
  const phase = sheetPhase(share);
  const facts = useAppFacts(kind, vault, slug, given);
  const { agent, settingsLine, stopped } = facts;

  // The AI choice starts from the link being opened again (a broken row, or the pill's prior),
  // never silently off; the owner's own flip wins.
  const [aiPick, setAi] = useState<boolean | null>(null);
  const ai = aiPick ?? !!(prior?.ai ?? (share?.state === 'broken' ? share.ai : false));
  const [pwOn, setPwOn] = useState(!!prior?.password);
  // What guests may do. A new link starts at newLevel (a board View, an app Kullanabilir), a link
  // being opened again at its own level; the open link's level is the server's, and a change there
  // applies at once to everyone connected (D6).
  const [levelPick, setLevel] = useState<ShareAccess | null>(null);
  const again = prior ?? (share?.state === 'broken' ? share : null);
  const level: ShareAccess = levelPick ?? (again ? levelOf(again) : newLevel(kind));
  /** The AI switch counts only at Kullanabilir: at Yalnız görüntüleme the server ignores it and the form hides it. */
  const aiOn = ai && level === 'edit';
  const [levelBusy, setLevelBusy] = useState<ShareAccess | null>(null);
  const vapi = useMemo(() => new ApiClient(vault), [vault]);
  const qc = useQueryClient();
  const isBoard = kind === 'board';
  // board: the copy while the Mac sleeps (tahta-uyku-kopya). On by default once connected.
  const edge = useEdgeStatus(isBoard);
  const [copyOn, setCopyOn] = useState(true);
  const withCopy = isBoard && copyWanted(edge.data, copyOn);
  const [pw, setPw] = useState(() => suggestPassword());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [secret, setSecret] = useState<({ id: string } & ShareSecret) | null>(null);
  const [copied, setCopied] = useState<'link' | 'pw' | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);

  // The link and password are read back once per open share, by the owner's own page (D8).
  const shareId = phase === 'open' ? share!.id : null;
  useEffect(() => {
    if (!shareId || secret?.id === shareId) return;
    let live = true;
    revealLiveShare(api, shareId)
      .then((r) => { if (live) setSecret({ id: shareId, ...r }); })
      .catch((e) => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [api, shareId, secret?.id]);

  const start = async () => {
    if (busy) return;
    if (pwOn && !passwordOk(pw)) { setErr(t('liveShare.password.short', { n: String(PASSWORD_MIN) })); return; }
    setBusy(true); setErr(null);
    try {
      await openLiveShare(api, { kind, vault, slug, password: pwOn ? pw : null, ai: kind === 'app' && !!agent && aiOn, access: level, ...(isBoard ? { copy: withCopy } : {}) });
      refresh();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  /** The open link's level, changed on the spot; the chosen one shows while the server takes it. */
  const changeLevel = async (next: ShareAccess) => {
    if (!share || levelBusy || next === levelOf(share)) return;
    setLevelBusy(next); setErr(null);
    try { await setShareAccess(api, share.id, next); refresh(); } catch (e) { setErr((e as Error).message); } finally { setLevelBusy(null); }
  };

  // board, open: the round guests are making now, and its "Undo all" (D5).
  const rounds = useQuery({
    queryKey: guestChangesKey(vault, slug),
    queryFn: () => fetchGuestChanges(vapi, slug),
    enabled: isBoard && phase === 'open',
    refetchInterval: 4_000,
    staleTime: 1_000,
  });
  const round = isBoard && share ? openRound(rounds.data, share.id) : null;
  const [undoNote, setUndoNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const undoAll = async () => {
    if (!round || busy) return;
    setBusy(true); setErr(null); setUndoNote(null);
    try {
      const r = await undoGuestRound(vapi, slug, round.share, round.round);
      setUndoNote({ text: r.skipped.length
        ? t('liveShare.changes.skipped', { n: String(r.undone), m: String(r.skipped.length), names: r.skippedLabels.join(', ') })
        : t('liveShare.changes.done', { n: String(r.undone) }) });
    } catch (e) { setUndoNote({ text: (e as Error).message, bad: true }); } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: guestChangesKey(vault, slug) });
    }
  };
  const close = async (then?: () => void) => {
    if (!share || busy) return;
    setBusy(true); setErr(null);
    try {
      await closeLiveShare(api, share.id); setSecret(null); refresh();
      // A copy that could not be deleted yet shows its pending line on the form.
      if (share.copy?.on) void qc.invalidateQueries({ queryKey: EDGE_STATUS_KEY });
      then?.();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  /** A failed start: drop it and start again with the sheet's settings. A failed link that had a
   *  password this sheet never saw (opened elsewhere) goes back to the form, never opens without one. */
  const retry = async () => {
    if (!share || busy) return;
    const hadPassword = share.password;
    setBusy(true); setErr(null);
    try {
      await closeLiveShare(api, share.id);
      if (hadPassword && !pwOn) { setPwOn(true); refresh(); return; }
      await openLiveShare(api, { kind, vault, slug, password: pwOn ? pw : null, ai: kind === 'app' && !!agent && aiOn, access: level, ...(isBoard ? { copy: withCopy } : {}) });
      refresh();
    } catch (e) { setErr((e as Error).message); refresh(); } finally { setBusy(false); }
  };
  // A fixed App link (app-sabit-pwa D5): "Linki yenile" for everyone, "Çıkar" for one device,
  // "Linki aç" again on a closed one (the same link, the same people), a new password after a restart.
  const [note, setNote] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const renew = async () => {
    if (!share || busy) return;
    if (!(await confirmAction({ title: t('liveShare.renew.confirmTitle', { name }), body: t('liveShare.renew.confirmBody'), confirmLabel: t('liveShare.renew'), destructive: true }))) return;
    setBusy(true); setErr(null); setNote(null);
    try {
      const r = await renewLiveShare(api, share.id);
      setSecret((s) => (s && s.id === share.id ? { ...s, link: r.link } : s));
      setNote(t(share.state === 'closed' ? 'liveShare.renew.doneClosed' : 'liveShare.renew.done'));
      refresh();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const removeDevice = async (chain: string) => {
    if (!share || removing) return;
    setRemoving(chain); setErr(null); setNote(null);
    try { await revokeShareDevice(api, share.id, chain); refresh(); } catch (e) { setErr((e as Error).message); } finally { setRemoving(null); }
  };
  const reopen = async () => {
    if (!share || busy) return;
    setBusy(true); setErr(null); setNote(null);
    // No password field: the closed link keeps its own (D5), and its level and AI choice come back as they were.
    try { await openLiveShare(api, { kind, vault, slug, ai: share.ai, access: levelOf(share) }); refresh(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const [newPw, setNewPw] = useState<string | null>(null);
  const savePassword = async () => {
    if (!share || busy || newPw === null) return;
    if (!passwordOk(newPw)) { setErr(t('liveShare.password.short', { n: String(PASSWORD_MIN) })); return; }
    setBusy(true); setErr(null);
    try {
      await changeSharePassword(api, share.id, newPw);
      setSecret((s) => (s && s.id === share.id ? { ...s, password: newPw } : s));
      setNewPw(null); refresh();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const copy = async (what: 'link' | 'pw', text: string) => {
    if (await copyPreservingUnicode(text)) {
      setCopied(what);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(null), 1600);
    } else setErr(t('liveShare.copyFailed'));
  };

  const title = t(phase === 'open' ? 'liveShare.titleOpen' : phase === 'closed' ? 'liveShare.titleClosed' : 'liveShare.title', { name });
  const errLine = err && <p className="live-share__err" role="alert">{err}</p>;
  const noteLine = note && <p className="live-share__hint" role="status">{note}</p>;
  const fixed = isFixed(share);
  const renewBtn = <button type="button" className="live-share__quiet" disabled={busy} onClick={() => void renew()} data-testid="live-share-renew">{t('liveShare.renew')}</button>;

  let body: ReactNode;
  let foot: ReactNode;
  if (phase === 'form') {
    body = (
      <>
        <p className="live-share__sub">{t(kind === 'app' ? 'liveShare.sub.app' : 'liveShare.sub.board')}</p>
        <LevelPicker kind={kind} value={level} onChange={(l) => { setLevel(l); setErr(null); }} />
        <p className="live-share__hint live-share__hint--level" data-testid="live-share-level-hint">{t(levelKey(kind, level, 'hint'))}</p>
        {isBoard && level === 'edit' && <p className="live-share__note" role="note">{t('liveShare.level.editNote')}</p>}
        {kind === 'app' && (
          <>
            <div className="live-share__lbl">{t('liveShare.can')}</div>
            <ul className="live-share__list live-share__list--yes">
              {settingsLine && <li>{t('liveShare.can.keys', { what: settingsLine })}</li>}
              {level === 'edit' && !aiOn && <li>{t('liveShare.can.tasks')}</li>}
              <li>{t('liveShare.can.reads')}</li>
            </ul>
          </>
        )}
        {kind === 'app' && (
          <>
            <div className="live-share__lbl">{t('liveShare.never')}</div>
            <ul className="live-share__list live-share__list--no">
              {/* The app may show brain notes it reads, and at Kullanabilir its own tools add and change tasks; the brain's files are not "never", other apps and projects are. */}
              <li>{t('liveShare.never.brain')}</li>
              <li>{t('liveShare.never.files')}</li>
            </ul>
          </>
        )}
        {kind === 'app' && agent && level === 'edit' && (
          <div className="live-share__switch">
            <span>
              {t('liveShare.ai')}
              <span className="live-share__hint">{t('liveShare.ai.hint')}</span>
              {ai && <span className="live-share__warn" role="note">{t('liveShare.ai.warn', { agent })}</span>}
            </span>
            <Toggle checked={ai} onChange={setAi} label={t('liveShare.ai')} />
          </div>
        )}
        <div className="live-share__switch">
          <span>{t('liveShare.password')}</span>
          <Toggle checked={pwOn} onChange={(on) => { setPwOn(on); setErr(null); }} label={t('liveShare.password')} />
        </div>
        {pwOn && (
          <>
            <label className="live-share__lbl" htmlFor="live-share-pw">{t('liveShare.password.label', { n: String(PASSWORD_MIN) })}</label>
            <div className="live-share__field">
              <input id="live-share-pw" className="live-share__input" value={pw} spellCheck={false} autoComplete="off" onChange={(e) => setPw(e.target.value)} />
              <button type="button" className="app-card__stop" onClick={() => setPw(suggestPassword())}>{t('liveShare.password.new')}</button>
            </div>
            <p className="live-share__hint">{t('liveShare.password.note')}</p>
          </>
        )}
        {isBoard && <EdgeFormRow status={edge.data} on={copyOn} onChange={setCopyOn} board={name} />}
        {stopped &&<p className="live-share__hint" role="note">{t('liveShare.stopped')}</p>}
        {errLine}
      </>
    );
    const openBtn = <button type="button" className="app-card__launch" disabled={busy || !!stopped || facts.loading} onClick={() => void start()}>{t('liveShare.open')}</button>;
    foot = isBoard ? (
      <>
        <span className="live-share__hint live-share__foot-note">{t(withCopy ? 'liveShare.edge.foot' : 'liveShare.awake')}</span>
        {openBtn}
      </>
    ) : (
      <>
        <button type="button" className="app-card__stop" onClick={onClose}>{t('liveShare.cancel')}</button>
        {openBtn}
      </>
    );
  } else if (phase === 'starting') {
    body = (
      <>
        <p className="live-share__sub" role="status"><span className="live-share__spin" aria-hidden="true" />{t(`liveShare.stage.${share!.stage ?? 'download'}`, { n: String(stageStep(share!.stage)) })}</p>
        <p className="live-share__hint">{t('liveShare.starting.note')}</p>
        {errLine}
      </>
    );
    foot = (
      <>
        <button type="button" className="app-card__stop" disabled={busy} onClick={() => void close()}>{t('liveShare.cancel')}</button>
        <button type="button" className="app-card__launch" disabled>{t('liveShare.open')}</button>
      </>
    );
  } else if (phase === 'open') {
    body = (
      <>
        <p className="live-share__sub">{t(fixed ? 'liveShare.fixed.sub' : 'liveShare.open.sub')}</p>
        <label className="live-share__lbl" htmlFor="live-share-link">
          {t('liveShare.link')}
          {fixed && <span className="live-share__chip" data-testid="live-share-fixed">{t('liveShare.fixed.chip')}</span>}
        </label>
        <div className="live-share__field">
          <input id="live-share-link" className="live-share__input" readOnly value={secret?.link ?? ''} placeholder="…" onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="app-card__launch" disabled={!secret} onClick={() => secret && void copy('link', secret.link)}>{copied === 'link' ? t('liveShare.copied') : t('liveShare.copy')}</button>
        </div>
        {quickReasonShown(share) && <p className="live-share__hint" data-testid="live-share-quick-reason">{t('liveShare.fixed.quickReason')}</p>}
        {edgeRetrying(share) && <p className="live-share__hint" data-testid="live-share-edge-retrying">{t('liveShare.fixed.edgeRetrying')}</p>}
        <PasswordRow
          face={passwordFace(share!, secret?.password)}
          value={secret?.password ?? ''}
          copied={copied === 'pw'}
          onCopy={() => secret?.password && void copy('pw', secret.password)}
          editing={newPw}
          onEdit={(v) => { setNewPw(v); setErr(null); }}
          onSave={() => void savePassword()}
          busy={busy}
        />
        {isBoard ? (
          <>
            <LevelPicker value={levelBusy ?? levelOf(share)} onChange={(l) => void changeLevel(l)} busy={levelBusy !== null} />
            <p className="live-share__hint live-share__hint--level">{t('liveShare.level.live')}</p>
            {round && (
              <div className="live-share__changes" data-testid="live-share-changes">
                <span className="live-share__changes-t">
                  <b>{t(round.count === 1 ? 'liveShare.changes.title.one' : 'liveShare.changes.title.other', { n: String(round.count) })}</b>
                  <span>{t('liveShare.changes.since', { time: clock(round.at) })}</span>
                </span>
                <button type="button" className="app-card__stop" disabled={busy} onClick={() => void undoAll()}>{t('liveShare.changes.undo')}</button>
              </div>
            )}
            {undoNote && <p className={undoNote.bad ? 'live-share__err' : 'live-share__hint'} role="status">{undoNote.text}</p>}
            <EdgeOpenRow share={share!} />
          </>
        ) : (
          <>
            <LevelPicker kind="app" value={levelBusy ?? levelOf(share)} onChange={(l) => void changeLevel(l)} busy={levelBusy !== null} />
            <p className="live-share__hint live-share__hint--level" data-testid="live-share-level-hint">{t(levelKey('app', levelBusy ?? levelOf(share), 'hint'))} {t('liveShare.level.live')}</p>
            {phoneNarrowed(share!, levelBusy ?? levelOf(share), !!agent) && <p className="live-share__hint" data-testid="live-share-phone-narrowed">{t('liveShare.fixed.phoneToo')}</p>}
            <p className="live-share__hint">{t(fixed ? 'liveShare.fixed.lid' : 'liveShare.lid')}</p>
            {fixed && <DeviceList share={share!} removing={removing} onRemove={(chain) => void removeDevice(chain)} />}
          </>
        )}
        {noteLine}
        {errLine}
      </>
    );
    // A fixed App link's guests are devices (listed above), never names: the foot says only how many.
    const names = fixed ? '' : connectedNames(share!, (n) => t('liveShare.guestLabel', { name: n }));
    foot = (
      <>
        <span className="live-share__live"><span className="live-share__dot" aria-hidden="true" />{share!.people === 0 ? t('liveShare.people.none') : names ? t('liveShare.people.nowNames', { n: String(share!.people), names }) : t('liveShare.people.now', { n: String(share!.people) })}</span>
        <span className="live-share__grow" />
        {fixed && renewBtn}
        <button type="button" className="app-card__stop" disabled={busy} onClick={() => void close()}>{t('liveShare.closeLink')}</button>
      </>
    );
  } else if (phase === 'closed') {
    // Drawing B, below: a fixed link the owner closed. Reopening brings the same link and the same people.
    body = (
      <>
        <p className="live-share__sub">{t('liveShare.closed.sub')}</p>
        {stopped && <p className="live-share__hint" role="note">{t('liveShare.stopped')}</p>}
        {noteLine}
        {errLine}
      </>
    );
    foot = (
      <>
        <span className="live-share__grow" />
        {renewBtn}
        <button type="button" className="app-card__launch" disabled={busy || !!stopped || facts.loading} onClick={() => void reopen()}>{t('liveShare.open')}</button>
      </>
    );
  } else {
    body = (
      <>
        <p className="live-share__err" role="alert">{t(errorKey(share!.error))}</p>
        {err && <p className="live-share__err">{err}</p>}
      </>
    );
    foot = (
      <>
        <button type="button" className="app-card__stop" disabled={busy} onClick={() => void close(onClose)}>{t('liveShare.dismiss')}</button>
        <button type="button" className="app-card__launch" disabled={busy} onClick={() => void retry()}>{t('liveShare.retry')}</button>
      </>
    );
  }

  return (
    <Sheet title={title} onClose={onClose} foot={foot}>
      <div className="live-share">{body}</div>
    </Sheet>
  );
}

/**
 * The open sheet's password row (D7): the plain password with Kopyala while it is in memory;
 * after a restart "Şifre ayarlı" with Değiştir (drawing B), which opens a new password in place.
 */
function PasswordRow({ face, value, copied, onCopy, editing, onEdit, onSave, busy }: {
  face: 'none' | 'shown' | 'set'; value: string; copied: boolean; onCopy: () => void;
  editing: string | null; onEdit: (v: string | null) => void; onSave: () => void; busy: boolean;
}) {
  const t = useShareT();
  if (face === 'none') return null;
  if (face === 'shown') {
    return (
      <>
        <label className="live-share__lbl" htmlFor="live-share-pass">{t('liveShare.passwordShort')}</label>
        <div className="live-share__field">
          <input id="live-share-pass" className="live-share__input" readOnly value={value} onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="app-card__stop" disabled={!value} onClick={onCopy}>{copied ? t('liveShare.copied') : t('liveShare.copy')}</button>
        </div>
      </>
    );
  }
  if (editing !== null) {
    return (
      <>
        <label className="live-share__lbl" htmlFor="live-share-newpw">{t('liveShare.password.label', { n: String(PASSWORD_MIN) })}</label>
        <div className="live-share__field">
          <input id="live-share-newpw" className="live-share__input" value={editing} spellCheck={false} autoComplete="off" autoFocus onChange={(e) => onEdit(e.target.value)} />
          <button type="button" className="live-share__quiet" disabled={busy} onClick={() => onEdit(null)}>{t('liveShare.cancel')}</button>
          <button type="button" className="app-card__stop" disabled={busy} onClick={onSave}>{t('liveShare.fixed.pwSave')}</button>
        </div>
        <p className="live-share__hint">{t('liveShare.fixed.pwKeeps')}</p>
      </>
    );
  }
  return (
    <>
      <div className="live-share__lbl">{t('liveShare.passwordShort')}</div>
      <div className="live-share__field" data-testid="live-share-pw-set">
        <span className="live-share__set">{t('liveShare.fixed.pwSet')}</span>
        <button type="button" className="app-card__stop" disabled={busy} onClick={() => onEdit(suggestPassword())}>{t('liveShare.fixed.pwChange')}</button>
      </div>
      <p className="live-share__hint">{t('liveShare.fixed.pwKeeps')}</p>
    </>
  );
}

/**
 * "Bu app hangi cihazlarda" (drawing A, D17): each device that came back, its label from the
 * server, when it was last on, and Çıkar. A device on it in the last two minutes gets the green dot.
 */
function DeviceList({ share, removing, onRemove }: { share: LiveShare; removing: string | null; onRemove: (chain: string) => void }) {
  const t = useShareT();
  const { locale } = useI18n();
  const devices = shareDevices(share);
  const now = Date.now();
  const listId = useId();
  const seenText = (lastSeen: string): string => {
    const s = deviceSeen(lastSeen, now);
    if (s.when === 'now') return t('liveShare.devices.now');
    if (s.when === 'today') return s.time;
    if (s.when === 'yesterday') return t('liveShare.devices.yesterday', { time: s.time });
    const d = new Date(lastSeen);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  };
  return (
    <>
      <div className="live-share__lbl" id={listId}>{t('liveShare.devices.title')}</div>
      {devices.length === 0 ? (
        <p className="live-share__hint" data-testid="live-share-devices-none">{t('liveShare.devices.none')}</p>
      ) : (
        <ul className="live-dev" aria-labelledby={listId} data-testid="live-share-devices">
          {devices.map((d) => {
            const on = deviceSeen(d.lastSeen, now).when === 'now';
            return (
              <li key={d.chain} className="live-dev__row">
                <span className={on ? 'live-share__dot' : 'live-share__dot live-share__dot--idle'} aria-hidden="true" />
                <span className="live-dev__name">{d.label}</span>
                <span className="live-dev__seen">{seenText(d.lastSeen)}</span>
                <button type="button" className="app-card__stop live-dev__out" disabled={removing !== null} aria-label={t('liveShare.devices.removeOne', { label: d.label })} onClick={() => onRemove(d.chain)}>
                  {removing === d.chain ? t('liveShare.devices.removing') : t('liveShare.devices.remove')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="live-share__hint">{t('liveShare.devices.hint')}</p>
    </>
  );
}

const LEVEL_ICON: Record<ShareAccess, ReactNode> = {
  view: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  comment: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />,
  edit: <><path d="M4 20h4L19 9l-4-4L4 16v4z" /><path d="M14 6l4 4" /></>,
};
/** An app's "Kullanabilir": a pointer pressing, not the board's pencil. */
const APP_USE_ICON: ReactNode = <><path d="M9 4v9.5l-2-2a1.6 1.6 0 0 0-2.3 2.3L9.5 19h8l1.5-6.5V10a1.5 1.5 0 0 0-3 0V9a1.5 1.5 0 0 0-3 0V8a1.5 1.5 0 0 0-3 0V4a1.5 1.5 0 0 0-3 0z" /></>;

/**
 * "Guests can": a board's View | Comment | Edit (frames s1, s2), an app's Kullanabilir |
 * Yalnız görüntüleme (app-link-salt-okur). Native radios, so arrows and the screen reader work.
 */
function LevelPicker({ kind = 'board', value, onChange, busy = false }: { kind?: ShareKind; value: ShareAccess; onChange: (l: ShareAccess) => void; busy?: boolean }) {
  const t = useShareT();
  const name = useId();
  return (
    <fieldset className="live-seg" aria-busy={busy || undefined} data-testid="live-share-level">
      <legend className="live-share__lbl">{t('liveShare.guestsCan')}</legend>
      <div className="live-seg__row">
        {shownLevels(kind).map((l) => (
          <label key={l} className="live-seg__opt" data-on={l === value ? 'true' : undefined}>
            <input type="radio" name={name} value={l} checked={l === value} disabled={busy} onChange={() => onChange(l)} />
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{kind === 'app' && l === 'edit' ? APP_USE_ICON : LEVEL_ICON[l]}</svg>
            <span>{t(levelKey(kind, l, 'name'))}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** "Canlı link" beside an app's Open/Stop/Share or on a board's top row; "● Canlı link açık" while one is live. */
export function LiveShareButton({ initialOpen = false, ...props }: Omit<ShareSheetProps, 'onClose'> & { className?: string; label?: string; initialOpen?: boolean }) {
  const t = useShareT();
  const rows = useLiveShares();
  const [open, setOpen] = useState(false);
  // Opened on request (the app window's Paylaş), always after the page around it is up.
  useEffect(() => { if (initialOpen) setOpen(true); }, [initialOpen]);
  const share = shareFor(rows.data, props.kind, props.vault, props.slug);
  const live = !!share && share.state === 'open';
  return (
    <>
      <button type="button" className={`${props.className ?? 'app-card__stop'} live-share-btn`} data-live={live ? 'true' : undefined} onClick={() => setOpen(true)} data-testid={`live-share-${props.kind}`}>
        {live && <span className="live-share__dot" aria-hidden="true" />}
        {live || !props.label ? t(live ? 'liveShare.buttonOn' : 'liveShare.button') : props.label}
      </button>
      {open && <ShareSheet {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
