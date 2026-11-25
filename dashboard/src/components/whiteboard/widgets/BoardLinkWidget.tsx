import { useWhiteboardList } from '../../../hooks/useWhiteboards';
import { BoardThumb } from '../../../pages/whiteboards/BoardGallery';
import { isValidRefFor } from '../widgetModel';
import { useWbText, useWhiteboardHost } from '../whiteboardHost';
import { PageBody } from './KnowledgeWidget';
import { WidgetButton, WidgetFrame, WidgetNotice } from './WidgetFrame';
import type { WidgetProps } from './types';
import './pageCard.css';

/**
 * A link to another board of this project (whiteboard Tur 2 §R3, new): its small picture (the
 * All boards grid's, drawn near the screen and cached per board version), its name and where it
 * sits in the folders. Open (or a click once the card is active) shows that board. A board that
 * was deleted or renamed away says so, never a blank.
 */
export function BoardLinkWidget({ payload, active, size }: WidgetProps) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const ref = isValidRefFor('board', payload.ref) ? payload.ref : null;
  const list = useWhiteboardList();
  const board = ref ? list.data?.find((b) => b.slug === ref) : undefined;
  const title = board?.name || payload.title || ref || tx('whiteboard.kind.board', 'Board');
  const open = board && host.openBoard ? () => host.openBoard?.(board.slug) : undefined;

  let body;
  if (!ref) {
    body = <WidgetNotice tone="missing">{tx('whiteboard.widget.badRef', 'This widget has no valid reference.')}</WidgetNotice>;
  } else if (list.isLoading) {
    body = <WidgetNotice tone="loading">{tx('whiteboard.widget.loading', 'Loading…')}</WidgetNotice>;
  } else if (list.isError) {
    body = <WidgetNotice tone="error">{tx('whiteboard.widget.loadFailed', 'Could not load this.')}</WidgetNotice>;
  } else if (!board) {
    body = (
      <WidgetNotice tone="missing">
        {tx('whiteboard.boardLink.notFound', 'Board not found:')}&nbsp;<code>{payload.title || ref}</code>
      </WidgetNotice>
    );
  } else {
    const where = board.group ? board.group.split('/').join(' / ') : tx('whiteboard.explorer.noFolder', 'No folder');
    body = (
      <PageBody onOpen={open}>
        <div className={`wb-board-link wb-board-link--${size}`}>
          {size !== 's' && <span className="wb-board-link-pic"><BoardThumb board={board} /></span>}
          <span className="wb-board-link-text">
            <span className="wb-entity-title">{title}</span>
            <span className="wb-entity-meta">{where}</span>
          </span>
        </div>
      </PageBody>
    );
  }

  return (
    <WidgetFrame
      kind="board"
      title={board ? '' : title}
      active={active}
      size={size}
      actions={open && <WidgetButton onClick={open}>{tx('whiteboard.widget.open', 'Open')}</WidgetButton>}
    >
      {body}
    </WidgetFrame>
  );
}
