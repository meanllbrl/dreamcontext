/**
 * The KINDS of data `/api/changes` numbers (plan yeniden-indirme-kok C2), with no Node import so
 * the dashboard can share them. The file sets behind each kind live in `change-stamps.ts`; which
 * kinds each GET endpoint reads lives in `endpoint-kinds.ts`.
 */
export const VAULT_KINDS = ['tasks', 'knowledge', 'whiteboards', 'studio', 'automations', 'apps', 'super', 'vault', 'live', 'inbox'] as const;
export type VaultKind = (typeof VAULT_KINDS)[number];
export const GLOBAL_KINDS = ['vaults', 'agents', 'automations', 'threads', 'supers', 'connections', 'live', 'widgets', 'runs'] as const;
export type GlobalKind = (typeof GLOBAL_KINDS)[number];

/** The kinds one read depends on: the asking vault's, the machine's, or both. */
export interface KindSet {
  vault?: readonly VaultKind[];
  global?: readonly GlobalKind[];
}

/** The `/api/changes` answer as the client reads it (the server types it per kind). */
export interface ChangesWire {
  global: Record<string, string>;
  vaults: Record<string, Record<string, string>>;
  at: number;
}
