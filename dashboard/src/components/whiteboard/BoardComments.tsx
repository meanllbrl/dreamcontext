import type { RefObject } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useI18n } from '../../context/I18nContext';
import { useBoardComments } from '../../hooks/useBoardComments';
import { useWbText, useWhiteboardHost } from './whiteboardHost';
import { CommentsLayer, type CommentsCanvasApi } from './CommentsLayer';

/**
 * The owner's board comments (whiteboard Tur 2, rapor §R2): the presentational
 * {@link CommentsLayer} fed by the dashboard's comments route, words and toast. A live link's
 * guest page runs the same layer with its own `/__share/comments` writes (wb-paylasim-yetki W2).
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
}

export function BoardComments({ slug, api, wrapRef, toolSlot, phone, ask }: Props) {
  const tx = useWbText();
  const { locale } = useI18n();
  const host = useWhiteboardHost();
  const { comments, add, act } = useBoardComments(slug);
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
    />
  );
}
