import type { ApiClient } from '../../../api/client';
import { boardCardFields, type BoardFocus, type DesignShown } from '../../../lib/designShown';
import type { PanelBrowserAnswer } from '../super/superApi';

/**
 * A normal chat's right panel, as the window holds it (task
 * normal-sohbet-super-in-sag-panelini-paylasir, plan C5): the stage the server pushes down the
 * chat's own socket (`_meta` `chat_panel`, src/server/chat-panel.ts) and reads back after a
 * reconnect (`GET /api/chat-panel/state`), kept OUT of the conversation model like the browser's
 * frames (browserLiveStore.ts): only the panel listens.
 *
 * Keyed by the conversation's pin id (`session.claudeId`), the key the server's window token
 * names. What the window shows (which tab, closed tabs) is the window's: closed presentation ids
 * live per chat in this Mac's storage, pruned to the ids the stage still has.
 */

export type ChatPanelCardKind = 'image' | 'pdf' | 'video' | 'html' | 'md' | 'board';

export interface ChatPanelCard {
  path: string; kind: ChatPanelCardKind; title: string;
  /** A design's screens, or the place a plain board opens at (the Super card's own two fields). */
  design?: { screens: DesignShown[] }; focus?: BoardFocus;
}

export interface ChatPanelPresentation {
  id: string;
  title: string;
  cards: ChatPanelCard[];
  layout?: 'spotlight' | 'compare' | 'filmstrip';
  at: number;
}

export interface ChatPanelStage {
  presentations: ChatPanelPresentation[];
  browserAt: number;
  browserUrl?: string;
}

const KINDS = new Set<string>(['image', 'pdf', 'video', 'html', 'md', 'board']);
const LAYOUTS = new Set<string>(['spotlight', 'compare', 'filmstrip']);
const ID_RE = /^p-[0-9a-f]{10}$/;

/** A stage off the wire, or null when it is not one (a frame from an older server). */
export function readStage(raw: unknown): ChatPanelStage | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.presentations)) return null;
  const presentations: ChatPanelPresentation[] = [];
  for (const p of r.presentations) {
    if (!p || typeof p !== 'object') continue;
    const q = p as Record<string, unknown>;
    if (typeof q.id !== 'string' || !ID_RE.test(q.id) || typeof q.title !== 'string' || !Array.isArray(q.cards)) continue;
    const cards = q.cards.flatMap((c): ChatPanelCard[] => {
      const x = c as Record<string, unknown> | null;
      return x && typeof x.path === 'string' && typeof x.kind === 'string' && KINDS.has(x.kind) && typeof x.title === 'string'
        ? [{ path: x.path, kind: x.kind as ChatPanelCardKind, title: x.title, ...(x.kind === 'board' ? boardCardFields(x) : {}) }] : [];
    });
    if (!cards.length) continue;
    presentations.push({
      id: q.id, title: q.title, cards, at: typeof q.at === 'number' ? q.at : 0,
      ...(typeof q.layout === 'string' && LAYOUTS.has(q.layout) ? { layout: q.layout as ChatPanelPresentation['layout'] } : {}),
    });
  }
  return {
    presentations,
    browserAt: typeof r.browserAt === 'number' ? r.browserAt : 0,
    ...(typeof r.browserUrl === 'string' ? { browserUrl: r.browserUrl } : {}),
  };
}

const stages = new Map<string, ChatPanelStage>();
const listeners = new Map<string, Set<(s: ChatPanelStage | null) => void>>();

function emit(key: string): void {
  const s = stages.get(key) ?? null;
  listeners.get(key)?.forEach((fn) => fn(s));
}

export function readChatPanel(key: string): ChatPanelStage | null {
  return stages.get(key) ?? null;
}

/** A `chat_panel` frame (or a state answer) for the chat `key`. False when it was not a stage. */
export function applyChatPanel(key: string, raw: unknown): boolean {
  const s = readStage(raw);
  if (!key || !s) return false;
  stages.set(key, s);
  emit(key);
  return true;
}

/** The files a transcript row names, as one presentation of their own. */
export interface RowFiles { id: string; title: string; paths: string[]; kinds: string[] }

const baseName = (p: string) => p.split('/').pop() || p;
const sameSetKey = (paths: readonly string[]) => [...paths].sort().join('\n');

/**
 * The presentation a row's Show brings back (D8): the stage's own by id, then one holding the same
 * files (presented again under a new id), else the row's files rebuilt in this window (the stage
 * went with a restart or a reopened chat). Never a different presentation; null only for a row
 * whose files the panel cannot draw.
 */
export function presentationForRow(row: RowFiles, have: readonly ChatPanelPresentation[]): { p: ChatPanelPresentation; restored: boolean } | null {
  const byId = have.find((p) => p.id === row.id);
  if (byId) return { p: byId, restored: false };
  const key = sameSetKey(row.paths);
  const bySet = [...have].reverse().find((p) => sameSetKey(p.cards.map((c) => c.path)) === key);
  if (bySet) return { p: bySet, restored: false };
  if (!ID_RE.test(row.id) || row.paths.length !== row.kinds.length) return null;
  const cards: ChatPanelCard[] = [];
  for (const [i, path] of row.paths.entries()) {
    const kind = row.kinds[i];
    if (!KINDS.has(kind)) return null;
    cards.push({ path, kind: kind as ChatPanelCardKind, title: baseName(path) });
  }
  return cards.length ? { p: { id: row.id, title: row.title, cards, at: Date.now() }, restored: true } : null;
}

const resyncs = new Map<string, Set<() => void>>();

/**
 * The chat's socket was bound again (a reattach after sleep, a network blip, a locked phone):
 * pushes made while it was down never arrived, so its panel reads the stage again (C5).
 */
export function noteChatPanelReattach(key: string): void {
  resyncs.get(key)?.forEach((fn) => fn());
}

export function subscribeChatPanelResync(key: string, fn: () => void): () => void {
  let set = resyncs.get(key);
  if (!set) { set = new Set(); resyncs.set(key, set); }
  set.add(fn);
  return () => {
    const live = resyncs.get(key);
    if (!live) return;
    live.delete(fn);
    if (live.size === 0) resyncs.delete(key);
  };
}

/** The chat's session is gone (its pane closed): its stage goes with it. */
export function dropChatPanel(key: string): void {
  if (!stages.delete(key)) return;
  emit(key);
}

export function subscribeChatPanel(key: string, fn: (s: ChatPanelStage | null) => void): () => void {
  let set = listeners.get(key);
  if (!set) { set = new Set(); listeners.set(key, set); }
  set.add(fn);
  return () => {
    const live = listeners.get(key);
    if (!live) return;
    live.delete(fn);
    if (live.size === 0) listeners.delete(key);
  };
}

/** The stage after a mount or a reconnect (C5). A failure keeps what the window has. */
export async function fetchChatPanel(api: ApiClient, key: string): Promise<void> {
  try {
    const r = await api.get<{ ok?: boolean; stage?: unknown }>(`/chat-panel/state?chat=${encodeURIComponent(key)}`);
    if (r && typeof r === 'object') applyChatPanel(key, r.stage);
  } catch { /* the next push brings it */ }
}

/** `POST /api/chat-panel/browser`: the owner drives this chat's browser from its Browser tab (C4). */
export async function postChatBrowser(api: ApiClient, key: string, body: Record<string, unknown>): Promise<PanelBrowserAnswer | null> {
  try {
    const r = await api.ownerPost<PanelBrowserAnswer>('/chat-panel/browser', { ...body, chat: key });
    return r && typeof r === 'object' ? r : null;
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    return { ok: false, error: typeof code === 'string' ? code : 'unreachable' };
  }
}

// ─── The window's own memory: closed tabs ───────────────────────────────────

const closedKey = (key: string) => `dc.chatPanel.closed.${key}`;

export function readClosed(key: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(closedKey(key)) ?? '[]') as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && ID_RE.test(x)) : []);
  } catch { return new Set(); }
}

/** Store the closed ids the stage still has; none left removes the key (it never outlives them). */
export function writeClosed(key: string, closed: ReadonlySet<string>, stage: ChatPanelStage | null): void {
  try {
    const live = new Set((stage?.presentations ?? []).map((p) => p.id));
    const keep = [...closed].filter((id) => live.has(id));
    if (keep.length) localStorage.setItem(closedKey(key), JSON.stringify(keep));
    else localStorage.removeItem(closedKey(key));
  } catch { /* private mode: the window forgets on reload */ }
}

/** Test seam. */
export function __resetChatPanelForTests(): void {
  stages.clear();
  listeners.clear();
}
