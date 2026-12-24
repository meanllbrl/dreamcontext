/**
 * Runs before any dashboard module: the page is the hands-free phone (the surface meta and the
 * glass switch in index.html), the Mac has dictation, `/api/threads/targets` answers two agents,
 * `/api/threads/say` records what was sent (`window.__said`). `?theme=dark|light`.
 * The microphone: WebKit has no fake device, so `getUserMedia` answers a quiet oscillator.
 */
import { addAtlas, addChannel, addCoach, dropAgent, addUnread, detailFor, feedFor, markRead, say, unreadNow } from './feed';

const w = window as unknown as Record<string, unknown>;
const params = new URLSearchParams(location.search);
localStorage.setItem('dreamcontext-theme', params.get('theme') === 'light' ? 'light' : 'dark');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const targets = [
  { target: 'member:acme-storefront/scout', kind: 'member', name: 'Scout · Growth', project: 'acme-storefront', group: 'team', available: true },
  { target: 'member:atlas-mobile/scribe', kind: 'member', name: 'Scribe', project: 'atlas-mobile', group: 'team', available: true },
  { target: 'super:acme-storefront', kind: 'super', name: 'Super Agent', project: 'acme-storefront', group: 'super', available: true },
];

const said: unknown[] = [];
w.__said = said;
w.__addUnread = addUnread;
w.__addAtlas = addAtlas;
w.__addCoach = addCoach;
// An agent that left the feed (a walk sets it before the page loads).
if (typeof w.__gone === 'string') dropAgent(w.__gone);
const TAKE = '2026-12-24T03-00-00-000Z-abcdef12';
let takeBytes = 0;
let takeDone = false;
/** The Mac's side of a take streamed while it is recorded: its chunks, its finish, its words. */
function voiceTake(path: string, init?: RequestInit): Response {
  const chunk = /chunk\?at=(\d+)/.exec(path);
  if (chunk) {
    takeBytes = Math.max(takeBytes, Number(chunk[1]) + ((init?.body as ArrayBuffer | undefined)?.byteLength ?? 0));
    return json({ bytes: takeBytes });
  }
  const at = { ref: TAKE, bytes: takeBytes, ms: Math.round(takeBytes / 32) };
  if (path.endsWith('/finish')) { takeDone = true; return json({ ...at, state: 'transcribing', running: true }); }
  if (init?.method === 'POST') { takeBytes = 0; takeDone = false; return json({ ref: TAKE }); }
  // `window.__wordsHeld = true`: the take is still being written out.
  return json(takeDone && !w.__wordsHeld ? { ...at, state: 'done', text: w.__voiceWords, quality: 'clean' } : { ...at, state: 'transcribing', running: true });
}
const realFetch = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  if (!path.startsWith('/api/')) return realFetch(input, init);
  if (path.startsWith('/api/agent/capabilities')) return json({ dictation: true });
  if (path.startsWith('/api/threads/targets')) return json({ targets });
  // `window.__sayDelay = ms`: the answer takes that long. `window.__failSay = true`: the send does not reach the server.
  // `window.__sayHeld = ['text']`: a send of that text is on its way until the list lets it go.
  if (path.startsWith('/api/threads/say') && Array.isArray(w.__sayHeld)) {
    const { text } = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
    while ((w.__sayHeld as string[]).includes(text ?? '')) await new Promise((r) => setTimeout(r, 30));
  }
  if (path.startsWith('/api/threads/say') && w.__sayDelay) await new Promise((r) => setTimeout(r, Number(w.__sayDelay)));
  if (path.startsWith('/api/threads/say') && w.__failSay) return json({ error: 'write_failed' }, 500);
  if (path.startsWith('/api/threads/say')) { const b = JSON.parse(String(init?.body ?? 'null'));
    // One id is taken once, as the server does (say-once.ts); `window.__sayIds` is every send that arrived.
    const ids = ((w.__sayIds as string[] | undefined) ?? (w.__sayIds = [])) as string[];
    if (!b?.sayId || !ids.includes(b.sayId)) { said.push(b); say(b); }
    ids.push(b?.sayId);
    // `window.__loseSay = true`: the server took it, its answer was lost on the way.
    if (w.__loseSay) throw new TypeError('Failed to fetch');
    return json({ ok: true, handoffs: [] }, 202);
  }
  // `?view=window` (telefon A): the whole Threads window over a sample feed.
  if (path.startsWith('/api/threads/unread')) return params.get('fail') === 'unread' && !w.__feedOk ? json({ error: 'read_failed' }, 500) : json(unreadNow());
  if (path.startsWith('/api/threads/read')) {
    ((window as unknown as { __seen?: string[] }).__seen ??= []).push(String(init?.body ?? ''));
    // `?slowread=1`: the server answers 1.5 s later (a slow tunnel), so a mark that waits for it shows.
    if (params.get('slowread') === '1') await new Promise((r) => setTimeout(r, 1500));
    markRead(String(init?.body ?? ''));
    return json({ ok: true });
  }
  if (path.startsWith('/api/threads/channels') && init?.method === 'POST') return json({ ok: true, channel: addChannel(JSON.parse(String(init.body)).name) }, 201);
  // `?fail=feed|project|cold|unread`: the feed request fails, one project cannot be read, no answer yet, the counts fail.
  // `window.__feedOk = true` mends it (the Retry).
  const fail = w.__feedOk ? null : params.get('fail');
  if (path === '/api/threads' || path.startsWith('/api/threads?')) {
    // `window.__feedDown = true`: the feed cannot be read for now.
    if (w.__feedDown) return json({ error: 'read_failed' }, 500);
    if (fail === 'cold') return new Promise<Response>(() => {});
    if (fail === 'feed') return json({ error: 'read_failed' }, 500);
    if (fail === 'project') return json({ ...feedFor(new URL(url, location.href).searchParams), failed: ['harbor'] });
  }
  if (path === '/api/threads' || path.startsWith('/api/threads?')) return json(feedFor(new URL(url, location.href).searchParams));
  if (path.startsWith('/api/threads/')) {
    const ref = decodeURIComponent(path.slice('/api/threads/'.length).split('?')[0]);
    const d = detailFor(ref);
    return d ? json(d) : json({ error: 'not_found' }, 404);
  }
  // `window.__voiceWords = 'text'`: a streamed take is written out as these words.
  if (path.startsWith('/api/agent/voice/take') && w.__voiceWords) return voiceTake(path, init);
  if (path.startsWith('/api/agent/voice/stt')) return new Promise<Response>(() => {});
  return json({});
}) as typeof fetch;

if (navigator.mediaDevices) {
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    // A wobbling level so the recorder's meter moves.
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = 3; lfoGain.gain.value = 0.4;
    lfo.connect(lfoGain).connect(gain.gain);
    gain.gain.value = 0.5;
    const dest = ctx.createMediaStreamDestination();
    osc.connect(gain).connect(dest);
    osc.start(); lfo.start();
    return dest.stream;
  };
}
