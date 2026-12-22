import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../../context/I18nContext';
import { useApi, useVault } from '../../context/VaultContext';
import { RequestError } from '../../api/client';
import {
  MEMORY_V2_MIN_VERSION, MEMORY_VERSION_KEY, useMemoryVersion,
  type MemoryClaimAnswer, type MemoryPressAnswer, type MemoryVersionPayload,
} from '../../hooks/useMemoryVersion';
import { requestDelegateAgent } from '../../lib/delegateAgent';
import { preparePrompt } from '../../lib/agentPrompt';
import { openSuperFromPage } from '../../lib/superPageBridge';
import './MemoryVersionCard.css';

/**
 * The "Memory version" card (plan hafiza-v2-ayar D14, owner-approved drawing), at the top of
 * Settings › Memory › Memory search. V1 shows Move to V2; the press opens a one-way confirmation;
 * the card follows the move every second (useMemoryVersion polls while `moving`); when done it
 * shows V2, since when and by whom, and Open chat. A chat opens by itself once per press: the
 * Super's child (`session: 'super'`), or an app chat this window opens only when its claim wins.
 * There is no off control (D11).
 */

/** What the card shows besides the server's phase: a refusal the press got at once. */
export type MemoryCardNotice = 'sleeping' | 'busy' | 'backup_failed' | 'failed' | 'mark_blocked' | null;

/** A refusal with the server's own words for it (what to fix, what is true now), when it gave some. */
export interface MemoryCardRefusal { notice: MemoryCardNotice; message?: string }

/** One face of the card, decided from the server's view and the press's own answer (pure). */
export type MemoryCardFace =
  | { kind: 'loading' }
  | { kind: 'v1'; notice: MemoryCardNotice; message?: string }
  | { kind: 'moving' }
  | { kind: 'v2'; since?: string; by: string; chat: boolean; canOpen: boolean; warning?: string; problem?: string; outcome?: { verdict: 'carried' | 'partial' | 'nothing'; line: string } };

const asNotice = (code: string): MemoryCardNotice =>
  code === 'sleeping' || code === 'busy' || code === 'backup_failed' || code === 'mark_blocked' ? code : 'failed';

export function memoryCardFace(data: MemoryVersionPayload | undefined, refusal: MemoryCardRefusal | MemoryCardNotice, pressing: boolean): MemoryCardFace {
  const own: MemoryCardRefusal = refusal && typeof refusal === 'object' ? refusal : { notice: refusal };
  if (!data) return { kind: 'loading' };
  if (data.phase === 'moving' || pressing) return { kind: 'moving' };
  if (data.version === 2) {
    const warning = data.report?.warnings?.[0];
    // A mark that does not read cleanly: what to fix, from the server (no retry: the move is done).
    const problem = data.problem ? data.error?.message : undefined;
    return {
      kind: 'v2',
      ...(data.since ? { since: data.since } : {}),
      by: data.byName || data.by || '',
      chat: data.session === 'super' || data.session === 'app',
      canOpen: data.session === 'super' || data.session === 'app',
      ...(warning ? { warning } : {}),
      ...(problem ? { problem } : {}),
      ...(data.outcome ? { outcome: { verdict: data.outcome.verdict, line: data.outcome.line } } : {}),
    };
  }
  // The press's own refusal first (newest), then the server's: a stored one lasts only while its cause does.
  if (own.notice) return { kind: 'v1', notice: own.notice, ...(own.message ? { message: own.message } : {}) };
  if ((data.phase === 'failed' || data.problem) && data.error) {
    return { kind: 'v1', notice: asNotice(data.error.code), message: data.error.message };
  }
  return { kind: 'v1', notice: null };
}

/** The card shows unless the server says the move is not offered here (a V1 project off Beta). */
export function memoryCardShown(data: MemoryVersionPayload | undefined): boolean {
  return !data || data.version === 2 || data.pressOpen !== false;
}

/** "17 Dec": the date as the drawing shows it. */
export function shortMoveDate(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

const fillVars = (text: string, vars: Record<string, string>): string =>
  Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), text);

export interface MemoryVersionCardViewProps {
  face: MemoryCardFace;
  confirmOpen: boolean;
  onMove: () => void;
  /** Press again after a refusal (the one-way confirmation was already given for this move). */
  onRetry: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  onOpenChat: () => void;
  /** The Move to V2 button, so focus goes back to it when the confirmation closes. */
  moveRef?: RefObject<HTMLButtonElement | null>;
}

/** The card's look, no hooks but the translator: every state of the drawing. */
export function MemoryVersionCardView({ face, confirmOpen, onMove, onRetry, onConfirm, onCancel, onOpenChat, moveRef }: MemoryVersionCardViewProps) {
  const { t } = useI18n();
  const retry = <button type="button" className="sw-btn sw-btn--accent mv-action" onClick={onRetry} data-testid="memory-version-try-again">{t('memoryVersion.tryAgain')}</button>;
  if (face.kind === 'loading') return null;
  const v2 = face.kind === 'v2';
  const badge = (
    <span className={`mv-badge${v2 ? ' mv-badge--v2' : ''}`} data-testid="memory-version-badge">{v2 ? 'V2' : 'V1'}</span>
  );
  let body: ReactNode;
  let action: ReactNode = null;
  if (face.kind === 'moving') {
    body = <p className="mv-line" role="status">{t('memoryVersion.moving')}</p>;
  } else if (face.kind === 'v2') {
    const vars = { date: shortMoveDate(face.since), name: face.by };
    body = (
      <>
        <p className="mv-line">{fillVars(t(face.chat ? 'memoryVersion.done' : 'memoryVersion.doneNoChat'), vars)}</p>
        {face.outcome && (
          <p
            className={`mv-line${face.outcome.verdict === 'nothing' ? ' mv-line--error' : face.outcome.verdict === 'partial' ? ' mv-line--warn' : ''}`}
            data-testid="memory-version-outcome"
            {...(face.outcome.verdict === 'carried' ? {} : { role: 'alert' })}
          >{face.outcome.line.replace(/^Outcome: /, '')}</p>
        )}
        {face.warning && <p className="mv-line mv-line--warn">{fillVars(t('memoryVersion.warning'), { message: face.warning })}</p>}
        {face.problem && <p className="mv-line mv-line--error" role="alert" data-testid="memory-version-problem">{face.problem}</p>}
      </>
    );
    if (face.canOpen) action = <button type="button" className="sw-btn mv-action" onClick={onOpenChat} data-testid="memory-version-open-chat">{t('memoryVersion.openChat')}</button>;
  } else {
    // Every refusal says its true reason and offers a way forward that can be pressed; the server
    // checks the cause again on the press. Only a blocked mark has no retry: it names what to fix.
    const n = face.notice;
    if (n === 'sleeping') {
      body = <p className="mv-line" role="status">{t('memoryVersion.sleeping')}</p>;
      action = retry;
    } else if (n === 'busy') {
      body = <p className="mv-line" role="status">{t('memoryVersion.moveRunning')}</p>;
      action = retry;
    } else if (n === 'backup_failed') {
      body = <p className="mv-line mv-line--error" role="alert">{t('memoryVersion.backupFailed')}</p>;
      action = retry;
    } else if (n === 'failed') {
      // The server's words say what is true after a stop (tags written, how to finish); else the key.
      body = <p className="mv-line mv-line--error" role="alert">{face.message || t('memoryVersion.failed')}</p>;
      action = retry;
    } else if (n === 'mark_blocked') {
      body = <p className="mv-line mv-line--error" role="alert" data-testid="memory-version-problem">{face.message || t('memoryVersion.failed')}</p>;
    } else {
      body = (
        <>
          <p className="mv-line">{t('memoryVersion.v1.body')}</p>
          <p className="mv-line mv-line--tight">{t('memoryVersion.oneWay')}</p>
        </>
      );
      action = <button type="button" className="sw-btn sw-btn--accent mv-action" ref={moveRef} onClick={onMove} data-testid="memory-version-move">{t('memoryVersion.move')}</button>;
    }
  }
  return (
    <section className="mv-card" data-testid="memory-version-card" data-face={face.kind}>
      <div className="mv-text">
        <div className="mv-head"><span className="mv-title">{t('memoryVersion.title')}</span>{badge}</div>
        {body}
      </div>
      {action}
      {confirmOpen && <MemoryVersionConfirm onConfirm={onConfirm} onCancel={onCancel} returnFocus={moveRef} />}
    </section>
  );
}

/**
 * The one-way confirmation: four lines, the warning, Cancel / Move to V2. A modal: Tab and Shift+Tab
 * stay inside it, Esc cancels, and when it closes focus goes back to Move to V2 (or to whatever
 * held it before, when that button is gone).
 */
export function MemoryVersionConfirm({ onConfirm, onCancel, returnFocus }: { onConfirm: () => void; onCancel: () => void; returnFocus?: RefObject<HTMLButtonElement | null> }) {
  const { t } = useI18n();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = typeof document !== 'undefined' ? document.activeElement : null;
    confirmRef.current?.focus();
    return () => {
      const back = returnFocus?.current ?? (before instanceof HTMLElement ? before : null);
      if (back && back.isConnected) back.focus();
    };
  }, [returnFocus]);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') { e.stopPropagation(); onCancel(); return; }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'));
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const at = document.activeElement;
      const inside = at instanceof Node && dialogRef.current.contains(at);
      if (e.shiftKey && (at === first || !inside)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (at === last || !inside)) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel]);
  const dialog = (
    <div className="mv-overlay" data-sw-modal onClick={onCancel}>
      <div
        ref={dialogRef}
        className="mv-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="mv-confirm-title"
        data-testid="memory-version-confirm"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mv-dialog-title" id="mv-confirm-title">{t('memoryVersion.confirm.title')}</h2>
        <ul className="mv-dialog-list">
          <li>{t('memoryVersion.confirm.backup')}</li>
          <li>{t('memoryVersion.confirm.notes')}</li>
          <li>{t('memoryVersion.confirm.chat')}</li>
          <li>{fillVars(t('memoryVersion.confirm.team'), { version: MEMORY_V2_MIN_VERSION })}</li>
        </ul>
        <p className="mv-dialog-final">{t('memoryVersion.confirm.final')}</p>
        <div className="mv-dialog-actions">
          <button type="button" className="sw-btn" onClick={onCancel} data-testid="memory-version-cancel">{t('memoryVersion.cancel')}</button>
          <button type="button" className="sw-btn sw-btn--accent" ref={confirmRef} onClick={onConfirm} data-testid="memory-version-confirm-move">{t('memoryVersion.move')}</button>
        </div>
      </div>
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog;
}

const chatKey = (press: string): string => `dc:memory-v2-chat:${press}`;

/** The app chat this window opened for a press (its prompt and tab title), kept for Open chat. */
function heldChat(press: string | undefined): { prompt: string; title: string } | null {
  if (!press || typeof sessionStorage === 'undefined') return null;
  try {
    const j = JSON.parse(sessionStorage.getItem(chatKey(press)) ?? 'null') as { prompt?: unknown; title?: unknown } | null;
    return j && typeof j.prompt === 'string' && typeof j.title === 'string' ? { prompt: j.prompt, title: j.title } : null;
  } catch { return null; }
}

function holdChat(press: string, chat: { prompt: string; title: string }): void {
  try { sessionStorage.setItem(chatKey(press), JSON.stringify(chat)); } catch { /* the chat still opened */ }
}

const PRESS_CODES = new Set(['sleeping', 'busy', 'backup_failed', 'failed', 'mark_blocked']);

/** The card wired to the server: the press, the poll, the one app chat per press. */
export function MemoryVersionCard() {
  const api = useApi();
  const { vault, bus } = useVault();
  const qc = useQueryClient();
  const { data, dataUpdatedAt } = useMemoryVersion();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [refusal, setRefusal] = useState<MemoryCardRefusal>({ notice: null });
  // Moving… from the click until a read taken AFTER the server's answer says where the press stands:
  // an older read (a failed face from before) never ends it, so Try again shows Moving… at once.
  const [pressing, setPressing] = useState(false);
  const [answeredAt, setAnsweredAt] = useState<number | null>(null);
  const claimedRef = useRef<string | null>(null);
  const moveRef = useRef<HTMLButtonElement>(null);

  const refresh = useCallback(() => { void qc.invalidateQueries({ queryKey: MEMORY_VERSION_KEY }); }, [qc]);

  const press = useCallback(async () => {
    if (pressing) return;
    setConfirmOpen(false);
    setRefusal({ notice: null });
    setPressing(true);
    setAnsweredAt(null);
    try {
      // 202: the server is moving now; the card stays on Moving… until a newer read says so too.
      await api.ownerPost<MemoryPressAnswer>('/memory/v2', {});
      setAnsweredAt(Date.now());
    } catch (e) {
      const code = e instanceof RequestError ? e.code : '';
      const notice = PRESS_CODES.has(code) ? (code as MemoryCardNotice) : 'failed';
      setRefusal({ notice, ...(e instanceof Error && e.message ? { message: e.message } : {}) });
      setPressing(false);
    } finally {
      refresh();
    }
  }, [api, refresh, pressing]);

  // A read taken after the server's 202 took over from the press's own Moving… (moving, done or failed).
  useEffect(() => {
    if (pressing && answeredAt !== null && data && dataUpdatedAt >= answeredAt) setPressing(false);
  }, [pressing, answeredAt, data, dataUpdatedAt]);

  // The app chat: claimed once per press; only the window whose claim wins opens it.
  const openAppChat = useCallback(async (prompt: string, title: string) => {
    const { inline, token } = await preparePrompt(vault, prompt);
    return requestDelegateAgent(bus, { title, prompt: inline, promptToken: token, bypass: false, reveal: true, reuse: true });
  }, [vault, bus]);

  useEffect(() => {
    const p = data?.report?.press;
    if (!data || data.session !== 'app' || !data.prompt || !p || claimedRef.current === p) return;
    claimedRef.current = p;
    void (async () => {
      try {
        const won = await api.ownerPost<MemoryClaimAnswer>('/memory/v2/claim', { press: p });
        holdChat(p, { prompt: won.prompt, title: won.title });
        await openAppChat(won.prompt, won.title);
      } catch { /* another window took it, or the server refused: nothing opens here */ }
      refresh();
    })();
  }, [data, api, openAppChat, refresh]);

  const onOpenChat = useCallback(() => {
    if (data?.session === 'super') { openSuperFromPage(bus); return; }
    // `reuse`: the tab opened for this press is shown again while it works.
    const held = heldChat(data?.report?.press);
    if (held) void openAppChat(held.prompt, held.title);
  }, [data, bus, openAppChat]);

  const face = memoryCardFace(data, refusal, pressing);
  // Open chat only where a chat can be shown: the Super's, or the app chat this window opened.
  const shown: MemoryCardFace = face.kind === 'v2' && face.canOpen && data?.session === 'app' && !heldChat(data.report?.press)
    ? { ...face, canOpen: false }
    : face;
  // Stable cut 2026-12-21: off the Beta channel a V1 project is offered no move (the server says so).
  if (!memoryCardShown(data)) return null;
  return (
    <MemoryVersionCardView
      face={shown}
      confirmOpen={confirmOpen}
      onMove={() => { setRefusal({ notice: null }); setConfirmOpen(true); }}
      onRetry={() => { void press(); }}
      onConfirm={() => { void press(); }}
      onCancel={() => setConfirmOpen(false)}
      onOpenChat={onOpenChat}
      moveRef={moveRef}
    />
  );
}
