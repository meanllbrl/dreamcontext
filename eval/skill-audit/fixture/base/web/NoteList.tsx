import { useEffect, useState } from 'react';
import type { Note } from '../src/notes.js';

export function NoteList({ token }: { token: string }) {
  const [notes, setNotes] = useState<Note[]>([]);
  useEffect(() => {
    fetch('/notes', { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()).then(setNotes);
  }, [token]);
  return (
    <ul className="note-list">
      {notes.map((n) => <li key={n.id}>{n.title}</li>)}
    </ul>
  );
}
