import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ChatPaneHost, type ChatSurfaceActions } from '../ChatPaneHost';
import type { EmptyHero } from '../chat/Banners';
import type { HistoryEntry } from '../chatSession';
import type { TranscriptSession } from '../transcriptSession';
import type { ModelConfig } from '../../../lib/agentComposer';
import { useChildHistory } from './ChildTranscript';

/**
 * The Super Agent's chat while the server has not confirmed the record this window kept
 * (super/superKept.ts): no process may start on a record that can be stale, but for him the chat is
 * open. So it is the WHOLE chat pane, its kept rows and a composer that takes his words, on a session
 * that waits (`createTranscriptSession(..., { waits: true })`) exactly as a live one does while it
 * connects. AgentSurface hands it over to the live chat (`handOverWaiting`) when the answer comes.
 * Once it was a read-only list with no composer, sharing the column with the empty slot under it:
 * half a chat for as long as the server was busy (owner 2026-12-24).
 */
export function HeldSuperChat({ session, onVoice, kept, actions, modelConfig, model, effort, permissionMode, idlePlaceholder, emptyHero }: {
  session: TranscriptSession;
  /** His voice is still being taken or written out here: the live chat waits for it. */
  onVoice: (on: boolean) => void;
  /** The kept tail; null = none kept, read from the server. */
  kept: HistoryEntry[] | null;
  actions: ChatSurfaceActions;
  modelConfig: ModelConfig;
  model: string;
  effort: string;
  permissionMode: 'auto' | 'bypass';
  idlePlaceholder: string;
  /** Main's welcome; a member's empty chat has none. */
  emptyHero?: EmptyHero;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const history = useChildHistory(session.claudeId, false, !kept);
  const data = kept ?? history.data;
  // Before the first paint: the kept rows are there from the first frame.
  useLayoutEffect(() => { if (data) session.load(data); }, [data, session]);
  useEffect(() => () => session.dispose(), [session]);
  useEffect(() => {
    const off = session.watchVoice(onVoice);
    return () => { off(); onVoice(false); };
  }, [session, onVoice]);
  useLayoutEffect(() => {
    const el = hostRef.current;
    if (el && session.container.parentElement !== el) el.appendChild(session.container);
    return () => {
      // Still on screen here: where he reads, and his caret, for the live chat that takes over.
      noteLeaving(session);
      if (el && session.container.parentElement === el) el.removeChild(session.container);
    };
  }, [session]);
  const pane = useMemo(() => (
    <ChatPaneHost
      session={session}
      actions={actions}
      modelConfig={modelConfig}
      model={model}
      effort={effort}
      mode="super"
      permissionMode={permissionMode}
      idleBypass={permissionMode === 'bypass'}
      canSignInInApp={false}
      signInCommand="claude auth login"
      idlePlaceholder={idlePlaceholder}
      emptyHero={emptyHero}
    />
  ), [session, actions, modelConfig, model, effort, permissionMode, idlePlaceholder, emptyHero]);
  return (
    <div className="super-slot" data-testid="super-held-chat">
      <div ref={hostRef} style={{ display: 'contents' }}>{createPortal(pane, session.container)}</div>
    </div>
  );
}

const field = (container: HTMLElement) => container.querySelector<HTMLTextAreaElement>('.chat-cmp-input');

/** Where he reads in this pane, and his caret, for the live chat that takes over. */
export function noteLeaving(session: TranscriptSession): void {
  session.openAt = session.viewAt?.() ?? null;
  session.leftCaret = caretIn(session.container);
}

/** His caret when he is typing in this pane; null = the keys are elsewhere. */
function caretIn(container: HTMLElement): { start: number; end: number } | null {
  const ta = field(container);
  return ta && document.activeElement === ta ? { start: ta.selectionStart, end: ta.selectionEnd } : null;
}

/** The live chat's box takes the keys at the same place, in the same frame. */
export function putCaret(container: HTMLElement, at: { start: number; end: number }): void {
  const ta = field(container);
  if (!ta) return;
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(at.start, at.end);
}
