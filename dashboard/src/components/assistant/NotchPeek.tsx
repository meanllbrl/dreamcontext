import { AppIcon } from './AppIcon';
import { forwardRef, useState, type CSSProperties } from 'react';
import { bandSpec, cardSpec, type BandSpec, type CardSpec, type FaceSpec, type LogoMap } from './notchBand';
import { useI18n } from '../../context/I18nContext';
import { agentPhotoUrl, launcherLogoUrl } from '../../api/client';
import { answerPermission, dismissHandoff, type AnswerFailure } from './GlanceList';
import { AgentAvatar, dismissNotice, markPostSeen, openAutomation, openChat, retryAutomation } from './InboxList';
import {
  accountLine, askFocus, automationPhotoUrl, glanceStatus, handoffPhase, openAppWindow, relTime,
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
 * Every notification is a CARD (notchBand.ts, owner chose A 2026-11-27): who + the action in
 * the camera row, what under it on up to two lines, where small and grey. A few one-liners stay
 * a one-row band; only the hover list still grows down out of the pill.
 */

/** An ask's row as the peek draws it: who asks, when, and the chat's title for an empty ask. */
type AskChat = Pick<GlanceChat, 'sessionId' | 'vault' | 'ask'> & Partial<Pick<GlanceChat, 'asker' | 'since' | 'title'>>;

export type PeekItem =
  | { kind: 'permission'; chat: AskChat }
  | { kind: 'question'; chat: AskChat }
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

/** Pick what the peek says. `finishedId` is the hand-off that just ended, if any. The ask is
 *  `askFocus`'s, the one selector the compact and the hover card share. */
export function peekItem(chats: GlanceChat[], handoffs: Handoff[], finishedId: string | null): PeekItem {
  const ask = askFocus(chats);
  if (ask) return ask;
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
  /** The camera housing's width: the middle column, nothing written under it. */
  housing: number;
  /** The housing's height: the camera row is exactly as tall. */
  rowHeight: number;
  /** Each project's logo flags (from the glance rows), for the cards that carry no asker. */
  logos?: LogoMap;
}>(function NotchPeek({ item, assistant, onFailed, onOpenChat, onDone, housing, rowHeight, logos }, ref) {
  const card = cardSpec(item, logos);
  if (card) {
    return <NotchCard ref={ref} item={item} card={card} housing={housing} rowHeight={rowHeight} onFailed={onFailed} onDone={onDone} />;
  }
  const band = bandSpec(item);
  if (band) {
    return <NotchBand ref={ref} item={item} band={band} housing={housing} rowHeight={rowHeight} onDone={onDone} />;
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

/** Open what a peek is about, and fold it. */
function openPeek(item: PeekItem): void {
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
}

function initialOf(name: string): string {
  const ch = Array.from(name.trim()).find((c) => /\p{L}|\p{N}/u.test(c));
  return (ch ?? '?').toUpperCase();
}

/**
 * The asker's face (C2 d: never empty). A project's logo, a member's photo or an automation's
 * avatar; anything missing, refused or broken lands on the initial disc. A ring for an ask, a
 * ✓ / ✕ badge on the corner for a finish or a stop.
 */
export function NotchFace({ face, ring, badge, size = 22 }: { face: FaceSpec; ring?: boolean; badge?: 'ok' | 'fail'; size?: number }) {
  // The URL that failed, not a flag: a card replaced by the next one (or the compact moving to
  // another asker) reuses this component, and a later face that loads must not stay a letter.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const label = face.kind === 'project' ? face.vault : face.title || face.slug;
  const want = face.kind === 'project' ? (face.logo ? `${launcherLogoUrl(face.vault)}${face.logoStamp ? `&ts=${face.logoStamp}` : ''}` : null)
    : face.kind === 'member' ? (face.hasPhoto ? agentPhotoUrl(face.vault, face.slug) : null)
      : (face.hasPhoto ? automationPhotoUrl(face.vault, face.slug) : null);
  const src = want && want !== failedSrc ? want : null;
  const style = { width: size, height: size } as CSSProperties;
  return (
    <span className="dc-face" data-ring={ring ? '' : undefined} style={style} aria-hidden>
      {src
        ? <img className="dc-face__img" src={src} alt="" onError={() => setFailedSrc(src)} />
        : <span className="dc-face__disc">{initialOf(label)}</span>}
      {badge && (
        <span className="dc-face__badge" data-badge={badge}>
          {badge === 'ok'
            ? <svg viewBox="0 0 12 12"><path d="M2.5 6.2 5 8.6l4.6-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
            : <svg viewBox="0 0 12 12"><path d="m3.3 3.3 5.4 5.4m0-5.4-5.4 5.4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>}
        </span>
      )}
    </span>
  );
}

/**
 * THE CARD (notchBand.ts `cardSpec`): row 1 straddles the camera (who left, the action or the
 * tool right, the housing in the middle column with nothing under it); the WHAT under it on up
 * to two lines; the WHERE small and grey. A permission's two buttons sit on the bottom row,
 * beside the WHERE, so Allow is never pressed blind and never under the camera.
 */
const NotchCard = forwardRef<HTMLDivElement, {
  item: PeekItem;
  card: CardSpec;
  housing: number;
  rowHeight: number;
  onFailed: (failure: AnswerFailure) => void;
  onDone: () => void;
}>(function NotchCard({ item, card, housing, rowHeight, onFailed, onDone }, ref) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const who = card.who.nameKey ? t(card.who.nameKey) : card.who.name ?? '';
  const what = 'text' in card.what ? card.what.text : t(card.what.key).replace('{name}', () => (card.what as { name: string }).name);
  // Recomputed whenever the card renders: a hover on a compact ten minutes later says "10 dk".
  const when = relTime(card.where.since, Date.now(), t);
  const where = [card.where.vault, card.where.verbKey ? t(card.where.verbKey) : null, when].filter(Boolean).join(' · ');

  const open = () => { openPeek(item); onDone(); };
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
  const button = card.action === 'answer' ? t('notch.band.answer')
    : card.action === 'open' ? t('notch.band.open')
      : card.action === 'retry' ? t('notch.band.retry') : null;
  return (
    <div className="dc-peek dc-card" ref={ref} data-kind={item.kind} data-tone={card.tone} role={card.tone === 'fail' ? 'alert' : 'status'} style={style}>
      <div className="dc-card__row">
        <div className="dc-card__wing dc-card__wing--left">
          <NotchFace face={card.who.face} ring={card.who.ring} badge={card.who.badge} />
          <strong className="dc-card__who" title={who}>{who}</strong>
        </div>
        <div className="dc-card__wing dc-card__wing--right">
          {card.tool !== undefined
            ? <span className="dc-card__tool" title={card.tool}>{card.tool}</span>
            : button && (
              <button type="button" className="dc-card__btn dc-card__btn--primary" disabled={busy} onClick={card.action === 'retry' ? () => void retry() : open} title={button}>
                {button}
              </button>
            )}
        </div>
      </div>
      <div className="dc-card__body">
        <div className="dc-card__what" data-lines={card.whatLines} data-mono={card.mono ? '' : undefined} title={what}>{what}</div>
        {card.action === 'allow-deny' ? (
          <div className="dc-card__foot">
            <span className="dc-card__where" title={where}>{where}</span>
            <span className="dc-card__btns">
              <button type="button" className="dc-card__btn" disabled={busy} onClick={() => void answer('deny')}>{t('notch.card.deny')}</button>
              <button type="button" className="dc-card__btn dc-card__btn--primary" disabled={busy} onClick={() => void answer('allow')}>{t('notch.card.allow')}</button>
            </span>
          </div>
        ) : (
          <div className="dc-card__where" title={where}>{where}</div>
        )}
      </div>
    </div>
  );
});

/** The band's mark: ! account, or the app's own icon. */
function BandMark({ item, mark }: { item: PeekItem; mark: BandSpec['mark'] }) {
  if (!mark) return null;
  if (mark === 'app' && item.kind === 'notice' && item.notice.kind === 'app') {
    return <AppIcon key={item.notice.id} vault={item.notice.vault} slug={item.notice.slug} name={item.notice.name} className="dc-band__mark dc-band__mark--app" />;
  }
  return <span className="dc-band__mark" data-mark={mark} aria-hidden>!</span>;
}

/**
 * The one-row BAND (an account limit, the Assistant thinking, an app's notice, a run starting):
 * the mark and the line in the left wing, the button in the right, the housing in the middle,
 * symmetric, at most a card's width.
 */
const NotchBand = forwardRef<HTMLDivElement, {
  item: PeekItem;
  band: BandSpec;
  housing: number;
  rowHeight: number;
  onDone: () => void;
}>(function NotchBand({ item, band, housing, rowHeight, onDone }, ref) {
  const { t } = useI18n();
  const title = item.kind === 'notice' && item.notice.kind === 'account'
    ? accountLine(item.notice)
    : band.text ?? t(band.titleKey).replace('{name}', () => band.name);
  const style = { ['--band-gap' as string]: `${housing}px`, ['--band-row' as string]: `${rowHeight}px` } as CSSProperties;
  return (
    <div className="dc-peek dc-band" ref={ref} data-kind={item.kind} data-tone={band.tone} role="status" style={style}>
      <div className="dc-band__wing dc-band__wing--left">
        <BandMark item={item} mark={band.mark} />
        <strong className="dc-band__title" title={title}>{title}</strong>
      </div>
      <div className="dc-band__wing dc-band__wing--right">
        {band.action === 'open' && <button type="button" className="dc-band__btn dc-band__btn--primary" onClick={() => { openPeek(item); onDone(); }}>{t('notch.band.open')}</button>}
      </div>
    </div>
  );
});
