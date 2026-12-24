import { useCallback, useEffect, useRef, useState } from 'react';
import { haptic } from '../../lib/haptics';
import { useAgentThreadHost } from '../agents/agentsChannelHost';
import { Composer } from '../sleepy/chat/Composer';
import { PendingVoiceBubbles } from '../sleepy/chat/PendingVoiceBubbles';
import { AppApiScope, useVaultId } from '../../context/VaultContext';
import { FALLBACK_MODEL_CONFIG } from '../../lib/agentComposer';
import { readAgentSettings } from '../../lib/agentSettings';
import { useI18n } from '../../context/I18nContext';
import { useThreadSay } from '../../hooks/useThreads';
import { usePhoneGlass } from '../../hooks/usePhoneLayout';
import type { ThreadMentions } from './MentionPicker';
import { boxReadyForQuotes, withoutQuotes } from './threadQuote';
import { bindIntent, intentFor, rememberMentions, sayErrorKey, sayMentions, type HandoffIntent, type PendingIntent } from './threadsModel';

/** The Composer's own send arrow (never Stop, never the phone recorder's send). */
const SEND_DISC = '.chat-cmp-send:not(.is-stop):not(.pg-rec-send)';
/** How long a finger holds the send arrow before Send ▾ opens on the phone. */
const LONG_PRESS_MS = 450;

/** Where a send goes: under a post (`ref`), or a new message of his in a channel (null = All). */
export type SendPlace = { ref: string } | { channel: string | null };

/**
 * THE owner's message box in Threads, shared by the thread panel and the channel (one part, never
 * a copy): the chat's real Composer with the `@` picker, and Send ▾ (Send gives each named agent a
 * job, Send as FYI only lets it know). What a send carries on every path: the text, the chosen
 * intent and the named targets. An `@word` that names no one here, or any `@word` while the
 * targets are not loaded, stops the send with a note and keeps the draft.
 */
export function ThreadSendBox({ place, project = null, scratchId, title, mentions, loaded, who, to, placeholder, onRecent, onSent, testId, children }: {
  place: SendPlace;
  /** The project the box works under (its voice notes are recorded and written out there): the
   *  post's, or the one on screen. Threads itself belongs to no project, and a phone with several
   *  projects open refuses a voice take that names none (owner 2026-12-15: "ses kaydı bıraktım
   *  gönderilmedi"). */
  project?: string | null;
  /** The Composer's draft bucket (one per thread, one per channel). */
  scratchId: string;
  title: string;
  mentions: ThreadMentions;
  /** The targets arrived (an `@word` before that is never guessed). */
  loaded: boolean;
  /** Who the Send ▾ help names. */
  who: string;
  /** Who gets a message that names no one, when it is not the post's own author. */
  to?: string;
  placeholder: string;
  onRecent?: () => void;
  /** His message was kept: its ref. */
  onSent?: (ref: string) => void;
  testId: string;
  /** Above the box (an error note about the targets). */
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const say = useThreadSay();
  const { vault: outerVault } = useVaultId();
  // The box's project is pinned for its life (the first one it is given): its draft is kept by
  // (project, box), so a project that changed under it (another tab, another chat on the phone)
  // would keep a second copy of the draft and bring a sent message back when it changed again.
  const [boxVault, setBoxVault] = useState<string | null>(() => project ?? outerVault);
  useEffect(() => { if (boxVault == null && (project ?? outerVault)) setBoxVault(project ?? outerVault); }, [boxVault, project, outerVault]);
  // The Composer's own effects (it takes the kept draft back) run before this one.
  useEffect(() => (boxVault == null ? undefined : boxReadyForQuotes(scratchId)), [scratchId, boxVault]);
  // The intent the Send ▾ menu chose, bound to the message it was chosen for (see bindIntent).
  const pendingRef = useRef<PendingIntent | null>(null);
  const live = useRef({ rows: mentions.rows, loaded, place, to });
  live.current = { rows: mentions.rows, loaded, place, to };
  const hostRef = useRef<ReturnType<typeof useAgentThreadHost> | null>(null);
  // The Send ▾ menu: whatever sends (a tap on the arrow, Enter, a menu row) closes it.
  const [menuOpen, setMenuOpen] = useState(false);
  const send = useCallback((text: string) => {
    setMenuOpen(false);
    const intent: HandoffIntent = intentFor(text, pendingRef.current, Date.now());
    pendingRef.current = null;
    const { mentions: picked, refused, unknown } = sayMentions(withoutQuotes(text), live.current.rows, intent, live.current.loaded);
    if (unknown !== undefined || refused) {
      const note = unknown !== undefined
        ? t(live.current.loaded ? 'threads.panel.noOne' : 'threads.panel.targetsNotReady').replace('{name}', unknown)
        : refused?.reason ?? t('threads.panel.unavailable').replace('{name}', refused?.name ?? '');
      hostRef.current?.setNote({ kind: 'error', text: note });
      hostRef.current?.restoreLastSent();
      return;
    }
    const fallback = live.current.to ? [{ target: live.current.to, intent }] : [];
    const named = picked.length > 0 ? picked : fallback;
    say.mutate({ ...live.current.place, text, intent, ...(named.length > 0 ? { mentions: named } : {}) }, {
      onSuccess: (r) => {
        if (r.ref) onSent?.(r.ref);
        if (picked.length > 0) { rememberMentions(picked.map((m) => m.target)); onRecent?.(); }
      },
      onError: (err) => {
        hostRef.current?.setNote({ kind: 'error', text: t(sayErrorKey(err)) });
        hostRef.current?.restoreLastSent();
      },
    });
  }, [say, t, onRecent, onSent]);
  const composer = useAgentThreadHost({ slug: 'threads', title, runId: scratchId }, send, [], { scratchId });
  hostRef.current = composer;
  const [model] = useState(() => readAgentSettings().chatDefaultModel);
  const [effort] = useState(() => readAgentSettings().chatDefaultEffort);

  // The phone (the glass face): this box IS the phone chat's box. `data-phone-cmp` puts it under
  // the same phone rules as a chat's (phoneChat.css, MobileChat.css), and Send ▾ moves from the
  // Mac's caret to a long press on the send arrow (a phone's "send options", as in Telegram).
  const glass = usePhoneGlass();

  const cmpRef = useRef<HTMLDivElement | null>(null);
  /** The click that ends a long press opened the menu; it must not also send. */
  const swallowRef = useRef(false);
  useEffect(() => {
    const root = cmpRef.current;
    if (!glass || !root) return undefined;
    let timer = 0;
    const disc = (e: Event) => (e.target as Element | null)?.closest?.(SEND_DISC) as HTMLButtonElement | null;
    const down = (e: PointerEvent) => {
      // A long press whose closing click never came (Android, a finger slid off) leaves nothing
      // behind: every new press starts clean.
      swallowRef.current = false;
      const b = disc(e);
      if (!b || b.disabled || !b.classList.contains('is-enabled')) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        swallowRef.current = true;
        setMenuOpen(true);
        haptic('medium');
      }, LONG_PRESS_MS);
    };
    const stop = () => window.clearTimeout(timer);
    // The send disc sends on pointerup (Composer's onPointerUp), not on click: the lift that ends a
    // long press must never reach it, or the message goes AND the menu is open. Captured here, above
    // React's own listener, so only the menu's choice acts.
    const lift = (e: PointerEvent) => {
      stop();
      if (swallowRef.current && disc(e)) e.stopPropagation();
    };
    const click = (e: MouseEvent) => {
      if (!swallowRef.current || !disc(e)) return;
      swallowRef.current = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const menu = (e: Event) => { if (disc(e)) e.preventDefault(); };
    root.addEventListener('pointerdown', down, true);
    root.addEventListener('pointerup', lift, true);
    root.addEventListener('pointercancel', stop, true);
    root.addEventListener('click', click, true);
    root.addEventListener('contextmenu', menu, true);
    return () => {
      window.clearTimeout(timer);
      root.removeEventListener('pointerdown', down, true);
      root.removeEventListener('pointerup', lift, true);
      root.removeEventListener('pointercancel', stop, true);
      root.removeEventListener('click', click, true);
      root.removeEventListener('contextmenu', menu, true);
    };
  }, [glass]);
  // The phone box is one row while empty and closed (MobileChat.css, `[data-phone-cmp]:not([data-open])`).
  // It OPENS when its field takes focus and closes only when focus leaves the box with no press
  // inside it under way: a press on Attach or the mic never re-lays the row under the finger
  // (the phone chat's own lesson: a fold tied to focus moved buttons away mid-tap).
  const [boxOpen, setBoxOpen] = useState(false);
  useEffect(() => {
    const root = cmpRef.current;
    if (!glass || !root) return undefined;
    let pressing = false;
    let release = 0;
    const inside = (n: EventTarget | null) => n instanceof Node && root.contains(n);
    const focusIn = (e: FocusEvent) => { if ((e.target as Element | null)?.classList?.contains('chat-cmp-input')) setBoxOpen(true); };
    const focusOut = (e: FocusEvent) => { if (!pressing && !inside(e.relatedTarget)) setBoxOpen(false); };
    const down = () => { pressing = true; window.clearTimeout(release); };
    // After the press's click has landed: still nothing of the box focused = it closes.
    const up = () => {
      window.clearTimeout(release);
      release = window.setTimeout(() => {
        pressing = false;
        if (!inside(document.activeElement)) setBoxOpen(false);
      }, 0);
    };
    root.addEventListener('focusin', focusIn);
    root.addEventListener('focusout', focusOut);
    root.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.clearTimeout(release);
      root.removeEventListener('focusin', focusIn);
      root.removeEventListener('focusout', focusOut);
      root.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, [glass]);
  useEffect(() => {
    if (!menuOpen) { swallowRef.current = false; return undefined; }
    const down = (e: PointerEvent) => { if (cmpRef.current && !cmpRef.current.contains(e.target as Node)) setMenuOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setMenuOpen(false); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key, true); };
  }, [menuOpen]);
  /** Press the Composer's own send disc for this message: the box's assembly (attachments, the
   *  quote, a pending upload) and its clear-on-accept stay the Composer's. The intent is bound to
   *  the draft as it stands now and read back by `send` whenever the Composer delivers it. */
  const sendWith = (intent: HandoffIntent) => {
    setMenuOpen(false);
    swallowRef.current = false;
    const disc = cmpRef.current?.querySelector<HTMLButtonElement>(SEND_DISC);
    // Nothing to send (a quote with no words yet): nothing is bound, or his next Enter would carry it.
    if (!disc?.classList.contains('is-enabled')) { pendingRef.current = null; return; }
    pendingRef.current = bindIntent(intent, composer.host.getModel().draft, Date.now());
    disc.click();
  };

  const composerEl = (
    <Composer
      session={composer.host}
      model={model}
      effort={effort}
      modelConfig={FALLBACK_MODEL_CONFIG}
      onModelChange={() => {}}
      onEffortChange={() => {}}
      showModel={false}
      busy={false}
      connected
      idlePlaceholder={placeholder}
      quote={null}
      onClearQuote={() => {}}
      mentions={mentions.mentions}
      renderMentionFace={mentions.renderFace}
      renderMentionRow={mentions.renderRow}
      mentionsLabel={t('threads.mention.label')}
      mentionsMore={t('threads.mention.more')}
      onSignIn={() => {}}
    />
  );

  return (
    <div className="th-cmpwrap chat-pane" ref={cmpRef} data-testid={testId} data-phone-cmp={glass ? 'true' : undefined}
      data-open={glass && (boxOpen || menuOpen) ? 'true' : undefined}>
      {children}
      {menuOpen && (
        <div className="th-popover th-sendmenu" role="menu" data-testid="threads-send-menu">
          <button type="button" role="menuitem" className="th-mi is-on" onClick={() => sendWith('job')} data-testid="threads-send-job">
            <span className="th-mi-txt">
              <span className="th-mi-a">{t('threads.send.job')}</span>
              <span className="th-mi-b">{t('threads.send.jobHelp').replace('{name}', who)}</span>
            </span>
            {!glass && <span className="th-mi-k">↵ {t('threads.send.enter')}</span>}
          </button>
          <button type="button" role="menuitem" className="th-mi" onClick={() => sendWith('fyi')} data-testid="threads-send-fyi">
            <span className="th-mi-txt">
              <span className="th-mi-a">{t('threads.send.fyi')}</span>
              <span className="th-mi-b">{t('threads.send.fyiHelp').replace('{name}', who)}</span>
            </span>
          </button>
        </div>
      )}
      {/* His voice notes sent first, while their words are written out (or kept with Try again
          when they could not be): the chat draws them at its end (ChatPane), so the box that
          sends them draws them here, right above itself, at the end of the thread or channel. */}
      <div className="th-pending" data-testid="threads-pending-voice"><PendingVoiceBubbles session={composer.host} /></div>
      <AppApiScope vault={boxVault}>{composerEl}</AppApiScope>
      {!glass && <button type="button" className={`th-sendcar${menuOpen ? ' is-open' : ''}`} aria-haspopup="menu" aria-expanded={menuOpen}
        aria-label={t('threads.send.menu')} title={t('threads.send.menu')} onClick={() => setMenuOpen((o) => !o)} data-testid="threads-send-caret">▾</button>}
      {composer.note && <p className={`th-note is-${composer.note.kind}`} role={composer.note.kind === 'error' ? 'alert' : undefined} data-testid="threads-composer-note">{composer.note.text}</p>}
    </div>
  );
}
