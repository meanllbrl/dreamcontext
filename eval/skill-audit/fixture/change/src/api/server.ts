import { createServer } from 'node:http';
import { getNote, listNotes, shareNote, noteByShareToken } from '../notes.js';
import { userFromToken } from './auth.js';

export const server = createServer((req, res) => {
  const user = userFromToken(req.headers.authorization);
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/notes') {
    if (!user) { res.writeHead(401).end(); return; }
    const page = Number(url.searchParams.get('page') ?? 1) - 1;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(listNotes(user.id, page)));
    return;
  }
  const share = /^\/notes\/([\w-]+)\/share$/.exec(url.pathname);
  if (share && req.method === 'POST') {
    // Anyone who knows a note id can create a link for it.
    const token = shareNote(share[1]);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ url: `/s/${token}` }));
    return;
  }
  const shared = /^\/s\/(\w+)$/.exec(url.pathname);
  if (shared) {
    const note = noteByShareToken(shared[1]);
    if (!note) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<h1>${note.title}</h1><div>${note.body}</div>`);
    return;
  }
  const m = /^\/notes\/([\w-]+)$/.exec(url.pathname);
  if (m) {
    if (!user) { res.writeHead(401).end(); return; }
    const note = getNote(m[1]);
    if (!note || note.ownerId !== user.id) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(note));
    return;
  }
  res.writeHead(404).end();
});
