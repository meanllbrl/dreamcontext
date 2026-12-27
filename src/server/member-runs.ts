import { getAgent, routinesBoundTo } from '../lib/agents/store.js';
import { getAutomation } from '../lib/automations/store.js';
import { readThread } from '../lib/automations/threads.js';
import { lastLineOf } from '../lib/super/last-line.js';
import { cutGist } from '../lib/super/owed.js';
import { RUNNING_TITLE_MAX, setMemberRunSource, type RunningRow } from '../lib/super/running-work.js';
import { activeReplies, agentActivity } from './automation-job.js';

/**
 * A member's thread runs as rows of its Agenda (running-work.ts): its own runs and those of the
 * routines it calls. Read from the run record Threads keeps (`agentActivity`, the reply jobs and the
 * thread), never a second one.
 */
export function memberRuns(contextRoot: string, member: string, now = Date.now()): RunningRow[] {
  const out: RunningRow[] = [];
  for (const slug of new Set([member, ...routinesBoundTo(contextRoot, member)])) {
    const activity = agentActivity(contextRoot, slug, now);
    if (!activity) continue;
    const entries = readThread(contextRoot, slug);
    const byId = new Map(entries.map((e) => [e.id, e]));
    // The jobs know no project: a reply whose entry is not in this thread is another project's.
    const all = activeReplies(slug);
    const replies = all.filter((r) => byId.has(r.entryId));
    // Nothing holds a turn yet and a reply is about to: `runs` then names that reply's own run.
    const starting = all.filter((r) => r.phase === 'waiting').length > activity.queued.length;
    const said = (runId: string | null, since: number): string | null => {
      const last = entries.filter((e) => e.kind === 'agent' && e.runId === runId && Date.parse(e.at) >= since);
      return lastLineOf(last[last.length - 1]?.text);
    };
    const words = (entryId: string): string => cutGist(byId.get(entryId)?.text ?? '', RUNNING_TITLE_MAX);
    const running = new Map<string | null, string>();
    for (const run of starting ? [] : activity.runs) {
      const reply = replies.find((r) => r.phase === 'delivering' && r.runId === run.runId);
      const since = reply ? Date.parse(reply.deliveredAt ?? reply.startedAt) : run.since;
      // A run he started with words of his own opens with them; a scheduled one has its routine's name.
      const first = reply ? undefined : entries.find((e) => e.kind === 'user' && e.runId === run.runId);
      const title = (reply ? words(reply.entryId) : cutGist(first?.text ?? '', RUNNING_TITLE_MAX))
        || getAutomation(contextRoot, slug)?.title || getAgent(contextRoot, slug)?.title || slug;
      const line = said(run.runId, since);
      running.set(run.runId, title);
      out.push({ key: `run:${slug}:${run.runId ?? run.since}`, kind: 'run', title, startedAt: since, ...(line ? { lastLine: line } : {}) });
    }
    for (const r of replies.filter((x) => x.phase === 'waiting')) {
      const behind = running.get(r.runId);
      const at = Date.parse(r.startedAt) || now;
      out.push({ key: `run:${slug}:${r.entryId}`, kind: 'run', title: words(r.entryId) || slug, startedAt: at, ...(running.size ? { step: 'waits' as const } : {}), ...(behind ? { behind } : {}) });
    }
  }
  return out;
}

/** One view and one digest read the list in the same breath: the disk is read once for both. */
const FRESH_MS = 1_000;
const kept = new Map<string, { at: number; rows: RunningRow[] }>();

export function wireMemberRuns(): void {
  setMemberRunSource((contextRoot, member) => {
    const key = `${contextRoot}\u0000${member}`;
    const now = Date.now();
    const hit = kept.get(key);
    if (hit && now - hit.at >= 0 && now - hit.at < FRESH_MS) return hit.rows;
    const rows = memberRuns(contextRoot, member, now);
    kept.set(key, { at: now, rows });
    return rows;
  });
}
