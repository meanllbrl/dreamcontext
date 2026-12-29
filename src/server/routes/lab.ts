import { IncomingMessage, ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { parseJsonBody, sendJson, sendError } from '../middleware.js';
import {
  getInsight,
  listInsights,
  readCache,
  writeWindowTweaks,
} from '../../lib/lab/store.js';
import { pickHeadline } from '../../lib/lab/headline.js';
import { resolveTweaks } from '../../lib/lab/tweaks.js';
import { computeFunnelPrev } from '../../lib/lab/funnel.js';
import { bindInsight, lastCheckedAt, lastConfirmedMs, normalizeSyncForce, syncInsight, syncAll } from '../../lib/lab/sync.js';
import { labSyncJobSlots, startLabSyncJob } from '../lab-sync-job.js';
import { autoSyncSlugs } from '../../lib/lab/auto-sync.js';
import { holdOpen } from '../hold-open.js';
import { readCredentials, redactSecrets, writeCredential } from '../../lib/lab/credentials.js';
import { requiredCredentialKeys } from '../../lib/lab/required-credentials.js';
import { LabError, type Binding, type InsightCache, type InsightManifest } from '../../lib/lab/types.js';

/**
 * Lab HTTP API — mirrors objectives.ts. Thin wrappers over the same sync engine
 * and store the CLI uses. LabError → 400 (invalid) / 404 (not found), else 500.
 * NO route ever returns a credential VALUE (only key names live in manifests,
 * and credentials.json is never read into a response).
 */

/** Public tweak view (safe: declared knobs + current values, no secrets). */
function toPublicTweaks(m: InsightManifest) {
  return m.tweaks.map((t) => ({
    key: t.key,
    type: t.type,
    label: t.label ?? null,
    options: t.options ?? null,
    default: t.default ?? null,
    value: t.value ?? null,
  }));
}

/** Public manifest — endpoint/headers templates carry `{{cred:*}}` placeholders,
 *  never resolved secrets; credentials.json is never touched here. */
function toPublicManifest(m: InsightManifest) {
  const source = m.source;
  return {
    slug: m.slug,
    title: m.title,
    description: m.description,
    category: m.category,
    group: m.group,
    render: m.render,
    size: m.size,
    width: m.width,
    height: m.height,
    unit: m.unit,
    binding: m.binding,
    credentials_used: m.credentials_used,
    refresh: m.refresh,
    adapter: source ? source.adapter : null,
    method: source && source.adapter === 'http' ? source.method : null,
    tweaks: toPublicTweaks(m),
    // The detail page draws a preset insight as its preset card, in the card's language.
    preset: m.preset ?? null,
    locale: m.locale ?? null,
  };
}

/**
 * One row in GET /api/lab (and the board routes' `summaries`). Staleness is
 * measured from the newest evidence the data is current: max(fetchedAt, this
 * machine's last unchanged upstream probe), the same age the sync gate uses.
 */
export function toSummary(contextRoot: string, m: InsightManifest) {
  const cache = readCache(contextRoot, m.slug);
  const headline = pickHeadline(m, cache);
  let staleMinutes: number | null = null;
  let stale: boolean | null = null;
  const confirmedMs = lastConfirmedMs(contextRoot, m.slug, cache);
  if (Number.isFinite(confirmedMs)) {
    const age = (Date.now() - confirmedMs) / 60_000;
    staleMinutes = Math.max(0, Math.round(age));
    stale = age >= m.refresh.ttl_minutes;
  }
  return {
    slug: m.slug,
    title: m.title,
    category: m.category,
    group: m.group,
    render: m.render,
    // The board's card sizing. `size` is the LEGACY single axis (`s`/`m` → 1 column,
    // `l` → 2, null → the render's default) and only ever meant width; `width`/`height`
    // are the two real axes and take precedence when the manifest names them.
    size: m.size,
    width: m.width,
    height: m.height,
    unit: m.unit,
    binding: m.binding,
    latest: headline.value,
    /** The part `latest` belongs to when the parts have no total, else null. */
    latestPart: headline.part,
    fetchedAt: cache?.fetchedAt || null,
    granularity: cache?.granularity ?? null,
    error: cache?.error ?? null,
    errorAt: cache?.errorAt ?? null,
    ttlMinutes: m.refresh.ttl_minutes,
    /** False = an open board never syncs it on its own (manifest `refresh.auto: false`). */
    autoSync: m.refresh.auto !== false,
    staleMinutes,
    stale,
    /** This machine's last "unchanged upstream" confirmation, or null. */
    checkedAt: lastCheckedAt(contextRoot, m.slug, cache),
    /** The source's own plain-text note about its freshness, or null. */
    freshnessNote: cache?.sourceFreshness?.note ?? null,
    tweaks: toPublicTweaks(m),
  };
}

/** GET /api/lab — insight summaries (latest/fetchedAt/granularity/error/group/render/binding/tweaks). */
export async function handleLabList(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const insights = listInsights(contextRoot).map((m) => toSummary(contextRoot, m));
    sendJson(res, 200, { insights });
  } catch (err) {
    console.error('[lab] list failed:', err);
    sendError(res, 500, 'list_failed', 'Failed to read insights.');
  }
}

/**
 * The cache as the DASHBOARD needs it — everything except the bounded
 * per-sync HISTORY TRAILS (`funnelHistory`, `datasetHistory`).
 *
 * `funnelHistory` is the INPUT to `computeFunnelPrev`, which `handleLabShow`
 * runs before calling this; no client of this route reads the trail itself.
 * Left in, it dominated the response: measured on a live 6-funnel insight,
 * 191,234 of 226,232 bytes (84.5%) were 40 snapshots nobody opened, re-shipped
 * on every window change and every board invalidation. `datasetHistory` is
 * the same shape of cost for an `app` insight's dated trail — nothing in this
 * route (or the dashboard bridge, which reads `cache.datasets` for the CURRENT
 * bundle) needs it either; `lab query --date` reads it straight off disk via
 * `readCache`, never through this route.
 */
export function withoutHistoryTrails(cache: InsightCache | null): InsightCache | null {
  if (!cache) return null;
  if (cache.funnelHistory === undefined && cache.datasetHistory === undefined) return cache;
  const { funnelHistory: _dropFunnelHistory, datasetHistory: _dropDatasetHistory, ...rest } = cache;
  return rest;
}

/** GET /api/lab/:slug — full manifest + cached series. */
export async function handleLabShow(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const manifest = getInsight(contextRoot, params.slug);
    if (!manifest) {
      sendError(res, 404, 'not_found', `Insight not found: ${params.slug}`);
      return;
    }
    const stored = readCache(contextRoot, params.slug);
    const headline = pickHeadline(manifest, stored);
    const cache = stored ? { ...stored, latest: headline.value } : null;
    // Funnel insights: previous-period values (adapter `prev` wins, else the
    // best equal-length history snapshot) are computed HERE so the dashboard
    // and `lab show` share one delta implementation.
    const funnelPrev = cache?.funnel ? computeFunnelPrev(cache.funnel, cache.funnelHistory) : null;
    const resolved = resolveTweaks(manifest);
    sendJson(res, 200, {
      insight: toPublicManifest(manifest),
      meaning: manifest.body,
      resolvedTweaks: resolved.values,
      // The window the tweaks resolve to today: what a surface prints when the cache carries no window of its own.
      resolvedRange: resolved.range,
      cache: withoutHistoryTrails(cache),
      // The one number a small surface shows, what it is the number of, and its trend.
      headline: { ...headline, points: headline.points.slice(-60) },
      funnelPrev,
    });
  } catch (err) {
    console.error('[lab] show failed:', err);
    sendError(res, 500, 'show_failed', 'Failed to read the insight.');
  }
}

/**
 * POST /api/lab/sync-jobs { force?, slugs? } — START a bulk sync and return immediately.
 *
 * The dashboard's "Sync all" uses THIS, not `POST /api/lab/sync {all:true}`: the
 * server caps a request at 30s of socket inactivity, and a real board's full
 * sync runs far longer than that. Holding the socket meant the run was killed
 * mid-flight with no outcome reported. Here the run belongs to the server and
 * the UI polls `/api/lab/sync-jobs/current`.
 *
 * `started: false` means a job was already running and has been ADOPTED — a
 * second engine writing the same cache files is never the right answer. A
 * request the running job does not cover (other slugs, a stronger force) is
 * QUEUED as one follow-up job instead: `queued: true`, and `job` is that
 * follow-up. `running` / `pending` carry both slots (with their ids).
 *
 * `force`: ABSENT = automatic (TTL, error backoff, no retry pass: board open
 * and timers send nothing); `'user'` = someone asked (Sync board, ↻);
 * `'hard'` = skip the upstream probe too. `true` is read as `'user'` for one
 * release (old clients and scripts).
 */
export async function handleLabSyncJobStart(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  try {
    // Optional `slugs[]` scopes the run to a subset; absent = the whole board, as always.
    let slugs: string[] | undefined;
    if (body.slugs !== undefined) {
      if (!Array.isArray(body.slugs) || body.slugs.some((s: unknown) => typeof s !== 'string')) {
        sendError(res, 400, 'invalid_slugs', '`slugs` must be an array of insight slugs.');
        return;
      }
      slugs = (body.slugs as string[]).map((s) => s.trim()).filter(Boolean);
      if (slugs.length === 0) {
        sendError(res, 400, 'invalid_slugs', '`slugs` must name at least one insight.');
        return;
      }
    }
    const force = normalizeSyncForce(body.force);
    // An automatic job (no force) never touches a manual-only insight (`refresh.auto: false`),
    // whatever the client asked: the client filters too, this holds an older or other client.
    if (!force && slugs) {
      slugs = autoSyncSlugs(contextRoot, slugs);
      if (slugs.length === 0) {
        // Nothing to start: report the slots as they are, so the client's progress chip is unchanged.
        const { running, queued } = labSyncJobSlots(contextRoot);
        sendJson(res, 200, { job: running, started: false, queued: false, running, pending: queued });
        return;
      }
    }
    const { job, started, queued, running, pending } = startLabSyncJob(contextRoot, { force, slugs });
    sendJson(res, 200, { job, started, queued, running, pending });
  } catch (err) {
    console.error('[lab] sync job start failed:', err);
    sendError(res, 500, 'sync_failed', 'Failed to start the insight sync.');
  }
}

/** GET /api/lab/sync-jobs/current — the live (or last settled) bulk-sync job
 *  (`job` = `running`, null when none), the queued follow-up (`pending`, or
 *  null) and `queued: true` while one waits. Same slot names as the start response. */
export async function handleLabSyncJobCurrent(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const { running, queued } = labSyncJobSlots(contextRoot);
    sendJson(res, 200, { job: running, running, pending: queued, queued: queued !== null });
  } catch (err) {
    console.error('[lab] sync job read failed:', err);
    sendError(res, 500, 'sync_job_failed', 'Failed to read the sync job.');
  }
}

/** POST /api/lab/sync { slug? | all?, force? } — runs the same engine as the CLI.
 *  `force` as for sync-jobs: absent = automatic, `'user'`/`true`, `'hard'`.
 *  `all` stays for CLI/API parity and scripted callers; the dashboard's bulk
 *  button uses the job routes above so it can outlive the request timeout. */
export async function handleLabSync(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const force = normalizeSyncForce(body.force);
  // One insight may run for minutes (a slow source, a script): the server's 30 s idle cut must not
  // end this socket first, or the phone's refresh reads "could not reach the Mac" for a run that worked.
  holdOpen(req);
  try {
    if (body.all === true) {
      const { results, failed } = await syncAll(contextRoot, { force });
      sendJson(res, 200, { results, failed });
      return;
    }
    const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
    if (!slug) {
      sendError(res, 400, 'missing_slug', 'Provide a "slug" or set "all": true.');
      return;
    }
    const result = await syncInsight(contextRoot, slug, { force });
    sendJson(res, 200, { results: [result], failed: result.status === 'failed' ? [result] : [] });
  } catch (err) {
    if (err instanceof LabError) {
      const notFound = /not found/i.test(err.message);
      sendError(res, notFound ? 404 : 400, notFound ? 'not_found' : 'sync_rejected', err.message);
      return;
    }
    console.error('[lab] sync failed:', err);
    sendError(res, 500, 'sync_failed', 'Failed to sync the insight(s).');
  }
}

/** PATCH /api/lab/:slug/binding { binding: { objective, value? } | null } —
 *  connect/disconnect an insight to an objective's Key Result. Enforces the
 *  single-feeder invariant (returns `unbound[]`) and seeds `metric.current`
 *  from the cached latest (`seededCurrent`, null when nothing was written). */
export async function handleLabBinding(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body || !('binding' in body)) {
    sendError(res, 400, 'invalid_body', 'Request body must be { binding: { objective, value? } | null }.');
    return;
  }
  let binding: Binding | null = null;
  if (body.binding !== null) {
    const raw = body.binding as Record<string, unknown> | undefined;
    const objective = raw && typeof raw.objective === 'string' ? raw.objective.trim() : '';
    if (!objective) {
      sendError(res, 400, 'invalid_body', 'binding.objective must be a non-empty objective slug (or binding must be null to disconnect).');
      return;
    }
    const value = raw && typeof raw.value === 'string' && raw.value.trim() ? raw.value.trim() : 'latest';
    binding = { objective, value };
  }
  try {
    const { manifest, unbound, seededCurrent } = bindInsight(contextRoot, params.slug, binding);
    sendJson(res, 200, { insight: toPublicManifest(manifest), unbound, seededCurrent });
  } catch (err) {
    if (err instanceof LabError) {
      const notFound = /not found/i.test(err.message);
      sendError(res, notFound ? 404 : 400, notFound ? 'not_found' : 'binding_rejected', err.message);
      return;
    }
    console.error('[lab] binding update failed:', err);
    sendError(res, 500, 'binding_failed', 'Failed to update the binding.');
  }
}

/** Per-key credential status: KEY NAMES + presence only — never a value.
 *  `present` = the key exists in credentials.json with a non-empty value;
 *  `usedBy` = slugs of the insights that require it. Sorted by key. */
function credentialKeyStatuses(contextRoot: string): { key: string; present: boolean; usedBy: string[] }[] {
  const creds = readCredentials(contextRoot);
  const usedBy = new Map<string, string[]>();
  for (const manifest of listInsights(contextRoot)) {
    for (const key of requiredCredentialKeys(manifest)) {
      const slugs = usedBy.get(key);
      if (slugs) slugs.push(manifest.slug);
      else usedBy.set(key, [manifest.slug]);
    }
  }
  return [...usedBy.keys()].sort().map((key) => ({
    key,
    present: typeof creds[key] === 'string' && creds[key].trim() !== '',
    usedBy: usedBy.get(key)!,
  }));
}

/** GET /api/lab/credentials — required-key status (present/usedBy). NEVER values. */
export async function handleLabCredentialsGet(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    sendJson(res, 200, { keys: credentialKeyStatuses(contextRoot) });
  } catch (err) {
    console.error('[lab] credentials status failed:', err);
    sendError(res, 500, 'credentials_failed', 'Failed to read credential status.');
  }
}

/** POST /api/lab/credentials { key, value } — stores one credential via the same
 *  gitignore-first `writeCredential` the CLI uses (which also refreshes the
 *  tracked example file). Redact-safe: the value is never echoed or logged;
 *  the response is the same key-status shape as GET. */
export async function handleLabCredentialsSet(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  const key = body && typeof body.key === 'string' ? body.key.trim() : '';
  const value = body && typeof body.value === 'string' ? body.value : '';
  if (!key || !value) {
    sendError(res, 400, 'invalid_body', 'Request body must be { key, value } with non-empty strings.');
    return;
  }
  try {
    writeCredential(dirname(contextRoot), contextRoot, key, value);
    sendJson(res, 200, { keys: credentialKeyStatuses(contextRoot) });
  } catch (err) {
    const message = redactSecrets((err as Error).message ?? String(err), [value]);
    if (err instanceof LabError) {
      sendError(res, 400, 'credentials_rejected', message);
      return;
    }
    console.error('[lab] credentials set failed:', message);
    sendError(res, 500, 'credentials_failed', 'Failed to store the credential.');
  }
}

/** PATCH /api/lab/:slug/tweaks { tweaks: { key: value } } — persists tweak values. */
export async function handleLabTweaks(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  const rawTweaks = body && typeof body.tweaks === 'object' && body.tweaks !== null && !Array.isArray(body.tweaks)
    ? (body.tweaks as Record<string, unknown>)
    : null;
  if (!rawTweaks) {
    sendError(res, 400, 'invalid_body', 'Request body must be { tweaks: { key: value } }.');
    return;
  }
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawTweaks)) values[k] = String(v);
  try {
    // A window change moves the insight's whole tweaks_from group; `moved` names the others,
    // which the caller re-syncs with it.
    const { manifest, moved } = writeWindowTweaks(contextRoot, params.slug, values);
    sendJson(res, 200, { insight: toPublicManifest(manifest), moved });
  } catch (err) {
    if (err instanceof LabError) {
      const notFound = /not found/i.test(err.message);
      sendError(res, notFound ? 404 : 400, notFound ? 'not_found' : 'tweaks_rejected', err.message);
      return;
    }
    console.error('[lab] tweaks update failed:', err);
    sendError(res, 500, 'tweaks_failed', 'Failed to update tweaks.');
  }
}
