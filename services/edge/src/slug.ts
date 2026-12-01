/** Where register's slugs come from. Tests swap the source to prove a tombstoned slug is never issued again. */
import { SLUG_LENGTH } from './contract.js';
import { randomBase32 } from './crypto.js';

const random = (): string => randomBase32(SLUG_LENGTH);
let source: () => string = random;

export const issueSlug = (): string => source();

/** Tests only: replace the source (null restores the random one). */
export function setSlugSource(fn: (() => string) | null): void {
  source = fn ?? random;
}
