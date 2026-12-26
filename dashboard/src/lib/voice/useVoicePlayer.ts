import { useEffect, useRef, useState, type RefObject } from 'react';
import { playReply, seekReply, setReplySpeed, stopReply, toggleReply, type ReplyState, type ReplyToken } from './replyPlayer';
import { readPlace } from './playPlaces';
import { isMacPhoneSurface } from '../phoneSurface';

/**
 * One voice message's player: what its card draws (state, place, length) and does (play, move,
 * speed). The sound itself is the shared element's (`replyPlayer`); this only follows it.
 */
export interface VoicePlayer {
  state: ReplyState;
  /** Seconds. `dur` is 0 until somebody knows it. */
  sec: number;
  dur: number;
  toggle: () => void;
  seek: (sec: number) => void;
  setSpeed: (speed: number) => void;
}

/** A file up to this size is fetched whole while its card is on screen, so the tap plays it with
 *  no request at all. On the phone the bytes come over the tunnel: only a short one. */
const READY_MAX_MAC = 4_000_000;
const READY_MAX_PHONE = 1_000_000;

/** The file itself in memory while its card is near the screen, or null: too big, not a file on
 *  the Mac, not here yet. Dropped with the card, so a file written again is read again. */
function useReadyAudio(url: string, host?: RefObject<Element | null>): string | null {
  const [ready, setReady] = useState<{ url: string; local: string } | null>(null);
  useEffect(() => {
    const el = host?.current;
    if (!el || !url || url.startsWith('blob:') || typeof IntersectionObserver === 'undefined') return undefined;
    const max = isMacPhoneSurface() ? READY_MAX_PHONE : READY_MAX_MAC;
    const stop = new AbortController();
    let local = '';
    const fetchIt = async () => {
      try {
        const res = await fetch(url, { signal: stop.signal });
        const size = Number(res.headers.get('content-length'));
        if (!res.ok || !(size > 0) || size > max) { stop.abort(); return; }
        const blob = await res.blob();
        if (stop.signal.aborted) return;
        local = URL.createObjectURL(blob);
        setReady({ url, local });
      } catch { /* the tap plays it from the Mac */ }
    };
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      void fetchIt();
    });
    seen.observe(el);
    return () => {
      seen.disconnect();
      stop.abort();
      setReady(null);
      if (local) URL.revokeObjectURL(local);
    };
  }, [url, host]);
  return ready && ready.url === url ? ready.local : null;
}

/** `host`: the card, to fetch a short file while it is on screen; without it the tap loads it. */
export function useVoicePlayer(o: { url: string; id: string; ms: number; speed: number; host?: RefObject<Element | null>; autoPlaySince?: number }): VoicePlayer {
  const { url, id, ms, speed, autoPlaySince } = o;
  const [state, setState] = useState<ReplyState>('idle');
  const [place, setPlace] = useState(() => readPlace(id) ?? { sec: 0, dur: 0 });
  const token = useRef<ReplyToken | null>(null);
  const ready = useReadyAudio(url, o.host);
  // The file's own length once it played; before that what the message says.
  const dur = place.dur || ms / 1000;
  const audio = { url: ready ?? url, key: id, ms };

  const start = (since?: number) => {
    token.current = playReply(audio, { onState: setState, onTime: (sec, d) => setPlace({ sec, dur: d }) }, since === undefined ? { speed } : { speed, since });
  };
  useEffect(() => () => { stopReply(token.current); }, []);
  // Another message drawn by the same card: its own place, and the old one's sound is over.
  const shown = useRef(id);
  useEffect(() => {
    if (shown.current === id) return;
    shown.current = id;
    stopReply(token.current);
    setPlace(readPlace(id) ?? { sec: 0, dur: 0 });
  }, [id]);
  const autoDone = useRef(false);
  useEffect(() => {
    if (autoPlaySince === undefined || !url || autoDone.current) return;
    autoDone.current = true;
    start(autoPlaySince);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlaySince, url]);

  return {
    state,
    sec: Math.min(place.sec, dur || place.sec),
    dur,
    toggle: () => { if (url && !toggleReply(token.current)) start(); },
    seek: (sec) => { setPlace({ sec, dur }); seekReply(token.current, audio, sec, dur); },
    setSpeed: (n) => setReplySpeed(token.current, n),
  };
}
