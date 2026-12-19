/**
 * `dreamcontext media`: the brain's picture records (task hafiza-resimleri…).
 *
 *   media add <path>       record a picture and describe it once (Haiku, by content hash)
 *   media current <path>   the owner approved it: the CURRENT picture of --subject; earlier ones superseded
 *   media find <query>     pictures by meaning, current first (also part of `memory recall`)
 *   media list             every record with its status
 *   media show <ref>       one record
 *   media caption          describe every record not yet described
 *   media scan             read session transcripts: record pictures, describe, apply explicit approvals
 */
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { packetBoundary } from '../../lib/sleep-consolidation.js';
import { isAbsolute, join, resolve } from 'node:path';
import { safeWriteTarget } from '../../lib/vault-read.js';

/** A describing run older than this is taken as dead. */
const CAPTION_LOCK_MS = 10 * 60_000;
import type { Command } from 'commander';
import chalk from 'chalk';
import { ensureContextRoot } from '../../lib/context-path.js';
import { addAndCaption, captionAllowed, captionRecord } from '../../lib/media/caption.js';
import { ingestSessions, type IngestSession } from '../../lib/media/ingest.js';
import { assetAddress, mediaSearch, pictureLines, statusLabel } from '../../lib/media/recall.js';
import { listRecords, markCurrent, picturePathOf, readRecord, recordRelPath, resolveRecord, uncaptioned } from '../../lib/media/store.js';
import { readSleepState, resolveRecallMode } from './sleep.js';

/** A path the agent typed is relative to where it stands, not to the project. */
function absFromCwd(p: string): string {
  if (/^[0-9a-f]{6,12}$/.test(p)) return p;
  return isAbsolute(p) ? p : resolve(process.cwd(), p);
}

function sessionId(): string | undefined {
  return process.env.CLAUDE_CODE_SESSION_ID || process.env.DREAMCONTEXT_TAB_SESSION || undefined;
}

function collect(v: string, prev: string[]): string[] { return [...prev, v]; }

export function registerMediaCommand(program: Command): void {
  const media = program
    .command('media')
    .description('Pictures the brain knows: each described once, the current one of a subject marked, old drafts stamped');

  media
    .command('add')
    .argument('<path>', 'The picture file (png, jpg, gif, webp)')
    .option('--subject <s>', 'What it shows, e.g. kitup-funnel-paywall (repeatable)', collect, [])
    .option('--caption <text>', 'Describe it yourself (no model call)')
    .option('--words <text>', 'The words around it (what the owner said about it)')
    .option('--json', 'Emit JSON')
    .description('Record a picture and describe it once (cached by content hash)')
    .action(async (path: string, opts: { subject: string[]; caption?: string; words?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const out = await addAndCaption(root, {
        path: absFromCwd(path), source: 'agent', session: sessionId(), subjects: opts.subject,
        context: opts.words, caption: opts.caption, captionBy: opts.caption ? 'agent' : undefined,
      }, captionAllowed(resolveRecallMode(root)));
      if (!out) {
        console.error(`Not a readable picture: ${path} (an image file, no symlink, at most 10 MB, inside the project, a worktree or temp)`);
        process.exitCode = 1;
        return;
      }
      if (opts.json) { console.log(JSON.stringify({ id: out.record.id, by: out.by, usd: out.usd, record: out.record }, null, 2)); return; }
      const how = out.by !== 'cached' ? `described by ${out.by}` : out.record.captionBy === 'agent' ? 'your caption' : 'already described';
      console.log(`${chalk.green('✓')} ${out.record.id} ${recordRelPath(out.record.id)} (${how}${out.usd ? `, $${out.usd.toFixed(5)}` : ''})`);
      if (out.record.caption) console.log(`  ${out.record.caption}`);
      if (out.record.subjects.length) console.log(`  subjects: ${out.record.subjects.join(', ')}`);
    });

  media
    .command('current')
    .argument('<path>', 'The approved picture (a path or a record id)')
    .requiredOption('--subject <s>', 'What it is the current picture of, e.g. kitup-funnel-paywall')
    .option('--drafts <ref>', 'An earlier draft of it (path or id; repeatable)', collect, [])
    .option('--json', 'Emit JSON')
    .description('The owner approved this picture as the final one: mark it current, stamp earlier ones superseded')
    .action((path: string, opts: { subject: string; drafts: string[]; json?: boolean }) => {
      const root = ensureContextRoot();
      try {
        const res = markCurrent(root, absFromCwd(path), opts.subject, { drafts: opts.drafts.map(absFromCwd), session: sessionId() });
        if (opts.json) { console.log(JSON.stringify(res, null, 2)); return; }
        console.log(`${chalk.green('✓')} ${res.current.id} is the current picture of "${res.subject}"${res.current.kept ? ` (kept at ${res.current.kept})` : ''}`);
        if (!res.current.kept) console.log(chalk.yellow('  the picture file is gone, so no copy could be kept: recall names it, but it may not open'));
        for (const s of res.superseded) console.log(`  superseded: ${s.id} ${s.picture}`);
        if (res.superseded.length === 0) console.log('  no earlier picture of this subject was recorded: name earlier drafts with --drafts <path> (repeatable)');
      } catch (e) {
        console.error((e as Error).message);
        process.exitCode = 1;
      }
    });

  media
    .command('find')
    .argument('<query...>', 'What the picture shows')
    .option('-t, --top <n>', 'Number of pictures', '5')
    .option('--kind <kind>', 'Only Studio assets of this kind: image | video | screen')
    .option('--since <date>', 'Only pictures recorded on or after this date (YYYY-MM-DD)')
    .option('--json', 'Emit JSON')
    .description('Pictures by meaning, the current one of each subject first; Studio assets print their address (studio:<slug> rN)')
    .action(async (q: string[], opts: { top?: string; kind?: string; since?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const query = q.join(' ');
      const top = Math.max(1, Number.parseInt(opts.top ?? '5', 10) || 5);
      const kind = opts.kind;
      if (kind !== undefined && kind !== 'image' && kind !== 'video' && kind !== 'screen') { console.error('--kind is image, video or screen'); process.exitCode = 1; return; }
      const sinceMs = opts.since ? Date.parse(opts.since) : NaN;
      if (opts.since && !Number.isFinite(sinceMs)) { console.error('--since is a date, e.g. 2026-12-01'); process.exitCode = 1; return; }
      if (kind === 'screen') {
        // Design screens are listed by name and date, never described (plan studio-video C6).
        const { libraryState } = await import('../../lib/studio/state.js');
        const items = libraryState(root, { q: query, kind: 'screen' }).groups.flatMap((g) => g.items)
          .filter((i) => !opts.since || Date.parse(i.when) >= sinceMs).slice(0, top);
        if (opts.json) { console.log(JSON.stringify(items.map((i) => ({ kind: 'screen', flow: i.screen?.flow, screen: i.screen?.key, title: i.title, when: i.when })), null, 2)); return; }
        if (items.length === 0) { console.log(`No screen for "${query}".`); return; }
        for (const i of items) console.log(`  screen ${i.screen?.flow}/${i.screen?.key}  ${i.title}`);
        return;
      }
      let records = listRecords(root);
      if (kind) records = records.filter((r) => r.asset?.kind === kind);
      if (opts.since) records = records.filter((r) => Date.parse(r.taken) >= sinceMs);
      const hits = records.length ? mediaSearch(root, query, { topK: top, intent: true, records }) : [];
      if (opts.json) {
        console.log(JSON.stringify(hits.map((h) => ({
          id: h.record.id, path: h.display, status: h.record.status, label: statusLabel(h), current: h.current?.display, subjects: h.record.subjects, caption: h.record.caption,
          ...(h.record.asset ? { asset: h.record.asset, address: assetAddress(h.record.asset) } : {}),
        })), null, 2));
        return;
      }
      if (hits.length === 0) { console.log(`No picture for "${query}".`); return; }
      // C7 studio-yapi: a Studio image that moved into its design is one line naming its screen.
      let moved = new Map<string, { flow: string; key: string }>();
      try { const { movedAssets } = await import('../../lib/studio/moved.js'); moved = movedAssets(root); } catch { /* no design */ }
      const said = new Set<string>();
      for (const h of hits) {
        const m = h.record.asset ? moved.get(h.record.asset.slug) : undefined;
        if (m && h.record.asset) {
          if (said.has(h.record.asset.slug)) continue;
          said.add(h.record.asset.slug);
          console.log(`  studio:${h.record.asset.slug} moved to ${m.flow}/${m.key} (a design screen)`);
          continue;
        }
        console.log(pictureLines(h).join('\n'));
      }
    });

  media
    .command('list')
    .option('--json', 'Emit JSON')
    .description('Every picture record with its status')
    .action((opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const all = listRecords(root);
      if (opts.json) { console.log(JSON.stringify(all, null, 2)); return; }
      if (all.length === 0) { console.log('No picture recorded yet.'); return; }
      for (const r of all) {
        const status = r.status === 'current' ? chalk.green('current') : r.status === 'superseded' ? chalk.dim(`superseded → ${r.supersededBy}`) : 'draft';
        console.log(`${r.id}  ${status}  ${r.subjects.join(', ') || '-'}  ${picturePathOf(root, r)}`);
      }
    });

  media
    .command('show')
    .argument('<ref>', 'A record id or a picture path')
    .description('One picture record')
    .action((ref: string) => {
      const root = ensureContextRoot();
      const r = resolveRecord(root, absFromCwd(ref));
      if (!r) { console.error(`No record for ${ref}`); process.exitCode = 1; return; }
      console.log(JSON.stringify({ ...r, open: picturePathOf(root, r) }, null, 2));
    });

  media
    .command('caption')
    .option('--json', 'Emit JSON')
    .description('Describe every picture not yet described (once each; local-only recall modes describe by words)')
    .action(async (opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const allowed = captionAllowed(resolveRecallMode(root));
      // One describing run at a time (two prompts with pictures must not pay twice for one picture).
      const lock = join(root, 'media', '.caption.lock');
      try {
        if (Date.now() - statSync(lock).mtimeMs < CAPTION_LOCK_MS) { if (opts.json) console.log('{"captioned":0,"usd":0,"busy":true}'); return; }
      } catch { /* no lock */ }
      try { mkdirSync(join(root, 'media'), { recursive: true }); if (safeWriteTarget(root, lock)) writeFileSync(lock, String(process.pid)); } catch { /* run anyway */ }
      let usd = 0; let n = 0;
      for (const r of uncaptioned(root)) {
        const out = await captionRecord(root, readRecord(root, r.id) ?? r, allowed);
        usd += out.usd;
        if (out.by === 'haiku') n++;
      }
      try { rmSync(lock, { force: true }); } catch { /* gone */ }
      if (opts.json) { console.log(JSON.stringify({ captioned: n, usd }, null, 2)); return; }
      console.log(`${n} picture(s) described${usd ? `, $${usd.toFixed(5)}` : ''}${allowed ? '' : ' (recall mode keeps pictures on this Mac: described by their words)'}`);
    });

  media
    .command('scan')
    .option('--transcript <path>', 'One transcript (repeatable); default: the sessions recorded since the last sleep', collect, [])
    .option('--no-caption', 'Record only, describe later')
    .option('--json', 'Emit JSON')
    .description('Read session transcripts: record the pictures, describe new ones, apply the owner\'s explicit approvals')
    .action(async (opts: { transcript: string[]; caption: boolean; json?: boolean }) => {
      const root = ensureContextRoot();
      let sessions: IngestSession[];
      if (opts.transcript.length) {
        sessions = opts.transcript.map((t, i) => ({ sessionId: `cli-${i}`, transcriptPath: absFromCwd(t) }));
      } else {
        const state = readSleepState(root);
        // The packet's boundary (the last cycle's start): a session that stopped while that cycle ran is scanned.
        const boundary = packetBoundary(state);
        const since = boundary ? Date.parse(boundary) : 0;
        sessions = state.sessions
          .filter((s) => s.transcript_path && (!s.stopped_at || Date.parse(s.stopped_at) >= since))
          .map((s) => ({ sessionId: s.session_id, transcriptPath: s.transcript_path! }));
      }
      const report = await ingestSessions(root, sessions, { captionAllowed: captionAllowed(resolveRecallMode(root)), caption: opts.caption });
      if (opts.json) { console.log(JSON.stringify(report, null, 2)); return; }
      console.log(`Pictures: ${report.recorded} seen in ${report.sessions} session(s), ${report.newRecords} new, ${report.captioned} described ($${report.captionUsd.toFixed(5)})`);
      for (const a of report.applied) console.log(`  ${chalk.green('current')} ${a.id} "${a.subject}" (${a.superseded} superseded) ← "${a.text.slice(0, 80)}"`);
      for (const c of report.candidates) console.log(`  ${chalk.yellow('not applied')} "${c.text.slice(0, 80)}": ${c.why}${c.pictures.length ? ` (${c.pictures.join(', ')})` : ''}`);
    });
}
