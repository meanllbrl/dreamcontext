import { useEffect, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { clockOf } from '../../../lib/voice/liveTake';
import { drawVideoFrame, type VideoFrame } from '../../../lib/videoFrame';
import { PictureChip, chipIcon, type RowChipLook } from './ComposerRefLayer';
import type { Attachment } from './composerScratch';

/**
 * The attachments row (owner 2026-12-12, "Çipler üstte, yazı altta"): every photo, video, voice
 * note, file and folder he attached, in the order he added them, as chips on their own row above
 * his words. It wraps to a second line when full and never cuts a chip. The composer, a message
 * held for its voice notes' words and the sent bubble draw it alike: one atom (`PictureChip`'s row
 * look), one row.
 */

/** One chip on the row, whatever drew it (a staged attachment, a part of a sent message). */
export interface RowChip {
  id: string;
  kind: RowChipLook['kind'];
  label: string;
  img?: string;
  icon?: string;
  title?: string;
  state?: 'uploading' | 'failed' | 'ready' | 'gone' | 'transcribing';
  onOpen?: () => void;
  onRemove?: () => void;
  /** A sent video's or voice note's file: its first frame (video) and length are read from it,
   *  so the sent row looks like the box row did (a frame with ▶ and "0:12", a voice note's length). */
  mediaSrc?: string;
  /** Read the label from that length once it is known (the label is the kind's word until then). */
  lengthLabel?: boolean;
}

// ── A sent chip's frame and length, read once per file for the whole app run ────────────
const MEDIA_CACHE_MAX = 60;
const mediaCache = new Map<string, Promise<VideoFrame>>();
function mediaInfo(src: string): Promise<VideoFrame> {
  let p = mediaCache.get(src);
  if (!p) {
    p = drawVideoFrame(src);
    mediaCache.set(src, p);
    // Bounded: the oldest file's frame goes (and its picture is freed).
    if (mediaCache.size > MEDIA_CACHE_MAX) {
      const [oldSrc, old] = mediaCache.entries().next().value as [string, Promise<VideoFrame>];
      mediaCache.delete(oldSrc);
      void old.then((r) => { if (r.poster) { try { URL.revokeObjectURL(r.poster); } catch { /* gone */ } } });
    }
  }
  return p;
}
function useMediaInfo(src: string | undefined): VideoFrame | null {
  const [info, setInfo] = useState<VideoFrame | null>(null);
  useEffect(() => {
    if (!src) { setInfo(null); return; }
    let live = true;
    void mediaInfo(src).then((r) => { if (live) setInfo(r); });
    return () => { live = false; };
  }, [src]);
  return info;
}

// ── One player for every sent voice note: a tap plays it, a second tap stops it ─────────
let sentPlayer: HTMLAudioElement | null = null;
let sentPlayerSrc = '';
/** Play a sent voice note, or stop it when it is the one playing. False when it cannot play. */
export function toggleSentVoice(src: string): boolean {
  try {
    if (sentPlayer && sentPlayerSrc === src && !sentPlayer.paused) { sentPlayer.pause(); return true; }
    if (sentPlayer) sentPlayer.pause();
    sentPlayer = new Audio(src);
    sentPlayerSrc = src;
    void sentPlayer.play().catch(() => { sentPlayerSrc = ''; });
    return true;
  } catch { return false; }
}

/** A chip's note, readable under the row (a touch screen has no hover title): a photo's or
 *  video's note, a voice note's words. */
export interface ChipNote { id: string; label: string; text: string }

export function ChipNotes({ notes }: { notes: readonly ChipNote[] }) {
  const shown = notes.filter((n) => n.text.trim());
  if (!shown.length) return null;
  return (
    <div className="chat-chip-notes" data-testid="chat-chip-notes">
      {shown.map((n) => (
        <p key={n.id} className="chat-chip-note"><span className="chat-chip-note-k">{n.label}</span> {n.text}</p>
      ))}
    </div>
  );
}

/** The notes of staged chips (a held message): each picture, video and voice note with one. */
export function stagedChipNotes(atts: readonly Attachment[], t: (k: string) => string): ChipNote[] {
  const count: Record<string, number> = {};
  return atts.flatMap((a) => {
    if (a.kind !== 'image' && a.kind !== 'video' && a.kind !== 'voice') return [];
    count[a.kind] = (count[a.kind] ?? 0) + 1;
    const said = a.kind === 'voice' && a.voice?.state === 'done' ? a.voice.words ?? '' : '';
    const text = [said, a.comment ?? ''].filter((x) => x.trim()).join(' · ');
    return text ? [{ id: a.id, label: `${noteKind(a.kind, t)} ${count[a.kind]}`, text }] : [];
  });
}

/** The word a note's line opens with. */
export function noteKind(kind: 'image' | 'video' | 'voice', t: (k: string) => string): string {
  return kind === 'image' ? t('chat.photo.chip') : kind === 'video' ? t('chat.chip.video') : t('chat.chip.voice');
}

/** The words a chip reads (decision 7, 8): its note's first words when it has one, else what it is:
 *  "Fotoğraf", a video's or voice note's length, a file's short name. */
export function rowChipLabel(a: Pick<Attachment, 'kind' | 'name' | 'comment' | 'ms' | 'voice'>, words: { photo: string; video: string; voice: string }): string {
  const note = (a.comment ?? '').replace(/\s+/g, ' ').trim();
  if (note && (a.kind === 'image' || a.kind === 'video' || a.kind === 'voice')) return clip(note, 18);
  if (a.kind === 'image') return words.photo;
  if (a.kind === 'video') return typeof a.ms === 'number' && a.ms > 0 ? clockOf(a.ms) : words.video;
  if (a.kind === 'voice') return a.voice && a.voice.ms > 0 ? clockOf(a.voice.ms) : words.voice;
  return clip(a.name.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || a.name, 16);
}

function clip(s: string, n: number): string {
  const g = Array.from(s);
  return g.length > n ? `${g.slice(0, n - 1).join('').trimEnd()}…` : s;
}

/** A staged attachment's chip state: on its way, refused, a voice note whose words are coming. */
export function rowChipState(a: Pick<Attachment, 'kind' | 'uploading' | 'failed' | 'voice'>): RowChip['state'] {
  if (a.kind === 'voice') {
    const s = a.voice?.state;
    return s === 'transcribing' ? 'transcribing' : s === 'done' ? 'ready' : 'failed';
  }
  return a.uploading ? 'uploading' : a.failed ? 'failed' : 'ready';
}

/** The staged attachments as row chips (the composer, a held message). */
export function stagedRowChips(
  atts: readonly Attachment[],
  t: (k: string) => string,
  act: { open?: (a: Attachment, el: HTMLElement | null) => void; remove?: (a: Attachment) => void } = {},
): RowChip[] {
  const words = { photo: t('chat.photo.chip'), video: t('chat.chip.video'), voice: t('chat.chip.voice') };
  return atts.map((a) => {
    // A chip that went wrong says so in its own words, not a length or "Fotoğraf".
    const vs = a.kind === 'voice' ? a.voice?.state : undefined;
    const label = vs === 'lost' ? t('chat.chip.voiceLost')
      : vs === 'failed' || vs === 'garbled' ? t('chat.chip.voiceFailed')
        : a.kind !== 'voice' && a.failed ? t('chat.photo.notAttached')
          : rowChipLabel(a, words);
    return {
      id: a.id,
      kind: a.kind as RowChip['kind'],
      label,
      img: a.kind === 'voice' ? undefined : a.url,
      icon: a.url ? undefined : a.kind === 'video' ? '🎞' : a.kind === 'image' ? '🖼' : chipIcon(a),
      title: a.comment?.trim() || (a.kind === 'voice' && a.voice?.words) || a.name,
      state: rowChipState(a),
      ...(act.open ? { onOpen: () => act.open?.(a, typeof document === 'undefined' ? null : document.querySelector<HTMLElement>(`[data-row-id="${a.id}"]`)) } : {}),
      ...(act.remove ? { onRemove: () => act.remove?.(a) } : {}),
    };
  });
}

export function ComposerChipRow({ chips, sent, testId }: { chips: readonly RowChip[]; sent?: boolean; testId?: string }) {
  const { t } = useI18n();
  if (!chips.length) return null;
  return (
    <div className={`chat-chip-row${sent ? ' is-sent' : ''}`} role="group" aria-label={t('chat.chip.row')} data-testid={testId ?? (sent ? 'chat-msg-chip-row' : 'chat-cmp-chip-row')}>
      {chips.map((c) => <RowChipView key={c.id} c={c} sent={sent} removeWord={t('chat.chip.remove')} />)}
    </div>
  );
}

function RowChipView({ c, sent, removeWord }: { c: RowChip; sent?: boolean; removeWord: string }) {
  const info = useMediaInfo(c.mediaSrc);
  const label = c.lengthLabel && info?.ms ? clockOf(info.ms) : c.label;
  const img = c.img ?? (c.kind === 'video' ? info?.poster : undefined);
  return (
    <span className="chat-chip-slot" data-row-id={c.id}>
      <PictureChip
        row={{
          kind: c.kind,
          label,
          ...(c.onRemove ? { onRemove: c.onRemove, removeLabel: removeWord.replace('{name}', label) } : {}),
        }}
        sent={sent}
        peek={sent && c.kind === 'image'}
        img={img}
        icon={img ? undefined : c.icon}
        lead=""
        rest=""
        refId={c.id}
        state={c.state === 'transcribing' ? 'uploading' : c.state}
        title={c.title}
        onOpen={c.onOpen}
      />
    </span>
  );
}
