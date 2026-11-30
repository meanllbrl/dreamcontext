// A stand-in recall worker for the lifecycle tests: speaks the real protocol (C1) with scripted
// behaviour per call. `args.do`: 'echo' (answer the pid), 'hang' (never answer), 'slow' (answer
// after args.ms), 'crash' (exit 1 now), 'long' (a long job reporting progress every args.beat ms
// for args.ms). FAKE_BUILD_ID sets the build id it reports; FAKE_NO_READY never says ready;
// FAKE_HANG_ALL never answers any call.
process.on('disconnect', () => { process.exit(0); });

const send = (m) => { if (process.connected) process.send(m); };

process.on('message', (m) => {
  if (m.t === 'shutdown') process.exit(0);
  if (m.t !== 'call') return;
  const a = m.args ?? {};
  if (process.env.FAKE_HANG_ALL) return; // a hung worker: no call ever answers
  switch (a.do) {
    case 'hang':
      return;
    case 'crash':
      process.exit(1);
      return;
    case 'slow':
      setTimeout(() => send({ t: 'result', id: m.id, ok: true, value: { pid: process.pid } }), a.ms);
      return;
    case 'long': {
      const beat = setInterval(() => send({ t: 'progress', id: m.id, value: { done: 1, total: 2 } }), a.beat);
      setTimeout(() => { clearInterval(beat); send({ t: 'result', id: m.id, ok: true, value: { pid: process.pid } }); }, a.ms);
      return;
    }
    default:
      send({ t: 'result', id: m.id, ok: true, value: { pid: process.pid, op: m.op } });
  }
});

// Keep the event loop alive while connected (an idle fake would otherwise exit on its own).
setInterval(() => {}, 60_000);

if (!process.env.FAKE_NO_READY) send({ t: 'ready', pid: process.pid, buildId: process.env.FAKE_BUILD_ID ?? null });
