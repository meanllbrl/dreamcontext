export interface Note { id: string; ownerId: string; title: string; body: string; pinned: boolean; updatedAt: number; deletedAt?: number; shareToken?: string }

const notes = new Map<string, Note>();

export function createNote(ownerId: string, title: string, body = ''): Note {
  const note: Note = { id: crypto.randomUUID(), ownerId, title, body, pinned: false, updatedAt: Date.now() };
  notes.set(note.id, note);
  return note;
}

export function getNote(id: string): Note | undefined {
  const n = notes.get(id);
  return n && !n.deletedAt ? n : undefined;
}

export function listNotes(ownerId: string, page = 0, pageSize = 20): Note[] {
  const mine = [...notes.values()].filter((n) => n.ownerId === ownerId && !n.deletedAt)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  return mine.slice(page * pageSize, (page + 1) * pageSize);
}

export function deleteNote(id: string): void {
  const n = notes.get(id);
  if (n) n.deletedAt = Date.now();
}
