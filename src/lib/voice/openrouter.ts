/**
 * The OpenRouter edge: the base URL, the model RESOLVER, and the rule that no upstream
 * response body ever leaves this module.
 *
 * ── WHAT OPENROUTER ACTUALLY SERVES, MEASURED AGAINST THE LIVE API (2026-09-07) ─────────
 * The plan this feature was built from said both OpenAI-compatible audio endpoints were
 * available. They ANSWER — `/audio/transcriptions` and `/audio/speech` both validate a
 * `model` field — but no model exists behind either: every id we asked for came back
 * "Model … does not exist", and the catalogue holds no transcription or TTS model at all.
 * The owner's first real push-to-talk is how we found out, exactly the failure mode AC3b was
 * written to prevent, one layer further down than it was looking.
 *
 * Audio on OpenRouter today is CHAT COMPLETIONS on an omni model:
 *   • IN  — a `input_audio` content part, base64, and the format enum is `wav` or `mp3`
 *           ONLY (m4a/mp4/webm are refused, which is why the browser now records WAV).
 *   • OUT — `stream: true` plus `modalities: ['text','audio']`; `mp3` is rejected while
 *           streaming, so it arrives as headerless `pcm16` at 24 kHz and gets its RIFF
 *           header back on this side (`wav.ts`).
 * Measured on the owner's key: a 3-second take transcribes in ~1.2s for $0.00007, and 4.75s
 * of speech generates in 1.7s — 0.36x realtime, so the queue stays ahead of playback.
 *
 * WHY MODEL IDS ARE RESOLVED AND NEVER HARDCODED (AC3b). Every audio model id this plan
 * quotes came from an announcement blog post, not from the models API, and several were
 * written with a version suffix wildcard (`openai/gpt-4o-mini-tts-*`). A hardcoded id that
 * gets renamed upstream fails as a 404 on the owner's FIRST push-to-talk — the worst possible
 * place to discover it, because it looks like "the microphone is broken". Resolving against
 * the live catalogue turns that into a configuration error that names what it looked for.
 *
 * WHY PREFIXES. The preference lists below are PREFIXES matched against live ids, so a
 * provider bumping `-2026-07` to `-2026-11` resolves without a code change, while a genuine
 * rename still surfaces loudly.
 *
 * WHY NOTHING FROM UPSTREAM IS FORWARDED (AC13). An error body is logged here, once, with
 * the key redacted, and the caller receives one of OUR codes. The reason is concrete: this
 * server writes transcripts that a team sync can push to somebody else's brain, so an echoed
 * request body is a key with a distribution channel.
 */

import { voiceApiKey } from './config.js';

export const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

/** Sent on every call so usage is attributable in the owner's OpenRouter dashboard. */
export const OPENROUTER_HEADERS = {
  'HTTP-Referer': 'https://dreamcontext.dev',
  'X-Title': 'dreamcontext',
} as const;

/**
 * Remove the API key from any text about to be logged.
 *
 * Belt and braces: an upstream error body has no business containing our key, and the one
 * time that assumption is wrong is the time it lands in a log file. Also strips anything
 * shaped like an OpenRouter key, so a key OTHER than the configured one (an old one in a
 * quoted request echo) is caught too.
 */
export function redactKey(text: string, key?: string | null): string {
  let out = text;
  if (key) out = out.split(key).join('[redacted]');
  return out.replace(/sk-or-[A-Za-z0-9._-]{8,}/g, '[redacted]');
}

/**
 * Log an upstream failure server-side, redacted and truncated, and return nothing. The
 * CALLER decides which of our generic codes the client sees; this function deliberately
 * cannot hand it an upstream string to pass on.
 */
export function logUpstream(scope: string, status: number, body: string, key?: string | null): void {
  const safe = redactKey(body, key).slice(0, 500);
  console.error(`[voice:${scope}] upstream ${status}: ${safe}`);
}

// ─── Model resolution ─────────────────────────────────────────────────────────

/**
 * ── THE AUDIO ENDPOINTS HAVE THEIR OWN NAMESPACE, AND `/models` DOES NOT LIST IT ─────────
 *
 * This cost a wrong conclusion, so it is written down rather than left to be rediscovered.
 * `GET /models` returns CHAT models. The ids that `/audio/transcriptions` and `/audio/speech`
 * accept are NOT in it — `openai/whisper-large-v3-turbo` transcribes perfectly well while
 * being absent from the catalogue, and `google/gemini-3.1-flash-tts-preview` speaks while
 * being absent from it too. Resolving an audio model against `/models` therefore reports
 * "no model matched" for models that exist, which is exactly the error the owner saw.
 *
 * So the audio ids below are NOT resolved. They are tried in order against the endpoint
 * itself, which is the only thing that actually knows.
 */
export const AUDIO_MODELS = {
  /**
   * Speech, also measured head to head, with the output fed BACK through whisper to score
   * how faithfully each read the line:
   *
   *   gpt-audio-mini            1.4-1.8s for ~4.5s of audio (0.31-0.55x realtime)  fidelity 0.86-1.00
   *   gemini-3.1-flash-tts      3.4-4.3s for ~4.5s of audio (0.75-1.37x realtime)  fidelity 0.80-1.00
   *
   * The chat model is 2.4x faster at equal fidelity, so it stays first. Gemini is a REAL TTS
   * and cannot "answer the line instead of reading it", which is why it is second rather than
   * absent: it is what the verbatim guard falls back to instead of dropping a chunk.
   */
  speech: ['openai/gpt-audio-mini', 'openai/gpt-audio'],
  speechFallback: ['google/gemini-3.1-flash-tts-preview'],
  /**
   * The DEFAULT chain since 2026-12-12 (owner: "the cheapest, fastest, okay quality; it only has
   * to be understandable Turkish and multilingual"): real TTS models on `/audio/speech`, tried in
   * order BEFORE the chat model above, which stays as the last resort (it shuts 2027-01-20).
   *
   *   fish-audio/s3-pro:free         0 $/min   ~0.8-1.0 s for a 51-char line   one voice, language auto
   *   microsoft/mai-voice-2.1-flash  0.010 $/min  ~0.8-1.5 s                    most faithful
   *
   * The free model has no SLA (a 429 or a 404 the day it is withdrawn), so any failure on it
   * hands the SAME chunk to MAI, then to the chat chain: speech never goes silent over it.
   */
  direct: ['fish-audio/s3-pro:free', 'microsoft/mai-voice-2.1-flash'],
} as const;

/**
 * ── EVERY DIRECT MODEL SPEAKS WITH A PINNED MALE VOICE ───────────────────────────────────
 * The one voice each direct model reads every language with. A model missing here is sent no
 * `voice`, and for Fish that is NOT "its default voice": Fish picks a random speaker per call.
 * Measured 2026-12-12, the same Turkish line four times without a voice: median pitch 176, 218,
 * 151 and 189 Hz, male and female by turn, which is how a 7-paragraph Telegram summary (five
 * chunks, five calls) came out half male, half female.
 *
 * Fish's `voice` is a Fish voice-model id (its `reference_id`; a name is refused "Reference not
 * found"). `67890dc7…` is the public Turkish male "TURKCE5": 109-112 Hz on three runs of the
 * same line, read verbatim by whisper, and it reads English in the same voice (92 Hz). MAI's
 * Grant is male (129 Hz). The owner changes either in `voice.json` `ttsVoices`
 * (`{ "<model id>": "<voice id>" }`), see {@link directVoice}.
 */
export const FISH_MALE_VOICE = '67890dc7af8b4d3a98e628bd5bd8a0e3';
export const DIRECT_VOICES: Record<string, string> = {
  'fish-audio/s3-pro:free': FISH_MALE_VOICE,
  'fish-audio/s3-pro': FISH_MALE_VOICE,
  'microsoft/mai-voice-2.1-flash': 'tr-TR-Grant:MAI-Voice-2.1-Flash',
};

/** The voice a direct model is sent: the owner's `ttsVoices` pick, else the pinned default. */
export function directVoice(model: string, overrides?: Readonly<Record<string, string>>): string | undefined {
  return overrides?.[model] || DIRECT_VOICES[model];
}

/**
 * ── THE SAMPLE RATE IS THE MODEL'S, NOT OURS ─────────────────────────────────────────────
 * `pcm` from `/audio/speech` is headerless, and the rate differs by model: Fish returns
 * 44.1 kHz, MAI and Gemini 24 kHz (measured 2026-12-12; the provider says so in
 * `Content-Type: audio/pcm;rate=44100;channels=1`). Everything after this edge (tail trim,
 * loudness, the WAV wrapper, a Telegram summary joining chunks from different models, the Opus
 * encoder) assumes 24 kHz, so 44.1 kHz played as 24 kHz came out 1.8x slow and an octave low.
 * The rate is read from that header; this table is only for a provider that omits it.
 */
export const DIRECT_PCM_RATES: Record<string, number> = {
  'fish-audio/s3-pro:free': 44_100,
  'fish-audio/s3-pro': 44_100,
};

/** `audio/pcm;rate=44100;channels=1` → 44100, or null when the header does not say. */
export function pcmRateFromContentType(contentType: string | null | undefined): number | null {
  const m = /(?:^|;)\s*rate=(\d{4,6})\b/i.exec(contentType ?? '');
  const rate = m ? Number(m[1]) : NaN;
  return rate >= 8000 && rate <= 192_000 ? rate : null;
}

/** The rate to read a direct model's pcm at: its header, else the table, else 24 kHz. */
export function directPcmRate(model: string, contentType: string | null | undefined): number {
  return pcmRateFromContentType(contentType) ?? DIRECT_PCM_RATES[model] ?? 24_000;
}

/** A real-TTS model id (`fish-audio/s3-pro:free`), as `voice.json` `ttsModel` may name one. */
const MODEL_ID_RE = /^[a-z0-9][\w.-]*\/[\w.:-]+$/i;

/**
 * Which chain speaks, from `voice.json` `ttsModel`:
 *   absent / `auto`               the direct chain, then the chat chain (default)
 *   `legacy` / `openai/gpt-audio*` the chat chain only (today's path before 2026-12-12)
 *   any other model id            that model first, then the rest of the direct chain, then chat
 */
export function directChain(ttsModel: string | undefined): string[] {
  const pick = (ttsModel ?? '').trim();
  if (!pick || pick === 'auto') return [...AUDIO_MODELS.direct];
  if (pick === 'legacy' || pick.startsWith('openai/gpt-audio')) return [];
  if (pick.length > 100 || !MODEL_ID_RE.test(pick)) return [...AUDIO_MODELS.direct];
  return [pick, ...AUDIO_MODELS.direct.filter((m) => m !== pick)];
}

/** Whether `ttsModel` is a value `directChain` understands (the config route refuses the rest). */
export function isTtsModelSetting(value: string): boolean {
  const v = value.trim();
  return v === 'auto' || v === 'legacy' || (v.length <= 100 && MODEL_ID_RE.test(v));
}

/**
 * The picked voice, translated for the FALLBACK model — which does not share the chat
 * model's voice list and would 400 on `onyx`.
 *
 * WHY THIS EXISTS AT ALL. The rescue path used to send a hardcoded `Charon` whatever the
 * owner had chosen, so a chunk the chat model refused to read came back in a different
 * voice from the sentence before it — the one place in the feature where the Voice setting
 * was silently ignored.
 *
 * MATCHED BY MEASUREMENT, not by the provider's adjectives. Median fundamental frequency of
 * the same Turkish line through each voice, 2026-09-11:
 *
 *   chat model   onyx 103   ash 114   echo 138   fable 155   alloy 157   shimmer 157   nova 192
 *   fallback     Charon 122   Schedar 152   Puck 163   Orus 176   Leda 186   Iapetus 189   Achernar 202
 *
 * Each voice below is its nearest neighbour in that table. Pitch is not timbre and this is
 * not a clone — it is the difference between "the rescued sentence is in a nearby register"
 * and "the rescued sentence is a different person". Every id was verified live against the
 * endpoint; an unknown key falls back to `Charon`, which is also what a failed request
 * retries with.
 */
export const FALLBACK_VOICES: Record<string, string> = {
  onyx: 'Charon',
  ash: 'Charon',
  echo: 'Schedar',
  fable: 'Schedar',
  alloy: 'Schedar',
  shimmer: 'Schedar',
  nova: 'Iapetus',
};

/** The fallback model's known-good voice, and the retry when a mapped one is refused. */
export const FALLBACK_VOICE_DEFAULT = 'Charon';

/** Translate a chat-model voice into one the fallback model accepts. */
export function fallbackVoice(voice: string | undefined): string {
  return FALLBACK_VOICES[(voice ?? '').toLowerCase()] ?? FALLBACK_VOICE_DEFAULT;
}

/** The catalogues we resolve against, in preference order. First live match wins. */
export const MODEL_PREFERENCES = {
  speech: ['openai/gpt-audio-mini'],
} as const;

export type ModelKind = keyof typeof MODEL_PREFERENCES;

/** Resolution either names a live model id, or says precisely what is missing. */
export type ModelResolution =
  | { ok: true; id: string }
  | { ok: false; reason: 'no_key' | 'unreachable' | 'no_match'; detail: string; status?: number };

interface CacheEntry { at: number; value: ModelResolution }

const CACHE_TTL_MS = 10 * 60 * 1000;      // a successful resolution is stable for 10 minutes
const CACHE_TTL_FAIL_MS = 30 * 1000;      // a failure is re-tried soon — the key may just be new
const cache = new Map<ModelKind, CacheEntry>();

/** Drop the memo. Exported for tests and for the Settings card, which changes the key. */
export function clearModelCache(): void { cache.clear(); }

/** Injectable fetch, so the resolver is testable without the network. */
export type FetchLike = typeof globalThis.fetch;

/**
 * Resolve `kind` to a live OpenRouter model id.
 *
 * The result is memoised — a resolution per push-to-talk would add a network round trip to
 * every take, which is exactly the latency this feature cannot afford.
 */
export async function resolveModel(
  kind: ModelKind,
  opts: { key?: string | null; fetchImpl?: FetchLike; home?: string; now?: number } = {},
): Promise<ModelResolution> {
  const now = opts.now ?? Date.now();
  const hit = cache.get(kind);
  if (hit) {
    const ttl = hit.value.ok ? CACHE_TTL_MS : CACHE_TTL_FAIL_MS;
    if (now - hit.at < ttl) return hit.value;
  }

  const key = opts.key !== undefined ? opts.key : voiceApiKey(opts.home);
  const remember = (value: ModelResolution): ModelResolution => {
    cache.set(kind, { at: now, value });
    return value;
  };

  if (!key) {
    return remember({ ok: false, reason: 'no_key', detail: 'No OpenRouter key is configured.' });
  }

  const doFetch = opts.fetchImpl ?? globalThis.fetch;
  let ids: string[];
  try {
    const res = await doFetch(`${OPENROUTER_BASE}/models`, {
      headers: { Authorization: `Bearer ${key}`, ...OPENROUTER_HEADERS },
    });
    if (!res.ok) {
      logUpstream('models', res.status, await res.text().catch(() => ''), key);
      return remember({
        ok: false,
        reason: 'unreachable',
        detail: 'The OpenRouter model catalogue could not be read.',
        status: res.status,
      });
    }
    const body = (await res.json()) as { data?: Array<{ id?: unknown }> };
    ids = Array.isArray(body?.data)
      ? body.data.map((m) => m?.id).filter((id): id is string => typeof id === 'string')
      : [];
  } catch (err) {
    console.error(`[voice:models] ${kind} catalogue fetch failed`, err);
    return remember({
      ok: false,
      reason: 'unreachable',
      detail: 'The OpenRouter model catalogue could not be reached.',
    });
  }

  const prefs = MODEL_PREFERENCES[kind];
  for (const prefix of prefs) {
    // Exact id first, so a bare `openai/gpt-4o-mini` is not beaten by a longer variant that
    // merely starts with the same string.
    const exact = ids.find((id) => id === prefix);
    if (exact) return remember({ ok: true, id: exact });
    const suffixed = ids.find((id) => id.startsWith(`${prefix}-`) || id.startsWith(`${prefix}:`));
    if (suffixed) return remember({ ok: true, id: suffixed });
  }

  // A rename. This is the case AC3b exists for: it must read as a configuration problem
  // naming what was looked for, never as a silent failure on the first press.
  return remember({
    ok: false,
    reason: 'no_match',
    detail: `No OpenRouter ${kind} model matched any known id (${prefs.join(', ')}). The model may have been renamed.`,
  });
}

// ─── Cloud dictation ────────────────────────────────────────────────────────────────────

/**
 * Dictation through OpenRouter's speech-to-text endpoint, for an owner who picks the cloud
 * engine (2026-10-27: a low-memory Mac should not have to run a model at all).
 *
 * `POST /audio/transcriptions` with a JSON body — `model`, `input_audio: { data, format }` with
 * RAW base64 (not a data URI), an optional ISO-639-1 `language` — answering `{ text, usage }`.
 * Verified against https://openrouter.ai/docs/guides/overview/multimodal/stt on 2026-10-27.
 * The ids are tried in order, because the transcription namespace is not in `/models` (see
 * `AUDIO_MODELS` above): the turbo whisper was measured working here on 2026-09-07, and the two
 * after it are the ones the docs name.
 */
export const TRANSCRIPTION_MODELS = [
  'openai/whisper-large-v3-turbo',
  'openai/whisper-large-v3',
  'openai/whisper-1',
] as const;

/** One cloud take's budget. The provider's own upstream limit is about a minute. */
const CLOUD_STT_TIMEOUT_MS = 45_000;

export type CloudTranscription =
  | { ok: true; text: string; model: string; ms: number }
  /** `auth`: the key was refused (bad, revoked, out of credit) — permanent until it changes.
   *  `rejected`: the provider refused THIS take (too long, unreadable) — retrying it is futile.
   *  `failed`: nothing answered usefully — worth another try. */
  | { ok: false; reason: 'no_key' | 'auth' | 'rejected' | 'failed' };

export async function transcribeCloud(
  wav: Buffer,
  opts: { key?: string | null; language?: string; fetchImpl?: FetchLike; home?: string } = {},
): Promise<CloudTranscription> {
  const key = opts.key !== undefined ? opts.key : voiceApiKey(opts.home);
  if (!key) return { ok: false, reason: 'no_key' };
  const doFetch = opts.fetchImpl ?? globalThis.fetch;
  const language = (opts.language ?? '').trim();
  const started = Date.now();
  for (const model of TRANSCRIPTION_MODELS) {
    const body: Record<string, unknown> = {
      model,
      input_audio: { data: wav.toString('base64'), format: 'wav' },
    };
    // Only a real ISO code is sent: absent means the provider detects the language itself.
    if (/^[a-z]{2}$/.test(language)) body.language = language;
    try {
      const res = await doFetch(`${OPENROUTER_BASE}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...OPENROUTER_HEADERS },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(CLOUD_STT_TIMEOUT_MS),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        logUpstream('stt', res.status, text, key);
        // A key or billing problem is the same for every model: do not spend two more requests.
        if (res.status === 401 || res.status === 402 || res.status === 403) return { ok: false, reason: 'auth' };
        // An unknown model id is the one 4xx the NEXT id can fix; any other 4xx is about the take.
        if (res.status === 404 || (res.status === 400 && /model\b[^.]{0,60}\b(not found|does not exist|unknown|invalid|not supported)|(unknown|invalid|unsupported) model/i.test(text))) continue;
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) return { ok: false, reason: 'rejected' };
        continue;
      }
      const json = (await res.json()) as { text?: unknown };
      const text = typeof json?.text === 'string' ? json.text.trim() : '';
      return { ok: true, text, model, ms: Date.now() - started };
    } catch (err) {
      console.error('[voice:stt] cloud request failed', err instanceof Error ? err.message : 'error');
    }
  }
  return { ok: false, reason: 'failed' };
}
