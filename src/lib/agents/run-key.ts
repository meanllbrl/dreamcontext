/**
 * The shape of a scorecard run key (`[<projectKey>/]<source>::<runId>`), in a module with no
 * imports: the Super record's sanitizer (`super/store.ts`) checks `rateRun` with it without pulling
 * the scorecard store, the owner guard and the model judge into the record's import graph.
 */
export const RUN_KEY_RE = /^([0-9a-f]{16}\/)?[a-z0-9-]+::[0-9A-Za-z:.\-]+$/;

export function isRunKey(key: unknown): key is string {
  return typeof key === 'string' && key.length <= 300 && RUN_KEY_RE.test(key);
}

/**
 * What a rating is about (plan serbest-puan): a `run` (the key above), a `chat` reply of the
 * member's chat (`[<projectKey>/]chat:<sessionId>#<ms>`: the Claude session and the reply's
 * transcript time) or `general`, the member itself (`[<projectKey>/]general:<id>`).
 */
export type RatingSubject = 'run' | 'chat' | 'general';

export const CHAT_KEY_RE = /^([0-9a-f]{16}\/)?chat:[0-9A-Za-z-]{8,64}#\d{10,16}$/;
export const GENERAL_KEY_RE = /^([0-9a-f]{16}\/)?general:[0-9a-f]{8}$/;

/** The subject a card key (or a history key) names, or null when it is none of the three. */
export function subjectOfKey(key: unknown): RatingSubject | null {
  if (typeof key !== 'string' || key.length > 300) return null;
  if (CHAT_KEY_RE.test(key)) return 'chat';
  if (GENERAL_KEY_RE.test(key)) return 'general';
  return RUN_KEY_RE.test(key) ? 'run' : null;
}

export function isSubjectKey(key: unknown): key is string {
  return subjectOfKey(key) !== null;
}
