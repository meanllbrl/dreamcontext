/**
 * The sleep-time picture pass (task hafiza-resimleri…): read the cycle's session transcripts,
 * record every picture they saw, describe the new ones once, and apply the owner's explicit
 * approvals the agent did not record at the time. One entry point for `media scan` and the
 * detached run `sleep start` launches.
 */
import { readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { captionRecord, type CaptionDeps } from './caption.js';
import { parseTranscriptPictures } from './scan.js';
import { genericSubject, listRecords, markCurrent, ownsSubject, readRecord, recordPicture, resolveRecord, type MediaRecord } from './store.js';
import { readTail } from './scan.js';

/** A transcript bigger than this is read from its last bytes only. */
export const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
export const CAPTION_CONCURRENCY = 3;

export interface IngestSession { sessionId: string; transcriptPath: string; cwd?: string }

export interface IngestReport {
  sessions: number;
  recorded: number;
  newRecords: number;
  captioned: number;
  captionUsd: number;
  captionFallbacks: number;
  applied: Array<{ id: string; subject: string; superseded: number; text: string }>;
  /** Approvals not applied, with why (more than one picture, no subject yet, …). */
  candidates: Array<{ text: string; pictures: string[]; why: string }>;
}

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  const run = async (): Promise<void> => { while (i < items.length) { const it = items[i++]!; await fn(it); } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
}

function readTranscript(path: string): string {
  try {
    const size = statSync(path).size;
    if (size <= MAX_TRANSCRIPT_BYTES) return readFileSync(path, 'utf-8');
    return readTail(path, MAX_TRANSCRIPT_BYTES);
  } catch {
    return '';
  }
}

export async function ingestSessions(
  contextRoot: string,
  sessions: readonly IngestSession[],
  opts: { captionAllowed: boolean; caption?: boolean; deps?: CaptionDeps } = { captionAllowed: false },
): Promise<IngestReport> {
  const report: IngestReport = { sessions: 0, recorded: 0, newRecords: 0, captioned: 0, captionUsd: 0, captionFallbacks: 0, applied: [], candidates: [] };
  const toCaption = new Map<string, MediaRecord>();
  const pending: Array<{ sessionId: string; approval: ReturnType<typeof parseTranscriptPictures>['approvals'][number] }> = [];
  for (const s of sessions) {
    const text = readTranscript(s.transcriptPath);
    if (!text) continue;
    report.sessions++;
    const parsed = parseTranscriptPictures(text, s.cwd ?? dirname(contextRoot));
    for (const sight of parsed.sightings) {
      const r = recordPicture(contextRoot, { path: sight.path, source: sight.kind, session: s.sessionId, context: sight.words, at: sight.at });
      if (!r) continue;
      report.recorded++;
      if (r.created) report.newRecords++;
      if (r.record.captionBy !== 'haiku' && r.record.captionBy !== 'agent') toCaption.set(r.record.id, r.record);
    }
    for (const approval of parsed.approvals) pending.push({ sessionId: s.sessionId, approval });
  }
  if (opts.caption !== false) {
    await pool([...toCaption.values()], CAPTION_CONCURRENCY, async (rec) => {
      const fresh = readRecord(contextRoot, rec.id) ?? rec;
      const out = await captionRecord(contextRoot, fresh, opts.captionAllowed, opts.deps);
      if (out.by === 'haiku') report.captioned++;
      else if (out.by === 'words') report.captionFallbacks++;
      report.captionUsd += out.usd;
    });
  }
  for (const { sessionId, approval } of pending) {
    if (approval.pictures.length !== 1) {
      report.candidates.push({ text: approval.text, pictures: approval.pictures, why: approval.pictures.length ? 'more than one picture' : 'no picture right before it' });
      continue;
    }
    const rec = resolveRecord(contextRoot, approval.pictures[0]!);
    if (!rec) {
      report.candidates.push({ text: approval.text, pictures: approval.pictures, why: 'picture not readable' });
      continue;
    }
    // An approval is applied once: a picture already current, or superseded AFTER this approval was
    // said (a later approval of another picture), is left as it is, so a re-scan never undoes it.
    if (rec.status === 'current') continue;
    if (rec.status === 'superseded' && !(approval.at && rec.supersededAt && approval.at > rec.supersededAt)) continue;
    const subject = rec.subjects[0];
    if (!subject) {
      report.candidates.push({ text: approval.text, pictures: approval.pictures, why: 'no subject yet (not described)' });
      continue;
    }
    if (genericSubject(subject)) {
      report.candidates.push({ text: approval.text, pictures: approval.pictures, why: `"${subject}" is too generic to apply unattended` });
      continue;
    }
    // One current picture per subject: when another record already is the subject's final (an earlier
    // session, or the agent's media current), replacing it is the agent's call: reported, never applied.
    const standing = listRecords(contextRoot).find((r) => r.id !== rec.id && r.status === 'current' && ownsSubject(r, subject));
    if (standing) {
      report.candidates.push({ text: approval.text, pictures: approval.pictures, why: `"${subject}" already has a current picture (${standing.id}): run media current to replace it` });
      continue;
    }
    // Drafts: the session's earlier pictures of exactly this subject (never one merely sharing a generic one).
    const drafts = approval.earlier
      .map((p) => resolveRecord(contextRoot, p))
      .filter((r): r is MediaRecord => !!r && r.id !== rec.id && r.status === 'draft' && r.subjects.includes(subject))
      .map((r) => r.id);
    try {
      // sweep 'drafts': unattended, only this session's own drafts are stamped. Any other record (a
      // final or drafts of another product under a shared subject name) is left as it is.
      const res = markCurrent(contextRoot, rec.id, subject, { drafts, session: sessionId, now: approval.at ? new Date(approval.at) : undefined, sweep: 'drafts' });
      report.applied.push({ id: rec.id, subject, superseded: res.superseded.length, text: approval.text });
    } catch (e) {
      report.candidates.push({ text: approval.text, pictures: approval.pictures, why: (e as Error).message });
    }
  }
  report.captionUsd = Number(report.captionUsd.toFixed(6));
  return report;
}
