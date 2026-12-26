import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { TeamTile, teamRingKind, teamStatusOf, type TeamCard } from './TeamTile';
import { OpenStageButton, TeamHeadTitle } from './TeamHelpers';
import { useI18n } from '../../../context/I18nContext';
import { useVaultId } from '../../../context/VaultContext';
import { pageFitKey, setPageFit } from '../../../lib/pageFit';
import { CONTAINER_SIZES, SIZE_UNITS, type ContainerSize, type MemberCardRef, type SuperChild, type SuperContainer as Container } from '../../../lib/superTypes';
import type { WidgetSize } from '../../../lib/whiteboardWidgets';
import { BoardEmbed, BoardFullscreen } from '../chat/BoardEmbed';
import type { WhiteboardCanvasApi } from '../../whiteboard/WhiteboardCanvas';
import { whiteboardSlugOf } from '../../../lib/boardFit';
import { DocumentReader } from '../../appLink/DocumentReader';
import { KnowledgeWidget } from '../../whiteboard/widgets/KnowledgeWidget';
import { TaskWidget } from '../../whiteboard/widgets/TaskWidget';
import { WebWidget } from '../../whiteboard/widgets/WebWidget';
import { BrowserCard } from './BrowserCard';
import { useStageMenu } from './useStageMenu';
import { cardPlaceKey } from './cardMenuModel';
import type { StageCue } from './useStageCues';
import { targetPath, knowledgePath } from '../../whiteboard/pagePopupModel';
import '../../whiteboard/widgets/widgets.css';
import { deriveSessionStatus, type SessionStatusInfo } from '../agentStatus';
import type { ChatSession } from '../chatSession';
import { AgentCard, ChatTile, type AsksOwner } from './AgentCard';
import { InsightCard } from './InsightCard';
import { StudioCard } from './StudioCard';
import { backgroundOf, toneOfStatus } from './superHandover';
import { KindTile, ResolvedTitle, TaskPageHead } from './SuperTiles';
import { LAYOUT } from './handoverMotion';
import { useLiveSession } from './liveSession';
import { cardZIndex, sizeOf, type CardPlan } from './superLayout';
import { inlineMediaKind } from '../chat/chatEntities';
import { ZoomPane } from './ZoomPane';
import { THUMB_LARGE } from '../../../api/client';
import { useWebDevice } from '../../../lib/webDevice';
import { WebFrameControl } from '../../../lib/webFrameControl';
import type { WebPick } from '../../../lib/webPick';
import type { AgendaSize } from './AgendaRow';
import { boardCardFields } from '../../../lib/designShown';
import { BoardFaceView } from '../../../pages/design/DesignCard';

/** What a card opens full screen (owner 2026-10-22): a picture, a project web page, a page on the
 *  web or this computer (only once its frame is allowed), a board, a PDF (the chat's full-window
 *  PdfViewer) or a clip (its own player's full screen, asked of the card's `<video>`). */
export type CardFullscreen =
  | { kind: 'image'; path: string; title: string }
  | { kind: 'pdf'; path: string; title: string }
  | { kind: 'video'; path: string; title: string }
  | { kind: 'html'; path: string; title: string }
  | { kind: 'page'; href: string; title: string }
  | { kind: 'board'; path: string; title: string; design?: Container['design']; focus?: Container['focus'] }
  /** The agenda at its fullest (week, every chip, the line's detail beside it) over the window. */
  | { kind: 'agenda'; title: string };

/** The full-screen subject of a card, or null when it has none (yet). */
export function fullscreenOf(c: Container, title: string, allowedHref: string | null): CardFullscreen | null {
  if (c.kind === 'image') return { kind: 'image', path: c.ref, title };
  // The agenda opens full screen from its card and from side by side (owner 15 Nov: "tıklayıp daha
  // detaylı göremiyorum"), drawn at its fullest size.
  if (c.kind === 'agenda') return { kind: 'agenda', title };
  if (c.kind === 'pdf') return { kind: 'pdf', path: c.ref, title };
  if (c.kind === 'video') return { kind: 'video', path: c.ref, title };
  if (c.kind === 'board') return { kind: 'board', path: c.ref, title };
  if (c.kind === 'whiteboard') { const path = whiteboardPath(c.ref); return path ? { kind: 'board', path, title, ...boardCardFields(c) } : null; }
  if (c.kind !== 'web') return null;
  if (/^https?:\/\//i.test(c.ref)) return allowedHref ? { kind: 'page', href: allowedHref, title } : null;
  const lower = c.ref.toLowerCase().split(/[?#]/)[0];
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return { kind: 'html', path: c.ref, title };
  if (inlineMediaKind(c.ref) === 'image') return { kind: 'image', path: c.ref, title };
  if (lower.endsWith('.pdf')) return { kind: 'pdf', path: c.ref, title };
  return null;
}

import { KIND_GLYPH } from '../../../lib/cardMention';
import { cardFileOf, revealKey } from './panelActions';
import { AgendaCardActionsProvider, type AgendaCardAction } from './agendaCardActions';

export { KIND_GLYPH };

/** A whiteboard's board file, from its slug (`whiteboards/<slug>/<slug>.excalidraw.md`). */
export function whiteboardPath(slug: string): string | null {
  return /^[a-z0-9][a-z0-9-]{0,80}$/.test(slug) ? `_dream_context/whiteboards/${slug}/${slug}.excalidraw.md` : null;
}

export { useLiveSession } from './liveSession';

/** What a card's FRAME draws from its chat: the glow and tone (the status) and whether closing
 *  it offers "end when done". A token changes none of it; the tile's own line is the tile's. */
export function frameKeyOf(session: ChatSession | undefined): string {
  return `${chatStatus(session).kind}|${session?.hasLiveWork() ? 1 : 0}`;
}

/** A child still in its turn (working, asking, or a job of its own running): its close offers
 *  "end when done" instead of cutting the turn. Read by the card's close and by a panel's ×. */
export function childBusyOf(session: ChatSession | undefined): boolean {
  if (!session) return false;
  const kind = chatStatus(session).kind;
  return kind === 'working' || kind === 'asking' || session.hasLiveWork();
}

export function chatStatus(session: ChatSession | undefined, remoteChild?: RemoteRow | null): SessionStatusInfo {
  if (!session && remoteChild) return remoteChildStatus(remoteChild);
  return deriveSessionStatus({
    dormant: !session, status: session?.status, busy: session?.busy, asking: session?.asking,
    // A shell it left running in the background is work still under way: its turn ended, its
    // job did not (field 2026-10-22: "done" over a 10-minute script with its own ⧉ 1 chip).
    agentsWorking: !!session?.agentsWorking || backgroundShellsRunning(session),
  });
}

/** What a remote screen knows of a child: the record's row, which the server keeps in line with the
 *  Mac's registry and pushes on every move (inbox.ts `reconcileDraft`, the `super_stage` frame). */
export type RemoteRow = Pick<SuperChild, 'row' | 'endedAt'>;

/**
 * A child's status on a REMOTE stage, which has no live session of its own (owner 2026-10-29: every
 * card read "saved" from another computer while the Mac showed them working). Read from its row:
 * working, asking (or waiting on something only the owner can do), done (or stuck: its turn
 * ended), ended (`super end`); gone or no row is what the Mac draws for a chat with no process,
 * saved.
 */
export function remoteChildStatus(child: RemoteRow): SessionStatusInfo {
  if (child.endedAt !== undefined) return deriveSessionStatus({ status: 'closed' });
  switch (child.row) {
    case 'working': return deriveSessionStatus({ status: 'open', busy: true });
    case 'asking':
    case 'waiting': return deriveSessionStatus({ status: 'open', asking: true });
    case 'done':
    case 'stuck': return deriveSessionStatus({ status: 'open' });
    default: return deriveSessionStatus({ dormant: true });
  }
}

function backgroundShellsRunning(session: ChatSession | undefined): boolean {
  const model = session?.getModel();
  return !!model && backgroundOf(model.subAgents).shells > 0;
}

/** The Super Agent's centre: its chat's status, `asking` while a question it put to the owner
 *  waits (deriveSessionStatus ranks asking over busy, exactly as for a chat's own card). */
export function superCentreStatus(session: ChatSession | undefined, ownerAsk: boolean): SessionStatusInfo {
  return deriveSessionStatus({
    dormant: !session, status: session?.status, busy: session?.busy, asking: !!session?.asking || ownerAsk,
    agentsWorking: session?.agentsWorking,
  });
}

export interface SuperCardActions {
  onSideBySide: (id: string) => void;
  onToOthers: (id: string) => void;
  onAskAbout: (id: string) => void;
  onClose: (id: string) => void;
  /** A CHILD CHAT card's close: end its session (`whenDone`: once its turn ends), the same end
   *  `super end` does. Other cards close at once (`onClose`). */
  onEndSession: (id: string, whenDone: boolean) => void;
  /** "Move to Others" from that choice: the child keeps running (a pending end is dropped). */
  onKeepRunning: (id: string) => void;
  onMinimize: (id: string) => void;
  onLoadWeb: (id: string) => void;
  onOpenPage: (page: 'tasks' | 'knowledge' | 'core' | 'whiteboards' | 'design', id: string) => void;
  /** The owner sizes a card (the size menu). */
  onSize: (id: string, size: ContainerSize) => void;
  /** Inspect picked an element in a web card's page: it goes to the Super Agent's composer. */
  onPickElement?: (id: string, pick: WebPick, page: string) => void;
  /** The Super Agent's composer (its scratch id): a selection on a board in the panel drops its
   *  chip there (task tahta-sag-panel). Empty: no Super chat to drop it in. */
  chatConv?: string;
  /** Open what the card shows full screen. */
  onFullscreen: (id: string, subject: CardFullscreen) => void;
}

export interface SuperContainerProps extends SuperCardActions {
  container: Container;
  /** A remote screen on Mac mode's tunnel (hands-free sekmeler W2): no Others and no close (the
   *  agenda still folds to its pill); a card whose address the server held back (`ref` empty: a
   *  page only the Mac reaches, the live browser) draws the "on the Mac" placeholder. */
  remote?: boolean;
  plan: CardPlan;
  /** The child behind a `chat` card (its ref is the child's session id). */
  child?: SuperChild;
  session?: ChatSession;
  title: string;
  /** Pending its hand-over flight: drawn at opacity 0 so no empty stage ever flashes (D18). */
  pending: boolean;
  /** `web`: holds its frame right now (webBudget.ts `keptWebIds`): on screen it is drawn; parked
   *  it lives on, hidden, so a move, a group or Others never reloads the page. */
  webLive: boolean;
  /** A web card off the stage (in Others, in a group, the stage folded) kept ALIVE: drawn hidden at
   *  its last rect, without a stage key (the motion never sees it), inert. */
  parked?: boolean;
  /** `browser`: the child's `ChatSession.id` (the live frames' key), and whether this card may
   *  re-render on new frames right now (at most two, on screen, window focused). */
  browserSessionId?: string;
  browserLive?: boolean;
  /** `browser`: who drives it ("Claude", or the member on its stage) and the job it does. */
  browserWho?: string;
  browserJob?: string;
  /** A one-time cue playing on this card (AC16, useStageCues): `close` = a card fading out. */
  cue?: StageCue;
  /** The hand-over has landed: a non-chat card may mount its view (SuperSurface). */
  viewReady: boolean;
  asksOwner: AsksOwner;
  /** This card hosts the shown chat's slot (the half card, or the first presented chat);
   *  `page`: a job tab of the page, which names it already, so the slot is the whole card. */
  shownSlot: boolean | 'page';
  /** A shown child with no live chat (finished, or a dormant tab after a relaunch): its saved
   *  transcript, read only, in the chat pane (AgentSurface's ChildTranscript). A render prop, so
   *  the stage never imports the chat pane itself. */
  childTranscript?: (claudeId: string) => ReactNode;
  /** `team`, shown large: its member's conversation (AgentStage's AgentConversation), a render
   *  prop for the same reason. */
  teamConversation?: (card: TeamCard) => ReactNode;
  /** A press on a FLOATING card arms its drag (the card is one grab handle; F6, FE1). */
  onPress: (e: PointerEvent<HTMLDivElement>, id: string) => void;
  /** A card held over this one: releasing groups them (2026-10-20). */
  dropTarget?: boolean;
  /** The owner chose "end when done" for this child: it closes when its turn ends. */
  endPending?: boolean;
  /** The server did not record this child's end: it still runs, and the card says so. */
  endFailed?: boolean;
  /** `team`: the AI Team job behind the card and its status now. */
  team?: TeamCard;
  /** A floating card's side of the stage: its corner handle sits on the outer corner. */
  side?: 'left' | 'right';
  /** Show a card's project file in the file manager; resolves false when it did not go. The
   *  host asks: a card frame makes no request of its own. */
  onReveal?: (path: string) => Promise<boolean>;
  /** Whether a size can be drawn for this card now (the menu disables one that cannot). */
  canFit?: (size: ContainerSize) => boolean;
  /** The corner handle pressed (useStageDrag). */
  onPressResize?: (e: PointerEvent<HTMLElement>, id: string) => void;
  /** `agenda`: the super's agenda as this card draws it (SuperAgenda), at the drawn size: small,
   *  medium, large, wide on the floating card, `full` side by side. Live at every size. */
  agenda?: (size: AgendaSize) => ReactNode;
  /** `member`: a member stage's own card body (plan r4 K2: Rutinler, Talimatlar, Üye), a render
   *  prop from the Chat surface; a small card is its summary tile, medium and up the live body. */
  member?: (ref: MemberCardRef, variant: 'tile' | 'full') => ReactNode;
  /** A web page shown big in a presentation (spotlight, review, a filmstrip's big card): laid
   *  out at a desktop width and scaled to the card (plan-r2 D8). */
  desktopViewport?: boolean;
  /** A filmstrip thumb pressed: it becomes the big card. */
  onSelectThumb?: (id: string) => void;
  /** A remote stage's child chat (no live session here): its status comes from the row. */
  remoteChild?: RemoteRow | null;
  /** Hosted in the page's panel (plan.chrome 'panel'): its full screen, or null when it has none
   *  (yet), for the tab row's button (C13). Called on every render; the host keeps the latest. */
  onPanelFull?: (id: string, full: (() => void) | null) => void;
  /** A whiteboard edited in the panel went from disk: its tab closes saying `text` (D16). */
  onBoardRemoved?: (id: string, text: string) => void;
}

/**
 * One card on the stage (plan-r8 F5, F6, F11; owner decisions O1-O6, O10). Look, move, put
 * aside, close, ask about — never type. Two layers (§0 FE5): the outer FRAME is positioned from
 * the plan and carries the motion transform, the two glow layers (accent while working, the
 * waiting colour while asking, each fading its own opacity) and the lift shadow; the inner CLIP
 * rounds and clips the content. A floating card is one grab handle: its body is inert, a click
 * shows it side by side; content is interactive only in half and present, where a picture or a
 * page also zooms in place (ZoomPane).
 */
export function SuperContainer(props: SuperContainerProps) {
  const { container: c, plan, pending, session } = props;
  const { t } = useI18n();
  // The frame follows only its chat's status (frameKeyOf); the tile and the large card follow
  // the session's every change themselves (liveSession.ts).
  const liveChat = c.kind === 'chat' ? session : undefined;
  useLiveSession(liveChat, () => frameKeyOf(liveChat));
  const status = c.kind === 'chat' ? chatStatus(session, props.remoteChild) : null;
  const floating = plan.where === 'float';
  const large = plan.where === 'half' || plan.where === 'present' || plan.where === 'sheet';
  // A filmstrip thumb (plan-r2 D13): a static tile, never a live page, never dragged; a press
  // makes it the big card.
  const thumb = plan.where === 'thumb' && !props.parked;
  // A child chat's close asks first (owner 2026-10-21): end the session, or keep it running in
  // Others. A working or asking child offers "end when done" instead of cutting its turn.
  const [closeAsk, setCloseAsk] = useState(false);
  const asksOnClose = c.kind === 'chat';
  const childBusy = childBusyOf(session);
  useEffect(() => {
    if (!closeAsk) return undefined;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setCloseAsk(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeAsk]);
  // The menu belongs to the card where it opened: minimised, resized, sent to Others or off the
  // stage, it closes instead of floating over whatever the card became (cardMenuModel.ts).
  const placeKey = cardPlaceKey(plan, props.parked);
  const openedAt = useRef(placeKey);
  useEffect(() => {
    if (openedAt.current === placeKey) return;
    openedAt.current = placeKey;
    setCloseAsk(false);
  }, [placeKey]);
  const onCloseClick = () => (asksOnClose ? setCloseAsk((v) => !v) : props.onClose(c.id));
  // A page's frame allowed and shown (its trust gate passed): from then on it may open full screen.
  const [allowedHref, setAllowedHref] = useState<string | null>(null);
  const full = fullscreenOf(c, props.title, allowedHref);
  const openFull = full ? () => (full.kind === 'video' ? videoFullscreen() : props.onFullscreen(c.id, full)) : undefined;
  // In the page's panel the tab is the card's only header (C13): no lights, no actions, no head;
  // its full screen goes to the tab row.
  const panel = plan.chrome === 'panel' && !props.parked;
  const panelFullRef = useRef(props.onPanelFull);
  panelFullRef.current = props.onPanelFull;
  const hasFull = !!openFull;
  const openFullRef = useRef(openFull);
  openFullRef.current = openFull;
  useEffect(() => {
    if (!panel) return undefined;
    panelFullRef.current?.(c.id, hasFull ? () => openFullRef.current?.() : null);
    return () => panelFullRef.current?.(c.id, null);
  }, [panel, hasFull, c.id]);
  // The size menu (and, on a small tile, the "more" menu that holds it). A card parked off the
  // stage closes it (a hidden menu would keep the window's arrow keys and Esc).
  const [menu, setMenu] = useState<null | 'size' | 'more'>(null);
  // The project file behind this card ("Show in Finder" in its menu), and why it did not go.
  const filePath = c.kind === 'whiteboard' ? whiteboardPath(c.ref) : cardFileOf(c);
  const [revealNote, setRevealNote] = useState<string | null>(null);
  useEffect(() => {
    if (!revealNote) return undefined;
    const timer = window.setTimeout(() => setRevealNote(null), 6000);
    return () => window.clearTimeout(timer);
  }, [revealNote]);
  useEffect(() => { if (props.parked) setMenu(null); }, [props.parked]);
  const drawnSize: ContainerSize = plan.size ?? sizeOf(c);
  const frameRef = useRef<HTMLDivElement | null>(null);
  // A clip full screen is its own player's (MediaEmbed's `<video>`, no second player); a tile
  // that draws none yet shows it side by side, where it plays.
  const videoFullscreen = () => {
    const v = frameRef.current?.querySelector<HTMLVideoElement & { webkitEnterFullscreen?: () => void }>('video');
    if (!v) { props.onSideBySide(c.id); return; }
    if (v.requestFullscreen) void v.requestFullscreen().catch(() => v.webkitEnterFullscreen?.());
    else v.webkitEnterFullscreen?.();
  };
  const small = drawnSize === 'small';
  // A 344 px agenda holds the lights, its head tools (search, list/board) and the hover buttons in
  // one row, so its To Others and side-by-side actions move into its ≡ menu there (nothing is
  // dropped: the card stays fully usable at every size).
  const agendaRoom = c.kind === 'agenda' && drawnSize === 'large';
  const agendaActions: AgendaCardAction[] = agendaRoom ? [
    ...(!props.remote ? [{ key: 'others', label: t('super.card.toOthers'), go: () => props.onToOthers(c.id) }] : []),
    { key: 'side', label: t('super.card.sideBySide'), go: () => props.onSideBySide(c.id) },
  ] : [];
  const closeLabel = asksOnClose ? t('super.close.chatLabel') : t('super.container.close');
  // The agenda is never closed: its close collapses it to its pill in the bottom-left corner.
  // A member's own card is never closed by anyone (plan r4 K3): no close control at all.
  // The red light (owner 2026-11-08, Mac window controls). A member's card and a card seen from
  // the phone have no close: their red light is drawn off, never hidden, so the row reads the same.
  const closeLight: Light = c.kind === 'member' || (props.remote && c.kind !== 'agenda')
    ? { label: closeLabel }
    : c.kind === 'agenda'
      ? { label: t('super.agenda.minimize'), onClick: onCloseClick, testId: 'super-agenda-minimize' }
      : { label: closeLabel, onClick: onCloseClick, testId: 'super-card-close', expanded: asksOnClose ? closeAsk : undefined };
  // What only the Mac can show: drawn as a placeholder, never loaded from here.
  const macOnly = !!props.remote && (c.kind === 'browser' || ((c.kind === 'web' || c.kind === 'image') && !c.ref));
  // A floating card's one action, for a click and for Enter/Space alike: it shows side by side (a
  // team card with its member's conversation, on the stage like a child's chat).
  const openCard = () => {
    // The agenda is live at every size (task ajanda-gunluk, learned rule d5xlppqj5a): a click in
    // its body is its own, never "show side by side". The green window light opens it, and so
    // do Enter/Space on the focused frame (onKeyDown).
    if (c.kind === 'agenda') return;
    // A member card's body is live from medium up (plan r4 G2): a click in it is its own.
    // The Scorecard's medium tile opens side by side from its background (its stars stop the click).
    if (c.kind === 'member' && !small && !(c.ref === 'scorecard' && SIZE_UNITS[drawnSize].h === 1)) return;
    props.onSideBySide(c.id);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || !(floating || thumb)) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (thumb) props.onSelectThumb?.(c.id); else if (c.kind === 'agenda') props.onSideBySide(c.id); else openCard(); }
  };
  return (
    <AgendaCardActionsProvider value={agendaActions}>
    <div
      ref={frameRef}
      className={`super-card-frame${pending ? ' super-card-frame--pending' : ''}${props.parked ? ' super-card-frame--parked' : ''}`}
      data-testid={props.parked ? 'super-container-parked' : 'super-container'}
      data-stage-key={props.parked ? undefined : c.id}
      data-container-id={c.id}
      data-kind={c.kind}
      data-open-stage={c.kind === 'team' && props.team && !props.remote ? 'true' : undefined}
      data-where={plan.where}
      data-chrome={panel ? 'panel' : undefined}
      data-shape={plan.shape}
      data-size={floating ? drawnSize : undefined}
      data-mini={plan.mini ? 'true' : undefined}
      title={plan.mini ? props.title : undefined}
      data-side={floating ? props.side : undefined}
      data-owner={plan.owner ? 'true' : undefined}
      data-status={status ? glowOf(status) : undefined}
      data-super-tone={status ? toneOfStatus(status.kind) : props.team ? toneOfStatus(teamRingKind(teamStatusOf(props.team))) : undefined}
      data-drop-target={props.dropTarget ? 'card' : undefined}
      data-cue={props.cue?.kind}
      inert={props.cue?.kind === 'close' || props.parked || plan.hidden ? true : undefined}
      aria-hidden={props.parked || plan.hidden ? true : undefined}
      data-strip-hidden={plan.hidden ? 'true' : undefined}
      role={thumb ? 'button' : 'group'}
      aria-label={thumb ? t('super.layout.thumb').replace('{title}', props.title) : props.title}
      tabIndex={(floating || thumb) && !props.parked && !plan.hidden ? 0 : -1}
      style={{
        left: plan.rect.x, top: plan.rect.y, width: plan.rect.width, height: plan.rect.height, zIndex: cardZIndex(plan.z, c.kind === 'agenda'),
        // A thumb scrolled out of the strip's window is drawn nowhere until scrolled back.
        ...(plan.hidden ? { visibility: 'hidden' as const } : {}),
        ...(props.cue ? { ['--cue-dx' as string]: `${props.cue.dx}px`, ['--cue-dy' as string]: `${props.cue.dy}px` } : {}),
      }}
      onPointerDown={floating && !props.parked ? (e) => { if (!inFullscreen(e.target) && !onControl(c, e.target)) props.onPress(e, c.id); } : undefined}
      onClick={thumb ? () => props.onSelectThumb?.(c.id)
        : floating && !props.parked ? (e) => {
          const el = e.target as HTMLElement;
          if (el.closest('button') || onControl(c, e.target) || inFullscreen(e.target)) return;
          // The agenda's list is live (learned rule d5xlppqj5a) and takes its own clicks; the rest of
          // the card, its title bar, opens it side by side the way a click on the card did before
          // the Günlük agenda (owner 15 Nov). The head is pointer-inert on a floating card, so its
          // click lands on the frame: "outside the list", never "inside the head".
          if (c.kind === 'agenda') { if (!el.closest('.super-agenda, .agenda-head-tools, .agenda-glyph-btn')) props.onSideBySide(c.id); return; }
          openCard();
        } : undefined}
      onKeyDown={onKeyDown}
    >
      <div className="super-card-lift" aria-hidden />
      <div className="super-card-clip">
        {macOnly
          ? <MacOnlyBody kind={c.kind} title={props.title} />
          : c.kind === 'web'
          // A web card keeps ONE tree whatever the card does, so its frame never remounts: a
          // page from a server keeps what the owner did in it (owner 2026-10-22: "every reload
          // loses what I did"), a project page loads once (owner 2026-10-23: it reloaded on
          // its way to side by side, its pictures went blank and came back).
          ? <WebCardBody {...props} status={status} onFrameAllowed={setAllowedHref} large={large && !props.parked} />
          : large
            ? <LargeBody {...props} status={status} onFrameAllowed={setAllowedHref} />
            : <FloatBody {...props} status={status} onFrameAllowed={setAllowedHref} />}
      </div>
      <span className="super-drop-ring" aria-hidden />
      {props.cue && <span className="super-card-glint" aria-hidden />}
      {/* A rail's mini tile (a status dot, owner 2026-11-07) draws no buttons: on hover they
          covered it. The whole tile is the button; a click opens the card, its name is the tooltip. */}
      {/* Top left, the Mac window controls (owner 2026-11-08): red close, yellow minimise, green
          full screen, always in colour, their glyphs shown on hover and focus. A floating card is
          already small: its yellow is off and its green brings it back side by side. */}
      {!thumb && !plan.mini && !panel && (
        <CardLights
          floating={floating}
          close={closeLight}
          minimize={floating ? { label: t('super.card.minimize') } : { label: t('super.card.minimize'), onClick: () => props.onMinimize(c.id), testId: 'super-card-minimize' }}
          zoom={floating
            ? { label: t('super.card.sideBySide'), onClick: () => props.onSideBySide(c.id), testId: 'super-card-restore' }
            : { label: t('super.card.fullscreen'), onClick: openFull, testId: 'super-card-fullscreen' }}
        />
      )}
      {!thumb && !plan.mini && !panel && <div className="super-card-actions">
        {floating ? (
          <>
            {/* A 160 px tile holds the lights and two buttons: To Others joins size and full
                screen in its ⋯ menu. */}
            {!props.remote && !small && !agendaRoom && <IconButton icon="others" label={t('super.card.toOthers')} onClick={() => props.onToOthers(c.id)} />}
            {/* The agenda's body takes every click: its way to side by side is a button of its own. */}
            {c.kind === 'agenda' && !agendaRoom && !small && <IconButton icon="side" label={t('super.card.sideBySide')} onClick={() => props.onSideBySide(c.id)} testId="super-agenda-side" />}
            <AskButton label={t('super.card.askAbout')} onClick={() => props.onAskAbout(c.id)} />
            {small ? (
              <IconButton icon="more" label={props.remote ? t('super.card.more') : t('super.card.moreWithOthers')} onClick={() => setMenu((m) => (m ? null : 'more'))} testId="super-card-more" expanded={!!menu} />
            ) : (
              <>
                <IconButton icon="size" label={t('super.size.label')} onClick={() => setMenu((m) => (m === 'size' ? null : 'size'))} testId="super-card-size-btn" expanded={menu === 'size'} />
                {openFull && <IconButton icon="fullscreen" label={t('super.card.fullscreen')} onClick={openFull} testId="super-card-fullscreen" />}
              </>
            )}
          </>
        ) : (
          <>
            {/* A member card's way to its member's own stage (owner 2026-11-15): in the head, not
                at its foot. Not from the phone, which opens no stage here. */}
            {c.kind === 'team' && props.team && !props.remote && <OpenStageButton member={props.team.job.member} />}
            {/* The same card keeps the same buttons side by side and presented as floating (owner
                2026-11-19, "no action buttons in the presentation"): To Others, ask, full screen.
                Size stays a floating card's own (its yellow light already floats it). */}
            {!props.remote && <IconButton icon="others" label={t('super.card.toOthers')} onClick={() => props.onToOthers(c.id)} testId="super-card-to-others-btn" />}
            <AskButton label={t('super.card.askAbout')} onClick={() => props.onAskAbout(c.id)} />
            {openFull && <IconButton icon="fullscreen" label={t('super.card.fullscreen')} onClick={openFull} testId="super-card-fullscreen-btn" />}
          </>
        )}
      </div>}
      {revealNote && <div className="super-page-note" role="status">{revealNote}</div>}
      {floating && !props.parked && menu && (
        <SizeMenu
          current={sizeOf(c)}
          drawn={drawnSize}
          canFit={props.canFit ?? (() => true)}
          onPick={(size) => { setMenu(null); props.onSize(c.id, size); }}
          onFullscreen={menu === 'more' && openFull ? () => {
            // The viewer gives focus back to what had it when it opened: the ⋯ button, not the
            // menu item about to unmount (which would leave focus on <body>).
            frameRef.current?.querySelector<HTMLElement>('[data-testid="super-card-more"]')?.focus();
            setMenu(null);
            openFull();
          } : undefined}
          onToOthers={menu === 'more' && !props.remote ? () => { setMenu(null); props.onToOthers(c.id); } : undefined}
          onSideBySide={menu === 'more' && c.kind === 'agenda' ? () => { setMenu(null); props.onSideBySide(c.id); } : undefined}
          onReveal={!props.remote && filePath && props.onReveal ? () => {
            // Focus goes back to the menu's own button, not to <body> with the item.
            frameRef.current?.querySelector<HTMLElement>('[data-testid="super-card-more"], [data-testid="super-card-size-btn"]')?.focus();
            setMenu(null);
            void props.onReveal!(filePath).then((went) => { if (!went) setRevealNote(t('super.card.revealFailed')); });
          } : undefined}
          onClose={() => setMenu(null)}
        />
      )}
      {floating && !plan.mini && props.onPressResize && (
        <button
          type="button"
          className="super-card-resize"
          data-testid="super-card-resize"
          tabIndex={-1}
          aria-label={t('super.size.handle')}
          title={t('super.size.handle')}
          onPointerDown={(e) => props.onPressResize!(e, c.id)}
          onClick={(e) => e.stopPropagation()}
        />
      )}
      {closeAsk && (
        <div className="super-close-choice" role="group" aria-label={t('super.close.ask')} data-testid="super-close-choice"
          onPointerDown={(e) => e.stopPropagation()}>
          <span className="super-close-choice-q">{t('super.close.ask')}</span>
          <button type="button" className="super-close-choice-btn super-close-choice-btn--end" data-testid="super-close-end"
            onClick={() => { setCloseAsk(false); props.onEndSession(c.id, childBusy); }}>
            {childBusy ? t('super.close.endWhenDone') : t('super.close.end')}
          </button>
          <button type="button" className="super-close-choice-btn" data-testid="super-close-others"
            onClick={() => { setCloseAsk(false); props.onKeepRunning(c.id); props.onToOthers(c.id); }}>
            {t('super.close.toOthers')}
          </button>
          {!floating && (
            <button type="button" className="super-close-choice-btn" data-testid="super-close-minimize"
              onClick={() => { setCloseAsk(false); props.onMinimize(c.id); }}>
              {t('super.card.minimize')}
            </button>
          )}
        </div>
      )}
      {props.endPending && !closeAsk && (
        <span className="super-close-pending" data-testid="super-close-pending">{t('super.close.pending')}</span>
      )}
      {props.endFailed && !props.endPending && !closeAsk && (
        <span className="super-close-pending super-close-pending--failed" role="alert" data-testid="super-close-failed">{t('super.close.failed')}</span>
      )}
    </div>
    </AgendaCardActionsProvider>
  );
}

/** A press on a live control inside a member card's body (a switch, a field, a link): the
 *  control's, never the card's drag or "show side by side" (plan r4 G2). */
function onControl(c: Container, target: EventTarget): boolean {
  if (c.kind !== 'member' || !(target instanceof Element)) return false;
  return !!target.closest('input, textarea, select, label, a, button, [role="switch"], [contenteditable="true"]');
}

/** A press inside what is full screen now (a floating clip's own player): the player's, never the
 *  card's grab or "show side by side", which would move the card or remount the player. */
function inFullscreen(target: EventTarget): boolean {
  const fs = document.fullscreenElement;
  return !!fs && target instanceof Node && fs.contains(target);
}

/** working → the accent glow rises; asking → the waiting glow; anything else fades (F5). */
function glowOf(s: SessionStatusInfo): 'working' | 'asking' | 'idle' {
  return s.kind === 'asking' ? 'asking' : s.kind === 'working' ? 'working' : 'idle';
}

type IconName = 'side' | 'others' | 'corner' | 'ask' | 'close' | 'minimize' | 'ungroup' | 'size' | 'fullscreen' | 'more';

const ICONS: Record<IconName, ReactNode> = {
  side: <><rect x="2" y="3" width="5" height="10" rx="1.4" /><rect x="9" y="3" width="5" height="10" rx="1.4" /></>,
  others: <><path d="M3.5 3.5l6 6" /><path d="M10 5v5H5" /><path d="M3 13h10" /></>,
  /** Others' mirror: to the bottom-left corner (the agenda's pill). */
  corner: <><path d="M12.5 3.5l-6 6" /><path d="M6 5v5h5" /><path d="M3 13h10" /></>,
  ask: <><path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H7l-3 2.4V11h0A1 1 0 0 1 3 10z" /></>,
  close: <><path d="M4.5 4.5l7 7" /><path d="M11.5 4.5l-7 7" /></>,
  minimize: <><path d="M9.5 3.5v3h3" /><path d="M6.5 12.5v-3h-3" /><path d="M9.5 6.5l3.5-3.5" /><path d="M6.5 9.5L3 13" /></>,
  ungroup: <><rect x="2.5" y="2.5" width="5" height="5" rx="1.2" /><rect x="8.5" y="8.5" width="5" height="5" rx="1.2" /><path d="M10 3.5h2.5V6" /><path d="M6 12.5H3.5V10" /></>,
  size: <><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="2.5" y="9" width="11" height="4.5" rx="1" /></>,
  fullscreen: <><path d="M3 6.5V3h3.5" /><path d="M13 6.5V3H9.5" /><path d="M3 9.5V13h3.5" /><path d="M13 9.5V13H9.5" /></>,
  more: <><circle cx="4" cy="8" r="0.9" /><circle cx="8" cy="8" r="0.9" /><circle cx="12" cy="8" r="0.9" /></>,
};

/** A glyph button of the stage: its name is the native tooltip, no word ever slides out. */
export function IconButton({ icon, label, onClick, testId, expanded, menu }: { icon: IconName; label: string; onClick: () => void; testId?: string; expanded?: boolean; menu?: boolean }) {
  return (
    <button
      type="button"
      className="super-icon-btn"
      data-testid={testId}
      aria-haspopup={menu ? 'menu' : undefined}
      aria-expanded={expanded}
      aria-label={label}
      title={label}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {ICONS[icon]}
      </svg>
    </button>
  );
}

/** "Ask about this card", on the card's trailing side (owner 2026-11-08: the comment icon, clearer):
 *  a larger speech bubble in the accent colour, its name the native tooltip. */
export function AskButton({ label, onClick, testId = 'super-card-ask' }: { label: string; onClick: () => void; testId?: string }) {
  return (
    <button
      type="button"
      className="super-icon-btn super-ask-btn"
      data-testid={testId}
      aria-label={label}
      title={label}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
    >
      <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M2.75 4.25A1.75 1.75 0 0 1 4.5 2.5h7a1.75 1.75 0 0 1 1.75 1.75v5a1.75 1.75 0 0 1-1.75 1.75H7.2L4.2 13.4V11A1.5 1.5 0 0 1 2.75 9.5z" />
        <circle cx="5.6" cy="6.75" r="0.7" fill="currentColor" stroke="none" />
        <circle cx="8" cy="6.75" r="0.7" fill="currentColor" stroke="none" />
        <circle cx="10.4" cy="6.75" r="0.7" fill="currentColor" stroke="none" />
      </svg>
    </button>
  );
}

/** One window control. No `onClick` = the control does not apply here: drawn off and disabled. */
export type Light = { label: string; onClick?: () => void; testId?: string; expanded?: boolean };

const LIGHT_GLYPHS = {
  close: <path d="M4.1 4.1l3.8 3.8M7.9 4.1L4.1 7.9" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />,
  minimize: <path d="M3.4 6h5.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />,
  zoom: <path d="M3.7 8V3.7H8z M8.3 4v4.3H4z" fill="currentColor" />,
} as const;

/**
 * The Mac window controls of a stage card (owner 2026-11-08): red close, yellow minimise, green
 * full screen, always in colour; hover or keyboard focus on the row shows the glyph in each dot.
 * The dot is 12 px, the button around it 24 px, so every control is a full-size target.
 */
export function CardLights({ close, minimize, zoom, floating }: { close: Light; minimize: Light; zoom: Light; floating?: boolean }) {
  const { t } = useI18n();
  const one = (tone: keyof typeof LIGHT_GLYPHS, l: Light) => {
    const off = !l.onClick;
    return (
      <button
        type="button"
        className={`super-light super-light--${tone}`}
        data-testid={off ? undefined : l.testId}
        aria-label={l.label}
        aria-expanded={l.expanded}
        title={l.label}
        disabled={off}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); l.onClick?.(); }}
      >
        <span className="super-light-dot" aria-hidden>
          {!off && <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>{LIGHT_GLYPHS[tone]}</svg>}
        </span>
      </button>
    );
  };
  return (
    <div className={floating ? 'super-card-lights super-card-lights--float' : 'super-card-lights'} role="group" aria-label={t('super.card.controls')} data-testid="super-card-lights">
      {one('close', close)}
      {/* Yellow only where it works: an inert grey dot is not drawn (owner 2026-11-08). */}
      {minimize.onClick && one('minimize', minimize)}
      {one('zoom', zoom)}
    </div>
  );
}

type BodyProps = SuperContainerProps & { status: SessionStatusInfo | null; onFrameAllowed: (href: string) => void };

const widgetSize = (p: CardPlan): WidgetSize => {
  if (p.where !== 'float') return p.rect.width >= 520 ? 'xl' : 'l';
  return p.rect.width >= 520 ? 'l' : p.rect.width >= 200 ? 'm' : 's';
};

/**
 * A floating card, what it is at a glance; the body is inert (the card is a grab handle). Small
 * (1×1) and medium (2×1) are tiles, medium with room for more; large (2×2) and wide (3×2) draw the
 * card's own view inside the tile (owner 2026-10-22: "like Apple widgets"), a web page live only
 * within the frame budget.
 */
/** A card a remote screen cannot show: a page only the Mac reaches, the live browser. Its title
 *  and where it is, nothing loaded (hands-free sekmeler W2, AC13). */
function MacOnlyBody({ kind, title }: { kind: Container['kind']; title: string }): ReactNode {
  const { t } = useI18n();
  return (
    <div className="super-card-body super-card-maconly" data-testid="super-card-mac-only">
      <CardHead kind={kind} title={title} />
      <p className="super-card-maconly-note">{t(kind === 'browser' ? 'super.remote.browserMacOnly' : 'super.remote.pageMacOnly')}</p>
    </div>
  );
}

function FloatBody(p: BodyProps): ReactNode {
  const c = p.container;
  const size = p.plan.size ?? 'small';
  // A tight presentation's rail: a status dot only; the name is the frame's label and tooltip. The frame's click opens it as ever.
  if (p.plan.mini) {
    return (
      <div className="super-card-body super-mini-job" data-inert="true" data-kind={p.asksOwner ? 'asking' : p.status?.kind} title={p.title}>
        <span className="super-mini-job-dot" aria-hidden="true" />
      </div>
    );
  }
  if (c.kind === 'member') {
    // The Scorecard (plan uye-karnesi D1): a medium card is its live tile (stars to tap), the full
    // card only from large up; a small one is the inert summary like the others.
    const scoreTile = c.ref === 'scorecard' && SIZE_UNITS[size].h === 1;
    const full = size !== 'small' && !scoreTile;
    const live = size !== 'small';
    return (
      <div className="super-card-body super-card-large" data-inert={live ? undefined : 'true'} data-member-card={c.ref}>
        <CardHead kind={c.kind} title={p.title} />
        <div className="super-card-large-body">{p.member?.(c.ref as MemberCardRef, full ? 'full' : 'tile')}</div>
      </div>
    );
  }
  if (c.kind === 'agenda') {
    // Live at every size: the head stays the grab handle, the body takes the pointer.
    return (
      <div className="super-card-body super-card-agenda" data-agenda-size={size}>
        <CardHead kind={c.kind} title={p.title} />
        <div className="super-card-large-body">{p.agenda?.(size)}</div>
      </div>
    );
  }
  if (SIZE_UNITS[size].h > 1 && c.kind !== 'chat') {
    return (
      <div className="super-card-body super-card-large" data-inert="true">
        <CardHead kind={c.kind} title={p.title} container={c} />
        <div className="super-card-large-body">{viewFor(p, THUMB_LARGE)}</div>
      </div>
    );
  }
  return (
    <div className="super-card-body" data-inert="true">
      {c.kind === 'chat'
        ? (SIZE_UNITS[size].h > 1
          ? <AgentCard session={p.session} child={p.child} title={p.title} asksOwner={p.asksOwner} status={p.status!} tall />
          : <ChatTile session={p.session} child={p.child} title={p.title} asksOwner={p.asksOwner} status={p.status!} />)
        : c.kind === 'browser'
          ? <BrowserCard sessionId={p.browserSessionId} live={!!p.browserLive} large={false} />
          : c.kind === 'team' && p.team
            ? <TeamTile card={p.team} />
            : <KindTile container={c} title={p.title} viewReady={p.viewReady} wide={size === 'medium'} />}
    </div>
  );
}

/**
 * The size menu (owner 2026-10-22): the four presets as little grids, the card's own marked; one
 * that cannot be drawn on this stage now is disabled and says why. Arrow keys move, Enter picks,
 * Esc closes. On a small tile it is the "more" menu and also holds Full screen.
 */
function SizeMenu({ current, drawn, canFit, onPick, onFullscreen, onToOthers, onSideBySide, onReveal, onClose }: {
  current: ContainerSize; drawn: ContainerSize; canFit: (size: ContainerSize) => boolean;
  onPick: (size: ContainerSize) => void; onFullscreen?: () => void; onToOthers?: () => void; onSideBySide?: () => void;
  onReveal?: () => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  // Outside the menu closes it; its own card's toggle toggles it.
  useStageMenu(ref, () => onClose(), () => ref.current?.parentElement?.querySelector('[data-testid="super-card-more"], [data-testid="super-card-size-btn"]') ?? null);
  return (
    <div ref={ref} className="super-size-menu" role="menu" aria-label={t('super.size.label')} data-testid="super-card-size"
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <div className="super-size-menu-title">{t('super.size.label')}</div>
      <div className="super-size-menu-row">
        {CONTAINER_SIZES.map((size) => {
          const fits = size === 'small' || canFit(size);
          const u = SIZE_UNITS[size];
          return (
            <button
              key={size}
              type="button"
              role="menuitemradio"
              aria-checked={current === size}
              className="super-size-option"
              data-size={size}
              data-testid={`super-size-${size}`}
              disabled={!fits}
              title={fits ? t(`super.size.${size}.hint`) : t('super.size.noRoom')}
              onClick={() => { if (size !== current || drawn !== size) onPick(size); else onClose(); }}
            >
              <svg width="30" height="20" viewBox="0 0 30 20" aria-hidden>
                {[0, 1, 2].map((x) => [0, 1].map((y) => (
                  <rect key={`${x}${y}`} x={x * 10 + 1} y={y * 10 + 1} width="8" height="8" rx="1.5"
                    className={x < u.w && y < u.h ? 'super-size-cell super-size-cell--on' : 'super-size-cell'} />
                )))}
              </svg>
              <span>{t(`super.size.${size}`)}</span>
            </button>
          );
        })}
      </div>
      {!fits(current, drawn) && <p className="super-size-menu-note">{t('super.size.drawnSmaller')}</p>}
      {onReveal && (
        <button type="button" role="menuitem" className="super-size-menu-item" data-testid="super-card-reveal" onClick={onReveal}>
          {t(revealKey())}
        </button>
      )}
      {onFullscreen && (
        <button type="button" role="menuitem" className="super-size-menu-item" data-testid="super-card-fullscreen" onClick={onFullscreen}>
          {t('super.card.fullscreen')}
        </button>
      )}
      {onSideBySide && (
        <button type="button" role="menuitem" className="super-size-menu-item" data-testid="super-card-side-by-side" onClick={onSideBySide}>
          {t('super.card.sideBySide')}
        </button>
      )}
      {onToOthers && (
        <button type="button" role="menuitem" className="super-size-menu-item" data-testid="super-card-to-others" onClick={onToOthers}>
          {t('super.card.toOthers')}
        </button>
      )}
    </div>
  );
}

/** The record's size is drawn as is (false: the stage drew it smaller for want of room). */
const fits = (current: ContainerSize, drawn: ContainerSize) => current === drawn;

/** Half page, presented or a narrow sheet: the large view, interactive. A shown chat mounts its
 *  full read-only chat in the shown slot (homed by AgentSurface, the same mechanics as a pane). */
function LargeBody(p: BodyProps): ReactNode {
  const { t } = useI18n();
  const c = p.container;
  // In the page's panel the tab names it (C13): no head row here.
  const panel = p.plan.chrome === 'panel';
  if (c.kind === 'chat' && p.shownSlot) {
    return (
      <div className="super-card-large" data-testid="super-shown" data-page-tab={p.shownSlot === 'page' ? 'true' : undefined}>
        {p.shownSlot !== 'page' && !panel && <div className="super-card-large-head">
          <span className="super-card-glyph" aria-hidden>{KIND_GLYPH.chat}</span>
          <span className="super-card-large-title">{p.title}</span>
          <span className="super-card-large-note">{t('super.focus.readOnly')}</span>
        </div>}
        {/* A live child is homed into the slot by AgentSurface; one with no live chat (finished,
            or a dormant tab after a relaunch) has nothing to home, so its transcript is read here. */}
        {p.session || !p.childTranscript ? <div className="super-slot" data-super-slot="shown" /> : p.childTranscript(c.ref)}
      </div>
    );
  }
  return (
    <div className="super-card-large" data-testid={c.kind === 'chat' ? 'super-shown-card' : undefined}>
      {!panel && <CardHead kind={c.kind} title={p.title} container={c} team={p.team} />}
      <div className="super-card-large-body">
        {c.kind === 'chat'
          ? <AgentCard session={p.session} child={p.child} title={p.title} asksOwner={p.asksOwner} status={p.status!} tall />
          : c.kind === 'team' && p.team
            // The job's own session, the way a child's card shows one.
            ? (p.viewReady && !p.parked ? p.teamConversation?.(p.team) ?? viewFor(p) : null)
          : zoomsInPlace(c)
            // A picture or a live browser zooms where it is (owner 2026-10-22); a page does in WebCardBody.
            ? <ZoomPane key={c.id}>{viewFor(p)}</ZoomPane>
            : viewFor(p)}
      </div>
    </div>
  );
}

/** The size a hidden page keeps (a 1×1 tile, parked off the stage): the last size it was drawn
 *  at, so a responsive app does not re-lay itself out (and drop state) at tile width. */
const KEEP_DEFAULT = { w: 960, h: 640 };

/**
 * A web card's body (owner 2026-10-22), the same elements in every state: a tile (its KindTile
 * drawn over the hidden page), a large floating card, side by side or presented, parked off the
 * stage. The frame mounts while the card holds one (`webLive`) and is never rebuilt by a move;
 * hidden, it keeps the last size it was drawn at.
 *
 * A live page (a site, a dev server) gets the bar (Reload, Clear cache, Inspect) and its picks go
 * to the composer. A project page is read by the board's reader with its zoom bridge in EVERY
 * state (the pane reads it only while interactive), so its srcdoc never changes and the frame
 * never reloads, and it is parked like a live page.
 */
function WebCardBody(p: BodyProps & { large: boolean }): ReactNode {
  const c = p.container;
  const live = isLivePage(c);
  const size = p.plan.size ?? 'small';
  const tile = !p.large && !p.parked && SIZE_UNITS[size].h === 1;
  const hidden = tile || !!p.parked;
  const [control] = useState(() => new WebFrameControl());
  // Phone, tablet or desktop width, remembered for this card (its full-screen view reads it too).
  const [device, setDevice] = useWebDevice(c.id);
  const onPick = p.onPickElement;
  useEffect(() => control.subscribe({ pick: (pick) => onPick?.(c.id, pick, control.pageHref() || pick.href) }), [control, onPick, c.id]);
  // The last size the page was drawn at (measured while shown).
  const keepRef = useRef<HTMLDivElement | null>(null);
  const [keep, setKeep] = useState(KEEP_DEFAULT);
  useLayoutEffect(() => {
    const el = keepRef.current;
    if (!el || hidden) return undefined;
    const measure = () => { if (el.clientWidth > 40 && el.clientHeight > 40) setKeep({ w: el.clientWidth, h: el.clientHeight }); };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hidden]);
  const keepStyle: CSSProperties | undefined = hidden
    ? { position: 'absolute', left: 0, top: 0, width: keep.w, height: keep.h, visibility: 'hidden', pointerEvents: 'none' }
    : undefined;
  // The desktop width (plan-r2 D8, R3(e)): asked while shown in spotlight or review, FROZEN while
  // the frame is parked (a thumb, Others, floating): the hidden box keeps its last size, so the
  // page keeps its width and scale and never re-lays itself out.
  const desktopRef = useRef(false);
  if (!hidden) desktopRef.current = !!p.desktopViewport && p.large;
  const desktop = desktopRef.current;
  const frame = p.webLive && p.viewReady;
  const oneLine = frame && (p.plan.where === 'present' || p.plan.where === 'half' || p.plan.where === 'float');
  const { vault } = useVaultId();
  const onPageFit = useCallback((width: number) => setPageFit(pageFitKey(vault, c.ref), width), [vault, c.ref]);
  return (
    <div className={p.large ? 'super-card-large' : tile ? 'super-card-body' : 'super-card-body super-card-large'}
      data-inert={p.large ? undefined : 'true'} data-testid="super-web-card" data-web-state={p.parked ? 'parked' : tile ? 'tile' : p.large ? 'large' : 'float'}>
      {/* The page's own widget carries the title and its actions: one line, never two. A sheet (a
          phone) and a thumb keep the head they have. */}
      {!tile && !oneLine && p.plan.chrome !== 'panel' && <CardHead kind={c.kind} title={p.title} container={c} />}
      <div className="super-card-large-body super-web-body">
        <div ref={keepRef} className="super-web-keep" style={keepStyle}>
          <ZoomPane live={live} interactive={p.large} control={live ? control : undefined} device={device} onDevice={setDevice}>
            {frame
              ? <div className={`super-card-view super-card-view--web${oneLine ? ' super-web-one-line' : ''}`}><WebWidget elementId={`super-${c.id}`} payload={{ v: 1, kind: 'web', url: c.ref, title: oneLine ? p.title : c.title }} active size={widgetSize(p.plan)} onFrameAllowed={p.onFrameAllowed} control={live ? control : undefined} zoomBridge={!live} desktop={desktop} device={device} onPageFit={onPageFit} /></div>
              : null}
          </ZoomPane>
        </div>
        {/* Past the budget: its title and Load (never during the layout flight, when no view draws yet). */}
        {p.viewReady && !p.webLive && !tile && !p.parked && <WebPlaceholder title={c.title || c.ref} onLoad={() => p.onLoadWeb(c.id)} />}
        {tile && <div className="super-web-tile"><KindTile container={c} title={p.title} viewReady={p.viewReady} wide={size === 'medium'} /></div>}
      </div>
    </div>
  );
}

function CardHead({ kind, title, container, team }: { kind: Container['kind']; title: string; container?: Container; team?: TeamCard }) {
  // A member card: its member's face and name (owner 2026-11-15), never the glyph and slug.
  if (kind === 'team' && team) return <div className="super-card-head"><TeamHeadTitle member={team.job.member} /></div>;
  // The agenda's head is ONE row (owner 19 Nov): its ≡ (day menu), the title, and a tools slot
  // (search, list/board) that SuperAgenda fills; nothing else sits under it.
  if (kind === 'agenda') {
    return (
      <div className="super-card-head" data-agenda-head>
        <span className="super-card-glyph" data-agenda-slot="glyph" />
        <span className="super-card-title" title={title}>{title}</span>
        <span className="agenda-head-tools" data-agenda-slot="tools" />
      </div>
    );
  }
  return (
    <div className="super-card-head">
      <span className="super-card-glyph" aria-hidden>{KIND_GLYPH[kind]}</span>
      {container ? <ResolvedTitle container={container} fallback={title} /> : <span className="super-card-title" title={title}>{title}</span>}
    </div>
  );
}

/** The cards whose large view zooms in place: a picture, a web page or file (in WebCardBody's own
 *  pane), a live browser. */
export function zoomsInPlace(c: Container): boolean {
  return c.kind === 'image' || c.kind === 'web' || c.kind === 'browser';
}

/** A page served by a server (a site, a dev server): its frame cannot carry the zoom bridge. */
export function isLivePage(c: Container): boolean {
  return c.kind === 'web' && /^https?:\/\//i.test(c.ref);
}

/** A card's own view. A web card never comes here: it draws through {@link WebCardBody}.
 *  `thumb`: a picture drawn small takes a downscaled copy (DocumentReader's `thumb`): a floating
 *  card's, which never zooms in place. The large and presented views zoom: the original. */
function viewFor(p: BodyProps, thumb?: number): ReactNode {
  const c = p.container;
  // The agenda reads the pushed record only (no fetch, no layout of its own): it draws at once.
  if (c.kind === 'agenda') return p.agenda?.(p.plan.where === 'float' ? (p.plan.size ?? 'large') : 'full') ?? null;
  if (c.kind === 'member') return p.member?.(c.ref as MemberCardRef, 'full') ?? null;
  if (!p.viewReady) return null;
  const size = widgetSize(p.plan);
  switch (c.kind) {
    case 'insight':
      return <InsightCard container={c} size={size} elementId={`super-${c.id}`} />;
    case 'task':
    case 'knowledge': {
      // Large (side by side, presented, a sheet): the page itself, read the way a whiteboard's
      // page popup reads it, so a task shows its criteria and to-dos and a note its body
      // (owner 2026-10-20: the widget showed a title and two chips over an empty card).
      // A knowledge slug the server took may hold a dot (`archive/2.memory-2026-08`): no page ref,
      // but its file is still known.
      const path = targetPath({ kind: c.kind, ref: c.ref }) ?? (c.kind === 'knowledge' ? knowledgePath(c.ref) : null);
      if (path) {
        return (
          <div className="super-card-view super-card-view--page">
            {c.kind === 'task' && <TaskPageHead container={c} />}
            <AfterLayoutMotion>
              <DocumentReader key={path} path={path} onOpen={() => { /* read-only */ }} embedded vaultReads variant="page" />
            </AfterLayoutMotion>
          </div>
        );
      }
      return c.kind === 'task'
        ? <div className="super-card-view"><TaskWidget elementId={`super-${c.id}`} payload={{ v: 1, kind: 'task', ref: c.ref, title: c.title }} active={false} size={size} /></div>
        : <div className="super-card-view"><KnowledgeWidget elementId={`super-${c.id}`} payload={{ v: 1, kind: 'knowledge', ref: c.ref, title: c.title }} active={false} size={size} /></div>;
    }
    case 'image':
      return <div className="super-card-view"><DocumentReader path={c.ref} onOpen={() => { /* read-only: links stay closed */ }} embedded thumb={thumb} /></div>;
    case 'pdf':
    case 'video':
      // The chat's own viewers through the shared reader: a PDF in PdfViewer (embedded), a clip in
      // MediaEmbed (controls, never autoplay). Off the stage the card is not drawn, so a clip
      // stops with it; a floating card's body is inert, so it plays once shown side by side.
      return <div className={`super-card-view super-card-view--${c.kind}`}><DocumentReader path={c.ref} onOpen={() => { /* read-only: links stay closed */ }} embedded /></div>;
    case 'studio':
      // The Studio viewer itself (owner 9 Dec #4); beside the Super already, no side-by-side button.
      return (
        <StudioCard slug={c.ref} narrow={p.plan.rect.width < 560}
          onOpenStudio={() => p.onOpenPage('design', `asset:${c.ref}`)}
          onSideBySide={p.plan.where === 'float' ? () => p.onSideBySide(c.id) : undefined} />
      );
    case 'browser':
      return <div className="super-card-view super-card-view--browser"><BrowserCard sessionId={p.browserSessionId} live={!!p.browserLive} large who={p.browserWho} job={p.browserJob} /></div>;
    case 'team':
      return p.team ? <div className="super-card-view super-card-view--team"><TeamTile card={p.team} /></div> : null;
    case 'board':
    case 'whiteboard': {
      // In the page's panel a whiteboard is the real board (D16): the Whiteboard page's editor,
      // compact, saved to the same file, with its comments. A loose board outside whiteboards/
      // and the phone keep the read-only canvas, with no head of their own (C13).
      const panel = p.plan.chrome === 'panel';
      const slug = c.kind === 'whiteboard' ? c.ref : whiteboardSlugOf(c.ref);
      if (panel && slug && !p.remote && whiteboardPath(slug)) {
        // A design is its new and changed screens in Studio's viewer (plan tasarimi-dogru-ac C9).
        return (
          <div className="super-card-view super-card-view--board super-card-view--editor" data-testid="super-panel-board-editor">
            <BoardFaceView key={slug} slug={slug} design={c.design} canvas={() => (
              <Suspense fallback={null}>
                <WhiteboardEditor key={slug} slug={slug} compact
                  chatConv={p.chatConv || null}
                  onRemoved={(text) => p.onBoardRemoved?.(c.id, text)}
                  focus={c.focus}
                  onPlaced={c.focus ? undefined : fitBoard} />
              </Suspense>
            )} />
          </div>
        );
      }
      if (c.kind === 'board') return <div className="super-card-view super-card-view--board"><BoardContainer path={c.ref} bare={panel} /></div>;
      const path = whiteboardPath(c.ref);
      return path ? <div className="super-card-view super-card-view--board"><BoardEmbed path={path} bare={panel} design={c.design} focus={c.focus} onOpenBoard={() => (c.design ? p.onFullscreen(c.id, { kind: 'board', path, title: c.title ?? c.ref, design: c.design }) : p.onOpenPage('whiteboards', c.ref))} /></div> : null;
    }
    default:
      return null;
  }
}

/** The Whiteboard page's editor, loaded when a board first opens in the panel (it brings the
 *  canvas module, which sets Excalidraw's asset path on load). */
const WhiteboardEditor = lazy(() => import('../../whiteboard/WhiteboardEditor').then((m) => ({ default: m.WhiteboardEditor })));

/** The panel's board opens fitted to its tab (D16): once, when the editor has placed it. */
function fitBoard(api: WhiteboardCanvasApi | null): void {
  if (!api) return;
  try { api.excalidraw.scrollToContent(undefined, { fitToContent: true, animate: false }); } catch { /* an empty board has nothing to fit */ }
}

/** The longest a layout switch runs (the last staggered arrival, then its content fade). */
const LAYOUT_SETTLE_MS = LAYOUT.duration + (LAYOUT.maxStaggered - 1) * LAYOUT.stagger + LAYOUT.contentFade;

/**
 * A page body (a task's or a note's markdown) mounts once the layout switch that opened its card
 * has run (motion r9: a view never lays itself out under a flight). Until then the card shows its
 * head; one timer, never a poll.
 */
function AfterLayoutMotion({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), LAYOUT_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return ready ? <>{children}</> : null;
}

/** Past the iframe budget: the page's title and a Load button (which makes it the most
 *  recently focused, so another web card gives up its frame). Live even on a floating card. */
function WebPlaceholder({ title, onLoad }: { title: string; onLoad: () => void }) {
  const { t } = useI18n();
  return (
    <div className="super-web-placeholder">
      <span className="super-web-title">{title}</span>
      <button type="button" className="super-queue-btn super-web-load" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onLoad(); }}>
        {t('super.container.loadWeb')}
      </button>
    </div>
  );
}

/** A board by path: the read-only preview, and its own full screen. */
function BoardContainer({ path, bare = false }: { path: string; bare?: boolean }) {
  const [full, setFull] = useState(false);
  return (
    <>
      <BoardEmbed path={path} bare={bare} onOpenBoard={() => setFull(true)} />
      {full && <BoardFullscreen path={path} onClose={() => setFull(false)} />}
    </>
  );
}
