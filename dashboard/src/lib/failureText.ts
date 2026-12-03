import { RequestError } from '../api/client';

/**
 * A route's refusal in the owner's own language: its `error` code picks the words (`err.<code>`
 * in the EN and TR tables), never the route's English `message` (client.ts: a UI matching on
 * a route's wording breaks when the route rewords itself). An unknown code, or a failure that
 * is not a route's refusal, gets the caller's fallback line.
 */
export function failureText(e: unknown, t: (key: string) => string, fallback: string): string {
  if (!(e instanceof RequestError) || !e.code) return fallback;
  const key = `err.${e.code}`;
  const text = t(key);
  return text === key ? fallback : text;
}
