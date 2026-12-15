import { useEffect, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { clockOf } from '../../../lib/voice/liveTake';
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
  const label = info?.ms ? clockOf(info.ms) : t(media === 'video' ? 'chat.chip.video' : 'chat.chip.voice');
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
      onOpen={media === 'voice' ? (src ? () => { toggleSentVoice(src); } : undefined) : onOpen}
    />
  );
}
