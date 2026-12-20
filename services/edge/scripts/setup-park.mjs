#!/usr/bin/env node
/**
 * Go-live step 4 (D2, D11, G11): create the connector-less "park" tunnel and the permanent
 * proxied wildcard `*.<zone>` CNAME to it, so every address without a lease answers Cloudflare's
 * immediate 530 instead of NXDOMAIN. Then the zone's cache-bypass rule for `*.<zone>` (D18, G8):
 * Cloudflare never stores an App host's answer.
 *
 * The park tunnel's secret is made from random bytes in memory, sent once to Cloudflare, and
 * never printed, logged or written anywhere (a test captures stdout, stderr and every file).
 * Idempotent: an existing park tunnel and wildcard are left as they are.
 *
 *   CF_API_TOKEN=... ACCOUNT_ID=... ZONE_ID=... node services/edge/scripts/setup-park.mjs [--zone dreamcontext.app]
 */
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const PARK_TUNNEL_NAME = 'dc-park';
export const CACHE_BYPASS_REF = 'dc_hosts_cache_bypass';

/** The zone's cache rule for every `*.<zone>` host: never cached (the token needs Zone > Cache Rules > Edit). */
export function cacheBypassRule(zone) {
  return {
    ref: CACHE_BYPASS_REF,
    description: `dc: never cache *.${zone} (App hosts, hands-free)`,
    expression: `(ends_with(http.host, ".${zone}"))`,
    action: 'set_cache_settings',
    action_parameters: { cache: false },
    enabled: true,
  };
}

export async function main(argv = process.argv.slice(2), { env = process.env, fetchImpl = fetch, out = (s) => process.stdout.write(s) } = {}) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const zone = arg('--zone') ?? env.ZONE_NAME ?? 'dreamcontext.app';
  const base = (env.CF_API_BASE || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '');
  const { CF_API_TOKEN: token, ACCOUNT_ID: account, ZONE_ID: zoneId } = env;
  if (!token || !account || !zoneId) { out('CF_API_TOKEN, ACCOUNT_ID and ZONE_ID must be set\n'); return 2; }

  const api = async (method, path, body) => {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || !json || json.success === false) throw Object.assign(new Error(`${method} ${path.split('?')[0]} failed (${res.status})`), { status: res.status });
    return json.result;
  };

  try {
    const tunnels = await api('GET', `/accounts/${account}/cfd_tunnel?is_deleted=false&name=${PARK_TUNNEL_NAME}`);
    let park = Array.isArray(tunnels) ? tunnels.find((t) => t.name === PARK_TUNNEL_NAME) : undefined;
    if (park) {
      out(`park tunnel exists: ${park.id}\n`);
    } else {
      park = await api('POST', `/accounts/${account}/cfd_tunnel`, {
        name: PARK_TUNNEL_NAME,
        tunnel_secret: randomBytes(32).toString('base64'),
        config_src: 'local',
      });
      out(`park tunnel created: ${park.id}\n`);
    }
    const wildcard = `*.${zone}`;
    const records = await api('GET', `/zones/${zoneId}/dns_records?type=CNAME&name=${encodeURIComponent(wildcard)}`);
    const existing = Array.isArray(records) ? records.find((r) => r.name === wildcard) : undefined;
    if (existing) {
      out(`wildcard exists: ${wildcard} -> ${existing.content}\n`);
    } else {
      await api('POST', `/zones/${zoneId}/dns_records`, {
        type: 'CNAME', name: wildcard, content: `${park.id}.cfargotunnel.com`, proxied: true, ttl: 1, comment: 'dc-park: every address without a lease answers 530',
      });
      out(`wildcard created: ${wildcard} -> ${park.id}.cfargotunnel.com\n`);
    }
    // D18/G8: Cloudflare stores nothing an App host (or the hands-free host) answers. The zone's
    // cache-rules entrypoint is replaced as a whole, so every rule already there is sent back.
    const entry = `/zones/${zoneId}/rulesets/phases/http_request_cache_settings/entrypoint`;
    let rules = [];
    try {
      const r = await api('GET', entry);
      rules = Array.isArray(r?.rules) ? r.rules : [];
    } catch (e) {
      if (e?.status !== 404) throw e; // 404 = no cache rule in the zone yet
    }
    if (rules.some((r) => r.ref === CACHE_BYPASS_REF)) {
      out(`cache bypass exists: *.${zone}\n`);
    } else {
      const keep = rules.map(({ id, ref, description, expression, action, action_parameters, enabled }) => ({ id, ref, description, expression, action, action_parameters, enabled }));
      await api('PUT', entry, { rules: [...keep, cacheBypassRule(zone)] });
      out(`cache bypass created: *.${zone}\n`);
    }
    return 0;
  } catch (e) {
    out(`setup-park: ${e instanceof Error ? e.message : 'failed'}\n`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then((code) => process.exit(code), () => process.exit(1));
}
