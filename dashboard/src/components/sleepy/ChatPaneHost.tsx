import { memo, type ComponentProps, type ReactNode, useCallback, useMemo } from 'react';
import { ChatPane } from './ChatPane';
import { FALLBACK_MODEL_CONFIG, paneModelChoice, type ModelConfig } from '../../lib/agentComposer';
import type { AutomationRunRef } from '../../lib/automationRunChat';
import type { ChatMode } from '../../lib/chatModes';
import type { ChatSession } from './chatSession';
import type { ToolPick } from './chat/ComposerMenus';
import type { ChatOpenPage } from './chat/chatActions';
import type { ChatTool } from '../../lib/chatToolBinding';
import { useI18n } from '../../context/I18nContext';
import { codexModelConfig, useAgentModelConfig, useAgentTools, useRuntimeTools } from '../../hooks/useAgentCapabilities';
import { usePickerTools } from '../../hooks/usePickerTools';
import { capOf, isDefaultTool, isOpenRouterModel, openRouterEffort, sameTool } from '../../lib/runtimeTools';
import type { ChatFeed } from './chat/chatFeed';
import { chatAgentFor } from '../../lib/chatAgentBinding';
import { useMemberRunFeed } from './super/useMemberRunFeed';
import { ChatSidePanel } from './chat/ChatSidePanel';

/**
 * The MEMO BOUNDARY between AgentSurface and a chat transcript.
 *
 * AgentSurface re-renders on `bumpStatus` — i.e. on ANY session's busy/asking/status/
 * attention edge, anywhere in the roster. Its portal loop used to build `<ChatPane>`
 * directly with ~14 props, over half of them inline arrows closing over `cs`, so a single
 * token arriving in one split pane re-rendered every OTHER chat pane's entire transcript
 * too. That is the blast radius this component exists to stop.
 *
 * Two rules make the boundary hold, and both are load-bearing:
 *
 *   1. Every prop here is a stable reference or a primitive. `session` is the imperative
 *      engine object (created once per session), `actions` is AgentSurface's ref-backed
 *      dispatcher whose identity NEVER changes, and everything else is a string/boolean.
 *   2. The per-session closures `ChatPane` actually wants (`onResume`, `onModelChange`, …)
 *      are derived HERE, inside the memo, from `actions` + `session` — so they are created
 *      once per mounted pane rather than once per surface render.
 *
 * `ChatPane` itself keeps subscribing to its own session directly (see its `subscribe`
 * effect), so a real event in THIS conversation still re-renders it immediately. What the
 * memo removes is every render it was getting for somebody else's conversation.
 */

/** The surface-owned actions a chat pane can ask for. Session-scoped ones take the session
 *  (or its id) rather than being pre-bound per pane, so the whole object can be ONE stable
 *  identity shared by every mounted host. */
export interface ChatSurfaceActions {
  changeModel: (sid: string, id: string) => void;
  changeEffort: (sid: string, level: string) => void;
  /** chat→terminal: dispose and resume this conversation UUID as a terminal agent. */
  continueInTerminal: (cs: ChatSession) => void;
  /** State 12's "Session ended · Resume" — respawn the same UUID as a fresh chat. */
  resumeChat: (cs: ChatSession) => void;
  /** Flip THIS conversation between Auto and Bypass, and remember the choice as the project's
   *  default for the next chat. Session-scoped like `changeModel`/`changeMode` beside it —
   *  it used to switch every chat in the vault; see AgentSurface's note for why that was the
   *  bug rather than the design. */
  changePermissionMode: (sid: string, mode: 'auto' | 'bypass') => void;
  /** Re-brief this conversation's agent. A mode is a spawn-time system-prompt append, so
   *  this RESPAWNS the session under the new brief (same conversation UUID, transcript kept)
   *  rather than switching anything live — see AgentSurface's `changeChatMode`. */
  changeMode: (sid: string, mode: ChatMode) => void;
  /** Open a NEW chat on another tool (Track T W1): a conversation lives on one tool, so this
   *  never moves this one; see AgentSurface's `pickChatTool`. Optional: a host with no tool choice omits it. */
  pickTool?: (sid: string, tool: ChatTool, model?: string) => void;
  /** Move a RUNNING conversation to another Claude account. RESPAWNS at the turn boundary —
   *  an account is `CLAUDE_CONFIG_DIR`, read once at spawn, so there is nothing to switch
   *  live. Same shape as `changeMode` beside it for exactly that reason; see AgentSurface's
   *  `changeChatAccountFor` for why it must NOT mirror `changeModel`. */
  changeAccount: (sid: string, accountId: string) => void;
  /** Plan → Develop: open a NEW chat in Develop mode carrying `taskSlug`, then close the plan
   *  tab. Fired by a `develop` action button the plan agent wrote into its own message. */
  handoffToDevelop: (cs: ChatSession, taskSlug: string) => void;
  /** `vault` is set only by the dreamcontext Assistant's detail buttons (see `ChatAction`). */
  openAppPage: (page: ChatOpenPage, id: string, vault?: string) => void;
  /** Sign THIS conversation's account in again. Resolves once the terminal is open or the
   *  account is signed in and the chat resumed; rejects with the reason it could not. */
  signIn: (cs?: ChatSession) => Promise<void>;
}

function ChatPaneHostInner({
  session, actions, modelConfig, model, effort, mode, automation, permissionMode, canSignInInApp,
  signInCommand, bare, agentBound, idlePlaceholder, emptyHero, superMember, readOnly, aboveComposer, endSlot, feed, sendVia, quietResume, idleBypass,
  panel = 'own', panelDock = null, onHasPanel,
}: {
  session: ChatSession;
  actions: ChatSurfaceActions;
  modelConfig: ModelConfig;
  model: string;
  effort: string;
  /** How this conversation's agent is briefed. A PRIMITIVE, like `model`/`effort` beside it,
   *  rather than read off `session` — the memo boundary's rule 1 (see this file's header) is
   *  that every prop is a stable reference or a primitive, and a mode CHANGE respawns the
   *  session anyway, so the surface is the honest owner of the current value. */
  mode: ChatMode;
  /** Set only when this conversation is an automation run reopened from its run history.
   *  Safe across the memo boundary because AgentSurface keeps ONE object per conversation
   *  uuid and never rewrites it (rule 1 above: stable references only). */
  automation?: AutomationRunRef;
  permissionMode: 'auto' | 'bypass';
  canSignInInApp: boolean;
  signInCommand: string;
  /** See ChatPane's `bare`: a host that fixes the agent's envelope (a whiteboard agent card). */
  bare?: boolean;
  /** See ChatPane's `agentBound`: the full pane, bound to one agent (the AI Team page). */
  agentBound?: boolean;
  idlePlaceholder?: string;
  emptyHero?: import('./chat/Banners').EmptyHero;
  /** The member a phone mirror shows (ChatPane's `superMember`). */
  superMember?: string;
  /** A handed-over Super Agent's child: the owner looks, never types (ChatPane's `readOnly`).
   *  A primitive, so the memo boundary holds. 'finished': no process left (transcriptSession.ts). */
  readOnly?: boolean | 'finished' | 'silent';
  /** One line drawn right above the composer (the phone's waiting toast, hands-free W3). */
  aboveComposer?: ReactNode;
  /** At the end of the transcript, with the pane's file opener (ChatPane.endSlot). */
  endSlot?: ComponentProps<typeof ChatPane>['endSlot'];
  sendVia?: (message: string) => boolean;
  /** See ChatPane's `quietResume`. */
  quietResume?: boolean;
  /** See ChatPane's `idleBypass`. A primitive, so the memo boundary holds. */
  idleBypass?: boolean;
  /** An agent's past sessions above the conversation (the AI Team stage). Its identity changes
   *  only when the feed does (the stage entry's snapshot), so the memo boundary holds. */
  feed?: ChatFeed;
  /** Side by side the window has ONE right panel (`panelOwner`): 'shared' = this chat's, drawn in
   *  `panelDock`; 'none' = another chat's is up. */
  panel?: 'own' | 'shared' | 'none';
  panelDock?: HTMLElement | null;
  onHasPanel?: (sid: string, has: boolean) => void;
}) {
  const { t } = useI18n();
  const onModelChange = useCallback((id: string) => actions.changeModel(session.id, id), [actions, session]);
  const onEffortChange = useCallback((level: string) => actions.changeEffort(session.id, level), [actions, session]);
  const onAccountChange = useCallback((accountId: string) => actions.changeAccount(session.id, accountId), [actions, session]);
  const onContinueInTerminal = useCallback(() => actions.continueInTerminal(session), [actions, session]);
  const onResume = useCallback(() => actions.resumeChat(session), [actions, session]);
  const onPermissionModeChange = useCallback(
    (next: 'auto' | 'bypass') => actions.changePermissionMode(session.id, next), [actions, session],
  );
  const onModeChange = useCallback((next: ChatMode) => actions.changeMode(session.id, next), [actions, session]);
  const onHandoffToDevelop = useCallback(
    (taskSlug: string) => actions.handoffToDevelop(session, taskSlug), [actions, session],
  );
  const onOpenAppPage = useCallback(
    (page: ChatOpenPage, id: string, vault?: string) => actions.openAppPage(page, id, vault), [actions],
  );
  const onSignIn = useCallback(() => actions.signIn(session), [actions, session]);
  // D6: an open chat shows the list of the account its process runs on (C4 `?account=`); a new
  // chat ('' account) the list of the account new chats start on. Each tool reads its own list.
  const account = session.accountId || '';
  const onOtherTool = !isDefaultTool(session.tool);
  const tools = useAgentTools(onOtherTool ? account : '').data;
  const runtime = useRuntimeTools().data;
  const ownClaude = useAgentModelConfig(!onOtherTool ? account : '').data;
  // The placeholder (the build list) is not this account's answer: until it lands, keep the surface's own list.
  const claudeConfig = account && ownClaude && ownClaude !== FALLBACK_MODEL_CONFIG && ownClaude.models.length ? ownClaude : modelConfig;
  const ownInfo = onOtherTool ? tools?.find((x) => sameTool(x.tool, session.tool)) : undefined;
  const codexConfig = ownInfo ? codexModelConfig(ownInfo) : null;
  // D9: a model or effort the list no longer offers is KEPT and shown by name; the menu simply
  // does not offer it. Only an empty value falls to a default, and only to the chat's own tool's.
  const { config: paneConfig, model: paneModel, effort: toolEffort } = paneModelChoice({
    onOtherTool, toolConfig: codexConfig, claudeConfig, model, effort,
  });
  // An OpenRouter model's level is its own, never the default of the tool it runs on.
  const paneEffort = isOpenRouterModel(paneModel) ? openRouterEffort(paneModel, effort, runtime) : toolEffort;
  const pickTool = actions.pickTool;
  // An agent's chat has no surface that could move it: its picker draws the other tools locked.
  // The Super Agent moves to any tool whose `super` surface runs (a new Super chat there, like any
  // tool switch); a tool whose surface does not run says why in the rail, never hidden (D16).
  const lockNote = agentBound ? t('chat.modelPicker.lock.agent') : mode === 'super' && !pickTool ? t('chat.modelPicker.lock.super') : '';
  const lockOpen = t('chat.modelPicker.lock.open');
  const pickerTools = usePickerTools(undefined, { addUnlisted: true, effort, modelConfig: claudeConfig, tools });
  const unavailable = useMemo<Record<string, string> | undefined>(() => {
    if (mode !== 'super') return undefined;
    const out: Record<string, string> = {};
    for (const x of pickerTools) {
      // OpenRouter models never run the Super Agent (plan openrouter-modeller D8): passive, with why.
      if (x.openRouter) { out[x.tool] = t('chat.modelPicker.lock.openRouterSuper'); continue; }
      if (sameTool(x.tool, session.tool, runtime ?? undefined)) continue;
      const cap = capOf(x.tool, 'super', runtime ?? undefined);
      if (cap.state === 'no') out[x.tool] = cap.why || t('chat.modelPicker.lock.super');
    }
    return Object.keys(out).length ? out : undefined;
  }, [mode, pickerTools, session, runtime, t]);
  const toolPick = useMemo<ToolPick | undefined>(() => (pickTool || lockNote ? {
    current: session.tool,
    tools: pickerTools,
    onPick: (tool, picked) => pickTool?.(session.id, tool, picked),
    ...(lockNote ? { lock: { note: lockNote, openLabel: lockOpen } } : {}),
    ...(unavailable ? { unavailable } : {}),
  } : undefined), [pickTool, pickerTools, session, lockNote, lockOpen, unavailable]);

  const paneProps: ComponentProps<typeof ChatPane> = {
    session,
    modelConfig: paneConfig,
    model: paneModel,
    effort: paneEffort,
    onModelChange,
    onEffortChange,
    onAccountChange,
    onContinueInTerminal,
    permissionMode,
    onPermissionModeChange,
    mode,
    onModeChange,
    toolPick,
    onHandoffToDevelop,
    onResume,
    automation,
    onOpenAppPage,
    onSignIn,
    canSignInInApp,
    signInCommand,
    bare,
    agentBound,
    idlePlaceholder,
    emptyHero,
    superMember,
    readOnly,
    aboveComposer,
    endSlot,
    sendVia,
    quietResume,
    idleBypass,
    feed,
  };
  // A member's Super chat (mode super, bound to its member): that member's routine runs, live and
  // past, drawn in its conversation (useMemberRunFeed). Every other chat is exactly as before.
  const runMember = !feed && mode === 'super' ? chatAgentFor(session.claudeId) : '';
  const pane = runMember ? <MemberRunFeedPane member={runMember} {...paneProps} /> : <ChatPane {...paneProps} />;
  // A normal chat's right panel (what its agent presented, its live browser). Always the same
  // wrapper, so turning it on or off never remounts the pane.
  return <ChatSidePanel session={session} enabled={mode !== 'super' && !bare && !readOnly} place={panel} dock={panelDock} onHasPanel={onHasPanel}>{pane}</ChatSidePanel>;
}

/** The pane with its member's routine runs as its feed. A session's member never changes, so
 *  this and the plain pane never swap under one session. */
function MemberRunFeedPane({ member, ...props }: ComponentProps<typeof ChatPane> & { member: string }) {
  const feed = useMemberRunFeed(member);
  return <ChatPane {...props} feed={feed} />;
}

export const ChatPaneHost = memo(ChatPaneHostInner);
