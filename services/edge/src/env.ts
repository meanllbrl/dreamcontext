export interface Env {
  DB: D1Database;
  MAC_BOX: DurableObjectNamespace;
  /** The zone every address lives under, e.g. `dreamcontext.app`. */
  ZONE_NAME: string;
  ZONE_ID: string;
  ACCOUNT_ID: string;
  /** The Cloudflare API base (tests and the local verify point it at a fake). */
  CF_API_BASE?: string;
  /** Oldest Mac client version the edge serves (semver `x.y.z`); older gets `client_too_old`. */
  MIN_CLIENT_VERSION?: string;
  /** D11 pool sizes and App host ceilings (wrangler.toml vars, positive integers); unset = the contract's LIMITS. */
  LIVE_LEASES_FULL?: string;
  APP_HOSTS_FULL?: string;
  APP_HOSTS_PER_SLUG?: string;
  APP_HOSTS_PER_NET?: string;
  HOST_UPDATES_PER_SLUG_DAY?: string;
  /**
   * Zero-record App routing (route.ts): `ROUTE_KEYS` = `<slug>-<key>` labels routed without a
   * record (comma or space separated), `*` = all, unset/empty = none. `APP_ALLOWANCE` = live App
   * addresses per Mac (integer 0..APP_KEYS_MAX, unset = 25).
   */
  ROUTE_KEYS?: string;
  APP_ALLOWANCE?: string;
  /** Secrets (wrangler secret put): never in wrangler.toml, never logged. */
  CF_API_TOKEN: string;
  ADMIN_KEY: string;
  STATS_KEY: string;
}
