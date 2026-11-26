import { AppIcon } from './AppIcon';
import { forwardRef, useState, type CSSProperties } from 'react';
import { bandSpec, type BandSpec } from './notchBand';
import { useI18n } from '../../context/I18nContext';
import { answerPermission, dismissHandoff, type AnswerFailure } from './GlanceList';
import { AgentAvatar, dismissNotice, markPostSeen, openAutomation, openChat, retryAutomation } from './InboxList';
import {
  accountLine, glanceStatus, handoffPhase, openAppWindow,
  type AutomationPost, type GlanceChat, type Handoff, type InboxNotice, type RunningAutomation,
} from './notchModel';

/**
 * The PEEK: the collapsed notch growing just enough to say one thing, without opening the chat
 * and without taking focus (the owner may be typing elsewhere). It drops down on hover, and by
 * itself when something happens — a project asks for permission (it stays until answered or
 * waved away), or a hand-off finishes (it shows the reply for a few seconds).
 *
 * What it shows, most urgent first: the permission to answer; a question to go answer; the
 * hand-off that just finished; else (hover) up to three live lines.
 *
 * Every notification is a BAND (notchBand.ts, owner r4): one floor around the camera, title
 * left, button right, no description. Only the hover list still grows down out of the pill.
 */

export type PeekItem =
  | { kind: 'permission'; chat: Pick<GlanceChat, 'sessionId' | 'vault' | 'ask'> }
  | { kind: 'question'; chat: Pick<GlanceChat, 'sessionId' | 'vault' | 'ask'> }
  | { kind: 'finished'; handoff: Handoff }
  /** The Assistant thinking out loud (a `progress` cue): shown silently, folds by itself. */
  | { kind: 'progress'; text: string; name: string; avatar: string | null }
  /** A chat that finished off screen, or an account notice. */
  | { kind: 'notice'; notice: InboxNotice }
  | { kind: 'post'; post: AutomationPost }
  | { kind: 'started'; run: RunningAutomation }
  | { kind: 'summary'; chats: GlanceChat[]; handoffs: Handoff[]; inbox?: number; running?: RunningAutomation[] };

/** The peeks that only SAY something and fold by themselves (vs. one waiting on an answer). */
export const EVENT_PEEKS: ReadonlySet<PeekItem['kind']> = new Set(['finished', 'notice', 'post', 'started']);

/** Pick what the peek says. `finishedId` is the hand-off that just ended, if any. */
export function peekItem(chats: GlanceChat[], handoffs: Handoff[], finishedId: string | null): PeekItem {
  const permission = chats.find((c) => c.ask?.kind === 'permission');
  if (permission) return { kind: 'permission', chat: permission };
  const question = chats.find((c) => c.ask?.kind === 'question');
  if (question) return { kind: 'question', chat: question };
  const finished = finishedId ? handoffs.find((h) => h.sessionId === finishedId) : undefined;
  if (finished) return { kind: 'finished', handoff: finished };
  return { kind: 'summary', chats, handoffs };
}

/**
 * The owner is done with this peek: the × and every "Seen" / "Dismiss" button are ONE action
 * (owner, 2026-11-13: "çarpıya da basıldığında seen olarak algılanmalı ki tekrar tekrar aynı
 * bildirim çıkmasın"). It is written where it is kept, so a reload, a restart or the next poll
 * never brings it back: a post advances its thread's read watermark, a notice leaves the
 * server's inbox, a closed hand-off is cleared. A prompt (permission, question) stays waiting
 * under "Now" until it is answered; the notch remembers it was seen (`Notch.tsx`, seen asks).
 */
export function markPeekSeen(item: PeekItem): void {
  switch (item.kind) {
    case 'post': void markPostSeen(item.post); return;
    case 'notice': void dismissNotice(item.notice.id); return;
    case 'finished': if (handoffPhase(item.handoff) === 'closed') dismissHandoff(item.handoff.sessionId); return;
    default: return;
  }
}

export const NotchPeek = forwardRef<HTMLDivElement, {
  item: PeekItem;
  /** An assistant exists to talk to. Without one the notch only notifies: no "ask" buttons,
   *  and opening it shows everything waiting. */
  assistant: boolean;
  /** An answer failed. The peek may have folded by the time a relay gives up, so the panel says it. */
  onFailed: (failure: AnswerFailure) => void;
  onOpenChat: () => void;
  onDone: () => void;
  /** The camera housing's width: the band's middle column, nothing written under it. */
  housing: number;
  /** The housing's height: the band's one row is exactly as tall. */
  rowHeight: number;
}>(function NotchPeek({ item, assistant, onFailed, onOpenChat, onDone, housing, rowHeight }, ref) {
  const band = bandSpec(item);
  if (band) {
    return <NotchBand ref={ref} item={item} band={band} housing={housing} rowHeight={rowHeight} onFailed={onFailed} onDone={onDone} />;
  }

  return (
    <div className="dc-peek" ref={ref} data-kind={item.kind}>
      {item.kind === 'summary' && (
        <>
          {item.chats.length === 0 && item.handoffs.length === 0 && !item.inbox && !item.running?.length && <p className="dc-peek__line dc-peek__idle">{assistant ? 'All quiet. Hold the hotkey to talk.' : 'All quiet.'}</p>}
          {!!item.running?.length && (
            <div className="dc-peek__running" aria-label="AI Team, working now">
              {item.running.slice(0, 5).map((r) => (
                <button key={`${r.vault}::${r.slug}`} type="button" className="dc-peek__run" title={`${r.title} · ${r.vault}`} onClick={() => openAutomation(r.vault, r.slug)}>
                  <AgentAvatar vault={r.vault} slug={r.slug} title={r.title} hasPhoto={r.hasPhoto} size={22} working />
                </button>
              ))}
              <span className="dc-peek__brief">{item.running.length === 1 ? `${item.running[0].title} is working` : `${item.running.length} teammates working`}</span>
            </div>
          )}
          {!!item.inbox && <p className="dc-peek__line">{item.inbox === 1 ? '1 notification' : `${item.inbox} notifications`} waiting</p>}
          <ul className="dc-peek__rows">
            {item.chats.slice(0, 3).map((c) => (
              <li key={c.sessionId}>
                <button type="button" className="dc-peek__row" data-activity={c.activity} onClick={() => openChat(c.vault, c.sessionId)}>
                  <span className="dc-glance__dot" aria-hidden />
                  <strong>{c.vault}</strong>
                  <span className="dc-glance__status">{glanceStatus(c)}</span>
                  {c.title && <span className="dc-glance__title">{c.title}</span>}
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="dc-peek__quiet dc-peek__open" onClick={onOpenChat}>{assistant ? 'Open the assistant ↵' : 'See everything ↵'}</button>
        </>
      )}
    </div>
  );
});

/** The band's status mark: ✓ done, ✕ stopped, ? asks, ! account, or the app's own icon. */
function BandMark({ item, mark }: { item: PeekItem; mark: BandSpec['mark'] }) {
  if (!mark) return null;
  if (mark === 'app' && item.kind === 'notice' && item.notice.kind === 'app') {
    return <AppIcon key={item.notice.id} vault={item.notice.vault} slug={item.notice.slug} name={item.notice.name} className="dc-band__mark dc-band__mark--app" />;
  }
  return (
    <span className="dc-band__mark" data-mark={mark} aria-hidden>
      {mark === 'ok' && <svg viewBox="0 0 12 12"><path d="M2.5 6.2 5 8.6l4.6-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>}
      {mark === 'fail' && <svg viewBox="0 0 12 12"><path d="m3.3 3.3 5.4 5.4m0-5.4-5.4 5.4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" /></svg>}
      {mark === 'ask' && '?'}
      {mark === 'warn' && '!'}
    </span>
  );
}

/**
 * ONE floor (notchBand.ts): the band the camera sits in IS the notification. Left wing: the mark
 * and the title from the band's outer left edge; the housing in the middle, nothing under it;
 * right wing: the button(s) at the outer right edge. The grid gives both wings the wider one's
 * width, so the band stays centred on the camera. Only a permission adds a second line.
 */
const NotchBand = forwardRef<HTMLDivElement, {
  item: PeekItem;
  band: BandSpec;
  housing: number;
  rowHeight: number;
  onFailed: (failure: AnswerFailure) => void;
  onDone: () => void;
}>(function NotchBand({ item, band, housing, rowHeight, onFailed, onDone }, ref) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const title = item.kind === 'notice' && item.notice.kind === 'account'
    ? accountLine(item.notice)
    : band.text ?? t(band.titleKey).replace('{name}', () => band.name);

  const open = () => {
    switch (item.kind) {
      case 'question': case 'permission': openChat(item.chat.vault, item.chat.sessionId); break;
      case 'finished': openChat(item.handoff.vault, item.handoff.sessionId); break;
      case 'post': openAutomation(item.post.vault, item.post.slug); void markPostSeen(item.post); break;
      case 'started': openAutomation(item.run.vault, item.run.slug); break;
      case 'notice':
        if (item.notice.kind === 'finished') openChat(item.notice.vault, item.notice.sessionId);
        else if (item.notice.kind === 'app') void openAppWindow(item.notice.vault, item.notice.slug);
        void dismissNotice(item.notice.id);
        break;
      default: break;
    }
    onDone();
  };
  const retry = async () => {
    if (item.kind !== 'post') return;
    setBusy(true);
    const started = await retryAutomation(item.post);
    setBusy(false);
    // A 200 only means the job was queued: the runner may still stop it (not approved, the sleep
    // lock). So the stopped post is NOT marked read here; it stays in the inbox until a new run
    // of that automation actually posts. A refusal of the route itself (gone, not the owner's)
    // takes him to the automation's page, which says why.
    if (!started) openAutomation(item.post.vault, item.post.slug);
    onDone();
  };
  const answer = async (choice: 'allow' | 'deny') => {
    if (item.kind !== 'permission' || !item.chat.ask) return;
    const ask = item.chat.ask;
    setBusy(true);
    const outcome = await answerPermission({ sessionId: item.chat.sessionId, ask }, choice);
    setBusy(false);
    if (outcome === 'ok' || outcome === 'stale') onDone(); else onFailed({ ask: ask.id, outcome });
  };

  const style = { ['--band-gap' as string]: `${housing}px`, ['--band-row' as string]: `${rowHeight}px` } as CSSProperties;
  return (
    <div
      className="dc-peek dc-band"
      ref={ref}
      data-kind={item.kind}
      data-tone={band.tone}
      data-two={band.second ? '' : undefined}
      role={band.tone === 'fail' ? 'alert' : 'status'}
      style={style}
    >
      <div className="dc-band__wing dc-band__wing--left">
        <BandMark item={item} mark={band.mark} />
        <strong className="dc-band__title" title={title}>{title}</strong>
      </div>
      <div className="dc-band__wing dc-band__wing--right">
        {band.action === 'open' && <button type="button" className="dc-band__btn dc-band__btn--primary" onClick={open}>{t('notch.band.open')}</button>}
        {band.action === 'answer' && <button type="button" className="dc-band__btn dc-band__btn--primary" onClick={open}>{t('notch.band.answer')}</button>}
        {band.action === 'retry' && <button type="button" className="dc-band__btn dc-band__btn--primary" disabled={busy} onClick={() => void retry()}>{t('notch.band.retry')}</button>}
        {band.action === 'allow-deny' && (
          <>
            <button type="button" className="dc-band__btn" disabled={busy} onClick={() => void answer('deny')}>Deny</button>
            <button type="button" className="dc-band__btn dc-band__btn--primary" disabled={busy} onClick={() => void answer('allow')}>Allow</button>
          </>
        )}
      </div>
      {band.second && (
        <div className="dc-band__second">
          {band.second.tool && <span className="dc-band__tool">{band.second.tool}</span>}
          <code className="dc-band__cmd" title={band.second.text}>{band.second.text}</code>
        </div>
      )}
    </div>
  );
});
