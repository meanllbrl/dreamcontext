import { useEffect, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { clockOf } from '../../../lib/voice/liveTake';
import { readSpeed } from '../../../lib/voice/playbackSpeed';
import { useVoicePlayer } from '../../../lib/voice/useVoicePlayer';
import { drawVideoFrame, type VideoFrame } from '../../../lib/videoFrame';
import { GLYPH_IMAGE } from './composerRefs';
import { PictureChip } from './ComposerRefLayer';

/**
 * A video or a voice note in a sent message, where he put it in his words (owner 2026-12-12
 * z6ksi9: every attachment is inline): the composer's own chip, a video's first frame with a play
 * mark and its length, a voice note's play disc and its length. Both are read once from the file.
 */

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

/** A sent video (`src`: its file) or voice note (`src`: its take's audio, none when the Mac kept
 *  no recording): its chip, its length read from the file. */
export function SentMediaChip({ media, src, title, onOpen }: {
  media: 'video' | 'voice';
  src?: string;
  title?: string;
  /** A video: open it. A voice note plays here. */
  onOpen?: () => void;
}) {
  const { t } = useI18n();
  const info = useMediaInfo(src);
  // The app's one player (`useVoicePlayer`): a tap plays it from where he left it, a second pauses.
  const player = useVoicePlayer({ url: media === 'voice' ? src ?? '' : '', id: src ?? '', ms: info?.ms ?? 0, speed: readSpeed() });
  const length = info?.ms ? clockOf(info.ms) : t(media === 'video' ? 'chat.chip.video' : 'chat.chip.voice');
  const label = player.state === 'failed' ? `${t('phone.chat.playFailed')} ${t('phone.chat.playRetry')}`
    : player.state === 'loading' ? t('phone.chat.loading')
    : media === 'voice' && player.sec > 0 ? `${clockOf(player.sec * 1000)} / ${length}` : length;
  return (
    <PictureChip
      sent
      media={media}
      img={media === 'video' ? info?.poster : undefined}
      icon={media === 'video' && !info?.poster ? '🎞' : undefined}
      lead={GLYPH_IMAGE}
      rest={` ${label}`}
      title={title ?? label}
      testId={media === 'video' ? 'chat-msg-video' : 'chat-msg-voice'}
      state={player.state === 'loading' ? 'uploading' : player.state === 'failed' ? 'failed' : undefined}
      playing={player.state === 'playing'}
      onOpen={media === 'voice' ? (src ? player.toggle : undefined) : onOpen}
    />
  );
}
