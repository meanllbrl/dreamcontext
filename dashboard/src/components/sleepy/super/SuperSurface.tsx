import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type TouchEvent as ReactTouchEvent, type MutableRefObject, type ComponentProps, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useI18n } from '../../../context/I18nContext';
import { MAX_CONTAINERS, PRESENT_LAYOUTS, groupPresentCards, presentedGroup, queueCounter, resolveLayout, type PresentLayout, type SuperContainer as Container, type SuperGroup, type SuperStateView, type SuperView } from '../../../lib/superTypes';
import type { ChatSession } from '../chatSession';
import { TeamTile, type TeamCard } from './TeamTile';
import { OthersStack, type OthersItem } from './OthersStack';
import { GroupPanel, panelCloseOf, runPanelClose, type PanelClose } from './GroupPanel';
import { SuperGroupCard } from './SuperGroupCard';
import { GroupTile, KindTile, TileSheets, groupStatus, type GroupMember } from './SuperTiles';
import { StageMotion, cssEsc } from './StageMotion';
import { useStageDrag, type StageDragDeps } from './useStageDrag';
import { OrbitPath, PRESENT_KEY_OWNERS, PanelChatTile, PresentFrame, SheetTabs, StageControls, StripMarks, stripStartFor, type PresentTab } from './StageParts';
import { PresentQueue } from './PresentQueue';
import { sendQueueJump } from './queueJump';
import { JobBar, showOwnerCard, showQuestionCard } from './JobBar';
import { remoteLayoutPatch } from './remoteStage';
import { SuperAgenda, type AgendaSize, type ThreadPress } from './SuperAgenda';
import { useThreadFilter } from './superThreadFilter';
import type { AgendaDay } from './superApi';
import { onOpenJobRow, publishSuperEventContext, useQueueHeight } from './superJobsStore';
import { AgendaButton, AgendaPill, OthersButton } from './AgendaButton';
import { childModelChip, type AsksOwner } from './AgentCard';
import { SuperContainer, chatStatus, childBusyOf, superCentreStatus, type RemoteRow } from './SuperContainer';
import { useLiveSession } from './liveSession';
import { TerminalsRow, type TerminalRowItem } from './TerminalsRow';
import { LOOK_RENEW_MS, agentShowsNew, anchoredPos, childIsLive, contains, fitsNow, isGroupId, planStage, sizeOf, stageItems, type CardPlan, type LayoutPatch, type QueueStep, type Rect, type StagePlan, TOUCH_REMOTE_CENTRE_MIN, TOUCH_REMOTE_NARROW_STAGE_PX } from './superLayout';
import type { ContainerSize, PadStatus } from '../../../lib/superTypes';
import { CardFullscreenView } from './CardFullscreenView';
import { SelectionScope } from '../chat/SelectionBar';
import { cardTitle, stripTags } from './superTitles';
import { tr } from '../../../lib/assignToAgent';
import { cardGlyph } from '../../../lib/cardMention';
import { BrandMark } from '../../brand/BrandMark';
import { useTaskList } from '../../../hooks/useTasks';
import { useWhiteboardList } from '../../../hooks/useWhiteboards';
import { findAgent, useAgents, useOwnerInbox } from '../../../hooks/useAgents';
import { AgentAvatar } from '../../agents/AgentAvatar';
import { useAutomations } from '../../../hooks/useAutomations';
import { requestOpenAgents } from '../../../lib/openAgents';
import { superApprovals, showApprovalRow, agendaApprovals as agendaApprovalRows, showMemberApproval } from './superApprovals';
import { SuperApprovalBand } from './SuperApprovalBand';
import { SuperApprovalBandClassic } from './SuperApprovalBandClassic';
import { AccessCards } from '../../access/AccessCards';
import { useBetaFeatures } from '../../../hooks/useBetaFeatures';
import { useAppPopup, useWaitingAppCards } from './superAppCards';
import { AppRequestPopup } from './AppRequestPopup';
import { emitInstance, useVault, useVaultId } from '../../../context/VaultContext';
import type { CardFullscreen } from './SuperContainer';
import type { WebPick } from '../../../lib/webPick';
import { bandCount, bandHead, bandHeadFor, freshPending, hasOwnKey, needsOwner, shownChild, superCarries, toneOfStatus, waitingNow, type AgendaRow, type JobLook } from './superHandover';
import { SuperHeadMenu } from './SuperHeadMenu';
import { SuperAddMenu } from './SuperAddMenu';
import { MENU_WIDTH } from './superAddMenuModel';
import type { SuperOpenBody } from './superApi';
import { boardCardFields } from '../../../lib/designShown';
import { MAX_KEPT_FRAMES, MAX_LIVE_BROWSERS, MAX_LIVE_IFRAMES, autoFrames, keptWebIds, liveWebIds, touchLru, dropFromLru } from './webBudget';
import { LIGHT_POLL_FACTOR, pollMs, useWindowActivity } from '../../../lib/windowActivity';
import { useStageCues, withGhosts } from './useStageCues';
import { deviceAspect, isWebDevice, useWebDevices } from '../../../lib/webDevice';
import { pageFitKey, pageFitOf, pageFitsVersion, subscribePageFits } from '../../../lib/pageFit';
import { MemberAgendaTasks, MemberApprovalBand, MemberOpeningLine, MemberRefusalLine, MemberStageHead, type MemberStageInfo } from './MemberStage';
import { memberPanelSlots } from './MemberPanel';
import { memberKey, useHoldsPanel } from './memberDrafts';
import { setMemberPanelOpen, setMemberTab, useMemberPanelChoice, useMemberTab } from './memberTabs';
import { MAIN_MEMBER_CARD_REF, MEMBER_CARD_IDS, type MemberCardRef } from '../../../lib/superTypes';
import type { MemberCardVariant } from './MemberStage';
import { TaskStrip } from './TaskStrip';
import { planPage, type PagePanel } from './superPage';
import { PagePanelView } from './PagePanelView';
import { PanelTerminalBody, usePanelTerminal } from './PanelTerminal';
import { PanelBrowser } from './PanelBrowser';
import type { ImportTarget } from './BrowserImportSheet';
import { readPanelBrowser, subscribePanelBrowser } from './panelBrowserStore';
import { useHasFrame } from '../chat/ChatSidePanel';
import type { PanelBrowserAnswer } from './superApi';
import { TodayTabActions, agendaDayName, todayTabLabel, type TodayCtl } from './TodayTabActions';
import { SuperScoreEntry, SuperScoreInPlace } from './SuperScoreEntry';
import { readPanelWant, writePanelWant, type PanelWant } from './panelWidthStore';
import { cardFileOf, pageOf, panelActionsOf } from './panelActions';
import { revealCardFile } from '../../../lib/reveal';
import { useApi } from '../../../context/VaultContext';
import { localDay } from './agendaGroups';
import { runningJob, runningStep, TodayTerminals, terminalAsks, type TodayJob, type TodayMember } from './TodayJobs';
import { useAccessCards } from '../../../api/access';
import { usePageTabs } from './usePageTabs';
import { presentName, slideLabels, stepIndex, type PageTab } from './presentTabs';
import { PresentBar, PresentThumbs, type Slide, type TabMenuItem } from './PresentTabParts';
import { KIND_GLYPH, fullscreenOf, whiteboardPath as whiteboardPathOf } from './SuperContainer';
import { openExternalUrl, openPresentWindow } from '../../../lib/desktop';
import { agentFileUrl, THUMB_SMALL } from '../../../api/client';
import { inlineMediaKind } from '../chat/chatEntities';
import './SuperSurface.css';
import './superTone.css';
import { memberNameParts } from '../../../lib/memberName';
import { memberSubline } from '../../whiteboard/boardMembers';
import { pdfReaderTakes } from '../chat/pdfKeys';

export { runFlights, prefersReducedMotion, type FlightRun } from './motionRunner';
export { samePlan } from './StageMotion';

export interface SuperSurfaceProps {
  state: SuperStateView;
  /** The surface's size at the press: the first render's guess (it measures itself before paint). */
  initialWidth: number;
  initialHeight: number;
  /** The overlay is expanded and the window not hidden: motion runs and web cards may hold a frame. */
  visible: boolean;
  /** Landing targets still waiting for their hand-over flight (`'centre'` or a card id). */
  pending: ReadonlySet<string>;
  /** Cards the owner closed whose close has not reached the record yet. */
  pendingCloses: () => string[];
  motion: 'running' | 'idle';
  superSession: ChatSession | undefined;
  vault: string;
  sessionFor: (claudeId: string) => ChatSession | undefined;
  /** A shown child with no live chat: its transcript, read only (SuperContainer's `childTranscript`). */
  childTranscript?: (claudeId: string) => ReactNode;
  /** The Super's chat as this window kept it, whole and writable, while the server has not yet
   *  confirmed the kept record (HeldSuperChat; no process starts on a record that may be stale). */
  heldChat?: ReactNode;
  /** The new shell's chat drawer stands beside the stage: the centre leans right and widens. */
  leanRight?: boolean;
  /** A tight presentation draws its live jobs as one-line cards (the new shell). */
  miniRail?: boolean;
  /** A team card shown large: its member's conversation (SuperContainer's `teamConversation`).
   *  Absent while the surface is folded away: it hands the session back to the AI Team page. */
  teamConversation?: (card: TeamCard) => ReactNode;
  titleFor: (claudeId: string) => string;
  /** A child's job NAME for the agenda: its tab title (the brief is its second line). */
  nameFor?: (claudeId: string) => string;
  terminals: readonly TerminalRowItem[];
  /** The owner's gesture, as the server's patch (F3, §0 C3). May answer the save: resolved once
   *  the server's answer (or its failure) is applied. */
  onLayout: (patch: LayoutPatch) => void | Promise<unknown>;
  onTerminal: (sid: string) => void;
  /** The panel's Terminal tab (a shell in the project's folder, the button beside the globe) is
   *  allowed here: the desktop app with an embedded terminal. Absent: no button. */
  panelTerminal?: boolean;
  onReplyToSuper: () => void;
  /** The owner's "New session" (POST /api/super/fresh): true = queued; a refusal throws. */
  onNewSession: () => Promise<boolean>;
  /** The stage's Turn off (asks, then takes the screen back). Absent on a remote screen. */
  onTurnOff?: () => void;
  onOpenPage: (page: 'tasks' | 'knowledge' | 'core' | 'whiteboards' | 'design', id: string) => void;
  /** The slots the surface homes sessions into were (re)created: re-run the placement. */
  onSlotsChanged: () => void;
  /** The stage measured itself (at the folded width) and drew the plan the flights land on (FE4). */
  onStageReady: (stage: { origin: DOMRect; plan: StagePlan }) => void;
  /** O11: the owner dropped a card on the centre (or pressed its "Ask about this"). */
  onAskAbout: (id: string, title: string) => void;
  /** A card chip in a Super message was clicked (owner 2026-10-31): bring this card or group into
   *  view the way a click on it does, then say so with `onFocusCardDone`. */
  focusCard?: string | null;
  /** Kept mounted while another Super's stage shows (super/warmStages.ts): hidden, inert, its
   *  layout kept, so showing it again is instant. It answers nothing meanwhile. */
  warm?: boolean;
  onFocusCardDone?: () => void;
  /** Inspect picked an element in a web card's page (`page`: its address as the dev server knows it). */
  onPickElement?: (id: string, pick: WebPick, page: string) => void;
  /** The Super Agent's composer (its scratch id): a board in the panel drops its selection's chips there. */
  chatConv?: string;
  /** Comment on words selected on a card: they go to the Super Agent's composer as a chip. */
  onCommentCardText?: (id: string, text: string) => void;
  /** "Write about this" on an agenda line: the line becomes the About chip in the centre's composer. */
  onWriteAbout?: (row: AgendaRow) => void;
  /** ↩ on a running job no agenda row names (C4): its card's About chip at the caret. */
  onWriteAboutCard?: (id: string, title: string) => void;
  /** An agenda row's press filters the Super chat to its thread (ajanda-filtre D1). */
  onThread?: (press: ThreadPress) => boolean;
  /** The owner ended a child from its card (`whenDone`: once its turn ends). */
  onEndChild: (child: string, whenDone: boolean) => void;
  /** The owner chose to keep a child running after all (a pending "end when done" is dropped). */
  onKeepChild: (child: string) => void;
  /** His status change on an agenda line, Done included (`POST /api/super/pad`). Absent: read only. */
  onPadStatus?: (id: string, status: PadStatus) => Promise<void>;
  /** His own agenda line (`POST /api/super/pad/add`). Absent where no owner key exists: no add box. */
  onPadAdd?: (text: string) => Promise<void>;
  /** His own open line taken off (`POST /api/super/pad/remove`). */
  onPadRemove?: (id: string) => Promise<void>;
  /** Later on a Waiting row (`POST /api/super/later`): main's own page only. Absent: no Later. */
  onLater?: (key: string, until: number | null) => Promise<void>;
  /** One day of the agenda (`GET /api/super/agenda-day`). Absent: no day browsing. */
  loadAgendaDay?: (date: string) => Promise<AgendaDay | null>;
  /** The days that have a file (the agenda search). Absent: it reads what is loaded. */
  loadAgendaDays?: () => Promise<string[]>;
  /** The panel browser's owner route (`POST /api/super/browser`): the main Super's desktop page only. Absent: no Browser tab. */
  onPanelBrowser?: (body: Record<string, unknown>) => Promise<PanelBrowserAnswer | null>;
  /**
   * A member's page (task uye-kendi-tarayicisi, owner 28 Nov: "team member aslında bir super agent
   * olmalı"): the same Browser tab and globe show the member's OWN browser, its chat session's
   * (frames under this session id), and `onPanelBrowser` is that chat's route
   * (`POST /api/chat-panel/browser`). Absent: the main Super's panel Chrome.
   */
  panelBrowserChat?: string;
  /** A member page's own chat pin (plan chrome-cookie-aktar): "Girişleri al" writes into that chat's browser. Absent: the Super panel's Chrome. */
  panelImportChat?: string;
  /** Inspect in the panel's Browser tab picked an element: a chip in the Super's composer. */
  onPickBrowserElement?: (pick: WebPick) => void;
  /** The main Super's chat holds a socket here (the browser's picture comes over it). */
  superRunning?: boolean;
  /** His "Gerek yok" on an unanswered agenda line. Absent: read only. */
  onDropOwed?: (id: string) => void;
  /** The owner opens a card himself (POST /api/super/open): the state is applied before it
   *  resolves, a refusal throws. Absent where no window of his can open one (a remote screen). */
  onOpenCard?: (body: SuperOpenBody) => Promise<{ id: string; groupId: string | null }>;
  /** Children waiting to be ended when their turn ends. */
  endPending: ReadonlySet<string>;
  /** Children whose end the server did not record (still running; the card says so). */
  endFailed: ReadonlySet<string>;
  /** The Super dock is open: the question band is drawn there, so the stage draws none (ONE band
   *  and one set of test ids in the page). */
  queueElsewhere?: boolean;
  /** Written on every render: the stage's own "show this child beside the agenda", and whether
   *  the stage can do it now (on screen, measured). The dock's band reaches the stage through it. */
  stageShowChild?: MutableRefObject<StageShowChild | null>;
  /** The page's shown child (the job its tab shows, null = none), or null when this is not the
   *  page: AgentSurface homes that child's live chat in the tab's slot. */
  onPageShown?: (shown: { cid: string | null; write: boolean } | null) => void;
  /** A REMOTE screen on Mac mode's tunnel (hands-free sekmeler W2, D5-D7): it reads and arranges
   *  only. No close (the agenda only folds to its pill), no Others, no group, no end-child, no new
   *  session, no terminals, no Allow/Deny; a card it cannot show draws "on the Mac". `touch`: a
   *  finger, whose stage floats cards down to {@link TOUCH_REMOTE_NARROW_STAGE_PX}. */
  remote?: { touch: boolean };
  /** A MEMBER's stage (plan-r10 1, mockup r8-08): the same stage, the member's head (face, name,
   *  model, Profil), its task strip and approval band above the chat, "Görevleri" in its agenda.
   *  Absent = main's stage, exactly as before. */
  member?: MemberStageInfo & { spawn: { model: string; effort: string } };
  /** MAIN's stage only (plan super-yildiz D8): the Super's own Scorecard, handed in by the Chat
   *  surface like a member's cards: its card body and the head's "★ 3.6 · 4 rated" chip. */
  mainScorecard?: (variant: MemberCardVariant, opts?: { onOpen?: () => void }) => ReactNode;
  /** The Super as a page (Yön 2): the chat is the page, Today is a column at its right, and what
   *  the Super shows opens there as a tab. Off: the floating stage (member stage, remote screens). */
  page?: boolean;
}

export interface StageShowChild { show: (sid: string) => void; showCard: (id: string) => void; ready: boolean }

/** The look the agenda and the question band read (both the stage and the Super dock). */
export function jobLookOf({ sessionFor, titleFor, nameFor, children, superTitle, memberTitleFor, routineTitleFor }: {
  sessionFor: (claudeId: string) => ChatSession | undefined;
  titleFor: (claudeId: string) => string;
  nameFor?: (claudeId: string) => string;
  children: SuperStateView['children'];
  superTitle: string;
  memberTitleFor?: (slug: string) => string;
  routineTitleFor?: (slug: string) => string;
}): JobLook {
  return {
    live: (sid) => { const cs = sessionFor(sid); return cs ? chatStatus(cs).kind : null; },
    titleFor,
    nameFor,
    modelFor: (sid) => childModelChip(sessionFor(sid), hasOwnKey(children, sid) ? children[sid] : undefined),
    superTitle,
    ...(memberTitleFor ? { memberTitleFor } : {}),
    ...(routineTitleFor ? { routineTitleFor } : {}),
  };
}

/** A routine's title as this Mac's automations list names it; '' when it is not listed (the
 *  Agenda then falls back to the slug rather than a blank row). */
export function routineTitleIn(automations: ReadonlyArray<{ slug: string; title?: string }> | null | undefined, slug: string): string {
  return automations?.find((a) => a.slug === slug)?.title?.trim() ?? '';
}

/**
 * The Super chat's head: the dreamcontext logo and its name ("Super Agent", owner 2026-10-31), the
 * stage's Agenda button when one is given, the ⋯ menu (Add a card, New session, Turn off) and the
 * head's own actions (the window buttons on the dock). Less text (owner 2026-11-05, 2026-11-07): no
 * subtitle and no worded button; "+ Add" became the ⋯ menu's first row. The stage centre and the
 * Super dock both draw it; the dock passes no agenda (the agenda is a stage card), no Turn off and
 * no Add. A mini chat (a presentation's) keeps only Add in its ⋯.
 */
export function SuperCentreHead({ chat, agenda, pending, onNewSession, noNewSession, onTurnOff, onAdd, actions, who, telegramMember, onProfile, rating }: {
  chat: string;
  /** Main's head: the Super's rating chip beside its name (plan super-yildiz D8). */
  rating?: ReactNode;
  /** A member's stage: its own head (face, name, model) instead of the Super Agent's mark and name. */
  who?: ReactNode;
  agenda?: ReactNode;
  pending: boolean;
  onNewSession: () => Promise<boolean>;
  /** A remote screen starts no session (hands-free sekmeler D5-D7). */
  noNewSession?: boolean;
  /** Only the desktop's stage turns the Super Agent off: a remote screen, and the dock, do not. */
  onTurnOff?: () => void;
  /** Opens the stage's add menu under the ⋯ (absent: this head opens no card). */
  onAdd?: (anchor: HTMLElement) => void;
  actions?: ReactNode;
  /** A member's stage: the ⋯ offers its own Telegram bind (absent for a read-only teammate's member). */
  telegramMember?: { slug: string; name: string };
  /** A member's page: the ⋯'s "Profile" row (Üyeleri yönet on it). */
  onProfile?: () => void;
}) {
  const { t } = useI18n();
  const column = chat === 'column';
  return (
    <div className="super-centre-head">
      {who ?? (
        <>
          <BrandMark size={28} />
          <span className="super-centre-name">{t('super.centre.name')}</span>
          {rating}
        </>
      )}
      {column && agenda}
      {/* A chat folded to the bar hides its head: the ⋯ unmounts with it, so no menu stays open
          (and keeps the arrow keys) out of sight. */}
      {chat !== 'bar' && (column || onAdd || telegramMember || onProfile) && (
        <SuperHeadMenu
          fresh={!column || noNewSession ? undefined : { pending, onPress: onNewSession }}
          onTurnOff={column ? onTurnOff : undefined}
          onAdd={onAdd}
          member={telegramMember}
          onProfile={onProfile}
        />
      )}
      {actions}
    </div>
  );
}

/**
 * The dock window's head on a member (plan tahta-uye-sohbet M2): its face and name over "AI Team"
 * and what it does (`memberSubline`).
 */
export function DockMemberWho({ slug }: { slug: string }) {
  const { t } = useI18n();
  const { data: agents } = useAgents();
  const agent = findAgent(agents, slug);
  const name = memberNameParts(agent?.title, slug).name;
  const field = memberSubline({ slug, title: agent?.title, summary: agent?.summary });
  return (
    <span className="super-dock-member" data-testid="super-dock-member" data-slug={slug}>
      <AgentAvatar of="agent" slug={slug} title={name} hasPhoto={!!agent?.hasPhoto} size={26} face={agent?.face} />
      <span className="super-dock-member-text">
        <span className="super-dock-member-name" title={name}>{name}</span>
        <span className="super-dock-member-sub" title={field}>{field ? `${t('board.members.team')} · ${field}` : t('board.members.team')}</span>
      </span>
    </span>
  );
}

/** The "◆ Super" switch on a member's dock head: the window shows the Super again (a dot while
 *  the Super waits on the owner). */
export function DockSuperSwitch({ asking, onPress }: { asking: boolean; onPress: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className="super-dock-switch" data-testid="super-dock-switch" data-asking={asking ? 'true' : undefined} onClick={onPress} title={t('super.centre.name')}>
      <span aria-hidden="true">◆</span> {t('board.members.super')}
      {asking && <span className="super-dock-switch-dot" aria-hidden="true" />}
    </button>
  );
}

/** How long "Added to Others" stays up. */
const ADD_NOTE_MS = 4000;

/** Leaving a group's presentation reopens its panel only if the stage answers within this long. */
/** A queue step's answer must land this soon to scroll the chat (a late push is not his gesture). */
const QUEUE_JUMP_MS = 5_000;
const BACK_TO_GROUP_MS = 3000;
/** A horizontal finger move this long on the phone's presentation steps its picture. */
const SWIPE_PX = 48;

/**
 * The cards the owner dropped this window session, last on top, per stage (`vault|super`). Kept
 * out of the component (owner 2026-11-11, "window'a git gel yaptığında"): the stage unmounts when
 * he opens a chat window or another project, and a fresh mount that forgot his last drop planned
 * a different stage when he came back. Its keys die with their stage's last card: an empty list
 * is deleted, and a read keeps only cards still on the record.
 */
const TOPPED = new Map<string, string[]>();

/**
 * The hand-over screen (plan-r8, owner decisions O1-O11): Claude in the cape EXACTLY in the
 * centre — the Super Agent's own chat, homed into `[data-super-slot="centre"]` by AgentSurface's
 * placement, as a pane homes a session — every other card floating around it, the queue pill
 * above, the terminals dock and the Others stack below. Everything is placed absolutely from
 * `planStage`; `StageMotion` animates every change of that plan.
 *
 * Nothing polls: the state is pushed (`super_state`) and handed down; the cards read the
 * children's live sessions. The owner's gestures go up through `onLayout` as patches.
 */
/** A card as a place a selection counts: Comment hands its words to the Super Agent's composer. */
function CardSelectionScope({ id, onComment, onCommented, children }: {
  id: string; onComment?: (id: string, text: string) => void; onCommented?: () => void; children: ReactNode;
}) {
  return (
    <SelectionScope handler={{ canComment: () => !!onComment, comment: (text) => { onComment?.(id, text); onCommented?.(); } }}>
      {children}
    </SelectionScope>
  );
}

export function SuperSurface(props: SuperSurfaceProps) {
  const { state, pending, motion, superSession, onSlotsChanged } = props;
  const member = props.member;
  // The member's top area (task strip, approval band, refusal) takes its own room above the chat,
  // in the column's flow; it grows after its task loads, so the chat is re-placed and re-pinned
  // whenever its height changes (the slot's epoch), never left scrolled under it at 390.
  const memberTopRef = useRef<HTMLDivElement | null>(null);
  const slotsChangedRef = useRef(onSlotsChanged);
  slotsChangedRef.current = onSlotsChanged;
  const hasMember = !!member;
  // Same rule as the member's Profile: a teammate's (read-only) member has no Telegram bind here.
  const memberAgents = useAgents({ enabled: hasMember }).data;
  const memberAgent = member ? findAgent(memberAgents, member.slug) : undefined;
  // Who drives a browser card on this stage (plan tarayici-anlasilir B): the member on its own
  // stage, Claude (the UI's name for the lead agent) on the Super's.
  const browserWho = member ? (memberAgent?.title || member.slug) : 'Claude';
  const memberTelegram = member && memberAgent && memberAgent.readOnly !== true
    ? { slug: member.slug, name: memberAgent.title || member.slug } : undefined;
  useEffect(() => {
    const el = memberTopRef.current;
    if (!hasMember || !el || typeof ResizeObserver === 'undefined') return undefined;
    let last = el.offsetHeight;
    const ro = new ResizeObserver(() => {
      const h = el.offsetHeight;
      if (h === last) return;
      last = h;
      slotsChangedRef.current();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasMember]);
  const remote = props.remote ?? null;
  // A remote screen's gestures pass the server's allowlist first (super/remoteStage.ts): what it
  // may not do (close, Others, group, a look) is not done here either, never applied for show.
  const ownerLayout = props.onLayout;
  const onLayout = useCallback((patch: LayoutPatch): void | Promise<unknown> => {
    if (!remote) return ownerLayout(patch);
    const allowed = remoteLayoutPatch(patch);
    return allowed ? ownerLayout(allowed as LayoutPatch) : undefined;
  }, [remote, ownerLayout]);
  const narrowPx = remote?.touch ? TOUCH_REMOTE_NARROW_STAGE_PX : undefined;
  const centreMin = remote?.touch ? TOUCH_REMOTE_CENTRE_MIN : undefined;
  const { t, locale } = useI18n();
  const api = useApi();
  const rootRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const underRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLButtonElement>(null);
  // The rail's "more" tile's pill: its panel gives focus back to it on close.
  const moreRef = useRef<HTMLButtonElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  // ── The stage's size: measured before the first paint; resizes SNAP (FE4) ──
  const [size, setSize] = useState({ width: props.initialWidth, height: props.initialHeight });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const read = () => ({ width: el.clientWidth, height: el.clientHeight });
    // A hidden stage (the overlay collapsed: 0 x 0) keeps the size it was last seen at. Planned
    // at 0 px, the centre's chat re-laid out at width 0 inside this observer's own pass (its
    // transcript 16 000 px tall) and its observers fired in the same pass: WebKit reported
    // "ResizeObserver loop completed with undelivered notifications". Shown again, it is at the
    // same size, so nothing moves.
    const differs = (m: { width: number; height: number }) =>
      m.width > 0 && m.height > 0 && (m.width !== sizeRef.current.width || m.height !== sizeRef.current.height);
    const first = read();
    if (differs(first)) setSize(first);
    if (typeof ResizeObserver === 'undefined') return undefined;
    // One callback per frame at most (the observer's own cadence), flushed before that frame
    // paints, so the stage never shows a frame laid out for the old size.
    const ro = new ResizeObserver(() => { const m = read(); if (differs(m)) flushSync(() => setSize(m)); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ── The drag (F6, FE1, D1): the gestures live in useStageDrag; what they read at the moment of
  // the gesture is refreshed below, once everything it names exists. ──
  const dragDeps = useRef<StageDragDeps | null>(null);
  const { drag, hot, target, panelDrag, onPressCard, onPressPanelItem, onPressResize } = useStageDrag(dragDeps);
  // The card dropped last paints on top of the other dropped cards, for this window's session.
  // (A drop never reorders the record: that would move every other card to the other side.)
  const toppedKey = `${props.vault}|${member?.slug ?? 'main'}`;
  const [topped, setTopped] = useState<string[]>(() => {
    const ids = new Set(state.containers.map((c) => c.id));
    return (TOPPED.get(toppedKey) ?? []).filter((id) => ids.has(id));
  });
  useEffect(() => {
    if (topped.length) TOPPED.set(toppedKey, topped);
    else TOPPED.delete(toppedKey);
  }, [toppedKey, topped]);
  const liftOnTop = (id: string) => setTopped((prev) => [...prev.filter((x) => x !== id), id]);
  const pinned = useMemo(
    () => (drag && !drag.fromOthers && state.containers !== drag.base ? { id: drag.id, rect: drag.rect } : null),
    [drag, state.containers],
  );

  // ── Cues and the reveal gate (G1, AC16): new cards wait while the owner drags or types,
  //    every verb's cards play their one-time cue, closed cards fade out. Before the plan: a
  //    page put side by side that is still held keeps the stage floating until it appears. ──
  const cuesPlanRef = useRef<StagePlan | null>(null);
  const cuesLiveWebRef = useRef<ReadonlySet<string>>(new Set());
  const autoHalf = state.view.mode === 'half' && state.view.auto && state.view.card ? state.view.card : null;
  const stageCues = useStageCues({ containers: state.containers, planRef: cuesPlanRef, liveWebRef: cuesLiveWebRef, superSession, dragging: !!drag, autoHalf });
  const halfHeld = state.view.mode === 'half' && !!state.view.card && (stageCues.held.has(state.view.card) || stageCues.autoHalfHeld);
  // While held, the stage keeps the view it last drew (another page side by side stays there),
  // or floats when that view names no card any more: nothing moves until the gate opens.
  const drawnView = useRef<SuperView>(state.view);
  const view = useMemo<SuperView>(() => (halfHeld ? heldFallback(drawnView.current, state.view, state.containers) : state.view), [halfHeld, state.view, state.containers]);
  useLayoutEffect(() => { drawnView.current = view; });

  // ── The plan ──
  // A live job's card is the last to be drawn in Others and stays beside a page (superLayout).
  // Its key changes only when a child's liveness does, so the plan is not redone per frame.
  // The device width the owner picked on each web card: side by side, the card takes its shape.
  const devicesKey = useWebDevices();
  // Each project page's measured width: a report's card takes it, the chat the rest.
  const fitsVersion = useSyncExternalStore(subscribePageFits, pageFitsVersion);
  const { vault } = useVaultId();
  const liveJobsKey = state.containers.filter((c) => c.kind === 'chat'
    && childIsLive(state, c.ref, props.sessionFor(c.ref) ? chatStatus(props.sessionFor(c.ref)).kind : null)).map((c) => c.id).join(',');
  // A presentation's window state (plan-r2 D13, D14): the card made big in a filmstrip, or picked
  // in a narrow sheet's tabs. Never the record; a card no longer presented falls back to the first.
  const [selected, setSelected] = useState<string | null>(null);
  // A filmstrip's first slot shown, while it holds more than fit (window state, like `selected`).
  const [stripStart, setStripStart] = useState(0);
  // The one-line rail's first job shown, while it holds more than fit.
  const [railStart, setRailStart] = useState(0);
  // A question the Super Agent put to the owner (its own `ask`, a child's question it escalated,
  // an AI Team approval) is ITS question while it waits, like an AskUserQuestion is a chat's: the
  // centre asks, not spins (owner, 2026-10-22). A child's permission stays on the child's card.
  // A chat folded to its bar is drawn as the mini meanwhile, so the question shows (D7).
  // A member's question from his own talk with it is the member's, never the Super's (superCarries).
  const ownerAsk = state.queue.some((q) => superCarries(q) && q.kind !== 'permission');
  // The layouts the switcher offers: those the presented cards can take (R3(f)).
  const presented = useMemo(() => (view.mode === 'present' ? (view.cards ?? []).filter((id) => state.containers.some((c) => c.id === id)) : []), [view, state.containers]);
  // A selection belongs to one presentation: another card set starts on its first card.
  const presentedKey = [...presented].sort().join('\n');
  useEffect(() => { setSelected(null); setStripStart(0); setRailStart(0); }, [presentedKey]);
  // A narrow stage's page or presentation starts folded to its tabs over a full-height chat
  // (owner 2026-11-17); one the owner opened himself (the server stamps `by`) starts open, so his
  // own press is never undone. Window state, keyed by what the view shows and when he last set it:
  // a new view, or his own press again on the same cards, starts over.
  const foldKey = `${view.mode === 'half' ? `h:${view.card ?? ''}` : view.mode === 'present' ? `p:${presentedKey}` : ''}@${view.by === 'owner' ? view.ownerAt ?? 0 : ''}`;
  const [fold, setFold] = useState<{ key: string; open: boolean } | null>(null);
  const sheetOpen = fold && fold.key === foldKey ? fold.open : view.by === 'owner';
  const setSheetOpen = (open: boolean) => setFold({ key: foldKey, open });
  const layoutChoices = useMemo<PresentLayout[]>(() => {
    const cards = presented.map((id) => state.containers.find((c) => c.id === id)!);
    return cards.length ? PRESENT_LAYOUTS.filter((l) => resolveLayout(l, cards) === l) : [];
  }, [presented, state.containers]);
  // A presentation that shows one group whole (its "open all", a double-click, `super present
  // <group>`): leaving it goes back to that group's panel (owner 2026-10-27).
  const shownGroup = useMemo(() => presentedGroup(presented, state.groups, state.containers)?.id ?? null, [presented, state.groups, state.containers]);
  /** Leaving a presentation: the cards the owner saw, plus his closes still on their way. */
  const exitPatch = (): LayoutPatch => ({ exit: { cards: presented, closing: props.pendingCloses() } });
  const queueUp = !!bandHead(state);
  // The presentation queue (task super-sahnesinde-sunum-sirasi): its control steps while a queued
  // presentation of 2+ is on screen, and says how many wait once he has left the queue (D2, D7).
  const pq = state.presentQueue;
  const qc = queueCounter(pq, view);
  const pqHead = pq?.items[0];
  const queueBand: 'step' | 'wait' | undefined = qc.showing && qc.of >= 2 ? 'step'
    : !qc.showing && qc.waiting > 0 && view.mode !== 'present' ? 'wait' : undefined;
  // The bar's measured height (JobBar): the stage plans below its ACTUAL bottom (a wrapped card
  // row is taller than one line), so no card or agenda is ever drawn over it.
  const queueHeight = useQueueHeight(state.session);
  // The page's own window state (Yön 2): the panel's tab ('today', a card, or null = follow the
  // view) and, in the one-column form, which side shows. A new view starts on its own card.
  const [pageSide, setPageSide] = useState<'chat' | 'panel'>('chat');
  /** The band item he pressed on its Today row: the band shows it until it is answered. */
  const [bandFocus, setBandFocus] = useState<string | null>(null);
  // The Today tab's row drives the column (C12): the day shown, the search and the add line.
  const [todayPicked, setTodayPicked] = useState<string | null>(null);
  const [todaySearch, setTodaySearch] = useState(false);
  const [todayQuery, setTodayQuery] = useState('');
  const [todayAdding, setTodayAdding] = useState(false);
  // The Super's Scorecard shown in Today's place (owner 13 Dec: no new tab): the tab row's own
  // actions (another day, search, add) are about the lists, so they bring the lists back.
  const [todayScore, setTodayScore] = useState(false);
  const todayCtl = useMemo<TodayCtl>(() => ({
    picked: todayPicked, searchOpen: todaySearch, query: todayQuery, adding: todayAdding,
    onPick: (d) => { setTodayPicked(d); setTodayAdding(false); setTodayScore(false); },
    onSearch: (open) => { setTodaySearch(open); if (open) { setTodayAdding(false); setTodayScore(false); } },
    onQuery: setTodayQuery,
    onAdding: (open) => { setTodayAdding(open); if (open) setTodayScore(false); },
  }), [todayPicked, todaySearch, todayQuery, todayAdding]);
  // The widths he dragged the panel to (C15): Today's and a card's, per Mac.
  const [panelWant, setPanelWant] = useState<PanelWant>(() => readPanelWant());
  useEffect(() => { if (view.mode !== 'float' && view.by === 'owner') setPageSide('panel'); }, [foldKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The page's tabs (owner 25 Nov, "bir sunum bir sekme"): presentTabs.ts + usePageTabs.ts.
  // A tab in its own window (W3): its name and how to close the window; off the row meanwhile.
  const [detached, setDetached] = useState<Record<string, { name: string; close: () => void }>>({});
  const detachedKeys = useMemo(() => new Set(Object.keys(detached)), [detached]);
  const knownCards = useMemo(() => new Set(state.containers.map((c) => c.id)), [state.containers]);
  const quickTitle = (id: string) => {
    const c = state.containers.find((k) => k.id === id);
    return c ? cardTitle(c, { chat: props.titleFor, team: () => undefined, task: () => undefined }) : id;
  };
  // A member's page (plan uye-ekrani-jakob): its tabs remembered by its slug (an off member has no
  // session), the panel held while he types a rating note, its own cards never a kept presentation.
  const memberDraftKey = member ? memberKey(props.vault, member.slug) : '';
  // A member's panel is Telegram's info column (plan ekip-penceresi-v2, Decision 5): his choice per Mac.
  const memberPanelChoice = useMemberPanelChoice();
  const panelHeld = useHoldsPanel(member ? memberDraftKey : null);
  const isMemberCard = (id: string) => state.containers.find((k) => k.id === id)?.kind === 'member';
  const ptabs = usePageTabs({
    on: !!props.page,
    storeKey: member ? `dc.super.tabs:${props.vault}:m:${member.slug}` : `dc.super.tabs:${props.vault}:${superSession?.claudeId ?? 'main'}`,
    holdToday: panelHeld,
    keepable: member ? (cards) => !cards.some(isMemberCard) : undefined,
    view,
    queue: state.presentQueue,
    known: knownCards,
    labelsOf: (cards) => slideLabels(cards.map(quickTitle)),
    inOthers: (id) => state.containers.find((c) => c.id === id)?.place === 'others',
    onLayout,
    exitPatch,
    hidden: detachedKeys,
  });
  // The stage's items, after the page's tabs: the card the panel's selected tab shows is drawn even
  // when it sits in a group (the Running group of live jobs), so the tab and the body are the same
  // one thing. Before, the tab came from every card on the record and the body from the stage's
  // items only: a grouped job's tab was bold over Today's list (owner 12 Dec recording).
  const pageShows = props.page ? ptabs.plan.show.join('\n') : '';
  const items = useMemo(() => {
    const live = new Set(liveJobsKey ? liveJobsKey.split(',') : []);
    const devices = new Map(devicesKey ? devicesKey.split(',').map((e) => e.split('=') as [string, string]) : []);
    return stageItems(state.containers, state.groups, view, (c) => live.has(c.id), (c) => {
      const d = devices.get(c.id);
      return isWebDevice(d) ? deviceAspect(d) : undefined;
    }, (c) => pageFitOf(pageFitKey(vault, c.ref)), pageShows ? pageShows.split('\n') : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fitsVersion: the store's answers changed
  }, [state.containers, state.groups, view, liveJobsKey, devicesKey, fitsVersion, vault, pageShows]);
  // The agenda minimised to its corner pill (owner 2026-10-22 23:44): not a card on the stage
  // (stageItems leaves it out) unless the view shows it side by side or presented.
  const agendaPill = useMemo(() => {
    const a = state.containers.find((c) => c.kind === 'agenda');
    return a?.min && !items.some((i) => i.id === a.id) ? a.id : null;
  }, [state.containers, items]);
  // A member opened before its page existed may have a record view naming one of its own cards (a
  // half view, a presentation of them): floated ONCE when a live record arrives, so it opens on its
  // panel (plan uye-ekrani-jakob D9). The marker is written only once a live record reads back with
  // no member card in its view; a refused float is never retried in a loop (once per record).
  const floatedRef = useRef<string | null>(null);
  const viewNamesMemberCard = view.mode === 'half' ? !!view.card && isMemberCard(view.card)
    : view.mode === 'present' ? (view.cards ?? []).some(isMemberCard) : false;
  useEffect(() => {
    if (!props.page || !member || !superSession) return;
    const mark = `dc.member.page.v1:${props.vault}:${member.slug}`;
    let done = false;
    try { done = localStorage.getItem(mark) === '1'; } catch { /* private mode */ }
    if (done) return;
    if (!viewNamesMemberCard) {
      try { localStorage.setItem(mark, '1'); } catch { /* private mode */ }
      return;
    }
    if (floatedRef.current === superSession.claudeId) return;
    floatedRef.current = superSession.claudeId;
    onLayout({ view: { mode: 'float' } });
  }, [props.page, member?.slug, superSession?.claudeId, viewNamesMemberCard, props.vault]); // eslint-disable-line react-hooks/exhaustive-deps
  // The Browser tab (W3, UX 6, C11): window-local, never stored. The globe or ⇧⌘B opens and shows
  // it; the Super using the browser while the tab is not shown opens it unselected with a dot.
  const browserOk = !!props.page && !!props.onPanelBrowser;
  const [browserTab, setBrowserTab] = useState<{ open: boolean; selected: boolean; unseen: boolean; focus: number }>({ open: false, selected: false, unseen: false, focus: 0 });
  const [browserTitle, setBrowserTitle] = useState<string>(() => readPanelBrowser(vault ?? '')?.title ?? '');
  // The Terminal tab (owner 3 Dec): a shell in the panel, never a separate window.
  const term = usePanelTerminal(props.vault ?? '', !!props.page && !!props.panelTerminal && !remote && !member);
  const termSelected = term.selected;
  const browserSelected = browserOk && browserTab.open && browserTab.selected && !termSelected;
  // Either panel-own tab (Browser, Terminal) is shown: every card waits behind its tab.
  const ownTabSelected = browserSelected || termSelected;
  // A member's own browser (its chat session's frames): going live opens and shows the tab, as a
  // normal chat's panel does (plan D4); closing takes it away.
  const chatBrowserKey = browserOk ? props.panelBrowserChat ?? null : null;
  const importTarget = useMemo<ImportTarget>(() => (props.panelImportChat ? { kind: 'chat', chat: props.panelImportChat } : { kind: 'super' }), [props.panelImportChat]);
  const chatFrame = useHasFrame(chatBrowserKey ?? '');
  const hadChatFrame = useRef(false);
  useEffect(() => {
    if (!chatBrowserKey) { hadChatFrame.current = false; return; }
    if (chatFrame.has && !hadChatFrame.current) setBrowserTab((b) => ({ ...b, open: true, selected: true, unseen: false }));
    if (!chatFrame.has && hadChatFrame.current) setBrowserTab((b) => ({ ...b, open: false, selected: false, unseen: false }));
    hadChatFrame.current = chatFrame.has;
  }, [chatBrowserKey, chatFrame.has]);
  useEffect(() => {
    if (!browserOk || chatBrowserKey) return undefined;
    const key = vault ?? '';
    setBrowserTitle(readPanelBrowser(key)?.title ?? '');
    let lastAct = readPanelBrowser(key)?.superActing?.at ?? 0;
    let lastUrl = readPanelBrowser(key)?.url ?? '';
    let lastOpened = readPanelBrowser(key)?.opened?.at ?? 0;
    return subscribePanelBrowser(key, (s) => {
      setBrowserTitle(s?.title ?? '');
      if (!s) return;
      // An agent opened an address for him as a tab: shown (an explicit open) or dotted (a pin).
      // Never the address focus: his typing stays where it was.
      if (s.opened && s.opened.at !== lastOpened) {
        lastOpened = s.opened.at;
        lastAct = s.superActing?.at ?? lastAct;
        lastUrl = s.url ?? lastUrl;
        const show = s.opened.show;
        setBrowserTab((b) => (show ? { ...b, open: true, selected: true, unseen: false } : b.open && b.selected ? b : { ...b, open: true, unseen: true }));
        return;
      }
      const acted = !!s.superActing && s.superActing.at !== lastAct;
      const moved = !!s.url && s.url !== lastUrl;
      lastAct = s.superActing?.at ?? lastAct;
      lastUrl = s.url ?? lastUrl;
      if (acted) setBrowserTab((b) => (b.selected && b.open ? b : { ...b, open: true, selected: b.open && b.selected, unseen: true }));
      else if (moved) setBrowserTab((b) => (b.open && !b.selected ? { ...b, unseen: true } : b));
    });
  }, [browserOk, chatBrowserKey, vault]);
  const termLeave = term.leave;
  const pickBrowser = useCallback(() => { termLeave(); setBrowserTab((b) => ({ open: true, selected: true, unseen: false, focus: b.focus + 1 })); }, [termLeave]);
  const leaveBrowser = useCallback(() => setBrowserTab((b) => (b.selected ? { ...b, selected: false } : b)), []);
  // Closing the tab closes the panel's Chrome too (owner 2026-11-27: a closed browser must not
  // hold RAM); the server waits for the Super only while it is using the page.
  const onPanelBrowser = props.onPanelBrowser;
  const closeBrowser = useCallback(() => {
    setBrowserTab((b) => ({ ...b, open: false, selected: false, unseen: false }));
    ptabs.pick('today');
    void onPanelBrowser?.({ op: 'close' });
  }, [ptabs, onPanelBrowser]);
  // ⌘W closes the shown browser tab; the last one closes the browser itself.
  const closeShownTab = useCallback(() => {
    if (chatBrowserKey) { closeBrowser(); return; }
    const s = readPanelBrowser(vault ?? '');
    if (s?.state === 'live' && s.tab && (s.tabs?.length ?? 0) > 1) void onPanelBrowser?.({ op: 'tab', do: 'close', id: s.tab });
    else closeBrowser();
  }, [vault, onPanelBrowser, closeBrowser, chatBrowserKey]);
  // A tab the Super opens (a new presentation, a job) is shown: the Browser tab steps back.
  const activeTabKey = ptabs.active?.key ?? null;
  const lastActiveTab = useRef(activeTabKey);
  useEffect(() => {
    if (lastActiveTab.current === activeTabKey) return;
    lastActiveTab.current = activeTabKey;
    if (activeTabKey !== null) { leaveBrowser(); termLeave(); }
  }, [activeTabKey, leaveBrowser, termLeave]);
  const plan: StagePlan & { page?: PagePanel } = useMemo(
    () => props.page ? planPage(items, view, size, { side: pageSide, tabs: ptabs.plan, panelWant, browser: ownTabSelected, ...(member ? { memberPanel: memberPanelChoice } : {}) }) : planStage(items, view, size, { dragging: pinned, terminals: props.terminals.length, agendaPill, selected, stripStart, railStart, asking: ownerAsk, layoutChoices: layoutChoices.length, groupExit: !!shownGroup, queueBand, queueUp, queueHeight, narrowPx, centreMin, recent: topped, leanRight: props.leanRight, miniRail: props.miniRail, folded: !sheetOpen }),
    [props.page, ptabs.plan, pageSide, panelWant, ownTabSelected, member ? 1 : 0, memberPanelChoice, items, view, size, pinned, props.terminals.length, agendaPill, selected, stripStart, railStart, ownerAsk, layoutChoices.length, shownGroup, queueBand, queueUp, queueHeight, narrowPx, centreMin, topped, props.leanRight, props.miniRail, sheetOpen],
  );
  cuesPlanRef.current = plan;
  // A narrow stage's tabs (owner 2026-11-17, round 2): a message he sends while a card's tab is
  // picked takes him back to the chat's tab; a reply meanwhile puts a dot on the chat's tab.
  const [chatUnread, setChatUnread] = useState(false);
  const cardOpen = !!plan.tabs && !plan.tabs.folded;
  const cardOpenRef = useRef(cardOpen);
  cardOpenRef.current = cardOpen;
  const toChatRef = useRef(() => setSheetOpen(false));
  toChatRef.current = () => setSheetOpen(false);
  useEffect(() => { if (!cardOpen) setChatUnread(false); }, [cardOpen]);
  useEffect(() => {
    const s = superSession;
    if (!s) return undefined;
    let last = chatMarks(s);
    return s.subscribe(() => {
      const now = chatMarks(s);
      if (cardOpenRef.current && now.own > last.own) toChatRef.current();
      else if (cardOpenRef.current && now.replies > last.replies) setChatUnread(true);
      last = now;
    });
  }, [superSession]);
  // The big card's slot scrolls into view whenever the selection moves (keys, a press, the Super).
  const stripBig = plan.strip?.big;
  useEffect(() => {
    const st = plan.strip;
    if (!st) return;
    const next = stripStartFor(st.start, st.visible, st.ids.indexOf(st.big));
    if (next !== st.start) setStripStart(next);
  }, [stripBig]); // eslint-disable-line react-hooks/exhaustive-deps
  // A wheel or trackpad over a strip that holds more than fit scrolls it, one slot a notch.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const onWheel = (e: WheelEvent) => {
      const box = el.getBoundingClientRect();
      const rl = planRef.current.rail;
      if (rl && rl.total > rl.visible && contains(rl.rect, e.clientX - box.left, e.clientY - box.top)) {
        if (Math.abs(e.deltaY) < 4) return;
        e.preventDefault();
        setRailStart(Math.min(rl.total - rl.visible, Math.max(0, rl.start + (e.deltaY > 0 ? 1 : -1))));
        return;
      }
      const st = planRef.current.strip;
      if (!st?.prev) return;
      if (!contains(st.rect, e.clientX - box.left, e.clientY - box.top)) return;
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (Math.abs(d) < 4) return;
      e.preventDefault();
      setStripStart(Math.min(st.ids.length - st.visible, Math.max(0, st.start + (d > 0 ? 1 : -1))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  const planRef = useRef(plan);
  planRef.current = plan;

  // ── Stage ready: the flights land on THIS plan, measured at the folded width (FE4) ──
  const readyRef = useRef(false);
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (readyRef.current || !el || el.clientWidth <= 0) return;
    if (el.clientWidth !== size.width || el.clientHeight !== size.height) return;  // a re-render with the measured size follows
    readyRef.current = true;
    props.onStageReady({ origin: el.getBoundingClientRect(), plan });
  });

  // ── Card views wait for the hand-over to land ──
  // A card's view (a whiteboard's Excalidraw, a web page's frame, a task, a note, an image)
  // fetches and lays itself out as it mounts; one Excalidraw mount restyles the whole document
  // (35-54 ms measured with a 300-task board in the project). Under a flight that is a dropped
  // frame, so the views mount once the choreography is over; until then a card shows its head.
  // Latched: a view that mounted stays mounted.
  const [viewsReady, setViewsReady] = useState(motion === 'idle');
  useEffect(() => { if (motion === 'idle') setViewsReady(true); }, [motion]);

  const byId = useMemo(() => new Map(state.containers.map((c) => [c.id, c] as const)), [state.containers]);
  const groupsById = useMemo(() => new Map(state.groups.map((g) => [g.id, g] as const)), [state.groups]);
  // Every card's readable name (superTitles.ts): a task by its title, a file by its name, never a path or slug.
  const { data: tasks } = useTaskList();
  const { data: boardList } = useWhiteboardList();
  const titleOf = useCallback((c: Container) => {
    if (c.kind === 'agenda') return t('super.agenda.label');
    if (c.kind === 'member') return t(`superStage.member.cards.${c.ref}`);
    const title = cardTitle(c, {
      chat: props.titleFor,
      team: (ref) => state.team.find((j) => j.id === ref)?.member,
      task: (slug) => tasks?.find((x) => x.slug === slug)?.name,
      whiteboard: (slug) => boardList?.find((x) => x.slug === slug)?.name,
      browser: () => tr(t, 'super.browser.tabName', '{name} · browser', { name: browserWho }),
    });
    // A member's child doing main Super's work (plan-r10 1): marked "Super için" on its stage. The
    // record names it by `workOrigin` (`main:<item>`); read through a cast, absent on older records.
    const origin = c.kind === 'chat' && hasOwnKey(state.children, c.ref) ? (state.children[c.ref] as { workOrigin?: unknown }).workOrigin : undefined;
    return typeof origin === 'string' && origin.startsWith('main:') ? `${title} · ${t('superStage.member.forSuper')}` : title;
  }, [props.titleFor, state.team, state.children, tasks, boardList, t, browserWho]);
  /** A team card's job and its status now (the view's `teamLive`); undefined when the job is gone. */
  const teamCardOf = useCallback((c: Container): TeamCard | undefined => {
    if (c.kind !== 'team') return undefined;
    const job = state.team.find((j) => j.id === c.ref);
    if (!job) return undefined;
    const live = state.teamLive?.[job.id];
    return { job, status: live?.status ?? null, lastLine: live?.lastLine ?? '', ...(live?.sessionId ? { sessionId: live.sessionId } : {}), ...(live?.resumable ? { resumable: true } : {}) };
  }, [state.team, state.teamLive]);
  /** A remote stage's child (no live session here): the row its status is read from. Null on the Mac. */
  const remoteRowOf = (sid: string): RemoteRow | null => (remote && hasOwnKey(state.children, sid) ? state.children[sid] : null);
  /** A group's cards as its tile shows them: kind, title and (a chat's) live state. */
  const membersOf = (g: SuperGroup): GroupMember[] => g.cards.flatMap((id) => {
    const c = byId.get(id);
    return c ? [{ id, kind: c.kind, title: titleOf(c), ...(c.kind === 'chat' ? { status: chatStatus(props.sessionFor(c.ref), remoteRowOf(c.ref)).kind } : {}) }] : [];
  });

  // ── Groups (2026-10-20): the one open panel (a group's, or Others'), and the drop target ──
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  useEffect(() => {
    // A panel whose group left the stage (dissolved, put in Others, a view change) closes.
    if (!openGroup) return;
    if (openGroup === 'others' ? !plan.others.length : openGroup === 'more' ? !plan.more : plan.cards[openGroup]?.where !== 'float') setOpenGroup(null);
  }, [openGroup, plan]);
  const closePanel = useCallback(() => setOpenGroup(null), []);
  // The panel a tile click opened (its double-click may finish on it), not one reopened by "back to the group".
  const [panelByTile, setPanelByTile] = useState(false);
  const openFromTile = useCallback((id: string) => { setPanelByTile(true); setOpenGroup(id); }, []);
  // The owner looks at a group (its panel) or a card full screen: reported when it opens, while it
  // stays open and when it closes, with the cards it shows (the last ones, if the group dissolved
  // meanwhile). A report that arrives after a picture's job moved on makes it his (tidy.ts).
  const layoutRef = useRef(onLayout);
  layoutRef.current = onLayout;
  const lookAt = (id: string | null | undefined) => {
    if (!id) return undefined;
    const shows = () => {
      const g = stateRef.current.groups.find((x) => x.id === id);
      return g ? [g.id, ...g.cards] : stateRef.current.containers.some((c) => c.id === id) ? [id] : [];
    };
    let last = shows();
    const look = () => {
      // Not while the window is hidden: nobody looks at a panel left open behind it.
      if (document.hidden) return;
      const now = shows();
      if (now.length) last = now;
      if (last.length) layoutRef.current({ touch: last });
    };
    look();
    // Never slower than Light mode's focused cadence: a look that starts while the window is
    // visible but not focused (×4) would otherwise outlast the server's grace.
    const timer = setInterval(look, Math.min(pollMs(LOOK_RENEW_MS), LOOK_RENEW_MS * LIGHT_POLL_FACTOR));
    return () => { clearInterval(timer); if (last.length) layoutRef.current({ touch: last }); };
  };
  useEffect(() => lookAt(openGroup !== 'others' && openGroup !== 'more' ? openGroup : null), [openGroup]); // eslint-disable-line react-hooks/exhaustive-deps
  // A stage that is no longer on screen (the overlay folded by a click or the hotkey) closes its
  // panel: a hidden panel would keep Escape and focus for the whole app.
  useEffect(() => { if (!props.visible) setOpenGroup(null); }, [props.visible]);

  // ── The shown slot: the ONE child chat mounted besides the centre (F11, D10) ──
  // On the page the panel's tabs are the window's own (usePageTabs), never the server's view: the
  // shown child is the first child chat the active tab draws in the panel. Reading the view there
  // left a job's tab with no live chat, only its summary (owner 26 Nov: "o session açılmalı").
  const shownCard = props.page
    ? ptabs.show.map((id) => state.containers.find((c) => c.id === id))
      .find((c) => c?.kind === 'chat' && hasOwnKey(state.children, c.ref) && plan.cards[c.id]?.where === 'present')
    : (() => {
      const shownRef = shownChild(state);
      return shownRef
        ? state.containers.find((c) => c.kind === 'chat' && c.ref === shownRef && ['half', 'present', 'sheet'].includes(plan.cards[c.id]?.where ?? ''))
        : undefined;
    })();
  const shownKey = shownCard ? `${shownCard.id}:${plan.cards[shownCard.id].where}` : '';
  const { onPageShown } = props;
  const pageShownCid = props.page ? shownCard?.ref ?? null : undefined;
  // A job's own tab is his to write in; a presentation that holds a child's chat stays read only.
  const jobTab = !!props.page && ptabs.active?.kind === 'job' && !!shownCard && ptabs.active.cards[0] === shownCard.id;
  useLayoutEffect(() => {
    onPageShown?.(pageShownCid === undefined ? null : { cid: pageShownCid, write: jobTab });
  }, [pageShownCid, jobTab, onPageShown]);
  useEffect(() => () => onPageShown?.(null), [onPageShown]);
  useLayoutEffect(() => { onSlotsChanged(); }, [shownKey, onSlotsChanged]);

  // ── The web budget: at most two live frames, most recently loaded first ──
  const [lru, setLru] = useState<string[]>([]);
  // What is open full screen (one at a time); its card gives up its own frame meanwhile.
  const [full, setFull] = useState<{ id: string; subject: CardFullscreen } | null>(null);
  // A card opened full screen is looked at too, while the stage is on screen.
  useEffect(() => lookAt(props.visible ? full?.id : null), [full?.id, props.visible]); // eslint-disable-line react-hooks/exhaustive-deps
  // The agent presents something NEW (superLayout.ts agentShowsNew): what the stage draws over the
  // view (a card full screen, a panel) closes, so it is in front of him and not behind a look he
  // left open. A full screen of a card the new view shows stays.
  const lastViewRef = useRef(state.view);
  useEffect(() => {
    const prev = lastViewRef.current;
    lastViewRef.current = state.view;
    if (!agentShowsNew(prev, state.view)) return;
    const shown = new Set(state.view.mode === 'half' && state.view.card ? [state.view.card] : state.view.cards ?? []);
    setFull((f) => (f && !shown.has(f.id) ? null : f));
    setOpenGroup(null);
  }, [state.view]);
  const webOnScreen = props.visible
    // A small or medium floating tile shows a page's title; the frame lives side by side,
    // presented, or in a large/wide floating card (owner 2026-10-22), within the same budget.
    ? state.containers.filter((c) => {
      const cp = c.kind === 'web' ? plan.cards[c.id] : undefined;
      // A filmstrip thumb and a card behind a narrow tab never show a live page (D13).
      if (!cp || cp.where === 'others' || cp.where === 'thumb' || cp.where === 'tab' || full?.id === c.id) return false;
      return cp.where !== 'float' || cp.size === 'large' || cp.size === 'wide';
    }).map((c) => c.id)
    : [];
  // Every page card, and the ones keeping their page now (on screen or parked off the stage). A
  // project file is parked too: rebuilt, it reloads and loses its scroll (owner 2026-11-01).
  const webCards = state.containers.filter((c) => c.kind === 'web').map((c) => c.id);
  // A group shown whole (owner 2026-10-28: "open all" means all): every page it presents loads,
  // and the extra frames come on top of the kept ones, so no parked page reloads for it.
  // Folded or hidden, the budget still answers for what was on screen: a fold must not evict it.
  const lastOnScreen = useRef<string[]>([]);
  if (props.visible) lastOnScreen.current = webOnScreen;
  const heldOnScreen = props.visible ? webOnScreen : lastOnScreen.current;
  const auto = autoFrames(!!shownGroup, heldOnScreen.length);
  const liveWeb = keptWebIds(lru, heldOnScreen, webCards, auto, MAX_KEPT_FRAMES + auto - MAX_LIVE_IFRAMES);
  cuesLiveWebRef.current = liveWeb;
  // A page that loaded on its own joins the recency list, so it stays alive when moved away.
  const liveKey = [...liveWeb].join(',');
  useEffect(() => {
    setLru((prev) => { const add = [...liveWeb].filter((id) => !prev.includes(id)); return add.length ? [...prev, ...add] : prev; });
  }, [liveKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Where each page card was last drawn: a parked one stays there, hidden, at its size.
  const lastRectRef = useRef(new Map<string, CardPlan>());
  for (const id of webCards) { const cp = plan.cards[id]; if (cp && cp.where !== 'others' && cp.where !== 'tab') lastRectRef.current.set(id, cp); }
  for (const id of [...lastRectRef.current.keys()]) if (!byId.has(id)) lastRectRef.current.delete(id);

  // ── The live browser budget: at most two cards re-render on frames, only while this window is
  //    visible and focused; the rest keep their last frame (AC7). ──
  const activity = useWindowActivity();
  const browserOnScreen = props.visible && activity.focused
    ? state.containers.filter((c) => c.kind === 'browser' && plan.cards[c.id] && !['others', 'thumb', 'tab'].includes(plan.cards[c.id].where)).map((c) => c.id)
    : [];
  const liveBrowser = liveWebIds(lru, browserOnScreen, MAX_LIVE_BROWSERS);
  useEffect(() => {
    setLru((prev) => (prev.every((id) => byId.has(id)) ? prev : prev.filter((id) => byId.has(id))));
  }, [byId]);

  // ── The owner's gestures ──
  /** After a card leaves the stage, focus goes to the next card or the stack, never <body>. */
  const focusAfter = (id: string) => {
    const order = planRef.current.order.filter((k) => k !== id && planRef.current.cards[k]?.where !== 'others');
    const at = Math.max(0, planRef.current.order.indexOf(id));
    const next = order.find((k) => planRef.current.order.indexOf(k) > at) ?? order[0];
    requestAnimationFrame(() => {
      const el = next ? rootRef.current?.querySelector<HTMLElement>(`[data-stage-key="${cssEsc(next)}"]`) : null;
      if (el) el.focus();
      else stackRef.current?.focus();
    });
  };
  /** Cards closed for good (the stage's close, a group's close-all, a panel's ×): out of the
   *  live pages' recency list too. */
  const closeCards = (ids: readonly string[]) => {
    setLru((prev) => ids.reduce(dropFromLru, prev));
    onLayout({ closed: [...ids] });
  };
  const actions = {
    onSideBySide: (id: string) => {
      const c = byId.get(id);
      if (!c) return;
      if (c.kind === 'web') setLru((prev) => touchLru(prev, id));
      onLayout(c.place === 'others' ? { cards: [{ id, place: 'float' }], view: { mode: 'half', card: id } } : { view: { mode: 'half', card: id } });
    },
    onToOthers: (id: string) => { if (remote) return; onLayout({ cards: [{ id, place: 'others' }] }); focusAfter(id); },
    onAskAbout: (id: string) => {
      const c = byId.get(id);
      const g = groupsById.get(id);
      if (c) props.onAskAbout(id, titleOf(c));
      else if (g) props.onAskAbout(id, g.name);
    },
    onClose: (id: string) => {
      // The agenda's close collapses it to its corner pill (owner 2026-10-22 23:44); never removed.
      if (byId.get(id)?.kind === 'agenda') {
        onLayout({ agenda: 'min' });
        requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>('[data-testid="super-agenda-pill-btn"]')?.focus());
        return;
      }
      // A member's own card is never closed (plan r4 K3, G4).
      if (byId.get(id)?.kind === 'member') return;
      if (remote) return;
      closeCards([id]); focusAfter(id);
    },
    onEndSession: (id: string, whenDone: boolean) => {
      const c = byId.get(id);
      if (c?.kind !== 'chat' || remote) return;
      props.onEndChild(c.ref, whenDone);
      if (!whenDone) focusAfter(id);
    },
    onKeepRunning: (id: string) => {
      const c = byId.get(id);
      if (c?.kind === 'chat' && !remote) props.onKeepChild(c.ref);
    },
    onMinimize: (id: string) => {
      // Presenting: the set-guarded exit, so a minimize never floats the agent's newer presentation.
      onLayout(view.mode === 'present' ? exitPatch() : { view: { mode: 'float' } });
      requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-stage-key="${cssEsc(id)}"]`)?.focus());
    },
    onLoadWeb: (id: string) => setLru((prev) => touchLru(prev, id)),
    onOpenPage: props.onOpenPage,
    /** The owner's size (the menu, the corner handle): his choice, written once. A card he
     *  placed keeps its inner top corner (anchoredPos), so it grows away from the centre. */
    onSize: (id: string, next: ContainerSize, pin?: boolean) => {
      const c = byId.get(id);
      const cp = planRef.current.cards[id];
      if (!c || !cp) return;
      if (sizeOf(c) === next && c.sizeBy === 'owner') return;
      const at = growAt(id, pin);
      const pos = at ? anchoredPos(at.free, at.rect, next, at.side) : undefined;
      if (next === 'large' || next === 'wide') { if (c.kind === 'web') setLru((prev) => touchLru(prev, id)); }
      // A card he grew in place is his latest act: it keeps its spot over his earlier drops, as `fitsNow` asked.
      if (pos) liftOnTop(id);
      onLayout({ cards: [{ id, size: next, ...(pos ? { pos } : {}) }] });
    },
    onFullscreen: (id: string, subject: CardFullscreen) => setFull({ id, subject }),
  };
  // A card chip clicked in the chat: the same as a click on the card (side by side) or its group's
  // tile (the group's panel). A card gone meanwhile does nothing.
  const focusCardDone = props.onFocusCardDone;
  const focusCard = props.focusCard;
  const focusRef = useRef({ side: actions.onSideBySide, group: openFromTile });
  focusRef.current = { side: actions.onSideBySide, group: openFromTile };
  useEffect(() => {
    if (!focusCard) return;
    if (byId.has(focusCard)) focusRef.current.side(focusCard);
    else if (groupsById.has(focusCard)) focusRef.current.group(focusCard);
    focusCardDone?.();
  }, [focusCard, focusCardDone, byId, groupsById]);
  /**
   * Where a card grows (owner 2026-10-29, "alan var mı?"): a card he placed, or one he grows by its
   * corner (`pin`), grows from its inner top corner where it is drawn; an auto card sized from the
   * menu stays in its column. Asked the same way by the check and by the write.
   */
  function growAt(id: string, pin?: boolean): { free: Rect; rect: Rect; side: 'left' | 'right' } | undefined {
    const c = byId.get(id);
    const p = planRef.current;
    const cp = p.cards[id];
    if (!c || !cp || cp.where !== 'float' || (!c.pos && !pin)) return undefined;
    const side = c.pos ? (c.pos.x < 0.5 ? 'left' : 'right') : cp.rect.x + cp.rect.width / 2 < p.centre.x + p.centre.width / 2 ? 'left' : 'right';
    return { free: p.free, rect: cp.rect, side };
  }
  /** Whether a size can be drawn for this card now: the plan the window draws (its options), asked with that size. */
  const canFit = (id: string, next: ContainerSize, pin?: boolean) => fitsNow(items, view, size, id, next,
    { terminals: props.terminals.length, agendaPill, asking: ownerAsk, queueUp, queueHeight, narrowPx, centreMin, recent: topped, leanRight: props.leanRight }, growAt(id, pin));
  // A card closed meanwhile takes its full-screen view with it.
  useEffect(() => { if (full && !byId.has(full.id)) setFull(null); }, [byId, full]);

  // ── A presentation (plan-r2 D7, D11-D13): every gesture names the cards the owner SAW ──
  const pickLayout = (layout: PresentLayout) => onLayout({ presentLayout: { layout, cards: presented } });
  const toggleBar = () => onLayout({ chat: { value: plan.chat === 'bar' ? null : 'bar', cards: presented } });
  // The group to reopen once the stage has left the presentation (the record answers first).
  const backTo = useRef<{ id: string; at: number } | null>(null);
  // When the owner last stepped the queue: only his step scrolls the chat (AC3, D4).
  const queueGestureAt = useRef(0);
  const exitPresentation = () => {
    backTo.current = shownGroup ? { id: shownGroup, at: Date.now() } : null;
    // Closing a queued presentation opens the next (the server's rule): the chat follows it (AC3).
    // The last one opens nothing, so no later push may take the mark (D4).
    if (qc.showing && (pq?.items.length ?? 0) > 1) queueGestureAt.current = Date.now();
    onLayout(exitPatch());
  };
  // ── The presentation queue's gestures (AC2, AC5): each names the item his window showed ──
  const queueStep = (op: QueueStep['op']) => {
    if (!pq || !pqHead) return;
    // Only a step that opens a presentation marks his gesture: "Finish" on the last opens none (D4).
    if (op === 'resume' || (op === 'next' && pq.items.length > 1)) queueGestureAt.current = Date.now();
    onLayout({ queue: { op, item: pqHead.id } });
  };
  // The item his gesture opened is shown: the Super chat scrolls to the answer that brought it
  // (AC3). Only after his own step, never on a push (D4).
  const shownItem = qc.showing ? pqHead : undefined;
  useEffect(() => {
    if (!shownItem || !state.session || Date.now() - queueGestureAt.current > QUEUE_JUMP_MS) return;
    queueGestureAt.current = 0;
    sendQueueJump(state.session, shownItem.cards);
  }, [shownItem?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // A presentation is named by its group when it shows one whole (field 2026-11-15: a group of four
  // read as its first picture's title, so "now" and "next" carried the same name), else its card.
  const itemName = (cards: readonly string[]) => {
    const g = presentedGroup(cards, state.groups, state.containers);
    if (g) return g.name;
    const c = byId.get(cards[0] ?? '');
    return c ? titleOf(c) : '';
  };
  // The frame's tabs (owner 2026-11-15, option C): the shown presentation, then the queue after it.
  const presentTabs: PresentTab[] = qc.showing && pq && pqHead
    ? pq.items.map((it, i) => ({ key: it.id, name: itemName(it.cards), count: it.cards.length, kind: i === 0 ? 'current' as const : i === 1 ? 'next' as const : 'later' as const }))
    : [{ key: 'shown', name: itemName(presented), count: presented.length, kind: 'current' as const }];
  useEffect(() => {
    const b = backTo.current;
    if (!b || plan.mode === 'present') return;
    backTo.current = null;
    // A late answer (another view took over meanwhile) opens nothing.
    if (Date.now() - b.at < BACK_TO_GROUP_MS && plan.cards[b.id]?.where === 'float') { setPanelByTile(false); setOpenGroup(b.id); }
  }, [plan]);
  const presentKeysRef = useRef({ exit: exitPresentation, plan, full: !!full });
  presentKeysRef.current = { exit: exitPresentation, plan, full: !!full };
  // The page's presentation keys are its tabs' own (below); the stage's stay off there.
  const presenting = plan.mode === 'present' && props.visible && !props.page;
  useEffect(() => {
    if (!presenting) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const ae = document.activeElement as HTMLElement | null;
      // Whatever owns the key first keeps it (AgentSurface's fold list, plus the stage's own).
      // A chat on the stage (the Super's, a shown child's) owns its keys: its question card pages
      // and answers on the arrows and Esc.
      if (ae && (ae.tagName === 'IFRAME' || ae.isContentEditable || ae.closest('input, textarea, select, .agent-composer, .agent-pane-slot, [data-super-slot], .cmd-modal'))) return;
      if (presentKeysRef.current.full || pdfReaderTakes(e, ae)) return;
      // A full-window viewer owns Esc; a PDF card's own embedded viewer is no such window.
      if (document.querySelector(PRESENT_KEY_OWNERS)) return;
      if (document.querySelector('.super-add-menu, .super-group-panel, .super-size-menu, .super-close-choice, .super-zoom[data-inspect], [data-testid="super-zoom-clear-ask"], [data-resizing], .super-surface[data-dragging]')) return;
      const p = presentKeysRef.current.plan;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); presentKeysRef.current.exit(); return; }
      // ←/→: the next big card of a filmstrip, the next tab of an open narrow sheet (folded, the
      // tab row's own keys move focus). The strip's own fixed order: the selection walks it.
      const ids = p.strip?.ids ?? (p.tabs?.folded ? undefined : p.tabs?.ids);
      if (!ids || ids.length < 2 || !rootRef.current?.contains(ae)) return;
      const at = ids.indexOf(p.strip?.big ?? ids.find((id) => p.cards[id]?.where === 'sheet') ?? ids[0]);
      e.preventDefault();
      setSelected(ids[(at + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length]);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [presenting, view.cards]);

  // ── The add menu: the owner's own way to open a card ──
  // `plan.phone` is a width, a window beside an open sidebar reaches it too; a real phone has no prop.
  const canAdd = !!props.onOpenCard && !remote;
  const [addMenu, setAddMenu] = useState<{ x: number; y: number; byButton: boolean } | null>(null);
  const addBtnRef = useRef<HTMLElement | null>(null);
  const addBusy = useRef(false);
  const addByButton = useRef(false);
  addByButton.current = addMenu?.byButton ?? false;
  const closeAddMenu = useCallback(() => {
    // Focus goes back to the ⋯ only while it is on screen (a chat folded to the bar hides it).
    const back = addBtnRef.current;
    if (addByButton.current && back?.isConnected && back.offsetParent) back.focus();
    setAddMenu(null);
  }, []);
  useEffect(() => { if (!props.visible || !canAdd) setAddMenu(null); }, [props.visible, canAdd]);
  // The ⋯ it opened under left with the head: the menu goes too.
  useEffect(() => { if (plan.chat === 'bar' && addByButton.current) setAddMenu(null); }, [plan.chat]);
  // The head's ⋯ → Add a card: the menu opens under the ⋯, right-aligned to it, and gives focus
  // back to the ⋯ when it closes. The ⋯ itself is no toggle of this menu: a press on it closes
  // this one (an outside press) and opens the ⋯ menu.
  const noToggle = useRef<HTMLElement | null>(null);
  const openAddMenu = useCallback((anchor: HTMLElement) => {
    const b = anchor.getBoundingClientRect();
    const r = rootRef.current?.getBoundingClientRect();
    if (!r) return;
    addBtnRef.current = anchor;
    setAddMenu({ x: b.right - r.left - MENU_WIDTH, y: b.bottom - r.top + 4, byButton: true });
  }, []);
  // Only the stage's own empty floor: a card, the chat, the agenda, Others and a page keep theirs.
  const onStageContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || !canAdd || drag || full || motion !== 'idle') return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    setAddMenu({ x: e.clientX - r.left, y: e.clientY - r.top, byButton: false });
  };
  // A card that landed in Others opens nothing the owner can see: one line says where it went.
  // Asked of the plan that draws the answer, once the card has come out of the stage's hold.
  const [opened, setOpened] = useState<{ id: string; groupId: string | null } | null>(null);
  const [inOthersNote, setInOthersNote] = useState(0);
  useEffect(() => {
    if (!opened || !byId.has(opened.id) || stageCues.held.has(opened.id)) return;
    setOpened(null);
    // A card in a group is drawn by its group, whether or not this open put it there.
    const group = opened.groupId ?? state.groups.find((g) => g.cards.includes(opened.id))?.id;
    if (plan.cards[group ?? opened.id]?.where === 'others') setInOthersNote((n) => n + 1);
  }, [opened, plan, byId, stageCues.held, state.groups]);
  useEffect(() => {
    if (!inOthersNote) return undefined;
    const timer = setTimeout(() => setInOthersNote(0), ADD_NOTE_MS);
    return () => clearTimeout(timer);
  }, [inOthersNote]);
  const openCard = useCallback(async (body: SuperOpenBody) => {
    if (!props.onOpenCard) return;
    setOpened(await props.onOpenCard(body));
  }, [props.onOpenCard]);

  const onUngroup = (id: string) => { setOpenGroup(null); onLayout({ ungroup: [id] }); };
  /** Every card of a group at once, in the layout its cards pick (2 compare, 3-8
   *  filmstrip, pictures and clips filmstrip). The cards stay in the group; a group in Others comes out. */
  const presentGroup = (id: string) => {
    const g = groupsById.get(id);
    const cards = g ? groupPresentCards(g, state.containers) : [];
    if (!g || !cards.length) return;
    setOpenGroup(null);
    onLayout({ ...(g.place === 'others' ? { cards: [{ id, place: 'float' as const }] } : {}), view: { mode: 'present', cards } });
  };
  // Closing groups (owner 2026-10-25): every card of the group goes the way its own close does,
  // except a live job's card (the server's rule, mirrored): that one stays. A plain card is
  // closed in one patch; a finished chat is ended (its tab closes, the transcript stays).
  const closableIn = (groupIds: readonly string[]): Container[] => {
    const seen = new Set<string>();
    const out: Container[] = [];
    for (const gid of groupIds) {
      for (const id of groupsById.get(gid)?.cards ?? []) {
        const c = byId.get(id);
        if (!c || seen.has(id) || c.kind === 'agenda' || c.kind === 'member') continue;
        seen.add(id);
        const live = c.kind === 'chat' && childIsLive(state, c.ref, props.sessionFor(c.ref) ? chatStatus(props.sessionFor(c.ref)).kind : null);
        if (!live) out.push(c);
      }
    }
    return out;
  };
  /** `keepPanel`: one group closed from Others' ×, the panel stays open on the rest. */
  const closeGroups = (groupIds: readonly string[], keepPanel = false) => {
    const cards = closableIn(groupIds);
    if (!cards.length) return;
    if (!keepPanel) setOpenGroup(null);
    const plain = cards.filter((c) => c.kind !== 'chat').map((c) => c.id);
    if (plain.length) closeCards(plain);
    for (const c of cards) if (c.kind === 'chat') props.onEndChild(c.ref, false);
    if (!keepPanel) requestAnimationFrame(() => stackRef.current?.focus());
  };
  /** A tile's × in Others (GroupPanel): the stage's own close for its kind (panelCloseOf). The
   *  remote screen closes nothing (remoteStage.ts), so it draws no ×. */
  const panelCloseFor = (id: string): PanelClose | null => {
    if (remote) return null;
    if (isGroupId(id)) return groupsById.has(id) ? panelCloseOf({ kind: 'group', closable: closableIn([id]).length }) : null;
    const c = byId.get(id);
    if (!c) return null;
    if (c.kind !== 'chat') return panelCloseOf({ kind: c.kind });
    const ending = props.endPending.has(c.ref) ? 'pending' : props.endFailed.has(c.ref) ? 'failed' : undefined;
    return panelCloseOf({ kind: 'chat', busy: childBusyOf(props.sessionFor(c.ref)), ending });
  };
  const panelSessionOf = (id: string): ChatSession | undefined => {
    const c = byId.get(id);
    return c?.kind === 'chat' ? props.sessionFor(c.ref) : undefined;
  };
  const closeFromPanel = (id: string, close: PanelClose) => {
    if (remote) return;
    runPanelClose(id, close, {
      closeCard: (cid) => closeCards([cid]),
      endChat: (cid, whenDone) => { const c = byId.get(cid); if (c?.kind === 'chat') props.onEndChild(c.ref, whenDone); },
      closeGroup: (gid) => closeGroups([gid], true),
    });
  };
  const othersGroupIds = plan.others.filter(isGroupId);
  dragDeps.current = {
    rootRef, layerRef, planRef, stateRef, byId, groupsById, titleOf, onLayout, actions, liftOnTop, setOpenGroup,
    groupWord: t('super.group.word'), onSize: actions.onSize, canFit, noRoom: t('super.size.noRoomDrag'),
  };
  /** A card clicked in a panel: side by side; a group in Others: back on the stage. */
  const openFromPanel = (id: string) => {
    setOpenGroup(null);
    if (isGroupId(id)) onLayout({ cards: [{ id, place: 'float' }] });
    else actions.onSideBySide(id);
  };
  const returnFocusTo = useCallback((key: string) => () => requestAnimationFrame(() => {
    const el = key === 'others' ? stackRef.current : key === 'more' ? moreRef.current ?? stackRef.current
      : rootRef.current?.querySelector<HTMLElement>(`[data-stage-key="${cssEsc(key)}"]`);
    el?.focus();
  }), []);
  const returnFocus = useMemo(() => returnFocusTo(openGroup ?? 'others'), [returnFocusTo, openGroup]);

  /** A card as it sits in a panel: the same tile it is on the stage. */
  const renderPanelItem = (id: string) => {
    const g = groupsById.get(id);
    if (g) {
      return (
        <div className="super-panel-tile super-panel-tile--group">
          <TileSheets />
          <div className="super-panel-clip"><GroupTile group={g} members={membersOf(g)} /></div>
        </div>
      );
    }
    const c = byId.get(id);
    if (!c) return null;
    if (c.kind === 'chat') {
      return <PanelChatTile session={props.sessionFor(c.ref)} child={state.children[c.ref]} title={titleOf(c)} asksOwner={asking.get(c.ref) ?? false} remoteChild={remoteRowOf(c.ref)} />;
    }
    const team = teamCardOf(c);
    if (team) return <div className="super-panel-tile"><div className="super-panel-clip"><TeamTile card={team} /></div></div>;
    return <div className="super-panel-tile"><div className="super-panel-clip"><KindTile container={c} title={titleOf(c)} viewReady={viewsReady} /></div></div>;
  };

  // ── The centre ──
  // The stage follows the Super Agent's STATUS (the centre's glow and the mascot), never its every
  // token: its transcript re-renders itself (liveSession.ts).
  useLiveSession(superSession, () => { const s = chatStatus(superSession); return `${s.kind}|${s.mood}`; });
  const status = superCentreStatus(superSession, ownerAsk);

  const head = bandHeadFor(state, bandFocus);
  // What each child's card says it waits on the owner for: a question it asks, or something only he can do.
  const asking = useMemo(() => {
    const m = new Map<string, AsksOwner>();
    for (const q of state.queue.filter(needsOwner)) if (m.get(q.sessionId) !== 'owner') m.set(q.sessionId, q.kind === 'owner' ? 'owner' : 'ask');
    return m;
  }, [state.queue]);
  // The centre's event lines read the children's titles and which batches render full: published
  // for the super session, notified only when one of them changes (superJobsStore).
  const superId = superSession?.claudeId ?? null;
  const titleKey = Object.keys(state.children).map((sid) => `${sid}=${props.titleFor(sid)}`).join('\u0001');
  // A member's requests from main, by item (the live delivery chip's text comes from here).
  const requestTexts = useMemo(() => {
    const out: Record<string, { kind: 'request' | 'reply'; text: string }> = {};
    for (const q of state.queue) {
      if ((q.kind === 'request' || q.kind === 'reply') && typeof q.text === 'string' && q.text) out[q.id] = { kind: q.kind, text: q.text };
    }
    return out;
  }, [state.queue]);
  const requestKey = Object.entries(requestTexts).map(([id, r]) => `${id}:${r.kind}:${r.text.length}`).join(',');
  const batchKey = `${state.ownerBatches.join(',')}|${(state.mainBatches ?? []).join(',')}|${(state.countBatches ?? []).join(',')}|${requestKey}`;
  const titleForRef = useRef(props.titleFor);
  titleForRef.current = props.titleFor;
  // Published once the stage has landed, never mid-flight: a change re-renders the centre's
  // transcript, which must not cost a frame of the hand-over. Kept across a take-back (only the
  // super session's own chat reads it), so the next hand-over re-renders nothing.
  useEffect(() => {
    if (!superId || motion === 'running') return;
    publishSuperEventContext(superId, {
      ownerBatches: state.ownerBatches,
      // A member's turns for main Super: "Super için" on its stage, never unread (plan-r10 1).
      ...(state.mainBatches?.length ? { mainBatches: state.mainBatches } : {}),
      countBatches: state.countBatches ?? [],
      ...(Object.keys(requestTexts).length ? { requests: requestTexts } : {}),
      titleFor: (c) => titleForRef.current(c),
    }, `${batchKey}\u0002${titleKey}`);
  }, [superId, batchKey, titleKey, state.ownerBatches, state.mainBatches, state.countBatches, requestTexts, motion]);
  // The agenda and the question band read the same record and the children's live sessions (0 requests).
  // A member waiting on him (a `member` mirror) is named by its title, read from the roster.
  const agendaRoster = useAgents({ enabled: !member && (state.queue.some((q) => q.kind === 'member' && q.state !== 'done') || (state.teamToday?.length ?? 0) > 0) }).data;
  // An AI Team member as Today draws them: the roster's photo and name (its slug until it loads).
  const teamMember = (slug: string): TodayMember => {
    const a = findAgent(agendaRoster, slug);
    return { slug, name: a?.title || slug, hasPhoto: !!a?.hasPhoto, face: a?.face ?? null };
  };
  // A routine waiting on him is named by its own title (K7): routine items live only in main's
  // record, so a member's stage never reads the list. Same query key as the approvals read below,
  // so it costs no second request.
  const agendaRoutines = useAutomations({ enabled: !member && state.queue.some((q) => q.kind === 'routine' && q.state !== 'done') }).data;
  const jobLook: JobLook = jobLookOf({
    sessionFor: props.sessionFor, titleFor: props.titleFor, nameFor: props.nameFor, children: state.children, superTitle: t('super.centre.name'),
    memberTitleFor: (slug) => findAgent(agendaRoster, slug)?.title ?? '',
    routineTitleFor: (slug) => routineTitleIn(agendaRoutines, slug),
  });
  // A child the agenda points at (a permission waiting on the owner) shows beside the centre,
  // and the agenda stays with it (presented together, the agenda last): a page side by side
  // would send the agenda to Others, and the owner reads on from it.
  // A child's chat shown on its own (an event line's name, a card's Open job). ON THE PAGE (main's
  // and a member's) it is the job's own tab, the very verb a job row's "Aç" runs: the stage's
  // side-by-side view adds no tab for a job whose tab is already open, so the press fell back to
  // Today and seemed to do nothing (field 2026-12-09, a member's Open job). False: not one of
  // this stage's cards.
  const showJobCard = (sid: string): boolean => {
    const c = state.containers.find((k) => k.kind === 'chat' && k.ref === sid);
    if (!c) return false;
    if (props.page) {
      ptabs.openJob(c.id);
      setPageSide('panel');
    } else actions.onSideBySide(c.id);
    return true;
  };
  const showChild = (sid: string) => {
    const c = state.containers.find((k) => k.kind === 'chat' && k.ref === sid);
    if (!c) return;
    // A child waiting on the owner: the card it waits on comes into view with it.
    const wait = state.queue.find((q) => q.sessionId === sid && q.kind === 'owner' && q.state !== 'done');
    const agenda = state.containers.find((k) => k.kind === 'agenda');
    const agendaShown = !!agenda && !!plan.cards[agenda.id] && plan.cards[agenda.id].where !== 'others';
    if (props.page || !agenda || !agendaShown) showJobCard(sid);
    else onLayout({ ...(c.place === 'others' ? { cards: [{ id: c.id, place: 'float' as const }] } : {}), view: { mode: 'present', cards: [c.id, agenda.id] } });
    if (wait) showOwnerCard(wait.wait);
  };
  // The handle is the stage ON SCREEN's: a warm one behind it never takes it over.
  if (props.stageShowChild && !props.warm) props.stageShowChild.current = { show: showChild, showCard: actions.onSideBySide, ready: plan.width > 0 && props.visible };
  // The super's own question (or an approval) in the agenda: its card in the centre chat.
  const showQuestion = (item: string) => {
    // An AI Team approval: its row on the Super's own approval card.
    const asked = state.queue.find((q) => q.id === item);
    if (asked?.kind === 'approval' && asked.member && showMemberApproval(asked.member, rootRef.current ?? document)) return;
    // On the one-column page the chat comes back first, so the jump has somewhere to land.
    if (props.page && plan.page?.switch && pageSide === 'panel') flushSync(() => setPageSide('chat'));
    if (showQuestionCard(item, superSession?.container)) {
      // The page jumps to it like Slack: a short pink band on the question it landed on.
      if (props.page) {
        const card = [...(superSession?.container ?? document).querySelectorAll<HTMLElement>('[data-testid="super-question-card"]')].find((el) => el.dataset.item === item);
        if (card) { card.setAttribute('data-flash', 'true'); window.setTimeout(() => card.removeAttribute('data-flash'), 1600); }
      }
      return;
    }
    // A band item (a refused command, a permission, a stopped member): the band shows THAT item,
    // answerable in place, and flashes so his eye lands on it.
    const inBand = !!asked && bandHeadFor(state, item)?.id === item;
    if (inBand) flushSync(() => setBandFocus(item));
    const band = (rootRef.current ?? document).querySelector<HTMLElement>('[data-testid="super-queue-head"]');
    // Brought into view and marked only when it shows THAT item: never another item's answer.
    if (band && inBand) {
      band.scrollIntoView({ block: 'center' });
      band.setAttribute('data-flash', 'true');
      window.setTimeout(() => band.removeAttribute('data-flash'), 1600);
    }
  };
  // The agenda card (owner 2026-10-22: a card on the stage, not a column; the super's notepad):
  // drawn by SuperAgenda inside the card's own chrome. Off the stage (closed, in Others, hidden
  // by a page side by side), the centre's head offers it back.
  const agendaCard = state.containers.find((k) => k.kind === 'agenda');
  const agendaOnStage = !!agendaCard && !!plan.cards[agendaCard.id] && plan.cards[agendaCard.id].where !== 'others';
  // The owner's press always shows it (end review r1): closed, in Others or in a group, the
  // server brings it back floating, out of its group (and a page side by side or a presentation,
  // which keeps every other card in Others, gives way to the floating stage); on a stage too
  // narrow to float cards, or one too full to draw it, it opens side by side instead.
  const viewMode = state.view.mode;
  const agendaGrouped = !!agendaCard && state.groups.some((g) => g.cards.includes(agendaCard.id));
  const openAgenda = () => {
    // Floating already but not drawn (a stage too full): side by side. Minimised: restored where it stood.
    if (agendaCard && (plan.narrow || (agendaCard.place === 'float' && !agendaCard.min && !agendaGrouped && viewMode === 'float'))) {
      actions.onSideBySide(agendaCard.id);
      return;
    }
    onLayout(viewMode === 'float' ? { agenda: 'open' } : viewMode === 'present' ? { agenda: 'open', ...exitPatch() } : { agenda: 'open', view: { mode: 'float' } });
    // Focus follows the card back (the pill that held it is gone).
    if (agendaCard) requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-stage-key="${cssEsc(agendaCard.id)}"]`)?.focus());
  };
  // A child's name in an event line, a card's Open job: that child's chat (showJobCard).
  const showJobRef = useRef(showJobCard);
  showJobRef.current = showJobCard;
  const warmRef = useRef(!!props.warm);
  warmRef.current = !!props.warm;
  // Never `inert` (it restyles the whole chat at each switch): Tab into a warm stage, covered by
  // the stage shown, lets go of the focus instead.
  useEffect(() => {
    const el = rootRef.current;
    if (!props.warm || !el) return undefined;
    const away = (e: FocusEvent) => { (e.target as HTMLElement | null)?.blur?.(); };
    el.addEventListener('focusin', away);
    return () => el.removeEventListener('focusin', away);
  }, [props.warm]);
  // A warm (hidden) stage leaves a job row to the stage on screen.
  useEffect(() => onOpenJobRow((row) => !warmRef.current && row.startsWith('c:') && showJobRef.current(row.slice(2))), []);
  // "Write about this" on a line: its About chip goes into the centre's composer. Only while
  // the super chat is there to write in. A narrow stage's open sheet first folds to its tabs, so
  // the composer the chip lands in is in view.
  const onWriteAbout = props.onWriteAbout;
  const writeAbout = onWriteAbout && superSession && superSession.status !== 'closed'
    ? (row: AgendaRow) => {
      // A narrow stage's open sheet folds to its tabs (window state, so a remote screen may too):
      // the composer the chip lands in is then in view and the view stays his.
      if (plan.tabs && !plan.tabs.folded) setSheetOpen(false);
      onWriteAbout(row);
    }
    : undefined;
  // ↩ on a job's card (C4): gated exactly like writeAbout (D6).
  const onWriteAboutCardProp = props.onWriteAboutCard;
  const writeAboutCard = onWriteAboutCardProp && superSession && superSession.status !== 'closed'
    ? (id: string, title: string) => {
      if (plan.tabs && !plan.tabs.folded) setSheetOpen(false);
      onWriteAboutCardProp(id, title);
    }
    : undefined;
  // An agenda row's press (ajanda-filtre C5): a chat folded to its bar unfolds first, so the
  // filtered thread is on screen; a stage too narrow to float cards goes back to floating.
  const onThreadProp = props.onThread;
  const threadRowKey = useThreadFilter(superSession?.claudeId)?.rowKey ?? null;
  const pressThreadRow = onThreadProp && superSession
    ? (p: ThreadPress): boolean => {
      const on = onThreadProp(p);
      if (on && !remote) {
        if (plan.chat === 'bar') onLayout({ chat: { value: null, cards: presented } });
        else if (plan.narrow && viewMode !== 'float') onLayout({ view: { mode: 'float' } });
      }
      return on;
    }
    : undefined;
  // Task jobs waiting on the owner (M1, AI Team v2 C2): listed in Waiting on you, no session needed.
  const inboxRows = useOwnerInbox().data ?? [];
  // A member's page lists only its own task waits (another member's never shows here).
  const taskRows = inboxRows.filter((r) => r.kind.startsWith('task-') && (!member || r.agent === member.slug));
  // The 24-hour brain sync stopped on him (a conflict, a scrub block): told here, it closes itself.
  const syncRows = member ? [] : inboxRows.filter((r) => r.kind === 'brain-sync-paused');
  // What waits for his approval on this Mac (owner 2026-11-06): asked here, on the main Super's
  // screen, never only on the AI Team page. A member's own stage has its own band.
  const teamAgents = useAgents({ enabled: !member }).data;
  const teamAutomations = useAutomations({ enabled: !member }).data;
  const approvals = useMemo(() => (member ? [] : superApprovals(teamAgents, teamAutomations)), [member, teamAgents, teamAutomations]);
  // Every app card waiting in this project, whoever asked (owner 2026-11-13): drawn here because
  // the request exists, never only when an agent pasted its block.
  const appCards = useWaitingAppCards(!member && !remote);
  // ...and each one opens by itself as a pop-up, one at a time (owner 2026-11-16).
  // Only over the Super screen he is looking at: never a folded stage or a project in the background.
  const { isActive: projectOnScreen } = useVault();
  const appPopup = useAppPopup(appCards, !member && !remote && props.visible && projectOnScreen);
  // A member `super team ask` was refused for already has its own Waiting row (the queue's).
  const agendaApprovals = agendaApprovalRows(approvals, state.queue);
  // Its row on the card; when the card is not on screen (a presentation's folded chat, a folded
  // stage), the member's AI Team stage, never a row that does nothing.
  const showApproval = (key: string) => {
    if (showApprovalRow(key, rootRef.current ?? document)) return;
    const it = approvals.find((a) => a.keys.includes(key));
    if (it) requestOpenAgents({ slug: it.member });
  };
  // The approval card takes room above the centre chat like a member's top area: the chat is
  // re-placed when it comes, goes or changes height.
  // The last decision's answer lives here, not in the card, so deciding the last row still says
  // what happened where he is looking before the card goes.
  const [approvalNote, setApprovalNote] = useState('');
  const betaFeatures = useBetaFeatures();
  useEffect(() => {
    if (!approvalNote) return undefined;
    const id = window.setTimeout(() => setApprovalNote(''), 4000);
    return () => window.clearTimeout(id);
  }, [approvalNote]);
  // A person waiting on his word in a group or channel (slack-izin-profili C4): the Mac copy of
  // the access and draft cards, in the band over the main Super's chat (never a member's stage,
  // never a remote screen), whatever layout the agenda has.
  const accessCards = useAccessCards(!props.remote && !member).data?.cards ?? [];
  const approvalsTop = !member && (approvals.length > 0 || appCards.length > 0 || approvalNote !== '' || accessCards.length > 0);
  useEffect(() => {
    slotsChangedRef.current();
    const el = memberTopRef.current;
    if (!approvalsTop || !el || typeof ResizeObserver === 'undefined') return undefined;
    let last = el.offsetHeight;
    const ro = new ResizeObserver(() => {
      const h = el.offsetHeight;
      if (h === last) return;
      last = h;
      slotsChangedRef.current();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [approvalsTop]);
  const { bus } = useVaultId();
  // A member card's section title or "All work ›" opens that card as a panel tab (⌘W returns).
  const openMemberCard = (ref: MemberCardRef) => {
    const c = state.containers.find((k) => k.kind === 'member' && k.ref === ref);
    if (c) actions.onSideBySide(c.id);
    else return;
    setPageSide('panel');
  };
  const memberPage = !!props.page && !!member;
  /** A press on the member's name, or the ⋯'s Profile: the panel opens on Profile (C4). */
  const openMemberProfile = () => {
    if (!member) return;
    setMemberTab(memberDraftKey, 'profile');
    setMemberPanelOpen(true);
    if (plan.page?.switch) setPageSide('panel');
  };
  const memberTabNow = useMemberTab(memberDraftKey);
  // What his Waiting on you lists (Overview only): a dot on Overview from any other tab.
  const memberWaiting = memberPage ? state.queue.filter((q) => q.state !== 'done' && needsOwner(q)).length + taskRows.length + agendaApprovals.length : 0;
  const memberSlots = memberPage && member
    ? memberPanelSlots({ ...member, card: (ref, v) => member.card?.(ref, v, { onOpen: openMemberCard }) }, !!superSession && !member.refusal, memberTabNow, memberWaiting)
    : null;
  const memberName = member ? (memberAgent?.title || member.slug) : '';
  /** The head chip and Today's row: the Scorecard in Today's place, Today selected (no tab).
   *  Off the page (the phone's screen of the Mac, a stage with no Today panel) the chip opens the
   *  card on the stage, as it did before Today had it. */
  const openTodayScore = () => {
    if (!props.page) {
      const id = MEMBER_CARD_IDS[MAIN_MEMBER_CARD_REF];
      const c = state.containers.find((k) => k.kind === 'member' && k.ref === MAIN_MEMBER_CARD_REF);
      if (c) actions.onSideBySide(c.id);
      else onLayout({ cards: [{ id, place: 'float' }], view: { mode: 'half', card: id } });
      return;
    }
    setTodayScore(true);
    termLeave();
    leaveBrowser();
    ptabs.pick('today');
    setPageSide('panel');
  };
  // The Super's own page only: a member's page has its own Scorecard section.
  const scoreHere = !member && !!props.page && !!props.mainScorecard;
  const renderAgenda = (size: AgendaSize, working?: ComponentProps<typeof SuperAgenda>['working'], ctl?: TodayCtl) => (
    <SuperAgenda
      ctl={ctl}
      state={state}
      look={jobLook}
      size={size}
      working={working}
      canShowChild={(sid) => state.containers.some((k) => k.kind === 'chat' && k.ref === sid)}
      onShowChild={showChild}
      onShowQuestion={showQuestion}
      onWriteAbout={writeAbout}
      onWriteAboutCard={writeAboutCard}
      onThread={pressThreadRow}
      threadRowKey={threadRowKey}
      taskRows={taskRows}
      syncRows={syncRows}
      approvals={agendaApprovals}
      onShowApproval={showApproval}
      onOpenTask={(slug) => emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'tasks', id: slug })}
      onPadStatus={props.onPadStatus}
      onPadAdd={memberPage ? undefined : props.onPadAdd}
      onPadRemove={props.onPadRemove}
      loadDay={props.loadAgendaDay}
      loadDays={props.loadAgendaDays}
      onDropOwed={props.onDropOwed}
      onLater={member ? undefined : props.onLater}
      teamMember={teamMember}
      onOpenTeam={props.page ? openTeam : undefined}
      extra={memberSlots && size === 'column' ? memberSlots.extra
        : member && size !== 'small' && size !== 'medium' ? <MemberAgendaTasks slug={member.slug} selected={member.task} onPick={(task) => member.onTask(task)} /> : undefined}
      {...(memberSlots && size === 'column' ? {
        head: memberSlots.head, filter: false, done: false, beforeWork: memberSlots.beforeWork, afterWork: memberSlots.afterWork, memberLook: true,
        emptyHint: null, only: memberSlots.only,
      } : scoreHere && size === 'column' ? (todayScore
        ? { filter: false, only: <SuperScoreInPlace name={t('super.centre.name')} onBack={() => setTodayScore(false)} /> }
        : { scoreTab: <SuperScoreEntry onOpen={openTodayScore} /> }) : {})}
    />
  );
  const pillItem = (id: string): OthersItem => {
    const g = groupsById.get(id);
    if (g) {
      const gs = groupStatus(membersOf(g));
      return { id, title: g.name, kind: 'group' as const, status: gs === 'asking' ? 'asking' as const : gs === 'working' ? 'working' as const : 'idle' as const };
    }
    const c = byId.get(id)!;
    const st = c.kind === 'chat' ? chatStatus(props.sessionFor(c.ref), remoteRowOf(c.ref)).kind : null;
    const tone = st ? toneOfStatus(st) : null;
    return { id, title: titleOf(c), kind: c.kind, status: tone === null ? undefined : tone === 'starting' ? 'idle' : tone };
  };
  // On the page the agenda is the Today column: its card is never one of the Others.
  // A member's own cards are its panel's sections: never one of the Others either.
  const othersIds = props.page ? plan.others.filter((id) => id !== agendaCard?.id && !(member && isMemberCard(id))) : plan.others;
  const othersItems: OthersItem[] = othersIds.map(pillItem);
  // The page's Today column: the running jobs (newest first), each with its live chat when the
  // window has it; a job waiting on the owner says so instead of a step.
  const runningBy = new Map((state.runningNow ?? []).map((r) => [r.key, r]));
  const todayJobs: TodayJob[] = props.page ? Object.values(state.children)
    .filter((ch) => childIsLive(state, ch.sessionId, props.sessionFor(ch.sessionId) ? chatStatus(props.sessionFor(ch.sessionId)).kind : null))
    .map((ch) => ({
      sid: ch.sessionId,
      title: (props.nameFor ?? props.titleFor)(ch.sessionId) || props.titleFor(ch.sessionId),
      startedAt: ch.startedAt,
      session: props.sessionFor(ch.sessionId),
      brief: ch.brief,
      task: ch.task,
      // Only what is HIS to answer (needsOwner, the very items Waiting on you lists): a question
      // still with the Super is no "waiting on your answer" he could act on (field 2026-11-26).
      asking: asking.has(ch.sessionId),
      // What its own chat cannot say: its check waits in line, or its turn ended and its work goes on.
      ...(runningBy.has(ch.sessionId) ? { step: runningStep(runningBy.get(ch.sessionId)!, t) } : {}),
    })) : [];
  // What no child stands for: a member's thread runs, his message under a post, his message in the
  // chat. A later message in line says behind what it waits.
  if (props.page) for (const r of state.runningNow ?? []) if (r.kind !== 'child') todayJobs.push(runningJob(r, t));
  // AI Team jobs the Super gave (C8, frame c1): a running one is a Working row with the member's
  // photo; one asking the Super says so in gray (his own questions are Waiting rows already).
  const teamCards = new Map<string, string>();
  if (props.page && !member) {
    for (const r of state.teamToday ?? []) {
      if (r.status !== 'running' && r.status !== 'queued' && r.status !== 'asking') continue;
      const sid = `team:${r.id}`;
      teamCards.set(sid, r.card);
      todayJobs.push({ sid, title: r.brief, startedAt: r.startedAt, brief: r.brief, lastLine: r.lastLine, member: teamMember(r.member), ...(r.status === 'asking' ? { asksSuper: true } : {}) });
    }
  }
  const hasCard = (id: string) => state.containers.some((k) => k.id === id);
  const fileOfCard = (c: (typeof state.containers)[number]) => (c.kind === 'whiteboard' ? whiteboardPathOf(c.ref) : cardFileOf(c));
  // A refusal says so on the panel's note line, which clears itself.
  const revealFile = (path: string) => { void revealCardFile(api, path).then((went) => { if (!went) setBoardGone(t('super.card.revealFailed')); }); };
  const chatOf = (sid: string) => state.containers.find((k) => k.kind === 'chat' && k.ref === sid);
  // The card each job's ↩ names when no agenda row does (C3), filled here only: a member's team
  // card while it is on the stage, else the job's own chat card.
  for (const j of todayJobs) {
    const team = teamCards.get(j.sid);
    const card = team !== undefined ? (hasCard(team) ? team : undefined) : chatOf(j.sid)?.id;
    if (card) j.cardId = card;
  }
  // "Aç" on a job row: its live chat opens as a tab of its own; the presentation keeps its tab
  // (before, the job replaced the view and the presentation was gone).
  const openJob = (sid: string) => { showJobCard(sid); };
  // A member row (D12): the member's one stage card, its conversation, as a tab at the right.
  const openTeam = (card: string) => {
    if (!hasCard(card)) return;
    ptabs.openJob(card);
    setPageSide('panel');
  };
  // The active presentation's pictures, as the bar, the strip and the tab read them.
  const tabName = (tab: PageTab): string => {
    if (tab.kind !== 'present') { const c = byId.get(tab.cards[0]); return c ? titleOf(c) : tab.cards[0]; }
    const titles = tab.cards.map((id) => { const c = byId.get(id); return c ? titleOf(c) : id; });
    return presentName(titles, presentedGroup(tab.cards, state.groups, state.containers)?.name);
  };
  const activePresent = props.page && !ownTabSelected && ptabs.active?.kind === 'present' ? ptabs.active : null;
  const labelsOfTab = (tab: PageTab): string[] => {
    const titles = tab.cards.map((id) => { const c = byId.get(id); return c ? titleOf(c) : id; });
    return slideLabels(titles, tab.kind === 'present' ? presentedGroup(tab.cards, state.groups, state.containers)?.name : undefined);
  };
  const slidesOf = (tab: PageTab): Slide[] => {
    const labels = labelsOfTab(tab);
    return tab.cards.map((id, i) => {
      const c = byId.get(id);
      const title = c ? titleOf(c) : id;
      const image = !!c && (c.kind === 'image' || (c.kind === 'web' && inlineMediaKind(c.ref) === 'image'));
      return {
        id, title, label: labels[i],
        ...(image && c ? { thumb: agentFileUrl(props.vault, c.ref, { raw: true, thumb: THUMB_SMALL }) } : { glyph: c ? KIND_GLYPH[c.kind as keyof typeof KIND_GLYPH] : undefined }),
      };
    });
  };
  const fullOfCard = (id: string) => { const c = byId.get(id); return c ? fullscreenOf(c, titleOf(c), null) : null; };
  // The panel's one header (C13): the shown card's full screen as its frame reports it (a page
  // from a server has one only once its frame is allowed), and the tab row's actions for it.
  const panelFullRef = useRef(new Map<string, () => void>());
  const [panelFull, setPanelFull] = useState<Record<string, true>>({});
  const onPanelFull = useCallback((id: string, fn: (() => void) | null) => {
    if (fn) panelFullRef.current.set(id, fn); else panelFullRef.current.delete(id);
    setPanelFull((m) => (!!m[id] === !!fn ? m : fn ? { ...m, [id]: true } : (() => { const n = { ...m }; delete n[id]; return n; })()));
  }, []);
  // A whiteboard edited in the panel went from disk: its tab closes, the note says so (D16).
  const [boardGone, setBoardGone] = useState<string | null>(null);
  useEffect(() => {
    if (!boardGone) return undefined;
    const timer = window.setTimeout(() => setBoardGone(null), 6000);
    return () => window.clearTimeout(timer);
  }, [boardGone]);
  const onBoardRemoved = (id: string, text: string) => {
    const tab = ptabs.tabs.find((x) => x.cards.includes(id));
    if (tab) ptabs.close(tab.key, 'one');
    setBoardGone(text);
  };
  const dayName = useCallback((d: string) => agendaDayName(locale, d), [locale]);
  const todayLabel = todayTabLabel(t('super.today.title'), todayPicked, localDay(Date.now()), dayName);
  const panelCard = props.page && !ownTabSelected && ptabs.active && ptabs.show[0] ? byId.get(ptabs.show[0]) : undefined;
  const panelHead = (() => {
    if (!panelCard) return null;
    const id = panelCard.id;
    const team = teamCardOf(panelCard);
    const acts = panelActionsOf(panelCard, { remote: !!remote, canFull: !!panelFull[id], team: !!team });
    const menu: TabMenuItem[] = acts.menu.map((key): TabMenuItem => {
      if (key === 'toOthers') return { key, label: t('super.card.toOthers'), go: () => actions.onToOthers(id) };
      if (key === 'openPage') {
        const page = pageOf(panelCard)!;
        return { key, label: t('super.panel.openPage'), go: () => actions.onOpenPage(page, page === 'design' ? `asset:${panelCard.ref}` : panelCard.ref) };
      }
      if (key === 'endSession') {
        const busy = panelCard.kind === 'chat' && childBusyOf(props.sessionFor(panelCard.ref));
        return { key, label: busy ? t('super.close.endWhenDone') : t('super.close.end'), go: () => actions.onEndSession(id, busy) };
      }
      return { key, label: t('superStage.team.openStage'), go: () => { if (team) requestOpenAgents({ slug: team.job.member }); } };
    });
    return {
      readOnly: acts.readOnly,
      ask: () => actions.onAskAbout(id),
      full: acts.full ? () => panelFullRef.current.get(id)?.() : undefined,
      menu,
    };
  })();
  // Show in Finder: the shown card's file on the active tab; another tab only when it holds one card.
  const panelReveal = {
    fileOf: (key: string) => {
      const tab = ptabs.tabs.find((x) => x.key === key);
      // A pair's picked slide may be its right one.
      const id = ptabs.active?.key === key ? (ptabs.slide && tab?.cards.includes(ptabs.slide) ? ptabs.slide : ptabs.show[0]) : tab?.cards.length === 1 ? tab.cards[0] : undefined;
      const c = id ? byId.get(id) : undefined;
      return c ? fileOfCard(c) : null;
    },
    go: revealFile,
  };
  const termClose = term.close;
  const pageKeysRef = useRef({ ptabs, activePresent, full, fullOfCard, setFull, browserOk, browserSelected, termSelected, termClose, pickBrowser, closeBrowser, closeShownTab });
  pageKeysRef.current = { ptabs, activePresent, full, fullOfCard, setFull, browserOk, browserSelected, termSelected, termClose, pickBrowser, closeBrowser, closeShownTab };
  // A presentation tab taken to its own window (owner 25 Nov: "O tablar window halinde de
  // olabilmeli"): the window shows its pictures; closing it closes the tab, "Buraya al" brings it back.
  const closeTabRef = useRef(ptabs.close);
  closeTabRef.current = ptabs.close;
  const detachTab = (tab: PageTab) => {
    if (tab.kind !== 'present' || plan.page?.switch) return;
    const name = tabName(tab);
    const labels = labelsOfTab(tab);
    const slides = tab.cards.map((id, i) => {
      const c = byId.get(id);
      const title = c ? titleOf(c) : id;
      const label = labels[i];
      if (!c) return { id, title, label };
      if (c.kind === 'whiteboard') { const path = whiteboardPathOf(c.ref); return path ? { id, title, label, path, ...boardCardFields(c) } : { id, title, label }; }
      if (/^https?:\/\//i.test(c.ref)) return { id, title, label, href: c.ref };
      return ['image', 'web', 'pdf', 'board', 'video'].includes(c.kind) ? { id, title, label, path: c.ref } : { id, title, label };
    });
    const at = Math.max(0, ptabs.active?.key === tab.key && ptabs.slide ? tab.cards.indexOf(ptabs.slide) : 0);
    const pair = ptabs.active?.key === tab.key ? ptabs.pair : false;
    if (ptabs.active?.key === tab.key) {
      const i = ptabs.tabs.findIndex((x) => x.key === tab.key);
      const n = ptabs.tabs[i + 1] ?? ptabs.tabs[i - 1];
      ptabs.pick(n ? n.key : 'today');
    }
    void openPresentWindow(props.vault, tab.key, { name, slides, pair, at }, () => {
      setDetached((d) => { const { [tab.key]: _gone, ...rest } = d; return rest; });
      closeTabRef.current(tab.key, 'one');
    }).then((h) => setDetached((d) => ({ ...d, [tab.key]: { name, close: h.close } })))
      .catch((err) => console.warn('[super] could not open the presentation window:', err));
  };
  const bringBack = (key: string) => {
    const d = detached[key];
    if (!d) return;
    d.close();
    bringRef.current = key;
    setDetached((x) => { const { [key]: _gone, ...rest } = x; return rest; });
    setPageSide('panel');
  };
  const bringRef = useRef<string | null>(null);
  useEffect(() => {
    const key = bringRef.current;
    if (!key || detached[key]) return;
    bringRef.current = null;
    pageKeysRef.current.ptabs.pick(key);
  }, [detached]);
  // The page gone (another project, the stage folded for good): its windows go with it.
  const detachedRef = useRef(detached);
  detachedRef.current = detached;
  useEffect(() => () => { for (const d of Object.values(detachedRef.current)) d.close(); }, []);
  // The page's keys (Chrome's): ⌘W closes the tab shown, ⌥⌘W every tab, ⇧⌘T reopens the last
  // closed presentation; Esc closes the presentation shown (from the composer too); ← → walk its
  // pictures (in the composer only while it is empty), Space opens the picture full screen, where
  // ← → keep walking.
  const pageKeysOn = !!props.page && props.visible;
  useEffect(() => {
    if (!pageKeysOn) return undefined;
    const editableOf = (ae: HTMLElement | null) => !!ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable);
    const emptyOf = (ae: HTMLElement) => ((ae as HTMLInputElement).value ?? ae.textContent ?? '').trim() === '';
    const menusOpen = () => !!document.querySelector('.present-tab-menu, .super-add-menu, .agenda-menu, .agenda-pop, .super-size-menu, .super-close-choice');
    const onCapture = (e: KeyboardEvent) => {
      const k = pageKeysRef.current;
      // Full screen of a presentation's picture: ← → move to the next one, still full screen.
      if (k.full && k.activePresent && k.activePresent.cards.length >= 2 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.altKey) {
        const cards = k.activePresent.cards;
        const at = Math.max(0, cards.indexOf(k.full.id));
        const next = cards[stepIndex(at, e.key === 'ArrowRight' ? 1 : -1, cards.length)];
        const subject = k.fullOfCard(next);
        if (!subject) return;
        e.preventDefault(); e.stopPropagation();
        k.ptabs.setSlide(next);
        k.setFull({ id: next, subject });
        return;
      }
      if (!e.metaKey || e.ctrlKey || k.full) return;
      // The letter he typed; with Option held, the physical key (a Mac's Option turns ⌥W into "∑").
      const key = e.altKey && (e.code === 'KeyW' || e.code === 'KeyT') ? e.code.slice(3).toLowerCase() : e.key.toLowerCase();
      // ⇧⌘B opens the Browser tab with its address focused; ⌘W on it closes its shown tab, the
      // last one closing the browser (UX 6).
      if (k.browserOk && e.shiftKey && !e.altKey && e.code === 'KeyB') {
        e.preventDefault(); e.stopPropagation();
        k.pickBrowser();
        return;
      }
      // ⌘W on the shown Terminal tab closes it (the chat panel's rule), never a card waiting behind it.
      if (k.termSelected && key === 'w' && !e.shiftKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        k.termClose();
        return;
      }
      if (k.browserSelected && key === 'w' && !e.shiftKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        k.closeShownTab();
        return;
      }
      if (key === 'w' && !e.shiftKey && k.ptabs.active) {
        e.preventDefault(); e.stopPropagation();
        k.ptabs.close(null, e.altKey ? 'all' : 'one');
      } else if (key === 'w' && e.altKey && k.ptabs.tabs.length) {
        e.preventDefault(); e.stopPropagation();
        k.ptabs.close(null, 'all');
      } else if (key === 't' && e.shiftKey && !e.altKey && k.ptabs.canReopen) {
        e.preventDefault(); e.stopPropagation();
        k.ptabs.reopen();
      }
    };
    const onBubble = (e: KeyboardEvent) => {
      const k = pageKeysRef.current;
      const p = k.activePresent;
      if (!p || e.defaultPrevented || k.full || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector(PRESENT_KEY_OWNERS) || menusOpen()) return;
      const ae = document.activeElement as HTMLElement | null;
      if (ae?.tagName === 'IFRAME') return;
      const editable = editableOf(ae);
      if (e.key === 'Escape') { e.preventDefault(); k.ptabs.close(p.key, 'one'); return; }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && p.cards.length >= 2 && (!editable || emptyOf(ae!))) {
        e.preventDefault();
        k.ptabs.step(e.key === 'ArrowRight' ? 1 : -1);
        return;
      }
      if (e.key === ' ' && !editable && ae?.tagName !== 'BUTTON' && k.ptabs.slide) {
        const subject = k.fullOfCard(k.ptabs.slide);
        if (!subject || subject.kind === 'video') return;
        e.preventDefault();
        k.setFull({ id: k.ptabs.slide, subject });
      }
    };
    window.addEventListener('keydown', onCapture, true);
    window.addEventListener('keydown', onBubble);
    return () => { window.removeEventListener('keydown', onCapture, true); window.removeEventListener('keydown', onBubble); };
  }, [pageKeysOn]);
  // The page's terminals: one asking for his answer waits on him, the others are Working.
  const pageTerms = remote ? [] : props.terminals;
  const termsAsking = pageTerms.filter(terminalAsks);
  const termsWorking = pageTerms.filter((term) => !terminalAsks(term));
  const todayWaiting = state.queue.filter((q) => q.state !== 'done').filter(waitingNow(state)).length + termsAsking.length + accessCards.length + syncRows.length;
  const toggleOthers = () => setOpenGroup((o) => (o === 'others' ? null : 'others'));
  // The live jobs with no room on the stage: beside a page or a presentation, or beside Others.
  const moreItems: OthersItem[] = (plan.more?.ids ?? []).filter((id) => byId.has(id)).map(pillItem);

  // The phone's full-page presentation walks by a horizontal swipe on the picture (owner's mockup:
  // "Kaydır: sonraki resim"); the bar and the strip keep their own taps.
  const swipeAt = useRef<{ x: number; y: number } | null>(null);
  const swipeArea = plan.page?.full && plan.page.bar && activePresent && activePresent.cards.length >= 2
    ? { top: plan.page.bar.y + plan.page.bar.height, bottom: plan.page.thumbs?.y ?? plan.height }
    : null;
  const swipe = {
    onTouchStart: (e: ReactTouchEvent<HTMLDivElement>) => {
      const p = e.touches[0];
      if (!swipeArea || !p || e.touches.length > 1 || (e.target as Element).closest('[role="slider"]')) { swipeAt.current = null; return; }
      const y = p.clientY - e.currentTarget.getBoundingClientRect().top;
      swipeAt.current = y > swipeArea.top && y < swipeArea.bottom ? { x: p.clientX, y: p.clientY } : null;
    },
    onTouchEnd: (e: ReactTouchEvent<HTMLDivElement>) => {
      const from = swipeAt.current;
      swipeAt.current = null;
      const p = e.changedTouches[0];
      if (!from || !p || !swipeArea) return;
      const dx = p.clientX - from.x;
      const dy = p.clientY - from.y;
      if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) ptabs.step(dx < 0 ? 1 : -1);
    },
  };
  return (
    <div
      ref={rootRef}
      className="super-surface"
      data-testid="super-surface"
      data-super-id={member ? `m:${member.slug}` : 'main'}
      data-warm={props.warm ? 'true' : undefined}
      aria-hidden={props.warm || undefined}
      data-super-motion={motion}
      data-mode={plan.mode}
      data-narrow={plan.narrow ? 'true' : undefined}
      data-phone={plan.phone ? 'true' : undefined}
      data-dragging={drag ? 'true' : undefined}
      data-presenting={plan.mode === 'present' || activePresent ? 'true' : undefined}
      data-layout={plan.layout ?? undefined}
      data-page={plan.page ? 'true' : undefined}
      onContextMenu={onStageContextMenu}
      onTouchStart={swipe.onTouchStart}
      onTouchEnd={swipe.onTouchEnd}
    >
      <div ref={underRef} className="super-stage-under" aria-hidden />
      {plan.mode === 'float' && !plan.narrow && plan.orbit.length > 0 && <OrbitPath plan={plan} />}
      <StageMotion plan={plan} dragId={drag?.id ?? null} animate={props.visible && motion === 'idle'} rootRef={rootRef} layerRef={layerRef} underRef={underRef}>
        <div
          className={`super-centre${pending.has('centre') ? ' super-centre--pending' : ''}`}
          data-stage-key="centre"
          data-status={status.kind === 'asking' ? 'asking' : status.kind === 'working' ? 'working' : 'idle'}
          data-ask-target={hot === 'centre' ? 'true' : undefined}
          data-chat={plan.chat}
          data-testid="super-centre"
          style={{ left: plan.centre.x, top: plan.centre.y, width: plan.centre.width, height: plan.centre.height }}
        >
          <div className="super-centre-bg" aria-hidden />
          <div className="super-centre-clip">
            <SuperCentreHead
              chat={plan.chat}
              telegramMember={memberTelegram}
              who={member ? <MemberStageHead info={member} onName={props.page ? openMemberProfile : undefined} /> : undefined}
              rating={!member ? props.mainScorecard?.('headline', { onOpen: openTodayScore }) : undefined}
              onProfile={member ? openMemberProfile : undefined}
              agenda={(
                <>
                  {!agendaOnStage && !props.page && <AgendaButton state={state} look={jobLook} rows={{ approvals: agendaApprovals, taskRows, syncRows }} onOpen={openAgenda} />}
                  {plan.othersInHead && othersItems.length > 0 && (
                    <OthersButton count={othersItems.length} asking={othersItems.some((i) => i.status === 'asking')} open={openGroup === 'others'} buttonRef={stackRef} onToggle={toggleOthers} />
                  )}
                </>
              )}
              pending={freshPending(state)}
              onNewSession={props.onNewSession}
              noNewSession={!!remote}
              onTurnOff={remote ? undefined : props.onTurnOff}
              // A narrow stage's open page or presentation covers the centre: there the side bands' right click opens it.
              onAdd={canAdd && !(plan.tabs && !plan.tabs.folded) ? openAddMenu : undefined}
              actions={(
                <>
                  {/* A narrow stage ignores the bar: its sheet folds to the tabs instead, giving the chat its height. */}
                  {plan.chat === 'mini' && view.mode === 'present' && view.chat !== 'bar' && !plan.narrow && (
                    <button type="button" className="super-chat-fold" data-testid="super-chat-fold" aria-pressed={false} onClick={toggleBar}>{t('super.chat.toBar')}</button>
                  )}
                  {/* A member's page: the info column's button (Telegram's), open and closed per Mac. */}
                  {memberPage && plan.page && !plan.page.switch && (
                    <button type="button" className="super-member-info" data-testid="super-member-info" aria-pressed={plan.page.rect.width > 0}
                      aria-label={t('superStage.member.panel.toggle')} title={t('superStage.member.panel.toggle')}
                      onClick={() => setMemberPanelOpen(!(plan.page && plan.page.rect.width > 0))}>
                      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" /><path d="M10 3v10" />
                      </svg>
                    </button>
                  )}
                </>
              )}
            />
            {approvalsTop && (
              <div className="super-member-top super-wait-top" ref={memberTopRef} data-testid="super-approvals-top">
                {/* One band for everything that waits on him, an access card alone included (D10).
                    Beta channel only (stable cut 2026-12-21); stable keeps the band as it was. */}
                {betaFeatures
                  ? <SuperApprovalBand items={approvals} appCards={appCards} accessCards={accessCards} onOpenApp={appPopup.reopen} superId={superId} toast={approvalNote} onToast={setApprovalNote} />
                  : <>
                      <AccessCards cards={accessCards} />
                      {(approvals.length > 0 || appCards.length > 0 || approvalNote !== '') && <SuperApprovalBandClassic items={approvals} appCards={appCards} onOpenApp={appPopup.reopen} superId={superId} toast={approvalNote} onToast={setApprovalNote} />}
                    </>}
              </div>
            )}
            {appPopup.shown && (
              <AppRequestPopup
                id={appPopup.shown}
                onLater={appPopup.later}
                onDecided={(action, name) => {
                  // Decided: it closes now (the waiting list catches up on its next read).
                  appPopup.later();
                  setApprovalNote(t(action === 'approve' ? 'super.approvals.appApproved' : 'super.approvals.appDeclined').replace('{name}', name));
                }}
              />
            )}
            {member && (
              <div className="super-member-top" ref={memberTopRef} data-testid="super-member-top" data-alone={props.page && !superSession && !props.heldChat ? 'true' : undefined}>
                {member.task && (
                  <TaskStrip key={member.task} task={member.task} member={member.slug} onOpenTask={member.onOpenTask} onClose={() => member.onTask(null)} />
                )}
                {(member.approval || member.refusal === 'unapproved') && <MemberApprovalBand slug={member.slug} />}
                {member.refusal && <MemberRefusalLine slug={member.slug} refusal={member.refusal} onRetry={member.onRetry} />}
                {props.page && !superSession && !member.refusal && !remote && !props.heldChat && <MemberOpeningLine slug={member.slug} />}
                {/* Its routines' open questions, answered here (the Ekip row counts them). */}
                {member.routineQuestions}
              </div>
            )}
            {props.page && !props.queueElsewhere && (
              <JobBar state={state} head={head} waiting={bandCount(state)} vault={props.vault} look={jobLook} superSession={superSession}
                sessionFor={props.sessionFor} titleFor={props.titleFor} onReplyToSuper={props.onReplyToSuper} onShowChild={showChild} remote={!!remote} />
            )}
            {/* ONE box fills the column: the held chat, or the slot the live chat is homed in. */}
            {!superSession && props.heldChat}
            <div className="super-slot" data-super-slot="centre" hidden={!superSession && !!props.heldChat} />
          </div>
          {hot === 'centre' && <div className="super-ask-target" data-testid="super-ask-target" aria-hidden>{t('super.card.askAbout')}</div>}
        </div>
        {withGhosts(state.containers, stageCues.leaving.map((g) => ({ card: g.container, index: g.index }))).map((c) => {
          // A closed card fades as itself: the SAME key, so React keeps its view mounted (no
          // Excalidraw or transcript remount for a 360 ms fade), at its last spot.
          const ghost = byId.has(c.id) ? undefined : stageCues.leaving.find((g) => g.container.id === c.id);
          const placed = ghost ? ghost.plan : plan.cards[c.id];
          // Off the stage (Others, a group): a page card that keeps its page is parked, hidden,
          // under the SAME key, so its frame is never rebuilt (owner 2026-10-22).
          const off = !placed || placed.where === 'others' || placed.where === 'tab';
          const parkedAt = !ghost && off && liveWeb.has(c.id)
            ? lastRectRef.current.get(c.id) : undefined;
          const parked = !!parkedAt;
          const cp = parked ? { ...parkedAt!, where: 'float' as const, z: -1, owner: false } : placed;
          if (!cp || (!parked && (cp.where === 'others' || cp.where === 'tab'))) return null;
          const cue = ghost ? { kind: 'close' as const } : stageCues.cueFor(c.id);
          const rect = cp.rect;
          return (
            <CardSelectionScope key={c.id} id={c.id} onComment={props.onCommentCardText}>
            <SuperContainer
              key={c.id}
              onReveal={(path) => revealCardFile(api, path)}
              container={c}
              cue={cue ? {
                ...cue,
                // Where a delegated card flies in from, measured on the plan being drawn.
                dx: plan.centre.x + plan.centre.width / 2 - (rect.x + rect.width / 2),
                dy: plan.centre.y + plan.centre.height / 2 - (rect.y + rect.height / 2),
                at: 0,
              } : undefined}
              plan={topped.includes(c.id) ? { ...cp, z: cp.z + 2 * MAX_CONTAINERS + topped.indexOf(c.id) } : cp}
              child={c.kind === 'chat' ? state.children[c.ref] : undefined}
              session={c.kind === 'chat' ? props.sessionFor(c.ref) : undefined}
              remoteChild={c.kind === 'chat' ? remoteRowOf(c.ref) : null}
              title={titleOf(c)}
              pending={pending.has(c.id) || stageCues.held.has(c.id)}
              webLive={liveWeb.has(c.id) || !!ghost?.webLive}
              parked={parked}
              onPickElement={props.onPickElement}
              chatConv={props.chatConv}
              browserSessionId={c.kind === 'browser' ? props.sessionFor(c.ref)?.id : undefined}
              browserWho={c.kind === 'browser' ? browserWho : undefined}
              browserJob={c.kind === 'browser' ? stripTags(props.titleFor(c.ref)) : undefined}
              browserLive={liveBrowser.has(c.id)}
              viewReady={viewsReady}
              asksOwner={c.kind === 'chat' ? asking.get(c.ref) ?? false : false}
              shownSlot={shownCard?.id === c.id ? (jobTab ? 'page' : true) : false}
              childTranscript={c.kind === 'chat' ? props.childTranscript : undefined}
              teamConversation={c.kind === 'team' ? props.teamConversation : undefined}
              onPress={onPressCard}
              dropTarget={target === c.id}
              endPending={c.kind === 'chat' && props.endPending.has(c.ref)}
              endFailed={c.kind === 'chat' && props.endFailed.has(c.ref)}
              team={teamCardOf(c)}
              side={cp.rect.x + cp.rect.width / 2 < plan.centre.x + plan.centre.width / 2 ? 'left' : 'right'}
              canFit={(next) => canFit(c.id, next)}
              onPressResize={ghost ? undefined : onPressResize}
              remote={!!remote}
              agenda={c.kind === 'agenda' ? renderAgenda : undefined}
              member={c.kind !== 'member' ? undefined
                : props.member ? props.member.card
                  : c.ref === MAIN_MEMBER_CARD_REF && props.mainScorecard ? ((_ref, v) => props.mainScorecard?.(v)) : undefined}
              // One big page (spotlight, review's site, a filmstrip's big card): at a desktop width.
              // A report in the brain is a document, not a site: scaled down it read at 10 px.
              desktopViewport={(plan.layout === 'spotlight' || plan.layout === 'review' || plan.layout === 'filmstrip') && cp.where === 'present' && !cp.fitted && !c.ref.startsWith('_dream_context/')}
              onSelectThumb={setSelected}
              onPanelFull={props.page ? onPanelFull : undefined}
              onBoardRemoved={props.page ? onBoardRemoved : undefined}
              {...actions}
            />
            </CardSelectionScope>
          );
        })}
        {state.groups.map((g) => {
          const cp = plan.cards[g.id];
          if (!cp || cp.where === 'others') return null;
          const members = membersOf(g);
          return (
            <SuperGroupCard
              key={g.id}
              group={g}
              plan={topped.includes(g.id) ? { ...cp, z: cp.z + 2 * MAX_CONTAINERS + topped.indexOf(g.id) } : cp}
              members={members}
              sessions={members.map((m) => { const c = byId.get(m.id); return c?.kind === 'chat' ? props.sessionFor(c.ref) : undefined; })}
              closable={closableIn([g.id]).length}
              pending={pending.has(g.id)}
              dropTarget={target === g.id}
              onPress={onPressCard}
              onOpen={openFromTile}
              onPresentAll={presentGroup}
              onToOthers={actions.onToOthers}
              onAskAbout={actions.onAskAbout}
              onCloseCards={(id) => closeGroups([id])}
            />
          );
        })}
      </StageMotion>
      {target && plan.cards[target] && (
        <div
          className="super-drop-label"
          data-testid="super-drop-label"
          style={{ left: plan.cards[target].rect.x + plan.cards[target].rect.width / 2, top: plan.cards[target].rect.y - 12 }}
          aria-hidden
        >
          {isGroupId(target) ? t('super.drop.join').replace('{name}', groupsById.get(target)?.name ?? '') : t('super.drop.group')}
        </div>
      )}
      {!props.queueElsewhere && !props.page && <JobBar
        state={state}
        head={head}
        waiting={bandCount(state)}
        vault={props.vault}
        rect={plan.queue}
        look={jobLook}
        superSession={superSession}
        sessionFor={props.sessionFor}
        titleFor={props.titleFor}
        onReplyToSuper={props.onReplyToSuper}
        onShowChild={showChild}
        remote={!!remote}
      />}
      {plan.chat === 'bar' && !plan.narrow && (
        // Folded, the centre is the composer alone: its unfold sits just right of it.
        <button type="button" className="super-chat-fold super-chat-fold--bar" data-testid="super-chat-fold" aria-pressed
          style={{ ['--bar-x' as string]: `${plan.centre.x + plan.centre.width}px`, ['--bar-mid' as string]: `${plan.centre.y + plan.centre.height / 2}px` }} onClick={toggleBar}>
          {t('super.chat.toMini')}
        </button>
      )}
      {plan.controls && plan.layout && (
        <StageControls rect={plan.controls} layouts={layoutChoices} current={plan.layout} onPick={pickLayout}
          onExit={queueBand === 'step' && !shownGroup ? () => queueStep('leave') : exitPresentation} leaveQueue={queueBand === 'step' && !shownGroup} toGroup={!!shownGroup} closable={remote ? 0 : shownGroup ? closableIn([shownGroup]).length : 0} onCloseGroup={() => { if (shownGroup) closeGroups([shownGroup]); }} onAsk={shownGroup ? () => actions.onAskAbout(shownGroup) : undefined} />
      )}
      {plan.presentTabs && plan.layout && (
        <PresentFrame frame={plan.presentFrame} strip={plan.presentTabs} tabs={presentTabs} onNext={() => queueStep('next')} />
      )}
      {plan.queueBand && pq && (
        <PresentQueue rect={plan.queueBand.rect} short={plan.queueBand.short} waiting={pq.items.map((i) => itemName(i.cards))} onResume={() => queueStep('resume')} onDismiss={() => queueStep('drop')} />
      )}
      {plan.strip && (
        <StripMarks strip={plan.strip} big={byId.get(plan.strip.big)} title={(() => { const c = byId.get(plan.strip.big); return c ? titleOf(c) : plan.strip.big; })()} viewReady={viewsReady} onScroll={setStripStart} />
      )}
      {plan.tabs && (() => {
        const tabs = plan.tabs;
        const open = tabs.folded ? null : tabs.ids.find((id) => plan.cards[id]?.where === 'sheet') ?? plan.strip?.big ?? tabs.ids[0];
        // The queue's next presentation waits at the row's end (the frame's strip is not drawn here).
        const nextTab = queueBand === 'step' ? presentTabs.find((p) => p.kind === 'next') : undefined;
        return (
          <SheetTabs rect={tabs.rect} ids={tabs.ids} open={open} unread={chatUnread}
            titleOf={(id) => { const c = byId.get(id); return c ? titleOf(c) : id; }}
            // The chat's tab shows the chat; a card's tab shows that card.
            onSelect={(id) => { if (id === null) { setSheetOpen(false); return; } setSelected(id); setSheetOpen(true); }}
            {...(nextTab ? { next: { name: nextTab.name, onNext: () => queueStep('next') } } : {})} />
        );
      })()}
      {!props.page && state.containers.length === 0 && props.terminals.length === 0 && (
        <div className="super-empty-hint" data-testid="super-empty-hint" style={{ left: plan.centre.x, top: plan.dock.y, width: plan.centre.width, height: plan.dock.height }}>
          {t('super.stage.empty')}
        </div>
      )}
      {!remote && !props.page && <TerminalsRow terminals={props.terminals} rect={plan.dock} onOpen={props.onTerminal} />}
      {drag && !remote && (
        <div
          className="super-others-zone"
          data-testid="super-others-zone"
          data-lit={hot === 'others' ? 'true' : undefined}
          style={{ left: plan.othersZone.x, top: plan.othersZone.y, width: plan.othersZone.width, height: plan.othersZone.height }}
          aria-hidden
        />
      )}
      {agendaPill && !plan.agendaInHead && <AgendaPill state={state} look={jobLook} rows={{ approvals: agendaApprovals, taskRows, syncRows }} rect={plan.agendaPill} onOpen={openAgenda} />}
      {!plan.othersInHead && <OthersStack items={othersItems} rect={plan.othersRect} open={openGroup === 'others'} onToggle={toggleOthers} stackRef={stackRef} />}
      {plan.more && <OthersStack more stackRef={moreRef} items={moreItems} rect={plan.more.rect} open={openGroup === 'more'} onToggle={() => setOpenGroup((o) => (o === 'more' ? null : 'more'))} />}
      {openGroup && (() => {
        // The rail's "more" tile opens like Others (its cards are live jobs: no close-all there).
        const moreOpen = openGroup === 'more';
        const system = openGroup === 'others';
        const g = system || moreOpen ? undefined : groupsById.get(openGroup);
        const ids = system ? othersIds : moreOpen ? moreItems.map((i) => i.id) : (g?.cards ?? []).filter((id) => byId.has(id));
        const anchor = system ? plan.othersRect : moreOpen ? plan.more?.rect : plan.cards[openGroup]?.rect;
        if (!anchor || !ids.length || (!system && !moreOpen && !g)) return null;
        return (
          <GroupPanel
            key={openGroup}
            title={g ? g.name : t(moreOpen ? 'super.more.name' : 'super.others.name')}
            ids={ids}
            anchor={anchor}
            stage={size}
            system={system}
            onClose={closePanel}
            onUngroup={g ? () => onUngroup(g.id) : undefined}
            closableCards={system ? closableIn(othersGroupIds).length : g && !remote ? closableIn([g.id]).length : undefined}
            onCloseGroups={system ? () => closeGroups(othersGroupIds) : g && !remote ? () => closeGroups([g.id]) : undefined}
            closeOf={system ? panelCloseFor : undefined}
            sessionOf={system || moreOpen ? panelSessionOf : undefined}
            onCloseItem={system ? closeFromPanel : undefined}
            onOpenItem={openFromPanel}
            onPressItem={(e, id) => onPressPanelItem(e, id, openGroup)}
            onPresentAll={g ? () => presentGroup(g.id) : undefined}
            doubleOpens={panelByTile}
            renderItem={renderPanelItem}
            itemTestId={system ? 'super-others-item' : 'super-group-item'}
            returnFocus={returnFocus}
            hidden={panelDrag}
            upLeft={moreOpen}
            hint={moreOpen ? t('super.more.hint') : undefined}
          />
        );
      })()}
      {plan.page && <PagePanelView panel={plan.page} jobs={todayJobs} waiting={todayWaiting}
        tabs={ptabs} nameOf={tabName} countOf={(tab) => (tab.cards.length === 1 ? byId.get(tab.cards[0])?.design?.screens.length ?? 0 : 0)} glyphOf={(tab) => cardGlyph(byId.get(tab.cards[0])?.kind)}
        onDetach={plan.page.switch ? undefined : detachTab}
        detached={Object.entries(detached).map(([key, d]) => ({ key, name: d.name }))} onBringBack={bringBack}
        side={pageSide} onSide={setPageSide}
        today={renderAgenda('column', {
          jobs: todayJobs,
          canOpen: (sid) => (teamCards.has(sid) ? hasCard(teamCards.get(sid)!) : !!chatOf(sid)),
          onOpen: (sid) => { const card = teamCards.get(sid); if (card) openTeam(card); else openJob(sid); },
          terms: {
            working: <TodayTerminals terminals={termsWorking} onOpen={props.onTerminal} />, nWorking: termsWorking.length,
            waiting: <TodayTerminals terminals={termsAsking} onOpen={props.onTerminal} />, nWaiting: termsAsking.length,
          },
        }, todayCtl)}
        todayLabel={member ? memberName.split(/\s+/)[0] : todayLabel}
        terminal={!plan.page.switch && (term.open || (!!props.panelTerminal && !remote && !member)) ? {
          open: term.open,
          selected: term.selected,
          name: tr(t, 'super.terminal.open', 'Terminal'),
          onPick: term.pick,
          onClose: term.close,
          onLeave: term.leave,
          body: term.session ? <PanelTerminalBody session={term.session} /> : null,
        } : undefined}
        todayActions={memberPage ? undefined : <TodayTabActions ctl={todayCtl} canAdd={!!props.onPadAdd && !remote} loadDays={props.loadAgendaDays} fmtDay={dayName} />}
        head={panelHead}
        reveal={remote ? undefined : panelReveal}
        note={boardGone}
        browser={browserOk && !plan.page.switch ? {
          open: browserTab.open,
          selected: browserTab.selected,
          unseen: browserTab.unseen,
          name: (chatBrowserKey ? chatFrame.title || chatFrame.url : browserTitle) || t('super.browser.newTab'),
          onPick: pickBrowser,
          onClose: closeBrowser,
          onLeave: leaveBrowser,
          menu: (() => {
            const s = chatBrowserKey ? (chatFrame.has ? { state: 'live' as const, url: chatFrame.url } : null) : readPanelBrowser(vault ?? '');
            const url = s?.state === 'live' && s.url && /^https?:\/\//i.test(s.url) ? s.url : null;
            return [
              { key: 'chrome', label: t('super.browser.openInChrome'), disabled: !url, go: () => { if (url) void openExternalUrl(url); } },
              { key: 'copy', label: t('super.browser.copyLink'), disabled: !url, go: () => { if (url) void navigator.clipboard?.writeText(url).catch(() => {}); } },
              { key: 'reload', label: t('super.browser.reload'), disabled: s?.state !== 'live', go: () => { void props.onPanelBrowser?.({ op: 'nav', to: 'reload' }); } },
            ];
          })(),
          body: <PanelBrowser offStage={!!props.warm} call={props.onPanelBrowser} superRunning={!!props.superRunning} remote={!!remote} focusKey={browserTab.focus} onPick={props.onPickBrowserElement} importTarget={chatBrowserKey && !props.panelImportChat ? undefined : importTarget}
            chat={chatBrowserKey ? { frameKey: chatBrowserKey, state: chatFrame.has ? { state: 'live', url: chatFrame.url, title: chatFrame.title } : null } : undefined} />,
        } : undefined}
        pageWidth={plan.width}
        onWant={(slot, w, commit) => {
          setPanelWant((m) => (w === null ? (() => { const n = { ...m }; delete n[slot]; return n; })() : { ...m, [slot]: w }));
          if (commit) writePanelWant(slot, w);
        }} />}
      {plan.page?.bar && activePresent && (
        <PresentBar rect={plan.page.bar} count={activePresent.cards.length} pair={ptabs.pair}
          at={Math.max(0, activePresent.cards.indexOf(ptabs.show[0] ?? ''))}
          onStep={ptabs.step} onPair={ptabs.setPair}
          phone={!!plan.page.full} name={tabName(activePresent)}
          onClose={() => ptabs.close(activePresent.key, 'one')} />
      )}
      {plan.page?.thumbs && activePresent && (
        <PresentThumbs rect={plan.page.thumbs} slides={slidesOf(activePresent)} shown={ptabs.show} onPick={ptabs.setSlide} phone={!!plan.page.full} />
      )}
      <div ref={layerRef} className="super-stage-layer" aria-hidden />
      {inOthersNote > 0 && <div className="super-add-note" role="status" data-testid="super-add-note" data-note={inOthersNote}>{t('super.add.inOthers')}</div>}
      {addMenu && <SuperAddMenu at={addMenu} stage={{ width: plan.width, height: plan.height }} toggleRef={noToggle} busy={addBusy} onOpen={openCard} onClose={closeAddMenu} />}
      {full && (
        <CardSelectionScope id={full.id} onComment={props.onCommentCardText} onCommented={() => setFull(null)}>
          <CardFullscreenView subject={full.subject} cardId={full.id} onClose={() => setFull(null)} agenda={() => renderAgenda('full')} />
        </CardSelectionScope>
      )}
    </div>
  );
}

/** Re-render on a bumped nonce (a tiny helper AgentSurface uses for the flight request). */
export function useNonce(): [number, () => void] {
  const [n, bump] = useReducer((x: number) => x + 1, 0);
  return [n, bump];
}

/** The view drawn while a new half page waits (SuperSurface): the one drawn before it when its
 *  cards are still there (never the waiting card itself), else float. Pure. */
export function heldFallback(drawn: SuperView, wanted: SuperView, containers: readonly { id: string }[]): SuperView {
  const live = new Set(containers.map((c) => c.id));
  if (drawn.mode === 'half' && drawn.card && drawn.card !== wanted.card && live.has(drawn.card)) return { mode: 'half', card: drawn.card };
  if (drawn.mode === 'present') {
    const cards = (drawn.cards ?? []).filter((id) => live.has(id) && id !== wanted.card);
    // Its layout and chat bar go with it (the plan redraws a layout the count cannot take).
    if (cards.length) return { mode: 'present', cards, ...(drawn.layout ? { layout: drawn.layout } : {}), ...(drawn.chat ? { chat: drawn.chat } : {}) };
  }
  return { mode: 'float' };
}

/** What the narrow tabs watch in the Super chat: how many messages the owner has sent (typed,
 *  queued or still on their way; an echo of a pending one moves it, the sum stays) and how many
 *  replies it holds. Pure over the model. */
export function chatMarks(s: Pick<ChatSession, 'getModel'>): { own: number; replies: number } {
  const m = s.getModel();
  let own = m.pending.length + m.queued.length;
  let replies = 0;
  for (const it of m.items) {
    if (it.kind === 'text') replies++;
    else if (it.kind === 'user' && !it.superEvent && !it.serverPrompt && !it.echo && !it.stageMedia && !it.queued) own++;
  }
  return { own, replies };
}
