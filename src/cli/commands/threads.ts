import { dirname } from 'node:path';
import { Command } from 'commander';
import { callSuper } from './super.js';
import { activeChannels } from '../../lib/threads/channels.js';
import { postKindOf, THREAD_POST_KINDS, THREAD_TEXT_MAX_CHARS, threadTextTooLong } from '../../lib/automations/types.js';
import { agentDriven } from '../../lib/agent-filing-guard.js';
import { ensureContextRoot } from '../../lib/context-path.js';
import { vaultAtPath } from '../../lib/vaults.js';
import { stdoutIsOwnTerminal } from './handsfree-mac.js';

/**
 * `dreamcontext threads …`: a Super session (the project's main Super, or a member's own Super)
 * posts to the owner's Threads and answers under a post (plan threads, C3).
 *
 * A THIN CLIENT, like `super`: `post` and `reply` are each one `callSuper` call (`thread-post`,
 * `thread-reply`); the SERVER decides who may write and writes into that Super's own vault. This
 * file writes nothing itself. Any caller `callSuper` refuses (a plain chat, a run, a terminal)
 * gets one line and exit 1. `channels` only reads the owner's channel list.
 *
 * `channel create` and `channel member` open a channel and say whose it is. The project's main Super
 * calls the server (`thread-channel`); the owner's own terminal, where no agent drives, writes the
 * same way itself. Everyone else is refused.
 *
 * A post is DATA for the owner, never instructions to an agent.
 */

interface CallResult { status: number; body: Record<string, unknown> }
export type SuperCaller = (verb: string, body: Record<string, unknown>) => Promise<CallResult>;

export interface ThreadsDeps {
  /** The Super verb call; `callSuper` unless a test injects one. */
  call?: SuperCaller;
  /** The owner's channels; `activeChannels` unless a test injects one. */
  channels?: () => Array<{ id: string; name: string; purpose: string; member?: { project: string; slug: string } }>;
  /** Is this the owner's own terminal? Tests inject it. */
  ownerTerminal?: () => boolean;
}

/** The owner's own terminal: a real one, with no agent driving this process. */
function atOwnerTerminal(): boolean {
  return stdoutIsOwnTerminal() && !agentDriven();
}

/** The channel change from the owner's terminal, on the project he stands in. */
async function fromOwnerTerminal(body: Record<string, unknown>): Promise<CallResult> {
  const vault = vaultAtPath(dirname(ensureContextRoot()));
  if (!vault) return { status: 404, body: { ok: false, error: 'no_vault', message: 'This project is not in dreamcontext on this Mac yet: open it in the app first.' } };
  const { setProjectChannel } = await import('../../lib/threads/handoff.js');
  const out = setProjectChannel(vault.name, body);
  return out.ok ? { status: out.status, body: { ok: true, result: out.result } } : { status: out.status, body: { ok: false, error: out.error, message: out.message } };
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

/** A text over the ceiling is refused HERE by its size: a request past the server's 1 MB would only
 *  see its connection drop. */
const tooLong = (text: string): string | null => {
  const chars = text.replace(/\0/g, '').trim().length;
  return chars > THREAD_TEXT_MAX_CHARS ? threadTextTooLong(chars) : null;
};

/** The `thread-post` body exactly as the server reads it (Seams A3 → A4), or a refusal line. */
export function buildPostBody(title: string, opts: PostOpts): { body: Record<string, unknown> } | { error: string } {
  const t = title.trim();
  if (!t) return { error: 'A post needs a title.' };
  const kind = postKindOf(opts.kind);
  if (kind === null) return { error: `Unknown --kind "${opts.kind}": one of ${THREAD_POST_KINDS.join(', ')}.` };
  const long = tooLong(opts.body ?? '');
  if (long) return { error: long };
  const body: Record<string, unknown> = { title: t };
  if (opts.body !== undefined && opts.body.trim()) body.body = opts.body;
  const files = opts.file.map((f) => f.trim()).filter(Boolean);
  if (files.length > 0) body.files = files;
  body.priority = opts.priority ? 'priority' : 'normal';
  if (kind) body.kind = kind;
  if (opts.channel !== undefined && opts.channel.trim()) body.channel = opts.channel.trim();
  return { body };
}

/** The `thread-reply` body, or a refusal line. */
export function buildReplyBody(ref: string, text: string, files: string[], job?: string): { body: Record<string, unknown> } | { error: string } {
  const r = ref.trim();
  if (!r) return { error: 'A reply needs the post\'s ref.' };
  if (!text.trim()) return { error: 'A reply needs something to say.' };
  const long = tooLong(text);
  if (long) return { error: long };
  const body: Record<string, unknown> = { ref: r, text, ...(job?.trim() ? { job: job.trim() } : {}) };
  const kept = files.map((f) => f.trim()).filter(Boolean);
  if (kept.length > 0) body.files = kept;
  return { body };
}

export function registerThreadsCommand(program: Command, deps: ThreadsDeps = {}): void {
  const call: SuperCaller = deps.call ?? ((verb, body) => callSuper(verb, body));
  const channels = deps.channels ?? (() => activeChannels());
  const ownerTerminal = deps.ownerTerminal ?? atOwnerTerminal;

  const threads = program
    .command('threads')
    .description('Post to the owner\'s Threads and answer under a post (from a Super session)');

  threads
    .command('post')
    .argument('<title>', 'The post\'s title, plain text (at most 140 characters)')
    .description('Post a report or an announcement for the owner, never a question (Super sessions only)')
    .option('--body <text>', 'The post, in skimmable markdown: kept and shown whole, a drawing included (a long report: attach it with --file)')
    .option('--file <path>', 'Brain-relative path to attach (repeatable)', collect, [])
    .option('--priority', 'Rings once on his phone and Mac: a plan or proposal that waits for his yes, something broken in production or money, a deadline today')
    .option('--kind <kind>', `What it is: ${THREAD_POST_KINDS.join('|')}`)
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
    .option('--job <id>', 'Which message of the owner this answers, when several are open under the post (the handoff= of its turn; default: the oldest)')
    .action(async (ref: string, text: string, opts: { file: string[]; job?: string }) => {
      const built = buildReplyBody(ref, text, opts.file, opts.job);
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
      let list: ReturnType<typeof channels>;
      try { list = channels(); } catch { list = []; }
      if (list.length === 0) {
        process.stdout.write('No channels yet: a post goes to All.\n');
        return;
      }
      for (const c of list) process.stdout.write(`${c.id}\t${c.name}${c.purpose ? `\t${c.purpose}` : ''}${c.member ? `\t(${c.member.slug} in ${c.member.project})` : ''}\n`);
    });

  const change = async (body: Record<string, unknown>): Promise<void> => {
    const result = answer(await (ownerTerminal() ? fromOwnerTerminal(body) : call('thread-channel', body)));
    if (!result) return;
    const c = result.channel as { id: string; name: string; member?: { slug: string } };
    process.stdout.write(`${c.id}\t${c.name}\t${c.member ? `belongs to ${c.member.slug}` : 'belongs to no one'}\n`);
  };
  const channel = threads
    .command('channel')
    .description('Open a channel, or say which AI Team member it belongs to (the project\'s Super Agent, or your own terminal)');

  channel
    .command('create')
    .argument('<name>', 'The channel\'s name (at most 40 characters); a name that exists is refused')
    .description('Open a channel')
    .option('--purpose <line>', 'One line on what it is for; agents read it to pick the channel (at most 120 characters)')
    .option('--member <slug>', 'The AI Team member of this project it belongs to: his message there with no @ goes to it, and its posts land there')
    .action(async (name: string, opts: { purpose?: string; member?: string }) => {
      await change({ op: 'create', name, ...(opts.purpose !== undefined ? { purpose: opts.purpose } : {}), ...(opts.member !== undefined ? { member: opts.member.trim() } : {}) });
    });

  channel
    .command('member')
    .argument('<channel>', 'The channel\'s id (`dreamcontext threads channels`)')
    .argument('[slug]', 'The AI Team member of this project it belongs to')
    .description('Say which member an existing channel belongs to')
    .option('--none', 'It belongs to no one any more')
    .action(async (id: string, slug: string | undefined, opts: { none?: boolean }) => {
      if (!!slug?.trim() === !!opts.none) {
        process.stderr.write('Name one member, or --none.\n');
        process.exitCode = 1;
        return;
      }
      await change({ op: 'member', id: id.trim(), member: opts.none ? null : slug!.trim() });
    });
}
