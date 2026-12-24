/**
 * The agent surface's roster PUT protocol, as PURE decisions (AgentSurface calls these;
 * `tests/unit/handsfree-roster-rehydrate.test.ts` covers them).
 *
 * The stored roster carries a `generation`. Every PUT names the generation it was based on
 * (`baseGeneration`); a stale one gets 409 `roster_stale`, and the surface then RE-HYDRATES
 * from the stored roster instead of sending its old body again.
 */

/** The PUT body: the payload plus the generation it was based on (omitted before any GET). */
export function withBaseGeneration<T extends object>(payload: T, generation: number | undefined): T & { baseGeneration?: number } {
  return generation === undefined ? payload : { ...payload, baseGeneration: generation };
}

/** The generation a GET (or a PUT's 200) answered, or undefined for a server without one. */
export function generationOf(body: unknown): number | undefined {
  const g = (body as { generation?: unknown } | null)?.generation;
  return typeof g === 'number' && Number.isInteger(g) && g >= 0 ? g : undefined;
}

export type PutOutcome =
  | { kind: 'adopt'; generation: number | undefined }
  /** 409 roster_stale: re-hydrate from the stored roster; the old body is NEVER re-sent. */
  | { kind: 'rehydrate' }
  /** Anything else (423 while away, a network error): best-effort, nothing to do now. */
  | { kind: 'ignore' };

export function putOutcome(r: { ok: true; body: unknown } | { ok: false; status: number; code: string }): PutOutcome {
  if (r.ok) return { kind: 'adopt', generation: generationOf(r.body) };
  if (r.status === 409 && r.code === 'roster_stale') return { kind: 'rehydrate' };
  return { kind: 'ignore' };
}

/** A tab on screen (only the fields this decision reads). */
export interface OpenTabLike { claudeId: string; title: string }
/** A stored roster entry (only the fields this decision reads). */
export interface SavedTabLike { sessionId?: string; title: string }

/**
 * What Mac mode's phone restores from its stored roster: ONLY the chats the Mac runs right now
 * (`live`, the `/agent/live-chats` answer), which the restore then adopts passively with no
 * spawn. A restore used to `--resume` every stored tab, so opening the phone started a `claude`
 * on the Mac for each chat it had ever opened (six at once in the owner's report, 2026-10-17,
 * the oldest from the day before) and listed them all as open. A stored tab that is not running
 * is never spawned: it stays a row of the phone's list ({@link stoppedOnPhone}) and opens only on
 * a tap. A draining conversation is not
 * adoptable, an entry with no conversation id has nothing to adopt, and `live: null` (the Mac
 * did not answer) restores nothing: the list still shows the Mac's running chats.
 */
export function phoneRestorable<S extends { sessionId?: string }>(
  saved: readonly S[],
  live: { chats: ReadonlyArray<{ conversationId: string }>; draining?: readonly string[] } | null,
): S[] {
  if (!live) return [];
  const draining = new Set(live.draining ?? []);
  const running = new Set(live.chats.map((c) => c.conversationId).filter((id) => !draining.has(id)));
  return saved.filter((m) => !!m.sessionId && running.has(m.sessionId));
}

/**
 * The stored tabs a phone restore leaves alone because the Mac runs no process for them, kept on
 * every save (`carriedUnrestored`) so the chat stays on the phone's list: an idle chat's process
 * ends by itself, and a reload used to drop the row and then delete it from the stored roster.
 * The row itself comes from the Mac (`live-chats` `tails`), so nothing is spawned here. Left out:
 * a run, a Super's mirror (its own row) and a chat the Mac says nobody ever wrote in.
 */
export function stoppedOnPhone<S extends { sessionId?: string; kind?: string }>(
  saved: readonly S[],
  live: { chats: ReadonlyArray<{ conversationId: string }>; tails?: Readonly<Record<string, { lastLine: string | null; updatedAt: number | null }>> },
  isMirror: (conversationId: string) => boolean,
): Array<S & { stopped: true }> {
  const restored = new Set(phoneRestorable(saved, live).map((m) => m.sessionId));
  return saved.flatMap((m) => {
    if (!m.sessionId || restored.has(m.sessionId) || m.kind === 'shell' || m.kind === 'automation' || isMirror(m.sessionId)) return [];
    const tail = live.tails?.[m.sessionId];
    return tail && !tail.lastLine && !tail.updatedAt ? [] : [{ ...m, stopped: true as const }];
  });
}

/**
 * The stored phone tabs a restore could not judge because the Mac did not answer
 * `live-chats`, carried on every save until a restore can: an unreachable Mac must not read as
 * "every chat closed", so a save never deletes their title, mode or agent (pattern
 * a-delete-is-never-inferred-from-absence). So do the chats that merely stopped
 * ({@link stoppedOnPhone}). Each conversation once; one now on screen is the
 * screen's to write; placement and the GET-only `bound` are dropped.
 */
export function carriedUnrestored<S extends { sessionId?: string; pane?: number; active?: boolean; bound?: boolean }>(
  unrestored: readonly S[],
  onScreen: ReadonlySet<string>,
): Omit<S, 'pane' | 'active' | 'bound'>[] {
  const seen = new Set<string>();
  const out: Omit<S, 'pane' | 'active' | 'bound'>[] = [];
  for (const m of unrestored) {
    if (!m.sessionId || onScreen.has(m.sessionId) || seen.has(m.sessionId)) continue;
    seen.add(m.sessionId);
    const { pane: _pane, active: _active, bound: _bound, ...entry } = m;
    out.push(entry);
  }
  return out;
}

/**
 * Merge the stored roster into the tabs on screen:
 *  - `fresh`: stored entries with no tab here yet (started on the phone, or restored on launch),
 *    each conversation at most once (no duplicate ids); entries without a conversation id pass;
 *  - `open`: the tabs on screen, every one KEPT (laptop-only tabs included), with the stored
 *    title adopted on a re-hydrate (a title renamed on the phone); null when nothing changed.
 */
export function mergeStoredRoster<O extends OpenTabLike, S extends SavedTabLike>(
  open: readonly O[],
  saved: readonly S[],
  o: { adoptTitles: boolean },
): { fresh: S[]; open: O[] | null } {
  const onScreen = new Set(open.map((m) => m.claudeId));
  const seen = new Set<string>();
  const fresh: S[] = [];
  for (const m of saved) {
    if (!m.sessionId) { fresh.push(m); continue; }
    if (onScreen.has(m.sessionId) || seen.has(m.sessionId)) continue;
    seen.add(m.sessionId);
    fresh.push(m);
  }
  if (!o.adoptTitles) return { fresh, open: null };
  const titles = new Map<string, string>();
  for (const m of saved) if (m.sessionId && !titles.has(m.sessionId)) titles.set(m.sessionId, m.title);
  const changed = open.some((m) => titles.has(m.claudeId) && titles.get(m.claudeId) !== m.title);
  return { fresh, open: changed ? open.map((m) => (titles.has(m.claudeId) ? { ...m, title: titles.get(m.claudeId) as string } : m)) : null };
}

/**
 * The stored settings, put back on the tabs the phone opened before its roster was read (a running
 * chat's row opens at once, `runsOnKeptFacts`): such a tab was made on the defaults, and its next
 * save would write those over the ones the chat runs on. What the tab already says for itself
 * stays, and so does a permission mode picked in it (`picked`, by tab id).
 */
export function withStoredSettings<O extends { id: string; claudeId: string; kind: string; bypass: boolean; mode?: string; agent?: string }>(
  open: readonly O[],
  saved: ReadonlyArray<{ sessionId?: string; kind?: string; bypass: boolean; mode?: O['mode']; agent?: string }>,
  picked: ReadonlySet<string>,
): O[] {
  return open.map((m) => {
    const s = m.kind === 'chat' ? saved.find((x) => x.kind === 'chat' && x.sessionId === m.claudeId) : undefined;
    if (!s) return m;
    const mode = m.mode ?? s.mode;
    const agent = m.agent ?? s.agent;
    return { ...m, bypass: picked.has(m.id) ? m.bypass : s.bypass, ...(mode ? { mode } : {}), ...(agent ? { agent } : {}) };
  });
}

/** A roster entry a seed opens (the surface's `SavedMeta` shape, kind chat). */
export interface SeedMeta { title: string; bypass: boolean; minimized: boolean; size: number; sessionId: string; kind: 'chat'; pane: number; active?: boolean; tool?: 'codex' | 'antigravity'; model?: string }

/** A Mac window tab as `GET /api/agent/sessions?of=desktop` gives it (agent-sessions.ts). */
export interface DesktopSeedTab { title: string; sessionId: string; pane: number; kind: 'agent' | 'chat'; bypass: boolean; active?: true; tool?: 'codex' | 'antigravity'; model?: string }

/** The Mac window's tabs as roster entries a restore opens (D3): chats, in their panes, with the
 *  Mac tab's own bypass (a respawn never takes the remote's default). */
export function seededRoster(tabs: readonly DesktopSeedTab[]): SeedMeta[] {
  return tabs
    .filter((x) => x && typeof x.sessionId === 'string' && typeof x.title === 'string')
    .map((x) => ({
      title: x.title, bypass: x.bypass === true, minimized: false, size: 1, sessionId: x.sessionId, kind: 'chat' as const,
      pane: typeof x.pane === 'number' ? x.pane : 0, ...(x.active ? { active: true } : {}), ...(x.tool === 'codex' || x.tool === 'antigravity' ? { tool: x.tool } : {}), ...(typeof x.model === 'string' && x.model ? { model: x.model } : {}),
    }));
}
