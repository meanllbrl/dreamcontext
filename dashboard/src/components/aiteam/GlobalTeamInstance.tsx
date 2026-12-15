import { useCallback, useEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { VaultProvider } from '../../context/VaultContext';
import { ProjectProvider } from '../../context/ProjectContext';
import { I18nProvider, useI18n } from '../../context/I18nContext';
import { createInstanceQueryClient, registerInstanceClient, setInstanceActive } from '../../lib/instanceQueryClient';
import { useChangeFeed } from '../../hooks/useChangeFeed';
import { api } from '../../api/client';
import { GLOBAL_TEAM_VAULT, type ManageMembersDetail } from '../../lib/openAgents';
import { AgentSurface } from '../sleepy/AgentSurface';
import { OpenAgentsBridge } from '../../ProjectInstance';
import { MemberEditProvider } from './member/MemberEditProvider';
import { ManageMembersModal } from './ManageMembersModal';

type Phase = { kind: 'preparing' } | { kind: 'ready' } | { kind: 'failed'; why: string };

/** The Global team window's home route (plan ekip-penceresi-v2, C5 G4): every open repairs it. */
export async function openGlobalHome(): Promise<void> {
  await api.post<{ ready: boolean }>('/global-team/open', {});
}

/**
 * The Global team window (plan ekip-penceresi-v2, C6): the same list + chat as a project's Team,
 * over the hidden machine vault `__global__` (the general chat, no project). Its own query cache,
 * bus, open bridge and edit gate, like a project instance; the stage is `AgentSurface` in
 * members-only mode. The window never becomes the window's `activeVault` (that feeds layout prefs
 * and the drawer): it is in front while `shown`, and the project instances stand down then.
 *
 * Every open first calls the home's open route, which prepares (or repairs) the home; the first
 * time that takes a moment ("Preparing Global team…"), and a failure says why, with Try again.
 */
export function GlobalTeamInstance({ shown, nonce, onExit }: {
  shown: boolean;
  /** Bumped by every Global team press: the list lands again (Decision 8). */
  nonce: number;
  /** Esc in the list, and the window's own way back: the project it was opened from. */
  onExit(): void;
}) {
  const { t } = useI18n();
  const clientRef = useRef<QueryClient | null>(null);
  if (clientRef.current === null) clientRef.current = createInstanceQueryClient();
  const queryClient = clientRef.current;
  const busRef = useRef<EventTarget | null>(null);
  if (busRef.current === null) busRef.current = new EventTarget();
  const bus = busRef.current;

  const [phase, setPhase] = useState<Phase>({ kind: 'preparing' });
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!shown) return undefined;
    let live = true;
    if (!ready) setPhase({ kind: 'preparing' });
    openGlobalHome().then(
      () => { if (!live) return; setReady(true); setPhase({ kind: 'ready' }); },
      (err: unknown) => {
        if (!live) return;
        // Once it opened in this window, a later repair that fails leaves the chats in place.
        if (ready) return;
        setPhase({ kind: 'failed', why: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => { live = false; };
  }, [shown, nonce, attempt]); // eslint-disable-line react-hooks/exhaustive-deps -- once per open

  useEffect(() => registerInstanceClient(queryClient), [queryClient]);
  useChangeFeed(queryClient, 'global');
  useEffect(() => { setInstanceActive(queryClient, shown && ready); }, [queryClient, shown, ready]);

  // The list's request: every Global team press lands again; an in-window request (New global
  // member, a deep link) lands where C2's table says.
  const seq = useRef(0);
  const [focus, setFocus] = useState<ManageMembersDetail & { nonce: number }>({ nonce: 0 });
  useEffect(() => { seq.current += 1; setFocus({ nonce: seq.current }); }, [nonce]);
  const onManage = useCallback((detail: ManageMembersDetail) => {
    seq.current += 1;
    setFocus({ ...detail, nonce: seq.current });
  }, []);
  const memberOnly = useRef({ onNoMember: () => { seq.current += 1; setFocus({ nonce: seq.current }); } }).current;

  return (
    <div className="project-instance global-team-instance" data-instance="global-team" data-instance-vault={GLOBAL_TEAM_VAULT}
      data-shell="new" data-active={shown ? 'true' : undefined} hidden={!shown} inert={!shown} data-testid="global-team-instance">
      {!ready && (
        <div className="gt-prep" role="status" data-testid="global-team-prep">
          {phase.kind === 'failed' ? (
            <>
              <p className="tw-error">{t('aiteam.window.globalFailed').replace('{why}', phase.why)}</p>
              <button type="button" className="tw-btn" onClick={() => setAttempt((n) => n + 1)} data-testid="global-team-retry">{t('aiteam.window.globalRetry')}</button>
            </>
          ) : <p className="tw-note">{t('aiteam.window.globalPreparing')}</p>}
        </div>
      )}
      {ready && (
        <QueryClientProvider client={queryClient}>
          <VaultProvider vault={GLOBAL_TEAM_VAULT} instanceId="global-team" isActive={shown} bus={bus}>
            <ProjectProvider>
              <I18nProvider>
                <OpenAgentsBridge onManage={onManage} />
                <MemberEditProvider>
                  <AgentSurface memberOnly={memberOnly} />
                  {shown && <ManageMembersModal scope="global" focus={focus} onClose={onExit} />}
                </MemberEditProvider>
              </I18nProvider>
            </ProjectProvider>
          </VaultProvider>
        </QueryClientProvider>
      )}
    </div>
  );
}
