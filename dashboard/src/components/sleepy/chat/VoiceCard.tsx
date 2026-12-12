import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { phoneAllows } from '../../../lib/phoneSurface';
import { PhoneVoiceBubble, type BubbleTake } from '../../phone/PhoneVoiceBubble';
import './VoiceCard.css';

/** Characters of text shown before the fold. */
const FOLD_CHARS = 280;

/** Why a voice could not be made, as the server says it (`routes/voice-summary.ts`). */
export type VoiceFail = 'no_key' | 'too_long' | 'nothing_speakable' | 'failed' | 'offline';

/** While the Mac cannot be reached, a card asks again this often (the link coming back makes it). */
const OFFLINE_RETRY_MS = 15_000;

type State =
  | { kind: 'looking' }
  | { kind: 'making' }
  | { kind: 'ready'; take: BubbleTake }
  | { kind: 'failed'; why: VoiceFail };

const SUMMARY = '/api/agent/voice/summary';

/** One voice per text in this page: a card redrawn (scroll, stream, StrictMode) asks once. */
const known = new Map<string, Promise<State>>();

function reasonOf(code: unknown): VoiceFail {
  return code === 'no_key' || code === 'too_long' || code === 'nothing_speakable' ? code : 'failed';
}

/** The stored voice of `text` (`make: false`), or it made now. Never throws. */
async function voiceFor(text: string, make: boolean): Promise<State | null> {
  try {
    const res = await fetch(SUMMARY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, make }) });
    const body = await res.json().catch(() => ({})) as { id?: string; ms?: number; error?: string; code?: string };
    if (res.ok && typeof body.id === 'string' && /^[0-9a-f]{32}$/.test(body.id)) {
      return { kind: 'ready', take: { ref: body.id, ms: typeof body.ms === 'number' ? body.ms : 0, url: `${SUMMARY}/${body.id}/audio` } };
    }
    if (!make && res.ok) return null;
    // No code of ours: the answer came from the tunnel, not the Mac (owner report 2026-12-13: a
    // dropped phone link read as "network or credit" while the Mac had made the voice).
    if (body.code === undefined && body.error === undefined) return { kind: 'failed', why: 'offline' };
    return { kind: 'failed', why: reasonOf(body.code ?? body.error) };
  } catch {
    return { kind: 'failed', why: 'offline' };
  }
}

function resolve(text: string): Promise<State> {
  let p = known.get(text);
  if (!p) {
    p = (async () => (await voiceFor(text, false)) ?? (await voiceFor(text, true)) ?? { kind: 'failed', why: 'failed' } as State)();
    known.set(text, p);
    // A failure is asked again on the next try (a retry tap, the next open).
    void p.then((s) => { if (s.kind === 'failed') known.delete(text); });
  }
  return p;
}

/**
 * A `dream-voice <title>` block, drawn as a voice message (owner 2026-12-12: "Sesli mesaj bana
 * sesli mesaj olarak gelmiyor"): the SAME bubble as the owner's own voice message (play, wave,
 * length), its title and words under it, folded. The voice is made by the Mac's read-aloud model
 * once, when the card first comes into view, and stored; every later open plays the stored file.
 * When it cannot be made the card stays text and says in one line why.
 */
export function VoiceCard({ title, text }: { title: string; text: string }) {
  const { t } = useI18n();
  const canSpeak = phoneAllows('POST', SUMMARY);
  const [state, setState] = useState<State>({ kind: 'looking' });
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);

  // Made only once the card is on screen: a long history does not speak every old card at once.
  useEffect(() => {
    if (!canSpeak || seen) return undefined;
    const el = root.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setSeen(true); return undefined; }
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setSeen(true); });
    io.observe(el);
    return () => io.disconnect();
  }, [canSpeak, seen]);

  const run = useCallback(() => {
    let live = true;
    setState((s) => (s.kind === 'ready' ? s : { kind: 'making' }));
    void resolve(text).then((s) => { if (live) setState(s); });
    return () => { live = false; };
  }, [text]);

  useEffect(() => (canSpeak && seen ? run() : undefined), [canSpeak, seen, run]);

  // The Mac out of reach: asked again on its own, so the voice arrives once the link is back.
  const offline = state.kind === 'failed' && state.why === 'offline';
  useEffect(() => {
    if (!offline) return undefined;
    // Its answer is left to land: `run` moves the card to "making", which ends this effect.
    const again = (): void => { run(); };
    const timer = window.setInterval(again, OFFLINE_RETRY_MS);
    window.addEventListener('online', again);
    return () => { window.clearInterval(timer); window.removeEventListener('online', again); };
  }, [offline, run]);

  const long = text.length > FOLD_CHARS;
  const shown = open || !long ? text : `${text.slice(0, FOLD_CHARS).replace(/\s+\S*$/, '')}…`;
  const words = (
    <div className="chat-voice-words">
      {title && <span className="chat-voice-title">{title}</span>}
      <p className="chat-voice-text">{shown}</p>
      {long && (
        <button type="button" className="chat-voice-more" data-haptic="selection" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? t('voicecard.less') : t('voicecard.more')}
        </button>
      )}
    </div>
  );

  if (state.kind === 'failed' || !canSpeak) {
    const why = state.kind === 'failed' ? state.why : 'failed';
    return (
      <div className="chat-voice" data-phase="failed" data-testid="chat-voice-card" ref={root}>
        <div className="chat-voice-main">
          <div className="chat-voice-head"><span className="chat-voice-kind">{t('voicecard.label')}</span></div>
          {words}
          <span className="chat-voice-note" role="status" data-failed="true" data-testid="chat-voice-why">
            {t(`voicecard.why.${why}`)}
            {canSpeak && why !== 'nothing_speakable' && why !== 'too_long' && (
              <button type="button" className="chat-voice-retry" data-haptic="light" onClick={() => { run(); }}>{t('voicecard.retry')}</button>
            )}
          </span>
        </div>
      </div>
    );
  }

  // The wave is drawn from the text, so it stays the same from "being made" to "ready".
  const seed = `${title}|${text.slice(0, 64)}`;
  const take: BubbleTake = state.kind === 'ready' ? { ...state.take, ref: seed } : { ref: seed, ms: 0 };
  return (
    <div className="chat-voice-msg" data-phase={state.kind} data-testid="chat-voice-card" ref={root}>
      <PhoneVoiceBubble take={take} ts={0} from="agent" busy={state.kind !== 'ready'}>
        {words}
      </PhoneVoiceBubble>
    </div>
  );
}
