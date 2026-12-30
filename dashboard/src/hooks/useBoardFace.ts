/**
 * Which face a whiteboard has where it is SHOWN (plan tasarimi-dogru-ac C9), asked at every door:
 * a design with screens is Studio's viewer on the new and changed ones, the design system its
 * Components, anything else the canvas. The board's own role answers, so a card saved before this
 * and a board named by an older skill text land right too.
 *
 * Asked once per door: looking at a screen marks it seen, and a set read again would empty itself
 * under him. The Whiteboard page, Studio's canvas and "Open in canvas" never ask: they are the canvas.
 */
import { useQuery } from '@tanstack/react-query';
import type { ApiClient } from '../api/client';
import { useApi, useVault } from '../context/VaultContext';
import { SCREEN_KEY_RE, boardCardFields, type DesignShown } from '../lib/designShown';

export type BoardFace =
  /** Asked, not answered yet. */
  | { kind: 'asking' }
  | { kind: 'design'; slug: string; title?: string; screens: DesignShown[] }
  | { kind: 'system'; slug: string }
  | { kind: 'board' };

const BOARD: BoardFace = { kind: 'board' };
const ASKING: BoardFace = { kind: 'asking' };

/** The answer of `GET /design/changes/<slug>` as a face. */
export function faceOf(slug: string, raw: unknown): BoardFace {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { role?: unknown; title?: unknown; screens?: unknown };
  if (r.role === 'system') return { kind: 'system', slug };
  // An empty flow opens its canvas: there is nothing else to look at.
  const design = r.role === 'flow' ? boardCardFields({ design: { screens: r.screens } }).design : undefined;
  return design ? { kind: 'design', slug, screens: design.screens, ...(typeof r.title === 'string' ? { title: r.title } : {}) } : BOARD;
}

const facePath = (slug: string, keys: readonly string[]) => `/design/changes/${encodeURIComponent(slug)}${keys.length ? `?screens=${encodeURIComponent(keys.join(','))}` : ''}`;

/** The same question outside a component (a click that must choose between two viewers). */
export async function askBoardFace(api: ApiClient, slug: string): Promise<BoardFace> {
  try { return faceOf(slug, await api.get<unknown>(facePath(slug, []))); } catch { return BOARD; }
}

/** The screens an embed names after its board's path: `<flow>.excalidraw.md#<screen>,<screen>`. */
export function namedScreens(path: string): string[] {
  const at = path.indexOf('#');
  return at < 0 ? [] : path.slice(at + 1).split(',').map((k) => k.trim()).filter((k) => SCREEN_KEY_RE.test(k));
}

/** `design`: the screens the card itself carries (the open chose them); nothing is asked then. */
export function useBoardFace(slug: string | null, opts: { design?: { screens: DesignShown[] }; keys?: readonly string[] } = {}): BoardFace {
  const api = useApi();
  const { vault } = useVault();
  const keys = opts.keys ?? [];
  const own = !!opts.design?.screens.length;
  const q = useQuery({
    queryKey: ['board-face', vault ?? '', slug, keys.join(',')],
    queryFn: () => api.get<unknown>(facePath(slug!, keys)),
    enabled: !!slug && !own,
    // One answer for as long as the door stands open, a new one for the next door.
    staleTime: Infinity, gcTime: 0, retry: 1, refetchInterval: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
    select: (raw) => faceOf(slug!, raw),
  });
  if (!slug) return BOARD;
  if (own) return { kind: 'design', slug, screens: opts.design!.screens };
  // An older server or an app chat that may not read designs: the canvas, as before.
  return q.data ?? (q.isError ? BOARD : ASKING);
}
