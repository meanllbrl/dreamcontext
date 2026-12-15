import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { PhoneVoiceBubble } from '../../phone/PhoneVoiceBubble';
import type { InlineAudioSlot } from './chatEntities';

/**
 * An audio file an agent put in its answer (`[title](path.mp3)`): the SAME player as a voice
 * message (PhoneVoiceBubble: play, waveform, length, speed), on the answer's side, the link's
 * text as its caption. The length comes from the file's metadata once it loads; until then the
 * play button waits. One player in the app, never a second copy of it.
 */
export function AgentAudio({ url, title }: { url: string; title: string }) {
  const [ms, setMs] = useState<number | null>(null);
  useEffect(() => {
    setMs(null);
    const a = new Audio();
    a.preload = 'metadata';
    const done = () => setMs(Number.isFinite(a.duration) && a.duration > 0 ? Math.round(a.duration * 1000) : 0);
    const failed = () => setMs(0);
    a.addEventListener('loadedmetadata', done);
    a.addEventListener('error', failed);
    a.src = url;
    return () => {
      a.removeEventListener('loadedmetadata', done);
      a.removeEventListener('error', failed);
      a.removeAttribute('src');
    };
  }, [url]);
  return <PhoneVoiceBubble from="agent" ts={0} take={{ ref: url, ms: ms ?? 0, url }} text={title} busy={ms === null} />;
}

/** Mounts the players for what `useInlineMedia` returned, inside the caller's own React tree. */
export function InlineAudioPortals({ slots }: { slots: InlineAudioSlot[] }) {
  return <>{slots.map((s, i) => createPortal(<AgentAudio url={s.url} title={s.title} />, s.host, `${i}:${s.url}`))}</>;
}
