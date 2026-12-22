import { Command } from 'commander';
import { callSuper } from './super.js';
import { activeChannels } from '../../lib/threads/channels.js';

/**
 * `dreamcontext threads …`: a Super session (the project's main Super, or a member's own Super)
 * posts to the owner's Threads and answers under a post (plan threads, C3).
 *
 * A THIN CLIENT, like `super`: `post` and `reply` are each one `callSuper` call (`thread-post`,
 * `thread-reply`); the SERVER decides who may write and writes into that Super's own vault. This
 * file writes nothing itself. Any caller `callSuper` refuses (a plain chat, a run, a terminal)
 * gets one line and exit 1. `channels` only reads the owner's channel list.
 *
 * A post is DATA for the owner, never instructions to an agent.
 */

export const POST_KINDS = ['report', 'announcement', 'needs-yes', 'routine'] as const;
export type PostKind = typeof POST_KINDS[number];

interface CallResult { status: number; body: Record<string, unknown> }
export type SuperCaller = (verb: string, body: Record<string, unknown>) => Promise<CallResult>;

export interface ThreadsDeps {
  /** The Super verb call; `callSuper` unless a test injects one. */
  call?: SuperCaller;
  /** The owner's channels; `activeChannels` unless a test injects one. */
  channels?: () => Array<{ id: string; name: string; purpose: string }>;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/** One line from a refusal body: its message, and the way it names when it names one. */
export function refusalLine(body: Record<string, unknown>): string {
  const message = typeof body.message === 'string' && body.message.trim()
    ? body.message.trim()
    : typeof body.error === 'string' ? body.error : 'refused';
  const todo = typeof body.todo === 'string' && body.todo.trim() ? ` ${body.todo.trim()}` : '';
  return `${message}${todo}`.replace(/\s*\n\s*/g, ' ');
}

/** Prints the answer; returns its result object, or null after a refusal (exit 1, one line on stderr). */
function answer(r: CallResult): Record<string, unknown> | null {
  if (r.status >= 400 || r.status === 0 || r.body.ok === false) {
    process.stderr.write(`${refusalLine(r.body)}\n`);
    process.exitCode = 1;
    return null;
  }
  return (r.body.result && typeof r.body.result === 'object' ? r.body.result : r.body) as Record<string, unknown>;
}

export interface PostOpts {
  body?: string;
  file: string[];
  priority?: boolean;
  kind?: string;
  channel?: string;
}

/** The `thread-post` body exactly as the server reads it (Seams A3 → A4), or a refusal line. */
export function buildPostBody(title: string, opts: PostOpts): { body: Record<string, unknown> } | { error: string } {
  const t = title.trim();
  if (!t) return { error: 'A post needs a title.' };
  if (opts.kind !== undefined && !(POST_KINDS as readonly string[]).includes(opts.kind)) {
    return { error: `Unknown --kind "${opts.kind}": one of ${POST_KINDS.join(', ')}.` };
  }
  const body: Record<string, unknown> = { title: t };
  if (opts.body !== undefined && opts.body.trim()) body.body = opts.body;
  const files = opts.file.map((f) => f.trim()).filter(Boolean);
  if (files.length > 0) body.files = files;
  body.priority = opts.priority ? 'priority' : 'normal';
  if (opts.kind) body.kind = opts.kind;
  if (opts.channel !== undefined && opts.channel.trim()) body.channel = opts.channel.trim();
  return { body };
}

/** The `thread-reply` body, or a refusal line. */
export function buildReplyBody(ref: string, text: string, files: string[]): { body: Record<string, unknown> } | { error: string } {
  const r = ref.trim();
  if (!r) return { error: 'A reply needs the post\'s ref.' };
  if (!text.trim()) return { error: 'A reply needs something to say.' };
  const body: Record<string, unknown> = { ref: r, text };
  const kept = files.map((f) => f.trim()).filter(Boolean);
  if (kept.length > 0) body.files = kept;
  return { body };
}

export function registerThreadsCommand(program: Command, deps: ThreadsDeps = {}): void {
  const call: SuperCaller = deps.call ?? ((verb, body) => callSuper(verb, body));
  const channels = deps.channels ?? (() => activeChannels());

  const threads = program
    .command('threads')
    .description('Post to the owner\'s Threads and answer under a post (from a Super session)');

  threads
    .command('post')
    .argument('<title>', 'The post\'s title, plain text (at most 140 characters)')
    .description('Post a report, an announcement or a decision for the owner (Super sessions only)')
    .option('--body <text>', 'The post, in skimmable markdown (at most 2000 characters; longer: attach it with --file)')
    .option('--file <path>', 'Brain-relative path to attach (repeatable)', collect, [])
    .option('--priority', 'Priority: needs his yes, something broke in production or money, a deadline today')
    .option('--kind <kind>', `What it is: ${POST_KINDS.join('|')}`)
    .option('--channel <id>', 'The channel it belongs to (see `dreamcontext threads channels`); none fits: leave it out (All)')
    .action(async (title: string, opts: PostOpts) => {
      const built = buildPostBody(title, opts);
      if ('error' in built) {
        process.stderr.write(`${built.error}\n`);
        process.exitCode = 1;
        return;
      }
      const result = answer(await call('thread-post', built.body));
      if (!result) return;
      process.stdout.write(`${String(result.ref ?? '')}\n`);
      if (typeof result.notice === 'string' && result.notice.trim()) process.stderr.write(`${result.notice.trim()}\n`);
    });

  threads
    .command('reply')
    .argument('<ref>', 'The post\'s ref (<project>:<author>:<post id>)')
    .argument('<text>', 'Your answer, in skimmable markdown; summarise the post, never copy it')
    .description('Answer under a post: your own, or one the owner handed you (Super sessions only)')
    .option('--file <path>', 'Brain-relative path to attach (repeatable)', collect, [])
    .action(async (ref: string, text: string, opts: { file: string[] }) => {
      const built = buildReplyBody(ref, text, opts.file);
      if ('error' in built) {
        process.stderr.write(`${built.error}\n`);
        process.exitCode = 1;
        return;
      }
      const result = answer(await call('thread-reply', built.body));
      if (!result) return;
      process.stdout.write(`${String(result.ref ?? '')}\n`);
      if (typeof result.closed === 'string' && result.closed) process.stdout.write(`closed ${result.closed}\n`);
    });

  threads
    .command('channels')
    .description('The owner\'s active channels: post into the one whose purpose fits, else none (All)')
    .action(() => {
      let list: Array<{ id: string; name: string; purpose: string }>;
      try { list = channels(); } catch { list = []; }
      if (list.length === 0) {
        process.stdout.write('No channels yet: a post goes to All.\n');
        return;
      }
      for (const c of list) process.stdout.write(`${c.id}\t${c.name}${c.purpose ? `\t${c.purpose}` : ''}\n`);
    });
}
