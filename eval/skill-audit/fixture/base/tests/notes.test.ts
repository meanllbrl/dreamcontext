import { describe, expect, it } from 'vitest';
import { createNote, deleteNote, listNotes } from '../src/notes.js';

describe('notes', () => {
  it('lists pinned first', () => {
    const a = createNote('u1', 'a');
    const b = createNote('u1', 'b');
    b.pinned = true;
    expect(listNotes('u1')[0].id).toBe(b.id);
    deleteNote(a.id);
  });
});
