/**
 * The chat drawer's rows for projects this window has NOT mounted (D7): client fan-out over the
 * existing routes, no new route. Each project's own `ApiClient` sends its vault header.
 *
 * Read for a project that is not mounted (a mounted one publishes its own facts):
 *  - `GET /agent/sessions?summary=1`: tab count and the Super flag, never the drafts;
 *  - `GET /agents`, `/automations`, `/automations/threads` → `buildRoster`, members with work.
 *
 * Polls every 15 s (through `pollMs`) only while the drawer is on screen and the window
 * focused, at most `DRAWER_POLL_CAP` projects; the rest are read once when they expand.
 *
 * A folded project's row needs its Super Agent's marks and its Ekip row (plan-r10 1d): the same
 * summary (its `members`) and `GET /agents` (names, faces), under the same rule, for at most
 * `DRAWER_POLL_CAP` projects. Past the cap a row has no ring and no Ekip row.
 */
import { notePhotoVersions } from '../components/agents/photoVersions';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiClient } from '../api/client';
import type { AgentSummary } from './useAgents';
import type { AgentFeed, AutomationSummary } from './useAutomations';
import { buildRoster, type EkipIdentity, type EkipSummary, type TeamAgent } from '../components/aiteam/teamModel';
import {
  DRAWER_POLL_MS, fanoutTargets, fanoutWithMarks, foldedTargets, headlessRowsOf, type DrawerEkipFacts, type FanoutFacts,
} from '../components/layout/newshell/drawerModel';
import { moveBefore } from '../components/sleepy/chatWindows';
import { pollMs, useWindowActivity } from '../lib/windowActivity';
import { kindsOfEndpoints, onKindsMoved } from '../lib/changeFeedHub';

/** What a far project's fan-out row reads; a move in one of these re-reads that project. */
const FANOUT_KINDS = kindsOfEndpoints('/agent/sessions', '/agents', '/automations', '/automations/threads');
/** What a folded row's marks and Ekip read. */
const FOLDED_KINDS = kindsOfEndpoints('/agent/sessions', '/agents');

/**
 * Run `read(vault)` when the vault's `kinds` move (the change hub; the 15 s cadence only while
 * the hub is absent or failing). One read per vault at a time: a move that lands mid-read runs
 * one more read after it. Returns the cleanup.
 */
function readOnMoves(vaults: readonly string[], kinds: ReturnType<typeof kindsOfEndpoints>, read: (vault: string) => Promise<void>): () => void {
  let gone = false;
  const busy = new Set<string>();
  const again = new Set<string>();
  const run = (v: string) => {
    if (gone) return;
    if (busy.has(v)) { again.add(v); return; }
    busy.add(v);
    void read(v)
      .catch((err) => console.warn('[drawer] a project read failed:', err))
      .finally(() => {
        busy.delete(v);
        if (again.delete(v)) run(v);
      });
  };
  const offs = vaults.map((v) => onKindsMoved(kinds, v, () => run(v), pollMs(DRAWER_POLL_MS)));
  return () => { gone = true; for (const off of offs) off(); };
}

type SuperMarks = NonNullable<FanoutFacts['superMarks']>;

function marksOf(summary: { superWorking?: unknown; superAsking?: unknown; superWaiting?: unknown } | null): SuperMarks {
  const waiting = typeof summary?.superWaiting === 'number' && summary.superWaiting > 0 ? Math.floor(summary.superWaiting) : 0;
  return { working: typeof summary?.superWorking === 'number' ? summary.superWorking : 0, asking: summary?.superAsking === true, ...(waiting ? { waiting } : {}) };
}

/** The summary's `members`, each entry checked (another project's answer, read over the wire). */
export function membersOf(summary: { members?: unknown } | null): EkipSummary[] | undefined {
  if (!summary || !Array.isArray(summary.members)) return undefined;
  return summary.members.filter((m): m is EkipSummary => !!m && typeof m === 'object' && typeof (m as { slug?: unknown }).slug === 'string');
}

/** Who the members are: the agents' names, faces and scope. */
export function identitiesOf(agents: readonly (Pick<AgentSummary, 'slug' | 'title' | 'hasPhoto' | 'scope'> & { face?: AgentSummary['face'] })[]): EkipIdentity[] {
  return agents.map((a) => ({ slug: a.slug, title: a.title, hasPhoto: a.hasPhoto, global: a.scope === 'global', ...(a.face ? { face: a.face } : {}) }));
}

/** A folded project's marks and Ekip read; null when the summary read failed, so no old number
 *  stays on its row. */
export function readFoldedMarks(vault: string): Promise<{ marks: SuperMarks; ekip: DrawerEkipFacts } | null> {
  const api = new ApiClient(vault);
  return Promise.all([
    api.get<{ superWorking?: unknown; superAsking?: unknown; members?: unknown }>('/agent/sessions?summary=1'),
    api.get<{ agents: AgentSummary[] }>('/agents').then((r) => { notePhotoVersions(vault, 'agent', r.agents); return r.agents; }).catch(() => [] as AgentSummary[]),
  ]).then(([summary, agents]) => {
    const members = membersOf(summary);
    return { marks: marksOf(summary), ekip: members ? { members, identities: identitiesOf(agents) } : {} };
  }, () => null);
}

export async function readFanoutFacts(vault: string): Promise<FanoutFacts> {
  const api = new ApiClient(vault);
  const [summary, agents, automations, feed] = await Promise.all([
    api.get<{ tabs?: unknown; superOn?: unknown; perWindow?: unknown; superWorking?: unknown; superAsking?: unknown; members?: unknown }>('/agent/sessions?summary=1').catch(() => null),
    api.get<{ agents: AgentSummary[] }>('/agents').then((r) => { notePhotoVersions(vault, 'agent', r.agents); return r.agents; }).catch(() => []),
    api.get<{ automations: AutomationSummary[] }>('/automations').then((r) => { notePhotoVersions(vault, 'automation', r.automations); return r.automations; }).catch(() => []),
    api.get<AgentFeed>('/automations/threads').catch(() => null),
  ]);
  return {
    tabs: typeof summary?.tabs === 'number' ? summary.tabs : 0,
    superOn: summary?.superOn === true,
    superMarks: marksOf(summary),
    // The headless rule only: in-flight headless `team` jobs and a routine's question. The
    // Ekip row reads the summary's `members`.
    team: headlessRowsOf(buildRoster(agents as TeamAgent[], automations, feed)),
    ...(Array.isArray(summary?.perWindow) ? { windows: perWindowOf(summary.perWindow) } : {}),
    ...(membersOf(summary) ? { members: membersOf(summary), identities: identitiesOf(agents) } : {}),
  };
}

/** The summary's windows, each checked (the reply is another project's, read over the wire). */
export function perWindowOf(raw: unknown[]): NonNullable<FanoutFacts['windows']> {
  return raw.flatMap((w) => {
    if (!w || typeof w !== 'object') return [];
    const o = w as Record<string, unknown>;
    if (typeof o.id !== 'string' || typeof o.name !== 'string') return [];
    const chats = Array.isArray(o.chats) ? o.chats.flatMap((c: unknown) => {
      const x = c as Record<string, unknown> | null;
      return x && typeof x.id === 'string' && typeof x.title === 'string' ? [{ id: x.id, title: x.title, ...(x.shell === true ? { shell: true as const } : {}) }] : [];
    }) : undefined;
    return [{ id: o.id, name: o.name, tabs: typeof o.tabs === 'number' && o.tabs >= 0 ? o.tabs : 0, ...(chats ? { chats } : {}) }];
  });
}

export function useDrawerProjects(expanded: readonly string[], mounted: readonly string[], visible: boolean, folded: readonly string[] = [], hidden: readonly string[] = []): {
  facts: Record<string, FanoutFacts>;
  /** A window row of a project that is not mounted, dragged: the row moves now, the roster on
   *  disk follows, and a fresh read settles it (a refused write puts the row back). */
  moveWindow: (vault: string, id: string, before: string | null) => void;
} {
  const activity = useWindowActivity();
  const live = visible && activity.focused && !activity.hidden;
  const [facts, setFacts] = useState<Record<string, FanoutFacts>>({});
  const { poll, once } = useMemo(
    () => fanoutTargets(expanded, mounted, live),
    // Arrays by value: a parent re-render with the same names must not restart the polls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [expanded.join('\n'), mounted.join('\n'), live],
  );
  const readOnce = useRef(new Set<string>());
  const factsRef = useRef(facts);
  factsRef.current = facts;
  /** Drags per project: a read that began before the latest one holds the old order, so it
   *  must not land (the row would jump back, and the next drag would save from it). */
  const moves = useRef(new Map<string, number>());
  const movesOf = (v: string) => moves.current.get(v) ?? 0;
  const moveWindow = useCallback((vault: string, id: string, before: string | null) => {
    const far = factsRef.current[vault];
    if (!far?.windows) return;
    const windows = moveBefore(far.windows, id, before);
    const move = movesOf(vault) + 1;
    moves.current.set(vault, move);
    setFacts((prev) => (prev[vault] ? { ...prev, [vault]: { ...prev[vault], windows } } : prev));
    void new ApiClient(vault).put<unknown>('/agent/sessions/window-order', { order: windows.map((w) => w.id) })
      .catch((err) => console.warn('[drawer] a window order was not saved:', err))
      .then(() => readFanoutFacts(vault))
      .then((f) => { if (movesOf(vault) === move) setFacts((prev) => ({ ...prev, [vault]: f })); }, () => { /* each read degrades to empty */ });
  }, []);

  // Once: every far project not yet read (a project that expands while the drawer is hidden is
  // read when it shows).
  useEffect(() => {
    if (!visible) return;
    let gone = false;
    const started: string[] = [];
    const landed = new Set<string>();
    for (const v of [...poll, ...once]) {
      if (readOnce.current.has(v)) continue;
      readOnce.current.add(v);
      started.push(v);
      const seen = movesOf(v);
      void readFanoutFacts(v).then((f) => {
        landed.add(v);
        if (!gone && movesOf(v) === seen) setFacts((prev) => ({ ...prev, [v]: f }));
      }, () => { /* each read already degrades to empty; this keeps the chain quiet */ });
    }
    // A read cut short by a change (another project expanded, focus moved) is read again next time.
    return () => {
      gone = true;
      for (const v of started) if (!landed.has(v)) readOnce.current.delete(v);
    };
  }, [poll, once, visible]);

  // Then the capped few again whenever what their row reads moves (W2 C10: no timer while the
  // change hub answers).
  useEffect(() => {
    if (!poll.length) return undefined;
    let gone = false;
    const off = readOnMoves(poll, FANOUT_KINDS, (v) => {
      const seen = movesOf(v);
      return readFanoutFacts(v).then((f) => {
        if (!gone && movesOf(v) === seen) setFacts((prev) => ({ ...prev, [v]: f }));
      });
    });
    return () => { gone = true; off(); };
  }, [poll]);

  // A project collapsed or mounted: its reading may be re-done fresh next time.
  useEffect(() => {
    for (const v of [...readOnce.current]) {
      if (!expanded.includes(v) || mounted.includes(v)) readOnce.current.delete(v);
    }
  }, [expanded, mounted]);

  // The folded rows' marks: read at once while live, then again when their kinds move; only the
  // capped few are kept.
  const [marks, setMarks] = useState<Record<string, SuperMarks>>({});
  const [teams, setTeams] = useState<Record<string, DrawerEkipFacts>>({});
  const targets = useMemo(
    () => foldedTargets(folded, mounted, undefined, hidden),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [folded.join('\n'), mounted.join('\n'), hidden.join('\n')],
  );
  useEffect(() => {
    setMarks((prev) => (Object.keys(prev).every((v) => targets.includes(v))
      ? prev
      : Object.fromEntries(Object.entries(prev).filter(([v]) => targets.includes(v)))));
    if (!live || !targets.length) return undefined;
    let gone = false;
    void Promise.all(targets.map((v) => readFoldedMarks(v).then((m) => [v, m] as const))).then((pairs) => {
      if (gone) return;
      const got = pairs.filter((pair): pair is readonly [string, { marks: SuperMarks; ekip: DrawerEkipFacts }] => pair[1] !== null);
      setMarks(Object.fromEntries(got.map(([v, r]) => [v, r.marks])));
      setTeams(Object.fromEntries(got.map(([v, r]) => [v, r.ekip])));
    });
    const off = readOnMoves(targets, FOLDED_KINDS, (v) => readFoldedMarks(v).then((r) => {
      if (gone) return;
      // A failed read drops the row's marks, so no old number stays on it.
      setMarks((prev) => {
        const { [v]: _old, ...rest } = prev;
        return r ? { ...rest, [v]: r.marks } : rest;
      });
      setTeams((prev) => {
        const { [v]: _old, ...rest } = prev;
        return r ? { ...rest, [v]: r.ekip } : rest;
      });
    }));
    return () => { gone = true; off(); };
  }, [targets, live]);

  const merged = useMemo(
    () => fanoutWithMarks(facts, marks, folded, teams),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [facts, marks, teams, folded.join('\n')],
  );
  return { facts: merged, moveWindow };
}
