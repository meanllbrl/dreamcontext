/**
 * The board's quick edit over HTTP (C1): whether it can run here, start, poll the job every
 * 300 ms until it ends, stop, undo, and the board's latest undoable edit. The decisions live in
 * components/whiteboard/quickEditLogic.ts.
 *
 * The plain calls ({@link quickCalls}) take the board explicitly: the board chats' store
 * (boardChatsStore.ts) follows a turn of a board that is no longer open, so a call never reads
 * "the open board" (task tahtada-ajanla-calisma C5). The hook wraps them for the open board.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApi } from '../context/VaultContext';
import type { ApiClient, RequestError } from '../api/client';
import { isTerminal, type QuickJobView, type QuickScope } from '../components/whiteboard/quickEditLogic';

export type QuickStatus = { ok: true } | { ok: false; reason: 'no_claude'; text: string };

export const QUICK_POLL_MS = 300;

export interface QuickStartBody {
  text: string;
  scope: QuickScope | null;
  area: { x: number; y: number; w: number; h: number } | null;
  /** Uploaded paths of the pictures and files dropped or pasted into the field. */
  attachments?: string[];
  /** The model pick: `claude` | `codex` | `antigravity`, and its model ('' = the tool's default). */
  tool?: string;
  model?: string;
  /** A card's earlier turns (C1), oldest first, within QUICK_THREAD_CHARS. */
  thread?: Array<{ ask: string; reply: string }>;
}

export type QuickStart = { ok: true; job: string } | { ok: false; status: number; code: string; message: string };

/** How a follow ended: the job's terminal view, the caller's signal, or the job gone (404). */
export type QuickFollow = { kind: 'done'; view: QuickJobView } | { kind: 'stopped' } | { kind: 'gone' };

/** What a stop answered: stopped, `done` while applying (keep following to the real done), the
 *  job gone (404), or the request failed (network, 5xx: nothing known). */
export type QuickStop = { kind: 'stopped' } | { kind: 'done'; view: QuickJobView } | { kind: 'gone' } | { kind: 'failed' };

export type QuickUndo = { ok: true; elements: Array<{ id: string } & Record<string, unknown>>; skipped: string[] } | { ok: false; code: string; message: string };

export interface LastEdit { id: string; reply: string; at: string; undone: boolean }

const enc = encodeURIComponent;

type QuickApi = Pick<ApiClient, 'get' | 'post'>;

/** The plain quick edit calls of ONE board: the hook and the card store share them. */
export function quickCalls(api: QuickApi, board: string, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
  const base = `/whiteboards/${enc(board)}/quick-edit`;
  const start = async (body: QuickStartBody): Promise<QuickStart> => {
    try {
      const r = await api.post<{ job: string }>(base, body);
      return { ok: true, job: r.job };
    } catch (err) {
      const e = err as RequestError;
      return { ok: false, status: e.status ?? 0, code: e.code ?? '', message: e.message };
    }
  };
  /** Poll until the job ends, the signal stops it, or the job is gone. Never ended by an unmount:
   *  only `signal`. Non-404 errors are retried every poll. */
  const follow = async (job: string, onRead: (v: QuickJobView) => void, signal: { stopped: boolean }): Promise<QuickFollow> => {
    for (;;) {
      if (signal.stopped) return { kind: 'stopped' };
      let view: QuickJobView;
      try {
        view = await api.get<QuickJobView>(`${base}/${enc(job)}`);
      } catch (err) {
        if ((err as RequestError).status === 404) return { kind: 'gone' };
        await wait(QUICK_POLL_MS);
        continue;
      }
      if (signal.stopped) return { kind: 'stopped' };
      onRead(view);
      if (isTerminal(view.state)) return { kind: 'done', view };
      await wait(QUICK_POLL_MS);
    }
  };
  const stop = async (job: string): Promise<QuickStop> => {
    try {
      const v = await api.post<QuickJobView>(`${base}/${enc(job)}/stop`, {});
      return v.state === 'done' ? { kind: 'done', view: v } : { kind: 'stopped' };
    } catch (err) {
      return (err as RequestError).status === 404 ? { kind: 'gone' } : { kind: 'failed' };
    }
  };
  const undo = async (edit: string): Promise<QuickUndo> => {
    try {
      const r = await api.post<{ elements: Array<{ id: string } & Record<string, unknown>>; skipped: string[] }>(`${base}/${enc(edit)}/undo`, {});
      return { ok: true, elements: r.elements, skipped: r.skipped };
    } catch (err) {
      const e = err as RequestError;
      return { ok: false, code: e.code ?? '', message: e.message };
    }
  };
  const last = async (): Promise<LastEdit | null> => {
    try {
      const r = await api.get<{ edit?: LastEdit }>(`${base}/last`);
      return r.edit && !r.edit.undone ? r.edit : null;
    } catch { return null; }
  };
  return { start, follow, stop, undo, last };
}

export function useQuickEdit(board: string) {
  const api = useApi();
  const [status, setStatus] = useState<QuickStatus | null>(null);

  const refreshStatus = useCallback(async () => {
    try { setStatus(await api.get<QuickStatus>('/whiteboards/quick-edit/status')); } catch { /* keep the last read */ }
  }, [api]);

  // On mount and whenever the window comes back to the front (a sign-in may have happened).
  useEffect(() => {
    void refreshStatus();
    const onFocus = () => { void refreshStatus(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshStatus]);

  const calls = useMemo(() => quickCalls(api, board), [api, board]);
  return { status, refreshStatus, ...calls };
}
