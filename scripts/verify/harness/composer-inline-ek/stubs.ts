/**
 * Runs before any dashboard module. `?face=phone` is the hands-free phone (glass face, the Mac's
 * phone listener, a streamed take); `?face=mac` is the desktop shell (every shell command refused,
 * so the take uses the page microphone and `/stt`). The microphone is Chromium's fake device.
 * `?stub=<ms>`: how long the stand-in Mac takes to write a take's words out. `?theme=dark|light`.
 * Picked, pasted and dropped files are kept here by name; the verify script serves them back
 * for `/api/agent/file` (a vite middleware), as the Mac would.
 */
const w = window as unknown as Record<string, unknown>;
const params = new URLSearchParams(location.search);
const face = params.get('face') === 'mac' ? 'mac' : 'phone';
localStorage.setItem('dreamcontext-theme', params.get('theme') === 'light' ? 'light' : 'dark');

if (face === 'phone') {
  document.body.dataset.phoneGlass = 'phone';
  const meta = document.createElement('meta');
  meta.name = 'dreamcontext-surface';
  meta.content = 'mac';
  document.head.appendChild(meta);
} else {
  w.__TAURI_INTERNALS__ = {
    invoke: async (cmd: string) => { throw new Error(`command ${cmd} not found`); },
    transformCallback: () => 0,
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  };
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
}

// `?shimMic=1`: Chromium's fake device does not open on every machine (getUserMedia hangs), so
// the microphone is a synthetic voice-like tone (a 180 Hz voice with a 4 Hz syllable swell), loud
// enough for the take's level gate. The words come from the stand-in Mac either way.
if (params.get('shimMic') === '1' && navigator.mediaDevices) {
  navigator.mediaDevices.getUserMedia = async () => {
    const ac = new AudioContext();
    const voice = ac.createOscillator();
    voice.type = 'sawtooth';
    voice.frequency.value = 180;
    const swell = ac.createOscillator();
    swell.frequency.value = 4;
    const depth = ac.createGain();
    depth.gain.value = 0.25;
    const amp = ac.createGain();
    amp.gain.value = 0.35;
    swell.connect(depth).connect(amp.gain);
    const out = ac.createMediaStreamDestination();
    voice.connect(amp).connect(out);
    voice.start();
    swell.start();
    return out.stream;
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WORDS = 'Menüdeki boşluk fazla, onu da düzelt.';
const REF = 'vt_' + '0123456789abcdef'.repeat(2);
const CHIP_REF = 'vt_' + 'c'.repeat(32);
const stubMs = Number(params.get('stub') ?? 3000);
const t = w as { __finishAt?: number; __bytes?: number; __chipTakes?: number; __stt?: number };
t.__chipTakes = 0;
t.__stt = 0;

const realFetch = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  if (!path.startsWith('/api/')) return realFetch(input, init);
  if (path.startsWith('/api/agent/capabilities')) return json({ dictation: true });
  // Dictation installed, as a set-up Mac answers (the mic's setup menu reads it).
  if (path.startsWith('/api/agent/voice/dictation')) {
    return json({
      installed: true, choice: { engine: 'local', model: 'small' }, engine: true, model: 'small', blocked: null, key: false,
      machine: { memGB: 16, chip: 'Apple M2' }, recommended: 'small', models: [{ id: 'small', downloadMB: 466, ramMB: 900, onDisk: true, fits: true }],
      brew: true, phase: 'done', received: 0, total: 0, error: null, pending: null,
    });
  }
  if (path.startsWith('/api/agent/voice/status')) return json({ pushToTalk: 'Alt+Space', pushToTalkMode: 'hold', speech: true, speechRate: 1, key: true });
  if (path.startsWith('/api/agent/drop')) {
    const name = decodeURIComponent(String((init?.headers as Record<string, string>)?.['X-Dreamcontext-Filename'] ?? 'photo.jpg'));
    await sleep(150);
    return json({ path: `/tmp/composer-inline-ek/${name}` });
  }
  if (path.startsWith('/api/agent/voice/chip-take')) { t.__chipTakes = (t.__chipTakes ?? 0) + 1; return json({ ref: CHIP_REF }); }
  if (path.startsWith('/api/agent/voice/stt')) {
    t.__stt = (t.__stt ?? 0) + 1;
    await sleep(stubMs);
    return json({ text: WORDS, take: REF });
  }
  if (path.startsWith('/api/agent/voice/take')) {
    if (path === '/api/agent/voice/take' && init?.method === 'POST') return json({ ref: REF });
    const chunk = /\/chunk\?at=(\d+)/.exec(path);
    if (chunk) {
      const len = (init?.body as Uint8Array | undefined)?.byteLength ?? 0;
      t.__bytes = Math.max(t.__bytes ?? 0, Number(chunk[1]) + len);
      return json({ bytes: t.__bytes });
    }
    const ms = Math.round(((t.__bytes ?? 0) / 32000) * 1000);
    if (path.endsWith('/finish')) { t.__finishAt = Date.now(); return json({ ref, state: 'transcribing', bytes: t.__bytes, ms, running: true }); }
    if (path === `/api/agent/voice/take/${REF}`) {
      if (!t.__finishAt || Date.now() - t.__finishAt < stubMs) return json({ ref: REF, state: 'transcribing', bytes: t.__bytes, ms, running: true });
      return json({ ref: REF, state: 'done', bytes: t.__bytes, ms, text: WORDS, quality: 'clean' });
    }
    return json({});
  }
  return json({});
}) as typeof fetch;
const ref = REF;
