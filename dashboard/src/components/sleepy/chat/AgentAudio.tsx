import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { audioLength } from '../../../lib/voice/audioLength';
import { PhoneVoiceBubble } from '../../phone/PhoneVoiceBubble';
import type { InlineAudioSlot } from './chatEntities';

/**
 * An audio file an agent put in its answer (`[title](path.mp3)`): the SAME player as a voice
 * message (PhoneVoiceBubble: play, waveform, length, speed), on the answer's side, the link's
 * text as its caption. The length comes from the file's metadata; the play button never waits for
 * it. One player in the app, never a second copy of it.
 */
export function AgentAudio({ url, title }: { url: string; title: string }) {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    let live = true;
    setMs(0);
    void audioLength(url).then((n) => { if (live) setMs(n ?? 0); });
    return () => { live = false; };
  }, [url]);
  return <PhoneVoiceBubble from="agent" ts={0} take={{ ref: url, ms, url }} text={title} />;
}

/** Mounts the players for what `useInlineMedia` returned, inside the caller's own React tree. */
export function InlineAudioPortals({ slots }: { slots: InlineAudioSlot[] }) {
  return <>{slots.map((s, i) => createPortal(<AgentAudio url={s.url} title={s.title} />, s.host, `${i}:${s.url}`))}</>;
}
