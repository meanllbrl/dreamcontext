import type { MacErrorCode } from './contract.js';

/** A hands-free (Mac mode) refusal with its {@link MacErrorCode}; the routes map it to a status. */
export class MacModeError extends Error {
  /** `detail`: the edge's own code on a register/release refusal (never shown raw). */
  constructor(readonly code: MacErrorCode, message: string, readonly detail?: string) { super(message); this.name = 'MacModeError'; }
}
