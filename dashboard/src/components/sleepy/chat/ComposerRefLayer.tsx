import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../../context/I18nContext';
import { mentionSegments, type PeerMention } from '../../../lib/agentComposer';
import { REPLY_TO_RE } from '../../../lib/superTypes';
import { splitAbout } from '../super/superHandover';
import { useDismissOnOutside } from '../../../lib/useDismissOnOutside';
import { formatFileSize } from '../../../lib/phoneAttach';
import { cardGlyph } from '../../../lib/cardMention';
import { boardGroupItems, boardRefOf, isChatReply, isMediaRef, isTokenRef, parseRefTokens, refTokenId } from './composerRefs';
import type { Attachment } from './composerScratch';
import { clockOf } from '../../../lib/voice/liveTake';
import { rectOf, usePicturePeek } from './PicturePeek';

/**
 * The Super composer's inline reference chips, drawn (owner 2026-10-24: several references in one
 * message). The chip IS text in the textarea (a token, composerRefs.ts); what is here is what the
 * textarea cannot draw: the slot tint behind each token in the mirror, the "write about it" hint
 * after a trailing one, the popover a chip opens, and the list a screen reader reads.
 */

/** One run of the mirror: plain text, an `@mention`, or a reference token (its slot, its ref).
 *  An inline attachment's token (a picture, a file, a picked element…) also carries its preview
 *  (`img`) or, with none, its icon (`icon`), its glyph's length (`lead`, the room the thumbnail
 *  is painted in) and its upload state. */
export interface MirrorSegment {
  text: string;
  kind: 'text' | 'mention' | 'ref';
  slot?: number;
  refId?: string;
  img?: string;
  icon?: string;
  lead?: number;
  /** A board reference's ` · board` tail, drawn muted. */
  muted?: string;
  /** `gone`: a sent card chip whose card is no longer on the stage. */
  state?: 'uploading' | 'failed' | 'ready' | 'gone';
  /** A video (its first frame with a play mark) or a voice note (a play disc). */
  media?: 'video' | 'voice';
}

/** The mirror's runs: tokens first, mentions inside the rest. An About chip's slot is its order
 *  among the About chips (the hue its bubble section wears); a picture wears no slot. */
export function refMirrorSegments(draft: string, peers: PeerMention[], staged: readonly Attachment[]): MirrorSegment[] {
  const byId = new Map(staged.filter(isTokenRef).map((a) => [refTokenId(a), a] as const));
  const out: MirrorSegment[] = [];
  const text = (t: string) => {
    if (!t) return;
    for (const m of mentionSegments(t, peers)) out.push({ text: m.text, kind: m.mention ? 'mention' : 'text' });
  };
  let pos = 0;
  let about = 0;
  parseRefTokens(draft).forEach((t) => {
    text(draft.slice(pos, t.start));
    // The isolate and the chip's air on each side stay untinted: the room between a chip and
    // the words beside it (owner 2026-10-30).
    out.push({ text: draft.slice(t.start, t.start + t.lead), kind: 'text' });
    const core = draft.slice(t.start + t.lead, t.end - t.tail);
    const att = byId.get(t.id);
    if (att && isMediaRef(att)) {
      // A voice chip's `url` is its audio, never a picture: its room is the play disc.
      const img = att.kind === 'voice' ? undefined : att.url;
      out.push({
        text: core, kind: 'ref', refId: att.id, img, icon: img || att.kind === 'voice' ? undefined : chipIcon(att), lead: core.indexOf('\u00A0') >= 0 ? core.indexOf('\u00A0') : t.glyph.length,
        state: chipState(att),
        ...(att.kind === 'video' || att.kind === 'voice' ? { media: att.kind } : {}),
      });
    } else {
      about += 1;
      const dot = att && boardRefOf(att) ? core.lastIndexOf('\u00A0·\u00A0') : -1;
      out.push({ text: core, kind: 'ref', slot: Math.min(about, 5), refId: att?.id, ...(dot > 0 ? { muted: core.slice(dot) } : {}) });
    }
    out.push({ text: draft.slice(t.end - t.tail, t.end), kind: 'text' });
    pos = t.end;
  });
  text(draft.slice(pos));
  return out;
}

/** A staged chip's state: on its way (an upload, a voice note's words), refused, or ready. */
export function chipState(a: Pick<Attachment, 'kind' | 'uploading' | 'failed' | 'voice'>): 'uploading' | 'failed' | 'ready' {
  if (a.kind === 'voice') {
    const s = a.voice?.state;
    return s === 'transcribing' ? 'uploading' : s === 'done' ? 'ready' : 'failed';
  }
  return a.uploading ? 'uploading' : a.failed ? 'failed' : 'ready';
}

/** What an inline chip with no thumbnail shows in its room: what kind of thing it is. */
export function chipIcon(att: Pick<Attachment, 'kind' | 'cardKind'>): string {
  if (att.kind === 'card') return cardGlyph(att.cardKind);
  return att.kind === 'folder' ? '📁' : att.kind === 'ref' ? '📌' : att.kind === 'element' ? '◎' : att.kind === 'image' ? '🖼' : att.kind === 'video' ? '🎞' : '📄';
}

/**
 * A picture chip, the ONE look it has (owner 2026-10-28: the sent bubble must read exactly like
 * the composer): the accent tint, its thumbnail painted in the blank room its glyph keeps, then
 * its name. The composer's mirror draws it behind the textarea (the words transparent, the
 * textarea paints them); a sent bubble draws it with `sent` (the words visible, a click opens
 * the picture). `lead` is the glyph's text (the thumbnail's room), `rest` everything after it.
 */
export function PictureChip({ img, icon, lead, rest, muted, state, flash, refId, sent, title, onOpen, testId, peek, media, lazy, playing }: {
  /** The picture is asked for only near the screen (a long feed of chips). */
  lazy?: boolean;
  /** A video (its first frame with a play mark, owner 2026-12-12) or a voice note (a play disc). */
  media?: 'video' | 'voice';
  /** The voice note plays now: its disc shows pause. */
  playing?: boolean;
  img?: string;
  /** No thumbnail (a file, a folder, an element with no picture): its kind's icon in the room. */
  icon?: string;
  lead: string;
  rest: string;
  /** A quieter tail after the name (a board reference's board). */
  muted?: string;
  state?: MirrorSegment['state'];
  flash?: boolean;
  refId?: string;
  sent?: boolean;
  title?: string;
  onOpen?: () => void;
  testId?: string;
  /** A sent picture: hovering or focusing the chip shows the picture itself (owner 2026-11-07). */
  peek?: boolean;
}) {
  // A thumbnail that will not load (gone from disk, refused) shows the picture icon, never a
  // broken image.
  const [broken, setBroken] = useState<string | null>(null);
  const shownImg = img && broken !== img ? img : undefined;
  const shownIcon = shownImg ? undefined : icon ?? (img ? '🖼' : undefined);
  const card = usePicturePeek();
  const canPeek = !!(sent && peek && shownImg);
  const peekNow = (e: { currentTarget: Element }) => { if (canPeek) card.show(shownImg!, shownImg!, rectOf(e.currentTarget)); };
  return (
    <mark
      className={`chat-cmp-hl-ref chat-cmp-hl-img${media ? ` is-${media}` : ''}${flash ? ' is-flash' : ''}${sent ? ' is-sent' : ''}`}
      data-ref-id={refId}
      data-state={state}
      data-kind={media}
      data-playing={playing || undefined}
      data-testid={testId ?? (sent ? 'chat-msg-picture' : 'chat-cmp-hl-img')}
      // The card shows the picture; a native tooltip on top of it would only cover it.
      title={canPeek ? undefined : title}
      aria-label={canPeek ? title : undefined}
      {...(sent && onOpen ? {
        role: 'button',
        tabIndex: 0,
        onClick: () => { card.hide(); onOpen(); },
        onKeyDown: (e: ReactKeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); card.hide(); onOpen(); } },
      } : {})}
      {...(canPeek ? { onMouseEnter: peekNow, onFocus: peekNow, onMouseLeave: card.hide, onBlur: card.hide } : {})}
    >
      {/* The picture is an <img> in the glyph's blank room, not a CSS background on it: WebKit
          (the Mac app) never paints a background image on that inline run, so the thumbnail
          read as an empty grey box there (measured 2026-11-07; Chromium painted it). */}
      <span className="chat-cmp-hl-thumb" data-icon={shownIcon}>
        {shownImg && <img className="chat-cmp-hl-thumb-img" src={shownImg} alt="" loading={lazy ? 'lazy' : undefined} draggable={false} onError={() => setBroken(shownImg)} />}
        {media && <span className="chat-cmp-hl-play" aria-hidden />}
        {lead}
      </span>
      {rest}
      {muted && <span className="chat-chip-muted">{muted}</span>}
      {card.node}
    </mark>
  );
}

/**
 * A draft's runs drawn as the composer draws them (its mirror) or, `sent`, as a bubble draws them
 * (a message held for its voice notes' words): words, @mentions and every chip where it stands.
 * The ONE renderer of a draft with chips, so the box and the held bubble never differ.
 */
export function RefRuns({ segments, flashing, sent }: { segments: readonly MirrorSegment[]; flashing?: string | null; sent?: boolean }) {
  return (
    <>
      {segments.map((s, i) => {
        // eslint-disable-next-line react/no-array-index-key -- positional split of one string
        if (s.kind === 'mention') return <mark className="chat-cmp-hl-mention" key={i}>{s.text}</mark>;
        if (s.kind === 'ref' && s.lead) {
          // A picture, a video, a voice note: its thumbnail fills the blank room its glyph keeps.
          return (
            <PictureChip
              // eslint-disable-next-line react/no-array-index-key -- positional split of one string
              key={i}
              img={s.img}
              icon={s.icon}
              media={s.media}
              lead={s.text.slice(0, s.lead)}
              rest={s.text.slice(s.lead)}
              state={s.state}
              flash={!!s.refId && s.refId === flashing}
              refId={s.refId}
              sent={sent}
            />
          );
        }
        if (s.kind === 'ref') {
          return (
            <mark
              // eslint-disable-next-line react/no-array-index-key -- positional split of one string
              key={i}
              className={`chat-cmp-hl-ref${s.refId && s.refId === flashing ? ' is-flash' : ''}`}
              data-slot={String(s.slot ?? 1)}
              data-ref-id={s.refId}
            >{s.muted ? <>{s.text.slice(0, -s.muted.length)}<span className="chat-chip-muted">{s.muted}</span></> : s.text}</mark>
          );
        }
        // eslint-disable-next-line react/no-array-index-key -- positional split of one string
        return <span key={i}>{s.text}</span>;
      })}
    </>
  );
}

/** The staged refs in the order their tokens stand in the draft. */
export function refsInOrder(draft: string, staged: readonly Attachment[]): Attachment[] {
  const byId = new Map(staged.filter(isTokenRef).map((a) => [refTokenId(a), a] as const));
  return parseRefTokens(draft).map((t) => byId.get(t.id)).filter((a): a is Attachment => !!a);
}

/** What a ref's popover shows: where it came from and its whole line or quote. */
function refDetail(att: Attachment): { from: 'agenda' | 'super' | 'owner' | 'agent' | 'card'; text: string; reply: { ref: string; from: 'super' | 'owner' } | null } {
  // `agent`: a quote of the chat agent's own message, whichever tool runs the chat.
  if (isChatReply(att)) return { from: 'agent', text: (att.text ?? '').replace(/^> /, ''), reply: null };
  // A board group chip: every element it carries, by its words, one per line.
  const group = boardGroupItems(att.text ?? '');
  if (group) return { from: 'agenda', text: [...new Set(group.map((x) => x.label))].join('\n'), reply: null };
  const about = splitAbout(att.text ?? '').about;
  if (about?.kind === 'reply') return { from: about.from, text: about.quote, reply: { ref: about.ref, from: about.from } };
  if (about?.kind === 'card') return { from: 'card', text: about.quote, reply: null };
  if (about?.kind === 'note') return { from: 'agenda', text: about.line ?? att.name, reply: null };
  return { from: 'agenda', text: att.name, reply: null };
}

/** Where an inline attachment's popover says it came from. */
const MEDIA_SOURCE_KEY: Partial<Record<Attachment['kind'], string>> = {
  image: 'chat.photo.chip', video: 'chat.chip.video', voice: 'chat.chip.voice', file: 'chat.chip.file', folder: 'chat.chip.folder', element: 'chat.chip.element', ref: 'chat.chip.ref', card: 'chat.chip.card',
};

/**
 * The popover a chip opens (click or tap): its whole line or quote and where it came from,
 * Remove, and for a reply "Go to message". Anchored above the chip in VIEWPORT coordinates and
 * portaled to the body, so the composer's clipped box never cuts it. A press outside closes it;
 * Esc closes it from here and from the textarea (the composer's own keydown, which stops the
 * surface's Esc from collapsing the overlay in the same keystroke).
 */
export function RefPopover({ att, slot, left, bottom, onRemove, onGoTo, onOpenBoard, onClose, toolName, onRetry, media }: {
  att: Attachment;
  /** A voice chip whose words did not come: write the take out again. */
  onRetry?: () => void;
  /** What a video or voice chip plays (an object URL of its bytes, or the Mac's file). */
  media?: string;
  /** The chat's tool, when it is not the default one: a quoted reply names it ("Gemini mesajı"). */
  toolName?: string;
  slot: number;
  left: number;
  bottom: number;
  onRemove: () => void;
  onGoTo?: (ref: string, from: 'super' | 'owner') => void;
  onClose: () => void;
  /** A board reference: open its board at what it names. */
  onOpenBoard?: (board: string, ids: string[]) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  useDismissOnOutside(true, onClose, [ref]);
  const d = refDetail(att);
  const picture = isMediaRef(att);
  const boardRef = boardRefOf(att);
  const source = boardRef ? `${t('chat.chip.board')} · ${boardRef.board}` : picture ? t(MEDIA_SOURCE_KEY[att.kind] ?? 'chat.photo.chip')
    : d.from === 'agent' ? (toolName ? t('chat.ref.fromTool').replace('{tool}', toolName) : t('chat.ref.fromClaude')) : d.from === 'card' ? t('super.ref.fromCard') : d.from === 'agenda' ? t('super.ref.fromAgenda') : d.from === 'super' ? t('super.ref.fromSuper') : t('super.ref.fromOwn');
  return createPortal(
    <div
      ref={ref}
      className="chat-cmp-ref-pop"
      role="dialog"
      aria-label={att.name}
      data-slot={String(slot)}
      data-testid="chat-cmp-ref-pop"
      style={{ left, bottom }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}
    >
      <div className="chat-cmp-ref-pop-source">
        {!picture && <span className="chat-cmp-ref-pop-glyph" aria-hidden>{boardRef ? '▦' : REPLY_TO_RE.test(att.text ?? '') || isChatReply(att) ? '↩' : '●'}</span>}
        {picture && !att.url && <span className="chat-cmp-ref-pop-glyph" aria-hidden>{chipIcon(att)}</span>}
        {source}
      </div>
      {picture && att.url && att.kind === 'image' && <img className="chat-cmp-ref-pop-img" src={att.url} alt={att.name} data-testid="chat-cmp-ref-pop-img" />}
      {att.kind === 'video' && media && <video className="chat-cmp-ref-pop-img" src={media} poster={att.url} controls playsInline preload="metadata" data-testid="chat-cmp-ref-pop-video" />}
      {att.kind === 'voice' && media && <audio className="chat-cmp-ref-pop-audio" src={media} controls preload="metadata" data-testid="chat-cmp-ref-pop-audio" />}
      <div className="chat-cmp-ref-pop-text">
        {att.kind === 'voice'
          ? (att.voice?.state === 'done' ? att.voice.words
            : att.voice?.state === 'transcribing' ? t('voice.note.transcribing')
              : att.voice?.state === 'lost' ? t('chat.chip.voiceLost')
                : `${t('chat.chip.voiceFailed')}${att.voice?.detail ? ` · ${att.voice.detail}` : ''}`)
          : picture ? (att.kind === 'file' || att.kind === 'folder' ? att.path ?? att.name : att.name) : d.text}
        {att.kind === 'voice' && att.voice && <span className="chat-cmp-attachment-size">{clockOf(att.voice.ms)}</span>}
        {(att.kind === 'file' || att.kind === 'video') && att.size !== undefined && <span className="chat-cmp-attachment-size" data-testid="phone-file-size">{att.sizeBefore ? t('chat.video.compressed').replace('{from}', formatFileSize(att.sizeBefore)).replace('{to}', formatFileSize(att.size)) : formatFileSize(att.size)}</span>}
        {picture && att.uploading && <span className="chat-cmp-attachment-note">{att.note ?? t('chat.photo.attaching')}</span>}
        {picture && att.failed && <span className="chat-cmp-attachment-note">{att.note ?? t(att.kind === 'element' ? 'chat.chip.elementNoPicture' : 'chat.photo.notAttached')}</span>}
      </div>
      <div className="chat-cmp-ref-pop-actions">
        {onRetry && (
          <button type="button" className="chat-cmp-ref-pop-btn" data-testid="chat-cmp-ref-retry" onClick={() => { onRetry(); onClose(); }}>
            {t('chat.chip.voiceRetry')}
          </button>
        )}
        {boardRef && onOpenBoard && (
          <button type="button" className="chat-cmp-ref-pop-btn" data-testid="chat-cmp-ref-board" onClick={() => { onClose(); onOpenBoard(boardRef.board, boardRef.ids); }}>
            {t('chat.chip.openBoard')}
          </button>
        )}
        {!picture && d.reply && onGoTo && (
          <button type="button" className="chat-cmp-ref-pop-btn" onClick={() => { const r = d.reply!; onClose(); onGoTo(r.ref, r.from); }}>
            {t('super.ref.goTo')}
          </button>
        )}
        <button type="button" className="chat-cmp-ref-pop-btn" data-testid="chat-cmp-ref-remove" onClick={() => { onRemove(); onClose(); }}>
          {t('super.ref.remove')}
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** The chips for a screen reader (the mirror is aria-hidden): each by name, with its own Remove. */
export function RefSrList({ id, refs, onRemove }: { id: string; refs: readonly Attachment[]; onRemove: (attId: string) => void }) {
  const { t } = useI18n();
  if (!refs.length) return null;
  return (
    <div id={id} className="chat-cmp-refs-sr">
      <span>{t('super.ref.list')}</span>
      <ul>
        {refs.map((a) => (
          <li key={a.id}>
            {a.name}
            <button type="button" onClick={() => onRemove(a.id)}>{t('super.ref.removeNamed').replace('{name}', () => a.name)}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
