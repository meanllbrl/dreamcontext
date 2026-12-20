/**
 * The chat drawer's running chats (hands-free phone in the new shell, W1): the Mac's
 * `GET /agent/live-chats`, read by the WINDOW so a project this window has not mounted still
 * lists its chats by name.
 *
 * It sits in `WindowChrome`, above any project's `VaultProvider`, so it builds its own client for
 * the project on screen (`new ApiClient(activeVault)`), never the instance hook: a vault-less call is
 * refused on the phone once two projects are chosen (`phone_vault_required`). Read only where the
 * route answers (the Mac's own app window, the tunnel); everywhere else nothing is polled and the
 * drawer draws only the tabs the projects publish. WHERE it reads is `drawerChatsPollMs`; WHEN is
 * the change hub (`live`, `supers`, `agents`: a chat registered, gone or changing status), with
 * the former cadence only while the hub fails (W2 C12: no 3 s timer on the phone, no 15 s one here).
 */
import { useEffect, useRef } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ApiClient } from '../api/client';
import { isDesktop } from '../lib/desktop';
import { isMacPhoneSurface } from '../lib/phoneSurface';
import { lastKnownQuery } from '../lib/phoneLastKnown';
import { useWindowActivity } from '../lib/windowActivity';
import type { LiveChatsWire } from '../components/handsfree/macContract';
import { drawerChatsPollMs } from '../components/layout/newshell/drawerModel';
import { rememberSuperMirrorIds } from '../components/sleepy/superMirrorIds';

export function useDrawerChats(o: { activeVault: string; drawerVisible: boolean; enabled: boolean }): {
  live: LiveChatsWire | undefined;
  /** The Mac answered the read at least once since the page loaded (the phone's kept copy is not an answer). */
  answered: boolean;
  refreshState?: 'offline' | 'updating';
} {
  const activity = useWindowActivity();
  const tunnel = isMacPhoneSurface();
  const ms = o.enabled && o.activeVault
    ? drawerChatsPollMs({ tunnel, desktop: isDesktop(), drawerVisible: o.drawerVisible, focused: activity.focused, hidden: activity.hidden })
    : false;
  // The phone draws its last known list at once and asks the Mac behind it (telefon-app-acilis-hiz).
  const kept = lastKnownQuery(`live-chats:${o.activeVault}`, () => new ApiClient(o.activeVault).get<LiveChatsWire>('/agent/live-chats'));
  const { data, dataUpdatedAt, isPlaceholderData, isError, isPaused, refetch } = useQuery({
    queryKey: ['drawer-live-chats', o.activeVault],
    queryFn: async () => {
      const wire = await kept.queryFn();
      // Every Super conversation the Mac names is shown as the Super's, however it is opened.
      rememberSuperMirrorIds([...(wire.supers ?? []).map((x) => x.conversationId), ...(wire.parked ?? [])]);
      return wire;
    },
    initialData: () => {
      const wire = kept.initialData();
      if (wire) rememberSuperMirrorIds([...(wire.supers ?? []).map((x) => x.conversationId), ...(wire.parked ?? [])]);
      return wire;
    },
    initialDataUpdatedAt: kept.initialDataUpdatedAt,
    enabled: ms !== false,
    staleTime: 2_000,
    retry: false,
    // One answer covers every chosen project: a project switch keeps the last one on screen
    // until the new key answers, instead of blanking the drawer, History and New chat.
    placeholderData: keepPreviousData,
  });
  // Answered at least once (as documented above): a failed poll keeps the last answer, so one
  // weak mobile poll does not empty an open History. Picks re-ask the Mac themselves.
  // The phone's kept copy (telefon-app-acilis-hiz) draws rows but is not an answer: it carries
  // `dataUpdatedAt` 0, so what acts on the Mac's word (the Super mirror sweep, the waiting toast's
  // baseline) waits for a real read. The previous project's answer kept on a switch still counts.
  // A placeholder counts only once this hook has seen a real answer (a switch away from a project
  // drawn from its kept copy is still not an answer).
  const everAnswered = useRef(false);
  if (dataUpdatedAt > 0 && !isPlaceholderData) everAnswered.current = true;
  const lastHidden = useRef(0);
  // Focus can arrive while the observer is still disabled. Re-read after it is
  // enabled, even for a quick switch within staleTime. Join an automatic read.
  const resume = useRef(false);
  useEffect(() => {
    if (!tunnel) return;
    if (activity.hidden) {
      lastHidden.current = Date.now();
      resume.current = true;
    } else if (resume.current && ms !== false) {
      resume.current = false;
      void refetch({ cancelRefetch: false });
    }
  }, [tunnel, activity.hidden, ms, refetch]);
  const answered = data !== undefined && (isPlaceholderData ? everAnswered.current : dataUpdatedAt > 0);
  const refreshState = isError || isPaused ? 'offline' : !answered || dataUpdatedAt <= lastHidden.current ? 'updating' : undefined;
  return { live: data, answered, refreshState: tunnel ? refreshState : undefined };
}
