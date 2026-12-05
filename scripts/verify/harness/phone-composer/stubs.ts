/**
 * Runs before any dashboard module: the page is the hands-free phone (the surface meta in
 * index.html, the glass switch on <body>), the Mac has dictation, and the few routes the composer
 * asks for are answered here. The microphone is Chromium's fake device (the verify script).
 * `?theme=dark|light`. `/api/agent/voice/stt` is held open (the take stays "transcribing").
 */
const w = window as unknown as Record<string, unknown>;
const params = new URLSearchParams(location.search);
localStorage.setItem('dreamcontext-theme', params.get('theme') === 'light' ? 'light' : 'dark');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const realFetch = window.fetch.bind(window);
w.__stt = 0;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  if (!path.startsWith('/api/')) return realFetch(input, init);
  if (path.startsWith('/api/agent/capabilities')) return json({ dictation: true });
  if (path.startsWith('/api/agent/drop')) return json({ path: `/tmp/phone-drop/${decodeURIComponent(String((init?.headers as Record<string, string>)?.['X-Dreamcontext-Filename'] ?? 'photo.jpg'))}` });
  // `?mac=1`: a long take streams to the real (scratch) Mac the verify script proxies to.
  if (params.get('mac') === '1' && path.startsWith('/api/agent/voice/take')) return realFetch(input, init);
  if (path.startsWith('/api/agent/voice/stt')) { (w as { __stt: number }).__stt += 1; return new Promise<Response>(() => {}); }
  return json({});
}) as typeof fetch;
