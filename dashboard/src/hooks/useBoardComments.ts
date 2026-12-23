import { useCallback } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';

/**
 * A board's comments (whiteboard Tur 2 §R2), stored beside the board in `<slug>.comments.json`.
 * Read once on open, then again whenever the open board's 2 s rev poll reports a new comments
 * rev (another window, the CLI, an agent, a teammate's sync): {@link noteCommentsRev}.
 */
export type { BoardComment, CommentAction, CommentReply } from '../components/whiteboard/commentsLogic';
import type { BoardComment, CommentAction } from '../components/whiteboard/commentsLogic';

interface CommentsDoc { comments: BoardComment[]; rev: string }

export const commentsKey = (slug: string) => ['whiteboards', 'comments', slug] as const;
const commentsPath = (slug: string) => `/whiteboards/${encodeURIComponent(slug)}/comments`;

/** The rev poll saw this comments rev: re-read when it is not the one held. */
export function noteCommentsRev(qc: QueryClient, slug: string, rev: string | undefined): void {
  if (typeof rev !== 'string') return;
  const held = qc.getQueryData<CommentsDoc>(commentsKey(slug));
  if (held && held.rev !== rev) void qc.invalidateQueries({ queryKey: commentsKey(slug), exact: true });
}

export function useBoardComments(slug: string) {
  const api = useApi();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: commentsKey(slug),
    queryFn: () => api.get<CommentsDoc>(commentsPath(slug)),
    staleTime: Infinity,
    // An agent's reply (the CLI, another window) shows without a reload, on every surface that
    // lists comments: the change hub re-reads it when the project's `whiteboards` kind moves (C4).
    // No board (a vault with no system yet): nothing to read.
    enabled: slug !== '',
  });
  const settle = useCallback(() => {
    void qc.invalidateQueries({ queryKey: commentsKey(slug), exact: true });
    // The explorer row's open count.
    void qc.invalidateQueries({ queryKey: ['whiteboards'], exact: true });
  }, [qc, slug]);
  // Studio (plan studio-video C2): a region (w, h), a second (t), the version and the layer it was left on.
  const add = useCallback(async (input: { text: string; x?: number; y?: number; elementId?: string; ox?: number; oy?: number; size?: 'phone' | 'tablet' | 'desktop'; w?: number; h?: number; t?: number; version?: number; layer?: string; scheme?: 'light' | 'dark'; token?: string; /** Uploaded pictures, by path; the server keeps its own copies. */ pictures?: string[] }) => {
    try {
      return (await api.post<{ comment: BoardComment }>(commentsPath(slug), input)).comment;
    } finally {
      settle();
    }
  }, [api, slug, settle]);
  const act = useCallback(async (id: string, action: CommentAction, text?: string, pictures?: string[]) => {
    try {
      await api.post(`${commentsPath(slug)}/${encodeURIComponent(id)}`, text === undefined ? { action } : { action, text, ...(pictures?.length ? { pictures } : {}) });
    } finally {
      settle();
    }
  }, [api, slug, settle]);
  /** The list read now, past the poll (a send derives its ids from it: tahta-yorum-ajana). */
  const fresh = useCallback(async (): Promise<BoardComment[]> => {
    const doc = await qc.fetchQuery({ queryKey: commentsKey(slug), queryFn: () => api.get<CommentsDoc>(commentsPath(slug)), staleTime: 0 });
    return doc.comments;
  }, [api, qc, slug]);
  return { comments: query.data?.comments ?? [], loaded: query.isSuccess, add, act, fresh };
}
