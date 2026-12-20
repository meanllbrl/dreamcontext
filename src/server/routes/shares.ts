/**
 * Live-link owner routes (plan C4, D8).
 *
 *  - `POST /api/shares` `{kind, vault, slug, password?, ai?}`: the owner's own page only (the
 *    shell's key, `fromOwnerPage`): a public link is outward-facing. Answers at once with
 *    `{id, state}`; the start runs in the background (D9 reserves synchronously).
 *  - `GET /api/shares`: this Mac's desktop app; never the link, token or password, for anyone.
 *  - `POST /api/shares/:id/reveal`: the owner's own page only: `{link, password?}` of an open share.
 *  - `POST /api/shares/:id/access` `{access}`: the owner's own page only: a link's level: a board
 *    (view | comment | edit, wb-paylasim-yetki D1, G1), an app (view | edit, app-link-salt-okur);
 *    raising it widens an outward surface.
 *  - `POST /api/shares/:id/close`: this Mac (an agent's or the CLI's call too): closing only
 *    narrows exposure. A fixed App link (app-sabit-pwa D5) stays listed `closed` with its link and people.
 *  - `POST /api/shares/:id/renew` (C7): the owner's page or the CLI: a fixed link's new token, every
 *    guest out, `{link}` (only the owner's page gets the link back). Renewing only narrows exposure.
 *  - `POST /api/shares/:id/guests/:chain/revoke` (C7): the owner's page: one device out, `204`.
 *  - `POST /api/shares/:id/password` `{password}`: the owner's page: a fixed link's new password
 *    (only its verifier is kept); whoever is in stays in.
 *
 * Over any tunnel the main listener's `cf-*` backstop refuses all four; the phone's route policy
 * denies them; an app's gateway denies `/api/shares` for everyone (page-routes.ts).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { requireLocalDesktop } from './agent-spawn-shared.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import type { Router } from '../router.js';
import {
  closeAllShares, closeShare, getShare, listShares, openShare, publicShare, renewShare, revealShare, revokeShareGuest,
  setShareAccess, setSharePassword, ShareError,
} from '../shares/registry.js';
import '../shares/listener.js';
import { listVaults } from '../../lib/vaults.js';
import { resolveActivePerson } from '../../lib/people-resolve.js';

function noStore(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
}

function ownerOnly(req: IncomingMessage, res: ServerResponse): boolean {
  if (!requireLocalDesktop(req, res)) return false;
  if (fromOwnerPage(req)) return true;
  sendError(res, 403, 'owner_page_only', ownerRefusalMessage(req, 'Only the owner\'s own page can open a live link or read it back (a click in the dreamcontext app).'));
  return false;
}

/** The owner's first name for the guest's password page ("Mehmet bu app'i seninle paylaştı"). */
function ownerFirstName(vault: string): string | null {
  try {
    const v = listVaults().find((x) => x.name === vault);
    if (!v) return null;
    const name = resolveActivePerson(join(v.path, '_dream_context')).name;
    const first = typeof name === 'string' ? name.trim().split(/\s+/)[0] : '';
    return first ? first.slice(0, 40) : null;
  } catch { return null; }
}

export async function handleShareCreate(req: IncomingMessage, res: ServerResponse): Promise<void> {
  noStore(res);
  if (!ownerOnly(req, res)) { req.resume(); return; }
  const b = await parseJsonBody(req);
  if (!b) { sendError(res, 400, 'bad_body', 'A JSON body is required.'); return; }
  try {
    const vault = typeof b.vault === 'string' ? b.vault : '';
    const { share, existing } = openShare({
      kind: String(b.kind ?? ''), vault, slug: typeof b.slug === 'string' ? b.slug : '',
      // No password field (a fixed link reopened) keeps the link's own; null or '' turns it off.
      password: typeof b.password === 'string' ? b.password : 'password' in b ? null : undefined, ai: b.ai === true,
      ownerName: ownerFirstName(vault), access: b.access,
      // D13: a board's copy is on by default once Cloudflare is connected; the sheet's switch says off.
      copy: b.copy !== false,
    });
    sendJson(res, existing ? 200 : 201, { ...publicShare(share), existing });
  } catch (e) {
    if (e instanceof ShareError) { sendError(res, e.status, e.code, e.message); return; }
    throw e;
  }
}

export async function handleShareList(req: IncomingMessage, res: ServerResponse): Promise<void> {
  noStore(res);
  if (!requireLocalDesktop(req, res)) return;
  sendJson(res, 200, { shares: listShares() });
}

export async function handleShareReveal(req: IncomingMessage, res: ServerResponse, params: Record<string, string>): Promise<void> {
  noStore(res);
  if (!ownerOnly(req, res)) { req.resume(); return; }
  req.resume();
  const out = revealShare(params.id ?? '');
  if (!out) { sendError(res, 404, 'not_open', 'This live link is not open.'); return; }
  sendJson(res, 200, out);
}

export async function handleShareAccess(req: IncomingMessage, res: ServerResponse, params: Record<string, string>): Promise<void> {
  noStore(res);
  if (!ownerOnly(req, res)) { req.resume(); return; }
  const b = await parseJsonBody(req);
  if (!b) { sendError(res, 400, 'bad_body', 'A JSON body is required.'); return; }
  try {
    sendJson(res, 200, publicShare(setShareAccess(params.id ?? '', b.access)));
  } catch (e) {
    if (e instanceof ShareError) { sendError(res, e.status, e.code, e.message); return; }
    throw e;
  }
}

export async function handleShareClose(req: IncomingMessage, res: ServerResponse, params: Record<string, string>): Promise<void> {
  noStore(res);
  if (!requireLocalDesktop(req, res)) { req.resume(); return; }
  const b = await parseJsonBody(req).catch(() => null);
  const reason = b?.via === 'cli' ? 'cli' : 'owner';
  const id = params.id ?? '';
  if (id === 'all') {
    await closeAllShares(reason);
    sendJson(res, 200, { ok: true, shares: listShares() });
    return;
  }
  if (!getShare(id)) { sendError(res, 404, 'not_found', 'No such live link.'); return; }
  await closeShare(id, reason);
  const s = getShare(id);
  sendJson(res, 200, { ok: true, ...(s ? { share: publicShare(s) } : {}) });
}

function shareFailure(res: ServerResponse, e: unknown): void {
  if (e instanceof ShareError) { sendError(res, e.status, e.code, e.message); return; }
  throw e;
}

/** C7 "Linki yenile": the owner's page gets the new link; the CLI (`shares renew`) only the fact. */
export async function handleShareRenew(req: IncomingMessage, res: ServerResponse, params: Record<string, string>): Promise<void> {
  noStore(res);
  if (!requireLocalDesktop(req, res)) { req.resume(); return; }
  req.resume();
  try {
    const { link } = renewShare(params.id ?? '');
    sendJson(res, 200, fromOwnerPage(req) ? { link } : { ok: true });
  } catch (e) { shareFailure(res, e); }
}

/** C7 "Çıkar": one guest device's sessions and tickets revoked, its sockets cut. */
export async function handleShareGuestRevoke(req: IncomingMessage, res: ServerResponse, params: Record<string, string>): Promise<void> {
  noStore(res);
  if (!ownerOnly(req, res)) { req.resume(); return; }
  req.resume();
  const chain = params.chain ?? '';
  if (!/^[A-Za-z0-9_-]{12}$/.test(chain)) { sendError(res, 400, 'bad_chain', 'Give a device from the share sheet.'); return; }
  try {
    if (!revokeShareGuest(params.id ?? '', chain)) { sendError(res, 404, 'not_found', 'No such device on this link.'); return; }
    res.writeHead(204, { 'Content-Length': '0' });
    res.end();
  } catch (e) { shareFailure(res, e); }
}

/** A fixed link's new password (drawing B "Değiştir"): the owner's page only. */
export async function handleSharePassword(req: IncomingMessage, res: ServerResponse, params: Record<string, string>): Promise<void> {
  noStore(res);
  if (!ownerOnly(req, res)) { req.resume(); return; }
  const b = await parseJsonBody(req);
  if (!b) { sendError(res, 400, 'bad_body', 'A JSON body is required.'); return; }
  try {
    sendJson(res, 200, publicShare(await setSharePassword(params.id ?? '', b.password)));
  } catch (e) { shareFailure(res, e); }
}

export function registerShareRoutes(router: Router): void {
  router.get('/api/shares', handleShareList);
  router.post('/api/shares', handleShareCreate);
  router.post('/api/shares/:id/reveal', handleShareReveal);
  router.post('/api/shares/:id/access', handleShareAccess);
  router.post('/api/shares/:id/close', handleShareClose);
  router.post('/api/shares/:id/renew', handleShareRenew);
  router.post('/api/shares/:id/password', handleSharePassword);
  router.post('/api/shares/:id/guests/:chain/revoke', handleShareGuestRevoke);
}
