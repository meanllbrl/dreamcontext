/**
 * The desktop shell for a page in a plain browser, as an init script (`addInitScript(macMicShell,
 * windowLabel)`): the Tauri bus and a microphone with the rules of `desktop/src-tauri/src/mic.rs`
 * over a synthetic tone, never this Mac's microphone. One open take; a press by another owner sets
 * it aside; a take let go of ends in one rest file, written by the script's `__rest(name, base64)`.
 * `__mic` is its state, `__chord` the global hotkey, `__quit()` what quitting the app does.
 */
export const macMicShell = (label) => {
  const handlers = new Map();
  let seq = 0;
  const RATE = 48_000;
  const m = { calls: [], seatDelayMs: 0, beginDelayMs: 0, next: 1, open: null, takes: new Map(), gum: 0 };
  window.__mic = m;
  const gum = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
  if (gum) navigator.mediaDevices.getUserMedia = (c) => { m.gum += 1; return gum(c); };
  const start = (claimed) => { const t = { id: m.next++, at: Date.now(), claimed, recording: true, total: 0, gone: 0 }; m.takes.set(t.id, t); m.open = t; return t; };
  const now = (t) => { if (t.recording) { t.wall = Date.now() - t.at; t.total = Math.round((t.wall / 1000) * RATE); } return t.total; };
  const end = (t) => { now(t); t.recording = false; if (m.open === t) m.open = null; };
  const wave = (i) => (i < RATE * 0.3 ? 0.0003 * Math.sin(i * 12.9898) : 0.03 * Math.sin((2 * Math.PI * 220 * i) / RATE));
  const find = (id) => { const t = m.takes.get(id); if (!t) throw new Error('no such take'); return t; };
  const samples = (v, at, from, n) => { for (let i = 0; i < n; i++) v.setFloat32(at + i * 4, wave(from + i), true); };
  /** What the store holds of it is forgotten; where the rest belongs is remembered. */
  const note = (t, a) => { if (a.takeRef && a.ack >= t.gone) { t.gone = a.ack; t.place = { ref: a.takeRef, at: a.at ?? 0 }; } };
  /** `let_go`: the microphone off, what is missing in one rest file, the entry dropped. */
  const letGo = async (t) => {
    end(t);
    m.takes.delete(t.id);
    if (!t.place || !window.__rest) return;
    const n = t.total - t.gone;
    const v = new DataView(new ArrayBuffer(16 + n * 4));
    v.setUint32(0, RATE, true);
    v.setBigUint64(8, BigInt(t.place.at), true);
    samples(v, 16, t.gone, n);
    const b = new Uint8Array(v.buffer);
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    await window.__rest(`${t.place.ref}.${t.place.at}.f32`, btoa(s));
  };
  window.__quit = async () => { for (const t of [...m.takes.values()]) await letGo(t); };
  const drop = (event, id) => { handlers.get(event)?.delete(id); };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: drop };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label }, currentWebview: { windowLabel: label, label } },
    transformCallback: (cb) => { const id = ++seq; window[`_${id}`] = cb; return id; },
    invoke: async (cmd, a) => {
      if (cmd === 'plugin:event|listen') {
        if (!handlers.has(a.event)) handlers.set(a.event, new Set());
        handlers.get(a.event).add(a.handler);
        return a.handler;
      }
      if (cmd === 'plugin:event|unlisten') { drop(a.event, a.eventId); return null; }
      if (cmd.startsWith('mic_take_') && cmd !== 'mic_take_read') m.calls.push(cmd.slice(9));
      if (cmd === 'mic_page_loaded') return null;
      if (cmd === 'mic_take_begin') {
        if (m.beginDelayMs) await new Promise((r) => setTimeout(r, m.beginDelayMs));
        if (m.open?.claimed && m.open.owner !== a.owner) end(m.open);
        const t = m.open ?? start(true);
        t.claimed = true;
        t.owner = a.owner;
        if (a.takeRef) t.place = { ref: a.takeRef, at: a.at ?? 0 };
        return { id: t.id, sinceMs: Date.now() - t.at };
      }
      if (cmd === 'mic_take_cancel') {
        if (a?.id == null) { if (m.open && !m.open.claimed) { m.takes.delete(m.open.id); m.open = null; } return null; }
        const t = m.takes.get(a.id);
        if (t) { end(t); m.takes.delete(a.id); }
        return null;
      }
      if (cmd === 'mic_take_keep') {
        const t = find(a.id);
        end(t);
        note(t, a);
        if (!t.place) throw new Error('the store has no such take yet');
        await letGo(t);
        return null;
      }
      if (cmd === 'mic_take_read') {
        const t = find(a.id);
        if (a.stop) end(t);
        note(t, a);
        const from = Math.max(a.from, t.gone);
        const n = Math.max(0, Math.min(now(t) - from, RATE * 10));
        const v = new DataView(new ArrayBuffer(32 + n * 4));
        [RATE, 30, 45, t.wall, t.recording ? 0 : 1, 0, from, 0].forEach((x, i) => v.setUint32(i * 4, x, true));
        samples(v, 32, from, n);
        return v.buffer;
      }
      if (cmd === 'mic_take_end') {
        const t = find(a.id);
        end(t);
        m.takes.delete(a.id);
        const v = new DataView(new ArrayBuffer(16 + t.total * 4));
        [RATE, 30, 45, t.wall].forEach((x, i) => v.setUint32(i * 4, x, true));
        samples(v, 16, 0, t.total);
        return v.buffer;
      }
      if (cmd === 'plugin:window|is_visible' && m.seatDelayMs) await new Promise((r) => setTimeout(r, m.seatDelayMs));
      if (cmd === 'plugin:window|outer_position') return { x: 0, y: 0 };
      if (cmd === 'plugin:window|scale_factor') return 1;
      return null;
    },
  };
  window.__fire = (event, payload) => {
    for (const id of [...(handlers.get(event) ?? [])]) window[`_${id}`]?.({ event, id: 0, payload });
  };
  // The Carbon edge, in the shell's order: the microphone, the keys, then the page.
  window.__chord = (state, keys = { lock: '\u2191', cancel: true }) => {
    if (state === 'pressed') { if (!m.open) start(false); }
    window.__fire('assistant://hotkey', { state });
    window.__fire('assistant://take-keys', state === 'pressed' ? keys : { lock: null, cancel: false });
  };
  setInterval(() => { if (m.open) window.__fire('mic://level', 0.02 + 0.03 * Math.abs(Math.sin(Date.now() / 90))); }, 60);
};
