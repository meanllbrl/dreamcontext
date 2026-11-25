import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  addTodoItem, editTodoItem, insertTodoItemAfter, moveTodoItem, newTodoItemId, removeTodoItem, toggleTodoItem,
} from '../widgetModel';
import { clipTodoItems, todoCapacity } from '../widgetSize';
import { useWbText, useWhiteboardHost } from '../whiteboardHost';
import { WidgetButton, WidgetFrame, WidgetNotice } from './WidgetFrame';
import type { WidgetProps } from './types';

/**
 * A checklist whose state lives in the board file, so an agent reading `whiteboard show --json`
 * sees exactly what the user ticked. Every edit goes through `commitWidget`, which builds the
 * new element with `newElementWith` (the version bumps, so the save and the merge see it) and
 * keeps this widget active in the same `updateScene`, so a second tick lands without a second
 * activating click.
 *
 * Inactive, it shows as many rows as its size holds and says "+N more" for the rest (A17);
 * active, the whole list scrolls, so every item can be ticked.
 *
 * Active, each item is written in place (whiteboard Tur 2 §R3, rapor d4): Enter adds the next
 * item below and moves into it, Backspace in an empty item removes it and steps back up, and
 * the grip drags an item to another place. Words are written to the board when the line is left
 * (Enter, a click elsewhere), not per keystroke, so undo steps are whole lines.
 */
export function TodoWidget({ elementId, payload, active, size, height }: WidgetProps) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const [draft, setDraft] = useState('');
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const items = payload.items ?? [];
  const doneCount = items.filter((it) => it.done).length;
  const title = payload.title || tx('whiteboard.kind.todo', 'Todo');
  const { shown, hidden } = active ? { shown: items, hidden: 0 } : clipTodoItems(items, todoCapacity(size, height));

  // The line Enter or Backspace moved to takes the caret once it is drawn.
  useEffect(() => {
    if (!focusId) return;
    const input = listRef.current?.querySelector<HTMLInputElement>(`input[data-item="${CSS.escape(focusId)}"]`);
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    setFocusId(null);
  }, [focusId, items]);

  const add = () => {
    const text = draft.trim();
    if (!text) return;
    host.commitWidget(elementId, (cur) => addTodoItem(cur, text));
    setDraft('');
  };
  /** The line being left: its words written, an empty one taken away. */
  const leave = (id: string) => {
    if (!edit || edit.id !== id) return;
    const text = edit.text;
    setEdit(null);
    const before = items.find((it) => it.id === id)?.text;
    if (!text.trim()) host.commitWidget(elementId, (cur) => removeTodoItem(cur, id));
    else if (text !== before) host.commitWidget(elementId, (cur) => editTodoItem(cur, id, text));
  };
  const onLineKey = (e: KeyboardEvent<HTMLInputElement>, id: string, index: number) => {
    const text = edit?.id === id ? edit.text : items[index]?.text ?? '';
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!text.trim()) return;
      const next = newTodoItemId();
      setEdit(null);
      host.commitWidget(elementId, (cur) => insertTodoItemAfter(editTodoItem(cur, id, text), id, next));
      setFocusId(next);
    } else if (e.key === 'Backspace' && text === '') {
      e.preventDefault();
      setEdit(null);
      host.commitWidget(elementId, (cur) => removeTodoItem(cur, id));
      const prev = items[index - 1];
      if (prev) setFocusId(prev.id);
    } else if (e.key === 'Escape') {
      (e.target as HTMLInputElement).blur();
    }
  };

  return (
    <WidgetFrame
      kind="todo"
      title={items.length ? `${title} · ${doneCount}/${items.length}` : title}
      active={active}
      size={size}
    >
      {items.length === 0 && !active && (
        <WidgetNotice tone="empty">{tx('whiteboard.todo.empty', 'No items yet.')}</WidgetNotice>
      )}
      {items.length > 0 && (
        <ul className="wb-todo-list" ref={listRef} onDragOver={(e) => { if (drag) e.preventDefault(); }}>
          {shown.map((it, index) => (
            <li
              key={it.id}
              className={`wb-todo-item${it.done ? ' is-done' : ''}${drag?.over === index && drag.id !== it.id ? ' is-drop' : ''}${drag?.id === it.id ? ' is-dragging' : ''}`}
              onDragOver={(e) => { if (!drag) return; e.preventDefault(); if (drag.over !== index) setDrag({ ...drag, over: index }); }}
              onDrop={(e) => {
                if (!drag) return;
                e.preventDefault();
                const id = drag.id;
                setDrag(null);
                host.commitWidget(elementId, (cur) => moveTodoItem(cur, id, index));
              }}
            >
              {active && (
                <span
                  className="wb-todo-grip"
                  draggable
                  title={tx('whiteboard.todo.drag', 'Drag to reorder')}
                  aria-hidden
                  onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', it.id); setDrag({ id: it.id, over: index }); }}
                  onDragEnd={() => setDrag(null)}
                >
                  <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor"><circle cx="2" cy="2" r="1" /><circle cx="6" cy="2" r="1" /><circle cx="2" cy="6" r="1" /><circle cx="6" cy="6" r="1" /><circle cx="2" cy="10" r="1" /><circle cx="6" cy="10" r="1" /></svg>
                </span>
              )}
              <input
                type="checkbox"
                checked={it.done}
                aria-label={it.text || tx('whiteboard.todo.item', 'Item')}
                onChange={() => host.commitWidget(elementId, (cur) => toggleTodoItem(cur, it.id))}
              />
              {active ? (
                <input
                  className="wb-todo-line"
                  data-item={it.id}
                  value={edit?.id === it.id ? edit.text : it.text}
                  placeholder={tx('whiteboard.todo.addPlaceholder', 'Add an item')}
                  onFocus={() => { if (edit?.id !== it.id) setEdit({ id: it.id, text: it.text }); }}
                  onChange={(e) => setEdit({ id: it.id, text: e.target.value })}
                  onBlur={() => leave(it.id)}
                  onKeyDown={(e) => onLineKey(e, it.id, index)}
                />
              ) : (
                <span className="wb-todo-text">{it.text}</span>
              )}
              {active && (
                <button
                  type="button"
                  className="wb-todo-remove"
                  aria-label={tx('whiteboard.todo.remove', 'Remove item')}
                  title={tx('whiteboard.todo.remove', 'Remove item')}
                  onClick={() => host.commitWidget(elementId, (cur) => removeTodoItem(cur, it.id))}
                >
                  ×
                </button>
              )}
            </li>
          ))}
          {hidden > 0 && (
            <li className="wb-todo-more">
              {tx('whiteboard.todo.more', '+{n} more').replace('{n}', String(hidden))}
            </li>
          )}
        </ul>
      )}
      {active && (
        <div className="wb-todo-add">
          <input
            className="wb-input"
            value={draft}
            placeholder={tx('whiteboard.todo.addPlaceholder', 'Add an item')}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
          />
          <WidgetButton onClick={add} disabled={!draft.trim()}>{tx('whiteboard.todo.add', 'Add')}</WidgetButton>
        </div>
      )}
      {active && items.length > 0 && (
        <p className="wb-todo-hint">{tx('whiteboard.todo.keysHint', 'Enter adds an item · Backspace on an empty one removes it')}</p>
      )}
    </WidgetFrame>
  );
}
