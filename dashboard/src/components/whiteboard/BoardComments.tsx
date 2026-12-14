import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useI18n } from '../../context/I18nContext';
import { useBoardComments } from '../../hooks/useBoardComments';
import { useAgents } from '../../hooks/useAgents';
import { WORK_MAX_MS, openSuperFromPage, showMemberFromPage, useSuperPresence } from '../../lib/superPageBridge';
import type { AgentFace } from '../../../../src/lib/agents/figure.js';
import { AgentAvatar } from '../agents/AgentAvatar';
import { useWbText, useWhiteboardHost } from './whiteboardHost';
import { CommentsLayer, type CommentsCanvasApi } from './CommentsLayer';
import { memberRows, type MemberRow } from './boardMembers';
import { readFieldMember, readFieldMode } from './quickEditLogic';
import {
  answeredComments, askState, commentsLive, presenceFor, sameTarget, targetBusyOf, waitingComments,
  type AskRefusal, type AskState, type AskTarget,
} from './commentsAskLogic';
import type { CommentsAskHost } from './useBoardChatRunner';
import type { BoardComment } from './commentsLogic';
import { TARGET_NAME } from './commentsSentLogic';

/**
 * The owner's board comments (whiteboard Tur 2, rapor §R2): the presentational
 * {@link CommentsLayer} fed by the dashboard's comments route, words and toast. A live link's
 * guest page runs the same layer with its own `/__share/comments` writes (wb-paylasim-yetki W2).
 * Only here does the panel get the "Send N to <agent>" bar (tahta-yorum-ajana G2): the guest
 * page never passes one.
 */
interface Props {
  slug: string;
  api: ExcalidrawImperativeAPI | null;
  wrapRef: RefObject<HTMLDivElement | null>;
  /** Where the Comment tool goes in Excalidraw's toolbar (before "+ Add"). */
  toolSlot: HTMLElement | null;
  phone: boolean;
  /** Turn the tool on from outside (the phone's Add › Comment, a card bar's comment button):
   *  each new `n` is one ask; with `elementId` the write box opens pinned to that element. */
  ask?: { n: number; elementId?: string } | null;
  /** The board editor's runner: the comments can go to an agent. Absent: no bar. */
  agent?: CommentsAskHost;
  /** The board card's right column (direction A): the panel docks there and pushes the board.
   *  Undefined (a board narrower than 900 px, the chat's panel): it floats over the board. */
  dock?: HTMLElement | null;
  /** Told when the docked column opens or closes (the page sizes the column's slot). */
  onPanel?: (open: boolean) => void;
  /** The Super window holds the right edge: the column steps away until it closes. */
  suspended?: boolean;
}

export function BoardComments({ slug, api, wrapRef, toolSlot, phone, ask, agent, dock, onPanel, suspended }: Props) {
  const tx = useWbText();
  const { locale } = useI18n();
  const host = useWhiteboardHost();
  const { comments, loaded, add, act, fresh } = useBoardComments(slug);
  return (
    <CommentsLayer
      slug={slug}
      comments={comments}
      add={add}
      act={act}
      api={api as unknown as CommentsCanvasApi | null}
      wrapRef={wrapRef}
      toolSlot={toolSlot}
      phone={phone}
      ask={ask}
      tx={tx}
      locale={locale}
      toast={host.toast}
      wheelBoard={host.wheelBoard}
      agentAsk={agent ? <CommentsAskBar host={agent} comments={comments} loaded={loaded} fresh={fresh} tx={tx} line={!phone} /> : undefined}
      owner
      dock={phone ? undefined : dock}
      onPanel={onPanel}
      suspended={suspended}
    />
  );
}

const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/** The target the box already remembers (Decision 2): its member in member mode, else the Super. */
function defaultTarget(rows: readonly MemberRow[] | undefined, membersOn: boolean): AskTarget {
  if (readFieldMode(storage()) !== 'member' || !membersOn) return { kind: 'super' };
  const slug = readFieldMember(storage());
  const row = slug ? rows?.find((r) => r.slug === slug) : undefined;
  return row && row.state === 'ready' ? { kind: 'member', slug: row.slug, name: row.title } : { kind: 'super' };
}

function refusalKey(target: AskTarget, reason: AskRefusal): string {
  if (reason === 'deleted') return 'board.comments.refused.deleted';
  if (target.kind === 'super') return `board.comments.refused.${reason === 'connecting' || reason === 'closed' ? reason : 'off'}`;
  switch (reason) {
    case 'off': return 'board.comments.refused.memberOff';
    case 'unapproved': return 'board.comments.refused.waiting';
    case 'missing':
    case 'not_owner': return 'board.comments.refused.gone';
    case 'unavailable': return 'board.comments.refused.unavailable';
    case 'connecting': return 'board.comments.refused.connecting';
    default: return 'board.comments.refused.closed';
  }
}

/**
 * "✦ Send 11 to Super ▾" (tahta-yorum-ajana): the waiting comments, by id, to the Super or an AI
 * Team member in one message; the button follows the comments track until each is answered.
 */
function CommentsAskBar({ host, comments, loaded, fresh, tx, line = false }: {
  host: CommentsAskHost;
  comments: readonly BoardComment[];
  loaded: boolean;
  fresh: () => Promise<BoardComment[]>;
  tx: (key: string, fallback: string) => string;
  /** The desktop column's one status slot (direction A): a quiet line, or the Send button alone. */
  line?: boolean;
}) {
  const presence = useSuperPresence(host.bus);
  const membersOn = !!presence?.membersOn;
  const roster = useAgents().data;
  const rows = useMemo(() => (roster ? memberRows(roster) : undefined), [roster]);
  // A pick from the menu lasts this page; it never writes the box's mode (Decision 2).
  const [picked, setPicked] = useState<AskTarget | null>(null);
  const target = picked ?? defaultTarget(rows, membersOn);
  const superName = TARGET_NAME.super;
  const nameOf = (tg: AskTarget) => (tg.kind === 'super' ? superName : tg.name);
  const [menu, setMenu] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menu) return undefined;
    const away = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setMenu(false);
      wrap.current?.querySelector<HTMLButtonElement>('[data-testid="wb-comments-target"]')?.focus();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc, true); };
  }, [menu]);

  // The clock is read on every render, so a track judged right after its send is never older
  // than its own sentAt; the interval only re-renders each second while a track runs (its early
  // end and its 15 minutes are about time).
  const [, setTick] = useState(0);
  const track = host.track;
  useEffect(() => {
    if (!track) return undefined;
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [track]);
  const now = Date.now();

  const waiting = useMemo(() => waitingComments(comments), [comments]);
  const answered = useMemo(() => answeredComments(comments), [comments]);
  const trackPresence = track ? presenceFor(track.target, presence) : null;
  // C3: the decision to drop a kept track is taken only once the comments arrived.
  // Comments that never load (the server is down) hold the track no longer than WORK_MAX.
  const unread = !!track && !loaded && now - track.sentAt < WORK_MAX_MS;
  const live = !!track && (unread || (loaded && commentsLive(track, waiting.map((c) => c.id), trackPresence, now)));
  const report = host.report;
  useEffect(() => { if (track && loaded) report(live); }, [track, loaded, live, report]);

  const state: AskState = unread && track
    ? { kind: 'working', target: track.target, left: track.ids.length }
    : askState({
      waiting,
      answered: answered.length,
      target,
      commentsTrack: track,
      trackPresence,
      targetBusy: targetBusyOf(target, presence, host.boxWorking),
      refusal: host.refusal,
      now,
    });

  const send = async () => {
    if (host.sending) return;
    setMenu(false);
    // The ids from the list read now (just-answered comments never go twice).
    let list: readonly BoardComment[] = comments;
    try { list = await fresh(); } catch { /* the held list */ }
    const ids = waitingComments(list).map((c) => c.id);
    if (ids.length) await host.send(target, ids);
  };
  const pick = (tg: AskTarget) => {
    setMenu(false);
    if (!sameTarget(tg, target)) host.clearRefusal();
    setPicked(tg);
  };
  const openChat = (tg: AskTarget) => (tg.kind === 'super' ? openSuperFromPage(host.bus) : showMemberFromPage(host.bus, tg.slug));

  if (state.kind === 'none') return null;
  if (line && state.kind === 'working') {
    const total = track?.ids.length ?? state.left;
    return (
      <div className="wbc-status" role="status" data-testid="wb-comments-ask" data-state="working">
        <span className="wbc-cask-spin" aria-hidden />
        <span className="wbc-status-text" data-testid="wb-comments-ask-status">
          {fill(tx('board.comments.answeringLine', '{name} is answering · {done} of {n} replied'), { name: nameOf(state.target), done: Math.max(0, total - state.left), n: total })}
        </span>
        <button type="button" className="wbc-cask-link" data-testid="wb-comments-open-chat" onClick={() => openChat(state.target)}>
          {tx('board.comments.openChatShort', 'Open chat')}
        </button>
      </div>
    );
  }
  if (line && state.kind === 'all-answered') {
    return (
      <div className="wbc-status" role="status" data-testid="wb-comments-ask" data-state="all-answered">
        <span className="wbc-status-check" aria-hidden><CheckIcon /></span>
        <span className="wbc-status-text" data-testid="wb-comments-ask-status">{fill(tx('board.comments.allAnswered', 'All {n} answered'), { n: state.n })}</span>
        <span className="wbc-status-side">{tx('board.comments.waitsAgain', 'New reply? It waits again')}</span>
      </div>
    );
  }
  if (state.kind === 'working') {
    const nm = nameOf(state.target);
    return (
      <div className="wbc-cask" data-testid="wb-comments-ask" data-state="working">
        <div className="wbc-cask-btn wbc-cask-btn--ghost" role="status" data-testid="wb-comments-ask-status">
          <span className="wbc-cask-spin" aria-hidden />
          {fill(tx('board.comments.answering', '{name} is answering {n}'), { name: nm, n: state.left })}
        </div>
        <p className="wbc-cask-note">
          {tx('board.comments.noteWorking', 'Replies appear here as they come.')}{' '}
          <button type="button" className="wbc-cask-link" data-testid="wb-comments-open-chat" onClick={() => openChat(state.target)}>
            {fill(tx('board.comments.openChat', 'Open {name}\'s chat'), { name: nm })}
          </button>
        </p>
      </div>
    );
  }
  if (state.kind === 'all-answered') {
    return (
      <div className="wbc-cask" data-testid="wb-comments-ask" data-state="all-answered">
        <button type="button" className="wbc-cask-btn wbc-cask-btn--off" disabled data-testid="wb-comments-ask-status">
          {fill(tx('board.comments.allAnswered', 'All {n} answered'), { n: state.n })}
        </button>
        <p className="wbc-cask-note">{tx('board.comments.noteAnswered', 'Write in a thread and it is waiting again.')}</p>
      </div>
    );
  }
  const n = waiting.length;
  const busy = state.kind === 'busy';
  const label = busy && !line
    ? fill(tx('board.comments.busy', '{name} is busy'), { name: nameOf(target) })
    : fill(tx('board.comments.send', 'Send {n} to {name}'), { n, name: nameOf(target) });
  return (
    <div className={line ? 'wbc-cask wbc-cask--slot' : 'wbc-cask'} ref={wrap} data-testid="wb-comments-ask" data-state={state.kind}>
      {state.kind === 'refused' && (
        <p className="wbc-cask-note wbc-cask-note--bad" role="alert" data-testid="wb-comments-ask-refused">
          {fill(tx(refusalKey(state.target, state.reason), 'Nothing was sent.'), { name: nameOf(state.target) })}
        </p>
      )}
      <div className="wbc-cask-split">
        <button
          type="button"
          className="wbc-cask-btn wbc-cask-btn--primary wbc-cask-main"
          data-testid="wb-comments-send"
          disabled={busy || host.sending}
          onClick={() => void send()}
        >
          {(!busy || line) && <span aria-hidden>✦</span>}
          {label}
        </button>
        <button
          type="button"
          className="wbc-cask-btn wbc-cask-btn--primary wbc-cask-caret"
          data-testid="wb-comments-target"
          aria-haspopup="menu"
          aria-expanded={menu}
          aria-label={tx('board.comments.pick', 'Choose who answers')}
          title={tx('board.comments.pick', 'Choose who answers')}
          onClick={() => setMenu((m) => !m)}
        >
          <CaretIcon />
        </button>
      </div>
      {menu && (
        <div className="wbc-cask-menu" role="menu" data-testid="wb-comments-target-menu">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={target.kind === 'super'}
            className="wbc-cask-mi"
            data-testid="wb-comments-target-super"
            onClick={() => pick({ kind: 'super' })}
          >
            <span className="wbc-cask-gem" aria-hidden>✦</span>
            <span className="wbc-cask-mi-text"><b>{superName}</b><span className="wbc-muted">{tx('board.comments.lead', 'Your lead agent')}</span></span>
            {target.kind === 'super' && <span className="wbc-cask-check" aria-hidden><CheckIcon /></span>}
          </button>
          <div className="wbc-cask-mh" aria-hidden>{tx('board.members.team', 'AI Team')}</div>
          {!membersOn ? (
            <div className="wbc-cask-mi wbc-cask-mi--off" role="menuitem" aria-disabled="true" data-testid="wb-comments-target-members-off">
              <span className="wbc-cask-mi-text"><span className="wbc-muted">{tx(presence?.on ? 'board.members.ownWindow' : 'board.members.needSuper', 'Members need the Super Agent on')}</span></span>
            </div>
          ) : (rows ?? []).map((row) => {
            const ready = row.state === 'ready';
            const on = target.kind === 'member' && target.slug === row.slug;
            return (
              <button
                key={row.slug}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                aria-disabled={!ready}
                disabled={!ready}
                className="wbc-cask-mi"
                data-testid={`wb-comments-target-${row.slug}`}
                data-state={row.state}
                onClick={() => pick({ kind: 'member', slug: row.slug, name: row.title })}
              >
                <AgentAvatar of="agent" slug={row.slug} title={row.title} hasPhoto={row.hasPhoto} size={24} face={(row.face ?? null) as AgentFace | null} />
                <span className="wbc-cask-mi-text">
                  <b>{row.name}</b>
                  {(!ready || row.field) && <span className="wbc-muted">{ready ? row.field : tx(row.state === 'off' ? 'board.members.off' : 'board.members.waiting', 'Off')}</span>}
                </span>
                {on && <span className="wbc-cask-check" aria-hidden><CheckIcon /></span>}
              </button>
            );
          })}
        </div>
      )}
      {line && busy && (
        <p className="wbc-cask-note">{fill(tx('board.comments.busyLine', '{name} is busy, send when it is free'), { name: nameOf(target) })}</p>
      )}
      {!line && state.kind !== 'refused' && (
        <p className="wbc-cask-note">
          {busy
            ? fill(tx('board.comments.noteBusy', '{name} is in the middle of something. Send when it is free.'), { name: nameOf(target) })
            : tx('board.comments.noteReady', 'Each answer goes under its comment. Only you resolve them.')}
        </p>
      )}
    </div>
  );
}

const svg = { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
function CaretIcon() { return <svg {...svg}><path d="m4 6 4 4 4-4" /></svg>; }
function CheckIcon() { return <svg {...svg} width={14} height={14}><path d="m3.5 8.5 3 3 6-7" /></svg>; }
