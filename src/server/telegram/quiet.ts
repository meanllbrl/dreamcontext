/**
 * A Super text that does not count for the owner (plan okunmadi-sayisi C7, notice.ts) still goes to
 * Telegram, but without sound: every message sent inside `quietly(...)` carries
 * `disable_notification`. Decided at emit time from the turn's "counts so far" snapshot.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const quiet = new AsyncLocalStorage<boolean>();

/** Run `fn` so every Telegram message it sends goes without sound when `silent` is true. */
export function quietly<T>(silent: boolean, fn: () => Promise<T>): Promise<T> {
  return silent ? quiet.run(true, fn) : fn();
}

/** The send parameters with `disable_notification` added inside a quiet send. */
export function withQuiet<T extends Record<string, unknown>>(extra: T): T {
  return quiet.getStore() === true ? { ...extra, disable_notification: true } : extra;
}
