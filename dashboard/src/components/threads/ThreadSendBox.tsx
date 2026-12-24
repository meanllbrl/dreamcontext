import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { haptic } from '../../lib/haptics';
import { threadBucketDraft, useAgentThreadHost } from '../agents/agentsChannelHost';
import { Composer } from '../sleepy/chat/Composer';
import { PendingBubbles, PendingVoiceBubbles } from '../sleepy/chat/PendingVoiceBubbles';
import { subscribeScratch } from '../sleepy/chat/composerScratch';
import { readPendingVoice, subscribePendingVoice, usePendingVoice, type PendingVoice } from '../../lib/voice/pendingVoice';
import { AppApiScope, useVaultId } from '../../context/VaultContext';
import { FALLBACK_MODEL_CONFIG } from '../../lib/agentComposer';
import { readAgentSettings } from '../../lib/agentSettings';
import { useI18n } from '../../context/I18nContext';
import { useThreadSay } from '../../hooks/useThreads';
import { usePhoneGlass } from '../../hooks/usePhoneLayout';
import type { ThreadMentions } from './MentionPicker';
import { boxReadyForQuotes, withoutQuotes } from './threadQuote';
import { boxAtRest, dropMessage, keptAnswer, sendAgain, sendFailed, sendLanded, sendStarted, subscribeOutbox, useFailed, useSending, voiceLeftBehind, type SendPlace, type SentMessage } from './threadOutbox';
import { SAY_TEXT_MAX, bindIntent, intentFor, rememberMentions, sayErrorKey, sayMentions, type HandoffIntent, type PendingIntent } from './threadsModel';

/** The Composer's own send arrow (never Stop, never the phone recorder's send). */
const SEND_DISC = '.chat-cmp-send:not(.is-stop):not(.pg-rec-send)';
/** How long a finger holds the send arrow before Send ▾ opens on the phone. */
const LONG_PRESS_MS = 450;

/**
 * THE owner's message box in Threads, shared by the thread panel and the channel (one part, never
 * a copy): the chat's real Composer with the `@` picker, and Send ▾ (Send gives each named agent a
 * job, Send as FYI only lets it know). What a send carries on every path: the text, the chosen
 * intent and the named targets. An `@word` that names no one here, or any `@word` while the
 * targets are not loaded, stops the send with a note and keeps the draft. What becomes of a send is
 * the outbox's (`threadOutbox`), never this box's: he may have gone back before the server answers.
 */
export function ThreadSendBox({ place, about, project = null, scratchId, title, mentions, loaded, who, to, holds = false, placeholder, onRecent, onSent, next, onRest, ask = false, onAnswered, testId, children }: {
  place: SendPlace;
  /** The post `place` names, for a box that can move: a message that did not go says it. */
  about?: string;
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
  /** Who it would reach is not known yet ({@link replyRoute}): a message that names no one stays. */
  holds?: boolean;
  placeholder: string;
  onRecent?: () => void;
  /** His message was kept: its ref. */
  onSent?: (ref: string) => void;
  /** Where the box would go next (a newer post's ref): a change asks again whether it may. */
  next?: string;
  /** The box holds nothing of his (`boxAtRest`): the ONLY moment `place` may change. */
  onRest?: () => void;
  /** The post waits on his yes (the phone's thread): Yes and No stand over the box. Each is a reply
   *  under the post, sent the way his typed one goes, so one that did not go waits with its reason. */
  ask?: boolean;
  /** The server took a message of his under this post (the post's ref), said even once he left the box. */
  onAnswered?: (ref: string) => void;
  testId: string;
  /** Above the box (an error note about the targets). */
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const say = useThreadSay();
  const { vault: outerVault } = useVaultId();
  // The box's project is pinned for its life (the first one it is given), so a take being recorded
  // never changes project under him. Its draft is the box's, not the project's (`draftHome`).
  const [boxVault, setBoxVault] = useState<string | null>(() => project ?? outerVault);
  useEffect(() => { if (boxVault == null && (project ?? outerVault)) setBoxVault(project ?? outerVault); }, [boxVault, project, outerVault]);
  // The Composer's own effects (it takes the kept draft back) run before this one.
  useEffect(() => (boxVault == null ? undefined : boxReadyForQuotes(scratchId)), [scratchId, boxVault]);
  // The intent the Send ▾ menu chose, bound to the message it was chosen for (see bindIntent).
  const pendingRef = useRef<PendingIntent | null>(null);
  const live = useRef({ rows: mentions.rows, loaded, place, about, to, holds, title, onAnswered });
  live.current = { rows: mentions.rows, loaded, place, about, to, holds, title, onAnswered };
  const hostRef = useRef<ReturnType<typeof useAgentThreadHost> | null>(null);
  // The Send ▾ menu: whatever sends (a tap on the arrow, Enter, a menu row) closes it.
  const [menuOpen, setMenuOpen] = useState(false);
  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;
  // An answer that lands after he left this box moves nothing: another channel's feed must not
  // jump past its New line for a message sent elsewhere.
  useEffect(() => { onSentRef.current = onSent; return () => { onSentRef.current = undefined; }; });
  /** Hand one whole message to the server, to the post it carries. What becomes of it is the outbox's. */
  const deliver = useCallback((m: SentMessage & { id: string }, onLanded?: () => void) => {
    // The promise, never `mutate`'s own callbacks: those are dropped when the box unmounts, and for
    // every send but the last one.
    say.mutateAsync({ ...m.place, sayId: m.id, text: m.text, intent: m.intent, ...(m.mentions.length > 0 ? { mentions: [...m.mentions] } : {}) }).then(
      (r) => { sendLanded(m.id); if (r.ref) onSentRef.current?.(r.ref); if ('ref' in m.place) live.current.onAnswered?.(m.place.ref); onLanded?.(); },
      (err: unknown) => { sendFailed(m.id, sayErrorKey(err)); },
    );
  }, [say]);
  /** `apart`: a voice note's words or a message that waited for its voice chip, never the field's. */
  const send = useCallback((text: string, apart = false) => {
    setMenuOpen(false);
    // Too long is said while the words are still in the field, where he can shorten them.
    if (text.length > SAY_TEXT_MAX) { hostRef.current?.setNote({ kind: 'error', text: t('threads.say.tooLong') }); return false; }
    const intent: HandoffIntent = intentFor(text, pendingRef.current, Date.now());
    // A voice note that goes meanwhile does not use up what he chose for the message he is writing.
    if (!apart || intent !== 'job') pendingRef.current = null;
    const { mentions: picked, refused, unknown } = sayMentions(withoutQuotes(text), live.current.rows, intent, live.current.loaded);
    const held = live.current.holds && picked.length === 0;
    if (unknown !== undefined || refused || held) {
      const note = held ? t('threads.panel.replyNotReady') : unknown !== undefined
        ? t(live.current.loaded ? 'threads.panel.noOne' : 'threads.panel.targetsNotReady').replace('{name}', unknown)
        : refused?.reason ?? t('threads.panel.unavailable').replace('{name}', refused?.name ?? '');
      hostRef.current?.setNote({ kind: 'error', text: note });
      // Not the field's, and the field is free: he can mend the words there.
      if (apart && threadBucketDraft(scratchId) === '') { hostRef.current?.restoreLastSent(); return undefined; }
      // Nothing left the box: the composer keeps the field (or the note's bubble) as it is.
      return false;
    }
    const fallback = live.current.to ? [{ target: live.current.to, intent }] : [];
    const named = picked.length > 0 ? picked : fallback;
    const { place: sentTo, title: where, about: post } = live.current;
    const m: SentMessage = { text, place: sentTo, where, ...(post ? { about: post } : {}), intent, mentions: named };
    deliver({ ...m, id: sendStarted(scratchId, m) }, () => {
      if (picked.length > 0) { rememberMentions(picked.map((m) => m.target)); onRecent?.(); }
    });
    return undefined;
  }, [t, onRecent, scratchId, deliver]);
  // What did not go waits above the box, each with its own post and why; Try again sends that one.
  const failed = useFailed(scratchId);
  const unsent = useMemo(() => failed.map((m): PendingVoice => ({
    id: m.id, audio: { ms: 0 }, status: 'failed', at: m.at, retryable: false, text: m.text, held: { draft: m.text, chips: [], quote: null },
    note: [m.about && t('threads.chat.answering').replace('{title}', m.about), t(m.why)].filter(Boolean).join(' · '),
  })), [failed, t]);
  const unsentActions = useMemo(() => ({
    retry: (id: string) => { const m = sendAgain(id); if (m) deliver(m); },
    remove: dropMessage,
  }), [deliver]);
  const askedRef = ask && 'ref' in place ? place.ref : null;
  const sending = useSending(askedRef);
  const answers = [t('threads.yes.yes'), t('threads.yes.no')];
  /** Yes or No. The same word pressed again is the message that waits, never a second one (the server
   *  may have it already); the other word is a new message, and the first stays in sight. */
  const answer = (word: string) => {
    const kept = askedRef === null ? null : keptAnswer(askedRef, word);
    if (kept) unsentActions.retry(kept);
    else send(word, true);
  };
  // What only this box knows of what he holds: a take in the microphone, a finger on the box.
  const handRef = useRef({ take: false, press: false });
  const askRest = useRef<() => void>(() => {});
  const composer = useAgentThreadHost({ slug: 'threads', title, runId: scratchId }, send, [], {
    scratchId, draftHome: null, sendApart: (text) => send(text, true), onDraft: () => askRest.current(), onTake: (on) => { handRef.current.take = on; askRest.current(); },
  });
  hostRef.current = composer;
  const { host } = composer;
  // Several can wait above the box, more than its short list shows: the one that just failed is
  // brought into sight, its reason and Try again first.
  const listRef = useRef<HTMLDivElement | null>(null);
  const { items: voice } = usePendingVoice(host);
  const seenRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const down = [...unsent, ...voice].filter((p) => p.status !== 'transcribing').map((p) => p.id);
    const fresh = down.filter((id) => !seenRef.current.has(id)).at(-1);
    seenRef.current = new Set(down);
    const list = listRef.current;
    const row = fresh && list ? [...list.children].find((el) => (el as HTMLElement).dataset.id === fresh) : null;
    if (list && row) list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top;
  }, [unsent, voice]);
  // Any change in what he holds, and a newer post, asks once the change is whole (a tick later).
  const onRestRef = useRef(onRest);
  onRestRef.current = onRest;
  useEffect(() => {
    let timer = 0;
    const ask = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { if (boxAtRest(scratchId, host, handRef.current)) onRestRef.current?.(); }, 0);
    };
    askRest.current = ask;
    const offs = [subscribeOutbox(ask), subscribeScratch(scratchId, ask), subscribePendingVoice(host, ask)];
    return () => { window.clearTimeout(timer); askRest.current = () => {}; for (const off of offs) off(); };
  }, [host, scratchId]);
  useEffect(() => { askRest.current(); }, [next]);
  // A voice note still being written out stops with its box (its bubble waits here, with Try again).
  useEffect(() => () => {
    const { place: at, title: where } = live.current;
    queueMicrotask(() => { if (readPendingVoice(host).length) voiceLeftBehind(scratchId, where, at); });
  }, [host, scratchId]);
  const { note } = composer;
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
    const down = () => { pressing = true; handRef.current.press = true; window.clearTimeout(release); };
    // After the press's click has landed: still nothing of the box focused = it closes.
    const up = () => {
      window.clearTimeout(release);
      release = window.setTimeout(() => {
        pressing = false;
        handRef.current.press = false;
        askRest.current();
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
      handRef.current.press = false;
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
      {ask && (
        <div className="th-askbar" role="group" aria-label={t('threads.kind.needs-yes')} data-testid="threads-ask-bar">
          <small>{t('threads.kind.needs-yes')}</small>
          <div>
            {answers.map((word, i) => (
              <button key={i} type="button" className={`pg-filter-chip${i === 0 ? ' pg-filter-chip--on' : ''}`} disabled={sending}
                onClick={() => answer(word)} data-testid={i === 0 ? 'threads-ask-yes' : 'threads-ask-no'}>
                <span className="pg-filter-chip-l">{word}</span>
              </button>
            ))}
          </div>
        </div>
      )}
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
      <div className="th-pending" ref={listRef} data-testid="threads-pending-voice"><PendingBubbles items={unsent} actions={unsentActions} reasonFirst /><PendingVoiceBubbles session={composer.host} reasonFirst /></div>
      <AppApiScope vault={boxVault}>{composerEl}</AppApiScope>
      {!glass && <button type="button" className={`th-sendcar${menuOpen ? ' is-open' : ''}`} aria-haspopup="menu" aria-expanded={menuOpen}
        aria-label={t('threads.send.menu')} title={t('threads.send.menu')} onClick={() => setMenuOpen((o) => !o)} data-testid="threads-send-caret">▾</button>}
      {note && <p className={`th-note is-${note.kind}`} role={note.kind === 'error' ? 'alert' : undefined} data-testid="threads-composer-note">{note.text}</p>}
    </div>
  );
}

/** The targets did not arrive: said over the box, with its retry. */
export function TargetsError({ onRetry }: { onRetry(): void }) {
  const { t } = useI18n();
  return (
    <p className="th-note is-error" role="alert" data-testid="threads-targets-error">
      {t('threads.panel.targetsFailed')}
      {' · '}
      <button type="button" className="th-link" onClick={onRetry} data-testid="threads-targets-retry">{t('threads.retry')}</button>
    </p>
  );
}
