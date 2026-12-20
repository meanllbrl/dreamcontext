import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { useApi, useVaultId } from '../../../context/VaultContext';
import { keepChatTranscript, readKeptChatTranscript } from './superKept';
import { usePhoneKeepVersion } from '../../../lib/phoneKeep';
import { useAgentModelConfig } from '../../../hooks/useAgentCapabilities';
import { FALLBACK_MODEL_CONFIG } from '../../../lib/agentComposer';
import { ChatPaneHost, type ChatSurfaceActions } from '../ChatPaneHost';
import type { HistoryEntry } from '../chatSession';
import { createTranscriptSession } from '../transcriptSession';
import { useI18n } from '../../../context/I18nContext';
import { pollMs } from '../../../lib/windowActivity';
import { foldHistory, withSince, type HistoryWire } from '../chat/teammates';

const noop = () => { /* a finished child: the pane offers nothing to act on */ };
const ACTIONS: ChatSurfaceActions = {
  changeModel: noop, changeEffort: noop, continueInTerminal: noop, resumeChat: noop,
  changePermissionMode: noop, changeMode: noop, changeAccount: noop, handoffToDevelop: noop,
  openAppPage: noop, signIn: async () => { /* nothing to sign in */ },
};

/** How often a running job's transcript is read again. */
const LIVE_REFRESH_MS = 4_000;

/** A child's saved transcript, re-read while it runs. One query, whoever reads it. */
export function useChildHistory(claudeId: string, live: boolean, enabled = true) {
  const api = useApi();
  const { vault } = useVaultId();
  // The rev the held items came from, kept WITH them: a poll that names it gets `unchanged` and the
  // same array back, so the pane does not load again (plan canli-veri-katmani C12).
  const held = useRef<{ id: string; rev: string | null; items: HistoryEntry[] } | null>(null);
  // The phone's kept copies land beside the first frame (lib/phoneKeep.ts): re-render then, so a
  // pane opened before they landed shows its kept tail (placeholderData below) until the read.
  usePhoneKeepVersion();
  const keptItems = () => {
    const kept = vault ? readKeptChatTranscript(vault, claudeId) : null;
    return kept && !kept.appChat ? kept.items : undefined;
  };
  return useQuery({
    queryKey: ['super-child-transcript', claudeId],
    queryFn: async () => {
      const mine = held.current?.id === claudeId ? held.current : null;
      const r = await api.get<HistoryWire<HistoryEntry> & { appChat?: boolean }>(withSince(`/agent/chat-history?claudeId=${encodeURIComponent(claudeId)}`, mine?.rev ?? null));
      const next = foldHistory(mine, r);
      held.current = { id: claudeId, ...next };
      // An app chat's words are never kept: this pane has no app-chat rule to draw them under.
      if (vault && !r?.appChat && next.items !== mine?.items) keepChatTranscript(vault, claudeId, next.items);
      return next.items;
    },
    // What this window (on the phone: this phone, across reloads) saw last draws at once; the
    // read above replaces it (owner 2026-12-09: a sub-agent's history opens in under 1 s).
    initialData: keptItems,
    initialDataUpdatedAt: 0,
    placeholderData: keptItems,
    // A failed read is asked again on its own, slower each time, never given up: the kept copy
    // (or the loading line) stays meanwhile and says so. A refusal (4xx) is an answer: it shows
    // the failed line with its retry, never "loading" forever.
    retry: (_n: number, err: unknown) => {
      const status = (err as { status?: unknown })?.status;
      return !(typeof status === 'number' && status >= 400 && status < 500);
    },
    retryDelay: (n: number) => Math.min(30_000, 1000 * 2 ** n),
    enabled,
    staleTime: live ? 0 : 15_000,
    refetchInterval: live ? () => pollMs(LIVE_REFRESH_MS) : false,
  });
}

/**
 * A shown child with no live chat in this window (it finished and exited; a relaunch keeps it as
 * a dormant tab): its saved transcript, read only, in the same ChatPane a live child's card shows.
 * Read from disk through `/agent/chat-history` (the server resolves the account's projects
 * folder); no `claude` is started for it. The live chat takes the slot back the moment the child
 * runs again (`super resume`), because the card then has a session and draws the slot instead.
 */
export function ChildTranscript({ claudeId, live = false, foot, prepare, parked = false, endSlot, kept }: {
  claudeId: string;
  /** The job still runs on the Mac (the phone reads it from here): the transcript keeps refreshing. */
  live?: boolean;
  /** What stands under the transcript instead of "finished" (a team job's own composer). */
  foot?: 'own';
  /** What of the saved transcript is drawn (a run's steps leave out the composed prompt). */
  prepare?: (items: HistoryEntry[]) => HistoryEntry[];
  /** Parked under machine load, not finished: it reads like a live child (the same read-only
   *  line), since parking is never shown (owner 2026-11-03). */
  parked?: boolean;
  /** At the end of the transcript, with the pane's file opener (a run's document tile). Stable. */
  endSlot?: (ctx: { openFile: (path: string) => void }) => ReactNode;
  /** The Super's conversation held until the server confirms its record (super/superKept.ts):
   *  its kept tail, drawn as it is with nothing read; `null` = held with no tail kept (read from
   *  the server). Either way it reads silent, never "finished". */
  kept?: HistoryEntry[] | null;
}) {
  const modelConfig = useAgentModelConfig().data ?? FALLBACK_MODEL_CONFIG;
  const [session] = useState(() => createTranscriptSession(claudeId));
  const hostRef = useRef<HTMLDivElement>(null);
  const history = useChildHistory(claudeId, live, !kept);
  const held = kept !== undefined;
  const data = kept ?? history.data;
  useEffect(() => { if (data) session.load(prepare ? prepare(data) : data); }, [data, session, prepare]);
  // The job just ended: its last lines landed after the last refresh.
  const wasLive = useRef(live);
  const refetch = history.refetch;
  useEffect(() => {
    if (wasLive.current && !live) void refetch();
    wasLive.current = live;
  }, [live, refetch]);
  useEffect(() => () => session.dispose(), [session]);
  useLayoutEffect(() => {
    const el = hostRef.current;
    if (el && session.container.parentElement !== el) el.appendChild(session.container);
    return () => { if (el && session.container.parentElement === el) el.removeChild(session.container); };
  }, [session]);
  const pane = useMemo(() => (
    <ChatPaneHost
      session={session}
      actions={ACTIONS}
      modelConfig={modelConfig}
      model={modelConfig.defaultModel}
      effort={modelConfig.defaultEffort}
      mode={session.mode}
      permissionMode="auto"
      canSignInInApp={false}
      signInCommand="claude auth login"
      // A run's steps are nobody's chat to write in, and whatever stands under them is the host's.
      readOnly={foot === 'own' || held ? 'silent' : live || parked ? true : 'finished'}
      endSlot={endSlot}
    />
  ), [session, modelConfig, live, foot, parked, endSlot, held]);
  // A read-only transcript never draws a new chat's "Say something to start": until the history
  // is read the pane stays hidden behind a loading line, and an empty one says so (super-team.mjs T4).
  const { t } = useI18n();
  const loaded = !!data;
  // The kept copy is on screen and the Mac has not answered it yet (its reads keep failing).
  const keptOnly = !kept && loaded && history.dataUpdatedAt === 0 && history.failureCount > 0;
  const shown = prepare && data ? prepare(data) : data;
  const empty = loaded && (shown?.length ?? 0) === 0;
  return (
    <div className="super-slot" data-testid="super-child-transcript" data-loaded={loaded ? 'true' : 'false'}>
      {!loaded && (
        <div className="run-view-note" data-transcript-loading role={history.isError ? 'alert' : undefined}>
          <span>{t(history.isError ? 'aiteam.run.stepsFailed' : 'aiteam.history.loading')}</span>
          {history.isError && <button type="button" className="chat-feed-link" onClick={() => { void refetch(); }}>{t('aiteam.history.retry')}</button>}
        </div>
      )}
      {empty && <div className="run-view-note" data-transcript-empty>{t('aiteam.run.noSteps')}</div>}
      {keptOnly && <div className="run-view-note" role="status" data-transcript-kept>{t('chat.history.kept')}</div>}
      <div ref={hostRef} style={loaded && !empty ? { display: 'contents' } : { display: 'none' }}>
        {createPortal(pane, session.container)}
      </div>
    </div>
  );
}
