/**
 * Live links from the owner's screens (tunel-paylasim C4, D8). Opening a link and reading it back
 * are the owner's own click (`ownerPost`, the key only the shell holds); the list never carries a
 * link, token or password; closing is a plain local call.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import type { ApiClient } from '../api/client';

export type ShareKind = 'app' | 'board';
/** `closed`: a fixed App link the owner closed; its token, password and guests are kept (app-sabit-pwa D5). */
export type ShareState = 'starting' | 'open' | 'closing' | 'broken' | 'closed';
export type ShareStage = 'download' | 'tunnel' | 'probe' | 'copy';
/** What a board link's guests may do (wb-paylasim-yetki D1); an app link is always `view`. */
export type ShareAccess = 'view' | 'comment' | 'edit';

/** `GET /api/shares` row (server `PublicShare`). */
export interface LiveShare {
  id: string;
  kind: ShareKind;
  vault: string;
  slug: string;
  name: string;
  state: ShareState;
  stage: ShareStage | null;
  error?: string;
  people: number;
  /**
   * A board: the connected guests' names (plain text, shown with the guest label). A fixed App
   * link (app-sabit-pwa C7): the devices that hold it, only chains that came back.
   */
  guests: Array<string | ShareDevice>;
  access: ShareAccess;
  password: boolean;
  /** The plain password is still in memory, so the reveal carries it (D7); false after a restart. */
  passwordShown?: boolean;
  /** The link is the App's permanent `https://<slug>-<key>.dreamcontext.app/k/…` (D1); false = today's quick link. */
  fixed?: boolean;
  /** `edge_unreachable`: a fixed link whose address is coming back (D13); else a quick App link's fallback reason. */
  reason?: string;
  ai: boolean;
  openedAt: string;
  /** The board's copy while the Mac sleeps (tahta-uyku-kopya C1-WIRE); an older server sends none. */
  copy?: ShareCopy;
}

/** One device of a fixed App link (C7): its session chain, its label ("iPhone · ilk 3 Ara · ana ekranda"), its last visit (ISO). */
export interface ShareDevice { chain: string; label: string; lastSeen: string }

/** C1-WIRE `PublicShare.copy`. */
export type CopyState = 'off' | 'starting' | 'ok' | 'pushing' | 'budget' | 'error' | 'fallback';
export type EdgeError = 'token_format' | 'token_scope' | 'token_multi_account' | 'foreign_worker' | 'cloudflare_unreachable' | 'not_protected' | 'budget' | 'edge_exhausted' | 'not_connected';
export interface ShareCopy { on: boolean; state: CopyState; savedAt?: number; error?: EdgeError }

export interface OpenShareInput { kind: ShareKind; vault: string; slug: string; password?: string | null; ai?: boolean; access?: ShareAccess; copy?: boolean }

/** `GET /api/shares/edge` (C1-WIRE): never the key, the account id or the storage id. */
export interface EdgeStatus {
  connected: boolean;
  protected: boolean;
  unprotected?: string[];
  account?: { name: string };
  address?: string;
  version?: string;
  usage: { writes: number; day: string };
  lastError?: EdgeError;
  pendingRevokes: Array<{ board: string; since: number }>;
}

export const EDGE_STATUS_KEY = ['shares-edge'] as const;

/** The Cloudflare connection the board sheet shows; asked when the sheet opens (D23: the health). */
export function useEdgeStatus(enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: EDGE_STATUS_KEY,
    queryFn: () => api.get<EdgeStatus>('/shares/edge'),
    enabled,
    staleTime: 2_000,
    refetchInterval: (q) => ((q.state.data as EdgeStatus | undefined)?.pendingRevokes.length ? 5_000 : false),
  });
}

/** The owner pastes his Cloudflare key in the sheet (D10): his own page only, never an agent. */
export function connectEdge(api: ApiClient, token: string): Promise<EdgeStatus> {
  return api.ownerPost('/shares/edge/connect', { token });
}

export function disconnectEdge(api: ApiClient): Promise<EdgeStatus> {
  return api.post('/shares/edge/disconnect', {});
}

export const LIVE_SHARES_KEY = ['live-shares'] as const;

/** Every live link of this Mac (all projects). Fast while one is starting, slow otherwise. */
export function useLiveShares() {
  const api = useApi();
  return useQuery({
    queryKey: LIVE_SHARES_KEY,
    queryFn: async () => (await api.get<{ shares: LiveShare[] }>('/shares')).shares ?? [],
    refetchInterval: (q) => {
      const rows = (q.state.data ?? []) as LiveShare[];
      if (rows.some((s) => s.state === 'starting' || s.state === 'closing')) return 1_000;
      // No live link: a slow check only (one is started from this Mac's own windows, which
      // refresh this key themselves; W2 C12).
      return rows.length ? 4_000 : 60_000;
    },
    staleTime: 500,
  });
}

export function openLiveShare(api: ApiClient, input: OpenShareInput): Promise<LiveShare & { existing: boolean }> {
  return api.ownerPost('/shares', input);
}

/** The reveal (D8, C7): the link, the password while it is still in memory, a fixed link's host. */
export interface ShareSecret { link: string; password?: string; host?: string }

export function revealLiveShare(api: ApiClient, id: string): Promise<ShareSecret> {
  return api.ownerPost(`/shares/${encodeURIComponent(id)}/reveal`, {});
}

/** "Linki yenile" (D5): a new token; every guest and their install tickets are out; the password stays. */
export function renewLiveShare(api: ApiClient, id: string): Promise<{ link: string }> {
  return api.ownerPost(`/shares/${encodeURIComponent(id)}/renew`, {});
}

/**
 * "Çıkar" (D5): one device's session chain and its tickets revoked. The route answers `204` with
 * no body; the client reads every 2xx as JSON, so the empty body's parse error (raised only after
 * a 2xx: a refusal is a `RequestError`) is the success it is. Every other error goes up.
 */
export async function revokeShareDevice(api: ApiClient, id: string, chain: string): Promise<void> {
  try {
    await api.ownerPost(`/shares/${encodeURIComponent(id)}/guests/${encodeURIComponent(chain)}/revoke`, {});
  } catch (e) {
    if (e instanceof SyntaxError) return;
    throw e;
  }
}

/**
 * "Değiştir" after a restart (drawing B): a new password for the open fixed link; whoever is in
 * stays in. NOT in plan C7: the server route is asked of the wiring lane (see the L3 report).
 */
export function changeSharePassword(api: ApiClient, id: string, password: string): Promise<unknown> {
  return api.ownerPost(`/shares/${encodeURIComponent(id)}/password`, { password });
}

/** The owner changes an open board link's level; it applies to every connected guest at once (D6). */
export function setShareAccess(api: ApiClient, id: string, access: ShareAccess): Promise<LiveShare> {
  return api.ownerPost(`/shares/${encodeURIComponent(id)}/access`, { access });
}

/** One guest round on a board (server `GET /api/whiteboards/:slug/guest-changes`). */
export interface GuestRound {
  share: string;
  round: number;
  names: string[];
  /** Shapes the guests added or changed in this round. */
  count: number;
  /** When the round began. */
  at: string;
  undone: boolean;
  /** Its link is still open (the sheet offers it; the board's top row offers the closed ones). */
  open: boolean;
}

export const guestChangesKey = (vault: string, slug: string) => ['guest-changes', vault, slug] as const;

/** A board's guest rounds younger than 30 days, read through the board's own project. */
export function fetchGuestChanges(api: ApiClient, slug: string): Promise<GuestRound[]> {
  return api.get<{ rounds: GuestRound[] }>(`/whiteboards/${encodeURIComponent(slug)}/guest-changes`).then((r) => r.rounds ?? []);
}

/** "Undo all" of one guest round; what someone changed since is left and named. */
export function undoGuestRound(api: ApiClient, slug: string, share: string, round: number): Promise<{ undone: number; skipped: string[]; skippedLabels: string[] }> {
  return api.post(`/whiteboards/${encodeURIComponent(slug)}/guest-undo`, { share, round });
}

export function closeLiveShare(api: ApiClient, id: string): Promise<unknown> {
  return api.post(`/shares/${encodeURIComponent(id)}/close`, {});
}

export function closeAllLiveShares(api: ApiClient): Promise<unknown> {
  return api.post('/shares/all/close', {});
}

/** Re-read the list now (after an open or a close). */
export function useRefreshShares(): () => void {
  const qc = useQueryClient();
  return () => { void qc.invalidateQueries({ queryKey: LIVE_SHARES_KEY }); };
}
