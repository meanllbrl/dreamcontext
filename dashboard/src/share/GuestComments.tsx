import { useCallback, useEffect, useRef, useState } from 'react';
import type { BoardComment, CommentAction, CommentPlace } from '../components/whiteboard/commentsLogic';
import { guestWriteInit } from './guestEdit';
import { commentWriteOutcome } from './viewerModel';

/**
 * A live link's comments on the guest page (wb-paylasim-yetki G9, W2; frames g-comment, g-edit).
 * The same presentational layer as the owner's board (CommentsLayer) runs here, fed by the share's
 * own `/__share/comments` routes. Comment and Edit show it; View has none (the server answers 404).
 *
 * A write needs the guest's name (asked once per session, D2); the server stamps it with the guest
 * label, never a name the page sends. A guest leaves, replies to, resolves and reopens comments,
 * never deletes one. A refused write says why in the layer's toast and keeps the words in the box.
 */

/** The layer's words on the guest page: Turkish first, as the rest of the page. */
const WORDS: Record<string, string> = {
  'whiteboard.comments.tool': 'Yorum',
  'whiteboard.comments.hint': 'Yorum bırakmak için panoda bir yere tıkla · Esc ile çık',
  'whiteboard.comments.hintPhone': 'Yorum bırakmak için panoya dokun',
  'whiteboard.comments.placeholder': 'Yorum yaz',
  'whiteboard.comments.enter': 'Enter ile gönder',
  'whiteboard.comments.cancel': 'Vazgeç',
  'whiteboard.comments.post': 'Gönder',
  'whiteboard.comments.you': 'Sen',
  'whiteboard.comments.guest': 'misafir',
  'whiteboard.comments.title': 'Yorum',
  'whiteboard.comments.pin': 'Yorum',
  'whiteboard.comments.panel': 'Yorumlar',
  'whiteboard.comments.close': 'Kapat',
  'whiteboard.comments.open': 'Açık',
  'whiteboard.comments.resolved': 'Çözüldü',
  'whiteboard.comments.on': 'üzerinde:',
  'whiteboard.comments.reply1': 'yanıt',
  'whiteboard.comments.replies': 'yanıt',
  'whiteboard.comments.noneOpen': 'Açık yorum yok. Yorum aracını seç ve panoya tıkla.',
  'whiteboard.comments.resolvedNote': 'Çözülen yorumlar burada kalır. Yeniden açınca işareti panoya döner.',
  'whiteboard.comments.dockNote': 'Yorumları çözüldü yapabilir ya da yanıtlayabilirsin. Çizim değişmez.',
  'whiteboard.comments.hand': 'Panoyu kaydır',
  'whiteboard.comments.new': 'Yeni yorum',
  'whiteboard.comments.show': 'Yorumları panoda göster',
  'whiteboard.comments.done': 'Bitti',
  'whiteboard.comments.reopen': 'Yeniden aç',
  'whiteboard.comments.resolve': 'Çözüldü',
  'whiteboard.comments.reply': 'Yanıt yaz…',
  'whiteboard.comments.send': 'Gönder',
  'whiteboard.comments.now': 'şimdi',
  'whiteboard.comments.yesterday': 'Dün',
  'whiteboard.comments.failed': 'Yorum kaydedilemedi.',
};

export const guestTx = (key: string, fallback: string): string => WORDS[key] ?? fallback;

interface Hooks {
  /** Resolves true once the session has a name (asking for it if needed), false when the guest backs out. */
  ensureName: () => Promise<boolean>;
  /** The server no longer knows the session's name: ask again. */
  nameLost: () => void;
  /** A write was refused for the level: the page reloads its level (G4 path c). */
  levelMoved: () => void;
  /** The link closed. */
  closed: () => void;
}

interface CommentsDoc { comments?: unknown; rev?: unknown }

/** What a refused write tells the guest. */
function refusedLine(code: unknown): string {
  if (code === 'bad_comment') return 'Yorum 1 ile 2000 karakter arasında olmalı.';
  if (code === 'bad_place') return 'Bu yere yorum bırakılamıyor.';
  if (code === 'too_large') return 'Bu panonun yorumları doldu.';
  if (code === 'not_found') return 'Bu yorum artık yok.';
  return 'Yorum kaydedilemedi.';
}

/**
 * The guest's comments: read when `on` turns true, again when the poll reports a new comments rev
 * ({@link noteRev}); writes through `/__share/comments` behind the name.
 */
export function useGuestComments(on: boolean, hooks: Hooks) {
  const [comments, setComments] = useState<BoardComment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const rev = useRef<string | null>(null);
  const onRef = useRef(on);
  onRef.current = on;
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;

  const refresh = useCallback(async () => {
    if (!onRef.current) return;
    try {
      const r = await fetch('/__share/comments', { cache: 'no-store', credentials: 'same-origin' });
      if (!r.ok) return;
      const body = (await r.json()) as CommentsDoc;
      if (!onRef.current || !Array.isArray(body.comments)) return;
      rev.current = typeof body.rev === 'string' ? body.rev : null;
      setComments(body.comments as BoardComment[]);
      setLoaded(true);
    } catch { /* the next poll tries again */ }
  }, []);

  useEffect(() => {
    if (on) { void refresh(); return; }
    rev.current = null;
    setComments([]);
    setLoaded(false);
  }, [on, refresh]);

  /** A poll's comments rev: read again when it is not the one held. */
  const noteRev = useCallback((next: string | null) => {
    if (!onRef.current || next === null || next === rev.current) return;
    void refresh();
  }, [refresh]);

  const send = useCallback(async (path: string, payload: unknown): Promise<void> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!(await hooksRef.current.ensureName())) throw new Error('Yorum bırakmak için adını yaz.');
      let status = 0;
      let body: unknown = null;
      try {
        const r = await fetch(path, guestWriteInit('POST', payload));
        status = r.status;
        try { body = await r.json(); } catch { /* an edge page */ }
      } catch { /* the network */ }
      const outcome = commentWriteOutcome(status, body);
      if (outcome === 'saved') { await refresh(); return; }
      if (outcome === 'name') { hooksRef.current.nameLost(); continue; }
      if (outcome === 'level') { hooksRef.current.levelMoved(); throw new Error('Yetkin değişti.'); }
      if (outcome === 'closed') { hooksRef.current.closed(); throw new Error('Bu paylaşım kapandı.'); }
      if (outcome === 'refused') throw new Error(refusedLine((body as { error?: unknown } | null)?.error));
      throw new Error('Yorum kaydedilemedi, yeniden dene.');
    }
    throw new Error('Yorum bırakmak için adını yaz.');
  }, [refresh]);

  const add = useCallback((input: CommentPlace & { text: string }) => send('/__share/comments', input), [send]);
  const act = useCallback(async (id: string, action: CommentAction, text?: string) => {
    if (action === 'delete') throw new Error('Misafir yorum silemez.');
    await send(`/__share/comments/${encodeURIComponent(id)}`, text === undefined ? { action } : { action, text });
  }, [send]);

  return { comments, loaded, add, act, noteRev };
}
