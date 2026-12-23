import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useApi } from '../../../context/VaultContext';
import type { ApiClient } from '../../../api/client';
import { isMacPhoneSurface } from '../../../lib/phoneSurface';
import { revealPath, useClickablePaths, useCopyableCodeBlocks, useInlineMedia } from './chatEntities';
import { InlineAudioPortals } from './AgentAudio';
import './cards.css';

/** Ask the server to serve one file; true when it may be now. */
function grantFile(api: ApiClient, path: string): Promise<boolean> {
  // The hands-free phone grants itself one file, for this device only (its own route); the
  // desktop's grant is the owner's consent for the Mac's own screen and is laptop-only.
  return api.post(isMacPhoneSurface() ? '/agent/phone-grant' : '/agent/grant', { path }).then(() => true, () => false);
}

/**
 * An agent's answer, read the same wherever an agent talks (owner 2026-12-23): the chat, a Threads
 * post, an AI Team member's chat. One reading style (`.answer-prose`, cards.css) and one behaviour:
 * code with its Copy bar, a named picture, clip or sound as itself, a path as a chip that opens.
 * Files are read from the project in scope (`AppApiScope`). `children` is the markdown.
 *
 * `reading` is the chat's reading size on a surface outside the transcript (which sets it itself).
 */
export function AnswerBody({ className, reading = false, session, onOpenFile, children }: {
  className?: string;
  reading?: boolean;
  /** The chat session the answer was written in (its worktree resolves the paths). */
  session?: string;
  onOpenFile?: (path: string) => void;
  children: ReactNode;
}) {
  const api = useApi();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useCopyableCodeBlocks(bodyRef);
  const audioSlots = useInlineMedia(bodyRef, { onOpen: onOpenFile, onReveal: (path) => revealPath(api, path, 'auto', session), onGrant: (path) => grantFile(api, path), session });
  useClickablePaths(bodyRef, (path) => onOpenFile?.(path));
  return (
    <div className={['answer-prose', reading && 'answer-reading', className].filter(Boolean).join(' ')} ref={bodyRef}>
      {children}
      <InlineAudioPortals slots={audioSlots} />
    </div>
  );
}

/**
 * Files that came BESIDE an answer (a Threads post's attachments), drawn by the same pass that
 * draws the ones named in it: a clip and a sound play in place, a file that cannot be read gets the
 * chat's own card that says so.
 */
export function AnswerMedia({ paths, onOpenFile }: { paths: readonly string[]; onOpenFile?: (path: string) => void }) {
  const api = useApi();
  const ref = useRef<HTMLDivElement | null>(null);
  const key = paths.join('\n');
  // The links are put in by hand, BEFORE the media pass below replaces them: React must not own a
  // node that another pass swaps out. A layout effect, so no frame shows the bare link.
  useLayoutEffect(() => {
    ref.current?.replaceChildren(...key.split('\n').filter(Boolean).map((path) => {
      const a = document.createElement('a');
      a.setAttribute('href', path);
      return a;
    }));
  }, [key]);
  const audioSlots = useInlineMedia(ref, { onOpen: onOpenFile, onReveal: (path) => revealPath(api, path, 'auto'), onGrant: (path) => grantFile(api, path) });
  return (
    <>
      <div className="answer-media" ref={ref} />
      <InlineAudioPortals slots={audioSlots} />
    </>
  );
}
