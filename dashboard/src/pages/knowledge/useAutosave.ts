import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../context/VaultContext';
import type { KnowledgeEntry } from '../../hooks/useKnowledge';
import { savedRevKey } from './knowledgeModel';
import { slugPath } from '../../lib/knowledgeUrl';
import {
  afterSave, draftDiffers, draftKey, isConflictAnswer, onFileChanged, parseDraft, resolveConflict,
  retryDelay, saveDelay, shouldOfferDraft, type ConflictAnswer, type Draft, type SaveStatus, type SyncBase,
} from './autosaveLogic';

const randomId = () => Math.random().toString(36).slice(2, 10);
/** This window's id, kept across its reloads (sessionStorage), so a reload's draft is offered. */
export const windowId = (() => {
  try {
    const k = 'dc.knowledge.win';
    const old = sessionStorage.getItem(k);
    if (old) return old;
    const id = randomId();
    sessionStorage.setItem(k, id);
    return id;
  } catch { return randomId(); }
})();

const readLocal = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const writeLocal = (key: string, value: string): void => { try { localStorage.setItem(key, value); } catch { /* full or private */ } };
const dropLocal = (key: string): void => { try { localStorage.removeItem(key); } catch { /* */ } };

interface Options {
  vault: string | null;
  /** The page's slug; null while a new page has no file yet (nothing is saved). */
  slug: string | null;
  /** The file as the server last answered it. */
  file: { rev: string; body: string } | null;
  /** Replace the editor's text (a merge came back, the file changed under no unsaved edit). */
  onShow: (text: string) => void;
}

export interface Autosave {
  status: SaveStatus;
  /** The editor's text changed. */
  change: (text: string) => void;
  /** Save now if anything is unsaved (page switch, blur). */
  flush: () => void;
  /** A same-block clash with Claude's write (S7); saving waits for the owner's choice. */
  conflict: ConflictAnswer | null;
  resolve: (choice: 'mine' | 'theirs') => void;
  /** A copy kept on this Mac that the file does not hold (reopened after a failed save). */
  draftOffer: Draft | null;
  takeDraft: (choice: 'mine' | 'file') => void;
}

/**
 * Click-and-type saving for one Knowledge page (C9): 800 ms after the last keystroke, at least
 * every 5 s while typing, flushed on page switch, window blur and unload. One request in flight;
 * what is typed meanwhile rides the next save with the rev that came back. Every change is kept
 * on this Mac first (the draft), so a failed save loses nothing.
 */
export function useAutosave({ vault, slug, file, onShow }: Options): Autosave {
  const api = useApi();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [conflict, setConflict] = useState<ConflictAnswer | null>(null);
  const [draftOffer, setDraftOffer] = useState<Draft | null>(null);

  const base = useRef<SyncBase | null>(file ? { rev: file.rev, body: file.body } : null);
  const current = useRef<string>(file?.body ?? '');
  const inflight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstUnsavedAt = useRef(0);
  const lastKeyAt = useRef(0);
  const attempt = useRef(0);
  const blocked = useRef(false); // a conflict or a 413 waits for the owner
  const alive = useRef(true);
  const slugRef = useRef(slug);
  const mountId = useRef(randomId()).current;
  const onShowRef = useRef(onShow);
  onShowRef.current = onShow;

  const dirty = () => !!base.current && current.current !== base.current.body;
  const keyFor = (s: string) => (vault ? draftKey(vault, s) : null);

  const keepDraft = useCallback(() => {
    const s = slugRef.current;
    const k = s ? keyFor(s) : null;
    if (!k || !base.current) return;
    if (!dirty()) { dropLocal(k); return; }
    const d: Draft = { rev: base.current.rev, baseBody: base.current.body, body: current.current, at: Date.now(), win: windowId, mount: mountId };
    writeLocal(k, JSON.stringify(d));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault]);

  const clearTimer = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };

  /** The cached detail follows each save, so a reopen or a list poll shows what is on disk. */
  const cacheSaved = useCallback((s: string, rev: string, body: string) => {
    queryClient.setQueryData<{ entry: KnowledgeEntry }>(['knowledge', s], (old) =>
      old ? { entry: { ...old.entry, rev, body, mtime: Date.now() } } : old);
    if (vault) writeLocal(savedRevKey(vault, s), rev);
  }, [queryClient, vault]);

  const send = useCallback(async function sendSave(req: { rev: string; baseBody: string; body: string }, s: string): Promise<void> {
    inflight.current = true;
    if (alive.current) setStatus('saving');
    const sent = req.body;
    let res: { status: number; data: unknown };
    try {
      res = await api.send('PUT', `/knowledge/${slugPath(s)}/body`, req);
    } catch {
      res = { status: 0, data: null };
    }
    inflight.current = false;
    if (slugRef.current !== s) return; // the page changed under the request; its draft stays
    if (res.status === 200) {
      const answer = res.data as { rev: string; body: string };
      attempt.current = 0;
      const next = afterSave(sent, current.current, answer);
      base.current = next.base;
      if (next.show !== null) { current.current = next.show; if (alive.current) onShowRef.current(next.show); }
      if (!next.base.rev.startsWith('local:')) cacheSaved(s, answer.rev, answer.body);
      keepDraft();
      if (alive.current) setStatus(next.saveAgain || dirty() ? 'saving' : 'saved');
      if (next.saveAgain || dirty()) { firstUnsavedAt.current = Date.now(); void saveNow(); }
      return;
    }
    const code = (res.data as { error?: string } | null)?.error;
    if (res.status === 409 && code === 'conflict' && isConflictAnswer(res.data)) {
      blocked.current = true;
      if (alive.current) { setConflict(res.data); setStatus('conflict'); }
      return;
    }
    if (res.status === 413) {
      blocked.current = true;
      if (alive.current) setStatus('too_large');
      return;
    }
    if (res.status === 409 && code === 'read_only') { if (alive.current) setStatus('idle'); return; }
    // Offline, busy, a server error: the draft holds the text; try again later, by itself.
    attempt.current += 1;
    if (!alive.current) return; // closed: the draft is offered when the page opens again
    setStatus('offline');
    clearTimer();
    timer.current = setTimeout(() => { void saveNow(); }, retryDelay(attempt.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, cacheSaved, keepDraft]);

  const saveNow = useCallback(async (): Promise<void> => {
    clearTimer();
    const s = slugRef.current;
    if (!s || !base.current || inflight.current || blocked.current || !dirty()) return;
    keepDraft();
    await send({ rev: base.current.rev, baseBody: base.current.body, body: current.current }, s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send, keepDraft]);

  const change = useCallback((text: string) => {
    current.current = text;
    const now = Date.now();
    if (!dirty()) { clearTimer(); keepDraft(); if (status !== 'idle' && !blocked.current) setStatus('saved'); return; }
    if (!firstUnsavedAt.current) firstUnsavedAt.current = now;
    lastKeyAt.current = now;
    keepDraft();
    if (blocked.current) {
      // A 413 lifts when the text changes; a conflict waits for its buttons.
      if (status === 'too_large') blocked.current = false; else return;
    }
    if (inflight.current) return; // the answer schedules the next save
    clearTimer();
    timer.current = setTimeout(() => { firstUnsavedAt.current = 0; void saveNow(); },
      saveDelay(lastKeyAt.current, firstUnsavedAt.current, now));
  }, [keepDraft, saveNow, status]);

  const flush = useCallback(() => { firstUnsavedAt.current = 0; void saveNow(); }, [saveNow]);

  const resolve = useCallback((choice: 'mine' | 'theirs') => {
    const c = conflict;
    const s = slugRef.current;
    if (!c || !s) return;
    const body = resolveConflict(c, choice);
    blocked.current = false;
    setConflict(null);
    // The base is the body at the named rev (C3): if Claude wrote again meanwhile, the server
    // merges against the true ancestor and every edit outside the clash survives.
    base.current = { rev: c.rev, body: c.theirs };
    current.current = body;
    onShowRef.current(body);
    void send({ rev: c.rev, baseBody: c.theirs, body }, s);
  }, [conflict, send]);

  const takeDraft = useCallback((choice: 'mine' | 'file') => {
    const d = draftOffer;
    const s = slugRef.current;
    setDraftOffer(null);
    if (!d || !s) return;
    const k = keyFor(s);
    if (choice === 'file') { if (k) dropLocal(k); return; }
    // A restored draft names its own rev and base: a merge on the server, never a blind write.
    base.current = { rev: d.rev, body: d.baseBody };
    current.current = d.body;
    onShowRef.current(d.body);
    void send({ rev: d.rev, baseBody: d.baseBody, body: d.body }, s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftOffer, send]);

  // A new slug (a draft page got its file): the base is that file; typing since stays unsaved.
  useEffect(() => {
    slugRef.current = slug;
  }, [slug]);

  // The file as the server answers it: adopt, replace, or leave for the next save's merge.
  const fileRev = file?.rev;
  const fileBody = file?.body;
  useEffect(() => {
    if (fileRev === undefined || fileBody === undefined) return;
    if (!base.current) {
      base.current = { rev: fileRev, body: fileBody };
      if (current.current !== fileBody && current.current !== '') {
        // Typed before the file existed (a new page): that text is the next save.
        flush();
      } else {
        current.current = fileBody;
      }
      return;
    }
    if (inflight.current) return; // the save's answer decides
    const r = onFileChanged(base.current, dirty(), { rev: fileRev, body: fileBody });
    base.current = r.base;
    if (r.replace) { current.current = fileBody; onShowRef.current(fileBody); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileRev, fileBody]);

  // A copy LEFT on this Mac by a save that never landed: offer it once, on open. Never this
  // session's own (a body-first page saving its first words) nor one another window is saving.
  useEffect(() => {
    if (!slug || fileBody === undefined) return;
    const k = keyFor(slug);
    const d = k ? parseDraft(readLocal(k)) : null;
    if (shouldOfferDraft(d, fileBody, { win: windowId, mount: mountId })) setDraftOffer(d);
    else if (d && k && !draftDiffers(d, fileBody)) dropLocal(k);
    // Only on open: later drafts are this session's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, fileBody === undefined]);

  // Window blur, tab hidden, unload: save what is typed (the draft already holds it).
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('blur', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('blur', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [flush]);

  // Leaving the page (another page, another tab): one last save.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimer();
      if (!inflight.current && !blocked.current && dirty() && slugRef.current && base.current) {
        void send({ rev: base.current.rev, baseBody: base.current.body, body: current.current }, slugRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { status, change, flush, conflict, resolve, draftOffer, takeDraft };
}
