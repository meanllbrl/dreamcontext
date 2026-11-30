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
  /** Secrets (wrangler secret put): never in wrangler.toml, never logged. */
  CF_API_TOKEN: string;
  ADMIN_KEY: string;
  STATS_KEY: string;
}
