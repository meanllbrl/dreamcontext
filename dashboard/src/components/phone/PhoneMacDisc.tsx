import { useEffect, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { getSystemTheme, keysDifferFromTheme, useTheme } from '../../context/ThemeContext';
import { hasUnsentText } from '../../lib/unsentText';
import { fill } from '../handsfree/HandsfreeParts';
import { InstallApp } from '../handsfree/phone/InstallApp';
import { PhoneLogSend } from '../handsfree/phone/PhoneLogSend';
import { phoneChipView } from '../handsfree/phone/PhoneChip';
import { usePushOptIn, type PushOptInState } from '../handsfree/phone/PushOptIn';
import { handOffToOffPage, usePhoneLink, type PhoneLink } from '../handsfree/phone/phoneState';
import { PhoneSheet, PhoneSheetClose } from '../sleepy/super/PhoneSheet';
import { PgIcon } from './glass/icons';
import { PhoneHapticTest } from './PhoneHapticTest';

export type MacDiscState = 'checking' | 'awake' | 'asleep' | 'waking';

/** How long a disc notice (checking, the unsent-text question) stays before it ends by itself. */
export const DISC_NOTICE_MS = 8_000;

/**
 * The disc's state (D12), pure: neutral "checking" before the link's first Mac answer (the link
 * starts unreachable with no state, `phoneState.ts`), green while the last poll reached the Mac,
 * grey once a Mac that answered stopped answering, the turning ring while this phone wakes it.
 */
export function macDiscState(link: PhoneLink, waking: boolean): MacDiscState {
  if (waking) return 'waking';
  if (link.reachable) return 'awake';
  return link.state ? 'asleep' : 'checking';
}

/** The words in the composers and queues on screen: what a wake's reload would lose. Read from
 *  the page (the unsent-text registry answers yes/no only, and it stays as it is). */
export function unsentWords(root: ParentNode = document): string {
  const parts: string[] = [];
  root.querySelectorAll<HTMLTextAreaElement>('textarea').forEach((el) => { const v = el.value.trim(); if (v) parts.push(v); });
  root.querySelectorAll<HTMLElement>('[data-queued-text]').forEach((el) => { const v = (el.getAttribute('data-queued-text') ?? '').trim(); if (v) parts.push(v); });
  return parts.join('\n\n');
}

const PUSH_KEY: Record<Exclude<PushOptInState, 'hidden' | 'off'>, string> = {
  // The row's label already says "Notifications on this phone": the value is one word.
  on: 'phone.disc.pushOn',
  quick: 'phone.disc.pushOff',
  install: 'phone.disc.pushOff',
  blocked: 'phone.disc.pushBlocked',
};

/** Notifications in the disc's sheet: the state, or the one button that turns them on (the
 *  drawer foot's row, moved here unchanged in what it does). */
function PushRow({ handsfreeOff }: { handsfreeOff: boolean }) {
  const { t } = useI18n();
  const push = usePushOptIn();
  const { state } = push;
  if (state === 'hidden') return null;
  // The open app always shows its notices; the locked phone's are hands-free's (D4): said where
  // they are turned on.
  return (
    <div className="pg-disc-row" data-testid="push-optin" data-state={state}>
      <span className="pg-disc-row-l">{t('phone.disc.notifications')}</span>
      {state === 'off' ? (
        <button type="button" className="pg-disc-btn" onClick={() => void push.turnOn()} disabled={push.busy} data-testid="push-enable">
          {push.busy ? t('handsfree.push.enabling') : t('handsfree.push.enable')}
        </button>
      ) : <span className="pg-disc-row-v">{t(PUSH_KEY[state])}</span>}
      {state === 'quick' ? <p className="pg-disc-note" data-testid="push-needs-fixed">{t('handsfree.push.needsFixed')}</p> : null}
      {state === 'off' && push.quick ? <p className="pg-disc-note" data-testid="push-quick-note">{t('handsfree.push.quickNote')}</p> : null}
      {push.failed ? <p className="pg-disc-note" role="alert">{t('handsfree.push.failed')}</p> : null}
      {handsfreeOff ? <p className="pg-disc-note" data-testid="pg-disc-push-note">{t('phone.disc.pushNote')}</p> : null}
    </div>
  );
}

/**
 * The Mac disc (D12, pwa-01 `app-header` left): a 44 px glass disc, the laptop glyph and its state
 * dot. Awake: a tap opens the sheet (the Mac's state line, Theme, Notifications, Install the app,
 * Send connection log, where voice notes live). Asleep: a tap hands over to the off page, which
 * wakes the Mac; with unsent words it asks first and copies them (the tap is the gesture the
 * clipboard needs). Before the first answer a tap only says it is checking.
 */
/** One line under the header the disc raises (the checking tap, the ask before a wake). */
export interface DiscNotice { text: string; action?: { label: string; run: () => void } }

export interface MacDisc {
  link: PhoneLink;
  state: MacDiscState;
  /** The disc's tap: the sheet when awake, the wake when asleep (asking first over unsent words). */
  tap: () => void;
  /** The wake itself (the notice's Wake, an asleep App tile). */
  wakeTap: () => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  notice: DiscNotice | null;
  clearNotice: () => void;
}

/** The disc's state and taps, shared by the disc, the asleep notice and the asleep App tiles. */
export function useMacDisc(): MacDisc {
  const { t } = useI18n();
  const link = usePhoneLink();
  const [waking, setWaking] = useState(false);
  const [open, setOpen] = useState(false);
  // A disc notice belongs to the state it answered: it ends when the state moves on, and ends by
  // itself after a short while, so it never hides a later state or error notice (r1 E).
  const [held, setHeld] = useState<{ notice: DiscNotice; at: MacDiscState } | null>(null);
  const state = macDiscState(link, waking);
  const notice = held && held.at === state ? held.notice : null;
  const setNotice = (next: DiscNotice | null) => setHeld(next ? { notice: next, at: state } : null);
  useEffect(() => {
    // A notice with an action (the unsent-text question and its Wake) stays until the state moves
    // on: a slow reader never loses the button mid-read.
    if (!held || held.notice.action) return undefined;
    const timer = window.setTimeout(() => setHeld(null), DISC_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [held]);
  const wake = () => {
    const words = unsentWords();
    setWaking(true);
    setNotice(null);
    const go = () => handOffToOffPage();
    if (words && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(words).then(go, go);
      return;
    }
    go();
  };
  const wakeTap = () => {
    if (state === 'checking') { setNotice({ text: t('phone.mac.checking') }); return; }
    if (state === 'waking') return;
    if (hasUnsentText()) { setNotice({ text: t('phone.notice.unsent'), action: { label: t('phone.notice.wake'), run: wake } }); return; }
    wake();
  };
  const tap = () => {
    if (state === 'awake') { setOpen(true); return; }
    wakeTap();
  };
  return { link, state, tap, wakeTap, open, setOpen, notice, clearNotice: () => setNotice(null) };
}

export function PhoneMacDisc({ disc }: { disc: MacDisc }) {
  const { t } = useI18n();
  const { theme, setTheme } = useTheme();
  const { link, state, tap, open, setOpen } = disc;
  const label = state === 'awake' ? t('phone.mac.awake') : state === 'asleep' ? t('phone.mac.asleep') : state === 'waking' ? t('phone.mac.waking') : t('phone.mac.checking');
  const chip = link.state ? phoneChipView(link.state) : null;
  const line = chip ? (chip.pct !== null ? fill(t(chip.key), { pct: chip.pct }) : t(chip.key)) : label;
  const hfOff = link.state?.handsfree === false;
  // The haptic test is a second view of the same sheet (owner 2026-12-11: a place on the phone to
  // feel each kind and see which engine ran).
  const [view, setView] = useState<'main' | 'haptic'>('main');
  const close = () => { setOpen(false); setView('main'); };
  return (
    <>
      <button type="button" className={`pg-glass-btn pg-mac-disc pg-mac-disc--${state}`} aria-label={`${t('phone.mac.label')}: ${label}`} title={label} onClick={tap} data-testid="pg-mac-disc" data-state={state}>
        <PgIcon name="laptop" stroke={1.9} />
        <i className="pg-mac-disc-dot" aria-hidden="true" />
      </button>
      {open ? (
        <PhoneSheet
          testId="pg-disc-sheet"
          className="pg-disc-sheet"
          label={t('phone.disc.more')}
          onClose={close}
          focusKey={view}
          handle={(
            <div className="phone-agenda-head">
              <div className="phone-agenda-titles"><h2 className="phone-agenda-title">{view === 'haptic' ? t('phone.haptic.title') : t('phone.mac.label')}</h2></div>
              <PhoneSheetClose testId="pg-disc-close" label={t('phone.present.close')} onClick={close} />
            </div>
          )}
        >
          {view === 'haptic' ? <PhoneHapticTest onBack={() => setView('main')} /> : (
          <div className="pg-disc-body">
            <div className="pg-disc-state" data-testid="pg-disc-state"><i className={`pg-disc-state-dot pg-disc-state-dot--${chip?.mac ?? 'ok'}`} aria-hidden="true" />{line}</div>
            {hfOff ? <p className="pg-disc-note" data-testid="pg-disc-hf-off-note">{t('phone.disc.hfOffNote')}</p> : null}
            <div className="pg-disc-row">
              <span className="pg-disc-row-l">{t('phone.disc.theme')}</span>
              <span className="pg-seg" role="radiogroup" aria-label={t('phone.disc.theme')}>
                {(['system', 'light', 'dark'] as const).map((k) => (
                  <button key={k} type="button" role="radio" aria-checked={theme === k} className={`pg-seg-b${theme === k ? ' pg-seg-b--on' : ''}`} onClick={() => setTheme(k)} data-testid={`pg-theme-${k}`}>
                    {t(`phone.disc.${k}`)}
                  </button>
                ))}
              </span>
              {/* iOS colours the keyboard from the iPhone's Light/Dark, never the page (owner 2026-12-13). */}
              {keysDifferFromTheme(theme, getSystemTheme()) ? <p className="pg-disc-note" data-testid="pg-theme-keys-note">{t('phone.disc.keysNote')}</p> : null}
            </div>
            <PushRow handsfreeOff={hfOff} />
            <div className="pg-disc-row">
              <span className="pg-disc-row-l">{t('phone.haptic.row')}</span>
              <button type="button" className="pg-disc-btn" data-haptic="light" onClick={() => setView('haptic')} data-testid="pg-disc-haptic">{t('phone.haptic.try')}</button>
            </div>
            <InstallApp />
            <div className="pg-disc-row pg-disc-row--log"><PhoneLogSend /></div>
            <p className="pg-disc-note" data-testid="pg-disc-voice">{t('phone.disc.voice')}</p>
          </div>
          )}
        </PhoneSheet>
      ) : null}
    </>
  );
}
