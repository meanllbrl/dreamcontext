import { useMemo, type ComponentProps } from 'react';
import type { ExcalidrawEmbeddableElement, NonDeleted } from '@excalidraw/excalidraw/element/types';
import ExcalidrawCanvas from '../core/ExcalidrawCanvas';
import { WidgetSlot } from './WhiteboardCanvas';
import { isWidgetLink } from './widgetModel';
import { widgetSlotProps } from './widgetSlot';
import { BoardDesignContext } from './BoardDesignContext';
import { boardLibraryRefs, nextBoardDesign } from './boardDesign';
import { useBoardLibraries } from '../../hooks/useBoardLibraries';
import { themeFromOfText, withThemeFrom, type DesignElementLike } from '../../lib/whiteboardDesign';

/**
 * A whiteboard drawn read-only (a Super stage card, a board in the chat, its full screen): the
 * read-only canvas, with the board's widgets drawn by the same slot the Whiteboards page uses.
 * Without it every widget is an empty embeddable box (owner 2026-10-28: "the widgets do not
 * load in the card"). Lazy-loaded like both canvases it joins.
 *
 * Read-only for real: a widget is always drawn INACTIVE. Excalidraw activates an embeddable on
 * a centre click even in view mode, and an active note, todo, wiki or HTML card opens its
 * editor — whose save would go to the default host's no-op `commitWidget` and be lost without
 * a word. Inactive, no widget shows an edit control; the board is edited on its own page.
 */
export const READ_EMBEDS = {
  validateEmbeddable: isWidgetLink,
  renderEmbeddable: (element: NonDeleted<ExcalidrawEmbeddableElement>) => <WidgetSlot {...widgetSlotProps(element, false)} />,
};

type Props = Omit<ComponentProps<typeof ExcalidrawCanvas>, 'embeds'> & {
  /** The board's own slug when known: a `<slug>/x` ref on it is local (D5). */
  boardSlug?: string | null;
  /** The board file's text: its frontmatter `theme-from` is the board its design themes come from (atomik zincir). */
  fileText?: string | null;
};

export default function WhiteboardReadCanvas({ boardSlug = null, fileText = null, ...props }: Props) {
  const themeFrom = useMemo(() => (fileText ? themeFromOfText(fileText) : null), [fileText]);
  const elements = useMemo(() => withThemeFrom(props.elements as readonly DesignElementLike[], themeFrom), [props.elements, themeFrom]);
  // The board's design (C6) from the elements it draws, with the libraries it uses: a read view
  // never edits, so once per scene and once per library state.
  const libs = useBoardLibraries(useMemo(() => boardLibraryRefs(elements, boardSlug), [elements, boardSlug]), boardSlug);
  const design = useMemo(() => nextBoardDesign(null, elements, libs, boardSlug), [elements, libs, boardSlug]);
  return (
    <BoardDesignContext.Provider value={design}>
      <ExcalidrawCanvas {...props} embeds={READ_EMBEDS as ComponentProps<typeof ExcalidrawCanvas>['embeds']} />
    </BoardDesignContext.Provider>
  );
}
