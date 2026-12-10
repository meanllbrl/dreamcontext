// talimat-yuku D8: the context-ceiling replay (method of _dream_context/inbox/context-ceiling-research,
// replay.js) re-run on the last 400 Opus 5.5 dreamcontext sessions, transcript-only, $0.
// Usage: node d8-replay.cjs [N=400]
const fs = require('fs'), path = require('path'), os = require('os');
const N = Number(process.argv[2] || 400);
const MODEL = 'claude-opus-5-5';
const roots = [path.join(os.homedir(), '.claude', 'projects')];
const acc = path.join(os.homedir(), '.dreamcontext', 'claude-accounts');
if (fs.existsSync(acc)) for (const a of fs.readdirSync(acc)) roots.push(path.join(acc, a, 'projects'));

const files = [];
const seenIds = new Set();
for (const r of roots) {
  if (!fs.existsSync(r)) continue;
  for (const d of fs.readdirSync(r)) {
    if (!/dreamcontext/.test(d)) continue;
    const dir = path.join(r, d);
    let names; try { names = fs.readdirSync(dir); } catch { continue; }
    for (const f of names) {
      if (!f.endsWith('.jsonl') || seenIds.has(f)) continue;
      const p = path.join(dir, f);
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (st.size < 20000) continue;
      seenIds.add(f);
      files.push({ p, f, mtime: st.mtimeMs, child: /claude-worktrees/.test(d) });
    }
  }
}
files.sort((a, b) => b.mtime - a.mtime);

function scan(p) {
  let lines; try { lines = fs.readFileSync(p, 'utf8').split('\n'); } catch { return null; }
  const seen = new Set(); const calls = []; let opus = 0, other = 0;
  for (const l of lines) {
    if (!l || l.indexOf('"usage"') < 0) continue; let o; try { o = JSON.parse(l); } catch { continue; }
    if (o.type !== 'assistant' || !o.message || !o.message.usage || o.isSidechain) continue;
    const id = o.message.id || o.requestId; if (!id || seen.has(id)) continue; seen.add(id);
    if (o.message.model === MODEL) opus++; else other++;
    const u = o.message.usage;
    const cr = u.cache_read_input_tokens || 0, cc = u.cache_creation_input_tokens || 0, inp = u.input_tokens || 0;
    calls.push({ ts: o.timestamp, ctx: inp + cc + cr, cr, cc, inp, out: u.output_tokens || 0 });
  }
  if (calls.length < 5 || opus < other) return null;
  calls.sort((a, b) => new Date(a.ts) - new Date(b.ts));
  return calls;
}

const sessions = [];
for (const x of files) {
  if (sessions.length >= N) break;
  const calls = scan(x.p);
  if (calls) sessions.push({ ...x, calls });
}

const P = { read: 0.5 / 1e6, write: 10 / 1e6, fresh: 5 / 1e6, out: 25 / 1e6 };
const BASE = 45500, HANDOFF_OUT = 3000, SUMMARY_OUT = 15000, POST_COMPACT = 25000;

function actual(ss) {
  const A = { read: 0, write: 0, fresh: 0, out: 0, calls: 0 };
  for (const s of ss) for (const c of s.calls) { A.read += c.cr; A.write += c.cc; A.fresh += c.inp; A.out += c.out; A.calls++; }
  return { ...A, cost: A.read * P.read + A.write * P.write + A.fresh * P.fresh + A.out * P.out, inTok: A.read + A.write + A.fresh };
}
function replay(ss, mode, cap, reorientTokens = 30000, reorientCalls = 6) {
  let read = 0, write = 0, out = 0, resets = 0;
  for (const s of ss) {
    let ctx = BASE; write += BASE; let justReset = true;
    for (let i = 0; i < s.calls.length; i++) {
      const c = s.calls[i];
      const d = i === 0 ? 0 : Math.max(0, Math.min(c.ctx - s.calls[i - 1].ctx, 400000));
      const rewrite = c.cc > 50000 ? Math.min(c.cc, ctx) : 0;
      if (!justReset && ctx + d > cap) {
        if (mode === 'restart') {
          read += ctx; out += HANDOFF_OUT; resets++;
          ctx = BASE; write += BASE;
          for (let k = 0; k < reorientCalls; k++) { const ch = reorientTokens / reorientCalls; read += ctx; write += ch; out += 600; ctx += ch; }
        } else { read += ctx; out += SUMMARY_OUT; resets++; ctx = POST_COMPACT; write += POST_COMPACT; }
        justReset = true;
      }
      read += ctx; write += d + rewrite; out += c.out; ctx += d; justReset = false;
    }
  }
  return { cap, mode, inTok: read + write, cost: read * P.read + write * P.write + out * P.out, resets };
}

function report(label, ss) {
  const A = actual(ss);
  const maxes = ss.map((s) => Math.max(...s.calls.map((c) => c.ctx)));
  const grown = replay(ss, 'compact', 1000000);
  console.log(`\n=== ${label}: ${ss.length} sessions, ${A.calls} calls; max ctx > 200k: ${maxes.filter((m) => m > 200000).length}, > 300k: ${maxes.filter((m) => m > 300000).length}, > 500k: ${maxes.filter((m) => m > 500000).length}`);
  console.log(`ACTUAL: in ${(A.inTok / 1e6).toFixed(0)}M tok, read share ${(100 * A.read / A.inTok).toFixed(1)}%, $${A.cost.toFixed(0)}; grow to 1M (compact@1000k): in ${(grown.inTok / 1e6).toFixed(0)}M, $${grown.cost.toFixed(0)}`);
  console.log('cap\trestart $\trestart in(M)\tcompact $\tcompact in(M)\tvs 1M in (restart)\tvs 1M $ (restart)');
  const rows = [];
  for (let cap = 100000; cap <= 650000; cap += 50000) {
    const r = replay(ss, 'restart', cap), c = replay(ss, 'compact', cap);
    rows.push({ cap, r, c });
    console.log([`${cap / 1000}k`, r.cost.toFixed(0), (r.inTok / 1e6).toFixed(0), c.cost.toFixed(0), (c.inTok / 1e6).toFixed(0), (grown.inTok / r.inTok).toFixed(2) + 'x', (grown.cost / r.cost).toFixed(2) + 'x'].join('\t'));
  }
  const best = rows.reduce((a, b) => (b.r.cost < a.r.cost ? b : a));
  const bestC = rows.reduce((a, b) => (b.c.cost < a.c.cost ? b : a));
  const flat = rows.filter((x) => x.r.cost <= best.r.cost * 1.02).map((x) => x.cap / 1000 + 'k');
  console.log(`optimum restart: ${best.cap / 1000}k ($${best.r.cost.toFixed(0)}), within 2%: ${flat.join(', ')}; optimum compact: ${bestC.cap / 1000}k`);
  console.log(`multiple at optimum vs growing to 1M: input tokens ${(grown.inTok / best.r.inTok).toFixed(2)}x, dollars ${(grown.cost / best.r.cost).toFixed(2)}x`);
  for (const cap of [250000, 300000, 400000, 650000]) {
    const r = rows.find((x) => x.cap === cap);
    if (r) console.log(`  restart@${cap / 1000}k vs 1M: input ${(grown.inTok / r.r.inTok).toFixed(2)}x, $ ${(grown.cost / r.r.cost).toFixed(2)}x`);
  }
}

console.log(`files considered: ${files.length}; Opus 5.5 sessions taken: ${sessions.length}; newest ${new Date(sessions[0]?.mtime).toISOString()}, oldest ${new Date(sessions[sessions.length - 1]?.mtime).toISOString()}`);
report('ALL', sessions);
// The nudge speaks to a session ALREADY past its threshold: the multiple for those sessions only.
console.log('\n=== sessions that crossed the threshold: grow to 1M vs restart at the threshold ===');
for (const cap of [200000, 250000, 300000, 400000, 650000]) {
  const past = sessions.filter((s) => Math.max(...s.calls.map((c) => c.ctx)) > cap);
  if (!past.length) { console.log(`${cap / 1000}k: none`); continue; }
  const g = replay(past, 'compact', 1000000), r = replay(past, 'restart', cap);
  console.log(`${cap / 1000}k: ${past.length} sessions; input ${(g.inTok / r.inTok).toFixed(2)}x, dollars ${(g.cost / r.cost).toFixed(2)}x`);
}
report('Super children (worktrees)', sessions.filter((s) => s.child));
report('Owner chats / Super panes (main checkout)', sessions.filter((s) => !s.child));
