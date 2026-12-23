/**
 * One line in the voice log (`~/.dreamcontext/logs/voice.jsonl`) for a take that ended with
 * nothing to write out. Until 2026-12-23 only takes that reached the server were logged, so "the
 * microphone hears nothing" left no trace of which input, which permission or how loud it got.
 * Numbers and names only: never audio, never words.
 */

import { phoneAllows } from '../phoneSurface';

export interface CaptureReport {
  /** `silent`: sound, but none that reads as speech. `no-signal`: none at all. `failed`: the
   *  microphone gave an error (the shell writes its text to desktop-updater.log). */
  verdict: 'silent' | 'no-signal' | 'failed';
  source: 'native' | 'webkit';
  device?: string | null;
  permission?: string;
  rate?: number;
  openedMs?: number | null;
  firstSampleMs?: number | null;
  capturedMs?: number;
  wallMs?: number;
  /** Loudest and quietest frame, RMS. */
  peak?: number;
  floor?: number;
}

export function logCapture(r: CaptureReport): void {
  try {
    // The voice log is the laptop's, as in `turnTrace.ts`.
    if (!phoneAllows('POST', '/api/agent/voice/log')) return;
    void fetch('/api/agent/voice/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'capture', ...r }),
    }).catch(() => { /* best-effort */ });
  } catch { /* a lost line never costs a take */ }
}
