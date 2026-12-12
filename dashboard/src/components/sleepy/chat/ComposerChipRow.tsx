import { useI18n } from '../../../context/I18nContext';
import { clockOf } from '../../../lib/voice/liveTake';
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
    const label = rowChipLabel(a, words);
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
      {chips.map((c) => (
        <span key={c.id} className="chat-chip-slot" data-row-id={c.id}>
          <PictureChip
            row={{
              kind: c.kind,
              label: c.label,
              ...(c.onRemove ? { onRemove: c.onRemove, removeLabel: t('chat.chip.remove').replace('{name}', c.label) } : {}),
            }}
            sent={sent}
            peek={sent && c.kind === 'image'}
            img={c.img}
            icon={c.icon}
            lead=""
            rest=""
            refId={c.id}
            state={c.state === 'transcribing' ? 'uploading' : c.state}
            title={c.title}
            onOpen={c.onOpen}
          />
        </span>
      ))}
    </div>
  );
}
