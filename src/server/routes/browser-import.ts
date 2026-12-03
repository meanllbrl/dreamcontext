/**
 * The owner's logins from his own Chrome into the agent's browser (plan chrome-cookie-aktar C2).
 *
 *   GET  /api/browser-import/sources            the installed Chromium browsers and profiles
 *   POST /api/browser-import/sites               a profile's sites, by host name only
 *   POST /api/browser-import/import              the SHELL posts the decrypted rows of the named sites
 *   POST /api/browser-import/remove              expire one site's cookies in the agent browser
 *   GET  /api/browser-import/state?target=…      the target browser: live, mode, whose
 *
 * Every route answers only `fromOwnerPage` (own Origin, same-origin Fetch Metadata AND the owner
 * key), checked before the body is read (G1); an agent's curl has no key. No route takes a key:
 * the Keychain is read and the rows decrypted in the desktop shell (D4, D5); `/import` receives
 * plaintext rows of the named sites only and refuses the whole request when any row's host is
 * not under one of them (G4). Values never reach a log line, an error or an answer: every
 * message names sites and counts only (G3). Writes go only into the live browser the Browser tab
 * shows, through the server's own attached client, and only into a browser on its identity's
 * kept profile (D7, G6).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
type Params = Record<string, string>;
import { parseJsonBody, sendJson } from '../middleware.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { hasOwnerKey } from '../owner-key.js';
import { isSameOriginStrict } from './agent-spawn-shared.js';
import { chatOfProject } from './panel.js';
import { chatBrowserTarget, chatBrowserWho, type ChatBrowserWho } from '../chat-panel.js';
import { panelImportMirror, panelState } from '../panel-browser.js';
import type { BrowserMirror } from '../browser-mirror.js';
import { existingProfile, type BrowserIdentity } from '../../lib/browser-profiles.js';
import { cookiesFile, isSourceId, listSources, sourceLabel } from '../../lib/browser-import/sources.js';
import { hostUnderSite, isValidSite, listSites, siteOfHost } from '../../lib/browser-import/sites.js';
import { toCdpCookie, type CdpCookieParam, type PlainCookieRow } from '../../lib/browser-import/cdp-cookies.js';
import { forgetImport, readImports, recordImports } from '../../lib/browser-import/imports-record.js';
import { getAgent } from '../../lib/agents/store.js';

/** 2000 rows × 4096-byte values plus metadata and JSON overhead (plan build note). */
export const IMPORT_BODY_MAX = 16 * 1024 * 1024;
const MAX_ROWS = 2000;

type Target = { kind: 'super' } | { kind: 'chat'; chat: string };

function noStore(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
}

/**
 * G1: the app's own page with its owner key, before anything else (a refused body is drained
 * unread). A browser sends no `Origin` on a same-origin GET, so a read (sources, state) is the key plus `Sec-Fetch-Site: same-origin` and no foreign `Origin`; a
 * POST is `fromOwnerPage` (its Origin, the same fetch-site, the key). The key decides either way.
 */
function ownerPageRequest(req: IncomingMessage): boolean {
  if (req.method !== 'GET') return fromOwnerPage(req);
  const site = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
  return site === 'same-origin' && isSameOriginStrict(req) && hasOwnerKey(req);
}

function ownerOnly(req: IncomingMessage, res: ServerResponse): boolean {
  noStore(res);
  if (ownerPageRequest(req)) return true;
  req.resume();
  sendJson(res, 403, { ok: false, reason: 'owner_page_only', message: ownerRefusalMessage(req, 'Only the app\'s own window can bring logins into the agent browser.') });
  return false;
}

function fail(res: ServerResponse, status: number, reason: string, extra: Record<string, unknown> = {}): void {
  sendJson(res, status, { ok: false, reason, ...extra });
}

function targetOf(raw: unknown, contextRoot: string): Target | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  if (t.kind === 'super') return { kind: 'super' };
  if (t.kind === 'chat') {
    const chat = chatOfProject(t.chat, contextRoot);
    return chat ? { kind: 'chat', chat } : null;
  }
  return null;
}

function sameDir(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  try { return realpathSync(a) === realpathSync(b); } catch { return false; }
}

type Resolved = { ok: true; mirror: BrowserMirror; profile: string; who: ChatBrowserWho | { identity: BrowserIdentity; mode: 'profile'; profile: string } } | { ok: false; reason: string };

/**
 * The browser the Browser tab shows, as a write target: the Super panel's Chrome (opened first
 * when `open`), or the chat's registered mirror. Only a browser running on its identity's kept
 * profile (its `--user-data-dir` read back from Chrome) takes logins.
 */
async function resolveTarget(target: Target, contextRoot: string, open: boolean): Promise<Resolved> {
  const root = dirname(contextRoot);
  if (target.kind === 'super') {
    const m = await panelImportMirror(root, open);
    if (!m.ok) return { ok: false, reason: m.reason === 'no_chrome' ? 'no_chrome' : m.reason === 'not_live' ? 'not_live' : 'write_failed' };
    const identity: BrowserIdentity = { kind: 'super' };
    const profile = existingProfile(identity, root);
    if (!profile || !sameDir(m.mirror.userDataDir(), profile)) return { ok: false, reason: 'temp_browser' };
    return { ok: true, mirror: m.mirror, profile, who: { identity, mode: 'profile', profile } };
  }
  const t = await chatBrowserTarget(target.chat);
  if (!t.ok) return t;
  const profile = t.who.profile!;
  if (!sameDir(t.mirror.userDataDir(), profile)) return { ok: false, reason: 'temp_browser' };
  return { ok: true, mirror: t.mirror, profile, who: t.who };
}

/** Whose browser, for the sheet's header (D12): the Super, the project's Claude, or a member. */
function identityView(identity: BrowserIdentity | null, contextRoot: string): Record<string, unknown> | null {
  if (!identity) return null;
  if (identity.kind === 'member') {
    let name = identity.slug;
    try { name = getAgent(contextRoot, identity.slug)?.title || identity.slug; } catch { /* the slug stands in */ }
    return { kind: 'member', name, scope: identity.scope };
  }
  return { kind: identity.kind };
}

/** Read a JSON object body up to `max` bytes; `too_big` past it (the rest is dropped unread). */
function readJson(req: IncomingMessage, max: number): Promise<Record<string, unknown> | 'too_big' | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > max) { over = true; chunks.length = 0; resolve('too_big'); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as unknown;
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
      } catch { resolve(null); } finally { chunks.length = 0; }
    });
    req.on('error', () => resolve(null));
  });
}

// ─── Routes ──────────────────────────────────────────────────────────────────

export async function handleBrowserImportSources(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!ownerOnly(req, res)) return;
  sendJson(res, 200, { ok: true, sources: listSources() });
}

export async function handleBrowserImportState(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const url = new URL(req.url ?? '/', 'http://x');
  const root = dirname(contextRoot);
  if (url.searchParams.get('target') === 'super') {
    const identity: BrowserIdentity = { kind: 'super' };
    const profile = existingProfile(identity, root);
    sendJson(res, 200, { ok: true, live: panelState(root) === 'live', mode: 'profile', identity: identityView(identity, contextRoot), imported: profile ? readImports(profile) : [] });
    return;
  }
  const chat = chatOfProject(url.searchParams.get('chat'), contextRoot);
  if (!chat) { fail(res, 400, 'not_live'); return; }
  const { registered, who } = chatBrowserWho(chat);
  // Live the way the Browser tab decides it; a temp browser is live but takes no logins.
  const r = registered ? await chatBrowserTarget(chat) : { ok: false as const, reason: 'not_live' as const };
  const live = r.ok || r.reason === 'temp_browser';
  sendJson(res, 200, {
    ok: true,
    live,
    ...(r.ok ? {} : { reason: r.reason }),
    mode: who?.mode ?? null,
    identity: identityView(who?.identity ?? null, contextRoot),
    imported: who?.profile ? readImports(who.profile) : [],
  });
}

export async function handleBrowserImportSites(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const body = await parseJsonBody(req);
  if (!body) { fail(res, 400, 'read_failed'); return; }
  const found = cookiesFile(body.source, body.profile);
  if (!found.ok) { fail(res, 200, found.reason); return; }
  const listed = await listSites(found.file);
  if (!listed.ok) { fail(res, 200, listed.reason); return; }
  // The target only sets the flags: the sites of its open tabs, and what it already holds.
  const target = targetOf(body.target, contextRoot);
  let openHere = new Set<string>();
  let imported: ReturnType<typeof readImports> = [];
  if (target) {
    const root = dirname(contextRoot);
    if (target.kind === 'super') {
      const profile = existingProfile({ kind: 'super' }, root);
      imported = profile ? readImports(profile) : [];
      const m = panelState(root) === 'live' ? await panelImportMirror(root, false) : null;
      if (m?.ok) openHere = new Set(m.mirror.tabs().map((t) => hostOf(t.url)).filter(Boolean).map(siteOfHost));
    } else {
      const { who } = chatBrowserWho(target.chat);
      imported = who?.profile ? readImports(who.profile) : [];
      const t = await chatBrowserTarget(target.chat, false);
      if (t.ok) openHere = new Set(t.mirror.tabs().map((x) => hostOf(x.url)).filter(Boolean).map(siteOfHost));
    }
  }
  const importedAt = new Map(imported.map((e) => [e.site, e.at]));
  const sites = listed.sites
    .map((s) => ({ ...s, ...(openHere.has(s.site) ? { openHere: true } : {}), ...(importedAt.has(s.site) ? { imported: importedAt.get(s.site) } : {}) }))
    .sort((a, b) => Number(!!b.openHere) - Number(!!a.openHere) || b.lastUsed - a.lastUsed);
  sendJson(res, 200, { ok: true, sites, imported });
}

function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : '';
  } catch { return ''; }
}

function plainRow(raw: unknown): PlainCookieRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const n = (k: string): number | null => (typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : null);
  if (typeof r.host_key !== 'string' || typeof r.name !== 'string' || typeof r.value !== 'string' || typeof r.path !== 'string') return null;
  const fields = ['expires_utc', 'has_expires', 'is_secure', 'is_httponly', 'samesite'].map(n);
  if (fields.some((f) => f === null)) return null;
  const [expires_utc, has_expires, is_secure, is_httponly, samesite] = fields as number[];
  if (r.value.length > 4096 || r.name.length > 4096 || r.host_key.length > 253 || r.path.length > 1024) return null;
  return { host_key: r.host_key, name: r.name, value: r.value, path: r.path, expires_utc, has_expires, is_secure, is_httponly, samesite };
}

export async function handleBrowserImportImport(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const body = await readJson(req, IMPORT_BODY_MAX);
  if (body === 'too_big') { fail(res, 413, 'write_failed', { hint: 'fewer_sites' }); return; }
  if (!body) { fail(res, 400, 'write_failed'); return; }
  const target = targetOf(body.target, contextRoot);
  if (!target) { fail(res, 400, 'not_live'); return; }
  const sites = Array.isArray(body.sites) ? body.sites : [];
  if (sites.length === 0) { fail(res, 400, 'no_sites'); return; }
  if (!sites.every(isValidSite)) { fail(res, 400, 'write_failed'); return; }
  const rawCookies = Array.isArray(body.cookies) ? body.cookies : null;
  if (!rawCookies || rawCookies.length > MAX_ROWS) { fail(res, 400, 'write_failed'); return; }
  const rows: PlainCookieRow[] = [];
  for (const raw of rawCookies) {
    const row = plainRow(raw);
    // G4, the server's fence: one row outside the named sites refuses the whole request.
    if (!row || !sites.some((s) => hostUnderSite(row.host_key, s as string))) { fail(res, 400, 'write_failed'); return; }
    rows.push(row);
  }
  const from = body.from as Record<string, unknown> | undefined;
  if (!from || !isSourceId(from.source) || typeof from.profile !== 'string') { fail(res, 400, 'write_failed'); return; }
  const shellSkipped = typeof body.skipped === 'number' && Number.isFinite(body.skipped) ? Math.max(0, Math.floor(body.skipped)) : 0;

  const now = Math.floor(Date.now() / 1000);
  const params: CdpCookieParam[] = [];
  const perSite = new Map<string, number>();
  let skipped = shellSkipped;
  for (const row of rows) {
    const p = toCdpCookie(row, now);
    if (!p) { skipped += 1; continue; }
    params.push(p);
    const site = (sites as string[]).find((s) => hostUnderSite(row.host_key, s))!;
    perSite.set(site, (perSite.get(site) ?? 0) + 1);
  }
  rows.length = 0;
  if (params.length === 0) { fail(res, 200, 'site_not_signed_in'); return; }

  const t = await resolveTarget(target, contextRoot, true);
  if (!t.ok) { params.length = 0; fail(res, 200, t.reason); return; }
  const wrote = await t.mirror.importCookies(params as unknown as Array<Record<string, unknown>>);
  params.length = 0;
  if (!wrote) { fail(res, 200, 'write_failed'); return; }

  const imported = [...perSite.entries()].map(([site, count]) => ({ site, count }));
  const label = sourceLabel(from.source, from.profile);
  const at = new Date().toISOString();
  recordImports(t.profile, imported.map((i) => ({ site: i.site, from: label, at, count: i.count })));
  // Reload only the shown tab, only when its host is under an imported site.
  const shownHost = hostOf(t.mirror.shownPage()?.url ?? '');
  const reloaded = !!shownHost && imported.some((i) => hostUnderSite(shownHost, i.site))
    ? (await t.mirror.command('Page.reload', {})) !== null
    : false;
  sendJson(res, 200, { ok: true, imported, skipped, reloaded });
}

export async function handleBrowserImportRemove(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const body = await parseJsonBody(req);
  if (!body) { fail(res, 400, 'write_failed'); return; }
  const target = targetOf(body.target, contextRoot);
  if (!target) { fail(res, 400, 'not_live'); return; }
  if (!isValidSite(body.site)) { fail(res, 400, 'no_sites'); return; }
  const t = await resolveTarget(target, contextRoot, target.kind === 'super');
  if (!t.ok) { fail(res, 200, t.reason); return; }
  const removed = await t.mirror.expireSiteCookies(body.site);
  if (removed === null) { fail(res, 200, 'write_failed'); return; }
  forgetImport(t.profile, body.site);
  const shownHost = hostOf(t.mirror.shownPage()?.url ?? '');
  if (shownHost && hostUnderSite(shownHost, body.site)) await t.mirror.command('Page.reload', {});
  sendJson(res, 200, { ok: true, removed });
}
