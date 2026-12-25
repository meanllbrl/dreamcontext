import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

/**
 * Did a child hand back work whose last reviewer verdict is a FAIL that later commits never got
 * re-reviewed? (field 2026-11-27 and 2026-11-28, cut a185971c: Sonnet children fixed a reviewer
 * FAIL, committed, and finished without a fresh PASS on the final commit, even with the brief
 * saying so.) The settle step reads this before it turns a child `done`.
 *
 * Read from the child's own transcript, main thread only:
 *  - a reviewer verdict: the report of an `Agent` call with `subagent_type: "reviewer"`, however it
 *    is delivered: its tool result (foreground), the `<task-notification>` that carries its
 *    `<result>` (background), or the hand-back message of its `SubagentHandback` call, tied to the
 *    call by agent id (the tool result then only points at the message). A notification or a message
 *    is a `user` row when the child was idle and a `queued_command` attachment row when it came
 *    mid-turn. The verdict is the reviewer's own `Review: PASS|FAIL` head;
 *  - a commit: the result of a Bash call that runs `git commit` and did commit.
 * Flagged when a FAIL is followed by a commit and no PASS comes after the last commit.
 */

export type ReviewMark = 'pass' | 'fail' | 'commit';

/** How much of a transcript's end is read: a job's review loop sits near the end. */
export const REVIEW_SCAN_BYTES = 16 * 1024 * 1024;

const GIT_COMMIT_RE = /\bgit\b(?:\s+-[cC]\s+\S+)*\s+commit\b/;
const COMMIT_OUT_RE = /^\[[^\]\n]+ [0-9a-f]{7,40}\]/m;
const NO_COMMIT_RE = /nothing to commit|no changes added to commit|nothing added to commit/;
/** The verdict is read from the report's HEAD, in any language (field 2026-12-06, child
 *  ecd35f8a: the owner's "always write Turkish" rule led reviewers to write `## İnceleme: PASS`,
 *  three PASSes on the final commit went unseen and the child was looped). Two forms, PASS and
 *  FAIL always literal:
 *  - a bare verdict line, the word first and alone or followed by punctuation (`PASS`,
 *    `**FAIL**`, `PASS (commit x)`, `PASS: no blocking findings`), the Develop loop's format
 *    (a reviewer opened with `FAIL olmayan tur: engelleyici bulgu yok.` and put `PASS` on
 *    line three);
 *  - a labelled head `## <label>: PASS|FAIL` (`## İnceleme: ✅ PASS`).
 *  Only the HEAD is read: the first three non-empty lines. A bare line there wins, top down;
 *  else the labelled form on the first heading among them; else on line one. Nothing further
 *  down (a `### Typecheck: PASS` in a FAIL report's body) and no sentence starting with the
 *  word is ever a verdict; an English `Review: X` anywhere is still read when the head has none. */
const LABEL_HEAD_RE = /^[ \t#*>]*[^:\n]{1,80}?:(?:[ \t*️]|\p{Extended_Pictographic}){0,8}(PASS|FAIL)(?![\p{L}\p{N}])/u;
const BARE_HEAD_RE = /^[ \t#*>]*(?:\p{Extended_Pictographic}️?[ \t]*)?(PASS|FAIL)[ \t*]*(?:[(\[.,:;—–-].*)?$/u;
const VERDICT_RE = /\bReview:\s*\**\s*(PASS|FAIL)\b/;

/** The verdict of the report's head (its first three non-empty lines), or null. */
function headVerdict(text: string): RegExpExecArray | null {
  const head = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3);
  for (const line of head) {
    const m = BARE_HEAD_RE.exec(line);
    if (m) return m;
  }
  return LABEL_HEAD_RE.exec(head.find((l) => l.startsWith('#')) ?? head[0] ?? '');
}
const NOTIFY_ID_RE = /<tool-use-id>([^<\s]+)<\/tool-use-id>/;
const NOTIFY_RESULT_RE = /<result>([\s\S]*?)(?:<\/result>|$)/;

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('\n');
}

function verdictOf(text: string): 'pass' | 'fail' | null {
  const m = headVerdict(text) ?? VERDICT_RE.exec(text);
  return m ? (m[1] === 'PASS' ? 'pass' : 'fail') : null;
}

/** The sub-agent hand-back a row's `origin` describes: who sent it and its report, or null. Only
 *  the harness's own fields are read, never the message text, which any agent can imitate. */
function handbackOf(origin: unknown): { from: string; report: string } | null {
  if (!origin || typeof origin !== 'object') return null;
  const o = origin as Record<string, unknown>;
  if (o.kind !== 'peer' || o.handback !== true || typeof o.from !== 'string' || typeof o.handbackReportText !== 'string') return null;
  return { from: o.from, report: o.handbackReportText };
}

/** A mark with when its line was written (NaN when the line has no timestamp); `review-start` is
 *  a reviewer call going out, read only by {@link handedBack}. `from` is the agent id of a verdict
 *  that came as a message: it counts only when that agent is a reviewer. */
interface TimedMark { mark: ReviewMark | 'review-start'; at: number; from?: string }

function scanMarks(jsonl: string, truncated: boolean): TimedMark[] {
  const lines = jsonl.split('\n');
  if (truncated) lines.shift();
  const reviewers = new Set<string>();
  const reviewerAgents = new Set<string>();
  const commits = new Set<string>();
  const out: TimedMark[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let obj: Record<string, unknown>;
    try { obj = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (obj.isSidechain === true || (obj.type !== 'user' && obj.type !== 'assistant' && obj.type !== 'attachment')) continue;
    const at = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : Number.NaN;
    const queued = obj.type === 'attachment' ? obj.attachment as { type?: unknown; commandMode?: unknown; prompt?: unknown; origin?: unknown } | undefined : undefined;
    if (obj.type === 'attachment' && queued?.type !== 'queued_command') continue;
    const content = (obj.message as { content?: unknown } | undefined)?.content;
    if (obj.type !== 'assistant') {
      const message = handbackOf(queued ? queued.origin : obj.origin);
      if (message) {
        const v = verdictOf(message.report);
        if (v) out.push({ mark: v, at, from: message.from });
        continue;
      }
      // A background reviewer's verdict comes back as a task notification.
      const plain = !queued ? textOf(content) : queued.commandMode === 'task-notification' ? textOf(queued.prompt) : '';
      if (plain.includes('<task-notification>')) {
        const id = NOTIFY_ID_RE.exec(plain)?.[1];
        const result = NOTIFY_RESULT_RE.exec(plain)?.[1];
        const v = id && result && reviewers.has(id) ? verdictOf(result) : null;
        if (v) out.push({ mark: v, at });
      }
    }
    if (!Array.isArray(content)) continue;
    for (const raw of content) {
      if (!raw || typeof raw !== 'object') continue;
      const b = raw as Record<string, unknown>;
      if (b.type === 'tool_use' && typeof b.id === 'string') {
        const input = (b.input ?? {}) as Record<string, unknown>;
        if ((b.name === 'Agent' || b.name === 'Task') && input.subagent_type === 'reviewer') { reviewers.add(b.id); out.push({ mark: 'review-start', at }); }
        else if (b.name === 'Bash' && typeof input.command === 'string' && GIT_COMMIT_RE.test(input.command) && !/--dry-run/.test(input.command)) commits.add(b.id);
      } else if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        const text = textOf(b.content);
        if (reviewers.has(b.tool_use_id)) {
          const agent = (obj.toolUseResult as { agentId?: unknown } | undefined)?.agentId;
          if (typeof agent === 'string') reviewerAgents.add(agent);
          const v = verdictOf(text);
          if (v) out.push({ mark: v, at });
        } else if (commits.has(b.tool_use_id)) {
          if (COMMIT_OUT_RE.test(text) || (b.is_error !== true && !NO_COMMIT_RE.test(text))) out.push({ mark: 'commit', at });
        }
      }
    }
  }
  return out.filter((m) => m.from === undefined || reviewerAgents.has(m.from));
}

/** The review and commit marks of a JSONL window, in transcript order. */
export function reviewMarks(jsonl: string, truncated = false): ReviewMark[] {
  const out: ReviewMark[] = [];
  for (const m of scanMarks(jsonl, truncated)) if (m.mark !== 'review-start') out.push(m.mark);
  return out;
}

/**
 * Did the child's turns written after `since` (epoch ms) hand back a result the Super must take:
 * a reviewer PASS, or a commit that no reviewer was sent to read after it? (owner 2026-12-12,
 * field 01:50-02:30: an install child ended five turns only waiting in the heavy-slot queue, a
 * plan child ended turns only waiting on its background reviewers, and each end reached the
 * owner as a result.) A line with no timestamp counts as inside the window: it never hides a
 * result.
 */
export function handedBack(jsonl: string, since: number, truncated = false): boolean {
  const marks = scanMarks(jsonl, truncated).filter((m) => !Number.isFinite(m.at) || m.at > since).map((m) => m.mark);
  if (marks.includes('pass')) return true;
  const lastCommit = marks.lastIndexOf('commit');
  return lastCommit >= 0 && marks.lastIndexOf('review-start') < lastCommit;
}

/** {@link handedBack} of the transcript at `path`, read at most `maxBytes` from its end.
 *  Missing or unreadable: true, so a wait is never read where a result may be. */
export function transcriptHandedBack(path: string | null, since: number, maxBytes = REVIEW_SCAN_BYTES): boolean {
  if (!path) return true;
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const st = fstatSync(fd);
    const start = Math.max(0, st.size - maxBytes);
    const buf = Buffer.alloc(st.size - start);
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, start + read);
      if (n === 0) break;
      read += n;
    }
    return handedBack(buf.subarray(0, read).toString('utf-8'), since, start > 0);
  } catch {
    return true;
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* closed */ }
  }
}

/** A FAIL, a commit after it, and no PASS after the last commit. */
export function reviewNotRerun(marks: readonly ReviewMark[]): boolean {
  const firstFail = marks.indexOf('fail');
  if (firstFail < 0) return false;
  const lastCommit = marks.lastIndexOf('commit');
  if (lastCommit < firstFail) return false;
  return marks.lastIndexOf('pass') < lastCommit;
}

/** One answer per transcript state: the settle step and the sweep may both ask. */
const memo = new Map<string, { size: number; mtime: number; stale: boolean }>();
const MEMO_MAX = 200;

/** {@link reviewNotRerun} of the transcript at `path`, read at most `maxBytes` from its end.
 *  Unreadable or missing: false (never holds a child back on a file it cannot read). */
export function transcriptReviewNotRerun(path: string | null, maxBytes = REVIEW_SCAN_BYTES): boolean {
  if (!path) return false;
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const st = fstatSync(fd);
    const hit = memo.get(path);
    if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.stale;
    const start = Math.max(0, st.size - maxBytes);
    const buf = Buffer.alloc(st.size - start);
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, start + read);
      if (n === 0) break;
      read += n;
    }
    const stale = reviewNotRerun(reviewMarks(buf.subarray(0, read).toString('utf-8'), start > 0));
    if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value as string);
    memo.set(path, { size: st.size, mtime: st.mtimeMs, stale });
    return stale;
  } catch {
    return false;
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* closed */ }
  }
}

/** The one server turn a flagged child reads before it may be `done`. */
export const REVIEW_RERUN_TEXT = '[dreamcontext server] Not done yet: a reviewer FAILed in this job and you committed after it, but no reviewer PASS came on your final commit. Run the reviewer once more on your final commit now (the same reviewer, a clean read of the final diff). If it FAILs, fix, commit and review again until it PASSes; then report as your brief says, naming the commit the PASS covers.';

/** The Super's line beside a done that is still flagged after that one nudge. */
export const REVIEW_STALE_LINE = 'The item whose own server line says review=not-rerun handed back work whose reviewer FAILed and that was committed again after, with no reviewer PASS on its final commit (the server already asked it once to re-run the reviewer). Its result is not verified: send it back to run the reviewer on its final commit before you take it, merge it or report it as done.';

/** Printed when a flagged done's nudge never went out: the REVIEW_STALE_LINE claim does not hold. */
export const REVIEW_NUDGE_FAILED_LINE = 'The item whose own server line says nudge=not-sent was NOT asked to re-run the reviewer: the server could not queue its turn (ignore "already asked" above for it). Send it back yourself to run the reviewer on its final commit.';
