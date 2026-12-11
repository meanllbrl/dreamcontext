import { useEmbed } from '../../embed/embedMode';
import { fileSessionParam } from '../../../lib/chatAppBinding';
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { agentFileUrl, peerLogoUrl } from '../../../api/client';
import { useApi, useVaultId } from '../../../context/VaultContext';
import { MarkdownPreview } from '../../core/MarkdownPreview';
import { ItemView } from './TranscriptItem';
import {
  inlineMediaKind, joinChildPath, formatEntrySize, dirTruncationNote,
  isHeadlessAgentShell, runReportText,
  type Reference, type SubAgentRun,
} from './chatEntities';
import { peerForAgent, type PeerMention } from '../../../lib/agentComposer';
import { FileUnavailable } from './FileUnavailable';
import { MediaEmbed } from './MediaEmbed';
import { FileActions } from './FileActions';
import { DocumentReader } from '../../appLink/DocumentReader';
import { useInAppChat } from './appChatContext';
import { agentFileKind } from '../../../lib/agentFileKind';
import { isValidAppLinkPath } from '../../../lib/appLink';
import { AgentAvatar, QuestBadge, VerdictChip } from './atoms';
import { stepStretches } from './toolAction';
import { runCarries, runIdentity, runVerdict } from './questModel';
import { AGENT_ROLES } from '../../../lib/agentRoles';
import { freshExplainer } from '../../../lib/quest';
import { foldHistory, runHistoryPath, withSince, type HistoryWire } from './teammates';
import { pollMs } from '../../../lib/windowActivity';
import type { ChatItem } from '../chatSession';

/**
 * Right slide-over panel + scrim, states 3 and 9's drill-in. Two modes sharing one
 * shell: `file` (project file / dreamcontext entity preview, `GET /api/agent/file`)
 * and `subagent` (a sub-agent's REAL sidechain transcript, `GET /api/agent/chat-
 * history?claudeId=&subagent=` — plan rev.3's blocking-finding fix: the engine
 * DOES have a transcript channel for this, no static-only drill-in). Sub-agent mode
 * renders read-only via the SAME `TranscriptItem`/`ToolCard` components the main
 * transcript uses (readOnly=true, no composer) and degrades to the static run
 * summary (prompt + result/summary + usage) when the sidechain hasn't flushed yet.
 */

export interface SlideOverFileProps {
  mode: 'file';
  path: string;
  reference: Reference;
  onClose: () => void;
  onNavApp: (page: 'tasks' | 'knowledge' | 'core' | 'whiteboards', id: string) => void;
  /** Open another path from inside this panel — a row of a folder's listing. Routed through
   *  the pane's own `handleOpenFile`, so a subfolder re-enters here and a file/image/board
   *  lands wherever that path would have landed from the transcript. */
  onOpenPath?: (path: string) => void;
}
export interface SlideOverSubAgentProps {
  mode: 'subagent';
  run: SubAgentRun;
  conversationId: string;
  /** Connected peers — a `peer-<vault>` envoy drill-in wears that vault's logo and name in
   *  its header instead of the raw generated agent slug. */
  peers?: PeerMention[];
  /** A teammate that is ALSO a tracked background process keeps its output panel (and its
   *  Stop) one click away from this header. */
  onShowOutput?: (run: SubAgentRun) => void;
  onClose: () => void;
  onNavApp: (page: 'tasks' | 'knowledge' | 'core' | 'whiteboards', id: string) => void;
}
export interface SlideOverShellProps {
  mode: 'shell';
  run: SubAgentRun;
  conversationId: string;
  onStop: (run: SubAgentRun) => void;
  onClose: () => void;
  onNavApp: (page: 'tasks' | 'knowledge' | 'core' | 'whiteboards', id: string) => void;
}
export type SlideOverProps =
  | SlideOverFileProps | SlideOverSubAgentProps | SlideOverShellProps;

// ─── File mode ──────────────────────────────────────────────────────────────────────

/**
 * What `GET /api/agent/file` actually answers with. The `dir` arm is not an edge case: the
 * route has always answered a folder with its listing ("a folder named in the transcript is
 * something to look inside"), and this panel used to model only the text arms — so a folder
 * reached `NumberedText` with `content: undefined`, threw during render, and took the whole
 * chat view down with it (issue #236 — reported as a WebContent crash; it was an uncaught
 * render throw, which looks identical from the host side).
 */
interface DirEntry { name: string; kind: 'dir' | 'file'; size: number | null }
type FileContent =
  | { path: string; type: 'text' | 'markdown'; content: string }
  | { path: string; type: 'dir'; entries: DirEntry[]; truncated?: boolean; total?: number };

function NumberedText({ content }: { content: string }) {
  // Defensive on purpose: this component renders whatever a network payload said it was, and
  // a render throw here is not a broken preview, it is a blank conversation.
  if (typeof content !== 'string') return <p className="chat-slideover-status">Nothing to show.</p>;
  const lines = content.split('\n');
  return (
    <div className="chat-slideover-numbered">
      {lines.map((line, i) => (
        <div className="chat-slideover-line" key={i}>
          <span className="chat-slideover-lineno">{i + 1}</span>
          <span className="chat-slideover-linetext">{line || ' '}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * The file itself, playing or drawn, at the panel's full width. Bytes come from the raw
 * endpoint (range-streamed), so a clip seeks and a 40MB capture is never buffered whole.
 *
 * `onError` is the only honest failure story a media element gives us — no status code, no
 * reason — so the failure is handed to `FileUnavailable`, which ASKS the endpoint why and,
 * for the common case (a file outside the project root), offers the consent right here. It
 * used to point at the transcript's own inline card instead — but that card only exists when
 * the answer referenced the file inline, and a path opened from a tool row has none, which
 * left the panel telling the user to click something that was not on the screen.
 */
function MediaPreview({ path, kind }: { path: string; kind: 'image' | 'video' | 'audio' }) {
  const { vault } = useVaultId();
  const [failed, setFailed] = useState(false);
  // Consent changes the SERVER's answer, so a granted file has to be re-requested; the new
  // URL is also what makes the browser fetch rather than re-serve the failed response.
  const [reload, setReload] = useState(0);
  const base = agentFileUrl(vault, path, { raw: true });
  const src = reload ? `${base}&reload=${reload}` : base;
  const retry = () => { setFailed(false); setReload((n) => n + 1); };
  if (failed) {
    return <FileUnavailable src={src} kind={kind} onGranted={retry} />;
  }
  if (kind === 'video' || kind === 'audio') {
    return <MediaEmbed kind={kind} className="chat-slideover-media" src={src} onError={() => setFailed(true)} />;
  }
  return <img className="chat-slideover-media" src={src} alt={path} onError={() => setFailed(true)} />;
}

/**
 * A folder, looked inside. Rows are the server's own order (folders first, then files by
 * name) and each one opens: a subfolder re-enters this panel on its listing, a file opens
 * exactly as a path chip in the transcript would. That is the whole point of clicking a
 * folder chip — the alternative was a dead end, and briefly a blank conversation.
 */
function DirListing({
  path, entries, truncated, total, onOpenPath,
}: {
  path: string;
  entries: DirEntry[];
  truncated?: boolean;
  total?: number;
  onOpenPath?: (path: string) => void;
}) {
  const rows = Array.isArray(entries) ? entries : [];
  const note = dirTruncationNote(rows.length, total, truncated);
  if (!rows.length) return <p className="chat-slideover-status">This folder is empty.</p>;
  return (
    <div className="chat-slideover-dir">
      {rows.map((e) => (
        <button
          type="button"
          key={e.name}
          className="chat-slideover-direntry"
          data-kind={e.kind}
          onClick={() => onOpenPath?.(joinChildPath(path, e.name))}
          title={joinChildPath(path, e.name)}
        >
          <span className="chat-slideover-dirglyph" aria-hidden>{e.kind === 'dir' ? '📁' : '📄'}</span>
          <span className="chat-slideover-dirname">{e.name}</span>
          <span className="chat-slideover-dirsize">{e.kind === 'dir' ? '' : formatEntrySize(e.size)}</span>
        </button>
      ))}
      {note && <p className="chat-slideover-status">{note}</p>}
    </div>
  );
}

function FileSlideOver({ path, reference, onClose, onNavApp, onOpenPath }: SlideOverFileProps) {
  // A board has no page in an app's frame, and no link to the main app.
  const embedded = !!useEmbed();
  const api = useApi();
  const [state, setState] = useState<{ loading: boolean; data: FileContent | null; error: string | null }>(
    { loading: true, data: null, error: null },
  );
  // A clip PLAYS here and a picture is SHOWN here. Asking the text endpoint for a 44-second
  // video answered "File exceeds the preview size cap" — technically true of the JSON text
  // preview, useless as an answer to "open the reel" (owner report 07-25). Media never goes
  // through that branch: it streams from the raw endpoint, with byte ranges, so it seeks.
  const mediaKind = inlineMediaKind(path);
  // A web page is SHOWN, by the reader the web card uses (same sandbox, same file route), with
  // its source one click away (owner, 2026-12-11). An app chat draws no supplied HTML, so there
  // it stays the source it always was.
  const inAppChat = useInAppChat();
  const absolute = path.startsWith('/') && !path.split('/').includes('..');
  const isPage = !inAppChat && agentFileKind(path) === 'html' && (absolute || isValidAppLinkPath(path));
  // Which path's source was asked for: the panel is reused when another file is opened in it.
  const [sourceOf, setSourceOf] = useState<string | null>(null);
  const showPage = isPage && sourceOf !== path;

  useEffect(() => {
    // The page reader does its own read: fetching here too would pull an 8 MB page twice.
    if (mediaKind || showPage) return;
    let cancelled = false;
    setState({ loading: true, data: null, error: null });
    api.get<FileContent>(`/agent/file?path=${encodeURIComponent(path)}${fileSessionParam()}`)
      .then((data) => { if (!cancelled) setState({ loading: false, data, error: null }); })
      .catch((err: Error) => { if (!cancelled) setState({ loading: false, data: null, error: err.message || 'Failed to load file.' }); });
    return () => { cancelled = true; };
  }, [api, path, mediaKind, showPage]);

  return (
    <>
      <div className="chat-slideover-head">
        <div className="chat-slideover-head-text">
          <span className="chat-slideover-name">{reference.label}</span>
          <span className="chat-slideover-path">{path}</span>
        </div>
        <button type="button" className="chat-slideover-close" onClick={onClose} aria-label="Close">✕</button>
      </div>
      {/* Every file, not just a folder. The panel used to offer the OS only for a DIRECTORY,
          which left the common case — a file whose preview isn't enough, or that this window
          can't render at all — with the path in the header and no way to reach it. `FileActions`
          carries both doors (open in the default app / show me where it is) plus Copy path, and
          says so when the OS refuses instead of swallowing it (owner report 07-28). */}
      <FileActions
        path={path}
        className="chat-slideover-actions"
        extra={(
          <>
            {isPage && (
              <button type="button" className="chat-btn" onClick={() => setSourceOf(showPage ? path : null)}>
                <span aria-hidden>{showPage ? '</>' : '◱'}</span> {showPage ? 'View source' : 'View page'}
              </button>
            )}
            {reference.appNav && (!embedded || reference.appNav.page !== 'whiteboards') && (
              <button
                type="button"
                className="chat-btn"
                onClick={() => { onNavApp(reference.appNav!.page, reference.appNav!.id); onClose(); }}
              >Open in app <span aria-hidden>↗</span></button>
            )}
          </>
        )}
      />
      <div className="chat-slideover-body" data-media={mediaKind ?? undefined} data-page={isPage ? (showPage ? 'page' : 'source') : undefined}>
        {showPage ? (
          <DocumentReader
            key={path}
            path={path}
            onOpen={(next) => onOpenPath?.(next)}
            embedded
            hostFileActions
            allowAbsolute={absolute}
            fill
          />
        ) : mediaKind ? (
          <MediaPreview path={path} kind={mediaKind} />
        ) : (
          <>
            {state.loading && <p className="chat-slideover-status">Loading…</p>}
            {state.error && <p className="chat-slideover-status error">Couldn't load this file — {state.error}</p>}
            {state.data?.type === 'dir' && (
              <DirListing
                path={path}
                entries={state.data.entries}
                truncated={state.data.truncated}
                total={state.data.total}
                onOpenPath={onOpenPath}
              />
            )}
            {state.data?.type === 'markdown' && <MarkdownPreview content={state.data.content} />}
            {state.data?.type === 'text' && <NumberedText content={state.data.content} />}
          </>
        )}
      </div>
    </>
  );
}

// ─── Jump to latest (shared by the drill-in panels and the peer session panel) ──────

/**
 * Tracks whether a scrolling body has been left ABOVE its bottom edge, and hands back a
 * one-click way down. The panels open a transcript at its top (reading order), but what
 * the user is usually waiting on is at the END — so the way down must be atomic, not a
 * scroll gesture through twenty minutes of tool calls.
 *
 * `watch` re-measures when content lands or grows: a body that was "at the bottom" stops
 * being at the bottom the moment a streaming run appends below it, and only the content
 * arrays know when that happened.
 */
export function useJumpToLatest(
  ref: RefObject<HTMLDivElement | null>,
  watch: ReadonlyArray<unknown>,
): { away: boolean; jump: () => void } {
  const [away, setAway] = useState(false);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 160);
  }, [ref]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    return () => el.removeEventListener('scroll', measure);
    // `watch` spread: the caller names what makes the body grow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, measure, ...watch]);

  const jump = useCallback(() => {
    const el = ref.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [ref]);

  return { away, jump };
}

/**
 * The pill itself — the transcript's own "↓ Latest" affordance, inside a panel. Rendered as
 * the LAST child of the scrolling body and stuck to its visible bottom edge: sticky needs no
 * knowledge of what sits under the panel (the peer panel has a whole composer there), where
 * an absolutely-anchored pill would need a per-panel offset.
 */
export function JumpToLatest({ away, jump }: { away: boolean; jump: () => void }) {
  if (!away) return null;
  return (
    <button type="button" className="chat-slideover-jump" onClick={jump}>
      <span aria-hidden>↓</span> Latest
    </button>
  );
}

// ─── Sub-agent mode ─────────────────────────────────────────────────────────────────

interface DrillInHistoryEntry {
  kind: 'user' | 'text' | 'thinking' | 'tool';
  uuid?: string;
  text?: string;
  toolUseId?: string;
  name?: string;
  input?: unknown;
  status?: 'done' | 'error';
  result?: unknown;
}

function toChatItem(h: DrillInHistoryEntry, i: number): ChatItem | null {
  const id = `sub-${i}`;
  if (h.kind === 'user' && typeof h.text === 'string') {
    return { kind: 'user', id, text: h.text, ts: 0, uuid: h.uuid };
  }
  if (h.kind === 'text' && typeof h.text === 'string') {
    return { kind: 'text', id, index: -1, text: h.text, done: true, ts: 0 };
  }
  if (h.kind === 'thinking' && typeof h.text === 'string') {
    return { kind: 'thinking', id, index: -1, text: h.text, done: true, ts: 0 };
  }
  if (h.kind === 'tool' && typeof h.toolUseId === 'string') {
    return {
      kind: 'tool', id, toolUseId: h.toolUseId, name: h.name ?? '', input: h.input,
      status: h.status === 'error' ? 'error' : 'done', startedAt: 0, endedAt: 0, result: h.result,
    };
  }
  return null;
}

function usageLine(usage: SubAgentRun['usage']): string | null {
  if (!usage) return null;
  const parts: string[] = [];
  if (usage.totalTokens != null) parts.push(`${usage.totalTokens} tokens`);
  if (usage.toolUses != null) parts.push(`${usage.toolUses} tool uses`);
  if (usage.durationMs != null) parts.push(`${(usage.durationMs / 1000).toFixed(1)}s`);
  return parts.length ? parts.join(' · ') : null;
}

/** Draws nothing in the drill-in (an empty thinking or text block): it neither joins a stretch nor breaks one. */
function isEmptyItem(item: ChatItem): boolean {
  return (item.kind === 'thinking' || item.kind === 'text') && !item.text.trim();
}

/** Renders as a step line: a tool row, or a thinking line with something in it. */
function isStepItem(item: ChatItem): boolean {
  return item.kind === 'tool' || (item.kind === 'thinking' && !!item.text.trim());
}

/** How often an open teammate's transcript is re-read while it works. A teammate reports no
 *  frames to this pane: its transcript on disk is the only live channel it has. */
const TEAMMATE_POLL_MS = 4000;

function SubAgentSlideOver({ run, conversationId, peers = [], onShowOutput, onClose }: SlideOverSubAgentProps) {
  const api = useApi();
  const { vault } = useVaultId();
  const [state, setState] = useState<{ loading: boolean; items: ChatItem[] }>({ loading: true, items: [] });
  const path = runHistoryPath(run, conversationId);
  const following = !!run.session && run.status === 'running';

  useEffect(() => {
    let cancelled = false;
    setState({ loading: true, items: [] });
    // The rev of what is shown, dropped with it: a re-read that names it gets `unchanged` and
    // nothing is redrawn (plan canli-veri-katmani C12).
    let held: { rev: string | null; items: DrillInHistoryEntry[] } | null = null;
    const load = () => api.get<HistoryWire<DrillInHistoryEntry>>(withSince(path, held?.rev ?? null))
      .then((r) => {
        if (cancelled) return;
        const next = foldHistory(held, r);
        if (next === held) { setState((prev) => (prev.loading ? { loading: false, items: prev.items } : prev)); return; }
        held = next;
        const items = next.items.map(toChatItem).filter((x): x is ChatItem => !!x);
        setState({ loading: false, items });
      })
      .catch(() => { if (!cancelled) setState((prev) => ({ loading: false, items: prev.items })); });
    void load();
    // A working teammate is followed: its transcript grows on disk, and a re-read keeps what
    // is already shown (no "Loading" flash) until the new list lands. The cadence follows the
    // window (pollMs), read again for every wait.
    let timer: number | null = null;
    const next = () => { timer = window.setTimeout(() => { void load().finally(() => { if (!cancelled) next(); }); }, pollMs(TEAMMATE_POLL_MS)); };
    if (following) next();
    return () => { cancelled = true; if (timer != null) window.clearTimeout(timer); };
    // Refetch when the run's lifecycle advances (e.g. task-updated/task-notification
    // landed after the drill-in was already open) or a different run is opened.
  }, [api, path, following, run.status, run.endedAt]);

  const usage = usageLine(run.usage);
  const report = runReportText(run);
  // The drill-in wears the PEER's identity when the run is an envoy: the vault's logo as the
  // character's face and its name on the badge, instead of the generated `peer-<slug>`.
  const peer = peerForAgent(run.subagentType, peers);
  const logoSrc = peer?.logo ? peerLogoUrl(vault, peer.vault) : null;
  // The header is the same CHARACTER the party row showed: face and emblem, its role, what it
  // carried in, its verdict. `subagent_type` stays, as plain text, for whoever came here for it.
  const { role, stage } = runIdentity(run);
  const verdict = runVerdict(run);
  const carries = runCarries(run);

  // The sidechain is this teammate's own team log: its steps group into stretches exactly as
  // the main transcript's do, with the teammate as the actor. Nothing here is still running
  // (the history is what reached the disk), so no stretch lead ever animates.
  const stretches = useMemo(() => stepStretches(state.items.map((item) => ({
    key: item.id,
    step: isStepItem(item),
    invisible: isEmptyItem(item),
    actor: role,
    running: item.kind === 'tool' && item.status === 'running',
  }))), [state.items, role]);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const { away, jump } = useJumpToLatest(bodyRef, [state.items.length, state.loading]);

  return (
    <>
      <div className="chat-slideover-head" data-role={role}>
        <AgentAvatar
          name={run.subagentType ?? run.name}
          size={32}
          role={role}
          running={run.status === 'running'}
          src={logoSrc}
        />
        <div className="chat-slideover-head-text">
          <button type="button" className="chat-slideover-breadcrumb" onClick={onClose}>
            <span aria-hidden>←</span> Main chat <span aria-hidden>▸</span> {run.name}
          </button>
          <span className="chat-slideover-subagent-meta">
            <span className="chat-slideover-subagent-role">{AGENT_ROLES[role].label}</span>
            {peer
              ? <span className="chat-slideover-subagent-badge" data-peer="1"><span aria-hidden>◈</span> {peer.vault}</span>
              : run.subagentType && <span className="chat-slideover-subagent-type">{run.subagentType}</span>}
            {carries && <QuestBadge carries={carries} title={freshExplainer(stage) ?? undefined} />}
            {verdict && run.status !== 'running' && <VerdictChip verdict={verdict} />}
            <span className="chat-slideover-subagent-status" data-status={run.status}>{run.status}</span>
            {onShowOutput && run.taskType === 'local_bash' && (
              <button type="button" className="chat-slideover-subagent-output" onClick={() => onShowOutput(run)}>
                Output →
              </button>
            )}
          </span>
        </div>
        <button type="button" className="chat-slideover-close" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <div className="chat-slideover-body" ref={bodyRef}>
        {state.loading && <p className="chat-slideover-status">Loading transcript…</p>}
        {!state.loading && state.items.length > 0 && (
          <div className="chat-slideover-transcript">
            {state.items.map((item) => {
              const s = stretches.get(item.id);
              return (
                <ItemView
                  key={item.id}
                  item={item}
                  onOpenFile={() => {}}
                  readOnly
                  actor={role}
                  stretch={s?.stretch}
                  stretchRunning={s?.running}
                />
              );
            })}
          </div>
        )}
        {!state.loading && state.items.length === 0 && (
          <div className="chat-slideover-fallback">
            <p className="chat-slideover-status">
              {run.session
                ? "This teammate hasn't written anything yet. Showing what's known so far."
                : "This teammate's transcript hasn't reached the disk yet. Showing what's known so far."}
            </p>
            {run.prompt && (
              <div className="chat-toolcard-section">
                <span className="chat-toolcard-label">Prompt</span>
                <pre>{run.prompt}</pre>
              </div>
            )}
            {run.summary && (
              <div className="chat-toolcard-section">
                <span className="chat-toolcard-label">Summary</span>
                <pre>{run.summary}</pre>
              </div>
            )}
            {/* The run's own closing words, as PROSE. This section used to be a
                `JSON.stringify` of the result — so on the one path where the transcript
                hadn't flushed and this view was all there was, the agent's report was
                presented as a JSON blob (owner report 09-02). `runReportText` accepts only
                the shapes that really are prose, so a genuinely STRUCTURED result still
                falls through to the dump below rather than being mislabelled a report. */}
            {report && (
              <div className="chat-toolcard-section">
                <span className="chat-toolcard-label">Report</span>
                <div className="chat-subreport-prose"><MarkdownPreview content={report} /></div>
              </div>
            )}
            {!report && run.resultContent !== undefined && (
              <div className="chat-toolcard-section">
                <span className="chat-toolcard-label">Result</span>
                <pre>{(() => { try { return JSON.stringify(run.resultContent, null, 2); } catch { return String(run.resultContent); } })()}</pre>
              </div>
            )}
            {usage && <p className="chat-slideover-usage">{usage}</p>}
          </div>
        )}
        <JumpToLatest away={away} jump={jump} />
      </div>
    </>
  );
}

// ─── Background-shell mode ──────────────────────────────────────────────────────────
//
// The live output of a `run_in_background` Bash, read straight off the CLI's own task-output
// file via `GET /api/agent/bg-output` (server-derived path). This is the whole point of the
// route: reading a background shell costs ZERO model tokens and works while the session is
// mid-turn, where asking the agent to run `TaskOutput` would cost a turn and have to wait.

/** Poll cadence while the shell is still running. Slow enough to be free (a tail-read of a
 *  local file), fast enough that `npm test` scrolling by feels live. */
const SHELL_POLL_MS = 1200;

function ShellSlideOver({ run, conversationId, onStop, onClose }: SlideOverShellProps) {
  const api = useApi();
  const [state, setState] = useState<{
    loading: boolean; content: string; truncated: boolean; exists: boolean; error: string | null;
  }>({ loading: true, content: '', truncated: false, exists: true, error: null });

  const isRunning = run.status === 'running';
  // Same panel, same route, different WORD: a headless `claude` run is a shell only in how it
  // was launched, and the user reached this panel from the agent card. Calling it a shell here
  // would contradict the row that opened it.
  const headless = isHeadlessAgentShell(run);
  const noun = headless ? 'run' : 'shell';

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const { away, jump } = useJumpToLatest(bodyRef, [state.content.length, state.loading]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = () => {
      api.get<{ content: string; truncated: boolean; exists: boolean }>(
        `/agent/bg-output?claudeId=${encodeURIComponent(conversationId)}&taskId=${encodeURIComponent(run.taskId)}`,
      )
        .then((r) => {
          if (cancelled) return;
          setState({
            loading: false,
            content: typeof r?.content === 'string' ? r.content : '',
            truncated: !!r?.truncated,
            exists: r?.exists !== false,
            error: null,
          });
        })
        .catch((err: Error) => {
          if (!cancelled) {
            setState((s) => ({ ...s, loading: false, error: err.message || 'Failed to read output.' }));
          }
        })
        // Chain the next tick from the SETTLED request rather than an interval, so a slow read
        // can never stack overlapping polls. Keep polling for one extra beat after the run
        // ends is unnecessary — `run.status` is in the dep list, so the effect re-runs and
        // fetches the final tail exactly once when the status flips.
        .finally(() => {
          if (!cancelled && isRunning) timer = setTimeout(poll, SHELL_POLL_MS);
        });
    };
    poll();

    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [api, conversationId, run.taskId, isRunning, run.status]);

  return (
    <>
      <div className="chat-slideover-head">
        <div className="chat-slideover-head-text">
          <button type="button" className="chat-slideover-breadcrumb" onClick={onClose}>
            <span aria-hidden>←</span> Main chat <span aria-hidden>▸</span> {run.name}
          </button>
          <span className="chat-slideover-subagent-meta">
            <span className="chat-slideover-subagent-badge">{headless ? 'headless agent' : 'background shell'}</span>
            <span className="chat-slideover-subagent-status" data-status={run.status}>{run.status}</span>
          </span>
        </div>
        <button type="button" className="chat-slideover-close" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <div className="chat-slideover-actions">
        {isRunning && (
          <button type="button" className="chat-btn danger" onClick={() => onStop(run)}>
            <span aria-hidden>■</span> Stop {noun}
          </button>
        )}
        <button
          type="button"
          className="chat-btn"
          onClick={() => { void navigator.clipboard?.writeText(state.content).catch(() => {}); }}
          disabled={!state.content}
        ><span aria-hidden>⧉</span> Copy output</button>
      </div>
      <div className="chat-slideover-body" ref={bodyRef}>
        {run.summary && <p className="chat-slideover-status">{run.summary}</p>}
        {state.truncated && (
          <p className="chat-slideover-status">Showing the tail of a large output — earlier lines are on disk.</p>
        )}
        {state.error && <p className="chat-slideover-status error">Couldn't read the output — {state.error}</p>}
        {state.loading && <p className="chat-slideover-status">Reading output…</p>}
        {!state.loading && !state.error && !state.content && (
          <p className="chat-slideover-status">
            {state.exists
              ? 'No output yet.'
              : isRunning
                ? `This ${noun} has not written anything yet.`
                : `This ${noun} produced no output.`}
          </p>
        )}
        {state.content && <pre className="chat-slideover-shellout">{state.content}</pre>}
        <JumpToLatest away={away} jump={jump} />
      </div>
    </>
  );
}

// ─── Shell ──────────────────────────────────────────────────────────────────────────

/**
 * A failure INSIDE the panel stays inside the panel.
 *
 * The class-lesson from issue #236: a preview render threw on a payload shape it didn't model
 * and, with no boundary between it and the conversation, React unmounted the tree — the whole
 * chat view went blank and looked to the reporter (reasonably) like a renderer crash. The
 * panel is a peripheral surface over a live conversation that may hold the only copy of an
 * hour's work; it may fail, but it may not take that with it. Closing is always offered,
 * because a stuck scrim over the transcript is its own dead end.
 */
class PanelBoundary extends Component<{ onClose: () => void; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) { return { error }; }

  render() {
    if (this.state.error) {
      return (
        <>
          <div className="chat-slideover-head">
            <div className="chat-slideover-head-text">
              <span className="chat-slideover-name">Couldn't show this</span>
              <span className="chat-slideover-path">{this.state.error.message}</span>
            </div>
            <button type="button" className="chat-slideover-close" onClick={this.props.onClose} aria-label="Close">✕</button>
          </div>
          <div className="chat-slideover-body">
            <p className="chat-slideover-status error">
              The panel failed to render this. Your conversation is untouched — close this and carry on.
            </p>
          </div>
        </>
      );
    }
    return this.props.children;
  }
}

export function SlideOver(props: SlideOverProps) {
  return (
    <div className="chat-slideover-scrim" onClick={props.onClose}>
      <div className="chat-slideover-panel" onClick={(e) => e.stopPropagation()}>
        <PanelBoundary onClose={props.onClose}>
          {props.mode === 'file' && <FileSlideOver {...props} />}
          {props.mode === 'subagent' && <SubAgentSlideOver {...props} />}
          {props.mode === 'shell' && <ShellSlideOver {...props} />}
          {/* `/mcp`, typed in the composer. The fourth mode rather than a transcript card:
              this is a live view of the CLI's state that the user acts on and closes, not a
              thing that happened at a point in the conversation. */}
        </PanelBoundary>
      </div>
    </div>
  );
}
