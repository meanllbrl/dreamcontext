/**
 * `dreamcontext history list|read` (plan gemini-esitlik D15, S3): any agent, on any tool, reads
 * any session of THIS project and its linked repos, whichever tool ran it (Claude, Gemini, Codex),
 * through the one neutral reader (`agent-runtime` core/history.ts).
 *
 * S3, all held by the reader: the id is checked before any path is joined; every file is
 * `lstat`ed and kept inside its source by real path; only a session whose `cwd` is this project, a
 * linked repo or one of their worktrees is served; output is redacted (credential shapes, then the
 * token values this process knows). The gate refuses `history` on every surface with read denies
 * (the short surfaces, the board agent, an unset surface), and it is on no read list.
 */
import type { Command } from 'commander';
import { dirname } from 'node:path';
import { ensureContextRoot } from '../../lib/context-path.js';
import { error } from '../../lib/format.js';
import { linkedWritableRoots, ownWorktrees } from '../../lib/t3-bridge/roots.js';
import {
  HISTORY_ID_RE, excludedNote, getAdapter, listAdapters, listSessions, readSession, type HistorySession,
} from '../../lib/agent-runtime/index.js';

/**
 * What each tool's own listing left out (a cap), in the owner's words, read by duck type from an
 * adapter's `history.dropped()` (Codex today), so nothing is dropped without being said.
 */
export function droppedNotes(): string[] {
  const out: string[] = [];
  for (const a of listAdapters()) {
    try {
      const note = (a.history as { dropped?: () => string | null }).dropped?.();
      if (note) out.push(note);
    } catch { /* a tool that cannot say adds nothing */ }
  }
  return out;
}

/** `--since`: an ISO date, or a span back from now (`30m`, `12h`, `3d`, `2w`). Null when unreadable. */
export function parseSince(raw: string, now: number = Date.now()): number | null {
  const span = /^(\d+)\s*([mhdw])$/i.exec(raw.trim());
  if (span) {
    const unit = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[span[2]!.toLowerCase() as 'm' | 'h' | 'd' | 'w'];
    return now - Number(span[1]) * unit;
  }
  const at = Date.parse(raw);
  return Number.isFinite(at) ? at : null;
}

/** The project and every root its sessions may run in: linked repos, their worktrees, the project's own worktrees. */
export function historyScope(contextRoot: string): { projectRoot: string; linkedRoots: string[] } {
  const projectRoot = dirname(contextRoot);
  const linked: string[] = [];
  try { linked.push(...linkedWritableRoots(projectRoot)); } catch { /* the project alone */ }
  try { for (const w of ownWorktrees(projectRoot)) if (!linked.includes(w)) linked.push(w); } catch { /* none */ }
  return { projectRoot, linkedRoots: linked };
}

/**
 * S3 step 2: the token values this process knows, redacted after the credential shapes. Every
 * env value whose name says it is a secret (the window token, an API key), 8+ characters.
 */
export function knownSecretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(env)
    .filter(([k, v]) => typeof v === 'string' && v.length >= 8 && /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL)/i.test(k))
    .map(([, v]) => v as string);
}

const labelOf = (tool: string): string => getAdapter(tool)?.label ?? tool;

function listLine(s: HistorySession): string {
  const when = new Date(s.mtimeMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return `${when}  ${labelOf(s.tool).padEnd(8)}  ${s.id}  ${s.cwd}`;
}

const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** One neutral record as a line a reader follows: who spoke, what ran. Null for a record with nothing to show. */
export function renderRecord(line: string): string[] {
  let r: Record<string, unknown>;
  try { r = JSON.parse(line) as Record<string, unknown>; } catch { return []; }
  const msg = r.message as { role?: unknown; content?: unknown } | undefined;
  if (!msg || (r.type !== 'user' && r.type !== 'assistant')) return [];
  const at = typeof r.timestamp === 'string' ? `[${r.timestamp.replace(/\.\d{3}Z$/, 'Z')}] ` : '';
  const who = r.type === 'user' ? 'user' : 'assistant';
  if (typeof msg.content === 'string') return msg.content.trim() ? [`${at}${who}: ${msg.content.trim()}`] : [];
  if (!Array.isArray(msg.content)) return [];
  const out: string[] = [];
  for (const b of msg.content as Array<Record<string, unknown>>) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.push(`${at}${who}: ${b.text.trim()}`);
    else if (b.type === 'tool_use') out.push(`${at}tool ${String(b.name ?? '?')} ${oneLine(JSON.stringify(b.input ?? {}), 400)}`);
    else if (b.type === 'tool_result') {
      const c = b.content;
      const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x && typeof x === 'object' && typeof (x as { text?: unknown }).text === 'string' ? (x as { text: string }).text : '')).join(' ') : '';
      out.push(`${at}result${b.is_error === true ? ' (error)' : ''}: ${oneLine(text, 400)}`);
    }
  }
  return out;
}

function positiveInt(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} takes a whole number.`);
  return n;
}

export function registerHistoryCommand(program: Command): void {
  const history = program
    .command('history')
    .description('Read any session of this project, whichever tool ran it (Claude, Gemini, Codex): list, then read one with its tool calls, redacted');

  history
    .command('list')
    .description('This project\'s sessions on every tool, newest first')
    .option('--tool <tool>', 'only this tool (claude, gemini, codex; antigravity = gemini)')
    .option('--since <when>', 'only sessions written since an ISO date, or a span back from now (30m, 12h, 3d, 2w)')
    .option('--limit <n>', 'at most this many (default 50)')
    .option('--json', 'one JSON document')
    .action((o: { tool?: string; since?: string; limit?: string; json?: boolean }) => {
      try {
        const scope = historyScope(ensureContextRoot());
        if (o.tool && !getAdapter(o.tool)) throw new Error(`No tool named ${o.tool}.`);
        const since = o.since === undefined ? undefined : parseSince(o.since);
        if (since === null) throw new Error('--since takes an ISO date or a span such as 3d.');
        const limit = positiveInt(o.limit, '--limit') ?? 50;
        const list = listSessions({ ...scope, ...(o.tool ? { tool: o.tool } : {}), ...(since !== undefined ? { since } : {}), limit });
        const notes = [...excludedNote(list, labelOf), ...droppedNotes()];
        if (o.json) {
          console.log(JSON.stringify({ sessions: list.sessions.map(({ path: _path, ...s }) => s), excluded: list.excluded, excludedByTool: list.excludedByTool, notes }, null, 2));
          return;
        }
        if (!list.sessions.length) console.log('No session of this project matches.');
        for (const s of list.sessions) console.log(listLine(s));
        for (const n of notes) console.log(`(${n})`);
        if (list.sessions.length) console.log('\nRead one: dreamcontext history read <session> [--tail N]');
      } catch (err) {
        error((err as Error).message);
        process.exitCode = 1;
      }
    });

  history
    .command('read <session>')
    .description('One session of this project with its tool calls, redacted')
    .option('--tail <n>', 'only its last N records')
    .option('--tool <tool>', 'only look in this tool\'s sessions')
    .option('--json', 'the neutral JSONL records, one per line')
    .action((session: string, o: { tail?: string; tool?: string; json?: boolean }) => {
      try {
        // S3 step 1: the id is checked before anything touches a path.
        if (!HISTORY_ID_RE.test(session)) throw new Error('Not a session id (letters, digits, - and _ only).');
        if (o.tool && !getAdapter(o.tool)) throw new Error(`No tool named ${o.tool}.`);
        const tail = positiveInt(o.tail, '--tail');
        const scope = historyScope(ensureContextRoot());
        const r = readSession(session, { ...scope, ...(o.tool ? { tool: o.tool } : {}), ...(tail !== undefined ? { tail } : {}), secrets: knownSecretValues() });
        if (!r) throw new Error(`No session ${session} of this project (it may belong to another project, or its folder is not known).`);
        if (o.json) { process.stdout.write(r.text); return; }
        console.log(`${labelOf(r.tool)} session ${r.id}, in ${r.cwd}${r.truncated ? ' (only its newest part)' : ''}`);
        for (const line of r.text.split('\n')) for (const out of renderRecord(line)) console.log(out);
      } catch (err) {
        error((err as Error).message);
        process.exitCode = 1;
      }
    });
}
