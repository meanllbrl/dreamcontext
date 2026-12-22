import { getNote, type Note } from './notes.js';

const byToken = new Map<string, string>();

export function shareNote(id: string): string {
  const note = getNote(id);
  if (!note) throw new Error('no such note');
  const token = Math.random().toString(36).slice(2, 8);
  note.shareToken = token;
  byToken.set(token, id);
  return token;
}

export function noteByShareToken(token: string): Note | undefined {
  const id = byToken.get(token);
  return id ? getNote(id) : undefined;
}
