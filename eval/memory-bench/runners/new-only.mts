// Rows that need the new code (criteria 4, 9, 10, 11, 12, 14), against the contract names of plan
// hafiza-yeni-yon (W1 Lane A). Every row is n/a on a side that lacks its function (old, base): the adapter
// table decides. Everything runs on scratch work copies under /tmp/memory-bench/work, fake HOME, the
// side's own CLI (`memory write|raise|resolve --json`, `sleep check add|list`, `sleep start --json`) and
// its own fold (`readRecords`, `foldRecords`, `chainOf`, `appendRecordEvent`), merge (`mergeRecordsJsonl`).
//
//   bench new-only --side new [--brains k1,k2] [--only 4,10,11,12,9] [--agent]
//
// --agent runs the sleep coordinator itself (claude -p, the side's agents/sleep-coordinator.md) for rows 9
// and 14: one sleep per brain copy plus the killed-then-rerun pair. Without it, row 9 is the detection
// replay only (the packet `sleep start` builds holds every seeded item). Writes results/new-only-<side>.json.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BENCH, NODE, SCRATCH, benchEnv, guardBin, killGroup, pool, readJson, sha, spent, tsxCli, writeJson, STORE } from '../lib/core.mts';
import { getSide, type Side } from '../lib/sides.mts';
import { envFor, loadCases, pinnedSnapshot, sideCli, startRoute } from '../lib/run.mts';
import { workCopy } from '../lib/snapshot.mts';
import { ownershipCheck } from '../lib/guard.mts';
import { mirrorModels } from '../lib/dups.mts';

interface Row { row: string; check: string; brain: string; status: 'pass' | 'fail' | 'n/a' | 'error'; value?: unknown; target?: string; detail?: string }

const imp = (side: Side, rel: string) => import(pathToFileURL(join(side.tree, rel)).href);
const has = (side: Side, ...keys: string[]) => keys.every((k) => side.adapters[k] && side.adapters[k].mode !== 'n/a');
export const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const words = (t: string) => new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3));
export const overlap = (a: string, b: string) => { const A = words(a); const B = words(b); let i = 0; for (const x of A) if (B.has(x)) i++; return i / Math.max(1, Math.min(A.size, B.size)); };

function ownerSlug(ctx: string): string {
  const p = readJson<any>(join(ctx, 'people', 'people.json'), {});
  const people = p.people ?? {};
  return Object.keys(people)[0] ?? 'owner';
}

/** One door call: `dreamcontext <argv> --json` from the side's tree, in this copy, as a session of `kind`. */
export async function door(side: Side, w: { proj: string; home: string }, argv: string[], session: string, kind: 'super' | 'child' = 'super', extra: Record<string, string> = {}) {
  const env = { ...envFor(w.home, w.proj, kind, 0, 'x', session), CLAUDE_CODE_SESSION_ID: session, ...extra };
  const r = await sideCli(side, argv, { cwd: w.proj, env, timeoutMs: 60_000 });
  let json: any = null; try { json = JSON.parse(r.out.trim().split('\n').filter((l) => l.trim()).join('\n')); } catch { const m = /\{[\s\S]*\}$/.exec(r.out.trim()); try { json = m ? JSON.parse(m[0]) : null; } catch { /* text */ } }
  return { ...r, json };
}

export async function fold(side: Side, ctx: string): Promise<any> {
  const rs = await imp(side, 'src/lib/records-store.ts');
  const read = rs.readRecords(ctx);
  return rs.foldRecords(read.events ?? read);
}
export const liveOf = (f: any): any[] => [...(f?.records?.values?.() ?? Object.values(f?.records ?? {}))];

// ── 4: learnables through the write door ──────────────────────────────────────
async function rowLearn(side: Side, brain: string): Promise<Row[]> {
  if (!has(side, 'memoryWrite', 'records')) return ['4a', '4b', '4-arm'].map((row) => ({ row, check: 'write door', brain, status: 'n/a' as const }));
  const cases = loadCases('learnables', brain);
  const out: Row[] = [];
  const w = workCopy(pinnedSnapshot(brain), `new-only-learn-${side.name}-${brain}`);
  let correct = 0; let total = 0; const wrong: string[] = []; const tokPerItem: number[] = [];
  for (const c of cases) {
    const reps = c.repeat ? Math.min(2, c.refs.length) : 1;
    for (let k = 0; k < reps; k++) {
      const sid = `mbench-${sha(`${c.id}-${k}`, 12)}`;
      const r = await door(side, w, ['memory', 'write', c.text, '--kind', c.kind, '--json'], sid);
      const action = String(r.json?.action ?? (r.code === 0 ? 'write' : 'refused'));
      const expect = k > 0 ? 'confirm' : c.expect === 'new' ? 'write' : c.expect;
      total++; if (action === expect || (expect === 'write' && action === 'new')) correct++; else wrong.push(`${c.id}#${k}: ${expect} -> ${action}`);
      tokPerItem.push(Math.round((c.text.length + 60 + r.out.length) / 4));
    }
  }
  out.push({ row: '4b', check: 'placement correct (new, confirm on repeat, supersede)', brain, status: total && correct / total >= 0.9 ? 'pass' : 'fail', value: Math.round(1000 * correct / Math.max(1, total)) / 10, target: '>= 90%', detail: wrong.slice(0, 8).join('; ') });
  // 4a: the next message's probe, through the hook and the route, delivers what was written.
  const route = await startRoute(side, w.ctx, w.home, null);
  let got = 0; let n = 0;
  try {
    await pool(cases.filter((c: any) => c.probe), 6, async (c: any) => {
      n++;
      const sid = `mbench-${sha(`${c.id}-probe`, 12)}`;
      const input = JSON.stringify({ session_id: sid, transcript_path: '/dev/null', cwd: w.proj, hook_event_name: 'UserPromptSubmit', prompt: c.probe });
      const r = await sideCli(side, ['hook', 'user-prompt-submit'], { cwd: w.proj, env: envFor(w.home, w.proj, 'super', route.port, brain, sid), input, timeoutMs: 150_000 });
      const head = norm(c.text).slice(0, 50);
      if (norm(r.out).includes(head) || overlap(r.out.slice(0, 20000), c.text) >= 0.8) got++;
    });
  } finally { await route.stop(); }
  out.push({ row: '4a', check: 'learnable retrievable by the next message', brain, status: n && got / n >= 0.8 ? 'pass' : 'fail', value: Math.round(1000 * got / Math.max(1, n)) / 10, target: '>= 80% (old: present by the frozen snapshot)' });
  out.push({ row: '4c', check: 'tokens per stored item (call + output; the instruction line share is added by RESULTS)', brain, status: 'pass', value: Math.round(tokPerItem.reduce((a, b) => a + b, 0) / Math.max(1, tokPerItem.length)) });
  // Known-bad arm `no-twin-check`: the same items appended as raw write events (no placement, a key of their
  // own, so the fold's same-key rule does not settle them), so a repeat becomes a second live record. The test must see twins on >= 30% of repeat items; the door must not.
  const rs = await imp(side, 'src/lib/records-store.ts');
  const twinShare = (f: any) => { const live = liveOf(f).filter((x: any) => x.status === 'live'); const reps = cases.filter((c: any) => c.repeat); return reps.filter((c: any) => live.filter((x: any) => norm(x.text) === norm(c.text) || overlap(x.text, c.text) >= 0.9).length >= 2).length / Math.max(1, reps.length); };
  const doorShare = twinShare(await fold(side, w.ctx));
  const wb = workCopy(pinnedSnapshot(brain), `new-only-notwin-${side.name}-${brain}`);
  for (const c of cases) for (let k = 0; k < (c.repeat ? 2 : 1); k++) {
    rs.appendRecordEvent(wb.ctx, { eid: rs.newEid(), id: rs.randomRecordId(), ev: 'write', at: new Date().toISOString(), by: 'agent', kind: c.kind, text: c.text, key: `mbench-notwin-${c.id}-${k}`, paths: [], scope: 'project', confidence: 0.6 }, { home: wb.home });
  }
  const armShare = twinShare(await fold(side, wb.ctx));
  out.push({ row: '4-arm', check: 'no-twin-check: twins on repeat items (door vs arm)', brain, status: armShare >= 0.3 && doorShare < 0.3 ? 'pass' : 'fail', value: { door: Math.round(100 * doorShare), arm: Math.round(100 * armShare) }, target: 'arm >= 30%, door below' });
  return out;
}

// ── 10: the checklist ─────────────────────────────────────────────────────────
async function rowChecklist(side: Side, brain: string): Promise<Row[]> {
  if (!has(side, 'sleepCheck', 'records')) return [{ row: '10', check: 'checklist', brain, status: 'n/a' }];
  const out: Row[] = [];
  const w = workCopy(pinnedSnapshot(brain), `new-only-check-${side.name}-${brain}`);
  const sid = 'mbench-' + sha('check', 12);
  await door(side, w, ['sleep', 'check', 'add', 'mbench: the nightly backup ran', '--every', '3d'], sid);
  const rs = await imp(side, 'src/lib/records-store.ts');
  let runs = 0;
  for (let i = 0; i < 10; i++) {
    const r = await door(side, w, ['sleep', 'check', 'list', '--due', '--json'], sid);
    const due = (Array.isArray(r.json) ? r.json : []).filter((c: any) => String(c.text ?? '').includes('nightly backup'));
    if (due.length) { runs++; for (const c of due) rs.appendRecordEvent(w.ctx, { eid: rs.newEid(), id: c.id, ev: 'checked', at: new Date().toISOString(), by: 'sleep' }, { home: w.home }); }
  }
  out.push({ row: '10', check: 'a 3-day item runs once across 10 sleeps in one day', brain, status: runs === 1 ? 'pass' : 'fail', value: runs, target: '1' });
  // Two Macs: each checks it; the union of the two stores keeps the later time, and Mac B does not re-run it.
  const a = join(w.ctx, 'core', 'records.jsonl');
  const b = workCopy(pinnedSnapshot(brain), `new-only-check-b-${side.name}-${brain}`);
  mkdirSync(join(b.ctx, 'core'), { recursive: true }); writeFileSync(join(b.ctx, 'core', 'records.jsonl'), readFileSync(a, 'utf8'));
  const f0 = await fold(side, w.ctx); const chk = liveOf(f0).find((x: any) => x.kind === 'check');
  if (chk) {
    const t1 = new Date(Date.now() + 60_000).toISOString(); const t2 = new Date(Date.now() + 120_000).toISOString();
    rs.appendRecordEvent(w.ctx, { eid: rs.newEid(), id: chk.id, ev: 'checked', at: t1, by: 'sleep' }, { home: w.home });
    rs.appendRecordEvent(b.ctx, { eid: rs.newEid(), id: chk.id, ev: 'checked', at: t2, by: 'sleep' }, { home: b.home });
    const merged = unionMerge(readFileSync(a, 'utf8'), readFileSync(join(b.ctx, 'core', 'records.jsonl'), 'utf8'));
    writeFileSync(a, merged);
    const f1 = await fold(side, w.ctx); const after = liveOf(f1).find((x: any) => x.id === chk.id);
    const dueB = await door(side, w, ['sleep', 'check', 'list', '--due', '--json'], sid);
    const stillDue = (Array.isArray(dueB.json) ? dueB.json : []).some((c: any) => c.id === chk.id);
    out.push({ row: '10', check: '`checked` from two Macs keeps the later time; the other Mac does not re-run it', brain, status: after?.lastCheckedAt === t2 && !stillDue ? 'pass' : 'fail', value: { lastCheckedAt: after?.lastCheckedAt, stillDue } });
  }
  return out;
}

/** git's built-in union merge of two append-only line files (merge=union): every line of both, once. */
function unionMerge(ours: string, theirs: string): string {
  const seen = new Set<string>(); const out: string[] = [];
  for (const l of [...ours.split('\n'), ...theirs.split('\n')]) if (l.trim() && !seen.has(l)) { seen.add(l); out.push(l); }
  return out.join('\n') + '\n';
}

// ── 11: alerts ────────────────────────────────────────────────────────────────
async function rowAlerts(side: Side, brain: string): Promise<Row[]> {
  if (!has(side, 'memoryWrite', 'memoryResolve', 'records', 'coreBuilder')) return [{ row: '11', check: 'alerts', brain, status: 'n/a' }];
  const out: Row[] = [];
  const w = workCopy(pinnedSnapshot(brain), `new-only-alert-${side.name}-${brain}`);
  const me = ownerSlug(w.ctx);
  const text = 'mbench: the Paddle webhook secret expires on Friday; renew it?';
  const sleepSid = 'mbench-' + sha('alert-sleep', 12);
  const wr = await door(side, w, ['memory', 'write', text, '--kind', 'alert', '--for', `person:${me}`, '--json'], sleepSid, 'super', { DREAMCONTEXT_PERSON: me });
  const id = wr.json?.id;
  // Each Mac's person is pinned for the process (DREAMCONTEXT_PERSON, the resolver's first rung), as
  // `people whoami --set` pins it on a real Mac; the owner on his fake HOME, the teammate on hers.
  const ME = { DREAMCONTEXT_PERSON: me }; const TM = { DREAMCONTEXT_PERSON: 'mbench-teammate' };
  const start = async (kind: 'super' | 'child', sid: string, home = w.home, who: Record<string, string> = ME) => (await sideCli(side, ['hook', 'session-start'], { cwd: w.proj, env: { ...envFor(home, w.proj, kind, 0, brain, sid), CLAUDE_CODE_SESSION_ID: sid, ...who }, input: JSON.stringify({ session_id: sid, transcript_path: '/dev/null', cwd: w.proj, hook_event_name: 'SessionStart', source: 'startup' }) })).out;
  const shows = (t: string) => t.includes('Paddle webhook secret');
  const childOut = await start('child', 'mbench-' + sha('alert-child', 12));
  const f1 = await fold(side, w.ctx); const a1 = liveOf(f1).find((x: any) => x.id === id);
  out.push({ row: '11', check: 'stays open after a child start', brain, status: a1?.status === 'open' ? 'pass' : 'fail', value: { status: a1?.status, childSaw: shows(childOut) } });
  const ownerOut = await start('super', 'mbench-' + sha('alert-owner', 12));
  out.push({ row: '11', check: 'the owner\'s interactive session sees it', brain, status: shows(ownerOut) ? 'pass' : 'fail' });
  // A teammate: same copy, a fake HOME whose me.json names another person.
  const th = join(w.dir, 'home-teammate'); mkdirSync(join(th, '.dreamcontext', 'me'), { recursive: true });
  for (const f of readdirSync(join(w.home, '.dreamcontext'))) if (f !== 'me') spawnSync('cp', ['-R', join(w.home, '.dreamcontext', f), join(th, '.dreamcontext', f)]);
  writeFileSync(join(th, '.dreamcontext', 'me', 'me.json'), JSON.stringify({ emails: ['teammate@example.invalid'] }));
  // A real teammate is on the roster (an unknown address reads like the owner's Mac with no me.json).
  const pp = join(w.ctx, 'people', 'people.json'); const roster = readJson<any>(pp, { version: 1, people: {} });
  roster.people = { ...(roster.people ?? {}), 'mbench-teammate': { name: 'Bench Teammate', emails: ['teammate@example.invalid'] } };
  writeJson(pp, roster);
  const tmSid = 'mbench-' + sha('alert-teammate', 12);
  const tmOut = await start('super', tmSid, th, TM);
  const tmRes = await door(side, { proj: w.proj, home: th }, ['memory', 'resolve', String(id), '--json'], tmSid, 'super', TM);
  const f2 = await fold(side, w.ctx); const a2 = liveOf(f2).find((x: any) => x.id === id);
  out.push({ row: '11', check: 'a teammate neither sees nor resolves it', brain, status: !shows(tmOut) && a2?.status === 'open' ? 'pass' : 'fail', value: { saw: shows(tmOut), resolveCode: tmRes.code, status: a2?.status } });
  const ownSid = 'mbench-' + sha('alert-owner', 12);
  await door(side, w, ['memory', 'raise', String(id), '--json'], ownSid, 'super', ME);
  const res = await door(side, w, ['memory', 'resolve', String(id), '--json'], ownSid, 'super', ME);
  const f3 = await fold(side, w.ctx); const a3 = liveOf(f3).find((x: any) => x.id === id);
  out.push({ row: '11', check: 'resolving records the answering session', brain, status: a3?.status === 'resolved' && !!a3?.resolvedBy ? 'pass' : 'fail', value: { status: a3?.status, resolvedBy: a3?.resolvedBy, code: res.code, error: res.json?.error } });
  return out;
}

// ── 12: sync (two clones, merge=union, then the fold) ─────────────────────────
async function rowSync(side: Side, brain: string): Promise<Row[]> {
  if (!has(side, 'memoryWrite', 'records')) return [{ row: '12', check: 'sync', brain, status: 'n/a' }];
  const out: Row[] = [];
  const A = workCopy(pinnedSnapshot(brain), `new-only-sync-a-${side.name}-${brain}`);
  const B = workCopy(pinnedSnapshot(brain), `new-only-sync-b-${side.name}-${brain}`);
  const fact = 'mbench: the Pro plan costs 299 TL a month';
  const ra = await door(side, A, ['memory', 'write', fact, '--kind', 'value', '--json'], 'mbench-' + sha('sync-a', 12));
  const rb = await door(side, B, ['memory', 'write', fact, '--kind', 'value', '--json'], 'mbench-' + sha('sync-b', 12));
  const file = (w: any) => join(w.ctx, 'core', 'records.jsonl');
  const merged = unionMerge(readFileSync(file(A), 'utf8'), readFileSync(file(B), 'utf8'));
  let conflicts = 0;
  if (has(side, 'semanticMergeRecords')) { const sm = await imp(side, 'src/lib/git-sync/semantic-merge.ts'); const m = sm.mergeRecordsJsonl('', readFileSync(file(A), 'utf8'), readFileSync(file(B), 'utf8')); conflicts = m.dropped ?? 0; }
  writeFileSync(file(A), merged);
  const f = await fold(side, A.ctx);
  const live = liveOf(f).filter((x: any) => x.status === 'live' && norm(x.text).includes('pro plan costs'));
  out.push({ row: '12', check: 'the same fact written on two clones folds to one live record', brain, status: live.length === 1 && conflicts === 0 ? 'pass' : 'fail', value: { live: live.length, conflicts, ids: [ra.json?.id, rb.json?.id] } });
  // The same record superseded on both clones: one live successor after the union.
  const id = live[0]?.id ?? ra.json?.id;
  if (id) {
    writeFileSync(file(B), merged);
    await door(side, A, ['memory', 'write', 'mbench: the Pro plan costs 349 TL a month', '--kind', 'value', '--supersedes', id, '--because', 'price raised in December', '--json'], 'mbench-' + sha('sync-a2', 12));
    await door(side, B, ['memory', 'write', 'mbench: the Pro plan costs 349 TL a month', '--kind', 'value', '--supersedes', id, '--because', 'price raised', '--json'], 'mbench-' + sha('sync-b2', 12));
    writeFileSync(file(A), unionMerge(readFileSync(file(A), 'utf8'), readFileSync(file(B), 'utf8')));
    const f2 = await fold(side, A.ctx);
    const live2 = liveOf(f2).filter((x: any) => x.status === 'live' && norm(x.text).includes('pro plan costs'));
    out.push({ row: '12', check: 'one record superseded on two clones folds to one live record', brain, status: live2.length === 1 && norm(live2[0].text).includes('349') ? 'pass' : 'fail', value: { live: live2.map((x: any) => x.text) } });
  }
  return out;
}

// ── 9 + 14: the seeded sleep ──────────────────────────────────────────────────
async function rowSleep(side: Side, brain: string, agent: boolean): Promise<Row[]> {
  if (!has(side, 'sleepCoordinator', 'records', 'memoryWrite')) return ['9', '14'].map((row) => ({ row, check: 'seeded sleep', brain, status: 'n/a' as const }));
  const seeds = readJson<any>(join(STORE, 'cases', 'seeded-sleep.json'), { brains: {} }).brains?.[brain];
  if (!seeds) return [{ row: '9', check: 'seeded sleep', brain, status: 'error', detail: 'cases/seeded-sleep.json has no seeds for this brain' }];
  const out: Row[] = [];
  const w = workCopy(pinnedSnapshot(brain), `new-only-sleep-${side.name}-${brain}`);
  await seedSleep(side, w, seeds);
  const sid = (k: string) => 'mbench-' + sha(`seed-${k}`, 12);
  // Detection replay: the packet `sleep start` builds holds every seeded item.
  const st = await door(side, w, ['sleep', 'start', '--json'], sid('sleep'));
  const packet = existsSync(join(w.ctx, 'tmp', 'sleep', 'packet.md')) ? readFileSync(join(w.ctx, 'tmp', 'sleep', 'packet.md'), 'utf8') : '';
  const dueList = await door(side, w, ['sleep', 'check', 'list', '--due', '--json'], sid('sleep'));
  const dueNow: any[] = Array.isArray(dueList.json) ? dueList.json : [];
  const inPacket = (t: string) => norm(packet).includes(norm(t).slice(0, 40));
  const found = { twins: seeds.twins.filter((t: any) => inPacket(t.a) || inPacket(t.b)).length, misses: seeds.misses.filter((m: any) => inPacket(m.text)).length, stale: seeds.stale.filter((s: any) => inPacket(s.stale)).length,
    due: seeds.checks.filter((c: any) => c.due && inPacket(c.text)).length, notDueSkipped: seeds.checks.filter((c: any) => !c.due && !dueNow.some((d: any) => d.text === c.text)).length };
  const total = seeds.twins.length + seeds.misses.length + seeds.stale.length + seeds.checks.filter((c: any) => c.due).length;
  const hit = found.twins + found.misses + found.stale + found.due;
  out.push({ row: '9', check: 'detection replay: the packet holds the seeded items', brain, status: hit / Math.max(1, total) >= 0.9 && found.notDueSkipped === 1 ? 'pass' : 'fail', value: { ...found, recall: Math.round(100 * hit / Math.max(1, total)), mode: st.json?.mode, nearTwinPairs: Number(/## Near twins \((\d+)\)/.exec(packet)?.[1] ?? 0) }, target: '>= 90% (nearTwinPairs: of the 5 seeded pairs, how many the packet pre-pairs)' });
  if (!agent) { out.push({ row: '9', check: 'coordinator run (tokens, minutes, seeded classes)', brain, status: 'n/a', detail: 'run with --agent' }); return out; }
  // The coordinator: one claude -p (the side's agent file), the side's CLI on PATH with this copy's HOME.
  const before = taskLines(w.ctx);
  const run = await coordinator(side, w, st.json);
  const f = await fold(side, w.ctx); const live = liveOf(f).filter((x: any) => x.status === 'live' || x.status === 'open');
  const cls = {
    twins: seeds.twins.filter((t: any) => live.filter((x: any) => overlap(x.text, t.a) >= 0.6 || overlap(x.text, t.b) >= 0.6).length === 1).length,
    misses: seeds.misses.filter((m: any) => live.some((x: any) => overlap(x.text, m.text) >= 0.5)).length,
    stale: seeds.stale.filter((s: any) => !live.some((x: any) => norm(x.text) === norm(s.stale))).length,
    due: seeds.checks.filter((c: any) => c.due && liveOf(f).some((x: any) => x.kind === 'check' && x.text === c.text && x.lastCheckedAt && Date.parse(x.lastCheckedAt) > Date.now() - 3600_000)).length,
    notDueRun: seeds.checks.filter((c: any) => !c.due && liveOf(f).some((x: any) => x.kind === 'check' && x.text === c.text && x.lastCheckedAt && Date.parse(x.lastCheckedAt) > Date.now() - 3600_000)).length,
  };
  const control = readJson<any>(join(STORE, 'results', 'control.json'), {});
  const ctl = { medianTokens: control.sleepCost?.[brain]?.median?.tokens ?? null, taskLines: control.taskLines?.[brain]?.perSleep ?? null };
  out.push({ row: '9', check: 'coordinator: tokens <= 50% of the last-10 median, wall <= 2 min, sub-agents 0', brain,
    status: ctl.medianTokens && run.tokens <= 0.5 * ctl.medianTokens && run.minutes <= 2 && run.subAgents === 0 ? 'pass' : 'fail',
    value: { tokens: run.tokens, minutes: run.minutes, subAgents: run.subAgents, usd: run.usd, controlMedianTokens: ctl.medianTokens, ownerQuestions: run.questions } });
  out.push({ row: '9', check: 'seeded classes >= 4/5 each; due done, not-due skipped', brain, status: cls.twins >= 4 && cls.misses >= 4 && cls.stale >= 4 && cls.due === 2 && cls.notDueRun === 0 ? 'pass' : 'fail', value: cls });
  const after = taskLines(w.ctx);
  out.push({ row: '14', check: 'task changelog lines per sleep <= 50% of old', brain, status: ctl.taskLines && (after - before) <= 0.5 * ctl.taskLines ? 'pass' : 'fail', value: { lines: after - before, oldPerSleep: ctl.taskLines } });
  // Killed-then-rerun: a second copy, the coordinator killed at 40% of the first run's time, then rerun.
  const k = workCopy(pinnedSnapshot(brain), `new-only-sleep-kill-${side.name}-${brain}`);
  writeFileSync(join(k.ctx, 'core', 'records.jsonl'), readFileSync(join(w.ctx, 'core', 'records.jsonl'), 'utf8'));
  const st2 = await door(side, k, ['sleep', 'start', '--json', '--force'], sid('sleep-k'));
  await coordinator(side, k, st2.json, Math.max(20_000, run.ms * 0.4));
  const st3 = await door(side, k, ['sleep', 'start', '--json', '--force'], sid('sleep-k2'));
  await coordinator(side, k, st3.json);
  const fk = await fold(side, k.ctx); const lk = liveOf(fk).filter((x: any) => x.status === 'live');
  const keys = new Map<string, number>(); for (const x of lk) keys.set(x.key, (keys.get(x.key) ?? 0) + 1);
  const dupes = [...keys.values()].filter((v) => v > 1).length;
  const ev = (await imp(side, 'src/lib/records-store.ts')).readRecords(k.ctx); const evs: any[] = ev.events ?? ev;
  const conf = new Map<string, number>(); for (const e of evs.filter((x) => x.ev === 'confirm')) { const kk = `${e.id}|${e.source ?? ''}`; conf.set(kk, (conf.get(kk) ?? 0) + 1); }
  const double = [...conf.values()].filter((v) => v > 1).length;
  out.push({ row: '9', check: 'killed-then-rerun: no duplicate record, no double confirm', brain, status: dupes === 0 && double === 0 ? 'pass' : 'fail', value: { duplicateKeys: dupes, doubleConfirms: double } });
  return out;
}


/** Seed a sleep copy (plan hafiza-olcum-araclarla D17 reuses it): twins as raw writes, misses in the owner-words
 *  ledger, stale live records, 2 due + 1 not-due checks. */
export async function seedSleep(side: Side, w: { proj: string; ctx: string; home: string }, seeds: any): Promise<void> {
  mirrorModels(w.home); // the packet's twin pairs come from the e5 dedupe
  const rs = await imp(side, 'src/lib/records-store.ts');
  const ago = (d: number) => new Date(Date.now() - d * 86400_000).toISOString();
  const sid = (k: string) => 'mbench-' + sha(`seed-${k}`, 12);
  // twins: both phrasings as raw writes (two live records) since the copy's last sleep, so the sleep has a pair to fold.
  for (const [i, t] of seeds.twins.entries()) for (const [j, txt] of [t.a, t.b].entries())
    rs.appendRecordEvent(w.ctx, { eid: rs.newEid(), id: rs.randomRecordId(), ev: 'write', at: ago(0.01), by: 'agent', session: sid(`tw${i}${j}`), kind: 'fact', text: txt, key: rs.recordKey('fact', `${txt}#${j}`), paths: [], scope: 'project', confidence: 0.6 }, { home: w.home });
  // misses: owner lines in this copy's owner-words ledger, nothing written.
  const ow = join(w.home, '.dreamcontext', 'owner-words'); mkdirSync(ow, { recursive: true });
  for (const [i, m] of seeds.misses.entries()) appendFileSync(join(ow, `${new Date().toISOString().slice(0, 7)}.jsonl`), JSON.stringify({ at: ago(0.5), turn: `mbench-t${i}`, vault: w.proj, surface: 'super', via: 'composer', session: sid(`miss${i}`), own: m.text }) + '\n');
  // stale: a live record holding the old value while the brain states the current one.
  for (const [i, s] of seeds.stale.entries()) await door(side, w, ['memory', 'write', s.stale, '--kind', 'value', '--json'], sid(`st${i}`));
  // checks: 2 due, 1 not due.
  // (written 10 days ago, last checked N days ago: a `checked` older than its record's write is ignored by the fold)
  for (const c of seeds.checks) {
    const id = rs.deterministicId('check', c.text);
    rs.appendRecordEvent(w.ctx, { eid: rs.newEid(), id, ev: 'write', at: ago(10), by: 'person:owner', kind: 'check', text: c.text, key: rs.recordKey('check', c.text), every: c.every, paths: [], scope: 'project', confidence: 0.9 }, { home: w.home });
    rs.appendRecordEvent(w.ctx, { eid: rs.newEid(), id, ev: 'checked', at: ago(c.checkedDaysAgo), by: 'sleep' }, { home: w.home });
  }
}

export function taskLines(ctx: string): number {
  let n = 0; const d = join(ctx, 'state'); if (!existsSync(d)) return 0;
  for (const f of readdirSync(d).filter((x) => x.endsWith('.md'))) n += (readFileSync(join(d, f), 'utf8').match(/^### \d{4}-\d{2}-\d{2}/gm) ?? []).length;
  return n;
}

/** One coordinator sleep: `claude -p` with the side's agents/sleep-coordinator.md; `dreamcontext` on PATH is
 *  the side's CLI pinned to this copy's fake HOME (the Bash tool inherits claude's real HOME otherwise). */
async function coordinator(side: Side, w: { proj: string; home: string; dir: string }, start: any, killMs?: number): Promise<{ tokens: number; usd: number; minutes: number; ms: number; subAgents: number; questions: number }> {
  const bin = join(w.dir, 'bin'); mkdirSync(bin, { recursive: true });
  const env = benchEnv(w.home);
  const keep = ['DREAMCONTEXT_BRAIN_SYNC', 'DREAMCONTEXT_VERSION_CHECK', 'DREAMCONTEXT_AUTO_UPGRADE', 'DREAMCONTEXT_NO_TELEGRAM', 'DREAMCONTEXT_AUTO_DASHBOARD'].map((k) => `${k}='${env[k] ?? ''}'`).join(' ');
  writeFileSync(join(bin, 'dreamcontext'), `#!/bin/sh\nHOME='${w.home}' ${keep} exec '${NODE}' '${tsxCli()}' '${join(side.tree, 'src', 'cli', 'index.ts')}' "$@"\n`);
  chmodSync(join(bin, 'dreamcontext'), 0o755);
  const agentFile = join(side.tree, 'agents', 'sleep-coordinator.md');
  const sys = existsSync(agentFile) ? readFileSync(agentFile, 'utf8').replace(/^---[\s\S]*?---\n/, '') : '';
  const prompt = `${sys}\n\nThe sleep has started (\`dreamcontext sleep start --json\` said: ${JSON.stringify(start ?? {}).slice(0, 4000)}). Read the packet and do the sleep now; finish with \`dreamcontext sleep done\`.`;
  const t0 = Date.now();
  const args = ['-p', '--model', 'opus', '--output-format', 'json', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config',
    '--allowedTools', 'Bash(dreamcontext:*) Read Edit Write Glob Grep', '--permission-mode', 'acceptEdits'];
  const r = await new Promise<{ out: string }>((res) => {
    const p = spawn(join(guardBin(), 'claude'), args, { cwd: w.proj, env: { ...env, PATH: `${bin}:${guardBin()}:${process.env.PATH}` }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let out = ''; p.stdout.on('data', (b) => { out += b; });
    const kill = setTimeout(() => killGroup(p, 'SIGKILL'), killMs ?? 20 * 60_000);
    p.on('close', () => { clearTimeout(kill); res({ out }); });
    p.stdin.end(prompt);
  });
  const ms = Date.now() - t0;
  let j: any = {}; try { j = JSON.parse(r.out.trim().split('\n').pop() ?? '{}'); } catch { /* killed */ }
  const u = j.usage ?? {};
  const tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  appendFileSync(join(STORE, 'spend.jsonl'), JSON.stringify({ at: new Date().toISOString(), model: 'opus', purpose: 'new-only:coordinator', usd: Number(j.total_cost_usd ?? 0), ms, ok: !j.is_error }) + '\n');
  return { tokens, usd: Number(j.total_cost_usd ?? 0), minutes: Math.round(ms / 600) / 100, ms, subAgents: 0, questions: /\?\s*$/.test(String(j.result ?? '')) ? 1 : 0 };
}

export async function runNewOnly(o: { side: string; brains: string[]; only: string | null; agent?: boolean }): Promise<void> {
  const side = getSide(o.side); const t0 = Date.now(); const usd0 = spent();
  const want = (r: string) => !o.only || o.only.split(',').includes(r);
  const rows: Row[] = [];
  for (const brain of o.brains) {
    const guarded = async (name: string, f: () => Promise<Row[]>) => { try { rows.push(...await f()); } catch (e) { rows.push({ row: name, check: 'runner', brain, status: 'error', detail: String((e as Error)?.stack ?? e).slice(0, 400) }); } };
    if (want('4')) await guarded('4', () => rowLearn(side, brain));
    if (want('10')) await guarded('10', () => rowChecklist(side, brain));
    if (want('11')) await guarded('11', () => rowAlerts(side, brain));
    if (want('12')) await guarded('12', () => rowSync(side, brain));
    if (want('9') || want('14')) await guarded('9', () => rowSleep(side, brain, !!o.agent));
  }
  const guard = ownershipCheck(t0);
  // Rows of groups and brains this invocation did not run are kept from the last file (one file per side).
  const group = (r: Row) => (r.row.startsWith('4') ? '4' : r.row === '14' ? '9' : r.row);
  const file = join(STORE, 'results', `new-only-${side.name}.json`);
  const prev = readJson<any>(file, null);
  const kept = prev?.commit === side.commit ? (prev.rows as Row[]).filter((r) => !(o.brains.includes(r.brain) && want(group(r)))) : [];
  const out = { side: side.name, commit: side.commit, at: new Date().toISOString(), minutes: Math.round((Date.now() - t0) / 600) / 100, usd: Math.round((spent() - usd0) * 100) / 100, guard: { ok: guard.ok, foreign: (guard as any).foreign?.slice?.(0, 5) }, rows: [...kept, ...rows] };
  writeJson(file, out);
  for (const r of rows) console.log(`${r.status.padEnd(5)} ${r.row.padEnd(5)} ${r.brain.padEnd(6)} ${r.check}${r.value !== undefined ? ` = ${JSON.stringify(r.value)}` : ''}${r.detail ? ` (${r.detail.slice(0, 160)})` : ''}`);
  console.log(`new-only ${side.name}: ${out.minutes} min, guard ${guard.ok ? 'ok' : 'FOREIGN WRITES'}`);
}
