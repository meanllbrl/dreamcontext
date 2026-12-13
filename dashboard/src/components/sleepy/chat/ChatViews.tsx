import { OpenInMainApp, useEmbed } from '../../embed/embedMode';
import { Orb } from '../../core/Orb';
import { useCallback } from 'react';
import { useApi, useVaultId } from '../../../context/VaultContext';
import { useOwnerCardT } from '../../../context/I18nContext';
import { useHostCard, type CardHost } from '../../../lib/cardRecords';
import { isDesktop, openChecklistWindow } from '../../../lib/desktop';
import { writeEnvelope } from '../../../lib/checklistStore';
import type { ChatViewSpec, ChecklistViewSpec } from '../../../lib/chatViewSpec';
import type { ChatSession } from '../chatSession';
import { postToSession } from './postToSession';
import type { ChatSegment } from './chatActions';
import { SecretCard } from './SecretCard';
import { RunCard } from './RunCard';
import { McpCard } from './McpCard';
import { AgentThreadCard } from './AgentThreadCard';
import { AutomationApprovalCard } from './AutomationApprovalCard';
import { AppRequestCard } from './AppRequestCard';
import { LearnedCard } from './LearnedCard';
import { HtmlView, HtmlPending } from './HtmlView';
import { InsightView } from './InsightView';
import './ChatViews.css';

/**
 * ONE non-prose segment of an answer — the seam between what `parseChatActions` extracted
 * (see `ChatSegment` in `chatActions.ts`) and the actual rich objects.
 *
 * A SEGMENT, not a list, and that is the change of 2026-08-27. This used to be `ChatViews`:
 * a host that rendered every block of a message together, below the message's whole prose.
 * That shape could not put a card between two paragraphs, so the sentence written under a
 * card rendered above it and the card read as an attachment. `TranscriptItem` now walks the
 * segments itself and calls this once per block, in written order.
 *
 * Three kinds reach here: the agent's own HTML (`dream-html`, the surface's main expressive
 * channel since 2026-08-26), the typed `dream-view` payloads that survived the retirement of
 * `chart`/`page` (a tracked metric's canonical rendering, an OS window, a shelf row, a
 * privileged secret field, a live PTY), and a fence that hasn't closed yet — which now holds
 * its own slot instead of trailing the message as a pill.
 *
 * Nothing here throws: every block arrived pre-validated from `lib/chatViewSpec.ts` (views)
 * or capped by byte size (html).
 */
export function ChatBlockSegment({ segment, conversationId, session, report, placeKey }: {
  segment: Exclude<ChatSegment, { kind: 'prose' }>;
  /**
   * OPTIONAL because two of the three segment kinds have no use for it: `html` is a sandboxed
   * render and `pending` is a skeleton. Only a `view` needs a conversation — a checklist's
   * Submit has to land somewhere — and a host that has none does not reach this component with
   * one (`TranscriptItem` renders a notice in its place instead). So the absent case is
   * unreachable here rather than handled, and this stays a type-level statement of which
   * blocks cost the host anything.
   */
  conversationId?: string;
  /**
   * The live session, for the two cards that TALK BACK: a secret's receipt and a finished
   * command's exit code are posted into the conversation so the agent carries on by itself.
   * Absent on a read-only drill-in, where those cards render but their hand-back is a no-op
   * (there is no turn to continue).
   */
  session?: ChatSession;
  /**
   * A host with no chat session that can still continue the work — an agent's thread, where
   * a finished command's report becomes the human's reply and resumes the run. A `session`
   * wins when both are given. A host with EITHER draws views; a checklist alone also needs
   * the `conversationId` its Submit lands in.
   */
  report?: (text: string) => void;
  /** Where this block sits in the transcript (message id + segment index): the `mcp` card
   *  remembers its one report under it, never under the id the agent chose. */
  placeKey?: string;
}) {
  switch (segment.kind) {
    case 'html':
      return <HtmlView html={segment.html} />;
    case 'voice':
      // Voice replies are off in the app (owner 2026-12-13): a block that still arrives (an old
      // transcript, an agent that writes one anyway) reads as plain text, no player.
      return (
        <div className="chat-voice-plain" style={{ whiteSpace: 'pre-wrap' }}>
          {segment.title ? <strong>{segment.title}</strong> : null}
          {segment.title ? '\n' : null}
          {segment.text}
        </div>
      );
    case 'view': {
      const sink = session ? (text: string) => postToSession(session, text) : report;
      return conversationId || sink
        ? <ChatViewItem view={segment.view} conversationId={conversationId} report={sink} session={session} placeKey={placeKey} />
        : null;
    }
    // A `dream-html` gets the block-sized slot it is about to fill; a `dream-view` keeps the
    // pill, because what IT resolves into is a small card and a card-sized skeleton would
    // promise more than arrives. Proportion, not inconsistency.
    case 'pending':
      if (segment.fence === 'html') return <HtmlPending partial={segment.partial} />;
      return <PendingViewPill />;
    // A sectioned reply's section start draws its head in the transcript, never a block.
    case 'section':
      return null;
  }
}

/**
 * The degradation strip — a dropped widget, an unknown view type, a block over its byte
 * cap. Per the degradation contract these are ADDITIVE: the prose always survives, and a
 * block that vanished silently would be the one failure this surface must never have.
 * Rendered once per message, after every segment, because a notice is about the answer
 * rather than about a position in it.
 */
export function ChatViewNotices({ notices }: { notices: string[] }) {
  if (notices.length === 0) return null;
  return (
    <ul className="chat-view-notice">
      {notices.map((n, i) => <li key={i}>{n}</li>)}
    </ul>
  );
}

function ChatViewItem({ view, conversationId, report, session, placeKey }: {
  view: ChatViewSpec;
  conversationId?: string;
  report?: (text: string) => void;
  /** The live session: the `mcp` card reads its live MCP status and drives its sign-ins. */
  session?: ChatSession;
  placeKey?: string;
}) {
  const embed = useEmbed();
  // These cards act on the machine or a window an app's frame does not have.
  if (embed && (view.type === 'secret' || view.type === 'run' || view.type === 'mcp' || view.type === 'checklist')) {
    return <p className="chat-view-notice"><OpenInMainApp grant={embed} page="settings" /></p>;
  }
  switch (view.type) {
    case 'insight':
      return <InsightView spec={view} />;
    case 'checklist':
      return conversationId
        ? <ChecklistCard spec={view} conversationId={conversationId} />
        : <p className="chat-view-notice">A checklist was written here but not drawn: its Submit needs a chat conversation.</p>;
    // The two cards drawn IN the transcript that act on the machine rather than describe
    // it: one writes a file the agent never reads, the other runs a process the user types
    // into. Both hand a short report back to the host when they are done.
    // In a chat they are the server's records (plan H1, I1): named by the session, run and
    // reported by the server. An agent thread's card (no session) keeps its own report path.
    case 'secret':
      return <SecretCard spec={view} report={report} sessionId={session?.claudeId || undefined} />;
    case 'run':
      return <RunCard spec={view} report={report} sessionId={session?.claudeId || undefined} />;
    // The chat's own live MCP status, a row per server the agent needs (task mcp-management).
    // It reports once, when all are connected or the owner continues without them.
    case 'mcp':
      return <McpCard spec={view} session={session} conversationId={conversationId} report={report} placeKey={placeKey} />;
    // DERIVED FROM DISK, like `insight` above: the agent names its own channel and the app
    // draws the thread, so a retyped exchange cannot fork the file the Agents page reads.
    // It takes no `session` — a reply here goes to the AGENT's session over HTTP, not back
    // into this conversation's turn, which is what the two cards above use theirs for.
    case 'agent-thread':
      return <AgentThreadCard spec={view} />;
    // DERIVED too: the owner's yes or no on an automation the agent may not approve itself. It
    // takes the session to name its chat (a Super Agent hears the decision as an event) and the
    // report, so any other chat's agent reads the decision as the next message.
    case 'automation':
      return <AutomationApprovalCard spec={view} session={session} report={report} />;
    // DERIVED: Onayla/Reddet on an app action an agent asked for, the notch's own decide route,
    // drawn in the chat that asked (app-kurulum-claude ek-4). A no is reported into this chat.
    case 'app-request':
      return <AppRequestCard spec={view} report={report} />;
    // DERIVED: the receipt of a rule `dreamcontext learn` stored, his words and his Undo, read
    // from the rules store by id (learning loop C9). His tap is reported into this conversation.
    case 'learned':
      return <LearnedCard spec={view} session={session} report={report} />;
    // Hoisted OUT of the transcript: a pin lives on the shelf docked to the composer, which is
    // the whole point of it — drawn here as well, it would scroll away exactly like the inline
    // card it exists to replace. `PinShelf` collects them. Their `notices` still render above,
    // so a degraded block stays visible either way.
    case 'pin':
      return null;
    // Applied by the SERVER off the stream (src/server/checkout-directive.ts) and answered
    // with a banner. Drawn here it would be a card restating a chip the user is already
    // looking at, one line below the sentence that explains it.
    case 'checkout':
      return null;
    // Applied to the TAB by AgentSurface (`armAgentTitle`); the tab strip is where it shows.
    case 'title':
      return null;
    // The `voice` switch does nothing in the app any more: it draws nothing.
    case 'voice':
      return null;
  }
}

/** A still-open `dream-view` fence — its JSON payload has nothing legible to show
 *  mid-stream, so this stands in for it rather than showing nothing. (A `dream-html` gets
 *  `HtmlPending` instead, which can read the titles already written into its markup.) Same
 *  orb-and-pill shape as `WorkingIndicator`'s `.chat-working` (`overlays.css`), duplicated
 *  locally so this file has no cross-file class dependency. */
function PendingViewPill() {
  return (
    <div className="chat-view-pending" role="status" aria-live="polite">
      <Orb className="chat-view-pending-orb" />
      <span>Building a view…</span>
    </div>
  );
}

/**
 * The `type:'checklist'` card — title, item count, and the "Open pinned checklist ⇱"
 * button that hands the spec to the pinned OS window (plan §1.9-§1.10).
 *
 * `writeEnvelope` is the single authority for `conversationId` (§1.10): the checklist
 * window's URL carries only `checklist`+`vault`, and reads `conversationId` back out of
 * the envelope this writes. The vault comes from THIS subtree's `useVault()` (never a module
 * global — several projects are live in one window) and is `string | null`: off-desktop, or
 * with no vault pinned (shouldn't happen for a mounted Chat view, but never assumed), the
 * button is disabled rather than falling back to an invented vault, which would risk
 * writing into the wrong project's checklist (the exact defect this design fixed).
 */
export function ChecklistCard({ spec, conversationId, host }: {
  spec: ChecklistViewSpec;
  conversationId?: string;
  /** An owner item's record (the Super-chat slot, K7): its submit is routed by record. */
  host?: CardHost;
}) {
  const desktop = isDesktop();
  const t = useOwnerCardT();
  const api = useApi();
  const fetchJson = useCallback((path: string) => api.get<unknown>(path), [api]);
  const { vault: activeVault } = useVaultId();
  const vault = desktop ? activeVault : null;
  const itemCount = spec.items.length;
  const chatHost: CardHost | undefined = host ?? (conversationId ? { session: conversationId } : undefined);
  const { record, sessionId } = useHostCard(chatHost, spec, fetchJson);
  const posting = sessionId ?? conversationId ?? '';

  // Every Open (a first open, a reopen, a focus of the open window) mints a fresh single-use nonce
  // bound to this card's record (K4); the window's submit is relayed only with it. A checklist
  // opened again on a closed record submits again, as at the base (K1).
  const handleOpen = () => {
    if (!vault) return;
    writeEnvelope({ spec, vault, conversationId: posting, createdAt: Date.now() });
    void openChecklistWindow(spec.id, vault, { postingSession: posting, ...(record ? { cardRef: record.cardRef } : {}), spec });
  };

  const note = !desktop
    ? t('ownerCard.checklist.needsDesktop')
    : !vault
      ? t('ownerCard.checklist.noProject')
      : null;

  return (
    <div className="chat-viewcard chat-checklistcard" data-view-kind="checklist" data-view-id={spec.id}>
      <div className="chat-checklistcard-head">
        <span className="chat-checklistcard-glyph" aria-hidden>☑</span>
        <div className="chat-checklistcard-titlewrap">
          <span className="chat-checklistcard-title">{spec.title}</span>
          <span className="chat-checklistcard-count">{itemCount === 1 ? t('ownerCard.checklist.item') : t('ownerCard.checklist.items').replace('{n}', String(itemCount))}</span>
        </div>
      </div>
      <button
        type="button"
        className="chat-checklistcard-open"
        onClick={handleOpen}
        disabled={!vault}
      >
        {t('ownerCard.checklist.open')} <span aria-hidden>⇱</span>
      </button>
      {note && <p className="chat-checklistcard-note">{note}</p>}
    </div>
  );
}
