import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useApi, useVaultId } from '../../context/VaultContext';
import { RequestError } from '../../api/client';
import { openExternalUrl } from '../../lib/desktop';
import { MaskedSecretInput } from '../core/MaskedSecretInput';
import { HandsfreeQr } from '../handsfree/HandsfreeParts';
import {
  TelegramShellError, atName, telegramRoutes, telegramShell, useInvalidateTelegram, useTelegramManager, useTelegramStatus,
  type PairingStart, type ShellRefusal, type TelegramStatusRow,
} from '../../api/telegram';
import { CREATION_TTL_MS, TELEGRAM_TOKEN_RE } from '../../../../src/lib/telegram/contract.js';
import { ArtCreate, ArtDone, ArtMacConfirm, ArtMode, ArtModeToggle, ArtNewBot, ArtStart, ArtToken } from './guide-art';
import './telegram.css';

/**
 * The Telegram guide (telegram-rehber C6; owner's pick 29 Nov: "Adım adım, her seferinde tek
 * adım"; approved drawing telegram-rehber-taslak.html). ONE component drives every binding (D1):
 * the bind sheet (Super head ⋯, a member's profile, AutomationDialog) walks 1-6 in place, with no
 * detour to Settings (D2); Settings › Telegram walks 1-4 and then shows its "Hazır" view.
 *
 * Each step is a drawing of the screen the person is about to see, ONE primary action and at most
 * one link, and it moves on by itself from what the server reads (status polls), never from a
 * click that only claims something happened: paste → Start arrived (native confirm raised) →
 * manager active → mode on → bot created → owner's Start.
 *
 * Security (G1-G3): the token lives only in this component's state until its POST answers; the
 * confirm step always draws who is asking (the pending row's label, the same name the macOS sheet
 * shows) and offers "Bu ben değilim", which drops that pairing for good and starts a new one; only
 * the native confirm, with the owner key, makes a binding live.
 */

/** What this guide itself is doing (the rest is read from the server). */
export type GuideLocal =
  | { step: 'auto' }
  | { step: 'create' }
  | { step: 'mode' }
  | { step: 'paste'; reason?: 'expired' | 'notMe' }
  /** The manager pairing: `since` = when it began (an older status read is about another pairing);
   *  `who` = the asker drawn when the confirm was raised (re-asked only with that same name). */
  | { step: 'pairing'; start: PairingStart; since: number; asked: boolean; cancelled: boolean; who: string | null; confirmed?: boolean }
  | { step: 'creating'; link: string; until: number };

export type GuideStep =
  | 'create' | 'mode' | 'paste' | 'start' | 'confirm' | 'modeWait' | 'newbot' | 'creating' | 'newbotStart' | 'done' | 'ready';

/** Steps that wait on Telegram: the status poll runs while one is shown (C6, widened `waiting`). */
export const WAITING_STEPS: readonly GuideStep[] = ['start', 'confirm', 'modeWait', 'newbot', 'creating', 'newbotStart'];

/** A row that says Telegram's /start arrived for THIS pairing: pending, with a user, and read after
 *  the pairing began (the status cache may still hold an earlier pairing's pending row). */
export function pendingSince(row: TelegramStatusRow | null, readAt: number, since: number): boolean {
  return !!row && row.state === 'pending' && !!row.userLabel && readAt > since;
}

/**
 * The step to show, from the guide's own state and the latest status read (C6). Pure: the
 * component tests walk it step by step.
 */
export function resolveGuideStep(local: GuideLocal, s: {
  manager: TelegramStatusRow | null;
  /** The target's own row (the sheet); null in Settings. */
  row: TelegramStatusRow | null;
  readAt: number;
  settings: boolean;
}): GuideStep {
  if (!s.settings && s.row?.state === 'active') return s.row.awaitingStart ? 'newbotStart' : 'done';
  const active = s.manager?.state === 'active';
  // A pairing holds the screen until the owner's confirm made it live: an active manager row read
  // before that is the OLD manager (Settings' "Yeni anahtarı gir" re-keys a live one).
  if (local.step === 'pairing' && !(local.confirmed && active)) {
    return local.asked || pendingSince(s.manager, s.readAt, local.since) ? 'confirm' : 'start';
  }
  if (active) {
    if (s.manager!.managementOff) return 'modeWait';
    if (s.settings) return 'ready';
    return local.step === 'creating' ? 'creating' : 'newbot';
  }
  if (local.step === 'create' || local.step === 'mode' || local.step === 'paste') return local.step;
  return 'create';
}

/** The progress dots: phase A (1-4, once), phase B (5-6, this bot). -1 = not reached, n = current. */
export function guideDots(step: GuideStep): { a: number; b: number } {
  const A: Partial<Record<GuideStep, number>> = { create: 0, mode: 1, paste: 2, start: 3, confirm: 3 };
  const B: Partial<Record<GuideStep, number>> = { newbot: 0, creating: 0, newbotStart: 1 };
  if (step in A) return { a: A[step]!, b: -1 };
  if (step === 'done') return { a: 4, b: 2 };
  return { a: 4, b: step in B ? B[step]! : -1 };
}

/** Telegram's own links only: the guide opens nothing else (D8). */
export function safeTelegramUrl(url: string | null | undefined): string | null {
  return typeof url === 'string' && /^https:\/\/t\.me\/[A-Za-z0-9_/?=&+%.-]*$/.test(url) ? url : null;
}

const BOTFATHER = 'https://t.me/BotFather';
const BOTFATHER_APP = 'https://t.me/BotFather?startapp';
const DELETE_BOT = 'https://t.me/BotFather?start=deletebot';

/** `https://t.me/<bot>?start=dc` for a username Telegram could have issued, else null. */
export function botStartLink(botUsername: string | undefined): string | null {
  const n = (botUsername ?? '').replace(/^@/, '');
  return /^[A-Za-z0-9_]{1,64}$/.test(n) ? `https://t.me/${n}?start=dc` : null;
}

/** Turkish genitive for a name ("Atlas'ın", "Ege'nin", "Doc'un", "Super'in"); `{name}'s` in English. */
export function whoseName(name: string, locale: string): string {
  if (!locale.startsWith('tr')) return /s$/i.test(name) ? `${name}'` : `${name}'s`;
  const lower = name.toLocaleLowerCase('tr');
  const vowels = [...lower].filter((c) => 'aeıioöuü'.includes(c));
  const last = vowels[vowels.length - 1];
  if (!last) return `${name}'in`;
  const v = 'aı'.includes(last) ? 'ı' : 'ei'.includes(last) ? 'i' : 'ou'.includes(last) ? 'u' : 'ü';
  return `${name}'${'aeıioöuü'.includes(lower[lower.length - 1]) ? 'n' : ''}${v}n`;
}

/** Puts nodes into a translated sentence's `{key}` slots (a bold name, a button word). */
function fill(text: string, slots: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{[a-z]+\})/i).map((part, i) => {
    const m = /^\{([a-z]+)\}$/i.exec(part);
    return m && m[1] in slots ? <span key={i}>{slots[m[1]]}</span> : <span key={i}>{part}</span>;
  });
}

export function TelegramGuide({ target, name, settings = false, startAt, onOwnToken, readopt, onReadopt, actions, onReady }: {
  /** `super` or a member slug; null in Settings (the manager only). */
  target: string | null;
  /** The member's display name; null for the Super and in Settings. */
  name: string | null;
  settings?: boolean;
  /** Settings' "Yeni anahtarı gir" (alarm) opens on the paste step. */
  startAt?: 'paste';
  /** "Kendi botunun anahtarını gir" (D11): today's text sheet. */
  onOwnToken?: () => void;
  /** The target had a managed bot before (AA2): offered on step 5 instead of the own-token link. */
  readopt?: { botUsername?: string } | null;
  onReadopt?: () => void;
  /** The done step's actions row (open, remove), drawn by the sheet. */
  actions?: ReactNode;
  /** Settings: the manager is live with the mode on (its "Hazır" view takes over). */
  onReady?: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useApi();
  const { vault } = useVaultId();
  const routes = telegramRoutes(api);
  const invalidate = useInvalidateTelegram();
  const [local, setLocal] = useState<GuideLocal>(startAt ? { step: 'paste' } : { step: 'auto' });
  const [waiting, setWaiting] = useState(false);
  const vaultStatus = useTelegramStatus({ enabled: !settings, waiting });
  const deviceStatus = useTelegramManager({ enabled: settings, waiting });
  const status = settings ? deviceStatus : vaultStatus;
  const manager = status.data?.manager ?? null;
  const row = settings || !target ? null : (vaultStatus.data?.rows.find((r) => r.target === target) ?? null);
  const step = resolveGuideStep(local, { manager, row, readAt: status.dataUpdatedAt, settings });
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReactNode | null>(null);
  const [qr, setQr] = useState(false);
  const pairingRef = useRef<string | null>(null);

  useEffect(() => { setWaiting(WAITING_STEPS.includes(step)); }, [step]);
  useEffect(() => { setQr(false); }, [step]);
  useEffect(() => { if (step === 'ready') onReady?.(); }, [step, onReady]);

  const displayName = name ?? 'Super';
  const whose = whoseName(displayName, locale);
  const myBot = t('telegram.guide.art.myBot');
  const appTitle = t('telegram.guide.art.botfatherApp');

  // Start arrived for THIS pairing: raise the native confirm once, drawing who asks (G3).
  useEffect(() => {
    if (local.step !== 'pairing' || local.asked || step !== 'confirm' && !pendingSince(manager, status.dataUpdatedAt, local.since)) return;
    const label = manager?.state === 'pending' && manager.userLabel ? manager.userLabel : null;
    if (!label) return;
    // "Yeniden sor" re-raises only for the name already shown; a different asker is drawn first.
    if (local.who && local.who !== label) { setLocal({ ...local, who: label, cancelled: true, asked: true }); return; }
    const id = local.start.pairingId;
    pairingRef.current = id;
    setLocal({ ...local, asked: true, cancelled: false, who: label });
    void telegramShell.confirmBinding(id)
      .then((r) => {
        setLocal((l) => (l.step === 'pairing' && l.start.pairingId === id ? (r.ok ? { ...l, confirmed: true } : { ...l, cancelled: true }) : l));
        invalidate();
      })
      .catch((e) => {
        setError(refusalText(t, e));
        setLocal((l) => (l.step === 'pairing' && l.start.pairingId === id ? { ...l, cancelled: true } : l));
      });
  }, [local, step, manager, status.dataUpdatedAt, invalidate, t]);

  // An unused pairing link expires (10 min): back to the paste step with the copy frame (D6).
  useEffect(() => {
    if (local.step !== 'pairing' || local.asked) return;
    const timer = setTimeout(() => setLocal({ step: 'paste', reason: 'expired' }), Math.max(0, local.start.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [local]);

  // A creation that heard nothing in 10 minutes: name both causes, with Telegram's delete link (X6).
  useEffect(() => {
    if (local.step !== 'creating') return;
    const timer = setTimeout(() => { setLocal({ step: 'auto' }); setError('noNews'); }, Math.max(0, local.until - Date.now()));
    return () => clearTimeout(timer);
  }, [local]);

  const open = (url: string | null) => { const u = safeTelegramUrl(url); if (u) void openExternalUrl(u); };

  const submit = (value: string) => {
    const v = value.trim();
    if (!v || busy) return;
    setBusy(true);
    setError(null);
    routes.managerBind(v)
      .then((start) => {
        setToken(''); // G1/W7: the token leaves the state the moment its POST answers
        setBusy(false);
        setLocal({ step: 'pairing', start, since: Date.now(), asked: false, cancelled: false, who: null });
        invalidate();
      })
      .catch((e) => {
        setBusy(false);
        setError(e instanceof RequestError && e.status === 400 ? t('telegram.token.bad') : e instanceof RequestError && e.status === 409 ? t('telegram.token.taken') : t('telegram.error.generic'));
      });
  };

  const onToken = (value: string) => {
    setToken(value);
    // A pasted key submits by itself (D7); a typed one on Enter or "Devam".
    if (TELEGRAM_TOKEN_RE.test(value.trim())) submit(value);
  };

  const notMe = () => {
    // The stranger's pairing is dropped here and never confirmed again; the next paste voids it
    // on the server too (a new bind for the target voids the old pairing, hub B4).
    pairingRef.current = null;
    setError(null);
    setLocal({ step: 'paste', reason: 'notMe' });
  };

  const create = () => {
    if (busy || !target) return;
    setBusy(true);
    setError(null);
    routes.creationRequest(target)
      .then(({ creationId }) => telegramShell.startCreation(creationId))
      .then((r) => {
        setBusy(false);
        setLocal({ step: 'creating', link: r.link, until: Date.now() + CREATION_TTL_MS });
        open(r.link);
      })
      .catch((e) => {
        setBusy(false);
        // Mode off (C3) or no manager: the next status read draws the right step.
        if (e instanceof RequestError && (e.code === 'management_off' || e.code === 'no_manager')) { invalidate(); return; }
        setError(e instanceof TelegramShellError ? refusalText(t, e) : t('telegram.error.generic'));
      });
  };

  if (status.isError && !status.data) {
    return (
      <>
        <p className="tg-error" role="alert" data-testid="tg-status-error">{t('telegram.error.status')}</p>
        <button type="button" className="tg-btn tg-btn--start" onClick={() => void status.refetch()}>{t('telegram.retry')}</button>
      </>
    );
  }
  if (step === 'ready') return null;

  const dots = guideDots(step);
  const errorNode = error === 'noNews'
    ? <p className="tg-error" role="alert">{t('telegram.guide.noNews')} <button type="button" className="tg-link" onClick={() => open(DELETE_BOT)}>{t('telegram.guide.deleteBot')}</button></p>
    : error ? <p className="tg-error" role="alert">{error}</p> : null;

  return (
    <div className="tg-guide" data-testid="tg-guide" data-step={step}>
      <GuideDots dots={dots} settings={settings} botLabel={t('telegram.guide.phaseBot').replace('{whose}', whose)} managerLabel={t('telegram.guide.phaseManager')} />
      <GuideBody
        step={step} local={local} manager={manager} row={row} t={t} whose={whose} displayName={displayName} target={target}
        appTitle={appTitle} myBot={myBot} project={vault ?? ''} busy={busy} token={token} qr={qr}
        onQr={() => setQr((q) => !q)} onToken={onToken} onSubmit={() => submit(token)} open={open}
        goto={(s) => { setError(null); setLocal({ step: s }); }} onCreate={create} onNotMe={notMe}
        onAskAgain={() => { setError(null); setLocal((l) => (l.step === 'pairing' ? { ...l, asked: false, cancelled: false } : l)); }}
        onOwnToken={onOwnToken} readopt={readopt ?? null} onReadopt={onReadopt} actions={actions}
      />
      {errorNode}
    </div>
  );
}

function GuideDots({ dots, settings, managerLabel, botLabel }: { dots: { a: number; b: number }; settings: boolean; managerLabel: string; botLabel: string }) {
  const group = (count: number, at: number) => (
    <span className="tg-dots" aria-hidden>
      {Array.from({ length: count }, (_, i) => <span key={i} className={`tg-dot${i < at ? ' is-past' : i === at ? ' is-now' : ''}`} />)}
    </span>
  );
  return (
    <div className="tg-progress" data-testid="tg-progress">
      {group(4, dots.a)}<span>{managerLabel}</span>
      {!settings && <>{group(2, dots.b)}<span>{botLabel}</span></>}
    </div>
  );
}

type T = (key: string) => string;

export function GuideBody(p: {
  step: GuideStep; local: GuideLocal; manager: TelegramStatusRow | null; row: TelegramStatusRow | null; t: T;
  whose: string; displayName: string; target: string | null; appTitle: string; myBot: string; project: string;
  busy: boolean; token: string; qr: boolean; onQr: () => void; onToken: (v: string) => void; onSubmit: () => void;
  open: (url: string | null) => void; goto: (s: 'create' | 'mode' | 'paste') => void; onCreate: () => void; onNotMe: () => void; onAskAgain: () => void;
  onOwnToken?: () => void; readopt: { botUsername?: string } | null; onReadopt?: () => void; actions?: ReactNode;
}) {
  const { t, step } = p;
  const title = (key: string) => <h3 className="tg-guide-title">{t(key).replace('{whose}', p.whose)}</h3>;
  const primary = (label: string, onClick: () => void, testid: string, disabled = false) => (
    <button type="button" className="tg-btn tg-btn--primary tg-btn--wide" onClick={onClick} disabled={disabled || p.busy} data-testid={testid}>{label}</button>
  );
  const link = (label: string, onClick: () => void, testid: string) => (
    <button type="button" className="tg-link tg-link--center" onClick={onClick} disabled={p.busy} data-testid={testid}>{label}</button>
  );
  const wait = (key: string) => <p className="tg-wait" role="status"><span className="tg-wait-dot" aria-hidden /> {t(key)}</p>;
  const ok = (text: string) => <p className="tg-ok">✓ {text}</p>;
  const bad = (text: string) => <p className="tg-bad">✕ {text}</p>;

  switch (step) {
    case 'create':
      return (
        <>
          {title('telegram.guide.create.title')}
          <ArtCreate bot={t('telegram.guide.art.bot')} />
          <p className="tg-hint">{fill(t('telegram.guide.create.body'), { example: <b>{p.myBot}</b> })}</p>
          {primary(t('telegram.guide.create.cta'), () => p.open(BOTFATHER), 'tg-guide-primary')}
          {link(t('telegram.guide.next'), () => p.goto('mode'), 'tg-guide-next')}
        </>
      );
    case 'mode':
      return (
        <>
          {title('telegram.guide.mode.title')}
          <ArtMode bot={t('telegram.guide.art.bot')} chatLine={t('telegram.guide.art.modeChat')} appTitle={p.appTitle} myBot={p.myBot} />
          <p className="tg-hint">{fill(t('telegram.guide.mode.body'), { open: <b>Open</b>, mode: <b>Bot Management Mode</b> })}</p>
          {primary(t('telegram.guide.mode.cta'), () => p.open(BOTFATHER_APP), 'tg-guide-primary')}
          {link(t('telegram.guide.next'), () => p.goto('paste'), 'tg-guide-next')}
        </>
      );
    case 'paste': {
      const reason = p.local.step === 'paste' ? p.local.reason : undefined;
      return (
        <>
          {title('telegram.guide.paste.title')}
          <ArtToken myBot={p.myBot} />
          {reason === 'expired' && <p className="tg-warn" role="status">{t('telegram.guide.paste.expired')}</p>}
          {reason === 'notMe' && <p className="tg-warn" role="status">{t('telegram.guide.paste.notMe')}</p>}
          <MaskedSecretInput value={p.token} onChange={p.onToken} onSubmit={p.onSubmit} ariaLabel={t('telegram.token.label')} placeholder="123456:ABC…" disabled={p.busy} />
          {p.token.trim() && !p.busy
            ? <button type="button" className="tg-btn tg-btn--start" onClick={p.onSubmit} data-testid="tg-guide-paste-next">{t('telegram.next')}</button>
            : <p className="tg-hint">{p.busy ? t('telegram.guide.paste.checking') : t('telegram.guide.paste.auto')}</p>}
          <p className="tg-note">{t('telegram.manager.keyNote')}</p>
        </>
      );
    }
    case 'start': {
      const start = p.local.step === 'pairing' ? p.local.start : null;
      const hint = start?.canManageBots;
      return (
        <>
          {title('telegram.guide.start.title')}
          <ArtStart title={atName(start?.botUsername) || p.myBot} sub={t('telegram.guide.art.bot')} start={t('telegram.guide.art.start')} n="4" />
          {start && ok(t('telegram.guide.paste.found').replace('{bot}', atName(start.botUsername)))}
          {hint === true && ok(t('telegram.guide.paste.modeOn'))}
          {hint === false && <p className="tg-warn">{t('telegram.guide.paste.modeOff')}</p>}
          {primary(t('telegram.openInTelegram'), () => p.open(start?.deepLink ?? null), 'tg-guide-primary', !start)}
          <p className="tg-hint">{t('telegram.guide.start.phone')} <button type="button" className="tg-link" onClick={p.onQr} data-testid="tg-guide-qr">{t('telegram.guide.start.showQr')}</button></p>
          {p.qr && start && <div className="tg-qr-row"><HandsfreeQr value={start.deepLink} label={t('telegram.qrLabel')} /><p className="tg-hint">{t('telegram.pair.qrHint')}</p></div>}
          {wait('telegram.guide.start.wait')}
        </>
      );
    }
    case 'confirm': {
      const l = p.local.step === 'pairing' ? p.local : null;
      return (
        <ConfirmStep
          who={l?.who ?? (p.manager?.state === 'pending' ? p.manager.userLabel ?? '' : '')}
          question={MAC_QUESTION.manager} cancelled={!!l?.cancelled} t={t}
          onNotMe={p.onNotMe} onAskAgain={p.onAskAgain}
        />
      );
    }
    case 'modeWait':
      return (
        <>
          <h3 className="tg-guide-title">{t('telegram.guide.modeWait.title')}</h3>
          <ArtModeToggle appTitle={p.appTitle} myBot={p.myBot} />
          {ok(t('telegram.guide.modeWait.linked'))}
          {bad(t('telegram.guide.modeWait.off'))}
          {primary(t('telegram.guide.mode.cta'), () => p.open(BOTFATHER_APP), 'tg-guide-primary')}
          {wait('telegram.guide.modeWait.auto')}
        </>
      );
    case 'newbot':
    case 'creating': {
      const creating = p.local.step === 'creating' ? p.local : null;
      const suggested = `${(p.target === 'super' || !p.target ? 'dc' : p.target).toLowerCase().replace(/-/g, '_').replace(/[^a-z0-9_]/g, '')}_····_bot`;
      return (
        <>
          {title('telegram.guide.newbot.title')}
          <ArtNewBot
            labels={{
              app: 'Telegram', sub: t('telegram.guide.art.newBotSub'), heading: t('telegram.guide.art.newBotHeading'),
              name: t('telegram.guide.art.name'), username: t('telegram.guide.art.username'), create: t('telegram.guide.art.create'),
            }}
            name={p.displayName} username={suggested}
          />
          {ok(t('telegram.guide.newbot.ready'))}
          <p className="tg-hint">{t('telegram.guide.newbot.body')}</p>
          {creating ? (
            <>
              <p className="tg-hint">{t('telegram.guide.start.phone')} <button type="button" className="tg-link" onClick={p.onQr}>{t('telegram.guide.start.showQr')}</button></p>
              {p.qr && <div className="tg-qr-row"><HandsfreeQr value={creating.link} label={t('telegram.qrLabel')} /><p className="tg-hint">{t('telegram.create.public')}</p></div>}
              {wait('telegram.guide.start.wait')}
            </>
          ) : (
            <>
              {primary(t('telegram.create.button'), p.onCreate, 'tg-create')}
              {p.readopt && p.onReadopt
                ? link(t('telegram.readopt').replace('{bot}', atName(p.readopt.botUsername) || ''), p.onReadopt, 'tg-readopt')
                : p.onOwnToken && link(t('telegram.ownToken'), p.onOwnToken, 'tg-own-token')}
            </>
          )}
        </>
      );
    }
    case 'newbotStart': {
      const bot = p.row?.botUsername;
      return (
        <>
          {title('telegram.guide.newbotStart.title')}
          <ArtStart title={p.displayName} sub={t('telegram.guide.art.bot')} start={t('telegram.guide.art.start')} n="6" avatar="violet" />
          {ok(t('telegram.guide.newbotStart.created').replace('{bot}', atName(bot)))}
          {primary(t('telegram.guide.newbotStart.cta'), () => p.open(botStartLink(bot)), 'tg-guide-primary', !botStartLink(bot))}
          {wait('telegram.guide.newbotStart.wait')}
        </>
      );
    }
    case 'done':
      return (
        <>
          <ArtDone title={p.displayName} sub={t('telegram.guide.art.bot')} line={introLine(p.displayName, p.project)} />
          {ok(t('telegram.guide.done.wrote').replace('{name}', p.displayName))}
          <p className="tg-hint">{t('telegram.guide.done.next')}</p>
          {p.actions}
        </>
      );
    default:
      return null;
  }
}

/** The bot's first line as hub/manager.ts sends it (C4): Turkish, like the bot. */
export function introLine(name: string, project: string): string {
  return project ? `Ben ${name} (${project} projesi). Buradan yazabilirsin.` : `Ben ${name}. Buradan yazabilirsin.`;
}

/** What the native confirm asks, per target (telegram_confirm.rs `binding_text`, Turkish always). */
export const MAC_QUESTION = {
  manager: "bu Mac'in Telegram yöneticisi olsun mu?",
  super: "bu projenin Super'ine bağlansın mı?",
  member: (name: string) => `${name} üyesine bağlansın mı?`,
};

/**
 * "The Mac asks: is <name> you?" (G3): the native confirm drawn with the asker's name, the
 * one word "Bağla", and "Bu ben değilim". Shared by the guide and the own-token pairing (D11).
 */
export function ConfirmStep({ who, question, cancelled, t, onNotMe, onAskAgain }: {
  who: string; question: string; cancelled: boolean; t: T; onNotMe: () => void; onAskAgain: () => void;
}) {
  const name = who.trim() || '?';
  return (
    <div className="tg-guide-confirm" data-testid="tg-confirm">
      <h3 className="tg-guide-title">{t('telegram.guide.confirm.title').replace('{who}', name)}</h3>
      <ArtMacConfirm who={name} question={question} />
      <p className="tg-ok">✓ {t('telegram.guide.confirm.started')}</p>
      {!name.startsWith('@') && <p className="tg-note">{t('telegram.guide.confirm.displayName')}</p>}
      <p className="tg-hint">{fill(t('telegram.guide.confirm.body'), { bind: <b>Bağla</b> })}</p>
      {cancelled ? (
        <>
          <p className="tg-hint" role="status">{t('telegram.pair.cancelled')}</p>
          <button type="button" className="tg-btn tg-btn--primary tg-btn--wide" onClick={onAskAgain} data-testid="tg-ask-again">{t('telegram.pair.askAgain')}</button>
        </>
      ) : (
        <p className="tg-wait" role="status"><span className="tg-wait-dot" aria-hidden /> {t('telegram.guide.confirm.wait')}</p>
      )}
      <button type="button" className="tg-link tg-link--center" onClick={onNotMe} data-testid="tg-not-me">{t('telegram.guide.confirm.notMe')}</button>
    </div>
  );
}

function refusalText(t: T, e: unknown): string {
  const reason: ShellRefusal = e instanceof TelegramShellError ? e.reason : 'failed';
  return t(`telegram.refusal.${reason}`);
}
