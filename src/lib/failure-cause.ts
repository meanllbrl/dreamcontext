/**
 * WHY A CALL TO AN OUTSIDE SERVICE FAILED, in words an agent can act on.
 *
 * WHY THIS EXISTS (owner, 2026-12-18): a Super could not make a spoken summary and could only
 * tell him "the speech service did not answer, the command says nothing more, I cannot see
 * why". Every failure (a refused key, no credit, a rate limit, a vanished model, a timeout, no
 * network) had been folded into one line, so the agent could neither decide to retry nor tell
 * the owner what to fix. A failure now keeps WHICH step failed, the provider's HTTP status and
 * a short, redacted piece of its own message, and the next step that fits it.
 *
 * Never carries a secret: the provider's text is redacted (the caller's key, anything shaped like
 * an API key or a bearer token) and capped before it is kept.
 */
import { redactSecrets } from './telegram/format.js';

/** The step that failed. `busy`: this Mac's own limiter had no free slot; `convert`: local ffmpeg. */
export type FailStep = 'key' | 'credits' | 'rate_limit' | 'model' | 'provider' | 'network' | 'timeout' | 'busy' | 'convert';

export interface FailCause {
  step: FailStep;
  /** The provider's HTTP status, when it answered. */
  status?: number;
  /** A short, redacted piece of the provider's (or the system's) own message. */
  detail?: string;
  /** What was being called (a model id, a service name). */
  what?: string;
}

const DETAIL_MAX = 160;

/** A provider's text cut to its message: `{ error: { message } }` / `{ message }` JSON, else the text. */
function providerMessage(body: string): string {
  const raw = body.trim();
  if (!raw) return '';
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    const e = j.error;
    const m = (e && typeof e === 'object' ? (e as Record<string, unknown>).message : typeof e === 'string' ? e : undefined) ?? j.message;
    if (typeof m === 'string' && m.trim()) return m;
  } catch { /* not JSON */ }
  // An HTML error page says nothing useful past its title.
  const title = /<title>([^<]{1,120})<\/title>/i.exec(raw)?.[1];
  return title ?? raw;
}

/** Redacted, one line, capped. Exported for tests. */
export function cleanDetail(text: string, secret?: string | null): string {
  let out = text;
  if (secret) out = out.split(secret).join('[redacted]');
  out = redactSecrets(out)
    .replace(/sk-[A-Za-z0-9._-]{8,}/g, '[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return out.length > DETAIL_MAX ? `${out.slice(0, DETAIL_MAX - 1)}…` : out;
}

/** The step an HTTP answer points at. */
export function stepOfStatus(status: number): FailStep {
  if (status === 401 || status === 403) return 'key';
  if (status === 402) return 'credits';
  if (status === 429) return 'rate_limit';
  if (status === 404 || status === 410) return 'model';
  if (status === 408 || status === 504) return 'timeout';
  return 'provider';
}

/** A provider that answered with an error status. */
export function causeFromHttp(status: number, body: string, o: { secret?: string | null; what?: string } = {}): FailCause {
  const detail = cleanDetail(providerMessage(body), o.secret);
  return { step: stepOfStatus(status), status, ...(detail ? { detail } : {}), ...(o.what ? { what: o.what } : {}) };
}

/** A call that threw: a timeout, a dropped or refused connection, anything else. */
export function causeFromError(err: unknown, o: { secret?: string | null; what?: string } = {}): FailCause {
  const e = err as { name?: unknown; message?: unknown; code?: unknown; cause?: { code?: unknown; message?: unknown } } | null;
  const name = typeof e?.name === 'string' ? e.name : '';
  const code = String(e?.code ?? e?.cause?.code ?? '');
  const msg = [e?.message, e?.cause?.message].filter((m): m is string => typeof m === 'string' && !!m).join(': ');
  const what = o.what ? { what: o.what } : {};
  if (name === 'TimeoutError' || name === 'AbortError' || /timed? ?out|ETIMEDOUT|UND_ERR_.*TIMEOUT/i.test(`${code} ${msg}`)) {
    return { step: 'timeout', detail: 'no answer in time', ...what };
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|EPIPE|fetch failed|socket|network/i.test(`${code} ${msg}`)) {
    return { step: 'network', detail: cleanDetail(code ? `${code}${msg ? ` (${msg})` : ''}` : msg || 'connection failed', o.secret), ...what };
  }
  return { step: 'provider', detail: cleanDetail(msg || 'unknown error', o.secret), ...what };
}

const STEP_WORDS: Record<FailStep, string> = {
  key: 'the key was refused',
  credits: 'the account is out of credit',
  rate_limit: 'rate limited',
  model: 'the model was not found',
  provider: 'the provider failed',
  network: 'no connection to the provider',
  timeout: 'timed out',
  busy: 'this Mac was busy making other voices',
  convert: 'the audio could not be converted',
};

/** One cause in a line: `fish-audio/s3-pro: rate limited (HTTP 429: Too many requests)`. */
export function causeLine(c: FailCause): string {
  const inner = [c.status !== undefined ? `HTTP ${c.status}` : '', c.detail ?? ''].filter(Boolean).join(': ');
  return `${c.what ? `${c.what}: ` : ''}${STEP_WORDS[c.step]}${inner ? ` (${inner})` : ''}`;
}

/** Which cause decides what to do: the one a retry cannot fix comes first. */
const DECIDES: readonly FailStep[] = ['key', 'credits', 'model', 'convert', 'rate_limit', 'network', 'timeout', 'busy', 'provider'];

export function decidingCause(causes: readonly FailCause[]): FailCause | null {
  const pick = (list: readonly FailCause[]): FailCause | null => {
    let best: FailCause | null = null;
    for (const c of list) if (!best || DECIDES.indexOf(c.step) < DECIDES.indexOf(best.step)) best = c;
    return best;
  };
  const best = pick(causes);
  // One model gone while another only timed out: a retry can still land on the live one. (A
  // refused key or no credit is the same account for every model, so it decides alone.)
  if (best?.step === 'model') {
    const retryable = causes.filter((c) => c.step !== 'model' && c.step !== 'convert');
    if (retryable.length) return pick(retryable);
  }
  return best;
}

/** What the agent does next, for the cause that decides. `fix` names where the owner fixes a key or credit. */
export function causeNext(c: FailCause | null, fix = 'the app settings'): string {
  switch (c?.step) {
    case 'key': return `Retrying will not help: tell the owner the key was refused and to check it in ${fix}.`;
    case 'credits': return 'Retrying will not help: tell the owner the account is out of credit.';
    case 'model': return 'Retrying will not help: tell the owner the model is gone or renamed.';
    case 'rate_limit': return 'Wait a minute, then try once more; if it fails again, tell the owner it is rate limited.';
    case 'network': return 'Check this Mac has internet, then try once more; if it fails again, tell the owner there is no connection.';
    case 'timeout':
    case 'busy':
    case 'provider':
    default: return 'Try once more in a minute; if it fails again, tell the owner it failed and give this reason.';
  }
}

const VOICE_REASONS: Record<string, string> = {
  no_key: 'no voice key is set up on this Mac (Settings › Voice)',
  too_long: 'the text is too long to speak in one voice',
  nothing_speakable: 'nothing in the text can be spoken',
  no_ffmpeg: 'ffmpeg is not installed on this Mac',
  failed: 'the voice could not be made',
};

/**
 * Why a spoken summary was not made, in one line an agent can act on: the reason, each cause
 * (`speakSummary`'s `why`) and the next step. Shared by every place a voice falls back to text
 * (a room's `room say`, a routine's Slack and Telegram post), so none says only "failed".
 */
export function voiceFailureWhy(r: { reason: string; why?: readonly FailCause[] }): string {
  const words = VOICE_REASONS[r.reason] ?? cleanDetail(r.reason);
  if (!r.why?.length) return words;
  return `${words}: ${r.why.map(causeLine).join('; ')}. ${causeNext(decidingCause(r.why), 'Settings › Voice')}`;
}
