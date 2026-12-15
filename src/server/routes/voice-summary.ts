/**
 * A `dream-voice` block in the app chat (Mac and phone) as a real voice message:
 *
 *   POST /api/agent/voice/summary            { text, make? } -> { id, ms }
 *        The block's voice, made once by `speakSummary` (the Telegram voice's model chain, voice,
 *        redaction, 3000-char cap and `ttsGate` slots) and stored (`voice-reply-store.ts`).
 *        `make: false` only asks what is stored: `{ made: false }` when nothing is, nothing spent.
 *   GET  /api/agent/voice/summary/:id/audio  the stored WAV, with byte ranges (iOS plays media
 *        only so).
 *
 * A failure answers its reason (`no_key`, `failed`, `too_long`, `nothing_speakable`) so the card
 * can say in one line why it stays text. The synthesis is not tied to the request: a phone that
 * locks mid-way still finds the voice stored next time. Desktop only, like `/tts`; the key is read
 * inside `speakSummary` and never returned.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { isDesktop } from '../desktop.js';
import { sendError, sendJson, parseJsonBody } from '../middleware.js';
import { MAX_SUMMARY_CHARS } from '../voice-speak.js';
import { makeVoiceReply, storedVoiceReply, voiceReplyPath } from '../voice-reply-store.js';

const VOICE_DEADLINE_MS = 90_000;

export async function handleVoiceSummary(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string,
): Promise<void> {
  if (!isDesktop()) {
    sendError(res, 403, 'desktop_only', 'Voice is only available in the desktop app.');
    return;
  }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text) { sendError(res, 400, 'bad_request', 'No text to speak.'); return; }
  if (text.length > MAX_SUMMARY_CHARS * 2) { sendError(res, 413, 'too_long', 'That summary is too long to speak.'); return; }
  if (body?.make === false) {
    const have = storedVoiceReply(text);
    sendJson(res, 200, have ?? { made: false });
    return;
  }
  const r = await makeVoiceReply(text, { signal: AbortSignal.timeout(VOICE_DEADLINE_MS) });
  if (!r.ok) {
    const status = r.reason === 'nothing_speakable' ? 422 : r.reason === 'no_key' ? 400 : r.reason === 'too_long' ? 413 : 502;
    sendError(res, status, r.reason, 'The summary could not be spoken.');
    return;
  }
  sendJson(res, 200, { id: r.id, ms: r.ms });
}

export async function handleVoiceSummaryAudio(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  _contextRoot: string,
): Promise<void> {
  if (!isDesktop()) {
    sendError(res, 403, 'desktop_only', 'Voice is only available in the desktop app.');
    return;
  }
  const path = voiceReplyPath(String(params.id ?? ''));
  if (!path) { sendError(res, 404, 'unknown_voice', 'No such voice message.'); return; }
  const size = statSync(path).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  let start = 0;
  let end = size - 1;
  const ranged = !!range && !!(range[1] || range[2]);
  if (range && ranged) {
    if (range[1]) { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1; } else { start = Math.max(0, size - Number(range[2])); }
    if (!(start <= end) || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
  }
  const headers: Record<string, string | number> = {
    // The file never changes once stored (its id is its text's hash).
    'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=31536000, immutable',
    'Content-Length': end - start + 1,
  };
  if (ranged) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(ranged ? 206 : 200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = createReadStream(path, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}
