import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgentThreadHost } from '../agents/agentsChannelHost';
import { Composer } from '../sleepy/chat/Composer';
import { FALLBACK_MODEL_CONFIG } from '../../lib/agentComposer';
import { readAgentSettings } from '../../lib/agentSettings';
import { useI18n } from '../../context/I18nContext';
import { useThreadSay } from '../../hooks/useThreads';
import type { ThreadMentions } from './MentionPicker';
import { bindIntent, intentFor, rememberMentions, sayErrorKey, sayMentions, type HandoffIntent, type PendingIntent } from './threadsModel';

/** Where a send goes: under a post (`ref`), or a new message of his in a channel (null = All). */
export type SendPlace = { ref: string } | { channel: string | null };

/**
 * THE owner's message box in Threads, shared by the thread panel and the channel (one part, never
 * a copy): the chat's real Composer with the `@` picker, and Send ▾ (Send gives each named agent a
 * job, Send as FYI only lets it know). What a send carries on every path: the text, the chosen
 * intent and the named targets. An `@word` that names no one here, or any `@word` while the
 * targets are not loaded, stops the send with a note and keeps the draft.
 */
export function ThreadSendBox({ place, scratchId, title, mentions, loaded, who, placeholder, onRecent, testId, children }: {
  place: SendPlace;
  /** The Composer's draft bucket (one per thread, one per channel). */
  scratchId: string;
  title: string;
  mentions: ThreadMentions;
  /** The targets arrived (an `@word` before that is never guessed). */
  loaded: boolean;
  /** Who the Send ▾ help names. */
  who: string;
  placeholder: string;
  onRecent?: () => void;
  testId: string;
  /** Above the box (an error note about the targets). */
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const say = useThreadSay();
  // The intent the Send ▾ menu chose, bound to the message it was chosen for (see bindIntent).
  const pendingRef = useRef<PendingIntent | null>(null);
  const live = useRef({ rows: mentions.rows, loaded, place });
  live.current = { rows: mentions.rows, loaded, place };
  const hostRef = useRef<ReturnType<typeof useAgentThreadHost> | null>(null);
  const send = useCallback((text: string) => {
    const intent: HandoffIntent = intentFor(text, pendingRef.current, Date.now());
    pendingRef.current = null;
    const { mentions: picked, refused, unknown } = sayMentions(text, live.current.rows, intent, live.current.loaded);
    if (unknown !== undefined || refused) {
      const note = unknown !== undefined
        ? t(live.current.loaded ? 'threads.panel.noOne' : 'threads.panel.targetsNotReady').replace('{name}', unknown)
        : refused?.reason ?? t('threads.panel.unavailable').replace('{name}', refused?.name ?? '');
      hostRef.current?.setNote({ kind: 'error', text: note });
      hostRef.current?.restoreLastSent();
      return;
    }
    say.mutate({ ...live.current.place, text, intent, ...(picked.length > 0 ? { mentions: picked } : {}) }, {
      onSuccess: () => {
        if (picked.length > 0) { rememberMentions(picked.map((m) => m.target)); onRecent?.(); }
      },
      onError: (err) => {
        hostRef.current?.setNote({ kind: 'error', text: t(sayErrorKey(err)) });
        hostRef.current?.restoreLastSent();
      },
    });
  }, [say, t, onRecent]);
  const composer = useAgentThreadHost({ slug: 'threads', title, runId: scratchId }, send, [], { scratchId });
  hostRef.current = composer;
  const [model] = useState(() => readAgentSettings().chatDefaultModel);
  const [effort] = useState(() => readAgentSettings().chatDefaultEffort);

  // The Send ▾ menu.
  const cmpRef = useRef<HTMLDivElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (!menuOpen) return undefined;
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
    pendingRef.current = bindIntent(intent, composer.host.getModel().draft, Date.now());
    const disc = cmpRef.current?.querySelector<HTMLButtonElement>('.chat-cmp-send:not(.is-stop)');
    disc?.click();
  };

  return (
    <div className="th-cmpwrap chat-pane" ref={cmpRef} data-testid={testId}>
      {children}
      {menuOpen && (
        <div className="th-popover th-sendmenu" role="menu" data-testid="threads-send-menu">
          <button type="button" role="menuitem" className="th-mi is-on" onClick={() => sendWith('job')} data-testid="threads-send-job">
            <span className="th-mi-txt">
              <span className="th-mi-a">{t('threads.send.job')}</span>
              <span className="th-mi-b">{t('threads.send.jobHelp').replace('{name}', who)}</span>
            </span>
            <span className="th-mi-k">↵ {t('threads.send.enter')}</span>
          </button>
          <button type="button" role="menuitem" className="th-mi" onClick={() => sendWith('fyi')} data-testid="threads-send-fyi">
            <span className="th-mi-txt">
              <span className="th-mi-a">{t('threads.send.fyi')}</span>
              <span className="th-mi-b">{t('threads.send.fyiHelp').replace('{name}', who)}</span>
            </span>
          </button>
        </div>
      )}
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
        onSignIn={() => {}}
      />
      <button type="button" className={`th-sendcar${menuOpen ? ' is-open' : ''}`} aria-haspopup="menu" aria-expanded={menuOpen}
        aria-label={t('threads.send.menu')} title={t('threads.send.menu')} onClick={() => setMenuOpen((o) => !o)} data-testid="threads-send-caret">▾</button>
      {composer.note && <p className={`th-note is-${composer.note.kind}`} role={composer.note.kind === 'error' ? 'alert' : undefined} data-testid="threads-composer-note">{composer.note.text}</p>}
    </div>
  );
}
