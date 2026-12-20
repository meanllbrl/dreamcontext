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
  if (path.startsWith('/api/agent/drop')) {
    // What the stand-in Mac received, part by part (`__drops`, read by phone-mic-video.mjs).
    const h = (init?.headers ?? {}) as Record<string, string>;
    const b = init?.body as { size?: number; byteLength?: number } | undefined;
    ((w.__drops ??= []) as { name: string; bytes: number }[]).push({ name: decodeURIComponent(String(h['X-Dreamcontext-Filename'] ?? '')), bytes: b?.size ?? b?.byteLength ?? 0 });
  }
  if (path.startsWith('/api/agent/drop')) return json({ path: `/tmp/phone-drop/${decodeURIComponent(String((init?.headers as Record<string, string>)?.['X-Dreamcontext-Filename'] ?? 'photo.jpg'))}` });
  // `?mac=1`: a long take streams to the real (scratch) Mac the verify script proxies to.
  if (params.get('mac') === '1' && path.startsWith('/api/agent/voice/take')) return realFetch(input, init);
  // `?stub=<ms>`: a stand-in Mac for a streamed take whose words take <ms> to come out (the
  // voice-send-first check); `&garble=1` answers "not understood". `__takeDone` is when they did.
  const stubMs = Number(params.get('stub') ?? NaN);
  if (Number.isFinite(stubMs) && path.startsWith('/api/agent/voice/take')) {
    const ref = 'vt_' + '0123456789abcdef'.repeat(2);
    const t = w as { __finishAt?: number; __takeDone?: number; __bytes?: number };
    if (path === '/api/agent/voice/take' && init?.method === 'POST') return json({ ref });
    const chunk = /\/chunk\?at=(\d+)/.exec(path);
    if (chunk) {
      const len = (init?.body as Uint8Array | undefined)?.byteLength ?? 0;
      t.__bytes = Math.max(t.__bytes ?? 0, Number(chunk[1]) + len);
      return json({ bytes: t.__bytes });
    }
    const ms = Math.round(((t.__bytes ?? 0) / 32000) * 1000);
    if (path.endsWith('/finish')) { t.__finishAt = Date.now(); return json({ ref, state: 'transcribing', bytes: t.__bytes, ms, running: true }); }
    if (path === `/api/agent/voice/take/${ref}`) {
      if (!t.__finishAt || Date.now() - t.__finishAt < stubMs) return json({ ref, state: 'transcribing', bytes: t.__bytes, ms, running: true });
      t.__takeDone = t.__takeDone ?? Date.now();
      return json(params.get('garble') === '1'
        ? { ref, state: 'done', bytes: t.__bytes, ms, garbled: true, heard: 'Nei þurfum það í skanki' }
        : { ref, state: 'done', bytes: t.__bytes, ms, text: 'Ne durumdayız, nasıl gidiyor? Ses kaydı önce gitsin.', quality: 'clean' });
    }
    return json({});
  }
  if (path.startsWith('/api/agent/voice/stt')) { (w as { __stt: number }).__stt += 1; return new Promise<Response>(() => {}); }
  return json({});
}) as typeof fetch;
